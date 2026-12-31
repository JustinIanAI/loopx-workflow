// @ts-check
'use strict';

/**
 * Shared in-process JavaScript syntax checker (`vm.Script`) with targeted
 * `node --check` fallback for `.mjs` and ESM `.js` files, plus parallel
 * async checking for `.mjs` and shell scripts.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const cp = require('node:child_process');

const ESM_SYNTAX_ERROR_RE = new RegExp([
  'Cannot use import statement outside a module',
  "Unexpected token 'export'",
  "Cannot use 'import\\.meta' outside a module",
  'top level bodies of modules',
].join('|'));

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isEsmSyntaxError(err) {
  return err instanceof SyntaxError && ESM_SYNTAX_ERROR_RE.test(err.message);
}

/**
 * @param {string} rel
 * @param {any} err
 * @returns {string}
 */
function formatSyntaxViolation(rel, err) {
  const detail = String((err && (err.stderr || err.message)) || '').trim().split('\n').slice(0, 3).join(' ');
  return `${rel}: 语法错误${detail ? ` (${detail})` : ''}`;
}

/**
 * Validate JavaScript source in-process using `vm.Script`.
 * Strips a leading shebang (`#!`) line and wraps CommonJS source with
 * `Module.wrap` when top-level `return` statements appear.
 *
 * @param {string} src
 * @param {string} filename
 */
function checkJsSyntax(src, filename) {
  const clean = src.startsWith('#!') ? src.replace(/^#![^\n]*(?:\r?\n|$)/, '\n') : src;
  try {
    new vm.Script(clean, { filename });
  } catch (err) {
    if (err instanceof SyntaxError && /Illegal return statement/.test(err.message)) {
      new vm.Script(Module.wrap(clean), { filename });
      return;
    }
    throw err;
  }
}

/**
 * Synchronously validate a single JS file (`.js`, `.cjs`, `.mjs`, or
 * Node-shebang `bin/` script). Uses in-process `vm.Script` for `.js`/`.cjs`/bin
 * and falls back to `node --check` only for `.mjs` or ESM syntax errors.
 *
 * @param {string} abs
 * @param {string} rel
 */
function checkJsFileSync(abs, rel) {
  if (rel.endsWith('.mjs')) {
    cp.execFileSync(process.execPath, ['--check', abs], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    return;
  }
  const src = fs.readFileSync(abs, 'utf8');
  try {
    checkJsSyntax(src, rel);
  } catch (err) {
    if (isEsmSyntaxError(err)) {
      cp.execFileSync(process.execPath, ['--check', abs], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
      return;
    }
    throw err;
  }
}

/**
 * @param {string} root
 * @param {string} rel
 * @returns {'js'|'shell'|null}
 */
function inferKind(root, rel) {
  if (rel.endsWith('.sh')) return rel.startsWith('tests/') ? null : 'shell';
  if (rel.startsWith('scripts/git-hooks/')) return 'shell';
  if (rel.startsWith('bin/')) {
    let first = '';
    try { first = fs.readFileSync(path.join(root, rel), 'utf8').split('\n', 1)[0]; } catch (_) { return null; }
    return /node/.test(first) ? 'js' : 'shell';
  }
  if (/\.(js|cjs|mjs)$/.test(rel)) return 'js';
  return null;
}

/**
 * @param {string} bin
 * @param {string[]} args
 * @returns {Promise<Error|null>}
 */
function execCheckAsync(bin, args) {
  return new Promise((resolve) => {
    cp.execFile(bin, args, { encoding: 'utf8' }, (err, _stdout, stderr) => {
      if (!err) { resolve(null); return; }
      const outErr = Object.assign(new Error(err.message), { stderr: stderr || '' });
      resolve(outErr);
    });
  });
}

/**
 * Validate syntax candidates asynchronously: `.js`, `.cjs`, and Node-shebang
 * `bin/` files are checked in-process with `vm.Script`, while `.mjs`, ESM
 * fallback files, and shell scripts are checked in parallel via `execFile`.
 *
 * @param {string} root
 * @param {Array<string | { rel: string, kind: 'js' | 'shell' }>} candidates
 * @returns {Promise<{ ok: boolean, violations: string[] }>}
 */
async function checkSyntaxAsync(root, candidates) {
  /** @type {string[]} */
  const violations = [];
  /** @type {Array<{ rel: string, bin: string, args: string[] }>} */
  const jobs = [];
  const seen = new Set();

  for (const item of candidates) {
    const rawRel = typeof item === 'string' ? item : item.rel;
    const rel = String(rawRel).replace(/\\/g, '/');
    if (seen.has(rel)) continue;
    seen.add(rel);
    const kind = typeof item === 'string' ? inferKind(root, rel) : item.kind;
    if (!kind) continue;
    const abs = path.join(root, rel);
    if (kind === 'shell') {
      jobs.push({ rel, bin: 'bash', args: ['-n', abs] });
      continue;
    }
    if (rel.endsWith('.mjs')) {
      jobs.push({ rel, bin: process.execPath, args: ['--check', abs] });
      continue;
    }
    try {
      checkJsSyntax(fs.readFileSync(abs, 'utf8'), rel);
    } catch (err) {
      if (isEsmSyntaxError(err)) {
        jobs.push({ rel, bin: process.execPath, args: ['--check', abs] });
      } else {
        violations.push(formatSyntaxViolation(rel, err));
      }
    }
  }

  const results = await Promise.all(jobs.map(async (job) => {
    const err = await execCheckAsync(job.bin, job.args);
    return err ? formatSyntaxViolation(job.rel, err) : null;
  }));
  for (const v of results) {
    if (v) violations.push(v);
  }
  return { ok: violations.length === 0, violations };
}

module.exports = {
  checkJsSyntax,
  checkJsFileSync,
  checkSyntaxAsync,
};
