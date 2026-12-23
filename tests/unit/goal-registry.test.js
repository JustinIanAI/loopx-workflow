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
  isGoalRegistered, findGoalInProject, isGoalRegisteredInProject,
  readGoalStateStatus, isPartialGoalStatus, isActiveGoalStatus,
  inspectProjectRegistry, projectGoalAmbiguity,
  registryGoalStatus, effectiveGoalStatus, findRegisteredGoal,
} = require('../../lib/goal-registry');

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function withTmp(prefix, fn) {
  const dir = tmpDir(prefix);
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function writeRegistry(file, goals) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: '0.1', goals }, null, 2));
}
function writeState(dir, name, text) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
}
const LOCAL_REG = (root) => path.join(root, '.loopx', 'registry.json');

test('readGoalStateStatus：真实 LoopX YAML frontmatter status 优先（active / partial）', () => withTmp('goal-registry-status-', (dir) => {
  assert.strictEqual(readGoalStateStatus(writeState(dir, 'active.md', '---\nstatus: active\nowner_mode: goal\nobjective: demo\nupdated_at: 2026-12-23T00:00:00Z\nadapter_id: demo-goal\n---\n\n# Active Goal State\n\n')), 'active');
  assert.strictEqual(readGoalStateStatus(writeState(dir, 'partial.md', '---\nstatus: "partial"\nowner_mode: goal\n---\n\n# Active Goal State\n')), 'partial');
  assert.strictEqual(readGoalStateStatus(writeState(dir, 'crlf.md', '---\r\nstatus: active\r\n---\r\n# Active Goal State\r\n')), 'active');
}));

test('readGoalStateStatus：兼容模板 - **Status**: 行，缺失/无声明返回 UNKNOWN', () => withTmp('goal-registry-status-list-', (dir) => {
  assert.strictEqual(readGoalStateStatus(writeState(dir, 'list.md', '# Active Goal State: demo-goal\n- **Status**: PARTIAL\n')), 'PARTIAL');
  assert.match(readGoalStateStatus(writeState(dir, 'plain.md', '# Active Goal State\n\n- **Feature**: demo\n')), /UNKNOWN.*未声明 Status/);
  assert.match(readGoalStateStatus(path.join(dir, 'missing.md')), /UNKNOWN.*无状态文件/);
}));

test('isPartialGoalStatus：PARTIAL 大小写与后缀均识别，active/UNKNOWN 不误判', () => {
  for (const [s, want] of [['PARTIAL', true], ['partial', true], ['PARTIAL (sync-global failed)', true], ['active', false], ['UNKNOWN（无状态文件）', false], ['', false]]) {
    assert.strictEqual(isPartialGoalStatus(s), want, s);
  }
});

test('isActiveGoalStatus：仅 active 开头判为 active，PARTIAL/UNKNOWN 不通过', () => {
  for (const [s, want] of [['active', true], ['ACTIVE', true], ['partial', false], ['UNKNOWN（无状态文件）', false], ['', false]]) {
    assert.strictEqual(isActiveGoalStatus(s), want, s);
  }
});

test('findGoalInProject：repo 缺省兼容；绝对路径/相对 registry 目录路径与符号链接 canonical root 匹配', () => withTmp('goal-registry-repo-', (root) => {
  const link = path.join(os.tmpdir(), `goal-registry-link-${process.pid}-${Date.now()}`);
  try {
    const regFile = LOCAL_REG(root);
    writeRegistry(regFile, [
      { id: 'abs-goal', repo: root }, { id: 'rel-goal', repo: '..' },
      { id: 'default-goal' }, { goal_id: 'alias-goal', repo: root },
    ]);
    const ctx = { registryPath: regFile, registryExplicit: false };
    assert.ok(findGoalInProject(ctx, 'abs-goal', root));
    assert.ok(findGoalInProject(ctx, 'rel-goal', root), 'repo 相对路径按 registry 文件目录解析');
    assert.ok(findGoalInProject(ctx, 'default-goal', root), 'repo 缺省兼容历史条目');
    assert.ok(findGoalInProject(ctx, 'alias-goal', root), 'goal_id 别名同样匹配');
    fs.symlinkSync(root, link);
    assert.ok(findGoalInProject({ registryPath: path.join(link, '.loopx', 'registry.json'), registryExplicit: false }, 'abs-goal', link), 'projectRoot 为符号链接时经 realpath 归一匹配');
  } finally { try { fs.unlinkSync(link); } catch (_) {} }
}));

