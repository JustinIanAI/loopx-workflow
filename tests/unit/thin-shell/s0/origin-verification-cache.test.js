'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

// Patch execFileSync before loading contract-binding / pre-review-check so we
// can observe exact `git ls-remote` invocations without touching production code.
const origExecFileSync = cp.execFileSync;
/** @type {string[][] | null} */
let recordedLsRemote = null;
cp.execFileSync = function patchedExecFileSync(file, args, opts) {
  if (recordedLsRemote && file === 'git' && Array.isArray(args) && args.includes('ls-remote')) {
    recordedLsRemote.push(args.slice());
  }
  return origExecFileSync.apply(this, arguments);
};

const f = require('./fixture');
const binding = require('../../../../lib/contract-binding');
const preReview = require('../../../../lib/workflows/pre-review-check');

const dirs = [];
let world;

function isFreezeRefLsRemote(args) {
  return args.some((a) => String(a).includes('contract-freezes/'));
}

function withLsRemoteTrace(fn) {
  const calls = [];
  recordedLsRemote = calls;
  try {
    const result = fn();
    const baselineCalls = calls.filter((args) => !isFreezeRefLsRemote(args));
    return { result, calls, baselineCalls };
  } finally {
    recordedLsRemote = null;
  }
}

function makeFreshClone(prefix, slice = 'S1') {
  const clone = f.cloneFresh(world, { prefix });
  f.makeBranch(clone, `feature/${world.feature}/${slice}`);
  dirs.push(clone);
  return clone;
}

test.before(() => {
  world = f.makeStrictWorld({ prefix: 's0-origin-cache-world-' });
  dirs.push(world.dir, world.bare);
});

