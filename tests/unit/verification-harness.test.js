'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  PROJECT_ROOT, HARNESS_DIR, PROVE_SCRIPT, FRESHNESS_SCRIPT, PROVE_MODULE,
  FEATURE_NAME, PROOF_ARTIFACTS_DIRS, PROOF_ARTIFACTS_DIR, tempDirs,
  cleanupTempDirs, capsuleDirFor, sha256File, fileDigestOrNull, isHex64,
  makeScratch, git, outsideProofDirtyCount, independentScopeFingerprint,
  independentScopeManifest, commitAll, prepareSourceCopy,
  makeSquashMergedProofFixture, createFakeBin,
} = require('./helpers/verification-harness-helper');

after(cleanupTempDirs);

test('1. Native verification-harness has zero upstream/pstack-r0 or nested .git residue (ADR-0032)', () => {
  assert.strictEqual(fs.existsSync(path.join(HARNESS_DIR, 'upstream')), false, 'upstream/pstack-r0 must be retired per ADR-0032');
  assert.strictEqual(fs.existsSync(path.join(HARNESS_DIR, 'LICENSE')), false, 'third-party MIT LICENSE must be removed with upstream/');
  const nestedGit = path.join(HARNESS_DIR, '.git');
  assert.strictEqual(fs.existsSync(nestedGit), false, 'Nested .git must not exist in skills/verification-harness');
});

test('2. SKILL.md & Feature Map enforce 5-dim model, 3-way triage, VerifyTree and live Proof freshness', () => {
  const skillMdPath = path.join(HARNESS_DIR, 'SKILL.md');
  const mapReadmePath = path.join(HARNESS_DIR, 'features/README.md');
  const cliSurfacePath = path.join(HARNESS_DIR, 'features/cli-surface.md');

  for (const p of [skillMdPath, mapReadmePath, cliSurfacePath, PROVE_SCRIPT]) {
    assert.strictEqual(fs.existsSync(p), true, `Required verification-harness asset missing: ${path.relative(PROJECT_ROOT, p)}`);
  }

  const proveStat = fs.statSync(PROVE_SCRIPT);
  assert.strictEqual(Boolean(proveStat.mode & 0o111), true, 'prove-cli-surface.js must be executable');

  const skillMd = fs.readFileSync(skillMdPath, 'utf8');
  assert.match(skillMd, /^---\n[\s\S]*?name:\s*verification-harness[\s\S]*?description:/, 'SKILL.md must have valid YAML frontmatter');
  assert.ok(Buffer.byteLength(skillMd, 'utf8') <= 300, 'SKILL.md must stay <= 300 B tool-entry shell per ADR-0032 Wave 4 (Condition B)');
  assert.match(skillMd, /prove-cli-surface\.js/, 'SKILL.md must document prove-cli-surface.js invocation');
  assert.match(skillMd, /VerifyTree/, 'SKILL.md must reference VerifyTree');
  assert.match(skillMd, /live Proof freshness/, 'SKILL.md must reference live Proof freshness');
  assert.ok(!/specs\/archive\/verification-harness\/proofs/.test(skillMd), 'SKILL.md must not require the retired committed Proof path');

  const mapReadme = fs.readFileSync(mapReadmePath, 'utf8');
  assert.match(mapReadme, /cli-surface\.md/, 'features/README.md must index cli-surface.md');

  const cliSurface = fs.readFileSync(cliSurfacePath, 'utf8');
  const h2Headings = cliSurface
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.trim());
  assert.deepStrictEqual(
    h2Headings,
    [
      '## Sub-features',
      '## How to get to it (user POV)',
      '## Driving it with prove-cli-surface',
      '## Gotchas',
    ],
    'features/cli-surface.md must strictly follow Pstack 4-H2 Feature Map contract in exact order'
  );
  assert.match(cliSurface, /Preconditions:/, 'Driving section must start with Preconditions:');
  for (const term of ['Surface', 'Run', 'Drive', 'Observe', 'Isolate', 'Doc Drift', 'Harness Gap', 'Product Bug']) {
    assert.strictEqual(cliSurface.includes(term), true, `cli-surface.md must include: ${term}`);
  }
});

