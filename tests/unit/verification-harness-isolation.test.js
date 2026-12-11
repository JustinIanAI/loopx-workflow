'use strict';
/**
 * Concurrent Prove runs must not blame each other's declared outputs on the
 * caller repo. `snapshotIsolation()` therefore exempts **only the explicit
 * in-repo `--output-dir`** (P2-10). An untracked `cli-surface-proof.*` anywhere
 * else — e.g. `lib/cli-surface-proof.json` — is a real caller-repo mutation and
 * must stay visible. A tracked proof edit always fails closed (ADR-0034 D2).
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

test('isolation snapshot exempts only the declared --output-dir (P2-10)', () => {
  const root = makeRepo();
  try {
    const declaredOut = path.join(root, 'declared-proofs');
    const baseline = PROVE_MODULE.snapshotIsolation(root, declaredOut);
    assert.ok(baseline, 'snapshot must succeed in a git repo');

    // The run's own declared output directory is exempt.
    fs.mkdirSync(declaredOut, { recursive: true });
    fs.writeFileSync(path.join(declaredOut, 'cli-surface-proof.json'), '{"overall_status":"passed"}\n');
    fs.writeFileSync(path.join(declaredOut, 'cli-surface-proof.md'), '# proof\n');
    const withDeclared = PROVE_MODULE.snapshotIsolation(root, declaredOut);
    assert.deepStrictEqual(withDeclared.git_status, [], 'declared output dir must be filtered');
    assert.strictEqual(withDeclared.digest, baseline.digest, 'declared outputs are not caller-repo mutations');

    // An untracked proof artifact OUTSIDE the declared output dir is visible.
    const adhoc = path.join(root, '.adhoc-proof-x');
    fs.mkdirSync(adhoc);
    fs.writeFileSync(path.join(adhoc, 'cli-surface-proof.json'), '{"overall_status":"passed"}\n');
    const withAdhoc = PROVE_MODULE.snapshotIsolation(root, declaredOut);
    assert.ok(
      withAdhoc.git_status.some((l) => l.includes('.adhoc-proof-x/cli-surface-proof.json')),
      'a proof artifact outside the declared output dir must fail closed',
    );
    assert.notStrictEqual(withAdhoc.digest, baseline.digest);

    // `lib/cli-surface-proof.json` (the P2-10 exploit) must never be silently ignored.
    const libProof = path.join(root, 'lib/cli-surface-proof.json');
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    fs.writeFileSync(libProof, '{"overall_status":"passed"}\n');
    const withLib = PROVE_MODULE.snapshotIsolation(root, path.join(os.tmpdir(), 'vh-outside-repo'));
    assert.ok(
      withLib.git_status.some((l) => l.includes('lib/cli-surface-proof.json')),
      'outputDir outside the repo must not exempt any proof artifact',
    );

    // Any other untracked file still counts.
    fs.writeFileSync(path.join(root, 'stray.txt'), 'x\n');
    const withStray = PROVE_MODULE.snapshotIsolation(root, declaredOut);
    assert.ok(withStray.git_status.some((l) => l.includes('stray.txt')));

    // A tracked proof edit is never filtered.
    fs.writeFileSync(path.join(root, 'cli-surface-proof.json'), '{"v":1}\n');
    git(root, ['add', '-f', 'cli-surface-proof.json']);
    git(root, ['commit', '-q', '-m', 'track proof (regression fixture)']);
    const clean = PROVE_MODULE.snapshotIsolation(root, declaredOut);
    fs.writeFileSync(path.join(root, 'cli-surface-proof.json'), '{"v":2}\n');
    const edited = PROVE_MODULE.snapshotIsolation(root, declaredOut);
    assert.notStrictEqual(edited.digest, clean.digest, 'tracked proof edits must fail closed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
