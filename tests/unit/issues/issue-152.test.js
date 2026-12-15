'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHermeticRepo } = require('../helpers/hermetic-repo');
const { loadReviewArtifact, listReviewArtifactsForPr } = require('../../../lib/review/cache-store');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const HEAD = 'a'.repeat(40);
const PR = 152;
const VALID = {
  schema_version: 'loopx_flow_review_cache_v1',
  native_check: { ok: true },
  result_payload: { schema_version: 'pull_request_review_result_v1' },
};

function fixture(context) {
  const sandbox = createHermeticRepo({ prefix: 'issue-152-' });
  context.after(() => sandbox.cleanup());
  const cacheDir = path.join(sandbox.root, '.loopx/cache/reviews');
  fs.mkdirSync(cacheDir, { recursive: true });
  const marker = path.join(cacheDir, PR + '@' + HEAD + '.json');
  const job = path.join(sandbox.tmp, 'review-job.json');
  const calls = path.join(sandbox.tmp, 'loader-calls.json');
  fs.writeFileSync(job, JSON.stringify({ pr: PR, head_oid: HEAD.toUpperCase(), state: 'running' }));
  return { ...sandbox, root: fs.realpathSync(sandbox.root), cacheDir, marker, job, calls };
}

function runConsumer(sandbox, consumer, replacement, exitCode = 0) {
  const loaderPath = path.join(PROJECT_ROOT, 'lib/review/cache-store.js');
  const modulePath = path.join(PROJECT_ROOT, consumer === 'worker'
    ? 'lib/review/job-handle.js' : 'lib/workflows/review-job.js');
  const script = [
    "const fs = require('node:fs');",
    replacement === undefined ? '' :
      'require(' + JSON.stringify(loaderPath) + ').loadReviewArtifact = (...args) => {' +
      'fs.writeFileSync(' + JSON.stringify(sandbox.calls) + ', JSON.stringify(args));' +
      'return ' + JSON.stringify(replacement) + '; };',
    consumer === 'worker'
      ? 'require(' + JSON.stringify(modulePath) + ').initJobWorker({jobFile:' + JSON.stringify(sandbox.job) + '});'
      : 'require(' + JSON.stringify(modulePath) + ').printJobStatus(' +
        [sandbox.root, PR, sandbox.job].map((value) => JSON.stringify(value)).join(',') + ');',
    'process.exit(' + exitCode + ');',
  ].join('\n');
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: sandbox.root, env: sandbox.env, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, exitCode, result.stderr);
  return consumer === 'worker'
    ? JSON.parse(fs.readFileSync(sandbox.job, 'utf8')).state === 'published'
    : /complete: true/.test(result.stdout);
}

const CASES = [
  ['valid v1', VALID, true],
  ['AC2.5 v0 cache', { ...VALID, schema_version: 'loopx_flow_review_cache_v0' }, false],
  ['missing cache schema', { native_check: VALID.native_check, result_payload: VALID.result_payload }, false],
  ['native rejection', { ...VALID, native_check: { ok: false } }, false],
  ['truthy native ok', { ...VALID, native_check: { ok: 'true' } }, false],
  ['missing native check', { ...VALID, native_check: null }, false],
  ['missing result', { ...VALID, result_payload: null }, false],
  ['wrong result schema', { ...VALID, result_payload: { schema_version: 'pull_request_review_result_v0' } }, false],
  ['null artifact', null, false],
];

test('issue #152: loader, status and worker agree on the completion matrix', (context) => {
  const sandbox = fixture(context);
  for (const [label, artifact, complete] of CASES) {
    fs.writeFileSync(sandbox.marker, JSON.stringify(artifact));
    assert.equal(Boolean(loadReviewArtifact(PR, HEAD.toUpperCase(), sandbox.root)), complete, label);
    for (const consumer of ['status', 'worker']) {
      assert.equal(runConsumer(sandbox, consumer), complete, consumer + ': ' + label);
    }
  }
  for (const invalid of ['{broken json', undefined]) {
    if (invalid === undefined) fs.unlinkSync(sandbox.marker);
    else fs.writeFileSync(sandbox.marker, invalid);
    assert.equal(loadReviewArtifact(PR, HEAD, sandbox.root), null);
    for (const consumer of ['status', 'worker']) assert.equal(runConsumer(sandbox, consumer), false);
  }
});

for (const consumer of ['status', 'worker']) {
  test('issue #152: ' + consumer + ' delegates both acceptance and rejection to the loader', (context) => {
    const sandbox = fixture(context);
    assert.equal(runConsumer(sandbox, consumer, VALID), true, 'authority can accept without a local marker');
    assert.deepEqual(JSON.parse(fs.readFileSync(sandbox.calls, 'utf8')), [PR, consumer === 'worker' ? HEAD : HEAD.toUpperCase(), sandbox.root]);
    fs.writeFileSync(sandbox.marker, JSON.stringify(VALID));
    assert.equal(runConsumer(sandbox, consumer, null), false, 'authority rejection wins over a valid local marker');
    assert.deepEqual(JSON.parse(fs.readFileSync(sandbox.calls, 'utf8')), [PR, consumer === 'worker' ? HEAD : HEAD.toUpperCase(), sandbox.root]);
  });
}

test('issue #152: a nonzero worker exit cannot publish a complete artifact', (context) => {
  const sandbox = fixture(context);
  fs.writeFileSync(sandbox.marker, JSON.stringify(VALID));
  assert.equal(runConsumer(sandbox, 'worker', undefined, 1), false);
  assert.equal(JSON.parse(fs.readFileSync(sandbox.job, 'utf8')).last_error, 'worker exited with code 1');
});

test('issue #152: completion predicates are absent from consumers', () => {
  for (const relative of [
    'lib/workflows/review-job.js', 'lib/review/job-handle.js',
    'lib/review/pipeline-steps.js', 'lib/review/host-delegation.js',
    'skills/code-review/scripts/authentic-review.js',
  ]) {
    const source = fs.readFileSync(path.join(PROJECT_ROOT, relative), 'utf8');
    assert.doesNotMatch(source, /schema_version\s*(?:===|!==)\s*['"](?:loopx_flow_review_cache_v1|pull_request_review_result_v1)['"]/, relative);
    assert.doesNotMatch(source, /native_check\.ok\s*(?:===|!==)/, relative);
  }
});

test('issue #152: debounce lists only artifacts accepted by the authoritative loader', (context) => {
  const sandbox = fixture(context);
  fs.writeFileSync(sandbox.marker, JSON.stringify({ ...VALID, reviewed_at: '2026-12-01T00:00:00Z' }));
  const newerHead = 'b'.repeat(40);
  fs.writeFileSync(path.join(sandbox.cacheDir, PR + '@' + newerHead + '.json'),
    JSON.stringify({ ...VALID, reviewed_at: '2026-12-02T00:00:00Z' }));
  for (const [index, [, artifact, complete]] of CASES.entries()) {
    if (complete) continue;
    fs.writeFileSync(path.join(sandbox.cacheDir, PR + '@invalid-' + index + '.json'), JSON.stringify(artifact));
  }
  fs.writeFileSync(path.join(sandbox.cacheDir, '153@other.json'), JSON.stringify(VALID));
  assert.deepEqual(listReviewArtifactsForPr(PR, sandbox.root).map((artifact) => artifact.reviewed_at),
    ['2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z']);
  assert.equal(loadReviewArtifact(PR, 'c'.repeat(40), sandbox.root), null);
});
