'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/repo-guards');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');

test('P6 repo-guards manifest, env switch, self-check fail-closed, and golden impl behavior', () => {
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
  const adr = polyfill.impl.checkAdrIndex(PROJECT_ROOT);
  assert.strictEqual(adr.ok, true, (adr.violations || []).join('; '));
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
