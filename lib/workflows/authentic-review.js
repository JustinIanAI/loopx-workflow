'use strict';
/**
 * authentic-review.js — Feature 5: authentic-review-pipeline（薄编排器）
 *
 * 第三方评审报告严格使用 LoopX 原生 `pr-review` 能力约束，杜绝手写 5-Block 模板：
 *   1. `loopx pr-review --target-exact-head N@HEAD --format json` 拉取原生评审包
 *      （review_template / review_plan / evidence_commands / motivation）。
 *   2. 该评审包内的 review_template 即 PR #7545 原生五段式
 *      （动机 / 改动思路 / 具体改动 / 对主干的风险 / 我的整体评价），
 *      其 agent_instruction + 字数下限即为约束第三方模型的"提示词"——我们原样透传，不重写。
 *   3. 模型按原生五段式产出 review_body + verdict + findings。
 *   4. `loopx pr-review --check-result` 跑原生 check_review_body 做硬门禁。
 *   5. 仅当原生 check-result 返回 `ok === true` 才发布；原生 review_template 不可用时
 *      直接 fail-closed（禁止自造降级版式），证据完整度（approval_blockers）不足时诚实标注。
 *   6. 评审结果缓存落盘 `<REPO_ROOT>/.loopx/cache/reviews/<pr>@<head>.json`（D2 可丢弃缓存）。
 *
 * ADR-0034 / KR4-Wave 1B：本文件只保留"拿包 → 组提示词 → 跑阶段 → 原生校验 → 发布"的
 * 编排与模块装配；状态机/锁/收据/提示词/正文/缓存/模型子进程/分包并发/归一化
 * 全部下沉 `lib/review/*`，禁止第二套实现。
 *
 * Contract: specs/features/authentic-review-pipeline/04-contract.md
 */

const fs = require('node:fs');
const path = require('node:path');

const { buildEvidenceGraph } = require('./evidence-builder');
const { resolveRepoRoot, createRunDir, resolveLoopxExecutable } = require('../paths');

const { TIMEOUT_MS, MAX_TIMEOUT_MS, BUDGET_MS, MAX_TOTAL_ATTEMPTS, resolveMaxTotalMs } = require('../review/budget');
const { sh, sleepSync } = require('../review/shell');
const { parseArgs, REVIEW_CLI_HELP } = require('../review/cli');
const packetMod = require('../review/packet');
const cacheStore = require('../review/cache-store');
const stateKernel = require('../review/state-kernel');
const modelRunner = require('../review/model-runner');
const promptBuilder = require('../review/prompt-builder');
const bodyFormat = require('../review/body-format');
const coverage = require('../review/coverage');
const receiptStore = require('../review/receipt-store');
const prBody = require('../review/pr-body');
const resultNormalizer = require('../review/result-normalizer');
const bundledRunner = require('../review/bundled-runner');
const nativeCheck = require('../review/native-check');
const pipelineSteps = require('../review/pipeline-steps');
const hostDelegation = require('../review/host-delegation');
const verifyFixes = require('../review/verify-fixes');

const { THROTTLE, throttleRemainingMs, backoffGhExec, persistReviewArtifact } = cacheStore;
const { runStageWithState, reviewStateDir, appendPipelineLog } = stateKernel;
const { resolveReviewRuntimeSelection, runReviewAgent, reviewAgentArgs, declaredModelFamily } = modelRunner;
const { materializeReviewSandbox, formatArtifactManifest, buildNativePrompt } = promptBuilder;
const { resolveReviewerDeclaration } = bodyFormat;
const { localGateAnchor, readReviewGateReceipt, buildSkippedValidation } = receiptStore;
const { generatePrBodyText } = prBody;
const { normalizeResult, precheckResult } = resultNormalizer;
const { planBundles, runBundledScan, reviewIdleTimeoutMs, microRepairLoop } = bundledRunner;
const { runNativeCheckResult } = nativeCheck;
const {
  writePromptArtifact, executeStage1, runStage2ForReview, assembleReviewBody,
  tryIdempotentShortCircuit, scanDiffBundle, renderBundleScan, runCrossValidation,
  repairResultWithModel, l1QuickSurfaces, prepareReviewInputs, readAcceptedBy, trustedCommentsFor,
} = pipelineSteps;


class ExitSignal extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.code = code;
  }
}

