'use strict';
/**
 * Standalone 双模执行器：分包并发、空闲看门狗、CHECK_RESULT_REJECTED 微修回环。
 */
const { test } = require('node:test');
const assert = require('node:assert');

const {
  planBundles,
  runBundledScan,
  createIdleWatchdog,
  reviewIdleTimeoutMs,
  microRepairLoop,
  DEFAULT_IDLE_TIMEOUT_MS,
} = require('../../lib/review/bundled-runner');

function fileDiff(file, added, pad = 0) {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1,1 +1,1 @@',
    ...Array.from({ length: added }, (_, i) => `+line ${i} ${'x'.repeat(pad)}`),
  ].join('\n');
}

const SURFACES = [
  { id: 'review-adapter', prefixes: ['lib/review/'] },
  { id: 'workflows', prefixes: ['lib/workflows/'] },
  { id: 'docs', prefixes: ['docs/'] },
  { id: 'tests', prefixes: ['tests/'] },
  { id: 'specs', prefixes: ['specs/'] },
];

test('planBundles：小 PR 单趟直出', () => {
  const diff = fileDiff('lib/review/a.js', 3);
  const plan = planBundles({ diff, surfaces: SURFACES });
  assert.strictEqual(plan.bundled, false);
  assert.strictEqual(plan.bundles.length, 1);
  assert.deepStrictEqual(plan.bundles[0].files, ['lib/review/a.js']);
});

test('planBundles：>40KB 且跨 >=2 表面时拆分为 2..4 包', () => {
  const diff = [
    fileDiff('lib/review/a.js', 200, 200),
    fileDiff('lib/workflows/b.js', 200, 200),
  ].join('\n');
  assert.ok(Buffer.byteLength(diff) > 40 * 1024);
  const plan = planBundles({ diff, surfaces: SURFACES });
  assert.strictEqual(plan.bundled, true);
  assert.ok(plan.bundles.length >= 2 && plan.bundles.length <= 4);
  assert.deepStrictEqual(plan.bundles.map((b) => b.id).sort(), ['review-adapter', 'workflows']);
});

test('planBundles：表面超过 4 个时合并到最多 4 包', () => {
  const diff = [
    fileDiff('lib/review/a.js', 120, 200),
    fileDiff('lib/workflows/b.js', 120, 200),
    fileDiff('docs/c.md', 120, 200),
    fileDiff('tests/d.test.js', 120, 200),
    fileDiff('specs/e/04-contract.md', 120, 200),
  ].join('\n');
  const plan = planBundles({ diff, surfaces: SURFACES });
  assert.strictEqual(plan.bundled, true);
  assert.ok(plan.bundles.length <= 4, `got ${plan.bundles.length}`);
  const covered = plan.bundles.flatMap((b) => b.files).sort();
  assert.deepStrictEqual(covered, [
    'docs/c.md', 'lib/review/a.js', 'lib/workflows/b.js',
    'specs/e/04-contract.md', 'tests/d.test.js',
  ].sort());
});

test('runBundledScan：并发启动（Promise.all），各自只读所属 diff', async () => {
  const bundles = [
    { id: 'a', files: ['a.js'], diff: 'A' },
    { id: 'b', files: ['b.js'], diff: 'B' },
  ];
  const started = [];
  const events = [];
  const out = await runBundledScan({
    bundles,
    runBundle: async (bundle) => {
      started.push(bundle.id);
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push(`done:${bundle.id}`);
      return { bundle: bundle.id, findings: [{ file: bundle.files[0] }] };
    },
    idleTimeoutMs: 1000,
    bundleTimeoutMs: 1000,
  });
  assert.strictEqual(out.ok, true);
  assert.deepStrictEqual(started.sort(), ['a', 'b']);
  assert.strictEqual(out.results.length, 2);
  assert.strictEqual(events.length, 2);
});

test('runBundledScan：无输出看门狗以 IDLE_TIMEOUT 终止挂起包', async () => {
  const out = await runBundledScan({
    bundles: [{ id: 'hang', files: ['x.js'], diff: 'X' }],
    runBundle: () => new Promise(() => {}),
    idleTimeoutMs: 40,
    bundleTimeoutMs: 5000,
  });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'IDLE_TIMEOUT');
  assert.strictEqual(out.bundleId, 'hang');
});

test('runBundledScan：持续心跳时由单包 180s 硬超时兜底', async () => {
  let timer = null;
  const out = await runBundledScan({
    bundles: [{ id: 'busy', files: ['x.js'], diff: 'X' }],
    runBundle: (_bundle, { beat }) => {
      timer = setInterval(beat, 10);
      return new Promise(() => { /* never resolves */ });
    },
    idleTimeoutMs: 1000,
    bundleTimeoutMs: 60,
  });
  if (timer) clearInterval(timer);
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'BUNDLE_TIMEOUT');
  assert.strictEqual(out.bundleId, 'busy');
});

test('createIdleWatchdog：beat 重置计时，stop 后不再触发', async () => {
  let fired = 0;
  const wd = createIdleWatchdog({ idleTimeoutMs: 30, onIdle: () => { fired += 1; } });
  const t = setInterval(() => wd.beat(), 10);
  await new Promise((resolve) => setTimeout(resolve, 80));
  clearInterval(t);
  assert.strictEqual(fired, 0);
  wd.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.strictEqual(fired, 0);
});

test('reviewIdleTimeoutMs：默认 180000ms，环境变量可覆盖且非法值回退默认', () => {
  assert.strictEqual(DEFAULT_IDLE_TIMEOUT_MS, 180000);
  assert.strictEqual(reviewIdleTimeoutMs({}), 180000);
  assert.strictEqual(reviewIdleTimeoutMs({ REVIEW_IDLE_TIMEOUT_MS: '250000' }), 250000);
  assert.strictEqual(reviewIdleTimeoutMs({ REVIEW_IDLE_TIMEOUT_MS: '0' }), 180000);
  assert.strictEqual(reviewIdleTimeoutMs({ REVIEW_IDLE_TIMEOUT_MS: 'abc' }), 180000);
});

for (const verdict of ['APPROVE', 'REQUEST_CHANGES']) {
  test(`microRepairLoop：${verdict} 下 CHECK_RESULT_REJECTED 最多 1 轮 low effort 补齐`, async () => {
    let repairs = 0;
    const out = await microRepairLoop({
      initialResult: { verdict },
      checkResult: (result) => ({ ok: result.repaired === true, errors: result.repaired ? [] : ['missing_problem_context'] }),
      repair: ({ effort }) => {
        repairs += 1;
        assert.strictEqual(effort, 'low');
        return { verdict, repaired: true };
      },
      maxRounds: 1,
    });
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.rounds, 1);
    assert.strictEqual(repairs, 1);
    assert.strictEqual(out.result.verdict, verdict);
  });
}

test('microRepairLoop：修复后仍拒绝则 fail-closed，不再超轮', async () => {
  let repairs = 0;
  const out = await microRepairLoop({
    initialResult: { verdict: 'APPROVE' },
    checkResult: () => ({ ok: false, errors: ['still_bad'] }),
    repair: () => { repairs += 1; return { verdict: 'APPROVE' }; },
    maxRounds: 1,
  });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(repairs, 1);
  assert.deepStrictEqual(out.errors, ['still_bad']);
});
