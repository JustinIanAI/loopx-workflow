// @ts-check
'use strict';

/**
 * Gate posture, authorization-config and GitHub authorization evidence helpers.
 * This module replaces the former `lib/workflows/shell/common.sh` helpers.
 */
const fs = require('node:fs'); const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { FlowFailure, isolatedGateEnv } = require('./runtime');
const { verifyContractSpec } = require('../contract-spec');
const { jsonPathGet } = require('../infra/json');
const { normalizeLogin, matchGateCommentAuthor, isModeAReviewOk, findModeAApproverLogin, stripFencedCodeBlocks, parseGateCommentFields } = require('../domain/decisions');
const rg = require('../review-governance');
const verifyFixes = require('../review/verify-fixes');
const { normalizeIssueId } = require('../feature-identity'), statusChecks = require('../domain/status-checks');

/** @param {any} ctx */
function authConfigPath(ctx) { return path.join(ctx.projectRoot, 'loopx-workflow.config.json'); }

/** @param {any} ctx @returns {any} */
function readAuthConfig(ctx) {
  const file = authConfigPath(ctx);
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function validateAuthConfig(config) {
  if (!config || config.schema_version !== 'loopx_workflow_config_v0') return 'schema_version 非法';
  if (!['independent', 'single_owner'].includes(config.authorization_mode)) return 'authorization_mode 非法';
  if (config.authorization_mode === 'single_owner') {
    const r = config.single_owner_risk_acceptance;
    if (!r || typeof r.accepted_by !== 'string' || !r.accepted_by || typeof r.accepted_at !== 'string' || !r.accepted_at) return 'single_owner 缺 risk acceptance';
  }
  const rebind = config.gate2_rebind;
  if (rebind !== undefined && rebind !== null && rebind !== false && rebind !== 'off' && rebind !== 'patch_id') return `gate2_rebind 非法: ${JSON.stringify(rebind)}（只接受关闭态 false/null/"off" 或 "patch_id"）`;
  if (config.authorization_mode_epoch !== undefined && (typeof config.authorization_mode_epoch !== 'string' || !config.authorization_mode_epoch.trim())) return 'authorization_mode_epoch 非法（必须是非空字符串）';
  return statusChecks.validateRequiredStatusChecks(config.required_status_checks);
}

/** @param {any} ctx */
function authEpoch(ctx) { const c = readAuthConfig(ctx); return c && typeof c.authorization_mode_epoch === 'string' ? c.authorization_mode_epoch.trim() : ''; }

/**
 * ADR-0021：读取并校验 `gate2_rebind`。非法值在这里 fail-closed（不静默当关闭）。
 * @param {any} ctx
 * @returns {{ mode: 'off'|'patch_id', raw: any }}
 */
function gate2RebindSetting(ctx) {
  const cfg = readAuthConfig(ctx);
  const raw = cfg ? cfg.gate2_rebind : undefined;
  if (raw === undefined || raw === null || raw === false || raw === 'off') return { mode: 'off', raw };
  if (raw === 'patch_id') return { mode: 'patch_id', raw };
  throw new FlowFailure(`[-] [FAIL-CLOSED] loopx-workflow.config.json 的 gate2_rebind 非法: ${JSON.stringify(raw)}（只接受关闭态 false/null/"off" 或唯一合法值 "patch_id"）`);
}

/** @param {any} ctx */
function gate2RebindMode(ctx) { return gate2RebindSetting(ctx).mode; }

/** @param {any} ctx */
function requireAuthConfig(ctx) {
  const file = authConfigPath(ctx);
  if (!fs.existsSync(file)) throw new FlowFailure(`[-] [FAIL-CLOSED] 缺少授权配置: ${file}`);
  const cfg = readAuthConfig(ctx);
  const reason = validateAuthConfig(cfg);
  if (reason) throw new FlowFailure(`[-] [FAIL-CLOSED] 授权配置校验失败: ${file}\n${reason}`);
  return cfg;
}

/** @param {any} ctx */
function authMode(ctx) { const c = readAuthConfig(ctx); return c ? String(c.authorization_mode || '') : ''; }
/** @param {any} ctx */
function authAcceptedBy(ctx) { const c = readAuthConfig(ctx); return c && c.single_owner_risk_acceptance ? String(c.single_owner_risk_acceptance.accepted_by || '') : ''; }
/** @param {any} ctx */
function authAcceptedAt(ctx) { const c = readAuthConfig(ctx); return c && c.single_owner_risk_acceptance ? String(c.single_owner_risk_acceptance.accepted_at || '') : ''; }
/** @param {any} ctx */
function authRisk(ctx) { const by = authAcceptedBy(ctx); const at = authAcceptedAt(ctx); return by && at ? `${by}@${at}` : ''; }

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

const DECISIONS_STATUS_WHITELIST_RE = /^((proposed|draft)([ \t]*[（(].*)?$|approved([ \t]+by([ \t]+human)?)?[ \t]*([（(].*)?$|(待评审|草案|提议|已批准|进行中)[ \t]*$)/;
const DECISIONS_STATUS_LIKE_RE = /^[ \t>|#*+~-]*\*{0,2}(状态|status)\*{0,2}[ \t]*[:：|]/i;
const DECISIONS_EXPLICIT_VETO_RE = /(reject|denied|deferred|supersed|否决|驳回|挂起|撤回|撤销|过期|未生效)/i;
const DECISIONS_APPROVED_VALUE_RE = /^approved([ \t]+by([ \t]+human)?)?[ \t]*(\([^)]*\))?[ \t]*$/;
const DECISIONS_STAMP_NOTE_RE = /^\([^() \t]+@[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}\)$/;
const DECISIONS_APPROVED_NEGATION_RE = /(pending|superseded|supersede|legal|reject|denied|deferred|hold|draft|proposed|needs|revision|否决|驳回|挂起|撤回|撤销|过期|未生效|待)/i;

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
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: 规格包未被 Git 跟踪: ${missing.join(' ')}\n💡 为什么阻断？审批人不在执行 Agent 的机器上，只有被跟踪并推送的规格包才能进入 PR 被审阅。\n🛠️ 修复指令: git add ${specDir} && git commit -m "docs(${feature}): publish spec package" && git push`);
  }
  const marker = presentationStateFile(ctx, feature);
  if (fs.existsSync(marker)) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 发布前置失败: 存在 presentation=pending 标记 (${marker})。\n🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create ${feature} --draft，成功后再 approve。`);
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
}

/** @param {string} raw */

/** @param {any} ctx @param {string|number} pr @param {string} marker @param {string} idMode @param {string} idLogin @param {string} selfKey @param {Record<string,string>} need */
function gateCommentAuthorFromComments(ctx, pr, marker, idMode, idLogin, selfKey, need) {
  const rest = ctx.gh.getIssueComments(pr);
  if (!rest.ok) return '';
  const rows = rest.comments.map((c) => ({ body: c.body, user: c.author }));
  return matchGateCommentAuthor(rows, { marker, idMode, idLogin, selfKey, need });
}

/** @param {any} ctx @param {string} feature @returns {string} */
function gate1PrHeadBranch(ctx, feature) {
  const b = typeof ctx.branch === 'function' ? String(ctx.branch() || '') : '';
  const base = `feature/${feature}`;
  if (!b.startsWith(`${base}/`)) return base;
  const seg = b.slice(base.length + 1);
  return (!seg || seg.includes('/') || /^(?:S[0-6]|slice-[^/]+)$/.test(seg)) ? base : b;
}

/** @param {any} ctx @param {string} feature @param {string} preSha @param {string} executor @param {string} specCommit */
function findGate1IndependentComment(ctx, feature, preSha, executor, specCommit) {
  const repo = ctx.gh.getRepo();
  if (!repo.ok) return '';
  const prNumber = ctx.gh.findPrNumberByHead(gate1PrHeadBranch(ctx, feature), { draftOnly: true });
  if (!prNumber) return ''; const epoch = authEpoch(ctx);
  return gateCommentAuthorFromComments(ctx, prNumber,
    `<!-- loopx-flow:gate1-authorization:${feature}@${preSha} -->`,
    'neq', executor, 'approver',
    { gate: '1', mode: 'independent', contract_sha: preSha, spec_commit: specCommit, ...(epoch ? { authorization_mode_epoch: epoch } : {}) });
}

/** @param {any} ctx @param {string} feature @param {string} preSha @param {string} specCommit @param {string} acceptedBy */
function findGate1SingleOwnerComment(ctx, feature, preSha, specCommit, acceptedBy) {
  const prNumber = ctx.gh.findPrNumberByHead(gate1PrHeadBranch(ctx, feature));
  if (!prNumber) return '';
  const epoch = authEpoch(ctx);
  return gateCommentAuthorFromComments(ctx, prNumber,
    `<!-- loopx-flow:gate1-authorization:${feature}@${preSha} -->`,
    'eq', acceptedBy, 'approver',
    { gate: '1', mode: 'single_owner', contract_sha: preSha, spec_commit: specCommit, ...(epoch ? { authorization_mode_epoch: epoch } : {}) });
}

/** @param {any} ctx @param {string} feature @param {string} sha @param {string} [goalId] */
function gate1UserGateEvidence(ctx, feature, sha, goalId = '') {
  if (!goalId) {
    const cf = path.join(ctx.featurePath(feature), '04-contract.md'); const af = ctx.archivedFeaturePath ? path.join(ctx.archivedFeaturePath(feature), '04-contract.md') : '';
    const ct = fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8') : (af && fs.existsSync(af) ? fs.readFileSync(af, 'utf8') : '');
    const ident = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, contractText: ct, registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'read' });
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
    throw new FlowFailure(`[-] [FAIL-CLOSED] Gate1 授权证据的 authorization_mode_epoch 与当前配置不一致（切换授权模式会作废旧签批）。\n🛠️ 修复指令: 重新执行 loopx-flow approve contract <feature> 以获得绑定当前授权纪元的 Gate1 授权。`);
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

/** @param {any} ctx @param {string|number} pr */
function prFiles(ctx, pr) {
  const s = ctx.gh.getPrSnapshot(pr);
  if (!s.ok || !s.pr) return { ok: false, files: [], error: s.error || 'pr unreadable' };
  return { ok: true, files: (s.pr.files || []).map((f) => String(f.path || f.filename || '')).filter(Boolean) };
}

/** @param {any} ctx @param {string|number} pr */
function prComments(ctx, pr) {
  const s = ctx.gh.getPrSnapshot(pr);
  if (!s.ok || !s.pr) return { ok: false, bodies: [], error: s.error || 'pr unreadable', snap: null };
  return { ok: true, bodies: (s.pr.comments || []).map((c) => String(c.body || '')), snap: s.pr };
}

/** @param {any} ctx @param {string|number} pr */
function prIsDocsOnly(ctx, pr) {
  const f = prFiles(ctx, pr);
  if (!f.ok || f.files.length === 0) return false;
  return rg.classifyChangedFiles(f.files).docsOnly;
}

/** @param {any} ctx @param {string|number} pr @param {string} marker */
function prHasMarker(ctx, pr, marker) {
  const c = prComments(ctx, pr);
  return c.ok && rg.hasMarker(c.bodies, marker);
}

/** @param {any} ctx @param {string|number} pr @param {string} marker @param {string} allowedCsv */
function prMarkerAuthorOk(ctx, pr, marker, allowedCsv) {
  const c = prComments(ctx, pr);
  if (!c.ok || !c.snap) return false;
  const allowed = new Set(String(allowedCsv || '').split(',').map(normalizeLogin).filter(Boolean));
  if (c.snap.author && c.snap.author.login) allowed.add(normalizeLogin(c.snap.author.login));
  return (c.snap.comments || []).some((x) => String(x.body || '').includes(marker) && allowed.has(normalizeLogin(x.author && x.author.login)));
}

/** @param {any} ctx @param {string|number} pr */
function prReviewRounds(ctx, pr) {
  const c = prComments(ctx, pr);
  if (!c.ok) return NaN;
  return rg.countReviewRounds(c.bodies, Number(pr));
}

/**
 * 评论行（含作者/时间）而不是仅 body：防伪造裁决必须能区分「谁在何时说了什么」。
 * @param {any} ctx @param {string|number} pr
 * @returns {{ ok: boolean, rows: Array<{ id: any, body: string, author: string, createdAt: string }>, snap: any }}
 */
function prCommentRows(ctx, pr) {
  const s = ctx.gh.getPrSnapshot(pr);
  if (!s.ok || !s.pr) return { ok: false, rows: [], snap: null };
  return {
    ok: true,
    rows: (s.pr.comments || []).map((c) => ({
      id: c && c.id,
      body: String((c && c.body) || ''),
      author: normalizeLogin((c && ((c.author && c.author.login) || (c.user && c.user.login))) || ''),
      createdAt: String((c && c.createdAt) || ''),
    })),
    snap: s.pr,
  };
}

/** 评论时间序：createdAt 优先，缺失时按数组顺序（GitHub 返回旧→新）与 id 兜底。 */
function compareCommentOrder(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return Number(a.id || 0) - Number(b.id || 0);
}

function reviewMarker(pr, head) { return `<!-- loopx-flow:review:${Number(pr)}@${String(head || '').toLowerCase()} -->`; }
function summaryMarker(pr, head) { return `<!-- loopx-flow:review-summary:${Number(pr)}@${String(head || '').toLowerCase()} -->`; }
function reviewVerifyMarker(pr, head) { return `<!-- loopx-flow:review-verify:${Number(pr)}@${String(head || '').toLowerCase()} -->`; }

/** marker 必须出现在未被围栏代码块保护的正文里。 */
function bodyHasMarker(body, marker) {
  return stripFencedCodeBlocks(body).toLowerCase().includes(String(marker).toLowerCase());
}

/**
 * 正文 `English verdict` 与 findings JSON 交叉核验（漏洞 5）：
 * findings 存在时必须 pr/head/verdict 全一致，且未闭环 P0–P2 为 0。
 * @returns {string} 冲突代码；无冲突返回空串。
 */
function findingsConflict(body, pr, head) {
  const marker = rg.parseFindingsMarker(body);
  if (!marker) return '';
  if (Number(marker.pr) !== Number(pr)) return 'findings_pr_mismatch';
  if (String(marker.head || '').toLowerCase() !== String(head || '').toLowerCase()) return 'findings_head_mismatch';
  if (marker.verdict !== 'APPROVE') return 'findings_verdict_conflict';
  if (rg.unresolvedBlockers([{ head: String(head || '').toLowerCase(), findings: marker.findings }], false).length) {
    return 'findings_unclosed_blockers';
  }
  return '';
}

/**
 * 作者为 accepted_by 的 review 标记评论，按精确 head 归组，取时间序最新一条。
 * @param {Array<{id:any,body:string,author:string,createdAt:string}>} rows
 * @param {string|number} pr
 * @param {string} acceptedBy
 */
function reviewVerdictByHead(rows, pr, acceptedBy) {
  const login = normalizeLogin(acceptedBy);
  const re = new RegExp(`<!--\\s*loopx-flow:review:${Number(pr)}@([0-9a-f]{7,40})\\s*-->`, 'gi');
  const latestByHead = new Map();
  for (const row of rows || []) {
    if (row.author !== login) continue;
    const text = stripFencedCodeBlocks(row.body);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const head = m[1].toLowerCase();
      const prior = latestByHead.get(head);
      if (!prior || compareCommentOrder(row, prior) >= 0) latestByHead.set(head, row);
    }
  }
  const out = new Map();
  for (const [head, row] of latestByHead) {
    const verdict = rg.verdictFromBody(row.body);
    const conflict = verdict === 'APPROVE' ? findingsConflict(row.body, pr, head) : '';
    out.set(head, {
      head,
      verdict,
      approved: verdict === 'APPROVE' && !conflict,
      code: verdict !== 'APPROVE' ? 'verdict_not_approve' : (conflict || 'ok'),
      comment: row,
    });
  }
  return out;
}

