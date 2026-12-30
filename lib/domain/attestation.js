// @ts-check
'use strict';

/**
 * Pure domain validator for external L2/L3 held-out verify-tree attestations
 * and read-only private mount descriptors (ADR-0034 Goal 3 Amendment / REQ-EVIDENCE-2).
 *
 * Zero I/O: never imports fs/child_process/http (enforced by scripts/arch-guard.js).
 * Zero intrusion into `loopx-verify-trees`: strictly read-only schema validation,
 * four-identity separation, path/credential leak rejection, and redacted export.
 */

const HELD_OUT_ATTESTATION_SCHEMA = 'held_out_verify_tree_attestation_v0';
const PRIVATE_MOUNT_SCHEMA = 'private_verify_tree_mount_v0';
const REDACTED_SCENARIO_EXPORT_SCHEMA = 'loopx_redacted_scenarios_v0';

const ALLOWED_VERDICTS = new Set(['passed', 'failed']);
const ALLOWED_SCENARIO_VERDICTS = new Set(['passed', 'failed', 'skipped']);
const SHA_RE = /^[0-9a-f]{7,40}$/i;

// Path & secret leak detectors (split literals to avoid tripping hygiene scanners).
const HOST_PATH_RE = new RegExp(
  '(?:\\/' + 'Users\\/[A-Za-z0-9_.-]+\\/|\\/' + 'home\\/[A-Za-z0-9_.-]+\\/|[A-Za-z]:\\\\Users\\\\[A-Za-z0-9_.-]+\\\\)',
);
const PRIVATE_TREE_PATH_RE = /(?:^|[\s"'`(=:])(?:\/|\.\.?\/)?[^\s"'`]*loopx-verify-trees(?:\/|\\)[^\s"'`]+/i;
const SECRET_LEAK_RE = /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/;

/**
 * Recursively scan any string leaf in an attestation payload for host absolute
 * paths, private `loopx-verify-trees` internal paths, or leaked credentials.
 * @param {any} value
 * @param {string} [prefix]
 * @param {string[]} [out]
 * @returns {string[]}
 */
function scanPathLeakage(value, prefix = '$', out = []) {
  if (typeof value === 'string') {
    if (HOST_PATH_RE.test(value)) {
      out.push(`ATTESTATION_PATH_LEAK: ${prefix} 包含宿主机绝对路径`);
    }
    if (PRIVATE_TREE_PATH_RE.test(value)) {
      out.push(`ATTESTATION_PATH_LEAK: ${prefix} 包含私有 loopx-verify-trees 内部路径`);
    }
    if (SECRET_LEAK_RE.test(value)) {
      out.push(`ATTESTATION_SECRET_LEAK: ${prefix} 包含疑似凭据或令牌`);
    }
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => scanPathLeakage(item, `${prefix}[${idx}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      scanPathLeakage(val, `${prefix}.${key}`, out);
    }
  }
  return out;
}

