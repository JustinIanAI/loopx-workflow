// @ts-check
'use strict';

/**
 * Zero-I/O HTML comment marker parser & builder (loopx-meta, loopx-impact, loopx-topic, pr-program).
 */

/**
 * Extract JSON payload from `<!-- <prefix>: {...} -->` outside fenced code blocks.
 * @param {string} body
 * @param {string} prefix
 * @returns {Record<string, any> | null}
 */
function extractHtmlCommentJson(body, prefix) {
  const clean = String(body || '').replace(/```[\s\S]*?```/g, '');
  const re = new RegExp(`<!--\\s*${prefix}:\\s*(\\{[\\s\\S]*?\\})\\s*-->`, 'g');
  let m;
  let last = null;
  while ((m = re.exec(clean)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) last = parsed;
    } catch (_) {}
  }
  return last;
}

/**
 * Extract all `<!-- loopx-impact: {...} -->` markers from PR body.
 * @param {string} body
 * @returns {Array<Record<string, any>>}
 */
function extractAllImpactMarkers(body) {
  const clean = String(body || '').replace(/```[\s\S]*?```/g, '');
  const re = /<!--\s*loopx-impact:\s*(\{[\s\S]*?\})\s*-->/g;
  /** @type {Array<Record<string, any>>} */
  const out = [];
  let m;
  while ((m = re.exec(clean)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch (_) {}
  }
  return out;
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
  extractHtmlCommentJson,
  extractAllImpactMarkers,
  prMarkerFromBody,
  parsePrBodyMarkers,
};
