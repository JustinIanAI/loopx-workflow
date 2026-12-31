// @ts-check
'use strict';

/**
 * Pure-local, zero-dependency in-process evaluator for `npm pack` file lists.
 * Mirrors npm-packlist semantics: resolves `package.json#files` plus always-
 * included root files, applying `.npmignore`/`.gitignore` and npm default ignores.
 */
const fs = require('node:fs');
const path = require('node:path');

const ALWAYS_EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn', 'CVS']);
const ALWAYS_EXCLUDED_ROOT = new Set(['package-lock.json', '.npmrc']);
const ALWAYS_INCLUDED_ROOT_RE = /^(?:package\.json|readme(?:\..*)?|licen[cs]e(?:\..*)?)$/i;
const DEFAULT_IGNORE_RULES = [
  '.*.swp', '._*', '.DS_Store', '.git', '.gitignore', '.hg', '.npmignore',
  '.npmrc', '.lock-wscript', '.svn', '.wafpickle-*', 'config.gypi', 'CVS',
  'npm-debug.log', 'package-lock.json',
];
const GLOB_META_RE = /[*?[\]{}]/;

/** @param {string} pat @param {boolean} anchored @returns {RegExp} */
function compileGlob(pat, anchored) {
  let re = anchored ? '^' : '(?:^|/)';
  let i = 0;
  while (i < pat.length) {
    const ch = pat[i];
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') { re += '(?:.*/)?'; i += 3; continue; }
        re += '.*';
        i += 2;
        continue;
      }
      re += '[^/]*';
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$+?.()|[]{}'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i += 1;
  }
  re += '$';
  return new RegExp(re);
}

/**
 * @typedef {{ negated: boolean, dirOnly: boolean, re: RegExp }} IgnoreRule
 */

/** @param {string[]} lines @returns {IgnoreRule[]} */
function parseIgnoreLines(lines) {
  /** @type {IgnoreRule[]} */
  const rules = [];
  for (const raw of lines) {
    const trimmed = raw.replace(/\r$/, '').trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    let body = trimmed;
    let negated = false;
    if (body.startsWith('!')) { negated = true; body = body.slice(1); }
    if (!body) continue;
    const dirOnly = body.endsWith('/');
    if (dirOnly) body = body.replace(/\/+$/, '');
    const anchored = body.startsWith('/') || body.includes('/');
    if (body.startsWith('/')) body = body.slice(1);
    if (!body) continue;
    rules.push({ negated, dirOnly, re: compileGlob(body, anchored) });
  }
  return rules;
}

/** @param {string} dir @returns {IgnoreRule[]} */
function loadDirIgnoreRules(dir) {
  for (const name of ['.npmignore', '.gitignore']) {
    const full = path.join(dir, name);
    if (!fs.existsSync(full)) continue;
    try {
      return parseIgnoreLines(fs.readFileSync(full, 'utf8').split('\n'));
    } catch (_) {
      return [];
    }
  }
  return [];
}

/**
 * @param {string} rel
 * @param {boolean} isDir
 * @param {Array<{ base: string, rules: IgnoreRule[] }>} scopes
 * @returns {boolean}
 */
