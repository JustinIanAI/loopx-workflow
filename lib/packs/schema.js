'use strict';
/**
 * lib/packs/schema.js
 * Fail-closed validator for `wf_governance_pack_v0` (AC-S3-1).
 */
const PACK_SCHEMA = 'wf_governance_pack_v0';

/**
 * @param {any} pack
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validatePack(pack) {
  const errors = [];
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    return { ok: false, errors: ['pack must be a plain object'] };
  }
  if (pack.schema_version !== PACK_SCHEMA) {
    errors.push(`schema_version must be ${PACK_SCHEMA}`);
  }
  if (typeof pack.id !== 'string' || !pack.id.trim()) {
    errors.push('id must be a non-empty string');
  }
  if (typeof pack.strict_d6 !== 'boolean') {
    errors.push('strict_d6 must be a boolean');
  }
  if (!Array.isArray(pack.required_skills)) {
    errors.push('required_skills must be an array');
  }
  if (!Array.isArray(pack.rules)) {
    errors.push('rules must be an array');
  } else {
    const seen = new Set();
    for (let i = 0; i < pack.rules.length; i += 1) {
      const r = pack.rules[i];
      if (!r || typeof r !== 'object') { errors.push(`rules[${i}] must be an object`); continue; }
      if (typeof r.id !== 'string' || !r.id.trim()) { errors.push(`rules[${i}].id must be a non-empty string`); continue; }
      if (seen.has(r.id)) errors.push(`duplicate rule id: ${r.id}`);
      seen.add(r.id);
      if (typeof r.applicable !== 'boolean') errors.push(`rules[${i}].applicable must be boolean`);
      if (r.applicable === true && typeof r.run !== 'function') errors.push(`rules[${i}].run must be a function when applicable=true`);
      if (r.applicable === false && (typeof r.not_applicable_reason !== 'string' || !r.not_applicable_reason.trim())) {
        errors.push(`rules[${i}].not_applicable_reason required when applicable=false`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { PACK_SCHEMA, validatePack };
