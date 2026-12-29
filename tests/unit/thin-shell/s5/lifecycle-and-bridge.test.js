'use strict';
/**
 * Story-S5 (thin-shell-capability-adapter / AC-S5-1..AC-S5-2):
 * Verifies S5's own polyfill carriers (P8-P10) using static literal imports so
 * independent per-slice retirement of S3/S4 carriers never breaks this suite
 * and §7.5 cleanup static analysis can resolve each reference directly.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest, resolveCapability } = require('../../../../lib/negotiation');
const fourGateBridge = require('../../../../lib/polyfills/four-gate-bridge');
const evidenceBuilder = require('../../../../lib/polyfills/evidence-builder');
const featureLifecycle = require('../../../../lib/polyfills/feature-lifecycle');

const S5_CARRIERS = [
  ['four-gate-bridge', fourGateBridge],
  ['evidence-builder', evidenceBuilder],
  ['feature-lifecycle', featureLifecycle],
];

test('P8-P10 S5 polyfill carriers pass manifest validation and enforce unconfirmed-target invariants', () => {
  for (const [id, mod] of S5_CARRIERS) {
    assert.strictEqual(mod.manifest.id, id);
    const mv = validatePolyfillManifest(mod.manifest);
    assert.strictEqual(mv.ok, true, `${id}: ${mv.errors.join('; ')}`);
    assert.strictEqual(mv.unconfirmed_target, true, `${id} must declare unconfirmed capability_id: null`);
    const res = resolveCapability(mod.manifest, { localSelfCheck: 'unknown' });
    assert.notStrictEqual(res.decision, 'native', `${id} must never return native while unconfirmed`);
    assert.strictEqual(res.allow_native_delegation, false, `${id} must forbid native delegation`);
    assert.strictEqual(mod.evaluateRetireWhen({}).retire_ready, false, `${id} retire_when must be false`);
  }
});
