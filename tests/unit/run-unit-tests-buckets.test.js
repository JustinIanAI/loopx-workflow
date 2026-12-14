'use strict';

// Coverage for the two-bucket split in scripts/run-unit-tests.mjs
// (planParallelBatches + the runUnitTests path that consumes it).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const RUNNER = path.join(PROJECT_ROOT, 'scripts', 'run-unit-tests.mjs');
const RUNNER_URL = pathToFileURL(RUNNER).href;

function loadRunner() {
  return import(RUNNER_URL);
}

function writeFile(root, rel, contents) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
  return full;
}

function markerTest(name, markerFile) {
  return [
    "'use strict';",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { test } = require('node:test');",
    `test('${name}', () => { fs.writeFileSync(path.join(process.env.LOOPX_BUCKET_MARKER_DIR, '${markerFile}'), 'ran'); });`,
    '',
  ].join('\n');
}

test('planParallelBatches isolates verification-harness files into a second bucket', async () => {
  const { planParallelBatches } = await loadRunner();
  const files = [
    '/tmp/other-a.test.js',
    '/tmp/verification-harness-alpha.test.js',
    '/tmp/other-b.test.js',
    '/tmp/verification-harness-beta.test.js',
  ];

  const plan = planParallelBatches(files, 4);

  assert.strictEqual(plan.buckets, true, 'harness + other files with >=4 jobs must split');
  assert.deepStrictEqual(plan.otherFiles, ['/tmp/other-a.test.js', '/tmp/other-b.test.js']);
  assert.deepStrictEqual(plan.harnessFiles, [
    '/tmp/verification-harness-alpha.test.js',
    '/tmp/verification-harness-beta.test.js',
  ]);
  assert.strictEqual(plan.totalJobs, 4);
  assert.strictEqual(plan.harnessJobs, 2, 'harness bucket is capped by totalJobs / 2');
});

test('planParallelBatches keeps a single bucket when a split cannot pay off', async () => {
  const { planParallelBatches } = await loadRunner();

  assert.strictEqual(planParallelBatches(['/tmp/a.test.js'], 8).buckets, false, 'no harness files');
  assert.strictEqual(
    planParallelBatches(['/tmp/verification-harness-a.test.js'], 8).buckets,
    false,
    'no other files',
  );

  const lowJobs = planParallelBatches(['/tmp/a.test.js', '/tmp/verification-harness-a.test.js'], 3);
  assert.strictEqual(lowJobs.buckets, false, 'below four jobs the split is not worth it');
  assert.deepStrictEqual(lowJobs.files, ['/tmp/a.test.js', '/tmp/verification-harness-a.test.js']);
});

test('runUnitTests runs the serial batch plus both parallel buckets', async () => {
  const { runUnitTests } = await loadRunner();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-two-buckets-'));
  const markerDir = path.join(root, 'markers');
  const stderrChunks = [];
  const previousConcurrency = process.env.LOOPX_TEST_CONCURRENCY;
  fs.mkdirSync(markerDir, { recursive: true });

  try {
    writeFile(root, 'serial-only.list', 'serial.test.js\n');
    writeFile(root, 'serial.test.js', markerTest('serial sentinel', 'serial'));
    writeFile(root, 'verification-harness-alpha.test.js', markerTest('harness sentinel', 'harness'));
    writeFile(root, 'other-beta.test.js', markerTest('other sentinel', 'other'));

    process.env.LOOPX_TEST_CONCURRENCY = '4';
    const env = { ...process.env, LOOPX_BUCKET_MARKER_DIR: markerDir };
    delete env.NODE_TEST_CONTEXT;

    const code = runUnitTests(root, [], {
      stdio: 'pipe',
      env,
      stderr: { write: (chunk) => stderrChunks.push(String(chunk)) },
    });

    assert.strictEqual(code, 0, stderrChunks.join(''));
    for (const marker of ['serial', 'harness', 'other']) {
      assert.ok(
        fs.existsSync(path.join(markerDir, marker)),
        `${marker} batch must execute (serial batch and both parallel buckets)`,
      );
    }
  } finally {
    if (previousConcurrency === undefined) delete process.env.LOOPX_TEST_CONCURRENCY;
    else process.env.LOOPX_TEST_CONCURRENCY = previousConcurrency;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