test.after(() => {
  cp.execFileSync = origExecFileSync;
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('runPreReviewCheck and runWriteScopeGuard execute at most 1 baseline ls-remote call for default-branch baseline', () => {
  const clone = makeFreshClone('s0-origin-cache-default-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = { cached: true };\n');
  assert.equal(f.git(clone, ['symbolic-ref', 'refs/remotes/origin/HEAD']), 'refs/remotes/origin/main');

  // 1. Standard non-feature pre-review (no freeze refs): total ls-remote count is literally 1.
  const stdClone = f.cloneFresh(world, { prefix: 's0-origin-cache-std-' });
  dirs.push(stdClone);
  f.makeBranch(stdClone, 'fix/unrelated-change');
  f.commitFile(stdClone, 'README.md', '# updated\n');
  const stdTrace = withLsRemoteTrace(() => preReview.runPreReviewCheck(
    { projectRoot: stdClone },
    { quiet: true, enforceL1: false },
  ));
  assert.equal(stdTrace.result.ok, true, JSON.stringify(stdTrace.result.violations));
  assert.equal(stdTrace.calls.length, 1, `expected exactly 1 total ls-remote call, got ${JSON.stringify(stdTrace.calls)}`);
  assert.deepEqual(stdTrace.calls[0].slice(-3), ['--symref', 'origin', 'HEAD']);
  assert.equal(
    stdTrace.calls.some((args) => args.includes('refs/heads/main')),
    false,
    `refs/heads/main must not be queried separately: ${JSON.stringify(stdTrace.calls)}`,
  );

  // 2. Strict feature runPreReviewCheck (l0-only) shares one originCache across
  // baselineRefRejection, runWriteScopeGuard, and resolveLiveBinding.
  const preTrace = withLsRemoteTrace(() => preReview.runPreReviewCheck(
    { projectRoot: clone },
    { quiet: true, enforceL1: false, feature: world.feature, goalId: world.goal, cliSlice: 'S1', cliRole: 'slice' },
  ));
  assert.equal(preTrace.result.ok, true, JSON.stringify(preTrace.result.violations));
  assert.equal(preTrace.result.l0['write-scope-guard'].ok, true, JSON.stringify(preTrace.result.l0['write-scope-guard'].violations));
  assert.equal(preTrace.baselineCalls.length, 1, `expected exactly 1 baseline ls-remote call, got ${JSON.stringify(preTrace.baselineCalls)}`);
  assert.deepEqual(preTrace.baselineCalls[0].slice(-3), ['--symref', 'origin', 'HEAD']);
  assert.equal(
    preTrace.baselineCalls.some((args) => args.includes('refs/heads/main')),
    false,
    `refs/heads/main must not be queried separately: ${JSON.stringify(preTrace.baselineCalls)}`,
  );

  // 3. Direct runWriteScopeGuard with explicit baseBranch='main' initializes a
  // local per-call originCache and reuses auth.oid without querying refs/heads/main.
  const guardTrace = withLsRemoteTrace(() => preReview.runWriteScopeGuard(clone, {
    feature: world.feature,
    branch: `feature/${world.feature}/S1`,
    baseBranch: 'main',
    changedFiles: ['lib/paths.js'],
    goalId: world.goal,
    cliSlice: 'S1',
    cliRole: 'slice',
  }));
  assert.equal(guardTrace.result.ok, true, JSON.stringify(guardTrace.result.violations));
  assert.equal(guardTrace.baselineCalls.length, 1, `expected exactly 1 baseline ls-remote call, got ${JSON.stringify(guardTrace.baselineCalls)}`);
  assert.deepEqual(guardTrace.baselineCalls[0].slice(-3), ['--symref', 'origin', 'HEAD']);
  assert.equal(
    guardTrace.baselineCalls.some((args) => args.includes('refs/heads/main')),
    false,
    `refs/heads/main must not be queried separately: ${JSON.stringify(guardTrace.baselineCalls)}`,
  );
});

test('non-default explicit prBaseRef still queries refs/heads/<branch> and fails closed on OID mismatch', () => {
  const clone = makeFreshClone('s0-origin-cache-prbase-');
  const bareCopyDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-origin-cache-prbase-origin-'));
  dirs.push(bareCopyDir);
  const bareCopy = path.join(bareCopyDir, 'origin.git');
  fs.cpSync(world.bare, bareCopy, { recursive: true });
  f.git(clone, ['remote', 'set-url', 'origin', bareCopy]);

  // Create a non-default release/1.x branch on origin and fetch it locally.
  const mainOid = f.git(clone, ['rev-parse', 'refs/remotes/origin/main']);
  f.git(bareCopy, ['update-ref', 'refs/heads/release/1.x', mainOid]);
  f.git(clone, ['fetch', '-q', 'origin', '+refs/heads/release/1.x:refs/remotes/origin/release/1.x']);
  f.commitFile(clone, 'lib/paths.js', 'module.exports = { releaseBase: true };\n');

  const okTrace = withLsRemoteTrace(() => preReview.runPreReviewCheck(
    { projectRoot: clone },
    {
      quiet: true, enforceL1: false, feature: world.feature, goalId: world.goal,
      cliSlice: 'S1', cliRole: 'slice', base: 'release/1.x', prBaseRef: 'release/1.x',
    },
  ));
  assert.equal(okTrace.result.ok, true, JSON.stringify(okTrace.result.violations));
  assert.equal(okTrace.baselineCalls.length, 2, `expected 2 baseline ls-remote calls (HEAD + release/1.x), got ${JSON.stringify(okTrace.baselineCalls)}`);
  assert.equal(okTrace.baselineCalls.filter((a) => a.includes('--symref')).length, 1);
  assert.equal(okTrace.baselineCalls.filter((a) => a.includes('refs/heads/release/1.x')).length, 1);

  // Forge local origin/release/1.x to candidate HEAD => must fail closed.
  f.git(clone, ['update-ref', 'refs/remotes/origin/release/1.x', 'HEAD']);
  const failTrace = withLsRemoteTrace(() => preReview.runPreReviewCheck(
    { projectRoot: clone },
    {
      quiet: true, enforceL1: false, feature: world.feature, goalId: world.goal,
      cliSlice: 'S1', cliRole: 'slice', base: 'release/1.x', prBaseRef: 'release/1.x',
    },
  ));
  assert.equal(failTrace.result.ok, false);
  assert.match(failTrace.result.violations.join('\n'), /SLICE_ANCHOR_UNVERIFIED/);
  assert.equal(failTrace.baselineCalls.filter((a) => a.includes('refs/heads/release/1.x')).length, 1);
});

test('legacy main/master alias still queries refs/heads/master and fails closed on OID mismatch', () => {
  const clone = makeFreshClone('s0-origin-cache-legacy-alias-');
  const bareCopyDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-origin-cache-alias-origin-'));
  dirs.push(bareCopyDir);
  const bareCopy = path.join(bareCopyDir, 'origin.git');
  fs.cpSync(world.bare, bareCopy, { recursive: true });
  f.git(clone, ['remote', 'set-url', 'origin', bareCopy]);

  // Remote default is main; also expose legacy refs/heads/master at the same OID.
  const mainOid = f.git(clone, ['rev-parse', 'refs/remotes/origin/main']);
  f.git(bareCopy, ['update-ref', 'refs/heads/master', mainOid]);
  f.git(clone, ['fetch', '-q', 'origin', '+refs/heads/master:refs/remotes/origin/master']);

  const okTrace = withLsRemoteTrace(() => binding.baselineRefRejection(
    clone, 'master', `feature/${world.feature}/S1`, { originCache: {} },
  ));
  assert.equal(okTrace.result, '');
  assert.equal(okTrace.baselineCalls.length, 2, `expected HEAD + refs/heads/master, got ${JSON.stringify(okTrace.baselineCalls)}`);
  assert.equal(okTrace.baselineCalls.filter((a) => a.includes('refs/heads/master')).length, 1);

  // Advance remote refs/heads/master while keeping local refs/remotes/origin/master
  // at mainOid => remoteDefaultBranchMatches passes, ls-remote master detects OID mismatch.
  f.commitFile(clone, 'lib/paths.js', 'module.exports = { aliasDrift: true };\n');
  const headOid = f.git(clone, ['rev-parse', 'HEAD']);
  f.git(clone, ['push', '-q', 'origin', `${headOid}:refs/heads/master`]);
  f.git(clone, ['update-ref', 'refs/remotes/origin/master', mainOid]);
  const mismatchTrace = withLsRemoteTrace(() => binding.baselineRefRejection(
    clone, 'master', `feature/${world.feature}/S1`, { originCache: {} },
  ));
  assert.match(mismatchTrace.result, /OID 不一致/);
  assert.equal(mismatchTrace.baselineCalls.filter((a) => a.includes('refs/heads/master')).length, 1);
});

test('zero global mutable state and cache keying by (repoRoot, originUrl)', () => {
  const clone = makeFreshClone('s0-origin-cache-isolation-');
  const bareCopyDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-origin-cache-iso-origin-'));
  dirs.push(bareCopyDir);
  const bareA = path.join(bareCopyDir, 'origin-a.git');
  const bareB = path.join(bareCopyDir, 'origin-b.git');
  fs.cpSync(world.bare, bareA, { recursive: true });
  fs.cpSync(world.bare, bareB, { recursive: true });
  f.git(clone, ['remote', 'set-url', 'origin', bareA]);
  const mainOid = f.git(clone, ['rev-parse', 'refs/remotes/origin/main']);

  // First call passes against bareA.
  const first = binding.defaultBaselineRejection(clone, `feature/${world.feature}/S1`);
  assert.equal(first, '');

  // Mutate bareA's main while keeping clone's local origin/main at mainOid; a
  // fresh call with no shared originCache must observe the new remote OID.
  f.commitFile(clone, 'lib/paths.js', 'module.exports = { movedOrigin: true };\n');
  const newOid = f.git(clone, ['rev-parse', 'HEAD']);
  f.git(clone, ['push', '-q', 'origin', `${newOid}:refs/heads/main`]);
  f.git(clone, ['update-ref', 'refs/remotes/origin/main', mainOid]);
  const second = binding.defaultBaselineRejection(clone, `feature/${world.feature}/S1`);
  assert.match(second, /OID 不一致/);

  // Even when sharing one originCache object, switching remote.origin.url from
  // bareA (drifted) to bareB (matching) must not reuse bareA's cached entry.
  const sharedCache = {};
  const againstA = binding.defaultBaselineRejection(clone, `feature/${world.feature}/S1`, { originCache: sharedCache });
  assert.match(againstA, /OID 不一致/);
  f.git(clone, ['remote', 'set-url', 'origin', bareB]);
  const againstB = withLsRemoteTrace(() => binding.defaultBaselineRejection(
    clone, `feature/${world.feature}/S1`, { originCache: sharedCache },
  ));
  assert.equal(againstB.result, '');
  assert.equal(againstB.baselineCalls.length, 1, 'changing originUrl must trigger a fresh ls-remote lookup');
});