/**
 * 精确 HEAD 的权威 review 裁决（漏洞 1/5）：作者必须是 accepted_by，
 * 取同一 head 时间序最新的标记评论，正文与 findings JSON 必须一致 APPROVE。
 */
function reviewApprovalForHead(ctx, pr, head, acceptedBy) {
  const c = prCommentRows(ctx, pr);
  if (!c.ok) return { approved: false, code: 'comments_unreadable' };
  const hit = reviewVerdictByHead(c.rows, pr, acceptedBy).get(String(head || '').toLowerCase());
  if (!hit) return { approved: false, code: 'review_comment_missing' };
  return { approved: hit.approved, code: hit.code, verdict: hit.verdict, head: hit.head, comment: hit.comment };
}

/**
 * #133 终局核验凭证：`loopx-flow:review-verify:<pr>@<head>`（accepted_by 发布）。
 *
 * PR #207 Codex P3：不再只看正文 `APPROVE`。必须同时解析并交叉校验内嵌
 * `<!-- loopx-review-verify: {...} -->` JSON：
 *   - `pr === Number(pr)`、`head === canonicalHead`、`verdict === 'APPROVE'`；
 *   - `manifest_hash` 与线上历史未闭环 P0–P2 findings 的计算值一致；
 *   - 无 `reproducible` 条目、`new_p0_p1` 为空。
 * JSON 损坏/缺失/冲突一律 fail-closed。
 */
