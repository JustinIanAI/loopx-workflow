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

test('2. SKILL.md & Feature Map enforce 5-dim model, 3-way triage, VerifyTree L1, and additive Proof fields', () => {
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
  assert.match(skillMd, /VerifyTree L1/, 'SKILL.md must reference VerifyTree L1');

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

test('7. Freshness guard: committed Proof is self-consistent with its scope_manifest (independent Oracle) and contract-bound (hard red)', (t) => {
  const proofPath = path.join(PROJECT_ROOT, PROOF_ARTIFACTS_DIR, 'cli-surface-proof.json');
  assert.strictEqual(fs.existsSync(proofPath), true, 'Committed Proof JSON must exist');

  // P5 workspace decoupling: dirty files OUTSIDE the proof dir make this guard
  // meaningless for local drafts (skip with an explicit hint); dirty files
  // INSIDE the proof dir mean the committed Proof was tampered with and MUST
  // still be evaluated — never skipped.
  const outsideStatus = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`)], { encoding: 'utf8' });
  assert.strictEqual(outsideStatus.status, 0, 'git status must succeed');
  const outsideDirty = outsideStatus.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const proofStatus = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', PROOF_ARTIFACTS_DIR], { encoding: 'utf8' });
  const proofDirty = proofStatus.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (proofDirty.length === 0 && outsideDirty.length > 0) {
    t.skip(`freshness guard skipped: ${outsideDirty.length} dirty file(s) OUTSIDE the proof dir (local drafts); the guard binds committed source only — run on a clean tree (CI)`);
    return;
  }

  const committed = JSON.parse(fs.readFileSync(proofPath, 'utf8'));

  // D1/D2 (TRE-174) + TRE-185: the recorded side of freshness is the Proof's own
  // `scope_manifest` — a content-addressed list of every source-scope path. It is
  // the ONLY authority here: `bound_head`/`bound_tree` are dropped from `main` by
  // the squash merge that lands the Proof (the Proof file itself is committed one
  // commit AFTER the tree it fingerprints), so a guard that resolves them reddens
  // `main` forever. A missing/malformed manifest stays fail-closed.
  assert.strictEqual(committed.scope_manifest_schema, PROVE_MODULE.SCOPE_MANIFEST_SCHEMA, 'committed Proof must declare the scope_manifest schema');
  assert.ok(Array.isArray(committed.scope_manifest) && committed.scope_manifest.length > 0, 'committed Proof must record a non-empty scope_manifest; rerun prove-cli-surface and commit the new artifact');
  let previousPath = null;
  for (const entry of committed.scope_manifest) {
    assert.deepStrictEqual(Object.keys(entry).sort(), ['blob', 'mode', 'path'], 'each scope_manifest entry must be exactly { path, mode, blob }');
    assert.match(entry.mode, /^(100644|100755|120000|160000)$/, `scope_manifest mode must be a git file mode (got ${entry.mode})`);
    assert.match(entry.blob, /^[0-9a-f]{40,64}$/, `scope_manifest blob must be a full object id (got ${entry.blob})`);
    assert.ok(!entry.path.startsWith('/') && !entry.path.includes('\\') && !entry.path.split('/').includes('..'), `scope_manifest path must be repository-relative (got ${entry.path})`);
    assert.ok(previousPath === null || previousPath < entry.path, `scope_manifest must be sorted by path (${previousPath} then ${entry.path})`);
    previousPath = entry.path;
  }

  // F4 cross-check: whenever the recorded commit still exists locally, the
  // manifest must describe EXACTLY that commit's scope tree, and the audit-only
  // `bound_tree` must be that commit's root tree. An internally inconsistent
  // binding is never accepted. After a squash merge `bound_head` is absent, which
  // is the whole reason the manifest exists — the manifest alone then carries the
  // recording side.
  const boundHead = committed.bound_head;
  const boundHeadResolvable = typeof boundHead === 'string' && /^[0-9a-f]{40,64}$/.test(boundHead)
    && spawnSync('git', ['-C', PROJECT_ROOT, 'rev-parse', '--verify', '--quiet', `${boundHead}^{commit}`], { encoding: 'utf8' }).status === 0;
  if (boundHeadResolvable) {
    assert.deepStrictEqual(
      committed.scope_manifest,
      independentScopeManifest(PROJECT_ROOT, boundHead),
      'scope_manifest must equal the source scope of its bound_head commit'
    );
    assert.strictEqual(
      committed.bound_tree,
      git(PROJECT_ROOT, ['rev-parse', `${boundHead}^{tree}`]),
      'recorded bound_tree must be the root tree of bound_head (audit field; not a freshness authority)'
    );
  }

  // Independent Oracle (P4): rebuild the recorded scope tree from the manifest
  // with the shared production helper, then recompute the content-addressed
  // scope_fingerprint with raw `git` + `crypto` (empty-tree baseline). This is a
  // real recomputation of the RECORDED scope, not a field comparison: an edited
  // `scope_fingerprint` (mutation A), a manifest blob pointing at other content
  // (mutation C), or a wrong pathspec/baseline in the production definition all
  // disagree here.
  const rebuilt = PROVE_MODULE.buildScopeTreeFromManifest(PROJECT_ROOT, committed.scope_manifest);
  assert.ok(rebuilt.ok, `scope_manifest must rebuild into a scope-only tree: ${rebuilt.error || ''}`);
  let fingerprint;
  try {
    fingerprint = independentScopeFingerprint(PROJECT_ROOT, rebuilt.tree, rebuilt.env);
  } finally {
    rebuilt.cleanup();
  }

  const contractPath = path.join(capsuleDirFor(PROJECT_ROOT), '04-contract.md');
  const contractRevision = crypto.createHash('sha256').update(fs.readFileSync(contractPath)).digest('hex');

  assert.strictEqual(
    committed.scope_fingerprint,
    fingerprint,
    'committed Proof scope_fingerprint does not match its own scope_manifest (tampered, or projected from a different tree); rerun prove-cli-surface and commit the new artifact'
  );
  // HARD RED (never softened by manifest self-consistency): the Proof must bind
  // the CURRENT contract bytes. The contract lives in the repository, so this
  // comparison is deterministic and independent of unrelated source drift. Archive
  // dual resolution is already applied by capsuleDirFor().
  assert.strictEqual(
    committed.contract_revision,
    contractRevision,
    'committed Proof contract_revision is stale (independent Oracle mismatch); rerun prove-cli-surface and commit the new artifact'
  );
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

test('18. Step 4 covers ADR-0019 headless single_owner gate=1 authorization (no TTY)', () => {
  const proofPath = path.join(PROJECT_ROOT, PROOF_ARTIFACTS_DIR, 'cli-surface-proof.json');
  assert.strictEqual(fs.existsSync(proofPath), true, 'Committed Proof JSON must exist');
  const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  const step = (proof.steps || []).find((s) => s.id === 'cli-gate1-approve-and-tamper-detect');
  assert.ok(step, 'Proof must contain cli-gate1-approve-and-tamper-detect');
  assert.strictEqual(step.status, 'passed', 'Gate 1 step must be passed');
  const text = (step.observations || []).join(' ');
  assert.match(text, /single_owner/u, 'step 4 must record the single_owner comment path');
  assert.match(text, /accepted_by/u, 'step 4 must record the accepted_by author condition');
  assert.match(text, /no TTY/u, 'step 4 must record that the pass needs no TTY');
  assert.match(text, /independent/u, 'step 4 must keep the independent second-principal path');
});
