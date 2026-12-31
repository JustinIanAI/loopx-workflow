// @ts-check
'use strict';

/**
 * Targeted server-side PR lookup for single-feature closeout.
 *
 * Replaces full-repository pagination (`listAllPulls`) with:
 *   1. REST exact-head query (`repos/<owner>/<repo>/pulls?state=all&head=<owner>:feature/<feature>&per_page=100`)
 *      for strong consistency on standard single-PR branches;
 *   2. GraphQL search for slice branches (`head:feature/<feature>/`) and
 *      `loopx-meta` body markers (`in:body "loopx-meta" "<feature>"`), selecting
 *      only the 10 fields required by `resolveSinglePrProgramSnapshot`.
 *
 * Strict fail-closed: any invalid feature name, API error, malformed JSON,
 * stalled cursor, or GitHub Search >1,000 result ceiling returns `ok: false`.
 */
const { isSafeFeatureName } = require('../pr-program');

const SEARCH_RESULT_LIMIT = 1000;
const MAX_SEARCH_PAGES = 15;
const SAFE_REPO_PART_RE = /^[A-Za-z0-9._-]+$/;

const FEATURE_PR_SEARCH_QUERY = `
query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 100, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number
        title
        state
        isDraft
        url
        headRefName
        headRefOid
        baseRefName
        mergedAt
        body
      }
    }
  }
}`;

/** @param {string} text */
function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

/** @param {string} raw */
function parseJsonLoose(raw) {
  try { return JSON.parse(raw); } catch (_) { return null; }
}

/** @param {any} pr */
function normalizeRestPull(pr) {
  const mergedAt = pr && pr.merged_at ? pr.merged_at : null;
  const rawState = String((pr && pr.state) || '').toLowerCase();
  const state = mergedAt ? 'MERGED' : rawState === 'open' ? 'OPEN' : 'CLOSED';
  return {
    number: Number((pr && pr.number) || 0),
    title: String((pr && pr.title) || ''),
    state,
    isDraft: Boolean(pr && pr.draft === true),
    url: String((pr && pr.html_url) || ''),
    headRefName: String((pr && pr.head && pr.head.ref) || ''),
    headRefOid: String((pr && pr.head && pr.head.sha) || ''),
    baseRefName: String((pr && pr.base && pr.base.ref) || ''),
    mergedAt,
    body: String((pr && pr.body) || ''),
  };
}

/** @param {any} pr */
function normalizeSearchPull(pr) {
  const mergedAt = pr && pr.mergedAt ? pr.mergedAt : null;
  const rawState = String((pr && pr.state) || '').toUpperCase();
  const state = mergedAt ? 'MERGED' : (rawState || 'CLOSED');
  return {
    number: Number((pr && pr.number) || 0),
    title: String((pr && pr.title) || ''),
    state,
    isDraft: Boolean(pr && pr.isDraft === true),
    url: String((pr && pr.url) || ''),
    headRefName: String((pr && pr.headRefName) || ''),
    headRefOid: String((pr && pr.headRefOid) || ''),
    baseRefName: String((pr && pr.baseRefName) || ''),
    mergedAt,
    body: String((pr && pr.body) || ''),
  };
}

/** @param {any} client @param {string} owner @param {string} repo @param {string} feature */
function fetchExactHeadPulls(client, owner, repo, feature) {
  const endpoint = `repos/${owner}/${repo}/pulls?state=all&head=${owner}:feature/${feature}&per_page=100`;
  const r = client.tryExec(['api', '--paginate', '--slurp', endpoint]);
  if (!r.ok) return { ok: false, pulls: [], error: r.stderr || r.stdout };
  const pages = parseJsonLoose(stripAnsi(r.stdout).trim());
  if (!Array.isArray(pages)) return { ok: false, pulls: [], error: 'non-json pulls output' };
  const pulls = [];
  for (const page of pages) {
    if (!Array.isArray(page)) return { ok: false, pulls: [], error: 'pagination page is not an array' };
    for (const raw of page) {
      const norm = normalizeRestPull(raw);
      if (Number.isFinite(norm.number) && norm.number > 0) pulls.push(norm);
    }
  }
  return { ok: true, pulls };
}

