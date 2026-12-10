'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  REAL_PROJECT_ROOT,
  createHermeticRepo,
  snapshotRealProject,
  diffSnapshots,
} = require('../helpers/hermetic-repo');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');

function read(rel) {
  return fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
}

test('1. dead repo-isolation rename helper is removed', () => {
  assert.strictEqual(
    fs.existsSync(path.join(PROJECT_ROOT, 'tests/unit/helpers/repo-isolation.js')),
    false,
    'repo-isolation.js must not remain as a loaded gun for real config renames',
  );
});

test('2. fail-closed-hardening uses a hermetic repo config fixture', () => {
  const src = read('tests/unit/fail-closed-hardening.test.js');
  assert.match(src, /createHermeticRepo/, 'test must create an isolated repo');
  assert.doesNotMatch(
    src,
    /const PROJECT_ROOT = path\.resolve\(__dirname, '\.\.\/\.\.'\)/,
    'test must not bind PROJECT_ROOT to the real checkout',
  );
});

test('3. env-governance rule test is sandboxed and the real audit is separate', () => {
  const ruleTest = read('tests/unit/env-governance.test.js');
  assert.match(ruleTest, /sandbox fixture/, 'generic rule test must use a sandbox fixture');
  assert.doesNotMatch(ruleTest, /真实项目 registry 完整性/, 'real registry audit must not live in the generic rule test');
  const auditPath = path.join(PROJECT_ROOT, 'tests/unit/env-governance-real-registry.test.js');
  assert.strictEqual(fs.existsSync(auditPath), true, 'read-only real registry audit must be a separate test file');
  assert.match(fs.readFileSync(auditPath, 'utf8'), /只读|read-only/, 'real audit must declare its read-only boundary');
});

test('4. hermetic clone origin is a temp bare repo, not the real checkout', () => {
  const sandbox = createHermeticRepo({ prefix: 'issue-139-origin-' });
  try {
    const origin = execFileSync('git', ['-C', sandbox.root, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
    }).trim();
    assert.notStrictEqual(path.resolve(origin), REAL_PROJECT_ROOT);
    assert.strictEqual(fs.existsSync(origin), true, 'temp bare origin must exist');
  } finally {
    sandbox.cleanup();
  }
});

test('5. snapshot covers key tracked files and diff detection is testable', () => {
  const before = snapshotRealProject();
  assert.ok(before.tracked && before.tracked['bin/loopx-flow'], 'snapshot must hash key tracked files');
  assert.deepStrictEqual(
    diffSnapshots({ registry: 'a', branch: 'main' }, { registry: 'b', branch: 'main' }),
    ['registry'],
  );
});

test('6. helper copies untracked production files into the clone', () => {
  const src = read('tests/unit/helpers/hermetic-repo.js');
  assert.match(src, /ls-files[\s\S]*--others|untracked/, 'helper must copy non-ignored untracked files');
});

test('7. gate-lint enforces the hermetic and temp-artifact boundary in code', () => {
  assert.match(read('scripts/lint-runner.js'), /os\\\.tmpdir|LOOPX_TMP_DIR/);
});
