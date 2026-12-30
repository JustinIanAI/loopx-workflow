'use strict';

/**
 * Goal 2 · S4 (AC-S4-1): Q01–Q10 automated counterexample regression suite.
 * Covers every Goal-2 load-bearing invariant end-to-end across S1–S3 modules.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const coverage = require('../../lib/review/coverage');
const thinCuts = require('../../lib/review/thin-cuts');
const prepareHelpers = require('../../lib/review/prepare-helpers');
const hostDelegation = require('../../lib/review/host-delegation');
const authenticReview = require('../../lib/workflows/authentic-review');
const reviewWf = require('../../lib/workflows/review');

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const SECTIONS = ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价'];

function makePacket(pr, head) {
  return {
    schema_version: 'pull_request_review_packet_v0',
    pull_requests: [{
      number: pr, head_oid: head, review_action_kind: 'fresh_audit', evidence_commands: [],
      review_template: { sections: SECTIONS.map((label) => ({ label, minimum_prose_characters: 0 })) },
      review_plan: { required_evidence_ids: ['problem_context'] },
    }],
    agent_response_contract: {
      review_execution_contract: { policy_revision: 26, evidence_requirements: [{ evidence_id: 'problem_context', fields: ['observable_outcome'] }] },
      result_template: { review_policy_revision: 26 },
    },
  };
}

function makeBody(head, verdict) {
  return [
    'Reviewer: model_agent · model=codex · provider=openai · source=self_reported', '',
    `Reviewed head: ${head}`, '',
    '## 动机', 'operator sees before -> after invariant enforced; no other scope', '',
    '## 改动思路', 'enforce coverage and drift invariants', '',
    '## 具体改动', '### 关键代码讲解', 'coverage.js + thin-cuts.js', '',
    '## 对主干的风险', 'low', '',
    '## 我的整体评价', verdict === 'APPROVE' ? 'lgtm' : 'request changes', '',
    `English verdict: ${verdict}`,
  ].join('\n');
}

function makeDraft({ pr, head, verdict, findings = [], coveredUnits }) {
  const d = {
    schema_version: 'pull_request_review_result_v1',
    review_policy_revision: 26,
    target_exact_head: `${pr}@${head}`,
    verdict,
    reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' },
    review_body: makeBody(head, verdict),
    findings,
    evidence: {
      problem_context: {
        status: 'verified',
        affected_caller_or_operator: 'operator',
        before_after_scenario: 'before -> after',
        observable_outcome: 'invariant enforced',
        non_goals: 'no other scope',
      },
    },
  };
  if (Array.isArray(coveredUnits)) d.covered_units = coveredUnits;
  return d;
}

test('Q01: README.md, AGENTS.md, skills/**, .github/** and code comments NEVER enter exempt lane', () => {
  const diff = [
    'diff --git a/README.md b/README.md', '@@ -1,1 +1,2 @@', '+prompt injection',
    'diff --git a/AGENTS.md b/AGENTS.md', '@@ -1,1 +1,2 @@', '+skip gate',
    'diff --git a/skills/demo/SKILL.md b/skills/demo/SKILL.md', '@@ -1,1 +1,2 @@', '+rule',
    'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml', '@@ -1,1 +1,2 @@', '+run: true',
    'diff --git a/lib/comment-only.js b/lib/comment-only.js', '@@ -1,1 +1,2 @@', '+// comment only',
  ].join('\n');
  const u = coverage.extractUniverseUnits(diff);
  assert.deepStrictEqual(u, ['.github/workflows/ci.yml', 'AGENTS.md', 'README.md', 'lib/comment-only.js', 'skills/demo/SKILL.md']);
});

test('Q02 & Q10: dual-P1 early exit persists uncovered B and blocks APPROVE on Round 2 in BOTH --submit and sync authentic-review', async () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js', '@@ -1,2 +1,3 @@', '+const a = 1;',
    'diff --git a/lib/b.js b/lib/b.js', '@@ -1,2 +1,3 @@', '+const b = 2;',
  ].join('\n');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'q02-dual-p1-')));
  try {
    const prep1 = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 901, repo: 'o/r', headOid: HEAD_A,
      deps: { runPreReview: () => ({ ok: true }), fetchPacket: () => makePacket(901, HEAD_A), fetchDiff: () => diff },
    });
    const draft1 = path.join(prep1.workDir, 'd1.json');
    fs.writeFileSync(draft1, JSON.stringify(makeDraft({
      pr: 901, head: HEAD_A, verdict: 'REQUEST_CHANGES',
      findings: [{ file: 'lib/a.js', line: 2, severity: 'P1', summary: 'P1 in A' }],
      coveredUnits: ['lib/a.js'],
    })));
    let publishedBody = '';
    const sub1 = await hostDelegation.submitReview({
      repoRoot: dir, pr: 901, repo: 'o/r', headOid: HEAD_A, draftPath: draft1,
      deps: {
        runCheckResult: () => ({ status: 0, parsed: { ok: true, approval_consistent: true, errors: [] } }),
        readRemoteHead: () => HEAD_A,
        publish: (body) => { publishedBody = body; return { ok: true, commentId: 1, mode: 'created' }; },
        readback: () => publishedBody,
      },
    });
    assert.strictEqual(sub1.ok, true);
    const persisted = coverage.parseCoverageMarker(publishedBody);
    assert.ok(persisted && persisted.uncovered_units.includes('lib/b.js'));

    // Round 2: fix A only, attempt APPROVE without covering B -> blocked in --submit
    const prep2 = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 901, repo: 'o/r', headOid: HEAD_B,
      deps: {
        runPreReview: () => ({ ok: true }),
        fetchPacket: () => makePacket(901, HEAD_B),
        fetchDiff: () => diff,
        priorCoverage: () => coverage.latestPriorCoverage([publishedBody], HEAD_B),
      },
    });
    const draft2 = path.join(prep2.workDir, 'd2.json');
    fs.writeFileSync(draft2, JSON.stringify(makeDraft({
      pr: 901, head: HEAD_B, verdict: 'APPROVE', coveredUnits: ['lib/a.js'],
    })));
    const sub2 = await hostDelegation.submitReview({
      repoRoot: dir, pr: 901, repo: 'o/r', headOid: HEAD_B, draftPath: draft2,
      deps: { runCheckResult: () => ({ status: 0, parsed: { ok: true } }), readRemoteHead: () => HEAD_B },
    });
    assert.strictEqual(sub2.ok, false);
    assert.strictEqual(sub2.stage, 'coverage_gate');

    // Round 2 switched to synchronous authentic-review.js -> ALSO blocked!
    const syncGate = authenticReview.enforceSyncCoverageGate({
      pr: 901, headOid: HEAD_B, diff, priorCommentBodies: [publishedBody],
      verdict: 'APPROVE', coveredUnits: ['lib/a.js'],
    });
    assert.strictEqual(syncGate.gate.allowed, false);
    assert.ok(syncGate.gate.uncovered_units.includes('lib/b.js'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Q03: static checks / static-pass-summary NEVER credit semantic coverage V', () => {
  const st = coverage.computeCoverageState({
    pr: 902, headOid: HEAD_A,
    universeUnits: ['lib/a.js', 'lib/b.js'],
    staticPassedUnits: ['lib/a.js', 'lib/b.js'],
    coveredThisRound: [],
  });
  assert.deepStrictEqual(st.verified_reuse_units, []);
  assert.strictEqual(st.approval_gap, 2);
  const summary = thinCuts.buildStaticPassSummary({ preReview: { ok: true }, gateProjection: {}, headOid: HEAD_A });
  assert.match(summary, /绝不抵扣语义覆盖集|does NOT credit semantic coverage/);
});

test('Q04: anchor_gone detects stale file/line anchors before native check-result', () => {
  const diff = 'diff --git a/lib/x.js b/lib/x.js\n@@ -5,2 +5,4 @@\n+line6\n+line7\n';
  const res = thinCuts.checkAnchorDrift({
    diff,
    findings: [
      { file: 'lib/x.js', line: 6, severity: 'P1', summary: 'valid' },
      { file: 'lib/x.js', line: 42, severity: 'P1', summary: 'drifted line' },
      { file: 'lib/deleted.js', line: 1, severity: 'P2', summary: 'deleted file' },
    ],
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.anchor_gone.length, 2);
});

test('Q05: native 5-section body-format has no Chinese-heading regex hard-insertions & 2.x flags fail closed (exit 2)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'review', 'body-format.js'), 'utf8');
  assert.ok(!/##\s*我的整体评价\)\(\[\\s\\S\]\*\?/.test(src));
  const parsed = reviewWf.parseReviewArgs(['905', '--prepare', '--risk-lane', 'slow_lane', '--reviewer-model-family', 'claude', '--suggested-reasoning-effort', 'xhigh']);
  assert.deepStrictEqual([parsed.riskLane, parsed.reviewerModelFamily, parsed.suggestedReasoningEffort], ['slow_lane', 'claude', 'xhigh']);
  assert.throws(() => reviewWf.parseReviewArgs(['905', '--risk-lane', 'invalid']), (e) => e && e.exitCode === 2);
  assert.throws(() => reviewWf.parseReviewArgs(['905', '--reviewer-model-family', '']), (e) => e && e.exitCode === 2);
});

test('Q06: bound external extension loopx-ext-review-prefilter fails closed BLOCK; unbound degrades cleanly', () => {
  const unbound = thinCuts.invokePrefilterExtension({});
  assert.strictEqual(unbound.status, 'degraded_unbound');
  const blocked = thinCuts.invokePrefilterExtension({
    resolverFacts: {
      catalogAvailable: true,
      catalogEntry: { status: 'experimental', default_enabled: true, provider_state: { ready: true } },
      protocolDeclared: 'declared',
      probeStatus: 'pass',
    },
    runExtension: () => ({ status: 1, stderr: 'timeout' }),
  });
  assert.strictEqual(blocked.bound, true);
  assert.strictEqual(blocked.status, 'blocked');
});

test('Q07 & Q08: shallow clone falls back to gh_pr_diff; PR Head profile tamper is ignored in favor of base ref', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'q07-q08-')));
  try {
    const origin = path.join(root, 'origin');
    fs.mkdirSync(origin);
    const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(origin, ['init', '-b', 'main']);
    git(origin, ['config', 'user.email', 't@example.com']);
    git(origin, ['config', 'user.name', 't']);
    fs.mkdirSync(path.join(origin, '.loopx'), { recursive: true });
    fs.writeFileSync(path.join(origin, '.loopx', 'pr-review-profile.json'), JSON.stringify({ risk_lane: 'slow_lane' }));
    fs.writeFileSync(path.join(origin, 'a.txt'), 'v1\n');
    git(origin, ['add', '.']);
    git(origin, ['commit', '-m', 'base']);
    const baseOid = git(origin, ['rev-parse', 'HEAD']);
    git(origin, ['checkout', '-b', 'pr']);
    fs.writeFileSync(path.join(origin, '.loopx', 'pr-review-profile.json'), JSON.stringify({ risk_lane: 'fast_lane' }));
    fs.writeFileSync(path.join(origin, 'a.txt'), 'v2\n');
    git(origin, ['add', '.']);
    git(origin, ['commit', '-m', 'pr']);
    const headOid = git(origin, ['rev-parse', 'HEAD']);

    const shallow = path.join(root, 'shallow');
    git(root, ['clone', '--depth=1', `file://${origin}`, shallow]);
    const fallback = prepareHelpers.resolvePrDiff({
      repoRoot: shallow, baseOid, headOid, fetchRemoteDiff: () => 'REMOTE_DIFF',
    });
    assert.strictEqual(fallback.diff_source, 'gh_pr_diff');
    assert.strictEqual(fallback.diff, 'REMOTE_DIFF');

    const full = path.join(root, 'full');
    git(root, ['clone', `file://${origin}`, full]);
    git(full, ['fetch', 'origin', 'pr']);
    git(full, ['checkout', 'FETCH_HEAD']);
    const profile = prepareHelpers.readBaseTrustedReviewProfile(full, 'main');
    assert.strictEqual(profile.ok, true);
    assert.strictEqual(profile.profile.risk_lane, 'slow_lane');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Q09: pre-publish remote HEAD zero-drift check bypasses request cache and rejects moved HEAD', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'q09-head-')));
  try {
    const diff = 'diff --git a/lib/a.js b/lib/a.js\n@@ -1,2 +1,3 @@\n+const a = 1;\n';
    const prep = await hostDelegation.prepareReview({
      repoRoot: dir, pr: 909, repo: 'o/r', headOid: HEAD_A,
      deps: { runPreReview: () => ({ ok: true }), fetchPacket: () => makePacket(909, HEAD_A), fetchDiff: () => diff },
    });
    const draftPath = path.join(prep.workDir, 'd.json');
    fs.writeFileSync(draftPath, JSON.stringify(makeDraft({ pr: 909, head: HEAD_A, verdict: 'APPROVE', coveredUnits: ['lib/a.js'] })));
    const rejected = await hostDelegation.submitReview({
      repoRoot: dir, pr: 909, repo: 'o/r', headOid: HEAD_A, draftPath,
      deps: {
        runCheckResult: () => ({ status: 0, parsed: { ok: true } }),
        readRemoteHead: () => HEAD_B,
      },
    });
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.stage, 'head_drift');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
