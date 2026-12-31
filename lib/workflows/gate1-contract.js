// @ts-check
'use strict';

/**
 * Auth config and Gate 1 spec/decisions/contract freezing helpers (extracted from auth-gate.js).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { FlowFailure } = require('./runtime');
const { verifyContractSpec } = require('../contract-spec');
const { jsonPathGet } = require('../infra/json');
const {
  normalizeLogin,
  matchGateCommentAuthor,
  parseGateCommentFields,
} = require('../domain/decisions');
const statusChecks = require('../domain/status-checks'), trustedCfg = require('../infra/trusted-config');

function authConfigPath(ctx) { return path.join(ctx.projectRoot, 'loopx-workflow.config.json'); }

/** @param {any} ctx @param {{ baseRef?: string, allowWorktree?: boolean, strict?: boolean }} [opts] @returns {any} */
function readAuthConfig(ctx, opts) {
  const root = ctx && ctx.projectRoot ? ctx.projectRoot : process.cwd();
  const baseRef = (opts && opts.baseRef) || (ctx && ctx.trustedBaseRef) || '';
  const r = trustedCfg.readTrustedConfig(root, { baseRef, allowWorktree: !!(opts && opts.allowWorktree), strict: !!(opts && opts.strict) });
  return r.ok && r.found ? r.config : null;
}

function validateAuthConfig(config) {
  if (!config || config.schema_version !== 'loopx_workflow_config_v0') return 'schema_version 非法';
  if (!['independent', 'single_owner'].includes(config.authorization_mode)) return 'authorization_mode 非法';
  if (config.authorization_mode === 'single_owner') {
    const r = config.single_owner_risk_acceptance;
    if (!r || typeof r.accepted_by !== 'string' || !r.accepted_by || typeof r.accepted_at !== 'string' || !r.accepted_at)
      return 'single_owner 缺 risk acceptance';
  }
  const rebind = config.gate2_rebind;
  if (rebind !== undefined && rebind !== null && rebind !== false && rebind !== 'off' && rebind !== 'patch_id') {
    return `gate2_rebind 非法: ${JSON.stringify(rebind)}（只接受关闭态 false/null/"off" 或 "patch_id"）`;
  }
  const ep = config.authorization_mode_epoch;
  if (ep !== undefined && (typeof ep !== 'string' || !ep.trim())) return 'authorization_mode_epoch 非法（必须是非空字符串）';
  return statusChecks.validateRequiredStatusChecks(config.required_status_checks);
}

/** @param {any} ctx @param {any} [opts] */
function authEpoch(ctx, opts) {
  const c = readAuthConfig(ctx, opts);
  return c && typeof c.authorization_mode_epoch === 'string' ? c.authorization_mode_epoch.trim() : '';
}

/** @param {any} ctx @param {any} [opts] @returns {{ mode: 'off'|'patch_id', raw: any }} */
function gate2RebindSetting(ctx, opts) {
  const cfg = readAuthConfig(ctx, opts), raw = cfg ? cfg.gate2_rebind : undefined;
  if (raw === undefined || raw === null || raw === false || raw === 'off') return { mode: 'off', raw };
  if (raw === 'patch_id') return { mode: 'patch_id', raw };
  const msg = `loopx-workflow.config.json 的 gate2_rebind 非法: ${JSON.stringify(raw)}（只接受关闭态 false/null/"off" 或 "patch_id"）`;
  throw new FlowFailure(`[-] [FAIL-CLOSED] ${msg}`);
}

/** @param {any} ctx @param {any} [opts] */
function gate2RebindMode(ctx, opts) { return gate2RebindSetting(ctx, opts).mode; }

