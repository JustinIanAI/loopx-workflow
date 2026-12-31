// @ts-check
'use strict';

/**
 * Shared short-TTL cache for passing Gate2 branch protection verdicts.
 * Stored under `<git-common-dir>/loopx-cache/branch-protection.json` so both
 * `loopx-flow doctor` and `loopx-flow merge` (including linked worktrees) share
 * passing verdicts without repeating GitHub API round trips.
 *
 * Guardrail: NEVER caches failed (`ok: false`), unauthenticated, or API-error
 * results. Bypassed when `LOOPX_DOCTOR_CACHE=off` or `LOOPX_BP_CACHE=off`.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BP_CACHE_SCHEMA = 'loopx_branch_protection_cache_v1';
const CHECK_SCHEMA = 'branch_protection_check_v0';
const DEFAULT_BP_CACHE_TTL_MS = 300 * 1000;

/** @param {NodeJS.ProcessEnv} [env] */
function isCacheDisabled(env = process.env) {
  return env.LOOPX_DOCTOR_CACHE === 'off' || env.LOOPX_BP_CACHE === 'off';
}

/** @param {NodeJS.ProcessEnv} [env] */
function resolveTtlMs(env = process.env) {
  const raw = env.LOOPX_BP_CACHE_TTL_MS || env.LOOPX_DOCTOR_CACHE_TTL_MS || DEFAULT_BP_CACHE_TTL_MS;
  const ttl = Number(raw);
  return Number.isFinite(ttl) && ttl > 0 ? ttl : 0;
}

/** @param {string} file */
function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (_) {
    return 'missing';
  }
}

/** @param {string} projectRoot @returns {string | null} */
function resolveCachePath(projectRoot) {
  try {
    const rel = execFileSync('git', ['-C', projectRoot, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    if (!rel) return null;
    const commonDir = path.isAbsolute(rel) ? rel : path.resolve(projectRoot, rel);
    return path.join(commonDir, 'loopx-cache', 'branch-protection.json');
  } catch (_) {
    return null;
  }
}

/**
 * Content fingerprint of every input that affects a branch protection verdict.
 * @param {{
 *   projectRoot: string,
 *   workflowRoot?: string,
 *   branch: string,
 *   mode: string,
 *   repo: string,
 *   config?: any,
 *   customChecks?: string[],
 *   requireProofFreshness: boolean,
 * }} input
 */
function computeFingerprint(input) {
  const wfRoot = path.resolve(input.workflowRoot || path.join(__dirname, '../..'));
  const cfgObj = input.config ? JSON.stringify(input.config) : 'none';
  const cfgDisk = sha256File(path.join(input.projectRoot, 'loopx-workflow.config.json'));
  const bpMod = sha256File(path.join(wfRoot, 'lib', 'workflows', 'branch-protection.js'));
  const parts = [
    `schema:${BP_CACHE_SCHEMA}`,
    `repo:${input.repo}`,
    `branch:${input.branch}`,
    `mode:${input.mode}`,
    `config-trusted:${crypto.createHash('sha256').update(cfgObj).digest('hex')}`,
    `config-disk:${cfgDisk}`,
    `checks:${JSON.stringify(input.customChecks || [])}`,
    `proof-freshness:${input.requireProofFreshness ? '1' : '0'}`,
    `branch-protection:${bpMod}`,
  ];
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
}

/** @param {string} file */
function readStore(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.schema_version === BP_CACHE_SCHEMA && parsed.entries && typeof parsed.entries === 'object') {
      return parsed;
    }
  } catch (_) {}
  return null;
}

/**
 * @param {string} projectRoot
 * @param {string} fingerprint
 * @param {NodeJS.ProcessEnv} [env]
 */
function readCachedVerdict(projectRoot, fingerprint, env = process.env) {
  if (!fingerprint || isCacheDisabled(env)) return { hit: false, outcome: null };
  const ttl = resolveTtlMs(env);
  if (!(ttl > 0)) return { hit: false, outcome: null };
  const file = resolveCachePath(projectRoot);
  if (!file) return { hit: false, outcome: null };
  const store = readStore(file);
  if (!store) return { hit: false, outcome: null };
  const entry = store.entries[fingerprint];
  if (!entry || entry.ok !== true || !entry.result || entry.result.ok !== true) {
    return { hit: false, outcome: null };
  }
  if (entry.result.schema_version !== CHECK_SCHEMA) return { hit: false, outcome: null };
  const age = Date.now() - Number(entry.created_at || 0);
  if (age < 0 || age > ttl) return { hit: false, outcome: null };
  const result = entry.result;
  return {
    hit: true,
    outcome: {
      ok: true,
      exitCode: 0,
      status: 0,
      result,
      stdout: JSON.stringify(result),
      stderr: '',
      error: '',
      cached: true,
    },
  };
}

/**
 * Persist a passing branch protection verdict only. Never writes failed results.
 * @param {string} projectRoot
 * @param {string} fingerprint
 * @param {any} outcome
 * @param {NodeJS.ProcessEnv} [env]
 */
function writeCachedVerdict(projectRoot, fingerprint, outcome, env = process.env) {
  if (!fingerprint || isCacheDisabled(env)) return false;
  if (!outcome || outcome.ok !== true || !outcome.result || outcome.result.ok !== true) return false;
  if (outcome.result.schema_version !== CHECK_SCHEMA) return false;
  const ttl = resolveTtlMs(env);
  if (!(ttl > 0)) return false;
  const file = resolveCachePath(projectRoot);
  if (!file) return false;
  try {
    const now = Date.now();
    const existing = readStore(file);
    /** @type {Record<string, any>} */
    const entries = {};
    if (existing) {
      for (const [k, v] of Object.entries(existing.entries)) {
        if (v && v.ok === true && now - Number(v.created_at || 0) <= ttl) entries[k] = v;
      }
    }
    entries[fingerprint] = { created_at: now, ok: true, result: outcome.result };
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.branch-protection.${process.pid}.${now}.tmp`);
    fs.writeFileSync(tmp, `${JSON.stringify({ schema_version: BP_CACHE_SCHEMA, entries }, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch (_) {
    return false;
  }
}

/** @param {string} projectRoot */
function invalidateCache(projectRoot) {
  const file = resolveCachePath(projectRoot);
  if (!file) return;
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (_) {}
}

module.exports = {
  BP_CACHE_SCHEMA,
  DEFAULT_BP_CACHE_TTL_MS,
  isCacheDisabled,
  resolveCachePath,
  computeFingerprint,
  readCachedVerdict,
  writeCachedVerdict,
  invalidateCache,
};
