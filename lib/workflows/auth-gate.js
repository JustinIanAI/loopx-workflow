// @ts-check
'use strict';

/**
 * Gate 2 authorization, review verdict and approval authenticity authority (ADR-0010 / ADR-0020).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { FlowFailure, isolatedGateEnv } = require('./runtime');
const { jsonPathGet } = require('../infra/json');
const {
  normalizeLogin,
  matchGateCommentAuthor,
  isModeAReviewOk,
  findModeAApproverLogin,
  parseGateCommentFields,
  stripFencedCodeBlocks,
} = require('../domain/decisions');
const rg = require('../review-governance');
const verifyFixes = require('../review/verify-fixes');
const statusChecks = require('../domain/status-checks');
const gate1 = require('./gate1-contract');
const impactMarkers = require('./pr-impact-markers');

const {
  readAuthConfig,
  authEpoch,
  gate2RebindMode,
  authMode,
  authAcceptedBy,
  authRisk,
  gateCommentAuthorFromComments,
  contractShaFor,
} = gate1;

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

module.exports = {
  ...gate1,
  releaseAuthorizationCandidates,
  verifyGate2Rebind,
  exactContentFingerprint,
  verbatimPatchId,
  gate2AuthorizationNeed,
  gate2AuthorizedContractSha,
  resolveGate2Authorization,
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
  ...impactMarkers,
};
