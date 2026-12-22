'use strict';
/**
 * ADR-0010 决策 7 / T6：`feature` 重入必须先读回真实状态，再决定是否重放副作用。
 *
 * 修复前：`cmd_feature` 无条件 `loopx bootstrap`，Goal 已登记也会重复注册；
 * `PARTIAL`（副作用已发生但未完成）状态没有任何读回路径，只能靠再次 bootstrap 掩盖。
 * 修复后：仅本项目作用域 registry 已登记时跳过 bootstrap 并读回既有 Goal 状态（含 PARTIAL）；
 * global registry 中其他 checkout/仓库的同名 Goal 不构成本项目已登记的证据。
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

test('feature 重入：本项目 registry 已登记时跳过 bootstrap 并读回 PARTIAL 状态', () => {
  const dir = sandbox.makeSandbox('feature-reentry-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', [
      '# Active Goal State: demo-goal',
      '- **Status**: PARTIAL',
      '',
    ].join('\n'));

    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记的 Goal 不得重复 bootstrap（副作用不重放）');
    assert.match(res.stdout, /已登记/);
    assert.match(res.stdout, /PARTIAL/, '必须读回既有 Goal 状态，而不是当作全新 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入 P0 反例：仅 global registry 命中同名 Goal 不跳过 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-global-only-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    const foreignGoal = [{
      id: 'demo-goal',
      repo: '/nonexistent/other-checkout',
      state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md',
    }];
    sandbox.write(dir, '.home/.loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: foreignGoal }, null, 2));
    sandbox.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: foreignGoal }, null, 2));
    // 项目 registry 保持模板的空 goals：本项目尚未登记。
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal'], { CODEX_HOME: path.join(dir, 'codexhome') });
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'global 命中不是本项目已登记，必须仍执行 bootstrap');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：项目 registry 条目 repo 指向其他 checkout 时不跳过 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-foreign-repo-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: '/nonexistent/other-checkout' }],
    }, null, 2));

    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'repo 不属于本项目时不得当作已登记');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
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
    assert.match(calls(dir), /bootstrap --project[\s\S]*--goal-id goal-/, '首次创建必须注册 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入不覆盖既有胶囊内容', () => {
  const dir = sandbox.makeSandbox('feature-capsule-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal' }],
    }, null, 2));
    sandbox.write(dir, 'specs/features/demo/04-contract.md', [
      '# Feature Contract & Tasks: demo',
      '- **LoopX Goal**: `demo-goal`',
      'frozen contract sentinel',
      '',
    ].join('\n'));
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