function reviewVerifyApproval(ctx, pr, head, acceptedBy) {
  const c = prCommentRows(ctx, pr);
  if (!c.ok) return { approved: false, code: 'comments_unreadable' };
  const headLower = String(head || '').toLowerCase();
  const needle = reviewVerifyMarker(pr, headLower);
  const login = normalizeLogin(acceptedBy);
  const matches = c.rows.filter((r) => r.author === login && bodyHasMarker(r.body, needle));
  if (!matches.length) return { approved: false, code: 'review_verify_missing' };
  matches.sort(compareCommentOrder);
  const latest = matches[matches.length - 1];
  if (rg.verdictFromBody(latest.body) !== 'APPROVE') return { approved: false, code: 'review_verify_not_approve' };
  if (!stripFencedCodeBlocks(latest.body).includes('<!-- loopx-review-verify:')) {
    return { approved: false, code: 'review_verify_json_missing' };
  }
  const payload = verifyFixes.parseReviewVerifyMarker(latest.body);
  if (!payload) return { approved: false, code: 'review_verify_json_invalid' };
  if (Number(payload.pr) !== Number(pr)) return { approved: false, code: 'review_verify_pr_mismatch' };
  if (String(payload.head || '').toLowerCase() !== headLower) return { approved: false, code: 'review_verify_head_mismatch' };
  if (payload.verdict !== 'APPROVE') return { approved: false, code: 'review_verify_verdict_mismatch' };
  // F2：验证周期必须落在 1..MAX 且收据非空；伪造/缺失周期或收据一律拒绝。
  const cycle = Number(payload.verify_cycle);
  if (!Number.isInteger(cycle) || cycle < 1 || cycle > verifyFixes.MAX_VERIFY_CYCLES) {
    return { approved: false, code: 'review_verify_cycle_invalid' };
  }
  if (!String(payload.receipt_id || '').trim()) {
    return { approved: false, code: 'review_verify_receipt_missing' };
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.some((it) => String((it && it.status) || '').toLowerCase() === 'reproducible')) {
    return { approved: false, code: 'review_verify_reproducible' };
  }
  if (items.some((it) => !['fixed', 'obsolete'].includes(String((it && it.status) || '').toLowerCase()))) {
    return { approved: false, code: 'review_verify_item_status_invalid' };
  }
  if (Array.isArray(payload.new_p0_p1) && payload.new_p0_p1.length) {
    return { approved: false, code: 'review_verify_new_p0_p1' };
  }
  // manifest 绑定「验证轮之前」的历史未闭环 P0–P2：只取早于该 verify 评论、
  // 且由 accepted_by 本人发布的线上 review 报告（伪造者不得污染基线）。
  const priorRows = c.rows.filter((r) => r.author === login && compareCommentOrder(r, latest) < 0);
  const priorReports = rg.extractReports(priorRows.map((r) => r.body), Number(pr));
  const manifest = verifyFixes.computeFindingsManifestHash(priorReports);
  if (String(payload.manifest_hash || '') !== manifest) {
    return { approved: false, code: 'review_verify_manifest_mismatch' };
  }
  // F2：逐条覆盖每个历史未闭环 P0–P2；空 items + 未闭环项 = 伪造通过。
  const openFindings = verifyFixes.collectOpenBlockingFindings(priorReports);
  const itemKeys = new Set(items.map((it) => (it && it.key ? String(it.key) : verifyFixes.normalizeFindingKey(it || {}))));
  for (const f of openFindings) {
    if (!itemKeys.has(f.key)) return { approved: false, code: 'review_verify_items_incomplete', missing: f.key };
  }
  // R2-F3：证据硬约束与 review 发布侧完全一致（不重复实现一套更宽松的判定）：
  // fixed 必须满足分级证据（P0/P1 代码引用 + 可复跑测试/命令），obsolete/declined
  // 必须有非空 evidence，重复 key 一律拒绝。
  const evidence = verifyFixes.evaluateVerification({
    priorFindings: openFindings,
    items,
    newFindings: payload.new_p0_p1,
    acceptedBy: login || null,
  });
  if (!evidence.ok) {
    return { approved: false, code: 'review_verify_evidence_invalid', errors: evidence.errors };
  }
  return {
    approved: true,
    code: 'ok',
    manifest_hash: manifest,
    verify_cycle: cycle,
    receipt_id: String(payload.receipt_id),
    payload,
    comment: latest,
    items,
  };
}

/**
 * 受控终局 `review-summary`（漏洞 2）：
 *  - 作者 accepted_by 且精确绑定 `<pr>@<head>`；
 *  - 正文必须明确「可进入 Gate2」且「遗留 P0–P2：0」；
 *  - 线上必须存在当前 head 的真实 APPROVE（或未来 #133 review-verify）；
 *  - 最新线上 review 必须 APPROVE，正文引用的每个 head 都必须线上可证。
 */
