'use strict';
/**
 * ADR-0010 决策 7 / T6：`feature` 重入必须先读回真实状态，再决定是否重放副作用。
 *
 * 修复前：`cmd_feature` 无条件 `loopx bootstrap`，Goal 已登记也会重复注册；
 * `PARTIAL`（副作用已发生但未完成）状态没有任何读回路径，只能靠再次 bootstrap 掩盖。
 * 修复后：Goal 已登记时跳过 bootstrap 并读回既有 Goal 状态（含 PARTIAL）；
 * 胶囊文件保持既有内容，不被重入模板覆盖。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const sandbox = require('./helpers/m0-sandbox');

function calls(dir) {
  const file = path.join(dir, 'loopx-calls.log');
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8');
}

test('feature 重入：Goal 已登记时跳过 bootstrap 并读回 PARTIAL 状态', () => {
  const dir = sandbox.makeSandbox('feature-reentry-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal' }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', [
      '# Active Goal State: demo-goal',
      '- **Status**: PARTIAL',
      '',
    ].join('\n'));

    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记的 Goal 不得重复 bootstrap（副作用不重放）');
    assert.match(res.stdout, /已登记/);
    assert.match(res.stdout, /PARTIAL/, '必须读回既有 Goal 状态，而不是当作全新 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 首次创建：Goal 未登记时仍执行 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-first-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    const res = sandbox.run(dir, ['feature', 'fresh']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*fresh-goal/, '首次创建必须注册 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入不覆盖既有胶囊内容', () => {
  const dir = sandbox.makeSandbox('feature-capsule-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# frozen contract sentinel\n');
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(
      fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'),
      /frozen contract sentinel/,
      '已冻结的契约不得被重入模板覆盖',
    );
  } finally {
    sandbox.cleanup(dir);
  }
});
