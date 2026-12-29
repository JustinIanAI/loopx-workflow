'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/write-scope');

test('P2 write-scope manifest, env switch, self-check fail-closed, and golden impl behavior', () => {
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

  // Golden behavior check on polyfill.impl
  const okRes = polyfill.impl.checkSliceSubset(['lib/a.js'], ['lib/**']);
  assert.strictEqual(okRes.ok, true);
  const badRes = polyfill.impl.checkSliceSubset(['src/escape.js'], ['lib/**']);
  assert.strictEqual(badRes.ok, false);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
