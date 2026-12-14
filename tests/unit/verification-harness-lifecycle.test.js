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

test('6. Dirty source workspace fails closed; source binding matches the exact committed head', () => {
  const scratchRoot = makeScratch('vh-prove-dirty-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const tmpSandboxRoot = path.join(scratchRoot, 'loopx-tmp');
  const env = { ...process.env, LOOPX_TMP_DIR: tmpSandboxRoot, LOOPX_USAGE_PING: '0' };

  const cleanOut = path.join(scratchRoot, 'clean-proof');
  const clean = spawnSync(process.execPath, [sourceScript, '--output-dir', cleanOut], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.strictEqual(clean.status, 0, `Clean source copy Prove must run (status=${clean.status}):\n${clean.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(cleanOut, 'cli-surface-proof.json'), 'utf8'));
  assert.ok(isHex64(proof.scope_fingerprint), 'Clean source copy Proof must bind a content-addressed scope_fingerprint');
  assert.strictEqual(proof.scope_fingerprint, PROVE_MODULE.sourceScopeFingerprint(sourceRoot), 'scope_fingerprint must bind the content-addressed source scope');
  // D1 (TRE-174): the Proof records the exact commit whose tree it projects, so
  // freshness is judged against that tree rather than whatever HEAD becomes.
  assert.match(
    typeof proof.bound_head === 'string' ? proof.bound_head : '',
    /^[0-9a-f]{40,64}$/,
    'Clean source copy Proof must record a full bound_head commit SHA'
  );
  assert.strictEqual(proof.bound_head, git(sourceRoot, ['rev-parse', 'HEAD']), 'bound_head must be the commit Prove ran on');
  assert.strictEqual(proof.source_dirty, false);

  const loopxFlowPath = path.join(sourceRoot, 'bin/loopx-flow');
  fs.appendFileSync(loopxFlowPath, '\n# tampered byte for dirty-workspace guard\n');
  const dirtyOut = path.join(scratchRoot, 'dirty-proof');
  const dirty = spawnSync(process.execPath, [sourceScript, '--output-dir', dirtyOut], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.notStrictEqual(dirty.status, 0, 'A dirty source workspace must fail closed');
  assert.match(dirty.stderr, /\[FAIL-CLOSED\].*dirty/i, 'Dirty workspace rejection must be explicit');
  assert.strictEqual(fs.existsSync(path.join(dirtyOut, 'cli-surface-proof.json')), false, 'Dirty workspace must not emit a Proof');
  const residue = fs.existsSync(tmpSandboxRoot) ? fs.readdirSync(tmpSandboxRoot) : [];
  assert.deepStrictEqual(residue, [], 'Dirty workspace rejection must not create sandbox residue');
});

test('9. Freshness guard survives squash/merge and unrelated source drift (content-addressed binding, no false positive)', () => {
  const scratchRoot = makeScratch('vh-prove-squash-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'), LOOPX_USAGE_PING: '0' };

  // 1. Cold-start Prove on the clean source copy → emits a Proof bound to a
  //    content-addressed scope_fingerprint.
  const run = spawnSync(process.execPath, [sourceScript, '--output-dir', proofOutDir], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.strictEqual(run.status, 0, `Clean source copy Prove must run (status=${run.status}):\n${run.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(proofOutDir, 'cli-surface-proof.json'), 'utf8'));
  const committedFingerprint = proof.scope_fingerprint;
  assert.ok(isHex64(committedFingerprint), 'Prove must emit a content-addressed scope_fingerprint');

  // 2. Simulate squash/merge: `git merge --squash` + commit produces a NEW commit
  //    whose source-scope TREE is identical to HEAD but whose commit SHA differs.
  //    Build that commit directly with `git commit-tree` on HEAD's tree (same tree,
  //    new parent/commit) and advance the branch to it — exactly what landing the
  //    PR into `main` does to the freshness binding (B1).
  const headBefore = git(sourceRoot, ['rev-parse', 'HEAD']);
  const tree = git(sourceRoot, ['rev-parse', 'HEAD^{tree}']);
  const squashSha = git(sourceRoot, ['commit-tree', tree, '-p', headBefore, '-m', 'squash/merge simulation']);
  git(sourceRoot, ['update-ref', 'refs/heads/main', squashSha]);
  git(sourceRoot, ['checkout', '-q', 'main']);
  const headAfter = git(sourceRoot, ['rev-parse', 'HEAD']);
  assert.strictEqual(headAfter, squashSha, 'branch must point at the squash commit');
  assert.notStrictEqual(headAfter, headBefore, 'squash/merge must produce a NEW commit SHA');

  // 3. The freshness guard must NOT false-positive: recomputing the independent
  //    scope_fingerprint on the squash'd HEAD yields the SAME value as the Proof
  //    committed before the merge (content is byte-identical; only the commit SHA
  //    changed). This is the exact regression that previously reddened test 7 in CI.
  const recomputed = independentScopeFingerprint(sourceRoot);
  assert.strictEqual(
    recomputed,
    committedFingerprint,
    'scope_fingerprint must be stable across squash/merge (content-addressed, not commit-SHA)'
  );

  // 4. SCOPE-WIDE layered gate (TRE-174): an UNRELATED source commit landing after
  //    the Proof was generated must NOT redden the recorded-scope guard either. The
  //    Proof still describes its own `bound_head` tree, so recomputing THAT tree
  //    stays identical; the current HEAD tree genuinely drifted, which is exactly
  //    what `npm run prove:freshness` reports as [STALE] at delivery time.
  const boundHead = proof.bound_head;
  assert.match(typeof boundHead === 'string' ? boundHead : '', /^[0-9a-f]{40,64}$/, 'Proof must record bound_head');
  fs.appendFileSync(path.join(sourceRoot, 'lib/paths.js'), '\n// unrelated source drift after Prove\n');
  commitAll(sourceRoot, 'feat: unrelated source change after Prove');
  assert.strictEqual(
    independentScopeFingerprint(sourceRoot, boundHead),
    committedFingerprint,
    'the Proof must stay self-consistent with its own bound_head tree after unrelated drift'
  );
  assert.notStrictEqual(
    independentScopeFingerprint(sourceRoot),
    committedFingerprint,
    'the current HEAD tree must really differ, otherwise the drift regression above is vacuous'
  );
  assert.notStrictEqual(git(sourceRoot, ['rev-parse', 'HEAD']), boundHead, 'the drift commit must not be the bound_head');
});

test('11. P1-A: dirty tracked source + --output-dir covering that file exits 2 with zero Proof and zero residue', () => {
  const scratchRoot = makeScratch('vh-prove-bypass-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const tmpSandboxRoot = path.join(scratchRoot, 'loopx-tmp');
  const env = { ...process.env, LOOPX_TMP_DIR: tmpSandboxRoot, LOOPX_USAGE_PING: '0' };

  // Dirty a TRACKED source file that lives inside the output directory. Before the
  // fix, the whole output directory was excluded from the dirty scan, so this
  // exited 0 and certified uncommitted source.
  const trackedMarkdown = path.join(sourceRoot, 'skills/verification-harness/SKILL.md');
  fs.appendFileSync(trackedMarkdown, '\n<!-- dirty draft for P1-A regression -->\n');
  const coveredOutDir = path.join(sourceRoot, 'skills/verification-harness');

  const dirty = spawnSync(process.execPath, [sourceScript, '--output-dir', coveredOutDir], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.strictEqual(dirty.status, 2, `dirty tracked source must fail closed (status=${dirty.status}):\n${dirty.stderr}`);
  assert.match(dirty.stderr, /\[FAIL-CLOSED\].*dirty/i, 'the rejection must name the dirty working tree, not swallow it');
  assert.strictEqual(fs.existsSync(path.join(coveredOutDir, 'cli-surface-proof.json')), false, 'no Proof JSON may be written over tracked source');
  assert.strictEqual(fs.existsSync(path.join(coveredOutDir, 'cli-surface-proof.md')), false, 'no Proof Markdown may be written over tracked source');
  assert.deepStrictEqual(fs.existsSync(tmpSandboxRoot) ? fs.readdirSync(tmpSandboxRoot) : [], [], 'rejection must leave no sandbox residue');

  // Even a CLEAN tracked directory is refused: writing Proof artifacts into a
  // tracked source tree would mutate the very repo the Proof claims is untouched.
  const cleanRoot = prepareSourceCopy(makeScratch('vh-prove-bypass-clean-'));
  const cleanScript = path.join(cleanRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const cleanOutDir = capsuleDirFor(cleanRoot);
  const trackedDir = spawnSync(process.execPath, [cleanScript, '--output-dir', cleanOutDir], {
    cwd: cleanRoot,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp-clean'), LOOPX_USAGE_PING: '0' },
  });
  assert.strictEqual(trackedDir.status, 2, `a tracked --output-dir must fail closed even on a clean tree (status=${trackedDir.status}):\n${trackedDir.stderr}`);
  assert.match(trackedDir.stderr, /tracked source tree/, 'the rejection must explain the tracked-output-directory rule');
  assert.strictEqual(fs.existsSync(path.join(cleanOutDir, 'cli-surface-proof.json')), false);
});

test('12. H2: a pure docs/** commit leaves scope_fingerprint unchanged (test 7 stays green)', () => {
  const sourceRoot = prepareSourceCopy(makeScratch('vh-docs-only-'));
  const baseline = independentScopeFingerprint(sourceRoot);
  assert.strictEqual(PROVE_MODULE.sourceScopeFingerprint(sourceRoot), baseline, 'production fingerprint must match the independent Oracle on the baseline');

  fs.mkdirSync(path.join(sourceRoot, 'docs/guides'), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, 'docs/guides/prose.md'), '# documentation only\n\nNo source change.\n');
  commitAll(sourceRoot, 'docs: pure docs/** change');

  assert.strictEqual(
    independentScopeFingerprint(sourceRoot),
    baseline,
    'a docs/**-only commit must not change the content-addressed scope_fingerprint'
  );
  assert.strictEqual(PROVE_MODULE.sourceScopeFingerprint(sourceRoot), baseline, 'production fingerprint must ignore docs/** exactly like the Oracle');
});

test('13. H2: a non-contract *.md commit leaves scope_fingerprint unchanged (test 7 stays green)', () => {
  const sourceRoot = prepareSourceCopy(makeScratch('vh-md-only-'));
  const baseline = independentScopeFingerprint(sourceRoot);

  fs.writeFileSync(path.join(sourceRoot, 'skills/verification-harness/NOTES.md'), '# Maintainer notes\n\nMarkdown only.\n');
  commitAll(sourceRoot, 'docs(verification-harness): non-contract markdown note');

  assert.strictEqual(independentScopeFingerprint(sourceRoot), baseline, 'a non-contract *.md commit must not change scope_fingerprint');
  assert.strictEqual(PROVE_MODULE.sourceScopeFingerprint(sourceRoot), baseline, 'production fingerprint must ignore non-contract *.md exactly like the Oracle');

  // A real source change must still move the fingerprint — the exclusion is not a
  // blanket "ignore everything".
  fs.appendFileSync(path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js'), '\n// real source change\n');
  commitAll(sourceRoot, 'fix(verification-harness): real source change');
  assert.notStrictEqual(independentScopeFingerprint(sourceRoot), baseline, 'a real source change must change scope_fingerprint');
});