test('findGoalInProject：非字符串/空串/仓库外路径/相对 "." 均不匹配', () => withTmp('goal-registry-negative-', (root) => {
  const regFile = LOCAL_REG(root);
  writeRegistry(regFile, [
    { id: 'null-goal', repo: null }, { id: 'empty-goal', repo: '' }, { id: 'space-goal', repo: '   ' },
    { id: 'dot-goal', repo: '.' }, { id: 'obj-goal', repo: {} }, { id: 'num-goal', repo: 123 },
    { id: 'foreign-goal', repo: '/nonexistent/other-checkout' },
  ]);
  const ctx = { registryPath: regFile, registryExplicit: false };
  for (const id of ['null-goal', 'empty-goal', 'space-goal', 'dot-goal', 'obj-goal', 'num-goal', 'foreign-goal']) {
    assert.strictEqual(findGoalInProject(ctx, id, root), null, `${id} 不得判定为已登记`);
  }
}));

test('findGoalInProject：显式 registry 只认 ctx.registryPath，缺失时不回落本地默认 registry', () => withTmp('goal-registry-explicit-', (root) => {
  writeRegistry(LOCAL_REG(root), [{ id: 'demo-goal', repo: root }]);
  const missing = { registryPath: path.join(root, 'missing', 'registry.json'), registryExplicit: true };
  assert.strictEqual(findGoalInProject(missing, 'demo-goal', root), null);
  assert.strictEqual(isGoalRegisteredInProject(missing, 'demo-goal', root), false);
  const explicit = path.join(root, 'explicit', 'registry.json');
  writeRegistry(explicit, [{ id: 'demo-goal', repo: root }]);
  assert.ok(findGoalInProject({ registryPath: explicit, registryExplicit: true }, 'demo-goal', root));
}));

