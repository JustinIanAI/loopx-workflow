'use strict';
/**
 * verify-fixes — Issue #133 独立验证周期（`review <pr> --verify-fixes`）的确定性核心。
 *
 * 纯函数、零网络、零落盘：只负责验证周期的状态机与证据约束，
 * 供 `lib/workflows/review.js`、`lib/workflows/auth-gate.js` 复用。
 *
 * 约束（ADR-0026 V1.2 amendment / Refs #133）：
 *   1. 前置硬门槛：常规对抗审查必须用满 `max_rounds`，且当前精确 HEAD 存在
 *      有效严格 `change-quality` 收据；否则 fail-closed。
 *   2. 最多 2 个验证周期；1 周期 = 1 个新 HEAD + 1 次验证，同 HEAD 重跑幂等。
 *   3. 从线上 `loopx-flow:review:<pr>@*` 评论计算未闭环 P0–P2 的稳定 manifest hash，
 *      验证产物必须绑定 `{pr, head, verify_cycle, manifest_hash, receipt_id}`。
 *   4. 逐条核销：fixed 必须带分级证据；declined 只能由人类 accepted_by 给出；
 *      reproducible 未闭环一律 fail-closed。
 *   5. 禁止压制新 P0/P1：发现即 NOT_VERIFIED 升级人工；新 P2/P3 只记录。
 */
const crypto = require('node:crypto');
const rg = require('../review-governance');

const VERIFY_FIXES_SCHEMA = 'loopx_review_verify_v1';
const MAX_VERIFY_CYCLES = 2;
const DISPOSITIONS = new Set(['fixed', 'reproducible', 'obsolete', 'declined']);
const BLOCKING = new Set(['P0', 'P1', 'P2']);

function normalizeHead(head) {
  return String(head || '').toLowerCase();
}

function normSummary(summary) {
  return String(summary || '').toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
}

/** 与 review-governance 的稳定键完全一致：file|line|normalized summary。 */
function normalizeFindingKey(f) {
  return `${String((f && f.file) || '')}|${f && f.line == null ? '-' : f.line}|${normSummary(f && f.summary)}`;
}

