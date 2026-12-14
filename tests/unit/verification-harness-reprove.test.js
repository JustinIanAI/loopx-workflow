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

test('14. H1: Contract-Status change stales the Proof (red) and a same-round re-prove makes it green', () => {
  const scratchRoot = makeScratch('vh-gate1-reprove-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const sourceCapsuleDir = capsuleDirFor(sourceRoot);
  const contractPath = path.join(sourceCapsuleDir, '04-contract.md');
  const proofsDir = path.join(sourceCapsuleDir, 'proofs');
  const proofPath = path.join(proofsDir, 'cli-surface-proof.json');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'), LOOPX_USAGE_PING: '0' };

  const setStatus = (status) => {
    const text = fs.readFileSync(contractPath, 'utf8').replace(/- \*\*Contract-Status\*\*: .*/u, `- **Contract-Status**: ${status}`);
    fs.writeFileSync(contractPath, text);
  };
  const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  const prove = (label) => {
    const run = spawnSync(process.execPath, [sourceScript, '--output-dir', proofsDir], {
      cwd: sourceRoot, encoding: 'utf8', timeout: 60000, env,
    });
    assert.strictEqual(run.status, 0, `${label} Prove must run (status=${run.status}):\n${run.stderr}`);
    return JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  };

  // ADR-0034 D2: the Proof is a runtime artifact, never committed. The red/green
  // contract-revision binding is still exercised on the emitted Proof itself.
  setStatus('DRAFT (Pending Approval)');
  commitAll(sourceRoot, 'docs(verification-harness): pre-approval contract');
  const beforeApproval = prove('pre-approval');
  assert.strictEqual(beforeApproval.contract_revision, sha(contractPath), 'Proof must bind the pre-approval contract');

  // Gate 1 approval rewrites the contract line in place (same as `approve contract`).
  setStatus('FROZEN & APPROVED');
  commitAll(sourceRoot, 'docs(verification-harness): Gate 1 freeze (approve contract)');
  assert.notStrictEqual(
    beforeApproval.contract_revision,
    sha(contractPath),
    'the pre-approval Proof must be stale after approve contract (this is the H1 red state)'
  );

  // Same-round re-prove turns the binding green again.
  const afterReProve = prove('post-approval');
  assert.strictEqual(afterReProve.contract_revision, sha(contractPath), 're-proved Proof must bind the approved contract');
  assert.strictEqual(afterReProve.scope_fingerprint, independentScopeFingerprint(sourceRoot), 're-proved fingerprint must match the independent Oracle');

  // The Proof remains a runtime artifact: never tracked by Git.
  const tracked = spawnSync('git', ['-C', sourceRoot, 'ls-files', '--', '*cli-surface-proof.json', '*cli-surface-proof.md'], { encoding: 'utf8' });
  assert.deepStrictEqual(
    tracked.stdout.split('\n').map((s) => s.trim()).filter(Boolean),
    [],
    'the emitted Proof must stay untracked (ADR-0034 D2)'
  );
});
