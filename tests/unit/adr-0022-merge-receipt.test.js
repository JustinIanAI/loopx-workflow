'use strict';
// ADR-0022：合入前核验 change-quality 严格收据（merge_require_quality_receipt）。
// Q2 生效范围：所有可解析 Goal 的 PR（Feature PR + Issue R1/R2 PR）。
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const {
  FEATURE, HEAD, OLD, setup, releaseComment, registerGoal, loopxCalls,
} = require('./helpers/adr-0012-gate2-helper');

function enableGate(dir, value = true) {
  const file = path.join(dir, 'loopx-workflow.config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.merge_require_quality_receipt = value;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}

function setReceipt(dir, payload) {
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify(payload));
}

function receipt(patch = {}) {
  return {
    schema_version: 'change_quality_receipt_verification_v2',
    ok: true,
    status: 'valid',
    pr_evidence: { head_commit: HEAD, base_ref: 'origin/main', base_commit: 'a'.repeat(40) },
    ...patch,
  };
}

function merge(dir, args = ['merge', '1']) {
  return h.run(dir, args, { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
}

function mergeLog(dir) {
  return fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8');
}

function featureReady(dir, contractSha) {
  registerGoal(dir, FEATURE + '-goal');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
}

test('默认关闭：Feature PR 不调用 change-quality verify，合入路径与 v1.0.0 一致', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner' });
  featureReady(dir, contractSha);
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(mergeLog(dir), /merged/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/, '关闭态不得新增任何收据核验调用');
  } finally { h.cleanup(dir); }
});

test('显式 false 与字符串 "true" 都按关闭处理；非布尔值打印 WARN 且不点亮门禁', () => {
  const off = setup({ mode: 'single_owner' });
  featureReady(off.dir, off.contractSha);
  enableGate(off.dir, false);
  try {
    const r = merge(off.dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(loopxCalls(off.dir), /change-quality verify/);
    assert.doesNotMatch(r.stderr, /不是布尔值/);
  } finally { h.cleanup(off.dir); }

  const ambiguous = setup({ mode: 'single_owner' });
  featureReady(ambiguous.dir, ambiguous.contractSha);
  enableGate(ambiguous.dir, 'true');
  try {
    const r = merge(ambiguous.dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /不是布尔值/);
    assert.doesNotMatch(loopxCalls(ambiguous.dir), /change-quality verify/);
  } finally { h.cleanup(ambiguous.dir); }
});

test('开启 + Feature PR 收据缺失/失效：fail-closed 且零 gh pr merge 调用', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner' });
  featureReady(dir, contractSha);
  enableGate(dir);
  setReceipt(dir, receipt({ ok: false, status: 'invalid_receipt' }));
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /change-quality 收据/);
    assert.strictEqual(mergeLog(dir), '', 'fail-closed 时绝不能调用 gh pr merge');
  } finally { h.cleanup(dir); }
});

test('开启 + Feature PR 收据绑定旧 head：fail-closed 且零 gh pr merge 调用', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner' });
  featureReady(dir, contractSha);
  enableGate(dir);
  setReceipt(dir, receipt({ pr_evidence: { head_commit: OLD, base_ref: 'origin/main', base_commit: 'a'.repeat(40) } }));
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /head/);
    assert.strictEqual(mergeLog(dir), '');
  } finally { h.cleanup(dir); }
});

test('开启 + Feature PR 有效同 head 收据：放行并只核验一次', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner' });
  featureReady(dir, contractSha);
  enableGate(dir);
  setReceipt(dir, receipt());
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(mergeLog(dir), new RegExp(`--match-head-commit ${HEAD}`));
    const calls = loopxCalls(dir);
    assert.match(calls, /change-quality verify --goal-id gate2-goal/);
    assert.strictEqual((calls.match(/change-quality verify/g) || []).length, 1);
  } finally { h.cleanup(dir); }
});

test('开启 + Issue Goal PR 有效收据：复用同一次 verify 并放行', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  registerGoal(dir, 'issue-19-goal');
  enableGate(dir);
  setReceipt(dir, receipt());
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(mergeLog(dir), /merged/);
    const calls = loopxCalls(dir);
    assert.match(calls, /change-quality verify --goal-id issue-19-goal/);
    assert.strictEqual((calls.match(/change-quality verify/g) || []).length, 1, '成功核验必须按 Goal 复用，不重复调用');
  } finally { h.cleanup(dir); }
});

test('开启 + Issue Goal PR 收据 ok=true 但绑定旧 head：新门禁仍 fail-closed', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  registerGoal(dir, 'issue-19-goal');
  enableGate(dir);
  setReceipt(dir, receipt({ pr_evidence: { head_commit: OLD, base_ref: 'origin/main', base_commit: 'a'.repeat(40) } }));
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /head/);
    assert.strictEqual(mergeLog(dir), '');
  } finally { h.cleanup(dir); }
});

test('开启 + 存在远程基线时收据 base_commit 必须一致', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner' });
  featureReady(dir, contractSha);
  enableGate(dir);
  const head = h.headSha(dir);
  execFileSync('git', ['update-ref', 'refs/remotes/origin/main', head], { cwd: dir });
  setReceipt(dir, receipt({ pr_evidence: { head_commit: HEAD, base_ref: 'origin/main', base_commit: 'b'.repeat(40) } }));
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /base/);
    assert.strictEqual(mergeLog(dir), '');
  } finally { h.cleanup(dir); }
});

test('开启但 PR 无法解析 Goal（R0/纯文档）：跳过并明确记录，不阻断合入', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'docs/tidy' });
  enableGate(dir);
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), 'no marker');
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body: 'no marker', files: [{ path: 'docs/readme.md' }],
  }));
  fs.writeFileSync(path.join(dir, 'impact-paths.txt'), 'docs/readme.md\n');
  try {
    const r = merge(dir);
    assert.match(r.stdout + r.stderr, /可解析 Goal|跳过/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify --goal-id\s*$/);
  } finally { h.cleanup(dir); }
});
