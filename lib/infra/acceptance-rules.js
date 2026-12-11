// @ts-check
'use strict';

/**
 * Deterministic L0 acceptance rules shared by `scripts/lint-runner.js` and the
 * pre-review admission gate (ADR-0034 D1). Both callers must agree byte for
 * byte, so the rules live here rather than being duplicated.
 *
 * These are filesystem-only checks: no network, no child process, no git.
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * @param {string} dir
 * @param {(rel: string) => void} visitor
 * @param {string} base
 */
function walk(dir, visitor, base) {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, visitor, base);
    else if (ent.isFile()) visitor(path.relative(base, full).replace(/\\/g, '/'));
  }
}

/**
 * `docs/adr/*.md` and `docs/adr/README.md` must index each other bidirectionally.
 * Both directions are aggregated (no early exit) so one run reports every drift.
 *
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkAdrIndex(root) {
  const adrDir = path.join(root, 'docs', 'adr');
  const readme = path.join(adrDir, 'README.md');
  /** @type {string[]} */
  const violations = [];
  if (!fs.existsSync(adrDir)) return { ok: true, violations };
  if (!fs.existsSync(readme)) {
    return { ok: false, violations: ['docs/adr/README.md 缺失，ADR 索引无法校验'] };
  }
  const readmeText = fs.readFileSync(readme, 'utf8');
  const files = fs.readdirSync(adrDir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .sort();
  const fileset = new Set(files);
  for (const name of files) {
    if (!readmeText.includes(name)) {
      violations.push(`docs/adr/${name} 未登记在 docs/adr/README.md 索引中`);
    }
  }
  const referenced = new Set(
    (readmeText.match(/\b[0-9]{4}-[a-z0-9-]+\.md\b/g) || []),
  );
  for (const ref of [...referenced].sort()) {
    if (!fileset.has(ref)) {
      violations.push(`docs/adr/README.md 索引引用了不存在的文件: docs/adr/${ref}`);
    }
  }
  return { ok: violations.length === 0, violations };
}

/**
 * Tests must never write into (or copy into) the real checkout. Mutating `fs.*`
 * calls anchored on `PROJECT_ROOT`/`REAL_PROJECT_ROOT` are forbidden; use
 * `createHermeticRepo()` instead. Read-only `cwd: PROJECT_ROOT` git probes stay
 * legal. `loopx-allow:` suppresses a single line intentionally.
 *
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkTestsCwdHygiene(root) {
  const testsDir = path.join(root, 'tests');
  /** @type {string[]} */
  const violations = [];
  if (!fs.existsSync(testsDir)) return { ok: true, violations };
  /** @type {string[]} */
  const files = [];
  walk(testsDir, (rel) => {
    if (/\.(js|cjs|mjs)$/.test(rel)) files.push(rel);
  }, root);
  const rootAnchor = '(?:PROJECT_ROOT|REAL_PROJECT_ROOT)';
  const writeIntoRoot = new RegExp(
    `\\b(?:writeFileSync|appendFileSync|mkdirSync|rmSync|rmdirSync|unlinkSync|renameSync)\\s*\\(\\s*(?:path\\.join\\(\\s*)?${rootAnchor}\\b`,
  );
  const copyIntoRoot = new RegExp(
    `\\b(?:copyFileSync|cpSync)\\s*\\([^,]*,\\s*(?:path\\.join\\(\\s*)?${rootAnchor}\\b`,
  );
  for (const rel of files) {
    const abs = path.join(root, rel);
    let lines;
    try { lines = fs.readFileSync(abs, 'utf8').split('\n'); } catch (_) { continue; }
    lines.forEach((line, idx) => {
      if (/loopx-allow:\s*\S+/.test(line)) return;
      if (writeIntoRoot.test(line) || copyIntoRoot.test(line)) {
        violations.push(`${rel}:${idx + 1} 禁止在真实项目根上执行写操作（改用 createHermeticRepo() 沙箱）`);
      }
    });
  }
  return { ok: violations.length === 0, violations };
}

module.exports = { checkAdrIndex, checkTestsCwdHygiene };
