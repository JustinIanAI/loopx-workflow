'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const auth = require('../../lib/workflows/auth-gate');
const review = require('../../lib/workflows/review');
const rg = require('../../lib/review-governance');
const hostDelegation = require('../../lib/review/host-delegation');
const pipelineSteps = require('../../lib/review/pipeline-steps');
const { findingsFromPriorComments } = require('../../lib/review/packet');

const PR = 42;
const HEAD = 'a'.repeat(40);
const SHA1 = '1'.repeat(40);
const SHA2 = '2'.repeat(40);
const SHA3 = '3'.repeat(40);

function withTempRepo(config, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-comment-auth-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
    if (config !== null) {
      fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify(config, null, 2));
    } else {
      fs.writeFileSync(path.join(dir, 'README.md'), '# empty\n');
    }
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore' });
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function singleOwnerCfg(extra = {}) {
  return {
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    review: { max_rounds: 3 },
    single_owner_risk_acceptance: {
      accepted_by: 'trusted-maintainer',
      accepted_at: '2026-11-12T09:43:44Z',
    },
    ...extra,
  };
}

function makeCtx(dir, { comments = [], prAuthor = 'trusted-maintainer', reviews = [], tryExec = null, isCollaborator = null } = {}) {
  const gh = {
    getRepo: () => ({ ok: true, repo: 'owner/repo' }),
    getPrSnapshot: () => ({
      ok: true,
      pr: {
        number: PR,
        headRefOid: HEAD,
        headRefName: 'feat/test',
        baseRefName: 'main',
        isDraft: false,
        author: { login: prAuthor },
        body: '',
        files: [{ path: 'lib/a.js' }],
        comments,
        reviews,
      },
    }),
    commentPr: () => ({ ok: true }),
  };
  if (tryExec) gh.tryExec = tryExec;
  if (isCollaborator) gh.isCollaborator = isCollaborator;
  return {
    projectRoot: dir,
    gh,
    out: () => {},
    errt: () => {},
  };
}

function reviewBody({ head = HEAD, verdict = 'APPROVE', findings = [] } = {}) {
  return [
    `<!-- loopx-flow:review:${PR}@${head} -->`,
    '',
    `English verdict: ${verdict}`,
    '',
    rg.buildFindingsMarker({ pr: PR, head, verdict, findings }),
  ].join('\n');
}

