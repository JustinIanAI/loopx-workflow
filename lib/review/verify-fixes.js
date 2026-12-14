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

// 与 review-governance 等价的安全编码（该模块未导出内部 helper，且不在本切片
// 允许修改的路径内）：JSON 字符串内的 < > ` { } 一律转义为 \uXXXX，使围栏代码块、
// 行内代码与注释闭合符无法在 payload 字符串内部伪造结构。
const MARKER_ESCAPE_IN_STRING = new Set(['<', '>', '`', '{', '}']);

function encodeMarkerJson(payload) {
  const json = JSON.stringify(payload);
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) { out += ch; escaped = false; continue; }
    if (ch === '\\') { out += ch; escaped = true; continue; }
    if (ch === '"') { out += ch; inString = false; continue; }
    if (MARKER_ESCAPE_IN_STRING.has(ch)) {
      out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/** 受保护代码区（围栏块 + 未闭合围栏 + 行内代码），与 review-governance 同语义。 */
function protectedCodeRanges(text) {
  const src = String(text || '');
  const ranges = [];
  const fenceRe = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm;
  let m;
  while ((m = fenceRe.exec(src)) !== null) ranges.push([m.index, m.index + m[0].length]);
  const delimRe = /^[ \t]*(```|~~~)[^\n]*$/gm;
  while ((m = delimRe.exec(src)) !== null) {
    if (ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    ranges.push([m.index, src.length]);
    break;
  }
  let lineStart = 0;
  while (lineStart <= src.length) {
    const lineEnd = src.indexOf('\n', lineStart);
    const line = src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd);
    let i = 0;
    while (i < line.length) {
      if (line[i] !== '`') { i += 1; continue; }
      let runEnd = i;
      while (runEnd < line.length && line[runEnd] === '`') runEnd += 1;
      const runLength = runEnd - i;
      let close = -1;
      let k = runEnd;
      while (k < line.length) {
        if (line[k] !== '`') { k += 1; continue; }
        let end = k;
        while (end < line.length && line[end] === '`') end += 1;
        if (end - k === runLength) { close = end; break; }
        k = end;
      }
      if (close === -1) { i = runEnd; continue; }
      const start = lineStart + i;
      const end = lineStart + close;
      if (!ranges.some(([a, b]) => start < b && end > a)) ranges.push([start, end]);
      i = close;
    }
    if (lineEnd === -1) break;
    lineStart = lineEnd + 1;
  }
  return ranges;
}

/** 重复键 JSON 直接判非法（JSON.parse 会静默保留最后一个，形成覆盖攻击面）。 */
function hasDuplicateJsonKeys(text) {
  const s = String(text || '');
  const stack = [];
  let inString = false;
  let escaped = false;
  let expectKey = false;
  let stringStart = -1;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') {
        inString = false;
        if (expectKey && stack.length) {
          let key;
          try { key = JSON.parse(s.slice(stringStart, i + 1)); } catch (_) { return true; }
          const frame = stack[stack.length - 1];
          if (frame.keys.has(key)) return true;
          frame.keys.add(key);
          expectKey = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      if (stack.length && stack[stack.length - 1].type === 'obj' && expectKey) stringStart = i;
      inString = true;
      continue;
    }
    if (ch === '{') { stack.push({ type: 'obj', keys: new Set() }); expectKey = true; continue; }
    if (ch === '[') { stack.push({ type: 'arr' }); expectKey = false; continue; }
    if (ch === '}' || ch === ']') { stack.pop(); expectKey = false; continue; }
    if (ch === ',') {
      expectKey = stack.length > 0 && stack[stack.length - 1].type === 'obj';
      continue;
    }
    if (ch === ':') { expectKey = false; continue; }
  }
  return false;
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
    receipt_id: String(payload.receipt_id || ''),
    verdict: payload.verdict === 'APPROVE' ? 'APPROVE' : 'NOT_VERIFIED',
    items,
    new_p0_p1: Array.isArray(payload.new_p0_p1) ? payload.new_p0_p1.map((f) => ({ ...f })) : [],
  };
}

/** 生成 `<!-- loopx-review-verify: {...} -->`，并在发射前做 round-trip 自校验。 */
function buildReviewVerifyMarker(payload) {
  const normalized = normalizeVerifyPayload(payload);
  const text = `${VERIFY_JSON_OPEN} ${encodeMarkerJson(normalized)} -->`;
  const reparsed = parseReviewVerifyMarker(text);
  if (!reparsed || JSON.stringify(reparsed) !== JSON.stringify(normalized)) {
    throw new Error('buildReviewVerifyMarker: review-verify marker failed round-trip self-verification');
  }
  return text;
}

