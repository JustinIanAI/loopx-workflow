'use strict';
/**
 * Feature: acceptable-tree-l0-l1 — pre-review 准入闸门回归（ADR-0034 D1）
 *
 * 覆盖：
 *   - L0 结构规则（ADR 索引 / tests 隔离）失败即阻断
 *   - L1 凭据：缺回执默认阻断，`--allow-unverified-gates` 仅豁免缺失
 *   - stale / failed 永远阻断（不可被 allow 豁免）
 *   - 聚合四门禁收据可作为凭据来源（dual-source）
 *   - 无 AcceptableTree 状态时闸门保持 inert（不阻断裸仓库）
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const pre = require('../../lib/workflows/pre-review-check');
const { getNode, computeNodeInputDigest, testsForChangedFiles } = require('../../lib/domain/acceptable-tree');

const OK_STRUCTURAL = {
  adr: { ok: true, violations: [] },
  hygiene: { ok: true, violations: [] },
};
const AFFECTED_FILE = 'lib/workflows/pre-review-check.js';
const READ_DIGEST = () => 'digest:v1';
const AFFECTED_SURFACES = testsForChangedFiles([AFFECTED_FILE]).surfaces;
const LIVE_DIGEST = computeNodeInputDigest(getNode('acceptable-tree-core'), { readDigest: READ_DIGEST });

// Every surface whose input_refs cover the changed file needs its own receipt.
function currentReceipts(overrides = {}) {
  const out = {};
  for (const id of AFFECTED_SURFACES) {
    out[id] = { source_digest: computeNodeInputDigest(getNode(id), { readDigest: READ_DIGEST }), status: 'passed' };
  }
  return { ...out, ...overrides };
}

function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-'));
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'pre-review@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'pre-review'], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'lib/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v1\n');
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

describe('evaluatePreReview：L0 结构规则', () => {
  test('ADR 索引违规 → 即使闸门未启用也阻断', () => {
    const r = pre.evaluatePreReview({
      root: '/tmp/does-not-matter',
      changedFiles: [],
      receipts: {},
      gate: { present: false, passed: false, head: '' },
      active: false,
      readDigest: () => 'x',
      structural: { adr: { ok: false, violations: ['docs/adr/9999-x.md 未登记'] }, hygiene: { ok: true, violations: [] } },
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /ADR 索引/.test(v)));
  });

  test('tests cwd 卫生违规 → 阻断', () => {
    const r = pre.evaluatePreReview({
      root: '/tmp/does-not-matter',
      changedFiles: [],
      receipts: {},
      gate: { present: false, passed: false, head: '' },
      active: false,
      readDigest: () => 'x',
      structural: { adr: { ok: true, violations: [] }, hygiene: { ok: false, violations: ['tests/x.test.js:1 禁止写真实根'] } },
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /tests 隔离/.test(v)));
  });
});

describe('evaluatePreReview：L1 凭据（dual-source）', () => {
  const base = {
    root: '/tmp/does-not-matter',
    changedFiles: [AFFECTED_FILE],
    gate: { present: false, passed: false, head: '' },
    readDigest: READ_DIGEST,
    structural: OK_STRUCTURAL,
  };

  test('闸门未启用（无状态）→ inert 通过', () => {
    const r = pre.evaluatePreReview({ ...base, receipts: {}, active: false });
    assert.strictEqual(r.ok, true);
    assert.ok(r.affected.includes('acceptable-tree-core'));
  });

  test('闸门启用 + 缺回执 → 默认阻断', () => {
    const r = pre.evaluatePreReview({ ...base, receipts: {}, active: true });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /acceptable-tree-core.*缺少运行时回执/.test(v)));
  });

  test('--allow-unverified-gates 仅豁免缺失回执', () => {
    const r = pre.evaluatePreReview({ ...base, receipts: {}, active: true, allowUnverifiedGates: true });
    assert.strictEqual(r.ok, true, '缺失回执可被显式放行');
  });

  test('聚合四门禁收据可作为凭据来源', () => {
    const r = pre.evaluatePreReview({
      ...base,
      receipts: {},
      active: true,
      gate: { present: true, passed: true, head: 'abc' },
    });
    assert.strictEqual(r.ok, true, '四门禁全绿时 L1 节点视为已验证');
  });

  test('摘要漂移 → stale，且 allow 不可豁免', () => {
    const r = pre.evaluatePreReview({
      ...base,
      active: true,
      allowUnverifiedGates: true,
      receipts: currentReceipts({ 'acceptable-tree-core': { source_digest: 'digest:old', status: 'passed' } }),
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /acceptable-tree-core.*回执过期/.test(v)));
  });

  test('回执 failed → 阻断，且 allow 不可豁免', () => {
    const r = pre.evaluatePreReview({
      ...base,
      active: true,
      allowUnverifiedGates: true,
      receipts: currentReceipts({ 'acceptable-tree-core': { source_digest: LIVE_DIGEST, status: 'failed' } }),
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /acceptable-tree-core.*failed/.test(v)));
  });

  test('全部摘要一致 + passed → 通过', () => {
    const r = pre.evaluatePreReview({ ...base, active: true, receipts: currentReceipts() });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });
});

describe('readFourGateReceipt：聚合收据读取', () => {
  test('四门禁全绿 + 同 HEAD → passed', () => {
    const dir = tempRepo();
    try {
      const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
        head,
        gates: [
          { name: 'typecheck', status: 'passed', exit_code: 0 },
          { name: 'lint', status: 'passed', exit_code: 0 },
          { name: 'build', status: 'passed', exit_code: 0 },
          { name: 'test', status: 'passed', exit_code: 0 },
        ],
      }));
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, true);
    } finally { cleanup(dir); }
  });

  test('任一硬门禁非 passed → 不构成凭据', () => {
    const dir = tempRepo();
    try {
      fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
        gates: [
          { name: 'typecheck', status: 'passed', exit_code: 0 },
          { name: 'lint', status: 'failed', exit_code: 1 },
          { name: 'build', status: 'not_run', exit_code: null },
          { name: 'test', status: 'not_run', exit_code: null },
        ],
      }));
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, false);
    } finally { cleanup(dir); }
  });

  test('无 .loopx/state → present=false', () => {
    const dir = tempRepo();
    try {
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, false);
      assert.strictEqual(r.passed, false);
    } finally { cleanup(dir); }
  });
});

describe('collectChangedFiles / runPreReviewCheck：仓库级集成', () => {
  test('collectChangedFiles 返回...HEAD 的变更文件', () => {
    const dir = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v2\n');
      execFileSync('git', ['commit', '-qam', 'change'], { cwd: dir, stdio: 'ignore' });
      const changed = pre.collectChangedFiles(dir, 'HEAD~1');
      assert.ok(changed.includes('lib/workflows/pre-review-check.js'));
    } finally { cleanup(dir); }
  });

  test('runPreReviewCheck 在无状态仓库保持 inert 且不写真实根', () => {
    const dir = tempRepo();
    try {
      const lines = [];
      const ctx = { projectRoot: dir, out: (s) => lines.push(s), errt: (s) => lines.push(s) };
      const r = pre.runPreReviewCheck(ctx, { base: 'HEAD~1', quiet: true });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.status, 'passed');
      const before = fs.readdirSync(dir).sort();
      assert.ok(!before.includes('.loopx'), '预审闸门不得创建 .loopx 运行时状态');
    } finally { cleanup(dir); }
  });
});