async function runAuthenticReview(argv = [], opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const runEnv = opts.env ? { ...opts.env } : { ...process.env };
  const out = (line) => {
    const text = `${line}\n`;
    if (typeof opts.stdout === 'function') opts.stdout(text);
    else process.stdout.write(text);
  };
  const err = (line) => {
    const text = `${line}\n`;
    if (typeof opts.stderr === 'function') opts.stderr(text);
    else process.stderr.write(text);
  };
  const exit = (code) => { throw new ExitSignal(code); };

  try {
    const o = parseArgs(['node', 'authentic-review.js', ...argv], { exit, err });
    if (o.help) {
      out(REVIEW_CLI_HELP);
      return 0;
    }

    let runtimeSelection;
    try {
      const cliSelection = { env: runEnv };
      if (Object.prototype.hasOwnProperty.call(o, 'model')) cliSelection.model = o.model;
      if (Object.prototype.hasOwnProperty.call(o, 'reasoningEffort')) cliSelection.reasoningEffort = o.reasoningEffort;
      runtimeSelection = resolveReviewRuntimeSelection(cliSelection);
    } catch (e) {
      err(e && e.message ? e.message : String(e));
      return 1;
    }

    // PR 提交版式预览（对齐 PR #7545 双语 4-Part）
    const repoRoot = resolveRepoRoot(cwd);
    if (o.generatePrBody) {
      const body = generatePrBodyText(o, repoRoot);
      if (o.outputFile) fs.writeFileSync(o.outputFile, body);
      else out(body);
      return 0;
    }

    if (!o.pr || !o.repo) {
      err('usage: authentic-review.js --pr N --repo owner/name [--feature f] [--packet-file f] [--cross-validate] [--rebuild-body] [--agent-bin bin] [--force-recheck]');
      return 2;
    }
    const feature = o.feature || '';

    // --- 0. T1 head-oid 幂等（仅在编排器显式开启 REVIEW_SHORTCIRCUIT=1 时生效；
    //      只认同 head，跨 head 复用会把旧 head 结论当新 head 发布（fail-open）。
    //      --force-recheck 显式绕过。
    let head;
    try {
      head = packetMod.prView(o.repo, o.pr);
    } catch (e) {
      err(`[BLOCKED] ${e.message}`);
      return 1;
    }
    const headOid = head.headRefOid;
    // Issue #176 B3 / PR #210 F4：精确 HEAD 的 check-runs 端点（不是分支级
    // `gh pr checks`），并按 head_sha 过滤；替身载荷显式 unavailable，真实读取失败 fail-closed。
    const checksRun = sh('gh', ['api', '--paginate', '--slurp', `repos/${o.repo}/commits/${headOid}/check-runs?per_page=100`]);
    verifyFixes.checkStandaloneCi({
      fetchChecks: () => verifyFixes.classifyCheckRunsPayload(checksRun, headOid),
      allowPendingCi: Boolean(o.allowPendingCi),
      log: (m) => err(m),
      exit,
    });
    if (runEnv.REVIEW_KEEP_PROMPT === '1') {
      runEnv.LOOPX_KEEP_TMP = '1';
    }
    const runDir = createRunDir(`review-pr${o.pr}`, repoRoot, runEnv);

    let loopxResolved = null;
    let packet = null;
    let pkt = null;
    let policy = null;
    const ensureNativePacket = () => {
      if (packet && pkt && policy && loopxResolved) return;
      loopxResolved = resolveLoopxExecutable(runEnv);
      if (!loopxResolved.ok) {
        err(`[BLOCKED] ${loopxResolved.error}`);
        exit(1);
      }
      out(`[i] loopx executable: ${loopxResolved.bin} (${loopxResolved.source})`);
      try {
        packet = packetMod.fetchPacket(o.repo, o.pr, headOid, o.packetFile, loopxResolved.bin);
      } catch (e) {
        err(`[NATIVE_UNAVAILABLE] ${e.message}`);
        err('[NOT_VERIFIED] 无法获取 LoopX 原生评审包（review_template 是唯一格式权威），禁止发布自造降级报告。');
        exit(1);
      }
      pkt = packetMod.extractPacketReview(packet, o.pr, headOid);
      if (!pkt.hasNativeTemplate) {
        err('[NOT_VERIFIED] 原生评审包未提供 review_template，禁止发布自造版式报告。');
        exit(1);
      }
      policy = packetMod.resolveReviewPolicyRevision({
        packet, pr: o.pr, headOid, loopxBin: loopxResolved.bin, env: runEnv,
      });
      if (!policy.ok) {
        err(`[NOT_VERIFIED] ${policy.error}`);
        exit(1);
      }
    };

    const shortCircuit = runEnv.REVIEW_SHORTCIRCUIT === '1' || THROTTLE.shortCircuit;
    const debounceSeconds = parseInt(runEnv.REVIEW_DEBOUNCE_SECONDS || String(THROTTLE.debounceSeconds || 60), 10);
    if (!o.forceRecheck && shortCircuit) {
      const handled = await tryIdempotentShortCircuit({
        o, headOid, repoRoot, runDir, ensureNativePacket,
        getPacket: () => packet,
        getPolicy: () => policy,
        getLoopxBin: () => loopxResolved.bin,
      });
      if (handled) return 0;
      // T3 客户端节流：同一 PR 的完整管线执行间隔不足 debounceSeconds 时合并突发（有界等待）。
      const waitMs = throttleRemainingMs(o.pr, repoRoot);
      if (waitMs > 0) {
        out(`[THROTTLE] 距该 PR 上次完整评审不足 ${debounceSeconds}s，合并突发：等待 ${Math.ceil(waitMs / 1000)}s 后再执行（上限 ${debounceSeconds}s）。`);
        sleepSync(waitMs);
      }
    }

    // --- 1. 取原生评审包（若缓存重验阶段未拉取则在此拉取）---
    ensureNativePacket();

    let diff;
    try {
      if (o.diffFile) {
        if (!fs.existsSync(o.diffFile)) {
          err(`[BLOCKED] --diff-file 不存在或不可读: ${o.diffFile}`);
          return 1;
        }
        const localHead = sh('git', ['-C', repoRoot, 'rev-parse', 'HEAD']).stdout.trim();
        if (!localHead || localHead.toLowerCase() !== String(headOid).toLowerCase()) {
          err(`[BLOCKED] --diff-file 要求本地 HEAD 与被审 head 一致（local=${localHead || '-'} reviewed=${headOid}）`);
          return 1;
        }
        diff = fs.readFileSync(o.diffFile, 'utf8');
        out(`[i] 审查 diff 使用本地文件，不读取 GitHub PR diff: ${o.diffFile}`);
      } else {
        diff = packetMod.prDiff(o.repo, o.pr);
      }
    } catch (e) {
      err(`[BLOCKED] ${e.message}`);
      return 1;
    }
    out('[i] 评审模式: LoopX 原生 review_template 驱动');
    out(`[i] review_policy_revision: ${policy.revision} (${policy.source})`);

    // --- 2b. P1：大 diff（>40KB 且 ≥2 个 L1-Quick 表面）分包并发主机扫描 + 空闲看门狗。
    //      只做确定性主机事实/规则扫描（不额外调模型、不改审查结论），产物进只读沙箱。
    const bundlePlan = planBundles({ diff, surfaces: l1QuickSurfaces() });
    let extraArtifacts = {};
    if (bundlePlan.bundled) {
      const idleTimeoutMs = reviewIdleTimeoutMs();
      const scanned = await runBundledScan({
        bundles: bundlePlan.bundles,
        idleTimeoutMs,
        runBundle: async (bundle, { beat }) => scanDiffBundle(bundle, { beat }),
        onIdle: (bundle) => err(`[BUNDLE-IDLE] ${bundle.id} 超过 ${idleTimeoutMs}ms 无进展，按失败处理。`),
      });
      if (!scanned.ok) {
        appendPipelineLog(repoRoot, o.pr, `stage=bundles event=failed error_class=${scanned.error} detail="${String(scanned.error_detail || '').replace(/"/g, "'").slice(0, 200)}" retryable=false`);
        err(`[NOT_VERIFIED] 分包扫描失败（${scanned.error} bundle=${scanned.bundleId}）：${scanned.error_detail}`);
        return 1;
      }
      out(`[i] 大 diff 分包并发扫描：${bundlePlan.bundles.length} 包 / ${bundlePlan.bytes} bytes / ${bundlePlan.surfaces} 个表面（idle=${idleTimeoutMs}ms）。`);
      extraArtifacts = { 'bundle-scan.md': renderBundleScan(scanned.results), 'diff-index.md': bundlePlan.diff_index };
    }

    // --- 2/3. 证据命令、远端 checks、四门禁投影、carryover 与原生提示词 ---
    // R2-F2：verify 模式的轮次/周期/manifest/核销基线只信任 accepted_by 本人评论。
    const verifyAcceptedBy = o.verifyFixes ? readAcceptedBy(repoRoot) : '';
    const prepared = prepareReviewInputs({
      o, repoRoot, head: trustedCommentsFor(head, verifyAcceptedBy), headOid, runDir, pkt, packet, diff, extraArtifacts,
    });
    const { evidenceText, sandboxEntries, priorEntries, validation, headAnchor, priorFindings } = prepared;
    let prompt = prepared.prompt;
    if (o.verifyFixes) prompt += `\n\n${promptBuilder.verifyFixesInstruction()}`;

    // --- 4. 跑真实模型审查（default-off：仅显式 CLI/env 才附加 -m/--model 与 reasoning effort）---
    const primaryAgent = o.agentBin || runEnv.REVIEW_AGENT_BIN || 'codex';
    const stage1PromptFile = writePromptArtifact(runDir, o.pr, headOid, prompt, 'stage1');
    out(`[i] 阶段 1 评审提示词已写入沙箱文件: ${stage1PromptFile} (通过 stdin 流式传入 ${primaryAgent})`);
    const { modelOut, salvageNotes } = await executeStage1({
      repoRoot, pr: o.pr, prompt, primaryAgent, runDir, diff, runtimeSelection, headOid,
      force: Boolean(o.forceRecheck),
    });

    let verdict = modelOut.verdict;
    const findings = modelOut.findings;
    // 声明来源由宿主运行时裁决，不信任模型自报的 runtime_reported（原生 reviewer_declaration 契约）。
    const configuredModel = primaryAgent.includes('claude') ? null : packetMod.readConfiguredReviewModel();
    const reviewer = resolveReviewerDeclaration(packet, modelOut, primaryAgent, configuredModel, runtimeSelection.model);
    out(`[i] Reviewer 声明: ${reviewer.declaration_source} · model=${reviewer.declared_model} · provider=${reviewer.declared_provider}`);

    // 模型若携带 headOid 且与当前 PR head 不一致 -> 视为 head 漂移，fail-closed（INV2）
    if (modelOut.headOid && modelOut.headOid !== headOid) {
      appendPipelineLog(repoRoot, o.pr, `stage=stage1 event=failed error_class=HEAD_DRIFT detail="model reviewed ${modelOut.headOid} current ${headOid}" retryable=false`);
      err(`[HEAD DRIFT] model reviewed ${modelOut.headOid} vs current ${headOid}; re-review required, not publishing.`);
      return 1;
    }

    // INV4 carryover 裁决：模型必须逐条给出 fixed/reproducible/obsolete；缺失即 fail-closed。
    const carryover = packetMod.normalizeCarryover(modelOut.carryover, priorFindings);
    if (priorFindings.length && !carryover) {
      err('[NOT_VERIFIED] 存在上轮 findings，但模型未逐条输出 carryover status（fixed/reproducible/obsolete）；拒绝发布。');
      return 1;
    }
    if (carryover.some(c => c.status === 'reproducible') && verdict === 'APPROVE') {
      out('[CAPPED] unresolved reproducible carryover -> verdict capped at REQUEST_CHANGES (INV4)');
      verdict = 'REQUEST_CHANGES';
    }
    // ADR-0026 决策 2：P3 只记录一次，不阻塞、不跨轮继承。
    const blockingFindings = findings.filter(f => ['P0', 'P1', 'P2'].includes(f.severity));
    const p3Findings = findings.filter(f => f.severity === 'P3');
    // 只有“模型确实给出了非空 finding，且全部是 P3”时才允许改判；
    // findings 为空但模型因证据不完整给 REQUEST_CHANGES 时必须保留原裁决。
    if (verdict === 'REQUEST_CHANGES'
        && p3Findings.length > 0
        && findings.length === p3Findings.length
        && blockingFindings.length === 0
        && !carryover.some(c => c.status === 'reproducible')) {
      verdict = 'APPROVE';
      out('[P3] 仅剩非阻塞建议 -> verdict APPROVE（ADR-0026）。');
    }
    const syncCov = enforceSyncCoverageGate({
      pr: o.pr, headOid, diff,
      priorCommentBodies: (head && Array.isArray(head.comments)) ? head.comments.map((c) => String((c && c.body) || '')) : [],
      verdict,
      coveredUnits: Array.isArray(modelOut && modelOut.covered_units) ? modelOut.covered_units : null,
      openFindingUnits: priorFindings.map((f) => f && f.file).filter(Boolean),
    });
    if (!syncCov.gate.allowed) {
      out(`[CAPPED] approval_gap=${syncCov.gate.approval_gap} > 0 (${syncCov.gate.uncovered_units.join(', ')}) -> verdict capped at REQUEST_CHANGES (ADR-0026 r4)`);
      verdict = 'REQUEST_CHANGES';
    }

    // --- 5. 确定 review_body：严格使用模型产出的原生五段式正文（禁止自造降级正文）---
    if (!modelOut.review_body || !modelOut.review_body.trim()) {
      err('[NOT_VERIFIED] 原生模型输出缺少 review_body；禁止自造降级正文发布。');
      return 1;
    }
    let mergedModelEvidence = modelOut.evidence && typeof modelOut.evidence === 'object'
      ? { ...modelOut.evidence }
      : null;
    let autoEvidence = buildEvidenceGraph({
      contract: pkt.evidenceContract || {},
      plan: pkt.reviewPlan || {},
      diff, headOid, pr: o.pr, motivation: pkt.motivation, validation,
      modelEvidence: mergedModelEvidence,
      repoRoot,
      headAnchored: headAnchor.match,
      runNodeTest: null,
    });
    receiptStore.refuseIncompleteHostObservation(autoEvidence, repoRoot, o.pr, headOid);

    // ADR-0013 阶段 2（两阶段解耦）：APPROVE 但仍有未对齐的判断类证据行时，
    // 基于阶段 1 评审报告 + 文件清单做轻量定向结构化抽取，再由主机重跑 buildEvidenceGraph。
    const stage2 = await runStage2ForReview({
      repoRoot, pr: o.pr, head, headOid, pkt, runDir, diff, evidenceText, validation,
      sandboxEntries, priorEntries, runtimeSelection, primaryAgent, verdict, modelOut,
      autoEvidence, mergedModelEvidence, salvageNotes,
    });
    autoEvidence = stage2.autoEvidence;

    let reviewBody = assembleReviewBody({
      pr: o.pr, headOid, verdict, modelOut, autoEvidence, carryover, priorFindings,
      pkt, reviewer, salvageNotes, p3Findings, blockingFindings,
    });

    // --- 6. INV2: head drift 复核 ---
    let headNow;
    try { headNow = packetMod.prView(o.repo, o.pr); } catch (e) { err(`[BLOCKED] ${e.message}`); return 1; }
    if (headNow.headRefOid !== headOid) {
      appendPipelineLog(repoRoot, o.pr, `stage=head-check event=failed error_class=HEAD_DRIFT detail="head moved ${headOid} -> ${headNow.headRefOid}" retryable=false`);
      err(`[HEAD DRIFT] head moved ${headOid} -> ${headNow.headRefOid}; re-review required, not publishing.`);
      return 1;
    }

    // --- 6b. 可选交叉核验（--cross-validate）：用第二模型复跑同一提示词，标注分歧 ---
    if (o.crossValidate) {
      reviewBody = await runCrossValidation({
        repoRoot, pr: o.pr, prompt, primaryAgent, runDir, diff, headOid,
        force: Boolean(o.forceRecheck), verdict, findings, reviewBody,
      });
    }

    // --- 7. 原生 check-result 硬门禁（ok=true 才允许发布）+ CHECK_RESULT_REJECTED 微修回环 ---
    {
      const packetPath = o.packetFile && fs.existsSync(o.packetFile)
        ? o.packetFile
        : runDir.file('packet.json');
      if (!o.packetFile) fs.writeFileSync(packetPath, JSON.stringify(packet, null, 2));

      const evidence = Object.keys(autoEvidence).length ? autoEvidence : { problem_context: { status: 'unverified' } };
      const resultPath = runDir.file('result.json');
      const buildResultFile = () => ({
        schema_version: 'pull_request_review_result_v1',
        review_policy_revision: policy.revision,
        target_exact_head: `${o.pr}@${headOid.toLowerCase()}`,
        evidence, findings, verdict, review_body: reviewBody,
        reviewer: {
          actor_kind: reviewer.actor_kind || 'model_agent',
          declaration_source: reviewer.declaration_source,
          declared_model: reviewer.declared_model,
          declared_provider: reviewer.declared_provider,
          ...(reviewer.declaration_source === 'runtime_reported'
            ? { declared_reasoning_effort: reviewer.declared_reasoning_effort, execution_observation_id: reviewer.execution_observation_id }
            : {}),
        },
      });
      let lastCheck = null;
      // P1/P2-5：发布前先做主机归一化（与 loopx 2.4.4 result_check.py 对齐），再交原生裁决。
      // 同一份 payload 只跑一次原生 check-result（微修回环的首轮复核复用上面的结果）。
      let checkedPayload = null;
      let checkedResult = null;
      const checkOnce = (result) => {
        const fingerprint = JSON.stringify(result);
        if (checkedPayload === fingerprint && checkedResult) {
          lastCheck = checkedResult.report;
          return checkedResult.verdict;
        }
        fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
        lastCheck = runNativeCheckResult(resultPath, packetPath, loopxResolved.bin);
        const errors = (lastCheck.parsed && Array.isArray(lastCheck.parsed.errors)) ? lastCheck.parsed.errors : [];
        const verdictOfCheck = { ok: Boolean(lastCheck.parsed && lastCheck.parsed.ok === true), errors };
        checkedPayload = fingerprint;
        checkedResult = { report: lastCheck, verdict: verdictOfCheck };
        return verdictOfCheck;
      };
      let payload = normalizeResult(buildResultFile()).result;
      let checked = checkOnce(payload);

      // LoopX verdict policy：存在 approval_blockers（如 unverified 必填证据、unresolved 验证失败，
      // 或 rev28 机制效果评估 blocking verdict/decision）时，APPROVE 与证据矛盾（approval_contradicts_evidence），封顶为 REQUEST_CHANGES 并重校验。
      if (!checked.ok && verdict === 'APPROVE' && checked.errors.includes('approval_contradicts_evidence')) {
        out('[CAPPED] 审批与证据冲突 (approval_contradicts_evidence)，封顶为 REQUEST_CHANGES 并重校验；blockers=' + JSON.stringify((lastCheck.parsed && lastCheck.parsed.approval_blockers) || []));
        verdict = 'REQUEST_CHANGES';
        reviewBody = bodyFormat.capVerdictInBody(reviewBody, { authorOwned: pkt.authorOwned, approvalBlockers: lastCheck.parsed && lastCheck.parsed.approval_blockers });
        payload = normalizeResult(buildResultFile()).result;
        checked = checkOnce(payload);
      }

      // 本地预检（P2-5 同语义）：只诊断并驱动微修，原生 check-result 仍是唯一裁决。
      const pre = precheckResult({ result: payload, packet, reviewBody: payload.review_body, priorFindings });
      if (!pre.ok) {
        out(`[i] 本地预检发现 ${pre.missing_or_invalid_keys.length} 项结构问题（原生 check-result 为唯一裁决）：${pre.missing_or_invalid_keys.slice(0, 8).map(k => `${k.path}:${k.reason}`).join('; ')}`);
      }

      // CHECK_RESULT_REJECTED：APPROVE / REQUEST_CHANGES 都覆盖，最多 1 轮 low-effort 极窄补齐。
      const loop = await microRepairLoop({
        initialResult: payload,
        checkResult: async (result) => checkOnce(result),
        repair: (args) => repairResultWithModel({ ...args, pr: o.pr, headOid, primaryAgent, runDir, diff, runtimeSelection, verdict }),
        maxRounds: 1,
        effort: 'low',
      });
      payload = loop.result || payload;
      const check = lastCheck;
      const fmt = bodyFormat.bodyFormatPasses(check);
      verdict = payload.verdict || verdict;
      reviewBody = payload.review_body || reviewBody;

      const reportOut = runDir.file('check-result.json');
      fs.writeFileSync(reportOut, check.raw || JSON.stringify(check, null, 2));
      if (check.parsed) {
        out(`[✓] loopx pr-review --check-result: ok=${check.parsed.ok} approval_consistent=${check.parsed.approval_consistent}`);
        if (Array.isArray(check.parsed.approval_blockers) && check.parsed.approval_blockers.length) {
          out(`[i] 原生 approval_blockers（审批与证据冲突，blocker 明细见下）：\n  - ${check.parsed.approval_blockers.join('\n  - ')}`);
        }
      } else if (check.raw) {
        out(`[i] check-result 原始输出：\n${check.raw.slice(0, 800)}`);
      }
      if (!fmt.pass) {
        appendPipelineLog(repoRoot, o.pr, `stage=check-result event=failed error_class=CHECK_RESULT_REJECTED detail="${String(fmt.reason || '').replace(/"/g, "'").slice(0, 200)}" retryable=false`);
        err(`[NOT_VERIFIED] 原生 check-result 未通过，拒绝发布： ${fmt.reason}`);
        return 1;
      }
      out('[✓] 原生五段式格式/声明校验通过（动机/思路/具体改动/风险/评价 + English verdict + Reviewer 行 + declaration）。');
      // 发布：完整管线默认直接 gh pr comment（与改造前一致）；REVIEW_UPSERT_PUBLISH=1 时走 upsert。
      // 发布/幂等检索统一复用 host-delegation 共享底座（--paginate 全量评论 + marker upsert），禁止第二套实现。
      if (o.noPublish) {
        const reportPath = path.join(repoRoot, '.loopx', 'tmp', `local-review-${o.pr}-${String(headOid).slice(0, 10)}.md`);
        fs.mkdirSync(path.dirname(reportPath), { recursive: true });
        fs.writeFileSync(reportPath, reviewBody);
        out(`[LOCAL] verdict=${verdict}`);
        out(`[LOCAL] 未发布到 GitHub，不计审查轮次。报告: ${reportPath}`);
        return 0;
      }
      const useUpsert = runEnv.REVIEW_UPSERT_PUBLISH === '1';
      let published;
      if (o.verifyFixes) {
        // F1：verify 模式绝不发布普通 review 评论。先解析当前精确 HEAD 的严格
        // change-quality 收据，再由 publishStandaloneVerifyMarker 完成核销评估并
        // 只发布/更新 review-verify（同 HEAD upsert）；失败即 exit 1。
        const receiptRun = sh(loopxResolved.bin, ['change-quality', 'verify', '--goal-id', String(o.goalId || ''), '--repo-path', repoRoot, '--format', 'json'], 120000);
        let receiptPayload = null;
        try { receiptPayload = JSON.parse(receiptRun.stdout); } catch (_) { receiptPayload = null; }
        const receipt = verifyFixes.parseStrictReceiptPayload(receiptPayload, headOid);
        if (!receipt.ok) {
          err(`[NOT_VERIFIED] 当前精确 HEAD 缺少有效严格 change-quality 收据（${receipt.code}）；禁止发布 review-verify。`);
          return 1;
        }
        let vfComments = [];
        const ghExec = (args) => sh('gh', args);
        const vf = verifyFixes.publishStandaloneVerifyMarker({
          pr: o.pr, head: headOid, verdict, receiptId: receipt.receiptId,
          findings, priorFindings, carryover,
          // R2-F1：REST issues/comments（数字 ID）+ accepted_by 过滤 + 剥离围栏块匹配。
          loadComments: () => { vfComments = verifyFixes.readRestComments(ghExec, o.repo, o.pr, verifyAcceptedBy); if (!vfComments) throw new Error('无法读取 REST PR 评论'); return vfComments.map((c) => c.body); },
          findExistingComment: () => verifyFixes.findNumericVerifyComment(vfComments, o.pr, headOid, verifyAcceptedBy),
          postComment: (body) => { const r = sh('gh', ['pr', 'comment', String(o.pr), '--repo', o.repo, '--body-file', '-'], 120000, undefined, body); return { ok: r.status === 0, stderr: r.stderr }; },
          patchComment: (id, body) => { const r = sh('gh', ['api', '--method', 'PATCH', `repos/${o.repo}/issues/comments/${id}`, '--input', '-'], 120000, undefined, JSON.stringify({ body })); return { ok: r.status === 0, stderr: r.stderr }; },
          log: (m) => err(m),
          exit,
        });
        if (!vf.published) return 1;
        published = { ok: true, commentId: null, mode: vf.updated ? 'upsert' : 'create' };
      } else {
        published = hostDelegation.publishReviewComment({
          repo: o.repo, pr: o.pr, headOid, body: coverage.withCoverageMarker(reviewBody, syncCov.coverageState),
          mode: useUpsert ? 'upsert' : 'create',
          exec: backoffGhExec,
        });
        if (!published || published.ok === false) {
          err(`[BLOCKED] 评审发布失败: ${String((published && published.error) || 'unknown').slice(0, 300)}`);
          return 1;
        }
        if (!useUpsert) out(String(reviewBody).replace(/\s+$/g, ''));
        out(`[✓] 原生五段式第三方评审报告已发布至 PR #${o.pr}（head ${String(headOid).slice(0, 10)}，mode=${published.mode}）。`);
      }
      persistReviewArtifact({
        pr: o.pr, headOid, verdict, reviewBody, findings: payload.findings || findings, reviewer,
        nativeCheck: check.parsed || null,
        published: { commentId: published.commentId, headOid: headOid.toLowerCase(), mode: published.mode },
        resultPayload: payload,
        repoRoot,
      });
    }

    // --- 9. 可选：用胶囊重建 PR body ---
    if (o.rebuildBody) {
      const body = prBody.buildBody(feature, diff, repoRoot);
      out(body);
      const ed = sh('gh', ['pr', 'edit', String(o.pr), '--repo', o.repo, '--body-file', '-'], 120000, undefined, body);
      if (ed.status !== 0) {
        err(`[BLOCKED] gh pr edit failed: ${(ed.stderr || ed.stdout || '').slice(0, 200)}`);
        return 1;
      }
      out('[✓] PR body rebuilt from capsule (missing assets marked NOT_PROVIDED).');
    }

    // 成功路径沿用既有不变式：本次运行临时目录零残留。
    // 只清理本次进程自己的状态目录（pid 子目录），绝不删除共享父目录。
    if (runEnv.LOOPX_KEEP_TMP !== '1') {
      const stateDir = reviewStateDir(repoRoot, o.pr);
      try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
      try { fs.rmdirSync(path.dirname(stateDir)); } catch (_) { /* ignore */ }
    }
    out(`\n[PASSED] Authentic review pipeline complete (verdict=${verdict}).`);
    return 0;
  } catch (e) {
    if (e instanceof ExitSignal) return e.code;
    throw e;
  }
}

