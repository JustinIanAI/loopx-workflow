// @ts-check
'use strict';

/**
 * Zero-I/O low-level HTML comment marker parser, JSON validator, encoder, and Markdown code-fence guards.
 * Public callers should import from `lib/domain/markers.js`.
 */

const MARKER_ESCAPE_IN_STRING = new Set(['<', '>', '`', '{', '}']);

/**
 * Compute fenced code block ranges using CommonMark fence length/character/indentation rules
 * (0-3 leading spaces, 3+ backticks or tildes; closing fence must use 0-3 leading spaces,
 * same char, length >= opening, and only optional whitespace; unclosed fences extend to EOF).
 * @param {string} src
 * @returns {Array<[number, number]>}
 */
function fencedCodeRanges(src) {
  /** @type {Array<[number, number]>} */
  const ranges = [];
  /** @type {{ char: string, len: number, start: number } | null} */
  let open = null;
  let pos = 0;
  while (pos <= src.length) {
    const nl = src.indexOf('\n', pos);
    const lineEnd = nl === -1 ? src.length : nl;
    const rawLine = src.slice(pos, lineEnd);
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!open) {
      const m = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (m) {
        const ch = m[1][0];
        if (ch !== '`' || !m[2].includes('`')) open = { char: ch, len: m[1].length, start: pos };
      }
    } else {
      const closeRe = open.char === '`' ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/;
      const m = closeRe.exec(line);
      if (m && m[1].length >= open.len) {
        ranges.push([open.start, lineEnd]);
        open = null;
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (open) ranges.push([open.start, src.length]);
  return ranges;
}

/**
 * Remove sorted or unsorted half-open `[start, end)` ranges from `src`.
 * @param {string} src
 * @param {Array<[number, number]>} ranges
 * @returns {string}
 */
function stripRanges(src, ranges) {
  if (!ranges.length) return src;
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of sorted) {
    if (start > cursor) out += src.slice(cursor, start);
    if (end > cursor) cursor = end;
  }
  if (cursor < src.length) out += src.slice(cursor);
  return out;
}

/**
 * Compute protected Markdown code ranges (closed 3+ backtick/tilde fences, unclosed fences to EOF,
 * and CommonMark backtick-run inline code spans).
 * Unpaired isolated backticks are treated as literals so they cannot swallow real markers.
 * @param {unknown} text
 * @returns {Array<[number, number]>}
 */
function protectedCodeRanges(text) {
  const src = String(text || '');
  const ranges = fencedCodeRanges(src);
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
 * Strip Markdown fenced code blocks (3+ backticks and tildes, including unclosed fences to EOF).
 * @param {unknown} text
 * @returns {string}
 */
function stripFencedCodeBlocks(text) {
  const src = String(text || '');
  return stripRanges(src, fencedCodeRanges(src))
    .replace(/`{3,}[^`\n]*?`{3,}|~{3,}[^~\n]*?~{3,}/g, '');
}

/**
 * Strip all protected code ranges (fenced blocks, unclosed fences, and inline code spans).
 * @param {unknown} text
 * @returns {string}
 */
function stripProtectedCode(text) {
  const src = String(text || '');
  return stripRanges(src, protectedCodeRanges(src));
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
 * Inspect all `<!-- <prefix>: ... -->` HTML comment markers outside protected code ranges,
 * returning both valid parsed objects and explicit failure entries for malformed JSON,
 * non-object payloads, trailing garbage, or duplicate keys.
 * @param {unknown} body
 * @param {string} prefix
 * @returns {Array<{ ok: true, value: Record<string, any>, reason?: string } | { ok: false, value?: undefined, reason: string }>}
 */
function inspectHtmlCommentJson(body, prefix) {
  const raw = String(body || '');
  const ranges = protectedCodeRanges(raw);
  const escapedPrefix = String(prefix || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<!--\\s*${escapedPrefix}:\\s*`, 'g');
  /** @type {Array<{ ok: true, value: Record<string, any>, reason?: string } | { ok: false, value?: undefined, reason: string }>} */
  const out = [];
  let m;
  while ((m = openRe.exec(raw)) !== null) {
    if (ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const payloadStart = m.index + m[0].length;
    const end = findJsonObjectEnd(raw, payloadStart);
    if (end !== -1 && /^\s*-->/.test(raw.slice(end + 1))) {
      openRe.lastIndex = end + 1;
      try {
        const jsonText = raw.slice(payloadStart, end + 1);
        assertJsonNoDuplicateKeys(jsonText);
        const parsed = JSON.parse(jsonText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push({ ok: true, value: parsed });
        else out.push({ ok: false, reason: 'not_object' });
      } catch (err) {
        out.push({ ok: false, reason: err instanceof Error ? err.message : 'invalid_json' });
      }
      continue;
    }
    const closeIdx = raw.indexOf('-->', payloadStart);
    if (closeIdx === -1) continue;
    openRe.lastIndex = closeIdx + 3;
    out.push({ ok: false, reason: 'invalid_json' });
  }
  return out;
}

/**
 * Extract all valid JSON object payloads for `<!-- <prefix>: {...} -->` outside protected code
 * ranges, using balanced JSON scanning and strict duplicate-key rejection.
 * @param {unknown} body
 * @param {string} prefix
 * @returns {Array<Record<string, any>>}
 */
function extractAllHtmlCommentJson(body, prefix) {
  /** @type {Array<Record<string, any>>} */
  const out = [];
  for (const entry of inspectHtmlCommentJson(body, prefix)) {
    if (entry.ok) out.push(entry.value);
  }
  return out;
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
  inspectHtmlCommentJson,
  extractAllHtmlCommentJson,
};
