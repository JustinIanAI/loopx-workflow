'use strict';
/**
 * lib/negotiation/resolver.js
 * Authoritative 14-row A1 capability negotiation resolver
 * (thin-shell-capability-adapter §7.0 / AC-S2-1 / AC-S2-2 / AC-S2-3).
 *
 * Dimensions kept strictly independent:
 *   - status_floor rank (experimental < compatibility-facade < active-preview)
 *   - default_enabled / explicitEnableEvidence
 *   - provider_state.ready
 *   - probe compatibility ('pass' | 'incompatible' | 'missing' | 'unknown')
 *   - effective switch (explicit override always beats defaults)
 */
const crypto = require('node:crypto');
const { STATUS_FLOOR_RANKS, isCapabilityEnabled, validatePolyfillManifest, resolveEffectiveSwitch } = require('./manifest');

/**
 * Deterministic cache invalidation fingerprint (§AC-S2-3).
 * Any change in loopx binary path, version, catalog digest, protocol schemas, or probe version
 * produces a new cache key.
 * @param {{
 *   loopxBin?: string,
 *   loopxVersion?: string,
 *   catalogDigest?: string,
 *   protocolSchemas?: Record<string, any> | string[],
 *   probeVersion?: string,
 * }} opts
 * @returns {string}
 */