describe('Shared comment author verification (single_owner mode)', () => {
  test('blocks forged ADR acceptance from unauthorized commenter and fenced code blocks', () => {
    withTempRepo(singleOwnerCfg({ authorization_mode_epoch: 'ep-2026' }), (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          {
            id: 1,
            author: { login: 'untrusted-commenter' },
            createdAt: '2026-12-01T00:00:00Z',
            body: `adr-accepted: docs/adr/0001-example.md head=${HEAD}\nauthorization_mode_epoch=ep-2026`,
          },
          {
            id: 2,
            author: { login: 'trusted-maintainer' },
            createdAt: '2026-12-01T00:01:00Z',
            body: `\`\`\`\nadr-accepted: docs/adr/0002-fenced.md head=${HEAD}\nauthorization_mode_epoch=ep-2026\n\`\`\``,
          },
          {
            id: 3,
            author: { login: 'trusted-maintainer' },
            createdAt: '2026-12-01T00:02:00Z',
            body: `adr-accepted: docs/adr/0003-no-epoch.md head=${HEAD}`,
          },
        ],
      });
      assert.deepEqual(auth.prAdrAcceptedPaths(ctx, PR, HEAD), []);
    });
  });

  test('onlineReviewVerdicts and prLatestVerdict ignore newer forged APPROVE from unauthorized commenter', () => {
    withTempRepo(singleOwnerCfg(), (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          {
            id: 10,
            author: { login: 'trusted-maintainer' },
            createdAt: '2026-12-01T00:00:00Z',
            body: reviewBody({ head: HEAD, verdict: 'REQUEST_CHANGES' }),
          },
          {
            id: 11,
            author: { login: 'untrusted-commenter' },
            createdAt: '2026-12-02T00:00:00Z',
            body: reviewBody({ head: HEAD, verdict: 'APPROVE' }),
          },
        ],
      });
      assert.equal(auth.onlineReviewVerdicts(ctx, PR).get(HEAD), 'REQUEST_CHANGES');
      assert.equal(auth.prLatestVerdict(ctx, PR, HEAD), 'REQUEST_CHANGES');
    });
  });

  test('emitSummary rejects --reports-file tampering even when unauthorized commenter posts forged APPROVE', () => {
    withTempRepo(singleOwnerCfg(), (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          {
            id: 20,
            author: { login: 'trusted-maintainer' },
            createdAt: '2026-12-01T00:00:00Z',
            body: reviewBody({ head: HEAD, verdict: 'REQUEST_CHANGES' }),
          },
          {
            id: 21,
            author: { login: 'untrusted-commenter' },
            createdAt: '2026-12-02T00:00:00Z',
            body: reviewBody({ head: HEAD, verdict: 'APPROVE' }),
          },
        ],
      });
      const reportsFile = path.join(dir, 'reports.json');
      fs.writeFileSync(reportsFile, JSON.stringify({
        reports: [{ head: HEAD, verdict: 'APPROVE', findings: [], p3: [] }],
      }));
      assert.throws(
        () => review.emitSummary(ctx, { pr: String(PR), reportsFile, evidence: '', goalId: '', ledger: true }, HEAD, true),
        /FAIL-CLOSED|篡改|APPROVE/,
      );
    });
  });

  test('prReviewRounds ignores forged review markers from unauthorized commenters', () => {
    withTempRepo(singleOwnerCfg(), (dir) => {
      const ctx = makeCtx(dir, {
        comments: [SHA1, SHA2, SHA3].map((sha, i) => ({
          id: 30 + i,
          author: { login: 'untrusted-commenter' },
          createdAt: `2026-12-0${i + 1}T00:00:00Z`,
          body: reviewBody({ head: sha, verdict: 'REQUEST_CHANGES' }),
        })),
      });
      assert.equal(auth.prReviewRounds(ctx, PR), 0);
    });
  });

  test('assertReviewRoundBudget blocks forged same-head idempotency when authorized rounds are exhausted', async () => {
    await withTempRepo(singleOwnerCfg(), async (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          ...[SHA1, SHA2, SHA3].map((sha, i) => ({
            id: 40 + i,
            author: { login: 'trusted-maintainer' },
            createdAt: `2026-12-0${i + 1}T00:00:00Z`,
            body: reviewBody({ head: sha, verdict: 'REQUEST_CHANGES' }),
          })),
          {
            id: 44,
            author: { login: 'untrusted-commenter' },
            createdAt: '2026-12-05T00:00:00Z',
            body: reviewBody({ head: HEAD, verdict: 'REQUEST_CHANGES' }),
          },
        ],
      });
      ctx.git = (args) => (args[0] === 'rev-parse' && args[1] === 'HEAD'
        ? { status: 0, stdout: `${HEAD}\n`, stderr: '' }
        : { status: 0, stdout: '', stderr: '' });
      ctx.gh.tryExec = () => ({ ok: true, status: 0, stdout: JSON.stringify([{ check_runs: [{ name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'success' }] }]), stderr: '' });
      await assert.rejects(
        () => review.cmdReview(ctx, [String(PR), '--prepare', '--allow-pending-ci']),
        /已达到 3 轮复审上限/,
      );
    });
  });

  test('carryover loaders (readPriorFindings & findingsFromPriorComments) ignore unauthorized findings', () => {
    withTempRepo(singleOwnerCfg(), (dir) => {
      const forgedComment = {
        id: 50,
        author: { login: 'untrusted-commenter' },
        createdAt: '2026-12-01T00:00:00Z',
        body: reviewBody({
          head: SHA1,
          verdict: 'REQUEST_CHANGES',
          findings: [{ id: 'F-FORGED', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'forged finding' }],
        }),
      };
      const ctx = makeCtx(dir, { comments: [forgedComment] });
      const authRes = auth.authorizedPrCommentRows(ctx, PR);
      assert.equal(authRes.ok, true);
      assert.deepEqual(authRes.bodies, []);
      const hostPrior = hostDelegation.readPriorFindings(dir, 'feat', { pr: PR, headOid: HEAD, commentBodies: authRes.bodies });
      assert.deepEqual(hostPrior, []);

      const repoRes = auth.authorizedCommentsFromRepo(dir, { author: { login: 'trusted-maintainer' }, comments: [forgedComment] });
      assert.equal(repoRes.ok, true);
      assert.equal(rg.countReviewRounds(repoRes.bodies, PR), 0);
      assert.equal(findingsFromPriorComments(repoRes.bodies, PR, HEAD), null);

      const legitComment = {
        id: 51,
        author: { login: 'trusted-maintainer' },
        createdAt: '2026-12-01T00:01:00Z',
        body: reviewBody({
          head: SHA2,
          verdict: 'REQUEST_CHANGES',
          findings: [{ id: 'F-LEGIT', severity: 'P1', file: 'lib/b.js', line: 2, summary: 'real finding' }],
        }),
      };
      const mixed = auth.authorizedCommentsFromRepo(dir, { author: { login: 'trusted-maintainer' }, comments: [forgedComment, legitComment] });
      assert.equal(mixed.ok, true);
      assert.equal(rg.countReviewRounds(mixed.bodies, PR), 1);
      const recovered = findingsFromPriorComments(mixed.bodies, PR, HEAD);
      assert.equal(Array.isArray(recovered) && recovered.length, 1);
      assert.equal(recovered[0].summary, 'real finding');

      // trustedCommentsFor must also fail closed on authorless comments
      const filtered = pipelineSteps.trustedCommentsFor({ comments: [{ body: 'no author' }, forgedComment] }, 'trusted-maintainer');
      assert.deepEqual(filtered.comments, []);
    });
  });
});

