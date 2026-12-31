// @ts-check
'use strict';

/**
 * Centralized trusted base-branch loader for `loopx-workflow.config.json`
 * and base-branch repository files (e.g. `.github/workflows/proof-freshness.yml`).
 *
 * Prevents untrusted PR checkouts from tampering with authorization, review,
 * merge, and branch-protection policy.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { discoverBaseRef } = require('../paths');

const CONFIG_REL_PATH = 'loopx-workflow.config.json';
const SAFE_REF_RE = /^[A-Za-z0-9._/-]+$/;

/** @param {string} raw @returns {boolean} */
function isValidGitRef(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || !SAFE_REF_RE.test(s)) return false;
  if (s.startsWith('-') || s.startsWith('/') || s.endsWith('/') || s.endsWith('.')) return false;
  if (s.includes('..') || s.includes('//') || s.includes('@{')) return false;
  if (s.split('/').some((seg) => !seg || seg === '.' || seg.endsWith('.lock'))) return false;
  return true;
}

/** @param {string} raw @returns {string} */
function stripRefPrefix(raw) {
  return String(raw || '')
    .trim()
    .replace(/^refs\/remotes\/origin\//, '')
    .replace(/^origin\//, '')
    .replace(/^refs\/heads\//, '');
}

/** @param {string} root @param {string[]} args @returns {{ ok: boolean, stdout: string }} */
function gitExec(root, args) {
  try {
    const out = execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return { ok: true, stdout: String(out || '') };
  } catch (_) {
    return { ok: false, stdout: '' };
  }
}

/** @param {string} root @param {string} ref @returns {string} */
function resolveCommitOid(root, ref) {
  if (!isValidGitRef(ref)) return '';
  const r = gitExec(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  return r.ok ? r.stdout.trim().toLowerCase() : '';
}

/** @param {string} root @returns {boolean} */
function hasOriginRemote(root) {
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master']) {
    if (resolveCommitOid(root, ref)) return true;
  }
  return false;
}

/** @param {string} root @returns {{ ok: boolean, config: any, found: boolean, source: string, ref: string, error: string }} */
function readWorktreeConfig(root) {
  const file = path.join(root, CONFIG_REL_PATH);
  if (!fs.existsSync(file)) {
    return { ok: true, found: false, config: null, source: 'worktree', ref: '', error: '' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, found: true, config: null, source: 'worktree', ref: '', error: `配置不是合法 JSON 对象: ${file}` };
    }
    return { ok: true, found: true, config: parsed, source: 'worktree', ref: '', error: '' };
  } catch (_) {
    return { ok: false, found: true, config: null, source: 'worktree', ref: '', error: `配置不是合法 JSON 对象: ${file}` };
  }
}

/**
 * Resolve the trusted base ref for a repository.
 * @param {string} projectRoot
 * @param {{ baseRef?: string }} [opts]
 * @returns {{ ok: boolean, mode: 'git'|'worktree'|'bootstrap'|'none', ref: string, oid: string, remote: boolean, error: string }}
 */
function resolveTrustedBaseRef(projectRoot, opts = {}) {
  const root = path.resolve(projectRoot || process.cwd());
  const requested = String((opts && opts.baseRef) || '').trim();
  if (requested && !isValidGitRef(requested)) {
    return { ok: false, mode: 'none', ref: '', oid: '', remote: false, error: `非法基线分支引用: ${requested}` };
  }
  if (!gitExec(root, ['rev-parse', '--git-dir']).ok) {
    if (requested) {
      return { ok: false, mode: 'none', ref: '', oid: '', remote: false, error: `当前目录不是 Git 仓库，无法解析可信基线 ${requested}` };
    }
    return { ok: true, mode: 'worktree', ref: '', oid: '', remote: false, error: '' };
  }

  const originPresent = hasOriginRemote(root);
  if (requested) {
    const branch = stripRefPrefix(requested);
    if (!isValidGitRef(branch)) {
      return { ok: false, mode: 'none', ref: '', oid: '', remote: false, error: `非法基线分支引用: ${requested}` };
    }
    const remoteRef = requested.startsWith('origin/') || requested.startsWith('refs/remotes/origin/')
      ? requested
      : `origin/${branch}`;
    const remoteOid = resolveCommitOid(root, remoteRef);
    if (remoteOid) {
      return { ok: true, mode: 'git', ref: remoteRef, oid: remoteOid, remote: true, error: '' };
    }
    if (originPresent) {
      return {
        ok: false, mode: 'none', ref: '', oid: '', remote: true,
        error: `无法解析可信远程基线 ${remoteRef}；请先执行 git fetch origin ${branch}`,
      };
    }
    const localRef = `refs/heads/${branch}`;
    const localOid = resolveCommitOid(root, localRef);
    if (localOid) {
      return { ok: true, mode: 'git', ref: branch, oid: localOid, remote: false, error: '' };
    }
    if (branch === 'main') {
      const masterOid = resolveCommitOid(root, 'refs/heads/master');
      const headOid = resolveCommitOid(root, 'HEAD');
      if (masterOid && headOid && headOid === masterOid) {
        return { ok: true, mode: 'git', ref: 'master', oid: masterOid, remote: false, error: '' };
      }
    }
    if (!resolveCommitOid(root, 'HEAD')) {
      return { ok: true, mode: 'bootstrap', ref: '', oid: '', remote: false, error: '' };
    }
    return {
      ok: false, mode: 'none', ref: '', oid: '', remote: false,
      error: `无法解析可信基线分支 ${branch}（不存在本地分支或 origin/${branch}）`,
    };
  }

  try {
    const discovered = discoverBaseRef(root);
    const oid = resolveCommitOid(root, discovered);
    if (oid) return { ok: true, mode: 'git', ref: discovered, oid, remote: true, error: '' };
  } catch (_) {}

  if (originPresent) {
    return {
      ok: false, mode: 'none', ref: '', oid: '', remote: true,
      error: '无法解析远程默认基线（origin/HEAD、origin/main、origin/master 均不存在）；请先执行 git fetch origin',
    };
  }

  for (const local of ['main', 'master']) {
    const oid = resolveCommitOid(root, `refs/heads/${local}`);
    if (oid) return { ok: true, mode: 'git', ref: local, oid, remote: false, error: '' };
  }
  if (!resolveCommitOid(root, 'HEAD')) {
    return { ok: true, mode: 'bootstrap', ref: '', oid: '', remote: false, error: '' };
  }
  return {
    ok: false, mode: 'none', ref: '', oid: '', remote: false,
    error: '无法解析可信默认基线（无 origin/* 且无本地 main/master 分支）',
  };
}

/**
 * Read `loopx-workflow.config.json` strictly from the resolved trusted base branch.
 * @param {string} projectRoot
 * @param {{ baseRef?: string, allowWorktree?: boolean, strict?: boolean, resolved?: any }} [opts]
 * @returns {{ ok: boolean, found: boolean, config: any, source: string, ref: string, error: string }}
 */
function readTrustedConfig(projectRoot, opts = {}) {
  const root = path.resolve(projectRoot || process.cwd());
  if (opts && opts.allowWorktree) return readWorktreeConfig(root);

  const resolved = (opts && opts.resolved) || resolveTrustedBaseRef(root, opts);
  if (!resolved.ok) {
    return { ok: false, found: false, config: null, source: 'none', ref: '', error: resolved.error };
  }
  if (resolved.mode === 'worktree' || resolved.mode === 'bootstrap') {
    return readWorktreeConfig(root);
  }

  const shown = gitExec(root, ['show', `${resolved.ref}:${CONFIG_REL_PATH}`]);
  if (shown.ok) {
    try {
      const parsed = JSON.parse(shown.stdout);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          ok: false, found: true, config: null, source: 'git', ref: resolved.ref,
          error: `可信基线 ${resolved.ref}:${CONFIG_REL_PATH} 不是合法 JSON 对象`,
        };
      }
      return { ok: true, found: true, config: parsed, source: 'git', ref: resolved.ref, error: '' };
    } catch (_) {
      return {
        ok: false, found: true, config: null, source: 'git', ref: resolved.ref,
        error: `可信基线 ${resolved.ref}:${CONFIG_REL_PATH} JSON 解析失败`,
      };
    }
  }

  // Config file is absent on the resolved base ref.
  // Never fall back to an untrusted PR branch; only allow uncommitted worktree
  // config when HEAD is verified at the exact base ref commit (bootstrap / offline fixtures).
  const headOid = resolveCommitOid(root, 'HEAD');
  const localBootstrap = !resolved.remote
    && !gitExec(root, ['cat-file', '-e', `HEAD:${CONFIG_REL_PATH}`]).ok;
  if (!(opts && opts.strict) && ((headOid && headOid === resolved.oid) || localBootstrap)) {
    const wt = readWorktreeConfig(root);
    if (wt.found) return wt;
  }
  return { ok: true, found: false, config: null, source: 'git', ref: resolved.ref, error: '' };
}

/**
 * Check whether a repository file exists on the trusted base branch via `git cat-file -e`.
 * @param {string} projectRoot
 * @param {string} relPath
 * @param {{ baseRef?: string, resolved?: any }} [opts]
 * @returns {boolean}
 */
function trustedFileExists(projectRoot, relPath, opts = {}) {
  const root = path.resolve(projectRoot || process.cwd());
  const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel) return false;
  const resolved = (opts && opts.resolved) || resolveTrustedBaseRef(root, opts);
  if (!resolved.ok) return false;
  if (resolved.mode === 'worktree' || resolved.mode === 'bootstrap') {
    return fs.existsSync(path.join(root, rel));
  }
  if (gitExec(root, ['cat-file', '-e', `${resolved.ref}:${rel}`]).ok) return true;
  if (!resolved.remote && resolved.oid && resolveCommitOid(root, 'HEAD') === resolved.oid) {
    return fs.existsSync(path.join(root, rel));
  }
  return false;
}

module.exports = {
  CONFIG_REL_PATH,
  isValidGitRef,
  resolveTrustedBaseRef,
  readTrustedConfig,
  trustedFileExists,
};
