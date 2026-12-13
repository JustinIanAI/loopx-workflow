'use strict';
/**
 * host-delegation — 一等宿主委派协议（`--prepare` / `--submit`）。
 *
 * 设计：全部外部依赖通过 `deps` 注入，模块本身不启动模型。
 *   prepare: 预审准入 → 原生 packet → 只读工作包 → 返回 --submit 指令。
 *   submit : 草稿 → 注入主机事实 → 无损归一化 → 本地预检 → 原生 check-result
 *            → HEAD 零漂移 → 幂等 Upsert 发布 → Readback 二次校验 → 写缓存。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { normalizeResult, precheckResult } = require('./result-normalizer');
const rg = require('../review-governance');

const GENERATED_PATTERNS = [
  /(^|\/)package-lock\.json$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)npm-shrinkwrap\.json$/,
  /(^|\/)node_modules\//,
  /(^|\/)(dist|build|coverage|\.next|\.nuxt)\//,
  /\.min\.(js|css)$/,
  /\.(map)$/,
  /(^|\/)\.loopx\//,
  /(^|\/)\.git\//,
];

function headShort(headOid) {
  return String(headOid || '').toLowerCase().slice(0, 10);
}

function reviewWorkDir(repoRoot, pr, headOid) {
  return path.join(repoRoot, '.loopx', 'tmp', `review-pr${pr}-${headShort(headOid)}`);
}

function cachePathFor(repoRoot, pr, headOid) {
  return path.join(repoRoot, '.loopx', 'cache', 'reviews', `${pr}@${String(headOid).toLowerCase()}.json`);
}

function reviewMarker(pr, headOid) {
  return `<!-- loopx-flow:review:${pr}@${String(headOid).toLowerCase()} -->`;
}

/** 幂等补齐本 head 的 review marker（Mode A/B 发布前统一调用）。 */
function withReviewMarker(body, pr, headOid) {
  const text = String(body || '');
  const marker = reviewMarker(pr, headOid);
  return text.includes(marker) ? text : `${text.replace(/\s+$/, '')}\n\n${marker}`;
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function matchPacketPr(packet, pr, headOid) {
  const prs = packet && Array.isArray(packet.pull_requests) ? packet.pull_requests : [];
  const target = `${pr}@${String(headOid).toLowerCase()}`;
  return prs.find((p) => p && `${p.number}@${String(p.head_oid || '').toLowerCase()}` === target) || null;
}

/** `pull_requests[0].review_action_kind === null` 表示无新动作（已存在有效同 head 结论）。 */
function isNoActionPacket(packet, pr, headOid) {
  const entry = matchPacketPr(packet, pr, headOid);
  return Boolean(entry) && entry.review_action_kind === null;
}

function splitDiffFiles(diff) {
  const files = [];
  let current = null;
  for (const line of String(diff || '').split('\n')) {
    const header = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (header) {
      if (current) files.push(current);
      current = { path: header[2], lines: [line], added: 0, removed: 0 };
      continue;
    }
    if (!current) continue;
    current.lines.push(line);
    if (line.startsWith('+') && !line.startsWith('+++')) current.added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) current.removed += 1;
  }
  if (current) files.push(current);
  return files;
}

function isGeneratedFile(file) {
  return GENERATED_PATTERNS.some((re) => re.test(String(file || '')));
}

/** 剥离生成物（锁文件、构建产物、缓存）以降噪；返回移除清单便于披露。 */
function stripGeneratedFiles(diff, parsedFiles) {
  const files = Array.isArray(parsedFiles) ? parsedFiles : splitDiffFiles(diff);
  const kept = [];
  const removed = [];
  for (const file of files) {
    if (isGeneratedFile(file.path)) removed.push(file.path);
    else kept.push(file.lines.join('\n'));
  }
  return { text: kept.join('\n'), removed };
}

/**
 * P2-7：表面归属按**最长（最具体）前缀**匹配，而不是声明顺序 first-match。
 * `syntax-and-hygiene` 的宽泛 `lib` 前缀因此不会吞掉更具体的 `review-adapter`（`lib/review`）。
 */
function surfaceForFile(file, surfaces) {
  let bestId = 'unclassified';
  let bestLen = -1;
  for (const surface of surfaces || []) {
    for (const prefix of surface.prefixes || []) {
      if (typeof prefix !== 'string' || !prefix) continue;
      if (file !== prefix && !file.startsWith(prefix)) continue;
      if (prefix.length > bestLen) { bestLen = prefix.length; bestId = surface.id; }
    }
  }
  return bestId;
}

/**
 * P3：`gh pr diff` 是 `--prepare` 里最贵的远端请求之一。原生 `evidence_commands`
 * 若包含同一 PR 的纯 `gh pr diff`（默认/`--patch` 输出与 `fetchDiff` 完全一致），
 * 直接复用已拉取的 diff 生成证据块，跳过重复请求。任何会改变输出形态的参数
 * （`--name-only`/`--stat` 等）、其他 PR 或其他 repo 一律保留原命令。
 * @param {any[]} commands @param {{pr?:number|string, repo?:string}} [opts]
 */
function partitionPrDiffEvidence(commands, { pr, repo } = {}) {
  const reusable = [];
  const nameOnly = [];
  const remaining = [];
  for (const command of Array.isArray(commands) ? commands : []) {
    if (typeof command === 'string' && isSamePrDiffCommand(command, pr, repo)) reusable.push(command);
    else if (typeof command === 'string' && isSamePrDiffNameOnlyCommand(command, pr, repo)) nameOnly.push(command);
    else remaining.push(command);
  }
  return { reusable, nameOnly, remaining };
}

/**
 * P3-2（Codex Round 3）：`gh pr diff <pr> --name-only` 的输出可由已拉取的 diff
 * 直接推导，无需第二次远端请求。只接受 `--name-only` + 可选 `--repo` + PR 号；
 * 任何其他改变输出形态的参数（`--patch` / `--stat` / `--color` 等）一律保留原命令。
 * @param {string} command @param {number|string} [pr] @param {string} [repo]
 */
