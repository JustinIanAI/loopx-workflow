'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hostDelegation = require('../../lib/review/host-delegation');
const thinCuts = require('../../lib/review/thin-cuts');
const reviewWf = require('../../lib/workflows/review');

const HEAD = 'c'.repeat(40);
const SECTIONS = ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价'];
const PACKET = {
  schema_version: 'pull_request_review_packet_v0',
  pull_requests: [{
    number: 512, head_oid: HEAD, review_action_kind: 'fresh_audit', evidence_commands: [],
    review_template: { sections: SECTIONS.map((label) => ({ label, minimum_prose_characters: 0 })) },
    review_plan: { required_evidence_ids: ['problem_context'] },
  }],
  agent_response_contract: {
    review_execution_contract: { policy_revision: 26, evidence_requirements: [{ evidence_id: 'problem_context', fields: ['observable_outcome'] }] },
    result_template: { review_policy_revision: 26 },
  },
};
const BODY = [
  'Reviewer: model_agent · model=codex · provider=openai · source=self_reported', '',
  `Reviewed head: ${HEAD}`, '',
  '## 动机', 'reviewer sees before unguarded -> after anchor_gone rejected; none', '',
  '## 改动思路', 'fast-fail + native pass-through + A1 prefilter + anchor drift', '',
  '## 具体改动', '### 关键代码讲解', 'thin-cuts.js', '',
  '## 对主干的风险', 'low', '',
  '## 我的整体评价', 'needs fix', '',
  'English verdict: REQUEST_CHANGES',
].join('\n');

test('AC-S3-1: --prepare fast-fails on L0/L1 failure without assembling workDir, and writes static-pass-summary.md explicitly not crediting V', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 's3-fastfail-')));
  try {
    let packetCalled = false;
    const blocked = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 512, repo: 'o/r', headOid: HEAD,
      deps: {
        runPreReview: () => ({ ok: false, violations: ['L0 failed'] }),
        fetchPacket: () => { packetCalled = true; return PACKET; },
      },
    });
    assert.strictEqual(blocked.status, 'blocked');
    assert.strictEqual(blocked.stage, 'pre_review');
    assert.strictEqual(packetCalled, false);

    const prepared = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 512, repo: 'o/r', headOid: HEAD,
      deps: {
        runPreReview: () => ({ ok: true, violations: [] }),
        fetchPacket: () => PACKET,
        fetchDiff: () => 'diff --git a/lib/a.js b/lib/a.js\n@@ -1,2 +1,3 @@\n+const x = 1;\n',
        gateProjection: () => ({ 'Four Gates': 'PASSED' }),
      },
    });
    assert.strictEqual(prepared.status, 'prepared');
    const summaryPath = prepared.files['static-pass-summary.md'];
    assert.ok(fs.existsSync(summaryPath));
    const summary = fs.readFileSync(summaryPath, 'utf8');
    assert.match(summary, /绝不抵扣语义覆盖集|does NOT credit semantic coverage/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-S3-2: parseReviewArgs validates --risk-lane, --reviewer-model-family, --suggested-reasoning-effort and fails closed with exitCode 2', () => {
  const valid = reviewWf.parseReviewArgs([
    '512', '--prepare',
    '--risk-lane', 'fast_lane',
    '--reviewer-model-family=gemini',
    '--suggested-reasoning-effort', 'high',
  ]);
  assert.strictEqual(valid.riskLane, 'fast_lane');
  assert.strictEqual(valid.reviewerModelFamily, 'gemini');
  assert.strictEqual(valid.suggestedReasoningEffort, 'high');

  const invalidCases = [
    ['512', '--risk-lane', ''],
    ['512', '--risk-lane', 'turbo_lane'],
    ['512', '--risk-lane', 'fast_lane\n'],
    ['512', '--reviewer-model-family', 'unknown_model'],
    ['512', '--suggested-reasoning-effort', 'extreme'],
  ];
  for (const argv of invalidCases) {
    assert.throws(() => reviewWf.parseReviewArgs(argv), (err) => err && err.exitCode === 2);
  }
});

