// @ts-check
'use strict';

/**
 * Single-flight GitHub CLI / GraphQL adapter (`lib/adapters/gh.js`).
 * Fetches PR metadata, reviews, issue comments, and viewer login in one GraphQL call.
 */
const { execFile } = require('node:child_process');

/** @param {string[]} args @param {string} [cwd] */
function execGh(args, cwd) {
  return new Promise((resolve) => {
    execFile('gh', args, { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 15000 }, (err, stdout, stderr) => {
      resolve({
        status: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

const PR_SNAPSHOT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number
      url
      state
      isDraft
      headRefName
      headRefOid
      baseRefName
      mergedAt
      reviewDecision
      body
      author { login }
      reviews(last: 50) {
        nodes { state author { login } commit { oid } submittedAt }
      }
      comments(last: 100) {
        nodes { body author { login } createdAt }
      }
    }
  }
}`;

/**
 * Single-flight PR snapshot via `gh api graphql`.
 * @param {string} ownerRepo
 * @param {number} prNumber
 * @param {string} [cwd]
 */
async function fetchPrSnapshot(ownerRepo, prNumber, cwd) {
  const [owner, repo] = String(ownerRepo || '').split('/');
  if (!owner || !repo || !Number.isFinite(prNumber)) {
    return { ok: false, error: 'invalid owner/repo or pr number' };
  }
  const r = await execGh([
    'api', 'graphql',
    '-f', `query=${PR_SNAPSHOT_QUERY}`,
    '-F', `owner=${owner}`,
    '-F', `repo=${repo}`,
    '-F', `number=${prNumber}`,
  ], cwd);
  if (r.status !== 0) return { ok: false, error: r.stderr || r.stdout };
  try {
    const parsed = JSON.parse(r.stdout);
    const pr = parsed && parsed.data && parsed.data.repository && parsed.data.repository.pullRequest;
    const viewer = parsed && parsed.data && parsed.data.viewer && parsed.data.viewer.login;
    if (!pr) return { ok: false, error: 'pullRequest not found' };
    return { ok: true, viewer: viewer || '', pr };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

module.exports = {
  execGh,
  fetchPrSnapshot,
};
