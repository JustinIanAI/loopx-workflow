'use strict';
/**
 * CWE-22 feature path containment tests for shared feature path helpers,
 * cmdContext, presentationStateFile, resolveGoalId, and runHostDelegation.
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BIN = path.join(PROJECT_ROOT, 'bin', 'loopx-flow');
const { isSafeFeatureName, resolveContainedFeaturePath } = require('../../lib/feature-path');
const prProgram = require('../../lib/pr-program');
const { FlowContext, FlowFailure } = require('../../lib/workflows/runtime');
const auth = require('../../lib/workflows/auth-gate');
const gate1 = require('../../lib/workflows/gate1-contract');
const { cmdContext } = require('../../lib/workflows/core');
const review = require('../../lib/workflows/review');

/** @type {string[]} */
const tmpDirs = [];
function makeTmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

const TRAVERSAL_INPUTS = [
  '../',
  '..',
  '.',
  '../../outside',
  '../../../outside-canary',
  'a/b',
  'a\\b',
  'foo..bar',
  '.hidden',
  '/etc/passwd',
  '',
  '   ',
];

const VALID_FEATURES = [
  'hard-guard',
  'feature_1',
  'v1.2.4',
  'A',
  '0-init-test',
];

describe('1. isSafeFeatureName & resolveContainedFeaturePath', () => {
  test('pr-program re-exports the shared isSafeFeatureName helper', () => {
    assert.strictEqual(prProgram.isSafeFeatureName, isSafeFeatureName);
  });

  test('accepts valid single-segment feature names', () => {
    const baseDir = path.join(os.tmpdir(), 'loopx-fp-valid');
    for (const name of VALID_FEATURES) {
      assert.strictEqual(isSafeFeatureName(name), true, `expected valid: ${name}`);
      const resolved = resolveContainedFeaturePath(baseDir, name);
      assert.strictEqual(resolved, path.resolve(baseDir, name));
      const withSuffix = resolveContainedFeaturePath(baseDir, name, '.json');
      assert.strictEqual(withSuffix, path.resolve(baseDir, `${name}.json`));
    }
  });

  test('rejects traversal and multi-segment feature names with FlowFailure', () => {
    const baseDir = path.join(os.tmpdir(), 'loopx-fp-invalid');
    for (const bad of TRAVERSAL_INPUTS) {
      assert.strictEqual(isSafeFeatureName(bad), false, `expected invalid: ${JSON.stringify(bad)}`);
      assert.throws(
        () => resolveContainedFeaturePath(baseDir, bad),
        (err) => err instanceof FlowFailure && /FAIL-CLOSED/.test(err.message),
        `resolveContainedFeaturePath should reject ${JSON.stringify(bad)}`,
      );
    }
  });

  test('rejects suffix-based directory escape with FlowFailure', () => {
    const baseDir = path.join(os.tmpdir(), 'loopx-fp-suffix');
    assert.throws(
      () => resolveContainedFeaturePath(baseDir, 'valid-feature', '/../../escape.json'),
      (err) => err instanceof FlowFailure && /越界/.test(err.message),
    );
  });
});

describe('2. FlowContext.featurePath, FlowContext.archivedFeaturePath, presentationStateFile', () => {
  test('valid feature names resolve strictly inside their target base directories', () => {
    const repo = makeTmpDir('loopx-ctx-valid-');
    const ctx = new FlowContext({ cwd: repo });
    ctx.projectRoot = repo;

    for (const name of VALID_FEATURES) {
      assert.strictEqual(ctx.featurePath(name), path.resolve(repo, 'specs', 'features', name));
      assert.strictEqual(ctx.archivedFeaturePath(name), path.resolve(repo, 'specs', 'archive', name));
      assert.strictEqual(
        auth.presentationStateFile(ctx, name),
        path.resolve(repo, '.loopx', 'presentation', `${name}.json`),
      );
      assert.strictEqual(
        gate1.presentationStateFile(ctx, name),
        path.resolve(repo, '.loopx', 'presentation', `${name}.json`),
      );
    }
  });

  test('traversal inputs throw FlowFailure on featurePath, archivedFeaturePath, and presentationStateFile', () => {
    const repo = makeTmpDir('loopx-ctx-trav-');
    const ctx = new FlowContext({ cwd: repo });
    ctx.projectRoot = repo;

    for (const bad of TRAVERSAL_INPUTS) {
      assert.throws(() => ctx.featurePath(bad), (err) => err instanceof FlowFailure);
      assert.throws(() => ctx.archivedFeaturePath(bad), (err) => err instanceof FlowFailure);
      assert.throws(() => auth.presentationStateFile(ctx, bad), (err) => err instanceof FlowFailure);
    }
  });
});