/** @param {any} ctx @param {any} [opts] */
function requireAuthConfig(ctx, opts) {
  const root = ctx && ctx.projectRoot ? ctx.projectRoot : process.cwd();
  const baseRef = (opts && opts.baseRef) || (ctx && ctx.trustedBaseRef) || '';
  const res = trustedCfg.readTrustedConfig(root, { baseRef, allowWorktree: !!(opts && opts.allowWorktree), strict: !!(opts && opts.strict) });
  const label = res.ref ? `${res.ref}:loopx-workflow.config.json` : authConfigPath(ctx);
  if (!res.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 读取可信基线授权配置失败: ${res.error || label}`);
  if (!res.found || !res.config) throw new FlowFailure(`[-] [FAIL-CLOSED] 缺少授权配置: ${label}`);
  const reason = validateAuthConfig(res.config);
  if (reason) throw new FlowFailure(`[-] [FAIL-CLOSED] 授权配置校验失败: ${label}\n${reason}`);
  return res.config;
}

/** @param {any} ctx @param {any} [opts] */
function authMode(ctx, opts) { const c = readAuthConfig(ctx, opts); return c ? String(c.authorization_mode || '') : ''; }
/** @param {any} ctx @param {any} [opts] */
function authAcceptedBy(ctx, opts) {
  const c = readAuthConfig(ctx, opts);
  return c && c.single_owner_risk_acceptance ? String(c.single_owner_risk_acceptance.accepted_by || '') : '';
}
/** @param {any} ctx @param {any} [opts] */
function authAcceptedAt(ctx, opts) {
  const c = readAuthConfig(ctx, opts);
  return c && c.single_owner_risk_acceptance ? String(c.single_owner_risk_acceptance.accepted_at || '') : '';
}
/** @param {any} ctx @param {any} [opts] */
function authRisk(ctx, opts) { const by = authAcceptedBy(ctx, opts); const at = authAcceptedAt(ctx, opts); return by && at ? `${by}@${at}` : ''; }

/** @param {any} ctx @param {string} mode @param {string} acceptedBy @param {string} acceptedAt */
function writeAuthConfig(ctx, mode, acceptedBy = '', acceptedAt = '') {
  const file = authConfigPath(ctx);
  /** @type {Record<string, any>} */
  const data = { schema_version: 'loopx_workflow_config_v0', authorization_mode: mode };
  if (mode === 'single_owner') data.single_owner_risk_acceptance = { accepted_by: acceptedBy, accepted_at: acceptedAt };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return file;
}

/** @param {any} ctx */
function ghLogin(ctx) {
  const r = ctx.gh.getViewer();
  return r.ok ? r.login : '';
}

/** @param {any} ctx @param {string} feature */
function gate1SpecComplete(ctx, feature) {
  const contract = path.join(ctx.featurePath(feature), '04-contract.md');
  const stories = path.join(ctx.featurePath(feature), '03-stories.md');
  if (!fs.existsSync(contract)) return { ok: false, errors: ['contract missing'] };
  return verifyContractSpec({
    contractText: fs.readFileSync(contract, 'utf8'),
    storiesText: fs.existsSync(stories) ? fs.readFileSync(stories, 'utf8') : '',
    hasStoriesFile: fs.existsSync(stories),
  });
}

/** @param {any} ctx @param {string} feature */
function presentationStateFile(ctx, feature) { return path.join(ctx.projectRoot, '.loopx', 'presentation', `${feature}.json`); }

/** @param {string} file */
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (_) { return ''; } }

/** @param {string} file */
function decisionsStatusLines(file) {
  const text = readText(file);
  return text.split('\n').filter((line) => /^[ \t]*(>[ \t]*)*(status[ \t]*:|([-*][ \t]*)?\*\*(Status|方案状态|状态|决策状态)\*\*[ \t]*[:：])/i.test(line));
}

/** @param {string} file */
function decisionsStatusValues(file) {
  return decisionsStatusLines(file).map((line) => {
    const half = line.split(':')[0];
    const full = line.split('：')[0];
    let value;
    if (!line.includes(':')) value = line.slice(line.indexOf('：') + 1);
    else if (!line.includes('：')) value = line.slice(line.indexOf(':') + 1);
    else value = half.length <= full.length ? line.slice(line.indexOf(':') + 1) : line.slice(line.indexOf('：') + 1);
    return value
      .replace(/^[ \t]+|[ \t]+$/g, '')
      .replace(/[`*"]/g, '')
      .replace(/^[Ss][Tt][Aa][Tt][Uu][Ss][ \t]*:[ \t]*/, '')
      .replace(/（/g, '(').replace(/）/g, ')')
      .toLowerCase();
  });
}