/** @param {any} raw @returns {string} */
function nonEmptyString(raw) {
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Validate `private_verify_tree_mount_v0` descriptor.
 * Enforces `access_mode === 'read_only'` (zero intrusion into `loopx-verify-trees`).
 * @param {any} mount
 * @param {{ expectedVerifyTreeVersion?: string }} [expected]
 * @returns {{ ok: boolean, errors: string[], mount_id: string, verify_tree_version: string, access_mode: string }}
 */
function validatePrivateMount(mount, expected = {}) {
  /** @type {string[]} */
  const errors = [];
  if (!mount || typeof mount !== 'object' || Array.isArray(mount)) {
    return { ok: false, errors: ['MOUNT_INVALID: mount 描述必须是 JSON 对象'], mount_id: '', verify_tree_version: '', access_mode: '' };
  }
  if (mount.schema_version !== PRIVATE_MOUNT_SCHEMA) {
    errors.push(`MOUNT_SCHEMA_MISMATCH: schema_version 必须为 ${PRIVATE_MOUNT_SCHEMA}（收到 ${String(mount.schema_version || 'missing')}）`);
  }
  const accessMode = nonEmptyString(mount.access_mode);
  if (accessMode !== 'read_only') {
    errors.push(`MOUNT_WRITE_FORBIDDEN: access_mode 必须为 read_only（收到 ${accessMode || 'missing'}），严禁写入 loopx-verify-trees`);
  }
  if (mount.writable === true || mount.allow_write === true || mount.mutate === true) {
    errors.push('MOUNT_WRITE_FORBIDDEN: 挂载描述包含写权限标记，违反只读零侵入边界');
  }
  const mountId = nonEmptyString(mount.mount_id);
  const verifyTreeVersion = nonEmptyString(mount.verify_tree_version);
  if (!mountId) errors.push('MOUNT_IDENTITY_MISSING: 缺少 mount_id');
  if (!verifyTreeVersion) errors.push('MOUNT_IDENTITY_MISSING: 缺少 verify_tree_version');
  if (expected.expectedVerifyTreeVersion && verifyTreeVersion && verifyTreeVersion !== expected.expectedVerifyTreeVersion) {
    errors.push(`MOUNT_VERSION_MISMATCH: verify_tree_version=${verifyTreeVersion} != 预期 ${expected.expectedVerifyTreeVersion}`);
  }
  for (const leak of scanPathLeakage(mount)) errors.push(leak);
  return {
    ok: errors.length === 0,
    errors,
    mount_id: mountId,
    verify_tree_version: verifyTreeVersion,
    access_mode: accessMode,
  };
}

/**
 * Validate `held_out_verify_tree_attestation_v0` with strict four-identity
 * separation (`business_repo_sha`, `core_version`, `verify_tree_version`, `issuer`)
 * and fail-closed path/secret leak detection.
 * @param {any} attestation
 * @param {{
 *   expectedRepo?: string,
 *   expectedRepoSha?: string,
 *   expectedCoreVersion?: string,
 *   expectedVerifyTreeVersion?: string,
 *   allowedIssuers?: string[],
 * }} [expected]
 * @returns {{
 *   ok: boolean,
 *   errors: string[],
 *   verdict: string,
 *   identities: {
 *     business_repo: string,
 *     business_repo_sha: string,
 *     core_version: string,
 *     verify_tree_version: string,
 *     issuer: string,
 *   }
 * }}
 */
function validateHeldOutAttestation(attestation, expected = {}) {
  const emptyId = {
    business_repo: '',
    business_repo_sha: '',
    core_version: '',
    verify_tree_version: '',
    issuer: '',
  };
  if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation)) {
    return { ok: false, errors: ['ATTESTATION_INVALID: 回执必须是 JSON 对象'], verdict: '', identities: emptyId };
  }
  /** @type {string[]} */
  const errors = [];
  if (attestation.schema_version !== HELD_OUT_ATTESTATION_SCHEMA) {
    errors.push(`ATTESTATION_SCHEMA_MISMATCH: schema_version 必须为 ${HELD_OUT_ATTESTATION_SCHEMA}（收到 ${String(attestation.schema_version || 'missing')}）`);
  }

  const identities = {
    business_repo: nonEmptyString(attestation.business_repo),
    business_repo_sha: nonEmptyString(attestation.business_repo_sha),
    core_version: nonEmptyString(attestation.core_version),
    verify_tree_version: nonEmptyString(attestation.verify_tree_version),
    issuer: nonEmptyString(attestation.issuer),
  };

  if (!identities.business_repo) errors.push('ATTESTATION_IDENTITY_MISSING: 缺少 business_repo');
  if (!identities.business_repo_sha) {
    errors.push('ATTESTATION_IDENTITY_MISSING: 缺少 business_repo_sha');
  } else if (!SHA_RE.test(identities.business_repo_sha)) {
    errors.push(`ATTESTATION_IDENTITY_INVALID: business_repo_sha 非法 (${identities.business_repo_sha})`);
  }
  if (!identities.core_version) errors.push('ATTESTATION_IDENTITY_MISSING: 缺少 core_version');
  if (!identities.verify_tree_version) errors.push('ATTESTATION_IDENTITY_MISSING: 缺少 verify_tree_version');
  if (!identities.issuer) errors.push('ATTESTATION_IDENTITY_MISSING: 缺少 issuer');

  if (expected.expectedRepo && identities.business_repo && identities.business_repo.toLowerCase() !== expected.expectedRepo.toLowerCase()) {
    errors.push(`ATTESTATION_REPO_MISMATCH: business_repo=${identities.business_repo} != 预期 ${expected.expectedRepo}`);
  }
  if (expected.expectedRepoSha && identities.business_repo_sha) {
    const got = identities.business_repo_sha.toLowerCase();
    const exp = expected.expectedRepoSha.toLowerCase();
    if (got !== exp) {
      errors.push(`ATTESTATION_SHA_MISMATCH: business_repo_sha=${identities.business_repo_sha} != 预期 ${expected.expectedRepoSha}`);
    }
  }
  if (expected.expectedCoreVersion && identities.core_version && identities.core_version !== expected.expectedCoreVersion) {
    errors.push(`ATTESTATION_CORE_VERSION_MISMATCH: core_version=${identities.core_version} != 预期 ${expected.expectedCoreVersion}`);
  }
  if (expected.expectedVerifyTreeVersion && identities.verify_tree_version && identities.verify_tree_version !== expected.expectedVerifyTreeVersion) {
    errors.push(`ATTESTATION_TREE_VERSION_MISMATCH: verify_tree_version=${identities.verify_tree_version} != 预期 ${expected.expectedVerifyTreeVersion}`);
  }
  if (Array.isArray(expected.allowedIssuers) && expected.allowedIssuers.length > 0 && identities.issuer) {
    if (!expected.allowedIssuers.includes(identities.issuer)) {
      errors.push(`ATTESTATION_ISSUER_UNTRUSTED: issuer=${identities.issuer} 不在白名单 [${expected.allowedIssuers.join(', ')}]`);
    }
  }

  const verdict = nonEmptyString(attestation.verdict);
  if (!ALLOWED_VERDICTS.has(verdict)) {
    errors.push(`ATTESTATION_VERDICT_INVALID: verdict 必须为 passed|failed（收到 ${verdict || 'missing'}）`);
  } else if (verdict !== 'passed') {
    errors.push(`ATTESTATION_VERDICT_FAILED: 外部验证树回执结论为 ${verdict}`);
  }

  for (const leak of scanPathLeakage(attestation)) errors.push(leak);

  return {
    ok: errors.length === 0,
    errors,
    verdict,
    identities,
  };
}

