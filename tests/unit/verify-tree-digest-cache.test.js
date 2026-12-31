'use strict';
/**
 * Regression tests for single-pass VerifyTree observation and scoped digest caching:
 *   - observeVerifyTree calls io.readDigest at most once per unique ref across all nodes;
 *   - computeVerifyTreeSourceDigest spawns `git ls-files` at most once and matches uncached readRefDigest;
 *   - createDigestReader is strictly scoped (no cross-instance stale cache) and handles edge cases identically;
 *   - readValidGateReceipt returns source_digest and shares an injected digest reader;
 *   - cmdCheck cache-hit path spawns `git ls-files` at most once across receipt check, refresh, typecheck-all, and cli-surface-oracle;
 *   - evaluatePreReview and readFourGateReceipt default to a scoped digest reader.
 */
const { describe, test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const verifyTree = require('../../lib/domain/verify-tree');
const gateCache = require('../../lib/workflows/gate-cache');

const tempDirs = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

/**
 * Load a fresh copy of a CJS module with `child_process.execFileSync` instrumented
 * to count `git ls-files` invocations, then restore the module cache cleanly.
 */
function withInstrumentedExecFileSync(moduleRelPaths, fn) {
  const origExecFileSync = cp.execFileSync;
  let gitLsFilesCount = 0;
  const resolvedPaths = moduleRelPaths.map((rel) => require.resolve(path.join(PROJECT_ROOT, rel)));
  const savedCache = new Map();
  for (const p of resolvedPaths) {
    savedCache.set(p, require.cache[p]);
    delete require.cache[p];
  }
  cp.execFileSync = function instrumentedExecFileSync(file, args, options) {
    if (file === 'git' && Array.isArray(args) && args.includes('ls-files')) {
      gitLsFilesCount += 1;
    }
    return origExecFileSync.call(this, file, args, options);
  };
  try {
    const loaded = resolvedPaths.map((p) => require(p));
    return fn(loaded, () => gitLsFilesCount, () => { gitLsFilesCount = 0; });
  } finally {
    cp.execFileSync = origExecFileSync;
    for (const p of resolvedPaths) {
      if (savedCache.get(p)) require.cache[p] = savedCache.get(p);
      else delete require.cache[p];
    }
  }
}

function makeGitRepo() {
  const dir = scratch('vt-digest-cache-');
  cp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  cp.execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  cp.execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.loopx/\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n');
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: ci\n');
  fs.mkdirSync(path.join(dir, 'skills/demo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills/demo/SKILL.md'), '# skill v1\n');
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts/lint-runner.js'), '// lint\n');
  cp.execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  cp.execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore' });
  const head = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  cp.execFileSync('git', ['update-ref', 'refs/remotes/origin/main', head], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('observeVerifyTree: single-pass with per-call readDigest memoization', () => {
  test('calls io.readDigest at most once per unique ref across all VERIFY_TREE_NODES', () => {
    const counts = new Map();
    const reader = gateCache.createDigestReader(PROJECT_ROOT);
    const io = {
      readDigest(ref) {
        counts.set(ref, (counts.get(ref) || 0) + 1);
        return reader(ref);
      },
    };
    const obs = verifyTree.observeVerifyTree({ io, receipts: {} });
    assert.strictEqual(obs.nodes.length, verifyTree.VERIFY_TREE_NODES.length);
    for (const [ref, count] of counts.entries()) {
      assert.strictEqual(count, 1, `expected ref ${ref} to be read once, got ${count}`);
    }
  });

  test('produces byte-identical node states and digests compared to uncached computeNodeInputDigest', () => {
    const reader = gateCache.createDigestReader(PROJECT_ROOT);
    const receipts = {};
    for (const node of verifyTree.TREE.slice(0, 5)) {
      const d = verifyTree.computeNodeInputDigest(node, { readDigest: (ref) => gateCache.readRefDigest(PROJECT_ROOT, ref) });
      receipts[node.id] = { source_digest: d, status: 'passed' };
    }
    const obs = verifyTree.observeVerifyTree({ io: reader, receipts });
    for (const entry of obs.nodes) {
      const node = verifyTree.getNode(entry.id);
      const expectedDigest = verifyTree.computeNodeInputDigest(node, { readDigest: (ref) => gateCache.readRefDigest(PROJECT_ROOT, ref) });
      assert.strictEqual(entry.digest, expectedDigest, `digest mismatch for ${entry.id}`);
      if (receipts[entry.id] && expectedDigest != null) {
        assert.strictEqual(entry.state, verifyTree.STATES.CURRENT);
      }
    }
  });

  test('treats null digests and thrown errors as UNAVAILABLE without re-reading shared refs', () => {
    const counts = new Map();
    const nodes = verifyTree.buildVerifyTree([
      {
        id: 'node-null-a',
        layer: verifyTree.LAYERS.L0,
        title: 'null a',
        checker: { id: 'c', paths: ['shared-null.js'], args: [] },
        input_refs: ['ok-a.js'],
        output_refs: ['out-a.json'],
      },
      {
        id: 'node-null-b',
        layer: verifyTree.LAYERS.L0,
        title: 'null b',
        checker: { id: 'c', paths: ['shared-null.js'], args: [] },
        input_refs: ['ok-b.js'],
        output_refs: ['out-b.json'],
      },
      {
        id: 'node-throw-a',
        layer: verifyTree.LAYERS.L0,
        title: 'throw a',
        checker: { id: 'c', paths: ['shared-throw.js'], args: [] },
        input_refs: ['ok-c.js'],
        output_refs: ['out-c.json'],
      },
      {
        id: 'node-throw-b',
        layer: verifyTree.LAYERS.L0,
        title: 'throw b',
        checker: { id: 'c', paths: ['shared-throw.js'], args: [] },
        input_refs: ['ok-d.js'],
        output_refs: ['out-d.json'],
      },
    ]);
    const obs = verifyTree.observeVerifyTree({
      nodes,
      io: {
        readDigest(ref) {
          counts.set(ref, (counts.get(ref) || 0) + 1);
          if (ref === 'shared-null.js') return null;
          if (ref === 'shared-throw.js') throw new Error('boom');
          return `file:${ref}`;
        },
      },
      receipts: {},
    });
    for (const n of obs.nodes) {
      assert.strictEqual(n.state, verifyTree.STATES.UNAVAILABLE);
      assert.strictEqual(n.digest, null);
    }
    assert.strictEqual(counts.get('shared-null.js'), 1);
    assert.strictEqual(counts.get('shared-throw.js'), 1);
  });
});

describe('createDigestReader and computeVerifyTreeSourceDigest', () => {
  test('computeVerifyTreeSourceDigest spawns git ls-files at most once and matches uncached readRefDigest', () => {
    withInstrumentedExecFileSync(['lib/workflows/gate-cache.js'], ([freshGateCache], getCount) => {
      const cachedDigest = freshGateCache.computeVerifyTreeSourceDigest(PROJECT_ROOT);
      assert.ok(getCount() <= 1, `expected at most 1 git ls-files spawn, got ${getCount()}`);
      assert.strictEqual(getCount(), 1, 'expected exactly 1 git ls-files spawn for repo with directory refs');

      // Compare against uncached readRefDigest via explicit non-caching reader
      const uncachedDigest = freshGateCache.computeVerifyTreeSourceDigest(
        PROJECT_ROOT,
        verifyTree.VERIFY_TREE_NODES,
        (ref) => gateCache.readRefDigest(PROJECT_ROOT, ref),
      );
      assert.strictEqual(cachedDigest, uncachedDigest);
    });
  });

  test('createDigestReader is strictly scoped and matches readRefDigest on edits, missing files, and non-git dirs', () => {
    const repo = makeGitRepo();
    const reader1 = gateCache.createDigestReader(repo);
    assert.strictEqual(reader1('package-lock.json'), gateCache.readRefDigest(repo, 'package-lock.json'));
    assert.strictEqual(reader1('.github'), gateCache.readRefDigest(repo, '.github'));
    assert.strictEqual(reader1('skills'), gateCache.readRefDigest(repo, 'skills'));
    assert.strictEqual(reader1('does-not-exist.js'), null);

    // Edit a tracked file and verify a new reader sees the updated digest (no global cache leakage)
    fs.writeFileSync(path.join(repo, 'skills/demo/SKILL.md'), '# skill v2\n');
    const reader2 = gateCache.createDigestReader(repo);
    assert.notStrictEqual(reader2('skills'), reader1('skills'));
    assert.strictEqual(reader2('skills'), gateCache.readRefDigest(repo, 'skills'));

    // Delete a tracked file on disk and verify 'missing' directory entry matches readRefDigest
    fs.unlinkSync(path.join(repo, 'skills/demo/SKILL.md'));
    const reader3 = gateCache.createDigestReader(repo);
    assert.strictEqual(reader3('skills'), gateCache.readRefDigest(repo, 'skills'));

    // Non-git directory returns null for directory refs and file digest for plain files
    const nonGit = scratch('non-git-');
    fs.writeFileSync(path.join(nonGit, 'a.txt'), 'hello\n');
    fs.mkdirSync(path.join(nonGit, 'sub'));
    const nonGitReader = gateCache.createDigestReader(nonGit);
    assert.strictEqual(nonGitReader('a.txt'), gateCache.readRefDigest(nonGit, 'a.txt'));
    assert.strictEqual(nonGitReader('sub'), null);
    assert.strictEqual(nonGitReader('missing.txt'), null);
  });

  test('readValidGateReceipt returns source_digest on hit and reuses injected digestReader', () => {
    const repo = makeGitRepo();
    const digest = gateCache.computeVerifyTreeSourceDigest(repo);
    fs.mkdirSync(path.join(repo, '.loopx/state'), { recursive: true });
    fs.writeFileSync(gateCache.gateReceiptPath(repo), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head: 'b'.repeat(40),
      verify_tree_source_digest: digest,
      gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({ name, status: 'passed', exit_code: 0 })),
    }));

    withInstrumentedExecFileSync(['lib/workflows/gate-cache.js'], ([freshGateCache], getCount) => {
      const reader = freshGateCache.createDigestReader(repo);
      const res = freshGateCache.readValidGateReceipt(repo, '', { readDigest: reader });
      assert.strictEqual(res.hit, true);
      assert.strictEqual(res.source, 'verify-tree-digest');
      assert.strictEqual(res.source_digest, digest);
      assert.strictEqual(getCount(), 1, 'readValidGateReceipt should spawn git ls-files at most once');

      // Reusing the same reader for another digest lookup should not spawn git ls-files again
      assert.strictEqual(freshGateCache.computeVerifyTreeSourceDigest(repo, undefined, reader), digest);
      assert.strictEqual(getCount(), 1);
    });
  });
});

