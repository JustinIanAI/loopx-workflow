'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  resolvePrDiff,
  readBaseTrustedReviewProfile,
  createRequestCache,
} = require('../../lib/review/prepare-helpers');
const { prepareReview, submitReview } = require('../../lib/review/host-delegation');
const { applyGitignoreBlock, gitignoreCoversLoopx } = require('../../lib/paths');

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}

function initGitRepo(dir) {
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
}

test('AC-S1-1: prepareReview writes timings.json (loopx_review_timings_v1) and request cache deduplicates reads while submitReview re-reads remote HEAD uncached', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's1-timings-'));
  const headA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const headB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const packet = {
    pull_requests: [{ number: 101, head_oid: headA, review_action_kind: 'review_pull_request_exact_head', evidence_commands: [] }],
  };
  try {
    const cache = createRequestCache();
    let snapCalls = 0;
    const loadSnap = () => cache.getOrSet('snap:101', () => { snapCalls += 1; return { headRefOid: headA }; });
    loadSnap();
    loadSnap();
    assert.equal(snapCalls, 1, 'read-only snapshot queries within same validity window must deduplicate');

    const prep = await prepareReview({
      repoRoot: dir,
      pr: 101,
      repo: 'owner/repo',
      headOid: headA,
      goalId: 'g1',
      snapshotMs: 12,
      deps: {
        runPreReview: async () => ({ ok: true }),
        fetchPacket: async () => packet,
        fetchDiff: async () => ({ diff: 'diff --git a/a.js b/a.js\n+const x = 1;\n', diff_source: 'local_git' }),
      },
    });
    assert.equal(prep.status, 'prepared');
    assert.equal(prep.diff_source, 'local_git');
    assert.ok(fs.existsSync(prep.files['timings.json']));
    const timings = JSON.parse(fs.readFileSync(prep.files['timings.json'], 'utf8'));
    assert.equal(timings.schema_version, 'loopx_review_timings_v1');
    assert.equal(timings.mode, 'prepare');
    assert.equal(timings.diff_source, 'local_git');
    assert.equal(timings.stages_ms.snapshot_ms, 12);
    assert.equal(typeof timings.stages_ms.pre_review_ms, 'number');
    assert.equal(typeof timings.stages_ms.packet_ms, 'number');
    assert.equal(typeof timings.stages_ms.diff_ms, 'number');
    assert.equal(typeof timings.stages_ms.total_ms, 'number');

    // Negative test: remote HEAD advances from headA to headB before publish -> submitReview MUST bypass cache and reject head_drift
    const draftPath = path.join(prep.workDir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify({
      schema_version: 'pull_request_review_result_v1',
      review_policy_revision: 28,
      target_repository: 'owner/repo',
      target_exact_head: `101@${headA}`,
      verdict: 'APPROVE',
      findings: [],
      residual_risk: 'low',
      reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'm', declared_provider: 'p' },
      review_body: `Reviewer: model_agent · model=m · provider=p · source=self_reported\n\nReviewed head: ${headA}\n\n## 动机\n${'动机说明'.repeat(15)}\n## 改动思路\n${'思路说明'.repeat(25)}\n## 具体改动\n### 关键代码讲解\n${'改动细节'.repeat(55)}\n## 对主干的风险\n${'风险评估'.repeat(35)}\n## 我的整体评价\n${'整体评价'.repeat(20)}\n\nEnglish verdict: APPROVE`,
      evidence: {},
    }));
    let remoteHeadCalls = 0;
    const sub = await submitReview({
      repoRoot: dir,
      pr: 101,
      repo: 'owner/repo',
      headOid: headA,
      draftPath,
      workDir: prep.workDir,
      deps: {
        runCheckResult: async () => ({ status: 0, parsed: { ok: true } }),
        readRemoteHead: async () => { remoteHeadCalls += 1; return headB; },
        publish: async () => { throw new Error('must not publish on head drift'); },
      },
    });
    assert.equal(sub.ok, false);
    assert.equal(sub.stage, 'head_drift', JSON.stringify(sub));
    assert.equal(remoteHeadCalls, 1);

    // Dry-run and real submit must preserve prepare_stages_ms without overwriting prior prepare timings
    const drySub = await submitReview({
      repoRoot: dir, pr: 101, repo: 'owner/repo', headOid: headA, draftPath, workDir: prep.workDir, dryRun: true,
      deps: { runCheckResult: async () => ({ status: 0, parsed: { ok: true } }), readRemoteHead: async () => headA },
    });
    assert.equal(drySub.ok, true);
    const timingsPath = prep.files['timings.json'];
    const afterDry = JSON.parse(fs.readFileSync(timingsPath, 'utf8'));
    assert.equal(afterDry.mode, 'prepare');
    assert.equal(typeof afterDry.prepare_stages_ms.pre_review_ms, 'number');
    assert.equal(typeof afterDry.dry_run_stages_ms.check_result_ms, 'number');

    let pubBody = '';
    const realSub = await submitReview({
      repoRoot: dir, pr: 101, repo: 'owner/repo', headOid: headA, draftPath, workDir: prep.workDir,
      deps: {
        runCheckResult: async () => ({ status: 0, parsed: { ok: true } }),
        readRemoteHead: async () => headA,
        publish: async (b) => { pubBody = b; return { ok: true, commentId: 42, mode: 'created' }; },
        readback: async () => pubBody,
      },
    });
    assert.equal(realSub.ok, true);
    const afterSub = JSON.parse(fs.readFileSync(timingsPath, 'utf8'));
    assert.equal(afterSub.mode, 'submit');
    assert.equal(typeof afterSub.prepare_stages_ms.pre_review_ms, 'number');
    assert.equal(typeof afterSub.submit_stages_ms.publish_ms, 'number');
    assert.equal(typeof afterSub.submit_stages_ms.readback_ms, 'number');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-S1-2: resolvePrDiff uses local_git on non-shallow repo and falls back to gh_pr_diff on shallow clone or missing objects', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's1-diff-'));
  const originDir = path.join(tmp, 'origin');
  const fullDir = path.join(tmp, 'full');
  const shallowDir = path.join(tmp, 'shallow');
  fs.mkdirSync(originDir);
  try {
    initGitRepo(originDir);
    fs.writeFileSync(path.join(originDir, 'f.txt'), 'v1\n');
    git(originDir, ['add', '.']); git(originDir, ['commit', '-m', 'c1']);
    const baseOid = git(originDir, ['rev-parse', 'HEAD']);
    git(originDir, ['checkout', '-b', 'pr-branch']);
    fs.writeFileSync(path.join(originDir, 'f.txt'), 'v2\n');
    git(originDir, ['add', '.']); git(originDir, ['commit', '-m', 'c2']);
    const headOid = git(originDir, ['rev-parse', 'HEAD']);
    git(originDir, ['checkout', 'main']);

    // Full non-shallow clone -> local_git
    execFileSync('git', ['clone', '--no-local', originDir, fullDir], { stdio: 'ignore' });
    git(fullDir, ['fetch', 'origin', 'pr-branch']);
    let remoteCalls = 0;
    const localRes = resolvePrDiff({
      repoRoot: fullDir,
      baseOid,
      headOid,
      fetchRemoteDiff: () => { remoteCalls += 1; return 'REMOTE'; },
    });
    assert.equal(localRes.diff_source, 'local_git');
    assert.equal(remoteCalls, 0);
    assert.match(localRes.diff, /diff --git a\/f\.txt b\/f\.txt/);

    // Shallow clone (even with both commits present) -> MUST fail-closed fallback to gh_pr_diff
    execFileSync('git', ['clone', '--no-local', '--depth=2', originDir, shallowDir], { stdio: 'ignore' });
    git(shallowDir, ['fetch', '--depth=2', 'origin', 'pr-branch']);
    const shallowRes = resolvePrDiff({
      repoRoot: shallowDir,
      baseOid,
      headOid,
      fetchRemoteDiff: () => { remoteCalls += 1; return 'REMOTE_SHALLOW'; },
    });
    assert.equal(shallowRes.diff_source, 'gh_pr_diff');
    assert.equal(shallowRes.fallback_reason, 'shallow_or_unknown_repository');
    assert.equal(shallowRes.diff, 'REMOTE_SHALLOW');
    assert.equal(remoteCalls, 1);

    // Missing commit OID -> fallback to gh_pr_diff
    const missRes = resolvePrDiff({
      repoRoot: fullDir,
      baseOid,
      headOid: 'cccccccccccccccccccccccccccccccccccccccc',
      fetchRemoteDiff: () => 'REMOTE_MISS',
    });
    assert.equal(missRes.diff_source, 'gh_pr_diff');
    assert.equal(missRes.fallback_reason, 'missing_head_commit');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC-S1-3: base-trusted profile ignores PR Head tampering; .gitignore upgrade preserves non-LoopX rules and allows staging/committing profile via pre-commit hook', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's1-profile-'));
  const repoDir = path.join(tmp, 'repo');
  fs.mkdirSync(repoDir);
  try {
    initGitRepo(repoDir);
    const tpl = fs.readFileSync(path.join(__dirname, '../../templates/gitignore.template'), 'utf8');
    const gi = path.join(repoDir, '.gitignore');

    // Case 1: Legacy repo with .loopx/ BEFORE and AFTER managed block, plus user non-LoopX exception after managed block
    fs.writeFileSync(gi, '.loopx/\n# >>> loopx-workflow >>>\n/.loopx/\n*.tmp\n# <<< loopx-workflow <<<\n!keep.tmp\n.loopx/\n');
    const applied = applyGitignoreBlock(gi, tpl);
    assert.equal(applied.changed, true);
    assert.equal(gitignoreCoversLoopx(gi), true);

    // Non-LoopX user exception `!keep.tmp` after managed block must still be preserved (not overridden by relocating *.tmp)
    fs.writeFileSync(path.join(repoDir, 'keep.tmp'), 'user-file\n');
    const keepIgnored = execFileSync('git', ['-C', repoDir, 'check-ignore', 'keep.tmp'], { stdio: 'pipe' }).toString().trim();
    assert.fail(`keep.tmp should not be ignored, got: ${keepIgnored}`);
  } catch (err) {
    // git check-ignore exits 1 when path is NOT ignored — that is the expected PASS path!
    assert.equal(err.status, 1, `expected keep.tmp to remain un-ignored (exit 1), got: ${err.message}`);
  }

  try {
    // Verify .loopx/pr-review-profile.json CAN be staged & committed on feature branch while .loopx/state/foo.json stays ignored
    fs.mkdirSync(path.join(repoDir, '.loopx', 'state'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.loopx', 'pr-review-profile.json'), JSON.stringify({ risk_lane: 'fast_lane' }) + '\n');
    fs.writeFileSync(path.join(repoDir, '.loopx', 'state', 'foo.json'), '{"runtime":true}\n');
    assert.throws(() => execFileSync('git', ['-C', repoDir, 'check-ignore', '.loopx/pr-review-profile.json'], { stdio: 'ignore' }), 'profile must not be ignored');
    const rtIgnored = execFileSync('git', ['-C', repoDir, 'check-ignore', '.loopx/state/foo.json'], { encoding: 'utf8' }).trim();
    assert.equal(rtIgnored, '.loopx/state/foo.json');

    git(repoDir, ['add', '.gitignore', '.loopx/pr-review-profile.json']);
    // Run real pre-commit hook on a feature branch -> must PASS for .loopx/pr-review-profile.json
    const hook = path.join(__dirname, '../../scripts/git-hooks/pre-commit');
    execFileSync('bash', [hook], { cwd: repoDir, env: { ...process.env, TEST_GIT_BRANCH: 'feature/test-profile' }, stdio: 'pipe' });
    git(repoDir, ['commit', '-m', 'base with trusted profile']);
    const baseSha = git(repoDir, ['rev-parse', 'HEAD']);
    git(repoDir, ['update-ref', 'refs/remotes/origin/main', baseSha]);

    // PR Head tampers with .loopx/pr-review-profile.json -> readBaseTrustedReviewProfile MUST still return base value
    git(repoDir, ['checkout', '-b', 'feature/tamper']);
    fs.writeFileSync(path.join(repoDir, '.loopx', 'pr-review-profile.json'), JSON.stringify({ risk_lane: 'tampered' }) + '\n');
    git(repoDir, ['add', '.loopx/pr-review-profile.json']);
    git(repoDir, ['commit', '-m', 'tamper profile on PR head']);

    const prof = readBaseTrustedReviewProfile(repoDir, 'main');
    assert.equal(prof.ok, true);
    assert.equal(prof.found, true);
    assert.equal(prof.base_ref, 'refs/remotes/origin/main');
    assert.deepEqual(prof.profile, { risk_lane: 'fast_lane' });

    // Staging any other .loopx/* file must STILL be blocked by pre-commit hook
    git(repoDir, ['add', '-f', '.loopx/state/foo.json']);
    assert.throws(() => execFileSync('bash', [hook], { cwd: repoDir, env: { ...process.env, TEST_GIT_BRANCH: 'feature/tamper' }, stdio: 'pipe' }), 'other .loopx/* runtime files must still be blocked by pre-commit');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
