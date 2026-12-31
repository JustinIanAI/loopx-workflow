// @ts-check
'use strict';

/**
 * Async read-only probe helpers for `status --next` (`lib/workflows/status-next-probes.js`).
 * Keeps shared `ctx.stdout`/`ctx.stderr` immutable so concurrent probes never interleave streams.
 */
const fs = require('node:fs');
const path = require('node:path');
const { FlowFailure, COLOR } = require('./runtime');

/** @param {any} ctx @param {string} feature @param {string} sha @param {string} [goalId] */
async function gate1UserGateEvidenceAsync(ctx, feature, sha, goalId = '') {
  if (!goalId) {
    const cf = path.join(ctx.featurePath(feature), '04-contract.md');
    const af = ctx.archivedFeaturePath ? path.join(ctx.archivedFeaturePath(feature), '04-contract.md') : '';
    const ct = fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8') : (af && fs.existsSync(af) ? fs.readFileSync(af, 'utf8') : '');
    const ident = require('../feature-identity').resolveFeatureIdentity({
      cliFeature: feature, contractText: ct, registryPath: ctx.registryPath,
      projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'read',
    });
    if (!ident.ok) return { status: 2, evidence: '', diagnostic: `${ident.code}: ${ident.message}` };
    goalId = ident.goal_id;
  }
  const args = ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'user'];
  const r = typeof ctx.readLoopxJsonAsync === 'function'
    ? await ctx.readLoopxJsonAsync('todo.list', args)
    : ctx.readLoopxJson('todo.list', args);
  if (r.status !== 0 || !r.payload) return { status: 2, evidence: '', diagnostic: r.diagnostic || r.stderr || r.raw || '' };
  const rows = (r.payload.todos || []).filter((/** @type {any} */ t) => (
    t.task_class === 'user_gate' && t.decision_outcome === 'approve'
    && t.decision_scope && t.decision_scope.scope_key === sha && !t.superseded_by
  ));
  if (!rows.length) return { status: 1, evidence: '' };
  return { status: 0, evidence: String(rows[rows.length - 1].evidence || '') };
}

/**
 * @param {any} ctx @param {string} feature @param {string} sha @param {string} [goalId]
 * @param {{ out?: (s: string) => void, err?: (s: string) => void }} [opts]
 */