test('3. Cold-start Prove runs end-to-end, Proof survives sandbox cleanup, and host/repo have zero residue', (t) => {
  // P5 workspace decoupling: a dirty file OUTSIDE the proof dir (e.g. a local
  // draft) is correctly rejected fail-closed by Prove, but the end-to-end guard
  // is a clean-tree check. Skip with an explicit hint instead of globally
  // reddening. A dirty file INSIDE the proof dir does NOT trigger this skip —
  // the Prove's own dirty check excludes that dir (F3), so the run still
  // proceeds and its freshness/isolation assertions still hold.
  const outsideStatus = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`)], { encoding: 'utf8' });
  const outsideDirty = outsideStatus.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (outsideDirty.length > 0) {
    t.skip(`cold-start Prove skipped: ${outsideDirty.length} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-test-');

  // Sandbox root inside the caller repo (gitignored `.loopx/tmp`) so the recorded
  // `sandbox_dir` is a reversible relative path that can be re-checked on disk.
  const tmpSandboxRoot = path.join(PROJECT_ROOT, '.loopx', 'tmp', `vh-prove-test-${process.pid}-${Date.now()}`);
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');
  tempDirs.push(tmpSandboxRoot);

  const repoRegistryPath = path.join(PROJECT_ROOT, '.loopx/registry.json');
  const hostRegistryPath = path.join(os.homedir(), '.loopx/registry.global.json');
  const beforeRepoRegistry = fileDigestOrNull(repoRegistryPath);
  const beforeHostRegistry = fileDigestOrNull(hostRegistryPath);

  const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', proofOutDir], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      LOOPX_TMP_DIR: tmpSandboxRoot,
      LOOPX_USAGE_PING: '0',
    },
  });

  assert.strictEqual(
    res.status,
    0,
    `Cold-start Prove failed (status=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
  );

  const proofJsonPath = path.join(proofOutDir, 'cli-surface-proof.json');
  const proofMdPath = path.join(proofOutDir, 'cli-surface-proof.md');
  assert.strictEqual(fs.existsSync(proofJsonPath), true, 'Proof JSON must survive cleanup');
  assert.strictEqual(fs.existsSync(proofMdPath), true, 'Proof Markdown report must survive cleanup');

  const proof = JSON.parse(fs.readFileSync(proofJsonPath, 'utf8'));
  assert.strictEqual(proof.schema_version, 'loopx_verification_harness_proof_v1');
  assert.strictEqual(proof.feature_map, 'skills/verification-harness/features/cli-surface.md');
  assert.ok(isHex64(proof.scope_fingerprint), 'scope_fingerprint must be a SHA-256 digest');
  const expectedScopeFingerprint = PROVE_MODULE.sourceScopeFingerprint(PROJECT_ROOT);
  assert.ok(expectedScopeFingerprint, 'sourceScopeFingerprint must resolve on a clean committed repo');
  assert.strictEqual(proof.scope_fingerprint, expectedScopeFingerprint, 'scope_fingerprint must bind the content-addressed source scope (proof artifacts excluded)');
  assert.strictEqual(proof.source_dirty, false, 'Proof must record a clean source workspace');
  assert.ok(isHex64(proof.contract_revision), 'contract_revision must bind 04-contract.md SHA-256');
  const unreachableSteps = proof.steps.filter((step) => step.status === 'verified_unreachable');
  const expectedOverall = unreachableSteps.length === 0 ? 'passed' : 'partial';
  assert.strictEqual(
    proof.overall_status,
    expectedOverall,
    `overall_status must be derived from steps (unreachable=${unreachableSteps.map((s) => s.id).join(',') || 'none'})`
  );
  assert.strictEqual(
    proof.triage.outcome,
    unreachableSteps.length === 0 ? 'clean' : 'changed',
    'triage.outcome must follow the derived overall_status'
  );
  assert.strictEqual(
    proof.triage.harness_gap.length,
    unreachableSteps.length,
    'every verified_unreachable step must be recorded exactly once as a harness_gap'
  );
  for (const step of unreachableSteps) {
    assert.ok(
      proof.triage.harness_gap.some((gap) => gap.includes(step.id)),
      `harness_gap must name unreachable step: ${step.id}`
    );
  }
  if (unreachableSteps.length === 0) {
    assert.deepStrictEqual(proof.triage.harness_gap, []);
  }
  assert.strictEqual(proof.cleanup.sandbox_removed, true, 'Prove must verify temporary sandbox was removed');
  assert.strictEqual(proof.cleanup.proof_survived_cleanup, true, 'Prove must confirm proof survived cleanup');
  assert.strictEqual(proof.cleanup.sandbox_dir_kind, 'relative_to_caller_repo');
  assert.match(proof.cleanup.sandbox_dir, /^\.loopx\/tmp\/.*\/prove-cli-surface-/, 'sandbox_dir must be a reversible repo-relative path');
  assert.strictEqual(
    fs.existsSync(path.resolve(PROJECT_ROOT, proof.cleanup.sandbox_dir)),
    false,
    'Recorded sandbox_dir must not exist on disk after cleanup'
  );
  assert.strictEqual(proof.isolation.main_repo_registry_unchanged, true);
  assert.strictEqual(proof.isolation.host_global_registry_unchanged, true);
  assert.strictEqual(proof.isolation.caller_repo_git_status_unchanged, true);
  assert.strictEqual(proof.isolation.caller_repo_loopx_manifest_unchanged, true);
  // L3: the Proof must honestly record whether each registry existed before the
  // run, so "unchanged" is never a vacuous null === null comparison.
  assert.strictEqual(proof.isolation.main_repo_registry_present, beforeRepoRegistry !== null, 'Proof must honestly record main repo registry presence');
  assert.strictEqual(proof.isolation.host_global_registry_present, beforeHostRegistry !== null, 'Proof must honestly record host global registry presence');

  // Verify tmpSandboxRoot contains zero leftover prove-* directories
  const remainingTmpEntries = fs.readdirSync(tmpSandboxRoot);
  assert.deepStrictEqual(remainingTmpEntries, [], `Temporary sandbox root must have zero residue after cleanup, found: ${remainingTmpEntries.join(', ')}`);

  // Verify all required sub-features were exercised, with honest step status
  const stepIds = proof.steps.map((s) => s.id);
  for (const expectedId of [
    'cli-help-surface',
    'cli-init-and-subdir-anchor',
    'cli-feature-and-gate1-negative',
    'cli-gate1-approve-and-tamper-detect',
    'cli-todo-managed-canary',
  ]) {
    assert.strictEqual(stepIds.includes(expectedId), true, `Proof must cover sub-feature: ${expectedId}`);
  }
  for (const step of proof.steps) {
    assert.strictEqual(['passed', 'verified_unreachable'].includes(step.status), true, `Unexpected step status for ${step.id}: ${step.status}`);
    assert.ok(step.real_vs_mock === 'real' || step.real_vs_mock === 'real+contract_fake', `Step ${step.id} must declare real surface execution`);
    assert.ok(Array.isArray(step.observations) && step.observations.length > 0, `Step ${step.id} must record state/side-effect observations`);
  }

  // Verify main repo & host global registry untouched
  assert.strictEqual(fileDigestOrNull(repoRegistryPath), beforeRepoRegistry, 'Main repo .loopx/registry.json must not be created or mutated');
  assert.strictEqual(fileDigestOrNull(hostRegistryPath), beforeHostRegistry, 'Host ~/.loopx/registry.global.json must not be mutated');
});

test('4. Negative fail-closed: missing --output-dir, unknown flags, and sandbox-internal --output-dir all exit non-zero', (t) => {
  // P5 workspace decoupling: same guard as tests 3/5/7/8 — Prove exits 2 on any
  // dirty file OUTSIDE the proof dir before it can reach the sandbox-internal
  // output-dir check, so skip with an explicit hint instead of spuriously
  // reddening. A dirty file INSIDE the proof dir does not trigger this skip.
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`negative fail-closed Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-neg-');

  const missing = spawnSync(process.execPath, [PROVE_SCRIPT], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      LOOPX_TMP_DIR: scratchRoot,
    },
  });
  assert.notStrictEqual(missing.status, 0, 'Missing --output-dir must fail closed with non-zero exit status');
  assert.match(missing.stderr, /--output-dir/, 'Error message must explain required --output-dir flag');

  const unknown = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', path.join(scratchRoot, 'proof'), '--bogus-flag'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      LOOPX_TMP_DIR: scratchRoot,
    },
  });
  assert.strictEqual(unknown.status, 2, 'Unknown argument must fail closed with exit code 2');
  assert.match(unknown.stderr, /Unknown argument: --bogus-flag/, 'Unknown argument must be reported by name');

  const insideSandbox = spawnSync(
    process.execPath,
    [PROVE_SCRIPT, '--output-dir', path.join(scratchRoot, 'proof-inside-sandbox')],
    {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        LOOPX_TMP_DIR: scratchRoot,
      },
    }
  );
  assert.strictEqual(insideSandbox.status, 2, '--output-dir inside the sandbox root must fail closed with exit code 2');
  assert.match(insideSandbox.stderr, /must point outside the disposable sandbox/, 'Sandbox-internal output dir must be explained');

  assert.deepStrictEqual(fs.readdirSync(scratchRoot), [], 'Failed argument check must leave zero temp directories');
});

