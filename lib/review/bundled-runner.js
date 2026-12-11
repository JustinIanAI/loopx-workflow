'use strict';
/**
 * bundled-runner — Standalone 双模执行器支撑：
 *   - 按 AcceptableTree 表面分包并发（大 diff）；
 *   - `REVIEW_IDLE_TIMEOUT_MS` 无输出看门狗；
 *   - `CHECK_RESULT_REJECTED` 最多 1 轮极窄微修回环。
 */
const { splitDiffFiles, stripGeneratedFiles, buildDiffIndex } = require('./host-delegation');

const DEFAULT_IDLE_TIMEOUT_MS = 180000;
const BUNDLE_HARD_TIMEOUT_MS = 180000;
const MIN_BUNDLE_BYTES = 40 * 1024;
const MIN_BUNDLE_SURFACES = 2;
const MAX_BUNDLES = 4;

function positiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** `REVIEW_IDLE_TIMEOUT_MS`（默认 180000ms）。非法值回退默认，不静默放大预算。 */
function reviewIdleTimeoutMs(env = process.env) {
  return positiveInt(env && env.REVIEW_IDLE_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS);
}

function surfaceForFile(file, surfaces) {
  for (const surface of surfaces || []) {
    if ((surface.prefixes || []).some((prefix) => file === prefix || file.startsWith(prefix))) return surface.id;
  }
  return 'unclassified';
}

function bundleBytes(files) {
  return files.reduce((n, f) => n + Buffer.byteLength(f.lines.join('\n')), 0);
}

function makeBundle(id, files) {
  return {
    id,
    files: files.map((f) => f.path),
    diff: files.map((f) => f.lines.join('\n')).join('\n'),
    bytes: bundleBytes(files),
  };
}

/**
 * 决定单趟直出还是分包并发。
 * @param {{diff:string, surfaces?:any[], maxBundles?:number, minBytes?:number, minSurfaces?:number}} opts
 */
function planBundles({ diff, surfaces, maxBundles = MAX_BUNDLES, minBytes = MIN_BUNDLE_BYTES, minSurfaces = MIN_BUNDLE_SURFACES }) {
  const clean = stripGeneratedFiles(diff);
  const files = splitDiffFiles(clean.text);
  const bytes = Buffer.byteLength(clean.text);
  const groups = new Map();
  for (const file of files) {
    const id = surfaceForFile(file.path, surfaces);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(file);
  }
  const distinct = groups.size;
  if (!files.length || bytes <= minBytes || distinct < minSurfaces) {
    return {
      bundled: false,
      bytes,
      surfaces: distinct,
      bundles: [makeBundle('all', files)],
      diff_index: buildDiffIndex({ diff: clean.text, surfaces }),
    };
  }
  let bundles = [...groups.entries()]
    .map(([id, list]) => makeBundle(id, list))
    .sort((a, b) => b.bytes - a.bytes);
  const cap = Math.max(2, Math.min(MAX_BUNDLES, maxBundles));
  while (bundles.length > cap) {
    bundles.sort((a, b) => a.bytes - b.bytes);
    const [a, b] = bundles.splice(0, 2);
    const mergedFiles = [
      ...splitDiffFiles(a.diff),
      ...splitDiffFiles(b.diff),
    ];
    bundles.push(makeBundle(`${a.id}+${b.id}`, mergedFiles));
  }
  bundles.sort((a, b) => b.bytes - a.bytes);
  return {
    bundled: true,
    bytes,
    surfaces: distinct,
    bundles,
    diff_index: buildDiffIndex({ diff: clean.text, surfaces }),
  };
}

/**
 * 空闲看门狗：每次 `beat()` 重置计时；超时后 `promise` 以 `IDLE_TIMEOUT` 拒绝。
 * @param {{idleTimeoutMs?:number, onIdle?:Function, now?:() => number, setTimer?:typeof setTimeout, clearTimer?:typeof clearTimeout}} opts
 */
