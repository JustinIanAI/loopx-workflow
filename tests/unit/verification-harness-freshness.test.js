'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  PROJECT_ROOT, FRESHNESS_SCRIPT, tempDirs, cleanupTempDirs, makeScratch, git, commitAll,
} = require('./helpers/verification-harness-helper');

after(cleanupTempDirs);

const PKG = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));

function writeStubOracle(scratch, options = {}) {
  const {
    overall = 'passed',
    steps = [{ id: 'fixture', status: 'passed' }],
    boundHead,
    exitCode = 0,
    stderr = '',
  } = options;
  const stub = path.join(scratch, `stub-oracle-${tempDirs.length}-${Math.random().toString(16).slice(2)}.js`);
  const proof = {
    schema_version: 'loopx_verification_harness_proof_v1',
    bound_head: boundHead === undefined ? '__CURRENT_HEAD__' : boundHead,
  };
  if (overall !== null) proof.overall_status = overall;
  if (steps !== null) proof.steps = steps;
  const body = [
    "'use strict';",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { execFileSync } = require('node:child_process');",
    "const outDir = process.argv[process.argv.indexOf('--output-dir') + 1];",
    "const head = execFileSync('git', ['-C', process.cwd(), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
    `const proof = ${JSON.stringify(proof)};`,
    "if (proof.bound_head === '__CURRENT_HEAD__') proof.bound_head = head;",
    stderr ? `process.stderr.write(${JSON.stringify(stderr)});` : '',
    `if (${exitCode} !== 0) process.exit(${exitCode});`,
    "fs.mkdirSync(outDir, { recursive: true });",
    "fs.writeFileSync(path.join(outDir, 'cli-surface-proof.json'), JSON.stringify(proof));",
  ].filter(Boolean).join('\n');
  fs.writeFileSync(stub, `${body}\n`);
  return stub;
}

