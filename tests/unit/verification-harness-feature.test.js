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

test('15. M1: --feature <name> parameterizes proofs/contract; second feature runs twice and missing contract fails closed', () => {
  const scratchRoot = makeScratch('vh-feature-param-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const secondCapsule = path.join(sourceRoot, 'specs/features/second-feature');
  const secondContract = path.join(secondCapsule, '04-contract.md');
  const outDir = path.join(scratchRoot, 'second-proof');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp2'), LOOPX_USAGE_PING: '0' };

  fs.mkdirSync(secondCapsule, { recursive: true });
  fs.writeFileSync(secondContract, [
    '# Contract: second-feature',
    '',
    '- **Contract-Status**: DRAFT (Pending Approval)',
    '- **AC**: AC-1 (Story-1) second feature CLI surface verified',
    '',
  ].join('\n'));
  commitAll(sourceRoot, 'feat(second-feature): add capsule contract');

  for (const run of [1, 2]) {
    const res = spawnSync(process.execPath, [sourceScript, '--feature', 'second-feature', '--output-dir', outDir], {
      cwd: sourceRoot, encoding: 'utf8', timeout: 60000, env,
    });
    assert.strictEqual(res.status, 0, `second-feature run ${run} must succeed (status=${res.status}):\n${res.stderr}`);
  }
  const proof = JSON.parse(fs.readFileSync(path.join(outDir, 'cli-surface-proof.json'), 'utf8'));
  const expectedContractRevision = crypto.createHash('sha256').update(fs.readFileSync(secondContract)).digest('hex');
  assert.strictEqual(proof.contract_revision, expectedContractRevision, '--feature Proof must bind the second feature contract, not verification-harness');
  assert.strictEqual(proof.source_dirty, false);

  const missingOutDir = path.join(scratchRoot, 'missing-proof');
  const missing = spawnSync(process.execPath, [sourceScript, '--feature', 'missing-feature', '--output-dir', missingOutDir], {
    cwd: sourceRoot, encoding: 'utf8', timeout: 60000, env,
  });
  assert.strictEqual(missing.status, 2, `a missing feature contract must fail closed (status=${missing.status}):\n${missing.stderr}`);
  assert.match(missing.stderr, /contract not found for --feature missing-feature/, 'the rejection must name the missing contract');
  assert.strictEqual(fs.existsSync(path.join(missingOutDir, 'cli-surface-proof.json')), false, 'missing contract must not emit a Proof');
  assert.deepStrictEqual(fs.existsSync(env.LOOPX_TMP_DIR) ? fs.readdirSync(env.LOOPX_TMP_DIR) : [], [], 'missing contract must leave no sandbox residue');
});
