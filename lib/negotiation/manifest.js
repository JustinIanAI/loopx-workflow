'use strict';
/**
 * lib/negotiation/manifest.js
 * Authoritative validator & effective-switch resolver for `wf_polyfill_manifest_v0`
 * (thin-shell-capability-adapter §7.2 / AC-S2-2).
 *
 * Rules:
 *   - `status_floor` enum: experimental (0) < compatibility-facade (1) < active-preview (2).
 *   - `target_native.capability_id`: either non-empty verified string (with non-empty protocols[])
 *     OR JSON `null` strictly paired with `protocols: []` and `must_be_declared: true`.
 *   - `enabled_by_default` must be boolean and strictly equal `(switch.default === 'enabled')`.
 *   - Unique effective switch: explicit operator override (`true`/`enabled` | `false`/`disabled`)
 *     ALWAYS takes precedence over `switch.default` / `enabled_by_default`. Invalid override fails closed.
 */

const MANIFEST_SCHEMA = 'wf_polyfill_manifest_v0';
const RETIRE_WHEN_SCHEMA = 'wf_polyfill_retire_when_v0';
const STATUS_FLOOR_RANKS = Object.freeze({
  experimental: 0,
  'compatibility-facade': 1,
  'active-preview': 2,
});
const VALID_SWITCH_KINDS = new Set(['env', 'config']);
const VALID_SWITCH_DEFAULTS = new Set(['enabled', 'disabled']);

/**
 * @param {any} value
 * @returns {boolean}
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Shared enabled-state check (§7.0 Row 3):
 * ONLY `entry.default_enabled === true` or verified `explicitEnableEvidence === true`.
 * Never substitutes `provider_state.enabled` when `default_enabled` is false or unknown.
 * @param {any} entry
 * @param {boolean} [explicitEnableEvidence]
 * @returns {boolean}
 */
function isCapabilityEnabled(entry, explicitEnableEvidence = false) {
  return Boolean((entry && entry.default_enabled === true) || explicitEnableEvidence === true);
}

/**
 * Validate a `wf_polyfill_manifest_v0` object strictly (fail-closed).
 * @param {any} manifest
 * @param {{ knownCapabilityIds?: Set<string> | string[] }} [opts]
 * @returns {{ ok: boolean, errors: string[], unconfirmed_target: boolean }}
 */
