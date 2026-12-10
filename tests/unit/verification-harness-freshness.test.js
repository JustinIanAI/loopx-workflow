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

test('19. prove:freshness: fresh=0, stale=1 (+[STALE] +both heads), missing/tampered/unresolvable binding=2', () => {
  const scratchRoot = makeScratch('vh-prove-freshness-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'specs/archive/verification-harness/04-contract.md'), '# Contract: fixture\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-freshness@example.com']);
  git(repo, ['config', 'user.name', 'prove-freshness']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const headA = commitAll(repo, 'chore: freshness fixture baseline');
  const baselineTree = git(repo, ['rev-parse', 'HEAD^{tree}']);

  const proofPath = path.join(proofsDir, 'cli-surface-proof.json');
  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifestA = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, headA);
  assert.ok(Array.isArray(manifestA) && manifestA.length > 0, 'fixture manifest must be non-empty');
  const writeProof = (overrides = {}) => {
    const proof = {
      schema_version: 'loopx_verification_harness_proof_v1',
      scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
      bound_head: headA,
      bound_tree: baselineTree,
      scope_fingerprint: independentScopeFingerprint(repo, headA),
      scope_manifest: manifestA,
      contract_revision: sha256File(path.join(repo, 'specs/archive/verification-harness/04-contract.md')),
      overall_status: 'passed',
      steps: [{ id: 'fixture-step', status: 'passed' }],
      ...overrides,
    };
    fs.writeFileSync(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
    // Freshness is judged against HEAD, so every fixture Proof must be committed
    // before it can be evidence. Committing only touches the proofs dir, which the
    // scope fingerprint excludes.
    commitAll(repo, 'chore: commit fixture Proof');
  };
  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  // 1. Fresh: the recorded manifest and HEAD describe the same scope content.
  writeProof();
  const fresh = run();
  assert.strictEqual(fresh.status, 0, `fresh Proof must exit 0 (status=${fresh.status}):\n${fresh.stdout}\n${fresh.stderr}`);
  assert.match(fresh.stdout, /\[FRESH\]/, 'fresh run must report [FRESH]');
  assert.ok(fresh.stdout.includes(headA), 'fresh run must print the bound/current head');

  // 2. Tampered recorded fingerprint: not "stale", indeterminate (exit 2).
  writeProof({ scope_fingerprint: 'f'.repeat(64) });
  const tampered = run();
  assert.strictEqual(tampered.status, 2, `a tampered scope_fingerprint must fail closed (status=${tampered.status})`);
  assert.match(tampered.stderr, /\[FAIL-CLOSED\].*scope_fingerprint/i, 'tampered binding must be named explicitly');

  // 2b. Missing contract_revision (P3-1): still exit 2, but the diagnostic must
  //     name the field instead of printing the literal `undefined`.
  writeProof({ contract_revision: undefined });
  const noContract = run();
  assert.strictEqual(noContract.status, 2, `a Proof without contract_revision must fail closed (status=${noContract.status})`);
  assert.match(noContract.stderr, /contract_revision/i, 'missing contract_revision must be named');
  assert.match(noContract.stderr, /\(missing\)/, 'the diagnostic must mark the field as missing');
  assert.doesNotMatch(noContract.stderr, /\bundefined\b/, 'the fail-closed diagnostic must not print `undefined`');

  // 3. Missing bound_head: the audit field is part of the Proof schema and its
  //    absence removes every PR-time cross-check, so it stays fail-closed.
  writeProof({ bound_head: undefined });
  const missing = run();
  assert.strictEqual(missing.status, 2, `a Proof without bound_head must fail closed (status=${missing.status})`);
  assert.match(missing.stderr, /\[FAIL-CLOSED\].*bound_head/i, 'missing bound_head must be named explicitly');

  // 3b. Missing scope_manifest (the durable half of the binding): fail closed and
  //     name the field, never print the literal `undefined` (F6).
  writeProof({ scope_manifest: undefined });
  const noManifest = run();
  assert.strictEqual(noManifest.status, 2, `a Proof without scope_manifest must fail closed (status=${noManifest.status})`);
  assert.match(noManifest.stderr, /\[FAIL-CLOSED\].*scope_manifest/i, 'missing scope_manifest must be named explicitly');
  assert.doesNotMatch(noManifest.stderr, /undefined/, 'the fail-closed diagnostic must not print `undefined`');

  // 4. Unresolvable bound_head (the squash-merged shape) with an intact manifest:
  //    the recorded side is rebuilt from the manifest, so the Proof is still
  //    judgeable — this is the durable path, not a fallback to another object.
  //    P3-2 option (b): `bound_tree` is audit-only and MAY be absent; the
  //    authority is `scope_manifest`, so its absence alone must stay FRESH.
  writeProof({ bound_head: 'a'.repeat(40), bound_tree: undefined });
  const durable = run();
  assert.strictEqual(durable.status, 0, `a squash-shaped Proof must stay judgeable via scope_manifest (status=${durable.status}):\n${durable.stdout}\n${durable.stderr}`);
  assert.match(durable.stdout, /\[FRESH\]/, 'manifest-backed verdict must still be reported as fresh');
  assert.match(durable.stdout, /unresolvable/i, 'the verdict must disclose that bound_head is not resolvable here');
  assert.doesNotMatch(durable.stdout, /undefined/, 'the fresh diagnostic must not print `undefined`');
  assert.doesNotMatch(durable.stderr, /bound_tree|\[FAIL-CLOSED\]/, 'an absent audit-only bound_tree must not fail closed');

  // 4b. REAL squash shape (F2): the Proof is committed into the tree, the PR is
  //     squash-merged so the branch commits (and with them bound_head/bound_tree)
  //     are unreachable, and a `--no-local` clone contains only reachable
  //     objects. The Proof must still be judged fresh there.
  const squashFixture = makeSquashMergedProofFixture('vh-prove-squash-real-');
  assert.strictEqual(
    git(squashFixture.fresh, ['ls-files', '--error-unmatch', squashFixture.proofRel]),
    squashFixture.proofRel,
    'premise: the Proof must be a tracked file in the squash-merged tree'
  );
  assert.notStrictEqual(
    spawnSync('git', ['-C', squashFixture.fresh, 'cat-file', '-e', squashFixture.proofBase], { encoding: 'utf8' }).status,
    0,
    'premise: the Proof commit must be absent from the fresh clone'
  );
  assert.notStrictEqual(
    spawnSync('git', ['-C', squashFixture.fresh, 'cat-file', '-e', squashFixture.proofTree], { encoding: 'utf8' }).status,
    0,
    'premise: the recorded bound_tree must be absent from the fresh clone'
  );
  const squashRun = spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: squashFixture.fresh, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(squashRun.status, 0, `a squash-merged Proof must be judged fresh in a fresh clone (status=${squashRun.status}):\n${squashRun.stdout}\n${squashRun.stderr}`);
  assert.match(squashRun.stdout, /\[FRESH\]/, 'squash-merged Proof must report [FRESH]');
  assert.ok(squashRun.stdout.includes(squashFixture.squashCommit), 'the verdict must print the current squash head');

  // 5. Stale: an unrelated source commit moved the current tree; both sides are
  //    recomputed for real, so the verdict is [STALE] with both heads printed.
  writeProof();
  fs.appendFileSync(path.join(repo, 'lib/paths.js'), '\n// unrelated source drift\n');
  const headB = commitAll(repo, 'feat: unrelated source drift');
  const stale = run();
  assert.strictEqual(stale.status, 1, `drifted source must exit 1 (status=${stale.status}):\n${stale.stdout}\n${stale.stderr}`);
  assert.match(stale.stdout, /\[STALE\]/, 'stale run must print [STALE]');
  assert.ok(stale.stdout.includes(headA), 'stale run must print the recorded head');
  assert.ok(stale.stdout.includes(headB), 'stale run must print the current head');
  assert.match(stale.stdout, /prove-cli-surface\.js/, 'stale run must print the regeneration command');

  // 6. No committed Proof at all: fail closed. The deletion must be committed —
  //    a worktree-only deletion is a [DIRTY] proof edit, and HEAD would still
  //    carry the old Proof.
  fs.rmSync(proofPath);
  commitAll(repo, 'chore: drop fixture Proof');
  const absent = run();
  assert.strictEqual(absent.status, 2, `a missing Proof must fail closed (status=${absent.status})`);
  assert.match(absent.stderr, /\[FAIL-CLOSED\].*Proof not found/i, 'missing Proof must be named explicitly');
});

test('20. F1 regression: squash-merged Proof is judged from scope_manifest alone; removed/swapped manifest entries fail closed', () => {
  const fixture = makeSquashMergedProofFixture('vh-f1-regression-');
  const readProof = () => JSON.parse(fs.readFileSync(fixture.proofPath, 'utf8'));
  // Freshness reads the Proof from HEAD, so a mutation must be committed to be
  // visible as a Proof verdict (an uncommitted edit is [DIRTY] instead).
  const writeProof = (proof, message = 'test: commit Proof mutation') => {
    fs.writeFileSync(fixture.proofPath, `${JSON.stringify(proof, null, 2)}\n`);
    commitAll(fixture.fresh, message);
  };
  const runFreshness = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: fixture.fresh, encoding: 'utf8', timeout: 60000 });

  // Premises of the squash shape (previously the whole fixture was missing them).
  assert.strictEqual(git(fixture.fresh, ['ls-files', '--error-unmatch', fixture.proofRel]), fixture.proofRel, 'premise: Proof is committed in the delivered tree');
  for (const [label, oid] of [['bound_head', fixture.proofBase], ['bound_tree', fixture.proofTree]]) {
    assert.notStrictEqual(
      spawnSync('git', ['-C', fixture.fresh, 'cat-file', '-e', oid], { encoding: 'utf8' }).status,
      0,
      `premise: ${label} ${oid} must not exist in a fresh clone (squash dropped it)`
    );
  }

  const committed = readProof();
  const restoreProof = () => writeProof(committed, 'test: restore committed Proof');
  // The manifest describes the DELIVERED tree, entry for entry (independent Oracle).
  assert.deepStrictEqual(committed.scope_manifest, independentScopeManifest(fixture.fresh, 'HEAD'), 'scope_manifest must describe the delivered source scope');
  assert.ok(committed.scope_manifest.length >= 2, 'fixture must cover more than one scope path so a blob swap is a real mutation');
  // And it is a lossless preimage of the recorded fingerprint.
  const rebuilt = PROVE_MODULE.buildScopeTreeFromManifest(fixture.fresh, committed.scope_manifest);
  assert.ok(rebuilt.ok, `scope_manifest must rebuild into a scope tree: ${rebuilt.error || ''}`);
  try {
    assert.strictEqual(independentScopeFingerprint(fixture.fresh, rebuilt.tree, rebuilt.env), committed.scope_fingerprint, 'scope_fingerprint must equal the fingerprint of the tree rebuilt from scope_manifest');
  } finally {
    rebuilt.cleanup();
  }

  // Baseline: fresh (this is the verdict the pre-fix code could not produce).
  const freshRun = runFreshness();
  assert.strictEqual(freshRun.status, 0, `squash-merged Proof must be fresh (status=${freshRun.status}):\n${freshRun.stdout}\n${freshRun.stderr}`);

  // Mutation 1: tampered scope_fingerprint → exit 2.
  writeProof({ ...committed, scope_fingerprint: 'f'.repeat(64) });
  const tamperedFingerprint = runFreshness();
  assert.strictEqual(tamperedFingerprint.status, 2, `tampered scope_fingerprint must fail closed (status=${tamperedFingerprint.status})`);
  restoreProof();

  // Mutation 2: a manifest blob swapped for ANOTHER REAL blob in the repository →
  // the rebuilt tree no longer matches the recorded fingerprint → exit 2.
  const otherBlob = committed.scope_manifest.find((entry) => entry.blob !== committed.scope_manifest[0].blob).blob;
  const swapped = committed.scope_manifest.map((entry, index) => (index === 0 ? { ...entry, blob: otherBlob } : entry));
  writeProof({ ...committed, scope_manifest: swapped });
  const tamperedBlob = runFreshness();
  assert.strictEqual(tamperedBlob.status, 2, `a swapped scope_manifest blob must fail closed (status=${tamperedBlob.status})`);
  restoreProof();

  // Mutation 3: scope_manifest removed entirely → exit 2, never [FRESH].
  const withoutManifest = { ...committed };
  delete withoutManifest.scope_manifest;
  writeProof(withoutManifest);
  const removed = runFreshness();
  assert.strictEqual(removed.status, 2, `a Proof without scope_manifest must fail closed (status=${removed.status})`);
  assert.match(removed.stderr, /scope_manifest/i, 'the fail-closed diagnostic must name scope_manifest');
  assert.doesNotMatch(removed.stderr, /undefined/, 'the fail-closed diagnostic must not print `undefined`');
  restoreProof();

  // Mutation 4: tampered contract_revision → exit 2 (test 7 also keeps it hard
  // red; prove:freshness must not claim fresh for a Proof that binds other bytes).
  writeProof({ ...committed, contract_revision: 'e'.repeat(64) });
  const tamperedContract = runFreshness();
  assert.strictEqual(tamperedContract.status, 2, `a tampered contract_revision must fail closed (status=${tamperedContract.status})`);
  assert.match(tamperedContract.stderr, /contract_revision/i, 'contract drift must be named explicitly');
  restoreProof();

  // Restored: green again (the mutations above touched only the working tree).
  const restoredRun = runFreshness();
  assert.strictEqual(restoredRun.status, 0, `restored Proof must be fresh again (status=${restoredRun.status})`);
});

