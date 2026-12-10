'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createGhClient, PR_VIEW_FIELDS } = require('../../lib/adapters/gh');

function graphqlPayload({ comments = [], commentsNext = false, files = [], reviews = [] } = {}) {
  return JSON.stringify({ data: {
    viewer: { login: 'viewer' },
    repository: { pullRequest: {
      number: 7, url: 'u', state: 'OPEN', isDraft: false,
      headRefName: 'feature/x', headRefOid: 'a'.repeat(40), baseRefName: 'main',
      mergedAt: null, reviewDecision: 'APPROVED', body: 'body', author: { login: 'author' },
      reviews: { nodes: reviews, pageInfo: { hasNextPage: false, endCursor: null } },
      comments: { nodes: comments, pageInfo: commentsNext ? { hasNextPage: true, endCursor: 'c1' } : { hasNextPage: false, endCursor: null } },
      files: { nodes: files, pageInfo: { hasNextPage: false, endCursor: null } },
    } },
  } });
}

test('single GraphQL request fetches viewer + PR snapshot and caches it', () => {
  const calls = [];
  const gh = createGhClient({ cwd: process.cwd(), repo: 'o/r', execGh: (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'graphql') return { status: 0, stdout: graphqlPayload({ comments: [{ body: 'c', author: { login: 'x' } }], files: [{ path: 'a.js' }] }) };
    return { status: 0, stdout: '' };
  } });
  const first = gh.getPrSnapshot(7);
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.source, 'graphql');
  assert.strictEqual(calls.filter((a) => a[0] === 'api' && a[1] === 'graphql').length, 1);
  assert.strictEqual(calls.filter((a) => a[0] === 'pr' && a[1] === 'view').length, 0);
  gh.getPrSnapshot(7);
  assert.strictEqual(calls.filter((a) => a[0] === 'api' && a[1] === 'graphql').length, 1, 'cached snapshot must not refetch');
});

test('concurrent getPrSnapshotAsync callers share one in-flight read', async () => {
  let calls = 0;
  const gh = createGhClient({ cwd: process.cwd(), repo: 'o/r', execGh: () => { calls += 1; return { status: 0, stdout: graphqlPayload() }; } });
  const [a, b] = await Promise.all([gh.getPrSnapshotAsync(9), gh.getPrSnapshotAsync(9)]);
  assert.strictEqual(a.ok, true);
  assert.strictEqual(b.ok, true);
  assert.strictEqual(calls, 1);
});

test('comments pageInfo.hasNextPage triggers forward pagination without losing items', () => {
  const calls = [];
  let n = 0;
  const gh = createGhClient({ cwd: process.cwd(), repo: 'o/r', execGh: (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'graphql') {
      n += 1;
      return { status: 0, stdout: n === 1
        ? graphqlPayload({ comments: [{ body: 'one' }], commentsNext: true })
        : graphqlPayload({ comments: [{ body: 'two' }] }) };
    }
    return { status: 0, stdout: '' };
  } });
  const snap = gh.getPrSnapshot(7);
  assert.strictEqual(snap.ok, true);
  assert.deepStrictEqual(snap.pr.comments.map((c) => c.body), ['one', 'two']);
  assert.strictEqual(calls.filter((a) => a[0] === 'api' && a[1] === 'graphql').length, 2);
});

test('per-connection pagination never re-fetches a finished connection page 1', () => {
  const gh = createGhClient({ cwd: process.cwd(), repo: 'o/r', execGh: (args) => {
    const query = String(args.find((a) => String(a).startsWith('query=')) || '');
    if (query.includes('reviews(first') && !query.includes('comments(first')) {
      return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { reviews: { nodes: [{ state: 'APPROVED', body: 'r1' }], pageInfo: { hasNextPage: false, endCursor: null } } } } } }) };
    }
    if (query.includes('comments(first') && !query.includes('reviews(first')) {
      return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { comments: { nodes: [{ body: 'c1' }], pageInfo: { hasNextPage: false, endCursor: null } } } } } }) };
    }
    return { status: 0, stdout: JSON.stringify({ data: {
      viewer: { login: 'viewer' },
      repository: { pullRequest: {
        number: 7, url: 'u', state: 'OPEN', isDraft: false, headRefName: 'feature/x',
        headRefOid: 'a'.repeat(40), baseRefName: 'main', mergedAt: null,
        reviewDecision: 'APPROVED', body: 'body', author: { login: 'author' },
        reviews: { nodes: [{ state: 'APPROVED', body: 'r0' }], pageInfo: { hasNextPage: true, endCursor: 'r1' } },
        comments: { nodes: [{ body: 'c0' }], pageInfo: { hasNextPage: true, endCursor: 'c1' } },
        files: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } },
    } }) };
  } });
  const snap = gh.getPrSnapshot(7);
  assert.strictEqual(snap.ok, true);
  assert.deepStrictEqual(snap.pr.reviews.map((r) => r.body), ['r0', 'r1']);
  assert.deepStrictEqual(snap.pr.comments.map((c) => c.body), ['c0', 'c1']);
});

test('writes invalidate the PR snapshot cache', () => {
  const calls = [];
  const gh = createGhClient({ cwd: process.cwd(), repo: 'o/r', execGh: (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'graphql') return { status: 0, stdout: graphqlPayload() };
    return { status: 0, stdout: '' };
  } });
  gh.getPrSnapshot(7);
  gh.commentPr(7, 'x');
  gh.getPrSnapshot(7);
  assert.strictEqual(calls.filter((a) => a[0] === 'api' && a[1] === 'graphql').length, 2);
});

test('unambiguous stub/empty GraphQL output degrades to the cached REST fallback', () => {
  const calls = [];
  const gh = createGhClient({ cwd: process.cwd(), repo: 'o/r', execGh: (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'graphql') return { status: 0, stdout: '' };
    if (args[0] === 'pr' && args[1] === 'view') {
      const text = args.join(' ');
      if (text.includes('state,mergedAt')) return { status: 0, stdout: `OPEN%%APPROVED%${'b'.repeat(40)}%feature/y%main` };
      if (text.includes('isDraft') && text.includes('reviews')) return { status: 0, stdout: '["author","APPROVED","false",[]]' };
      if (text.includes('isDraft')) return { status: 0, stdout: 'false' };
      if (text.includes('headRefOid')) return { status: 0, stdout: 'b'.repeat(40) };
      if (text.includes('headRefName')) return { status: 0, stdout: 'feature/y' };
      if (text.includes('files')) return { status: 0, stdout: 'a.js' };
      return { status: 0, stdout: '' };
    }
    return { status: 0, stdout: '[]' };
  } });
  const snap = gh.getPrSnapshot(8);
  assert.strictEqual(snap.ok, true);
  assert.strictEqual(snap.source, 'rest-fallback');
  assert.strictEqual(snap.pr.headRefName, 'feature/y');
  assert.deepStrictEqual(snap.pr.files.map((f) => f.path), ['a.js']);
});
