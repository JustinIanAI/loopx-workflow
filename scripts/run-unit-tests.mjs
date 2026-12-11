#!/usr/bin/env node
// Discover tests/unit/**/*.test.js in stable UTF-8 order and run them with
// node --test. A directory argument, when present and not a flag, overrides
// the scan root; every remaining argument is passed through to node --test.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hermetic = require('../tests/unit/helpers/hermetic-repo.js');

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
  for (const arg of argv) {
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
  return { rootDir, extraArgs, explicitFiles };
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
  const harnessJobs = Math.min(harnessFiles.length, Math.max(2, Math.floor(totalJobs / 2)));
  return { buckets, totalJobs, harnessJobs, harnessFiles, otherFiles, files };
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

export function runUnitTests(rootDir, extraArgs = [], options = {}) {
  const explicitFiles = Array.isArray(options.explicitFiles) ? options.explicitFiles : [];
  const files = explicitFiles.length > 0 ? explicitFiles : discoverUnitTests(rootDir);
  const stderr = options.stderr || process.stderr;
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
      const totalJobs = Number(process.env.LOOPX_TEST_CONCURRENCY) || Math.min(8, Math.max(2, os.cpus().length));
      const plan = planParallelBatches(parallelFiles, totalJobs);
      if (plan.buckets) {
        batches.push({
          buckets: [
            [`--test-concurrency=${plan.totalJobs}`, ...extraArgs, ...reporterArgs, ...plan.otherFiles],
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
  const sandbox = hermetic.createHermeticRepo({ prefix: 'loopx-unit-runner-' });
  const sharedCapCache = path.join(sandbox.tmp, `loopx-unit-cap-cache-${process.pid}.json`);
  const baseEnv = {
    ...sandbox.env,
    ...options.env,
    HOME: sandbox.home,
    LOOPX_RUNTIME_ROOT: sandbox.runtime,
    LOOPX_REGISTRY: sandbox.registry,
    LOOPX_TMP_DIR: sandbox.tmp,
  };
  const batchEnv = baseEnv.LOOPX_CAPABILITY_CACHE
    ? baseEnv
    : { ...baseEnv, LOOPX_CAPABILITY_CACHE: sharedCapCache, LOOPX_CAPABILITY_CACHE_BY_CONTENT: '1' };
  const bucketRunner = fileURLToPath(new URL('./run-parallel-buckets.mjs', import.meta.url));
  try {
    for (const batch of batches) {
      const result = batch.buckets
        ? spawnSync(process.execPath, [bucketRunner, JSON.stringify({ buckets: batch.buckets })], {
            stdio: options.stdio || 'inherit',
            cwd: options.cwd,
            env: batchEnv,
          })
        : spawnSync(process.execPath, ['--test', ...batch.args], {
            stdio: options.stdio || 'inherit',
            cwd: options.cwd,
            env: batchEnv,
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
    sandbox.cleanup();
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
  const { rootDir, extraArgs, explicitFiles } = parseRunnerArgs(process.argv.slice(2));
  const code = runUnitTests(rootDir, extraArgs, { explicitFiles });
  process.exit(code);
}
