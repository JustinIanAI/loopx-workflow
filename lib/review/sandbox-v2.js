// @ts-check
'use strict';

/**
 * Review Sandbox V2 (ADR-0013 Goal 4 S1 / REQ-REVIEW-8).
 *
 * Materializes an isolated detached read-only worktree at `<runDir>/repo` pinned
 * to the exact `headRefOid`. Local object hits perform zero network fetch; misses
 * fetch and hard-verify `FETCH_HEAD === headRefOid` (fail-closed on mismatch).
 * Also writes `meta/artifact-index.json` for on-demand artifact loading.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const HEX40_RE = /^[0-9a-f]{40}$/i;
const ARTIFACT_INDEX_SCHEMA = 'loopx_review_artifact_index_v1';

/**
 * Run a git command safely without throwing.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runGit(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: typeof r.status === 'number' ? r.status : 1,
    stdout: String(r.stdout || ''),
    stderr: String(r.stderr || ''),
  };
}

/**
 * Materialize exact `headOid` into `<runDir>/repo` via `git worktree add --detach`.
 * @param {{
 *   repoRoot: string,
 *   runDir: string,
 *   headOid: string,
 *   remote?: string,
 *   gitExec?: (cwd: string, args: string[]) => { status: number, stdout: string, stderr: string },
 * }} opts
 * @returns {{
 *   ok: boolean,
 *   code?: 'SANDBOX_INVALID_HEAD_OID' | 'SANDBOX_FETCH_FAILED' | 'FETCH_HEAD_MISMATCH' | 'SANDBOX_WORKTREE_FAILED',
 *   error?: string,
 *   repoDir: string,
 *   headOid: string,
 *   fetched: boolean,
 *   readOnly: true,
 *   cleanup: () => void,
 * }}
 */
function materializeHeadRepo(opts) {
  const repoRoot = String((opts && opts.repoRoot) || '').trim();
  const runDir = String((opts && opts.runDir) || '').trim();
  const headOid = String((opts && opts.headOid) || '').trim().toLowerCase();
  const remote = String((opts && opts.remote) || 'origin').trim() || 'origin';
  const git = (opts && typeof opts.gitExec === 'function') ? opts.gitExec : runGit;
  const repoDir = runDir ? path.join(runDir, 'repo') : '';
  const noop = () => {};

  if (!HEX40_RE.test(headOid)) {
    return {
      ok: false,
      code: 'SANDBOX_INVALID_HEAD_OID',
      error: `headRefOid 必须为精确 40 位十六进制 SHA（收到: ${JSON.stringify(headOid)}）`,
      repoDir,
      headOid,
      fetched: false,
      readOnly: true,
      cleanup: noop,
    };
  }
  if (!repoRoot || !runDir) {
    return {
      ok: false,
      code: 'SANDBOX_WORKTREE_FAILED',
      error: 'repoRoot 与 runDir 不能为空',
      repoDir,
      headOid,
      fetched: false,
      readOnly: true,
      cleanup: noop,
    };
  }

  let fetched = false;
  const localHit = git(repoRoot, ['cat-file', '-e', `${headOid}^{commit}`]);
  if (localHit.status !== 0) {
    const fetchRes = git(repoRoot, ['fetch', '--no-tags', remote, headOid]);
    if (fetchRes.status !== 0) {
      return {
        ok: false,
        code: 'SANDBOX_FETCH_FAILED',
        error: `git fetch ${remote} ${headOid} 失败: ${(fetchRes.stderr || fetchRes.stdout || '').trim().slice(0, 300)}`,
        repoDir,
        headOid,
        fetched: false,
        readOnly: true,
        cleanup: noop,
      };
    }
    const fetchHead = git(repoRoot, ['rev-parse', 'FETCH_HEAD']);
    const resolvedFetch = fetchHead.stdout.trim().toLowerCase();
    if (fetchHead.status !== 0 || resolvedFetch !== headOid) {
      return {
        ok: false,
        code: 'FETCH_HEAD_MISMATCH',
        error: `FETCH_HEAD 硬校验失败: expected=${headOid}, actual=${resolvedFetch || '<empty>'}`,
        repoDir,
        headOid,
        fetched: true,
        readOnly: true,
        cleanup: noop,
      };
    }
    fetched = true;
  }

  fs.mkdirSync(runDir, { recursive: true });
  if (fs.existsSync(repoDir)) {
    git(repoRoot, ['worktree', 'remove', '--force', repoDir]);
    fs.rmSync(repoDir, { recursive: true, force: true });
  }

  const addRes = git(repoRoot, ['worktree', 'add', '--detach', '--force', repoDir, headOid]);
  if (addRes.status !== 0) {
    return {
      ok: false,
      code: 'SANDBOX_WORKTREE_FAILED',
      error: `git worktree add --detach 失败: ${(addRes.stderr || addRes.stdout || '').trim().slice(0, 300)}`,
      repoDir,
      headOid,
      fetched,
      readOnly: true,
      cleanup: noop,
    };
  }

  const verifyHead = git(repoDir, ['rev-parse', 'HEAD']);
  const actualHead = verifyHead.stdout.trim().toLowerCase();
  const cleanup = () => {
    try { git(repoRoot, ['worktree', 'remove', '--force', repoDir]); } catch (_) {}
    try { fs.rmSync(repoDir, { recursive: true, force: true }); } catch (_) {}
    try { git(repoRoot, ['worktree', 'prune']); } catch (_) {}
  };

  if (verifyHead.status !== 0 || actualHead !== headOid) {
    cleanup();
    return {
      ok: false,
      code: 'SANDBOX_WORKTREE_FAILED',
      error: `物化后 worktree HEAD 失配: expected=${headOid}, actual=${actualHead || '<empty>'}`,
      repoDir,
      headOid,
      fetched,
      readOnly: true,
      cleanup: noop,
    };
  }

  return {
    ok: true,
    repoDir,
    headOid,
    fetched,
    readOnly: true,
    cleanup,
  };
}

/**
 * Build deterministic `meta/artifact-index.json` inside `workDir` for on-demand
 * read-only loading (excluding the `repo/` checkout tree itself).
 * @param {string} workDir
 * @returns {{ schema_version: string, artifacts: Array<{ path: string, bytes: number, lines: number, sha256: string }>, indexPath: string }}
 */
function buildArtifactIndex(workDir) {
  /** @type {Array<{ path: string, bytes: number, lines: number, sha256: string }>} */
  const artifacts = [];
  if (workDir && fs.existsSync(workDir)) {
    const entries = fs.readdirSync(workDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const full = path.join(workDir, ent.name);
      const buf = fs.readFileSync(full);
      const text = buf.toString('utf8');
      artifacts.push({
        path: ent.name,
        bytes: buf.length,
        lines: text ? text.split('\n').length : 0,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      });
    }
  }
  const metaDir = path.join(workDir, 'meta');
  fs.mkdirSync(metaDir, { recursive: true });
  const indexPath = path.join(metaDir, 'artifact-index.json');
  const payload = {
    schema_version: ARTIFACT_INDEX_SCHEMA,
    artifacts,
  };
  fs.writeFileSync(indexPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { ...payload, indexPath };
}

module.exports = {
  HEX40_RE,
  ARTIFACT_INDEX_SCHEMA,
  materializeHeadRepo,
  buildArtifactIndex,
  execFileSync,
};