/** @param {any} client @param {string} queryStr */
function fetchSearchPulls(client, queryStr) {
  const pulls = [];
  const seenCursors = new Set();
  let after = '';
  for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
    const res = client.graphql(FEATURE_PR_SEARCH_QUERY, { q: queryStr, after });
    if (!res.ok) return { ok: false, pulls: [], error: res.error || 'graphql search failed' };
    const search = res.data && res.data.search;
    if (!search || typeof search !== 'object' || !Array.isArray(search.nodes)) {
      return { ok: false, pulls: [], error: 'malformed graphql search response' };
    }
    if (typeof search.issueCount !== 'number' || !Number.isFinite(search.issueCount)) {
      return { ok: false, pulls: [], error: 'missing graphql search issueCount' };
    }
    if (search.issueCount > SEARCH_RESULT_LIMIT) {
      return {
        ok: false,
        pulls: [],
        error: `GitHub search result count (${search.issueCount}) exceeds ${SEARCH_RESULT_LIMIT} ceiling`,
      };
    }
    for (const node of search.nodes) {
      if (!node || typeof node !== 'object') continue;
      const norm = normalizeSearchPull(node);
      if (Number.isFinite(norm.number) && norm.number > 0) pulls.push(norm);
    }
    const pageInfo = search.pageInfo || {};
    if (pageInfo.hasNextPage !== true) return { ok: true, pulls };
    const nextCursor = pageInfo.endCursor;
    if (!nextCursor || typeof nextCursor !== 'string' || seenCursors.has(nextCursor)) {
      return { ok: false, pulls: [], error: 'graphql search pagination cursor did not advance' };
    }
    seenCursors.add(nextCursor);
    after = nextCursor;
  }
  return { ok: false, pulls: [], error: 'graphql search exceeded maximum page count' };
}

/**
 * Resolve candidate pull requests for a single feature using server-side REST + GraphQL filtering.
 * @param {any} client
 * @param {string} feature
 */
function listFeaturePulls(client, feature) {
  const name = String(feature || '').trim();
  if (!isSafeFeatureName(name)) {
    return { ok: false, pulls: [], error: `invalid feature name: ${JSON.stringify(feature)}` };
  }
  const key = `feature-pulls:${name}`;
  if (client._cache && client._cache.has(key)) return client._cache.get(key);
  const repoRes = client.getRepo();
  if (!repoRes.ok || !repoRes.repo) return { ok: false, pulls: [], error: 'repo unresolved' };
  const parts = String(repoRes.repo).split('/');
  if (parts.length !== 2 || !SAFE_REPO_PART_RE.test(parts[0]) || !SAFE_REPO_PART_RE.test(parts[1])) {
    return { ok: false, pulls: [], error: `invalid owner/repo: ${JSON.stringify(repoRes.repo)}` };
  }
  const [owner, repo] = parts;

  const exactRes = fetchExactHeadPulls(client, owner, repo, name);
  if (!exactRes.ok) return exactRes;

  const sliceQuery = `repo:${owner}/${repo} is:pr head:feature/${name}/`;
  const sliceRes = fetchSearchPulls(client, sliceQuery);
  if (!sliceRes.ok) return sliceRes;

  const metaQuery = `repo:${owner}/${repo} is:pr in:body "loopx-meta" "${name}"`;
  const metaRes = fetchSearchPulls(client, metaQuery);
  if (!metaRes.ok) return metaRes;

  /** @type {Map<number, any>} */
  const byNumber = new Map();
  for (const list of [exactRes.pulls, sliceRes.pulls, metaRes.pulls]) {
    for (const pr of list) {
      if (!byNumber.has(pr.number)) byNumber.set(pr.number, pr);
    }
  }
  const out = { ok: true, pulls: [...byNumber.values()] };
  if (client._cache) client._cache.set(key, out);
  return out;
}

module.exports = {
  FEATURE_PR_SEARCH_QUERY,
  SEARCH_RESULT_LIMIT,
  listFeaturePulls,
  normalizeSearchPull,
};
