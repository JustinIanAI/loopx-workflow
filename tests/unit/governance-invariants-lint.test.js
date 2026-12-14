'use strict';
/**
 * V1.1.2 KR1：L0 治理不变量静态守卫（先红后绿）。
 *
 * 三条确定性规则全部 <1s 纯离线（ADR-0034 D1）：
 *   ① 单一裁决权威：仅 auth-gate.js 可以定义 reviewGateOk/resolveReviewGate 或直接校验
 *      review-summary / release-authorization 标记；
 *   ② 禁短路反模式：auth-gate.js 不得出现 `rounds < 2 return true`、summary 无条件短路、
 *      prLatestVerdict 用 `.find(` 取最早评论；
 *   ③ 治理面 drift_guard：核心治理源码必须被 L1-Quick 节点 input_refs 覆盖，且节点
 *      unit_tests 非空、声明的测试文件真实存在（零孤儿/零悬空）。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const rules = require('../../lib/infra/acceptance-rules');
const tree = require('../../lib/domain/acceptance-tree');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-inv-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

const AUTH_GATE_OK = [
  'function reviewGateOk(ctx, pr, head) {',
  "  return String(ctx.body || '').includes('<!-- loopx-flow:review-summary:');",
  '}',
  'module.exports = { reviewGateOk };',
  '',
].join('\n');

describe('① 单一裁决权威守卫', () => {
  test('只有 auth-gate.js 可以定义 reviewGateOk；merge.js 仅调用 auth 是合法的', () => {
    const root = fixture({
      'lib/workflows/auth-gate.js': AUTH_GATE_OK,
      'lib/workflows/merge.js': "const auth = require('./auth-gate');\nif (!auth.reviewGateOk(ctx, pr, head)) throw new Error('x');\n",
      'lib/workflows/approve.js': "const body = `<!-- loopx-flow:release-authorization:${pr}@${head} -->`;\nmodule.exports = body;\n",
    });
    try {
      const r = rules.checkSingleApprovalAuthority(root);
      assert.strictEqual(r.ok, true, r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('旁路文件自行定义 reviewGateOk / resolveReviewGate → 检出', () => {
    const root = fixture({
      'lib/workflows/auth-gate.js': 'module.exports = {};\n',
      'lib/workflows/merge.js': 'function reviewGateOk() { return true; }\nmodule.exports = { reviewGateOk };\n',
      'lib/workflows/feature-closeout.js': 'const resolveReviewGate = () => true;\nmodule.exports = resolveReviewGate;\n',
    });
    try {
      const r = rules.checkSingleApprovalAuthority(root);
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /merge\.js/.test(v)), r.violations.join('; '));
      assert.ok(r.violations.some((v) => /feature-closeout\.js/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('旁路文件直接正则/字符串校验 summary 或 Gate2 标记 → 检出', () => {
    const root = fixture({
      'lib/workflows/auth-gate.js': 'module.exports = {};\n',
      'lib/workflows/authentic-review.js': "const ok = bodies.some((b) => b.includes('<!-- loopx-flow:review-summary:'));\nmodule.exports = ok;\n",
      'lib/workflows/merge.js': "const re = new RegExp('loopx-flow:release-authorization:');\nmodule.exports = re;\n",
    });
    try {
      const r = rules.checkSingleApprovalAuthority(root);
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /authentic-review\.js/.test(v)), r.violations.join('; '));
      assert.ok(r.violations.some((v) => /merge\.js/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });
});

describe('② 禁短路反模式静态守卫', () => {
  function check(extra) {
    return fixture({ 'lib/workflows/auth-gate.js': `function reviewGateOk() {}\n${extra}\n` });
  }

  test('干净实现 → 通过', () => {
    const root = check('function resolveReviewGate() { return { ok: true }; }\n');
    try {
      const r = rules.checkApprovalShortCircuits(root);
      assert.strictEqual(r.ok, true, r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('`if (rounds < 2) return true` 轮次豁免 → 检出', () => {
    const root = check('function reviewGateOk(r) {\n  if (rounds < 2) return true;\n  return false;\n}');
    try {
      const r = rules.checkApprovalShortCircuits(root);
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /rounds/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('summary 无条件短路 → 检出', () => {
    const root = check("function reviewGateOk() {\n  if (prHasMarker(ctx, pr, summaryMarker)) return prMarkerAuthorOk(ctx, pr, summaryMarker, accepted);\n  return false;\n}");
    try {
      const r = rules.checkApprovalShortCircuits(root);
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /summary/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('prLatestVerdict 使用 .find( 取最早 → 检出', () => {
    const root = check("function prLatestVerdict(ctx) {\n  const hit = c.bodies.find((b) => b);\n  return hit;\n}");
    try {
      const r = rules.checkApprovalShortCircuits(root);
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /prLatestVerdict/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });
});

describe('③ 治理面 drift_guard 反孤儿守卫', () => {
  const node = (id, inputs, tests = []) => ({
    id,
    layer: tree.LAYERS.L1_QUICK,
    title: id,
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js'], args: [] },
    input_refs: inputs,
    output_refs: [`.loopx/state/acceptable-tree/${id}.json`],
    unit_tests: tests,
  });

  test('核心治理源码未被 L1-Quick input_refs 覆盖 → 检出', () => {
    const root = fixture({ 'tests/unit/a.test.js': '// x\n' });
    try {
      const nodes = [node('gate-and-auth', ['lib/workflows/auth-gate.js'], ['tests/unit/a.test.js'])];
      const r = rules.checkGovernanceDriftGuard(root, { nodes });
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /merge\.js/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('节点声明的单测文件不存在 → 检出悬空引用', () => {
    const root = fixture({ 'lib/workflows/auth-gate.js': '', 'lib/workflows/merge.js': '', 'lib/workflows/approve.js': '', 'lib/review-governance.js': '', 'lib/feature-closeout.js': '' });
    try {
      const nodes = [
        node('gate-and-auth', ['lib/workflows/auth-gate.js', 'lib/workflows/approve.js', 'lib/workflows/merge.js', 'lib/review-governance.js', 'lib/feature-closeout.js'], ['tests/unit/missing.test.js']),
      ];
      const r = rules.checkGovernanceDriftGuard(root, { nodes });
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /missing\.test\.js/.test(v)), r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('覆盖完整且单测存在 → 通过', () => {
    const root = fixture({
      'lib/workflows/auth-gate.js': '',
      'lib/workflows/merge.js': '',
      'lib/workflows/approve.js': '',
      'lib/review-governance.js': '',
      'lib/feature-closeout.js': '',
      'tests/unit/a.test.js': '// x\n',
    });
    try {
      const nodes = [
        node('gate-and-auth', ['lib/workflows/auth-gate.js', 'lib/workflows/approve.js', 'lib/workflows/merge.js', 'lib/review-governance.js', 'lib/feature-closeout.js'], ['tests/unit/a.test.js']),
      ];
      const r = rules.checkGovernanceDriftGuard(root, { nodes });
      assert.strictEqual(r.ok, true, r.violations.join('; '));
    } finally { cleanup(root); }
  });

  test('真实仓库治理面零孤儿、零悬空', () => {
    const r = rules.checkGovernanceDriftGuard(PROJECT_ROOT);
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });
});

describe('聚合入口与 L0/L1-Premerge 树节点', () => {
  test('runGovernanceInvariants 在真实仓库通过', () => {
    const r = rules.runGovernanceInvariants(PROJECT_ROOT);
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('AcceptanceTree 注册 governance-invariants-lint（L0）与 approval-authenticity-premerge（L1-Premerge）', () => {
    const l0 = tree.getNode('governance-invariants-lint');
    assert.ok(l0, '缺少 L0 governance-invariants-lint 节点');
    assert.strictEqual(l0.layer, tree.LAYERS.L0);
    assert.ok(l0.checker.paths.includes('scripts/lint-runner.js'));
    assert.ok(l0.checker.args.includes('--governance-invariants'));
    const pre = tree.getNode('approval-authenticity-premerge');
    assert.ok(pre, '缺少 L1-Premerge approval-authenticity-premerge 节点');
    assert.strictEqual(pre.layer, tree.LAYERS.L1_PREMERGE);
  });

  test('新单测已注册进 L1-Quick 节点，改治理文件必命中', () => {
    const gate = tree.getNode('gate-and-auth');
    assert.ok(gate.unit_tests.includes('tests/unit/approve-authenticity-hardening.test.js'));
    const mergeNode = tree.getNode('merge-and-gate2');
    assert.ok(mergeNode.unit_tests.includes('tests/unit/approve-authenticity-hardening.test.js'));
    const gov = tree.getNode('review-governance');
    assert.ok(gov.unit_tests.includes('tests/unit/governance-invariants-lint.test.js'));

    const selected = tree.testsForChangedFiles(['lib/workflows/auth-gate.js']);
    assert.ok(selected.tests.includes('tests/unit/approve-authenticity-hardening.test.js'));
    const govSelected = tree.testsForChangedFiles(['lib/review-governance.js']);
    assert.ok(govSelected.tests.includes('tests/unit/governance-invariants-lint.test.js'));
  });
});