function validatePolyfillManifest(manifest, opts = {}) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, errors: ['manifest must be a plain object'], unconfirmed_target: false };
  }
  if (manifest.schema_version !== MANIFEST_SCHEMA) {
    errors.push(`schema_version must be ${MANIFEST_SCHEMA}`);
  }
  if (!isNonEmptyString(manifest.id)) {
    errors.push('id must be a non-empty string');
  }

  let unconfirmedTarget = false;
  const tn = manifest.target_native;
  if (!tn || typeof tn !== 'object' || Array.isArray(tn)) {
    errors.push('target_native must be a plain object');
  } else {
    if (!Object.prototype.hasOwnProperty.call(STATUS_FLOOR_RANKS, tn.status_floor)) {
      errors.push(`target_native.status_floor must be one of ${Object.keys(STATUS_FLOOR_RANKS).join(' | ')}`);
    }
    if (typeof tn.must_be_declared !== 'boolean') {
      errors.push('target_native.must_be_declared must be a boolean');
    }
    if (tn.capability_id === null) {
      unconfirmedTarget = true;
      if (!Array.isArray(tn.protocols) || tn.protocols.length !== 0) {
        errors.push('unconfirmed target_native (capability_id: null) requires protocols: []');
      }
      if (tn.must_be_declared !== true) {
        errors.push('unconfirmed target_native (capability_id: null) requires must_be_declared: true');
      }
    } else if (!isNonEmptyString(tn.capability_id)) {
      errors.push('target_native.capability_id must be a non-empty string or null');
    } else if (/^<.*>$/.test(tn.capability_id.trim())) {
      errors.push('target_native.capability_id must not be a placeholder string');
    } else {
      if (opts.knownCapabilityIds) {
        const known = opts.knownCapabilityIds instanceof Set ? opts.knownCapabilityIds : new Set(opts.knownCapabilityIds);
        if (!known.has(tn.capability_id)) {
          errors.push(`target_native.capability_id is not in known catalog/probe ids: ${tn.capability_id}`);
        }
      }
      if (!Array.isArray(tn.protocols) || tn.protocols.length === 0) {
        errors.push('confirmed target_native requires a non-empty protocols array');
      } else {
        for (let i = 0; i < tn.protocols.length; i += 1) {
          const p = tn.protocols[i];
          if (!p || typeof p !== 'object' || Array.isArray(p)) {
            errors.push(`target_native.protocols[${i}] must be an object`);
            continue;
          }
          if (!isNonEmptyString(p.id)) {
            errors.push(`target_native.protocols[${i}].id must be a non-empty string`);
          }
          if (typeof p.schema_version !== 'string') {
            errors.push(`target_native.protocols[${i}].schema_version must be a string`);
          } else if (p.schema_version.trim() === '' && tn.must_be_declared !== true) {
            errors.push(`target_native.protocols[${i}].schema_version may only be empty when must_be_declared is true`);
          }
        }
      }
    }
  }

  const sw = manifest.switch;
  let switchDefault = '';
  if (!sw || typeof sw !== 'object' || Array.isArray(sw)) {
    errors.push('switch must be a plain object');
  } else {
    if (!VALID_SWITCH_KINDS.has(sw.kind)) {
      errors.push('switch.kind must be env or config');
    }
    if (!isNonEmptyString(sw.name)) {
      errors.push('switch.name must be a non-empty string');
    }
    if (!VALID_SWITCH_DEFAULTS.has(sw.default)) {
      errors.push('switch.default must be enabled or disabled');
    } else {
      switchDefault = sw.default;
    }
  }

  if (typeof manifest.enabled_by_default !== 'boolean') {
    errors.push('enabled_by_default must be a boolean');
  } else if (switchDefault && manifest.enabled_by_default !== (switchDefault === 'enabled')) {
    errors.push('enabled_by_default must strictly match (switch.default === "enabled")');
  }

  const impl = manifest.impl;
  if (!impl || typeof impl !== 'object' || Array.isArray(impl)) {
    errors.push('impl must be a plain object');
  } else {
    if (!isNonEmptyString(impl.entry)) errors.push('impl.entry must be a non-empty string');
    if (!Array.isArray(impl.owned_paths) || impl.owned_paths.length === 0 || !impl.owned_paths.every(isNonEmptyString)) {
      errors.push('impl.owned_paths must be a non-empty array of non-empty strings');
    }
  }

  if (!isNonEmptyString(manifest.parity_suite)) {
    errors.push('parity_suite must be a non-empty string');
  }
  if (!Array.isArray(manifest.replay_fixtures) || manifest.replay_fixtures.length === 0 || !manifest.replay_fixtures.every(isNonEmptyString)) {
    errors.push('replay_fixtures must be a non-empty array of non-empty strings');
  }

  const rw = manifest.retire_when;
  if (!rw || typeof rw !== 'object' || Array.isArray(rw)) {
    errors.push('retire_when must be a plain object');
  } else {
    if (rw.schema_version !== RETIRE_WHEN_SCHEMA) {
      errors.push(`retire_when.schema_version must be ${RETIRE_WHEN_SCHEMA}`);
    }
    if (!Array.isArray(rw.all)) {
      errors.push('retire_when.all must be an array');
    }
  }

  return { ok: errors.length === 0, errors, unconfirmed_target: unconfirmedTarget };
}

/**
 * Unique effective switch rule (§7.2).
 * Explicit operator override (`true`/`enabled` | `false`/`disabled`) always beats defaults.
 * Unset/empty falls back strictly to `manifest.switch.default === 'enabled'`.
 * Unparseable/invalid explicit override fails closed (`valid: false, enabled: false`).
 *
 * @param {any} manifest
 * @param {Record<string, any>} [overrides]
 * @returns {{ valid: boolean, enabled: boolean, source: 'explicit_override'|'switch_default'|'invalid_override', raw: any, error: string }}
 */
function resolveEffectiveSwitch(manifest, overrides = {}) {
  const sw = manifest && manifest.switch;
  const name = sw && sw.name;
  const hasOwn = Boolean(overrides && Object.prototype.hasOwnProperty.call(overrides, name));
  const raw = hasOwn ? overrides[name] : undefined;
  if (!hasOwn || raw === undefined) {
    const enabled = Boolean(sw && sw.default === 'enabled');
    return { valid: true, enabled, source: 'switch_default', raw, error: '' };
  }
  if (raw === true) {
    return { valid: true, enabled: true, source: 'explicit_override', raw, error: '' };
  }
  if (raw === false) {
    return { valid: true, enabled: false, source: 'explicit_override', raw, error: '' };
  }
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (norm === 'true' || norm === 'enabled') {
      return { valid: true, enabled: true, source: 'explicit_override', raw, error: '' };
    }
    if (norm === 'false' || norm === 'disabled') {
      return { valid: true, enabled: false, source: 'explicit_override', raw, error: '' };
    }
  }
  return {
    valid: false,
    enabled: false,
    source: 'invalid_override',
    raw,
    error: `invalid explicit override for ${name}: ${JSON.stringify(raw)} (expected true|enabled|false|disabled)`,
  };
}

module.exports = {
  MANIFEST_SCHEMA,
  RETIRE_WHEN_SCHEMA,
  STATUS_FLOOR_RANKS,
  isCapabilityEnabled,
  validatePolyfillManifest,
  resolveEffectiveSwitch,
};
