// @ts-check
'use strict';

/**
 * ADR-0036 Slice 3: native authority-source evidence projection (extracted from evidence-builder.js).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { FlowFailure } = require('./runtime');
const { resolveFeatureIdentity } = require('../feature-identity');

const ATTACH_SCHEMA = 'loopx_flow_evidence_attach_v1';
const SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EVIDENCE_HELP = [
  '用法: loopx-flow evidence attach <feature> [options]',
  '',
  '将 PRD/Design/Contract/05-evidence/PR/review 六类资料经 LoopX 原生',
  'authority-source 接口回挂到 Goal。默认 dry-run 零写入。',
  '',
  '选项:',
  '  --execute         真实写入原生 authority registry',
  '  --dry-run         仅预检（默认，与 --execute 互斥）',
  '  --goal-id <gid>   显式指定 Goal（须与 Resolver 一致）',
  '  --pr <number>     指定 PR 编号（否则按当前分支查 open PR）',
  '  --slice <id>      指定切片（默认读取分支/全量 05-evidence.md）',
  '',
].join('\n');

class EvidenceError extends FlowFailure {
  /** @param {string} message @param {number} [exitCode] @param {string} [code] */
  constructor(message, exitCode = 1, code = '') {
    super(message, exitCode);
    this.name = 'EvidenceError';
    this.code = code;
  }
}

/** @param {string} message @param {number} [code] @param {string} [errCode] */
function fail(message, code = 1, errCode = '') {
  throw new EvidenceError(`[-] [FAIL-CLOSED] ${message}`, code, errCode);
}

/** @param {string} text @param {string[]} refs */
function scrub(text, refs) {
  let out = String(text || '');
  for (const ref of refs) {
    if (ref) out = out.split(ref).join('[redacted-ref]');
  }
  return out;
}

/** @param {string} file */
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** @param {string} abs @param {string} root */
function relPath(abs, root) {
  return path.relative(root, abs).split(path.sep).join('/');
}

/** @param {any} ctx */
function gitHead(ctx) {
  try {
    if (!ctx || typeof ctx.git !== 'function') return '';
    const r = ctx.git(['-C', ctx.projectRoot, 'rev-parse', 'HEAD']);
    return String((r && r.stdout) || '').trim().toLowerCase();
  } catch (_) {
    return '';
  }
}

/** @param {string[]} argv */
function parseAttachArgs(argv) {
  const out = {
    feature: '', slice: '', pr: '', execute: false, dryRun: false, goalId: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (['--goal-id', '--pr', '--slice'].includes(arg)) {
      const value = argv[++i] || '';
      if (!value) fail(`evidence attach ${arg} 需要参数值`, 2);
      if (arg === '--goal-id') out.goalId = value;
      else if (arg === '--slice') out.slice = value;
      else {
        if (!/^\d+$/.test(value)) fail('evidence attach --pr 必须是正整数 PR 编号', 2);
        out.pr = value;
      }
    } else if (arg === '--execute') out.execute = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg.startsWith('--')) fail(`evidence attach 未知参数: ${arg}`, 2);
    else if (out.feature) fail(`evidence attach 只接受一个 <feature>，多余参数: ${arg}`, 2);
    else out.feature = arg;
  }
  if (out.execute && out.dryRun) fail('evidence attach --execute 与 --dry-run 互斥，不能同时指定。', 2);
  if (!out.feature) fail('evidence attach 缺少 <feature>。', 2);
  return out;
}

/** @param {any} ctx @param {string} feature */
function capsuleDir(ctx, feature) {
  const active = ctx.featurePath(feature);
  if (fs.existsSync(active)) return { dir: active, archived: false };
  const archived = ctx.archivedFeaturePath(feature);
  if (fs.existsSync(archived)) return { dir: archived, archived: true };
  fail(`未找到 Feature 胶囊: ${feature}`);
  return { dir: '', archived: false };
}

/**
 * @param {any} ctx
 * @param {string} feature
 */
