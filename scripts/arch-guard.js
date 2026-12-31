#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * Mechanical architecture boundary guard (wired into `npm run lint`).
 * Enforces zero-I/O on pure domain/PR modules and unidirectional dependencies.
 */
const fs = require('node:fs'), path = require('node:path');
const dupGuard = fs.existsSync(path.join(__dirname, 'arch-guard-duplicates.js')) ? require('./arch-guard-duplicates') : null;

const ROOT = path.resolve(__dirname, '..');

/** @param {string} root @param {string} relDir @returns {string[]} */
function listJs(root, relDir) {
  const full = path.join(root, relDir);
  if (!fs.existsSync(full)) return [];
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith('.js')) out.push(path.posix.join(relDir, e.name));
  }
  return out;
}

/** @param {string} root @param {string} relDir @returns {string[]} */
function walkJs(root, relDir) {
  const full = path.join(root, relDir);
  if (!fs.existsSync(full)) return [];
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const child = path.posix.join(relDir, e.name);
    if (e.isDirectory()) out.push(...walkJs(root, child));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(child);
  }
  return out;
}

/** @param {string} [root] */
function runArchGuard(root = ROOT) {
  const DEFAULT_MAX_LINE = 150;
  const DEFAULT_MAX_BYTES = 96 * 1024;
  const MAX_LEN_DISABLE_RE = new RegExp('eslint-disable\\s+max-len');
  const DIRECT_SUBPROC_RE = new RegExp(
    '\\b(?:execFile|execFileSync|spawn|spawnSync|sh)\\(\\s*'
    + '(?:[\'"](?:gh|loopx)[\'"]|(?:[A-Za-z0-9_$.]*loopx[A-Za-z0-9_$.]*'
    + '|(?:real)?gh(?:Bin|Cmd|Cli|Path|Resolved(?:\\.bin)?))\\b)',
    'gi',
  );
  /** @type {string[]} */
  const errors = [];
  const allowPath = path.join(root, 'scripts', 'arch-guard-allowlist.json');
  const allow = fs.existsSync(allowPath) ? JSON.parse(fs.readFileSync(allowPath, 'utf8')) : {};
  const legacyExit = new Set(Array.isArray(allow.legacyProcessExit) ? allow.legacyProcessExit : []);
  const legacySubproc = allow.legacyDirectSubprocess || {};
  const legacyMaxLine = allow.legacyMaxLine || {};
  const pureFiles = [...listJs(root, 'lib/domain'), ...listJs(root, 'lib/pr')];
  const forbiddenPure = [
    { re: /require\(\s*['"](?:node:)?fs['"]\s*\)/, msg: 'pure domain/pr module must not import fs' },
    { re: /require\(\s*['"](?:node:)?child_process['"]\s*\)/, msg: 'pure domain/pr module must not import child_process' },
    { re: /require\(\s*['"](?:node:)?https?['"]\s*\)/, msg: 'pure domain/pr module must not import http/https' },
    { re: /require\(\s*['"]\.\.\/(?:adapters|workflows)\//, msg: 'pure domain/pr module must not depend on adapters/workflows' },
  ];

  for (const rel of pureFiles) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const rule of forbiddenPure) if (rule.re.test(src)) errors.push(`${rel}: ${rule.msg}`);
  }
  for (const rel of listJs(root, 'lib/adapters')) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    if (/require\(\s*['"]\.\.\/workflows\//.test(src)) errors.push(`${rel}: adapter must not import workflows`);
  }

  // Unidirectional dependency (skills -> lib) + F4 line-width/byte-cap guards across all lib/** and scripts/**.
  const sourceGuards = {
    'lib/workflows/todo-helpers.js': { maxLine: 150, maxBytes: 11 * 1024 },
    'lib/workflows/todo-project.js': { maxLine: 150, maxBytes: 42 * 1024 },
  };
  const allProdJs = [...walkJs(root, 'lib'), ...walkJs(root, 'scripts')].sort();
  for (const rel of allProdJs) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    if (/(?:require|import)\(\s*['"][^'"]*skills\//.test(src)) {
      errors.push(`${rel}: lib/scripts must not import skills/** (unidirectional skills -> lib)`);
    }
    if (MAX_LEN_DISABLE_RE.test(src)) errors.push(`${rel}: 禁止 eslint-disable` + ' max-len');
    let longest = 0;
    for (const line of src.split(/\r?\n/)) if (line.length > longest) longest = line.length;
    const explicit = sourceGuards[rel];
    const maxLine = explicit ? explicit.maxLine : (Number(legacyMaxLine[rel]) || DEFAULT_MAX_LINE);
    const maxBytes = explicit ? explicit.maxBytes : DEFAULT_MAX_BYTES;
    if (longest > maxLine) errors.push(`${rel}: 最大行宽 ${longest} > ${maxLine}`);
    const bytes = Buffer.byteLength(src);
    if (bytes > maxBytes) errors.push(`${rel}: 文件体量 ${bytes} > ${maxBytes} 字节`);
  }

  // Dynamic workflow + review boundary guard (direct gh/loopx subprocess wrappers & process.exit).
  for (const rel of [...walkJs(root, 'lib/workflows'), ...walkJs(root, 'lib/review')].sort()) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    const hits = src.match(DIRECT_SUBPROC_RE) || [];
    const allowedCalls = Number(legacySubproc[rel]) || 0;
    if (hits.length > allowedCalls) {
      errors.push(`${rel}: workflows must use lib/adapters/{gh,loopx}.js instead of direct gh/loopx (${hits.length} > ${allowedCalls})`);
    }
    if (!legacyExit.has(rel) && /process\.exit\(/.test(src)) errors.push(`${rel}: workflows must return an exit code, not call process.exit()`);
  }
  if (fs.existsSync(path.join(root, 'lib/workflows/shell'))) {
    errors.push('lib/workflows/shell: retired shell workflow directory must not be recreated');
  }

  const { checkSingleApprovalAuthority } = require('../lib/infra/acceptance-rules');
  for (const v of checkSingleApprovalAuthority(root).violations) errors.push(`approval-authority: ${v}`);
  if (dupGuard) for (const v of dupGuard.checkDuplicateDefinitions(root)) errors.push(`duplicate-definition: ${v}`);
  return { ok: errors.length === 0, errors, checkedPure: pureFiles.length };
}

if (require.main === module) {
  const idx = process.argv.indexOf('--root');
  const target = idx >= 0 && process.argv[idx + 1] ? path.resolve(process.argv[idx + 1]) : ROOT;
  const res = runArchGuard(target);
  if (!res.ok) {
    for (const e of res.errors) process.stderr.write(`[arch-guard] ${e}\n`);
    process.exit(1);
  }
  process.stdout.write(`arch-guard: checked ${res.checkedPure} pure domain/pr modules, 0 boundary violations\n`);
}

module.exports = { runArchGuard, runArchGuardCheck: runArchGuard, ...(dupGuard || {}) };