function reviewSummaryApproval(ctx, pr, head, acceptedBy) {
  const c = prCommentRows(ctx, pr);
  if (!c.ok) return { approved: false, code: 'comments_unreadable' };
  const needle = summaryMarker(pr, head);
  const login = normalizeLogin(acceptedBy);
  const matches = c.rows.filter((r) => r.author === login && bodyHasMarker(r.body, needle));
  if (!matches.length) return { approved: false, code: 'summary_missing' };
  matches.sort(compareCommentOrder);
  const latest = matches[matches.length - 1];
  const text = stripFencedCodeBlocks(latest.body);
  if (text.includes('不可进入')) return { approved: false, code: 'summary_blocked_verdict' };
  if (!text.includes('可进入 Gate2')) return { approved: false, code: 'summary_no_gate2_admission' };
  if (!/遗留\s*\*{0,2}P0\s*[–—-]\s*P2\*{0,2}\s*[：:]\s*\*{0,2}0(?![0-9])/.test(text)) {
    return { approved: false, code: 'summary_blockers_not_zero' };
  }
  const byHead = reviewVerdictByHead(c.rows, pr, acceptedBy);
  const headLower = String(head || '').toLowerCase();
  const verify = reviewVerifyApproval(ctx, pr, headLower, acceptedBy);
  if (!verify.approved) {
    const exact = byHead.get(headLower);
    if (!exact || !exact.approved) {
      return { approved: false, code: exact ? `summary_final_${exact.code}` : 'summary_no_current_head_review' };
    }
  }
  let latestOnline = null;
  for (const row of c.rows) {
    const text2 = stripFencedCodeBlocks(row.body);
    if (row.author !== login) continue;
    if (!new RegExp(`<!--\\s*loopx-flow:review:${Number(pr)}@[0-9a-f]{7,40}\\s*-->`, 'i').test(text2)) continue;
    if (!latestOnline || compareCommentOrder(row, latestOnline) >= 0) latestOnline = row;
  }
  // #133：显式 review-verify 已由 accepted_by 对该 head 作出 APPROVE 时，它就是
  // 终局核验凭证，不要求线上还同时存在独立 review 评论。
  if (!latestOnline && !verify.approved) return { approved: false, code: 'summary_no_online_review' };
  if (latestOnline) {
    const latestHead = /<!--\s*loopx-flow:review:\d+@([0-9a-f]{7,40})\s*-->/i.exec(stripFencedCodeBlocks(latestOnline.body));
    const latestHeadKey = latestHead ? latestHead[1].toLowerCase() : '';
    const latestEntry = byHead.get(latestHeadKey);
    // #133：review-verify 评论晚于最新的普通 review 评论时，它就是终局核验
    // 凭证；不得因更早的 REQUEST_CHANGES 普通评论而锁死 summary。
    const verifyLater = verify.approved && verify.comment
      && compareCommentOrder(latestOnline, verify.comment) < 0;
    if ((!latestEntry || !latestEntry.approved) && !verifyLater) {
      return { approved: false, code: 'summary_latest_online_not_approve' };
    }
  }
  // P3：review-verify known-head 正则必须钉住当前 PR 编号，别的 PR 的 marker
  // 不得为 summary 引用提供 head 背书。
  const verifyRe = new RegExp(`<!--\\s*loopx-flow:review-verify:${Number(pr)}@([0-9a-f]{7,40})\\s*-->`, 'i');
  const known = new Set(byHead.keys());
  for (const row of c.rows) {
    if (row.author !== login) continue;
    const m = verifyRe.exec(stripFencedCodeBlocks(row.body));
    if (m) known.add(m[1].toLowerCase());
  }
  const refs = new Set();
  const refRe = /`([0-9a-fA-F]{7,40})`/g;
  let mm;
  while ((mm = refRe.exec(text)) !== null) refs.add(mm[1].toLowerCase());
  for (const ref of refs) {
    if (![...known].some((h) => h === ref || h.startsWith(ref) || ref.startsWith(h))) {
      return { approved: false, code: `summary_ref_head_unknown:${ref}` };
    }
  }
  return { approved: true, code: 'ok', reviewedHead: headLower };
}

/**
 * 线上每个 review head 的有效 verdict（时间序最新评论，任意作者）。
 * 供 `review --summary` 校验 `--reports-file` 只能补充线上已存在 head、且不得篡改 verdict。
 * @param {any} ctx @param {string|number} pr
 * @returns {Map<string, string>}
 */
function onlineReviewVerdicts(ctx, pr) {
  const c = prCommentRows(ctx, pr);
  const out = new Map();
  if (!c.ok) return out;
  const re = new RegExp(`<!--\\s*loopx-flow:review:${Number(pr)}@([0-9a-f]{7,40})\\s*-->`, 'gi');
  const latest = new Map();
  for (const row of c.rows) {
    const text = stripFencedCodeBlocks(row.body);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const head = m[1].toLowerCase();
      const prior = latest.get(head);
      if (!prior || compareCommentOrder(row, prior) >= 0) latest.set(head, row);
    }
  }
  for (const [head, row] of latest) out.set(head, rg.verdictFromBody(row.body));
  return out;
}

/**
 * 精确 HEAD 的权威 verdict。取时间序**最新**评论（漏洞 5），并与 findings JSON 交叉核验；
 * 任何冲突返回空串（fail-closed）。
 * @param {any} ctx @param {string|number} pr @param {string} head
 */
function prLatestVerdict(ctx, pr, head) {
  const c = prCommentRows(ctx, pr);
  if (!c.ok) return '';
  const needle = reviewMarker(pr, head);
  const matches = c.rows.filter((r) => bodyHasMarker(r.body, needle));
  if (!matches.length) return '';
  matches.sort(compareCommentOrder);
  const latest = matches[matches.length - 1];
  const verdict = rg.verdictFromBody(latest.body);
  if (verdict === 'APPROVE' && findingsConflict(latest.body, pr, head)) return '';
  return verdict;
}

