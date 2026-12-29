'use strict';
const manifest = require('./manifest');
const { resolveCapability, evaluateRetireWhen, buildCacheKey } = require('../../negotiation');
const gateCache = require('../../workflows/gate-cache');

/**
 * Derive a gate-cache key bound to the S2 negotiation fingerprint and native/protocol versions (AC-S5-1).
 * @param {{ treeFingerprint?: string, negotiationKey?: string, nativeVersion?: string, protocolVersion?: string }} opts
 */
function buildGateBridgeCacheKey(opts = {}) {
  return buildCacheKey({
    loopxBin: String(opts.treeFingerprint || ''),
    loopxVersion: String(opts.nativeVersion || ''),
    catalogDigest: String(opts.negotiationKey || ''),
    protocolSchemas: [String(opts.protocolVersion || '')],
    probeVersion: 'four-gate-bridge-v1',
  });
}

function resolveWithEnv(facts = {}) {
  const env = facts.env || process.env;
  const swName = manifest.switch.name;
  const switchOverrides = Object.assign({}, facts.switchOverrides || {});
  if (Object.prototype.hasOwnProperty.call(env, swName) && !Object.prototype.hasOwnProperty.call(switchOverrides, swName)) {
    switchOverrides[swName] = env[swName];
  }
  return resolveCapability(manifest, { ...facts, switchOverrides });
}

module.exports = {
  manifest,
  impl: { ...gateCache, buildGateBridgeCacheKey },
  resolve: resolveWithEnv,
  evaluateRetireWhen: (ctx = {}) => evaluateRetireWhen(manifest, ctx),
};
