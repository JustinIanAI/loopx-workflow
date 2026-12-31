// @ts-check
'use strict';

/**
 * Zero-I/O canonical HTML comment marker parser, encoder, and Markdown code-fence guards
 * (loopx-meta, loopx-impact, loopx-topic, loopx-pr-program, loopx-review-findings, loopx-review-verify).
 */

/**
 * Extract the last valid JSON payload from `<!-- <prefix>: {...} -->` outside protected code.
 * @param {string} body
 * @param {string} prefix
 * @returns {Record<string, any> | null}
 */
function extractHtmlCommentJson(body, prefix) {
  const all = require('./marker-primitives').extractAllHtmlCommentJson(body, prefix);
  return all.length ? all[all.length - 1] : null;
}

/**
 * Extract all `<!-- loopx-impact: {...} -->` markers from PR body.
 * @param {string} body
 * @returns {Array<Record<string, any>>}
 */
function extractAllImpactMarkers(body) {
  return require('./marker-primitives').extractAllHtmlCommentJson(body, 'loopx-impact');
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
    const filtered = issueFilter ? all.filter((m) => String(m.issue ?? '') === String(issueFilter)) : all;
    if (filtered.length > 1) return { ok: false, marker: null, duplicate: true };
    return { ok: true, marker: filtered[0] || null };
  }
  /** @type {Record<string, string>} */
  const map = { meta: 'loopx-meta', topic: 'loopx-topic', program: 'loopx-pr-program' };
  return { ok: true, marker: extractHtmlCommentJson(body, map[kind] || kind) };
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
  ...require('./marker-primitives'),
  extractHtmlCommentJson,
  extractAllImpactMarkers,
  prMarkerFromBody,
  parsePrBodyMarkers,
};
