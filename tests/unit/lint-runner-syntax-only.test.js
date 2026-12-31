'use strict';
/**
 * P2-4: `--syntax-only` must actually execute `node --check` / `bash -n`.
 * These tests drive the shared rule directly (the CLI's ROOT is the repo, so a
 * temp fixture is exercised through `runSyntaxAndHygiene`).
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runSyntaxAndHygiene } = require('../../lib/infra/acceptance-rules');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-only-'));
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib/good.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, 'scripts/good.sh'), '#!/usr/bin/env bash\necho ok\n');
  return root;
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

test('合法 JS/Shell → 通过', () => {
  const root = fixture();
  try {
    const r = runSyntaxAndHygiene(root, { files: ['lib/good.js', 'scripts/good.sh'] });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  } finally { cleanup(root); }
});

test('JS 语法错误 → 非 0（阻断）', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/bad.js'), 'function ( {\n');
    const r = runSyntaxAndHygiene(root, { files: ['lib/bad.js'] });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /lib\/bad\.js/.test(v)), r.violations.join('; '));
  } finally { cleanup(root); }
});

test('Shell 语法错误 → 非 0（阻断）', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'scripts/bad.sh'), '#!/usr/bin/env bash\nif true; then\n  echo x\n');
    const r = runSyntaxAndHygiene(root, { files: ['scripts/bad.sh'] });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /scripts\/bad\.sh/.test(v)), r.violations.join('; '));
  } finally { cleanup(root); }
});

test('全量扫描能发现坏文件（不传 files）', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/bad.js'), 'const = ;\n');
    const r = runSyntaxAndHygiene(root);
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /lib\/bad\.js/.test(v)), r.violations.join('; '));
  } finally { cleanup(root); }
});

test('.cjs 合法与非法语法校验', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/good.cjs'), 'module.exports = { ok: true };\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['lib/good.cjs'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));

    fs.writeFileSync(path.join(root, 'lib/bad.cjs'), 'const x = {;\n');
    const badRes = runSyntaxAndHygiene(root, { files: ['lib/bad.cjs'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/bad\.cjs: 语法错误/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('.mjs ES 模块合法与非法语法校验', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/good.mjs'), 'export const value = 42;\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['lib/good.mjs'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));

    fs.writeFileSync(path.join(root, 'lib/bad.mjs'), 'export const = 42;\n');
    const badRes = runSyntaxAndHygiene(root, { files: ['lib/bad.mjs'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/bad\.mjs: 语法错误/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('bin/ node shebang 文件合法（含单行 shebang）与非法语法校验', () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'bin/good-cli'), '#!/usr/bin/env node\nconsole.log("ok");\n');
    fs.writeFileSync(path.join(root, 'bin/shebang-only'), '#!/usr/bin/env node');
    const okRes = runSyntaxAndHygiene(root, { files: ['bin/good-cli', 'bin/shebang-only'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));

    fs.writeFileSync(path.join(root, 'bin/bad-cli'), '#!/usr/bin/env node\nfunction ( {\n');
    const badRes = runSyntaxAndHygiene(root, { files: ['bin/bad-cli'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /bin\/bad-cli: 语法错误/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('UTF-8 BOM 文件（含 BOM + shebang）合法与非法语法校验', () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'lib/bom-good.js'), '\uFEFFmodule.exports = 1;\n');
    fs.writeFileSync(path.join(root, 'bin/bom-cli'), '\uFEFF#!/usr/bin/env node\nprocess.exit(0);\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['lib/bom-good.js', 'bin/bom-cli'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));

    fs.writeFileSync(path.join(root, 'lib/bom-bad.js'), '\uFEFFconst = ;\n');
    const badRes = runSyntaxAndHygiene(root, { files: ['lib/bom-bad.js'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/bom-bad\.js: 语法错误/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('回归：.js/.cjs/bin node 校验不派生 node --check 子进程，.mjs 保持 node --check', () => {
  const childProcess = require('node:child_process');
  const rulesPath = require.resolve('../../lib/infra/acceptance-rules');
  const origExecFileSync = childProcess.execFileSync;
  const origCached = require.cache[rulesPath];
  const calls = [];
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'lib/good.cjs'), 'module.exports = 2;\n');
    fs.writeFileSync(path.join(root, 'lib/good.mjs'), 'export default 3;\n');
    fs.writeFileSync(path.join(root, 'bin/good-cli'), '#!/usr/bin/env node\nconst a = 1;\n');

    childProcess.execFileSync = (cmd, args, opts) => {
      calls.push({ cmd, args: Array.isArray(args) ? [...args] : [] });
      return origExecFileSync(cmd, args, opts);
    };
    delete require.cache[rulesPath];
    const freshRules = require(rulesPath);

    const jsRes = freshRules.runSyntaxAndHygiene(root, { files: ['lib/good.js', 'lib/good.cjs', 'bin/good-cli'] });
    assert.strictEqual(jsRes.ok, true, jsRes.violations.join('; '));
    assert.strictEqual(calls.length, 0, `expected 0 subprocess spawns for JS, got: ${JSON.stringify(calls)}`);

    const mjsRes = freshRules.runSyntaxAndHygiene(root, { files: ['lib/good.mjs'] });
    assert.strictEqual(mjsRes.ok, true, mjsRes.violations.join('; '));
    assert.strictEqual(calls.length, 1, `expected 1 subprocess spawn for .mjs, got: ${JSON.stringify(calls)}`);
    assert.strictEqual(calls[0].cmd, process.execPath);
    assert.strictEqual(calls[0].args[0], '--check');
  } finally {
    childProcess.execFileSync = origExecFileSync;
    if (origCached) require.cache[rulesPath] = origCached;
    else delete require.cache[rulesPath];
    cleanup(root);
  }
});
