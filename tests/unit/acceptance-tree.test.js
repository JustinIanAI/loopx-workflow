'use strict';
/**
 * Feature: acceptance-tree-l0-l1 — AcceptanceTree 纯领域引擎回归（ADR-0034 D1 / Q5 命名对齐）
 *
 * 覆盖：
 *   - 三角色（checker / input_refs / output_refs）两两不相交的协议校验
 *   - 六态投影 unverified|recorded|current|stale|failed|unavailable
 *   - 输入摘要稳定、且不受 output_refs 影响
 *   - 反向测试映射（改动测试文件反查 owner surface）
 *   - `merge-and-gate2` L1-Quick 节点补盲（merge.js 不再 0 单测倒挂）
 *   - 历史 `acceptable-tree.js` 薄兼容重导出
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const tree = require('../../lib/domain/verify-tree');

const {
  LAYERS,
  STATES,
  VerifyTreeProtocolError,
  normalizeRef,
  refsOverlap,
  validateNode,
  buildVerifyTree,
  VERIFY_TREE_NODES,
  TREE,
  getNode,
  computeNodeInputDigest,
  observeVerifyTree,
  isBlocked,
  testsForChangedFiles,
} = tree;

const PROJECT_ROOT = path.resolve(__dirname, '../..');

function node(overrides = {}) {
  return {
    id: 'fixture',
    layer: LAYERS.L0,
    title: 'fixture',
    checker: { id: 'checker', paths: ['scripts/check.js'], args: [] },
    input_refs: ['lib'],
    output_refs: ['.loopx/state/acceptable-tree/fixture.json'],
    ...overrides,
  };
}

describe('normalizeRef / refsOverlap：路径前缀语义', () => {
  test('去掉 ./、首尾斜杠，并截断 glob 到字面目录前缀', () => {
    assert.strictEqual(normalizeRef('./lib/domain/'), 'lib/domain');
    assert.strictEqual(normalizeRef('/lib/**/*.js'), 'lib');
    assert.strictEqual(normalizeRef('scripts/*.sh'), 'scripts');
    assert.strictEqual(normalizeRef('  '), '');
  });

  test('目录前缀相交，但 library 不是 lib 的子路径', () => {
    assert.strictEqual(refsOverlap('lib', 'lib/domain/x.js'), true);
    assert.strictEqual(refsOverlap('lib/domain', 'lib/domain'), true);
    assert.strictEqual(refsOverlap('lib', 'library/x.js'), false);
    assert.strictEqual(refsOverlap('bin', 'lib'), false);
    assert.strictEqual(refsOverlap('', 'lib'), false);
  });
});

describe('validateNode：三角色两两不相交（协议硬约束）', () => {
  test('合法节点原样返回', () => {
    const n = node();
    assert.strictEqual(validateNode(n), n);
  });

  test('checker 与 input_refs 相交 → 抛协议错误', () => {
    assert.throws(
      () => validateNode(node({ input_refs: ['scripts'] })),
      (err) => err instanceof VerifyTreeProtocolError && /checker.*input_refs/.test(err.message),
    );
  });

  test('input_refs 与 output_refs 相交 → 抛协议错误', () => {
    assert.throws(
      () => validateNode(node({ output_refs: ['lib/receipt.json'] })),
      (err) => err instanceof VerifyTreeProtocolError && /input_refs.*output_refs/.test(err.message),
    );
  });

  test('checker 与 output_refs 相交 → 抛协议错误', () => {
    assert.throws(
      () => validateNode(node({ output_refs: ['scripts'] })),
      (err) => err instanceof VerifyTreeProtocolError && /checker.*output_refs/.test(err.message),
    );
  });

  test('缺少 checker / 空 input_refs / 空 output_refs 都拒绝', () => {
    assert.throws(() => validateNode(node({ checker: null })), /checker is required/);
    assert.throws(() => validateNode(node({ input_refs: [] })), /input_refs must be non-empty/);
    assert.throws(() => validateNode(node({ output_refs: [] })), /output_refs must be non-empty/);
    assert.throws(() => validateNode(null), /node must be an object/);
  });
});

describe('TREE：仓库声明式验收树', () => {
  test('节点唯一、全部通过协议校验，覆盖三层', () => {
    assert.strictEqual(TREE.length, VERIFY_TREE_NODES.length);
    const ids = new Set(TREE.map((n) => n.id));
    assert.strictEqual(ids.size, TREE.length, '节点 id 必须唯一');
    for (const n of TREE) validateNode(n);
    assert.ok(TREE.some((n) => n.layer === LAYERS.L0));
    assert.ok(TREE.some((n) => n.layer === LAYERS.L1_QUICK));
    assert.ok(TREE.some((n) => n.layer === LAYERS.L1_PREMERGE));
  });

  test('重复 id 的树被拒绝', () => {
    assert.throws(() => buildVerifyTree([node(), node()]), /duplicate node id/);
  });

  test('getNode 命中与未命中', () => {
    assert.strictEqual(getNode('acceptance-tree-core').layer, LAYERS.L1_QUICK);
    assert.strictEqual(getNode('does-not-exist'), null);
  });
});

