'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
const auth = require(path.join(ROOT, 'lib/workflows/auth-gate'));
const statusChecks = require(path.join(ROOT, 'lib/domain/status-checks'));
const review = require(path.join(ROOT, 'lib/workflows/review'));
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

test('issue-241: buildRemoteGateEvidence requires exact check name match and rejects prefix bypass', () => {
  const head = 'a'.repeat(40);
  const prefixOnly = statusChecks.buildRemoteGateEvidence(
    [{ name: 'CI / docs', head_sha: head, status: 'completed', conclusion: 'success' }],
    head,
    { required_status_checks: ['CI'] },
    review.checkRunState,
  );
  assert.equal(prefixOnly.requiredChecks.allPassed, false);
  assert.equal(statusChecks.isRemoteSourceBPassed(prefixOnly, head), false);

  const exactMatch = statusChecks.buildRemoteGateEvidence(
    [
      { name: 'CI / docs', head_sha: head, status: 'completed', conclusion: 'success' },
      { name: 'CI', head_sha: head, status: 'completed', conclusion: 'success' },
    ],
    head,
    { required_status_checks: ['CI'] },
    review.checkRunState,
  );
  assert.equal(exactMatch.requiredChecks.allPassed, true);
  assert.equal(statusChecks.isRemoteSourceBPassed(exactMatch, head), true);
});

test('issue-241: fetchRemoteGateEvidence paginates check runs via --paginate --slurp', () => {
  const head = 'b'.repeat(40);
  const calls = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-241-page-'));
  try {
    fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify(baseConfig({ required_status_checks: ['CI'] })));
    const ctx = {
      projectRoot: dir,
      gh: {
        getRepo: () => ({ ok: true, repo: 'JustinIanAI/loopx-workflow' }),
        tryExec: (args) => {
          calls.push(args);
          return {
            ok: true,
            status: 0,
            stdout: JSON.stringify([
              { total_count: 2, check_runs: [{ name: 'CI / docs', head_sha: head, status: 'completed', conclusion: 'success' }] },
              { total_count: 2, check_runs: [{ name: 'CI', head_sha: head, status: 'completed', conclusion: 'success' }] },
            ]),
            stderr: '',
          };
        },
      },
    };
    const ev = review.fetchRemoteGateEvidence(ctx, 241, head);
    assert.ok(calls[0].includes('--paginate') && calls[0].includes('--slurp'), JSON.stringify(calls[0]));
    assert.equal(ev.requiredChecks.allPassed, true);
    assert.equal(statusChecks.isRemoteSourceBPassed(ev, head), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue-241: branch-protection enforces per-check strictness across classic protection and multiple rulesets', () => {
  const classicNonStrict = {
    required_status_checks: { strict: false, contexts: ['Four Gates'] },
    required_pull_request_reviews: { required_approving_review_count: 0, require_code_owner_reviews: false },
    enforce_admins: { enabled: true },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
  };
  const unrelatedStrictRules = [
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{ context: 'other-check' }],
      },
    },
  ];

  // Unrelated strict ruleset must NOT suppress status_check_not_strict for Four Gates.
  const bypassRes = runCompareHelper(classicNonStrict, ['single_owner', 'main', JSON.stringify(unrelatedStrictRules), 'false']);
  assert.equal(bypassRes.status, 1);
  assert.equal(bypassRes.json.ok, false);
  assert.ok(bypassRes.json.reasons.includes('status_check_not_strict'), JSON.stringify(bypassRes.json.reasons));

  // Multiple rulesets: strict ruleset for other-check + non-strict ruleset for Four Gates must fail.
  const mixedRules = [
    ...unrelatedStrictRules,
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [{ context: 'Four Gates' }],
      },
    },
  ];
  const mixedRes = runCompareHelper(classicNonStrict, ['single_owner', 'main', JSON.stringify(mixedRules), 'false']);
  assert.equal(mixedRes.status, 1);
  assert.ok(mixedRes.json.reasons.includes('status_check_not_strict'), JSON.stringify(mixedRes.json.reasons));

  // Ruleset-only with two strict rulesets covering separate expected checks passes.
  const splitStrictRules = [
    { type: 'pull_request', parameters: { required_approving_review_count: 0, require_code_owner_review: false } },
    { type: 'non_fast_forward' },
    { type: 'deletion' },
    {
      type: 'required_status_checks',
      parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'ci / test' }] },
    },
    {
      type: 'required_status_checks',
      parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'lint' }] },
    },
  ];
  const splitOk = runCompareHelper(null, ['single_owner', 'main', JSON.stringify(splitStrictRules), 'false', JSON.stringify(['ci / test', 'lint'])]);
  assert.equal(splitOk.status, 0, JSON.stringify(splitOk.json.reasons));
  assert.equal(splitOk.json.ok, true);
});
