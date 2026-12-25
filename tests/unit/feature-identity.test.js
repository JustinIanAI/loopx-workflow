'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const identity = require('../../lib/feature-identity.js');
const cliPath = path.resolve(__dirname, '../../lib/feature-identity.js');

test('parseBranchIdentity: feature/<name> 与 feature/<name>/<slice> 统一解析为同一 feature，且不推导 Goal', () => {
  const single = identity.parseBranchIdentity('feature/user-auth');
  assert.deepEqual(single, {
    kind: 'feature',
    feature: 'user-auth',
    goal_id: '',
    slice_id: null,
    issue: null,
  });

  const sliced = identity.parseBranchIdentity('feature/user-auth/slice-a');
  assert.deepEqual(sliced, {
    kind: 'feature',
    feature: 'user-auth',
    goal_id: '',
    slice_id: 'slice-a',
    issue: null,
  });
});

test('parseBranchIdentity: fix/issue-<id> 与非法路径片段区分处理', () => {
  const issue = identity.parseBranchIdentity('fix/issue-192');
  assert.equal(issue.kind, 'issue');
  assert.equal(issue.feature, '');
  assert.equal(issue.goal_id, 'issue-192-goal');
  assert.equal(issue.issue, '192');
  assert.strictEqual(identity.issueIdFromBranch('fix/issue-9007199254740993'), '9007199254740993');
  assert.strictEqual(identity.parseBranchIdentity('fast-fix/issue-00049-1700000000').issue, '49');
  assert.strictEqual(identity.issueIdFromBranch(`fix/issue-${'1' + '0'.repeat(40)}`), `1${'0'.repeat(40)}`);

  const traversal = identity.parseBranchIdentity('feature/../evil');
  assert.equal(traversal.kind, 'invalid');
  assert.equal(traversal.feature, '');
});

test('resolveFeatureIdentity: 显式 CLI 优先且与契约/PR meta 冲突 Fail-Closed；分支只定 Feature/Slice', () => {
  const fromCli = identity.resolveFeatureIdentity({
    cliFeature: 'alpha',
    cliGoalId: 'alpha-goal',
    branch: 'feature/alpha/slice-1',
  });
  assert.equal(fromCli.ok, true);
  assert.equal(fromCli.feature, 'alpha');
  assert.equal(fromCli.goal_id, 'alpha-goal');
  assert.equal(fromCli.slice_id, 'slice-1');
  assert.equal(fromCli.source, 'cli');

  const conflict = identity.resolveFeatureIdentity({
    cliFeature: 'alpha',
    prMeta: { feature: 'beta', goal_id: 'beta-goal' },
    branch: 'feature/gamma/slice-1',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'GOAL_BINDING_CONFLICT');

  const fromMeta = identity.resolveFeatureIdentity({
    prMeta: { feature: 'beta', goal_id: 'beta-goal', slice_id: 'slice-b' },
    branch: 'chore/unrelated',
  });
  assert.equal(fromMeta.ok, true);
  assert.equal(fromMeta.feature, 'beta');
  assert.equal(fromMeta.goal_id, 'beta-goal');
  assert.equal(fromMeta.slice_id, 'slice-b');
  assert.equal(fromMeta.source, 'pr_meta');

  const fromBranch = identity.resolveFeatureIdentity({
    branch: 'feature/gamma/slice-2',
  });
  assert.equal(fromBranch.ok, true);
  assert.equal(fromBranch.feature, 'gamma');
  assert.equal(fromBranch.goal_id, 'gamma-goal');
  assert.equal(fromBranch.slice_id, 'slice-2');
  assert.equal(fromBranch.source, 'branch');
  assert.equal(fromBranch.legacy_derived, true);

  const branchWrite = identity.resolveFeatureIdentity({ branch: 'feature/gamma/slice-2', mode: 'write' });
  assert.equal(branchWrite.ok, false);
  assert.equal(branchWrite.code, 'GOAL_LEGACY_WRITE_FORBIDDEN');

  const unresolved = identity.resolveFeatureIdentity({ branch: 'main' });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.code, 'IDENTITY_UNRESOLVED');
});

