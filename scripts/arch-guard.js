#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * Mechanical architecture boundary guard (wired into `npm run lint`).
 * Enforces zero-I/O on pure domain/PR modules and unidirectional dependencies.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/**
 * @param {string} relDir
 * @returns {string[]}
 */
function listJs(relDir) {
  const full = path.join(ROOT, relDir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => path.posix.join(relDir, e.name));
}

/**
 * Recursively list all `.js` files under `relDir` (covers nested subdirs).
 * @param {string} relDir
 * @returns {string[]}
 */
function walkJs(relDir) {
  const full = path.join(ROOT, relDir);
  if (!fs.existsSync(full)) return [];
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const child = path.posix.join(relDir, e.name);
    if (e.isDirectory()) out.push(...walkJs(child));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(child);
  }
  return out;
}

function main() {
  const errors = [];
  const pureFiles = [...listJs('lib/domain'), ...listJs('lib/pr')];
  const forbiddenPure = [
    { re: /require\(\s*['"](?:node:)?fs['"]\s*\)/, msg: 'pure domain/pr module must not import fs' },
    { re: /require\(\s*['"](?:node:)?child_process['"]\s*\)/, msg: 'pure domain/pr module must not import child_process' },
    { re: /require\(\s*['"](?:node:)?https?['"]\s*\)/, msg: 'pure domain/pr module must not import http/https' },
    { re: /require\(\s*['"]\.\.\/(?:adapters|workflows)\//, msg: 'pure domain/pr module must not depend on adapters/workflows' },
  ];

  for (const rel of pureFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const rule of forbiddenPure) {
      if (rule.re.test(src)) errors.push(`${rel}: ${rule.msg}`);
    }
  }

  for (const rel of listJs('lib/adapters')) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (/require\(\s*['"]\.\.\/workflows\//.test(src)) {
      errors.push(`${rel}: adapter must not import workflows`);
    }
  }

  // Unidirectional dependency: skills/** -> lib/**. Neither lib/** nor scripts/** may depend on skills/**.
  for (const dir of ['lib', 'lib/domain', 'lib/pr', 'lib/adapters', 'lib/infra', 'lib/workflows', 'lib/eval', 'scripts']) {
    for (const rel of listJs(dir)) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      if (/require\(\s*['"][^'"]*skills\//.test(src)) {
        errors.push(`${rel}: lib/scripts must not import skills/** (unidirectional skills -> lib)`);
      }
    }
  }

  // Wave 4 hard guards: dynamically cover ALL lib/workflows/** and lib/review/**
  // so newly added or split modules cannot bypass adapter/exit boundaries.
  // Legacy CLI entrypoints that still call process.exit() are pinned in an
  // explicit shrinking allowlist (Wave 1 S1/S4/S5/S6 retire them).
  const LEGACY_PROCESS_EXIT_ALLOWLIST = new Set([
    'lib/workflows/authentic-review.js',
    'lib/workflows/doctor.js',
    'lib/workflows/gate-cache.js',
    'lib/workflows/prove-surface.js',
    'lib/workflows/quality-ingest.js',
    'lib/workflows/respond.js',
    'lib/workflows/status-next.js',
    'lib/review/budget.js',
    'lib/review/cache-store.js',
    'lib/review/cli.js',
    'lib/review/pipeline-steps.js',
    'lib/review/pr-body.js',
    'lib/review/receipt-store.js',
    'lib/review/state-kernel.js',
  ]);
  const workflowFiles = [...walkJs('lib/workflows'), ...walkJs('lib/review')].sort();
  for (const rel of workflowFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (/(?:execFile|execFileSync|spawn|spawnSync)\(\s*['"](?:gh|loopx)['"]/.test(src)) {
      errors.push(`${rel}: workflows must call lib/adapters/{gh,loopx}.js instead of executing gh/loopx directly`);
    }
    if (!LEGACY_PROCESS_EXIT_ALLOWLIST.has(rel) && /process\.exit\(/.test(src)) {
      errors.push(`${rel}: workflows must return an exit code, not call process.exit()`);
    }
  }
  if (fs.existsSync(path.join(ROOT, 'lib/workflows/shell'))) {
    errors.push('lib/workflows/shell: retired shell workflow directory must not be recreated');
  }

  // F4 源文件体量/最大行长护栏：禁止 eslint-disable max-len 与以压行换字节。
  const sourceGuards = {
    'lib/workflows/todo-helpers.js': { maxLine: 150, maxBytes: 11 * 1024 },
    'lib/workflows/todo-project.js': { maxLine: 150, maxBytes: 42 * 1024 },
  };
  for (const [rel, guard] of Object.entries(sourceGuards)) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    if (/eslint-disable\s+max-len/.test(src)) errors.push(`${rel}: 禁止 eslint-disable max-len`);
    const longest = Math.max(...src.split('\n').map((line) => line.length));
    if (longest > guard.maxLine) errors.push(`${rel}: 最大行宽 ${longest} > ${guard.maxLine}`);
    const bytes = Buffer.byteLength(src);
    if (bytes > guard.maxBytes) errors.push(`${rel}: 文件体量 ${bytes} > ${guard.maxBytes} 字节`);
  }

  // V1.1.2 KR1：单一裁决权威（Approve 真实性）。只有 auth-gate.js 可以定义
  // reviewGateOk / resolveReviewGate 或直接校验 review-summary / release-authorization 标记。
  const { checkSingleApprovalAuthority } = require('../lib/infra/acceptance-rules');
  const authority = checkSingleApprovalAuthority(ROOT);
  for (const violation of authority.violations) errors.push(`approval-authority: ${violation}`);

  if (errors.length) {
    process.stderr.write(errors.map((e) => `[arch-guard] ${e}`).join('\n') + '\n');
    process.exit(1);
  }
  process.stdout.write(`arch-guard: checked ${pureFiles.length} pure domain/pr modules, 0 boundary violations\n`);
}

main();
