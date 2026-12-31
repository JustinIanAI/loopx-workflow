// @ts-check
'use strict';

/**
 * Shared feature name validation and directory containment helpers (CWE-22 guard).
 */
const path = require('node:path');

const FEATURE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Feature 名必须是单一安全路径段：只允许字母数字开头，后续字母数字/._-，
 * 且禁止 `.`、`..` 与任何 `..` 子串，避免 `../` 目录穿越写入。
 * @param {string} feature
 * @returns {boolean}
 */
function isSafeFeatureName(feature) {
  const name = String(feature || '');
  if (!FEATURE_NAME_RE.test(name)) return false;
  if (name === '.' || name === '..' || name.includes('..')) return false;
  return true;
}

/**
 * 校验 feature 名称为单一安全路径段，并确保解析结果严格位于 baseDir 目录内。
 * @param {string} baseDir
 * @param {string} feature
 * @param {string} [suffix]
 * @param {new (message: string, exitCode?: number) => Error} [ErrorCtor]
 * @returns {string}
 */
function resolveContainedFeaturePath(baseDir, feature, suffix = '', ErrorCtor) {
  const Fail = ErrorCtor || require('./workflows/runtime').FlowFailure;
  if (!isSafeFeatureName(feature)) {
    throw new Fail(
      `[-] [FAIL-CLOSED] 非法特性名称 ${JSON.stringify(feature)}（只允许单一安全路径段，禁止 ../、/、\\、.、..）`,
    );
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, `${feature}${suffix}`);
  const expectedPrefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
  if (!resolvedTarget.startsWith(expectedPrefix)) {
    throw new Fail(`[-] [FAIL-CLOSED] 特性路径越界（超出允许目录 ${resolvedBase}）: ${JSON.stringify(feature)}`);
  }
  return resolvedTarget;
}

module.exports = {
  FEATURE_NAME_RE,
  isSafeFeatureName,
  resolveContainedFeaturePath,
};
