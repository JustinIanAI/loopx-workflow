'use strict';
/**
 * prepare-helpers — Goal 2 S1 thin review orchestration helpers (ADR-0034 Wave 2 / REQ-REVIEW-7).
 *
 *  1. Non-shallow trusted local `git diff` with fail-closed fallback to `gh pr diff`.
 *  2. Base-trusted `.loopx/pr-review-profile.json` reader (ONLY trusted base ref, never PR Head).
 *  3. Structured staged wall-clock timings (`loopx_review_timings_v1`).
 *  4. Request-scoped read-only cache (never used for `--submit` pre-publish HEAD zero-drift check).
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HEX40 = /^[0-9a-f]{40}$/i;
const PROFILE_REL_PATH = path.posix.join('.loopx', 'pr-review-profile.json');

/** @param {string} repoRoot @param {string[]} args @param {number} [timeout] */
function defaultGitExec(repoRoot, args, timeout = 30000) {
  const r = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return { status: r && typeof r.status === 'number' ? r.status : 1, stdout: String((r && r.stdout) || ''), stderr: String((r && r.stderr) || '') };
}

/**
 * Resolve PR diff from local git object store ONLY when:
 *   1. repository is non-shallow (`git rev-parse --is-shallow-repository === 'false'`),
 *   2. both exact `baseOid` and `headOid` commits exist locally,
 *   3. `git merge-base <baseOid> <headOid>` resolves cleanly, and
 *   4. `git diff --no-ext-diff <baseOid>...<headOid>` exits 0.
 * Any failure or shallow clone falls back fail-closed to `fetchRemoteDiff()`.
 * @param {{ repoRoot: string, baseOid?: string, headOid?: string, fetchRemoteDiff: () => string, gitExec?: Function }} opts
 * @returns {{ diff: string, diff_source: 'local_git'|'gh_pr_diff', fallback_reason?: string }}
 */
function resolvePrDiff({ repoRoot, baseOid, headOid, fetchRemoteDiff, gitExec = defaultGitExec }) {
  const base = String(baseOid || '').trim().toLowerCase();
  const head = String(headOid || '').trim().toLowerCase();
  /** @param {string} reason @returns {{ diff: string, diff_source: 'local_git'|'gh_pr_diff', fallback_reason: string }} */
  const fallback = (reason) => ({ diff: String(fetchRemoteDiff() || ''), diff_source: /** @type {'gh_pr_diff'} */ ('gh_pr_diff'), fallback_reason: reason });
  if (!repoRoot || !HEX40.test(base) || !HEX40.test(head)) return fallback('missing_exact_oids');
  const shallow = gitExec(repoRoot, ['rev-parse', '--is-shallow-repository']);
  if (!shallow || shallow.status !== 0 || shallow.stdout.trim() !== 'false') return fallback('shallow_or_unknown_repository');
  const bChk = gitExec(repoRoot, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  const hChk = gitExec(repoRoot, ['rev-parse', '--verify', '--quiet', `${head}^{commit}`]);
  if (!bChk || bChk.status !== 0 || bChk.stdout.trim().toLowerCase() !== base) return fallback('missing_base_commit');
  if (!hChk || hChk.status !== 0 || hChk.stdout.trim().toLowerCase() !== head) return fallback('missing_head_commit');
  const mb = gitExec(repoRoot, ['merge-base', base, head]);
  if (!mb || mb.status !== 0 || !HEX40.test(mb.stdout.trim())) return fallback('merge_base_unavailable');
  const diff = gitExec(repoRoot, ['diff', '--no-ext-diff', `${base}...${head}`], 60000);
  if (!diff || diff.status !== 0) return fallback('local_git_diff_failed');
  return { diff: diff.stdout, diff_source: 'local_git' };
}

/**
 * Read `.loopx/pr-review-profile.json` strictly from a trusted base ref (e.g. `origin/main`),
 * never from the PR head or uncommitted working tree.
 * @param {string} repoRoot
 * @param {string} baseRefName
 * @param {{ gitExec?: Function }} [opts]
 */
function readBaseTrustedReviewProfile(repoRoot, baseRefName, { gitExec = defaultGitExec } = {}) {
  const rawBase = String(baseRefName || '').trim().replace(/^refs\/heads\//, '').replace(/^origin\//, '');
  const candidates = rawBase ? [`origin/${rawBase}`, 'origin/HEAD'] : ['origin/HEAD', 'origin/main'];
  let trustedRef = '';
  for (const ref of candidates) {
    const chk = gitExec(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (chk && chk.status === 0 && HEX40.test(chk.stdout.trim())) { trustedRef = ref; break; }
  }
  if (!trustedRef) return { ok: true, found: false, base_ref: null, profile: null };
  const blob = gitExec(repoRoot, ['show', `${trustedRef}:${PROFILE_REL_PATH}`]);
  if (!blob || blob.status !== 0) return { ok: true, found: false, base_ref: trustedRef, profile: null };
  try {
    const parsed = JSON.parse(blob.stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, found: true, base_ref: trustedRef, profile: null, error: `${PROFILE_REL_PATH} on ${trustedRef} must be a JSON object` };
    }
    return { ok: true, found: true, base_ref: trustedRef, profile: parsed };
  } catch (err) {
    return { ok: false, found: true, base_ref: trustedRef, profile: null, error: `invalid JSON in ${trustedRef}:${PROFILE_REL_PATH}: ${err.message}` };
  }
}

/**
 * Build and optionally persist a `loopx_review_timings_v1` artifact.
 * @param {{ workDir?: string, pr: number|string, headOid: string, mode: 'prepare'|'submit', diffSource?: 'local_git'|'gh_pr_diff', stagesMs: Record<string, number> }} opts
 */
function writeReviewTimings({ workDir, pr, headOid, mode, diffSource, stagesMs }) {
  const payload = {
    schema_version: 'loopx_review_timings_v1',
    pr: Number(pr),
    head_oid: String(headOid || '').toLowerCase(),
    mode,
    diff_source: diffSource || 'gh_pr_diff',
    stages_ms: stagesMs,
    recorded_at: new Date().toISOString(),
  };
  if (workDir) {
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'timings.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }
  return payload;
}

/**
 * Request-scoped read-only cache for equivalent queries within one command invocation.
 * Callers MUST NOT use this for `--submit` pre-publish remote HEAD zero-drift checks.
 */
function createRequestCache() {
  const store = new Map();
  return {
    getOrSet(key, loader) {
      if (store.has(key)) return store.get(key);
      const value = loader();
      store.set(key, value);
      return value;
    },
    has: (key) => store.has(key),
    size: () => store.size,
  };
}

module.exports = {
  PROFILE_REL_PATH,
  resolvePrDiff,
  readBaseTrustedReviewProfile,
  writeReviewTimings,
  createRequestCache,
};
