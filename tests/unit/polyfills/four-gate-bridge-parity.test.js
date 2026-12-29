'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/four-gate-bridge');

test('P8 four-gate-bridge manifest, env switch, self-check fail-closed, and negotiation-bound cache key', () => {
  const mv = validatePolyfillManifest(polyfill.manifest);
  assert.strictEqual(mv.ok, true, mv.errors.join('; '));
  assert.strictEqual(mv.unconfirmed_target, true);

  assert.strictEqual(polyfill.resolve({ env: {} }).decision, 'blocked');
  const sw = polyfill.manifest.switch.name;
  assert.strictEqual(polyfill.resolve({ localSelfCheck: 'pass', env: { [sw]: 'disabled' } }).decision, 'blocked');

  const on = polyfill.resolve({ localSelfCheck: 'pass', env: {} });
  assert.strictEqual(on.decision, 'polyfill');
  assert.strictEqual(on.target_native_unconfirmed, true);
  assert.strictEqual(on.allow_native_delegation, false);
  assert.strictEqual(on.retire_ready, false);

  // Cache key invalidates when treeFingerprint, negotiationKey, nativeVersion, or protocolVersion changes
  const base = { treeFingerprint: 'tree1', negotiationKey: 'neg1', nativeVersion: '2.4.4', protocolVersion: 'v2' };
  const k0 = polyfill.impl.buildGateBridgeCacheKey(base);
  assert.notStrictEqual(k0, polyfill.impl.buildGateBridgeCacheKey({ ...base, treeFingerprint: 'tree2' }));
  assert.notStrictEqual(k0, polyfill.impl.buildGateBridgeCacheKey({ ...base, negotiationKey: 'neg2' }));
  assert.notStrictEqual(k0, polyfill.impl.buildGateBridgeCacheKey({ ...base, nativeVersion: '2.5.0' }));
  assert.notStrictEqual(k0, polyfill.impl.buildGateBridgeCacheKey({ ...base, protocolVersion: 'v3' }));
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
