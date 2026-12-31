'use strict';
/**
 * Issue #92：Gate 授权评论解析必须只有一份实现。
 * The shell copy has been retired; the invariant now lives in lib/workflows/auth-gate.js.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = [
  fs.readFileSync(path.join(__dirname, '../../lib/workflows/auth-gate.js'), 'utf8'),
  fs.readFileSync(path.join(__dirname, '../../lib/workflows/gate1-contract.js'), 'utf8'),
].join('\n');
function occurrences(needle) { return SOURCE.split(needle).length - 1; }

test('三个 Gate 授权路径都调用共享 helper，且 helper 只定义一次', () => {
  assert.strictEqual(occurrences('gateCommentAuthorFromComments(ctx, '), 4);
  assert.strictEqual(occurrences('function gateCommentAuthorFromComments('), 1);
});

test('三处调用点只传 marker、身份条件与必需字段', () => {
  assert.match(SOURCE, /'neq', executor, 'approver'[\s\S]*?gate: '1', mode: 'independent'/);
  assert.match(SOURCE, /'eq', acceptedBy, 'approver'[\s\S]*?gate: '1', mode: 'single_owner'/);
  assert.match(SOURCE, /'eq', acceptedBy, 'principal'[\s\S]*?gate: '2', mode: 'single_owner'/);
});
