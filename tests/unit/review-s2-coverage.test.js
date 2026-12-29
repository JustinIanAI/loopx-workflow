'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const coverage = require('../../lib/review/coverage');
const { prepareReview, submitReview } = require('../../lib/review/host-delegation');
const { enforceSyncCoverageGate } = require('../../lib/workflows/authentic-review');

const HEAD1 = '1111111111111111111111111111111111111111';
const HEAD2 = '2222222222222222222222222222222222222222';
const BASE = '0000000000000000000000000000000000000000';

test('AC-S2-1: U includes sensitive docs & comments (never exempt) and staticPassedUnits NEVER credits V', () => {
  const diff = [
    'diff --git a/package-lock.json b/package-lock.json', '+{}',
    'diff --git a/README.md b/README.md', '+# doc',
    'diff --git a/AGENTS.md b/AGENTS.md', '+# rule',
    'diff --git a/skills/code-review/SKILL.md b/skills/code-review/SKILL.md', '+# skill',
    'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml', '+# ci',
    'diff --git a/lib/foo.js b/lib/foo.js', '+// comment only',
  ].join('\n');
  const u = coverage.extractUniverseUnits(diff);
  assert.deepEqual(u, ['.github/workflows/ci.yml', 'AGENTS.md', 'README.md', 'lib/foo.js', 'skills/code-review/SKILL.md']);

  const state = coverage.computeCoverageState({
    pr: 201,
    headOid: HEAD1,
    baseOid: BASE,
    universeUnits: u,
    staticPassedUnits: u, // static lint/test pass MUST NOT credit V!
    coveredThisRound: [],
  });
  assert.deepEqual(state.verified_reuse_units, []);
  assert.deepEqual(state.required_units, u);
  assert.equal(state.approval_gap, 5);
  const gate = coverage.enforceCoverageGate({ verdict: 'APPROVE', coverageState: state });
  assert.equal(gate.allowed, false);
  assert.equal(gate.code, 'approval_gap_nonzero');
});