function resolveGoal(ctx, feature, opts) {
  const cap = capsuleDir(ctx, feature);
  const contractFile = path.join(cap.dir, '04-contract.md');
  if (!fs.existsSync(contractFile)) fail(`未找到契约文件: ${relPath(contractFile, ctx.projectRoot)}`);
  if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry();
  if (!ctx.registryPath || !fs.existsSync(ctx.registryPath)) {
    fail(`未找到 LoopX 项目 registry: ${ctx.registryPath || '(empty)'}`);
  }
  const contractText = fs.readFileSync(contractFile, 'utf8');
  const ident = resolveFeatureIdentity({
    cliFeature: feature,
    cliGoalId: opts.goalId || '',
    cliSlice: opts.slice || (typeof ctx.sliceFromBranch === 'function' ? ctx.sliceFromBranch() : ''),
    branch: typeof ctx.branch === 'function' ? ctx.branch() : '',
    contractText,
    registryPath: ctx.registryPath,
    projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '',
    mode: 'write',
  });
  if (!ident || !ident.ok || !ident.goal_id) {
    const code = ident && ident.code ? ident.code : 'GOAL_RESOLVE_FAILED';
    const message = ident && ident.message ? ident.message : 'unknown resolver error';
    fail(`evidence attach Goal 身份解析失败 (${code}): ${message}`);
  }
  let registry = null;
  try { registry = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8')); } catch (_) { registry = null; }
  const goals = registry && Array.isArray(registry.goals) ? registry.goals : [];
  const names = [ident.goal_id, `${feature}-feature`];
  const goal = goals.find((/** @type {any} */ item) => item && names.includes(String(item.id || item.goal_id || '')));
  if (!goal) fail(`目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: ${ident.goal_id})`);
  const progress = goal.control_plane && goal.control_plane.progress_review
    ? goal.control_plane.progress_review
    : goal.progress_review;
  const locked = String((progress && progress.contract_revision) || '');
  if (!locked) fail(`契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION): ${ident.goal_id}`);
  return {
    feature,
    goalId: ident.goal_id,
    cap,
    contractFile,
    contractSha: sha256File(contractFile),
    lockedContractSha: locked,
  };
}

/**
 * Native readback. Any non-native / unsupported shape is isolated so that
 * non-blocking hooks can skip silently instead of warning on legacy fakes.
 * @param {any} ctx
 * @param {string} goalId
 */
function listSources(ctx, goalId) {
  const all = [];
  let offset = 0;
  for (let page = 0; page < 100; page += 1) {
    const r = ctx.loopxRun([
      '--format', 'json', 'authority-sources', '--goal-id', goalId,
      '--offset', String(offset), '--limit', '100',
    ]);
    if (!r || r.status !== 0) {
      const detail = String((r && (r.stderr || r.stdout || r.error)) || '').trim().slice(0, 300);
      return { supported: false, reason: detail || 'authority-sources command failed' };
    }
    let payload = null;
    try { payload = JSON.parse(String(r.stdout || '').trim()); } catch (_) { payload = null; }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.sources)) {
      return { supported: false, reason: 'authority-sources payload lacks sources array' };
    }
    all.push(...payload.sources);
    const next = typeof payload.next_offset === 'number' ? payload.next_offset : null;
    if (next === null || next <= offset || payload.sources.length === 0) break;
    offset = next;
  }
  return { supported: true, sources: all };
}

/** @param {string} feature @param {string} kind @param {string} [suffix] */
function sourceIds(feature, kind, suffix = '') {
  const tail = suffix ? `.${suffix}` : '';
  return {
    source_id: `wf.${feature}.${kind}${tail}`,
    logical_source_id: `wf:${feature}:${kind}${tail.replace(/\./g, ':')}`,
  };
}

/** @param {any} ctx @param {string} base @param {string} scope */
function readGateReceipt(ctx, base, scope) {
  const stateDir = path.join(ctx.projectRoot, '.loopx', 'state');
  const candidates = [];
  if (scope && scope !== 'full') {
    candidates.push(path.join(stateDir, `gate-results-${scope.replace(/[^A-Za-z0-9._-]/g, '_')}.json`));
  }
  candidates.push(path.join(stateDir, 'gate-results.json'));
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && typeof data === 'object') return data;
    } catch (_) { /* try next */ }
  }
  return null;
}

