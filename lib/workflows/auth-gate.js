// @ts-check
'use strict';

/**
 * Gate posture, authorization-config and GitHub authorization evidence helpers.
 * This module replaces the former `lib/workflows/shell/common.sh` helpers.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { FlowFailure, isolatedGateEnv } = require('./runtime');
const { verifyContractSpec } = require('../contract-spec');
const { extractFirstJsonObject, jsonPathGet } = require('../infra/json');
const { normalizeLogin, matchGateCommentAuthor, isModeAReviewOk, findModeAApproverLogin, stripFencedCodeBlocks, parseGateCommentFields } = require('../domain/decisions');
const rg = require('../review-governance');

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
    if (!r || typeof r.accepted_by !== 'string' || !r.accepted_by || typeof r.accepted_at !== 'string' || !r.accepted_at) {
      return 'single_owner 缺 risk acceptance';
    }
  }
  // ADR-0021：gate2_rebind 只接受关闭态（缺省 / false / null / "off"）或唯一合法值 "patch_id"。
  const rebind = config.gate2_rebind;
  if (rebind !== undefined && rebind !== null && rebind !== false && rebind !== 'off' && rebind !== 'patch_id') {
    return `gate2_rebind 非法: ${JSON.stringify(rebind)}（只接受关闭态 false/null/"off" 或 "patch_id"）`;
  }
  // ADR-0020：授权纪元一旦写入必须是稳定的非空字符串；空值会静默退回旧行为。
  if (config.authorization_mode_epoch !== undefined
    && (typeof config.authorization_mode_epoch !== 'string' || !config.authorization_mode_epoch.trim())) {
    return 'authorization_mode_epoch 非法（必须是非空字符串）';
  }
  return '';
}

/**
 * ADR-0020：当前授权纪元。未写入时返回空串，所有 Gate 校验保持 v1.0.0 行为。
 * @param {any} ctx
 */
