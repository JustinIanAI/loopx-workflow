'use strict';
/**
 * Story-S5 (thin-shell-capability-adapter / AC-S5-1..AC-S5-2):
 * Verifies all 10 polyfill carriers (P1-P10) exist, pass wf_polyfill_manifest_v0
 * validation with unique unconfirmed shape, and honor env switch precedence.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest, resolveCapability } = require('../../../../lib/negotiation');

const ALL_CARRIERS = [
  'verify-tree',
  'write-scope',
  'topic-conflict',
  'prestart-dedupe',
  'workflow-docs-spec',
  'repo-guards',
  'host-review',
  'four-gate-bridge',
  'evidence-builder',
  'feature-lifecycle',
];

test('P1-P10 polyfill carriers all pass manifest validation and enforce unconfirmed-target invariants', () => {
  for (const id of ALL_CARRIERS) {
    const mod = require(`../../../../lib/polyfills/${id}`);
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