test('AC-S2-2 & AC-S2-3: dual-P1 early exit REQUEST_CHANGES persists uncovered B; Round 2 fixing only A blocks APPROVE in BOTH --submit and sync authentic-review', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's2-cov-'));
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js', '+const a = 1;',
    'diff --git a/lib/b.js b/lib/b.js', '+const b = 2;',
  ].join('\n');
  const validBody = (head, verdict) => [
    'Reviewer: model_agent · model=m · provider=p · source=self_reported',
    `Reviewed head: ${head}`,
    `## 动机\n${'动机说明'.repeat(15)}`,
    `## 改动思路\n${'思路说明'.repeat(25)}`,
    `## 具体改动\n### 关键代码讲解\n${'改动细节'.repeat(55)}`,
    `## 对主干的风险\n${'风险评估'.repeat(35)}`,
    `## 我的整体评价\n${'整体评价'.repeat(20)}`,
    `English verdict: ${verdict}`,
  ].join('\n\n');

  try {
    // Round 1: early exit REQUEST_CHANGES after finding P1 in a.js, leaving b.js uncovered
    const prep1 = await prepareReview({
      repoRoot: dir, pr: 202, repo: 'owner/repo', headOid: HEAD1, goalId: 'g2',
      deps: {
        runPreReview: async () => ({ ok: true }),
        fetchPacket: async () => ({ pull_requests: [{ number: 202, head_oid: HEAD1, review_action_kind: 'review_pull_request_exact_head', evidence_commands: [] }] }),
        fetchDiff: async () => ({ diff, diff_source: 'local_git' }),
      },
    });
    assert.ok(fs.existsSync(prep1.files['coverage-plan.json']));
    const draft1Path = path.join(prep1.workDir, 'draft1.json');
    fs.writeFileSync(draft1Path, JSON.stringify({
      schema_version: 'pull_request_review_result_v1', review_policy_revision: 28,
      target_repository: 'owner/repo', target_exact_head: `202@${HEAD1}`,
      verdict: 'REQUEST_CHANGES',
      findings: [{ file: 'lib/a.js', line: 1, severity: 'P1', summary: 'bug A' }],
      covered_units: ['lib/a.js'],
      residual_risk: 'medium',
      reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'm', declared_provider: 'p' },
      review_body: validBody(HEAD1, 'REQUEST_CHANGES'),
      evidence: {},
    }));
    let r1PublishedBody = '';
    const sub1 = await submitReview({
      repoRoot: dir, pr: 202, repo: 'owner/repo', headOid: HEAD1, draftPath: draft1Path, workDir: prep1.workDir,
      deps: {
        runCheckResult: async () => ({ status: 0, parsed: { ok: true } }),
        readRemoteHead: async () => HEAD1,
        publish: async (body) => { r1PublishedBody = body; return { ok: true, commentId: 11 }; },
        readback: async () => r1PublishedBody,
      },
    });
    assert.equal(sub1.ok, true);
    const parsedR1Cov = coverage.parseCoverageMarker(r1PublishedBody);
    assert.ok(parsedR1Cov);
    assert.deepEqual(parsedR1Cov.covered_units, ['lib/a.js']);
    assert.deepEqual(parsedR1Cov.uncovered_units, ['lib/b.js']);

    // Round 2 (Host Delegation --submit): author fixes only a.js; reviewer covers only a.js -> b.js still uncovered -> APPROVE MUST BE REJECTED
    const prep2 = await prepareReview({
      repoRoot: dir, pr: 202, repo: 'owner/repo', headOid: HEAD2, goalId: 'g2',
      deps: {
        runPreReview: async () => ({ ok: true }),
        fetchPacket: async () => ({ pull_requests: [{ number: 202, head_oid: HEAD2, review_action_kind: 'review_pull_request_exact_head', evidence_commands: [] }] }),
        fetchDiff: async () => ({ diff, diff_source: 'local_git' }),
        priorCoverage: async () => parsedR1Cov,
      },
    });
    const draft2Path = path.join(prep2.workDir, 'draft2.json');
    fs.writeFileSync(draft2Path, JSON.stringify({
      schema_version: 'pull_request_review_result_v1', review_policy_revision: 28,
      target_repository: 'owner/repo', target_exact_head: `202@${HEAD2}`,
      verdict: 'APPROVE', findings: [], covered_units: ['lib/a.js'],
      residual_risk: 'low',
      reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'm', declared_provider: 'p' },
      review_body: validBody(HEAD2, 'APPROVE'),
      evidence: {},
    }));
    const sub2 = await submitReview({
      repoRoot: dir, pr: 202, repo: 'owner/repo', headOid: HEAD2, draftPath: draft2Path, workDir: prep2.workDir,
      deps: {
        runCheckResult: async () => ({ status: 0, parsed: { ok: true } }),
        readRemoteHead: async () => HEAD2,
        publish: async () => { throw new Error('must not publish APPROVE when approval_gap > 0'); },
      },
    });
    assert.equal(sub2.ok, false);
    assert.equal(sub2.stage, 'coverage_gate');

    // Round 2 (Synchronous authentic-review.js): switching from host early-exit to sync review STILL blocks APPROVE when b.js is uncovered!
    const syncRes = enforceSyncCoverageGate({
      pr: 202, headOid: HEAD2, diff, priorCommentBodies: [r1PublishedBody],
      verdict: 'APPROVE', coveredUnits: ['lib/a.js'],
    });
    assert.equal(syncRes.gate.allowed, false);
    assert.equal(syncRes.gate.effective_verdict, 'REQUEST_CHANGES');
    assert.deepEqual(syncRes.gate.uncovered_units, ['lib/b.js']);

    // Once b.js IS also covered, APPROVE is allowed
    const syncFull = enforceSyncCoverageGate({
      pr: 202, headOid: HEAD2, diff, priorCommentBodies: [r1PublishedBody],
      verdict: 'APPROVE', coveredUnits: ['lib/a.js', 'lib/b.js'],
    });
    assert.equal(syncFull.gate.allowed, true);
    assert.equal(syncFull.coverageState.approval_gap, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-S2-4: body-format.js no longer contains brittle Chinese-heading regex hard-insertions', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../lib/review/body-format.js'), 'utf8');
  assert.doesNotMatch(src, /\(\^\|\\n\)\(#\+\\s\*动机/);
});
