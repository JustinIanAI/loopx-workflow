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

test('10. Ad-hoc in-repo --output-dir re-run is idempotent (untracked Proof never blocks the next run)', (t) => {
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`ad-hoc output-dir Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-adhoc-');
  // P2-10: an untracked proof anywhere other than the *declared* output dir is a
  // real caller-repo mutation and must stay visible to the isolation snapshot.
  // That makes concurrent tests writing into the shared checkout unsafe, so this
  // in-repo premise runs against a disposable source copy instead.
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  // D7 (TRE-174): the old hard-coded `specs/features/verification-harness/.adhoc-proof-*`
  // location pointed at a capsule directory that no longer exists on `main` (the
  // capsule is archived). Keep the in-repo premise under test (that is the
  // PR #75 risk-4 behavior), but allocate a unique disposable directory with
  // mkdtempSync and always remove it in the `finally` below.
  const adHocOutDir = fs.mkdtempSync(path.join(sourceRoot, '.adhoc-proof-'));
  tempDirs.push(adHocOutDir);
  const env = {
    ...process.env,
    LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'),
    LOOPX_USAGE_PING: '0',
  };
  try {
    for (const run of [1, 2]) {
      const res = spawnSync(process.execPath, [sourceScript, '--output-dir', adHocOutDir], {
        cwd: sourceRoot,
        encoding: 'utf8',
        timeout: 60000,
        env,
      });
      assert.strictEqual(
        res.status,
        0,
        `Run ${run} into an ad-hoc in-repo dir must succeed (status=${res.status}):\n${res.stderr}`
      );
      assert.strictEqual(fs.existsSync(path.join(adHocOutDir, 'cli-surface-proof.json')), true);
    }
    // The ad-hoc dir is untracked by design; the guarantee under test is that
    // it never enters the source binding or blocks a re-run, not that it is
    // invisible to `git status`.
    const proof = JSON.parse(fs.readFileSync(path.join(adHocOutDir, 'cli-surface-proof.json'), 'utf8'));
    assert.ok(isHex64(proof.scope_fingerprint), 'ad-hoc Proof must still bind the committed content-addressed source scope');
  } finally {
    fs.rmSync(adHocOutDir, { recursive: true, force: true });
  }
  assert.strictEqual(fs.existsSync(adHocOutDir), false, 'ad-hoc output dir must be cleaned up by the test');
});