function authEpoch(ctx) {
  const c = readAuthConfig(ctx);
  return c && typeof c.authorization_mode_epoch === 'string' ? c.authorization_mode_epoch.trim() : '';
}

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
  const likeCount = readText(file).split('\n').filter((l) => DECISIONS_STATUS_LIKE_RE.test(l)).length;
  if (likeCount > lines.length) return true;
  if (lines.length === 0) return /状态|status/i.test(readText(file));
  for (const value of decisionsStatusValues(file)) {
    if (!DECISIONS_STATUS_WHITELIST_RE.test(value)) return true;
    const m = value.match(/^(proposed|draft)[ \t]*\((.*)\)$/);
    if (m && DECISIONS_EXPLICIT_VETO_RE.test(m[2])) return true;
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

/** @param {any} ctx @param {string} feature @param {string} preSha @param {string} executor @param {string} specCommit */
function findGate1IndependentComment(ctx, feature, preSha, executor, specCommit) {
  const repo = ctx.gh.getRepo();
  if (!repo.ok) return '';
  const prNumber = ctx.gh.findPrNumberByHead(`feature/${feature}`, { draftOnly: true });
  if (!prNumber) return '';
  const epoch = authEpoch(ctx);
  return gateCommentAuthorFromComments(ctx, prNumber,
    `<!-- loopx-flow:gate1-authorization:${feature}@${preSha} -->`,
    'neq', executor, 'approver',
    { gate: '1', mode: 'independent', contract_sha: preSha, spec_commit: specCommit, ...(epoch ? { authorization_mode_epoch: epoch } : {}) });
}

/** @param {any} ctx @param {string} feature @param {string} preSha @param {string} specCommit @param {string} acceptedBy */
function findGate1SingleOwnerComment(ctx, feature, preSha, specCommit, acceptedBy) {
  const prNumber = ctx.gh.findPrNumberByHead(`feature/${feature}`);
  if (!prNumber) return '';
  const epoch = authEpoch(ctx);
  return gateCommentAuthorFromComments(ctx, prNumber,
    `<!-- loopx-flow:gate1-authorization:${feature}@${preSha} -->`,
    'eq', acceptedBy, 'approver',
    { gate: '1', mode: 'single_owner', contract_sha: preSha, spec_commit: specCommit, ...(epoch ? { authorization_mode_epoch: epoch } : {}) });
}

/** @param {any} ctx @param {string} feature @param {string} sha */
function gate1UserGateEvidence(ctx, feature, sha) {
  const r = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', `${feature}-goal`, '--role', 'user']);
  if (r.status !== 0 || !r.payload) return { status: 2, evidence: '', diagnostic: r.diagnostic || r.stderr || r.raw || '' };
  const rows = (r.payload.todos || []).filter((t) =>
    t.task_class === 'user_gate' && t.decision_outcome === 'approve'
    && t.decision_scope && t.decision_scope.scope_key === sha && !t.superseded_by);
  if (!rows.length) return { status: 1, evidence: '' };
  return { status: 0, evidence: String(rows[rows.length - 1].evidence || '') };
}

/** @param {any} ctx @param {string} feature @param {string} sha */
function gate1VerifyAuthorization(ctx, feature, sha) {
  requireAuthConfig(ctx);
  const mode = authMode(ctx);
  const ev = gate1UserGateEvidence(ctx, feature, sha);
  if (ev.status === 2) {
    if (ev.diagnostic) ctx.errt(ev.diagnostic);
    throw new FlowFailure('[-] [FAIL-CLOSED] 读取 user_gate 授权记录失败（LoopX todo list 载荷不可用或 schema_version 漂移），见上方诊断。');
  }
  if (!ev.evidence) throw new FlowFailure('[-] [FAIL-CLOSED] 缺少当前 SHA 对应的 user_gate approve 授权记录。');
  const acceptedBy = authAcceptedBy(ctx);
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
  const f = path.join(ctx.featurePath(feature), '04-contract.md');
  const a = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
  const target = fs.existsSync(f) ? f : (fs.existsSync(a) ? a : '');
  return target ? ctx.sha256File(target) : '';
}

/** @param {any} ctx @param {string|number} pr */
function prIsDraft(ctx, pr) {
  const s = ctx.gh.getPrSnapshot(pr);
  return Boolean(s.ok && s.pr && s.pr.isDraft === true);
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

/** @param {any} ctx @param {string|number} pr @param {string} head */
function prLatestVerdict(ctx, pr, head) {
  const c = prComments(ctx, pr);
  if (!c.ok) return '';
  const needle = `loopx-flow:review:${pr}@${String(head || '').toLowerCase()}`;
  const hit = c.bodies.find((b) => String(b).includes(needle));
  return hit ? rg.verdictFromBody(hit) : '';
}

/** @param {any} ctx @param {string|number} pr @param {string} head */
function prAdrAcceptedPaths(ctx, pr, head) {
  const c = prComments(ctx, pr);
  if (!c.ok) return [];
  const out = [];
  for (const body of c.bodies) {
    const re = /adr-accepted:\s*([^\s]+)[\s\S]*?head=([0-9a-fA-F]+)/g;
    let m;
    while ((m = re.exec(body)) !== null) {
      if (m[2].toLowerCase() === String(head || '').toLowerCase()) out.push(m[1]);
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
function agentCommentOk(ctx, pr, head) {
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) return false;
  const marker = `<!-- loopx-flow:review:${pr}@${String(head || '').toLowerCase()} -->`;
  const formal = (snap.pr.reviews || []).some((r) => {
    const st = String(r.state || '').toUpperCase();
    return (st === 'COMMENTED' || st === 'COMMENT') && String((r.commit && r.commit.oid) || r.commit_id || '') === head;
  });
  if (formal) return true;
  const pulls = ctx.gh.getPullReviews(pr);
  if (pulls.ok && pulls.reviews.some((r) => {
    const st = String(r.state || '').toUpperCase();
    return (st === 'COMMENTED' || st === 'COMMENT') && String((r.commit && r.commit.oid) || r.commit_id || '') === head;
  })) return true;
  if ((snap.pr.comments || []).some((c) => String(c.body || '').includes(marker))) return true;
  const rest = ctx.gh.getIssueComments(pr);
  return Boolean(rest.ok && rest.comments.some((c) => String(c.body || '').includes(marker)));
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

/** @param {string} raw */
function readinessJson(raw) {
  const obj = extractFirstJsonObject(raw);
  return obj ? JSON.stringify(obj) : '';
}

/** @param {any} ctx @param {string|number} pr @param {string} head @param {string} goalId */
function modeAReadinessOk(ctx, pr, head, goalId = '') {
  const args = ['pr-review'];
  if (goalId) args.push('--goal-id', goalId);
  args.push('--check-merge-readiness', `${pr}@${head}`, '--format', 'json');
  const r = ctx.loopxRun(args);
  const parsed = readinessJson(`${r.stdout}${r.stderr}`);
  if (!parsed) return false;
  try { return JSON.parse(parsed).ready === true; } catch (_) { return false; }
}

/** @param {any} ctx @param {string|number} pr @param {string} head @param {string} goalId */
function modeBReadinessCheck(ctx, pr, head, goalId = '') {
  const allow = new Set(['pull_request_not_open', 'draft_pull_request', 'remote_head_mismatch', 'status_checks_missing', 'status_checks_failed', 'status_checks_pending', 'status_checks_incomplete', 'review_threads_incomplete', 'unresolved_review_threads', 'merge_state_requires_update', 'merge_state_unverified', 'repository_merge_state_blocked']);
  const ignore = new Set(['current_head_review_missing_or_invalid', 'current_head_conclusion_not_approval', 'github_review_decision_not_approved']);
  const args = ['pr-review'];
  if (goalId) args.push('--goal-id', goalId);
  args.push('--check-merge-readiness', `${pr}@${head}`, '--format', 'json');
  const r = ctx.loopxRun(args);
  const parsed = readinessJson(`${r.stdout}${r.stderr}`);
  if (!parsed) return { ok: false, code: 'readiness_json_unreadable' };
  let d;
  try { d = JSON.parse(parsed); } catch (_) { return { ok: false, code: 'readiness_json_unreadable' }; }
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

/** @param {any} ctx @param {string|number} pr @param {string} head @param {string} goalId */
function modeBReadinessOk(ctx, pr, head, goalId = '') {
  return modeBReadinessCheck(ctx, pr, head, goalId).ok;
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

/** @param {any} ctx @param {string|number} pr @param {string} head */
function reviewGateOk(ctx, pr, head) {
  const accepted = authAcceptedBy(ctx);
  if (!accepted) return false;
  const docsMarker = `<!-- loopx-flow:docs-static:${pr}@${head} -->`;
  const summaryMarker = `<!-- loopx-flow:review-summary:${pr}@${head} -->`;
  const reviewMarker = `<!-- loopx-flow:review:${pr}@${head} -->`;
  if (prIsDocsOnly(ctx, pr) && prHasMarker(ctx, pr, docsMarker)) return prMarkerAuthorOk(ctx, pr, docsMarker, accepted);
  if (prHasMarker(ctx, pr, summaryMarker)) return prMarkerAuthorOk(ctx, pr, summaryMarker, accepted);
  if (!agentCommentOk(ctx, pr, head)) return false;
  if (prHasMarker(ctx, pr, reviewMarker) && !prMarkerAuthorOk(ctx, pr, reviewMarker, accepted)) return false;
  const rounds = prReviewRounds(ctx, pr);
  if (!Number.isFinite(rounds)) return false;
  if (rounds < 2) return true;
  return prLatestVerdict(ctx, pr, head) === 'APPROVE';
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
    const same = found.filter((d) => String(d.issue || '') === issueId);
    if (same.length > 1) return { __duplicate__: 'impact', issue: issueId };
  }
  let pick = null;
  if (kind !== 'impact') pick = found.length ? found[found.length - 1] : null;
  else if (issueId) {
    for (let i = found.length - 1; i >= 0 && !pick; i -= 1) {
      if (String(found[i].issue || '') === issueId) pick = found[i];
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
  if (marker.issue !== undefined && issueId && String(marker.issue) !== String(issueId)) return `ISSUE_MISMATCH ${marker.issue}`;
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
  prIsDraft,
  prFiles,
  prComments,
  prIsDocsOnly,
  prHasMarker,
  prMarkerAuthorOk,
  prReviewRounds,
  prLatestVerdict,
  prAdrAcceptedPaths,
  reviewMaxRounds,
  agentCommentOk,
  modeAReviewOk,
  modeAApprover,
  readinessJson,
  modeAReadinessOk,
  modeBReadinessOk,
  modeBReadinessCheck,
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