describe('check.js and pre-review-check.js scoped digest reader integration', () => {
  test('cmdCheck gate-cache hit path spawns git ls-files at most once across receipt refresh and node checks', async () => {
    const repo = makeGitRepo();
    const digest = gateCache.computeVerifyTreeSourceDigest(repo);
    fs.mkdirSync(path.join(repo, '.loopx/state'), { recursive: true });
    fs.writeFileSync(gateCache.gateReceiptPath(repo, 'g'), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head: 'c'.repeat(40),
      verify_tree_source_digest: digest,
      gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({ name, command: `npm run ${name}`, status: 'passed', exit_code: 0 })),
    }));

    const runDir = scratch('check-hit-run-');
    const ctx = {
      projectRoot: repo,
      workflowRoot: path.join(repo, 'no-such-workflow'),
      env: { ...process.env },
      loopx: { available: true },
      branch: () => 'main',
      featureFromBranch: () => '',
      sliceFromBranch: () => '',
      featurePath: () => path.join(repo, 'specs/features/none'),
      archivedFeaturePath: () => path.join(repo, 'specs/archive/none'),
      runDir: () => runDir,
      git: (args) => {
        try {
          return { status: 0, stdout: cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' };
        } catch (err) {
          return { status: typeof err.status === 'number' ? err.status : 1, stdout: String(err.stdout || ''), stderr: String(err.stderr || '') };
        }
      },
      readLoopxJson: () => ({ status: 0, payload: { ok: true, status: 'ok' } }),
      runQualityIngest: () => 0,
      runNodeModule: () => ({ status: 0, stdout: '', stderr: '' }),
      out: () => {},
      errt: () => {},
    };

    const prevCliSurface = process.env.LOOPX_CHECK_CLI_SURFACE;
    delete process.env.LOOPX_CHECK_CLI_SURFACE;
    try {
      await withInstrumentedExecFileSync(
        ['lib/workflows/gate-cache.js', 'lib/workflows/check.js'],
        async ([, freshCheck], getCount) => {
          const code = await freshCheck.cmdCheck(ctx, ['--goal-id', 'g']);
          assert.strictEqual(code, 0);
          assert.ok(getCount() <= 1, `expected at most 1 git ls-files spawn on cmdCheck cache hit, got ${getCount()}`);
          const refreshed = JSON.parse(fs.readFileSync(gateCache.gateReceiptPath(repo), 'utf8'));
          assert.strictEqual(refreshed.verify_tree_source_digest, digest);
          assert.strictEqual(refreshed.acceptable_tree_source_digest, digest);
        },
      );
    } finally {
      if (prevCliSurface === undefined) delete process.env.LOOPX_CHECK_CLI_SURFACE;
      else process.env.LOOPX_CHECK_CLI_SURFACE = prevCliSurface;
    }
  });

  test('readFourGateReceipt and evaluatePreReview spawn git ls-files at most once when no custom readDigest is injected', () => {
    withInstrumentedExecFileSync(
      ['lib/workflows/gate-cache.js', 'lib/workflows/pre-review-check.js'],
      ([, freshPreReview], getCount, resetCount) => {
        freshPreReview.readFourGateReceipt(PROJECT_ROOT);
        assert.strictEqual(getCount(), 1, 'readFourGateReceipt should spawn git ls-files at most once');

        resetCount();
        const receipts = {};
        for (const node of verifyTree.TREE) {
          if (node.layer !== verifyTree.LAYERS.L0) {
            receipts[node.id] = { status: 'passed', source_digest: 'stale-digest' };
          }
        }
        freshPreReview.evaluatePreReview({
          root: PROJECT_ROOT,
          changedFiles: ['lib/workflows/check.js', 'lib/workflows/gate-cache.js', 'lib/workflows/pre-review-check.js'],
          receipts,
          enforceL1: true,
          l0: {
            'syntax-and-hygiene': { ok: true, violations: [] },
            'arch-layer-boundary': { ok: true, violations: [] },
            'adr-and-context-index': { ok: true, violations: [] },
            'write-scope-guard': { ok: true, violations: [] },
            'pr-structured-consistency': { ok: true, violations: [] },
          },
        });
        assert.ok(getCount() <= 1, `evaluatePreReview should spawn git ls-files at most once, got ${getCount()}`);
      },
    );
  });
});
