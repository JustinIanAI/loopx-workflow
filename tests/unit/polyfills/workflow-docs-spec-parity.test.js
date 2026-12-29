'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { validatePolyfillManifest } = require('../../../lib/negotiation');
const polyfill = require('../../../lib/polyfills/workflow-docs-spec');

test('P5 workflow-docs-spec manifest, env switch, self-check fail-closed, and golden CLI behavior', () => {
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

  // Golden CLI check: script exists and fails closed with explicit --base error when omitted
  assert.ok(fs.existsSync(polyfill.impl.scriptPath));
  const r = spawnSync(process.execPath, [polyfill.impl.scriptPath], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /--base/);
  assert.strictEqual(polyfill.evaluateRetireWhen({}).retire_ready, false);
});
