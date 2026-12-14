const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');

test('run-unit-tests.mjs runs only the explicitly specified .test.js file without sweeping the full suite', () => {
  const target = path.join(ROOT, 'tests/unit/diagnostic-multibyte-var.test.js');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/run-unit-tests.mjs'), target], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /# tests 1\b/);
  assert.match(r.stdout, /# pass 1\b/);
});
