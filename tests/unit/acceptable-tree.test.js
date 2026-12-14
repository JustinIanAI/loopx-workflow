'use strict';
/**
 * Feature: acceptance-tree-l0-l1 — `lib/domain/acceptable-tree.js` 薄兼容重导出回归。
 *
 * Q5 命名对齐后，引擎主模块迁移到 `lib/domain/acceptance-tree.js`；
 * 历史路径仅保留 `module.exports = require('./acceptance-tree');` 的极薄壳，
 * 确保外部历史引用与旧单测不断裂。核心行为回归见 `acceptance-tree.test.js`。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');

const legacy = require('../../lib/domain/acceptable-tree');
const canonical = require('../../lib/domain/acceptance-tree');

describe('acceptable-tree.js：向后兼容薄重导出', () => {
  test('与主模块导出同一对象', () => {
    assert.strictEqual(legacy, canonical);
  });

  test('规范导出全部可见', () => {
    for (const key of [
      'LAYERS',
      'STATES',
      'AcceptanceTreeProtocolError',
      'ACCEPTANCE_TREE_NODES',
      'TREE',
      'getNode',
      'computeNodeInputDigest',
      'observeAcceptanceTree',
      'testsForChangedFiles',
    ]) {
      assert.ok(key in legacy, `兼容壳必须导出 ${key}`);
    }
  });

  test('旧命名别名仍指向规范实现', () => {
    assert.strictEqual(legacy.AcceptableTreeProtocolError, canonical.AcceptanceTreeProtocolError);
    assert.strictEqual(legacy.buildAcceptableTree, canonical.buildAcceptanceTree);
    assert.strictEqual(legacy.ACCEPTABLE_TREE_NODES, canonical.ACCEPTANCE_TREE_NODES);
    assert.strictEqual(legacy.observeAcceptableTree, canonical.observeAcceptanceTree);
  });
});