const DECISIONS_STATUS_WHITELIST_RE = new RegExp(
  '^((proposed|draft)([ \\t]*[（(].*)?$|approved([ \\t]+by([ \\t]+human)?)?[ \\t]*([（(].*)?$|(待评审|草案|提议|已批准|进行中)[ \\t]*$)',
);
const DECISIONS_STATUS_LIKE_RE = /^[ \t>|#*+~-]*\*{0,2}(状态|status)\*{0,2}[ \t]*[:：|]/i;
const DECISIONS_EXPLICIT_VETO_RE = /(reject|denied|deferred|supersed|否决|驳回|挂起|撤回|撤销|过期|未生效)/i;
const DECISIONS_APPROVED_VALUE_RE = /^approved([ \t]+by([ \t]+human)?)?[ \t]*(\([^)]*\))?[ \t]*$/;
const DECISIONS_STAMP_NOTE_RE = /^\([^() \t]+@[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}\)$/;
const DECISIONS_APPROVED_NEGATION_RE = new RegExp(
  '(pending|superseded|supersede|legal|reject|denied|deferred|hold|draft|proposed|needs|revision|否决|驳回|挂起|撤回|撤销|过期|未生效|待)', 'i',
);

/** @param {string} file */
function decisionsIsVetoed(file) {
  const lines = decisionsStatusLines(file);
  const likeCount = readText(file).split('\n').filter((l) => DECISIONS_STATUS_LIKE_RE.test(l)).length; if (likeCount > lines.length) return true;
  if (lines.length === 0) return /状态|status/i.test(readText(file));
  for (const value of decisionsStatusValues(file)) {
    if (!DECISIONS_STATUS_WHITELIST_RE.test(value)) return true;
    const m = value.match(/^(proposed|draft)[ \t]*\((.*)\)$/); if (m && DECISIONS_EXPLICIT_VETO_RE.test(m[2])) return true;
  }
  return false;
}

/** @param {string} file */
function decisionsIsApproved(file) {
  const values = decisionsStatusValues(file);
  if (values.length === 0) return false;
  for (const value of values) {
    if (!DECISIONS_APPROVED_VALUE_RE.test(value)) return false;
    if (value.includes('(')) {
      const note = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'));
      if (!DECISIONS_STAMP_NOTE_RE.test(`(${note})`) && DECISIONS_APPROVED_NEGATION_RE.test(note)) return false;
    }
  }
  return true;
}

/** @param {string} file */
function decisionsHasContent(file) {
  const text = readText(file);
  let fm = false;
  for (const line of text.split('\n')) {
    if (!fm && /^---[ \t\r]*$/.test(line)) { fm = true; continue; }
    if (fm) { if (/^---[ \t\r]*$/.test(line)) fm = false; continue; }
    if (!/^[ \t]*#/.test(line) && !/^[ \t]*(---|===)[ \t]*$/.test(line) && line.trim()) return true;
  }
  return false;
}

/** @param {string} file @param {string} operator @param {string} timestamp */
function stampDecisions(file, operator, timestamp) {
  const stamp = `APPROVED BY HUMAN (${operator}@${timestamp})`;
  let text = readText(file);
  const carrier = /^([ \t]*(?:>[ \t]*)*)(?:[-*][ \t]*)?(?:\*\*(Status|方案状态|状态|决策状态)\*\*[ \t]*[:：]|status[ \t]*:)[^\r\n]*/gim;
  let hit = 0;
  text = text.replace(carrier, (_m, prefix, label) => {
    hit += 1;
    return `${prefix}${label ? '- **Status**: ' : 'status: '}${stamp}`;
  });
  const hasFm = /^---[ \t]*\r?\n/.test(text);
  const fm = hasFm ? /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?=\r?\n|$)/m.exec(text) : null;
  if (fm) {
    const nl = fm[0].includes('\r\n') ? '\r\n' : '\n';
    const body = fm[1].replace(/\r?\n$/, '');
    const lines = body ? body.split(/\r?\n/) : [];
    const idx = lines.findIndex((l) => /^status[ \t]*:/i.test(l));
    if (idx >= 0) {
      lines[idx] = `status: ${stamp}`;
      text = `---${nl}${lines.join(nl)}${nl}---${text.slice(fm[0].length)}`;
    } else if (hit === 0) {
      lines.unshift(`status: ${stamp}`);
      text = `---${nl}${lines.join(nl)}${nl}---${text.slice(fm[0].length)}`;
    }
  } else if (hit === 0) {
    text = `- **Status**: ${stamp}\n${text}`;
  }
  fs.writeFileSync(file, text);
}