test('AC-S3-3: A1 negotiation for loopx-ext-review-prefilter degrades when unbound and fails closed BLOCK when bound and failing', async () => {
  const unbound = thinCuts.invokePrefilterExtension({});
  assert.strictEqual(unbound.bound, false);
  assert.strictEqual(unbound.status, 'degraded_unbound');
  assert.strictEqual(unbound.extension_id, 'loopx-ext-review-prefilter');

  const boundFacts = {
    catalogAvailable: true,
    catalogEntry: { status: 'experimental', default_enabled: true, provider_state: { ready: true } },
    protocolDeclared: 'declared',
    probeStatus: 'pass',
  };
  const boundFail = thinCuts.invokePrefilterExtension({
    resolverFacts: boundFacts,
    runExtension: () => ({ status: 1, stderr: 'boom' }),
  });
  assert.strictEqual(boundFail.bound, true);
  assert.strictEqual(boundFail.status, 'blocked');

  const boundBadJson = thinCuts.invokePrefilterExtension({
    resolverFacts: boundFacts,
    runExtension: () => ({ status: 0, stdout: 'not-json' }),
  });
  assert.strictEqual(boundBadJson.status, 'blocked');

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 's3-prefilter-')));
  try {
    const blocked = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 512, repo: 'o/r', headOid: HEAD,
      deps: {
        runPreReview: () => ({ ok: true, violations: [] }),
        fetchPacket: () => PACKET,
        fetchDiff: () => 'diff --git a/lib/a.js b/lib/a.js\n@@ -1,2 +1,3 @@\n+const x = 1;\n',
        invokePrefilter: () => boundFail,
      },
    });
    assert.strictEqual(blocked.status, 'blocked');
    assert.strictEqual(blocked.stage, 'prefilter');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-S3-4: --submit anchor_gone drift precheck detects missing file or out-of-hunk line before check-result', async () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js',
    '@@ -10,3 +10,5 @@',
    ' const a = 1;',
    '+const b = 2;',
  ].join('\n');

  const okDrift = thinCuts.checkAnchorDrift({
    diff,
    findings: [{ file: 'lib/a.js', line: 12, severity: 'P1', summary: 'in hunk' }],
  });
  assert.strictEqual(okDrift.ok, true);

  const badDrift = thinCuts.checkAnchorDrift({
    diff,
    findings: [
      { file: 'lib/a.js', line: 99, severity: 'P1', summary: 'line moved' },
      { file: 'lib/missing.js', line: 1, severity: 'P2', summary: 'file gone' },
    ],
  });
  assert.strictEqual(badDrift.ok, false);
  assert.strictEqual(badDrift.anchor_gone.length, 2);

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 's3-anchor-')));
  try {
    const prepared = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 512, repo: 'o/r', headOid: HEAD,
      deps: {
        runPreReview: () => ({ ok: true, violations: [] }),
        fetchPacket: () => PACKET,
        fetchDiff: () => diff,
      },
    });
    const draftPath = path.join(prepared.workDir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify({
      schema_version: 'pull_request_review_result_v1',
      review_policy_revision: 26,
      target_exact_head: `512@${HEAD}`,
      verdict: 'REQUEST_CHANGES',
      reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' },
      review_body: BODY,
      findings: [{ file: 'lib/a.js', line: 99, severity: 'P1', summary: 'stale line' }],
      evidence: {
        problem_context: {
          status: 'verified',
          affected_caller_or_operator: 'reviewer',
          before_after_scenario: 'before unguarded -> after anchor_gone rejected',
          observable_outcome: 'anchor_gone rejected',
          non_goals: 'none',
        },
      },
    }));
    let checkResultCalled = false;
    const rejected = await hostDelegation.submitReview({
      repoRoot: dir, pr: 512, repo: 'o/r', headOid: HEAD, draftPath,
      deps: {
        runCheckResult: () => { checkResultCalled = true; return { status: 0, parsed: { ok: true } }; },
      },
    });
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.stage, 'anchor_drift');
    assert.strictEqual(checkResultCalled, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