function isSamePrDiffNameOnlyCommand(command, pr, repo) {
  const text = String(command || '').trim();
  const head = text.match(/^gh\s+pr\s+diff(?=\s|$)/);
  if (!head) return false;
  const tokens = text.slice(head[0].length).trim().split(/\s+/).filter(Boolean);
  let prToken = '';
  let nameOnly = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--name-only') { nameOnly = true; continue; }
    if (token === '--repo') {
      const value = tokens[i + 1] || '';
      if (value && String(value) !== String(repo || '')) return false;
      i += 1;
      continue;
    }
    if (token.startsWith('-')) return false;
    if (prToken) return false;
    prToken = token;
  }
  if (!nameOnly) return false;
  if (!prToken) return true; // 裸 `gh pr diff --name-only`：工作区当前分支就是被审 PR 分支
  const urlPr = prToken.match(/\/pull\/(\d+)/);
  return urlPr ? urlPr[1] === String(pr) : /^\d+$/.test(prToken) && prToken === String(pr);
}

function isSamePrDiffCommand(command, pr, repo) {
  const text = String(command || '').trim();
  const head = text.match(/^gh\s+pr\s+diff(?=\s|$)/);
  if (!head) return false;
  const tokens = text.slice(head[0].length).trim().split(/\s+/).filter(Boolean);
  let prToken = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--patch') continue;
    if (token === '--repo') {
      const value = tokens[i + 1] || '';
      if (value && String(value) !== String(repo || '')) return false;
      i += 1;
      continue;
    }
    if (token.startsWith('-')) return false;
    if (prToken) return false;
    prToken = token;
  }
  if (!prToken) return true; // 裸 `gh pr diff`：工作区当前分支就是被审 PR 分支
  const urlPr = prToken.match(/\/pull\/(\d+)/);
  return urlPr ? urlPr[1] === String(pr) : /^\d+$/.test(prToken) && prToken === String(pr);
}

/** 按 AcceptanceTree 命中表面分组 + 变更行索引。 */
function buildDiffIndex({ diff, surfaces, parsedFiles }) {
  const files = Array.isArray(parsedFiles) ? parsedFiles : splitDiffFiles(diff);
  const groups = new Map();
  for (const file of files) {
    const id = surfaceForFile(file.path, surfaces);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(file);
  }
  const rows = [];
  rows.push('# Diff Index', '');
  for (const [id, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const added = list.reduce((n, f) => n + f.added, 0);
    const removed = list.reduce((n, f) => n + f.removed, 0);
    rows.push(`## ${id} (+${added}/-${removed}, ${list.length} files)`, '');
    for (const file of list) {
      rows.push(`- \`${file.path}\` (+${file.added}/-${file.removed})`);
    }
    rows.push('');
  }
  if (!files.length) rows.push('(no file changes)');
  return `${rows.join('\n').replace(/\n+$/, '')}\n`;
}

function materializeReviewWorkdir({ repoRoot, pr, headOid, packet, diff, evidenceText, gateProjection, priorFindings, surfaces }) {
  const workDir = reviewWorkDir(repoRoot, pr, headOid);
  fs.mkdirSync(workDir, { recursive: true });
  const clean = stripGeneratedFiles(diff);
  // 只解析一次 diff：剥离与索引共用同一份分片，避免大 diff 重复 split。
  const parsedFiles = splitDiffFiles(clean.text);
  const files = {
    'packet.json': JSON.stringify(packet, null, 2),
    'pr.diff': String(clean.text || ''),
    'diff-index.md': buildDiffIndex({ diff: clean.text, surfaces, parsedFiles }),
    'evidence-output.md': String(evidenceText || ''),
    'gate-projection.json': JSON.stringify(gateProjection || {}, null, 2),
    'prior-findings.json': JSON.stringify(Array.isArray(priorFindings) ? priorFindings : [], null, 2),
  };
  const written = {};
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(workDir, name);
    fs.writeFileSync(file, text, 'utf8');
    written[name] = file;
  }
  if (clean.removed.length) {
    const note = `# Removed generated files (noise)\n\n${clean.removed.map((f) => `- \`${f}\``).join('\n')}\n`;
    const file = path.join(workDir, 'generated-files.md');
    fs.writeFileSync(file, note, 'utf8');
    written['generated-files.md'] = file;
  }
  return { workDir, files: written, removed_generated: clean.removed };
}

/**
 * 单次求值包装：`--prepare` 内同一外部依赖只允许派生一次（packet / diff / surfaces /
 * git 分支解析），避免把同一条 `gh`/git 命令重复执行成真实网络与进程开销（P2-6）。
 */
function once(fn) {
  let called = false;
  let value;
  return async () => {
    if (!called) {
      value = await fn();
      called = true;
    }
    return value;
  };
}

/**
 * @param {{repoRoot:string, pr:number|string, repo:string, headOid:string, goalId?:string,
 *          feature?:string, deps:any}} opts
 */
async function prepareReview({ repoRoot, pr, repo, headOid, goalId, feature, deps }) {
  if (!deps || typeof deps.runPreReview !== 'function' || typeof deps.fetchPacket !== 'function') {
    throw new Error('prepareReview requires deps.runPreReview and deps.fetchPacket');
  }
  const pre = await deps.runPreReview();
  if (!pre || pre.ok !== true) {
    return {
      status: 'blocked',
      stage: 'pre_review',
      violations: (pre && pre.violations) || [],
      files: {},
    };
  }
  const fetchPacketOnce = once(() => deps.fetchPacket());
  const packet = await fetchPacketOnce();
  if (!packet || typeof packet !== 'object') {
    return { status: 'blocked', stage: 'packet', violations: ['packet unavailable'], files: {} };
  }
  if (isNoActionPacket(packet, pr, headOid)) {
    return {
      status: 'no_action_needed',
      pr: Number(pr),
      head_oid: String(headOid).toLowerCase(),
      review_action_kind: null,
      native: 'no-action',
      files: {},
    };
  }
  const entry = matchPacketPr(packet, pr, headOid);
  if (!entry) {
    return { status: 'blocked', stage: 'packet', violations: [`no packet entry for ${pr}@${headOid}`], files: {} };
  }
  const fetchDiffOnce = once(() => (typeof deps.fetchDiff === 'function' ? deps.fetchDiff() : ''));
  // P3：同一 PR 的 `gh pr diff` 证据命令复用下方已拉取的 diff，避免远端请求重复执行。
  const evidenceCommands = Array.isArray(entry.evidence_commands) ? entry.evidence_commands.slice() : [];
  const { reusable: reusableDiffCommands, nameOnly: reusableNameOnlyCommands, remaining: pendingEvidenceCommands } = partitionPrDiffEvidence(evidenceCommands, { pr, repo });
  const runEvidence = typeof deps.runEvidence === 'function'
    ? once(() => deps.runEvidence(pendingEvidenceCommands))
    : async () => '';
  const gateProjectionOnce = typeof deps.gateProjection === 'function'
    ? once(() => deps.gateProjection())
    : async () => null;
  const priorFindingsOnce = typeof deps.priorFindings === 'function'
    ? once(() => deps.priorFindings())
    : async () => [];
  const effective = feature || (await once(() => effectiveFeature(feature, repoRoot))());
  const surfacesOnce = typeof deps.surfaces === 'function'
    ? once(() => deps.surfaces(effective))
    : async () => [];
  const [diff, evidenceText, gateProjection, priorFindings, surfaces] = await Promise.all([
    fetchDiffOnce(), runEvidence(), gateProjectionOnce(), priorFindingsOnce(), surfacesOnce(),
  ]);
  const reusedEvidenceText = reusableDiffCommands
    .map((cmd) => `### \`${cmd}\`（复用已拉取 PR diff，跳过重复远端请求）\n\n\`\`\`\n${String(diff || '').slice(0, 6000)}\n\`\`\``)
    .join('\n\n');
  // P3-2：`--name-only` 由已拉取 diff 头部推导，避免第二次 `gh pr diff` 远端请求。
  const nameOnlyText = reusableNameOnlyCommands
    .map((cmd) => `### \`${cmd}\`（由已拉取 PR diff 推导，跳过重复远端请求）\n\n\`\`\`\n${splitDiffFiles(diff).map((f) => f.path).join('\n')}\n\`\`\``)
    .join('\n\n');
  const written = materializeReviewWorkdir({
    repoRoot, pr, headOid, packet, diff,
    evidenceText: [reusedEvidenceText, nameOnlyText, evidenceText].filter(Boolean).join('\n\n'),
    gateProjection, priorFindings, surfaces,
  });
  const draftHint = path.join(written.workDir, 'draft-result.json');
  return {
    status: 'prepared',
    pr: Number(pr),
    repo,
    head_oid: String(headOid).toLowerCase(),
    goal_id: goalId || null,
    workDir: written.workDir,
    files: written.files,
    removed_generated: written.removed_generated,
    reused_evidence_commands: reusableDiffCommands,
    reused_name_only_commands: reusableNameOnlyCommands,
    submit_hint: `准备草稿 ${draftHint}，在会话内完成审查后执行: loopx-flow review ${pr} --submit ${draftHint}`,
  };
}

