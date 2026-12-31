// @ts-check
'use strict';

/**
 * Zero-I/O required GitHub status checks policy (Issue #241).
 * Centralizes validation, default fallback (`Four Gates`), branch-protection
 * comparison and remote CI source-B evaluation.
 */

const DEFAULT_REQUIRED_STATUS_CHECKS = ['Four Gates'];

/** @param {string} s */
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Validate optional `required_status_checks` in `loopx-workflow.config.json`.
 * Omitted (`undefined`) is valid and falls back to `DEFAULT_REQUIRED_STATUS_CHECKS`.
 * @param {any} raw
 * @returns {string}
 */
function validateRequiredStatusChecks(raw) {
  if (raw === undefined) return '';
  if (!Array.isArray(raw) || raw.length === 0) {
    return 'required_status_checks 非法（必须是非空字符串数组）';
  }
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) {
      return 'required_status_checks 非法（每个检查名称必须是非空字符串）';
    }
  }
  return '';
}

/**
 * Normalize `required_status_checks` from a config object.
 * Returns `{ ok: true, custom: boolean, checks: string[] }` or `{ ok: false, error: string }`.
 * @param {any} config
 */
function parseConfiguredStatusChecks(config) {
  if (!config || config.required_status_checks === undefined) {
    return { ok: true, custom: false, checks: [...DEFAULT_REQUIRED_STATUS_CHECKS] };
  }
  const err = validateRequiredStatusChecks(config.required_status_checks);
  if (err) return { ok: false, custom: true, checks: [], error: err };
  const deduped = [...new Set(config.required_status_checks.map((/** @type {string} */ s) => s.trim()))];
  return { ok: true, custom: true, checks: deduped };
}

/**
 * Resolve expected checks from CLI JSON string (or default `['Four Gates']`).
 * @param {string} raw
 * @returns {string[]}
 */
function parseExpectedChecksArg(raw) {
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((x) => typeof x === 'string' && x.trim())) {
        return [...new Set(parsed.map((/** @type {string} */ x) => x.trim()))];
      }
    } catch (_) {}
  }
  return [...DEFAULT_REQUIRED_STATUS_CHECKS];
}

/**
 * Build required status check contexts for `setup-branch-protection.sh --apply`.
 * @param {string} customJson
 * @param {boolean} requireProofFreshness
 * @returns {string[]}
 */
function buildApplyContexts(customJson, requireProofFreshness) {
  let list = [];
  if (customJson && customJson.trim()) {
    try {
      const parsed = JSON.parse(customJson);
      if (Array.isArray(parsed) && parsed.length > 0) list = parsed.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
    } catch (_) {}
  }
  if (list.length === 0) return ['Four Gates', 'Proof Freshness'];
  const out = [...new Set(list)];
  if (requireProofFreshness && !out.includes('Proof Freshness')) out.push('Proof Freshness');
  return out;
}

/**
 * Evaluate required status checks against classic branch protection + rulesets.
 * @param {{
 *   expectedChecks: string[], requiredStatusChecks: any, rulesetChecks: string[],
 *   rulesetStrict?: boolean, strictRulesetChecks?: string[], reasons: string[]
 * }} input
 * @returns {{ contexts: string[], checks: string[] }}
 */
