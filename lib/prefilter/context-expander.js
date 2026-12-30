// @ts-check
'use strict';

/**
 * Zero-dependency JS/TS 1-hop dependency expander, repository reuse-candidate
 * finder (`reuse-candidates.md`), and Precision-over-Recall 3-tier signal
 * classifier (ADR-0034 Goal 5 Option B / REQ-REVIEW-9).
 */

const fs = require('node:fs');
const path = require('node:path');

const PREFILTER_SEVERITIES = Object.freeze(['high', 'medium', 'low']);
const IMPORT_RE = /(?:require(?:\.resolve)?\(\s*['"]([^'"]+)['"]\s*\)|\b(?:import|export)\b[^'"]*\bfrom\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\))/g;
const ADDED_FN_RE = /^\+\s*(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]{3,})\s*\(/;
const DECL_FN_RE = /\b(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]{3,})\s*\(/g;

/** @param {string} root @param {string} callerRel @param {string} spec */
function resolveRelativeJs(root, callerRel, spec) {
  if (!spec || !spec.startsWith('.')) return null;
  const raw = path.posix.normalize(path.posix.join(path.posix.dirname(callerRel), spec));
  if (raw.startsWith('..')) return null;
  const exts = raw.endsWith('.js') || raw.endsWith('.ts') || raw.endsWith('.mjs') || raw.endsWith('.cjs')
    ? [raw]
    : [raw, `${raw}.js`, `${raw}.ts`, `${raw}.mjs`, `${raw}/index.js`, `${raw}/index.ts`];
  for (const cand of exts) {
    try {
      const abs = path.join(root, cand);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return cand;
    } catch (_) {}
  }
  return null;
}

/** @param {string} root @param {string[]} roots */
function listJsFiles(root, roots = ['lib', 'scripts']) {
  /** @type {string[]} */
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && /\.(?:js|mjs|cjs|ts)$/.test(ent.name)) {
        out.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    }
  };
  for (const top of roots) walk(path.join(root, top));
  return out.sort();
}

/**
 * Expand 1-hop static JS/TS neighbors (outgoing imports + incoming callers)
 * with conservative fallback (never throws or drops changed files).
 * @param {{ repoRoot: string, changedFiles: string[], maxNeighbors?: number }} opts
 */
function expandOneHopDependencies(opts) {
  const repoRoot = String((opts && opts.repoRoot) || '').trim();
  const changed = [...new Set((Array.isArray(opts && opts.changedFiles) ? opts.changedFiles : []).map((f) => String(f).replace(/\\/g, '/')).filter(Boolean))];
  const changedSet = new Set(changed);
  const maxNeighbors = Number.isFinite(opts && opts.maxNeighbors) ? Number(opts.maxNeighbors) : 20;
  const neighbors = new Set();
  let fallback = false;

  if (!repoRoot || !fs.existsSync(repoRoot) || !changed.length) {
    return { neighbors: [], fallback: false };
  }

  try {
    // 1. Outgoing 1-hop imports from changed files
    for (const rel of changed) {
      if (!/\.(?:js|mjs|cjs|ts)$/.test(rel)) continue;
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs)) continue;
      const src = fs.readFileSync(abs, 'utf8');
      IMPORT_RE.lastIndex = 0;
      let m;
      while ((m = IMPORT_RE.exec(src)) !== null) {
        const resolved = resolveRelativeJs(repoRoot, rel, m[1] || m[2] || m[3] || '');
        if (resolved && !changedSet.has(resolved)) neighbors.add(resolved);
      }
    }
    // 2. Incoming 1-hop callers from production files
    for (const prod of listJsFiles(repoRoot)) {
      if (changedSet.has(prod) || neighbors.size >= maxNeighbors) continue;
      let src = '';
      try { src = fs.readFileSync(path.join(repoRoot, prod), 'utf8'); } catch (_) { continue; }
      IMPORT_RE.lastIndex = 0;
      let m;
      while ((m = IMPORT_RE.exec(src)) !== null) {
        const resolved = resolveRelativeJs(repoRoot, prod, m[1] || m[2] || m[3] || '');
        if (resolved && changedSet.has(resolved)) {
          neighbors.add(prod);
          break;
        }
      }
    }
  } catch (_) {
    fallback = true;
  }

  return {
    neighbors: [...neighbors].sort().slice(0, maxNeighbors),
    fallback,
  };
}

/**
 * Extract newly added function names from unified diff and find existing
 * production files defining the same helper name (`reuse-candidates.md`).
 * @param {{ repoRoot: string, diff: string, changedFiles?: string[] }} opts
 */
