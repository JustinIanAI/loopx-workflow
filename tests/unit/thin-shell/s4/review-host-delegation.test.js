'use strict';
/**
 * Story-S4 (thin-shell-capability-adapter / AC-S4-1..AC-S4-3):
 * Verifies thin delegation of skills/code-review/scripts/authentic-review.js,
 * zero model execution inside host-delegation.js, P7/P3/P4 carrier invariants,
 * and migration of mode-a-formal-review-switch.test.js off legacy acceptance-tree.js.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '../../../..');

describe('S4 AC-S4-1/AC-S4-2/AC-S4-3: host delegation & carrier boundaries', () => {
  test('skills/code-review/scripts/authentic-review.js is a thin delegation wrapper only', () => {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js'), 'utf8');
    assert.ok(src.includes('../../../lib/workflows/authentic-review'));
    assert.ok(src.split('\n').length <= 12);
  });

  test('lib/review/host-delegation.js does not invoke any model runner', () => {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/review/host-delegation.js'), 'utf8');
    assert.strictEqual(src.includes("require('./model-runner')"), false);
    assert.strictEqual(src.includes('runReviewAgent'), false);
  });

  test('mode-a-formal-review-switch.test.js imports canonical lib/domain/verify-tree', () => {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'tests/unit/mode-a-formal-review-switch.test.js'), 'utf8');
    assert.strictEqual(src.includes('domain/acceptance-tree'), false);
    assert.ok(src.includes('domain/verify-tree'));
  });
});
