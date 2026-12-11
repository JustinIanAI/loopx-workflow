'use strict';
/**
 * ADR-0017 / Issue #79：阶段重试必须有总预算上限。
 *
 * 单次预算 × 最大重试次数会把最长等待放大到 3×（默认 30 分钟）。
 * 默认只允许「首轮 + 至多一轮完整重试」，超出即停机并如实记录；
 * REVIEW_RETRY_BUDGET_MS 可显式放宽，非法值在模块加载期 Fail-Closed。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  runStageWithState,
  pipelineLogPath,
} = require('../../skills/code-review/scripts/authentic-review.js');

const SRC = path.join(__dirname, '../../skills/code-review/scripts/authentic-review.js');
const HEAD = 'd'.repeat(40);

function sandbox(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, restore() { fs.rmSync(dir, { recursive: true, force: true }); } };
}

function timedOutStage(delayMs) {
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { error: 'exit null: timed out', error_code: 'ETIMEDOUT', timed_out: true, signal: 'SIGTERM' };
  };
}

async function runWith(sbx, { delayMs, timeoutMs, env }) {
  const prev = process.env.REVIEW_RETRY_BUDGET_MS;
  if (env === undefined) delete process.env.REVIEW_RETRY_BUDGET_MS;
  else process.env.REVIEW_RETRY_BUDGET_MS = env;
  try {
    return await runStageWithState({
      repoRoot: sbx.dir,
      pr: 42,
      stage: 'stage1',
      prompt: 'p',
      agentBin: 'codex',
      runDir: null,
      diffText: '',
      selection: null,
      headOid: HEAD,
      timeoutMs,
      maxAttempts: 3,
      backoffBaseMs: 1,
      heartbeatIntervalMs: 0,
      force: true,
      runFn: timedOutStage(delayMs),
    });
  } finally {
    if (prev === undefined) delete process.env.REVIEW_RETRY_BUDGET_MS;
    else process.env.REVIEW_RETRY_BUDGET_MS = prev;
  }
}

test('慢轮次耗尽总预算：停止重试并标记 retry_budget_exhausted', async () => {
  const sbx = sandbox('retry-budget-slow-');
  try {
    // timeoutMs=100 → 默认总预算 200ms；单轮就花掉 ~260ms，剩余额度已 <=0。
    const r = await runWith(sbx, { delayMs: 260, timeoutMs: 100 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.retry_budget_exhausted, true);
    assert.strictEqual(r.attempts, 1, '剩余总预算不足时不得再起第二轮');
    const log = fs.readFileSync(pipelineLogPath(sbx.dir, 42), 'utf8');
    assert.match(log, /event=retry_budget_exhausted/);
    assert.match(log, /reason=no_remaining_budget/);
  } finally { sbx.restore(); }
});

test('#105/#120：按剩余额度判定下一轮，并按 Math.min(budgetMs, remaining) 裁剪超时', async () => {
  const sbx = sandbox('retry-budget-trim-');
  try {
    // 单轮预算 100ms，总预算 200ms；第一轮实际花 ~120ms，剩余 ~80ms：
    // 允许第二轮，但它的超时必须被裁剪到剩余额度（<=100 且 >0）。
    const budgets = [];
    const runFn = async (_bin, _prompt, timeoutMs) => {
      budgets.push(timeoutMs);
      await new Promise((resolve) => setTimeout(resolve, 120));
      return { error: 'timed out', error_code: 'ETIMEDOUT', timed_out: true, signal: 'SIGTERM' };
    };
    const prev = process.env.REVIEW_RETRY_BUDGET_MS;
    delete process.env.REVIEW_RETRY_BUDGET_MS;
    try {
      const r = await runStageWithState({
        repoRoot: sbx.dir,
        pr: 42,
        stage: 'stage1',
        prompt: 'p',
        agentBin: 'codex',
        runDir: null,
        diffText: '',
        selection: null,
        headOid: HEAD,
        timeoutMs: 100,
        maxAttempts: 3,
        backoffBaseMs: 1,
        heartbeatIntervalMs: 0,
        force: true,
        runFn,
      });
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.retry_budget_exhausted, true);
      assert.strictEqual(budgets[0], 100, '首轮吃满单轮预算');
      assert.ok(budgets.length >= 2, '剩余额度 >0 时应允许下一轮');
      assert.ok(budgets[1] > 0 && budgets[1] < 100, `下一轮超时按剩余额度裁剪: ${budgets[1]}`);
      assert.ok(budgets[1] <= 100);
    } finally {
      if (prev === undefined) delete process.env.REVIEW_RETRY_BUDGET_MS;
      else process.env.REVIEW_RETRY_BUDGET_MS = prev;
    }
    const log = fs.readFileSync(pipelineLogPath(sbx.dir, 42), 'utf8');
    assert.match(log, /next_budget_ms=\d+/);
    assert.match(log, /reason=no_remaining_budget/);
  } finally { sbx.restore(); }
});

test('快轮次不触发总预算闸门：仍可用到 maxAttempts', async () => {
  const sbx = sandbox('retry-budget-fast-');
  try {
    const r = await runWith(sbx, { delayMs: 5, timeoutMs: 100 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.retry_budget_exhausted, false);
    assert.strictEqual(r.attempts, 3);
  } finally { sbx.restore(); }
});

test('REVIEW_RETRY_BUDGET_MS 可显式放宽', async () => {
  const sbx = sandbox('retry-budget-env-');
  try {
    const r = await runWith(sbx, { delayMs: 30, timeoutMs: 100, env: '10000' });
    assert.strictEqual(r.retry_budget_exhausted, false);
    assert.strictEqual(r.attempts, 3);
  } finally { sbx.restore(); }
});

test('非法 REVIEW_RETRY_BUDGET_MS 在加载期 Fail-Closed', () => {
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(SRC)});`], {
    encoding: 'utf8',
    env: { ...process.env, REVIEW_RETRY_BUDGET_MS: 'not-a-number' },
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /REVIEW_RETRY_BUDGET_MS/);
});

test('ADR-0017 D2：REVIEW_MAX_TOTAL_ATTEMPTS / REVIEW_MAX_TOTAL_MS 非法值在加载期 Fail-Closed', () => {
  for (const env of [
    { REVIEW_MAX_TOTAL_ATTEMPTS: '0' },
    { REVIEW_MAX_TOTAL_ATTEMPTS: '7' },
    { REVIEW_MAX_TOTAL_ATTEMPTS: 'not-a-number' },
  ]) {
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(SRC)});`], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    assert.strictEqual(r.status, 1, `env=${JSON.stringify(env)} 必须 Fail-Closed`);
    assert.match(r.stderr, /REVIEW_MAX_TOTAL_ATTEMPTS/);
  }
  const over = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(SRC)});`], {
    encoding: 'utf8',
    env: { ...process.env, REVIEW_MAX_TOTAL_MS: '0' },
  });
  assert.strictEqual(over.status, 1);
  assert.match(over.stderr, /REVIEW_MAX_TOTAL_MS/);
});
