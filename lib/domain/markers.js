// @ts-check
'use strict';

/**
 * Zero-I/O canonical HTML comment marker parser, encoder, and Markdown code-fence guards
 * (loopx-meta, loopx-impact, loopx-topic, loopx-pr-program, loopx-review-findings, loopx-review-verify).
 */

const MARKER_ESCAPE_IN_STRING = new Set(['<', '>', '`', '{', '}']);

/**
 * Compute protected Markdown code ranges (closed ``` / ~~~ fences, unclosed fences to EOF,
 * and CommonMark backtick-run inline code spans).
 * Unpaired isolated backticks are treated as literals so they cannot swallow real markers.
 * @param {unknown} text
 * @returns {Array<[number, number]>}
 */
function protectedCodeRanges(text) {
  const src = String(text || '');
  /** @type {Array<[number, number]>} */
  const ranges = [];
  const fenceRe = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm;
  let m;
  while ((m = fenceRe.exec(src)) !== null) ranges.push([m.index, m.index + m[0].length]);
  // Unclosed fence: from the first fence line outside closed fences to EOF.
  const delimRe = /^[ \t]*(```|~~~)[^\n]*$/gm;
  while ((m = delimRe.exec(src)) !== null) {
    if (ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    ranges.push([m.index, src.length]);
    break;
  }
  // Inline code spans paired by exact backtick run length (CommonMark semantics).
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

/**
 * Strip Markdown fenced code blocks (triple backticks and tildes, including unclosed fences to EOF).
 * @param {unknown} text
 * @returns {string}
 */
function stripFencedCodeBlocks(text) {
  let out = String(text || '')
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '');
  const unclosed = /^[ \t]*(```|~~~)[^\n]*$/m;
  const idx = out.search(unclosed);
  if (idx !== -1) out = out.slice(0, idx);
  return out;
}

/**
 * Strip all protected code ranges (fenced blocks, unclosed fences, and inline code spans).
 * @param {unknown} text
 * @returns {string}
 */
function stripProtectedCode(text) {
  const src = String(text || '');
  const ranges = protectedCodeRanges(src);
  if (!ranges.length) return src;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) out += src.slice(cursor, start);
    if (end > cursor) cursor = end;
  }
  if (cursor < src.length) out += src.slice(cursor);
  return out;
}

/**
 * Unwrap a fenced shell code snippet (``` / ~~~) returning its inner content.
 * @param {unknown} text
 * @returns {string}
 */