describe('computeNodeInputDigest：输入摘要', () => {
  test('缺失任何输入 → null', () => {
    const io = { readDigest: (ref) => (ref === 'lib' ? 'x' : null) };
    assert.strictEqual(computeNodeInputDigest(node(), io), null);
  });

  test('相同输入得到相同摘要；output_refs 不影响摘要', () => {
    const io = { readDigest: (ref) => `digest:${ref}` };
    const a = node({ output_refs: ['.loopx/a.json'] });
    const b = node({ output_refs: ['.loopx/b.json'] });
    assert.strictEqual(computeNodeInputDigest(a, io), computeNodeInputDigest(b, io));
  });

  test('输入变更即摘要变更', () => {
    const a = computeNodeInputDigest(node(), { readDigest: (r) => `d1:${r}` });
    const b = computeNodeInputDigest(node(), { readDigest: (r) => `d2:${r}` });
    assert.notStrictEqual(a, b);
  });

  test('缺少 io.readDigest 直接报错', () => {
    assert.throws(() => computeNodeInputDigest(node(), {}), /requires io.readDigest/);
  });

  test('checker.args 参与摘要：改参数即失效（P2-3）', () => {
    const io = { readDigest: (ref) => `digest:${ref}` };
    const loose = node({ checker: { id: 'tsc', paths: ['scripts/check.js'], args: ['--noEmit'] } });
    const strict = node({ checker: { id: 'tsc', paths: ['scripts/check.js'], args: ['--noEmit', '--strict'] } });
    assert.notStrictEqual(
      computeNodeInputDigest(loose, io),
      computeNodeInputDigest(strict, io),
      '不同 checker.args 必须得到不同摘要',
    );
  });

  test('checker.id 参与摘要', () => {
    const io = { readDigest: (ref) => `digest:${ref}` };
    const a = node({ checker: { id: 'a', paths: ['scripts/check.js'], args: [] } });
    const b = node({ checker: { id: 'b', paths: ['scripts/check.js'], args: [] } });
    assert.notStrictEqual(computeNodeInputDigest(a, io), computeNodeInputDigest(b, io));
  });

  test('args 变更使旧回执变 stale（P2-3 反例）', () => {
    const io = { readDigest: (ref) => `digest:${ref}` };
    const baseNode = getNode('acceptance-tree-core');
    const oldDigest = computeNodeInputDigest(baseNode, io);
    const changed = { ...baseNode, checker: { ...baseNode.checker, args: ['--strict'] } };
    const obs = observeVerifyTree({
      nodes: [changed],
      io,
      receipts: { 'acceptance-tree-core': { source_digest: oldDigest, status: 'passed' } },
    });
    assert.strictEqual(obs.nodes[0].state, STATES.STALE);
  });
});

describe('observeVerifyTree：六态投影', () => {
  const io = { readDigest: (ref) => (ref.includes('missing') ? null : `digest:${ref}`) };
  const nodes = [getNode('acceptance-tree-core')];
  const liveDigital = computeNodeInputDigest(nodes[0], io);

  test('无回执 → unverified', () => {
    const obs = observeVerifyTree({ nodes, io, receipts: {} });
    assert.strictEqual(obs.nodes[0].state, STATES.UNVERIFIED);
    assert.ok(obs.plan.l1QuickTests.length > 0, '未验证节点应产生待跑单测计划');
  });

  test('摘要一致 + passed → current', () => {
    const obs = observeVerifyTree({ nodes, io, receipts: { 'acceptance-tree-core': { source_digest: liveDigital, status: 'passed' } } });
    assert.strictEqual(obs.nodes[0].state, STATES.CURRENT);
    assert.deepStrictEqual(obs.plan.affectedSurfaces, []);
  });

  test('摘要一致 + recorded → recorded（非阻塞）', () => {
    const obs = observeVerifyTree({ nodes, io, receipts: { 'acceptance-tree-core': { source_digest: liveDigital, status: 'recorded' } } });
    assert.strictEqual(obs.nodes[0].state, STATES.RECORDED);
    assert.strictEqual(isBlocked(obs), false);
  });

  test('摘要漂移 → stale', () => {
    const obs = observeVerifyTree({ nodes, io, receipts: { 'acceptance-tree-core': { source_digest: 'old', status: 'passed' } } });
    assert.strictEqual(obs.nodes[0].state, STATES.STALE);
  });

  test('摘要一致 + failed → failed，并视为 blocker', () => {
    const obs = observeVerifyTree({ nodes, io, receipts: { 'acceptance-tree-core': { source_digest: liveDigital, status: 'failed' } } });
    assert.strictEqual(obs.nodes[0].state, STATES.FAILED);
    assert.strictEqual(isBlocked(obs), true);
  });

  test('输入不可读 → unavailable，并视为 blocker', () => {
    const missingIo = { readDigest: () => null };
    const obs = observeVerifyTree({ nodes, io: missingIo, receipts: {} });
    assert.strictEqual(obs.nodes[0].state, STATES.UNAVAILABLE);
    assert.strictEqual(isBlocked(obs), true);
  });

  test('单遍扫描 + 按次观测 memo：每个唯一 ref 至多调用 io.readDigest 一次', () => {
    /** @type {Map<string, number>} */
    const counts = new Map();
    const countingIo = {
      readDigest(ref) {
        counts.set(ref, (counts.get(ref) || 0) + 1);
        return `digest:${ref}`;
      },
    };
    const obs = observeVerifyTree({ nodes: VERIFY_TREE_NODES, io: countingIo, receipts: {} });
    assert.strictEqual(obs.nodes.length, VERIFY_TREE_NODES.length);
    assert.ok(counts.size > 0, '必须实际读取至少一个 ref');
    for (const [ref, count] of counts.entries()) {
      assert.strictEqual(count, 1, `ref ${ref} 在单次 observeVerifyTree 中只应读取一次，实际 ${count} 次`);
    }
  });

  test('io.readDigest 抛错 → unavailable 且不中断其它节点', () => {
    const throwingIo = {
      readDigest(ref) {
        if (ref === 'lib/domain/verify-tree.js') throw new Error('boom');
        return `digest:${ref}`;
      },
    };
    const obs = observeVerifyTree({ nodes, io: throwingIo, receipts: {} });
    assert.strictEqual(obs.nodes[0].state, STATES.UNAVAILABLE);
    assert.strictEqual(obs.nodes[0].digest, null);
  });
});

