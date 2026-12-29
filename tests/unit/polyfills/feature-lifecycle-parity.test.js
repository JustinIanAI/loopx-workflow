'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/feature-lifecycle');

test('P10 feature-lifecycle manifest, env switch, self-check fail-closed, and golden 5-state behavior', () => {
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

  // Golden behavior check on lifecycle 5-state map & terminal helper
  assert.ok(polyfill.impl.FIVE_STATE_MAP && typeof polyfill.impl.FIVE_STATE_MAP === 'object');
  assert.strictEqual(polyfill.impl.isTodoTerminal({ status: 'completed' }), true);
  assert.strictEqual(polyfill.impl.isTodoTerminal({ status: 'pending' }), false);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
