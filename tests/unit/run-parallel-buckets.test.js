'use strict';

// Regression guard for the pipe-truncation bug in scripts/run-parallel-buckets.mjs:
// writing a buffered bucket's stdout/stderr and then calling process.exit()
// drops everything past the ~64 KiB pipe buffer, which cuts the TAP tail
// (including the `# fail` summary). These tests spawn the real runner with a
// real pipe and assert the full payload survives with an accurate exit code.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const RUNNER = path.join(PROJECT_ROOT, 'scripts', 'run-parallel-buckets.mjs');
const MiB = 1024 * 1024;

function writeFile(root, rel, contents) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
  return full;
}

function runnerEnv() {
  // The outer `node --test` sets NODE_TEST_CONTEXT for its children; drop it so
  // the nested `node --test` invocations behave as independent runners.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

// Pin the reporter so the TAP tail assertion is stable across Node majors:
// the default reporter is TAP on Node 22 but spec on Node 25+, which drops the
// `# fail 1` summary line the truncation guard checks for.
const TAP_REPORTER = '--test-reporter=tap';

function runBuckets(buckets) {
  const pinned = buckets.map((args) => [TAP_REPORTER, ...args]);
  return spawnSync(process.execPath, [RUNNER, JSON.stringify({ buckets: pinned })], {
    encoding: 'buffer',
    maxBuffer: 64 * MiB,
    env: runnerEnv(),
  });
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}

test('buffered bucket keeps >1 MiB of piped stdout and its failing TAP tail', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-buckets-fail-'));
  try {
    const quiet = writeFile(root, 'quiet.test.js', [
      "'use strict';",
      "const { test } = require('node:test');",
      "test('quiet bucket', () => {});",
    ].join('\n'));
    const noisy = writeFile(root, 'noisy-fail.test.js', [
      "'use strict';",
      "const { test } = require('node:test');",
      `test('noisy failing bucket', () => { process.stdout.write('PIPE-START\\n' + 'a'.repeat(${MiB}) + '\\nPIPE-END\\n'); throw new Error('expected failure sentinel'); });`,
    ].join('\n'));

    const result = runBuckets([[quiet], [noisy]]);
    const out = result.stdout.toString('utf8');

    assert.strictEqual(result.status, 1, 'failing bucket exit code must propagate');
    assert.ok(out.includes('PIPE-START'), 'bucket output must not be dropped');
    assert.ok(out.includes('PIPE-END'), 'output past the 64 KiB pipe buffer must survive');
    assert.ok(out.includes('# fail 1'), 'TAP summary tail must survive the pipe');
    assert.ok(
      countOccurrences(out, 'a') >= MiB,
      `expected at least ${MiB} payload bytes, saw ${countOccurrences(out, 'a')}`,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('passing bucket keeps >256 KiB of piped stdout and exits 0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-buckets-pass-'));
  try {
    const quiet = writeFile(root, 'quiet.test.js', [
      "'use strict';",
      "const { test } = require('node:test');",
      "test('quiet bucket', () => {});",
    ].join('\n'));
    const noisy = writeFile(root, 'noisy-pass.test.js', [
      "'use strict';",
      "const { test } = require('node:test');",
      `test('noisy passing bucket', () => { process.stdout.write('PIPE-START\\n' + 'b'.repeat(${256 * 1024}) + '\\nPIPE-END\\n'); });`,
    ].join('\n'));

    const result = runBuckets([[quiet], [noisy]]);
    const out = result.stdout.toString('utf8');

    assert.strictEqual(result.status, 0, 'passing buckets must exit 0');
    assert.ok(out.includes('PIPE-START'));
    assert.ok(out.includes('PIPE-END'), 'output past the 64 KiB pipe buffer must survive');
    assert.ok(
      countOccurrences(out, 'b') >= 256 * 1024,
      'full payload bytes must reach the pipe',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
