// @ts-check
'use strict';

/**
 * Read-only L2/L3 external attestation consumer (ADR-0034 Goal 3 Amendment / REQ-EVIDENCE-2).
 *
 * Strictly read-only: reads optional config/receipt/mount files and delegates
 * all schema, four-identity, and leak checks to `lib/domain/attestation.js`.
 * Never writes into `loopx-verify-trees` or mutates any mount path.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  validatePrivateMount,
  validateHeldOutAttestation,
  exportRedactedScenarios,
} = require('../domain/attestation');

/** @param {string} filePath */
function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return { ok: true, data: JSON.parse(raw), error: '' };
  } catch (err) {
    return { ok: false, data: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Read optional `attestation` config block from `loopx-workflow.config.json`.
 * @param {string} projectRoot
 * @returns {Record<string, any> | null}
 */
function loadAttestationConfig(projectRoot) {
  if (!projectRoot) return null;
  const cfgPath = path.join(projectRoot, 'loopx-workflow.config.json');
  if (!fs.existsSync(cfgPath)) return null;
  const parsed = readJsonFile(cfgPath);
  if (!parsed.ok || !parsed.data || typeof parsed.data !== 'object') return null;
  const block = parsed.data.attestation;
  return block && typeof block === 'object' && !Array.isArray(block) ? block : null;
}

/**
 * Resolve path relative to projectRoot without writing anything.
 * @param {string} projectRoot
 * @param {string} rawPath
 * @returns {string}
 */
function resolveReadPath(projectRoot, rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  return path.isAbsolute(s) ? s : path.resolve(projectRoot || process.cwd(), s);
}

/**
 * Evaluate optional L2/L3 external attestation gate for doctor / close / release-approve.
 *
 * When not configured (no config block, no env, no explicit path, not required):
 * returns `{ configured: false, required: false, ok: true, status: 'not_configured' }`.
 * When configured or required: fail-closed on missing/invalid/mismatched/leaked receipt or mount.
 *
 * @param {{
 *   projectRoot?: string,
 *   env?: NodeJS.ProcessEnv,
 *   receiptPath?: string,
 *   mountPath?: string,
 *   required?: boolean,
 *   expectedRepo?: string,
 *   expectedRepoSha?: string,
 *   expectedCoreVersion?: string,
 *   expectedVerifyTreeVersion?: string,
 *   allowedIssuers?: string[],
 * }} [opts]
 */
function evaluateAttestationGate(opts = {}) {
  const projectRoot = opts.projectRoot || process.cwd();
  const env = opts.env || process.env;
  const cfg = loadAttestationConfig(projectRoot) || {};

  const required = Boolean(opts.required || cfg.required === true);
  const rawReceipt = opts.receiptPath || env.LOOPX_ATTESTATION_PATH || cfg.receipt_path || '';
  const rawMount = opts.mountPath || env.LOOPX_PRIVATE_MOUNT_PATH || cfg.mount_path || '';
  const configured = Boolean(required || rawReceipt || rawMount);

  if (!configured) {
    return {
      configured: false,
      required: false,
      ok: true,
      status: 'not_configured',
      errors: [],
      identities: null,
      mount: null,
      redactedScenarios: null,
      receiptPath: '',
    };
  }

  /** @type {string[]} */
  const errors = [];
  let mountResult = null;
  let effectiveReceipt = rawReceipt;
  let expectedTreeVersion = opts.expectedVerifyTreeVersion || cfg.expected_verify_tree_version || '';

  if (rawMount) {
    const absMount = resolveReadPath(projectRoot, rawMount);
    if (!fs.existsSync(absMount)) {
      errors.push(`MOUNT_MISSING: 找不到只读挂载描述文件 ${rawMount}`);
    } else {
      const mRead = readJsonFile(absMount);
      if (!mRead.ok) {
        errors.push(`MOUNT_READ_ERROR: 无法解析挂载描述 ${rawMount}: ${mRead.error}`);
      } else {
        mountResult = validatePrivateMount(mRead.data, { expectedVerifyTreeVersion: expectedTreeVersion || undefined });
        if (!mountResult.ok) {
          errors.push(...mountResult.errors);
        } else {
          if (!expectedTreeVersion && mountResult.verify_tree_version) {
            expectedTreeVersion = mountResult.verify_tree_version;
          }
          if (!effectiveReceipt && mRead.data.attestation_path) {
            effectiveReceipt = String(mRead.data.attestation_path);
          }
        }
      }
    }
  }

  if (!effectiveReceipt) {
    errors.push('ATTESTATION_MISSING: 已启用外部回执门禁但未提供 receipt_path / LOOPX_ATTESTATION_PATH');
    return {
      configured: true,
      required,
      ok: false,
      status: 'failed',
      errors,
      identities: null,
      mount: mountResult,
      redactedScenarios: null,
      receiptPath: '',
    };
  }

  const absReceipt = resolveReadPath(projectRoot, effectiveReceipt);
  if (!fs.existsSync(absReceipt)) {
    errors.push(`ATTESTATION_MISSING: 回执文件不存在 ${effectiveReceipt}`);
    return {
      configured: true,
      required,
      ok: false,
      status: 'failed',
      errors,
      identities: null,
      mount: mountResult,
      redactedScenarios: null,
      receiptPath: absReceipt,
    };
  }

  const rRead = readJsonFile(absReceipt);
  if (!rRead.ok) {
    errors.push(`ATTESTATION_READ_ERROR: 回执 JSON 解析失败: ${rRead.error}`);
    return {
      configured: true,
      required,
      ok: false,
      status: 'failed',
      errors,
      identities: null,
      mount: mountResult,
      redactedScenarios: null,
      receiptPath: absReceipt,
    };
  }

  const expected = {
    expectedRepo: opts.expectedRepo || cfg.business_repo || undefined,
    expectedRepoSha: opts.expectedRepoSha || undefined,
    expectedCoreVersion: opts.expectedCoreVersion || undefined,
    expectedVerifyTreeVersion: expectedTreeVersion || undefined,
    allowedIssuers: Array.isArray(opts.allowedIssuers)
      ? opts.allowedIssuers
      : (Array.isArray(cfg.allowed_issuers) ? cfg.allowed_issuers : undefined),
  };

  const checked = validateHeldOutAttestation(rRead.data, expected);
  if (!checked.ok) errors.push(...checked.errors);

  const exported = errors.length === 0 ? exportRedactedScenarios(rRead.data, expected) : { ok: false, data: null };

  return {
    configured: true,
    required,
    ok: errors.length === 0,
    status: errors.length === 0 ? 'passed' : 'failed',
    errors,
    identities: checked.identities,
    mount: mountResult,
    redactedScenarios: exported.ok ? exported.data : null,
    receiptPath: absReceipt,
  };
}

module.exports = {
  loadAttestationConfig,
  evaluateAttestationGate,
};
