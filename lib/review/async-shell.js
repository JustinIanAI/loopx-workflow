// @ts-check
'use strict';

/**
 * async-shell — Non-blocking subprocess execution, bounded concurrency, and
 * pre-fetched review context helpers shared by gh adapter & review pipeline.
 */
const { execFile } = require('node:child_process');
const { validateEvidenceCommand } = require('./evidence-runner');

const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 4;
const HEX40 = /^[0-9a-f]{40}$/i;

/**
 * Non-blocking equivalent of `sh` (`spawnSync`), returning the same result shape
 * `{ status, stdout, stderr, error, signal }` without rejecting on non-zero exit.
 * @param {string} bin
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [input]
 * @param {string} [cwd]
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, error?: Error, signal: NodeJS.Signals | null }>}
 */
function shAsync(bin, args, timeoutMs, env, input, cwd) {
  return new Promise((resolve) => {
    /** @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const opts = {
      encoding: 'utf8',
      maxBuffer: DEFAULT_MAX_BUFFER,
      timeout: timeoutMs || 120000,
      ...(env ? { env } : {}),
      ...(cwd ? { cwd } : {}),
    };
    const child = execFile(bin, args, opts, (err, stdout, stderr) => {
      const out = String(stdout || '');
      const errOut = String(stderr || '');
      if (!err) {
        resolve({ status: 0, stdout: out, stderr: errOut, signal: null });
        return;
      }
      const anyErr = /** @type {any} */ (err);
      const numericCode = typeof anyErr.code === 'number' ? anyErr.code : null;
      const signal = anyErr.signal || null;
      resolve({
        status: numericCode,
        stdout: out,
        stderr: errOut,
        ...(numericCode === null ? { error: err } : {}),
        signal,
      });
    });
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(String(input));
    }
  });
}