test('resolveFeatureIdentity: PR loopx-meta 内 feature 与 goal_id 冲突时 Fail-Closed', () => {
  const conflict = identity.resolveFeatureIdentity({
    prMeta: { feature: 'foo', goal_id: 'bar-goal' },
    branch: 'chore/other',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'META_IDENTITY_CONFLICT');

  const issueConflict = identity.resolveFeatureIdentity({
    prMeta: { feature: 'demo', goal_id: ' issue-049-goal ' },
    branch: 'bugfix/payment',
  });
  assert.equal(issueConflict.ok, false);
  assert.equal(issueConflict.code, 'META_IDENTITY_CONFLICT');
});

test('resolveFeatureIdentity: registry Issue Goal 匹配两侧归一并拒绝规范/前导零重复条目', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-identity-reg-'));
  try {
    const reg = path.join(dir, 'registry.json');
    fs.writeFileSync(reg, JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'issue-049-goal', display_name: 'Issue 49', status: 'active',
        repo: dir, state_file: '.loopx/goals/issue-049-goal/ACTIVE_GOAL_STATE.md',
      }],
    }));
    for (const cliGoalId of ['issue-049-goal', 'issue-49-goal', ' issue-049-goal ']) {
      const res = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId, branch: 'fix/issue-049', registryPath: reg, projectRoot: dir, mode: 'write' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.goal_id, 'issue-49-goal');
      assert.equal(res.goal.id, 'issue-49-goal');
    }
    const bound = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'issue-049-goal', registryPath: reg, projectRoot: dir, mode: 'write' });
    assert.equal(bound.ok, true, JSON.stringify(bound));
    fs.writeFileSync(reg, JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'issue-049-goal', feature: 'demo', display_name: 'Issue 49', status: 'active',
        repo: dir, state_file: '.loopx/goals/issue-049-goal/ACTIVE_GOAL_STATE.md',
      }],
    }));
    const featureBound = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'issue-49-goal', registryPath: reg, projectRoot: dir, mode: 'write' });
    assert.equal(featureBound.ok, true, JSON.stringify(featureBound));
    assert.equal(featureBound.goal_id, 'issue-49-goal');
    assert.equal(featureBound.kind, 'issue');
    fs.writeFileSync(reg, JSON.stringify({
      schema_version: '0.1',
      goals: [
        { id: 'issue-049-goal', display_name: 'Issue 49', status: 'active', repo: dir, state_file: 'a.md' },
        { id: 'issue-49-goal', display_name: 'Issue 49', status: 'active', repo: dir, state_file: 'b.md' },
      ],
    }));
    const dup = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'issue-49-goal', registryPath: reg, projectRoot: dir, mode: 'write' });
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'GOAL_AMBIGUOUS');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI parse-branch --field feature 可直接供 bash 消费', () => {
  const out = execFileSync(process.execPath, [cliPath, 'parse-branch', 'feature/payments/slice-2', '--field', 'feature'], {
    encoding: 'utf8',
  });
  assert.equal(out, 'payments');
  const slice = execFileSync(process.execPath, [cliPath, 'parse-branch', 'feature/payments/slice-2', '--field', 'slice_id'], {
    encoding: 'utf8',
  });
  assert.equal(slice, 'slice-2');
});


test('R8：Feature 分支不得通过 PR meta/显式 Goal 绑定 Issue Goal', () => {
  for (const input of [
    { branch: 'feature/demo', prMeta: { goal_id: 'issue-49-goal' } },
    { branch: 'feature/demo', cliFeature: 'demo', cliGoalId: 'issue-049-goal' },
    { branch: 'feature/demo', contractText: '- **LoopX Goal**: `issue-49-goal`\n' },
  ]) {
    const res = identity.resolveFeatureIdentity(input);
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.code, 'GOAL_BINDING_CONFLICT');
  }
  const ok = identity.resolveFeatureIdentity({ branch: 'feature/demo', prMeta: { goal_id: 'issue-49-goal' }, cliFeature: 'demo', cliGoalId: '' });
  assert.equal(ok.ok, false);
});

test('R9：Resolver 写路径拒绝目标 Goal 归属其他 Feature，不跨 Feature 复用 Goal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-identity-cross-owner-'));
  try {
    const reg = path.join(dir, 'registry.json');
    const state = path.join(dir, 'ACTIVE_GOAL_STATE.md');
    fs.writeFileSync(state, 'status: active\n');
    fs.writeFileSync(reg, JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'beta-goal', feature: 'beta', display_name: 'Beta Goal', status: 'active',
        repo: dir, state_file: state,
      }],
    }));
    const res = identity.resolveFeatureIdentity({
      cliFeature: 'demo', cliGoalId: 'beta-goal', branch: 'feature/demo', registryPath: reg, projectRoot: dir, mode: 'write',
    });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.code, 'GOAL_BINDING_CONFLICT');
    assert.match(res.message, /beta-goal/);
    assert.match(res.message, /beta/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R10：未登记 Goal 按名称归属其他 Feature 也 GOAL_BINDING_CONFLICT，UUID/规范 Goal 不误伤', () => {
  for (const input of [
    { cliFeature: 'demo', cliGoalId: 'beta-goal' },
    { cliFeature: 'demo', branch: 'feature/demo', prMeta: { goal_id: 'beta-goal' } },
    { branch: 'feature/demo', prMeta: { goal_id: 'beta-goal' } },
  ]) {
    const res = identity.resolveFeatureIdentity(input);
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.code, 'GOAL_BINDING_CONFLICT');
  }
  const own = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'demo-goal' });
  assert.equal(own.ok, true, JSON.stringify(own));
  const uuid = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-abc' });
  assert.equal(uuid.ok, true, JSON.stringify(uuid));
});

