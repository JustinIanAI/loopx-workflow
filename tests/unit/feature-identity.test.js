'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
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
  assert.equal(issue.issue, 192);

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
