'use strict';
/**
 * P2-8: `runCliSurfaceReceipt` must degrade honestly. A local oracle that cannot
 * run records an `unavailable` receipt (and returns 0) so the pre-review gate can
 * still demand `--allow-unverified-gates`; `LOOPX_CHECK_CLI_SURFACE=strict`
 * restores the hard local failure.
 */
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const check = require('../../lib/workflows/check');
const { readAcceptableTreeReceipts, acceptableTreeReceiptDir } = require('../../lib/workflows/gate-cache');

const tempDirs = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function makeCtx(exitCode) {
  const projectRoot = scratch('cli-surface-project-');
  const workflowRoot = scratch('cli-surface-workflow-');
  const scriptDir = path.join(workflowRoot, 'skills/verification-harness/scripts');
  fs.mkdirSync(scriptDir, { recursive: true });
  fs.writeFileSync(path.join(scriptDir, 'prove-cli-surface.js'), `process.exit(${exitCode});\n`);
  return {
    projectRoot,
    workflowRoot,
    env: { ...process.env, LOOPX_USAGE_PING: '0' },
    out: () => {},
    errt: () => {},
  };
}

test('oracle 失败 → 记录 unavailable 回执并返回 0', () => {
  const ctx = makeCtx(1);
  const prev = process.env.LOOPX_CHECK_CLI_SURFACE;
  delete process.env.LOOPX_CHECK_CLI_SURFACE;
  try {
    const code = check.runCliSurfaceReceipt(ctx);
    assert.strictEqual(code, 0);
    const receipt = readAcceptableTreeReceipts(ctx.projectRoot)['cli-surface-oracle'];
    assert.ok(receipt, 'must write a cli-surface-oracle receipt');
    assert.strictEqual(receipt.status, 'unavailable');
    assert.ok(fs.existsSync(acceptableTreeReceiptDir(ctx.projectRoot)));
    assert.strictEqual(check.cliSurfaceReceiptFresh(ctx), false, 'unavailable is not fresh/passed');
  } finally {
    if (prev === undefined) delete process.env.LOOPX_CHECK_CLI_SURFACE;
    else process.env.LOOPX_CHECK_CLI_SURFACE = prev;
  }
});

test('LOOPX_CHECK_CLI_SURFACE=strict → oracle 失败即非 0', () => {
  const ctx = makeCtx(3);
  const prev = process.env.LOOPX_CHECK_CLI_SURFACE;
  process.env.LOOPX_CHECK_CLI_SURFACE = 'strict';
  try {
    const code = check.runCliSurfaceReceipt(ctx);
    assert.notStrictEqual(code, 0, 'strict 模式必须 fail-closed');
  } finally {
    if (prev === undefined) delete process.env.LOOPX_CHECK_CLI_SURFACE;
    else process.env.LOOPX_CHECK_CLI_SURFACE = prev;
  }
});

test('LOOPX_CHECK_CLI_SURFACE=0 → 跳过且不写回执', () => {
  const ctx = makeCtx(1);
  const prev = process.env.LOOPX_CHECK_CLI_SURFACE;
  process.env.LOOPX_CHECK_CLI_SURFACE = '0';
  try {
    const code = check.runCliSurfaceReceipt(ctx);
    assert.strictEqual(code, 0);
    assert.deepStrictEqual(readAcceptableTreeReceipts(ctx.projectRoot), {});
  } finally {
    if (prev === undefined) delete process.env.LOOPX_CHECK_CLI_SURFACE;
    else process.env.LOOPX_CHECK_CLI_SURFACE = prev;
  }
});
