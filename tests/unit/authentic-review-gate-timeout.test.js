'use strict';
/**
 * Issue #174：review 四门禁单命令预算与超时可辨认性（ADR-0031）。
 *
 * 锁住三件事：
 *   - `test` 门禁默认预算 900000ms，其余门禁维持 300000ms；
 *   - `AUTHENTIC_REVIEW_GATE_TIMEOUT_TEST_MS` 可覆盖，非法值 fail-closed；
 *   - `spawnSync` 超时记为 `FAILED (timeout)`，不再伪装成 `FAILED (exit null)`；
 *     该值在 validation matrix 中仍判 failed（超时仍阻断，映射语义不变）。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.resolve(__dirname, '../../skills/code-review/scripts/authentic-review.js');
const EVIDENCE_BUILDER = path.resolve(__dirname, '../../skills/code-review/scripts/evidence-builder.js');
const ENV_NAME = 'AUTHENTIC_REVIEW_GATE_TIMEOUT_TEST_MS';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auth-gate-timeout-'));
}

// 在子进程中驱动 gates()，避免 process.exit / 进程级常量污染测试进程。
function runDriver(env, source) {
  const dir = makeTmpDir();
  const driver = path.join(dir, 'driver.js');
  fs.writeFileSync(driver, source, 'utf8');
  const res = spawnSync(process.execPath, [driver, SCRIPT], {
    cwd: path.dirname(SCRIPT),
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 60000,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return res;
}

function writeMockGateBin(dir, body) {
  const file = path.join(dir, 'npm');
  fs.writeFileSync(file, ['#!/usr/bin/env bash', body].join('\n'), { mode: 0o755 });
  return file;
}

describe('Issue #174 gate timeout budget', () => {
  test('default budgets: test=900000ms, other gates stay 300000ms', () => {
    const mod = require(SCRIPT);
    assert.deepStrictEqual(mod.GATE_TIMEOUTS, {
      typecheck: 300000,
      lint: 300000,
      build: 300000,
      test: 900000,
    });
    assert.strictEqual(mod.GATE_TIMEOUT_MAX_MS, 1800000);
  });

  test('timeout is recorded as FAILED (timeout) with elapsed and budget, never exit null', () => {
    const dir = makeTmpDir();
    try {
      const mock = writeMockGateBin(dir, [
        'if [ "$2" = "test" ]; then sleep 5; fi',
        'exit 0',
      ].join('\n'));
      const res = runDriver({
        AUTHENTIC_REVIEW_GATES_BIN: mock,
        [ENV_NAME]: '150',
      }, [
        'const mod = require(process.argv[2]);',
        "process.stdout.write(JSON.stringify(mod.gates({ noCache: true, env: process.env })));",
      ].join('\n'));
      assert.strictEqual(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.test, 'FAILED (timeout)');
      assert.ok(!res.stdout.includes('exit null'), 'timeout must not be formatted as exit null');
      assert.match(res.stderr, /\[gate\] test FAILED \(timeout\) elapsed_ms=\d+ budget_ms=150/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('valid override is applied to the test gate budget', () => {
    const dir = makeTmpDir();
    try {
      const mock = writeMockGateBin(dir, 'exit 0');
      const res = runDriver({
        AUTHENTIC_REVIEW_GATES_BIN: mock,
        [ENV_NAME]: '1800000',
      }, [
        'const mod = require(process.argv[2]);',
        "process.stdout.write(JSON.stringify(mod.gates({ noCache: true, env: process.env })));",
      ].join('\n'));
      assert.strictEqual(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.test, 'PASSED');
      assert.match(res.stderr, /\[gate\] test PASSED elapsed_ms=\d+ budget_ms=1800000/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const bad of ['0', '-1', '1800001', 'abc', '900.5']) {
    test(`invalid ${ENV_NAME}=${bad} fails closed instead of falling back to default`, () => {
      const res = runDriver({ [ENV_NAME]: bad }, 'require(process.argv[2]);');
      assert.strictEqual(res.status, 1, `expected fail-closed exit 1 for ${bad}: ${res.stderr}`);
      assert.match(res.stderr, /\[FAIL-CLOSED\] AUTHENTIC_REVIEW_GATE_TIMEOUT_TEST_MS/);
    });
  }

  test('FAILED (timeout) stays a blocking failed row in the validation matrix', () => {
    const { buildValidationMatrix } = require(EVIDENCE_BUILDER);
    const rows = buildValidationMatrix({
      typecheck: 'PASSED',
      lint: 'PASSED',
      build: 'PASSED',
      test: 'FAILED (timeout)',
    }, { headOid: 'a'.repeat(40) });
    const row = rows.find(r => r.case_id === 'test');
    assert.ok(row, 'test row must exist');
    assert.strictEqual(row.status, 'failed');
    assert.strictEqual(row.result, 'FAILED (timeout)');
    assert.strictEqual(row.exit_code, 1);
    assert.ok(row.failure_attribution, 'timeout stays attributable (still blocks)');
  });
});
