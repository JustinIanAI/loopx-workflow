'use strict';
/**
 * Goal 登记与状态读回单元测试（ADR-0010 决策 7 / T6）：
 * - 真实 LoopX 状态文件使用 YAML frontmatter `status:`，模板使用 `- **Status**:`；
 * - 项目作用域 repo 校验拒绝非字符串/空串/相对 `.`，支持绝对与相对 registry 目录路径及符号链接 canonical root；
 * - 显式 registry 优先且缺失时不回落到本地默认 registry（交给 bootstrap fail-closed）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  findGoalInProject,
  isGoalRegisteredInProject,
  readGoalStateStatus,
  isPartialGoalStatus,
  isActiveGoalStatus,
} = require('../../lib/goal-registry');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeRegistry(file, goals) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: '0.1', goals }, null, 2));
}

test('readGoalStateStatus：真实 LoopX YAML frontmatter status 优先（active / partial）', () => {
  const dir = tmpDir('goal-registry-status-');
  try {
    const active = path.join(dir, 'active.md');
    fs.writeFileSync(active, [
      '---',
      'status: active',
      'owner_mode: goal',
      'objective: demo',
      'updated_at: 2026-12-23T00:00:00Z',
      'adapter_id: demo-goal',
      '---',
      '',
      '# Active Goal State',
      '',
    ].join('\n'));
    assert.strictEqual(readGoalStateStatus(active), 'active');

    const partial = path.join(dir, 'partial.md');
    fs.writeFileSync(partial, '---\nstatus: "partial"\nowner_mode: goal\n---\n\n# Active Goal State\n');
    assert.strictEqual(readGoalStateStatus(partial), 'partial');

    const crlf = path.join(dir, 'crlf.md');
    fs.writeFileSync(crlf, '---\r\nstatus: active\r\n---\r\n# Active Goal State\r\n');
    assert.strictEqual(readGoalStateStatus(crlf), 'active');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readGoalStateStatus：兼容模板 - **Status**: 行，缺失/无声明返回 UNKNOWN', () => {
  const dir = tmpDir('goal-registry-status-list-');
  try {
    const list = path.join(dir, 'list.md');
    fs.writeFileSync(list, '# Active Goal State: demo-goal\n- **Status**: PARTIAL\n');
    assert.strictEqual(readGoalStateStatus(list), 'PARTIAL');

    const noStatus = path.join(dir, 'plain.md');
    fs.writeFileSync(noStatus, '# Active Goal State\n\n- **Feature**: demo\n');
    assert.match(readGoalStateStatus(noStatus), /UNKNOWN.*未声明 Status/);

    assert.match(readGoalStateStatus(path.join(dir, 'missing.md')), /UNKNOWN.*无状态文件/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isPartialGoalStatus：PARTIAL 大小写与后缀均识别，active/UNKNOWN 不误判', () => {
  assert.strictEqual(isPartialGoalStatus('PARTIAL'), true);
  assert.strictEqual(isPartialGoalStatus('partial'), true);
  assert.strictEqual(isPartialGoalStatus('PARTIAL (sync-global failed)'), true);
  assert.strictEqual(isPartialGoalStatus('active'), false);
  assert.strictEqual(isPartialGoalStatus('UNKNOWN（无状态文件）'), false);
  assert.strictEqual(isPartialGoalStatus(''), false);
});

test('isActiveGoalStatus：仅 active 开头判为 active，PARTIAL/UNKNOWN 不通过', () => {
  assert.strictEqual(isActiveGoalStatus('active'), true);
  assert.strictEqual(isActiveGoalStatus('ACTIVE'), true);
  assert.strictEqual(isActiveGoalStatus('partial'), false);
  assert.strictEqual(isActiveGoalStatus('UNKNOWN（无状态文件）'), false);
  assert.strictEqual(isActiveGoalStatus(''), false);
});

test('findGoalInProject：repo 缺省兼容；绝对路径/相对 registry 目录路径与符号链接 canonical root 匹配', () => {
  const root = tmpDir('goal-registry-repo-');
  const link = path.join(os.tmpdir(), `goal-registry-link-${process.pid}-${Date.now()}`);
  try {
    const regFile = path.join(root, '.loopx', 'registry.json');
    writeRegistry(regFile, [
      { id: 'abs-goal', repo: root },
      { id: 'rel-goal', repo: '..' },
      { id: 'default-goal' },
      { goal_id: 'alias-goal', repo: root },
    ]);
    const ctx = { registryPath: regFile, registryExplicit: false };
    assert.ok(findGoalInProject(ctx, 'abs-goal', root));
    assert.ok(findGoalInProject(ctx, 'rel-goal', root), 'repo 相对路径按 registry 文件目录解析');
    assert.ok(findGoalInProject(ctx, 'default-goal', root), 'repo 缺省兼容历史条目');
    assert.ok(findGoalInProject(ctx, 'alias-goal', root), 'goal_id 别名同样匹配');

    fs.symlinkSync(root, link);
    const linkCtx = { registryPath: path.join(link, '.loopx', 'registry.json'), registryExplicit: false };
    assert.ok(findGoalInProject(linkCtx, 'abs-goal', link), 'projectRoot 为符号链接时经 realpath 归一匹配');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    try { fs.unlinkSync(link); } catch (_) {}
  }
});

test('findGoalInProject：非字符串/空串/仓库外路径/相对 "." 均不匹配', () => {
  const root = tmpDir('goal-registry-negative-');
  try {
    const regFile = path.join(root, '.loopx', 'registry.json');
    writeRegistry(regFile, [
      { id: 'null-goal', repo: null },
      { id: 'empty-goal', repo: '' },
      { id: 'space-goal', repo: '   ' },
      { id: 'dot-goal', repo: '.' },
      { id: 'obj-goal', repo: {} },
      { id: 'num-goal', repo: 123 },
      { id: 'foreign-goal', repo: '/nonexistent/other-checkout' },
    ]);
    const ctx = { registryPath: regFile, registryExplicit: false };
    for (const id of ['null-goal', 'empty-goal', 'space-goal', 'dot-goal', 'obj-goal', 'num-goal', 'foreign-goal']) {
      assert.strictEqual(findGoalInProject(ctx, id, root), null, `${id} 不得判定为已登记`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('findGoalInProject：显式 registry 只认 ctx.registryPath，缺失时不回落本地默认 registry', () => {
  const root = tmpDir('goal-registry-explicit-');
  try {
    writeRegistry(path.join(root, '.loopx', 'registry.json'), [{ id: 'demo-goal', repo: root }]);
    const missing = { registryPath: path.join(root, 'missing', 'registry.json'), registryExplicit: true };
    assert.strictEqual(findGoalInProject(missing, 'demo-goal', root), null);
    assert.strictEqual(isGoalRegisteredInProject(missing, 'demo-goal', root), false);

    const explicit = path.join(root, 'explicit', 'registry.json');
    writeRegistry(explicit, [{ id: 'demo-goal', repo: root }]);
    assert.ok(findGoalInProject({ registryPath: explicit, registryExplicit: true }, 'demo-goal', root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
