// @ts-check
'use strict';

/**
 * Zero-I/O canonical path normalization and three-probe write-scope glob coverage matcher.
 * Shared by `lib/write-scope-guard.js`, `lib/review-governance.js`, and `lib/domain/impact-policy.js`.
 */

/**
 * Normalize a relative repository path (convert backslashes, collapse duplicate
 * slashes, strip repeated leading `./` prefixes) and fail closed (`''`) on
 * absolute paths, NUL bytes, or any `.` / `..` path segment.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizePath(raw) {
  let s = String(raw ?? '').trim().replace(/\\/g, '/');
  if (!s || s.includes('\0') || s.startsWith('/')) return '';
  s = s.replace(/\/+/g, '/').replace(/^(?:\.\/)+/, '');
  return !s || /(?:^|\/)\.\.?(?:\/|$)/.test(s) ? '' : s;
}

/**
 * Compile a normalized write-scope glob into a full-match RegExp.
 * @param {string} scope
 * @returns {RegExp | null}
 */
function scopeToRegExp(scope) {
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

/**
 * Verify all paths match at least one allowed glob scope.
 * @param {string[]} paths
 * @param {string[]} scopes
 * @returns {{ ok: boolean, violations: string[] }}
 */
function matchScopes(paths, scopes) {
  const patterns = (scopes || []).map(scopeToRegExp).filter((re) => re !== null);
  /** @type {string[]} */
  const violations = [];
  for (const raw of paths || []) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const file = normalizePath(trimmed);
    if (!file || !patterns.some((re) => re.test(file))) violations.push(file || trimmed);
  }
  return { ok: violations.length === 0, violations };
}

/**
 * Three-probe single-segment glob coverage check (`a`, `zz_probe_99`, and empty string).
 * @param {string} sliceSeg
 * @param {string} contractSeg
 * @returns {boolean}
 */
function segmentCoveredBy(sliceSeg, contractSeg) {
  if (sliceSeg === contractSeg) return true;
  if (contractSeg === '*' || contractSeg === '**') return true;
  if (!contractSeg.includes('*')) return false;
  if (sliceSeg.includes('**')) return false;
  const re = scopeToRegExp(contractSeg);
  if (!re) return false;
  if (!sliceSeg.includes('*')) return re.test(sliceSeg);
  const probeA = sliceSeg.replace(/\*/g, 'a');
  const probeB = sliceSeg.replace(/\*/g, 'zz_probe_99');
  const probeEmpty = sliceSeg.replace(/\*/g, '');
  return re.test(probeA) && re.test(probeB) && re.test(probeEmpty);
}

/**
 * Determine whether `rawSlice` is fully covered by `rawContract` using segment-by-segment
 * three-probe matching (and multi-depth probes for `**`).
 * @param {string} rawSlice
 * @param {string} rawContract
 * @returns {boolean}
 */
function isScopeCoveredBy(rawSlice, rawContract) {
  const slice = normalizePath(rawSlice);
  const contract = normalizePath(rawContract);
  if (!slice || !contract) return false;
  if (slice === contract) return true;
  if (contract === '**') return true;

  if (contract.endsWith('/**')) {
    const prefix = contract.slice(0, -3);
    if (slice === prefix || slice.startsWith(`${prefix}/`)) return true;
  }

  if (!slice.includes('*')) {
    const re = scopeToRegExp(contract);
    return Boolean(re && re.test(slice));
  }

  if (slice.includes('**') && !contract.includes('**')) return false;

  if (!slice.includes('**') && !contract.includes('**')) {
    const sParts = slice.split('/');
    const cParts = contract.split('/');
    if (sParts.length !== cParts.length) return false;
    return sParts.every((seg, idx) => segmentCoveredBy(seg, cParts[idx]));
  }

  const contractStaticPrefix = contract.split('*')[0];
  const sliceStaticPrefix = slice.split('*')[0];
  if (contractStaticPrefix && !sliceStaticPrefix.startsWith(contractStaticPrefix)) return false;
  const re = scopeToRegExp(contract);
  if (!re) return false;
  const probeShallow = slice.replace(/\*\*/g, 'a').replace(/\*/g, 'x');
  const probeDeep = slice.replace(/\*\*/g, 'a/b/c').replace(/\*/g, 'yy_99');
  return re.test(probeShallow) && re.test(probeDeep);
}

/**
 * Verify every declared slice scope is covered by at least one contract scope.
 * @param {string[]} sliceScopes
 * @param {string[]} contractScopes
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkSliceSubset(sliceScopes, contractScopes) {
  const allowed = (contractScopes || []).map(normalizePath).filter(Boolean);
  /** @type {string[]} */
  const violations = [];
  for (const raw of sliceScopes || []) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const item = normalizePath(trimmed);
    if (!item || !allowed.some((c) => isScopeCoveredBy(item, c))) violations.push(item || trimmed);
  }
  return { ok: violations.length === 0, violations };
}

module.exports = { normalizePath, scopeToRegExp, matchScopes, segmentCoveredBy, isScopeCoveredBy, checkSliceSubset };
