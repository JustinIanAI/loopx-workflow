'use strict';

/**
 * review-governance.js — 纯函数与只读投影（ADR-0026）
 *
 * 只做四件事：文档文件集判定、authority root 冲突判定、findings 标记编解码、
 * 审查轮次/终局账本计算。不读写 GitHub、不落盘、不调用模型。
 * CLI 子命令供 bin/loopx-flow 以 `node lib/review-governance.js <sub> ...` 调用。
 */

const REVIEW_MARKER_RE = /<!--\s*loopx-flow:review:(\d+)@([0-9a-f]{7,40})\s*-->/gi;
// findings marker 的 JSON 边界不能靠懒匹配 `\{...\}` 定位：字符串里的字面量
// `} -->` 会把 payload 提前截断。这里只定位注释开头，JSON 边界交给
// findJsonObjectEnd 做字符串感知的括号配对。
const FINDINGS_MARKER_OPEN_RE = /<!--\s*loopx-review-findings:\s*/g;
const TOPIC_MARKER_RE = /<!--\s*loopx-topic:\s*(\{[\s\S]*?\})\s*-->/g;
const VALID_PR_ROLES = new Set(['spec_anchor', 'slice', 'full']);

function globToRegExp(scope) {
  const raw = normalizePath(scope);
  if (!raw) return null;
  let re = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  re = re
    .replace(/\*\*\//g, '\u0000GLOBSTAR_DIR\u0000')
    .replace(/\*\*/g, '\u0000GLOBSTAR\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000GLOBSTAR_DIR\u0000/g, '(?:.*/)?')
    .replace(/\u0000GLOBSTAR\u0000/g, '.*');
  try { return new RegExp('^' + re + '$'); } catch (_) { return null; }
}

function isScopeCoveredBy(rawSlice, rawContract) {
  const slice = normalizePath(rawSlice);
  const contract = normalizePath(rawContract);
  if (!slice || !contract) return false;
  if (slice === contract || contract === '**') return true;
  if (contract.endsWith('/**')) {
    const prefix = contract.slice(0, -3);
    if (slice === prefix || slice.startsWith(`${prefix}/`)) return true;
  }
  if (!slice.includes('*')) {
    const re = globToRegExp(contract);
    return Boolean(re && re.test(slice));
  }
  if (slice.includes('**') && !contract.includes('**')) return false;
  const re = globToRegExp(contract);
  if (!re) return false;
  const p1 = slice.replace(/\*\*/g, 'a').replace(/\*/g, 'x');
  const p2 = slice.replace(/\*\*/g, 'a/b/c').replace(/\*/g, 'yy_99');
  return re.test(p1) && re.test(p2);
}

function normalizePath(p) {
  return String(p || '').trim().replace(/^\.\//, '').replace(/\\/g, '/');
}

function isDocsFile(p) {
  return /^(docs|specs)\/.+\.md$/.test(normalizePath(p));
}

function capsuleName(p) {
  const m = normalizePath(p).match(/^specs\/(?:features|archive)\/([^/]+)\//);
  return m ? m[1] : '';
}

function authorityRoots(files) {
  const roots = new Set();
  for (const raw of files || []) {
    const p = normalizePath(raw);
    if (!p) continue;
    if (p === 'AGENTS.md') { roots.add('agents'); continue; }
    if (p === 'README.md' || p === 'docs/QUICKSTART.md' || p.startsWith('docs/guides/')) { roots.add('guide'); continue; }
    const adr = p.match(/^docs\/adr\/(\d{4})-[^/]+\.md$/);
    if (adr) { roots.add(`adr:${adr[1]}`); continue; }
    if (p.startsWith('docs/prd/')) { roots.add('prd'); continue; }
    if (p.startsWith('docs/design/')) { roots.add('design'); continue; }
    const cap = capsuleName(p);
    if (cap) { roots.add(`capsule:${cap}`); continue; }
    const skill = p.match(/^skills\/([^/]+)\//);
    if (skill) { roots.add(`skill:${skill[1]}`); continue; }
    if (p === 'bin/loopx-flow') { roots.add('cli'); continue; }
  }
  return [...roots].sort();
}

function classifyChangedFiles(files) {
  const list = (files || []).map(normalizePath).filter(Boolean);
  const docsOnly = list.length > 0 && list.every(isDocsFile);
  return { docsOnly, roots: authorityRoots(list) };
}

function normalizeStringList(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || '').trim()).filter(Boolean))].sort();
}

function filesTouchContract(files, feature) {
  const f = String(feature || '').trim();
  if (!f) return false;
  const target = `specs/features/${f}/04-contract.md`;
  return (files || []).some((raw) => normalizePath(raw) === target);
}

function scopesOverlap(rawA, rawB) {
  const a = normalizePath(rawA);
  const b = normalizePath(rawB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (isScopeCoveredBy(a, b) || isScopeCoveredBy(b, a)) return true;
  // 两者都含通配符且静态目录前缀存在包含关系时（例如 lib/a/** 与 lib/a/*.js）保守判重叠
  const prefixA = a.split('*')[0];
  const prefixB = b.split('*')[0];
  if (a.includes('*') && b.includes('*')) {
    if (!prefixA || !prefixB) return true;
    if (prefixA.startsWith(prefixB) || prefixB.startsWith(prefixA)) return true;
  }
  return false;
}

function parseTopicMarker(body) {
  const text = String(body || '');
  let found = null;
  let m;
  TOPIC_MARKER_RE.lastIndex = 0;
  while ((m = TOPIC_MARKER_RE.exec(text)) !== null) {
    try {
      const d = JSON.parse(m[1]);
      if (d && Array.isArray(d.roots)) found = d;
    } catch (_) { /* ignore malformed marker */ }
  }
  if (!found) return null;
  if (found.schema_version === 'loopx_topic_v2' || (typeof found.feature === 'string' && found.feature && typeof found.slice_id === 'string' && found.slice_id)) {
    const feature = String(found.feature || '').trim();
    const sliceId = String(found.slice_id || '').trim();
    const prRole = VALID_PR_ROLES.has(found.pr_role) ? found.pr_role : 'slice';
    return {
      schema_version: 'loopx_topic_v2',
      key: typeof found.key === 'string' && found.key ? found.key : (feature && sliceId ? `feature:${feature}:slice:${sliceId}` : ''),
      feature,
      goal_id: typeof found.goal_id === 'string' ? found.goal_id : '',
      contract_sha: typeof found.contract_sha === 'string' ? found.contract_sha : '',
      slice_id: sliceId,
      pr_role: prRole,
      covers_acs: normalizeStringList(found.covers_acs),
      write_scopes: normalizeStringList(found.write_scopes),
      touches_contract: Boolean(found.touches_contract),
      roots: [...new Set(found.roots.map(String))].sort(),
      stack_parent: Number.isInteger(found.stack_parent) ? found.stack_parent : null,
      issue: issueToken(found.issue),
    };
  }
  return {
    schema_version: 'loopx_topic_v1',
    key: typeof found.key === 'string' ? found.key : '',
    roots: [...new Set(found.roots.map(String))].sort(),
    stack_parent: Number.isInteger(found.stack_parent) ? found.stack_parent : null,
    issue: issueToken(found.issue),
  };
}

function issueToken(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const canonical = text.replace(/^0+(?=\d)/, '');
  if (canonical === '0') return null;
  const numeric = Number(canonical);
  return Number.isSafeInteger(numeric) ? numeric : canonical;
}

// 主题键：同 capsule / 同 ADR / 同 Issue 才算同一主题；纯文件重叠只作提示。
// 这样 #112（adr:0023）与 #109（adr:0025）不会互相阻断，但同一 ADR 的两条在途 PR 会。
function deriveTopicKey(roots, issue) {
  const list = Array.isArray(roots) ? roots.map(String) : [];
  const capsule = list.filter((r) => r.startsWith('capsule:')).sort();
  if (capsule.length) return capsule[0];
  const adrs = list.filter((r) => r.startsWith('adr:')).sort();
  if (adrs.length) return adrs.join(',');
  const token = issueToken(issue);
  if (token !== null) return `issue:${token}`;
  const product = list.filter((r) => ['agents', 'prd', 'design', 'guide'].includes(r)).sort();
  // 没有可识别 root 时不生成常量键：否则两个无关的纯代码 PR 会被误判为同主题。
  return product.length ? `roots:${product.join(',')}` : '';
}

function buildTopicMarker(topic) {
  const roots = [...new Set((topic.roots || []).map(String))].sort();
  const issue = issueToken(topic.issue);
  const isV2 = topic.schema_version === 'loopx_topic_v2' || (Boolean(topic.feature) && Boolean(topic.slice_id));
  if (isV2) {
    const feature = String(topic.feature || '').trim();
    const sliceId = String(topic.slice_id || '').trim();
    const prRole = VALID_PR_ROLES.has(topic.pr_role) ? topic.pr_role : 'slice';
    const payload = {
      schema_version: 'loopx_topic_v2',
      key: topic.key || `feature:${feature}:slice:${sliceId}`,
      feature,
      goal_id: String(topic.goal_id || ''),
      contract_sha: String(topic.contract_sha || ''),
      slice_id: sliceId,
      pr_role: prRole,
      covers_acs: normalizeStringList(topic.covers_acs),
      write_scopes: normalizeStringList(topic.write_scopes),
      touches_contract: Boolean(topic.touches_contract),
      stack_parent: Number.isInteger(topic.stack_parent) ? topic.stack_parent : null,
      roots: roots.includes(`capsule:${feature}`) ? roots : [...roots, `capsule:${feature}`].sort(),
      issue: null,
    };
    return `<!-- loopx-topic: ${JSON.stringify(payload)} -->`;
  }
  const payload = {
    schema_version: 'loopx_topic_v1',
    key: topic.key || deriveTopicKey(roots, issue),
    roots,
    stack_parent: Number.isInteger(topic.stack_parent) ? topic.stack_parent : null,
    issue,
  };
  return `<!-- loopx-topic: ${JSON.stringify(payload)} -->`;
}

function detectTopicConflict(candidate, open) {
  const cand = candidate || { roots: [], stack_parent: null, issue: null };
  const candIsV2 = cand.schema_version === 'loopx_topic_v2' || (Boolean(cand.feature) && Boolean(cand.slice_id));
  const candKey = cand.key || (candIsV2 ? `feature:${cand.feature}:slice:${cand.slice_id}` : deriveTopicKey(cand.roots, cand.issue));
  const conflictsWith = [];
  const sharedAll = new Set();
  const reasons = [];
  const rows = Array.isArray(open) ? open : [];

  for (const row of rows) {
    if (!row || !row.marker) continue;
    const prNum = Number(row.pr);
    if (cand.stack_parent && prNum === Number(cand.stack_parent)) continue;
    const m = row.marker;
    const rowIsV2 = m.schema_version === 'loopx_topic_v2' || (Boolean(m.feature) && Boolean(m.slice_id));
    const roots = new Set(m.roots || []);
    const shared = (cand.roots || []).filter((r) => roots.has(r));

    if (candIsV2) {
      const sameFeature = (rowIsV2 && m.feature === cand.feature) || (!rowIsV2 && roots.has(`capsule:${cand.feature}`));
      if (!sameFeature) {
        // 跨 Feature 仅在同 ADR / 同 Issue 等非 capsule 主题键冲突时沿用 v1 规则
        const nonCapsuleCandKey = deriveTopicKey((cand.roots || []).filter((r) => !r.startsWith('capsule:')), cand.issue);
        const nonCapsuleRowKey = deriveTopicKey((m.roots || []).filter((r) => !r.startsWith('capsule:')), m.issue);
        if (nonCapsuleCandKey && nonCapsuleRowKey && nonCapsuleCandKey === nonCapsuleRowKey) {
          conflictsWith.push(prNum);
          shared.forEach((r) => sharedAll.add(r));
          reasons.push({ pr: prNum, reason: 'shared_non_capsule_topic', detail: nonCapsuleCandKey });
        }
        continue;
      }

      // 同 Feature：ADR-0030 决策 10 四条规则
      if (!rowIsV2) {
        // 存量 v1 胶囊 PR 独占整个胶囊，阻断未堆叠的新切片 PR
        conflictsWith.push(prNum);
        shared.forEach((r) => sharedAll.add(r));
        reasons.push({ pr: prNum, reason: 'legacy_v1_capsule_lock', detail: `capsule:${cand.feature}` });
        continue;
      }

      let hit = false;
      // 规则 1：契约独占锁（禁止两条 OPEN PR 同时修改 04-contract.md）
      if (cand.touches_contract && (m.touches_contract || m.pr_role === 'spec_anchor')) {
        hit = true;
        reasons.push({ pr: prNum, reason: 'contract_exclusive_lock', detail: `specs/features/${cand.feature}/04-contract.md` });
      }
      // 规则 2：同切片阻断（key / slice_id 相同）
      if ((candKey && m.key && candKey === m.key) || (cand.slice_id && m.slice_id && cand.slice_id === m.slice_id)) {
        hit = true;
        reasons.push({ pr: prNum, reason: 'same_slice', detail: cand.slice_id });
      }
      // 规则 3：防改名绕过 —— covers_acs[] 存在交集
      const candAcs = normalizeStringList(cand.covers_acs);
      const rowAcs = new Set(normalizeStringList(m.covers_acs));
      const sharedAcs = candAcs.filter((ac) => rowAcs.has(ac));
      if (sharedAcs.length > 0) {
        hit = true;
        reasons.push({ pr: prNum, reason: 'ac_overlap', detail: sharedAcs.join(', ') });
      }
      // 规则 4：防改名绕过 —— write_scopes[] 存在实质目录/文件交集
      const candScopes = normalizeStringList(cand.write_scopes);
      const rowScopes = normalizeStringList(m.write_scopes);
      const overlappingScopes = [];
      for (const s1 of candScopes) {
        for (const s2 of rowScopes) {
          if (scopesOverlap(s1, s2)) overlappingScopes.push(`${s1} ∩ ${s2}`);
        }
      }
      if (overlappingScopes.length > 0) {
        hit = true;
        reasons.push({ pr: prNum, reason: 'write_scope_overlap', detail: overlappingScopes.join('; ') });
      }

      if (hit) {
        conflictsWith.push(prNum);
        shared.forEach((r) => sharedAll.add(r));
      }
      continue;
    }

    // 候选为 v1：若在途为同 Feature 的 v2 PR 且候选修改了该 capsule，则按胶囊/契约冲突阻断
    const rowKey = m.key || deriveTopicKey(m.roots, m.issue);
    const candIssue = issueToken(cand.issue);
    const rowIssue = issueToken(m.issue);
    const sameIssue = Boolean(candIssue !== null && rowIssue !== null && String(candIssue) === String(rowIssue));
    const v1HitsV2Capsule = rowIsV2 && (cand.roots || []).includes(`capsule:${m.feature}`);
    if ((candKey && rowKey && candKey === rowKey) || sameIssue || v1HitsV2Capsule) {
      conflictsWith.push(prNum);
      shared.forEach((r) => sharedAll.add(r));
      reasons.push({ pr: prNum, reason: sameIssue ? 'same_issue' : 'same_topic', detail: candKey || rowKey });
    }
  }

  const hasV2 = candIsV2 || rows.some((row) => row && row.marker && row.marker.schema_version === 'loopx_topic_v2');
  const out = {
    conflict: conflictsWith.length > 0,
    with: [...new Set(conflictsWith)].sort((a, b) => a - b),
    shared: [...sharedAll].sort(),
  };
  if (hasV2) out.reasons = reasons;
  return out;
}

// marker 定位与内容读取必须分离：
// - 定位阶段只判断候选起点是否落在围栏代码块或行内代码里（是则跳过），
//   这样被反引号包裹的示例 marker 不会被当成真实报告；
// - 读取阶段仍从原文直接取 payload，行内代码（如 `acceptance_gaps`）完整保留，
//   账本「处置依据」可读，跨轮稳定键也不会因带/不带反引号漂移。
function protectedCodeRanges(text) {
  const src = String(text || '');
  const ranges = [];
  const fenceRe = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm;
  let m;
  while ((m = fenceRe.exec(src)) !== null) ranges.push([m.index, m.index + m[0].length]);
  // 未闭合围栏：第一个不在已闭合围栏内的 fence 行起，保护到文末。
  const delimRe = /^[ \t]*(```|~~~)[^\n]*$/gm;
  while ((m = delimRe.exec(src)) !== null) {
    if (ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    ranges.push([m.index, src.length]);
    break;
  }
  // 行内代码按反引号 run 长度配对（CommonMark 语义）：``...`` 与 `...` 都保护；
  // 未配对的孤立反引号按字面量处理，不保护后续内容，避免吞掉真实 marker。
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

// 从 `{` 起按字符串感知的括号配对找到 JSON 对象的真实结束位置；
// 字符串里的 `}`、转义引号和 `-->` 都不参与配对。
function findJsonObjectEnd(text, start) {
  if (text[start] !== '{') return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// JSON.parse 对重复键静默采用后者覆盖前者；marker 承载裁决结论，必须
// fail-closed。这里先做严格结构校验：所有层级对象出现重复键即抛错，
// 键按 JSON 语义解码后比较（`"status"` 与 `"status"` 等价）。
function assertJsonNoDuplicateKeys(text) {
  const src = String(text || '');
  let i = 0;
  const fail = (msg) => { throw new SyntaxError(`invalid findings marker JSON: ${msg}`); };
  const skipWs = () => {
    while (i < src.length) {
      const ch = src[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') i += 1;
      else break;
    }
  };
  const readString = () => {
    const start = i;
    i += 1; // 开引号
    while (i < src.length) {
      const code = src.charCodeAt(i);
      if (code === 0x22) {
        i += 1;
        return src.slice(start, i);
      }
      if (code === 0x5c) {
        const esc = src[i + 1];
        if (esc === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) fail('bad unicode escape');
          i += 6;
        } else if (esc !== undefined && '"\\/bfnrt'.includes(esc)) {
          i += 2;
        } else {
          fail('bad escape');
        }
        continue;
      }
      if (code < 0x20) fail('control character in string');
      i += 1;
    }
    return fail('unterminated string');
  };
  const readNumber = () => {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (!m) fail('bad number');
    i += m[0].length;
  };
  const parseValue = () => {
    skipWs();
    const ch = src[i];
    if (ch === '{') { parseObject(); return; }
    if (ch === '[') { parseArray(); return; }
    if (ch === '"') { readString(); return; }
    if (ch === '-' || (ch >= '0' && ch <= '9')) { readNumber(); return; }
    if (src.startsWith('true', i)) { i += 4; return; }
    if (src.startsWith('false', i)) { i += 5; return; }
    if (src.startsWith('null', i)) { i += 4; return; }
    fail('unexpected token');
  };
  const parseObject = () => {
    i += 1; // {
    const keys = new Set();
    skipWs();
    if (src[i] === '}') { i += 1; return; }
    for (;;) {
      skipWs();
      if (src[i] !== '"') fail('expected object key');
      const key = JSON.parse(readString());
      if (keys.has(key)) fail(`duplicate key: ${JSON.stringify(key)}`);
      keys.add(key);
      skipWs();
      if (src[i] !== ':') fail('expected colon');
      i += 1;
      parseValue();
      skipWs();
      if (src[i] === ',') { i += 1; continue; }
      if (src[i] === '}') { i += 1; return; }
      fail('expected comma or closing brace');
    }
  };
  const parseArray = () => {
    i += 1; // [
    skipWs();
    if (src[i] === ']') { i += 1; return; }
    for (;;) {
      parseValue();
      skipWs();
      if (src[i] === ',') { i += 1; continue; }
      if (src[i] === ']') { i += 1; return; }
      fail('expected comma or closing bracket');
    }
  };
  parseValue();
  skipWs();
  if (i !== src.length) fail('trailing characters');
}

const MARKER_ESCAPE_IN_STRING = new Set(['<', '>', '`', '{', '}']);

// 字符串值里的注释定界符与花括号编码为 \uXXXX：JSON 语义不变（parse 还原
// 原字符），但正文不再出现 `<!--`、`-->`、`} -->`，也不干扰行内代码定位。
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
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }
    if (MARKER_ESCAPE_IN_STRING.has(ch)) {
      out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function parseFindingsMarker(body) {
  const raw = String(body || '');
  const protectedRanges = protectedCodeRanges(raw);
  let found = null;
  let m;
  FINDINGS_MARKER_OPEN_RE.lastIndex = 0;
  while ((m = FINDINGS_MARKER_OPEN_RE.exec(raw)) !== null) {
    if (protectedRanges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const braceStart = m.index + m[0].length;
    const end = findJsonObjectEnd(raw, braceStart);
    if (end === -1) continue;
    // 已越过完整 JSON 边界：payload 字符串内部即使出现注释开头也不是独立 marker。
    FINDINGS_MARKER_OPEN_RE.lastIndex = end + 1;
    if (!/^\s*-->/.test(raw.slice(end + 1))) continue;
    try {
      const jsonText = raw.slice(braceStart, end + 1);
      assertJsonNoDuplicateKeys(jsonText);
      const d = JSON.parse(jsonText);
      if (d && d.schema_version === 'loopx_review_findings_v1' && Array.isArray(d.findings)) found = d;
    } catch (_) { /* 非法 JSON / 重复键一律视为没有报告 */ }
  }
  return found;
}

function buildFindingsMarker(marker) {
  const payload = {
    schema_version: 'loopx_review_findings_v1',
    pr: Number(marker.pr),
    head: String(marker.head || '').toLowerCase(),
    verdict: marker.verdict === 'APPROVE' ? 'APPROVE' : 'REQUEST_CHANGES',
    findings: (marker.findings || []).map((f) => ({
      id: String(f.id || ''),
      severity: String(f.severity || 'P3'),
      file: String(f.file || ''),
      line: Number.isInteger(f.line) ? f.line : null,
      summary: String(f.summary || '').slice(0, 300),
      ...(f.type ? { type: String(f.type).slice(0, 40) } : {}),
      ...(f.status ? { status: String(f.status) } : {}),
      ...(f.evidence ? { evidence: String(f.evidence).slice(0, 300) } : {}),
    })),
    p3: (marker.p3 || []).map((f) => ({
      id: String(f.id || ''),
      severity: 'P3',
      file: String(f.file || ''),
      line: Number.isInteger(f.line) ? f.line : null,
      summary: String(f.summary || '').slice(0, 300),
    })),
  };
  const text = `<!-- loopx-review-findings: ${encodeMarkerJson(payload)} -->`;
  // 发射前自校验：解析不回原样就 fail-closed，绝不输出有歧义的 marker。
  const reparsed = parseFindingsMarker(text);
  if (!reparsed || JSON.stringify(reparsed) !== JSON.stringify(payload)) {
    throw new Error('buildFindingsMarker: findings marker failed round-trip self-verification');
  }
  return text;
}

function stripFencedCodeBlocks(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '');
}

function headsFromMarkers(commentBodies, pr) {
  const heads = new Set();
  for (const body of commentBodies || []) {
    const text = stripFencedCodeBlocks(body);
    REVIEW_MARKER_RE.lastIndex = 0;
    let m;
    while ((m = REVIEW_MARKER_RE.exec(text)) !== null) {
      if (Number(m[1]) === Number(pr)) heads.add(String(m[2]).toLowerCase());
    }
  }
  return [...heads];
}

function countReviewRounds(commentBodies, pr) {
  return headsFromMarkers(commentBodies, pr).length;
}

function hasMarker(commentBodies, marker) {
  return (commentBodies || []).some((b) => stripFencedCodeBlocks(b).includes(marker));
}

// English verdict 允许标准说明性尾注（Codex 常见：`— head <oid>` / `(comment-only fallback)`），
// 但必须 fail-closed：只认行首 verdict 词本身，且后缀只能是破折号从句或括号从句。
// 反例（必须返回空）：`NOT APPROVE`、`APPROVE?`、`APPROVED`、`APPROVE_MAYBE`、正文其他位置出现 APPROVE。
const VERDICT_LINE_RE = /^English verdict:[ \t]*([^\n\r]*)\r?$/m;
const VERDICT_WORD_RE = /^(APPROVE|REQUEST_CHANGES|COMMENT)(?![A-Za-z0-9_?])/;
const VERDICT_SUFFIX_RE = /^[ \t]*(?:(?:[—–-][ \t]*[^\n]*)|(?:\([^()\n]*\)[ \t]*)*)[ \t]*$/;

function verdictFromBody(body) {
  const line = String(body || '').match(VERDICT_LINE_RE);
  if (!line) return '';
  const rest = line[1];
  const word = rest.match(VERDICT_WORD_RE);
  if (!word) return '';
  const suffix = rest.slice(word[0].length);
  return VERDICT_SUFFIX_RE.test(suffix) ? word[1] : '';
}

function extractReports(commentBodies, pr) {
  const rows = [];
  for (const body of commentBodies || []) {
    const marker = parseFindingsMarker(String(body || ''));
    if (!marker || Number(marker.pr) !== Number(pr)) continue;
    // marker 记录模型自评；正文的 English verdict 是管线封顶后的有效 verdict。
    // 第二轮曾出现 marker=APPROVE、正文=REQUEST_CHANGES（approval_contradicts_evidence），
    // summary 必须显示有效 verdict，否则会把未获准的报告误报成 APPROVE。
    const effectiveVerdict = verdictFromBody(String(body || '')) || marker.verdict;
    rows.push({
      head: String(marker.head || '').toLowerCase(),
      verdict: effectiveVerdict,
      model_verdict: marker.verdict,
      capped: marker.verdict === 'APPROVE' && effectiveVerdict !== 'APPROVE',
      findings: Array.isArray(marker.findings) ? marker.findings : [],
      p3: Array.isArray(marker.p3) ? marker.p3 : [],
    });
  }
  // 保持 GitHub 评论的原始顺序（时间序）；head 是哈希，字典序不等于时间序。
  return rows;
}

// 关闭判定唯一口径：
// - 默认路径（模型 marker 自评）沿用既有语义：fixed 可关闭，declined 必须带理由；
// - 人工账本（--ledger，strictEvidence）要求 fixed / declined 都必须带 evidence，
//   否则条目仍算未闭环；obsolete 表示缺陷因上下文变化自然失效，不需要修复证据。
function dispositionClosed(finding, strictEvidence = false) {
  const status = String((finding && finding.status) || '');
  const evidence = String((finding && finding.evidence) || '').trim();
  if (status === 'obsolete') return true;
  if (status === 'declined') return Boolean(evidence);
  if (status === 'fixed') return strictEvidence ? Boolean(evidence) : true;
  return false;
}

function unresolvedBlockers(reports, strictEvidence = false) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
  const latest = new Map();
  for (const r of reports) {
    for (const f of r.findings || []) {
      // 稳定键：不同轮次模型会重新生成 id，不能拿 id 去重（#131 复审）。
      const key = `${String(f.file || '')}|${f.line == null ? '-' : f.line}|${norm(f.summary)}`;
      latest.set(key, { ...f, _head: r.head });
    }
  }
  return [...latest.values()].filter((f) => {
    if (!['P0', 'P1', 'P2'].includes(String(f.severity))) return false;
    return !dispositionClosed(f, strictEvidence);
  });
}

function tableCell(v) {
  return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function buildSummary(input) {
  const reports = input.reports || [];
  const ledger = input.ledger === true;
  const blockers = unresolvedBlockers(reports, ledger);
  const p3 = new Map();
  for (const r of reports) for (const f of r.p3 || []) p3.set(f.id || `${f.file}:${f.line}:${f.summary}`, f);

  const norm = (s) => String(s || '').toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
  const keyOf = (f) => `${String(f.file || '')}|${f.line == null ? '-' : f.line}|${norm(f.summary)}`;
  const isBlocking = (f) => ['P0', 'P1', 'P2'].includes(String(f.severity || ''));
  const isClosed = (f) => dispositionClosed(f, ledger);
  const typeOf = (f) => String(f.type || '').trim() || '未标注';

  const aggregate = new Map();
  const rounds = [];
  for (let i = 0; i < reports.length; i += 1) {
    const r = reports[i];
    const before = new Map(aggregate);
    const newKeys = new Set();
    for (const f of r.findings || []) {
      const key = keyOf(f);
      const prior = aggregate.get(key);
      if (!prior) newKeys.add(key);
      aggregate.set(key, {
        ...f,
        first_round: prior ? prior.first_round : i + 1,
        last_round: i + 1,
      });
    }
    const closedNow = [...aggregate.entries()]
      .filter(([key, f]) => isClosed(f) && !(before.get(key) && isClosed(before.get(key))))
      .map(([, f]) => f);
    const remaining = [...aggregate.values()].filter((f) => isBlocking(f) && !isClosed(f)).length;
    const verdictLabel = r.capped
      ? `模型 ${r.model_verdict} → 有效 ${r.verdict}`
      : r.verdict === 'APPROVE'
        ? '模型通过'
        : '要求修改';
    rounds.push({ index: i + 1, report: r, newKeys, newCount: newKeys.size, closedNow, remaining, verdictLabel });
  }

  const roundRows = rounds.map((r) => (
    `| ${r.index} | \`${r.report.head.slice(0, 10)}\` | ${r.report.verdict} | ${r.newCount} | ${r.closedNow.length} | ${r.remaining} | ${(r.report.p3 || []).length} | ${tableCell(r.verdictLabel)} |`
  )).join('\n');
  const findingRows = [...aggregate.values()].map((f) => {
    const status = String(f.status || 'reproducible');
    // 人工账本与模型自评必须可区分：账本明确关闭（fixed/declined/obsolete）的条目
    // 在「处置」列显式标注；未关闭行由表下的整体来源说明覆盖。
    const disposition = ledger && isClosed(f) ? `${status}（账本裁决）` : status;
    return `| ${tableCell(f.id)} | ${f.first_round} | ${f.last_round} | ${tableCell(f.severity)} | \`${tableCell(f.file)}:${f.line == null ? '-' : f.line}\` | ${tableCell(f.summary)} | ${tableCell(typeOf(f))} | ${tableCell(disposition)} | ${tableCell(f.evidence || '-')} | ${isBlocking(f) && !isClosed(f) ? '需阻断' : '已评估'} |`;
  }).join('\n');
  const p3Rows = [...p3.values()].map((f) => `| ${tableCell(f.id)} | \`${tableCell(f.file)}:${f.line == null ? '-' : f.line}\` | ${tableCell(f.summary)} |`).join('\n');
  const evidence = (input.evidence || []).filter(Boolean).map((e) => `- ${e}`).join('\n') || '- (未提供)';
  const latest = reports[reports.length - 1] || {};
  const latestRound = rounds[rounds.length - 1] || { newCount: 0, closedNow: [], remaining: 0 };
  const latestVerdict = latest.verdict || '-';
  const closureSource = ledger ? '账本裁决后' : '复审处置后';
  // 有未闭环条目时才解释「为什么不能进入 Gate2」；全部关闭时只陈述历史 verdict，
  // 避免同一份正文既说「本轮要求修改」又说「可进入 Gate2」。
  const latestWhy = latest.capped
    ? `模型自评 ${latest.model_verdict}，但有效 verdict 因证据不足被封顶为 ${latest.verdict}`
    : latest.verdict === 'APPROVE'
      ? '模型通过但账本仍有未闭环 P0–P2'
      : `仍有 ${blockers.length} 条未闭环 P0–P2（本轮有效 verdict: ${latest.verdict}）`;
  const gateLines = blockers.length
    ? [`- **Gate2 判定**：不可进入（${latestWhy}）`]
    : [
      `- **Gate2 判定**：可进入 Gate2 人工授权（${closureSource}无未闭环 P0–P2）`,
      latestVerdict === 'APPROVE'
        ? '- **末轮 verdict 说明**：末轮有效 verdict 为 `APPROVE`，无未闭环 P0–P2'
        : `- **末轮 verdict 说明**：末轮 verdict 为历史结论：\`${latestVerdict}\`；${closureSource}无未闭环 P0–P2`,
    ];
  const nextStep = blockers.length
    ? '修复 P0–P2 后重跑 check 并重新汇总；若模型复审已达上限，只能通过 `--ledger` 人工账本裁决（须覆盖全部 review head，`fixed` 必须带 evidence）'
    : '可进入 Gate2 人工授权';
  const body = [
    '## 轮次总览',
    '',
    '| 轮 | head | 有效 verdict | 本轮新增 | 本轮关闭 | 遗留 P0–P2 | P3 | 本轮结论 |',
    '|---|---|---|---|---|---|---|---|',
    roundRows || '| - | - | - | 0 | 0 | 0 | 0 | - |',
    '',
    `## 本轮终局总结（Round ${rounds.length || '-'}）`,
    '',
    `- **审查 head**：\`${latest.head || input.head || '-'}\``,
    `- **末轮有效 verdict**：\`${latestVerdict}\`${latest.capped ? `（模型自评 \`${latest.model_verdict}\`，因证据不足封顶）` : ''}`,
    `- **本轮新增**：${latestRound.newCount}`,
    `- **本轮关闭**：${latestRound.closedNow.length}`,
    `- **遗留 P0–P2**：${blockers.length}`,
    ...gateLines,
    `- **下一次出口**：${nextStep}`,
    '',
    '## Findings 账本',
    '',
    '| id | 首见轮 | 最后轮 | 严重度 | 位置 | 问题 | 类型 | 处置 | 处置依据 | 对 main 的风险 |',
    '|---|---|---|---|---|---|---|---|---|---|',
    findingRows || '| - | - | - | - | - | 无 | 未标注 | - | - | - |',
    ...(ledger
      ? ['', '> 处置来源：本表由人工账本（`--ledger` + `--reports-file`）裁决，已覆盖全部 review head；`fixed` 必须带 evidence。']
      : []),
    '',
    '## 修复核验',
    '',
    evidence,
    '',
    '## 非阻塞建议（P3，仅记录一次）',
    '',
    '| id | 位置 | 建议 |',
    '|---|---|---|',
    p3Rows || '| - | - | 无 |',
    '',
    '## 结论',
    '',
    blockers.length
      ? `不可进入 Gate2：仍有 ${blockers.length} 条未闭环 P0–P2（${blockers.map((b) => b.id || b.summary).join('、')}）`
      : `可进入 Gate2（${closureSource}无未闭环 P0–P2）`,
    '',
    `<!-- loopx-flow:review-summary:${input.pr}@${String(input.head).toLowerCase()} -->`,
    '',
  ].join('\n');
  return { ok: blockers.length === 0, body, blockers, rounds: reports.length };
}

function readJsonFile(file) {
  const fs = require('node:fs');
  if (!file || file === '-') return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const raw = fs.readFileSync(file, 'utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function cli(argv) {
  const fs = require('node:fs');
  const [sub, ...rest] = argv;
  const opt = (name, def = '') => {
    const i = rest.indexOf(name);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : def;
  };
  const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);

  if (sub === 'classify') {
    const file = opt('--files');
    const files = file
      ? (file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8')).split(/\r?\n/).filter(Boolean)
      : [];
    out(classifyChangedFiles(files));
    return 0;
  }
  if (sub === 'candidate') {
    const file = opt('--files');
    const files = file
      ? (file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8')).split(/\r?\n/).filter(Boolean)
      : [];
    const stackParent = Number(opt('--stack-parent', '0'));
    const issue = issueToken(opt('--issue', '0'));
    const feature = opt('--feature', '').trim();
    const goalId = opt('--goal-id', '').trim();
    const contractSha = opt('--contract-sha', '').trim();
    const sliceId = opt('--slice', '').trim();
    const prRole = opt('--role', '').trim();
    const coversAcs = opt('--covers-ac', '').split(',').map((s) => s.trim()).filter(Boolean);
    const writeScopes = opt('--write-scope', '').split(',').map((s) => s.trim()).filter(Boolean);
    const roots = authorityRoots(files);
    const issueNo = issue;
    if (feature && sliceId && !issueNo) {
      const mergedRoots = roots.includes(`capsule:${feature}`) ? roots : [...roots, `capsule:${feature}`].sort();
      out({
        schema_version: 'loopx_topic_v2',
        key: `feature:${feature}:slice:${sliceId}`,
        feature,
        goal_id: goalId,
        contract_sha: contractSha,
        slice_id: sliceId,
        pr_role: VALID_PR_ROLES.has(prRole) ? prRole : 'slice',
        covers_acs: normalizeStringList(coversAcs),
        write_scopes: normalizeStringList(writeScopes),
        touches_contract: filesTouchContract(files, feature),
        roots: mergedRoots,
        stack_parent: Number.isInteger(stackParent) && stackParent > 0 ? stackParent : null,
        issue: null,
      });
      return 0;
    }
    out({
      key: deriveTopicKey(roots, issueNo),
      roots,
      stack_parent: Number.isInteger(stackParent) && stackParent > 0 ? stackParent : null,
      issue: issueNo,
    });
    return 0;
  }
  if (sub === 'index-open') {
    let rows;
    try {
      rows = readJsonFile(opt('--json'));
    } catch (_) {
      rows = [];
    }
    if (!Array.isArray(rows)) rows = rows && Array.isArray(rows.open) ? rows.open : [];
    out({
      open: (rows || []).map((r) => {
        const files = (r.files || []).map((f) => (typeof f === 'string' ? f : f.path || ''));
        const parsed = parseTopicMarker(r.body);
        if (parsed && parsed.schema_version === 'loopx_topic_v2') {
          parsed.touches_contract = Boolean(parsed.touches_contract || filesTouchContract(files, parsed.feature));
          return { pr: Number(r.number), marker: parsed };
        }
        return {
          pr: Number(r.number),
          marker: parsed || {
            schema_version: 'loopx_topic_v1',
            key: deriveTopicKey(authorityRoots(files), null),
            roots: authorityRoots(files),
            stack_parent: null,
            issue: null,
          },
        };
      }),
    });
    return 0;
  }
  if (sub === 'conflict') {
    const candidate = readJsonFile(opt('--candidate'));
    const openRaw = readJsonFile(opt('--open'));
    const open = Array.isArray(openRaw) ? openRaw : (openRaw.open || []);
    out(detectTopicConflict(candidate, open));
    return 0;
  }
  if (sub === 'topic-marker') {
    const candidate = readJsonFile(opt('--candidate'));
    process.stdout.write(`${buildTopicMarker(candidate)}\n`);
    return 0;
  }
  if (sub === 'rounds') {
    const comments = readJsonFile(opt('--comments')).map((c) => (typeof c === 'string' ? c : c.body || ''));
    out({ rounds: countReviewRounds(comments, Number(opt('--pr'))) });
    return 0;
  }
  if (sub === 'parse-findings') {
    out(parseFindingsMarker(fs.readFileSync(opt('--body-file'), 'utf8')));
    return 0;
  }
  if (sub === 'marker') {
    const m = readJsonFile(opt('--findings'));
    process.stdout.write(`${buildFindingsMarker(m)}\n`);
    return 0;
  }
  if (sub === 'verdict') {
    out({ verdict: verdictFromBody(fs.readFileSync(opt('--body-file'), 'utf8')) });
    return 0;
  }
  if (sub === 'has-marker') {
    const comments = readJsonFile(opt('--comments')).map((c) => (typeof c === 'string' ? c : c.body || ''));
    const found = hasMarker(comments, opt('--marker'));
    out({ found });
    return found ? 0 : 1;
  }
  if (sub === 'reports') {
    const comments = readJsonFile(opt('--comments')).map((c) => (typeof c === 'string' ? c : c.body || ''));
    out({ reports: extractReports(comments, Number(opt('--pr'))) });
    return 0;
  }
  if (sub === 'heads') {
    const comments = readJsonFile(opt('--comments')).map((c) => (typeof c === 'string' ? c : c.body || ''));
    const pr = Number(opt('--pr'));
    const re = new RegExp(`<!--\\s*loopx-flow:review:${pr}@([0-9a-f]{7,40})\\s*-->`, 'gi');
    const heads = new Set();
    for (const body of comments) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(String(body))) !== null) heads.add(m[1].toLowerCase());
    }
    out({ heads: [...heads] });
    return 0;
  }
  if (sub === 'latest-verdict') {
    const comments = readJsonFile(opt('--comments')).map((c) => (typeof c === 'string' ? c : c.body || ''));
    const pr = Number(opt('--pr'));
    const head = String(opt('--head')).toLowerCase();
    const marker = new RegExp(`<!--\\s*loopx-flow:review:${pr}@${head}\\s*-->`, 'i');
    let verdict = '';
    for (const body of comments) if (marker.test(String(body))) verdict = verdictFromBody(body);
    out({ verdict });
    return 0;
  }
  if (sub === 'adr-accepted') {
    const comments = readJsonFile(opt('--comments')).map((c) => (typeof c === 'string' ? c : c.body || ''));
    const head = String(opt('--head')).toLowerCase();
    const paths = new Set();
    for (const body of comments) {
      const text = String(body || '');
      const headHit = text.match(/head[=:]\s*([0-9a-f]{7,40})/i);
      if (!headHit || !head.toLowerCase().startsWith(headHit[1].toLowerCase())) continue;
      let m;
      const re = /adr-accepted:\s*(\S+)/g;
      while ((m = re.exec(text)) !== null) paths.add(m[1].replace(/[`'"]/g, ''));
    }
    out({ paths: [...paths] });
    return 0;
  }
  if (sub === 'summary') {
    const reports = readJsonFile(opt('--reports')).reports || [];
    const evidenceFile = opt('--evidence');
    const evidence = evidenceFile && fs.existsSync(evidenceFile)
      ? fs.readFileSync(evidenceFile, 'utf8').split(/\r?\n/).filter(Boolean)
      : [];
    const result = buildSummary({
      pr: Number(opt('--pr')),
      head: opt('--head'),
      reports,
      evidence,
      ledger: rest.includes('--ledger'),
    });
    out(result);
    return result.ok ? 0 : 1;
  }
  if (sub === 'summary-marker') {
    out({ marker: `<!-- loopx-flow:review-summary:${opt('--pr')}@${String(opt('--head')).toLowerCase()} -->` });
    return 0;
  }
  process.stderr.write(`unknown subcommand: ${sub}\n`);
  return 2;
}

module.exports = {
  normalizePath,
  isDocsFile,
  authorityRoots,
  classifyChangedFiles,
  filesTouchContract,
  scopesOverlap,
  parseTopicMarker,
  buildTopicMarker,
  detectTopicConflict,
  parseFindingsMarker,
  buildFindingsMarker,
  countReviewRounds,
  hasMarker,
  verdictFromBody,
  extractReports,
  unresolvedBlockers,
  buildSummary,
};

if (require.main === module) {
  process.exit(cli(process.argv.slice(2)));
}
