'use strict';
/**
 * lib/negotiation/retire-when.js
 * Machine evaluator for `wf_polyfill_retire_when_v0` (§7.3 / AC-S2-2).
 * Empty `all` or unconfirmed `capability_id: null` always evaluates to `false` (fail-closed).
 */
const { STATUS_FLOOR_RANKS, validatePolyfillManifest } = require('./manifest');

/**
 * @param {any} manifest
 * @param {{
 *   catalogAvailable?: boolean,
 *   catalogEntry?: any | null,
 *   explicitEnableEvidence?: boolean,
 *   declaredProtocols?: Record<string, { declared?: boolean, probe_pass?: boolean }>,
 *   receipt?: {
 *     baseline_revision?: string,
 *     manifest_digest?: string,
 *     fixtures_digest?: string,
 *     protocol_fingerprint?: string,
 *     parity_status?: string,
 *     replay_regressions?: number,
 *   } | null,
 *   expectedDigests?: {
 *     manifest_digest?: string,
 *     fixtures_digest?: string,
 *     protocol_fingerprint?: string,
 *   } | null,
 * }} [ctx]
 * @returns {{ retire_ready: boolean, unmet: string[], results: Array<{ type: string, ok: boolean, reason: string }> }}
 */
function evaluateRetireWhen(manifest, ctx = {}) {
  const mv = validatePolyfillManifest(manifest);
  if (!mv.ok) {
    return {
      retire_ready: false,
      unmet: ['invalid_manifest'],
      results: [{ type: 'manifest', ok: false, reason: mv.errors.join('; ') }],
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

  const unconfirmed = mv.unconfirmed_target;
  const results = [];
  const unmet = [];
  let hasResolverCi = false;
  let nonCiAllTrue = true;

  for (const cond of all) {
    if (!cond || typeof cond !== 'object') {
      results.push({ type: 'unknown', ok: false, reason: 'invalid condition entry' });
      unmet.push('invalid_condition');
      nonCiAllTrue = false;
      continue;
    }
    if (cond.type === 'native_capability') {
      if (unconfirmed || cond.declared !== true) {
        results.push({ type: 'native_capability', ok: false, reason: unconfirmed ? 'target_native_unconfirmed' : 'not_declared' });
        unmet.push('native_capability');
        nonCiAllTrue = false;
        continue;
      }
      const entry = ctx.catalogAvailable ? ctx.catalogEntry : null;
      const statusOk = Boolean(entry && Object.prototype.hasOwnProperty.call(STATUS_FLOOR_RANKS, entry.status));
      const floorOk = statusOk && Object.prototype.hasOwnProperty.call(STATUS_FLOOR_RANKS, cond.status_floor)
        && STATUS_FLOOR_RANKS[entry.status] >= STATUS_FLOOR_RANKS[cond.status_floor];
      const readyOk = Boolean(entry && entry.provider_state && entry.provider_state.ready === true);
      const enabledOk = Boolean(entry && (entry.default_enabled === true || ctx.explicitEnableEvidence === true || (entry.default_enabled === undefined && entry.provider_state && entry.provider_state.enabled === true)));
      const ok = Boolean(ctx.catalogAvailable && entry && statusOk && floorOk && readyOk && enabledOk);
      results.push({ type: 'native_capability', ok, reason: ok ? 'ok' : 'native_capability_not_ready' });
      if (!ok) { unmet.push('native_capability'); nonCiAllTrue = false; }
    } else if (cond.type === 'native_protocol') {
      if (unconfirmed || cond.declared !== true) {
        results.push({ type: 'native_protocol', ok: false, reason: unconfirmed ? 'target_native_unconfirmed' : 'not_declared' });
        unmet.push(`native_protocol:${cond.protocol || ''}`);
        nonCiAllTrue = false;
        continue;
      }
      const rec = ctx.declaredProtocols && cond.protocol ? ctx.declaredProtocols[cond.protocol] : null;
      const ok = Boolean(rec && rec.declared === true && rec.probe_pass === true);
      results.push({ type: 'native_protocol', ok, reason: ok ? 'ok' : 'protocol_not_verified' });
      if (!ok) { unmet.push(`native_protocol:${cond.protocol || ''}`); nonCiAllTrue = false; }
    } else if (cond.type === 'parity_suite') {
      const r = ctx.receipt;
      const exp = ctx.expectedDigests;
      const digestsMatch = Boolean(r && exp
        && r.manifest_digest && r.manifest_digest === exp.manifest_digest
        && r.fixtures_digest && r.fixtures_digest === exp.fixtures_digest
        && r.protocol_fingerprint && r.protocol_fingerprint === exp.protocol_fingerprint);
      const ok = Boolean(r && r.baseline_revision && digestsMatch && r.parity_status === 'pass');
      results.push({ type: 'parity_suite', ok, reason: ok ? 'ok' : 'missing_or_stale_receipt' });
      if (!ok) { unmet.push('parity_suite'); nonCiAllTrue = false; }
    } else if (cond.type === 'replay_fixtures') {
      const r = ctx.receipt;
      const exp = ctx.expectedDigests;
      const digestsMatch = Boolean(r && exp
        && r.manifest_digest && r.manifest_digest === exp.manifest_digest
        && r.fixtures_digest && r.fixtures_digest === exp.fixtures_digest
        && r.protocol_fingerprint && r.protocol_fingerprint === exp.protocol_fingerprint);
      const ok = Boolean(r && r.baseline_revision && digestsMatch && r.replay_regressions === 0);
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

  if (hasResolverCi) {
    results.push({ type: 'resolver_ci', ok: nonCiAllTrue, reason: nonCiAllTrue ? 'ok' : 'conjunction_not_met' });
    if (!nonCiAllTrue) unmet.push('resolver_ci');
  }

  return { retire_ready: nonCiAllTrue && unmet.length === 0, unmet, results };
}

module.exports = { evaluateRetireWhen };