/** @param {string} file */
function stampIndex(file) {
  let text = readText(file);
  if (/\*{0,2}Contract Status\*{0,2}\s*[:：]/.test(text)) {
    text = text.replace(/^.*\*{0,2}Contract Status\*{0,2}\s*[:：].*$/m, '- **Contract Status**: FROZEN & APPROVED');
  }
  if (/\*{0,2}Current Status\*{0,2}\s*[:：]/.test(text)) {
    text = text.replace(/^.*\*{0,2}Current Status\*{0,2}\s*[:：].*$/m, '- **Current Status**: APPROVED (Stage 5 TDD Ready)');
  }
  fs.writeFileSync(file, text);
}

/** @param {string} src @param {string} dst */
function freezeContract(src, dst) {
  let text = readText(src);
  const line = '- **Contract-Status**: FROZEN & APPROVED';
  if (/Contract-Status/i.test(text)) text = text.replace(/.*Contract-Status.*$/m, line);
  else text = `${line}\n${text}`;
  fs.writeFileSync(dst, text);
}

/** @param {any} ctx @param {string} feature */
function gate1PublicationPreflight(ctx, feature) {
  const specDir = `specs/features/${feature}`;
  if (!require('../paths').findOnPath('gh', ctx.env.PATH)) throw new FlowFailure('[-] [FAIL-CLOSED] Gate1 发布前置失败: 未检测到 gh CLI，无法核验远端 PR。');
  const missing = [];
  for (const f of ['01-decisions.md', '04-contract.md']) {
    const r = ctx.git(['ls-files', '--error-unmatch', `${specDir}/${f}`], { cwd: ctx.projectRoot });
    if (r.status !== 0) missing.push(`${specDir}/${f}`);
  }
  if (fs.existsSync(path.join(ctx.projectRoot, specDir, '03-stories.md'))) {
    const r = ctx.git(['ls-files', '--error-unmatch', `${specDir}/03-stories.md`], { cwd: ctx.projectRoot });
    if (r.status !== 0) missing.push(`${specDir}/03-stories.md`);
  }
  if (missing.length) {
    throw new FlowFailure(
      `[-] [FAIL-CLOSED] Gate1 发布前置失败: 规格包未被 Git 跟踪: ${missing.join(' ')}\n`
      + '💡 为什么阻断？审批人不在执行 Agent 的机器上，只有被跟踪并推送的规格包才能进入 PR 被审阅。\n'
      + `🛠️ 修复指令: git add ${specDir} && git commit -m "docs(${feature}): publish spec package" && git push`,
    );
  }
  const marker = presentationStateFile(ctx, feature);
  if (fs.existsSync(marker)) {
    throw new FlowFailure(
      `[-] [FAIL-CLOSED] Gate1 发布前置失败: 存在 presentation=pending 标记 (${marker})。\n`
      + `🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create ${feature} --draft，成功后再 approve。`,
    );
  }
  const pending = ctx.git(['status', '--porcelain', '--untracked-files=all', '--', specDir], { cwd: ctx.projectRoot }).stdout;
  if (pending.trim()) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: 规格包存在未提交或未跟踪文件:\n${pending.trim()}`);
  }
  const branch = ctx.branch();
  if (!branch || branch === 'HEAD') throw new FlowFailure('[-] [FAIL-CLOSED] Gate1 发布前置失败: 当前处于 detached HEAD，无法绑定远端分支。');
  const head = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
  const remote = String(ctx.git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]).stdout || '').split('\n').filter(Boolean)[0] || '';
  if (!remote) throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: 分支 ${branch} 尚未推送到 origin。\n🛠️ 修复指令: git push -u origin ${branch}`);
  const remoteSha = remote.split(/\s+/)[0] || '';
  if (remoteSha !== head) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: 本地 HEAD (${head}) 与 origin/${branch} (${remoteSha}) 不一致。`);
  }
  const snap = ctx.gh.getPrSnapshot(branch);
  if (!snap.ok || !snap.pr || String(snap.pr.state).toUpperCase() !== 'OPEN' || !snap.pr.url) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: 分支 ${branch} 没有可读的 PR。\n🛠️ 修复指令: loopx-flow pr create ${feature} --draft`);
  }
  if (snap.pr.headRefOid && snap.pr.headRefOid !== head) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: PR #${snap.pr.number} head (${snap.pr.headRefOid}) 与本地 HEAD (${head}) 不一致。`);
  }
  ctx.errt(`[✓] Gate1 发布前置通过: PR #${snap.pr.number} (${branch}@${head.slice(0, 12)}) 可读，规格包已跟踪并推送。`);
  return snap;
}