test('findGoalInProject：非显式模式忽略 ctx.registryPath（runtime 回退的 global）只认项目本地 registry', () => withTmp('goal-registry-runtime-global-', (root) => {
  const globalFile = path.join(root, 'runtime-global.json');
  writeRegistry(globalFile, [{ id: 'demo-goal', repo: root, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' }]);
  const ctx = { registryPath: globalFile, registryExplicit: false };
  assert.strictEqual(findGoalInProject(ctx, 'demo-goal', root), null, 'runtime 回退的 global 不得视为本项目已登记');
  writeRegistry(LOCAL_REG(root), [{ id: 'demo-goal', repo: root }]);
  assert.ok(findGoalInProject(ctx, 'demo-goal', root), '项目本地 registry 命中才视为已登记');
}));

test('isGoalRegistered：global/外部同名 Goal 必须 repo 归属当前项目，local 缺省 repo 兼容', () => withTmp('goal-registry-registered-', (root) => {
  const codexHome = path.join(root, 'codexhome');
  const unique = `goal-${process.pid}-${Date.now()}`;
  const foreign = path.join(root, 'runtime-root', 'registry.global.json');
  const globalFile = path.join(codexHome, 'loopx', 'registry.global.json');
  writeRegistry(foreign, [{ id: unique, repo: '/nonexistent/other-checkout' }]);
  const ctx = { registryPath: foreign, registryExplicit: true, goalProjectRoot: root, env: { CODEX_HOME: codexHome } };
  writeRegistry(globalFile, [{ id: unique, repo: '/nonexistent/other-checkout' }]);
  assert.strictEqual(isGoalRegistered(ctx, unique, root), false, '其他仓库同名 Goal 不得判定已登记');
  writeRegistry(globalFile, [{ id: unique }]);
  assert.strictEqual(isGoalRegistered(ctx, unique, root), false, 'global 条目缺省 repo 不得判定本仓库已登记');
  writeRegistry(globalFile, [{ id: unique, repo: root }]);
  assert.strictEqual(isGoalRegistered(ctx, unique, root), true, 'global 条目 repo 匹配当前项目可判定已登记');
  writeRegistry(LOCAL_REG(root), [{ id: unique }]);
  assert.strictEqual(isGoalRegistered(ctx, unique, root), true, '项目本地 registry 缺省 repo 兼容历史条目');
  const explicitFile = path.join(root, 'explicit', 'registry.json');
  const external = { registryPath: explicitFile, registryExplicit: true, goalProjectRoot: root, env: { CODEX_HOME: codexHome } };
  writeRegistry(explicitFile, [{ id: unique }]);
  writeRegistry(globalFile, []);
  fs.writeFileSync(LOCAL_REG(root), JSON.stringify({ schema_version: '0.1', goals: [] }));
  assert.strictEqual(isGoalRegistered(external, unique, root), false, '外部 registry 缺省 repo 不得判定归属当前项目');
  writeRegistry(explicitFile, [{ id: unique, repo: root }]);
  assert.strictEqual(isGoalRegistered(external, unique, root), true, '外部 registry 显式 repo 匹配当前项目可判定已登记');
}));

test('inspectProjectRegistry：显式路径缺失/损坏 fail-closed，本地缺失视为未登记、本地损坏 fail-closed', () => withTmp('goal-registry-inspect-', (root) => {
  const missingExplicit = inspectProjectRegistry({ registryPath: path.join(root, 'missing.json'), registryExplicit: true }, root);
  assert.strictEqual(missingExplicit.ok, false);
  assert.strictEqual(missingExplicit.reason, 'missing');
  assert.match(missingExplicit.error, /显式指定的 LoopX registry 不存在/);
  const corruptExplicit = path.join(root, 'explicit.json');
  fs.writeFileSync(corruptExplicit, '{broken');
  const badExplicit = inspectProjectRegistry({ registryPath: corruptExplicit, registryExplicit: true }, root);
  assert.strictEqual(badExplicit.ok, false);
  assert.strictEqual(badExplicit.reason, 'corrupt');
  assert.match(badExplicit.error, /损坏\/无法解析/);
  const localFile = LOCAL_REG(root);
  const missingLocal = inspectProjectRegistry({ registryPath: localFile, registryExplicit: false }, root);
  assert.strictEqual(missingLocal.ok, true, '非显式本地 registry 缺失允许进入 bootstrap');
  assert.strictEqual(missingLocal.exists, false);
  fs.mkdirSync(path.dirname(localFile), { recursive: true });
  fs.writeFileSync(localFile, JSON.stringify({ schema_version: '0.1' }));
  const badShape = inspectProjectRegistry({ registryPath: localFile, registryExplicit: false }, root);
  assert.strictEqual(badShape.ok, false);
  assert.strictEqual(badShape.reason, 'corrupt');
  assert.match(badShape.error, /缺少 goals 数组/);
}));

test('registryGoalStatus / effectiveGoalStatus：任一 registry 字段非 active 即阻断，即使状态文件为 active', () => {
  for (const [goal, want] of [
    [{ status: 'active' }, 'active'], [{ status: 'active', activation: { state: 'active' } }, 'active'],
    [{ status: 'active', activation: { state: 'stopped' } }, 'stopped'], [{ activation: { state: 'stopped' } }, 'stopped'],
    [{ activation: { status: 'stopped' } }, 'stopped'], [{ status: 'stopped', activation: { state: 'active' } }, 'stopped'], [{}, ''],
  ]) assert.strictEqual(registryGoalStatus(goal), want, JSON.stringify(goal));
  assert.strictEqual(effectiveGoalStatus({ status: 'active', activation: { state: 'stopped' } }, 'active'), 'stopped');
  assert.strictEqual(effectiveGoalStatus({ status: 'active' }, 'partial'), 'partial');
  assert.strictEqual(effectiveGoalStatus({}, 'active'), 'active');
});

test('findGoalInProject：Issue Goal 前导零查询命中规范 registry 条目', () => withTmp('goal-registry-issue-zero-', (root) => {
  const regFile = LOCAL_REG(root);
  writeRegistry(regFile, [{ id: 'issue-49-goal', repo: root }]);
  const hit = findGoalInProject({ registryPath: regFile, registryExplicit: false }, 'issue-049-goal', root);
  assert.ok(hit, 'issue-049-goal 必须按规范 issue-49-goal 查询');
  assert.strictEqual(hit.goal.id, 'issue-49-goal');
}));

test('findRegisteredGoal：Issue Goal 前导零等价命中，并优先返回规范 ID 精确条目', () => withTmp('goal-registry-find-normalized-', (root) => {
  const regFile = LOCAL_REG(root);
  writeRegistry(regFile, [{ id: 'issue-049-goal', repo: root }]);
  const hit = findRegisteredGoal({ registryPath: regFile }, 'issue-49-goal', root);
  assert.ok(hit, 'issue-49-goal 必须命中前导零旧条目以触发迁移校验');
  assert.strictEqual(hit.file, regFile);
  assert.strictEqual(hit.goal.id, 'issue-049-goal');
  writeRegistry(regFile, [{ id: 'issue-049-goal', repo: root }, { id: 'issue-49-goal', repo: root }]);
  const canonical = findRegisteredGoal({ registryPath: regFile }, ' issue-049-goal ', root);
  assert.ok(canonical);
  assert.strictEqual(canonical.goal.id, 'issue-49-goal', '重复归一命中时必须优先规范 ID 精确条目');
}));

test('R12：findGoalInProject 显式外部/global registry 缺省 repo 不得视为本项目已登记（仅项目本地文件兼容）', () => withTmp('goal-registry-explicit-norepo-', (root) => {
  const externalFile = path.join(root, 'global-home', 'registry.global.json');
  const stateFile = '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md';
  writeRegistry(externalFile, [{ id: 'demo-goal', state_file: stateFile }]);
  const external = { registryPath: externalFile, registryExplicit: true };
  assert.strictEqual(findGoalInProject(external, 'demo-goal', root), null, '外部 registry 缺省 repo 不得当作本项目已登记');
  assert.strictEqual(isGoalRegisteredInProject(external, 'demo-goal', root), false);
  writeRegistry(externalFile, [{ id: 'demo-goal', repo: root, state_file: stateFile }]);
  assert.ok(findGoalInProject(external, 'demo-goal', root), '外部 registry 声明 repo 匹配当前项目可判定已登记');
  const localFile = LOCAL_REG(root);
  writeRegistry(localFile, [{ id: 'demo-goal', state_file: stateFile }]);
  assert.ok(findGoalInProject({ registryPath: localFile, registryExplicit: true }, 'demo-goal', root), '项目本地 registry 缺省 repo 兼容');
}));

test('R13：projectGoalAmbiguity 外部 registry 缺省 repo/异 repo 条目不视为本项目条目，本地 registry 仍检验', () => withTmp('goal-registry-ambiguity-scope-', (root) => {
  const externalFile = path.join(root, 'global-home', 'registry.global.json');
  const externalGoals = [
    { id: 'demo-goal', feature: 'demo', state_file: 'a.md' },
    { id: 'demo-goal', feature: 'demo', state_file: 'b.md' },
  ];
  writeRegistry(externalFile, externalGoals);
  const check = (file, goals, goalId, feature) => projectGoalAmbiguity({ ok: true, file, goals }, goalId, feature, root);
  assert.strictEqual(check(externalFile, externalGoals, 'demo-goal', 'demo'), null, '外部 registry 缺省 repo 条目不得被当作本项目重复/冲突条目');
  assert.strictEqual(check(externalFile, [{ id: 'other-goal', feature: 'demo', repo: path.join(root, 'other-repo'), state_file: 'a.md' }], 'demo-goal', 'demo'), null, '外部 registry 中属于其他 repo 的 Feature 绑定义务不得阻断本项目 bootstrap');
  const localFile = LOCAL_REG(root);
  writeRegistry(localFile, externalGoals);
  assert.strictEqual(check(localFile, externalGoals, 'demo-goal', 'demo').code, 'GOAL_AMBIGUOUS', '项目本地 canonical registry 缺省 repo 兼容且重复 Goal 必须阻断');
}));
