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

test('5. Missing loopx 2.3.x can never report overall_status=passed (harness gap is recorded)', (t) => {
  // P5 workspace decoupling: Prove exits 2 on a dirty file OUTSIDE the proof dir
  // before it can drive the missing-loopx scenario, so skip with an explicit
  // hint. A dirty file INSIDE the proof dir does not trigger this skip.
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`missing-loopx Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-noloopx-');
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');

  const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', proofOutDir], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      LOOPX_BIN: path.join(scratchRoot, 'missing-loopx'),
      LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'),
      LOOPX_USAGE_PING: '0',
    },
  });

  assert.strictEqual(res.status, 0, `Prove with missing loopx must still emit Proof (status=${res.status}):\n${res.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(proofOutDir, 'cli-surface-proof.json'), 'utf8'));
  assert.notStrictEqual(proof.overall_status, 'passed', 'Missing loopx 2.3.x must degrade overall_status away from passed');
  assert.strictEqual(proof.overall_status, 'partial');
  const canary = proof.steps.find((step) => step.id === 'cli-todo-managed-canary');
  assert.strictEqual(canary.status, 'verified_unreachable');
  assert.match(canary.observations.join(' '), /absent/i, 'missing loopx binary must be reported as absent');
  assert.doesNotMatch(canary.observations.join(' '), /unsupported/i, 'missing loopx binary must not be misreported as unsupported version');
  assert.ok(proof.triage.harness_gap.length >= 1, 'verified_unreachable must be recorded as a harness_gap');
  assert.ok(proof.triage.harness_gap.some((gap) => gap.includes('cli-todo-managed-canary')));
  assert.strictEqual(proof.triage.outcome, 'changed', 'A harness gap must not be triaged as clean');

  // Coverage regression (PR #75 review risk 1): the Gate 1 steps run against the
  // Contract Fake installed in the sandbox, so a host WITHOUT real loopx must
  // still execute (and pass) them. Only the real-loopx canary may degrade.
  for (const id of ['cli-help-surface', 'cli-init-and-subdir-anchor', 'cli-feature-and-gate1-negative', 'cli-gate1-approve-and-tamper-detect']) {
    const step = proof.steps.find((s) => s.id === id);
    assert.strictEqual(step.status, 'passed', `${id} must stay passed without a real loopx (it only needs the Contract Fake)`);
  }
  assert.strictEqual(proof.triage.harness_gap.length, 1, 'only the real-loopx canary may be a harness gap');
});

test('8. Installed-but-unsupported loopx version reports verified_unreachable (never "not installed")', (t) => {
  // P5 workspace decoupling: Prove exits 2 on a dirty file OUTSIDE the proof dir
  // before it can drive the unsupported-version scenario, so skip with an
  // explicit hint. A dirty file INSIDE the proof dir does not trigger this skip.
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`unsupported-loopx Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-unsup-');
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');
  const fakeLoopx = createFakeBin(scratchRoot, 'loopx-2.9', 'echo "loopx 2.9.0"\n');

  const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', proofOutDir], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      LOOPX_BIN: fakeLoopx,
      LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'),
      LOOPX_USAGE_PING: '0',
    },
  });

  assert.strictEqual(res.status, 0, `Prove with unsupported loopx version must still emit Proof (status=${res.status}):\n${res.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(proofOutDir, 'cli-surface-proof.json'), 'utf8'));
  assert.strictEqual(proof.overall_status, 'partial', 'unsupported loopx version must degrade overall_status away from passed');
  const canary = proof.steps.find((step) => step.id === 'cli-todo-managed-canary');
  assert.strictEqual(canary.status, 'verified_unreachable');
  const obs = canary.observations.join(' ');
  assert.match(obs, /unsupported/i, 'unsupported version must be reported as unsupported');
  assert.match(obs, /2\.9\.0/, 'unsupported version must name the detected version');
  assert.doesNotMatch(obs, /not installed/i, 'unsupported version must not be misreported as not installed');

  // Same coverage regression as test 5: an unsupported host loopx must not
  // disable the Contract Fake driven Gate 1 steps.
  for (const id of ['cli-feature-and-gate1-negative', 'cli-gate1-approve-and-tamper-detect']) {
    const step = proof.steps.find((s) => s.id === id);
    assert.strictEqual(step.status, 'passed', `${id} must stay passed with an unsupported host loopx`);
  }
  assert.strictEqual(proof.triage.harness_gap.length, 1, 'only the real-loopx canary may be a harness gap');
});