function effectiveFeature(feature, repoRoot) {
  if (feature) return feature;
  try {
    const r = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
    const branch = String((r && r.stdout) || '').trim();
    return branch.startsWith('feature/') ? branch.slice('feature/'.length) : '';
  } catch (_) { return ''; }
}

function diffStats(diff) {
  const files = splitDiffFiles(diff);
  return {
    files: files.length,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
  };
}

/** 主机侧不可伪造的事实证据（不改变语义结论，只补充可复核的观测）。 */
function injectHostFacts(result, { headOid, workDir }) {
  const out = result && typeof result === 'object' ? JSON.parse(JSON.stringify(result)) : {};
  const gateProjection = readJsonFile(path.join(workDir, 'gate-projection.json'));
  const prior = readJsonFile(path.join(workDir, 'prior-findings.json'));
  let diff = '';
  try { diff = fs.readFileSync(path.join(workDir, 'pr.diff'), 'utf8'); } catch (_) { diff = ''; }
  out.host_facts = {
    head_oid: String(headOid).toLowerCase(),
    diff_stats: diffStats(diff),
    gate_projection: gateProjection || null,
    prior_findings_count: Array.isArray(prior) ? prior.length : 0,
    receipt_source: gateProjection && gateProjection.source_file ? gateProjection.source_file : null,
    injected_at: new Date().toISOString(),
  };
  return out;
}

/** @param {{stage:string, keys?:any[], errors?:any[], extra?:any}} args */
function rejection({ stage, keys, errors, extra }) {
  return {
    ok: false,
    status: 'rejected',
    stage,
    workdir_kept: true,
    missing_or_invalid_keys: keys || [],
    errors: errors || [],
    ...(extra || {}),
  };
}

/**
 * P2-2（Codex Round 3）：宿主委派发布前补齐结构化 findings 标记，与
 * `pipeline-steps.js` 的 standalone 路径同源（ADR-0026：下一轮 carryover 与终局
 * summary 的唯一结构化来源）。草稿已带合法标记时绝不重复追加；`loopx-flow:review`
 * 标记仍由 `publishReviewComment` 在末尾追加，顺序保持 findings → review。
 * @param {any} result @param {{pr:number|string, headOid:string}} ctx
 */
function withFindingsMarker(result, { pr, headOid }) {
  const body = String((result && result.review_body) || '');
  if (rg.parseFindingsMarker(body)) return body;
  const findings = Array.isArray(result && result.findings) ? result.findings : [];
  const blocking = findings.filter((f) => String((f && f.severity) || '') !== 'P3');
  const p3 = findings.filter((f) => String((f && f.severity) || '') === 'P3');
  const marker = rg.buildFindingsMarker({
    pr,
    head: String(headOid || '').toLowerCase(),
    verdict: result && result.verdict,
    findings: blocking,
    p3,
  });
  return `${body.replace(/\s+$/, '')}\n\n${marker}\n`;
}

/**
 * @param {{repoRoot:string, pr:number|string, repo:string, headOid:string, draftPath:string,
 *          workDir?:string, dryRun?:boolean, deps:any, injections?:any,
 *          authorizationMode?:string, caller?:string, prAuthor?:string}} opts
 */
