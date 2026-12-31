#!/usr/bin/env node
// Discover tests/unit/**/*.test.js in stable UTF-8 order and run them with
// node --test. A directory argument, when present and not a flag, overrides
// the scan root; every remaining argument is passed through to node --test.
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hermetic = require('../tests/unit/helpers/hermetic-repo.js');
const { testsForChangedFiles, globMatches, VERIFY_TREE_NODES } = require('../lib/domain/verify-tree.js');
const { isDocOnlyRef } = require('../lib/workflows/gate-cache.js');

export const TIERS = Object.freeze(['quick', 'premerge', 'full']);
// ADR-0034 D1: per-runner and global parallel budgets. A single runner may use
// at most 6 workers (2 for the heavy verification-harness bucket); the machine
// as a whole admits at most 10 concurrent runners via `.loopx/tmp/test-slots/`.
export const MAX_RUNNER_JOBS = 6;
export const MAX_HARNESS_JOBS = 2;
export const MAX_GLOBAL_SLOTS = 10;

export function defaultUnitRoot() {
  return fileURLToPath(new URL('../tests/unit/', import.meta.url));
}

function compareUtf8(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function isHelpersDir(entry) {
  return entry.isDirectory() && entry.name === 'helpers';
}

// rootDir is the unit-test root (normally <repo>/tests/unit). Returns absolute
// paths sorted by their POSIX relative path in UTF-8 byte order.
export function discoverUnitTests(rootDir) {
  const root = path.resolve(rootDir);
  const relativePaths = [];

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (isHelpersDir(entry)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith('.test.js')) {
        relativePaths.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  }

  walk(root);
  relativePaths.sort(compareUtf8);
  return relativePaths.map((rel) => path.join(root, ...rel.split('/')));
}

export function parseRunnerArgs(argv, fallbackRoot = defaultUnitRoot()) {
  const extraArgs = [];
  const explicitFiles = [];
  let rootDir = fallbackRoot;
  let rootSet = false;
  let tier = '';
  let fromGitDiff = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tier' || arg.startsWith('--tier=')) {
      tier = arg === '--tier' ? String(argv[++i] || '') : arg.slice('--tier='.length);
      if (!TIERS.includes(tier)) {
        throw new Error(`run-unit-tests: --tier must be one of ${TIERS.join('|')} (got "${tier}")`);
      }
      continue;
    }
    if (arg === '--from-git-diff') { fromGitDiff = true; continue; }
    if (!arg.startsWith('-')) {
      const candidate = path.resolve(arg);
      if (fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          explicitFiles.push(candidate);
          continue;
        }
        if (stat.isDirectory() && !rootSet && explicitFiles.length === 0) {
          rootDir = candidate;
          rootSet = true;
          continue;
        }
      }
    }
    extraArgs.push(arg);
  }
  return { rootDir, extraArgs, explicitFiles, tier, fromGitDiff };
}

/**
 * Changed files for `--from-git-diff`: committed diff against the remote default
 * base plus staged and unstaged worktree edits, deduplicated and repo-relative.
 *
 * @param {string} repoRoot
 * @returns {string[]}
 */