test('R10：多段 feature/* 分支与 binding 解析统一识别为 Feature 分支', () => {
  const parsed = identity.parseBranchIdentity('feature/demo/S1/x');
  assert.equal(parsed.kind, 'feature');
  assert.equal(parsed.feature, 'demo');
  const res = identity.resolveFeatureIdentity({ branch: 'feature/demo/S1/x', prMeta: { goal_id: 'issue-49-goal' } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'GOAL_BINDING_CONFLICT');
});


test('R12：Registry 目标 Goal 必须 repo 归属当前项目（本地缺省兼容；外部/global 必须声明且匹配）', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'identity-repo-scope-'));
  const other = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'identity-repo-other-'));
  try {
    fs.mkdirSync(path.join(dir, '.loopx'), { recursive: true });
    const localReg = path.join(dir, '.loopx', 'registry.json');
    const rec = (extra = {}) => ({ id: 'goal-repo', feature: 'demo', display_name: 'Repo Goal', status: 'active', state_file: '.loopx/goals/goal-repo/ACTIVE_GOAL_STATE.md', ...extra });
    fs.writeFileSync(localReg, JSON.stringify({ schema_version: '0.1', goals: [rec({ repo: other })] }));
    const wrongLocal = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-repo', branch: 'feature/demo', registryPath: localReg, projectRoot: dir, mode: 'write' });
    assert.equal(wrongLocal.ok, false, JSON.stringify(wrongLocal));
    assert.equal(wrongLocal.code, 'GOAL_NOT_FOUND', '其他仓库 repo 的本地条目不得命中');

    fs.writeFileSync(localReg, JSON.stringify({ schema_version: '0.1', goals: [rec()] }));
    assert.equal(identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-repo', branch: 'feature/demo', registryPath: localReg, projectRoot: dir, mode: 'write' }).ok, true, '本地 registry 缺省 repo 兼容');

    const globalReg = path.join(dir, 'registry.global.json');
    fs.writeFileSync(globalReg, JSON.stringify({ schema_version: '0.1', goals: [rec()] }));
    const missingRepo = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-repo', branch: 'feature/demo', registryPath: globalReg, projectRoot: dir, mode: 'write' });
    assert.equal(missingRepo.ok, false, '外部/global 缺省 repo 必须拒绝');
    assert.equal(missingRepo.code, 'GOAL_NOT_FOUND');
    fs.writeFileSync(globalReg, JSON.stringify({ schema_version: '0.1', goals: [rec({ repo: other })] }));
    assert.equal(identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-repo', branch: 'feature/demo', registryPath: globalReg, projectRoot: dir, mode: 'write' }).code, 'GOAL_NOT_FOUND');
    fs.writeFileSync(globalReg, JSON.stringify({ schema_version: '0.1', goals: [rec({ repo: dir })] }));
    assert.equal(identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-repo', branch: 'feature/demo', registryPath: globalReg, projectRoot: dir, mode: 'write' }).ok, true, 'global 条目 repo 匹配项目可命中');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('R12：Feature 归属字段空串/空白不得遮蔽后续 feature_name/feature_id 导致跨 Feature 放行', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'identity-feature-empty-'));
  try {
    fs.mkdirSync(path.join(dir, '.loopx'), { recursive: true });
    const localReg = path.join(dir, '.loopx', 'registry.json');
    for (const record of [
      { id: 'goal-beta-uuid', feature: '', feature_name: 'beta' },
      { id: 'goal-beta-uuid', feature: '   ', feature_id: 'beta' },
      { id: 'goal-beta-uuid', feature: '', metadata: { feature: 'beta' } },
    ]) {
      fs.writeFileSync(localReg, JSON.stringify({ schema_version: '0.1', goals: [{
        ...record, repo: dir, display_name: 'Beta Goal', status: 'active', state_file: '.loopx/goals/goal-beta-uuid/ACTIVE_GOAL_STATE.md'
      }] }));
      const res = identity.resolveFeatureIdentity({ cliFeature: 'demo', cliGoalId: 'goal-beta-uuid', branch: 'feature/demo', registryPath: localReg, projectRoot: dir, mode: 'write' });
      assert.equal(res.ok, false, JSON.stringify({ record, res }));
      assert.equal(res.code, 'GOAL_BINDING_CONFLICT');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R13：外部 registry 缺少可验证 projectRoot 时 Resolver fail-closed，不得跳过 repo 作用域过滤', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-identity-no-root-'));
  try {
    const reg = path.join(dir, 'registry.global.json');
    fs.writeFileSync(reg, JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'goal-beta-uuid-1234', feature: 'demo', display_name: 'Beta Goal', status: 'active',
        repo: dir, state_file: '.loopx/goals/goal-beta-uuid-1234/ACTIVE_GOAL_STATE.md',
      }],
    }));
    const noRoot = identity.resolveFeatureIdentity({
      cliFeature: 'demo', cliGoalId: 'goal-beta-uuid-1234', branch: 'feature/demo', registryPath: reg, mode: 'read',
    });
    assert.equal(noRoot.ok, false, JSON.stringify(noRoot));
    assert.equal(noRoot.code, 'GOAL_NOT_FOUND');
    const withRoot = identity.resolveFeatureIdentity({
      cliFeature: 'demo', cliGoalId: 'goal-beta-uuid-1234', branch: 'feature/demo', registryPath: reg, projectRoot: dir, mode: 'read',
    });
    assert.equal(withRoot.ok, true, JSON.stringify(withRoot));
    assert.equal(withRoot.goal_id, 'goal-beta-uuid-1234');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
