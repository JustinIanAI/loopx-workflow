'use strict';
/**
 * Concurrent Prove runs must not blame each other's declared outputs on the
 * caller repo. `snapshotIsolation()` therefore ignores *untracked* proof
 * artifacts emitted through another run's explicit in-repo `--output-dir`,
 * while still failing closed on every other caller-repo change — including a
 * tracked proof edit (ADR-0034 D2 forbids tracked proofs in the first place).
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PROVE_MODULE } = require('./helpers/verification-harness-helper');

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vh-isolation-'));
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'isolation@example.com']);
  git(root, ['config', 'user.name', 'isolation']);
  fs.writeFileSync(path.join(root, 'README.md'), '# fixture\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '.loopx/\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'init']);
  return root;
}

test('isolation snapshot ignores untracked proof artifacts but no other caller-repo change', () => {
  const root = makeRepo();
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vh-isolation-out-'));
  try {
    const baseline = PROVE_MODULE.snapshotIsolation(root, outputDir);
    assert.ok(baseline, 'snapshot must succeed in a git repo');

    // A concurrent Prove run emitting into its own in-repo ad-hoc output dir.
    const adhoc = path.join(root, '.adhoc-proof-x');
    fs.mkdirSync(adhoc);
    fs.writeFileSync(path.join(adhoc, 'cli-surface-proof.json'), '{"overall_status":"passed"}\n');
    fs.writeFileSync(path.join(adhoc, 'cli-surface-proof.md'), '# proof\n');
    const withProofs = PROVE_MODULE.snapshotIsolation(root, outputDir);
    assert.deepStrictEqual(withProofs.git_status, [], 'untracked proof artifacts must be filtered');
    assert.strictEqual(withProofs.digest, baseline.digest, 'declared outputs are not caller-repo mutations');

    // Any other untracked file still counts.
    fs.writeFileSync(path.join(root, 'stray.txt'), 'x\n');
    const withStray = PROVE_MODULE.snapshotIsolation(root, outputDir);
    assert.notStrictEqual(withStray.digest, baseline.digest, 'unrelated untracked files must fail closed');

    // A tracked proof edit is never filtered (only the `??` form is ignored).
    fs.writeFileSync(path.join(root, 'cli-surface-proof.json'), '{"v":1}\n');
    git(root, ['add', '-f', 'cli-surface-proof.json']);
    git(root, ['commit', '-q', '-m', 'track proof (regression fixture)']);
    const clean = PROVE_MODULE.snapshotIsolation(root, outputDir);
    fs.writeFileSync(path.join(root, 'cli-surface-proof.json'), '{"v":2}\n');
    const edited = PROVE_MODULE.snapshotIsolation(root, outputDir);
    assert.notStrictEqual(edited.digest, clean.digest, 'tracked proof edits must fail closed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});
