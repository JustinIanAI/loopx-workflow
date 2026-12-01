'use strict';
/**
 * 只读审计：确认真实项目 registry 中没有缺少 state_file 的 orphan goal。
 * 本测试不写真实 registry；通用规则由 env-governance.test.js 的 sandbox fixture
 * 覆盖，避免把“文件是否存在”误当成规则验证。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { goalsMissingStateFile } = require('./helpers/registry-audit');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const REGISTRY = path.join(PROJECT_ROOT, '.loopx/registry.json');

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

test('真实项目 registry 只读审计：不存在缺 state_file 的 goal 记录', (t) => {
  if (!fs.existsSync(REGISTRY)) {
    return t.skip('project registry not bootstrapped; read-only audit skipped');
  }

  const before = digest(REGISTRY);
  const registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'));
  const bad = goalsMissingStateFile(registry);

  assert.deepStrictEqual(bad, [],
    `registry 存在缺 state_file 的 orphan goal（会阻塞 loopx migrate-local-state）：${bad.join(', ')}`);
  assert.strictEqual(digest(REGISTRY), before, 'read-only audit must not modify the real registry');
});