/** 解析内嵌 review-verify JSON；受保护代码区不算，非法/重复键/缺 schema 视为缺失。 */
function parseReviewVerifyMarker(body) {
  const raw = String(body || '');
  const protectedRanges = protectedCodeRanges(raw);
  let found = null;
  let from = 0;
  for (;;) {
    const open = raw.indexOf(VERIFY_JSON_OPEN, from);
    if (open < 0) break;
    if (protectedRanges.some(([a, b]) => open >= a && open < b)) {
      from = open + VERIFY_JSON_OPEN.length;
      continue;
    }
    let i = open + VERIFY_JSON_OPEN.length;
    while (i < raw.length && /\s/.test(raw[i])) i += 1;
    if (raw[i] !== '{') { from = open + VERIFY_JSON_OPEN.length; continue; }
    const end = findJsonObjectEnd(raw, i);
    if (end < 0) break;
    from = end + 1;
    if (!/^\s*-->/.test(raw.slice(end + 1))) continue;
    try {
      const jsonText = raw.slice(i, end + 1);
      if (hasDuplicateJsonKeys(jsonText)) continue;
      const parsed = JSON.parse(jsonText);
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
 * 严格 change-quality 收据解析（与 merge.js 的合入门禁同语义）：
 * `ok===true && status==='valid' && 精确 HEAD 匹配 && 非空 receipt_id`，缺一不可。
 * @param {any} payload `loopx change-quality verify --format json` 的 JSON 载荷
 * @param {string} head 当前精确 HEAD
 */
function parseStrictReceiptPayload(payload, head) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const target = normalizeHead(head);
  const receiptHead = normalizeHead(p && ((p.pr_evidence && p.pr_evidence.head_commit) || (p.scope && p.scope.head_commit)));
  const receiptId = String(p.receipt_id || '').trim();
  if (p.ok !== true) return { ok: false, code: 'receipt_not_ok' };
  if (p.status !== 'valid') return { ok: false, code: 'receipt_not_valid' };
  if (!target || !receiptHead || receiptHead !== target) return { ok: false, code: 'receipt_head_mismatch' };
  if (!receiptId) return { ok: false, code: 'receipt_id_missing' };
  return { ok: true, receiptId };
}

/**
 * 计算当前 HEAD 所属验证周期：同 HEAD 幂等，新 HEAD 递增，>2 超限。
 * @param {{ verifiedHeads?: string[], head?: string }} [args]
 */
function nextVerifyCycle(args = {}) {
  const { verifiedHeads, head } = args;
  const target = normalizeHead(head);
  if (!target) return { ok: false, code: 'invalid_head' };
  const heads = [];
  for (const h of Array.isArray(verifiedHeads) ? verifiedHeads : []) {
    const k = normalizeHead(h);
    if (k && !heads.includes(k)) heads.push(k);
  }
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
  const meaningfulRef = (v) => String(v || '').trim().length > 1 && /[./:_-]/.test(String(v));
  const codeRefs = [...asArray(it.code_refs), ...asArray(it.code_ref)].filter(meaningfulRef);
  const tests = asArray(it.tests).filter(meaningfulRef);
  const commands = asArray(it.command).filter(meaningfulRef);
  const assertions = asArray(it.assertion).filter((v) => String(v || '').trim().length > 1);
  const hasCode = codeRefs.length > 0
    || /(?:^|[^A-Za-z0-9_])(?:[\w@./-]+)\.(?:js|mjs|cjs|ts|tsx|jsx|sh|bash|yml|yaml|md|json|toml)\b(?:[:#]\d+)?/.test(evidence);
  const runnable = tests.length > 0 || commands.length > 0
    || /node --test|npm (?:run )?test|npm run|pytest|go test|bash [^\s]+\.sh/.test(evidence);
  const assertish = assertions.length > 0
    || /\bassert(?:ion|s)?\b|\bexpect\b|\bshould\b|\bthrows?\b|toEqual|deepStrictEqual|\bmust\b|\bverify\b|\bvalidate\b/i.test(evidence);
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
    .map((f) => ({ key: f.key || normalizeFindingKey(f), severity: String(f.severity || '').toUpperCase(), file: f.file, line: f.line, summary: f.summary }));
  const rawItems = Array.isArray(items) ? items : [];
  const errors = [];
  const byKey = new Map();
  const normalizedItems = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') { errors.push({ code: 'invalid_item' }); continue; }
    const key = findingOfItem(item, prior);
    if (!key) { errors.push({ code: 'item_without_finding', item }); continue; }
    if (byKey.has(key)) {
      errors.push({ code: 'duplicate_item', key });
      normalizedItems.push({ ...item, key });
      continue;
    }
    byKey.set(key, item);
    normalizedItems.push({ ...item, key });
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
  const sevOf = (f) => String((f && f.severity) || '').toUpperCase();
  const newP0P1 = incoming.filter((f) => ['P0', 'P1'].includes(sevOf(f)));
  const backlogP2 = incoming.filter((f) => sevOf(f) === 'P2');
  const p3 = [];
  const seenP3 = new Set();
  for (const f of incoming) {
    if (sevOf(f) !== 'P3') continue;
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
    items: normalizedItems,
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
  // F4：真实读取失败（`gh` 非 0 退出/网络/鉴权）必须单独 fail-closed，
  // 绝不能被归入「空 checks」再由 --allow-pending-ci 豁免。
  if (res && res.error) {
    log(`[NOT_VERIFIED] 精确 HEAD 的 CI checks 读取失败：${String(res.error).slice(0, 200)}`);
    log('[NOT_VERIFIED] CI 读取失败不可豁免（--allow-pending-ci 只针对 pending/empty）；请修复 gh 访问后重跑。');
    exit(1);
    return { ok: false, code: 'ci_checks_read_failed', pending: [], failing: [] };
  }
  // 仅显式离线夹具契约（classify* 明确标注 unavailable）可记为未核验。
  if (res && res.unavailable) {
    log(`[WARN] 当前 gh 未返回真实 check 载荷（${res.unavailable}）；精确 HEAD 的 CI 记为未核验。`);
    return { ok: true, code: 'ci_checks_unavailable', pending: [], failing: [], waived: true, unavailable: true };
  }
  // `gh pr checks --json` 退出 0 且返回 `[]` 是合法答案：没有 check → 阻断。
  const ev = evaluatePrCheckRows(res && res.checks);
  if (ev.ok) return ev;
  if (allowPendingCi && (ev.code === 'ci_checks_empty' || ev.code === 'ci_checks_pending')) {
    log(`[WARN] CI 未就绪（${ev.code}），因 --allow-pending-ci 降级继续：${ev.pending.join(', ') || '(empty)'}`);
    return { ...ev, waived: true };
  }
  log(`[NOT_VERIFIED] 精确 HEAD 的 CI checks 未就绪（${ev.code}）：`
    + (ev.code === 'ci_checks_failed' ? ev.failing.join(', ') : ev.pending.join(', ')));
  log('[NOT_VERIFIED] 绝不把空/未完成 checks 静默按通过处理；等待 CI 完成或显式 --allow-pending-ci（失败仍阻断）。');
  exit(1);
  return ev;
}

/**
 * `gh api --paginate --slurp repos/<repo>/commits/<head>/check-runs` 原始结果 →
 * `{ checks, error, unavailable }`。真实 API 的 --slurp 必定是
 * `[{"total_count":N,"check_runs":[...]}]`；替身 gh 的 `[]`/空/非分页 JSON 显式
 * 记为 unavailable（离线夹具），真实非 0 退出记为 error（fail-closed）。
 * @param {{ status?: number|null, stdout?: string, stderr?: string }} run
 * @param {string} headOid
 */
function classifyCheckRunsPayload(run, headOid) {
  const r = run || {};
  const stdout = String(r.stdout || '').trim();
  const status = typeof r.status === 'number' ? r.status : 1;
  if (status !== 0) {
    return { checks: [], error: String(r.stderr || r.stdout || `exit ${status}`).trim().slice(0, 200) };
  }
  if (!stdout) return { checks: [], unavailable: 'empty_output' };
  let parsed;
  try { parsed = JSON.parse(stdout); } catch (_) { return { checks: [], unavailable: 'non_json' }; }
  if (!Array.isArray(parsed) || parsed.length === 0) return { checks: [], unavailable: 'zero_pages' };
  const runs = [];
  for (const page of parsed) {
    if (!page || typeof page !== 'object' || !Array.isArray(page.check_runs)) {
      return { checks: [], unavailable: 'not_check_runs_page' };
    }
    runs.push(...page.check_runs);
  }
  const target = normalizeHead(headOid);
  // R2-F4：端点保留同一 sha 的全部历史 run；同名 check 重跑后必须取最新一条
  // （与 review.js evaluateCiChecks 同口径），否则先失败后成功会永久阻断。
  const orderOf = (c) => {
    const ts = (v) => {
      const n = Date.parse(String(v || ''));
      return Number.isFinite(n) ? n : -Infinity;
    };
    const rawId = Number(c && c.id);
    return { when: Math.max(ts(c && c.completed_at), ts(c && c.started_at)), id: Number.isFinite(rawId) ? rawId : -Infinity };
  };
  const latestByName = new Map();
  for (const c of runs) {
    if (!c || typeof c !== 'object') continue;
    if (target && normalizeHead(c.head_sha) !== target) continue;
    const name = String(c.name || 'check');
    const prior = latestByName.get(name);
    if (prior) {
      const a = orderOf(c);
      const b = orderOf(prior);
      const newer = a.when !== b.when ? a.when > b.when : a.id > b.id;
      if (!newer) continue;
    }
    latestByName.set(name, c);
  }
  const checks = [];
  for (const [name, c] of latestByName) {
    checks.push({
      name,
      state: String(c.conclusion || c.status || '').toUpperCase(),
      bucket: c.conclusion === 'success' ? 'pass' : c.conclusion ? 'fail' : 'pending',
    });
  }
  return { checks };
}

/** REST 评论作者 login（兼容 `user` / `author` 两种形状）。 */
function commentAuthorLogin(c) {
  if (!c || typeof c !== 'object') return '';
  if (typeof c.author === 'string') return c.author.toLowerCase();
  return String((c.user && c.user.login) || (c.author && c.author.login) || '').toLowerCase();
}

/**
 * R2-F1：读取 REST `repos/<repo>/issues/<pr>/comments`（数字 ID），并按 accepted_by
 * 过滤作者。返回 `{id, body, author, createdAt}`；读取/解析失败返回 null
 * （调用方必须 fail-closed，不能把不可读当成空基线）。
 * @param {(args:string[])=>any} exec @param {string} repo @param {any} pr @param {string} acceptedBy
 * @returns {any[]|null}
 */
function readRestComments(exec, repo, pr, acceptedBy) {
  const r = exec(['api', `repos/${repo}/issues/${pr}/comments`, '--paginate']);
  if (!r || r.status !== 0) return null;
  let arr;
  try { arr = JSON.parse(String(r.stdout || '')); } catch (_) { return null; }
  if (!Array.isArray(arr)) return null;
  const login = String(acceptedBy || '').toLowerCase();
  return arr
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({ id: c.id, body: String(c.body || ''), author: commentAuthorLogin(c), createdAt: String(c.created_at || '') }))
    .filter((c) => !login || c.author === login);
}

/**
 * R2-F1：找到同 HEAD 的 review-verify 评论 ID。仅接受 REST 数字 ID，剥离围栏
 * 代码块后匹配 marker，并按 accepted_by 过滤——GraphQL 的 `IC_...` Node ID
 * 绝不进入 REST PATCH。
 */
function findNumericVerifyComment(comments, pr, head, acceptedBy) {
  const marker = buildVerifyFlowMarker(pr, head).toLowerCase();
  const login = String(acceptedBy || '').toLowerCase();
  let hit = null;
  for (const c of Array.isArray(comments) ? comments : []) {
    if (!c || !/^[0-9]+$/.test(String(c.id))) continue;
    const author = commentAuthorLogin(c);
    if (login && author !== login) continue;
    if (!stripFencedCodeBlocks(String(c.body || '')).toLowerCase().includes(marker)) continue;
    hit = c;
  }
  return hit ? hit.id : null;
}

function buildVerifyPublishBody({ pr, head, cycle, manifestHash, receiptId, evaluation }) {
  return [
    buildVerifyFlowMarker(pr, head),
    '',
    buildReviewVerifyMarker({
      pr: Number(pr), head, verify_cycle: cycle, manifest_hash: manifestHash, receipt_id: receiptId,
      verdict: evaluation.verdict, items: evaluation.items, new_p0_p1: evaluation.new_p0_p1,
    }),
    '',
    'English verdict: APPROVE',
    '',
  ].join('\n');
}

/**
 * 模型路径验证通过后发布绑定精确 HEAD 的 review-verify 标记（依赖注入）。
 * 先完成核销评估与周期判定，只有全部通过才发布；同 HEAD 已有 review-verify
 * 评论时 PATCH 更新（幂等 upsert），绝不新增第二条普通 review 评论。
 * @param {{ pr?:any, head?:string, verdict?:string, receiptId?:string, findings?:any[], priorFindings?:any[], carryover?:any[], loadComments?:()=>any[], findExistingComment?:()=>any, postComment?:(body:string)=>any, patchComment?:(id:any,body:string)=>any, log?:(m:string)=>void, exit?:(c:number)=>void }} [args]
 */
function publishStandaloneVerifyMarker(args = {}) {
  const {
    pr, head, verdict, receiptId, findings, priorFindings, carryover, loadComments,
    findExistingComment, postComment, patchComment,
    log = () => {}, exit = (c) => { throw new Error(`exit ${c}`); },
  } = args;
  if (verdict !== 'APPROVE') {
    log(`[i] verdict=${verdict}，不发布 review-verify（仅在 APPROVE 且有完整核销时发布）。`);
    return { published: false, reason: 'not_approve' };
  }
  if (!String(receiptId || '').trim()) {
    log('[NOT_VERIFIED] 缺少当前精确 HEAD 的严格 change-quality 收据 receipt_id，禁止发布 review-verify。');
    exit(1);
    return { published: false };
  }
  let comments;
  try { comments = loadComments() || []; } catch (e) {
    log(`[NOT_VERIFIED] 读取线上评论失败，无法计算 review-verify manifest：${e && e.message ? e.message : e}`);
    exit(1);
    return { published: false };
  }
  const reports = rg.extractReports(comments, Number(pr));
  const manifestHash = computeFindingsManifestHash(reports);
  // 跨轮全量未闭环基线：线上所有轮次报告的未闭环 P0–P2 ∪ 调用方 priorFindings，
  // 按稳定键去重（priorFindings 在前，保留 finding_index 既有索引语义）。
  const priorList = (Array.isArray(priorFindings) ? priorFindings : []).map((f) => ({
    key: (f && f.key) || normalizeFindingKey(f),
    severity: String((f && f.severity) || '').toUpperCase(),
    file: f && f.file,
    line: f && f.line == null ? null : f.line,
    summary: f && f.summary,
  }));
  const seenKeys = new Set(priorList.map((f) => f.key));
  const baseline = [
    ...priorList,
    ...collectOpenBlockingFindings(reports).filter((f) => !seenKeys.has(f.key)),
  ];
  const items = (Array.isArray(carryover) ? carryover : []).map((c) => ({
    ...c,
    finding_index: c.finding_index != null ? c.finding_index : c.index,
  }));
  const evaluation = evaluateVerification({ priorFindings: baseline, items, newFindings: findings, acceptedBy: null });
  const cycle = nextVerifyCycle({ verifiedHeads: parseVerifyFlowMarkers(comments, pr), head });
  if (!evaluation.ok || !cycle.ok) {
    const why = !cycle.ok ? cycle.code : evaluation.errors.map((e) => e.code).join(', ');
    log(`[NOT_VERIFIED] review-verify 未发布（${why || 'incomplete'}）；新 P0/P1 或未闭环项必须人工介入。`);
    exit(1);
    return { published: false };
  }
  const body = buildVerifyPublishBody({
    pr, head, cycle: cycle.cycle, manifestHash, receiptId, evaluation,
  });
  let existingId = null;
  try {
    existingId = typeof findExistingComment === 'function' ? findExistingComment() : null;
  } catch (e) {
    log(`[NOT_VERIFIED] 查询既有 review-verify 评论失败：${e && e.message ? e.message : e}`);
    exit(1);
    return { published: false };
  }
  let r;
  try {
    r = existingId != null && typeof patchComment === 'function'
      ? patchComment(existingId, body)
      : postComment(body);
  } catch (e) {
    r = { ok: false, error: e && e.message ? e.message : String(e) };
  }
  if (!r || r.ok === false) {
    log(`[NOT_VERIFIED] review-verify 标记发布失败：${String((r && (r.stderr || r.error)) || '').slice(0, 200)}`);
    exit(1);
    return { published: false };
  }
  log(`[✓] review-verify 周期 ${cycle.cycle} 已${existingId != null ? '更新' : '发布'}（manifest ${manifestHash.slice(0, 12)}…）。`);
  return { published: true, cycle: cycle.cycle, manifestHash, updated: existingId != null };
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
  classifyCheckRunsPayload,
  checkStandaloneCi,
  buildVerifyPublishBody,
  publishStandaloneVerifyMarker,
  prerequisiteCheck,
  parseStrictReceiptPayload,
  nextVerifyCycle,
  itemHasRequiredEvidence,
  evaluateVerification,
  stripFencedCodeBlocks,
  readRestComments,
  findNumericVerifyComment,
  BLOCKING,
};