async function main() {
  const code = await runAuthenticReview(process.argv.slice(2), { cwd: process.cwd(), env: process.env });
  process.exit(code);
}

// ADR-0017 Stage 1 起 main 为 async：入口统一收口 rejection，避免未捕获拒绝以崩溃栈退出
// 而丢失 [NOT_VERIFIED] 诊断标记。收口逻辑可注入 exit/log，供回归用例直接驱动。
function runEntry(mainFn, { exit = (code) => process.exit(code), log = console.error } = {}) {
  return Promise.resolve()
    .then(mainFn)
    .catch((err) => {
      log(`[NOT_VERIFIED] authentic review pipeline aborted: ${err && err.message ? err.message : String(err)}`);
      exit(1);
    });
}

/**
 * Shared synchronous coverage gate (ADR-0026 r4 / AC-S2-2): ensures a prior
 * host-delegation REQUEST_CHANGES early exit cannot be bypassed by switching to
 * synchronous `authentic-review.js`.
 */
function enforceSyncCoverageGate({ pr, headOid, baseOid = '', diff, priorCommentBodies = [], verdict, coveredUnits = null, openFindingUnits = [] }) {
  const priorCov = coverage.latestPriorCoverage(priorCommentBodies, headOid);
  const universeUnits = coverage.extractUniverseUnits(diff);
  const effectiveCovered = Array.isArray(coveredUnits)
    ? coveredUnits
    : (priorCov && Array.isArray(priorCov.uncovered_units) && priorCov.uncovered_units.length ? [] : (String(verdict || '').toUpperCase() === 'APPROVE' ? universeUnits : []));
  const coverageState = coverage.computeCoverageState({
    pr, headOid, baseOid, universeUnits, priorCoverage: priorCov, openFindingUnits, coveredThisRound: effectiveCovered,
  });
  return { coverageState, gate: coverage.enforceCoverageGate({ verdict, coverageState }) };
}

