#!/usr/bin/env node
// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { extractFirstJsonObject, jsonPathGet } = require('./infra/json');
const {
  normalizeLogin,
  matchGateCommentAuthor,
  isModeAReviewOk,
  findModeAApproverLogin,
} = require('./domain/decisions');

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

/** @param {string} raw */
function parseConcatJsonArrays(raw) {
  const rows = [];
  let i = 0;
  const s = raw.trim();
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i += 1;
    if (i >= s.length) break;
    if (s[i] !== '[') return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    const start = i;
    for (; i < s.length; i += 1) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '[') depth += 1;
      else if (c === ']') {
        depth -= 1;
        if (depth === 0) { i += 1; break; }
      }
    }
    if (depth !== 0) return null;
    rows.push(...JSON.parse(s.slice(start, i)));
  }
  return rows;
}

/** @param {string} raw */
function stripFencesAndCode(raw) {
  let text = String(raw || '')
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
  const unclosed = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*$/m;
  if (unclosed.test(text)) text = text.slice(0, text.search(unclosed));
  return text;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'json-get') {
    const dotted = rest[0] || '';
    const file = rest[1] || '';
    const raw = file && file !== '-' ? fs.readFileSync(file, 'utf8') : readStdin();
    try {
      const data = JSON.parse(raw);
      const val = jsonPathGet(data, dotted);
      if (val !== undefined && val !== null) {
        process.stdout.write(typeof val === 'object' ? JSON.stringify(val) : String(val));
      }
      return 0;
    } catch { return 1; }
  }

  if (cmd === 'json-get-arg') {
    const dotted = rest[0] || '';
    try {
      const data = JSON.parse(rest[1] || '');
      const val = jsonPathGet(data, dotted);
      if (val !== undefined && val !== null) {
        process.stdout.write(typeof val === 'object' ? JSON.stringify(val) : String(val));
      }
      return 0;
    } catch { return 0; }
  }

  if (cmd === 'json-ok') {
    try {
      const d = JSON.parse(readStdin());
      process.stdout.write(d && d.ok === true ? 'true' : 'false');
    } catch { process.stdout.write('false'); }
    return 0;
  }

  if (cmd === 'json-array') {
    process.stdout.write(JSON.stringify(rest));
    return 0;
  }

  if (cmd === 'sha256-file') {
    const file = rest[0];
    if (!file || !fs.existsSync(file)) return 1;
    process.stdout.write(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') + '\n');
    return 0;
  }

  if (cmd === 'readiness-json') {
    const raw = rest[0] !== undefined ? rest[0] : readStdin();
    const obj = extractFirstJsonObject(raw);
    if (!obj) { process.stderr.write('readiness JSON 解析失败\n'); return 1; }
    process.stdout.write(JSON.stringify(obj));
    return 0;
  }

  if (cmd === 'cq-verdict') {
    /** @type {Record<string, any>} */
    let p = {};
    try { p = JSON.parse(readStdin()); } catch (_) {}
    if (p.ok === false) process.stdout.write('UNKNOWN');
    else if (p.status === 'disabled' || (p.policy && p.policy.enabled === false)) process.stdout.write('DISABLED');
    else process.stdout.write('OK');
    return 0;
  }

  if (cmd === 'auth-write') {
    const [mode, file, by = '', at = ''] = rest;
    /** @type {Record<string, any>} */
    const d = { schema_version: 'loopx_workflow_config_v0', authorization_mode: mode };
    if (mode === 'single_owner') d.single_owner_risk_acceptance = { accepted_by: by, accepted_at: at };
    fs.writeFileSync(file, JSON.stringify(d, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'auth-validate') {
    let d;
    try { d = JSON.parse(fs.readFileSync(rest[0], 'utf8')); } catch (_) {
      console.error('配置不是合法 JSON'); return 2;
    }
    if (d.schema_version !== 'loopx_workflow_config_v0') { console.error('schema_version 非法'); return 2; }
    if (!['independent', 'single_owner'].includes(d.authorization_mode)) { console.error('authorization_mode 非法'); return 2; }
    if (d.authorization_mode === 'single_owner') {
      const r = d.single_owner_risk_acceptance;
      if (!r || typeof r.accepted_by !== 'string' || !r.accepted_by || typeof r.accepted_at !== 'string' || !r.accepted_at) {
        console.error('single_owner 缺 risk acceptance'); return 2;
      }
    }
    return 0;
  }

  if (cmd === 'pr-meta-open') {
    try {
      const d = JSON.parse(readStdin());
      const num = Number(d.number || 0);
      if (!num || !d.url || String(d.state || '').toUpperCase() !== 'OPEN') return 1;
      process.stdout.write(`${num} ${String(d.headRefOid || '')}`);
      return 0;
    } catch { return 1; }
  }

  if (cmd === 'pr-marker') {
    const kind = String(rest[0] || 'impact');
    const issueId = String(rest[1] || '');
    const text = stripFencesAndCode(readStdin());
    const re = new RegExp(`<!--\\s*loopx-${kind}:\\s*(\\{[\\s\\S]*?\\})\\s*-->`, 'g');
    const found = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      try {
        const d = JSON.parse(m[1]);
        if (d && typeof d === 'object' && !Array.isArray(d)) found.push(d);
      } catch (_) {}
    }
    if (kind === 'impact' && issueId) {
      const sameIssue = found.filter((d) => String(d.issue || '') === issueId);
      if (sameIssue.length > 1) {
        process.stdout.write(JSON.stringify({ __duplicate__: 'impact', issue: issueId }));
        return 0;
      }
    }
    let pick = null;
    if (kind !== 'impact') {
      pick = found.length ? found[found.length - 1] : null;
    } else if (issueId) {
      for (let i = found.length - 1; i >= 0 && !pick; i -= 1) {
        if (String(found[i].issue || '') === issueId) pick = found[i];
      }
      if (!pick && found.length) {
        const last = found[found.length - 1];
        if (String(last.issue || '')) pick = last;
        else if (found.length === 1) pick = last;
      }
    } else if (found.length) {
      pick = found[found.length - 1];
    }
    if (pick) process.stdout.write(JSON.stringify(pick));
    return 0;
  }

  if (cmd === 'gate1-evidence') {
    const sha = rest[0] || '';
    /** @type {Record<string, any>} */
    let data = {};
    try { data = JSON.parse(readStdin()); } catch (_) { return 2; }
    const rows = (data.todos || []).filter((/** @type {any} */ t) => (
      t.task_class === 'user_gate' && t.decision_outcome === 'approve'
      && t.decision_scope && t.decision_scope.scope_key === sha && !t.superseded_by
    ));
    if (!rows.length) return 1;
    process.stdout.write(String(rows[rows.length - 1].evidence || ''));
    return 0;
  }

  if (cmd === 'gate1-verify-auth') {
    const [mode, sha, acceptedBy, risk, text = ''] = rest;
    /** @type {Record<string, string>} */
    const fields = {};
    for (const part of text.split(/[;\n]/)) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      const k = part.slice(0, i).trim();
      if (/^[A-Za-z0-9_]+$/.test(k)) fields[k] = part.slice(i + 1).trim();
    }
    for (const k of ['authorization_mode', 'contract_sha', 'spec_commit', 'feature', 'principal']) {
      if (!fields[k]) { console.error(`evidence 缺键: ${k}`); return 1; }
    }
    if (fields.authorization_mode !== mode) { console.error('evidence mode 与配置不一致'); return 1; }
    if (fields.contract_sha !== sha) { console.error('evidence contract_sha 与当前 SHA 不一致'); return 1; }
    if (mode === 'single_owner') {
      if (!fields.risk_acceptance) { console.error('single_owner evidence 缺 risk_acceptance'); return 1; }
      if (fields.principal !== acceptedBy) { console.error('principal 与 accepted_by 不一致'); return 1; }
      if (fields.risk_acceptance !== risk) { console.error('risk_acceptance 与配置不一致'); return 1; }
    } else if (!fields.principal) {
      console.error('independent evidence 缺 principal');
      return 1;
    }
    return 0;
  }

  if (cmd === 'gate-comment-author') {
    const [marker, idMode, idLogin, selfKey, ...pairs] = rest;
    const rows = parseConcatJsonArrays(readStdin());
    if (!rows) return 2;
    /** @type {Record<string, string>} */
    const need = {};
    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx > 0) need[pair.slice(0, idx)] = pair.slice(idx + 1);
    }
    const login = matchGateCommentAuthor(rows, { marker, idMode, idLogin, selfKey, need });
    if (!login) return 1;
    process.stdout.write(login);
    return 0;
  }

  if (cmd === 'agent-comment-reviews') {
    const head = rest[0] || '';
    const rows = parseConcatJsonArrays(readStdin());
    if (!rows) return 1;
    const ok = rows.some((r) => {
      const st = String(r.state || '').toUpperCase();
      return (st === 'COMMENTED' || st === 'COMMENT') && String(r.commit_id || (r.commit || {}).oid || '') === head;
    });
    return ok ? 0 : 1;
  }

  if (cmd === 'agent-comment-body') {
    const marker = rest[0] || '';
    const rows = parseConcatJsonArrays(readStdin());
    if (!rows) return 1;
    return rows.some((r) => String(r.body || '').includes(marker)) ? 0 : 1;
  }

  if (cmd === 'mode-a-review-ok') {
    const head = rest[0] || '';
    try {
      const data = JSON.parse(readStdin());
      return isModeAReviewOk(data[0], data[1], data[2], data[3], head) ? 0 : 1;
    } catch { return 1; }
  }

  if (cmd === 'mode-a-approver') {
    const head = rest[0] || '';
    try {
      const data = JSON.parse(readStdin());
      process.stdout.write(findModeAApproverLogin(data[0], data[3], head));
      return 0;
    } catch { return 1; }
  }

  if (cmd === 'pr-marker-author-ok') {
    const [marker, allowedCsv] = rest;
    try {
      const d = JSON.parse(readStdin());
      const allowed = new Set(String(allowedCsv || '').split(',').map(normalizeLogin).filter(Boolean));
      if (d.author && d.author.login) allowed.add(normalizeLogin(d.author.login));
      const hit = (Array.isArray(d.comments) ? d.comments : []).some((/** @type {any} */ c) => (
        String((c && c.body) || '').includes(marker)
        && allowed.has(normalizeLogin(c && c.author && c.author.login))
      ));
      return hit ? 0 : 1;
    } catch { return 1; }
  }

  if (cmd === 'mode-a-readiness') {
    try {
      const d = JSON.parse(rest[0] || '');
      return d.ready === true ? 0 : 1;
    } catch { return 1; }
  }

  if (cmd === 'mode-b-readiness') {
    const allow = new Set([
      'pull_request_not_open', 'draft_pull_request', 'remote_head_mismatch',
      'status_checks_missing', 'status_checks_failed', 'status_checks_pending',
      'status_checks_incomplete', 'review_threads_incomplete', 'unresolved_review_threads',
      'merge_state_requires_update', 'merge_state_unverified', 'repository_merge_state_blocked',
    ]);
    const ignore = new Set([
      'current_head_review_missing_or_invalid',
      'current_head_conclusion_not_approval',
      'github_review_decision_not_approved',
    ]);
    /** @type {Record<string, any>} */
    let d = {};
    try { d = JSON.parse(rest[0] || ''); } catch (_) { return 1; }
    const obs = (d.readiness_observation && typeof d.readiness_observation === 'object') ? d.readiness_observation : {};
    const raw = Array.isArray(d.blocking_reasons) ? d.blocking_reasons : (Array.isArray(obs.blocking_reasons) ? obs.blocking_reasons : null);
    if (!raw) { process.stderr.write('blocking_reasons 缺失或不可解析\n'); return 1; }
    for (const row of raw) {
      const code = typeof row === 'string' ? row : String((row && (row.code || row.reason || row.kind)) || '');
      if (!code) { process.stderr.write('blocking_reasons 含无法识别的条目\n'); return 1; }
      if (allow.has(code)) { process.stderr.write(`Mode B readiness 命中允许列表阻断项: ${code}\n`); return 1; }
      if (ignore.has(code)) continue;
      process.stderr.write(`Mode B readiness 命中未知阻断项: ${code}\n`);
      return 1;
    }
    return 0;
  }

  if (cmd === 'goal-acceptance-enabled') {
    try {
      const d = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
      const m = d.merge_goal_acceptance;
      process.stdout.write(m && m.enabled === true ? 'true' : 'false');
    } catch { process.stdout.write('false'); }
    return 0;
  }

  if (cmd === 'goal-acceptance-verify') {
    const probe = require('./capability-probe');
    const rc = Number(rest[0]) || 0;
    const parsed = rest[1] || '';
    const raw = rest[2] || '';
    const fail = (/** @type {string} */ code, /** @type {string} */ detail) => {
      console.error(`blocking_reasons: ${code}: ${detail}`);
      console.error(`    raw_output: ${raw.slice(0, 500)}`);
      return 1;
    };
    let payload = null;
    if (parsed) { try { payload = JSON.parse(parsed); } catch (_) { payload = null; } }
    if (!payload) {
      if (rc !== 0) return fail('cli_error', `loopx goal-acceptance verify 退出码 ${rc}，输出中没有 JSON 载荷`);
      return fail('contract_unrecognized', '输出中没有可识别的 goal-acceptance JSON 载荷');
    }
    if (payload.ok === false) {
      const detail = String(payload.error_code || payload.error || payload.reason_code || 'unknown');
      return fail('cli_error', `上游返回 ok=false: ${detail.slice(0, 400)}`);
    }
    const verdict = probe.validatePayload('goal-acceptance.verify', payload);
    if (!verdict.ok) return fail(verdict.code || 'schema_drift', verdict.reason || '载荷契约不匹配');
    if (payload.executed !== true) {
      return fail('acceptance_failed', `executed=${String(payload.executed)} status=${String(payload.status)}（--execute 未生效或上游只返回计划）`);
    }
    if (payload.checks_passed !== true) {
      return fail('acceptance_failed', `checks_passed=${String(payload.checks_passed)} acceptance_ready=${String(payload.acceptance_ready)}`);
    }
    if (payload.acceptance_ready === false) return fail('acceptance_failed', 'acceptance_ready=false');
    return 0;
  }

  if (cmd === 'contract-freeze') {
    const [src, dst] = rest;
    let text = fs.readFileSync(src, 'utf8');
    const line = '- **Contract-Status**: FROZEN & APPROVED';
    if (/Contract-Status/i.test(text)) text = text.replace(/.*Contract-Status.*$/m, line);
    else text = `${line}\n${text}`;
    fs.writeFileSync(dst, text);
    return 0;
  }

  if (cmd === 'decisions-stamp') {
    const [file, op, ts] = rest;
    const stamp = `APPROVED BY HUMAN (${op}@${ts})`;
    let text = fs.readFileSync(file, 'utf8');
    const carrier = /^([ \t]*(?:>[ \t]*)*)(?:[-*][ \t]*)?(?:\*\*(Status|方案状态|状态|决策状态)\*\*[ \t]*[:：]|status[ \t]*:)[^\r\n]*/gim;
    let hitCount = 0;
    text = text.replace(carrier, (m, prefix, label) => {
      hitCount += 1;
      return `${prefix}${label ? '- **Status**: ' : 'status: '}${stamp}`;
    });
    const hasFrontmatter = /^---[ \t]*\r?\n/.test(text);
    const fm = hasFrontmatter ? /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?=\r?\n|$)/m.exec(text) : null;
    if (fm) {
      const nl = fm[0].includes('\r\n') ? '\r\n' : '\n';
      const body = fm[1].replace(/\r?\n$/, '');
      const lines = body ? body.split(/\r?\n/) : [];
      const idx = lines.findIndex((l) => /^status[ \t]*:/i.test(l));
      if (idx >= 0) {
        lines[idx] = `status: ${stamp}`;
        text = `---${nl}${lines.join(nl)}${nl}---${text.slice(fm[0].length)}`;
      } else if (hitCount === 0) {
        lines.unshift(`status: ${stamp}`);
        text = `---${nl}${lines.join(nl)}${nl}---${text.slice(fm[0].length)}`;
      }
    } else if (hitCount === 0) {
      text = `- **Status**: ${stamp}\n${text}`;
    }
    fs.writeFileSync(file, text);
    return 0;
  }

  if (cmd === 'index-stamp') {
    const file = rest[0];
    let text = fs.readFileSync(file, 'utf8');
    if (/\*{0,2}Contract Status\*{0,2}\s*[:：]/.test(text)) {
      text = text.replace(/^.*\*{0,2}Contract Status\*{0,2}\s*[:：].*$/m, '- **Contract Status**: FROZEN & APPROVED');
    }
    if (/\*{0,2}Current Status\*{0,2}\s*[:：]/.test(text)) {
      text = text.replace(/^.*\*{0,2}Current Status\*{0,2}\s*[:：].*$/m, '- **Current Status**: APPROVED (Stage 5 TDD Ready)');
    }
    fs.writeFileSync(file, text);
    return 0;
  }

  if (cmd === 'gate-results-init') {
    fs.writeFileSync(rest[0], JSON.stringify({ schema_version: 'loopx_flow_gate_results_v0', gates: [] }, null, 2));
    return 0;
  }

  if (cmd === 'gate-results-update') {
    const [file, name, code, status] = rest;
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    d.gates = d.gates.filter((/** @type {any} */ g) => g.name !== name);
    d.gates.push({ name, command: `npm run ${name}`, exit_code: code === 'null' ? null : Number(code), status });
    fs.writeFileSync(file, JSON.stringify(d, null, 2));
    return 0;
  }

  if (cmd === 'gate-results-finalize') {
    const [src, head, treeOid, ...dsts] = rest;
    const d = JSON.parse(fs.readFileSync(src, 'utf8'));
    d.head = head;
    if (treeOid) d.tree_oid = treeOid;
    for (const dst of dsts) {
      if (dst) fs.writeFileSync(dst, JSON.stringify(d, null, 2));
    }
    return 0;
  }

  if (cmd === 'review-max-rounds') {
    try {
      const d = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
      const v = d && d.review && d.review.max_rounds;
      if (Number.isInteger(v) && v >= 1 && v <= 5) process.stdout.write(String(v));
    } catch (_) {}
    return 0;
  }

  if (cmd === 'review-job-resume-check') {
    const p = process.env.REVIEW_JOB_PATH || rest[0] || '';
    const remote = String(process.env.REVIEW_REMOTE_HEAD || rest[1] || '').toLowerCase();
    /** @type {any} */
    let h = null;
    try { h = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) {}
    if (!h) { console.error('句柄不可解析'); return 1; }
    const localHead = String(h.head_oid || '').toLowerCase();
    if (!remote || remote !== localHead) {
      console.error(`HEAD DRIFT: handle=${localHead || '-'} remote=${remote || '-'}`);
      return 1;
    }
    if (h.resumable !== true) { console.error('句柄 resumable=false，不可续跑'); return 1; }
    const dir = h.stage_state_dir || '';
    if (!dir || !fs.existsSync(path.join(dir, 'stage1.state.json'))) {
      console.error('阶段 1 产物未落盘，禁止续跑（不得重跑阶段 1 冒充续跑）');
      return 1;
    }
    process.stdout.write(String(h.resume_from || 'stage2'));
    return 0;
  }

  if (cmd === 'respond-find-comment') {
    const marker = rest[0] || '';
    try {
      const a = JSON.parse(readStdin());
      const m = a.find((/** @type {any} */ c) => c.body && c.body.includes(marker));
      if (m) process.stdout.write(String(m.id));
    } catch (_) {}
    return 0;
  }

  if (cmd === 'pr-conflict-print') {
    const d = JSON.parse(readStdin());
    for (const r of (d.reasons || [])) console.error(`    - 冲突原因 (#${r.pr}): ${r.reason} (${r.detail})`);
    return 0;
  }

  if (cmd === 'feature-meta-json') {
    /** @type {Record<string, any>} */
    const obj = { feature: process.env.FEATURE, goal_id: process.env.GOAL, pr_role: process.env.ROLE };
    if (process.env.CSHA) obj.contract_sha = process.env.CSHA;
    if (process.env.SLICE) obj.slice_id = process.env.SLICE;
    process.stdout.write(JSON.stringify(obj));
    return 0;
  }

  if (cmd === 'presentation-pending-write') {
    const [file, feature, draft, reason] = rest;
    fs.writeFileSync(file, JSON.stringify({
      schema_version: 'loopx_flow_presentation_v0',
      feature,
      presentation: 'pending',
      draft: draft === 'true',
      reason,
      recorded_at: new Date().toISOString(),
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'issue-impact-from-body') {
    let raw = stripFencesAndCode(readStdin());
    const tag = /<!--\s*loopx-impact:\s*(\{[\s\S]*?\})\s*-->/.exec(raw);
    if (tag) {
      try {
        const marker = JSON.parse(tag[1]);
        if (marker && typeof marker.level === 'string') {
          const level = marker.level.toUpperCase();
          process.stdout.write(/^R[012]$/.test(level) ? level : `INVALID:${marker.level}`);
          return 0;
        }
      } catch (_) {}
    }
    const line = /(?:^|\n)[ \t]*(?:[-*][ \t]*)?\**[ \t]*impact[ \t]*\**[ \t]*[:：][ \t]*`?\**[ \t]*([A-Za-z0-9]+)/i.exec(raw);
    if (line) {
      const value = String(line[1] || '').toUpperCase();
      if (/^R[012]$/.test(value)) process.stdout.write(value);
      else if (/^R\d/.test(value)) process.stdout.write(`INVALID:${line[1]}`);
    }
    return 0;
  }

  if (cmd === 'merge-impact-verdict') {
    const [markerText, issueId] = rest;
    const files = new Set(readStdin().split('\n').map((s) => s.trim()).filter(Boolean));
    if (!markerText) { console.log('MISSING'); return 0; }
    let marker;
    try { marker = JSON.parse(markerText); } catch (_) { console.log('INVALID'); return 0; }
    if (marker.__duplicate__) { console.log('DUPLICATE_IMPACT_MARKER'); return 0; }
    if (marker.issue !== undefined && issueId && String(marker.issue) !== String(issueId)) {
      console.log(`ISSUE_MISMATCH ${marker.issue}`);
      return 0;
    }
    const level = String(marker.level || '').toUpperCase();
    if (!/^R[012]$/.test(level)) { console.log('INVALID'); return 0; }
    const contract = String(marker.contract_impact || 'none');
    if (contract !== 'none' && contract !== 'changed') { console.log('INVALID'); return 0; }
    if (level === 'R0' && contract !== 'none') { console.log('INVALID'); return 0; }
    if (level === 'R0') {
      const DOC_EXT = /\.(md|mdx|txt|rst|adoc|png|jpe?g|gif|svg|webp)$/i;
      const isDoc = (/** @type {string} */ f) => {
        if (/^(docs|specs)\//.test(f)) return DOC_EXT.test(f);
        if (/^\.github\/ISSUE_TEMPLATE\//.test(f)) return /\.(md|ya?ml)$/i.test(f);
        if (!/^(README|LICENSE|CHANGELOG|GLOSSARY)(\.[A-Za-z0-9]+)?$/.test(f)) return false;
        return !/\.[A-Za-z0-9]+$/.test(f) || DOC_EXT.test(f);
      };
      const codeFiles = [...files].filter((f) => !isDoc(f));
      console.log(codeFiles.length ? `R0_WITH_CODE ${codeFiles.slice(0, 5).join(',')}` : 'OK R0');
      return 0;
    }
    const regression = Array.isArray(marker.regression) ? marker.regression.map(String) : [];
    const required = regression.length ? regression : (issueId ? [`tests/unit/issues/issue-${issueId}.test.js`] : []);
    if (!required.length) { console.log('REGRESSION_UNKNOWN'); return 0; }
    const isTest = (/** @type {string} */ f) => /(^|\/)tests?\//.test(f) || /\.(test|spec)\.(js|ts|mjs|cjs)$/i.test(f);
    const nonTest = required.filter((/** @type {string} */ f) => !isTest(f));
    if (nonTest.length) { console.log(`REGRESSION_NOT_TEST ${nonTest.join(',')}`); return 0; }
    const missing = required.filter((/** @type {string} */ f) => !files.has(f));
    if (missing.length) { console.log(`REGRESSION_MISSING ${missing.join(',')}`); return 0; }
    if (level === 'R2' && !String(marker.rollback || '').trim()) { console.log('ROLLBACK_MISSING'); return 0; }
    if (contract === 'changed') {
      const declared = Array.isArray(marker.adrs) ? marker.adrs.map(String) : [];
      if (!declared.length) { console.log('ADR_MISSING'); return 0; }
      const inDiff = [...files].filter((f) => /^docs\/adr\/.+\.md$/i.test(f) && !/^docs\/adr\/(README|index)\.md$/i.test(f));
      const all = [...new Set([...declared, ...inDiff])];
      const declaredInDiff = declared.filter((/** @type {string} */ a) => files.has(a));
      console.log(`ADR_CHECK ${all.join(',')}|${inDiff.join(',')}|${(declaredInDiff.length || inDiff.length) ? '0' : '1'}`);
      return 0;
    }
    if (level === 'R2' && !String(marker.contract_rationale || '').trim()) { console.log('CONTRACT_RATIONALE_MISSING'); return 0; }
    console.log(`${regression.length ? 'OK ' : 'WARN_NO_REGRESSION '}${level}`);
    return 0;
  }

  if (cmd === 'adr-accepted-ok') {
    const [login, adr, head] = rest;
    let rows;
    try { rows = JSON.parse(readStdin().replace(/\]\s*\[/g, ',')); } catch (_) { return 1; }
    if (!Array.isArray(rows)) return 1;
    const ok = rows.some((r) => (
      String((r.user || {}).login || '').trim().toLowerCase() === String(login || '').trim().toLowerCase()
      && String(r.body || '').includes(`adr-accepted: ${adr}`)
      && String(r.body || '').includes(`head=${head}`)
    ));
    return ok ? 0 : 1;
  }

  if (cmd === 'build-impact-marker-json') {
    const [issue, level, contract, adrsJson, regressionsJson, prevJson, rationale, rollbackArg] = rest;
    /** @type {Record<string, any>} */
    let prev = {};
    try { prev = JSON.parse(prevJson || '{}') || {}; } catch (_) {}
    const parseList = (/** @type {string} */ raw) => {
      try {
        const out = JSON.parse(raw || '[]');
        return Array.isArray(out) ? out.map(String) : [];
      } catch (_) { return []; }
    };
    const adrs = [...new Set([...parseList(adrsJson), ...(Array.isArray(prev.adrs) ? prev.adrs.map(String) : [])])];
    const explicitRegression = parseList(regressionsJson);
    const regression = explicitRegression.length
      ? explicitRegression
      : (Array.isArray(prev.regression) && prev.regression.length
        ? prev.regression.map(String)
        : [`tests/unit/issues/issue-${issue}.test.js`]);
    const rollback = String(rollbackArg || '').trim() || String(prev.rollback || '').trim() || 'revert the squash commit of this PR';
    const contractRationale = String(rationale || prev.contract_rationale || '');
    process.stdout.write(JSON.stringify({
      level, issue: Number(issue), contract_impact: contract, adrs, regression, rollback, contract_rationale: contractRationale,
    }));
    return 0;
  }

  if (cmd === 'release-adr-accept-lines') {
    let marker;
    try { marker = JSON.parse(rest[0] || ''); } catch (_) { return 0; }
    if (String(marker.contract_impact || 'none') !== 'changed') return 0;
    const files = new Set(readStdin().split('\n').map((s) => s.trim()).filter(Boolean));
    const declared = Array.isArray(marker.adrs) ? marker.adrs.map(String) : [];
    const touched = [...files].filter((f) => /^docs\/adr\/.+\.md$/i.test(f) && !/^docs\/adr\/(README|index)\.md$/i.test(f));
    for (const a of [...new Set([...declared, ...touched])]) {
      if (files.has(a)) console.log(`adr-accepted: ${a}`);
    }
    return 0;
  }

  if (cmd === 'stacked-parent-from-body') {
    const rg = require('./review-governance');
    const m = rg.parseTopicMarker(readStdin());
    if (m && Number.isInteger(m.stack_parent) && m.stack_parent > 0) process.stdout.write(String(m.stack_parent));
    return 0;
  }

  if (cmd === 'capability-status') {
    try {
      const d = JSON.parse(rest[0] !== undefined ? rest[0] : readStdin());
      const e = (d.entries || []).find((/** @type {any} */ x) => x && x.id === (rest[1] || rest[0]));
      process.stdout.write(e ? String(e.status || '') : '');
    } catch (_) {}
    return 0;
  }

  if (cmd === 'close-failures-print') {
    /** @type {Record<string, any>} */
    let d = {};
    try { d = JSON.parse(rest[0] || ''); } catch (_) {}
    const list = Array.isArray(d.failures) ? d.failures : [];
    if (!list.length) { console.error(`    ${rest[0] || ''}`); return 0; }
    for (const f of list) console.error(`    - [Check ${f.check}][${f.code}] ${f.message}`);
    return 0;
  }

  if (cmd === 'gate-contract-check') {
    const [regFile, goalId, altGoalId] = rest;
    try {
      const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
      const g = (reg.goals || []).find((/** @type {any} */ item) => (
        item.id === goalId || item.goal_id === goalId || item.id === altGoalId || item.goal_id === altGoalId
      ));
      if (!g) process.stdout.write('NOT_FOUND:');
      else {
        const rev = (g.control_plane && g.control_plane.progress_review && g.control_plane.progress_review.contract_revision)
          || (g.progress_review && g.progress_review.contract_revision) || '';
        process.stdout.write(`FOUND:${rev}`);
      }
    } catch (_) { process.stdout.write('NOT_FOUND:'); }
    return 0;
  }

  if (cmd === 'write-archive-snapshot') {
    const [projectRoot, feature, goalId, archiveDir, regFile, snapshotAt] = rest;
    if (!fs.existsSync(archiveDir)) return 0;
    let stateFile = '';
    let goalStatus = 'stopped';
    try {
      const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
      const g = (reg.goals || []).find((/** @type {any} */ item) => item && (item.id === goalId || item.goal_id === goalId || item.id === `${feature}-feature`));
      if (g) {
        if (g.state_file) stateFile = g.state_file;
        const activationState = g.activation && typeof g.activation === 'object' ? g.activation.state : '';
        if (activationState) goalStatus = String(activationState);
        else if (g.status) goalStatus = String(g.status);
      }
    } catch (_) {}
    const candidates = [
      stateFile ? (path.isAbsolute(stateFile) ? stateFile : path.join(projectRoot, stateFile)) : '',
      path.join(projectRoot, '.loopx', 'goals', goalId, 'ACTIVE_GOAL_STATE.md'),
      path.join(archiveDir, 'ACTIVE_STATE.md'),
    ].filter(Boolean);
    let sourcePath = '';
    let raw = '';
    for (const p of candidates) {
      if (fs.existsSync(p)) { sourcePath = p; raw = fs.readFileSync(p, 'utf8'); break; }
    }
    for (const stray of ['ACTIVE_STATE.md', 'ACTIVE_STATE.md.lock']) {
      const p = path.join(archiveDir, stray);
      if (fs.existsSync(p)) fs.rmSync(p, { force: true });
    }
    const snapPath = path.join(archiveDir, 'ACTIVE_STATE.snapshot.md');
    let effectiveAt = snapshotAt;
    if (fs.existsSync(snapPath)) {
      try {
        const prevSnap = fs.readFileSync(snapPath, 'utf8');
        const m = prevSnap.match(/^- \*\*generated_at\*\*: `([^`]+)`$/m);
        if (m && m[1] && m[1] !== 'undefined') effectiveAt = m[1];
      } catch (_) {}
    }
    const excerpt = raw ? raw.trim().split('\n').slice(0, 40).join('\n') : '_No runtime state file found at archive time._';
    const body = [
      `# Historical Goal State Snapshot: ${goalId}`,
      '',
      '- **historical_snapshot**: `true`',
      '- **authority**: `none (read-only archive snapshot; do not recover runtime authority from this file)`',
      `- **feature**: \`${feature}\``,
      `- **goal_id**: \`${goalId}\``,
      `- **goal_status**: \`${goalStatus}\``,
      `- **generated_at**: \`${effectiveAt}\``,
      `- **runtime_source**: \`${sourcePath ? path.relative(projectRoot, sourcePath) : 'not_found'}\``,
      '',
      '## State Summary',
      '',
      excerpt,
      '',
    ].join('\n');
    fs.writeFileSync(snapPath, body);
    return 0;
  }

  if (cmd === 'issue-goal-registered') {
    const [gid, regPath, codexHome, projectArg] = rest;
    const files = [
      regPath,
      projectArg ? path.join(projectArg, '.loopx', 'registry.json') : '',
      path.join(os.homedir(), '.loopx', 'registry.global.json'),
      codexHome ? path.join(codexHome, 'loopx', 'registry.global.json') : '',
    ].filter(Boolean);
    for (const file of files) {
      /** @type {Record<string, any>} */
      let data = {};
      try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
      const hit = (data.goals || []).some((/** @type {any} */ goal) => goal && (goal.id === gid || goal.goal_id === gid));
      if (hit) return 0;
    }
    return 1;
  }

  if (cmd === 'issue-feasibility-info') {
    /** @type {Record<string, any>} */
    let d = {};
    try { d = JSON.parse(readStdin()); } catch (_) {}
    const decision = (d && typeof d.decision === 'object' && d.decision) ? d.decision : {};
    if (rest[0] === 'route') process.stdout.write(String(decision.route ?? ''));
    else {
      const codes = Array.isArray(decision.reason_codes) ? decision.reason_codes : [];
      process.stdout.write(codes.map((/** @type {any} */ code) => String(code)).join(', '));
    }
    return 0;
  }

  if (cmd === 'issue-workflow-plan-print') {
    /** @type {Record<string, any>} */
    let payload = {};
    try { payload = JSON.parse(readStdin()); } catch (_) {
      console.log('    [WARN] workflow-plan 输出不是 JSON');
      return 0;
    }
    for (const key of ['branch_plan', 'validation_plan', 'next_safe_action', 'ordered_loopx_todo_writeback_preview']) {
      if (payload[key] !== undefined && payload[key] !== null) console.log(`    ${key}: ${JSON.stringify(payload[key])}`);
    }
    return 0;
  }

  if (cmd === 'issue-branch-print') {
    /** @type {Record<string, any>} */
    let payload = {};
    try { payload = JSON.parse(readStdin()); } catch (_) { return 0; }
    const action = payload.branch_action || payload.action || 'unknown';
    const branch = payload.issue_branch || payload.branch || '';
    console.log(`    branch_action: ${action}${branch ? ` | issue_branch: ${branch}` : ''}`);
    return 0;
  }

  if (cmd === 'status-next-select-pr') {
    try {
      const a = JSON.parse(readStdin());
      if (!Array.isArray(a) || !a.length) return 0;
      const open = a.filter((/** @type {any} */ x) => x && x.state === 'OPEN');
      const pool = open.length ? open : a;
      const p = [...pool].sort((x, y) => ((y.number || 0) - (x.number || 0)))[0];
      if (p) process.stdout.write(`${p.number || ''} ${p.headRefOid || ''} ${p.headRefName || ''}`);
    } catch (_) {}
    return 0;
  }

  if (cmd === 'status-next-filter-prs') {
    const f = rest[0] || '';
    try {
      const a = JSON.parse(readStdin());
      const keep = (Array.isArray(a) ? a : []).filter((/** @type {any} */ x) => (
        x && typeof x.headRefName === 'string'
        && (x.headRefName === `feature/${f}` || x.headRefName.startsWith(`feature/${f}/`))
      ));
      process.stdout.write(JSON.stringify(keep));
    } catch (_) {
      process.stdout.write('[]');
    }
    return 0;
  }

  if (cmd === 'has-valid-evidence') {
    const { hasValidEvidenceContent } = require('./domain/conductor');
    const txt = fs.readFileSync(rest[0] || '', 'utf8');
    return hasValidEvidenceContent(txt) ? 0 : 1;
  }

  process.stderr.write(`lib/cli.js: unknown command: ${cmd || ''}\n`);
  return 2;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main };
