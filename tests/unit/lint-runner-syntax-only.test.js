'use strict';
/**
 * P2-4: `--syntax-only` must actually execute `node --check` / `bash -n`.
 * These tests drive the shared rule directly (the CLI's ROOT is the repo, so a
 * temp fixture is exercised through `runSyntaxAndHygiene`).
 */
const { test, mock } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runSyntaxAndHygiene } = require('../../lib/infra/acceptance-rules');
const { checkJsSyntax, checkJsFileSync, checkSyntaxAsync } = require('../../lib/infra/syntax-check');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-only-'));
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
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

test('.cjs 合法与非法文件检查', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/good.cjs'), 'const x = 42; module.exports = x;\n');
    fs.writeFileSync(path.join(root, 'lib/bad.cjs'), 'const x = ;\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['lib/good.cjs'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));
    const badRes = runSyntaxAndHygiene(root, { files: ['lib/bad.cjs'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/bad\.cjs/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('.mjs 合法与非法文件检查', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/good.mjs'), 'export const value = 1;\n');
    fs.writeFileSync(path.join(root, 'lib/bad.mjs'), 'export const value = ;\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['lib/good.mjs'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));
    const badRes = runSyntaxAndHygiene(root, { files: ['lib/bad.mjs'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/bad\.mjs/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('Node shebang bin/ 脚本合法与非法检查', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'bin/good-cli'), '#!/usr/bin/env node\nconsole.log("ok");\n');
    fs.writeFileSync(path.join(root, 'bin/bad-cli'), '#!/usr/bin/env node\nfunction ( {\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['bin/good-cli'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));
    const badRes = runSyntaxAndHygiene(root, { files: ['bin/bad-cli'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /bin\/bad-cli/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('CommonJS 顶层 return 通过 Module.wrap 校验', () => {
  assert.doesNotThrow(() => {
    checkJsSyntax('if (process.env.SKIP) return;\nmodule.exports = 1;\n', 'lib/early-return.js');
  });
});

test('ESM .js 文件（type: module）回退 node --check 校验合法与非法语法', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'esm-pkg', type: 'module' }));
    fs.writeFileSync(path.join(root, 'lib/esm-good.js'), 'import path from "node:path";\nexport const sep = path.sep;\n');
    fs.writeFileSync(path.join(root, 'lib/esm-bad.js'), 'export const broken = ;\n');
    const okRes = runSyntaxAndHygiene(root, { files: ['lib/esm-good.js'] });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));
    const badRes = runSyntaxAndHygiene(root, { files: ['lib/esm-bad.js'] });
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/esm-bad\.js/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('checkSyntaxAsync 并行检查 .js/.cjs/.mjs/bin/.sh 及 ESM 回退', async () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'esm-pkg', type: 'module' }));
    fs.writeFileSync(path.join(root, 'lib/good.cjs'), 'module.exports = 2;\n');
    fs.writeFileSync(path.join(root, 'lib/good.mjs'), 'export default 3;\n');
    fs.writeFileSync(path.join(root, 'lib/esm-good.js'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(root, 'bin/good-cli'), '#!/usr/bin/env node\nconst a = 1;\n');
    const okRes = await checkSyntaxAsync(root, [
      'lib/good.js',
      'lib/good.cjs',
      'lib/good.mjs',
      'lib/esm-good.js',
      'bin/good-cli',
      'scripts/good.sh',
    ]);
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));

    fs.writeFileSync(path.join(root, 'lib/bad.mjs'), 'export const x = ;\n');
    fs.writeFileSync(path.join(root, 'scripts/bad.sh'), '#!/usr/bin/env bash\nif true; then\n');
    const badRes = await checkSyntaxAsync(root, ['lib/bad.mjs', 'scripts/bad.sh']);
    assert.strictEqual(badRes.ok, false);
    assert.ok(badRes.violations.some((v) => /lib\/bad\.mjs/.test(v)), badRes.violations.join('; '));
    assert.ok(badRes.violations.some((v) => /scripts\/bad\.sh/.test(v)), badRes.violations.join('; '));
  } finally { cleanup(root); }
});

test('回归：常规 .js/.cjs/bin 检查保持进程内 vm.Script，不派生子进程', async () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'lib/a.js'), 'const a = 1;\n');
    fs.writeFileSync(path.join(root, 'lib/b.cjs'), 'module.exports = 2;\n');
    fs.writeFileSync(path.join(root, 'bin/cli'), '#!/usr/bin/env node\nconst c = 3;\n');

    const syncSpy = mock.method(cp, 'execFileSync');
    const asyncSpy = mock.method(cp, 'execFile');
    try {
      checkJsFileSync(path.join(root, 'lib/a.js'), 'lib/a.js');
      checkJsFileSync(path.join(root, 'lib/b.cjs'), 'lib/b.cjs');
      checkJsFileSync(path.join(root, 'bin/cli'), 'bin/cli');
      assert.strictEqual(syncSpy.mock.callCount(), 0, 'checkJsFileSync must not spawn subprocesses for CJS/JS/bin');

      const syncRes = runSyntaxAndHygiene(root, { files: ['lib/a.js', 'lib/b.cjs', 'bin/cli'] });
      assert.strictEqual(syncRes.ok, true, syncRes.violations.join('; '));
      assert.strictEqual(syncSpy.mock.callCount(), 0, 'runSyntaxAndHygiene must stay in-process for JS files');

      const asyncRes = await checkSyntaxAsync(root, ['lib/a.js', 'lib/b.cjs', 'bin/cli']);
      assert.strictEqual(asyncRes.ok, true, asyncRes.violations.join('; '));
      assert.strictEqual(asyncSpy.mock.callCount(), 0, 'checkSyntaxAsync must not spawn subprocesses for JS files');
    } finally {
      syncSpy.mock.restore();
      asyncSpy.mock.restore();
    }
  } finally { cleanup(root); }
});
