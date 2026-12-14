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
