// @ts-check
'use strict';

/**
 * Zero-I/O pure authorization and marker parsing rules (REQ-GATE-SIGNATURE-1 / REQ-CHECKPOINT-1/2).
 */

/**
 * @param {unknown} login
 * @returns {string}
 */
function normalizeLogin(login) {
  return String(login || '').trim().toLowerCase();
}

/**
 * Strip Markdown fenced code blocks (triple backtick and tilde fences) so quoted examples cannot poison parsers.
 * @param {unknown} text
 * @returns {string}
 */
function stripFencedCodeBlocks(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '');
}

/**
 * Parse semicolon/newline-separated key=value fields, failing closed on duplicate keys.
 * @param {string} body
 * @returns {{ ok: boolean, fields: Record<string, string>, duplicateKey?: string }}
 */
function parseGateCommentFields(body) {
  /** @type {Record<string, string>} */
  const fields = {};
  for (const part of String(body || '').split(/[;\n]/)) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    if (/^[A-Za-z0-9_]+$/.test(k)) {
      if (Object.prototype.hasOwnProperty.call(fields, k)) {
        return { ok: false, fields, duplicateKey: k };
      }
      fields[k] = part.slice(i + 1).trim();
    }
  }
  return { ok: true, fields };
}

/**
 * Match a signed Gate comment in GitHub issue comments JSON array.
 * @param {Array<any>} rows
 * @param {{ marker: string, idMode: string, idLogin: string, selfKey: string, need: Record<string, string> }} opts
 * @returns {string | null}
 */
function matchGateCommentAuthor(rows, opts) {
  const { marker, idMode, idLogin, selfKey, need } = opts;
  const normId = normalizeLogin(idLogin);
  for (const row of Array.isArray(rows) ? rows : []) {
    const login = String((row && row.user && row.user.login) || '').trim();
    const normLogin = normalizeLogin(login);
    const body = stripFencedCodeBlocks(row && row.body);
    if (!login || !body.includes(marker)) continue;
    if (idMode === 'eq' ? normLogin !== normId : normLogin === normId) continue;
    const parsed = parseGateCommentFields(body);
    if (!parsed.ok) continue;
    if (selfKey !== '-' && normalizeLogin(parsed.fields[selfKey]) !== normLogin) continue;
    if (!Object.entries(need).every(([k, v]) => parsed.fields[k] === v)) continue;
    return login;
  }
  return null;
}

/**
 * Mode A review verification (case-insensitive login comparison, exact head match, non-draft).
 * @param {string} prAuthor
 * @param {string} decision
 * @param {string|boolean} isDraft
 * @param {Array<any>} reviews
 * @param {string} head
 * @returns {boolean}
 */
function isModeAReviewOk(prAuthor, decision, isDraft, reviews, head) {
  if (String(isDraft) === 'true' || isDraft === true) return false;
  if (String(decision || '') !== 'APPROVED') return false;
  const normAuthor = normalizeLogin(prAuthor);
  return (Array.isArray(reviews) ? reviews : []).some((r) => (
    normalizeLogin(r && r.author && r.author.login) !== normAuthor
    && String((r && r.commit && r.commit.oid) || (r && r.commit_id) || '') === String(head || '')
    && String((r && r.state) || '').toUpperCase() === 'APPROVED'
  ));
}

/**
 * Find the non-author APPROVED reviewer login for Mode A ADR acceptance.
 * @param {string} prAuthor
 * @param {Array<any>} reviews
 * @param {string} head
 * @returns {string}
 */
function findModeAApproverLogin(prAuthor, reviews, head) {
  const normAuthor = normalizeLogin(prAuthor);
  const hit = (Array.isArray(reviews) ? reviews : []).find((r) => (
    normalizeLogin(r && r.author && r.author.login) !== normAuthor
    && String((r && r.commit && r.commit.oid) || (r && r.commit_id) || '') === String(head || '')
    && String((r && r.state) || '').toUpperCase() === 'APPROVED'
  ));
  return hit && hit.author && hit.author.login ? String(hit.author.login) : '';
}

module.exports = {
  normalizeLogin,
  stripFencedCodeBlocks,
  parseGateCommentFields,
  matchGateCommentAuthor,
  isModeAReviewOk,
  findModeAApproverLogin,
};