/** @param {any} ctx @param {string|number} pr @param {string} head @param {{ comments?: any[], acceptedBy?: string }} [opts] */
function prAdrAcceptedPaths(ctx, pr, head, opts = {}) {
  const target = String(head || '').trim().toLowerCase(), rows = Array.isArray(opts.comments) ? opts.comments : (target ? prCommentRows(ctx, pr).rows || [] : []);
  const expected = normalizeLogin(opts.acceptedBy || (authMode(ctx) === 'independent' ? modeAApprover(ctx, pr, head) : authAcceptedBy(ctx)));
  if (!target || !expected) return [];
  const epoch = authEpoch(ctx), out = [], headRe = /(?:^|[^A-Za-z0-9_])head=([0-9a-f]{7,40})(?![0-9a-f])/gi;
  const epRe = epoch ? new RegExp(`(?:^|[^A-Za-z0-9_])authorization_mode_epoch=${epoch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s;]|$)`) : null;
  for (const row of rows) {
    if (normalizeLogin(typeof row.author === 'string' ? row.author : (row.author && row.author.login)) !== expected) continue;
    const text = stripFencedCodeBlocks(row.body); if (epRe && !epRe.test(text)) continue;
    const heads = new Set(); for (const m of text.matchAll(headRe)) heads.add(m[1].toLowerCase());
    if (!heads.has(target)) continue;
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^[ \t]*adr-accepted:[ \t]*([^\s`'"<>]+)/i); if (!m) continue;
      if (heads.size === 1) { out.push(m[1]); continue; }
      const lh = new Set(); for (const hm of line.matchAll(headRe)) lh.add(hm[1].toLowerCase());
      if (lh.size === 1 && lh.has(target)) out.push(m[1]);
    }
  }
  return [...new Set(out)];
}

/** @param {any} ctx */
function reviewMaxRounds(ctx) {
  const cfg = readAuthConfig(ctx);
  const v = cfg && cfg.review && cfg.review.max_rounds;
  return Number.isInteger(v) && v >= 1 && v <= 5 ? v : 3;
}


/** @param {any} ctx @param {string|number} pr @param {string} head */
function modeAReviewOk(ctx, pr, head) {
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) return false;
  return isModeAReviewOk(snap.pr.author && snap.pr.author.login, snap.pr.reviewDecision, String(snap.pr.isDraft), snap.pr.reviews, head);
}

/** @param {any} ctx @param {string|number} pr @param {string} head */
function modeAApprover(ctx, pr, head) {
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) return '';
  return findModeAApproverLogin(snap.pr.author && snap.pr.author.login, snap.pr.reviews, head);
}

/** @param {any} ctx @param {string|number} pr @param {string} head @param {string} goalId */
function modeAReadinessOk(ctx, pr, head, goalId = '') {
  const args = ['pr-review'];
  if (goalId) args.push('--goal-id', goalId);
  args.push('--check-merge-readiness', `${pr}@${head}`, '--format', 'json');
  const r = ctx.readLoopxJson('pr-review.merge-readiness', args, { parseFailure: true });
  if (r.advisory) ctx.errt(`[WARN] pr-review.merge-readiness schema 协商: ${r.advisory}`);
  return Boolean(r.payload && r.payload.ready === true);
}

/** @param {any} ctx @param {string|number} pr @param {string} head @param {string} goalId */
function modeBReadinessCheck(ctx, pr, head, goalId = '') {
  const allow = new Set(['pull_request_not_open', 'draft_pull_request', 'remote_head_mismatch', 'status_checks_missing', 'status_checks_failed', 'status_checks_pending', 'status_checks_incomplete', 'review_threads_incomplete', 'unresolved_review_threads', 'merge_state_requires_update', 'merge_state_unverified', 'repository_merge_state_blocked']);
  const ignore = new Set(['current_head_review_missing_or_invalid', 'current_head_conclusion_not_approval', 'github_review_decision_not_approved']);
  const args = ['pr-review'];
  if (goalId) args.push('--goal-id', goalId);
  args.push('--check-merge-readiness', `${pr}@${head}`, '--format', 'json');
  const r = ctx.readLoopxJson('pr-review.merge-readiness', args, { parseFailure: true });
  if (r.advisory) ctx.errt(`[WARN] pr-review.merge-readiness schema 协商: ${r.advisory}`);
  const d = r.payload;
  if (!d) return { ok: false, code: 'readiness_json_unreadable' };
  const obs = d.readiness_observation && typeof d.readiness_observation === 'object' ? d.readiness_observation : {};
  const raw = Array.isArray(d.blocking_reasons) ? d.blocking_reasons : (Array.isArray(obs.blocking_reasons) ? obs.blocking_reasons : null);
  if (!raw) return { ok: false, code: 'blocking_reasons_missing' };
  for (const row of raw) {
    const code = typeof row === 'string' ? row : String((row && (row.code || row.reason || row.kind)) || '');
    if (!code) return { ok: false, code: 'blocking_reasons_unrecognized' };
    if (allow.has(code)) return { ok: false, code };
    if (ignore.has(code)) continue;
    return { ok: false, code };
  }
  return { ok: true, code: '' };
}

/** @param {any} ctx @param {string} mode @param {string} branch */
function branchProtectionOk(ctx, mode, branch = 'main') {
  const script = path.join(ctx.workflowRoot, 'scripts', 'setup-branch-protection.sh');
  if (!fs.existsSync(script)) return { ok: false, detail: `缺少分支保护检查脚本: ${script}` };
  const r = spawnSync('bash', [script, '--check', '--mode', mode, '--branch', branch], { cwd: ctx.projectRoot, encoding: 'utf8', timeout: 120000 });
  if (r.status === 0) return { ok: true, detail: '' };
  return { ok: false, detail: `${r.stdout || ''}${r.stderr || ''}`.trim() || '<no output>' };
}

/** @param {any} ctx @param {string|number} pr @param {string} head @param {string} contractSha */
function releaseAuthorizationOk(ctx, pr, head, contractSha) {
  if (authMode(ctx) !== 'single_owner') return false;
  const spec = gate2ReleaseSpec(ctx, pr, contractSha);
  const acceptedBy = spec.acceptedBy;
  if (!acceptedBy) return false;
  return Boolean(gateCommentAuthorFromComments(ctx, pr,
    gate2ReleaseMarker(pr, head),
    'eq', acceptedBy, 'principal',
    gate2AuthorizationNeed(spec, head)));
}

/**
 * ADR-0021 P2：Gate2 授权评论的唯一字段谓词。
 * exact-head 与 rebind 候选都经它判定，禁止再出现第二套并行字段规则。
 * Gate2 只存在于 Mode B（single_owner），模式字段因此固定。
 * @param {{ mode: string, contractSha: string, risk: string, epoch: string }} spec
 * @param {string} head
 * @returns {Record<string,string>|null} 非 Mode B 返回 null
 */
function gate2AuthorizationNeed(spec, head) {
  if (spec.mode !== 'single_owner') return null;
  // ADR-0020：授权纪元存在时，旧评论（无 epoch 或旧 epoch）一律失效。
  return {
    gate: '2', mode: 'single_owner', head, contract_sha: spec.contractSha, risk_acceptance: spec.risk,
    ...(spec.epoch ? { authorization_mode_epoch: spec.epoch } : {}),
  };
}

/** @param {any} ctx @param {string|number} pr @param {string} contractSha */
function gate2ReleaseSpec(ctx, pr, contractSha) {
  return {
    pr: String(pr),
    acceptedBy: authAcceptedBy(ctx) || '',
    mode: authMode(ctx),
    risk: authRisk(ctx),
    epoch: authEpoch(ctx),
    contractSha: String(contractSha == null ? '' : contractSha),
  };
}

/** @param {string|number} pr @param {string} head */
function gate2ReleaseMarker(pr, head) { return `<!-- loopx-flow:release-authorization:${pr}@${head} -->`; }

const RELEASE_AUTH_MARKER_RE = /<!--\s*loopx-flow:release-authorization:([0-9]+)@([0-9a-fA-F]{7,64})\s*-->/;

/**
 * 单条评论 → 命中的 signedHead。内部复用与 exact-head 完全相同的
 * `matchGateCommentAuthor` + `gate2AuthorizationNeed` 谓词。
 * @param {any} row
 * @param {{ pr: string, acceptedBy: string, mode: string, contractSha: string, risk: string, epoch: string }} spec
 */
function gate2AuthorizationHeadFromRow(row, spec) {
  if (!spec.acceptedBy) return '';
  const body = stripFencedCodeBlocks(row && row.body);
  const marker = RELEASE_AUTH_MARKER_RE.exec(body);
  if (!marker || String(marker[1]) !== spec.pr) return '';
  const head = marker[2];
  const need = gate2AuthorizationNeed(spec, head);
  if (!need) return '';
  const login = matchGateCommentAuthor([{ body: row && row.body, user: (row && (row.user || row.author)) || null }], {
    marker: gate2ReleaseMarker(spec.pr, head), idMode: 'eq', idLogin: spec.acceptedBy, selfKey: 'principal', need,
  });
  return login ? head : '';
}

/**
 * 返回绑定 PR 精确 head 的权威 Gate2 评论所声明的 contract_sha（任意值）。
 *
 * 仅用于 close 在“签名有效但契约已漂移”时给出精确诊断；放行仍必须走
 * `releaseAuthorizationOk`（要求 contract_sha === 当前契约）。校验规则与
 * `gate2AuthorizationHeadFromRow` 完全一致，不新增第二套字段谓词。
 * @param {any} ctx @param {string|number} pr @param {string} head
 */
function gate2AuthorizedContractSha(ctx, pr, head) {
  if (authMode(ctx) !== 'single_owner') return '';
  const acceptedBy = authAcceptedBy(ctx);
  if (!acceptedBy) return '';
  const rest = ctx.gh.getIssueComments(pr);
  if (!rest.ok) return '';
  const prText = String(pr);
  const headText = String(head || '').toLowerCase();
  for (const row of rest.comments || []) {
    const body = stripFencedCodeBlocks(row && row.body);
    const marker = RELEASE_AUTH_MARKER_RE.exec(body);
    if (!marker || String(marker[1]) !== prText || marker[2].toLowerCase() !== headText) continue;
    const parsed = parseGateCommentFields(body);
    if (!parsed.ok) continue;
    const sha = String(parsed.fields.contract_sha || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) continue;
    const spec = {
      pr: prText, acceptedBy, mode: authMode(ctx), risk: authRisk(ctx), epoch: authEpoch(ctx), contractSha: sha,
    };
    const signedHead = gate2AuthorizationHeadFromRow(row, spec);
    if (signedHead && signedHead.toLowerCase() === headText) return sha;
  }
  return '';
}

/**
 * ADR-0021：把 PR 上由 accepted_by 签署、mode/contract_sha/epoch 均与当前配置一致的
 * Gate2 授权评论按新→旧排序返回，供 `gate2_rebind=patch_id` 向上检索。
 * @param {any} ctx @param {string|number} pr @param {string} acceptedBy @param {string} contractSha
 * @returns {Array<{ signedHead: string, createdAt: string, id: any }>}
 */
function releaseAuthorizationCandidates(ctx, pr, acceptedBy, contractSha) {
  const rest = ctx.gh.getIssueComments(pr);
  if (!rest.ok) return [];
  const spec = { ...gate2ReleaseSpec(ctx, pr, contractSha), acceptedBy: String(acceptedBy || '') };
  const out = [];
  for (const c of rest.comments || []) {
    const signedHead = gate2AuthorizationHeadFromRow(c, spec);
    if (!signedHead) continue;
    out.push({ signedHead, createdAt: String((c && c.createdAt) || ''), id: c && c.id });
  }
  out.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return Number(b.id || 0) - Number(a.id || 0);
  });
  return out;
}

/**
 * @param {any} ctx @param {string} baseRef
 * @returns {string} 可解析的基线 ref；解析不到返回空串。
 */
function resolveRebindBaseRef(ctx, baseRef) {
  const candidates = [String(baseRef || ''), baseRef ? `origin/${baseRef}` : ''].filter(Boolean);
  for (const ref of candidates) {
    const r = ctx.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (r.status === 0 && String(r.stdout || '').trim()) return ref;
  }
  return '';
}

/**
 * ADR-0021 P1：逐字节内容指纹。
 * 只比较 post-image（文件模式 + 状态 + 新 blob OID），不做任何空白归一化——
 * `git patch-id --stable` 会归一化空白，曾让「evil merge 只改模板字符串缩进」绕过复用。
 * 空 diff 或未知 raw 格式返回空串，由调用方 fail-closed。
 * @param {any} ctx @param {string} baseRef @param {string} rev
 */
function exactContentFingerprint(ctx, baseRef, rev) {
  const mb = ctx.git(['merge-base', rev, baseRef]);
  if (mb.status !== 0) return '';
  const base = String(mb.stdout || '').trim();
  if (!base) return '';
  const diff = ctx.git(['diff', '--raw', '--no-abbrev', '--no-renames', '--no-color', base, rev]);
  if (diff.status !== 0) return '';
  const lines = String(diff.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return '';
  const entries = [];
  for (const line of lines) {
    // :<old-mode> <new-mode> <old-oid> <new-oid> <status>\t<path>
    const m = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\t(.+)$/.exec(line);
    if (!m) return '';
    entries.push(`${m[5]}:${m[6]}:${m[4]}`);
  }
  entries.sort();
  return entries.join('\n');
}

/**
 * ADR-0021 P1 的第二道校验：`git patch-id --verbatim`（不剥空白）也必须一致。
 * @param {any} ctx @param {string} baseRef @param {string} rev
 */
function verbatimPatchId(ctx, baseRef, rev) {
  const mb = ctx.git(['merge-base', rev, baseRef]);
  if (mb.status !== 0) return '';
  const base = String(mb.stdout || '').trim();
  if (!base) return '';
  // --binary 让二进制内容进入 patch 文本；否则不同二进制改动可能折叠成同一 patch-id。
  const diff = ctx.git(['diff', '--binary', '--no-color', base, rev]);
  if (diff.status !== 0 || !String(diff.stdout || '').trim()) return '';
  const pid = ctx.git(['patch-id', '--verbatim'], { input: diff.stdout });
  if (pid.status !== 0) return '';
  const first = String(pid.stdout || '').trim().split(/\s+/)[0] || '';
  return /^[0-9a-f]{40,64}$/i.test(first) ? first.toLowerCase() : '';
}

/**
 * ADR-0021 P2：`signedHead..head` 第一父链上每个 merge commit 的非第一父节点，
 * 必须都是目标 base 的祖先。否则第三方分支可以冒充「base 前进」混入 PR 祖先历史。
 * @param {any} ctx @param {string} ref @param {string} signedHead @param {string} head
 * @returns {{ ok: boolean, code?: string, commit?: string, parent?: string }}
 */
function verifyMergedParentsFromBase(ctx, ref, signedHead, head) {
  const merges = ctx.git(['rev-list', '--first-parent', '--merges', `${signedHead}..${head}`]);
  if (merges.status !== 0) return { ok: false, code: 'rev_list_failed' };
  const commits = String(merges.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  for (const commit of commits) {
    const row = ctx.git(['rev-list', '--parents', '-n', '1', commit]);
    if (row.status !== 0) return { ok: false, code: 'rev_list_failed' };
    const parts = String(row.stdout || '').trim().split(/\s+/).filter(Boolean);
    for (const parent of parts.slice(2)) {
      const isAncestor = ctx.git(['merge-base', '--is-ancestor', parent, ref]);
      if (isAncestor.status !== 0) return { ok: false, code: 'foreign_parent', commit, parent };
    }
  }
  return { ok: true };
}

/**
 * ADR-0021 Q3 安全边界：只放行「base 前进 + 纯 merge 同步 + 逐字节同内容 + 零新非合并提交」。
 * 任一条件不成立都 fail-closed 拒绝复用 Gate2。
 * @param {any} ctx @param {string} head @param {string} signedHead @param {string} baseRef
 * @returns {{ ok: boolean, code: string, patchId?: string, fingerprint?: string, commits?: string[] }}
 */
function verifyGate2Rebind(ctx, head, signedHead, baseRef) {
  if (!head || !signedHead) return { ok: false, code: 'missing_sha' };
  if (head === signedHead) return { ok: false, code: 'same_head' };
  const anc = ctx.git(['merge-base', '--is-ancestor', signedHead, head]);
  // rebase / amend / force-push 会重写提交图，signedHead 不再是 HEAD 祖先。
  if (anc.status !== 0) return { ok: false, code: 'not_ancestor' };
  const chain = ctx.git(['rev-list', '--first-parent', '--no-merges', `${signedHead}..${head}`]);
  if (chain.status !== 0) return { ok: false, code: 'rev_list_failed' };
  const extra = String(chain.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (extra.length) return { ok: false, code: 'non_merge_commits', commits: extra.slice(0, 5) };
  const ref = resolveRebindBaseRef(ctx, baseRef);
  if (!ref) return { ok: false, code: 'base_unresolved' };
  const parents = verifyMergedParentsFromBase(ctx, ref, signedHead, head);
  if (!parents.ok) return { ok: false, code: parents.code || 'foreign_parent' };
  // P1：先比 post-image 精确 blob OID（空白敏感），再比 verbatim patch-id 兜底。
  const headFp = exactContentFingerprint(ctx, ref, head);
  const signedFp = exactContentFingerprint(ctx, ref, signedHead);
  if (!headFp || !signedFp) return { ok: false, code: 'content_unavailable' };
  if (headFp !== signedFp) return { ok: false, code: 'content_mismatch' };
  const headPid = verbatimPatchId(ctx, ref, head);
  const signedPid = verbatimPatchId(ctx, ref, signedHead);
  if (!headPid || !signedPid) return { ok: false, code: 'patch_id_unavailable' };
  if (headPid !== signedPid) return { ok: false, code: 'patch_id_mismatch' };
  return {
    ok: true,
    code: 'ok',
    patchId: headPid,
    fingerprint: crypto.createHash('sha256').update(headFp).digest('hex'),
  };
}

/**
 * Gate2 授权解析：精确 head 优先；仅在 `gate2_rebind === "patch_id"` 时向上检索可安全复用的旧授权。
 * 关闭态除了多一次配置读取外，与 v1.0.0 的精确 head 行为完全一致。
 * @param {any} ctx @param {string|number} pr @param {string} head @param {string} contractSha @param {string} [baseRef]
 * @returns {{ ok: boolean, mode: 'off'|'patch_id', source: 'exact'|'rebind'|'none', code: string, signedHead?: string, patchId?: string }}
 */
function resolveGate2Authorization(ctx, pr, head, contractSha, baseRef = '') {
  const mode = gate2RebindMode(ctx);
  if (releaseAuthorizationOk(ctx, pr, head, contractSha)) {
    return { ok: true, mode, source: 'exact', code: 'ok', signedHead: head };
  }
  if (mode !== 'patch_id') return { ok: false, mode, source: 'none', code: 'exact_missing' };
  const acceptedBy = authAcceptedBy(ctx);
  if (!acceptedBy) return { ok: false, mode, source: 'none', code: 'no_accepted_by' };
  const candidates = releaseAuthorizationCandidates(ctx, pr, acceptedBy, contractSha);
  if (!candidates.length) return { ok: false, mode, source: 'none', code: 'no_candidate' };
  let last = 'no_candidate';
  for (const candidate of candidates) {
    if (candidate.signedHead === head) continue;
    const verdict = verifyGate2Rebind(ctx, head, candidate.signedHead, baseRef);
    if (verdict.ok) {
      ctx.out(`    [i] Gate2 rebind: 复用 ${candidate.signedHead.slice(0, 12)} 的授权（内容指纹 ${String(verdict.fingerprint).slice(0, 12)}，零新非合并提交）\n`);
      return { ok: true, mode, source: 'rebind', code: 'ok', signedHead: candidate.signedHead, patchId: verdict.patchId };
    }
    last = verdict.code;
  }
  return { ok: false, mode, source: 'none', code: last };
}

/**
 * Mode B 统一结构化复审裁决（漏洞 1/2/5 与 ADR-0021 复审继承）。
 *
 * 路径（任一满足即放行，全部 fail-closed）：
 *   1. `exact_review`      : 当前 HEAD 存在 accepted_by 的真实 `review:<pr>@<head>` APPROVE；
 *   2. `verified_summary`  : 受控终局 summary（正文合格 + 线上当前 head 真实 APPROVE，或 #133 review-verify）；
 *   3. `patch_id_rebind`   : `gate2_rebind=patch_id` 且 baseRef 可解析时，复用历史已审 head
 *                            的真实 APPROVE；`verifyGate2Rebind` 要求零代码/零空白语义变更。
 *
 * `reviewGateOk` 是它的布尔薄封装，向后兼容旧调用签名。
 * @param {any} ctx @param {string|number} pr @param {string} head @param {{ baseRef?: string }} [opts]
 * @returns {{ ok: boolean, source: 'exact_review'|'verified_summary'|'patch_id_rebind'|'docs_static'|'none', reviewedHead: string, code: string, patchId?: string, summaryCode?: string }}
 */
function resolveReviewGate(ctx, pr, head, opts = {}) {
  const accepted = authAcceptedBy(ctx);
  const headLower = String(head || '').toLowerCase();
  if (!accepted) return { ok: false, source: 'none', reviewedHead: '', code: 'no_accepted_by' };
  const docsMarker = `<!-- loopx-flow:docs-static:${pr}@${headLower} -->`;
  if (prIsDocsOnly(ctx, pr) && prHasMarker(ctx, pr, docsMarker) && prMarkerAuthorOk(ctx, pr, docsMarker, accepted)) {
    return { ok: true, source: 'docs_static', reviewedHead: headLower, code: 'ok' };
  }
  const exact = reviewApprovalForHead(ctx, pr, headLower, accepted);
  if (exact.approved) {
    return { ok: true, source: 'exact_review', reviewedHead: headLower, code: 'ok' };
  }
  const summary = reviewSummaryApproval(ctx, pr, headLower, accepted);
  if (summary.approved) {
    return { ok: true, source: 'verified_summary', reviewedHead: headLower, code: 'ok' };
  }
  const baseRef = String((opts && opts.baseRef) || '');
  if (gate2RebindMode(ctx) === 'patch_id' && baseRef) {
    const c = prCommentRows(ctx, pr);
    const candidates = c.ok
      ? [...reviewVerdictByHead(c.rows, pr, accepted).values()]
        .filter((v) => v.approved && v.head !== headLower)
        .sort((a, b) => compareCommentOrder(b.comment, a.comment))
      : [];
    let last = 'rebind_no_candidate';
    for (const candidate of candidates) {
      const verdict = verifyGate2Rebind(ctx, headLower, candidate.head, baseRef);
      if (verdict.ok) {
        return {
          ok: true,
          source: 'patch_id_rebind',
          reviewedHead: candidate.head,
          patchId: verdict.patchId,
          code: 'ok',
        };
      }
      last = `rebind_${verdict.code}`;
    }
    return { ok: false, source: 'none', reviewedHead: '', code: last, summaryCode: summary.code };
  }
  const code = exact.code === 'review_comment_missing' ? summary.code : exact.code;
  return { ok: false, source: 'none', reviewedHead: '', code, summaryCode: summary.code };
}

/**
 * 布尔薄封装：保持既有签名，同时支持传入 `{ baseRef }` 触发 patch_id 复审继承。
 * @param {any} ctx @param {string|number} pr @param {string} head @param {{ baseRef?: string }} [opts]
 */
function reviewGateOk(ctx, pr, head, opts = {}) {
  return resolveReviewGate(ctx, pr, head, opts).ok;
}

/**
 * 只读结构化审批真实性判定（供 merge / close / 发版核验统一消费，ADR-0034 L1-Premerge）。
 * 复用 `resolveReviewGate` + `resolveGate2Authorization`，不另建树外脚本。
 * @param {any} ctx @param {string|number} pr @param {string} head @param {{ baseRef?: string, contractSha?: string }} [opts]
 */
function inspectApprovalAuthenticity(ctx, pr, head, opts = {}) {
  const review = resolveReviewGate(ctx, pr, head, opts);
  let gate2;
  if (authMode(ctx) === 'single_owner') {
    let contractSha = opts && opts.contractSha;
    if (!contractSha) {
      try {
        const feature = ctx.featureFromBranch();
        if (feature) contractSha = contractShaFor(ctx, feature);
      } catch (_) { contractSha = ''; }
    }
    gate2 = resolveGate2Authorization(ctx, pr, head, String(contractSha || 'none'), String((opts && opts.baseRef) || ''));
  } else {
    gate2 = { ok: true, mode: gate2RebindMode(ctx), source: 'none', code: 'ok' };
  }
  let status = 'INVALID_OR_UNVERIFIED';
  if (review.ok) {
    if (review.source === 'exact_review' || review.source === 'docs_static') status = 'VERIFIED_EXACT_APPROVE';
    else if (review.source === 'verified_summary') status = 'VERIFIED_SUMMARY';
    else if (review.source === 'patch_id_rebind') status = 'VERIFIED_PATCH_ID_REBIND';
  }
  return {
    status,
    ok: review.ok,
    code: review.code,
    reviewedHead: review.reviewedHead || '',
    review,
    gate2,
  };
}

/** @param {string} body */
function stripFencesAndCode(body) {
  let text = String(body || '')
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
  const unclosed = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*$/m;
  if (unclosed.test(text)) text = text.slice(0, text.search(unclosed));
  return text;
}

/** @param {string} body @param {string} [kind] @param {string} [issueId] */
function markerFromBody(body, kind = 'impact', issueId = '') {
  const text = stripFencesAndCode(body);
  const re = new RegExp(`<!--\\s*loopx-${kind}:\\s*(\\{[\\s\\S]*?\\})\\s*-->`, 'g');
  const found = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    try { const d = JSON.parse(m[1]); if (d && typeof d === 'object' && !Array.isArray(d)) found.push(d); } catch (_) {}
  }
  if (kind === 'impact' && issueId) {
    const want = normalizeIssueId(String(issueId));
    const same = found.filter((d) => normalizeIssueId(String(d.issue || '')) === want);
    if (same.length > 1) return { __duplicate__: 'impact', issue: want };
  }
  let pick = null;
  if (kind !== 'impact') pick = found.length ? found[found.length - 1] : null;
  else if (issueId) {
    const want = normalizeIssueId(String(issueId));
    for (let i = found.length - 1; i >= 0 && !pick; i -= 1) {
      if (normalizeIssueId(String(found[i].issue || '')) === want) pick = found[i];
    }
    if (!pick && found.length) {
      const last = found[found.length - 1];
      if (String(last.issue || '')) pick = last;
      else if (found.length === 1) pick = last;
    }
  } else if (found.length) pick = found[found.length - 1];
  return pick;
}

/** @param {string} body @param {string} [issueId] */
function issueImpactFromBody(body, issueId = '') {
  const text = stripFencesAndCode(body);
  const tag = /<!--\s*loopx-impact:\s*(\{[\s\S]*?\})\s*-->/.exec(text);
  if (tag) {
    try {
      const marker = JSON.parse(tag[1]);
      if (marker && typeof marker.level === 'string') {
        const level = marker.level.toUpperCase();
        return /^R[012]$/.test(level) ? level : `INVALID:${marker.level}`;
      }
    } catch (_) {}
  }
  const line = /(?:^|\n)[ \t]*(?:[-*][ \t]*)?\**[ \t]*impact[ \t]*\**[ \t]*[:：][ \t]*`?\**[ \t]*([A-Za-z0-9]+)/i.exec(text);
  if (line) {
    const value = String(line[1] || '').toUpperCase();
    if (/^R[012]$/.test(value)) return value;
    if (/^R\d/.test(value)) return `INVALID:${line[1]}`;
  }
  return '';
}

/** @param {string} body @param {string} issueId */
function mergeImpactVerdict(body, issueId, files) {
  const marker = markerFromBody(body, 'impact', issueId || '');
  if (!marker) return 'MISSING';
  if (marker.__duplicate__) return 'DUPLICATE_IMPACT_MARKER';
  if (marker.issue !== undefined && issueId && normalizeIssueId(String(marker.issue)) !== normalizeIssueId(String(issueId))) return `ISSUE_MISMATCH ${marker.issue}`;
  const level = String(marker.level || '').toUpperCase();
  const contract = String(marker.contract_impact || 'none');
  if (!/^R[012]$/.test(level)) return 'INVALID';
  if (!['none', 'changed'].includes(contract)) return 'INVALID';
  if (level === 'R0' && contract !== 'none') return 'INVALID';
  const fileSet = new Set(files || []);
  if (level === 'R0') {
    const isDoc = (f) => {
      const DOC_EXT = /\.(md|mdx|txt|rst|adoc|png|jpe?g|gif|svg|webp)$/i;
      if (/^(docs|specs)\//.test(f)) return DOC_EXT.test(f);
      if (/^\.github\/ISSUE_TEMPLATE\//.test(f)) return /\.(md|ya?ml)$/i.test(f);
      if (!/^(README|LICENSE|CHANGELOG|GLOSSARY)(\.[A-Za-z0-9]+)?$/.test(f)) return false;
      return !/\.[A-Za-z0-9]+$/.test(f) || DOC_EXT.test(f);
    };
    const code = [...fileSet].filter((f) => !isDoc(f));
    return code.length ? `R0_WITH_CODE ${code.slice(0, 5).join(',')}` : 'OK R0';
  }
  const regression = Array.isArray(marker.regression) ? marker.regression.map(String) : [];
  const required = regression.length ? regression : (issueId ? [`tests/unit/issues/issue-${issueId}.test.js`] : []);
  if (!required.length) return 'REGRESSION_UNKNOWN';
  const isTest = (f) => /(^|\/)tests?\//.test(f) || /\.(test|spec)\.(js|ts|mjs|cjs)$/i.test(f);
  const nonTest = required.filter((f) => !isTest(f));
  if (nonTest.length) return `REGRESSION_NOT_TEST ${nonTest.join(',')}`;
  const missing = required.filter((f) => !fileSet.has(f));
  if (missing.length) return `REGRESSION_MISSING ${missing.join(',')}`;
  if (level === 'R2' && !String(marker.rollback || '').trim()) return 'ROLLBACK_MISSING';
  if (contract === 'changed') {
    const declared = Array.isArray(marker.adrs) ? marker.adrs.map(String) : [];
    if (!declared.length) return 'ADR_MISSING';
    const inDiff = [...fileSet].filter((f) => /^docs\/adr\/.+\.md$/i.test(f) && !/^docs\/adr\/(README|index)\.md$/i.test(f));
    const merged = [...new Set([...declared, ...inDiff])];
    const declaredInDiff = declared.some((a) => fileSet.has(a)) || inDiff.length > 0;
    return `ADR_CHECK ${merged.join(',')}|${inDiff.join(',')}|${declaredInDiff ? '0' : '1'}`;
  }
  if (level === 'R2' && !String(marker.contract_rationale || '').trim()) return 'CONTRACT_RATIONALE_MISSING';
  return `${regression.length ? 'OK ' : 'WARN_NO_REGRESSION '}${level}`;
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
  releaseAuthorizationCandidates,
  verifyGate2Rebind,
  exactContentFingerprint,
  verbatimPatchId,
  gate2AuthorizationNeed,
  gate2AuthorizedContractSha,
  resolveGate2Authorization,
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
  prFiles,
  prComments,
  prCommentRows,
  prIsDocsOnly,
  prHasMarker,
  prMarkerAuthorOk,
  prReviewRounds,
  prLatestVerdict,
  reviewVerdictByHead,
  onlineReviewVerdicts,
  reviewSummaryApproval,
  reviewVerifyApproval,
  resolveReviewGate,
  inspectApprovalAuthenticity,
  prAdrAcceptedPaths,
  reviewMaxRounds,
  modeAReviewOk,
  modeAApprover,
  modeAReadinessOk,
  modeBReadinessCheck,
  DEFAULT_REQUIRED_STATUS_CHECKS: statusChecks.DEFAULT_REQUIRED_STATUS_CHECKS,
  validateRequiredStatusChecks: statusChecks.validateRequiredStatusChecks,
  requiredStatusChecks: statusChecks.makeRequiredStatusChecks(readAuthConfig, FlowFailure),
  branchProtectionOk,
  releaseAuthorizationOk,
  reviewGateOk,
  decisionsStatusLines,
  decisionsStatusValues,
  decisionsIsVetoed,
  decisionsIsApproved,
  decisionsHasContent,
  stampDecisions,
  stampIndex,
  freezeContract,
  markerFromBody,
  issueImpactFromBody,
  mergeImpactVerdict,
};
