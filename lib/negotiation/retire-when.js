'use strict';
/**
 * lib/negotiation/retire-when.js
 * Machine evaluator for `wf_polyfill_retire_when_v0` (§7.3 / §7.5 / AC-S2-2).
 * Empty `all`, unconfirmed `capability_id: null`, missing native/receipt conditions,
 * or unverified baseline B digests always evaluate to `false` (fail-closed).
 */
const { STATUS_FLOOR_RANKS, isCapabilityEnabled, validatePolyfillManifest } = require('./manifest');

const HEX40_RE = /^[0-9a-f]{40}$/i;

/**
 * Validate §7.5 receipt baseline & digest freshness.
 * Never trusts a self-declared `receipt.baseline_verified` boolean.
 * Requires an independent `baselineVerification` object bound to the exact
 * 40-hex `baseline_revision` matching both the receipt and `expectedDigests`.
 * @param {any} receipt
 * @param {any} expectedDigests
 * @param {any} baselineVerification
 * @returns {boolean}
 */
function hasFreshVerifiedReceipt(receipt, expectedDigests, baselineVerification) {
  if (!receipt || !expectedDigests || !baselineVerification) return false;
  if (typeof receipt.baseline_revision !== 'string' || !HEX40_RE.test(receipt.baseline_revision)) return false;
  if (typeof expectedDigests.baseline_revision !== 'string' || !HEX40_RE.test(expectedDigests.baseline_revision)) return false;
  if (typeof baselineVerification.baseline_revision !== 'string' || !HEX40_RE.test(baselineVerification.baseline_revision)) return false;
  if (receipt.baseline_revision !== expectedDigests.baseline_revision) return false;
  if (receipt.baseline_revision !== baselineVerification.baseline_revision) return false;
  if (baselineVerification.strict_ancestor !== true || baselineVerification.digests_recomputed !== true) return false;
  return Boolean(
    receipt.manifest_digest && receipt.manifest_digest === expectedDigests.manifest_digest
    && receipt.fixtures_digest && receipt.fixtures_digest === expectedDigests.fixtures_digest
    && receipt.protocol_fingerprint && receipt.protocol_fingerprint === expectedDigests.protocol_fingerprint,
  );
}

/**
 * @param {any} manifest
 * @param {{
 *   catalogAvailable?: boolean,
 *   catalogEntry?: any | null,
 *   explicitEnableEvidence?: boolean,
 *   declaredProtocols?: Record<string, { declared?: boolean, probe_pass?: boolean }>,
 *   knownCapabilityIds?: Set<string> | string[],
 *   baselineVerification?: {
 *     baseline_revision?: string,
 *     strict_ancestor?: boolean,
 *     digests_recomputed?: boolean,
 *   } | null,
 *   receipt?: {
 *     baseline_revision?: string,
 *     manifest_digest?: string,
 *     fixtures_digest?: string,
 *     protocol_fingerprint?: string,
 *     parity?: { status?: string },
 *     replay?: { regressions?: number },
 *   } | null,
 *   expectedDigests?: {
 *     baseline_revision?: string,
 *     manifest_digest?: string,
 *     fixtures_digest?: string,
 *     protocol_fingerprint?: string,
 *   } | null,
 * }} [ctx]
 * @returns {{ retire_ready: boolean, unmet: string[], results: Array<{ type: string, ok: boolean, reason: string }> }}
 */
