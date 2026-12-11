'use strict';
/**
 * P2-6: `--tier quick` must never silently return 0 when an executable file
 * changed but no owned test was selected. Pure docs may skip; everything else
 * falls back to the full unit suite.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const UNIT_ROOT = path.join(PROJECT_ROOT, 'tests/unit');

async function load() {
  return import('../../scripts/run-unit-tests.mjs');
}

test('全部纯文档变更 → 允许跳过', async () => {
  const { selectQuickTests } = await load();
  const r = selectQuickTests(['docs/design/loopx-workflow-design.md', 'specs/features/x/05-evidence.md'], PROJECT_ROOT, UNIT_ROOT);
  assert.strictEqual(r.skip, true);
  assert.strictEqual(r.fallback, false);
  assert.deepStrictEqual(r.files, []);
});

test('scripts/lint-runner.js 未命中专属单测 → fail-safe 回退全量', async () => {
  const { selectQuickTests } = await load();
  const r = selectQuickTests(['scripts/lint-runner.js'], PROJECT_ROOT, UNIT_ROOT);
  assert.strictEqual(r.skip, false);
  assert.strictEqual(r.fallback, true);
  assert.ok(r.files.length > 0, '回退必须真正选择全部单测');
});

test('package-lock.json / .github / skills/*.md 均回退全量', async () => {
  const { selectQuickTests } = await load();
  for (const file of ['package-lock.json', '.github/workflows/proof-freshness.yml', 'skills/verification-harness/SKILL.md']) {
    const r = selectQuickTests([file], PROJECT_ROOT, UNIT_ROOT);
    assert.strictEqual(r.fallback, true, `${file} 必须回退全量`);
    assert.ok(r.files.length > 0);
  }
});

test('命中专属单测 → 只跑映射到的测试，不回退', async () => {
  const { selectQuickTests } = await load();
  const r = selectQuickTests(['lib/workflows/review.js'], PROJECT_ROOT, UNIT_ROOT);
  assert.strictEqual(r.fallback, false);
  assert.strictEqual(r.skip, false);
  assert.ok(r.files.length > 0, 'review-adapter 应映射到既有单测');
});