describe('testsForChangedFiles：反向测试映射', () => {
  test('改动测试文件反查 owner surface', () => {
    const r = testsForChangedFiles(['tests/unit/acceptance-tree.test.js']);
    assert.ok(r.surfaces.includes('acceptance-tree-core'), '测试文件应映射回 owner 节点');
    assert.ok(r.tests.includes('tests/unit/acceptance-tree.test.js'));
  });

  test('改动源码按 input_refs 选中节点', () => {
    const r = testsForChangedFiles(['lib/workflows/gate-cache.js']);
    assert.ok(r.surfaces.includes('check-and-receipt'));
    assert.ok(r.tests.includes('tests/unit/gate-cache.test.js'));
  });

  test('无交集返回空集', () => {
    const r = testsForChangedFiles(['UNMAPPED.md']);
    assert.deepStrictEqual(r.surfaces, []);
    assert.deepStrictEqual(r.tests, []);
  });
});

describe('merge-and-gate2：L1-Quick 合入 / Gate2 盲区补测节点', () => {
  const n = getNode('merge-and-gate2');

  test('节点存在且位于 L1-Quick', () => {
    assert.ok(n, 'merge-and-gate2 节点必须存在');
    assert.strictEqual(n.layer, LAYERS.L1_QUICK);
  });

  test('input_refs 覆盖 merge / auth-gate / approve', () => {
    for (const ref of ['lib/workflows/merge.js', 'lib/workflows/auth-gate.js', 'lib/workflows/approve.js']) {
      assert.ok(n.input_refs.includes(ref), `input_refs 必须包含 ${ref}`);
    }
  });

  test('三角色路径两两不相交', () => {
    assert.strictEqual(validateNode(n), n);
  });

  test('声明的治理/合入专测全部存在', () => {
    for (const t of n.unit_tests) {
      assert.ok(fs.existsSync(path.join(PROJECT_ROOT, t)), `单测必须存在: ${t}`);
    }
  });

  test('改动 lib/workflows/merge.js 必选中 merge-and-gate2 且命中 >= 4 个单测', () => {
    const r = testsForChangedFiles(['lib/workflows/merge.js']);
    assert.ok(r.surfaces.includes('merge-and-gate2'), 'merge.js 必须映射到 merge-and-gate2');
    assert.ok(r.tests.length >= 4, `命中单测数必须 >= 4，实际 ${r.tests.length}`);
    for (const t of r.tests) {
      assert.ok(fs.existsSync(path.join(PROJECT_ROOT, t)), `选中的单测必须存在: ${t}`);
    }
  });

  test('未来 adr-0020/0021/0022 单测可按存在性/模式扩展，且不引入不存在的测试', () => {
    assert.deepStrictEqual([...n.optional_unit_test_globs].sort(), [
      'tests/unit/adr-0020-*.test.js',
      'tests/unit/adr-0021-*.test.js',
      'tests/unit/adr-0022-*.test.js',
    ]);
    const r = testsForChangedFiles(['lib/workflows/merge.js']);
    for (const t of r.tests) assert.ok(!t.includes('*'), `不得选择尚未创建的通配测试: ${t}`);
  });
});