test('19. prove:freshness legacy committed-Proof mode is retired (ADR-0035 D3.1): missing --verify-live exits 2 with repair instructions', () => {
  const noFlag = spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: PROJECT_ROOT, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(noFlag.status, 2, `no --verify-live must fail closed (status=${noFlag.status}):\n${noFlag.stdout}\n${noFlag.stderr}`);
  assert.match(noFlag.stderr, /--verify-live/, 'the repair instruction must name --verify-live');
  assert.match(noFlag.stderr, /npm run prove:freshness/, 'the repair instruction must name npm run prove:freshness');

  const positional = spawnSync(
    process.execPath,
    [FRESHNESS_SCRIPT, 'specs/archive/verification-harness/proofs/cli-surface-proof.json'],
    { cwd: PROJECT_ROOT, encoding: 'utf8', timeout: 60000 },
  );
  assert.strictEqual(positional.status, 2, 'feeding a legacy committed Proof path must fail closed with exit 2');
  assert.match(positional.stderr, /--verify-live/, 'unknown/legacy input must still point at --verify-live');

  const help = spawnSync(process.execPath, [FRESHNESS_SCRIPT, '--help'], { cwd: PROJECT_ROOT, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(help.status, 0, '--help must stay successful');
  assert.match(help.stdout, /--verify-live/, 'help must document the single live path');
  assert.doesNotMatch(help.stdout, /Legacy mode reads/i, 'help must not advertise the retired legacy mode');
});

test('20. prove:freshness command surface converges on --verify-live (package.json + CI)', () => {
  assert.strictEqual(
    PKG.scripts['prove:freshness'],
    'node scripts/prove-freshness.js --verify-live',
    'npm run prove:freshness must be equivalent to --verify-live',
  );
  const workflow = fs.readFileSync(path.join(PROJECT_ROOT, '.github/workflows/proof-freshness.yml'), 'utf8');
  assert.match(workflow, /--verify-live/, 'Proof Freshness CI must invoke the live path');
  assert.doesNotMatch(workflow, /prove:freshness -- --verify-live/, 'CI must not pass a duplicated --verify-live flag through npm');
});

test('21. npm run prove:freshness equals --verify-live and writes outside the Git worktree', () => {
  const scratch = makeScratch('vh-prove-npm-live-');
  const tmpRoot = path.join(scratch, 'loopx-tmp');
  const stub = writeStubOracle(scratch);
  const proofGlob = ['*cli-surface-proof.json', '*cli-surface-proof.md'];
  const trackedBefore = git(PROJECT_ROOT, ['ls-files', '--', ...proofGlob]);
  assert.strictEqual(trackedBefore, '', 'premise: no Proof artifact may be tracked by Git');

  const res = spawnSync('npm', ['run', 'prove:freshness'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, LOOPX_TMP_DIR: tmpRoot, LOOPX_PROVE_CLI_SURFACE: stub, LOOPX_USAGE_PING: '0' },
  });
  assert.strictEqual(res.status, 0, `npm run prove:freshness must pass live (status=${res.status}):\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /\[FRESH-LIVE\]/, 'npm run prove:freshness must run the live verdict');
  const emitted = path.join(tmpRoot, 'cli-surface-proof', 'cli-surface-proof.json');
  assert.strictEqual(fs.existsSync(emitted), true, 'default output must land at $LOOPX_TMP_DIR/cli-surface-proof');

  const status = spawnSync(
    'git',
    ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', ...proofGlob],
    { encoding: 'utf8' },
  );
  assert.strictEqual(status.status, 0);
  assert.strictEqual(status.stdout.trim(), '', 'the default live run must not pollute the Git worktree');
});

test('22. --verify-live preserves exit code 0/1/2 semantics and VerifyTree leaf adjudication', () => {
  const scratch = makeScratch('vh-prove-live-diff-');
  const run = (stubOptions, feature = 'verification-harness') => {
    const stub = writeStubOracle(scratch, stubOptions);
    const outDir = path.join(scratch, `out-${Math.random().toString(16).slice(2)}`);
    return spawnSync(
      process.execPath,
      [FRESHNESS_SCRIPT, '--verify-live', '--feature', feature, '--output-dir', outDir],
      {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        timeout: 60000,
        env: { ...process.env, LOOPX_PROVE_CLI_SURFACE: stub, LOOPX_USAGE_PING: '0' },
      },
    );
  };

  // 0: certifiable live Proof bound to HEAD.
  const ok = run({
    overall: 'passed',
    steps: [
      { id: 'step-1', status: 'passed' },
      { id: 'step-na', status: 'not_applicable', reason: 'optional surface disabled in config' },
    ],
  });
  assert.strictEqual(ok.status, 0, `passed live Proof must exit 0:\n${ok.stdout}\n${ok.stderr}`);
  assert.match(ok.stdout, /\[FRESH-LIVE\]/);

  // 1: stale/dirty — the oracle refuses a dirty workspace; the live gate reports [DIRTY].
  const dirty = run({
    exitCode: 2,
    stderr: '[FAIL-CLOSED] source workspace is dirty (2 change(s)); commit or clean the workspace before running Prove.\n',
  });
  assert.strictEqual(dirty.status, 1, `a dirty workspace must exit 1 (got ${dirty.status}):\n${dirty.stdout}\n${dirty.stderr}`);
  assert.match(dirty.stdout, /\[DIRTY\]/, 'dirty verdict must print [DIRTY]');
  assert.match(dirty.stdout, /prove:freshness/, 'dirty verdict must tell the author how to re-run');

  // 2: indeterminate / fail-closed cases.
  const cases = [
    [{ boundHead: 'a'.repeat(40) }, /bound_head/i, 'bound_head !== HEAD'],
    [{ overall: 'failed', steps: [{ id: 'step-1', status: 'failed' }] }, /status=failed/, 'failed leaf'],
    [{ overall: 'partial', steps: [{ id: 'step-canary', status: 'verified_unreachable' }] }, /status=unavailable/, 'unavailable leaf'],
    [{ overall: 'passed', steps: [{ id: 'step-na-bare', status: 'not_applicable' }] }, /not_applicable without explicit reason/, 'ungrounded not_applicable'],
    [{ overall: 'passed', steps: null }, /no steps\[\] leaves/, 'missing steps[]'],
    [{ overall: null }, /overall_status/, 'missing overall_status'],
    [{ overall: 'passed', steps: [{ id: 'step-unknown' }] }, /without a recognized status/, 'unknown leaf status'],
  ];
  for (const [options, pattern, label] of cases) {
    const res = run(options);
    assert.strictEqual(res.status, 2, `${label} must fail closed with exit 2 (got ${res.status}):\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stderr, pattern, `${label} must name the failing condition`);
  }
});