/**
 * @param {any} ctx @param {string|number} pr @param {string} marker
 * @param {string} idMode @param {string} idLogin @param {string} selfKey
 * @param {Record<string,string>} need @param {any[]|null} [preloadedComments]
 */
function gateCommentAuthorFromComments(ctx, pr, marker, idMode, idLogin, selfKey, need, preloadedComments = null) {
  let comments = preloadedComments;
  if (!Array.isArray(comments)) {
    const rest = ctx.gh.getIssueComments(pr);
    if (!rest.ok) return '';
    comments = rest.comments;
  }
  return matchGateCommentAuthor(comments.map((c) => ({ body: c.body, user: c.author || c.user })), { marker, idMode, idLogin, selfKey, need });
}

/** @param {any} ctx @param {string} feature @returns {string} */
function gate1PrHeadBranch(ctx, feature) {
  const b = typeof ctx.branch === 'function' ? String(ctx.branch() || '') : '';
  const base = `feature/${feature}`;
  if (!b.startsWith(`${base}/`)) return base;
  const seg = b.slice(base.length + 1);
  return (!seg || seg.includes('/') || /^(?:S[0-6]|slice-[^/]+)$/.test(seg)) ? base : b;
}

/** @param {any} ctx @param {string} feature @param {string} preSha @param {string} executor @param {string} specCommit @param {any} [snap] */
function findGate1IndependentComment(ctx, feature, preSha, executor, specCommit, snap = null) {
  if (!ctx.gh.getRepo().ok) return '';
  const head = gate1PrHeadBranch(ctx, feature), pr = snap && snap.ok && snap.pr ? snap.pr : null;
  const ok = Boolean(pr && Number(pr.number) > 0 && String(pr.state || '').toUpperCase() === 'OPEN' && pr.headRefName === head && pr.isDraft);
  const prNumber = ok ? String(pr.number) : ctx.gh.findPrNumberByHead(head, { draftOnly: true });
  if (!prNumber) return '';
  let cs = ok && Array.isArray(pr.comments) && (snap.source === 'graphql' || pr.comments.length > 0) ? pr.comments : null;
  if (cs) { for (const c of cs) { if (!c || !((c.author && c.author.login) || (c.user && c.user.login))) { cs = null; break; } } }
  const epoch = authEpoch(ctx), need = { gate: '1', mode: 'independent', contract_sha: preSha, spec_commit: specCommit };
  if (epoch) need.authorization_mode_epoch = epoch;
  const marker = `<!-- loopx-flow:gate1-authorization:${feature}@${preSha} -->`;
  return gateCommentAuthorFromComments(ctx, prNumber, marker, 'neq', executor, 'approver', need, cs);
}