function isIgnored(rel, isDir, scopes) {
  let ignored = false;
  for (const scope of scopes) {
    const local = scope.base ? (rel.startsWith(`${scope.base}/`) ? rel.slice(scope.base.length + 1) : '') : rel;
    if (!local) continue;
    for (const rule of scope.rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.re.test(local)) ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * @param {string} root
 * @param {string} relDir
 * @param {Array<{ base: string, rules: IgnoreRule[] }>} parentScopes
 * @param {Set<string>} out
 */
function walkIncluded(root, relDir, parentScopes, out) {
  const absDir = relDir ? path.join(root, relDir) : root;
  if (!fs.existsSync(absDir)) return;
  const localRules = loadDirIgnoreRules(absDir);
  const scopes = localRules.length ? [...parentScopes, { base: relDir, rules: localRules }] : parentScopes;
  /** @type {fs.Dirent[]} */
  let entries = [];
  try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (_) { return; }
  for (const ent of entries) {
    const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
    const isDir = ent.isDirectory();
    if (isDir && ALWAYS_EXCLUDED_DIRS.has(ent.name)) continue;
    if (!relDir && !isDir && ALWAYS_EXCLUDED_ROOT.has(ent.name)) continue;
    if (isIgnored(rel, isDir, scopes)) continue;
    if (isDir) {
      walkIncluded(root, rel, scopes, out);
    } else if (ent.isFile() || ent.isSymbolicLink()) {
      out.add(rel);
    }
  }
}

/** @param {string} raw @returns {string} */
function normalizeEntry(raw) {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

/** @param {string} root @param {Record<string, any>} pkg @returns {{ files?: string[], error?: string }} */
function evaluatePackManifest(root, pkg) {
  try {
    const defaultScope = { base: '', rules: parseIgnoreLines(DEFAULT_IGNORE_RULES) };
    const rootIgnore = loadDirIgnoreRules(root);
    const rootScopes = rootIgnore.length ? [defaultScope, { base: '', rules: rootIgnore }] : [defaultScope];
    /** @type {Set<string>} */
    const included = new Set();

    if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
      walkIncluded(root, '', [defaultScope], included);
    } else {
      /** @type {IgnoreRule[]} */
      const negations = [];
      /** @type {string[]} */
      const globPatterns = [];
      for (const rawEntry of pkg.files) {
        if (typeof rawEntry !== 'string') continue;
        const trimmed = rawEntry.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('!')) {
          const norm = normalizeEntry(trimmed.slice(1));
          if (norm) negations.push({ negated: false, dirOnly: false, re: compileGlob(norm, true) });
          continue;
        }
        const entry = normalizeEntry(trimmed);
        if (!entry) continue;
        if (GLOB_META_RE.test(entry)) {
          globPatterns.push(entry);
          continue;
        }
        const abs = path.join(root, entry);
        if (!fs.existsSync(abs)) continue;
        const st = fs.statSync(abs);
        if (st.isDirectory()) {
          walkIncluded(root, entry, rootScopes, included);
        } else if (st.isFile()) {
          included.add(entry);
        }
      }
      if (globPatterns.length) {
        /** @type {Set<string>} */
        const allFiles = new Set();
        walkIncluded(root, '', rootScopes, allFiles);
        const matchers = globPatterns.map((p) => compileGlob(p, true));
        for (const rel of allFiles) {
          if (matchers.some((re) => re.test(rel))) included.add(rel);
        }
      }
      if (negations.length) {
        for (const rel of [...included]) {
          if (negations.some((r) => r.re.test(rel))) included.delete(rel);
        }
      }
    }

    // Always-included root files (package.json, README*, LICENSE*/LICENCE*)
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if ((ent.isFile() || ent.isSymbolicLink()) && ALWAYS_INCLUDED_ROOT_RE.test(ent.name)) {
        included.add(ent.name);
      }
    }
    // Always-included pkg.main and pkg.bin targets if they exist as files
    /** @type {string[]} */
    const specialTargets = [];
    if (typeof pkg.main === 'string' && pkg.main.trim()) specialTargets.push(pkg.main.trim());
    if (typeof pkg.bin === 'string' && pkg.bin.trim()) specialTargets.push(pkg.bin.trim());
    else if (pkg.bin && typeof pkg.bin === 'object') {
      for (const v of Object.values(pkg.bin)) {
        if (typeof v === 'string' && v.trim()) specialTargets.push(v.trim());
      }
    }
    for (const rawTarget of specialTargets) {
      const norm = normalizeEntry(rawTarget);
      if (!norm) continue;
      const abs = path.join(root, norm);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) included.add(norm);
    }

    return { files: [...included].sort() };
  } catch (err) {
    return { error: `in-process package manifest 评估异常: ${err instanceof Error ? err.message : String(err)}` };
  }
}

module.exports = { evaluatePackManifest };
