'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
const auth = require(path.join(ROOT, 'lib/workflows/auth-gate'));
const { compareProtection } = require(path.join(ROOT, 'lib/workflows/branch-protection'));
const { evaluatePreReview } = require(path.join(ROOT, 'lib/workflows/pre-review-check'));

function baseConfig(extra = {}) {
  return {
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    single_owner_risk_acceptance: {
      accepted_by: 'alice',
      accepted_at: '2026-12-24T00:00:00Z',
    },
    ...extra,
  };
}

function runCompareHelper(protectionObj, args) {
  const [mode, branch, rulesetsJson = '[]', requireProofFreshnessStr = 'false', requiredChecksJson = ''] = args;
  const rules = JSON.parse(rulesetsJson);
  const expectedChecks = requiredChecksJson ? JSON.parse(requiredChecksJson) : undefined;
  const json = compareProtection(protectionObj, {
    mode,
    branch,
    rules,
    requireProofFreshness: requireProofFreshnessStr === 'true',
    expectedChecks,
  });
  return { status: json.ok ? 0 : 1, json };
}

test('issue-241: validateAuthConfig accepts valid required_status_checks and rejects invalid values fail-closed', () => {
  assert.equal(auth.validateAuthConfig(baseConfig()), '');
  assert.equal(auth.validateAuthConfig(baseConfig({ required_status_checks: ['ci / test'] })), '');
  assert.equal(auth.validateAuthConfig(baseConfig({ required_status_checks: ['pytest', 'lint'] })), '');

  for (const bad of [[], 'Four Gates', null, 123, [''], ['  '], ['ok', 42]]) {
    const err = auth.validateAuthConfig(baseConfig({ required_status_checks: bad }));
    assert.ok(err && /required_status_checks/.test(err), `expected fail-closed for ${JSON.stringify(bad)}, got: ${err}`);
  }
});

test('issue-241: requiredStatusChecks returns configured checks or defaults to Four Gates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-241-cfg-'));
  try {
    const ctx = { projectRoot: dir };
    fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify(baseConfig()));
    assert.deepEqual(auth.requiredStatusChecks(ctx), ['Four Gates']);

    fs.writeFileSync(
      path.join(dir, 'loopx-workflow.config.json'),
      JSON.stringify(baseConfig({ required_status_checks: ['  pytest ', 'lint', 'pytest'] })),
    );
    assert.deepEqual(auth.requiredStatusChecks(ctx), ['pytest', 'lint']);

    fs.writeFileSync(
      path.join(dir, 'loopx-workflow.config.json'),
      JSON.stringify(baseConfig({ required_status_checks: [] })),
    );
    assert.throws(() => auth.requiredStatusChecks(ctx), /required_status_checks/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue-241: branch-protection compare respects custom required_status_checks and preserves Four Gates default', () => {
  const prot = {
    required_status_checks: { strict: true, contexts: ['ci / test', 'lint'] },
    required_pull_request_reviews: { required_approving_review_count: 0, require_code_owner_reviews: false },
    enforce_admins: { enabled: true },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
  };

  // Without custom checks, default Four Gates is required and fails.
  const defRes = runCompareHelper(prot, ['single_owner', 'main', '[]', 'false']);
  assert.equal(defRes.status, 1);
  assert.ok(defRes.json.reasons.includes('status_check_four_gates_missing'));

  // With custom required_status_checks matching contexts, passes.
  const customOk = runCompareHelper(prot, ['single_owner', 'main', '[]', 'false', JSON.stringify(['ci / test', 'lint'])]);
  assert.equal(customOk.status, 0);
  assert.equal(customOk.json.ok, true);

  // Missing one custom check fails with explicit reason.
  const customMiss = runCompareHelper(prot, ['single_owner', 'main', '[]', 'false', JSON.stringify(['ci / test', 'build'])]);
  assert.equal(customMiss.status, 1);
  assert.ok(customMiss.json.reasons.includes('status_check_missing:build'), JSON.stringify(customMiss.json.reasons));
  assert.equal(typeof compareProtection, 'function');
});

test('issue-241: loopx-flow branch-protection fails closed (exit 2) when required_status_checks in config is invalid', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-241-bp-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(
      path.join(dir, 'loopx-workflow.config.json'),
      JSON.stringify(baseConfig({ required_status_checks: [] })),
    );
    const r = spawnSync(
      process.execPath,
      [path.join(ROOT, 'bin/loopx-flow'), 'branch-protection', '--check', '--mode', 'single_owner', '--branch', 'main'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /required_status_checks/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue-241: evaluatePreReview source B accepts custom remote requiredChecks and blocks when not all passed', () => {
  const head = 'abc1234567890';
  const baseInput = {
    changedFiles: ['lib/workflows/auth-gate.js'],
    currentHead: head,
    l0: {
      'syntax-and-hygiene': { ok: true, violations: [] },
      'arch-layer-boundary': { ok: true, violations: [] },
      'adr-and-context-index': { ok: true, violations: [] },
      'write-scope-guard': { ok: true, violations: [] },
      'pr-structured-consistency': { ok: true, violations: [] },
      'governance-invariants-lint': { ok: true, violations: [] },
      'verify-tree-drift-guards': { ok: true, violations: [] },
      'package-metadata-guard': { ok: true, violations: [] },
      'user-docs-onboarding-guard': { ok: true, violations: [] },
    },
    receipts: {},
    gate: { present: false, passed: false, head: '', source: '' },
    readDigest: () => 'deadbeef',
  };

  const passRes = evaluatePreReview({
    ...baseInput,
    remote: {
      head,
      fourGates: 'MISSING',
      proofFreshness: 'MISSING',
      requiredChecks: { names: ['pytest', 'lint'], allPassed: true },
    },
  });
  assert.equal(passRes.ok, true, JSON.stringify(passRes.violations));
  assert.ok(passRes.lines.some((l) => /远端 CI（pytest \+ lint）/.test(l)), JSON.stringify(passRes.lines));

  const failRes = evaluatePreReview({
    ...baseInput,
    remote: {
      head,
      fourGates: 'MISSING',
      proofFreshness: 'MISSING',
      requiredChecks: { names: ['pytest', 'lint'], allPassed: false },
    },
  });
  assert.equal(failRes.ok, false);
});
