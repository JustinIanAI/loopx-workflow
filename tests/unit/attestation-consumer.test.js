'use strict';
/**
 * Goal 3 Story-S1: External L2/L3 attestation read-only consumer, four-identity
 * separation, path/secret leak guard, redacted scenario export, and optional gates.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  HELD_OUT_ATTESTATION_SCHEMA,
  PRIVATE_MOUNT_SCHEMA,
  REDACTED_SCENARIO_EXPORT_SCHEMA,
  validatePrivateMount,
  validateHeldOutAttestation,
  exportRedactedScenarios,
} = require('../../lib/domain/attestation');
const { evaluateAttestationGate } = require('../../lib/infra/attestation-consumer');
const { evaluateCloseoutChecks } = require('../../lib/feature-closeout');

const VALID_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const OTHER_SHA = 'ffffffffffffffffffffffffffffffffffffffff';

function makeValidAttestation(overrides = {}) {
  return {
    schema_version: HELD_OUT_ATTESTATION_SCHEMA,
    business_repo: 'JustinIanAI/loopx-workflow',
    business_repo_sha: VALID_SHA,
    core_version: '2.4.4',
    verify_tree_version: 'vt-2026.12.30',
    issuer: 'ci-held-out-runner',
    verdict: 'passed',
    scenarios: [
      {
        scenario_id: 'S-01',
        category: 'security',
        verdict: 'passed',
        duration_ms: 420,
        summary: 'internal-only details that must be stripped',
        raw_fixture: 'secret-fixture-body',
      },
    ],
    ...overrides,
  };
}

function makeValidMount(overrides = {}) {
  return {
    schema_version: PRIVATE_MOUNT_SCHEMA,
    access_mode: 'read_only',
    mount_id: 'mnt-held-out-01',
    verify_tree_version: 'vt-2026.12.30',
    ...overrides,
  };
}

test('AC-S1-1: valid four-identity attestation & read_only mount pass', () => {
  const m = validatePrivateMount(makeValidMount(), { expectedVerifyTreeVersion: 'vt-2026.12.30' });
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.access_mode, 'read_only');

  const r = validateHeldOutAttestation(makeValidAttestation(), {
    expectedRepo: 'JustinIanAI/loopx-workflow',
    expectedRepoSha: VALID_SHA,
    expectedCoreVersion: '2.4.4',
    expectedVerifyTreeVersion: 'vt-2026.12.30',
    allowedIssuers: ['ci-held-out-runner'],
  });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.identities.business_repo_sha, VALID_SHA);
  assert.strictEqual(r.identities.core_version, '2.4.4');
  assert.strictEqual(r.identities.verify_tree_version, 'vt-2026.12.30');
  assert.strictEqual(r.identities.issuer, 'ci-held-out-runner');
});

test('AC-S1-1 counterexamples: wrong repo, wrong commit SHA, untrusted issuer, write mount, and path/secret leaks fail closed', () => {
  // Wrong repo
  const badRepo = validateHeldOutAttestation(makeValidAttestation({ business_repo: 'other/repo' }), {
    expectedRepo: 'JustinIanAI/loopx-workflow',
  });
  assert.strictEqual(badRepo.ok, false);
  assert.ok(badRepo.errors.some((e) => e.includes('ATTESTATION_REPO_MISMATCH')));

  // Wrong commit SHA
  const badSha = validateHeldOutAttestation(makeValidAttestation({ business_repo_sha: OTHER_SHA }), {
    expectedRepoSha: VALID_SHA,
  });
  assert.strictEqual(badSha.ok, false);
  assert.ok(badSha.errors.some((e) => e.includes('ATTESTATION_SHA_MISMATCH')));

  // Untrusted issuer
  const badIssuer = validateHeldOutAttestation(makeValidAttestation({ issuer: 'rogue-bot' }), {
    allowedIssuers: ['ci-held-out-runner'],
  });
  assert.strictEqual(badIssuer.ok, false);
  assert.ok(badIssuer.errors.some((e) => e.includes('ATTESTATION_ISSUER_UNTRUSTED')));

  // Host path leak (constructed dynamically to avoid static literal trigger)
  const hostLeak = '/' + 'Users/alice/private/receipt.json';
  const badHost = validateHeldOutAttestation(makeValidAttestation({
    scenarios: [{ scenario_id: 'S-1', verdict: 'passed', summary: `loaded from ${hostLeak}` }],
  }));
  assert.strictEqual(badHost.ok, false);
  assert.ok(badHost.errors.some((e) => e.includes('ATTESTATION_PATH_LEAK')));

  // Private loopx-verify-trees path leak
  const badTreePath = validateHeldOutAttestation(makeValidAttestation({
    scenarios: [{ scenario_id: 'S-2', verdict: 'passed', summary: 'see ../loopx-verify-trees/cases/secret.yml' }],
  }));
  assert.strictEqual(badTreePath.ok, false);
  assert.ok(badTreePath.errors.some((e) => e.includes('ATTESTATION_PATH_LEAK')));

  // Write mount rejected (zero intrusion)
  const badMount = validatePrivateMount(makeValidMount({ access_mode: 'read_write' }));
  assert.strictEqual(badMount.ok, false);
  assert.ok(badMount.errors.some((e) => e.includes('MOUNT_WRITE_FORBIDDEN')));

  const badWritableFlag = validatePrivateMount(makeValidMount({ writable: true }));
  assert.strictEqual(badWritableFlag.ok, false);
  assert.ok(badWritableFlag.errors.some((e) => e.includes('MOUNT_WRITE_FORBIDDEN')));
});

test('AC-S1-2: exportRedactedScenarios strips private/free-form fields and preserves four-identity summary', () => {
  const res = exportRedactedScenarios(makeValidAttestation(), { expectedRepoSha: VALID_SHA });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.data.schema_version, REDACTED_SCENARIO_EXPORT_SCHEMA);
  assert.strictEqual(res.data.scenario_count, 1);
  assert.deepStrictEqual(Object.keys(res.data.scenarios[0]).sort(), ['category', 'duration_ms', 'scenario_id', 'verdict']);
  assert.strictEqual('summary' in res.data.scenarios[0], false);
  assert.strictEqual('raw_fixture' in res.data.scenarios[0], false);
});

test('AC-S1-3 & AC-S1-4: optional gate is not_configured when absent, fail-closed when configured and invalid', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goal3-att-'));
  try {
    // 1. Unconfigured repo -> not_configured, ok=true
    const unconf = evaluateAttestationGate({ projectRoot: tmp, env: {} });
    assert.strictEqual(unconf.configured, false);
    assert.strictEqual(unconf.ok, true);
    assert.strictEqual(unconf.status, 'not_configured');

    // 2. Configured via loopx-workflow.config.json with valid mount + attestation -> passed
    const mountFile = path.join(tmp, 'mount.json');
    const attFile = path.join(tmp, 'att.json');
    fs.writeFileSync(mountFile, JSON.stringify(makeValidMount({ attestation_path: 'att.json' })));
    fs.writeFileSync(attFile, JSON.stringify(makeValidAttestation()));
    fs.writeFileSync(path.join(tmp, 'loopx-workflow.config.json'), JSON.stringify({
      attestation: {
        required: true,
        mount_path: 'mount.json',
        allowed_issuers: ['ci-held-out-runner'],
        business_repo: 'JustinIanAI/loopx-workflow',
      },
    }));

    const passed = evaluateAttestationGate({
      projectRoot: tmp,
      env: {},
      expectedRepoSha: VALID_SHA,
      expectedCoreVersion: '2.4.4',
    });
    assert.strictEqual(passed.configured, true);
    assert.strictEqual(passed.ok, true);
    assert.strictEqual(passed.status, 'passed');
    assert.ok(passed.redactedScenarios);

    // 3. Mismatched SHA -> fail-closed
    const failed = evaluateAttestationGate({
      projectRoot: tmp,
      env: {},
      expectedRepoSha: OTHER_SHA,
    });
    assert.strictEqual(failed.configured, true);
    assert.strictEqual(failed.ok, false);
    assert.ok(failed.errors.some((e) => e.includes('ATTESTATION_SHA_MISMATCH')));

    // 4. Closeout gate blocks when attestation fails
    const capDir = path.join(tmp, 'specs', 'features', 'demo-feat');
    fs.mkdirSync(capDir, { recursive: true });
    fs.writeFileSync(path.join(capDir, '04-contract.md'), '# Contract\n- **Contract-Status**: FROZEN & APPROVED\n');
    const closeRes = evaluateCloseoutChecks({
      repoRoot: tmp,
      feature: 'demo-feat',
      goalId: 'demo-feat-goal',
      attestationOptions: { expectedRepoSha: OTHER_SHA },
    });
    assert.strictEqual(closeRes.ok, false);
    assert.ok(closeRes.failures.some((f) => f.code === 'ATTESTATION_GATE_FAILED'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
