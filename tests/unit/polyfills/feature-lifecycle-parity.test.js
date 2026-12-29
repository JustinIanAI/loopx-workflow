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

  // Golden behavior check on lifecycle 5-state map, 9-state projection & terminal helper
  assert.deepStrictEqual(polyfill.impl.FIVE_STATE_MAP, {
    Proposed: 'Proposed',
    'Goal Bound': 'Proposed',
    Specified: 'Proposed',
    'Gate1 Authorized': 'Accepted',
    Executing: 'Implemented',
    'Partially Delivered': 'Implemented',
    'Feature Acceptance': 'Verified',
    'Goal Closed': 'Verified',
    Archived: 'Released',
  });
  assert.deepStrictEqual(
    polyfill.impl.deriveFeatureLifecycle9State({ terminal: 'archived' }),
    { feature_stage: 'Archived', adr0006_state: 'Released' },
  );
  assert.deepStrictEqual(
    polyfill.impl.deriveFeatureLifecycle9State({ goalBound: true, gate1Approved: true, allRequiredPrsMergedAndComplete: true }),
    { feature_stage: 'Feature Acceptance', adr0006_state: 'Verified' },
  );
  assert.deepStrictEqual(
    polyfill.impl.deriveFeatureLifecycle9State({ goalBound: true, gate1Approved: true, hasActiveTodoOrOpenPr: true }),
    { feature_stage: 'Executing', adr0006_state: 'Implemented' },
  );
  assert.deepStrictEqual(
    polyfill.impl.deriveFeatureLifecycle9State({ goalBound: false }),
    { feature_stage: 'Proposed', adr0006_state: 'Proposed' },
  );
  assert.strictEqual(polyfill.impl.isTodoTerminal({ status: 'completed' }), true);
  assert.strictEqual(polyfill.impl.isTodoTerminal({ status: 'closed' }), true);
  assert.strictEqual(polyfill.impl.isTodoTerminal({ status: 'open' }), false);
  assert.strictEqual(polyfill.impl.isTodoTerminal({ status: 'pending' }), false);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