function createIdleWatchdog({
  idleTimeoutMs,
  onIdle,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const timeout = positiveInt(idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS);
  let last = now();
  let timer = null;
  let stopped = false;
  /** @type {(err:any) => void} */
  let rejectFn = () => {};
  const promise = new Promise((_, reject) => { rejectFn = reject; });
  // 防止未 await 时出现 unhandledRejection；调用方仍会消费 race 结果。
  promise.catch(() => {});
  const arm = () => {
    if (stopped) return;
    timer = setTimer(() => {
      if (stopped) return;
      if (now() - last >= timeout) {
        stopped = true;
        if (typeof onIdle === 'function') onIdle();
        const err = Object.assign(new Error('IDLE_TIMEOUT'), { code: 'IDLE_TIMEOUT' });
        rejectFn(err);
        return;
      }
      arm();
    }, Math.max(1, Math.min(timeout, 250)));
  };
  arm();
  return {
    beat() { last = now(); },
    stop() { stopped = true; if (timer) clearTimer(timer); },
    promise,
    get fired() { return stopped; },
  };
}

function raceWithTimeout(promise, timeoutMs, code) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = Object.assign(new Error(code), { code });
      reject(err);
    }, timeoutMs);
  });
  return { promise: Promise.race([promise, timeout]), clear: () => clearTimeout(timer) };
}

/**
 * 并发执行分包扫描（Promise.all），每包独立空闲看门狗 + 单包硬超时。
 * @param {{bundles:any[], runBundle:Function, idleTimeoutMs?:number, bundleTimeoutMs?:number, onIdle?:Function}} opts
 */
async function runBundledScan({
  bundles,
  runBundle,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  bundleTimeoutMs = BUNDLE_HARD_TIMEOUT_MS,
  onIdle,
}) {
  const list = Array.isArray(bundles) ? bundles : [];
  const tasks = list.map((bundle) => (async () => {
    const wd = createIdleWatchdog({
      idleTimeoutMs,
      onIdle: () => { if (typeof onIdle === 'function') onIdle(bundle); },
    });
    const hard = raceWithTimeout(
      Promise.resolve().then(() => runBundle(bundle, { beat: () => wd.beat() })),
      bundleTimeoutMs,
      'BUNDLE_TIMEOUT',
    );
    try {
      const value = await Promise.race([hard.promise, wd.promise]);
      return { ok: true, bundleId: bundle.id, value };
    } catch (err) {
      return {
        ok: false,
        bundleId: bundle.id,
        error: (err && err.code) || 'ERROR',
        error_detail: err && err.message ? err.message : String(err),
      };
    } finally {
      wd.stop();
      hard.clear();
    }
  })());
  const settled = await Promise.all(tasks);
  const failed = settled.find((r) => !r.ok);
  if (failed) {
    return {
      ok: false,
      error: failed.error,
      bundleId: failed.bundleId,
      error_detail: failed.error_detail,
      results: settled.filter((r) => r.ok).map((r) => r.value),
    };
  }
  return { ok: true, results: settled.map((r) => r.value) };
}

/**
 * CHECK_RESULT_REJECTED 微修回环：无论 APPROVE / REQUEST_CHANGES 都覆盖，
 * 最多 `maxRounds`（默认 1）轮 `low` effort 极窄补齐。
 * @param {{initialResult:any, checkResult:Function, repair:Function, maxRounds?:number, effort?:string}} opts
 */
async function microRepairLoop({ initialResult, checkResult, repair, maxRounds = 1, effort = 'low' }) {
  let result = initialResult;
  let check = await checkResult(result);
  if (check && check.ok === true) return { ok: true, result, rounds: 0 };
  let rounds = 0;
  while (rounds < maxRounds) {
    rounds += 1;
    const errors = (check && Array.isArray(check.errors)) ? check.errors : [];
    const repaired = await repair({ result, errors, effort, round: rounds });
    if (!repaired) break;
    result = repaired;
    check = await checkResult(result);
    if (check && check.ok === true) return { ok: true, result, rounds };
  }
  return {
    ok: false,
    result,
    rounds,
    errors: (check && Array.isArray(check.errors)) ? check.errors : ['CHECK_RESULT_REJECTED'],
  };
}

module.exports = {
  planBundles,
  runBundledScan,
  createIdleWatchdog,
  reviewIdleTimeoutMs,
  microRepairLoop,
  DEFAULT_IDLE_TIMEOUT_MS,
  BUNDLE_HARD_TIMEOUT_MS,
  MIN_BUNDLE_BYTES,
  MAX_BUNDLES,
};