function evaluateProtectionStatusChecks(input) {
  const { expectedChecks, requiredStatusChecks, rulesetChecks, rulesetStrict, strictRulesetChecks, reasons } = input;
  const strictRuleset = Array.isArray(strictRulesetChecks) ? strictRulesetChecks : (rulesetStrict ? rulesetChecks : []);
  /** @type {string[]} */ let contexts = [];
  /** @type {string[]} */ let checks = [];
  if (!requiredStatusChecks || typeof requiredStatusChecks !== 'object') {
    if (!expectedChecks.every((name) => strictRuleset.includes(name))) reasons.push('required_status_checks_missing');
  } else {
    contexts = Array.isArray(requiredStatusChecks.contexts) ? requiredStatusChecks.contexts : [];
    checks = Array.isArray(requiredStatusChecks.checks)
      ? requiredStatusChecks.checks.map((/** @type {any} */ item) => (item && item.context) || '')
      : [];
    const classicStrict = requiredStatusChecks.strict === true; let allStrict = true;
    for (const expected of expectedChecks) {
      const inClassic = contexts.includes(expected) || checks.includes(expected);
      if (!inClassic && !rulesetChecks.includes(expected)) {
        reasons.push(expected === 'Four Gates' ? 'status_check_four_gates_missing' : `status_check_missing:${expected}`);
      }
      if (!(inClassic && classicStrict) && !strictRuleset.includes(expected)) allStrict = false;
    }
    if (!allStrict) reasons.push('status_check_not_strict');
  }
  return { contexts, checks };
}

/**
 * Build remote CI evidence payload for source B in `review.js`.
 * @param {any[]} runs
 * @param {string} headOid
 * @param {any} config
 * @param {(runs: any[], headOid: string, pattern: RegExp) => string} checkRunStateFn
 */
function buildRemoteGateEvidence(runs, headOid, config, checkRunStateFn) {
  const parsed = parseConfiguredStatusChecks(config);
  /** @type {{ head: string, fourGates: string, proofFreshness: string, requiredChecks?: { names: string[], allPassed: boolean } }} */
  const out = {
    head: headOid,
    fourGates: checkRunStateFn(runs, headOid, /^Four Gates/),
    proofFreshness: checkRunStateFn(runs, headOid, /^Proof Freshness/),
  };
  if (parsed.ok && parsed.custom && parsed.checks.length > 0) {
    const allPassed = parsed.checks.every((name) => checkRunStateFn(runs, headOid, new RegExp(`^${escapeRegex(name)}$`)) === 'SUCCESS');
    out.requiredChecks = { names: parsed.checks, allPassed };
  }
  return out;
}

/**
 * Evaluate whether remote CI (source B) vouches for L1 on `currentHead`.
 * @param {any} remote
 * @param {string} currentHead
 */
function isRemoteSourceBPassed(remote, currentHead) {
  const remoteHead = String((remote && remote.head) || '').trim();
  if (!currentHead || !remote || remoteHead.toLowerCase() !== currentHead.toLowerCase()) return false;
  if (remote.requiredChecks && Array.isArray(remote.requiredChecks.names) && remote.requiredChecks.names.length > 0) {
    return remote.requiredChecks.allPassed === true;
  }
  return remote.fourGates === 'SUCCESS' && remote.proofFreshness === 'SUCCESS';
}

/** @param {any} remote */
function remoteSourceBLabel(remote) {
  if (remote && remote.requiredChecks && Array.isArray(remote.requiredChecks.names) && remote.requiredChecks.names.length > 0) {
    return remote.requiredChecks.names.join(' + ');
  }
  return 'Four Gates + Proof Freshness';
}

/**
 * Build a `requiredStatusChecks(ctx, opts)` helper bound to a config reader & error class.
 * @param {(ctx: any, opts?: any) => any} readConfig
 * @param {any} FailureClass
 */
function makeRequiredStatusChecks(readConfig, FailureClass) {
  return function requiredStatusChecks(ctx, opts) {
    const res = parseConfiguredStatusChecks(readConfig(ctx, opts));
    if (!res.ok) throw new FailureClass(`[-] [FAIL-CLOSED] loopx-workflow.config.json 的 ${res.error}`);
    return res.checks;
  };
}

module.exports = {
  DEFAULT_REQUIRED_STATUS_CHECKS,
  validateRequiredStatusChecks,
  parseConfiguredStatusChecks,
  makeRequiredStatusChecks,
  parseExpectedChecksArg,
  buildApplyContexts,
  evaluateProtectionStatusChecks,
  buildRemoteGateEvidence,
  isRemoteSourceBPassed,
  remoteSourceBLabel,
};
