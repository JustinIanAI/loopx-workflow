// @ts-check
'use strict';

/**
 * Zero-I/O path normalization, glob-to-RegExp compilation, and scope coverage matcher.
 * Shared by `lib/write-scope-guard.js` and `lib/review-governance.js`.
 */

/**
 * Normalize a relative repo path or scope pattern (POSIX slashes, no leading `./`).
 * @param {string} raw
 * @returns {string}
 */
function normalizePath(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Compile a glob scope pattern (`*`, `**`, `**\/`) into an anchored RegExp.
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
  try {
    return new RegExp('^' + re + '$');
  } catch (_) {
    return null;
  }
}

/**
 * Check whether a single path segment pattern is covered by a contract segment pattern.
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
  // 两端探针测试：确保 sliceSeg 展开后的任意合法名称都在 contractSeg 覆盖内，且 contractSeg 通配范围不窄于 sliceSeg
  const probeA = sliceSeg.replace(/\*/g, 'a');
  const probeB = sliceSeg.replace(/\*/g, 'zz_probe_99');
  const probeEmpty = sliceSeg.replace(/\*/g, '');
  return re.test(probeA) && re.test(probeB) && re.test(probeEmpty);
}

/**
 * Check whether `rawSlice` is fully covered by `rawContract`.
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

  // 具体路径（无通配符）直接走正则匹配
  if (!slice.includes('*')) {
    const re = scopeToRegExp(contract);
    return Boolean(re && re.test(slice));
  }

  // slice 含 `**` 时，若 contract 自身不含 `**`，不可能覆盖任意深度
  if (slice.includes('**') && !contract.includes('**')) {
    return false;
  }

  // 含 `/**/` 的情况：若两侧都不含 `**`，按路径段逐段校验
  if (!slice.includes('**') && !contract.includes('**')) {
    const sParts = slice.split('/');
    const cParts = contract.split('/');
    if (sParts.length !== cParts.length) return false;
    return sParts.every((seg, idx) => segmentCoveredBy(seg, cParts[idx]));
  }

  // contract 含 `**` 且 slice 也含通配符：用多层探针路径校验，且要求 contract 静态前缀是 slice 前缀
  const contractStaticPrefix = contract.split('*')[0];
  const sliceStaticPrefix = slice.split('*')[0];
  if (contractStaticPrefix && !sliceStaticPrefix.startsWith(contractStaticPrefix)) {
    return false;
  }
  const re = scopeToRegExp(contract);
  if (!re) return false;
  const probeShallow = slice.replace(/\*\*/g, 'a').replace(/\*/g, 'x');
  const probeDeep = slice.replace(/\*\*/g, 'a/b/c').replace(/\*/g, 'yy_99');
  return re.test(probeShallow) && re.test(probeDeep);
}

module.exports = {
  normalizePath,
  scopeToRegExp,
  segmentCoveredBy,
  isScopeCoveredBy,
};
