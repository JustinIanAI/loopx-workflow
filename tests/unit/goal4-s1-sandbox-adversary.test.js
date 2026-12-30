'use strict';
/**
 * Goal 4 Story-S1: Sandbox V2 (runDir/repo + FETCH_HEAD hard check + artifact-index),
 * independent read-only adversary lens, and Section 5 approval_blockers mechanical projection.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  ARTIFACT_INDEX_SCHEMA,
  materializeHeadRepo,
  buildArtifactIndex,
} = require('../../lib/review/sandbox-v2');
const {
  ADVERSARY_SCHEMA,
  buildAdversaryPrompt,
  parseAdversaryFindings,
  mergeAdversaryFindings,
} = require('../../lib/review/adversary');
const {
  renderApprovalBlockersChecklist,
  capVerdictInBody,
} = require('../../lib/review/body-format');

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

test('AC-S1-1: materializeHeadRepo materializes exact headRefOid with zero fetch on local hit, cleans up cleanly, and rejects FETCH_HEAD mismatch', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goal4-sandbox-'));
  try {
    const repo = path.join(tmp, 'repo');
    const runDir = path.join(tmp, 'run');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'test@example.invalid']);
    git(repo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-qm', 'c1']);
    const head1 = git(repo, ['rev-parse', 'HEAD']);

    // Invalid SHA rejected fail-closed
    const badSha = materializeHeadRepo({ repoRoot: repo, runDir, headOid: 'not-a-sha' });
    assert.strictEqual(badSha.ok, false);
    assert.strictEqual(badSha.code, 'SANDBOX_INVALID_HEAD_OID');

    // Local hit -> zero fetch, exact HEAD materialized, cleanup leaves no residue
    const okRes = materializeHeadRepo({ repoRoot: repo, runDir, headOid: head1 });
    assert.strictEqual(okRes.ok, true);
    assert.strictEqual(okRes.fetched, false);
    assert.strictEqual(okRes.readOnly, true);
    assert.strictEqual(git(okRes.repoDir, ['rev-parse', 'HEAD']), head1);
    assert.strictEqual(fs.readFileSync(path.join(okRes.repoDir, 'a.txt'), 'utf8'), 'v1\n');
    okRes.cleanup();
    assert.strictEqual(fs.existsSync(okRes.repoDir), false);

    // FETCH_HEAD mismatch -> fail-closed
    const fakeHead = 'b'.repeat(40);
    const mismatch = materializeHeadRepo({
      repoRoot: repo,
      runDir,
      headOid: fakeHead,
      gitExec: (_cwd, args) => {
        if (args[0] === 'cat-file') return { status: 1, stdout: '', stderr: 'missing' };
        if (args[0] === 'fetch') return { status: 0, stdout: '', stderr: '' };
        if (args[0] === 'rev-parse' && args[1] === 'FETCH_HEAD') return { status: 0, stdout: 'c'.repeat(40), stderr: '' };
        return { status: 1, stdout: '', stderr: '' };
      },
    });
    assert.strictEqual(mismatch.ok, false);
    assert.strictEqual(mismatch.code, 'FETCH_HEAD_MISMATCH');

    // Artifact index
    fs.writeFileSync(path.join(runDir, 'pr.diff'), 'diff --git a/a.txt b/a.txt\n+hello\n');
    const idx = buildArtifactIndex(runDir);
    assert.strictEqual(idx.schema_version, ARTIFACT_INDEX_SCHEMA);
    assert.ok(fs.existsSync(idx.indexPath));
    assert.ok(idx.artifacts.some((a) => a.path === 'pr.diff' && a.sha256.length === 64));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC-S1-2: independent read-only adversary lens forbids APPROVE and merges deduplicated P0-P2 counterexamples', () => {
  const env = buildAdversaryPrompt({
    pr: 271,
    headOid: 'a'.repeat(40),
    changedFiles: ['lib/a.js'],
    repoDir: 'runDir/repo',
  });
  assert.strictEqual(env.read_only, true);
  assert.strictEqual(env.can_approve, false);
  assert.match(env.prompt, /read_only/);

  // Reject APPROVE or non-read-only payload
  const badApprove = parseAdversaryFindings({
    schema_version: ADVERSARY_SCHEMA,
    read_only: true,
    can_approve: true,
    counterexamples: [],
  });
  assert.strictEqual(badApprove.ok, false);
  assert.ok(badApprove.errors.some((e) => e.includes('ADVERSARY_APPROVE_FORBIDDEN')));

  // Valid counterexample parses and merges cleanly with dedupe
  const parsed = parseAdversaryFindings({
    schema_version: ADVERSARY_SCHEMA,
    read_only: true,
    can_approve: false,
    counterexamples: [
      {
        id: 'ADV-1',
        severity: 'P1',
        file: 'lib/a.js',
        line: 42,
        claim_attacked: 'rejects empty input',
        counterexample_input: 'whitespace-only string',
        expected_vs_actual: 'expected throw, actual returned ok',
        evidence_ref: 'lib/a.js:42',
      },
    ],
  });
  assert.strictEqual(parsed.ok, true);
  const m1 = mergeAdversaryFindings([], parsed.counterexamples);
  assert.strictEqual(m1.length, 1);
  assert.strictEqual(m1[0].source, 'adversary');
  const m2 = mergeAdversaryFindings(m1, parsed.counterexamples);
  assert.strictEqual(m2.length, 1, 'duplicate adversary findings must be deduped');
});

test('AC-S1-3: capVerdictInBody mechanically projects approval_blockers into Section 5 before 我的整体评价', () => {
  const body = [
    '## 动机',
    'ctx',
    '## 我的整体评价',
    'overall',
    '',
    'English verdict: APPROVE',
  ].join('\n');

  const checklist = renderApprovalBlockersChecklist(['walkthroughs:missing', 'validation_matrix:unverified']);
  assert.match(checklist, /### 证据核验清单（LoopX 契约投影）/);
  assert.match(checklist, /walkthroughs:missing/);

  const capped = capVerdictInBody(body, {
    authorOwned: true,
    approvalBlockers: ['walkthroughs:missing', 'validation_matrix:unverified'],
  });
  assert.match(capped, /### 证据核验清单（LoopX 契约投影）/);
  assert.ok(
    capped.indexOf('### 证据核验清单（LoopX 契约投影）') < capped.indexOf('## 我的整体评价'),
    '核验清单必须投影在 ## 我的整体评价 之前',
  );
  assert.match(capped, /English verdict: REQUEST_CHANGES/);
});