async function submitReview({ repoRoot, pr, repo, headOid, draftPath, workDir, dryRun, deps, injections, authorizationMode, caller, prAuthor }) {
  if (!deps || typeof deps.runCheckResult !== 'function') {
    throw new Error('submitReview requires deps.runCheckResult');
  }
  const dir = workDir || reviewWorkDir(repoRoot, pr, headOid);
  const packetPath = path.join(dir, 'packet.json');
  const packet = readJsonFile(packetPath);
  if (!packet) {
    return rejection({ stage: 'workdir', errors: [`missing packet.json in ${dir}; run --prepare first`] });
  }
  let draft = null;
  try { draft = JSON.parse(fs.readFileSync(draftPath, 'utf8')); } catch (_) { draft = null; }
  if (!draft || typeof draft !== 'object') {
    return rejection({ stage: 'draft', errors: [`draft is not valid JSON: ${draftPath}`] });
  }
  const injected = typeof deps.injectHostEvidence === 'function'
    ? await deps.injectHostEvidence(draft, { workDir: dir, headOid, packet, injections })
    : injectHostFacts(draft, { headOid, workDir: dir });
  const { result: normalized, repairs } = normalizeResult(injected);

  let priorFindings = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'prior-findings.json'), 'utf8'));
    priorFindings = Array.isArray(parsed) ? parsed : [];
  } catch (_) { priorFindings = []; }

  const pre = precheckResult({ result: normalized, packet, priorFindings });
  if (!pre.ok) {
    return rejection({
      stage: 'local_precheck',
      keys: pre.missing_or_invalid_keys,
      extra: {
        repairs,
        hint: '修正 missing_or_invalid_keys 中的字段后在当前会话内再次 --submit；工作包已保留。',
        normalized_path: path.join(dir, 'normalized.json'),
      },
    });
  }

  const normalizedPath = path.join(dir, 'normalized.json');
  fs.writeFileSync(normalizedPath, JSON.stringify(normalized, null, 2), 'utf8');

  const check = await deps.runCheckResult(normalizedPath, packetPath);
  if (!check || !check.parsed || check.parsed.ok !== true) {
    const errors = check && check.parsed && Array.isArray(check.parsed.errors)
      ? check.parsed.errors
      : ['native check-result did not return ok=true'];
    return rejection({
      stage: 'check_result',
      errors,
      extra: {
        repairs,
        normalized_path: normalizedPath,
        checkpoint_output: check && check.raw ? String(check.raw).slice(0, 4000) : null,
        hint: '原生 check-result 拒绝：保留工作包，修正后再次 --submit。',
      },
    });
  }

  // P2-4：远端 HEAD 复核绝不允许 fail-open。取不到 head（命令失败/空串/缺 dep）
  // 一律拒绝发布，绝不跳过零漂移检查。
  const remoteHead = typeof deps.readRemoteHead === 'function'
    ? String(await deps.readRemoteHead() || '').toLowerCase()
    : '';
  if (!remoteHead) {
    return rejection({
      stage: 'head_drift',
      errors: ['remote head unavailable; refusing to publish without a zero-drift check'],
      extra: { repairs, normalized_path: normalizedPath, hint: '读取远端 HEAD 失败（空值/网络/权限），重新 --prepare 后再审。' },
    });
  }
  if (remoteHead !== String(headOid).toLowerCase()) {
    return rejection({
      stage: 'head_drift',
      errors: [`remote head ${remoteHead} != reviewed head ${String(headOid).toLowerCase()}`],
      extra: { repairs, normalized_path: normalizedPath, hint: '远端 HEAD 已漂移，重新 --prepare 后再审。' },
    });
  }

  if (dryRun) {
    return {
      ok: true,
      status: 'dry_run',
      pr: Number(pr),
      head_oid: String(headOid).toLowerCase(),
      verdict: normalized.verdict,
      repairs,
      normalized_path: normalizedPath,
    };
  }

  // Mode A/B 分流（ADR-0034 / REQ-GATE2-MODE-1）：Mode B 保持幂等 comment upsert；
  // Mode A 要求已知非作者调用者，走 GitHub Formal Review 并精确绑定 commit_id。
  // P2-2：Mode A 缺 actor 时先向 deps.resolveActors 取真实身份（`gh api user` 等），
  // 让 defaultSubmitDeps.resolveActors 有真实调用链；解析失败仍 fail-closed。
  let effectiveCaller = caller;
  let effectivePrAuthor = prAuthor;
  if (
    String(authorizationMode || '').toLowerCase() === 'independent'
    && (!effectiveCaller || !effectivePrAuthor)
    && typeof deps.resolveActors === 'function'
  ) {
    try {
      const actors = (await deps.resolveActors({ repo, pr })) || {};
      effectiveCaller = effectiveCaller || actors.caller;
      effectivePrAuthor = effectivePrAuthor || actors.prAuthor;
    } catch (_) { /* 解析失败保持缺失 → 下面 fail-closed */ }
  }
  const reviewContext = resolveReviewMode({
    authorizationMode,
    caller: effectiveCaller,
    prAuthor: effectivePrAuthor,
  });
  if (!reviewContext.ok) {
    return rejection({
      stage: 'authorization_mode',
      errors: [String(reviewContext.error || 'authorization mode rejected')],
      extra: { repairs, normalized_path: normalizedPath },
    });
  }
  const formalEvent = formalEventForVerdict(normalized.verdict);
  if (reviewContext.formal && reviewContext.selfAuthored && formalEvent === 'APPROVE') {
    return rejection({
      stage: 'authorization_mode',
      errors: ['Mode A (independent) forbids a PR author from publishing an APPROVE formal review on their own PR'],
      extra: { repairs, normalized_path: normalizedPath },
    });
  }

  if (typeof deps.publish !== 'function') {
    return rejection({ stage: 'publish', errors: ['deps.publish missing'] });
  }
  const publishBody = withReviewMarker(withFindingsMarker(normalized, { pr, headOid }), pr, headOid);
  const published = await deps.publish(publishBody, {
    pr: Number(pr),
    repo,
    headOid: String(headOid).toLowerCase(),
    result: normalized,
    reviewMode: reviewContext.mode,
    event: formalEvent,
    commitId: String(headOid).toLowerCase(),
  });
  if (!published || published.ok === false) {
    return rejection({
      stage: 'publish',
      errors: [String((published && published.error) || 'publish failed')],
      extra: { repairs, normalized_path: normalizedPath },
    });
  }

  // P2-3：Readback 是发布的第二个独立证据，绝不允许 fail-open。
  // Mode B 读回 issue 评论正文并校验本 head marker；Mode A 读回 formal review，
  // 校验 commit_id === head 与 state，任何漂移都按 stale commit 拒发。
  let readbackBody = '';
  let formalReadback = null;
  if (reviewContext.formal) {
    const formal = typeof deps.readbackFormalReview === 'function'
      ? await deps.readbackFormalReview(published)
      : published;
    // P2-2：formal readback 只信远端 GET 结果，不回退 POST 响应，也不用本地
    // publishBody 冒充远端正文；body 缺失即 fail-closed。
    const observedCommit = String((formal && formal.commitId) || '').toLowerCase();
    if (!observedCommit) {
      return rejection({
        stage: 'readback',
        errors: ['formal review readback missing commit_id; refusing to write cache'],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
    if (observedCommit !== String(headOid).toLowerCase()) {
      return rejection({
        stage: 'head_drift',
        errors: [`formal review commit_id ${observedCommit} != reviewed head ${String(headOid).toLowerCase()}`],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
    const state = String((formal && formal.state) || '');
    if (!state) {
      return rejection({
        stage: 'readback',
        errors: ['formal review readback missing state; refusing to write cache'],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
    const formalBody = String((formal && formal.body) || '');
    if (!formalBody.trim()) {
      return rejection({
        stage: 'readback',
        errors: ['formal review readback missing body; refusing to use the local draft'],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
    formalReadback = { commitId: observedCommit, state };
    readbackBody = formalBody;
  } else {
    if (typeof deps.readback !== 'function') {
      return rejection({
        stage: 'readback',
        errors: ['deps.readback missing; refusing to publish without remote readback verification'],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
    readbackBody = String(await deps.readback(published) || '');
    if (!readbackBody.trim()) {
      return rejection({
        stage: 'readback',
        errors: ['readback returned empty body; refusing to write cache without remote verification'],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
    const marker = reviewMarker(pr, headOid);
    if (!readbackBody.includes(marker)) {
      return rejection({
        stage: 'readback',
        errors: [`readback body does not carry marker ${marker}`],
        extra: { repairs, normalized_path: normalizedPath, published },
      });
    }
  }
  const readbackResult = { ...normalized, review_body: readbackBody };
  const readbackPath = path.join(dir, 'readback-result.json');
  fs.writeFileSync(readbackPath, JSON.stringify(readbackResult, null, 2), 'utf8');
  const second = await deps.runCheckResult(readbackPath, packetPath);
  const readbackOk = Boolean(second && second.parsed && second.parsed.ok === true);
  const readbackCheck = {
    ok: readbackOk,
    errors: readbackOk ? [] : ((second && second.parsed && second.parsed.errors) || ['readback check-result rejected']),
    body_sha256: require('node:crypto').createHash('sha256').update(String(readbackBody)).digest('hex'),
    ...(formalReadback
      ? { mode: 'formal', commit_id: formalReadback.commitId, state: formalReadback.state }
      : {}),
  };
  if (!readbackOk) {
    return rejection({
      stage: 'readback',
      errors: readbackCheck.errors,
      extra: { repairs, normalized_path: normalizedPath, published, readback_check: readbackCheck },
    });
  }

  const cachePath = cachePathFor(repoRoot, pr, headOid);
  const cachePayload = {
    schema_version: 'loopx_flow_review_cache_v1',
    pr: Number(pr),
    head_oid: String(headOid).toLowerCase(),
    reviewed_at: new Date().toISOString(),
    verdict: normalized.verdict,
    reviewer: normalized.reviewer || null,
    findings: Array.isArray(normalized.findings) ? normalized.findings : [],
    native_check: check.parsed,
    review_body: publishBody,
    result_payload: normalized,
    published: {
      commentId: published.commentId || null,
      reviewId: published.reviewId || null,
      mode: published.mode || 'created',
      headOid: String(headOid).toLowerCase(),
      ...(formalReadback ? { event: formalEvent, commitId: formalReadback.commitId, state: formalReadback.state } : {}),
    },
    host_delegation: { repairs, readback_check: readbackCheck },
  };
  if (typeof deps.writeCache === 'function') await deps.writeCache(cachePath, cachePayload);
  else {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(cachePayload, null, 2), 'utf8');
  }

  return {
    ok: true,
    status: 'published',
    pr: Number(pr),
    head_oid: String(headOid).toLowerCase(),
    verdict: normalized.verdict,
    repairs,
    published,
    readback_check: readbackCheck,
    cache_path: cachePath,
  };
}

// ---------------------------------------------------------------------------
// 生产默认 deps（review.js 通过 ctx 注入等价实现；此处保留独立 CLI 兜底）。
// ---------------------------------------------------------------------------
/** @param {string} bin @param {string[]} args @param {{input?:string, timeout?:number, env?:NodeJS.ProcessEnv}} [opts] */
function run(bin, args, { input, timeout = 120000, env } = {}) {
  const r = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    ...(env ? { env } : {}),
    ...(input !== undefined ? { input: String(input) } : {}),
  });
  return { status: r.status == null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

function readGateProjection(repoRoot, headOid) {
  const stateDir = path.join(repoRoot, '.loopx', 'state');
  let names = [];
  try { names = fs.readdirSync(stateDir).filter((n) => /^gate-results.*\.json$/.test(n)).sort(); } catch (_) { return null; }
  const target = String(headOid).toLowerCase();
  const out = {};
  let sourceFile = null;
  for (const name of names) {
    const file = path.join(stateDir, name);
    const record = readJsonFile(file);
    if (!record || String(record.head || '').toLowerCase() !== target) continue;
    for (const g of record.gates || []) {
      if (g && g.status === 'passed' && g.exit_code === 0) out[g.name] = 'PASSED';
      else if (g && typeof g.name === 'string') out[g.name] = 'FAILED';
    }
    sourceFile = file;
    break;
  }
  if (!Object.keys(out).length) return null;
  return { ...out, source_file: sourceFile };
}

function normalizePriorFinding(f) {
  const item = {
    file: String((f && f.file) || 'unknown').replace(/[\r\n`]/g, ''),
    line: f && f.line != null && Number.isFinite(Number(f.line)) ? Number(f.line) : null,
    severity: String((f && f.severity) || 'P2').replace(/[\r\n`]/g, ''),
    summary: String((f && f.summary) || '').slice(0, 300),
  };
  if (f && f.id) item.id = String(f.id);
  return item;
}

/** carryover 去重键：同一位置 + 同一问题描述视为同一条（跨轮 id 可能重排）。 */
function priorFindingKey(f) {
  return `${String((f && f.file) || '')}|${f && f.line == null ? '-' : f.line}|${String((f && f.summary) || '')}`;
}

/**
 * P2-2（Codex Round 3）：`--prepare` 的 carryover 恢复。
 *
 * 优先级：PR 历史评论里的 `loopx-review-findings` 标记（最新一轮、排除当前 head）
 * 优先，之后兼容合并可选的 `specs/features/<feature>/review-carryover.json`。
 * 输出保持 carryover 索引契约：`index` 从 1 连续编号，供草稿 `carryover` 引用。
 * @param {string} repoRoot @param {string} feature
 * @param {{pr?:number|string, headOid?:string, commentBodies?:string[]}} [opts]
 */
function readPriorFindings(repoRoot, feature, opts = {}) {
  const { pr, headOid, commentBodies } = opts || {};
  const byKey = new Map();
  const order = [];
  const remember = (finding) => {
    const key = priorFindingKey(finding);
    if (byKey.has(key)) return;
    byKey.set(key, normalizePriorFinding(finding));
    order.push(key);
  };

  const currentHead = String(headOid || '').toLowerCase();
  const reports = Array.isArray(commentBodies) && pr != null
    ? rg.extractReports(commentBodies, pr).filter((r) => r.head && r.head !== currentHead)
    : [];
  const latest = reports.length ? reports[reports.length - 1] : null;
  if (latest) {
    for (const f of latest.findings || []) {
      if (!['P0', 'P1', 'P2'].includes(String(f && f.severity))) continue;
      if (['fixed', 'obsolete'].includes(String((f && f.status) || ''))) continue;
      remember(f);
    }
  }

  if (feature) {
    const file = path.join(repoRoot, 'specs', 'features', feature, 'review-carryover.json');
    const parsed = readJsonFile(file);
    for (const f of (parsed && Array.isArray(parsed.findings) ? parsed.findings : [])) remember(f);
  }

  return order.map((key, i) => ({ index: i + 1, ...byKey.get(key) }));
}

// ---------------------------------------------------------------------------
// 共享发布/读回底座（Standalone 管线与 `--submit` 共用，禁止第二套实现）
// ---------------------------------------------------------------------------

/**
 * 共享发布/读回的传输层：默认直接跑 `gh`；调用方可注入带退避/节流的等价实现
 * （Standalone 管线传入 ghApiWithBackoff），从而共用同一套幂等 upsert 逻辑。
 */
function ghRunner(env, exec) {
  if (typeof exec === 'function') return exec;
  return (args, opts = {}) => run('gh', args, { env, ...opts });
}

function parseSlurpPages(stdout) {
  try {
    const pages = JSON.parse(stdout);
    if (!Array.isArray(pages)) return null;
    const flat = [];
    for (const page of pages) {
      if (Array.isArray(page)) for (const c of page) flat.push(c);
      else if (page && typeof page === 'object') flat.push(page);
    }
    return flat;
  } catch (_) {
    return null;
  }
}

/**
 * P3-9：分页遍历 PR 全部 issue comments（`--paginate --slurp`），避免标记评论
 * 落在第 2 页之后时被误判为不存在而重复发布。
 * 返回 `null` 表示列表不可用（网络/限流/非 JSON），调用方按 fail-closed 或回退处理。
 */
function listIssueComments({ repo, pr, env, exec }) {
  const gh = ghRunner(env, exec);
  const r = gh(['api', '--paginate', '--slurp', `repos/${repo}/issues/${pr}/comments?per_page=100`]);
  if (!r || r.status !== 0) return null;
  return parseSlurpPages(r.stdout);
}

/**
 * 从创建响应中解析评论 id：`gh api` 回原生 JSON `{id}`；`gh pr comment` 只回
 * 纯 URL（`.../pull/<n>#issuecomment-<id>`），两种形态都要兼容。
 * @param {string} stdout
 * @returns {number|null}
 */
function parseCreatedCommentId(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const id = Number(parsed.id || (parsed.data && parsed.data.id) || null);
      if (id) return id;
    }
  } catch (_) { /* 非 JSON：gh pr comment 的纯 URL 响应 */ }
  const m = text.match(/#issuecomment-(\d+)/);
  return m ? Number(m[1]) : null;
}

/** 创建成功但响应无 id 时，按 marker 分页回查本次评论（绝不重复 POST）。 */
function findCommentIdByMarker({ repo, pr, marker, env, exec }) {
  const comments = listIssueComments({ repo, pr, env, exec });
  if (!Array.isArray(comments)) return null;
  for (let i = comments.length - 1; i >= 0; i -= 1) {
    const c = comments[i];
    if (c && c.id && String(c.body || '').includes(marker)) return Number(c.id) || null;
  }
  return null;
}

/**
 * 新建评审评论：首选 `gh api -X POST .../issues/<pr>/comments`（原生 JSON 含 id），
 * 失败时兼容 `gh pr comment`（stdout 为纯 URL）。返回的 commentId 供 Readback 使用，
 * 确保首次 `--submit` 单趟完成 create → Readback → cache。
 */
function createReviewComment({ repo, pr, body, marker, env, exec }) {
  const gh = ghRunner(env, exec);
  const api = gh(['api', '-X', 'POST', `repos/${repo}/issues/${pr}/comments`, '-F', 'body=@-'], { input: body });
  if (api && api.status === 0) {
    const id = parseCreatedCommentId(api.stdout);
    if (id) return { ok: true, commentId: id };
    return { ok: true, commentId: findCommentIdByMarker({ repo, pr, marker, env, exec }) };
  }
  const legacy = gh(['pr', 'comment', String(pr), '--repo', repo, '--body-file', '-'], { input: body });
  if (!legacy || legacy.status !== 0) {
    return {
      ok: false,
      error: String((legacy && (legacy.stderr || legacy.stdout)) || (api && (api.stderr || api.stdout)) || 'publish failed').slice(0, 300),
    };
  }
  const legacyId = parseCreatedCommentId(legacy.stdout) || findCommentIdByMarker({ repo, pr, marker, env, exec });
  return { ok: true, commentId: legacyId };
}

// ---------------------------------------------------------------------------
// Mode A formal review（`POST /repos/<owner>/<repo>/pulls/<pr>/reviews`）
// ---------------------------------------------------------------------------
const FORMAL_REVIEW_EVENTS = Object.freeze(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']);
const FORMAL_REVIEW_STATE_BY_EVENT = Object.freeze({
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
  COMMENT: 'COMMENTED',
});

/** Map a LoopX verdict to a GitHub formal-review event. */
function formalEventForVerdict(verdict) {
  const value = String(verdict || '').trim().toUpperCase();
  if (value === 'APPROVE' || value === 'APPROVED') return 'APPROVE';
  if (value === 'REQUEST_CHANGES' || value === 'CHANGES_REQUESTED') return 'REQUEST_CHANGES';
  return 'COMMENT';
}

/**
 * Decide how a review is published. Mode B (`single_owner`) keeps the legacy
 * idempotent comment upsert. Mode A (`independent`) requires a known non-author
 * caller; an unknown actor is fail-closed, and self-authored APPROVE is refused.
 * @param {{authorizationMode?:string, caller?:string, prAuthor?:string}} opts
 */
function resolveReviewMode({ authorizationMode, caller, prAuthor } = {}) {
  const mode = String(authorizationMode || 'single_owner').toLowerCase();
  if (mode !== 'independent') return { ok: true, mode: 'upsert', formal: false };
  const who = String(caller || '').trim().toLowerCase();
  const author = String(prAuthor || '').trim().toLowerCase();
  if (!who || !author) {
    return {
      ok: false,
      mode: 'formal',
      formal: true,
      error: 'Mode A (independent) requires a known caller login and PR author; refusing to publish without non-author proof',
    };
  }
  return { ok: true, mode: 'formal', formal: true, selfAuthored: who === author, caller: who, prAuthor: author };
}

/**
 * Submit a GitHub Formal Review bound to an exact `commit_id`, then read it back
 * from the API and verify the commit id and state. Any readback drift is a hard
 * failure: a stale-head approval must never look like it reviewed the new head.
 * @param {{repo:string, pr:number|string, headOid:string, body:string, event?:string, env?:NodeJS.ProcessEnv, exec?:Function}} opts
 */
function submitFormalReview({ repo, pr, headOid, body, event, env, exec }) {
  const commitId = String(headOid || '').trim();
  const reviewEvent = FORMAL_REVIEW_EVENTS.includes(String(event || '').toUpperCase())
    ? String(event).toUpperCase()
    : formalEventForVerdict(event);
  if (!/^[0-9a-f]{7,40}$/i.test(commitId)) {
    return { ok: false, error: `formal review requires an exact commit_id (got ${JSON.stringify(commitId)})` };
  }
  const gh = ghRunner(env, exec);
  const posted = gh([
    'api', '-X', 'POST', `repos/${repo}/pulls/${pr}/reviews`,
    '-f', `commit_id=${commitId}`,
    '-f', `event=${reviewEvent}`,
    '-F', 'body=@-',
  ], { input: String(body || '') });
  if (!posted || posted.status !== 0) {
    return { ok: false, error: String((posted && (posted.stderr || posted.stdout)) || 'formal review POST failed').slice(0, 300) };
  }
  let created = null;
  try { created = JSON.parse(posted.stdout); } catch (_) { created = null; }
  const reviewId = Number((created && (created.id || (created.data && created.data.id))) || 0) || null;
  if (!reviewId) return { ok: false, error: 'formal review response missing review id' };
  const readback = gh(['api', `repos/${repo}/pulls/${pr}/reviews/${reviewId}`]);
  if (!readback || readback.status !== 0) {
    return { ok: false, error: 'formal review readback failed; refusing to trust the POST response alone' };
  }
  let got = null;
  try { got = JSON.parse(readback.stdout); } catch (_) { got = null; }
  if (!got || typeof got !== 'object') return { ok: false, error: 'formal review readback is not JSON' };
  // P2-2：只信远端 GET readback。POST 响应只用于取 review id，任何字段缺失都
  // fail-closed，绝不回退 created.*，也绝不让本地草稿冒充远端正文。
  const observedCommit = String(got.commit_id || (got.commit && got.commit.id) || '');
  if (!observedCommit) return { ok: false, error: 'formal review readback missing commit_id' };
  if (observedCommit.toLowerCase() !== commitId.toLowerCase()) {
    return { ok: false, stale: true, error: `formal review commit_id ${observedCommit} != reviewed head ${commitId}` };
  }
  const state = String(got.state || '');
  if (!state) return { ok: false, error: 'formal review readback missing state' };
  const expected = FORMAL_REVIEW_STATE_BY_EVENT[reviewEvent];
  if (expected && state !== expected) {
    return { ok: false, error: `formal review state ${state} != ${expected} for event ${reviewEvent}` };
  }
  const readbackBody = typeof got.body === 'string' ? got.body : '';
  if (!readbackBody.trim()) {
    return { ok: false, error: 'formal review readback missing body; refusing to use the local draft' };
  }
  return {
    ok: true,
    reviewId,
    mode: 'formal',
    event: reviewEvent,
    state,
    commitId: observedCommit,
    body: readbackBody,
    readback: true,
  };
}

/**
 * 幂等发布评审评论：命中 marker 则 PATCH，否则创建。
 * `mode: 'formal'` 分流到 Mode A 的 GitHub Formal Review API。
 * @param {{repo:string, pr:number|string, headOid:string, body:string, mode?:'upsert'|'create'|'formal', event?:string, commitId?:string, env?:NodeJS.ProcessEnv, exec?:Function}} opts
 */
function publishReviewComment({ repo, pr, headOid, body, mode = 'upsert', event, commitId, env, exec }) {
  if (mode === 'formal') {
    // P2-2：formal 分支不得早退跳过 marker，否则 readback/幂等识别都会失锚。
    return submitFormalReview({
      repo, pr, headOid: commitId || headOid,
      body: withReviewMarker(body, pr, commitId || headOid),
      event: event || formalEventForVerdict(event), env, exec,
    });
  }
  const gh = ghRunner(env, exec);
  const marker = reviewMarker(pr, headOid);
  const postedBody = withReviewMarker(body, pr, headOid);
  if (mode !== 'create') {
    const comments = listIssueComments({ repo, pr, env, exec });
    const existing = Array.isArray(comments)
      ? comments.find((c) => c && String(c.body || '').includes(marker))
      : null;
    if (existing && existing.id) {
      const patch = gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${existing.id}`, '-F', 'body=@-'], { input: postedBody });
      if (patch && patch.status === 0) return { ok: true, commentId: existing.id, mode: 'updated' };
    }
  }
  const created = createReviewComment({ repo, pr, body: postedBody, marker, env, exec });
  if (!created.ok) return { ok: false, error: created.error };
  return { ok: true, commentId: created.commentId || null, mode: 'created' };
}

/** 远端读回评论正文；失败或空体返回空串，由调用方 fail-closed。
 * @param {{repo:string, commentId:any, env?:any, exec?:Function}} opts
 */
function readbackReviewComment({ repo, commentId, env, exec }) {
  if (!commentId) return '';
  const gh = ghRunner(env, exec);
  const r = gh(['api', `repos/${repo}/issues/comments/${commentId}`]);
  if (!r || r.status !== 0) return '';
  try { return JSON.parse(r.stdout).body || ''; } catch (_) { return ''; }
}

function defaultPrepareDeps({ repoRoot, repo, pr, headOid, goalId, loopxBin = process.env.LOOPX_BIN || 'loopx', env = process.env }) {
  return {
    runPreReview: () => ({ ok: true, violations: [] }),
    fetchPacket: () => {
      const args = ['pr-review', '--repo', repo, '--target-exact-head', `${pr}@${headOid}`, '--format', 'json'];
      if (goalId) args.push('--goal-id', String(goalId));
      const r = run(loopxBin, args, { timeout: 300000, env });
      // P3-10：保留 4000 字符根因（如 `Goal was not found`），不再截到 300。
      if (r.status !== 0) throw new Error(`loopx pr-review failed: ${(r.stderr || r.stdout).slice(0, 4000)}`);
      return JSON.parse(r.stdout);
    },
    fetchDiff: () => {
      const r = run('gh', ['pr', 'diff', String(pr), '--repo', repo], { env });
      if (r.status !== 0) throw new Error(`gh pr diff failed: ${(r.stderr || r.stdout).slice(0, 4000)}`);
      return r.stdout;
    },
    runEvidence: (commands) => (commands || []).map((cmd) => {
      const r = run('bash', ['-c', cmd], { timeout: 120000, env });
      return `### \`${cmd}\`\n\n\`\`\`\n${String(r.stdout || '').slice(0, 6000)}\n\`\`\``;
    }).join('\n\n'),
    gateProjection: () => readGateProjection(repoRoot, headOid),
    priorFindings: () => readPriorFindings(repoRoot, effectiveFeature('', repoRoot)),
    surfaces: () => [],
  };
}

function defaultSubmitDeps({ repoRoot, repo, pr, headOid, loopxBin = process.env.LOOPX_BIN || 'loopx', env = process.env }) {
  return {
    runCheckResult: (resultPath, packetPath) => {
      const r = run(loopxBin, ['pr-review', '--check-result', resultPath, '--packet', packetPath], { timeout: 300000, env });
      let parsed = null;
      try { parsed = JSON.parse(r.stdout); } catch (_) { parsed = null; }
      return { status: r.status, parsed, raw: r.stdout };
    },
    readRemoteHead: () => {
      const r = run('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'headRefOid'], { env });
      if (r.status !== 0) return '';
      try { return JSON.parse(r.stdout).headRefOid || ''; } catch (_) { return ''; }
    },
    publish: (body, meta) => publishReviewComment({
      repo,
      pr: meta.pr,
      headOid: meta.headOid,
      body,
      mode: meta.reviewMode === 'formal' ? 'formal' : 'upsert',
      event: meta.event,
      commitId: meta.commitId,
      env,
    }),
    readback: (published) => readbackReviewComment({ repo, commentId: published && published.commentId, env }),
    resolveActors: () => {
      const viewer = run('gh', ['api', 'user', '--jq', '.login'], { env });
      const author = run('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'author', '--jq', '.author.login'], { env });
      const clean = (r) => (r && r.status === 0 ? String(r.stdout || '').trim().replace(/^"|"$/g, '') : '');
      return { caller: clean(viewer), prAuthor: clean(author) };
    },
  };
}

module.exports = {
  prepareReview,
  submitReview,
  reviewWorkDir,
  cachePathFor,
  reviewMarker,
  buildDiffIndex,
  stripGeneratedFiles,
  splitDiffFiles,
  surfaceForFile,
  isNoActionPacket,
  matchPacketPr,
  injectHostFacts,
  diffStats,
  readGateProjection,
  readPriorFindings,
  listIssueComments,
  publishReviewComment,
  readbackReviewComment,
  submitFormalReview,
  resolveReviewMode,
  formalEventForVerdict,
  FORMAL_REVIEW_EVENTS,
  FORMAL_REVIEW_STATE_BY_EVENT,
  partitionPrDiffEvidence,
  defaultPrepareDeps,
  defaultSubmitDeps,
};