function unwrapFencedCode(text) {
  const src = String(text || '');
  const fenced = src.match(/(```|~~~)(?:bash|sh)?\s*([\s\S]*?)\1/);
  if (fenced) return fenced[2];
  return src.replace(/```|~~~/g, '');
}

/**
 * String-aware balanced JSON object boundary scanner starting at `{`.
 * Braces, escaped quotes, and `-->` inside JSON strings are ignored.
 * @param {string} text
 * @param {number} start
 * @returns {number}
 */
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

/**
 * Fail-closed recursive-descent JSON validator rejecting duplicate object keys at any depth
 * (decoded via JSON string semantics so `\uXXXX` equivalents also collide).
 * @param {unknown} text
 */
function assertJsonNoDuplicateKeys(text) {
  const src = String(text || '');
  let i = 0;
  /** @param {string} msg @returns {never} */
  const fail = (msg) => { throw new SyntaxError(`invalid marker JSON: ${msg}`); };
  const skipWs = () => {
    while (i < src.length) {
      const ch = src[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') i += 1;
      else break;
    }
  };
  const readString = () => {
    const start = i;
    i += 1;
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
    i += 1;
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
    i += 1;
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

/**
 * Encode JSON payload for HTML comment markers, escaping `<`, `>`, `` ` ``, `{`, `}` inside
 * string values as `\uXXXX` so payloads cannot forge comment delimiters or code spans.
 * @param {unknown} payload
 * @returns {string}
 */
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

/**
 * Format canonical PR review marker for `(pr, headOid)`.
 * @param {string | number} pr
 * @param {string} headOid
 * @returns {string}
 */
function reviewMarker(pr, headOid) {
  return `<!-- loopx-flow:review:${Number(pr)}@${String(headOid || '').toLowerCase()} -->`;
}

/**
 * Extract all valid JSON object payloads for `<!-- <prefix>: {...} -->` outside protected code
 * ranges, using balanced JSON scanning and strict duplicate-key rejection.
 * @param {unknown} body
 * @param {string} prefix
 * @returns {Array<Record<string, any>>}
 */
function extractAllHtmlCommentJson(body, prefix) {
  const raw = String(body || '');
  const ranges = protectedCodeRanges(raw);
  const escapedPrefix = String(prefix || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<!--\\s*${escapedPrefix}:\\s*`, 'g');
  /** @type {Array<Record<string, any>>} */
  const out = [];
  let m;
  while ((m = openRe.exec(raw)) !== null) {
    if (ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const braceStart = m.index + m[0].length;
    const end = findJsonObjectEnd(raw, braceStart);
    if (end === -1) continue;
    openRe.lastIndex = end + 1;
    if (!/^\s*-->/.test(raw.slice(end + 1))) continue;
    try {
      const jsonText = raw.slice(braceStart, end + 1);
      assertJsonNoDuplicateKeys(jsonText);
      const parsed = JSON.parse(jsonText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch (_) { /* fail-closed: ignore malformed JSON or duplicate keys */ }
  }
  return out;
}

/**
 * Extract the last valid JSON payload from `<!-- <prefix>: {...} -->` outside protected code.
 * @param {string} body
 * @param {string} prefix
 * @returns {Record<string, any> | null}
 */
function extractHtmlCommentJson(body, prefix) {
  const all = extractAllHtmlCommentJson(body, prefix);
  return all.length ? all[all.length - 1] : null;
}

/**
 * Extract all `<!-- loopx-impact: {...} -->` markers from PR body.
 * @param {string} body
 * @returns {Array<Record<string, any>>}
 */
function extractAllImpactMarkers(body) {
  return extractAllHtmlCommentJson(body, 'loopx-impact');
}

/**
 * Extract PR marker by kind (`meta` | `impact` | `topic` | `program`).
 * @param {string} body
 * @param {string} kind
 * @param {string} [issueFilter]
 * @returns {{ ok: boolean, marker: Record<string, any> | null, duplicate?: boolean }}
 */
function prMarkerFromBody(body, kind, issueFilter) {
  if (kind === 'impact') {
    const all = extractAllImpactMarkers(body);
    const filtered = issueFilter
      ? all.filter((m) => String(m.issue ?? '') === String(issueFilter))
      : all;
    if (filtered.length > 1) return { ok: false, marker: null, duplicate: true };
    return { ok: true, marker: filtered[0] || null };
  }
  /** @type {Record<string, string>} */
  const map = {
    meta: 'loopx-meta',
    topic: 'loopx-topic',
    program: 'loopx-pr-program',
  };
  const prefix = map[kind] || kind;
  return { ok: true, marker: extractHtmlCommentJson(body, prefix) };
}

/**
 * @param {string} body
 * @returns {{ meta: Record<string, any> | null, impact: Record<string, any> | null, topic: Record<string, any> | null }}
 */
function parsePrBodyMarkers(body) {
  return {
    meta: extractHtmlCommentJson(body, 'loopx-meta'),
    impact: extractHtmlCommentJson(body, 'loopx-impact'),
    topic: extractHtmlCommentJson(body, 'loopx-topic'),
  };
}

module.exports = {
  protectedCodeRanges,
  stripFencedCodeBlocks,
  stripProtectedCode,
  unwrapFencedCode,
  findJsonObjectEnd,
  assertJsonNoDuplicateKeys,
  encodeMarkerJson,
  reviewMarker,
  extractAllHtmlCommentJson,
  extractHtmlCommentJson,
  extractAllImpactMarkers,
  prMarkerFromBody,
  parsePrBodyMarkers,
};
