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
  const diff = gitExec(repoRoot, [
    '-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'color.diff=never',
    'diff', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
    `${base}...${head}`,
  ], 60000);
  if (!diff || diff.status !== 0) return fallback('local_git_diff_failed');
  if (diff.stdout.trim().length > 0) {
    const headers = diff.stdout.split('\n').filter((l) => l.startsWith('diff --git '));
    if (!headers.length || headers.some((h) => !/^diff --git a\/.+? b\/.+$/.test(h))) {
      return fallback('unparseable_local_diff');
    }
  }
  return { diff: diff.stdout, diff_source: 'local_git' };
}

/**
 * Read `.loopx/pr-review-profile.json` strictly from a verified base commit or
 * `refs/remotes/origin/<baseRefName>`, never falling back to `origin/HEAD` or PR Head.
 * @param {string} repoRoot
 * @param {string} baseRefName
 * @param {{ baseOid?: string, gitExec?: Function, fetchRemoteProfile?: (baseOid: string, relPath: string) => { ok: boolean, found: boolean, raw?: string, error?: string } }} [opts]
 */
function readBaseTrustedReviewProfile(repoRoot, baseRefName, { baseOid = '', gitExec = defaultGitExec, fetchRemoteProfile } = {}) {
  const verifiedBase = HEX40.test(String(baseOid || '').trim()) ? String(baseOid).trim().toLowerCase() : '';
  const rawBase = String(baseRefName || '').trim().replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/origin\//, '').replace(/^origin\//, '');
  let trustedRef = '';
  let rawText = null;
  if (verifiedBase) {
    const chk = gitExec(repoRoot, ['rev-parse', '--verify', '--quiet', `${verifiedBase}^{commit}`]);
    if (chk && chk.status === 0 && chk.stdout.trim().toLowerCase() === verifiedBase) {
      trustedRef = verifiedBase;
    } else if (typeof fetchRemoteProfile === 'function') {
      const remote = fetchRemoteProfile(verifiedBase, PROFILE_REL_PATH);
      if (!remote || remote.ok !== true) {
        return { ok: false, found: false, base_ref: verifiedBase, profile: null, error: (remote && remote.error) || `unable to read ${PROFILE_REL_PATH} from remote base ${verifiedBase}` };
      }
      if (!remote.found) return { ok: true, found: false, base_ref: verifiedBase, profile: null };
      trustedRef = verifiedBase;
      rawText = String(remote.raw || '');
    }
  } else if (rawBase) {
    const fullRef = `refs/remotes/origin/${rawBase}`;
    const chk = gitExec(repoRoot, ['rev-parse', '--verify', '--quiet', `${fullRef}^{commit}`]);
    if (chk && chk.status === 0 && HEX40.test(chk.stdout.trim())) trustedRef = fullRef;
  }
  if (!trustedRef) return { ok: true, found: false, base_ref: null, unavailable_reason: 'base_ref_missing', profile: null };
  if (rawText === null) {
    const blob = gitExec(repoRoot, ['show', `${trustedRef}:${PROFILE_REL_PATH}`]);
    if (blob && blob.status === 0) {
      rawText = blob.stdout;
    } else if (verifiedBase && typeof fetchRemoteProfile === 'function') {
      const remote = fetchRemoteProfile(verifiedBase, PROFILE_REL_PATH);
      if (!remote || remote.ok !== true) {
        return { ok: false, found: false, base_ref: verifiedBase, profile: null, error: (remote && remote.error) || `unable to read ${PROFILE_REL_PATH} from remote base ${verifiedBase}` };
      }
      if (!remote.found) return { ok: true, found: false, base_ref: verifiedBase, profile: null };
      rawText = String(remote.raw || '');
    } else {
      return { ok: true, found: false, base_ref: trustedRef, profile: null };
    }
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, found: true, base_ref: trustedRef, profile: null, error: `${PROFILE_REL_PATH} on ${trustedRef} must be a JSON object` };
    }
    return { ok: true, found: true, base_ref: trustedRef, profile: parsed };
  } catch (err) {
    return { ok: false, found: true, base_ref: trustedRef, profile: null, error: `invalid JSON in ${trustedRef}:${PROFILE_REL_PATH}: ${err.message}` };
  }
}

/**
 * Build and optionally persist a `loopx_review_timings_v1` artifact while preserving
 * prior prepare/submit stage records for the same PR & exact HEAD.
 * @param {{ workDir?: string, pr: number|string, headOid: string, mode: 'prepare'|'submit', dryRun?: boolean, diffSource?: 'local_git'|'gh_pr_diff', stagesMs: Record<string, number> }} opts
 */
function writeReviewTimings({ workDir, pr, headOid, mode, dryRun = false, diffSource, stagesMs }) {
  const canonicalHead = String(headOid || '').toLowerCase();
  let prior = null;
  if (workDir) {
    try {
      const existing = JSON.parse(fs.readFileSync(path.join(workDir, 'timings.json'), 'utf8'));
      if (existing && Number(existing.pr) === Number(pr) && String(existing.head_oid || '').toLowerCase() === canonicalHead) {
        prior = existing;
      }
    } catch (_) { prior = null; }
  }
  const prepareStages = mode === 'prepare'
    ? { ...stagesMs }
    : (prior && prior.prepare_stages_ms) || (prior && prior.mode === 'prepare' ? prior.stages_ms : undefined);
  const submitStages = mode === 'submit' && !dryRun
    ? { ...stagesMs }
    : (prior && prior.submit_stages_ms);
  const mergedStages = dryRun && prior && prior.stages_ms
    ? { ...prior.stages_ms }
    : { ...(prepareStages || {}), ...stagesMs };
  const payload = {
    schema_version: 'loopx_review_timings_v1',
    pr: Number(pr),
    head_oid: canonicalHead,
    mode: dryRun && prior ? prior.mode : mode,
    diff_source: diffSource || (prior && prior.diff_source) || 'gh_pr_diff',
    stages_ms: mergedStages,
    ...(prepareStages ? { prepare_stages_ms: prepareStages } : {}),
    ...(submitStages ? { submit_stages_ms: submitStages } : {}),
    ...(dryRun ? { dry_run_stages_ms: { ...stagesMs } } : {}),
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
