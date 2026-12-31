'use strict';
/**
 * Regression tests for branch GraphQL PR snapshot, single-call fallbackPrView,
 * and Gate1 preflight snapshot reuse (eliminating the 9-subprocess gh waterfall).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createGhClient, PR_VIEW_FIELDS } = require('../../lib/adapters/gh');
const auth = require('../../lib/workflows/auth-gate');
const h = require('./helpers/m0-sandbox');

const HEAD_SHA = 'a'.repeat(40);
const CONTRACT_SHA = 'c'.repeat(64);
const PR_URL = 'https://github.com/owner/repo/pull/42';

function branchGraphqlPayload({
  number = 42,
  headRefName = 'feature/demo',
  headRefOid = HEAD_SHA,
  isDraft = true,
  viewer = 'executor1',
  comments = [],
  commentsNext = false,
  reviews = [],
  reviewsNext = false,
  files = [{ path: 'specs/features/demo/04-contract.md' }],
  filesNext = false,
} = {}) {
  return JSON.stringify({
    data: {
      viewer: { login: viewer },
      repository: {
        pullRequests: {
          nodes: [{
            number,
            url: PR_URL,
            state: 'OPEN',
            isDraft,
            headRefName,
            headRefOid,
            baseRefName: 'main',
            mergedAt: null,
            reviewDecision: '',
            body: 'pr body',
            author: { login: 'author1' },
            reviews: { nodes: reviews, pageInfo: reviewsNext ? { hasNextPage: true, endCursor: 'rev-1' } : { hasNextPage: false, endCursor: null } },
            comments: { nodes: comments, pageInfo: commentsNext ? { hasNextPage: true, endCursor: 'com-1' } : { hasNextPage: false, endCursor: null } },
            files: { nodes: files, pageInfo: filesNext ? { hasNextPage: true, endCursor: 'file-1' } : { hasNextPage: false, endCursor: null } },
          }],
        },
      },
    },
  });
}

test('getPrSnapshot(branch) uses 1 GraphQL call with cached repo, caches branch+number+viewer', () => {
  const calls = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: 'owner/repo',
    execGh: (args) => {
      calls.push(args);
      if (args[0] === 'api' && args[1] === 'graphql') {
        assert.ok(args.includes('headRefName=feature/demo'), 'must pass headRefName variable');
        return {
          status: 0,
          stdout: branchGraphqlPayload({
            viewer: 'viewer1',
            comments: [{ id: '1', body: 'hi', author: { login: 'owner1' }, createdAt: '2026-01-01T00:00:00Z' }],
            reviews: [{ state: 'COMMENTED', body: 'ok', author: { login: 'rev1' }, commit: { oid: HEAD_SHA }, submittedAt: '2026-01-01T00:00:00Z' }],
          }),
        };
      }
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    },
  });

  const snap = gh.getPrSnapshot('feature/demo');
  assert.equal(snap.ok, true);
  assert.equal(snap.source, 'graphql');
  assert.equal(snap.viewer, 'viewer1');
  assert.equal(snap.pr.number, 42);
  assert.equal(snap.pr.url, PR_URL);
  assert.equal(snap.pr.state, 'OPEN');
  assert.equal(snap.pr.isDraft, true);
  assert.equal(snap.pr.headRefOid, HEAD_SHA);
  assert.equal(snap.pr.comments.length, 1);
  assert.equal(snap.pr.reviews.length, 1);
  assert.equal(snap.pr.files.length, 1);
  assert.equal(calls.length, 1, 'warm repo branch snapshot must execute exactly 1 gh subprocess');

  // Cached under both branch name and numeric PR number, plus __viewer__
  const byBranch = gh.getPrSnapshot('feature/demo');
  const byNumber = gh.getPrSnapshot(42);
  const viewer = gh.getViewer();
  assert.equal(byBranch.pr.number, 42);
  assert.equal(byNumber.pr.number, 42);
  assert.deepEqual(viewer, { ok: true, login: 'viewer1' });
  assert.equal(calls.length, 1, 'cached branch, number, and viewer lookups must not spawn gh');
});

test('branch GraphQL snapshot paginates comments/reviews/files using resolved numeric PR number', () => {
  const calls = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: 'owner/repo',
    execGh: (args) => {
      calls.push(args);
      const query = String(args.find((a) => String(a).startsWith('query=')) || '');
      if (query.includes('pullRequests(headRefName')) {
        return {
          status: 0,
          stdout: branchGraphqlPayload({
            comments: [{ id: '1', body: 'c0', author: { login: 'u1' } }],
            commentsNext: true,
            files: [{ path: 'a.js' }],
            filesNext: true,
          }),
        };
      }
      assert.ok(args.includes('number=42'), 'pagination query must use resolved numeric PR number');
      if (query.includes('comments(first')) {
        return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { comments: { nodes: [{ id: '2', body: 'c1', author: { login: 'u2' } }], pageInfo: { hasNextPage: false, endCursor: null } } } } } }) };
      }
      if (query.includes('files(first')) {
        return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { files: { nodes: [{ path: 'b.js' }], pageInfo: { hasNextPage: false, endCursor: null } } } } } }) };
      }
      throw new Error(`unexpected query: ${query}`);
    },
  });

  const snap = gh.getPrSnapshot('feature/demo');
  assert.equal(snap.ok, true);
  assert.equal(snap.source, 'graphql');
  assert.deepEqual(snap.pr.comments.map((c) => c.body), ['c0', 'c1']);
  assert.deepEqual(snap.pr.files.map((f) => f.path), ['a.js', 'b.js']);
  assert.equal(calls.length, 3, '1 branch query + 1 comments page + 1 files page');
});

test('fallbackPrView executes 1 gh pr view on standard JSON, no duplicate isDraft, no branch REST files', () => {
  const calls = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: 'owner/repo',
    execGh: (args) => {
      calls.push(args);
      if (args[0] === 'api' && args[1] === 'graphql') return { status: 0, stdout: '' };
      if (args[0] === 'pr' && args[1] === 'view') {
        assert.equal(args[3], '--json');
        assert.equal(args[4], PR_VIEW_FIELDS);
        return {
          status: 0,
          stdout: JSON.stringify({
            number: 42,
            url: PR_URL,
            state: 'OPEN',
            isDraft: true,
            headRefName: 'feature/demo',
            headRefOid: HEAD_SHA,
            baseRefName: 'main',
            mergedAt: null,
            reviewDecision: '',
            body: 'body',
            author: { login: 'author1' },
            reviews: [],
            comments: [],
            files: [],
          }),
        };
      }
      throw new Error(`unexpected gh call in fallbackPrView: ${args.join(' ')}`);
    },
  });

  const snap = gh.getPrSnapshot('feature/demo');
  assert.equal(snap.ok, true);
  assert.equal(snap.source, 'rest-fallback');
  assert.equal(snap.pr.number, 42);
  assert.equal(snap.pr.isDraft, true);
  const prViewCalls = calls.filter((a) => a[0] === 'pr' && a[1] === 'view');
  assert.equal(prViewCalls.length, 1, 'fallbackPrView must execute exactly 1 gh pr view on standard JSON');
  assert.equal(calls.some((a) => a[0] === 'api' && String(a[1]).includes('/pulls/feature/')), false, 'must never call REST pulls/<branch>/files');
});

test('fallbackPrView never calls REST pulls/<branch>/files when branch ref has no numeric PR number', () => {
  const calls = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: 'owner/repo',
    execGh: (args) => {
      calls.push(args);
      if (args[0] === 'api' && args[1] === 'graphql') return { status: 0, stdout: '' };
      if (args[0] === 'pr' && args[1] === 'view' && args.join(' ').includes('state,mergedAt')) {
        return { status: 0, stdout: `OPEN%%APPROVED%${HEAD_SHA}%feature/legacy%main` };
      }
      return { status: 0, stdout: '' };
    },
  });
  const snap = gh.getPrSnapshot('feature/legacy');
  assert.equal(snap.ok, true);
  assert.equal(calls.some((a) => a[0] === 'api' && String(a[1]).includes('/pulls/')), false, 'must never call REST pulls/<branch>/files');
  assert.equal(calls.filter((a) => a.join(' ').includes('--json isDraft')).length, 0, 'must never issue duplicate standalone isDraft probe');
});

test('Gate1 comment lookups reuse matching preflight snapshot and fail closed / fall back when invalid', () => {
  const feature = 'demo';
  const marker = `<!-- loopx-flow:gate1-authorization:${feature}@${CONTRACT_SHA} -->`;
  const singleBody = `${marker}\ngate=1;mode=single_owner;contract_sha=${CONTRACT_SHA};spec_commit=${HEAD_SHA};approver=owner1`;
  const indepBody = `${marker}\ngate=1;mode=independent;contract_sha=${CONTRACT_SHA};spec_commit=${HEAD_SHA};approver=reviewer2`;

  let findPrCalls = 0;
  let issueCommentCalls = 0;
  const ctx = {
    branch: () => 'feature/demo',
    projectRoot: os.tmpdir(),
    env: {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'owner/repo' }),
      findPrNumberByHead: () => { findPrCalls += 1; return ''; },
      getIssueComments: () => { issueCommentCalls += 1; return { ok: true, comments: [{ body: singleBody, author: { login: 'owner1' } }] }; },
    },
  };

  // 1. Matching GraphQL snapshot in single_owner mode -> 0 fallback calls
  const goodSingleSnap = {
    ok: true,
    source: 'graphql',
    pr: { number: 42, state: 'OPEN', isDraft: false, headRefName: 'feature/demo', comments: [{ body: singleBody, author: { login: 'owner1' } }] },
  };
  assert.equal(auth.findGate1SingleOwnerComment(ctx, feature, CONTRACT_SHA, HEAD_SHA, 'owner1', goodSingleSnap), 'owner1');
  assert.equal(findPrCalls, 0);
  assert.equal(issueCommentCalls, 0);

  // 2. Matching GraphQL draft snapshot in independent mode -> 0 fallback calls
  const goodIndepSnap = {
    ok: true,
    source: 'graphql',
    pr: { number: 42, state: 'OPEN', isDraft: true, headRefName: 'feature/demo', comments: [{ body: indepBody, author: { login: 'reviewer2' } }] },
  };
  assert.equal(auth.findGate1IndependentComment(ctx, feature, CONTRACT_SHA, 'executor1', HEAD_SHA, goodIndepSnap), 'reviewer2');
  assert.equal(findPrCalls, 0);
  assert.equal(issueCommentCalls, 0);

  // 3. Non-draft PR in independent mode -> does NOT reuse snapshot, falls back to findPrNumberByHead (fail-closed)
  const nonDraftSnap = { ...goodIndepSnap, pr: { ...goodIndepSnap.pr, isDraft: false } };
  assert.equal(auth.findGate1IndependentComment(ctx, feature, CONTRACT_SHA, 'executor1', HEAD_SHA, nonDraftSnap), '');
  assert.equal(findPrCalls, 1);

  // 4. Snapshot with comments missing author -> reuses PR number but falls back to getIssueComments
  findPrCalls = 0;
  issueCommentCalls = 0;
  const noAuthorSnap = {
    ok: true,
    source: 'rest-fallback',
    pr: { number: 42, state: 'OPEN', isDraft: true, headRefName: 'feature/demo', comments: [{ body: singleBody }] },
  };
  assert.equal(auth.findGate1SingleOwnerComment(ctx, feature, CONTRACT_SHA, HEAD_SHA, 'owner1', noAuthorSnap), 'owner1');
  assert.equal(findPrCalls, 0);
  assert.equal(issueCommentCalls, 1);

  // 5. GraphQL snapshot with 0 comments -> authoritative empty array, 0 fallback calls
  findPrCalls = 0;
  issueCommentCalls = 0;
  const emptyGraphqlSnap = {
    ok: true,
    source: 'graphql',
    pr: { number: 42, state: 'OPEN', isDraft: true, headRefName: 'feature/demo', comments: [] },
  };
  assert.ok(!auth.findGate1SingleOwnerComment(ctx, feature, CONTRACT_SHA, HEAD_SHA, 'owner1', emptyGraphqlSnap));
  assert.equal(findPrCalls, 0);
  assert.equal(issueCommentCalls, 0);
});

function writeApproveLoopxMock(dir) {
  h.mockLoopx(dir, `args="$*"
if [[ "$args" == *"configure-goal"* ]]; then exit 0; fi
if [[ "$args" == *"register-agent"* ]]; then exit 0; fi
if [[ "$args" == *"todo add"* ]]; then echo '{"todo_id":"todo_g1","schema_version":"loopx_coordination_todo_create_result_v0"}'; exit 0; fi
if [[ "$args" == *"todo complete"* ]]; then echo '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'; exit 0; fi
if [[ "$args" == *"sync-global"* ]]; then exit 0; fi
exit 0
`);
}

for (const mode of ['single_owner', 'independent']) {
  test(`non-interactive approve contract (${mode}) uses <= 2 gh subprocesses on cold repo cache`, () => {
    const feature = `demo-${mode.replace('_', '-')}`;
    const dir = h.makeSandbox(`gate1-gql-${mode}-`);
    try {
      if (mode === 'single_owner') {
        h.writeConfig(dir, 'single_owner', { accepted_by: 'owner1', accepted_at: '2026-01-01T00:00:00Z' });
      } else {
        h.writeConfig(dir, 'independent');
      }
      const capsule = h.writeCapsule(dir, feature);
      execFileSync('git', ['checkout', '-q', '-b', `feature/${feature}`], { cwd: dir, stdio: 'ignore' });
      const published = h.publishSpecPackage(dir, feature);
      const lockedSha = h.lockedShaFile(capsule.contractPath);
      const approver = mode === 'single_owner' ? 'owner1' : 'reviewer2';
      const commentBody = [
        `<!-- loopx-flow:gate1-authorization:${feature}@${lockedSha} -->`,
        `gate=1;mode=${mode};contract_sha=${lockedSha};spec_commit=${published.head};approver=${approver}`,
      ].join('\n');
      const payloadFile = path.join(dir, 'graphql-response.json');
      fs.writeFileSync(payloadFile, branchGraphqlPayload({
        number: 42,
        headRefName: `feature/${feature}`,
        headRefOid: published.head,
        isDraft: true,
        viewer: 'executor1',
        comments: [{ id: '101', body: commentBody, author: { login: approver }, createdAt: '2026-01-01T00:00:00Z' }],
      }));
      const ghLog = path.join(dir, 'gh-calls.log');
      h.mockGh(dir, `echo "$1 $2" >> "${ghLog}"
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi
if [[ "$1" == "api" && "$2" == "graphql" ]]; then cat "${payloadFile}"; exit 0; fi
echo "UNEXPECTED GH CALL: $*" >&2
exit 1
`);
      writeApproveLoopxMock(dir);

      const res = h.run(dir, ['approve', 'contract', feature]);
      assert.equal(res.status, 0, res.stdout + res.stderr);
      const ghCalls = fs.readFileSync(ghLog, 'utf8').trim().split('\n').filter(Boolean);
      assert.ok(ghCalls.length <= 2, `expected <= 2 gh subprocesses on cold repo cache, got ${ghCalls.length}: ${ghCalls.join(', ')}`);
      assert.deepEqual(ghCalls, ['repo view', 'api graphql']);
    } finally {
      h.cleanup(dir);
    }
  });
}

test('fallbackPrView preserves legacy number,url,state + separate body/files mocks without short-circuiting', () => {
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: 'owner/repo',
    execGh: (args) => {
      if (args[0] === 'api' && args[1] === 'graphql') return { status: 1, stderr: 'disabled' };
      const joined = args.join(' ');
      if (args[0] === 'pr' && args[1] === 'view') {
        if (joined.includes('number,url,state')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              number: 115,
              url: PR_URL,
              state: 'OPEN',
              mergedAt: null,
              headRefOid: HEAD_SHA,
              headRefName: 'fix/issue-49',
              baseRefName: 'main',
              files: [],
              body: '',
            }),
          };
        }
        if (joined.includes('--json body')) return { status: 0, stdout: '<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n' };
        if (joined.includes('--json files')) return { status: 0, stdout: 'lib/workflows/pr.js\n' };
        return { status: 0, stdout: '' };
      }
      if (args[0] === 'api' && String(args[1]).includes('/files')) return { status: 0, stdout: '[]' };
      return { status: 0, stdout: '' };
    },
  });

  const snap = gh.getPrSnapshot(115);
  assert.equal(snap.ok, true);
  assert.equal(snap.source, 'rest-fallback');
  assert.match(snap.pr.body, /issue-49-goal/);
  assert.deepEqual(snap.pr.files, [{ path: 'lib/workflows/pr.js' }]);
});

