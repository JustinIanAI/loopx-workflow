'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/verify-tree');

test('P1 verify-tree manifest, env switch, self-check fail-closed, and golden impl behavior', () => {
  const mv = validatePolyfillManifest(polyfill.manifest);
  assert.strictEqual(mv.ok, true, mv.errors.join('; '));
  assert.strictEqual(mv.unconfirmed_target, true);

  // Omitted localSelfCheck must fail closed (never auto-pass)
  assert.strictEqual(polyfill.resolve({ env: {} }).decision, 'blocked');

  // Env switch disables polyfill
  const sw = polyfill.manifest.switch.name;
  assert.strictEqual(polyfill.resolve({ localSelfCheck: 'pass', env: { [sw]: 'disabled' } }).decision, 'blocked');

  // Confirmed local self-check runs as unconfirmed polyfill with zero native delegation
  const on = polyfill.resolve({ localSelfCheck: 'pass', env: {} });
  assert.strictEqual(on.decision, 'polyfill');
  assert.strictEqual(on.target_native_unconfirmed, true);
  assert.strictEqual(on.allow_native_delegation, false);
  assert.strictEqual(on.retire_ready, false);

  // Golden behavior check on polyfill.impl (native comparison not yet possible while unconfirmed)
  const mapped = polyfill.impl.testsForChangedFiles(['lib/domain/verify-tree.js']);
  assert.ok(mapped.surfaces.includes('acceptance-tree-core'));
  assert.strictEqual(polyfill.impl.refsOverlap('lib/a', 'library/a'), false);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