describe('3. cmdContext & CLI bin/loopx-flow context traversal protection', () => {
  test('cmdContext rejects traversal inputs and does not read outside canary', () => {
    const parent = makeTmpDir('loopx-cmdctx-');
    const repo = path.join(parent, 'repo');
    const canaryDir = path.join(parent, 'outside-canary');
    const canaryToken = 'INERT_CANARY_INDEX_SECRET_9911';
    fs.mkdirSync(path.join(repo, 'specs', 'features', 'safe-feat'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'specs', 'features', 'safe-feat', '00-INDEX.md'), '# Safe Feature\n');
    fs.mkdirSync(canaryDir, { recursive: true });
    fs.writeFileSync(path.join(canaryDir, '00-INDEX.md'), `${canaryToken}\n`);

    let out = '';
    const ctx = new FlowContext({ cwd: repo, stdout: (s) => { out += s; }, stderr: () => {} });
    ctx.projectRoot = repo;

    assert.strictEqual(cmdContext(ctx, ['safe-feat']), 0);
    assert.ok(out.includes('# Safe Feature'));

    out = '';
    for (const bad of ['../', '../../outside', '../../../outside-canary', 'a/b', 'a\\b', '..']) {
      assert.throws(() => cmdContext(ctx, [bad]), (err) => err instanceof FlowFailure);
    }
    assert.strictEqual(out.includes(canaryToken), false);
  });

  test('CLI bin/loopx-flow context ../../../outside-canary exits non-zero without printing canary', () => {
    const parent = makeTmpDir('loopx-cli-ctx-');
    const repo = path.join(parent, 'repo');
    const canaryDir = path.join(parent, 'outside-canary');
    const canaryToken = 'INERT_CLI_CANARY_TOKEN_4422';
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(canaryDir, { recursive: true });
    fs.writeFileSync(path.join(canaryDir, '00-INDEX.md'), `${canaryToken}\n`);
    spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { encoding: 'utf8' });

    const res = spawnSync(process.execPath, [BIN, 'context', '../../../outside-canary'], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.notStrictEqual(res.status, 0, 'CLI context must exit non-zero on traversal input');
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    assert.strictEqual(combined.includes(canaryToken), false, 'outside canary must not be leaked');
    assert.match(combined, /FAIL-CLOSED/);
  });
});

describe('4. review.resolveGoalId & runHostDelegation traversal protection', () => {
  test('resolveGoalId rejects untrusted traversal feature before fs.existsSync or fs.readFileSync', () => {
    const parent = makeTmpDir('loopx-review-goal-');
    const repo = path.join(parent, 'repo');
    const canaryDir = path.join(parent, 'outside-canary');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(canaryDir, { recursive: true });
    fs.writeFileSync(path.join(canaryDir, '04-contract.md'), '# Contract\n- Goal ID: leaked-goal\n');

    let featurePathCalled = false;
    const stubCtx = {
      projectRoot: repo,
      registryPath: '',
      branch: () => 'main',
      featurePath: (f) => {
        featurePathCalled = true;
        return path.join(repo, 'specs', 'features', f);
      },
      archivedFeaturePath: (f) => {
        featurePathCalled = true;
        return path.join(repo, 'specs', 'archive', f);
      },
    };

    for (const bad of ['../', '../../outside', '../../../outside-canary', 'a/b', 'a\\b', '..']) {
      featurePathCalled = false;
      assert.throws(
        () => review.resolveGoalId({ meta: { feature: bad }, ctx: stubCtx, headRefName: 'main' }),
        (err) => err instanceof FlowFailure && /FAIL-CLOSED/.test(err.message),
      );
      assert.strictEqual(featurePathCalled, false, `must fail before calling featurePath for ${bad}`);
    }
  });

  test('runHostDelegation rejects untrusted PR body loopx-meta.feature traversal before reading contract', async () => {
    const parent = makeTmpDir('loopx-host-del-');
    const repo = path.join(parent, 'repo');
    const canaryDir = path.join(parent, 'outside-canary');
    const canaryContract = path.join(canaryDir, '04-contract.md');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(canaryDir, { recursive: true });
    fs.writeFileSync(canaryContract, '# Contract\n- Goal ID: leaked-goal-id\n');

    const ctx = new FlowContext({ cwd: repo });
    ctx.projectRoot = repo;
    ctx.requireRegistry = () => {};

    const origReadFileSync = fs.readFileSync;
    const origExistsSync = fs.existsSync;
    let touchedCanary = false;
    /** @type {any} */
    const fsAny = fs;
    fsAny.readFileSync = (p, ...rest) => {
      if (String(p).includes('outside-canary')) touchedCanary = true;
      return origReadFileSync.call(fs, p, ...rest);
    };
    fsAny.existsSync = (p) => {
      if (String(p).includes('outside-canary')) touchedCanary = true;
      return origExistsSync.call(fs, p);
    };
    try {
      await assert.rejects(
        () => review.runHostDelegation(
          ctx,
          { pr: 42, prepare: true },
          {
            repo: 'owner/repo',
            head: 'abcdef1234567',
            snap: {
              pr: {
                body: '<!-- loopx-meta: {"feature": "../../../outside-canary"} -->',
                headRefName: 'fix/untrusted-pr',
                baseRefName: 'main',
              },
            },
          },
        ),
        (err) => err instanceof FlowFailure && /FAIL-CLOSED/.test(err.message),
      );
      assert.strictEqual(touchedCanary, false, 'fs.existsSync/readFileSync must not touch outside-canary');
    } finally {
      fsAny.readFileSync = origReadFileSync;
      fsAny.existsSync = origExistsSync;
    }
  });
});
