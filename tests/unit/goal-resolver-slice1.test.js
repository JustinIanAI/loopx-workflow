'use strict';
/**
 * Slice 1（loopx-native-adaptation）统一 Goal/Feature Resolver 验收测试：
 * 优先级/冲突/歧义/旧胶囊只读兼容/写路径拒绝/完整元数据读回/硬编码清零/真实 registry 只读回归。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const identity = require('../../lib/feature-identity.js');
const cliPath = path.resolve(__dirname, '../../lib/feature-identity.js');
const REPO_ROOT = path.resolve(__dirname, '../..');
// Resolver CLI 默认根为 canonical 主 checkout（linked worktree 中 REPO_ROOT 不是 Goal 所属项目根）。
const CANONICAL_ROOT = require('../../lib/paths').resolveCanonicalProjectRoot(REPO_ROOT) || REPO_ROOT;
const TARGET_GOAL = 'goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5';

function fullGoal(id, extra = {}) {
  return {
    id,
    display_name: `Goal ${id}`,
    status: 'active',
    role: 'primary',
    repo: '/tmp/example-repo',
    state_file: `.loopx/goals/${id}/ACTIVE_GOAL_STATE.md`,
    authority_sources: [{ source_id: 'wf:demo:prd', role: 'workflow_prd' }],
    coordination: {
      write_scope: ['lib/**'],
      storage_target: { schema_version: 'loopx_new_goal_storage_target_v1', provider: 'sqlite', handoff_mode: 'hard_lease' },
      registered_agents: ['agent-a'],
      agent_model: 'peer_v1',
    },
    ...extra,
  };
}

function tempRegistry(goals) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-resolver-'));
  const file = path.join(dir, 'registry.json');
  fs.writeFileSync(file, JSON.stringify({ schema_version: '0.1', goals }, null, 2));
  return { dir, file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('显式 --goal-id 支持原生 goal-<uuid>（无需 -goal 后缀）', () => {
  const res = identity.resolveFeatureIdentity({
    cliFeature: 'loopx-native-adaptation',
    cliGoalId: TARGET_GOAL,
    branch: 'feature/loopx-native-adaptation/slice1',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.feature, 'loopx-native-adaptation');
  assert.equal(res.goal_id, TARGET_GOAL);
  assert.equal(res.slice_id, 'slice1');
  assert.equal(res.source, 'cli');
  assert.equal(res.kind, 'feature');
  assert.equal(res.legacy_derived, false);
});

test('完整 Goal 元数据从隔离 registry 读回（1 Feature : 1 Goal）', () => {
  const reg = tempRegistry([
    fullGoal(TARGET_GOAL, { feature: 'loopx-native-adaptation', registered_agents: ['top-level-agent'] }),
    fullGoal('goal-other'),
  ]);
  try {
    const res = identity.resolveFeatureIdentity({
      cliFeature: 'loopx-native-adaptation',
      cliGoalId: TARGET_GOAL,
      branch: 'feature/loopx-native-adaptation/slice1',
      contractText: `# Contract\n\n- **LoopX Goal**: \`${TARGET_GOAL}\`\n`,
      registryPath: reg.file,
      projectRoot: '/tmp/example-repo',
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(res.goal, '必须返回 goal 完整元数据');
    assert.equal(res.goal.id, TARGET_GOAL);
    assert.equal(res.goal.display_name, `Goal ${TARGET_GOAL}`);
    assert.equal(res.goal.status, 'active');
    assert.equal(res.goal.role, 'primary');
    assert.equal(res.goal.repo, '/tmp/example-repo');
    assert.equal(res.goal.state_file, `.loopx/goals/${TARGET_GOAL}/ACTIVE_GOAL_STATE.md`);
    assert.deepEqual(res.goal.authority_sources, [{ source_id: 'wf:demo:prd', role: 'workflow_prd' }]);
    assert.deepEqual(res.goal.coordination.write_scope, ['lib/**']);
    assert.deepEqual(res.goal.storage_target, { schema_version: 'loopx_new_goal_storage_target_v1', provider: 'sqlite', handoff_mode: 'hard_lease' });
    assert.deepEqual(res.goal.registered_agents, ['agent-a']);
  } finally { reg.cleanup(); }
});

test('契约 LoopX Goal 与 PR loopx-meta 一致时解析成功', () => {
  const res = identity.resolveFeatureIdentity({
    branch: 'feature/demo/s1',
    contractText: `# Contract: demo\n\n- **LoopX Goal**: ${TARGET_GOAL}\n`,
    prMeta: { feature: 'demo', goal_id: TARGET_GOAL, slice_id: 's1' },
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.feature, 'demo');
  assert.equal(res.goal_id, TARGET_GOAL);
  assert.equal(res.source, 'contract');
  assert.equal(res.binding.consistent, true);
  assert.equal(res.binding.contract_goal_id, TARGET_GOAL);
  assert.equal(res.binding.pr_goal_id, TARGET_GOAL);
});

for (const [name, input] of [
  ['显式 --goal-id 与契约 LoopX Goal 冲突', { cliFeature: 'demo', cliGoalId: TARGET_GOAL, branch: 'feature/demo', contractText: `- **LoopX Goal**: goal-other\n` }],
  ['契约 LoopX Goal 与 PR meta 冲突', { branch: 'feature/demo', contractText: `- **LoopX Goal**: ${TARGET_GOAL}\n`, prMeta: { feature: 'demo', goal_id: 'goal-other' } }],
  ['显式 --goal-id 与 PR meta 冲突', { cliGoalId: TARGET_GOAL, branch: 'feature/demo', prMeta: { feature: 'demo', goal_id: 'goal-other' } }],
]) {
  test(`绑定冲突 Fail-Closed：${name}`, () => {
    const res = identity.resolveFeatureIdentity(input);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'GOAL_BINDING_CONFLICT');
    assert.equal(res.binding && res.binding.consistent, false);
    assert.ok(Array.isArray(res.conflicts) && res.conflicts.length >= 2);
  });
}

test('旧胶囊（无显式/契约/PR meta）只读兼容返回 legacy_derived，写路径拒绝', () => {
  const read = identity.resolveFeatureIdentity({ branch: 'feature/legacy-demo' });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(read.feature, 'legacy-demo');
  assert.equal(read.goal_id, 'legacy-demo-goal');
  assert.equal(read.legacy_derived, true);
  assert.equal(read.source, 'branch');

  const write = identity.resolveFeatureIdentity({ branch: 'feature/legacy-demo', mode: 'write' });
  assert.equal(write.ok, false);
  assert.equal(write.code, 'GOAL_LEGACY_WRITE_FORBIDDEN');
});

test('Issue 分支保留 issue-<id>-goal 显式规则且不受 feature legacy 影响', () => {
  const res = identity.resolveFeatureIdentity({ branch: 'fix/issue-192', mode: 'write' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.kind, 'issue');
  assert.equal(res.goal_id, 'issue-192-goal');
  assert.equal(res.feature, '');
  assert.equal(res.legacy_derived, false);
});

test('registry 中无目标 Goal → GOAL_NOT_FOUND', () => {
  const reg = tempRegistry([fullGoal('goal-other')]);
  try {
    const res = identity.resolveFeatureIdentity({ cliGoalId: TARGET_GOAL, registryPath: reg.file, projectRoot: '/tmp/example-repo' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'GOAL_NOT_FOUND');
  } finally { reg.cleanup(); }
});

test('Goal 关键元数据缺失 → GOAL_METADATA_INCOMPLETE', () => {
  const reg = tempRegistry([{ id: TARGET_GOAL, display_name: 'only name', repo: '/tmp/example-repo' }]);
  try {
    const res = identity.resolveFeatureIdentity({ cliGoalId: TARGET_GOAL, registryPath: reg.file, projectRoot: '/tmp/example-repo' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'GOAL_METADATA_INCOMPLETE');
  } finally { reg.cleanup(); }
});

test('同一 Feature 绑定多个 Goal → GOAL_AMBIGUOUS', () => {
  const reg = tempRegistry([
    fullGoal(TARGET_GOAL, { feature: 'demo' }),
    fullGoal('goal-second', { feature: 'demo' }),
  ]);
  try {
    const res = identity.resolveFeatureIdentity({
      cliFeature: 'demo',
      cliGoalId: TARGET_GOAL,
      branch: 'feature/demo',
      registryPath: reg.file,
      projectRoot: '/tmp/example-repo',
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'GOAL_AMBIGUOUS');
  } finally { reg.cleanup(); }
});

test('CLI resolve 支持 --goal-id goal-<uuid> / --contract / --registry / --mode 与失败非 0', () => {
  const reg = tempRegistry([fullGoal(TARGET_GOAL)]);
  try {
    const out = execFileSync(process.execPath, [cliPath, 'resolve', '--goal-id', TARGET_GOAL, '--branch', 'feature/loopx-native-adaptation/slice1', '--registry', reg.file, '--project-root', '/tmp/example-repo'], { encoding: 'utf8' });
    const json = JSON.parse(out);
    assert.equal(json.ok, true);
    assert.equal(json.goal_id, TARGET_GOAL);
    assert.equal(json.goal.display_name, `Goal ${TARGET_GOAL}`);

    let failed = null;
    try {
      execFileSync(process.execPath, [cliPath, 'resolve', '--goal-id', TARGET_GOAL, '--contract', path.join(reg.dir, 'nope.md'), '--branch', 'feature/demo'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) { failed = e; }
    assert.ok(failed, '冲突/失败必须非 0');
  } finally { reg.cleanup(); }
});

test('CLI resolve legacy 写模式非 0 且输出 GOAL_LEGACY_WRITE_FORBIDDEN', () => {
  let failed = null;
  try {
    execFileSync(process.execPath, [cliPath, 'resolve', '--branch', 'feature/old-capsule', '--mode', 'write'], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) { failed = e; }
  assert.ok(failed, 'legacy 写模式必须非 0');
  const stdout = failed.stdout ? failed.stdout.toString() : '';
  const payload = JSON.parse(stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'GOAL_LEGACY_WRITE_FORBIDDEN');
});

test('静态断言：lib/bin/scripts 中 ${feature}-goal 硬编码清零，仅 resolver 唯一 legacy 行带 shortcut', () => {
  const roots = ['lib', 'bin', 'scripts'];
  const hits = [];
  const walk = (rel) => {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(abs)) walk(path.join(rel, name));
      return;
    }
    if (!/\.(?:js|mjs|cjs|sh)$/.test(rel) && rel !== 'bin/loopx-flow') return;
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (line.includes('${feature}-goal')) hits.push({ rel, line: idx + 1, text: line.trim() });
    });
  };
  for (const root of roots) walk(root);
  assert.equal(hits.length, 1, '硬编码应仅剩 resolver legacy 一处: ' + JSON.stringify(hits));
  assert.equal(hits[0].rel, 'lib/feature-identity.js');
  assert.match(hits[0].text, /\/\/ shortcut:.*target=ADR-0036.*remove-by=Wave-\d+/);
});

test('真实项目级 registry 只读回归：解析 goal-d6ce... 完整元数据且文件哈希/mtime 不变', (t) => {
  const real = path.join(os.homedir(), '.loopx-2.4', 'loopx-workflow-dev.registry.json');
  if (!fs.existsSync(real)) {
    t.skip('真实项目级 registry 不在当前环境');
    return;
  }
  const before = fs.statSync(real);
  const beforeHash = require('node:crypto').createHash('sha256').update(fs.readFileSync(real)).digest('hex');
  const realGoals = JSON.parse(fs.readFileSync(real, 'utf8')).goals || [];
  const realGoal = realGoals.find((g) => String(g && g.id) === TARGET_GOAL);
  assert.ok(realGoal && realGoal.repo, '真实 registry 目标条目应声明 repo 归属');
  let res;
  try {
    res = identity.resolveFeatureIdentity({
      cliFeature: 'loopx-native-adaptation',
      cliGoalId: TARGET_GOAL,
      branch: 'feature/loopx-native-adaptation/slice1',
      registryPath: real,
      projectRoot: realGoal.repo,
    });
  } finally {
    const after = fs.statSync(real);
    const afterHash = require('node:crypto').createHash('sha256').update(fs.readFileSync(real)).digest('hex');
    assert.equal(afterHash, beforeHash, '真实 registry 哈希不得变化');
    assert.equal(after.mtimeMs, before.mtimeMs, '真实 registry mtime 不得变化');
  }
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.goal.id, TARGET_GOAL);
  assert.ok(res.goal.display_name && res.goal.display_name.length > 0);
  assert.equal(res.goal.status, 'active');
  assert.equal(res.goal.role, 'primary');
  assert.ok(res.goal.state_file.includes(TARGET_GOAL));
  assert.ok(Array.isArray(res.goal.authority_sources));
  assert.ok(res.goal.coordination && typeof res.goal.coordination === 'object');
  assert.ok(res.goal.storage_target && res.goal.storage_target.provider);
  assert.ok(Array.isArray(res.goal.registered_agents) && res.goal.registered_agents.includes('antigravity'));
});


test('R13：Resolver CLI 默认以 canonical Git 项目根校验外部 registry repo 作用域，并支持 --project-root', () => {
  const tmpForeign = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-resolver-cli-foreign-'));
  const projectReg = tempRegistry([fullGoal(TARGET_GOAL, { repo: CANONICAL_ROOT })]);
  const foreignRegistry = path.join(tmpForeign, 'registry.global.json');
  fs.writeFileSync(foreignRegistry, JSON.stringify({
    schema_version: '0.1',
    goals: [fullGoal(TARGET_GOAL, { repo: tmpForeign })],
  }, null, 2));
  try {
    const common = ['resolve', '--goal-id', TARGET_GOAL, '--branch', 'feature/loopx-native-adaptation/slice1'];

    const okDefault = spawnSync(process.execPath, [cliPath, ...common, '--registry', projectReg.file], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(okDefault.status, 0, okDefault.stdout + okDefault.stderr);
    assert.equal(JSON.parse(okDefault.stdout).ok, true, '外部 registry 条目 repo 等于默认 Git 项目根应通过');

    const rejected = spawnSync(process.execPath, [cliPath, ...common, '--registry', foreignRegistry], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(rejected.status, 1, '外部 registry 条目 repo 指向其他项目时默认 Git 根必须拒绝');
    assert.equal(JSON.parse(rejected.stdout).code, 'GOAL_NOT_FOUND');

    const explicit = spawnSync(process.execPath, [cliPath, ...common, '--registry', foreignRegistry, '--project-root', tmpForeign], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(explicit.status, 0, explicit.stdout + explicit.stderr);
    assert.equal(JSON.parse(explicit.stdout).ok, true, '显式 --project-root 匹配外部条目 repo 应通过');
  } finally {
    projectReg.cleanup();
    fs.rmSync(tmpForeign, { recursive: true, force: true });
  }
});