export function changedFilesFromGit(repoRoot) {
  /** @type {string[]} */
  const out = [];
  const run = (args) => {
    try {
      return execFileSync('git', ['-C', repoRoot, ...args], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).split('\n').map((s) => s.trim()).filter(Boolean);
    } catch { return []; }
  };
  let base = '';
  try {
    base = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', 'origin/HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { base = ''; }
  if (!base) {
    try {
      base = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', 'origin/main'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch { base = ''; }
  }
  if (base) out.push(...run(['diff', '--name-only', `${base}...HEAD`]));
  out.push(...run(['diff', '--name-only', '--cached']));
  out.push(...run(['diff', '--name-only']));
  out.push(...run(['ls-files', '--others', '--exclude-standard']));
  return [...new Set(out)].sort();
}

/**
 * Expand `optional_unit_test_globs` for the affected surfaces against files that
 * actually exist on disk. A pattern for a not-yet-created ADR test therefore
 * contributes nothing (no `node --test` missing-file error) and starts applying
 * automatically once the file lands.
 *
 * @param {string[]} surfaces
 * @param {string} repoRoot
 * @returns {string[]} absolute test paths
 */
export function expandOptionalTestGlobs(surfaces, repoRoot) {
  const unitDir = path.join(repoRoot, 'tests', 'unit');
  let names = [];
  try { names = fs.readdirSync(unitDir); } catch { return []; }
  const selected = new Set(surfaces || []);
  const out = [];
  const seen = new Set();
  for (const node of VERIFY_TREE_NODES) {
    if (!selected.has(node.id)) continue;
    for (const pattern of node.optional_unit_test_globs || []) {
      for (const name of names) {
        const rel = `tests/unit/${name}`;
        if (!globMatches(pattern, rel)) continue;
        const abs = path.join(unitDir, name);
        if (!fs.existsSync(abs) || seen.has(abs)) continue;
        seen.add(abs);
        out.push(abs);
      }
    }
  }
  return out.sort(compareUtf8);
}

/**
 * Map a changed-file set to the unit tests owned by the affected VerifyTree
 * surfaces, restricted to files that actually exist on disk.
 *
 * @param {string[]} changedFiles
 * @param {string} repoRoot
 * @returns {{ files: string[], surfaces: string[] }}
 */
export function selectTestsForChanges(changedFiles, repoRoot) {
  const mapped = testsForChangedFiles(changedFiles, VERIFY_TREE_NODES);
  const files = mapped.tests
    .map((rel) => path.join(repoRoot, ...rel.split('/')))
    .filter((abs) => fs.existsSync(abs));
  for (const abs of expandOptionalTestGlobs(mapped.surfaces, repoRoot)) {
    if (!files.includes(abs)) files.push(abs);
  }
  return { files, surfaces: mapped.surfaces };
}

/**
 * @param {string} slotsDir
 * @param {number} [maxGlobal]
 * @param {number} [timeoutMs]
 * @returns {string | null} the acquired slot file, or null when proceeding unslotted
 */
export function acquireGlobalSlot(slotsDir, maxGlobal = MAX_GLOBAL_SLOTS, timeoutMs = 60000) {
  try { fs.mkdirSync(slotsDir, { recursive: true }); } catch { return null; }
  const started = Date.now();
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    reapStaleSlots(slotsDir);
    let used = 0;
    try { used = fs.readdirSync(slotsDir).filter((n) => n.endsWith('.slot')).length; } catch { used = 0; }
    if (used < maxGlobal) {
      const file = path.join(slotsDir, `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.slot`);
      try {
        fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
        return file;
      } catch { /* race: retry */ }
    }
    if (Date.now() - started > timeoutMs) return null;
    Atomics.wait(sleepBuf, 0, 0, 100);
  }
}

/** @param {string} slotsDir */
function reapStaleSlots(slotsDir) {
  let names = [];
  try { names = fs.readdirSync(slotsDir); } catch { return; }
  for (const name of names) {
    if (!name.endsWith('.slot')) continue;
    const full = path.join(slotsDir, name);
    const pid = Number(name.split('-')[0]);
    let alive = true;
    if (!Number.isInteger(pid) || pid <= 0) alive = false;
    else {
      try { process.kill(pid, 0); } catch (err) { alive = Boolean(err && err.code === 'EPERM'); }
    }
    if (!alive) { try { fs.rmSync(full, { force: true }); } catch { /* ignore */ } }
  }
}

/** @param {string | null} file */
export function releaseGlobalSlot(file) {
  if (!file) return;
  try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
}


// `node --test` picks its default reporter by Node major version, and the
// shape differs when stdout is a pipe rather than a TTY (Node 22 emits TAP:
// `# fail 0`; newer majors emit spec: `ℹ fail 0`). Callers that assert on
// runner output need one stable contract, so pin TAP unless the caller asked
// for a specific reporter. The pin is forwarded to every `node --test`
// invocation the runner plans, including both concurrent buckets created by
// planParallelBatches. The buckets are not merged: run-parallel-buckets.mjs
// writes each bucket's TAP document in turn, so the output carries two
// independent `# fail` summary lines rather than one combined summary.
export function resolveTestReporterArgs(extraArgs = []) {
  const explicit = extraArgs.some(
    (arg) => arg === '--test-reporter' || arg.startsWith('--test-reporter='),
  );
  return explicit ? [] : ['--test-reporter=tap'];
}

// Isolate the heavy verification-harness-* files into their own bucket when
// the rest of the parallel suite can run alongside them: the harness fixtures
// no longer trail the critical path, and they get a smaller concurrency budget
// of their own. Returns buckets: false when a single bucket is warranted
// (one class is empty, or there are too few jobs for a split to pay off).
export function planParallelBatches(files, totalJobs) {
  const harnessFiles = files.filter((f) => path.basename(f).startsWith('verification-harness'));
  const otherFiles = files.filter((f) => !path.basename(f).startsWith('verification-harness'));
  const buckets = harnessFiles.length > 0 && otherFiles.length > 0 && totalJobs >= 4;
  const harnessJobs = Math.min(
    harnessFiles.length,
    Math.max(2, Math.floor(totalJobs / 2)),
    MAX_HARNESS_JOBS,
  );
  const otherJobs = Math.max(1, totalJobs - harnessJobs);
  return { buckets, totalJobs, harnessJobs, otherJobs, harnessFiles, otherFiles, files };
}

export function loadSerialOnlySet(rootDir) {
  const listPath = path.join(path.resolve(rootDir), 'serial-only.list');
  if (!fs.existsSync(listPath)) return new Set();
  return new Set(
    fs.readFileSync(listPath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#')),
  );
}

/**
 * Resolve which unit tests `--tier quick` must run for a changed-file set.
 *
 * Fail-safe rule (P2-6): an empty surface mapping is only a legitimate no-op
 * when *every* changed file is pure documentation. If any changed file is
 * executable (`!isDocOnlyRef`) but no owned test was selected — e.g.
 * `scripts/lint-runner.js`, `package-lock.json`, `.github/**`,
 * `skills\/**\/*.md` — fall back to the full unit suite instead of silently
 * exiting 0.
 *
 * @param {string[]} changedFiles
 * @param {string} repoRoot
 * @param {string} rootDir
 * @returns {{ skip: boolean, fallback: boolean, files: string[], surfaces: string[], executableCount: number }}
 */
export function selectQuickTests(changedFiles, repoRoot, rootDir) {
  const selected = selectTestsForChanges(changedFiles, repoRoot);
  if (selected.files.length > 0) {
    return { skip: false, fallback: false, files: selected.files, surfaces: selected.surfaces, executableCount: 0 };
  }
  const executable = (changedFiles || []).filter((f) => !isDocOnlyRef(f));
  if (executable.length === 0) {
    return { skip: true, fallback: false, files: [], surfaces: selected.surfaces, executableCount: 0 };
  }
  return {
    skip: false,
    fallback: true,
    files: discoverUnitTests(rootDir),
    surfaces: selected.surfaces,
    executableCount: executable.length,
  };
}

export function runUnitTests(rootDir, extraArgs = [], options = {}) {
  const explicitFiles = Array.isArray(options.explicitFiles) ? options.explicitFiles : [];
  const stderr = options.stderr || process.stderr;
  const repoRoot = path.resolve(rootDir, '../..');
  let files = explicitFiles.length > 0 ? explicitFiles : discoverUnitTests(rootDir);

  // ADR-0034 D1 + P2-6: `--tier quick --from-git-diff` runs only the tests owned
  // by surfaces whose inputs changed. It never silently reports a false pass: if
  // any executable file changed but maps to no owned test, the full suite runs.
  if (explicitFiles.length === 0 && options.tier === 'quick') {
    if (!options.fromGitDiff) {
      stderr.write('run-unit-tests: --tier quick requires --from-git-diff\n');
      return 2;
    }
    const changed = changedFilesFromGit(repoRoot);
    const quick = selectQuickTests(changed, repoRoot, rootDir);
    if (quick.skip) {
      stderr.write(
        `[i] test:quick: ${changed.length} 个变更文件全部为纯文档，未映射到任何单测，跳过执行。\n`,
      );
      return 0;
    }
    if (quick.fallback) {
      stderr.write(
        `[i] test:quick: ${quick.executableCount} 个非纯文档变更未命中专属单测，fail-safe 回退全量单测。\n`,
      );
    }
    files = quick.files;
  }

  if (files.length === 0) {
    stderr.write(
      `run-unit-tests: no *.test.js files found under ${path.resolve(rootDir)} `
      + '(helpers/ and non-test files are excluded); refusing to report a false pass\n',
    );
    return 1;
  }

  // Keep NODE_TEST_CONTEXT. Review gates and a few unit tests invoke
  // `npm test` from inside an already-running `node --test`. Stripping the
  // variable starts an independent suite, which discovers those tests again
  // and re-enters `npm test`.
  const realProjectBefore = hermetic.snapshotRealProject();
  const explicitConcurrency = extraArgs.some(
    (a) => a === '--test-concurrency' || a.startsWith('--test-concurrency='),
  );
  const reporterArgs = resolveTestReporterArgs(extraArgs);
  const serialOnly = loadSerialOnlySet(rootDir);
  const rootAbs = path.resolve(rootDir);

  let batches;
  if (explicitFiles.length > 0 || explicitConcurrency || serialOnly.size === 0) {
    const concFlag = explicitConcurrency ? [] : ['--test-concurrency=1'];
    batches = [{ args: [...concFlag, ...extraArgs, ...reporterArgs, ...files] }];
  } else {
    const serialFiles = [];
    const parallelFiles = [];
    for (const f of files) {
      const rel = path.relative(rootAbs, f).split(path.sep).join('/');
      if (serialOnly.has(rel)) serialFiles.push(f);
      else parallelFiles.push(f);
    }
    batches = [];
    if (serialFiles.length > 0) {
      batches.push({ args: ['--test-concurrency=1', ...extraArgs, ...reporterArgs, ...serialFiles] });
    }
    if (parallelFiles.length > 0) {
      const totalJobs = Math.min(
        MAX_RUNNER_JOBS,
        Number(process.env.LOOPX_TEST_CONCURRENCY) || Math.min(8, Math.max(2, os.cpus().length)),
      );
      const plan = planParallelBatches(parallelFiles, totalJobs);
      if (plan.buckets) {
        batches.push({
          buckets: [
            [`--test-concurrency=${plan.otherJobs}`, ...extraArgs, ...reporterArgs, ...plan.otherFiles],
            [`--test-concurrency=${plan.harnessJobs}`, ...extraArgs, ...reporterArgs, ...plan.harnessFiles],
          ],
        });
      } else {
        batches.push({
          args: [`--test-concurrency=${plan.totalJobs}`, ...extraArgs, ...reporterArgs, ...plan.files],
        });
      }
    }
  }

  let finalStatus = 0;
  // Issue #184: the machine-wide slot directory stays on the established
  // checkout-local runtime path so concurrent runners still share admission.
  const slotsBase = process.env.LOOPX_TMP_DIR || path.join(repoRoot, '.loopx', 'tmp');
  const sharedTemplates = hermetic.prepareSharedTemplates(options.env || process.env);
  let sandbox = null, sharedCapCache = null, slot = null;
  const bucketRunner = fileURLToPath(new URL('./run-parallel-buckets.mjs', import.meta.url));
  try {
    // Every test child runs against a private runtime: temp HOME, registry,
    // runtime root and tmp dir, all removed once the last batch finishes so no
    // assertion can leak into the developer's real $HOME/.loopx or registry.
    sandbox = hermetic.createHermeticRepo({ prefix: 'loopx-unit-runner-', templateDir: sharedTemplates.hermeticTemplate });
    sharedCapCache = path.join(sandbox.tmp, `loopx-unit-cap-cache-${process.pid}.json`);
    const baseEnv = {
      ...(options.env || sandbox.env), ...sharedTemplates.env,
      HOME: sandbox.home, LOOPX_RUNTIME_ROOT: sandbox.runtime,
      LOOPX_REGISTRY: sandbox.registry, LOOPX_TMP_DIR: sandbox.tmp,
    };
    const batchEnv = baseEnv.LOOPX_CAPABILITY_CACHE
      ? baseEnv
      : { ...baseEnv, LOOPX_CAPABILITY_CACHE: sharedCapCache, LOOPX_CAPABILITY_CACHE_BY_CONTENT: '1' };
    // ADR-0034 D1: machine-wide admission. Wait up to 60s for one of 10 global
    // slots; if none frees up we proceed unslotted rather than hang forever.
    slot = acquireGlobalSlot(path.join(slotsBase, 'test-slots'));
    for (const batch of batches) {
      const result = batch.buckets
        ? spawnSync(process.execPath, [bucketRunner, JSON.stringify({ buckets: batch.buckets })], {
            stdio: options.stdio || 'inherit', cwd: options.cwd, env: batchEnv,
          })
        : spawnSync(process.execPath, ['--test', ...batch.args], {
            stdio: options.stdio || 'inherit', cwd: options.cwd, env: batchEnv,
          });
      if (result.error) {
        stderr.write(`run-unit-tests: failed to spawn node --test: ${result.error.message}\n`);
        finalStatus = 1;
        break;
      }
      if (result.status === null) {
        stderr.write(`run-unit-tests: node --test terminated by signal ${result.signal || 'unknown'}\n`);
        finalStatus = 1;
        break;
      }
      if (result.status !== 0) {
        finalStatus = result.status;
      }
    }
  } finally {
    if (sharedCapCache) { try { fs.rmSync(sharedCapCache, { force: true }); } catch (_) {} }
    if (sandbox) sandbox.cleanup();
    sharedTemplates.cleanup();
    releaseGlobalSlot(slot);
  }

  let guardError = null;
  try {
    hermetic.assertRealProjectUnchanged(realProjectBefore);
  } catch (error) {
    guardError = error;
  }

  if (guardError) {
    stderr.write(`run-unit-tests: ${guardError.message}\n`);
    if (finalStatus === 0) return 1;
  }
  return finalStatus;
}

function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

if (isDirectExecution()) {
  const { rootDir, extraArgs, explicitFiles, tier, fromGitDiff } = parseRunnerArgs(process.argv.slice(2));
  const code = runUnitTests(rootDir, extraArgs, { explicitFiles, tier, fromGitDiff });
  process.exit(code);
}
