'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/prestart-dedupe');

test('P4 prestart-dedupe manifest (default disabled, optional, read-only), env override, and golden behavior', () => {
  const mv = validatePolyfillManifest(polyfill.manifest);
  assert.strictEqual(mv.ok, true, mv.errors.join('; '));
  assert.strictEqual(mv.unconfirmed_target, true);
  assert.strictEqual(polyfill.manifest.enabled_by_default, false);
  assert.strictEqual(polyfill.manifest.switch.default, 'disabled');

  // Default disabled & optional -> warn (non-blocking)
  assert.strictEqual(polyfill.resolve({ localSelfCheck: 'pass', env: {} }).decision, 'warn');

  // Explicit env enable + self-check pass -> polyfill (still unconfirmed, zero native delegation)
  const sw = polyfill.manifest.switch.name;
  const on = polyfill.resolve({ localSelfCheck: 'pass', env: { [sw]: 'enabled' } });
  assert.strictEqual(on.decision, 'polyfill');
  assert.strictEqual(on.target_native_unconfirmed, true);
  assert.strictEqual(on.allow_native_delegation, false);
  assert.strictEqual(on.retire_ready, false);

  // Golden advisory check: read-only, non-blocking, finds overlap
  const adv = polyfill.impl.suggestDuplicates('fix registry path resolution', ['fix registry path default', 'update docs readme']);
  assert.strictEqual(adv.advisory, true);
  assert.strictEqual(adv.blocking, false);
  assert.strictEqual(adv.writes_performed, false);
  assert.ok(adv.matches.some((m) => m.item === 'fix registry path default'));
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