test('23. zero tracked cli-surface-proof artifacts; a tracked Proof fails closed before the live oracle runs', () => {
  const tracked = git(PROJECT_ROOT, ['ls-files', '--', '*cli-surface-proof.json', '*cli-surface-proof.md']);
  assert.strictEqual(tracked, '', 'cli-surface-proof.* must never be tracked by Git (ADR-0034 D2)');

  const scratch = makeScratch('vh-prove-tracked-');
  const repo = path.join(scratch, 'repo');
  fs.mkdirSync(path.join(repo, 'specs/archive/verification-harness/proofs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'specs/archive/verification-harness/proofs/cli-surface-proof.json'), '{}\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-tracked@example.com']);
  git(repo, ['config', 'user.name', 'prove-tracked']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  commitAll(repo, 'chore: commit a forbidden tracked Proof');
  const res = spawnSync(
    process.execPath,
    [FRESHNESS_SCRIPT, '--verify-live', '--output-dir', path.join(scratch, 'proof-out')],
    { cwd: repo, encoding: 'utf8', timeout: 60000 },
  );
  assert.strictEqual(res.status, 2, `a tracked Proof artifact must fail closed (status=${res.status}):\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stderr, /must not be tracked by Git|tracked artifact|禁止|不得/i, 'tracked Proof must be named explicitly');
});

test('24. VerifyTree L1 leaf verdict validator rejects failed/unavailable/ungrounded/missing leaves', () => {
  const { validateProofLeafVerdict } = require(FRESHNESS_SCRIPT);
  const base = { overall_status: 'passed', steps: [{ id: 'step-1', status: 'passed' }] };
  assert.strictEqual(validateProofLeafVerdict(base).ok, true, 'passed proof with passed leaves is certifiable');
  assert.strictEqual(
    validateProofLeafVerdict({ overall_status: 'passed', steps: [{ id: 'step-1', status: 'passed' }, { id: 'step-na', status: 'not_applicable', reason: 'disabled' }] }).ok,
    true,
    'grounded not_applicable leaf is certifiable',
  );
  const failures = [
    [{ overall_status: 'failed', steps: [{ id: 'step-1', status: 'failed' }] }, /status=failed/],
    [{ overall_status: 'partial', steps: [{ id: 'step-canary', status: 'verified_unreachable' }] }, /status=unavailable/],
    [{ overall_status: 'passed', steps: [{ id: 'step-na-bare', status: 'not_applicable' }] }, /not_applicable without explicit reason/],
    [{ overall_status: 'passed', steps: undefined }, /no steps\[\] leaves/],
    [{ overall_status: undefined, steps: [{ id: 'step-1', status: 'passed' }] }, /overall_status/],
    [{ overall_status: 'passed', steps: [{ id: 'step-unknown' }] }, /without a recognized status/],
  ];
  for (const [proof, pattern] of failures) {
    const verdict = validateProofLeafVerdict(proof);
    assert.strictEqual(verdict.ok, false, `invalid proof must be rejected: ${JSON.stringify(proof)}`);
    assert.match(verdict.error, pattern);
  }
});