async function gate1VerifyAuthorizationAsync(ctx, feature, sha, goalId = '', opts = {}) {
  const gate1 = require('./gate1-contract');
  const out = typeof opts.out === 'function' ? opts.out : (/** @type {string} */ s) => ctx.out(s);
  const err = typeof opts.err === 'function' ? opts.err : (/** @type {string} */ s) => ctx.errt(s);
  gate1.requireAuthConfig(ctx);
  const mode = gate1.authMode(ctx);
  const ev = await gate1UserGateEvidenceAsync(ctx, feature, sha, goalId);
  if (ev.status === 2) {
    if (ev.diagnostic) err(ev.diagnostic);
    throw new FlowFailure('[-] [FAIL-CLOSED] 读取 user_gate 授权记录失败（LoopX todo list 载荷不可用或 schema_version 漂移），见上方诊断。');
  }
  if (!ev.evidence) throw new FlowFailure('[-] [FAIL-CLOSED] 缺少当前 SHA 对应的 user_gate approve 授权记录。');
  const acceptedBy = gate1.authAcceptedBy(ctx);
  const risk = gate1.authRisk(ctx);
  /** @type {Record<string, string>} */
  const fields = {};
  for (const part of ev.evidence.split(/[;\n]/)) {
    const i = part.indexOf('=');
    if (i > 0) fields[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  for (const k of ['authorization_mode', 'contract_sha', 'spec_commit', 'feature', 'principal']) {
    if (!fields[k]) throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 授权证据缺键: ${k}`);
  }
  if (fields.authorization_mode !== mode) throw new FlowFailure('[-] [FAIL-CLOSED] Gate1 授权证据 mode 与配置不一致');
  const epoch = gate1.authEpoch(ctx);
  if (epoch && fields.authorization_mode_epoch !== epoch) {
    throw new FlowFailure(
      '[-] [FAIL-CLOSED] Gate1 授权证据的 authorization_mode_epoch 与当前配置不一致（切换授权模式会作废旧签批）。\n'
      + '🛠️ 修复指令: 重新执行 loopx-flow approve contract <feature> 以获得绑定当前授权纪元的 Gate1 授权。',
    );
  }
  if (fields.contract_sha !== sha) throw new FlowFailure('[-] [FAIL-CLOSED] Gate1 授权证据 contract_sha 与当前 SHA 不一致');
  if (mode === 'single_owner') {
    if (!fields.risk_acceptance || fields.principal !== acceptedBy || fields.risk_acceptance !== risk) {
      throw new FlowFailure('[-] [FAIL-CLOSED] single_owner Gate1 授权证据 principal/risk_acceptance 不一致');
    }
  }
  out(`[✓] Gate1 授权记录核验通过 (${mode})\n`);
}

/**
 * @param {any} ctx @param {string} feature
 * @param {{ capture?: boolean, mode?: 'read' | 'write', goalId?: string, branch?: string }} [opts]
 */
async function verifyContractStageAsync(ctx, feature, opts = {}) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const emit = (/** @type {string} */ s) => { out.push(s); if (!opts.capture) ctx.out(s); };
  const emiterr = (/** @type {string} */ s) => { err.push(s); if (!opts.capture) ctx.errt(s); };
  const file = path.join(ctx.featurePath(feature), '04-contract.md');
  const archived = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
  const target = fs.existsSync(file) ? file : (fs.existsSync(archived) ? archived : '');
  if (!target) {
    emiterr(`${COLOR.red}[-] [GATE FAIL] 未找到契约文件: ${file}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  const text = fs.readFileSync(target, 'utf8');
  if (!/Contract-Status.*FROZEN & APPROVED/.test(text)) {
    emiterr(`${COLOR.red}[-] [GATE FAIL] 阶段 4 契约未冻结或未批准: ${target}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  try { ctx.requireRegistry(); } catch (e) {
    emiterr(`${COLOR.red}${e instanceof Error ? e.message : String(e)}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  const currentSha = ctx.sha256File(target);
  const branch = opts.branch !== undefined ? opts.branch : ctx.branch();
  const ident = require('../feature-identity').resolveFeatureIdentity({
    cliFeature: feature,
    cliGoalId: typeof opts.goalId === 'string' ? opts.goalId : '',
    branch,
    contractText: text,
    registryPath: ctx.registryPath,
    projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '',
    mode: opts.mode === 'read' ? 'read' : 'write',
  });
  if (!ident.ok) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] Goal 身份解析失败 (${ident.code}): ${ident.message}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  const goalId = ident.goal_id;
  let locked = '';
  let found = false;
  try {
    const reg = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8'));
    const g = (reg.goals || []).find((/** @type {any} */ x) => (
      x && (x.id === goalId || x.goal_id === goalId || x.id === `${feature}-feature` || x.goal_id === `${feature}-feature`)
    ));
    if (g) {
      found = true;
      locked = String((g.control_plane && g.control_plane.progress_review && g.control_plane.progress_review.contract_revision)
        || (g.progress_review && g.progress_review.contract_revision) || '');
    }
  } catch (_) {}
  if (!found) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] 目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: ${goalId})！${COLOR.nc}\n`
      + '💡 为什么阻断？契约标记为 FROZEN & APPROVED，但注册表中未登记对应 Goal，存在虚假审批或状态脱管风险。\n'
      + `🛠️ 修复指令: 由决策者执行审批以锁定指纹: loopx-flow approve contract ${feature}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  if (!locked) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] 契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION)！${COLOR.nc}\n`
      + `🛠️ 修复指令: 由决策者执行审批以锁定指纹: loopx-flow approve contract ${feature}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  if (locked !== currentSha) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] 契约已被篡改 (CONTRACT_TAMPERED)! 契约指纹不一致，门禁物理熔断！${COLOR.nc}\n`
      + `    文件当前 SHA256: ${COLOR.bold}${currentSha}${COLOR.nc}\n`
      + `    已锁定基线指纹: ${COLOR.bold}${locked}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  try {
    await gate1VerifyAuthorizationAsync(ctx, feature, currentSha, goalId, { out: emit, err: emiterr });
  } catch (e) {
    emiterr(e instanceof Error ? e.message : String(e));
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  emit(`${COLOR.green}[✓] [GATE PASS] 阶段 4 契约双重锚定核验通过 (SHA256: ${currentSha})${COLOR.nc}\n`);
  return { ok: true, code: 0, out: out.join(''), err: err.join(''), sha: currentSha };
}

