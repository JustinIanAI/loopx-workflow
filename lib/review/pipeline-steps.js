'use strict';
/**
 * pipeline-steps — Standalone L2 管线的可组合步骤（阶段 1/2 执行、正文组装、幂等短路）。
 *
 * 这些步骤只被 `authentic-review.js`（真实生产 L2 路径）调用；共享发布/读回、
 * 归一化与分包扫描由 host-delegation / result-normalizer / bundled-runner 提供。
 */
const fs = require('node:fs');
const path = require('node:path');
const { buildEvidenceGraph, buildValidationMatrix } = require('../workflows/evidence-builder');
const reviewGovernance = require('../review-governance');
const { ACCEPTANCE_TREE_NODES, LAYERS } = require('../domain/acceptance-tree');
const {
  runStageWithState,
  reviewStateDir,
  appendPipelineLog,
} = require('./state-kernel');
const {
  runEvidenceCommands,
  fetchPrChecks,
  configuredMaxRounds,
  loadPriorFindings,
  findingsFromPriorComments,
  carryoverModifiedInDiff,
} = require('./packet');
const {
  readReviewGateReceipt,
  localGateAnchor,
  buildSkippedValidation,
} = require('./receipt-store');
const {
  acceptModelOutput,
  finalizeReviewBody,
  assertKeyCodeWalkthrough,
} = require('./body-format');
const {
  buildNativePrompt,
  buildStage2Prompt,
  buildRepairPrompt,
  formatRemoteChecksText,
  materializeReviewSandbox,
  formatArtifactManifest,
  novelHostTruncation,
} = require('./prompt-builder');
const { runReviewAgent } = require('./model-runner');
const { TIMEOUT_MS } = require('./budget');
const { splitDiffFiles } = require('./host-delegation');
const { scanDiff } = require('../workflows/evidence-builder');
const { extractJson, buildCarryoverSection } = require('./packet');
const { refuseIncompleteHostObservation } = require('./receipt-store');
const {
  getReviewCacheDir,
  loadReviewArtifact,
  reviewCommentMarker,
  publishReviewCommentUpsert,
} = require('./cache-store');
const { bodyFormatPasses } = require('./body-format');
const { runNativeCheckResult } = require('./native-check');

function writePromptArtifact(runDir, pr, headOid, prompt, stage = 'stage1') {
  const head10 = String(headOid || 'unknown').slice(0, 10);
  const suffix = stage === 'stage1' ? '' : `-${stage}`;
  const file = runDir.file(`review-prompt-${pr}-${head10}${suffix}.md`);
  fs.writeFileSync(file, String(prompt || ''), 'utf8');
  return file;
}

/**
 * 阶段 1：真实模型评审。任何不可用/失败/不可解析/截断都 fail-closed 退出。
 */
async function executeStage1({ repoRoot, pr, prompt, primaryAgent, runDir, diff, runtimeSelection, headOid, force }) {
  const run = await runStageWithState({
    repoRoot,
    pr,
    stage: 'stage1',
    prompt,
    agentBin: primaryAgent,
    runDir,
    diffText: diff,
    selection: runtimeSelection,
    headOid,
    force: Boolean(force),
  });
  const agentRun = { stdout: run.stdout };
  if (run.unavailable) {
    console.error(`[NOT_VERIFIED] ${primaryAgent} CLI unavailable; refusing to publish an unreviewed report.`);
    process.exit(1);
  }
  if (!run.ok) {
    console.error(`[NOT_VERIFIED] ${primaryAgent} exec failed: ${run.error}`);
    console.error(`[i] 阶段诊断: error_class=${run.error_class} attempts=${run.attempts} 观测面=${reviewStateDir(repoRoot, pr)}`);
    process.exit(1);
  }
  if (run.resumed) console.log('[i] 阶段 1 命中同 head/同 prompt 状态，复用已完成输出（未重跑模型）。');
  // #100：salvage 恢复范围必须进入正文披露，不能只写日志。
  const salvageNotes = [];
  if (run.salvaged) {
    salvageNotes.push({
      stage: 'stage1',
      attempt: run.attempt,
      error_class: run.error_class,
      scope: run.salvage_scope,
      bytes: run.salvage_bytes,
    });
    console.log('[i] 阶段 1 从部分输出中恢复出完整 JSON，按成功继续（恢复范围将披露到「我的整体评价」）。');
  }
  const modelOut = acceptModelOutput(extractJson(agentRun.stdout));
  if (!modelOut) {
    appendPipelineLog(repoRoot, pr, 'stage=stage1 event=failed error_class=OTHER detail="model output missing review_body/verdict/declaration" retryable=false');
    console.error('[NOT_VERIFIED] model output missing review_body/verdict/declaration; refusing to publish.');
    process.exit(1);
  }
  if (novelHostTruncation(diff, modelOut.review_body, JSON.stringify(modelOut.findings || []), agentRun.stdout)) {
    appendPipelineLog(repoRoot, pr, 'stage=stage1 event=failed error_class=TRUNCATED detail="host truncation marker in model output" retryable=false');
    console.error('[NOT_VERIFIED] 模型输出命中宿主截断特征，拒绝发布。');
    process.exit(1);
  }
  return { run, modelOut, salvageNotes };
}