/** @param {any} ctx @param {string} feature @param {string} preSha @param {string} specCommit @param {string} acceptedBy @param {any} [snap] */
function findGate1SingleOwnerComment(ctx, feature, preSha, specCommit, acceptedBy, snap = null) {
  const head = gate1PrHeadBranch(ctx, feature), pr = snap && snap.ok && snap.pr ? snap.pr : null;
  const ok = Boolean(pr && Number(pr.number) > 0 && String(pr.state || '').toUpperCase() === 'OPEN' && pr.headRefName === head);
  const prNumber = ok ? String(pr.number) : ctx.gh.findPrNumberByHead(head);
  if (!prNumber) return '';
  let cs = ok && Array.isArray(pr.comments) && (snap.source === 'graphql' || pr.comments.length > 0) ? pr.comments : null;
  if (cs) { for (const c of cs) { if (!c || !((c.author && c.author.login) || (c.user && c.user.login))) { cs = null; break; } } }
  const epoch = authEpoch(ctx), need = { gate: '1', mode: 'single_owner', contract_sha: preSha, spec_commit: specCommit };
  if (epoch) need.authorization_mode_epoch = epoch;
  const marker = `<!-- loopx-flow:gate1-authorization:${feature}@${preSha} -->`;
  return gateCommentAuthorFromComments(ctx, prNumber, marker, 'eq', acceptedBy, 'approver', need, cs);
}

/** @param {any} ctx @param {string} feature @param {string} sha @param {string} [goalId] */
function gate1UserGateEvidence(ctx, feature, sha, goalId = '') {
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
  const r = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'user']);
  if (r.status !== 0 || !r.payload) return { status: 2, evidence: '', diagnostic: r.diagnostic || r.stderr || r.raw || '' };
  const rows = (r.payload.todos || []).filter((t) =>
    t.task_class === 'user_gate' && t.decision_outcome === 'approve'
    && t.decision_scope && t.decision_scope.scope_key === sha && !t.superseded_by);
  if (!rows.length) return { status: 1, evidence: '' };
  return { status: 0, evidence: String(rows[rows.length - 1].evidence || '') };
}

/** @param {any} ctx @param {string} feature @param {string} sha @param {string} [goalId] */
function gate1VerifyAuthorization(ctx, feature, sha, goalId = '') {
  requireAuthConfig(ctx); const mode = authMode(ctx);
  const ev = gate1UserGateEvidence(ctx, feature, sha, goalId);
  if (ev.status === 2) {
    if (ev.diagnostic) ctx.errt(ev.diagnostic);
    throw new FlowFailure('[-] [FAIL-CLOSED] 读取 user_gate 授权记录失败（LoopX todo list 载荷不可用或 schema_version 漂移），见上方诊断。');
  }
  if (!ev.evidence) throw new FlowFailure('[-] [FAIL-CLOSED] 缺少当前 SHA 对应的 user_gate approve 授权记录。'); const acceptedBy = authAcceptedBy(ctx);
  const risk = authRisk(ctx);
  const fields = {};
  for (const part of ev.evidence.split(/[;\n]/)) {
    const i = part.indexOf('=');
    if (i > 0) fields[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  for (const k of ['authorization_mode', 'contract_sha', 'spec_commit', 'feature', 'principal']) {
    if (!fields[k]) throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 授权证据缺键: ${k}`);
  }
  if (fields.authorization_mode !== mode) throw new FlowFailure('[-] [FAIL-CLOSED] Gate1 授权证据 mode 与配置不一致');
  const epoch = authEpoch(ctx);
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
  ctx.out(`[✓] Gate1 授权记录核验通过 (${mode})\n`);
}

/** @param {any} ctx @param {string} feature */
function contractShaFor(ctx, feature) {
  const f = path.join(ctx.featurePath(feature), '04-contract.md'); const a = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
  const target = fs.existsSync(f) ? f : (fs.existsSync(a) ? a : '');
  return target ? ctx.sha256File(target) : '';
}

module.exports = {
  authConfigPath,
  readAuthConfig,
  validateAuthConfig,
  requireAuthConfig,
  authMode,
  authAcceptedBy,
  authAcceptedAt,
  authRisk,
  authEpoch,
  writeAuthConfig,
  gate2RebindMode,
  gate2RebindSetting,
  ghLogin,
  gate1SpecComplete,
  presentationStateFile,
  gate1PublicationPreflight,
  gateCommentAuthorFromComments,
  findGate1IndependentComment,
  findGate1SingleOwnerComment,
  gate1UserGateEvidence,
  gate1VerifyAuthorization,
  contractShaFor,
  decisionsStatusLines,
  decisionsStatusValues,
  decisionsIsVetoed,
  decisionsIsApproved,
  decisionsHasContent,
  stampDecisions,
  stampIndex,
  freezeContract,
};