test('7. Proof freshness is proven live, never by a committed artifact (ADR-0034 D2)', () => {
  // A machine-generated Proof in Git could never stay honest across docs-only
  // commits, so it is retired: the gate regenerates it at run time and certifies
  // the emitted leaves. This test pins that retirement plus the live oracle.
  const tracked = spawnSync('git', ['-C', PROJECT_ROOT, 'ls-files', '--', '*cli-surface-proof.json', '*cli-surface-proof.md'], { encoding: 'utf8' });
  assert.strictEqual(tracked.status, 0, 'git ls-files must succeed');
  assert.deepStrictEqual(
    tracked.stdout.split('\n').map((s) => s.trim()).filter(Boolean),
    [],
    'cli-surface-proof.* must never be tracked by Git (ADR-0034 D2)',
  );

  const ignore = fs.readFileSync(path.join(PROJECT_ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /^specs\/\*\*\/proofs\/cli-surface-proof\.\*$/m, '.gitignore must guard against re-adding the Proof');

  const workflow = fs.readFileSync(path.join(PROJECT_ROOT, '.github/workflows/proof-freshness.yml'), 'utf8');
  assert.match(workflow, /--verify-live/, 'CI must verify the Proof live');
  assert.match(workflow, /name: Proof Freshness/, 'the required status context must stay "Proof Freshness"');
  assert.match(workflow, /loopx==2\.4\.2/, 'CI must pin the LoopX CLI version');

  const freshness = require(FRESHNESS_SCRIPT);
  const scratch = makeScratch('vh-live-');
  const headRes = spawnSync('git', ['-C', PROJECT_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  assert.strictEqual(headRes.status, 0, 'git rev-parse HEAD must succeed');
  const currentHead = headRes.stdout.trim();
  const writeStub = (overall, steps, boundHead = currentHead) => {
    const stub = path.join(scratch, `stub-prove-${overall}-${String(boundHead).slice(0, 6)}.js`);
    const outDirExpr = "process.argv[process.argv.indexOf('--output-dir') + 1]";
    const body = [
      "'use strict';",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      `const outDir = ${outDirExpr};`,
      'fs.mkdirSync(outDir, { recursive: true });',
      `fs.writeFileSync(path.join(outDir, 'cli-surface-proof.json'), JSON.stringify(${JSON.stringify({ schema_version: 'loopx_verification_harness_proof_v1', bound_head: boundHead, overall_status: overall, steps })}));`,
    ].join('\n');
    fs.writeFileSync(stub, `${body}\n`);
    return stub;
  };

  const previous = process.env.LOOPX_PROVE_CLI_SURFACE;
  try {
    process.env.LOOPX_PROVE_CLI_SURFACE = writeStub('failed', [{ id: 'fixture', status: 'failed' }]);
    const red = freshness.verifyLive(PROJECT_ROOT, FEATURE_NAME, path.join(scratch, 'out-red'));
    assert.strictEqual(red, freshness.EXIT_INDETERMINATE, 'a live Proof with a failed leaf must fail closed');

    process.env.LOOPX_PROVE_CLI_SURFACE = writeStub('passed', [{ id: 'fixture', status: 'passed' }]);
    const green = freshness.verifyLive(PROJECT_ROOT, FEATURE_NAME, path.join(scratch, 'out-green'));
    assert.strictEqual(green, freshness.EXIT_FRESH, 'a certifiable live Proof bound to HEAD must pass');

    // P2-7: a Proof bound to any other commit must never be certified as fresh.
    process.env.LOOPX_PROVE_CLI_SURFACE = writeStub('passed', [{ id: 'fixture', status: 'passed' }], 'a'.repeat(40));
    const staleHead = freshness.verifyLive(PROJECT_ROOT, FEATURE_NAME, path.join(scratch, 'out-stale-head'));
    assert.strictEqual(staleHead, freshness.EXIT_INDETERMINATE, 'bound_head !== current HEAD must fail closed');
  } finally {
    if (previous === undefined) delete process.env.LOOPX_PROVE_CLI_SURFACE;
    else process.env.LOOPX_PROVE_CLI_SURFACE = previous;
  }
});

test('16. L2: --output-dir --help / =-x / empty all fail closed without creating a directory or a Proof', () => {
  const scratchRoot = makeScratch('vh-argneg-');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'), LOOPX_USAGE_PING: '0' };

  for (const argv of [['--output-dir', '--help'], ['--output-dir=-x'], ['--output-dir', ''], ['--output-dir']]) {
    const res = spawnSync(process.execPath, [PROVE_SCRIPT, ...argv], { cwd: scratchRoot, encoding: 'utf8', timeout: 60000, env });
    assert.strictEqual(res.status, 2, `${JSON.stringify(argv)} must fail closed with exit 2 (got ${res.status})`);
    assert.match(res.stderr, /--output-dir requires a directory path/, `${JSON.stringify(argv)} must explain the rejected output dir`);
  }
  for (const bogus of ['--help', '-x']) {
    assert.strictEqual(fs.existsSync(path.join(scratchRoot, bogus)), false, `no directory may be created literally named ${bogus}`);
  }
  assert.strictEqual(fs.existsSync(path.join(scratchRoot, 'cli-surface-proof.json')), false, 'no Proof may be emitted at the cwd');
});

test('17. P2-B: agent-facing inventories have no drift', () => {
  const audit = path.join(PROJECT_ROOT, 'scripts/agent-context-audit.mjs');
  const result = spawnSync(process.execPath, [audit, '--check'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
  });
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
});

test('18. Step 4 executes ADR-0019 headless single_owner gate=1 authorization (no TTY) for real', (t) => {
  // P2-9: run the oracle end-to-end inside a hermetic clone with a temp
  // `--output-dir` and assert the emitted step-4 observations, instead of
  // grepping `prove-surface.js` source strings.
  const { createHermeticRepo } = require('./helpers/hermetic-repo');
  let repo;
  try {
    repo = createHermeticRepo({ prefix: 'vh-step4-' });
  } catch (err) {
    t.skip(`hermetic repo unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const outDir = path.join(makeScratch('vh-step4-out-'), 'proof');
  const script = path.join(repo.root, 'skills/verification-harness/scripts/prove-cli-surface.js');
  try {
    // createHermeticRepo() replays the real working-tree diff without committing
    // it so local fixes are testable. Prove correctly refuses a dirty workspace,
    // so snapshot the replayed state into one commit before the live run.
    git(repo.root, ['add', '-A']);
    git(repo.root, ['commit', '--allow-empty', '-qm', 'hermetic snapshot']);
    assert.strictEqual(fs.existsSync(script), true, 'hermetic repo must carry the cli-surface oracle');
    const res = spawnSync(process.execPath, [script, '--output-dir', outDir], {
      cwd: repo.root,
      encoding: 'utf8',
      timeout: 10 * 60 * 1000,
      env: { ...process.env, ...repo.env, LOOPX_USAGE_PING: '0' },
    });
    assert.strictEqual(
      res.status,
      0,
      `hermetic cold-start Prove failed (status=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
    const proof = JSON.parse(fs.readFileSync(path.join(outDir, 'cli-surface-proof.json'), 'utf8'));
    const step = (proof.steps || []).find((s) => s.id === 'cli-gate1-approve-and-tamper-detect');
    assert.ok(step, 'emitted Proof must contain the Gate 1 step');
    assert.strictEqual(
      step.status,
      'passed',
      `step 4 must pass headlessly; observations: ${(step.observations || []).join(' | ')}`,
    );
    const observations = (step.observations || []).join('\n');
    assert.match(observations, /single_owner/, 'step 4 must record the single_owner comment path');
    assert.match(observations, /accepted_by/, 'step 4 must record the accepted_by author condition');
    assert.match(observations, /no TTY/, 'step 4 must record that the pass needs no TTY');
    assert.match(observations, /independent second-principal/, 'step 4 must keep the independent second-principal path');
  } finally {
    if (repo && typeof repo.cleanup === 'function') repo.cleanup();
  }
});