/**
 * ADR-0013 阶段 2：APPROVE 但仍有未对齐的判断类证据行时，做定向结构化抽取，
 * 再由主机重跑 buildEvidenceGraph。任何失败都 fail-closed。
 */
async function runStage2ForReview({
  repoRoot, pr, head, headOid, pkt, runDir, diff, evidenceText, validation,
  sandboxEntries, priorEntries, runtimeSelection, primaryAgent, verdict,
  modelOut, autoEvidence, mergedModelEvidence, salvageNotes, jobPhase,
}) {
  const unverifiedForStage2 = Object.entries(autoEvidence)
    .filter(([k, v]) => k !== 'validation_matrix' && v && v.status === 'unverified')
    .map(([k]) => k);
  const unverifiedValidationCases = (autoEvidence.validation_matrix && Array.isArray(autoEvidence.validation_matrix.items))
    ? autoEvidence.validation_matrix.items
        .filter(it => it && (it.case_id === 'changed_invariant_positive' || it.case_id === 'material_negative_or_failure') && it.status === 'unverified')
        .map(it => it.case_id)
    : [];
  if (!(verdict === 'APPROVE' && (unverifiedForStage2.length > 0 || unverifiedValidationCases.length > 0) && process.env.REVIEW_TWO_STAGE_ALIGNMENT !== '0')) {
    return { autoEvidence, mergedModelEvidence };
  }
  const stage2Entries = materializeReviewSandbox(runDir, {
    'stage1-review.md': String(modelOut.review_body || ''),
  });
  const stage2Manifest = formatArtifactManifest([...sandboxEntries, ...priorEntries, ...stage2Entries]);
  const stage2Prompt = buildStage2Prompt({
    pr,
    headOid,
    branch: head.headRefName,
    baseRef: (pkt.reviewPlan && pkt.reviewPlan.target && pkt.reviewPlan.target.base_ref) || 'main',
    reviewBody: modelOut.review_body,
    diff,
    missingIds: unverifiedForStage2,
    missingValidationCases: unverifiedValidationCases,
    evidenceContract: pkt.evidenceContract || {},
    reviewPlan: pkt.reviewPlan || {},
    evidenceText,
    validation,
    artifactManifest: stage2Manifest,
  });
  const stage2PromptFile = writePromptArtifact(runDir, pr, headOid, stage2Prompt, 'stage2');
  console.log(`[i] 阶段 2 证据对齐 (${unverifiedForStage2.length + unverifiedValidationCases.length} 项): ${stage2PromptFile}`);
  jobPhase('stage2');
  const stage2Run = await runStageWithState({
    repoRoot,
    pr,
    stage: 'stage2',
    prompt: stage2Prompt,
    agentBin: primaryAgent,
    runDir,
    diffText: diff,
    selection: runtimeSelection,
    headOid,
    force: false,
  });
  // ADR-0013 增补决策 2：阶段 2 的任何失败都必须 fail-closed。
  if (!stage2Run.ok) {
    appendPipelineLog(repoRoot, pr,
      `stage=stage2 event=failed error_class=${stage2Run.error_class || 'UNKNOWN'} detail="${String(stage2Run.error || '').replace(/"/g, "'").slice(0, 200)}" retryable=false`);
    console.error(`[NOT_VERIFIED] 阶段 2 拒绝发布（${stage2Run.error_class || 'UNKNOWN'}）：${stage2Run.error || '阶段 2 未完成'}`);
    process.exit(1);
  }
  if (stage2Run.salvaged) {
    salvageNotes.push({
      stage: 'stage2',
      attempt: stage2Run.attempt,
      error_class: stage2Run.error_class,
      scope: stage2Run.salvage_scope,
      bytes: stage2Run.salvage_bytes,
    });
    console.log('[i] 阶段 2 从部分输出中恢复出完整 evidence JSON，按成功继续（恢复范围将披露到「我的整体评价」）。');
  }
  const parsedStage2 = extractJson(stage2Run.stdout || '');
  if (!parsedStage2 || typeof parsedStage2 !== 'object') {
    appendPipelineLog(repoRoot, pr, 'stage=stage2 event=failed error_class=OUTPUT_UNPARSABLE detail="stage2 stdout is not JSON" retryable=false');
    console.error('[NOT_VERIFIED] 阶段 2 拒绝发布（OUTPUT_UNPARSABLE）：模型输出不可解析为 JSON（ADR-0013 增补决策 2）。');
    process.exit(1);
  }
  const stage2Evidence = parsedStage2.evidence
    && typeof parsedStage2.evidence === 'object' && !Array.isArray(parsedStage2.evidence)
    ? parsedStage2.evidence
    : null;
  if (!stage2Evidence) return { autoEvidence, mergedModelEvidence };
  const nextInput = mergedModelEvidence ? { ...mergedModelEvidence } : {};
  for (const id of unverifiedForStage2) {
    if (stage2Evidence[id] && typeof stage2Evidence[id] === 'object') {
      nextInput[id] = stage2Evidence[id];
    }
  }
  if (unverifiedValidationCases.length && stage2Evidence.validation_matrix && typeof stage2Evidence.validation_matrix === 'object') {
    const prevVm = nextInput.validation_matrix && typeof nextInput.validation_matrix === 'object'
      ? { ...nextInput.validation_matrix }
      : {};
    for (const cid of unverifiedValidationCases) {
      if (stage2Evidence.validation_matrix[cid] !== undefined) {
        prevVm[cid] = stage2Evidence.validation_matrix[cid];
      } else if (Array.isArray(stage2Evidence.validation_matrix.items)) {
        const found = stage2Evidence.validation_matrix.items.find(it => it && it.case_id === cid);
        if (found) prevVm[cid] = found;
      }
    }
    nextInput.validation_matrix = prevVm;
  }
  const nextEvidence = buildEvidenceGraph({
    contract: pkt.evidenceContract || {},
    plan: pkt.reviewPlan || {},
    diff, headOid, pr, motivation: pkt.motivation, validation,
    modelEvidence: nextInput,
    repoRoot,
    headAnchored: false,
    runNodeTest: null,
  });
  refuseIncompleteHostObservation(nextEvidence, repoRoot, pr, headOid);
  return { autoEvidence: nextEvidence, mergedModelEvidence: nextInput };
}

