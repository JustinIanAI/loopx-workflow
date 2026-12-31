'use strict';
/**
 * Issue #83：`loopx-flow check` 的门禁子进程必须拿到确定性环境。
 *
 * 编排器启动时会导出 LOOPX_TMP_DIR / LOOPX_REGISTRY，审查通道还会带 REVIEW_*。
 * 这些变量被门禁子进程继承后，依赖 ambient env 的单测在 check 下必红，
 * 而单独 `npm test` 全绿。gate_child_env 负责在 spawn 前剥离。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { isolatedGateEnv } = require('../../lib/workflows/runtime');

const ROOT = path.resolve(__dirname, '../..');
const FLOW = path.join(ROOT, 'bin/loopx-flow');

test('isolatedGateEnv 剥离 LOOPX_TMP_DIR / LOOPX_REGISTRY / REVIEW_*，保留其他变量', () => {
  const env = isolatedGateEnv({
    ...process.env,
    LOOPX_TMP_DIR: '/tmp/should-be-stripped',
    LOOPX_REGISTRY: '/tmp/registry-should-be-stripped',
    REVIEW_TIMEOUT_MS: '1234',
    REVIEW_MODEL: 'deepseek',
    KEEP_ME: 'kept',
  });
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], {
    encoding: 'utf8',
    env,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const childEnv = JSON.parse(r.stdout);
  assert.strictEqual(childEnv.LOOPX_TMP_DIR, undefined, 'LOOPX_TMP_DIR 必须被剥离');
  assert.strictEqual(childEnv.LOOPX_REGISTRY, undefined, 'LOOPX_REGISTRY 必须被剥离');
  assert.strictEqual(childEnv.REVIEW_TIMEOUT_MS, undefined, 'REVIEW_* 必须被剥离');
  assert.strictEqual(childEnv.REVIEW_MODEL, undefined, 'REVIEW_* 必须被剥离');
  assert.strictEqual(childEnv.KEEP_ME, 'kept', '无关变量不得被误删');
});

test('isolatedGateEnv 透传子进程退出码与参数', () => {
  const env = isolatedGateEnv({ ...process.env, LOOPX_TMP_DIR: '/tmp/strip' });
  const r = spawnSync('bash', ['-c', 'exit 7'], { encoding: 'utf8', env });
  assert.strictEqual(r.status, 7);
  const echoed = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a b'], { encoding: 'utf8', env });
  assert.strictEqual(echoed.stdout, 'a b');
});

test('check 与 respond 的四门禁都经过 gate_child_env', () => {
  const checkSource = fs.readFileSync(path.join(path.dirname(FLOW), '../lib/workflows/check.js'), 'utf8');
  assert.match(checkSource, /isolatedGateEnv\(ctx\.env\)/, 'check 门禁循环必须使用 isolatedGateEnv');
  const reviewSource = fs.readFileSync(path.join(path.dirname(FLOW), '../lib/workflows/review.js'), 'utf8');
  assert.match(reviewSource, /isolatedGateEnv\(ctx\.env\)/, 'respond 通道的门禁必须使用 isolatedGateEnv');
});
