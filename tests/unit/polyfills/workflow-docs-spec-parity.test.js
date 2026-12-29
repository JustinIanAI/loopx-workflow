'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/workflow-docs-spec');

test('P5 workflow-docs-spec manifest, unconfirmed resolution, and retire_when false', () => {
  const mv = validatePolyfillManifest(polyfill.manifest);
  assert.strictEqual(mv.ok, true, mv.errors.join('; '));
  assert.strictEqual(mv.unconfirmed_target, true);

  const on = polyfill.resolve({ localSelfCheck: 'pass' });
  assert.strictEqual(on.decision, 'polyfill');
  assert.strictEqual(on.target_native_unconfirmed, true);
  assert.strictEqual(on.allow_native_delegation, false);
  assert.strictEqual(on.retire_ready, false);

  const off = polyfill.resolve({ localSelfCheck: 'pass', switchOverrides: { [polyfill.manifest.switch.name]: 'disabled' } });
  assert.strictEqual(off.decision, 'blocked');

  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