module.exports = {
  // 正文 / 提示词
  finalizeReviewBody: bodyFormat.finalizeReviewBody, buildNativePrompt,
  enforceSyncCoverageGate,
  buildStage2Prompt: promptBuilder.buildStage2Prompt,
  formatEvidenceRequirementsForPrompt: promptBuilder.formatEvidenceRequirementsForPrompt,
  capVerdictInBody: bodyFormat.capVerdictInBody, runReviewAgent,
  // 预算
  TIMEOUT_MS, MAX_TIMEOUT_MS, BUDGET_MS,
  // 模型子进程 / 沙箱
  reviewAgentArgs, materializeReviewSandbox, formatArtifactManifest,
  assertCompactStdin: promptBuilder.assertCompactStdin,
  hostOutputTruncated: promptBuilder.hostOutputTruncated,
  stdinByteLimit: promptBuilder.stdinByteLimit,
  // 评审包 / 策略 / 入口
  parsePolicyRevision: packetMod.parsePolicyRevision, resolveLoopxExecutable,
  resolveReviewPolicyRevision: packetMod.resolveReviewPolicyRevision,
  runEntry, main, runAuthenticReview,
  // 门禁 / 收据
  isolatedGateEnv: receiptStore.isolatedGateEnv, gates: receiptStore.gates,
  buildSkippedValidation, localGateAnchor, readReviewGateReceipt,
  resolveReviewReceiptRoots: receiptStore.resolveReviewReceiptRoots,
  gateReceiptFilesInStateDir: receiptStore.gateReceiptFilesInStateDir,
  projectRecordedGates: receiptStore.projectRecordedGates,
  incompleteHostObservation: receiptStore.incompleteHostObservation,
  refuseIncompleteHostObservation: receiptStore.refuseIncompleteHostObservation,
  // 运行时选择 / 声明
  resolveReviewRuntimeSelection, declaredModelFamily, resolveReviewerDeclaration,
  // 阶段状态 / 可观测性（单测直接驱动，生产路径由 main() 调用）
  runStageWithState, readStageState: stateKernel.readStageState,
  writeStageState: stateKernel.writeStageState, reviewStateDir,
  reviewStateDirForResume: stateKernel.reviewStateDirForResume,
  discoverPriorStateDir: stateKernel.discoverPriorStateDir,
  pipelineLogPath: stateKernel.pipelineLogPath, appendPipelineLog,
  classifyStageFailure: stateKernel.classifyStageFailure,
  formatStageError: stateKernel.formatStageError,
  STAGE_STATE_SCHEMA: stateKernel.STAGE_STATE_SCHEMA,
  MAX_STAGE_ATTEMPTS: stateKernel.MAX_STAGE_ATTEMPTS,
  MAX_TOTAL_ATTEMPTS, resolveMaxTotalMs,
  readPartialStageOutput: stateKernel.readPartialStageOutput,
  salvageCompleteness: stateKernel.salvageCompleteness,
  hasModelDeclaration: stateKernel.hasModelDeclaration,
  salvageDisclosureLine: bodyFormat.salvageDisclosureLine,
  appendSalvageDisclosure: bodyFormat.appendSalvageDisclosure,
  pidIsAlive: stateKernel.pidIsAlive, claimOwnerLock: stateKernel.claimOwnerLock,
  readOwnerLock: stateKernel.readOwnerLock, ownerLockPath: stateKernel.ownerLockPath,
  allocateIsolatedStateDir: stateKernel.allocateIsolatedStateDir,
};
