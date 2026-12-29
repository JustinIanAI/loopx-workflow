'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/host-review');

test('P7 host-review manifest, env switch, self-check fail-closed, and golden impl behavior', () => {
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

  // Golden behavior check on host-delegation helpers
  const head = 'a'.repeat(40);
  assert.strictEqual(polyfill.impl.reviewMarker(42, head), `<!-- loopx-flow:review:42@${head} -->`);
  const parsed = polyfill.impl.splitDiffFiles('diff --git a/foo.js b/foo.js\n+const x = 1;\n');
  assert.strictEqual(parsed.length, 1);
  assert.strictEqual(parsed[0].added, 1);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
