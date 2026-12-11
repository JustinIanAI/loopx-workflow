// @ts-check
'use strict';

/**
 * Deterministic L0 acceptance rules shared by `scripts/lint-runner.js` and the
 * pre-review admission gate (ADR-0034 D1). Both callers must agree byte for
 * byte, so the rules live here rather than being duplicated.
 *
 * These checks are local only: no network and no git. `runSyntaxAndHygiene`
 * spawns `node --check` / `bash -n` to validate real syntax (the previous
 * `--syntax-only` mode performed no syntax check at all).
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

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

/** Directories that participate in the L0 syntax surface. */
const SYNTAX_ROOTS = Object.freeze(['bin', 'lib', 'scripts', 'skills', 'tests']);

/**
 * Classify a repo-relative file as `js`, `shell` or `null` (not checked).
 * Mirrors the file selection in `scripts/lint-runner.js`.
 * @param {string} root
 * @param {string} rel
 * @returns {'js'|'shell'|null}
 */
function syntaxKind(root, rel) {
  const posix = rel.replace(/\\/g, '/');
  const top = posix.split('/')[0];
  if (!SYNTAX_ROOTS.includes(top)) return null;
  const abs = path.join(root, posix);
  let stat;
  try { stat = fs.statSync(abs); } catch (_) { return null; }
  if (!stat.isFile()) return null;
  if (posix.endsWith('.sh')) return top === 'tests' ? null : 'shell';
  if (posix.startsWith('scripts/git-hooks/')) return 'shell';
  if (posix.startsWith('bin/')) {
    let first = '';
    try { first = fs.readFileSync(abs, 'utf8').split('\n', 1)[0]; } catch (_) { return null; }
    return /node/.test(first) ? 'js' : 'shell';
  }
  if (/\.(js|cjs|mjs)$/.test(posix)) return 'js';
  return null;
}

/**
 * @param {string} root
 * @returns {string[]} repo-relative candidate files
 */
function listSyntaxCandidates(root) {
  const out = [];
  /** @param {string} relDir */
  const walk = (relDir) => {
    const absDir = path.join(root, relDir);
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const rel = `${relDir}/${entry.name}`.replace(/\\/g, '/');
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  for (const top of SYNTAX_ROOTS) walk(top);
  return out;
}

/**
 * Real JS/Shell syntax check plus `tests/**` cwd hygiene.
 *
 * When `opts.files` (repo-relative) is given, only those files are syntax
 * checked, which keeps the pre-review gate sub-second. With no file list the
 * full production surface is checked (the explicit `--syntax-only` mode).
 *
 * @param {string} root
 * @param {{ files?: string[] }} [opts]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function runSyntaxAndHygiene(root, opts = {}) {
  const violations = [];
  const candidates = Array.isArray(opts.files)
    ? opts.files.map((f) => String(f).replace(/\\/g, '/'))
    : listSyntaxCandidates(root);
  const seen = new Set();
  for (const rel of candidates) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    const kind = syntaxKind(root, rel);
    if (!kind) continue;
    const abs = path.join(root, rel);
    try {
      if (kind === 'js') {
        execFileSync(process.execPath, ['--check', abs], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
      } else {
        execFileSync('bash', ['-n', abs], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
      }
    } catch (err) {
      const detail = String((err && (err.stderr || err.message)) || '').trim().split('\n').slice(0, 3).join(' ');
      violations.push(`${rel}: 语法错误${detail ? ` (${detail})` : ''}`);
    }
  }
  const hygiene = checkTestsCwdHygiene(root);
  violations.push(...hygiene.violations);
  return { ok: violations.length === 0, violations };
}

module.exports = { checkAdrIndex, checkTestsCwdHygiene, runSyntaxAndHygiene, syntaxKind, listSyntaxCandidates };