function buildCacheKey(opts = {}) {
  const payload = JSON.stringify({
    loopx_bin: String(opts.loopxBin || ''),
    loopx_version: String(opts.loopxVersion || ''),
    catalog_digest: String(opts.catalogDigest || ''),
    protocol_schemas: opts.protocolSchemas || [],
    probe_version: String(opts.probeVersion || '1'),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * @param {any} manifest
 * @param {{
 *   catalogAvailable?: boolean,
 *   catalogEntry?: any | null,
 *   explicitEnableEvidence?: boolean,
 *   protocolDeclared?: 'declared'|'not_declared'|'unknown',
 *   probeStatus?: 'pass'|'incompatible'|'missing'|'unknown',
 *   localSelfCheck?: 'pass'|'fail'|'unknown',
 *   required?: boolean,
 *   switchOverrides?: Record<string, any>,
 *   knownCapabilityIds?: Set<string> | string[],
 *   cacheKey?: string,
 * }} [facts]
 * @returns {{
 *   decision: 'native'|'polyfill'|'blocked'|'warn',
 *   reason: string,
 *   row: string,
 *   target_native: { capability_id: string|null, status_floor: string|null, must_be_declared: boolean|null },
 *   target_native_unconfirmed: boolean,
 *   allow_native_delegation: boolean,
 *   retire_ready: boolean,
 *   switch_state: any,
 *   cache_key: string,
 *   errors?: string[],
 * }}
 */
function resolveCapability(manifest, facts = {}) {
  const required = facts.required !== false;
  const cacheKey = String(facts.cacheKey || '');
  const tn = manifest && manifest.target_native;
  const targetMeta = {
    capability_id: tn && (typeof tn.capability_id === 'string' || tn.capability_id === null) ? tn.capability_id : null,
    status_floor: tn && typeof tn.status_floor === 'string' ? tn.status_floor : null,
    must_be_declared: tn && typeof tn.must_be_declared === 'boolean' ? tn.must_be_declared : null,
  };

  // Row 7: invalid manifest / missing or unknown status_floor / inconsistent switch fails closed immediately.
  const mv = validatePolyfillManifest(manifest, { knownCapabilityIds: facts.knownCapabilityIds });
  if (!mv.ok) {
    return {
      decision: 'blocked',
      reason: 'invalid_manifest',
      row: 'manifest_invalid',
      target_native: targetMeta,
      target_native_unconfirmed: mv.unconfirmed_target,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: null,
      cache_key: cacheKey,
      errors: mv.errors,
    };
  }

  const sw = resolveEffectiveSwitch(manifest, facts.switchOverrides || {});
  const selfCheck = facts.localSelfCheck || 'unknown';
  const evalAbsence = (row, unconfirmed) => {
    /** @type {'blocked'|'warn'} */
    const offDecision = required ? 'blocked' : 'warn';
    if (!sw.valid) {
      return {
        decision: offDecision,
        reason: 'invalid_switch_override',
        row,
        target_native: targetMeta,
        target_native_unconfirmed: unconfirmed,
        allow_native_delegation: false,
        retire_ready: false,
        switch_state: sw,
        cache_key: cacheKey,
        errors: [sw.error],
      };
    }
    if (sw.enabled && selfCheck === 'pass') {
      /** @type {'polyfill'} */
      const polyDecision = 'polyfill';
      return {
        decision: polyDecision,
        reason: unconfirmed ? 'target_native_unconfirmed' : row,
        row,
        target_native: targetMeta,
        target_native_unconfirmed: unconfirmed,
        allow_native_delegation: false,
        retire_ready: false,
        switch_state: sw,
        cache_key: cacheKey,
      };
    }
    const reason = !sw.enabled ? 'switch_disabled' : `self_check_${selfCheck}`;
    return {
      decision: offDecision,
      reason,
      row,
      target_native: targetMeta,
      target_native_unconfirmed: unconfirmed,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  };

  // Row 8: Unconfirmed target (`capability_id: null`, `protocols: []`, `must_be_declared: true`)
  // ALWAYS resolves on its own row independent of catalog lookup; never returns `native`.
  if (mv.unconfirmed_target) {
    return evalAbsence('unconfirmed_target', true);
  }

  const probeStatus = facts.probeStatus || 'unknown';

  // Rows 11-14: Catalog unavailable (old LoopX 2.3.0, read failure, unknown catalog schema).
  if (!facts.catalogAvailable) {
    if (probeStatus === 'pass') {
      return {
        decision: 'native',
        reason: 'legacy_probe_compatible',
        row: 'no_catalog_probe_pass',
        target_native: targetMeta,
        target_native_unconfirmed: false,
        allow_native_delegation: true,
        retire_ready: false,
        switch_state: sw,
        cache_key: cacheKey,
      };
    }
    if (probeStatus === 'incompatible') {
      return {
        decision: 'blocked',
        reason: 'legacy_probe_incompatible',
        row: 'no_catalog_probe_incompatible',
        target_native: targetMeta,
        target_native_unconfirmed: false,
        allow_native_delegation: false,
        retire_ready: false,
        switch_state: sw,
        cache_key: cacheKey,
      };
    }
    if (probeStatus === 'missing') {
      return evalAbsence('no_catalog_probe_missing', false);
    }
    return {
      decision: 'blocked',
      reason: 'legacy_probe_unknown',
      row: 'no_catalog_probe_unknown',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Catalog IS available (Rows 1-6, 9-10).
  const entry = facts.catalogEntry;
  // Row 10: Capability explicitly missing/undeclared in catalog.
  if (!entry) {
    return evalAbsence('catalog_missing', false);
  }

  // Row 6: Status missing/unknown/outside enum -> blocked (never infer missing or below floor).
  if (!Object.prototype.hasOwnProperty.call(STATUS_FLOOR_RANKS, entry.status)) {
    return {
      decision: 'blocked',
      reason: 'status_unknown',
      row: 'catalog_status_unknown',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Check enabled status strictly (§7.0 Row 3): `default_enabled: true` OR explicit enable evidence.
  const isEnabled = isCapabilityEnabled(entry, facts.explicitEnableEvidence === true);

  // Row 3: Declared but not enabled & no explicit enable evidence -> blocked (do NOT fall back to polyfill).
  if (!isEnabled) {
    return {
      decision: 'blocked',
      reason: 'not_enabled',
      row: 'catalog_not_enabled',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Row 4: Declared and enabled, but provider_state.ready !== true -> blocked (no polyfill, no retry).
  if (!entry.provider_state || entry.provider_state.ready !== true) {
    return {
      decision: 'blocked',
      reason: 'provider_not_ready',
      row: 'catalog_provider_not_ready',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Row 5: Status valid, enabled, ready, but rank < manifest status_floor -> blocked.
  const floorRank = STATUS_FLOOR_RANKS[manifest.target_native.status_floor];
  const actualRank = STATUS_FLOOR_RANKS[entry.status];
  if (actualRank < floorRank) {
    return {
      decision: 'blocked',
      reason: 'below_status_floor',
      row: 'catalog_below_status_floor',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Row 9: Target protocol explicitly `not_declared` (not an error or unknown).
  if (facts.protocolDeclared === 'not_declared') {
    return evalAbsence('catalog_protocol_not_declared', false);
  }
  // If declaration is required and not explicitly declared (omitted or 'unknown'), fail closed (never delegate).
  if (manifest.target_native.must_be_declared === true && facts.protocolDeclared !== 'declared') {
    return {
      decision: 'blocked',
      reason: 'protocol_declaration_unknown',
      row: 'catalog_probe_incompatible',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: false,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Row 1: All gates satisfied + probe pass -> ALWAYS `native` (even if polyfill switch is enabled).
  if (probeStatus === 'pass') {
    return {
      decision: 'native',
      reason: 'native_compatible',
      row: 'catalog_native',
      target_native: targetMeta,
      target_native_unconfirmed: false,
      allow_native_delegation: true,
      retire_ready: false,
      switch_state: sw,
      cache_key: cacheKey,
    };
  }

  // Row 2: Declared, enabled, ready, meets floor, but probe incompatible/unknown/failed -> blocked.
  return {
    decision: 'blocked',
    reason: `probe_${probeStatus}`,
    row: 'catalog_probe_incompatible',
    target_native: targetMeta,
    target_native_unconfirmed: false,
    allow_native_delegation: false,
    retire_ready: false,
    switch_state: sw,
    cache_key: cacheKey,
  };
}

module.exports = {
  buildCacheKey,
  resolveCapability,
};