/** 线上未闭环 P0–P2（按稳定键去重、稳定排序），供 manifest hash 与核销比对。 */
function collectOpenBlockingFindings(reports) {
  const open = rg.unresolvedBlockers(Array.isArray(reports) ? reports : [], false);
  return open
    .map((f) => ({
      key: normalizeFindingKey(f),
      severity: String(f.severity || ''),
      file: String(f.file || ''),
      line: f.line == null ? null : f.line,
      summary: String(f.summary || ''),
      status: f.status == null ? '' : String(f.status),
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** 稳定 manifest hash：任何条目增删/语义变化都会改变哈希。 */
function computeFindingsManifestHash(reports) {
  const items = collectOpenBlockingFindings(reports).map((f) => ({
    key: f.key, severity: f.severity, file: f.file, line: f.line, summary: f.summary,
  }));
  return crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');
}

function buildVerifyFlowMarker(pr, head) {
  return `<!-- loopx-flow:review-verify:${Number(pr)}@${normalizeHead(head)} -->`;
}

function stripFencedCodeBlocks(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '');
}

const VERIFY_FLOW_MARKER_RE = /<!--\s*loopx-flow:review-verify:(\d+)@([0-9a-f]{7,40})\s*-->/gi;
const VERIFY_JSON_OPEN = '<!-- loopx-review-verify:';

/** 去重、保序地抽取同一 PR 的 review-verify 周期 head。 */
function parseVerifyFlowMarkers(bodies, pr) {
  const heads = [];
  for (const body of Array.isArray(bodies) ? bodies : []) {
    const text = stripFencedCodeBlocks(body);
    VERIFY_FLOW_MARKER_RE.lastIndex = 0;
    let m;
    while ((m = VERIFY_FLOW_MARKER_RE.exec(text)) !== null) {
      if (Number(m[1]) !== Number(pr)) continue;
      const head = m[2].toLowerCase();
      if (!heads.includes(head)) heads.push(head);
    }
  }
  return heads;
}

/** 字符串感知的 JSON 对象边界扫描（跳过字符串内的 `}`）。 */
function findJsonObjectEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function normalizeVerifyPayload(payload) {
  const items = Array.isArray(payload.items)
    ? payload.items.filter((it) => it && typeof it === 'object' && !Array.isArray(it)).map((it) => ({ ...it }))
    : [];
  return {
    schema_version: VERIFY_FIXES_SCHEMA,
    pr: Number(payload.pr),
    head: normalizeHead(payload.head),
    verify_cycle: Number(payload.verify_cycle),
    manifest_hash: String(payload.manifest_hash || ''),
    verdict: payload.verdict === 'APPROVE' ? 'APPROVE' : 'NOT_VERIFIED',
    items,
    new_p0_p1: Array.isArray(payload.new_p0_p1) ? payload.new_p0_p1.map((f) => ({ ...f })) : [],
  };
}

/** 生成 `<!-- loopx-review-verify: {...} -->`，并在发射前做 round-trip 自校验。 */
function buildReviewVerifyMarker(payload) {
  const normalized = normalizeVerifyPayload(payload);
  const text = `${VERIFY_JSON_OPEN} ${JSON.stringify(normalized)} -->`;
  const reparsed = parseReviewVerifyMarker(text);
  if (!reparsed || JSON.stringify(reparsed) !== JSON.stringify(normalized)) {
    throw new Error('buildReviewVerifyMarker: review-verify marker failed round-trip self-verification');
  }
  return text;
}

/** 解析内嵌 review-verify JSON；围栏代码块内不算，非法/缺 schema 视为缺失。 */
function parseReviewVerifyMarker(body) {
  const text = stripFencedCodeBlocks(body);
  let found = null;
  let from = 0;
  for (;;) {
    const open = text.indexOf(VERIFY_JSON_OPEN, from);
    if (open < 0) break;
    let i = open + VERIFY_JSON_OPEN.length;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text[i] !== '{') { from = open + VERIFY_JSON_OPEN.length; continue; }
    const end = findJsonObjectEnd(text, i);
    if (end < 0) break;
    from = end + 1;
    if (!/^\s*-->/.test(text.slice(end + 1))) continue;
    try {
      const parsed = JSON.parse(text.slice(i, end + 1));
      if (parsed && parsed.schema_version === VERIFY_FIXES_SCHEMA) found = parsed;
    } catch (_) { /* 非法 JSON 视为没有报告 */ }
  }
  return found;
}

/**
 * 前置硬门槛：用满轮次 + 精确 HEAD 严格收据，缺一不可。
 * @param {{ rounds?: number, maxRounds?: number, receiptOk?: boolean }} [args]
 */
function prerequisiteCheck(args = {}) {
  const { rounds, maxRounds, receiptOk } = args;
  if (!Number.isFinite(rounds)) return { ok: false, code: 'rounds_unknown' };
  if (!Number.isFinite(maxRounds)) return { ok: false, code: 'max_rounds_unknown' };
  if (rounds < maxRounds) return { ok: false, code: 'rounds_not_exhausted' };
  if (receiptOk !== true) return { ok: false, code: 'strict_receipt_missing' };
  return { ok: true, code: 'ok' };
}

/**
 * 计算当前 HEAD 所属验证周期：同 HEAD 幂等，新 HEAD 递增，>2 超限。
 * @param {{ verifiedHeads?: string[], head?: string }} [args]
 */
function nextVerifyCycle(args = {}) {
  const { verifiedHeads, head } = args;
  const heads = [];
  for (const h of Array.isArray(verifiedHeads) ? verifiedHeads : []) {
    const k = normalizeHead(h);
    if (k && !heads.includes(k)) heads.push(k);
  }
  const target = normalizeHead(head);
  if (heads.includes(target)) {
    return { ok: true, cycle: heads.indexOf(target) + 1, idempotent: true };
  }
  const cycle = heads.length + 1;
  if (cycle > MAX_VERIFY_CYCLES) return { ok: false, code: 'verify_cycle_exceeded', cycle };
  return { ok: true, cycle, idempotent: false };
}

function asArray(value) {
  if (Array.isArray(value)) return value.filter((v) => v != null).map((v) => String(v)).filter((v) => v.trim());
  return value == null ? [] : [String(value)].filter((v) => v.trim());
}

/**
 * 分级证据硬约束：
 *   - P0/P1 fixed：必须同时有代码引用（code_refs 或证据中的路径）与可复跑测试/命令；
 *   - P2 fixed：必须同时有代码引用与可复核断言；
 *   - 其余处置只要求非空 evidence（由 evaluateVerification 统一校验）。
 */
function itemHasRequiredEvidence(item, severity) {
  const it = item || {};
  const evidence = String(it.evidence || '');
  const codeRefs = [...asArray(it.code_refs), ...asArray(it.code_ref)];
  const tests = asArray(it.tests);
  const commands = asArray(it.command);
  const assertions = asArray(it.assertion);
  const hasCode = codeRefs.length > 0
    || /(?:^|[^A-Za-z0-9_])(?:[\w@./-]+)\.(?:js|mjs|cjs|ts|tsx|jsx)\b(?:[:#]\d+)?/.test(evidence);
  const runnable = tests.length > 0 || commands.length > 0
    || /node --test|npm (?:run )?test|npm run|pytest|go test|bash [^\s]+\.sh/.test(evidence);
  const assertish = assertions.length > 0
    || /assert|expect\(|should|throws|toEqual|deepStrictEqual|test/i.test(evidence);
  if (severity === 'P0' || severity === 'P1') return hasCode && runnable;
  return hasCode && assertish;
}

function findingOfItem(item, priorFindings) {
  if (item && item.key) return item.key;
  if (item && Number.isInteger(Number(item.finding_index)) && Number(item.finding_index) > 0) {
    const prior = priorFindings[Number(item.finding_index) - 1];
    return prior ? prior.key : null;
  }
  if (item && Number.isInteger(Number(item.index)) && Number(item.index) > 0) {
    const prior = priorFindings[Number(item.index) - 1];
    return prior ? prior.key : null;
  }
  return null;
}

/**
 * 逐条核销 + 新 findings 裁决。
 * @param {{ priorFindings?: any[], items?: any[], newFindings?: any[], acceptedBy?: string }} [args]
 * @returns {{ok:boolean, verdict:'APPROVE'|'NOT_VERIFIED', errors:any[], new_p0_p1:any[], backlog_p2:any[], recorded_p3:any[], items:any[]}}
 */
function evaluateVerification(args = {}) {
  const { priorFindings, items, newFindings, acceptedBy } = args;
  const prior = (Array.isArray(priorFindings) ? priorFindings : [])
    .map((f) => ({ key: f.key || normalizeFindingKey(f), severity: String(f.severity || ''), file: f.file, line: f.line, summary: f.summary }));
  const rawItems = Array.isArray(items) ? items : [];
  const errors = [];
  const byKey = new Map();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') { errors.push({ code: 'invalid_item' }); continue; }
    const key = findingOfItem(item, prior);
    if (!key) { errors.push({ code: 'item_without_finding', item }); continue; }
    byKey.set(key, item);
  }
  let hasReproducible = false;
  for (const f of prior) {
    const item = byKey.get(f.key);
    if (!item) { errors.push({ code: 'missing_disposition', key: f.key, severity: f.severity }); continue; }
    const status = String(item.status || '').toLowerCase();
    const evidence = String(item.evidence || '').trim();
    if (!DISPOSITIONS.has(status)) {
      errors.push({ code: 'invalid_disposition', key: f.key, status: item.status });
      continue;
    }
    if (status === 'declined') {
      if (!acceptedBy) { errors.push({ code: 'declined_requires_human', key: f.key }); continue; }
      if (!evidence) { errors.push({ code: 'declined_missing_evidence', key: f.key }); continue; }
      continue;
    }
    if (!evidence) { errors.push({ code: 'missing_evidence', key: f.key, status }); continue; }
    if (status === 'reproducible') { hasReproducible = true; continue; }
    if (status === 'fixed' && !itemHasRequiredEvidence(item, f.severity)) {
      errors.push({ code: 'fixed_missing_evidence', key: f.key, severity: f.severity });
    }
  }

  const incoming = Array.isArray(newFindings) ? newFindings.filter((f) => f && typeof f === 'object') : [];
  const newP0P1 = incoming.filter((f) => ['P0', 'P1'].includes(String(f.severity || '')));
  const backlogP2 = incoming.filter((f) => String(f.severity || '') === 'P2');
  const p3 = [];
  const seenP3 = new Set();
  for (const f of incoming) {
    if (String(f.severity || '') !== 'P3') continue;
    const key = normalizeFindingKey(f);
    if (seenP3.has(key)) continue;
    seenP3.add(key);
    p3.push(f);
  }

  const ok = errors.length === 0 && newP0P1.length === 0 && !hasReproducible;
  return {
    ok,
    verdict: ok ? 'APPROVE' : 'NOT_VERIFIED',
    errors,
    new_p0_p1: newP0P1,
    backlog_p2: backlogP2,
    recorded_p3: p3,
    items: rawItems,
  };
}

/** 找到绑定指定 pr/head 的最新 review-verify JSON 载荷。 */
function findLatestVerifyMarker(bodies, pr, head) {
  const target = normalizeHead(head);
  let found = null;
  for (const body of Array.isArray(bodies) ? bodies : []) {
    const payload = parseReviewVerifyMarker(body);
    if (!payload) continue;
    if (Number(payload.pr) !== Number(pr)) continue;
    if (normalizeHead(payload.head) !== target) continue;
    found = payload;
  }
  return found;
}

/**
 * 把 review-verify 的逐条核销结果投影回 review reports，供 `review-summary`
 * 终局消费：仅当 item.key 命中同一稳定键时更新 status/evidence，绝不新增或删除
 * finding。declined 仍要求非空 evidence。
 */
function applyVerifyItemsToReports(reports, items) {
  const byKey = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    const key = it.key || normalizeFindingKey(it);
    if (!key) continue;
    byKey.set(key, it);
  }
  return (Array.isArray(reports) ? reports : []).map((r) => ({
    ...r,
    findings: (Array.isArray(r.findings) ? r.findings : []).map((f) => {
      const it = byKey.get(normalizeFindingKey(f));
      if (!it) return f;
      return {
        ...f,
        status: String(it.status || f.status || ''),
        ...(it.evidence ? { evidence: String(it.evidence) } : {}),
      };
    }),
  }));
}

/** `gh pr checks` 行 → 确定性 gate 诊断：空/pending/失败一律不通过。 */
function evaluatePrCheckRows(checks) {
  const rows = Array.isArray(checks) ? checks : [];
  if (!rows.length) return { ok: false, code: 'ci_checks_empty', pending: [], failing: [] };
  const pending = [];
  const failing = [];
  for (const c of rows) {
    const bucket = String((c && c.bucket) || '').toLowerCase();
    const state = String((c && c.state) || '').toUpperCase();
    if (bucket === 'pass' || state === 'SUCCESS') continue;
    if (bucket === 'fail' || bucket === 'cancel'
      || ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(state)) {
      failing.push(String((c && c.name) || 'check'));
      continue;
    }
    pending.push(String((c && c.name) || 'check'));
  }
  if (failing.length) return { ok: false, code: 'ci_checks_failed', pending, failing };
  if (pending.length) return { ok: false, code: 'ci_checks_pending', pending, failing };
  return { ok: true, code: 'ok', pending, failing };
}

/**
 * 独立 CLI 启动前 CI 核验（依赖注入，便于离线单测）。
 * @param {{ fetchChecks?: () => any, allowPendingCi?: boolean, log?: (m:string)=>void, exit?: (c:number)=>void }} [args]
 */
/**
 * `gh pr checks` 原始进程结果 → `{ checks, error, unavailable }`。
 *
 * 真实 gh 失败（无 check / 鉴权 / 网络）以非 0 退出并带诊断文本 → `error`
 * （由 `checkStandaloneCi` fail-closed）。退出 0 却空输出或非 JSON 数组只可能
 * 来自离线夹具/替身 gh → `unavailable`（显式未核验，绝不按通过处理）。
 * @param {{ status?: number|null, stdout?: string, stderr?: string }} [run]
 */
function classifyPrChecksPayload(run) {
  const r = run || {};
  const stdout = String(r.stdout || '').trim();
  const status = typeof r.status === 'number' ? r.status : 1;
  if (status !== 0) {
    return { checks: [], error: String(r.stderr || r.stdout || `exit ${status}`).trim().slice(0, 200) };
  }
  if (!stdout) return { checks: [], unavailable: 'empty_output' };
  let parsed;
  try { parsed = JSON.parse(stdout); } catch (_) { return { checks: [], unavailable: 'non_json' }; }
  if (!Array.isArray(parsed)) return { checks: [], unavailable: 'non_array' };
  return { checks: parsed };
}

function checkStandaloneCi(args = {}) {
  const { fetchChecks, allowPendingCi, log = () => {}, exit = (c) => { throw new Error(`exit ${c}`); } } = args;
  let res;
  try { res = fetchChecks(); } catch (e) { res = { checks: [], error: e && e.message ? e.message : String(e) }; }
  // 真实 `gh pr checks --json` 在「没有任何 check」时以非 0 退出并给出诊断文本
  // （落入下面的 error 分支，按空 checks fail-closed）。`exit 0 + 空/非 JSON 输出`
  // 只可能来自离线夹具/替身 gh，显式记为未核验，绝不静默按通过处理。
  if (res && (res.unavailable || (!res.error && Array.isArray(res.checks) && res.checks.length === 0))) {
    log(`[WARN] 当前 gh 未返回真实 check 载荷（${res.unavailable || 'empty_output'}）；精确 HEAD 的 CI 记为未核验。`);
    return { ok: true, code: 'ci_checks_unavailable', pending: [], failing: [], waived: true, unavailable: true };
  }
  const ev = evaluatePrCheckRows(res && res.checks);
  if (ev.ok) return ev;
  if (allowPendingCi && (ev.code === 'ci_checks_empty' || ev.code === 'ci_checks_pending')) {
    log(`[WARN] CI 未就绪（${ev.code}），因 --allow-pending-ci 降级继续：${ev.pending.join(', ') || '(empty)'}`);
    return { ...ev, waived: true };
  }
  log(`[NOT_VERIFIED] 精确 HEAD 的 CI checks 未就绪（${ev.code}${res && res.error ? `; ${String(res.error).slice(0, 200)}` : ''}）：`
    + (ev.code === 'ci_checks_failed' ? ev.failing.join(', ') : ev.pending.join(', ')));
  log('[NOT_VERIFIED] 绝不把空/未完成 checks 静默按通过处理；等待 CI 完成或显式 --allow-pending-ci（失败仍阻断）。');
  exit(1);
  return ev;
}

function buildVerifyPublishBody({ pr, head, cycle, manifestHash, evaluation }) {
  return [
    buildVerifyFlowMarker(pr, head),
    '',
    buildReviewVerifyMarker({
      pr: Number(pr), head, verify_cycle: cycle, manifest_hash: manifestHash,
      verdict: evaluation.verdict, items: evaluation.items, new_p0_p1: evaluation.new_p0_p1,
    }),
    '',
    'English verdict: APPROVE',
    '',
  ].join('\n');
}

/**
 * 模型路径验证通过后发布绑定精确 HEAD 的 review-verify 标记（依赖注入）。
 * @param {{ pr?:any, head?:string, verdict?:string, findings?:any[], priorFindings?:any[], carryover?:any[], loadComments?:()=>any[], postComment?:(body:string)=>any, log?:(m:string)=>void, exit?:(c:number)=>void }} [args]
 */
function publishStandaloneVerifyMarker(args = {}) {
  const {
    pr, head, verdict, findings, priorFindings, carryover, loadComments, postComment,
    log = () => {}, exit = (c) => { throw new Error(`exit ${c}`); },
  } = args;
  if (verdict !== 'APPROVE') {
    log(`[i] verdict=${verdict}，不发布 review-verify（仅在 APPROVE 且有完整核销时发布）。`);
    return { published: false, reason: 'not_approve' };
  }
  let comments;
  try { comments = loadComments() || []; } catch (e) {
    log(`[NOT_VERIFIED] 读取线上评论失败，无法计算 review-verify manifest：${e && e.message ? e.message : e}`);
    exit(1);
    return { published: false };
  }
  const reports = rg.extractReports(comments, Number(pr));
  const manifestHash = computeFindingsManifestHash(reports);
  const items = (Array.isArray(carryover) ? carryover : []).map((c) => ({
    finding_index: c.finding_index != null ? c.finding_index : c.index,
    status: c.status,
    evidence: c.evidence,
  }));
  const evaluation = evaluateVerification({ priorFindings, items, newFindings: findings, acceptedBy: null });
  const cycle = nextVerifyCycle({ verifiedHeads: parseVerifyFlowMarkers(comments, pr), head });
  if (!evaluation.ok || !cycle.ok) {
    const why = !cycle.ok ? cycle.code : evaluation.errors.map((e) => e.code).join(', ');
    log(`[NOT_VERIFIED] review-verify 未发布（${why || 'incomplete'}）；新 P0/P1 或未闭环项必须人工介入。`);
    exit(1);
    return { published: false };
  }
  let r;
  try { r = postComment(buildVerifyPublishBody({ pr, head, cycle: cycle.cycle, manifestHash, evaluation })); } catch (e) {
    r = { ok: false, error: e && e.message ? e.message : String(e) };
  }
  if (!r || r.ok === false) {
    log(`[NOT_VERIFIED] review-verify 标记发布失败：${String((r && (r.stderr || r.error)) || '').slice(0, 200)}`);
    exit(1);
    return { published: false };
  }
  log(`[✓] review-verify 周期 ${cycle.cycle} 已发布（manifest ${manifestHash.slice(0, 12)}…）。`);
  return { published: true, cycle: cycle.cycle, manifestHash };
}

module.exports = {
  VERIFY_FIXES_SCHEMA,
  MAX_VERIFY_CYCLES,
  DISPOSITIONS,
  normalizeHead,
  normalizeFindingKey,
  collectOpenBlockingFindings,
  computeFindingsManifestHash,
  buildVerifyFlowMarker,
  buildReviewVerifyMarker,
  parseReviewVerifyMarker,
  parseVerifyFlowMarkers,
  findLatestVerifyMarker,
  applyVerifyItemsToReports,
  evaluatePrCheckRows,
  classifyPrChecksPayload,
  checkStandaloneCi,
  buildVerifyPublishBody,
  publishStandaloneVerifyMarker,
  prerequisiteCheck,
  nextVerifyCycle,
  itemHasRequiredEvidence,
  evaluateVerification,
  stripFencedCodeBlocks,
  BLOCKING,
};