function evaluateRetireWhen(manifest, ctx = {}) {
  const mv = validatePolyfillManifest(manifest, { knownCapabilityIds: ctx.knownCapabilityIds });
  if (!mv.ok) {
    return {
      retire_ready: false,
      unmet: ['invalid_manifest'],
      results: [{ type: 'manifest', ok: false, reason: mv.errors.join('; ') }],
    };
  }
  if (mv.unconfirmed_target) {
    return {
      retire_ready: false,
      unmet: ['target_native_unconfirmed'],
      results: [{ type: 'target_native', ok: false, reason: 'target_native_unconfirmed' }],
    };
  }
  const all = manifest.retire_when && Array.isArray(manifest.retire_when.all) ? manifest.retire_when.all : [];
  if (all.length === 0) {
    return {
      retire_ready: false,
      unmet: ['empty_all'],
      results: [{ type: 'all', ok: false, reason: 'retire_when.all is empty (fail-closed)' }],
    };
  }

  const results = [];
  const unmet = [];
  let hasResolverCi = false;
  let hasNativeCondition = false;
  let hasReceiptCondition = false;
  let nonCiAllTrue = true;

  for (const cond of all) {
    if (!cond || typeof cond !== 'object') {
      results.push({ type: 'unknown', ok: false, reason: 'invalid condition entry' });
      unmet.push('invalid_condition');
      nonCiAllTrue = false;
      continue;
    }
    if (cond.type === 'native_capability') {
      hasNativeCondition = true;
      if (cond.declared !== true) {
        results.push({ type: 'native_capability', ok: false, reason: 'not_declared' });
        unmet.push('native_capability');
        nonCiAllTrue = false;
        continue;
      }
      const entry = ctx.catalogAvailable ? ctx.catalogEntry : null;
      const statusOk = Boolean(entry && Object.prototype.hasOwnProperty.call(STATUS_FLOOR_RANKS, entry.status));
      const floorOk = statusOk && Object.prototype.hasOwnProperty.call(STATUS_FLOOR_RANKS, cond.status_floor)
        && STATUS_FLOOR_RANKS[entry.status] >= STATUS_FLOOR_RANKS[cond.status_floor];
      const readyOk = Boolean(entry && entry.provider_state && entry.provider_state.ready === true);
      const enabledOk = isCapabilityEnabled(entry, ctx.explicitEnableEvidence === true);
      const ok = Boolean(ctx.catalogAvailable && entry && statusOk && floorOk && readyOk && enabledOk);
      results.push({ type: 'native_capability', ok, reason: ok ? 'ok' : 'native_capability_not_ready' });
      if (!ok) { unmet.push('native_capability'); nonCiAllTrue = false; }
    } else if (cond.type === 'native_protocol') {
      hasNativeCondition = true;
      if (cond.declared !== true) {
        results.push({ type: 'native_protocol', ok: false, reason: 'not_declared' });
        unmet.push(`native_protocol:${cond.protocol || ''}`);
        nonCiAllTrue = false;
        continue;
      }
      const rec = ctx.declaredProtocols && cond.protocol ? ctx.declaredProtocols[cond.protocol] : null;
      const ok = Boolean(rec && rec.declared === true && rec.probe_pass === true);
      results.push({ type: 'native_protocol', ok, reason: ok ? 'ok' : 'protocol_not_verified' });
      if (!ok) { unmet.push(`native_protocol:${cond.protocol || ''}`); nonCiAllTrue = false; }
    } else if (cond.type === 'parity_suite') {
      hasReceiptCondition = true;
      const r = ctx.receipt;
      const fresh = hasFreshVerifiedReceipt(r, ctx.expectedDigests, ctx.baselineVerification);
      const ok = Boolean(fresh && r && r.parity && r.parity.status === 'pass');
      results.push({ type: 'parity_suite', ok, reason: ok ? 'ok' : 'missing_or_stale_receipt' });
      if (!ok) { unmet.push('parity_suite'); nonCiAllTrue = false; }
    } else if (cond.type === 'replay_fixtures') {
      hasReceiptCondition = true;
      const r = ctx.receipt;
      const fresh = hasFreshVerifiedReceipt(r, ctx.expectedDigests, ctx.baselineVerification);
      const ok = Boolean(fresh && r && r.replay && r.replay.regressions === 0);
      results.push({ type: 'replay_fixtures', ok, reason: ok ? 'ok' : 'missing_or_regressed_replay' });
      if (!ok) { unmet.push('replay_fixtures'); nonCiAllTrue = false; }
    } else if (cond.type === 'resolver_ci') {
      hasResolverCi = true;
    } else {
      results.push({ type: String(cond.type), ok: false, reason: 'unknown_condition_type' });
      unmet.push(`unknown:${cond.type}`);
      nonCiAllTrue = false;
    }
  }

  // `resolver_ci` alone can never self-certify retirement (§7.3).
  if (!hasNativeCondition) {
    unmet.push('missing_native_condition');
    results.push({ type: 'native_condition_required', ok: false, reason: 'missing_native_condition' });
    nonCiAllTrue = false;
  }
  if (!hasReceiptCondition) {
    unmet.push('missing_receipt_condition');
    results.push({ type: 'receipt_condition_required', ok: false, reason: 'missing_receipt_condition' });
    nonCiAllTrue = false;
  }

  if (hasResolverCi) {
    results.push({ type: 'resolver_ci', ok: nonCiAllTrue, reason: nonCiAllTrue ? 'ok' : 'conjunction_not_met' });
    if (!nonCiAllTrue) unmet.push('resolver_ci');
  }

  return { retire_ready: nonCiAllTrue && unmet.length === 0, unmet, results };
}

module.exports = { evaluateRetireWhen, hasFreshVerifiedReceipt };