/**
 * 组装最终 review_body：动机要素、架构边界、P3、findings 标记与关键代码讲解硬门禁。
 */
function assembleReviewBody({ pr, headOid, verdict, modelOut, autoEvidence, carryover, priorFindings, pkt, reviewer, salvageNotes, p3Findings, blockingFindings }) {
  const problemContext = autoEvidence.problem_context || null;
  const carryoverSection = buildCarryoverSection(carryover, priorFindings);
  let reviewBody = finalizeReviewBody(modelOut.review_body, {
    headOid, verdict, reviewer, motivation: pkt.motivation, problemContext, carryoverSection,
    authorOwned: pkt.authorOwned,
    salvage: salvageNotes,
  });
  // 发布 architecture_assessment 的 reason/current_pr_boundary（原生 check-result 要求可读）
  const archAssessment = autoEvidence.change_proportionality && autoEvidence.change_proportionality.architecture_assessment;
  if (archAssessment && archAssessment.reason && !reviewBody.includes(archAssessment.reason)) {
    reviewBody = reviewBody.replace(/(##\s*改动思路[\s\S]*?)(?=\n##\s|$)/, (m) => `${m}\n\n> 架构边界：${archAssessment.reason}`);
  }
  if (archAssessment && archAssessment.current_pr_boundary && !reviewBody.includes(archAssessment.current_pr_boundary)) {
    reviewBody = reviewBody.replace(/(##\s*我的整体评价[\s\S]*?)(?=\n##\s|\nEnglish verdict:|$)/, (m) => `${m}\n\n> 当前 PR 边界：${archAssessment.current_pr_boundary}`);
  }
  if (p3Findings.length) {
    reviewBody += `\n\n### 非阻塞建议（P3，仅记录一次）\n`
      + p3Findings.map(f => `- \`${f.file}:${f.line == null ? '-' : f.line}\` ${f.summary}`).join('\n') + '\n';
  }
  // 机器可读 findings 标记：下一轮 carryover 与终局 summary 的唯一结构化来源（ADR-0026）。
  const carriedFindings = (carryover || [])
    .map((c, i) => {
      const idx = Number.isInteger(c.finding_index) ? c.finding_index - 1 : i;
      const p = priorFindings[idx];
      if (!p) return null;
      return {
        ...p,
        id: p.id || `R-${String(headOid).slice(0, 7)}-F${c.finding_index}`,
        status: c.status,
        evidence: c.evidence,
      };
    })
    .filter(Boolean);
  const markerFindings = [
    ...carriedFindings,
    ...blockingFindings.map((/** @type {any} */ f, i) => ({
      ...f,
      id: f.id || `R-${String(headOid).slice(0, 7)}-F${i + 1}`,
    })),
  ];
  reviewBody = `${reviewBody}\n\n${reviewGovernance.buildFindingsMarker({
    pr, head: headOid, verdict, findings: markerFindings, p3: p3Findings,
  })}\n`;
  const walkthrough = assertKeyCodeWalkthrough(reviewBody, pkt.behaviorBearing);
  if (!walkthrough.pass) {
    console.error(`[NOT_VERIFIED] ${walkthrough.reason}`);
    process.exit(1);
  }
  return reviewBody;
}

/**
 * T1 head-oid 幂等短路：命中同 head 缓存时重跑原生 check-result 并复用发布。
 * @returns {Promise<boolean>} true 表示已处理（调用方应 exit 0）
 */
async function tryIdempotentShortCircuit({ o, headOid, repoRoot, runDir, ensureNativePacket, getPacket, getPolicy, getLoopxBin, jobPatch, markPublished }) {
  const sameHead = loadReviewArtifact(o.pr, headOid, repoRoot);
  if (!sameHead) return false;
  ensureNativePacket();
  const packet = getPacket();
  const policy = getPolicy();
  const cachedPayload = sameHead.result_payload;
  const expectedTarget = `${o.pr}@${String(headOid).toLowerCase()}`;
  const revMatched = cachedPayload.review_policy_revision === policy.revision
    && String(cachedPayload.target_exact_head || '').toLowerCase() === expectedTarget;
  if (!revMatched) {
    console.error(`[THROTTLE] 缓存策略版本或 head 不匹配（cached rev=${cachedPayload.review_policy_revision}, current rev=${policy.revision}），作废缓存并重跑完整审查。`);
    return false;
  }
  const packetPath = o.packetFile && fs.existsSync(o.packetFile)
    ? o.packetFile
    : runDir.file('packet.json');
  if (!o.packetFile) fs.writeFileSync(packetPath, JSON.stringify(packet, null, 2));
  const resultPath = runDir.file('cached-result.json');
  fs.writeFileSync(resultPath, JSON.stringify(cachedPayload, null, 2));
  const recheck = runNativeCheckResult(resultPath, packetPath, getLoopxBin());
  const recheckFmt = bodyFormatPasses(recheck);
  if (!(recheckFmt.pass && recheck.parsed && recheck.parsed.ok === true)) {
    console.error(`[THROTTLE] 缓存复核 --check-result 未通过（${recheckFmt.reason}），作废缓存并重跑完整审查。`);
    return false;
  }
  const short = String(headOid).toLowerCase().slice(0, 10);
  console.log(`[THROTTLE] 命中 head-oid 幂等缓存：.loopx/cache/reviews/${o.pr}@${short}.json（已重跑 --check-result 通过；跳过 gh pr diff / 模型重跑，发布走 comment upsert）。如需强制重检请加 --force-recheck。`);
  const reused = publishReviewCommentUpsert({
    repo: o.repo, pr: o.pr, headOid, body: cachedPayload.review_body || sameHead.review_body,
    useUpsert: true,
  });
  console.log(`[✓] 复用既有评审结果（verdict=${cachedPayload.verdict || sameHead.verdict}，发布模式=${reused.mode}）。Authentic 审查管线完成（幂等短路）。`);
  // 幂等短路是正常成功路径：产物已发布且缓存达标，句柄必须写 published，
  // 不能被 exit 兜底误判成 failed（附 head=e27a8fe 复审 P2）。
  markPublished();
  jobPatch({
    state: 'published',
    phase: 'publish',
    artifact: path.join(getReviewCacheDir(repoRoot), `${o.pr}@${String(headOid).toLowerCase()}.json`),
    resumable: false,
    resume_from: null,
    last_error: null,
  });
  return true;
}

/**
 * 单包确定性主机扫描（大 diff 分包并发用）：只读 diff 事实 + 轻量规则命中，
 * 不启动模型，不改变审查语义；`beat()` 喂给空闲看门狗。
 * @param {any} bundle @param {{beat?:Function}} [opts]
 */
function scanDiffBundle(bundle, { beat } = {}) {
  const files = splitDiffFiles(bundle && bundle.diff ? bundle.diff : '');
  const findings = [];
  let added = 0;
  let removed = 0;
  for (const file of files) {
    if (typeof beat === 'function') beat();
    added += file.added;
    removed += file.removed;
    for (const hit of scanDiff(file.lines.join('\n'))) {
      findings.push({ file: file.path, ...hit });
    }
  }
  return {
    bundleId: bundle.id,
    fileCount: files.length,
    files: files.map((f) => f.path),
    added,
    removed,
    findings,
  };
}

/** 把分包扫描结果渲染成只读沙箱工件（供模型读取，不进入 stdin）。 */
function renderBundleScan(planResults) {
  const lines = ['# Bundled host scan', ''];
  for (const r of planResults || []) {
    lines.push(`## ${r.bundleId} (${r.fileCount} files, +${r.added}/-${r.removed})`, '');
    for (const f of r.files) lines.push(`- \`${f}\``);
    if (r.findings.length) {
      lines.push('', '### rule hits', '');
      for (const hit of r.findings) lines.push(`- \`${hit.file}\` ${hit.rule}: \`${String(hit.line || '').slice(0, 160)}\``);
    }
    lines.push('');
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * `--cross-validate`：用第二模型复跑同一提示词并把分歧追加到正文。
 * 截断/stdin 超限仍 fail-closed；不可用只降级为「未做交叉核验」。
 */
async function runCrossValidation({ repoRoot, pr, prompt, primaryAgent, runDir, diff, headOid, force, verdict, findings, reviewBody }) {
  const secondaryAgent = primaryAgent.includes('claude') ? 'codex' : 'claude';
  console.log(`==> [S5] Cross-validating with ${secondaryAgent} (default model)...`);
  const cv = await runStageWithState({
    repoRoot,
    pr,
    stage: 'cross-validate',
    prompt,
    agentBin: secondaryAgent,
    runDir,
    diffText: diff,
    selection: { model: null, reasoningEffort: null },
    headOid,
    force: Boolean(force),
  });
  if (cv.truncated || cv.stdinRejected) {
    console.error(`[NOT_VERIFIED] 交叉核验命中截断或 stdin 超限，拒绝发布：${cv.error}`);
    process.exit(1);
  }
  if (!cv.ok) {
    console.log(`[CROSS_VALIDATION_UNAVAILABLE] ${secondaryAgent} unavailable; continuing without cross check.`);
    return reviewBody;
  }
  const sec = acceptModelOutput(extractJson(cv.stdout || ''));
  if (!sec) return reviewBody;
  const disputed = [];
  if (sec.verdict !== verdict) disputed.push(`verdict: ${secondaryAgent}=${sec.verdict} vs ${primaryAgent}=${verdict}`);
  for (const f of findings) {
    if (!sec.findings.some((sf) => sf.file === f.file && sf.summary === f.summary)) {
      disputed.push(`uncorroborated finding: ${f.summary}`);
    }
  }
  if (!disputed.length) {
    console.log('[CROSS] secondary agent corroborated primary review.');
    return reviewBody;
  }
  console.log(`[CROSS] ${disputed.length} disputed item(s) annotated in report.`);
  return `${reviewBody}\n\n## 交叉核验 (Cross-Validation)\n${disputed.map((d) => `- **DISPUTED** ${d}`).join('\n')}\n`;
}

/**
 * `CHECK_RESULT_REJECTED` 的一轮极窄模型微修（low effort）。任何不可用/不可解析
 * 都返回 null，由 microRepairLoop 结束回环并按原失败 fail-closed。
 */
async function repairResultWithModel({
  result, errors, effort, pr, headOid, primaryAgent, runDir, diff, runtimeSelection, verdict,
}) {
  const prompt = buildRepairPrompt({
    pr,
    headOid,
    verdict: (result && result.verdict) || verdict,
    errors,
    reviewBody: (result && result.review_body) || '',
    result,
  });
  writePromptArtifact(runDir, pr, headOid, prompt, 'repair');
  const run = await runReviewAgent(primaryAgent, prompt, TIMEOUT_MS, runDir, diff, {
    ...(runtimeSelection || {}),
    reasoningEffort: effort,
  });
  if (!run || run.unavailable || run.ok === false || run.truncated || run.stdinRejected) return null;
  const parsed = acceptModelOutput(extractJson(run.stdout || ''));
  if (!parsed) return null;
  return {
    ...result,
    verdict: parsed.verdict || result.verdict,
    review_body: parsed.review_body || result.review_body,
    findings: Array.isArray(parsed.findings) ? parsed.findings : result.findings,
    evidence: parsed.evidence && typeof parsed.evidence === 'object' ? parsed.evidence : result.evidence,
  };
}

/** P2-7：分包/索引只使用 L1-Quick 域表面（具体前缀），L0 的宽泛 `lib` 不再参与归类。 */
function l1QuickSurfaces() {
  return ACCEPTANCE_TREE_NODES
    .filter((node) => node.layer === LAYERS.L1_QUICK)
    .map((node) => ({ id: node.id, prefixes: Array.isArray(node.input_refs) ? node.input_refs.slice() : [] }))
    .filter((node) => node.prefixes.length);
}

/**
 * 组装 Standalone 管线输入：证据命令 → 远端 checks → 四门禁投影 → 轮次上限 →
 * carryover → 只读沙箱 → 原生 review_template 提示词。
 * `extraArtifacts` 用于把分包扫描（P1）等主机产物一并物化进沙箱。
 */
/**
 * ADR-0026 轮次守卫（R2-F2）：`--verify-fixes` 反转语义。
 * 普通审查：`roundsBefore >= maxRounds` → exit 2（第 4 次普通 review 熔断）。
 * 验证通道：`roundsBefore < maxRounds` → exit 2（禁止未用满轮次偷跑）。
 * @param {{ verifyFixes?: boolean, roundsBefore: number, maxRounds: number, pr?: any, log?: (m:string)=>void, exit?: (c:number)=>void }} args
 */
function enforceRoundLimit(args) {
  const {
    verifyFixes, roundsBefore, maxRounds, pr,
    log = console.error, exit = (c) => process.exit(c),
  } = args;
  if (verifyFixes) {
    if (roundsBefore < maxRounds) {
      log(`[-] [FAIL-CLOSED] --verify-fixes 要求先用满 ${maxRounds} 轮常规对抗复审（当前 ${roundsBefore} 轮）；禁止在轮次不足时偷跑验证。`);
      exit(2);
      return false;
    }
    return true;
  }
  if (roundsBefore >= maxRounds) {
    log(`[-] [FAIL-CLOSED] PR #${pr} 已达到 ${maxRounds} 轮复审上限（当前 ${roundsBefore} 轮）；请使用 loopx-flow review ${pr} --summary。`);
    exit(2);
    return false;
  }
  return true;
}

/**
 * R2-F2：verify 模式下只信任 `single_owner_risk_acceptance.accepted_by` 本人
 * 发布的评论（轮次/周期/manifest/核销基线）。读取失败返回空串（调用方保留
 * 未过滤视图，由后续前置校验 fail-closed）。
 * @param {string} repoRoot @returns {string}
 */
function readAcceptedBy(repoRoot) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'loopx-workflow.config.json'), 'utf8'));
    const v = cfg && cfg.single_owner_risk_acceptance && cfg.single_owner_risk_acceptance.accepted_by;
    return typeof v === 'string' ? v.trim().toLowerCase() : '';
  } catch (_) {
    return '';
  }
}

/** 过滤 PR 评论视图的作者；无作者信息（string/老载荷）保留，避免误伤测试与历史数据。 */
function trustedCommentsFor(head, acceptedBy) {
  const login = String(acceptedBy || '').toLowerCase();
  if (!login || !Array.isArray(head && head.comments)) return head;
  return {
    ...head,
    comments: head.comments.filter((c) => {
      const raw = c && typeof c === 'object' ? (c.author || c.user) : '';
      const author = String(typeof raw === 'string' ? raw : (raw && raw.login) || '').toLowerCase();
      return !author || author === login;
    }),
  };
}

function prepareReviewInputs({ o, repoRoot, head, headOid, runDir, pkt, packet, diff, extraArtifacts }) {
  const feature = o.feature || '';
  const evidenceText = runEvidenceCommands(pkt.evidenceCommands);
  const remoteChecksRes = fetchPrChecks(o.repo, o.pr);
  const remoteChecks = remoteChecksRes.checks;
  const remoteChecksError = remoteChecksRes.error;
  const remoteChecksText = formatRemoteChecksText(remoteChecks, remoteChecksError);

  const sandboxEntries = materializeReviewSandbox(runDir, {
    'packet.json': JSON.stringify(packet, null, 2),
    'pr.diff': String(diff || ''),
    'evidence-output.md': String(evidenceText || ''),
    'remote-checks.txt': remoteChecksText,
    ...(extraArtifacts || {}),
  });
  // 四门禁不在审查 worker 里重跑。只投影同一被审 head 的 check 收据。
  const headAnchor = localGateAnchor(repoRoot, headOid);
  let validation = [];
  if (process.env.REVIEW_EVIDENCE_VALIDATION !== '0') {
    try {
      const receipt = readReviewGateReceipt(repoRoot, headOid, o.feature || o.goalId, {
        receiptFiles: Array.isArray(o.receiptFiles) ? o.receiptFiles : [],
      });
      if (receipt && receipt.projected) {
        validation = buildValidationMatrix(receipt.projected, {
          headOid,
          remoteChecks,
          receiptBound: true,
          receiptSource: receipt.source_file,
        });
        console.log(`[i] 四门禁投影自同一 head 的 gate-results（${headOid.slice(0, 10)}，source=${receipt.source_file}），审查不重跑 npm test。`);
      } else {
        console.warn(`[WARN] 没有与审查目标 headRefOid (${headOid}) 一致的 gate-results；四门禁行标 unverified，不在审查 worker 重跑 npm test。`);
        validation = buildSkippedValidation(headOid, remoteChecks);
      }
    } catch (e) {
      console.warn(`[WARN] 四门禁收据投影失败：${e && e.message ? e.message : e}；validation 行标 unverified。`);
      validation = [];
    }
  }

  // ADR-0026 决策 4：轮次硬上限。直接调用本脚本也不能绕过。
  // R2-F2：`--verify-fixes` 是唯一 sanction 的「用满轮次之后」通道，守卫必须反转：
  // 验证通道要求 roundsBefore >= maxRounds（不足即拒绝偷跑），普通审查仍拒绝
  // roundsBefore >= maxRounds。
  const commentBodies = (Array.isArray(head.comments) ? head.comments : [])
    .map((c) => (typeof c === 'string' ? c : c && c.body ? String(c.body) : ''));
  const roundsBefore = reviewGovernance.countReviewRounds(commentBodies, o.pr);
  const maxRounds = configuredMaxRounds(repoRoot);
  enforceRoundLimit({
    verifyFixes: o.verifyFixes === true,
    roundsBefore,
    maxRounds,
    pr: o.pr,
  });
  const carryPath = o.carryoverFile || path.join(repoRoot, 'specs', 'features', feature, 'review-carryover.json');
  let priorFindings = loadPriorFindings(carryPath);
  if (!o.carryoverFile && !priorFindings.length && roundsBefore >= 1) {
    const recovered = findingsFromPriorComments(commentBodies, o.pr, headOid);
    if (recovered === null) {
      console.error('[NOT_VERIFIED] 已有上轮 review 报告，但取不到结构化 findings；禁止失忆重审。请用 --carryover-file 提供账本。');
      process.exit(1);
    }
    priorFindings = recovered;
    console.log(`[i] 已从 GitHub 上轮报告恢复 ${priorFindings.length} 条未闭环 P0–P2 findings（ADR-0026 carryover）。`);
  }
  if (priorFindings.length && carryoverModifiedInDiff(carryPath, repoRoot)) {
    console.error('[NOT_VERIFIED] carryover 文件在本 PR 被修改，历史 findings 完整性不可信；请从私有 review artifact 提供。');
    process.exit(1);
  }
  const priorEntries = priorFindings.length ? materializeReviewSandbox(runDir, {
    'prior-findings.md': priorFindings.map((f) => `- #${f.index} [${f.severity}] \`${f.file}\`:${f.line == null ? '-' : f.line} — ${f.summary}`).join('\n'),
  }) : [];
  const artifactManifest = formatArtifactManifest([...sandboxEntries, ...priorEntries]);
  const prompt = buildNativePrompt({
    pr: o.pr, headOid, branch: head.headRefName, motivation: pkt.motivation,
    reviewTemplate: pkt.reviewTemplate, reviewPlan: pkt.reviewPlan,
    evidenceCommands: pkt.evidenceCommands, evidenceText, diff, priorFindings,
    evidenceContract: pkt.evidenceContract || {},
    remoteChecks,
    remoteChecksError,
    artifactManifest,
  });
  return {
    evidenceText,
    sandboxEntries,
    priorEntries,
    validation,
    headAnchor,
    prompt,
    priorFindings,
  };
}

module.exports = {
  writePromptArtifact,
  executeStage1,
  runStage2ForReview,
  assembleReviewBody,
  tryIdempotentShortCircuit,
  scanDiffBundle,
  renderBundleScan,
  runCrossValidation,
  repairResultWithModel,
  l1QuickSurfaces,
  prepareReviewInputs,
  enforceRoundLimit,
  readAcceptedBy,
  trustedCommentsFor,
  reviewCommentMarker,
};
