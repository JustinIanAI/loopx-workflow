'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/topic-conflict');

test('P3 topic-conflict manifest, env switch, self-check fail-closed, and golden impl behavior', () => {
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

  // Golden behavior check on body-generator helpers
  assert.strictEqual(polyfill.impl.stripLoopxMarkers('hello\n<!-- loopx-meta: {"a":1} -->\nworld').includes('loopx-meta'), false);
  assert.strictEqual(polyfill.impl.SIX_QUESTIONS.length, 6);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
