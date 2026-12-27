'use strict';

const os = require('node:os');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../../lib/workflows/auth-gate');

function makeCtx(branch, commentsByBranch) {
  return {
    branch: () => branch,
    projectRoot: os.tmpdir(),
    env: {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'owner/repo' }),
      findPrNumberByHead: (head) => (Object.prototype.hasOwnProperty.call(commentsByBranch, head) ? commentsByBranch[head].pr : null),
      getIssueComments: (pr) => {
        const hit = Object.values(commentsByBranch).find((v) => v.pr === pr);
        return hit ? { ok: true, comments: hit.comments } : { ok: false, comments: [] };
      },
    },
  };
}

test('findGate1SingleOwnerComment finds gate=1 comment on feature/<name>/<segment> branch', () => {
  const sha = 'a'.repeat(64);
  const commit = 'b'.repeat(40);
  const body = `<!-- loopx-flow:gate1-authorization:demo@${sha} -->\ngate=1;mode=single_owner;contract_sha=${sha};spec_commit=${commit};approver=owner1`;
  const ctx = makeCtx('feature/demo/gate1-freeze-prep', {
    'feature/demo/gate1-freeze-prep': { pr: 249, comments: [{ author: { login: 'owner1' }, body }] },
  });
  assert.equal(auth.findGate1SingleOwnerComment(ctx, 'demo', sha, commit, 'owner1'), 'owner1');
});

test('findGate1SingleOwnerComment refuses unrelated feature/<other> branch', () => {
  const sha = 'a'.repeat(64);
  const commit = 'b'.repeat(40);
  const body = `<!-- loopx-flow:gate1-authorization:demo@${sha} -->\ngate=1;mode=single_owner;contract_sha=${sha};spec_commit=${commit};approver=owner1`;
  const ctx = makeCtx('feature/other/gate1-freeze-prep', {
    'feature/other/gate1-freeze-prep': { pr: 999, comments: [{ author: { login: 'owner1' }, body }] },
  });
  assert.equal(auth.findGate1SingleOwnerComment(ctx, 'demo', sha, commit, 'owner1'), '');
});

test('findGate1IndependentComment finds gate=1 comment on feature/<name>/<segment> branch', () => {
  const sha = 'c'.repeat(64);
  const commit = 'd'.repeat(40);
  const body = `<!-- loopx-flow:gate1-authorization:demo@${sha} -->\ngate=1;mode=independent;contract_sha=${sha};spec_commit=${commit};approver=reviewer2`;
  const ctx = makeCtx('feature/demo/spec-anchor', {
    'feature/demo/spec-anchor': { pr: 250, comments: [{ author: { login: 'reviewer2' }, body }] },
  });
  assert.equal(auth.findGate1IndependentComment(ctx, 'demo', sha, 'author1', commit), 'reviewer2');
});

test('findGate1 helpers refuse implementation slice branches (S0..S6 / slice-*)', () => {
  const sha = 'e'.repeat(64);
  const commit = 'f'.repeat(40);
  const body = `<!-- loopx-flow:gate1-authorization:demo@${sha} -->\ngate=1;mode=single_owner;contract_sha=${sha};spec_commit=${commit};approver=owner1`;
  for (const sliceBranch of ['feature/demo/S1', 'feature/demo/slice-a']) {
    const ctx = makeCtx(sliceBranch, {
      [sliceBranch]: { pr: 300, comments: [{ author: { login: 'owner1' }, body }] },
    });
    assert.equal(auth.findGate1SingleOwnerComment(ctx, 'demo', sha, commit, 'owner1'), '');
    assert.equal(auth.findGate1IndependentComment(ctx, 'demo', sha, 'author1', commit), '');
  }
});