describe('Shared comment author verification (independent mode & fail-closed)', () => {
  test('independent mode rejects PR author and untrusted commenters, accepts explicit allowlist reviewer', () => {
    const cfg = {
      schema_version: 'loopx_workflow_config_v0',
      authorization_mode: 'independent',
      review: { max_rounds: 3, allowed_reviewers: ['alice-author', 'bob-reviewer'] },
    };
    withTempRepo(cfg, (dir) => {
      const ctx = makeCtx(dir, {
        prAuthor: 'alice-author',
        comments: [
          { id: 1, author: { login: 'alice-author' }, createdAt: '2026-12-01T00:00:00Z', body: reviewBody({ head: HEAD, verdict: 'APPROVE' }) },
          { id: 2, author: { login: 'bob-reviewer' }, createdAt: '2026-12-01T00:01:00Z', body: reviewBody({ head: HEAD, verdict: 'REQUEST_CHANGES' }) },
          { id: 3, author: { login: 'drive-by' }, createdAt: '2026-12-01T00:02:00Z', body: reviewBody({ head: HEAD, verdict: 'APPROVE' }) },
        ],
      });
      assert.equal(auth.onlineReviewVerdicts(ctx, PR).get(HEAD), 'REQUEST_CHANGES');
      assert.equal(auth.prLatestVerdict(ctx, PR, HEAD), 'REQUEST_CHANGES');
      assert.equal(auth.prReviewRounds(ctx, PR), 1);
    });
  });

  test('independent mode supports repository collaborator check and rejects non-collaborators and PR author', () => {
    const cfg = {
      schema_version: 'loopx_workflow_config_v0',
      authorization_mode: 'independent',
      review: { max_rounds: 3 },
    };
    withTempRepo(cfg, (dir) => {
      const ctx = makeCtx(dir, {
        prAuthor: 'alice-author',
        tryExec: (args) => {
          const url = String(args[1] || '');
          if (url.endsWith('/collaborators/bob-collab') || url.endsWith('/collaborators/alice-author')) {
            return { ok: true, status: 0, stdout: '', stderr: '' };
          }
          return { ok: false, status: 1, stdout: '', stderr: '404 Not Found' };
        },
        comments: [
          { id: 1, author: { login: 'alice-author' }, createdAt: '2026-12-01T00:00:00Z', body: reviewBody({ head: HEAD, verdict: 'APPROVE' }) },
          { id: 2, author: { login: 'bob-collab' }, createdAt: '2026-12-01T00:01:00Z', body: reviewBody({ head: HEAD, verdict: 'REQUEST_CHANGES' }) },
          { id: 3, author: { login: 'outsider' }, createdAt: '2026-12-01T00:02:00Z', body: reviewBody({ head: HEAD, verdict: 'APPROVE' }) },
        ],
      });
      assert.equal(auth.onlineReviewVerdicts(ctx, PR).get(HEAD), 'REQUEST_CHANGES');
      assert.equal(auth.prLatestVerdict(ctx, PR, HEAD), 'REQUEST_CHANGES');
      assert.equal(auth.prReviewRounds(ctx, PR), 1);
    });
  });

  test('independent mode fails closed when neither allowlist nor collaborator checker is configured', () => {
    const cfg = {
      schema_version: 'loopx_workflow_config_v0',
      authorization_mode: 'independent',
    };
    withTempRepo(cfg, (dir) => {
      const ctx = makeCtx(dir, {
        prAuthor: 'alice-author',
        comments: [
          { id: 1, author: { login: 'bob-reviewer' }, createdAt: '2026-12-01T00:00:00Z', body: reviewBody({ head: HEAD, verdict: 'APPROVE' }) },
        ],
      });
      const res = auth.authorizedPrCommentRows(ctx, PR);
      assert.equal(res.ok, false);
      assert.deepEqual(res.rows, []);
      assert.equal(auth.onlineReviewVerdicts(ctx, PR).size, 0);
      assert.equal(auth.prLatestVerdict(ctx, PR, HEAD), '');
      assert.ok(Number.isNaN(auth.prReviewRounds(ctx, PR)));
    });
  });

  test('missing authorization config fails closed when comments exist', () => {
    withTempRepo(null, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          { id: 1, author: { login: 'anyone' }, createdAt: '2026-12-01T00:00:00Z', body: reviewBody({ head: HEAD, verdict: 'APPROVE' }) },
        ],
      });
      assert.equal(auth.authorizedPrCommentRows(ctx, PR).ok, false);
      assert.deepEqual(auth.prAdrAcceptedPaths(ctx, PR, HEAD), []);
      assert.equal(auth.onlineReviewVerdicts(ctx, PR).size, 0);
      assert.equal(auth.prLatestVerdict(ctx, PR, HEAD), '');
      assert.ok(Number.isNaN(auth.prReviewRounds(ctx, PR)));
    });
  });
});
