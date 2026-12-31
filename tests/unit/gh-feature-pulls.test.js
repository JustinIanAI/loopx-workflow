'use strict';
/**
 * Unit & regression tests for server-side feature PR filtering (`GhClient.listFeaturePulls`
 * and `resolveSinglePrProgramSnapshot`).
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { createGhClient } = require('../../lib/adapters/gh');
const { FEATURE_PR_SEARCH_QUERY } = require('../../lib/adapters/gh-feature-pulls');
const { resolveSinglePrProgramSnapshot } = require('../../lib/workflows/merge');

const OWNER = 'acme';
const REPO = 'app';
const FULL_REPO = `${OWNER}/${REPO}`;
const FEATURE = 'fast-closeout';
const HEAD_SHA = 'a'.repeat(40);

function restPull(number, opts = {}) {
  const merged = opts.merged !== false;
  return {
    number,
    title: opts.title || `PR #${number}`,
    state: merged ? 'closed' : (opts.state || 'open'),
    draft: Boolean(opts.draft),
    html_url: `https://github.com/${FULL_REPO}/pull/${number}`,
    head: { ref: opts.headRefName || `feature/${FEATURE}`, sha: opts.headRefOid || HEAD_SHA },
    base: { ref: opts.baseRefName || 'main' },
    merged_at: merged ? '2026-06-01T00:00:00Z' : null,
    body: opts.body || '',
  };
}

function searchNode(number, opts = {}) {
  const merged = opts.merged !== false;
  return {
    number,
    title: opts.title || `PR #${number}`,
    state: merged ? 'MERGED' : (opts.state || 'OPEN'),
    isDraft: Boolean(opts.isDraft),
    url: `https://github.com/${FULL_REPO}/pull/${number}`,
    headRefName: opts.headRefName || `feature/${FEATURE}`,
    headRefOid: opts.headRefOid || HEAD_SHA,
    baseRefName: opts.baseRefName || 'main',
    mergedAt: merged ? '2026-06-01T00:00:00Z' : null,
    body: opts.body || '',
  };
}

function searchResp({ nodes = [], issueCount = nodes.length, hasNextPage = false, endCursor = null } = {}) {
  return JSON.stringify({
    data: {
      search: {
        issueCount,
        pageInfo: { hasNextPage, endCursor },
        nodes,
      },
    },
  });
}

function argValue(args, key) {
  const prefix = `${key}=`;
  const hit = args.find((a) => String(a).startsWith(prefix));
  return hit ? String(hit).slice(prefix.length) : '';
}

test('exact head match via REST + slice branch + loopx-meta on non-standard branch + deduplication', () => {
  const calls = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      calls.push(args);
      if (args[0] === 'api' && args[1] === '--paginate') {
        const endpoint = args[3];
        assert.strictEqual(
          endpoint,
          `repos/${FULL_REPO}/pulls?state=all&head=${OWNER}:feature/${FEATURE}&per_page=100`,
        );
        return {
          status: 0,
          stdout: JSON.stringify([[
            restPull(101, { title: 'REST authoritative', body: `<!-- loopx-meta: {"feature":"${FEATURE}"} -->` }),
          ]]),
        };
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        const q = argValue(args, 'q');
        if (q === `repo:${FULL_REPO} is:pr head:feature/${FEATURE}/`) {
          return {
            status: 0,
            stdout: searchResp({
              nodes: [searchNode(102, { headRefName: `feature/${FEATURE}/slice-1` })],
            }),
          };
        }
        if (q === `repo:${FULL_REPO} is:pr in:body "loopx-meta" "${FEATURE}"`) {
          return {
            status: 0,
            stdout: searchResp({
              nodes: [
                // Duplicate of #101 (must deduplicate and keep REST version)
                searchNode(101, { title: 'Stale search copy', body: `<!-- loopx-meta: {"feature":"${FEATURE}"} -->` }),
                // Non-standard branch name matched by loopx-meta.feature
                searchNode(103, { headRefName: 'fix/custom-branch', body: `<!-- loopx-meta: {"feature":"${FEATURE}"} -->` }),
              ],
            }),
          };
        }
      }
      throw new Error(`Unexpected gh args: ${JSON.stringify(args)}`);
    },
  });

  const res = gh.listFeaturePulls(FEATURE);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.pulls.map((p) => p.number), [101, 102, 103]);
  assert.strictEqual(res.pulls[0].title, 'REST authoritative', 'deduplication must prefer strongly-consistent REST result');
  assert.strictEqual(res.pulls[1].headRefName, `feature/${FEATURE}/slice-1`);
  assert.strictEqual(res.pulls[2].headRefName, 'fix/custom-branch');
  assert.strictEqual(calls.length, 3, 'single-page lookup should execute exactly 3 API calls');

  // Cached on second call
  const cached = gh.listFeaturePulls(FEATURE);
  assert.strictEqual(cached, res);
  assert.strictEqual(calls.length, 3, 'second call should hit cache');
});

test('GraphQL search selects only the 10 required PullRequest fields', () => {
  const blockMatch = FEATURE_PR_SEARCH_QUERY.match(/\.\.\.\s*on\s+PullRequest\s*\{([\s\S]*?)\}/);
  assert.ok(blockMatch, 'query must have PullRequest inline fragment');
  const fields = blockMatch[1].trim().split(/\s+/).filter(Boolean).sort();
  assert.deepStrictEqual(fields, [
    'baseRefName',
    'body',
    'headRefName',
    'headRefOid',
    'isDraft',
    'mergedAt',
    'number',
    'state',
    'title',
    'url',
  ]);
});

test('GraphQL search paginates to completion using pageInfo.endCursor', () => {
  const cursors = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      if (args[0] === 'api' && args[1] === '--paginate') {
        return { status: 0, stdout: JSON.stringify([[]]) };
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        const q = argValue(args, 'q');
        const after = argValue(args, 'after');
        if (q.includes('head:feature/')) {
          cursors.push(after);
          if (!after) {
            return {
              status: 0,
              stdout: searchResp({
                issueCount: 2,
                hasNextPage: true,
                endCursor: 'cursor-page-2',
                nodes: [searchNode(201, { headRefName: `feature/${FEATURE}/s1` })],
              }),
            };
          }
          assert.strictEqual(after, 'cursor-page-2');
          return {
            status: 0,
            stdout: searchResp({
              issueCount: 2,
              hasNextPage: false,
              endCursor: null,
              nodes: [searchNode(202, { headRefName: `feature/${FEATURE}/s2` })],
            }),
          };
        }
        return { status: 0, stdout: searchResp({ nodes: [] }) };
      }
      throw new Error(`Unexpected gh args: ${JSON.stringify(args)}`);
    },
  });

  const res = gh.listFeaturePulls(FEATURE);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.pulls.map((p) => p.number), [201, 202]);
  assert.deepStrictEqual(cursors, ['', 'cursor-page-2']);
});

test('fail-closed when GitHub search issueCount exceeds 1000 ceiling', () => {
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      if (args[0] === 'api' && args[1] === '--paginate') {
        return { status: 0, stdout: JSON.stringify([[restPull(101)]]) };
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        const q = argValue(args, 'q');
        if (q.includes('in:body')) {
          return {
            status: 0,
            stdout: searchResp({ issueCount: 1001, nodes: [searchNode(101)] }),
          };
        }
        return { status: 0, stdout: searchResp({ nodes: [] }) };
      }
      throw new Error(`Unexpected gh args: ${JSON.stringify(args)}`);
    },
  });

  const res = gh.listFeaturePulls(FEATURE);
  assert.strictEqual(res.ok, false);
  assert.match(String(res.error), /1001.*1000|exceeds 1000/i);
});

test('fail-closed on API error, malformed JSON, stalled cursor, or unsafe feature name', () => {
  // Unsafe feature names must be rejected before issuing any gh call
  let called = 0;
  const ghSafe = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: () => { called += 1; return { status: 0, stdout: '' }; },
  });
  for (const bad of ['../escape', 'foo/bar', 'foo" OR "1', 'foo bar', '']) {
    const r = ghSafe.listFeaturePulls(bad);
    assert.strictEqual(r.ok, false, `must reject unsafe feature name: ${JSON.stringify(bad)}`);
  }
  assert.strictEqual(called, 0, 'unsafe feature names must not invoke gh');

  // GraphQL API error
  const ghErr = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      if (args[0] === 'api' && args[1] === '--paginate') return { status: 0, stdout: JSON.stringify([[]]) };
      const err = new Error('HTTP 502 Bad Gateway');
      err.stderr = 'HTTP 502 Bad Gateway';
      throw err;
    },
  });
  assert.strictEqual(ghErr.listFeaturePulls(FEATURE).ok, false);

  // Malformed JSON from REST
  const ghBadJson = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: () => ({ status: 0, stdout: 'not-json' }),
  });
  assert.strictEqual(ghBadJson.listFeaturePulls(FEATURE).ok, false);

  // Stalled pagination cursor
  const ghStalled = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      if (args[0] === 'api' && args[1] === '--paginate') return { status: 0, stdout: JSON.stringify([[]]) };
      return {
        status: 0,
        stdout: searchResp({ issueCount: 2, hasNextPage: true, endCursor: 'same-cursor', nodes: [] }),
      };
    },
  });
  const stalledRes = ghStalled.listFeaturePulls(FEATURE);
  assert.strictEqual(stalledRes.ok, false);
  assert.match(String(stalledRes.error), /cursor/i);
});

test('regression: resolveSinglePrProgramSnapshot never invokes full-repo pulls?state=all pagination', () => {
  const seenCalls = [];
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      seenCalls.push(args);
      if (args[0] === 'api' && args[1] === '--paginate') {
        const endpoint = String(args[3] || '');
        assert.ok(
          endpoint.includes(`&head=${OWNER}:feature/${FEATURE}`),
          `must not call unfiltered pulls?state=all, got: ${endpoint}`,
        );
        return { status: 0, stdout: JSON.stringify([[]]) };
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        return { status: 0, stdout: searchResp({ nodes: [] }) };
      }
      throw new Error(`Unexpected gh args: ${JSON.stringify(args)}`);
    },
  });

  // Also ensure listAllPulls itself is never called
  gh.listAllPulls = () => {
    throw new Error('listAllPulls must NOT be called by resolveSinglePrProgramSnapshot');
  };

  const ctx = { gh };
  const res = resolveSinglePrProgramSnapshot(ctx, FEATURE, 'c'.repeat(64), '/tmp/unused.json');
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'NO_AUTHORITATIVE_PR');
  assert.ok(seenCalls.length === 3, 'expected 1 REST head call + 2 GraphQL search calls');
  for (const args of seenCalls) {
    const joined = args.join(' ');
    assert.doesNotMatch(joined, /pulls\?state=all&per_page=/, 'unfiltered full-repo pagination must never be invoked');
  }
});

test('resolveSinglePrProgramSnapshot returns GH_UNAVAILABLE when search exceeds 1000 results', () => {
  const gh = createGhClient({
    cwd: process.cwd(),
    repo: FULL_REPO,
    execGh: (args) => {
      if (args[0] === 'api' && args[1] === '--paginate') {
        return { status: 0, stdout: JSON.stringify([[restPull(101)]]) };
      }
      return { status: 0, stdout: searchResp({ issueCount: 1500, nodes: [] }) };
    },
  });
  const res = resolveSinglePrProgramSnapshot({ gh }, FEATURE, 'c'.repeat(64), '/tmp/unused.json');
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'GH_UNAVAILABLE');
});

test('benchmark: 2,500 and 5,000 historical PRs transfer < 100 KiB in O(1) pages without ENOBUFS', () => {
  for (const totalPrs of [2500, 5000]) {
    // Simulate a mature repository with thousands of historical PRs + 1 target feature PR
    const targetRest = restPull(totalPrs, {
      headRefName: `feature/${FEATURE}`,
      body: `## Summary\n<!-- loopx-meta: {"feature":"${FEATURE}","contract_sha":"${'d'.repeat(64)}"} -->`,
    });
    const targetSearch = searchNode(totalPrs, {
      headRefName: `feature/${FEATURE}`,
      body: targetRest.body,
    });

    let totalBytes = 0;
    let totalCalls = 0;
    const gh = createGhClient({
      cwd: process.cwd(),
      repo: FULL_REPO,
      execGh: (args) => {
        totalCalls += 1;
        let stdout = '';
        if (args[0] === 'api' && args[1] === '--paginate') {
          stdout = JSON.stringify([[targetRest]]);
        } else if (args[0] === 'api' && args[1] === 'graphql') {
          const q = argValue(args, 'q');
          stdout = q.includes('in:body')
            ? searchResp({ nodes: [targetSearch] })
            : searchResp({ nodes: [] });
        }
        totalBytes += Buffer.byteLength(stdout, 'utf8');
        return { status: 0, stdout };
      },
    });

    const res = gh.listFeaturePulls(FEATURE);
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(res.pulls.map((p) => p.number), [totalPrs]);
    assert.strictEqual(totalCalls, 3, `expected O(1)=3 calls for ${totalPrs}-PR repo, got ${totalCalls}`);
    assert.ok(totalBytes < 100 * 1024, `expected < 100 KiB for ${totalPrs}-PR repo, got ${totalBytes} bytes`);
  }
});