test('21. P3-4: uncommitted source-scope edits report [DIRTY] (exit 1); gitignored paths stay FRESH', () => {
  const scratchRoot = makeScratch('vh-prove-dirty-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'specs/archive/verification-harness/04-contract.md'), '# Contract: fixture\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-dirty@example.com']);
  git(repo, ['config', 'user.name', 'prove-dirty']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const head = commitAll(repo, 'chore: dirty-workspace fixture baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, head);
  assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture manifest must be non-empty');
  fs.writeFileSync(path.join(proofsDir, 'cli-surface-proof.json'), `${JSON.stringify({
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: head,
    bound_tree: git(repo, ['rev-parse', 'HEAD^{tree}']),
    scope_fingerprint: independentScopeFingerprint(repo, head),
    scope_manifest: manifest,
    contract_revision: sha256File(path.join(repo, 'specs/archive/verification-harness/04-contract.md')),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  }, null, 2)}\n`);
  // Freshness is judged against HEAD: the fixture Proof must be committed.
  commitAll(repo, 'chore: commit fixture Proof');

  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  // Baseline: committed tree, nothing edited → fresh.
  const clean = run();
  assert.strictEqual(clean.status, 0, `clean workspace must stay fresh (status=${clean.status}):\n${clean.stdout}\n${clean.stderr}`);
  assert.doesNotMatch(clean.stdout, /\[DIRTY\]/);

  // A tracked source-scope file edited without committing → [DIRTY], exit 1,
  // naming the affected path and telling the author what to do.
  fs.appendFileSync(path.join(repo, 'lib/paths.js'), '\n// uncommitted local edit\n');
  const dirty = run();
  assert.strictEqual(dirty.status, 1, `a dirty source scope must exit 1 (status=${dirty.status}):\n${dirty.stdout}\n${dirty.stderr}`);
  assert.match(dirty.stdout, /\[DIRTY\]/, 'dirty run must print [DIRTY]');
  assert.match(dirty.stdout, /lib\/paths\.js/, 'dirty run must list the affected path');
  assert.match(dirty.stdout, /commit|prove-cli-surface/i, 'dirty run must tell the author to commit or re-run Prove');
  assert.doesNotMatch(dirty.stdout, /\[FRESH\]/, 'a dirty workspace must never report [FRESH]');

  git(repo, ['checkout', '--', 'lib/paths.js']);
  const restored = run();
  assert.strictEqual(restored.status, 0, `restored workspace must be fresh again (status=${restored.status}):\n${restored.stdout}\n${restored.stderr}`);

  // Gitignored scratch paths (the project-local sandbox) must not be reported.
  fs.mkdirSync(path.join(repo, '.loopx/tmp'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.loopx/tmp/scratch.txt'), 'local runtime artifact\n');
  const ignored = run();
  assert.strictEqual(ignored.status, 0, `gitignored paths must not report dirty (status=${ignored.status}):\n${ignored.stdout}\n${ignored.stderr}`);
  assert.doesNotMatch(ignored.stdout, /\[DIRTY\]/);
});

test('22. P1: a regenerated Proof left uncommitted reports [DIRTY] (exit 1), never [FRESH]', () => {
  const scratchRoot = makeScratch('vh-prove-uncommitted-proof-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  const contractRel = 'specs/archive/verification-harness/04-contract.md';
  const proofRel = 'specs/archive/verification-harness/proofs/cli-surface-proof.json';
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, contractRel), '# Contract: fixture\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-p1@example.com']);
  git(repo, ['config', 'user.name', 'prove-p1']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const headA = commitAll(repo, 'chore: fixture baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const writeProofFor = (rev) => {
    const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, rev);
    assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture manifest must be non-empty');
    fs.writeFileSync(path.join(repo, proofRel), `${JSON.stringify({
      schema_version: 'loopx_verification_harness_proof_v1',
      scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
      bound_head: rev,
      bound_tree: git(repo, ['rev-parse', `${rev}^{tree}`]),
      scope_fingerprint: independentScopeFingerprint(repo, rev),
      scope_manifest: manifest,
      contract_revision: sha256File(path.join(repo, contractRel)),
      overall_status: 'passed',
      steps: [{ id: 'fixture-step', status: 'passed' }],
    }, null, 2)}\n`);
  };
  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  writeProofFor(headA);
  commitAll(repo, 'chore: commit fixture Proof');
  const cleanRun = run();
  assert.strictEqual(cleanRun.status, 0, `clean committed tree must be fresh (status=${cleanRun.status}):\n${cleanRun.stdout}\n${cleanRun.stderr}`);
  assert.match(cleanRun.stdout, /\[FRESH\]/);

  // Move HEAD with a committed source change: the committed Proof is now stale.
  fs.appendFileSync(path.join(repo, 'lib/paths.js'), '\n// committed source drift\n');
  const headB = commitAll(repo, 'feat: committed source drift');

  // Clean tree, stale Proof in HEAD → [STALE] (regression: HEAD binding still
  // compares the recorded scope against HEAD, not against the worktree).
  const stale = run();
  assert.strictEqual(stale.status, 1, `a clean tree with a stale HEAD Proof must exit 1 (status=${stale.status}):\n${stale.stdout}\n${stale.stderr}`);
  assert.match(stale.stdout, /\[STALE\]/);
  assert.ok(stale.stdout.includes(headB), 'the stale verdict must print the current head');

  // Regenerate the Proof for the NEW HEAD but leave it uncommitted. This is the
  // exact false-green sequence the pre-fix script reported as [FRESH].
  writeProofFor(headB);
  const uncommittedProof = run();
  assert.strictEqual(uncommittedProof.status, 1, `an uncommitted regenerated Proof must exit 1 (status=${uncommittedProof.status}):\n${uncommittedProof.stdout}\n${uncommittedProof.stderr}`);
  assert.match(uncommittedProof.stdout, /\[DIRTY\]/, 'the verdict must be [DIRTY]');
  assert.match(uncommittedProof.stdout, /cli-surface-proof\.json/, 'the verdict must name the Proof artifact');
  assert.match(uncommittedProof.stdout, /Proof artifact/, 'the verdict must label the hit as a Proof artifact');
  assert.doesNotMatch(uncommittedProof.stdout, /\[FRESH\]/, 'an uncommitted Proof must never report [FRESH]');

  // Committing exactly that Proof makes the same tree fresh.
  commitAll(repo, 'chore: commit regenerated Proof');
  const freshAfterCommit = run();
  assert.strictEqual(freshAfterCommit.status, 0, `the committed regenerated Proof must be fresh (status=${freshAfterCommit.status}):\n${freshAfterCommit.stdout}\n${freshAfterCommit.stderr}`);
  assert.match(freshAfterCommit.stdout, /\[FRESH\]/);
});

test('23. P1: an edited 04-contract.md left uncommitted reports [DIRTY] (exit 1), never [FRESH]', () => {
  const scratchRoot = makeScratch('vh-prove-uncommitted-contract-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  const contractRel = 'specs/archive/verification-harness/04-contract.md';
  const proofRel = 'specs/archive/verification-harness/proofs/cli-surface-proof.json';
  const contractPath = path.join(repo, contractRel);
  const proofPath = path.join(repo, proofRel);
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(contractPath, '# Contract: fixture\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-p1-contract@example.com']);
  git(repo, ['config', 'user.name', 'prove-p1-contract']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const head = commitAll(repo, 'chore: fixture baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, head);
  assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture manifest must be non-empty');
  const proof = {
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: head,
    bound_tree: git(repo, ['rev-parse', 'HEAD^{tree}']),
    scope_fingerprint: independentScopeFingerprint(repo, head),
    scope_manifest: manifest,
    contract_revision: sha256File(contractPath),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  };
  fs.writeFileSync(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
  commitAll(repo, 'chore: commit fixture Proof');
  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  const cleanRun = run();
  assert.strictEqual(cleanRun.status, 0, `clean committed tree must be fresh (status=${cleanRun.status}):\n${cleanRun.stdout}\n${cleanRun.stderr}`);
  assert.match(cleanRun.stdout, /\[FRESH\]/);

  // Recreate the false-green sequence: edit the contract in the working tree AND
  // rewrite the working-tree Proof's `contract_revision` to the edited bytes (what
  // a local re-Prove does), leaving both uncommitted. The pre-fix script read both
  // from the worktree and reported [FRESH].
  fs.writeFileSync(contractPath, `${fs.readFileSync(contractPath, 'utf8')}\n<!-- uncommitted contract edit -->\n`);
  fs.writeFileSync(proofPath, `${JSON.stringify({ ...proof, contract_revision: sha256File(contractPath) }, null, 2)}\n`);

  const dirty = run();
  assert.strictEqual(dirty.status, 1, `an uncommitted contract edit must exit 1 (status=${dirty.status}):\n${dirty.stdout}\n${dirty.stderr}`);
  assert.match(dirty.stdout, /\[DIRTY\]/, 'the verdict must be [DIRTY]');
  assert.match(dirty.stdout, /04-contract\.md/, 'the verdict must name the contract');
  assert.match(dirty.stdout, /\[contract\]/, 'the verdict must label the hit as a contract');
  assert.doesNotMatch(dirty.stdout, /\[FRESH\]/, 'an uncommitted contract edit must never report [FRESH]');

  // Restoring both to HEAD is fresh again.
  git(repo, ['checkout', '--', contractRel, proofRel]);
  const restored = run();
  assert.strictEqual(restored.status, 0, `restored tree must be fresh (status=${restored.status}):\n${restored.stdout}\n${restored.stderr}`);
  assert.match(restored.stdout, /\[FRESH\]/);
});

test('24. VerifyTree L1: prove:freshness fails closed on failed/unavailable/ungrounded-not_applicable/missing Proof leaves even when hashes match HEAD', () => {
  const scratchRoot = makeScratch('vh-verifytree-l1-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  const contractPath = path.join(repo, 'specs/archive/verification-harness/04-contract.md');
  const proofPath = path.join(proofsDir, 'cli-surface-proof.json');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(contractPath, '# Contract: verifytree-l1\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'verifytree@example.com']);
  git(repo, ['config', 'user.name', 'verifytree']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const head = commitAll(repo, 'chore: verifytree baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, head);
  const baseProof = {
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: head,
    bound_tree: git(repo, ['rev-parse', 'HEAD^{tree}']),
    scope_fingerprint: independentScopeFingerprint(repo, head),
    scope_manifest: manifest,
    contract_revision: sha256File(contractPath),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  };
  const commitProof = (overrides) => {
    fs.writeFileSync(proofPath, `${JSON.stringify({ ...baseProof, ...overrides }, null, 2)}\n`);
    commitAll(repo, 'chore: update verifytree fixture proof');
    return spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });
  };

  // Normal control: passed overall_status + passed/justified-NA steps -> [FRESH] (exit 0)
  const ok = commitProof({
    overall_status: 'passed',
    steps: [
      { id: 'step-1', status: 'passed' },
      { id: 'step-na', status: 'not_applicable', reason: 'optional surface disabled in config' },
    ],
  });
  assert.strictEqual(ok.status, 0, `passed Proof must exit 0:\n${ok.stdout}\n${ok.stderr}`);
  assert.match(ok.stdout, /\[FRESH\]/);

  // Counterexample 1: overall_status=failed -> exit 2 + status=failed
  const failed = commitProof({
    overall_status: 'failed',
    steps: [{ id: 'step-1', status: 'failed' }],
  });
  assert.strictEqual(failed.status, 2, `failed Proof must exit 2 (got ${failed.status})`);
  assert.match(failed.stderr, /status=failed/);

  // Counterexample 2: overall_status=partial / verified_unreachable -> exit 2 + status=unavailable
  const partial = commitProof({
    overall_status: 'partial',
    steps: [{ id: 'step-canary', status: 'verified_unreachable' }],
  });
  assert.strictEqual(partial.status, 2, `partial/unavailable Proof must exit 2 (got ${partial.status})`);
  assert.match(partial.stderr, /status=unavailable/);

  // Counterexample 3: not_applicable without reason/condition -> exit 2
  const ungrounded = commitProof({
    overall_status: 'passed',
    steps: [{ id: 'step-na-bare', status: 'not_applicable' }],
  });
  assert.strictEqual(ungrounded.status, 2, `not_applicable without reason must exit 2 (got ${ungrounded.status})`);
  assert.match(ungrounded.stderr, /not_applicable without explicit reason/);

  // Counterexample 4 (P1): a Proof that simply drops `steps` must not read fresh.
  const noSteps = commitProof({ overall_status: 'passed', steps: undefined });
  assert.strictEqual(noSteps.status, 2, `Proof without steps[] must exit 2 (got ${noSteps.status})`);
  assert.match(noSteps.stderr, /no steps\[\] leaves/);

  // Counterexample 5 (P1): a Proof that drops `overall_status` must not read fresh.
  const noOverall = commitProof({ overall_status: undefined });
  assert.strictEqual(noOverall.status, 2, `Proof without overall_status must exit 2 (got ${noOverall.status})`);
  assert.match(noOverall.stderr, /overall_status/);

  // Counterexample 6 (P1): a leaf without a recognized status is not evidence.
  const noLeafStatus = commitProof({
    overall_status: 'passed',
    steps: [{ id: 'step-unknown' }],
  });
  assert.strictEqual(noLeafStatus.status, 2, `leaf without status must exit 2 (got ${noLeafStatus.status})`);
  assert.match(noLeafStatus.stderr, /without a recognized status/);
});