function buildReuseCandidates(opts) {
  const repoRoot = String((opts && opts.repoRoot) || '').trim();
  const diff = String((opts && opts.diff) || '');
  /** @type {Array<{ symbol: string, added_in: string }>} */
  const addedSymbols = [];
  let currentFile = '';
  for (const line of diff.split('\n')) {
    const fm = /^diff --git a\/(.+?) b\/(.+?)$/.exec(line);
    if (fm) { currentFile = fm[2].trim(); continue; }
    if (!currentFile || currentFile.startsWith('tests/')) continue;
    const fnm = ADDED_FN_RE.exec(line);
    if (fnm) addedSymbols.push({ symbol: fnm[1], added_in: currentFile });
  }
  if (!addedSymbols.length || !repoRoot || !fs.existsSync(repoRoot)) {
    return {
      candidates: [],
      markdown: '# Repository Reuse Candidates\n\n- No duplicate helper names detected across existing production modules.\n',
    };
  }

  const symbolTargets = new Set(addedSymbols.map((s) => s.symbol));
  /** @type {Map<string, Set<string>>} */
  const existingMap = new Map();
  for (const prod of listJsFiles(repoRoot)) {
    let src = '';
    try { src = fs.readFileSync(path.join(repoRoot, prod), 'utf8'); } catch (_) { continue; }
    DECL_FN_RE.lastIndex = 0;
    let m;
    while ((m = DECL_FN_RE.exec(src)) !== null) {
      if (!symbolTargets.has(m[1])) continue;
      if (!existingMap.has(m[1])) existingMap.set(m[1], new Set());
      existingMap.get(m[1]).add(prod);
    }
  }

  const candidates = [];
  const seen = new Set();
  for (const item of addedSymbols) {
    const key = `${item.symbol}|${item.added_in}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const matches = [...(existingMap.get(item.symbol) || [])].filter((f) => f !== item.added_in).sort();
    if (matches.length > 0) {
      candidates.push({ symbol: item.symbol, added_in: item.added_in, existing_files: matches });
    }
  }

  const lines = ['# Repository Reuse Candidates', ''];
  if (!candidates.length) {
    lines.push('- No duplicate helper names detected across existing production modules.');
  } else {
    lines.push('| Added Symbol | Added In | Existing Production Candidates |');
    lines.push('|---|---|---|');
    for (const c of candidates) {
      lines.push(`| \`${c.symbol}\` | \`${c.added_in}\` | ${c.existing_files.map((f) => `\`${f}\``).join(', ')} |`);
    }
  }
  return { candidates, markdown: `${lines.join('\n')}\n` };
}

/**
 * Precision-over-Recall 3-tier deterministic signal classifier (`high | medium | low`).
 * Emits only high-signal findings to avoid low-SNR noise.
 * @param {string} diff
 * @returns {Array<{ severity: 'high'|'medium'|'low', rule_id: string, file: string, summary: string }>}
 */
function classifyPrefilterSignals(diff) {
  /** @type {Array<{ severity: 'high'|'medium'|'low', rule_id: string, file: string, summary: string }>} */
  const signals = [];
  let currentFile = '';
  for (const line of String(diff || '').split('\n')) {
    const fm = /^diff --git a\/(.+?) b\/(.+?)$/.exec(line);
    if (fm) { currentFile = fm[2].trim(); continue; }
    if (!currentFile || currentFile.startsWith('tests/') || !line.startsWith('+') || line.startsWith('+++')) continue;
    if (/\beval\s*\(|new\s+Function\s*\(/.test(line)) {
      signals.push({ severity: 'high', rule_id: 'dynamic-code-exec', file: currentFile, summary: '新增动态代码执行（eval / new Function），需高优核查注入边界' });
    } else if (/catch\s*\([^)]*\)\s*\{\s*\}\s*$/.test(line) && !/\.test\./.test(currentFile)) {
      signals.push({ severity: 'medium', rule_id: 'empty-catch-block', file: currentFile, summary: '新增空 catch 块，需确认不会静默吞错破坏 fail-closed' });
    } else if (/\bTODO\b|\bFIXME\b/.test(line)) {
      signals.push({ severity: 'low', rule_id: 'added-todo-marker', file: currentFile, summary: '新增 TODO/FIXME 标记，建议确认是否需绑定跟进条目' });
    }
  }
  return signals;
}

module.exports = {
  PREFILTER_SEVERITIES,
  expandOneHopDependencies,
  buildReuseCandidates,
  classifyPrefilterSignals,
};