/** @param {any} ctx @param {string} goalId */
async function listSourcesAsync(ctx, goalId) {
  /** @type {any[]} */
  const all = [];
  let offset = 0;
  for (let page = 0; page < 100; page += 1) {
    const args = ['--format', 'json', 'authority-sources', '--goal-id', goalId, '--offset', String(offset), '--limit', '100'];
    const r = typeof ctx.loopxRunAsync === 'function' ? await ctx.loopxRunAsync(args) : ctx.loopxRun(args);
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

/**
 * Pure in-memory artifact alert projection from pre-fetched authority sources.
 * @param {{ supported?: boolean, sources?: any[] } | null | undefined} data
 * @param {{ feature?: string, prNumber?: string }} [opts]
 */
function evaluateArtifactAlerts(data, opts = {}) {
  try {
    if (!data || !data.supported) return [];
    const feature = String(opts.feature || '').trim();
    if (!feature) return [];
    const sources = Array.isArray(data.sources) ? data.sources : [];
    const prefix = `wf.${feature}.`;
    const recovery = `loopx-flow evidence attach ${feature} --execute`;
    /** @type {Array<{ kind: string, severity: string, detail: string, recovery_command: string }>} */
    const alerts = [];
    const missing = (/** @type {string} */ logical) => {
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
    if (!sources.some((s) => s && String(s.id || '').startsWith(`${prefix}evidence.`))) missing(`wf:${feature}:evidence`);
    const prNumber = String(opts.prNumber || '').trim();
    if (/^\d+$/.test(prNumber)) {
      if (!sources.some((s) => s && s.id === `${prefix}pr.${prNumber}`)) missing(`wf:${feature}:pr:${prNumber}`);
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

/**
 * Resolve PR via GitHub (targeted server-side search fallback) and immediately chain
 * `loopx pr-review --check-merge-readiness` while sibling probes are still running.
 * @param {any} ctx @param {string} feature @param {string} branchName @param {(prs: any[]) => any} selectPr
 */
async function resolvePrAndReadinessAsync(ctx, feature, branchName, selectPr) {
  let list = typeof ctx.gh.listPrsByHeadAsync === 'function'
    ? await ctx.gh.listPrsByHeadAsync(branchName, 'all', 30)
    : ctx.gh.listPrsByHead(branchName, 'all', 30);
  const ghRc = list.ok ? 0 : 1;
  let ghOut = JSON.stringify(list.prs || []);
  const exactPrefix = `feature/${feature}`;
  if (list.ok && (!list.prs || list.prs.length === 0) && branchName === exactPrefix) {
    const query = `head:${exactPrefix}/`;
    const wide = typeof ctx.gh.searchPrsAsync === 'function'
      ? await ctx.gh.searchPrsAsync(query, 'all', 30)
      : { ok: false, prs: [] };
    const filtered = (wide.prs || []).filter((/** @type {any} */ x) => (
      x && typeof x.headRefName === 'string'
      && (x.headRefName === exactPrefix || x.headRefName.startsWith(`${exactPrefix}/`))
    ));
    if (filtered.length) {
      list = { ok: true, prs: filtered };
      ghOut = JSON.stringify(filtered);
    }
  }
  let prRc = 0; let prOut = ''; let prNumber = ''; let prHead = ''; let resolvedBranch = branchName;
  const pick = selectPr(list.prs || []);
  if (pick) {
    prNumber = String(pick.number || '');
    prHead = String(pick.headRefOid || '');
    if (pick.headRefName) resolvedBranch = String(pick.headRefName);
    if (prNumber && prHead) {
      const prArgs = ['--format', 'json', 'pr-review', '--check-merge-readiness', `${prNumber}@${prHead}`, '--format', 'json'];
      const r = typeof ctx.readLoopxJsonAsync === 'function'
        ? await ctx.readLoopxJsonAsync('pr-review.merge-readiness', prArgs, { parseFailure: true })
        : ctx.readLoopxJson('pr-review.merge-readiness', prArgs, { parseFailure: true });
      prRc = r.status ?? 1;
      prOut = r.payload ? JSON.stringify(r.payload) : '';
    }
  }
  return { ghRc, ghOut, prRc, prOut, prNumber, prHead, branchName: resolvedBranch };
}

module.exports = {
  gate1UserGateEvidenceAsync,
  gate1VerifyAuthorizationAsync,
  verifyContractStageAsync,
  listSourcesAsync,
  evaluateArtifactAlerts,
  resolvePrAndReadinessAsync,
};