/**
 * Run an async worker over `items` with bounded concurrency, preserving order.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const limit = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_CONCURRENCY;
  const workerCount = Math.min(limit, list.length);
  /** @type {R[]} */
  const results = new Array(list.length);
  let nextIndex = 0;
  async function runWorker() {
    while (nextIndex < list.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(list[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * Async counterpart of `GhClient.prototype.tryExec`.
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, execGhImpl?: Function | null }} client
 * @param {string} bin
 * @param {string[]} args
 * @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts]
 * @returns {Promise<{ ok: boolean, status: number, stdout: string, stderr: string }>}
 */
async function tryExecGhAsync(client, bin, args, opts = {}) {
  if (client.execGhImpl) {
    try {
      const r = await client.execGhImpl(args, opts);
      return { ok: true, status: 0, stdout: String((r && r.stdout) || ''), stderr: '' };
    } catch (err) {
      const anyErr = /** @type {any} */ (err);
      return {
        ok: false,
        status: typeof anyErr.status === 'number' ? anyErr.status : 1,
        stdout: String((anyErr && anyErr.stdout) || ''),
        stderr: String((anyErr && (anyErr.stderr || anyErr.message)) || ''),
      };
    }
  }
  const r = await shAsync(
    bin,
    args,
    opts.timeout || 30000,
    opts.env || client.env,
    opts.input,
    opts.cwd || client.cwd,
  );
  if (r.status === 0 && !r.error) {
    return { ok: true, status: 0, stdout: r.stdout, stderr: '' };
  }
  return {
    ok: false,
    status: typeof r.status === 'number' ? r.status : 1,
    stdout: r.stdout,
    stderr: r.stderr || (r.error && r.error.message) || '',
  };
}

/**
 * @param {string} repoRoot
 * @param {string[]} args
 * @param {number} [timeout]
 */
function defaultGitExecAsync(repoRoot, args, timeout = 30000) {
  return shAsync(
    'git',
    ['-C', repoRoot, ...args],
    timeout,
    { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  );
}

/**
 * Async counterpart of `resolvePrDiff`: checks non-shallow local git object store
 * without blocking the event loop, falling back fail-closed to `fetchRemoteDiff()`.
 * @param {{ repoRoot: string, baseOid?: string, headOid?: string,
 *           fetchRemoteDiff: () => Promise<string> | string, gitExecAsync?: Function }} opts
 * @returns {Promise<{ diff: string, diff_source: 'local_git'|'gh_pr_diff', fallback_reason?: string }>}
 */
async function resolvePrDiffAsync({ repoRoot, baseOid, headOid, fetchRemoteDiff, gitExecAsync = defaultGitExecAsync }) {
  const base = String(baseOid || '').trim().toLowerCase();
  const head = String(headOid || '').trim().toLowerCase();
  /** @param {string} reason @returns {Promise<{ diff: string, diff_source: 'gh_pr_diff', fallback_reason: string }>} */
  const fallback = async (reason) => ({
    diff: String((await fetchRemoteDiff()) || ''),
    diff_source: 'gh_pr_diff',
    fallback_reason: reason,
  });
  if (!repoRoot || !HEX40.test(base) || !HEX40.test(head)) return fallback('missing_exact_oids');
  const shallow = await gitExecAsync(repoRoot, ['rev-parse', '--is-shallow-repository']);
  if (!shallow || shallow.status !== 0 || String(shallow.stdout || '').trim() !== 'false') {
    return fallback('shallow_or_unknown_repository');
  }
  const [bChk, hChk] = await Promise.all([
    gitExecAsync(repoRoot, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]),
    gitExecAsync(repoRoot, ['rev-parse', '--verify', '--quiet', `${head}^{commit}`]),
  ]);
  if (!bChk || bChk.status !== 0 || String(bChk.stdout || '').trim().toLowerCase() !== base) {
    return fallback('missing_base_commit');
  }
  if (!hChk || hChk.status !== 0 || String(hChk.stdout || '').trim().toLowerCase() !== head) {
    return fallback('missing_head_commit');
  }
  const mb = await gitExecAsync(repoRoot, ['merge-base', base, head]);
  if (!mb || mb.status !== 0 || !HEX40.test(String(mb.stdout || '').trim())) {
    return fallback('merge_base_unavailable');
  }
  const diff = await gitExecAsync(repoRoot, [
    '-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'color.diff=never',
    'diff', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
    `${base}...${head}`,
  ], 60000);
  if (!diff || diff.status !== 0) return fallback('local_git_diff_failed');
  const text = String(diff.stdout || '');
  if (text.trim().length > 0) {
    const headers = text.split('\n').filter((l) => l.startsWith('diff --git '));
    if (!headers.length || headers.some((h) => !/^diff --git a\/.+? b\/.+$/.test(h))) {
      return fallback('unparseable_local_diff');
    }
  }
  return { diff: text, diff_source: 'local_git' };
}

/**
 * Execute allowlisted read-only evidence commands concurrently with bounded
 * concurrency and no shell interpretation, preserving input order and exact
 * markdown formatting. Rejected commands are never executed (`[BLOCKED]`).
 * @param {any[]} evidenceCommands
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, concurrency?: number }} [opts]
 * @returns {Promise<string>}
 */
async function runEvidenceCommandsAsync(evidenceCommands, opts = {}) {
  const cmds = (Array.isArray(evidenceCommands) ? evidenceCommands : [])
    .filter((c) => typeof c === 'string' && c.trim());
  const timeout = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 120000;
  const concurrency = typeof opts.concurrency === 'number' && opts.concurrency > 0
    ? opts.concurrency : DEFAULT_CONCURRENCY;
  const parts = await runWithConcurrency(cmds, concurrency, async (cmd) => {
    const label = cmd.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim();
    const check = validateEvidenceCommand(cmd);
    if (!check.ok || !check.bin || !check.args) {
      return `### \`${label}\`\n\n\`\`\`\n[BLOCKED] disallowed evidence command: ${check.reason}\n\`\`\``;
    }
    const r = await shAsync(check.bin, check.args, timeout, opts.env, undefined, opts.cwd);
    const out = String((r && r.stdout) || '').trim();
    return `### \`${label}\`\n\n\`\`\`\n${out.slice(0, 6000) || '(no output)'}\n\`\`\``;
  });
  return parts.join('\n\n');
}

/**
 * Extract authorized PR comment bodies via `auth.authorizedPrCommentRows`, reusing
 * pre-fetched `snap.pr.comments` when available without bypassing author verification.
 * @param {any} snap @param {any} auth @param {any} ctx @param {number|string} pr
 * @returns {string[] | null}
 */
function commentBodiesFromSnap(snap, auth, ctx, pr) {
  try {
    const p = snap && snap.pr ? snap.pr : null;
    const opts = p && Array.isArray(p.comments)
      ? { comments: p.comments, prAuthor: p.author && p.author.login ? String(p.author.login) : '' }
      : undefined;
    const c = typeof auth.authorizedPrCommentRows === 'function'
      ? auth.authorizedPrCommentRows(ctx, pr, opts)
      : auth.prComments(ctx, pr);
    return c && c.ok ? c.bodies : null;
  } catch (_) {
    return null;
  }
}

/**
 * Build pre-fetched PR snapshot + exact-HEAD check-runs payload for in-process
 * `authentic-review.js` invocation from `review.js`.
 * @param {number|string} pr @param {string} repo @param {any} snap @param {any[] | null} ciRuns
 */
function buildPrefetchedReviewContext(pr, repo, snap, ciRuns) {
  const p = snap && snap.pr ? snap.pr : null;
  return {
    pr: Number(pr),
    repo: String(repo || ''),
    head: p && p.headRefOid ? {
      headRefOid: String(p.headRefOid),
      headRefName: String(p.headRefName || ''),
      changedFiles: Array.isArray(p.files) ? p.files.length : undefined,
      comments: Array.isArray(p.comments) ? p.comments : [],
      ...(p.author ? { author: p.author } : {}),
    } : null,
    checkRuns: Array.isArray(ciRuns) ? ciRuns : null,
  };
}

/**
 * Resolve initial PR head + exact-HEAD check-runs for `authentic-review.js`,
 * reusing valid `opts.prefetched` when invoked by `review.js` and falling back
 * to live `gh` calls when invoked directly from the CLI.
 * @param {any} opts @param {{ pr?: any, repo?: string }} o @param {NodeJS.ProcessEnv} runEnv
 * @param {{ prView: Function }} packetMod @param {Function} shFn
 */
function resolveStandaloneStartContext(opts, o, runEnv, packetMod, shFn) {
  const pf = opts && opts.prefetched && typeof opts.prefetched === 'object' ? opts.prefetched : null;
  const matched = Boolean(pf && Number(pf.pr) === Number(o.pr) && String(pf.repo || '') === String(o.repo || ''));
  const pfHead = matched && pf.head && typeof pf.head === 'object' && pf.head.headRefOid ? pf.head : null;
  const head = pfHead || packetMod.prView(o.repo, o.pr, runEnv);
  const headOid = head.headRefOid;
  const pfRuns = matched && Array.isArray(pf.checkRuns) ? pf.checkRuns : null;
  const checksRun = pfRuns
    ? { status: 0, stdout: JSON.stringify([{ total_count: pfRuns.length, check_runs: pfRuns }]), stderr: '' }
    : shFn('gh', ['api', '--paginate', '--slurp', `repos/${o.repo}/commits/${headOid}/check-runs?per_page=100`], undefined, runEnv);
  return { head, headOid, checksRun };
}

module.exports = {
  DEFAULT_CONCURRENCY,
  shAsync,
  runWithConcurrency,
  tryExecGhAsync,
  resolvePrDiffAsync,
  runEvidenceCommandsAsync,
  commentBodiesFromSnap,
  buildPrefetchedReviewContext,
  resolveStandaloneStartContext,
};
