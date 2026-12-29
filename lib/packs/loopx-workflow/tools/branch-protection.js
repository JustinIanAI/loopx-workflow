#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * Typed branch protection helper (`scripts/branch-protection.js`).
 */
const fs = require('node:fs'), statusChecks = require('../../../domain/status-checks');

/** @param {string} configPath */
function readAuthMode(configPath) {
  let config;
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (_) { return 2; }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return 2;
  if (typeof config.schema_version !== 'undefined' && config.schema_version !== 'loopx_workflow_config_v0') return 3;
  const mode = config.authorization_mode;
  if (mode !== 'independent' && mode !== 'single_owner') return 4;
  process.stdout.write(mode);
  return 0;
}

/** @param {string} configPath */
function readRequiredChecks(configPath) {
  if (!configPath || !fs.existsSync(configPath)) { process.stdout.write('[]'); return 0; }
  let config; try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (_) { return 2; }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return 2;
  const res = statusChecks.parseConfiguredStatusChecks(config);
  if (!res.ok) return 5;
  process.stdout.write(JSON.stringify(res.custom ? res.checks : [])); return 0;
}

/** @param {string[]} args */
function compareProtection(args) {
  const [mode, branch, rulesRaw = '[]', reqProofStr = 'false', requiredChecksRaw = ''] = args;
  const requireProofFreshness = reqProofStr === 'true';
  const expectedChecks = statusChecks.parseExpectedChecksArg(requiredChecksRaw);
  /** @type {string[]} */
  const reasons = [];
  let protection = null;
  let parseFailed = false;
  try { protection = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (_) { parseFailed = true; }

  let rules = [];
  try {
    const parsedRules = JSON.parse(rulesRaw);
    if (Array.isArray(parsedRules)) rules = parsedRules;
  } catch (_) { rules = []; }

  const enabled = (/** @type {any} */ value) => {
    if (typeof value === 'boolean') return value;
    if (value && typeof value === 'object' && typeof value.enabled === 'boolean') return value.enabled;
    return null;
  };

  const hasRuleset = rules.length > 0;
  if ((parseFailed || !protection || typeof protection !== 'object' || Array.isArray(protection)) && !hasRuleset) {
    reasons.push('malformed_protection_json');
  } else {
    const p = (protection && typeof protection === 'object' && !Array.isArray(protection)) ? protection : {};
    const requiredStatusChecks = p.required_status_checks;
    const rulesetChecksRule = rules.find((r) => r && r.type === 'required_status_checks');
    const rulesetChecks = rulesetChecksRule && rulesetChecksRule.parameters && Array.isArray(rulesetChecksRule.parameters.required_status_checks)
      ? rulesetChecksRule.parameters.required_status_checks.map((/** @type {any} */ item) => (item && item.context) || '')
      : [];
    const rulesetStrict = Boolean(rulesetChecksRule && rulesetChecksRule.parameters && rulesetChecksRule.parameters.strict_required_status_checks_policy === true);

    const { contexts, checks } = statusChecks.evaluateProtectionStatusChecks({
      expectedChecks, requiredStatusChecks, rulesetChecks, rulesetStrict, reasons,
    });

    if (requireProofFreshness) {
      const proofFreshnessPresent = contexts.includes('Proof Freshness')
        || checks.includes('Proof Freshness')
        || rulesetChecks.includes('Proof Freshness');
      if (!proofFreshnessPresent) reasons.push('status_check_proof_freshness_missing');
    }

    const requiredReviews = p.required_pull_request_reviews;
    const rulesetPrRule = rules.find((r) => r && r.type === 'pull_request');
    const rulesetPrParams = (rulesetPrRule && rulesetPrRule.parameters && typeof rulesetPrRule.parameters === 'object')
      ? rulesetPrRule.parameters
      : null;

    if (mode === 'independent') {
      const rulesetIndependentOk = Boolean(
        rulesetPrParams
        && typeof rulesetPrParams.required_approving_review_count === 'number'
        && rulesetPrParams.required_approving_review_count >= 1
        && rulesetPrParams.dismiss_stale_reviews_on_push === true
        && rulesetPrParams.require_last_push_approval === true,
      );
      if (!rulesetIndependentOk) {
        if (!requiredReviews || typeof requiredReviews !== 'object') {
          reasons.push('required_pull_request_reviews_missing');
        } else {
          const count = requiredReviews.required_approving_review_count;
          if (!(typeof count === 'number' && count >= 1)) reasons.push('required_approving_review_count_below_1');
          if (requiredReviews.dismiss_stale_reviews !== true) reasons.push('dismiss_stale_reviews_disabled');
          if (requiredReviews.require_last_push_approval !== true) reasons.push('require_last_push_approval_disabled');
        }
      }
    } else if (mode === 'single_owner') {
      const classicCount = (requiredReviews && typeof requiredReviews === 'object')
        ? requiredReviews.required_approving_review_count
        : null;
      const classicCodeOwner = Boolean(requiredReviews && requiredReviews.require_code_owner_reviews === true);
      const classicZeroPr = Boolean(requiredReviews && typeof requiredReviews === 'object' && classicCount === 0 && !classicCodeOwner);
      const classicDisallowed = Boolean(
        requiredReviews && typeof requiredReviews === 'object'
        && (typeof classicCount !== 'number' || classicCount >= 1 || classicCodeOwner),
      );
      const rulesetPrCount = rulesetPrParams ? rulesetPrParams.required_approving_review_count : null;
      const rulesetZeroPr = Boolean(
        rulesetPrParams
        && typeof rulesetPrCount === 'number'
        && rulesetPrCount === 0
        && rulesetPrParams.require_code_owner_review !== true,
      );
      const rulesetDisallowed = Boolean(
        rulesetPrParams
        && (typeof rulesetPrCount !== 'number' || rulesetPrCount >= 1 || rulesetPrParams.require_code_owner_review === true),
      );
      if (classicDisallowed || rulesetDisallowed) reasons.push('unexpected_required_pull_request_reviews');
      else if (!classicZeroPr && !rulesetZeroPr) reasons.push('pull_request_not_required');
    }

    const rulesetNoForcePush = rules.some((r) => r && r.type === 'non_fast_forward');
    const rulesetNoDeletion = rules.some((r) => r && r.type === 'deletion');
    if (enabled(p.enforce_admins) !== true && !(hasRuleset && !protection)) reasons.push('enforce_admins_disabled');
    if (enabled(p.allow_force_pushes) !== false && !rulesetNoForcePush) reasons.push('force_pushes_allowed');
    if (enabled(p.allow_deletions) !== false && !rulesetNoDeletion) reasons.push('deletions_allowed');
  }

  const result = {
    schema_version: 'branch_protection_check_v0',
    ok: reasons.length === 0,
    mode,
    branch,
    reasons,
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return reasons.length === 0 ? 0 : 1;
}

if (require.main === module) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === 'read-mode') process.exit(readAuthMode(rest[0] || ''));
  if (sub === 'read-checks') process.exit(readRequiredChecks(rest[0] || ''));
  if (sub === 'emit-check') {
    const [ok, schemaVersion, mode, branch, ...reasons] = rest;
    process.stdout.write(`${JSON.stringify({
      schema_version: schemaVersion,
      ok: ok === 'true',
      mode,
      branch,
      reasons,
    })}\n`);
    process.exit(0);
  }
  if (sub === 'compare') {
    process.exit(compareProtection(rest));
  }
  if (sub === 'has-rules') {
    try {
      const d = JSON.parse(rest[0] || '');
      process.exit(Array.isArray(d) && d.length > 0 ? 0 : 1);
    } catch (_) { process.exit(1); }
  }
  if (sub === 'build-payload') {
    const [mode, contextsJson, reqProof] = rest;
    const contexts = reqProof !== undefined
      ? statusChecks.buildApplyContexts(contextsJson || '[]', reqProof === 'true')
      : JSON.parse(contextsJson || '[]');
    /** @type {Record<string, any>} */
    const payload = {
      required_status_checks: { strict: true, contexts },
      enforce_admins: true,
      allow_force_pushes: false,
      allow_deletions: false,
      required_pull_request_reviews: {
        dismiss_stale_reviews: false,
        require_code_owner_reviews: false,
        required_approving_review_count: 0,
        require_last_push_approval: false,
      },
      restrictions: null,
    };
    if (mode === 'independent') {
      payload.required_pull_request_reviews = {
        dismiss_stale_reviews: true,
        require_code_owner_reviews: false,
        required_approving_review_count: 1,
        require_last_push_approval: true,
      };
    }
    process.stdout.write(JSON.stringify(payload));
    process.exit(0);
  }
  process.exit(2);
}

module.exports = { readAuthMode, readRequiredChecks, compareProtection };