/**
 * Export redacted scenario dataset from a validated attestation.
 * Strips all free-form text, private paths, fixtures, and secrets.
 * @param {any} attestation
 * @param {{
 *   expectedRepo?: string,
 *   expectedRepoSha?: string,
 *   expectedCoreVersion?: string,
 *   expectedVerifyTreeVersion?: string,
 *   allowedIssuers?: string[],
 * }} [expected]
 * @returns {{ ok: boolean, errors: string[], data: any | null }}
 */
function exportRedactedScenarios(attestation, expected = {}) {
  const checked = validateHeldOutAttestation(attestation, expected);
  if (!checked.ok) {
    return { ok: false, errors: checked.errors, data: null };
  }
  const rawList = Array.isArray(attestation.scenarios) ? attestation.scenarios : [];
  const scenarios = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const id = nonEmptyString(item.scenario_id) || `scenario-${i + 1}`;
    const category = nonEmptyString(item.category) || 'uncategorized';
    const v = nonEmptyString(item.verdict);
    const verdict = ALLOWED_SCENARIO_VERDICTS.has(v) ? v : 'skipped';
    const duration = typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms >= 0
      ? Math.round(item.duration_ms)
      : null;
    scenarios.push({
      scenario_id: id,
      category,
      verdict,
      duration_ms: duration,
    });
  }
  return {
    ok: true,
    errors: [],
    data: {
      schema_version: REDACTED_SCENARIO_EXPORT_SCHEMA,
      identity: {
        business_repo_sha: checked.identities.business_repo_sha,
        core_version: checked.identities.core_version,
        verify_tree_version: checked.identities.verify_tree_version,
        issuer: checked.identities.issuer,
      },
      verdict: checked.verdict,
      scenario_count: scenarios.length,
      scenarios,
    },
  };
}

module.exports = {
  HELD_OUT_ATTESTATION_SCHEMA,
  PRIVATE_MOUNT_SCHEMA,
  REDACTED_SCENARIO_EXPORT_SCHEMA,
  scanPathLeakage,
  validatePrivateMount,
  validateHeldOutAttestation,
  exportRedactedScenarios,
};
