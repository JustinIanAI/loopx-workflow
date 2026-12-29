'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/evidence-builder');

test('P9 evidence-builder manifest, env switch, self-check fail-closed, and golden impl behavior', () => {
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

  // Golden behavior check on evidence-builder helpers
  const sampleDiff = 'diff --git a/a.js b/a.js\n+line1\n+line2\n-old\n';
  const stats = polyfill.impl.diffStats(sampleDiff);
  assert.strictEqual(stats.additions, 2);
  assert.strictEqual(stats.deletions, 1);

  const fileDiffs = polyfill.impl.splitFileDiffs(sampleDiff);
  assert.strictEqual(fileDiffs.has('a.js'), true);

  const matrix = polyfill.impl.buildValidationMatrix(
    { typecheck: 0, lint: 0, build: 0 },
    { headOid: 'abc1234' },
  );
  assert.strictEqual(matrix.find((r) => r.case_id === 'typecheck').status, 'passed');
  assert.strictEqual(matrix.find((r) => r.case_id === 'lint').status, 'passed');
  assert.strictEqual(matrix.find((r) => r.case_id === 'build').status, 'passed');
  assert.strictEqual(matrix.find((r) => r.case_id === 'test').status, 'unverified');
  assert.strictEqual(matrix.find((r) => r.case_id === 'test').command_or_check, 'npm run test');
  assert.match(matrix.find((r) => r.case_id === 'test').result, /NOT_RUN/);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