/** @param {any} receipt */
function gateStatusOf(receipt) {
  if (!receipt) return 'not_run';
  const gates = Array.isArray(receipt.gates) ? receipt.gates : [];
  const required = ['typecheck', 'lint', 'build', 'test'];
  const passed = required.every((name) =>
    gates.some((/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0));
  return passed ? 'gates_passed' : 'gates_not_green';
}

/**
 * @param {any} ctx
 * @param {any} env
 * @param {string} feature
 * @param {string} kind
 * @param {string} suffix
 * @param {string} file
 * @param {Record<string, string>} fields
 */
function docArtifact(ctx, env, feature, kind, suffix, file, fields) {
  const ids = sourceIds(feature, kind, suffix);
  const exists = Boolean(file) && fs.existsSync(file);
  const revision = exists ? sha256File(file) : 'missing';
  return {
    ...ids,
    source_ref: exists ? relPath(file, ctx.projectRoot) : `${env.featureRel}/${path.basename(file || 'file')}`,
    source_kind: 'doc',
    role: fields.role,
    revision,
    freshness: exists ? (fields.freshness || 'current') : 'unavailable',
    owner_status: fields.owner_status || 'workflow_owned',
    gate_status: exists ? (fields.gate_status || 'not_applicable') : 'not_available',
    exists,
  };
}

/** @param {any} ctx @param {any} opts @param {any} resolved */
function resolvePr(ctx, opts, resolved) {
  let pr = String(opts.pr || '').trim();
  const branch = opts.branch || (typeof ctx.branch === 'function' ? ctx.branch() : '');
  if (!pr && opts.autoPr) {
    try {
      if (ctx.gh && typeof ctx.gh.findPrNumberByHead === 'function') {
        const found = String(ctx.gh.findPrNumberByHead(branch || `feature/${resolved.feature}`) || '').trim();
        if (/^\d+$/.test(found)) pr = found;
      }
    } catch (_) { /* discovery is best-effort */ }
  }
  if (!pr) return null;
  let snap = opts.prSnapshot || null;
  if (!snap || !snap.pr) {
    try {
      if (ctx.gh && typeof ctx.gh.getPrSnapshot === 'function') snap = ctx.gh.getPrSnapshot(pr);
    } catch (_) { snap = null; }
  }
  if (!snap || !snap.ok || !snap.pr || typeof snap.pr !== 'object') {
    fail(`无法读取 PR #${pr} 快照，拒绝伪造 PR/review 来源`);
  }
  const prObj = snap.pr;
  const state = String(prObj.state || 'OPEN').toUpperCase();
  const head = String(prObj.headRefOid || prObj.head || opts.head || '').toLowerCase();
  const localHead = opts.head ? String(opts.head).toLowerCase() : gitHead(ctx);
  const url = String(prObj.url || prObj.html_url || '');
  const ref = url || `pr-ref://${pr}@${head || 'unknown'}`;
  return {
    number: pr,
    head,
    state,
    ref,
    current: state === 'OPEN' && (!localHead || !head || localHead === head),
  };
}

/** @param {any} ctx @param {any} opts @param {any} prInfo @param {string} feature */
function reviewArtifact(ctx, opts, prInfo, feature) {
  if (!prInfo) return null;
  const head = prInfo.head;
  const cacheRel = `.loopx/cache/reviews/${prInfo.number}@${head}.json`;
  const cacheAbs = path.join(ctx.projectRoot, cacheRel);
  let payload = null;
  let hasCache = false;
  if (fs.existsSync(cacheAbs)) {
    hasCache = true;
    try { payload = JSON.parse(fs.readFileSync(cacheAbs, 'utf8')); } catch (_) { payload = null; }
  }
  let verdict = '';
  let reviewHead = head;
  if (payload && typeof payload === 'object') {
    verdict = String(payload.verdict || (payload.result_payload && payload.result_payload.verdict) || '').trim();
    if (payload.head_oid) reviewHead = String(payload.head_oid).toLowerCase();
  }
  if (!verdict && opts.verdict && opts.head) {
    verdict = String(opts.verdict).trim();
    reviewHead = String(opts.head).toLowerCase();
  }
  if (!verdict || !reviewHead) return null;
  const head12 = reviewHead.slice(0, 12);
  const ids = sourceIds(feature, 'review', `${prInfo.number}.${head12}`);
  const current = prInfo.current && reviewHead === prInfo.head && prInfo.state === 'OPEN';
  return {
    ...ids,
    source_ref: hasCache ? cacheRel : `review-ref://${prInfo.number}@${head12}`,
    source_kind: 'review',
    role: 'review_verdict',
    revision: `${head12}:${verdict}`,
    freshness: current ? 'current' : 'stale',
    owner_status: verdict,
    gate_status: current ? 'exact_head' : 'stale_head',
    exists: true,
  };
}

/** @param {any} ctx @param {any} opts @param {any} resolved @param {any} sources */
function buildDesired(ctx, opts, resolved, sources) {
  const feature = resolved.feature;
  const baseRel = relPath(resolved.cap.dir, ctx.projectRoot);
  const env = { featureRel: baseRel };
  const artifacts = [];
  const prdFile = path.join(resolved.cap.dir, '00-prd.md');
  artifacts.push(docArtifact(ctx, env, feature, 'prd', '', prdFile, { role: 'workflow_prd' }));
  const designFile = path.join(resolved.cap.dir, '02-design.md');
  artifacts.push(docArtifact(ctx, env, feature, 'design', '', designFile, { role: 'workflow_design' }));
  const contract = docArtifact(ctx, env, feature, 'contract', '', resolved.contractFile, { role: 'workflow_contract' });
  const contractMatch = resolved.lockedContractSha === resolved.contractSha;
  contract.freshness = contractMatch ? 'current' : 'stale';
  contract.gate_status = contractMatch ? 'gate1_locked' : 'gate1_stale';
  artifacts.push(contract);

  const slice = String(opts.slice || '').trim();
  const scope = slice && slice !== 'full' && slice !== 'spec' ? slice : 'full';
  let evidenceFile = '';
  if (scope !== 'full') {
    const scoped = path.join(resolved.cap.dir, 'evidence', `${scope}.md`);
    if (fs.existsSync(scoped)) evidenceFile = scoped;
  }
  if (!evidenceFile) evidenceFile = path.join(resolved.cap.dir, '05-evidence.md');
  const receipt = evidenceFile && fs.existsSync(evidenceFile)
    ? readGateReceipt(ctx, resolved.cap.dir, scope)
    : null;
  const localHead = gitHead(ctx);
  const receiptHead = receipt && (receipt.head || receipt.head_commit) ? String(receipt.head || receipt.head_commit).toLowerCase() : '';
  const evidence = docArtifact(ctx, env, feature, 'evidence', scope, evidenceFile, {
    role: 'workflow_evidence',
    owner_status: 'generated',
    gate_status: gateStatusOf(receipt),
  });
  if (evidence.exists) {
    if (receiptHead) {
      // Keep receipt head for freshness while binding same-head content changes into revision.
      evidence.revision = `${receiptHead}:${sha256File(evidenceFile)}`;
      evidence.freshness = !localHead || receiptHead === localHead ? 'current' : 'stale';
    } else {
      evidence.revision = sha256File(evidenceFile);
      evidence.freshness = 'current';
    }
  }
  artifacts.push(evidence);

  const prInfo = resolvePr(ctx, opts, resolved);
  if (prInfo) {
    const prIds = sourceIds(feature, 'pr', prInfo.number);
    artifacts.push({
      ...prIds,
      source_ref: prInfo.ref,
      source_kind: 'github_pr',
      role: 'change_request',
      revision: prInfo.head || 'unknown',
      freshness: prInfo.current ? 'current' : 'stale',
      owner_status: prInfo.state.toLowerCase(),
      gate_status: prInfo.current ? 'current_head' : 'stale_head',
      exists: true,
    });
    const review = reviewArtifact(ctx, opts, prInfo, feature);
    if (review) artifacts.push(review);
  }
  const warnings = [];
  if (!prInfo) warnings.push('未发现当前 PR，跳过 PR/review 来源投影');
  else if (!artifacts.some((a) => a.role === 'review_verdict')) {
    warnings.push(`PR #${prInfo.number} 尚无精确 head 审查缓存，跳过 review 来源投影`);
  }
  for (const item of artifacts) {
    if (existingById(sources, item.source_id) == null && !item.exists && item.freshness === 'unavailable') {
      warnings.push(`来源文件缺失，登记为 unavailable: ${item.logical_source_id}`);
    }
  }
  return { artifacts, warnings };
}

/** @param {any[]} sources @param {string} id */
function existingById(sources, id) {
  return (sources || []).find((s) => s && s.id === id) || null;
}

/** @param {any} desired @param {any} existing */
function sameMetadata(desired, existing) {
  if (!existing) return false;
  return String(existing.role || '') === desired.role
    && String(existing.source_kind || '') === desired.source_kind
    && String(existing.revision || '') === String(desired.revision || '')
    && String(existing.freshness || '') === desired.freshness
    && String(existing.owner_status || '') === String(desired.owner_status || '')
    && String(existing.gate_status || '') === String(desired.gate_status || '');
}

/** @param {any[]} desiredArtifacts @param {any[]} existingSources @param {string} feature @param {boolean} hasPrContext */
function buildOps(desiredArtifacts, existingSources, feature, hasPrContext) {
  const ops = [];
  const desiredIds = new Set();
  for (const item of desiredArtifacts) {
    desiredIds.add(item.source_id);
    const existing = existingById(existingSources, item.source_id);
    let action = 'unchanged';
    if (!existing) action = 'register';
    else if (String(existing.role || '') !== item.role || String(existing.source_kind || '') !== item.source_kind) {
      action = 'register';
    } else if (!sameMetadata(item, existing)) action = 'update';
    item.action = action;
    if (action === 'register') {
      ops.push({ action, source_id: item.source_id, logical_source_id: item.logical_source_id, payload: item, artifact: item });
    } else if (action === 'update') {
      const updates = {
        freshness: item.freshness,
        owner_status: item.owner_status,
        gate_status: item.gate_status,
        revision: item.revision,
      };
      ops.push({ action, source_id: item.source_id, logical_source_id: item.logical_source_id, updates, artifact: item });
    }
  }
  const prefix = `wf.${feature}.`;
  const staleSources = [];
  // No PR context (check/approve hooks): preserve existing PR/review freshness.
  if (!hasPrContext) return { ops, staleSources };
  for (const existing of existingSources || []) {
    if (!existing || typeof existing !== 'object') continue;
    const id = String(existing.id || '');
    if (!id.startsWith(prefix)) continue;
    const isPr = id.startsWith(`${prefix}pr.`);
    const isReview = id.startsWith(`${prefix}review.`);
    if (!isPr && !isReview) continue;
    if (desiredIds.has(id)) continue;
    if (String(existing.freshness || '') === 'stale') continue;
    const updates = { freshness: 'stale' };
    if (existing.revision) updates.revision = String(existing.revision);
    const tail = id.slice(prefix.length).split('.').join(':');
    const logical = `wf:${feature}:${tail}`;
    const op = { action: 'stale', source_id: id, logical_source_id: logical, updates, existing };
    ops.push(op);
    staleSources.push({ source_id: id, logical_source_id: logical, revision: String(existing.revision || ''), action: 'stale' });
  }
  return { ops, staleSources };
}

/** @param {any} item */
function publicArtifact(item) {
  return {
    source_id: item.source_id,
    logical_source_id: item.logical_source_id,
    source_kind: item.source_kind,
    role: item.role,
    revision: item.revision,
    freshness: item.freshness,
    owner_status: item.owner_status,
    gate_status: item.gate_status,
    action: item.action,
  };
}

/** @param {string} goalId @param {any} p @param {boolean} dry */
function registerArgs(goalId, p, dry) {
  const args = [
    'register-authority-source', '--goal-id', goalId, '--source-id', p.source_id,
    '--source-ref', p.source_ref, '--source-kind', p.source_kind, '--role', p.role,
    '--freshness', p.freshness,
  ];
  if (p.owner_status) args.push('--owner-status', p.owner_status);
  if (p.gate_status) args.push('--gate-status', p.gate_status);
  args.push('--boundary', 'private_redacted');
  if (p.revision) args.push('--revision', p.revision);
  args.push('--no-global-sync');
  if (dry) args.push('--dry-run');
  return args;
}

/** @param {string} goalId @param {string} sourceId @param {any} updates @param {boolean} dry */
function updateArgs(goalId, sourceId, updates, dry) {
  const args = ['update-authority-source', '--goal-id', goalId, '--source-id', sourceId];
  if (updates.freshness) args.push('--freshness', updates.freshness);
  if (updates.owner_status) args.push('--owner-status', updates.owner_status);
  if (updates.gate_status) args.push('--gate-status', updates.gate_status);
  if (updates.revision) args.push('--revision', updates.revision);
  args.push('--no-global-sync');
  if (dry) args.push('--dry-run');
  return args;
}

/** @param {any} ctx @param {string} goalId @param {any[]} ops @param {number} [concurrency] */
async function preflightOps(ctx, goalId, ops, concurrency = 4) {
  if (!ops.length) return;
  const limit = Math.max(1, Math.min(ops.length, Number(concurrency) || 4));
  /** @type {string[]} */
  const failures = [];
  let next = 0, hasFailure = false;
  const worker = async () => {
    while (!hasFailure) {
      const idx = next;
      next += 1;
      if (idx >= ops.length) break;
      const op = ops[idx];
      const refs = op.payload ? [op.payload.source_ref] : [];
      const args = op.action === 'register'
        ? registerArgs(goalId, op.payload, true)
        : updateArgs(goalId, op.source_id, op.updates, true);
      const r = await (typeof ctx.loopxRunAsync === 'function' ? ctx.loopxRunAsync(args) : ctx.loopxRun(args));
      if (!r || r.status !== 0) {
        const detail = String((r && (r.stderr || r.stdout || r.error)) || '').trim().slice(0, 400);
        failures[idx] = `原生 ${op.action} 预检失败 (${op.source_id}, exit ${r ? r.status : 'null'}): ${scrub(detail, refs)}`;
        hasFailure = true;
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  for (let i = 0; i < failures.length; i += 1) {
    if (failures[i]) fail(failures[i]);
  }
}

/** @param {any} ctx @param {string} goalId @param {any[]} ops */
async function applyOps(ctx, goalId, ops) {
  for (const op of ops) {
    const refs = op.payload ? [op.payload.source_ref] : [];
    const args = op.action === 'register'
      ? registerArgs(goalId, op.payload, false)
      : updateArgs(goalId, op.source_id, op.updates, false);
    const label = op.action === 'register' ? 'register-authority-source' : 'update-authority-source';
    const r = await (typeof ctx.loopxRunAsync === 'function' ? ctx.loopxRunAsync(args) : ctx.loopxRun(args));
    if (!r || r.status !== 0) {
      const detail = String((r && (r.stderr || r.stdout || r.error)) || '').trim().slice(0, 400);
      fail(`${label} 失败 (${op.source_id}, exit ${r ? r.status : 'null'}): ${scrub(detail, refs)}`);
    }
  }
}

/** @param {any} source @param {string} label */
function assertSourceRedacted(source, label) {
  if (!source || typeof source !== 'object') return;
  if (source.source_ref_redacted === false || source.source_ref || source.raw_source_ref) {
    fail(`原生 authority-source 未脱敏 source_ref，需原生清理或迁移: ${label}`);
  }
}

/** @param {any[]} sources @param {string} feature */
function verifyFeatureRedaction(sources, feature) {
  const prefix = `wf.${feature}.`;
  for (const source of sources || []) {
    if (!source || typeof source !== 'object') continue;
    const id = String(source.id || '');
    if (!id.startsWith(prefix)) continue;
    assertSourceRedacted(source, id);
  }
}

/** @param {any[]} desiredArtifacts @param {any[]} staleSources @param {any} readback @param {string} feature */
function verifyReadback(desiredArtifacts, staleSources, readback, feature) {
  if (!readback.supported) fail(`原生 authority-sources 读回失败: ${readback.reason}`);
  verifyFeatureRedaction(readback.sources, feature);
  const byId = new Map();
  for (const s of readback.sources) if (s && s.id) byId.set(String(s.id), s);
  for (const item of desiredArtifacts) {
    const got = byId.get(item.source_id);
    if (!got) fail(`原生读回缺少 source-id: ${item.source_id}`);
    const checks = [
      ['role', item.role], ['source_kind', item.source_kind], ['revision', item.revision],
      ['freshness', item.freshness], ['gate_status', item.gate_status], ['owner_status', item.owner_status],
    ];
    for (const [field, expected] of checks) {
      if (expected && String(got[field] == null ? '' : got[field]) !== String(expected)) {
        fail(`原生读回字段不一致 (${item.source_id}.${field}): 期望 ${expected}，实际 ${got[field]}`);
      }
    }
    assertSourceRedacted(got, item.source_id);
  }
  for (const stale of staleSources) {
    const got = byId.get(stale.source_id);
    if (!got || String(got.freshness || '') !== 'stale') {
      fail(`旧 head 来源未降级为 stale: ${stale.source_id}`);
    }
  }
}

/** @param {any} ctx @param {any} opts */
async function attachEvidence(ctx, opts = {}) {
  const feature = String(opts.feature || '').trim();
  if (!feature || !SOURCE_ID_RE.test(feature)) {
    fail('evidence attach Feature 名称非法（仅允许 [A-Za-z0-9._-] 且以字母数字开头）', 2);
  }
  if (!ctx || !ctx.loopx || !ctx.loopx.available) fail('未检测到 loopx CLI，无法执行 evidence attach。');
  const resolved = resolveGoal(ctx, feature, opts);
  const before = listSources(ctx, resolved.goalId);
  if (!before.supported) {
    fail(`原生 authority-sources 能力不可用: ${before.reason}`, 1, 'AUTHORITY_SOURCES_UNSUPPORTED');
  }
  verifyFeatureRedaction(before.sources, feature);
  const { artifacts, warnings } = buildDesired(ctx, opts, resolved, before.sources);
  const hasPrContext = artifacts.some((item) => item && item.source_kind === 'github_pr');
  const { ops, staleSources } = buildOps(artifacts, before.sources, feature, hasPrContext);
  const execute = Boolean(opts.execute);
  const dryRun = !execute || Boolean(opts.dryRun);
  if (dryRun) {
    await preflightOps(ctx, resolved.goalId, ops, opts.preflightConcurrency);
  } else if (ops.length === 0) {
    verifyReadback(artifacts, staleSources, before, feature);
  } else {
    await preflightOps(ctx, resolved.goalId, ops, opts.preflightConcurrency);
    await applyOps(ctx, resolved.goalId, ops);
    const readback = listSources(ctx, resolved.goalId);
    verifyReadback(artifacts, staleSources, readback, feature);
  }
  return {
    schema_version: ATTACH_SCHEMA, feature, goal_id: resolved.goalId,
    dry_run: dryRun, executed: !dryRun, changed: !dryRun && ops.length > 0,
    planned_changes: ops.length,
    operations: ops.map((op) => ({ action: op.action, source_id: op.source_id, logical_source_id: op.logical_source_id })),
    artifacts: artifacts.map(publicArtifact), stale_sources: staleSources, warnings,
  };
}

/** @param {any} ctx @param {string[]} argv */
async function cmdEvidence(ctx, argv) {
  const sub = argv[0] || '';
  if (!sub || sub === '--help' || sub === '-h') { ctx.out(EVIDENCE_HELP); return 0; }
  if (sub !== 'attach') fail(`未知 evidence 操作: ${sub}。可用操作: attach`, 2);
  const opts = parseAttachArgs(argv.slice(1));
  const result = await attachEvidence(ctx, { ...opts, autoPr: true });
  ctx.out(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

/**
 * Non-blocking hook used by approve/check/pr/review. Never throws and never
 * changes the caller's exit code or Gate/Receipt/Review conclusions.
 * @param {any} ctx
 * @param {any} opts
 */
async function safeProjectEvidence(ctx, opts = {}) {
  try {
    if (!ctx || !ctx.loopx || !ctx.loopx.available) return { ok: false, skipped: true, reason: 'loopx_unavailable' };
    const feature = String(opts.feature || '').trim();
    if (!feature) return { ok: false, skipped: true, reason: 'no_feature' };
    if (!ctx.registryPath || !fs.existsSync(ctx.registryPath)) {
      return { ok: false, skipped: true, reason: 'registry_missing' };
    }
    const active = typeof ctx.featurePath === 'function' ? ctx.featurePath(feature) : '';
    const archived = typeof ctx.archivedFeaturePath === 'function' ? ctx.archivedFeaturePath(feature) : '';
    if ((!active || !fs.existsSync(active)) && (!archived || !fs.existsSync(archived))) {
      return { ok: false, skipped: true, reason: 'capsule_missing' };
    }
    const result = await attachEvidence(ctx, {
      ...opts,
      feature,
      execute: true,
      dryRun: false,
      autoPr: Boolean(opts.autoPr),
    });
    return { ok: true, changed: Boolean(result.changed), artifacts: result.artifacts, warnings: result.warnings };
  } catch (err) {
    if (err && err.code === 'AUTHORITY_SOURCES_UNSUPPORTED') {
      return { ok: false, skipped: true, reason: 'unsupported' };
    }
    const message = err instanceof Error ? err.message : String(err);
    if (ctx && typeof ctx.errt === 'function') {
      const first = message.split('\n')[0];
      ctx.errt(`[WARN] evidence 原生投影失败（不阻断，不改写 Gate/Receipt/审查结论）: ${first}\n`);
    }
    return { ok: false, warning: message };
  }
}

/**
 * Read-only artifact alert projection for `status --next`.
 * Returns drift_alarm-shaped items only when native authority-sources is
 * supported/readable; unsupported legacy fakes yield an empty list.
 * @param {any} ctx
 * @param {{feature?:string, goalId?:string, terminal?:string, prNumber?:string}} opts
 */
function collectArtifactAlerts(ctx, opts = {}) {
  try {
    if (opts.terminal && opts.terminal !== 'active') return [];
    const feature = String(opts.feature || '').trim();
    const goalId = String(opts.goalId || '').trim();
    if (!feature || !goalId || !ctx || !ctx.loopx || !ctx.loopx.available) return [];
    if (!ctx.registryPath || !fs.existsSync(ctx.registryPath)) return [];
    const data = listSources(ctx, goalId);
    if (!data.supported) return [];
    const sources = data.sources || [];
    const prefix = `wf.${feature}.`;
    const recovery = `loopx-flow evidence attach ${feature} --execute`;
    const alerts = [];
    const missing = (logical) => {
      alerts.push({
        kind: 'authority_source_missing',
        severity: 'WARN',
        detail: `原生 authority-source 缺失: ${logical}`,
        recovery_command: recovery,
      });
    };
    if (!sources.some((s) => s && s.id === `${prefix}prd`)) missing(`wf:${feature}:prd`);
    if (!sources.some((s) => s && s.id === `${prefix}design`)) missing(`wf:${feature}:design`);
    if (!sources.some((s) => s && s.id === `${prefix}contract`)) missing(`wf:${feature}:contract`);
    if (!sources.some((s) => s && String(s.id || '').startsWith(`${prefix}evidence.`))) {
      missing(`wf:${feature}:evidence`);
    }
    const prNumber = String(opts.prNumber || '').trim();
    if (/^\d+$/.test(prNumber)) {
      if (!sources.some((s) => s && s.id === `${prefix}pr.${prNumber}`)) {
        missing(`wf:${feature}:pr:${prNumber}`);
      }
      if (!sources.some((s) => s && String(s.id || '').startsWith(`${prefix}review.${prNumber}.`))) {
        missing(`wf:${feature}:review:${prNumber}`);
      }
    }
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      const id = String(source.id || '');
      if (!id.startsWith(prefix)) continue;
      const freshness = String(source.freshness || '').trim().toLowerCase();
      if (!freshness || freshness === 'current') continue;
      const token = freshness.replace(/[^a-z0-9_]/g, '_');
      const tail = id.slice(prefix.length).split('.').join(':');
      const logical = `wf:${feature}:${tail}`;
      alerts.push({
        kind: `authority_source_${token}`,
        severity: 'WARN',
        detail: `原生 authority-source 新鲜度=${freshness}: ${logical} revision=${source.revision || '-'}`,
        recovery_command: recovery,
      });
    }
    alerts.sort((a, b) => String(a.kind + a.detail).localeCompare(String(b.kind + b.detail)));
    return alerts;
  } catch (_) {
    return [];
  }
}

module.exports = {
  cmdEvidence,
  parseAttachArgs,
  attachEvidence,
  safeProjectEvidence,
  collectArtifactAlerts,
  sourceIds,
  _internal: { listSources, resolveGoal, buildDesired, buildOps },
};
