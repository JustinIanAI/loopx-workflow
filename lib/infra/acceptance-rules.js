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
// Partial lint sandboxes (baseline hygiene fixtures) copy only the lint
// surface; keep the tree dependency optional there. The full repo and every
// pre-review runtime always has lib/domain/acceptance-tree.js.
let TREE_MODULE = null;
try {
  // eslint-disable-next-line global-require
  TREE_MODULE = require('../domain/acceptance-tree');
} catch (_) { TREE_MODULE = null; }
const ACCEPTANCE_TREE_NODES = TREE_MODULE ? TREE_MODULE.ACCEPTANCE_TREE_NODES : [];
const LAYERS = TREE_MODULE ? TREE_MODULE.LAYERS : { L0: 'L0', L1_QUICK: 'L1-Quick', L1_PREMERGE: 'L1-Premerge' };
const refsOverlap = TREE_MODULE ? TREE_MODULE.refsOverlap : () => false;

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

// ---------------------------------------------------------------- V1.1.2 KR1

/**
 * 核心治理源码：任何一项都必须被至少一个 L1-Quick 节点的 input_refs 覆盖。
 * `lib/feature-closeout.js` 是 `close` 的权威终验实现（历史路径不带 workflows/）。
 */
const GOVERNANCE_SOURCES = Object.freeze([
  'lib/workflows/auth-gate.js',
  'lib/workflows/merge.js',
  'lib/workflows/approve.js',
  'lib/review-governance.js',
  'lib/feature-closeout.js',
]);

const SCAN_ROOTS = Object.freeze(['lib', 'scripts', 'skills']);

/**
 * @param {string} root
 * @returns {string[]} repo-relative JS files (plus the extension-less CLI entry)
 */
function listAuthorityScanFiles(root) {
  /** @type {string[]} */
  const out = [];
  const walk = (relDir) => {
    const absDir = path.join(root, relDir);
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const rel = `${relDir}/${entry.name}`.replace(/\\/g, '/');
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile() && /\.(?:js|mjs|cjs)$/.test(entry.name)) out.push(rel);
    }
  };
  for (const dir of SCAN_ROOTS) walk(dir);
  if (fs.existsSync(path.join(root, 'bin', 'loopx-flow'))) out.push('bin/loopx-flow');
  return out;
}

// `checker`/`input` 的隔离性由 AcceptanceTree 负责；这里只做确定性文本扫描。
const AUTH_AUTHORITY_FILE = 'lib/workflows/auth-gate.js';
const DEFINE_GATE_RE = /\bfunction\s+(?:reviewGateOk|resolveReviewGate)\s*\(|\b(?:reviewGateOk|resolveReviewGate)\s*=\s*(?:async\s*)?(?:function|\()/;
const DEFINE_GATE2_RE = /\bfunction\s+releaseAuthorizationOk\s*\(|\breleaseAuthorizationOk\s*=\s*(?:async\s*)?(?:function|\()/;
const CHECK_MARKER_RE = /(?:includes|test|match|exec)\s*\([^\n]*loopx-flow:(?:review-summary|release-authorization):|new\s+RegExp\s*\([^\n]*loopx-flow:(?:review-summary|release-authorization):/;

/**
 * ① 单一裁决权威：只有 `lib/workflows/auth-gate.js` 可以定义复审/放行谓词，
 * 或直接对 review-summary / release-authorization 标记做放行校验。
 * 生成标记（approve.js / review-governance.js 的模板字符串）是合法的。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkSingleApprovalAuthority(root) {
  /** @type {string[]} */
  const violations = [];
  for (const rel of listAuthorityScanFiles(root)) {
    if (rel === AUTH_AUTHORITY_FILE) continue;
    let src;
    try { src = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (_) { continue; }
    const lines = src.split('\n');
    lines.forEach((line, idx) => {
      if (/loopx-allow:\s*\S+/.test(line)) return;
      if (DEFINE_GATE_RE.test(line) || DEFINE_GATE2_RE.test(line)) {
        violations.push(`${rel}:${idx + 1} 禁止在 ${AUTH_AUTHORITY_FILE} 之外定义复审/放行裁决函数`);
      }
      if (CHECK_MARKER_RE.test(line)) {
        violations.push(`${rel}:${idx + 1} 禁止在 ${AUTH_AUTHORITY_FILE} 之外直接校验 review-summary/release-authorization 标记`);
      }
    });
  }
  return { ok: violations.length === 0, violations };
}

/**
 * ② 禁短路反模式：auth-gate.js 不得回退到轮次豁免或 summary 无条件短路。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkApprovalShortCircuits(root) {
  const file = path.join(root, AUTH_AUTHORITY_FILE);
  /** @type {string[]} */
  const violations = [];
  if (!fs.existsSync(file)) return { ok: true, violations };
  const src = fs.readFileSync(file, 'utf8');
  if (/rounds\s*<\s*2[^\n]*\breturn\s+true\b/.test(src)) {
    violations.push(`${AUTH_AUTHORITY_FILE} 禁止 \`rounds < 2 → return true\` 轮次豁免（任何轮次都必须有真实 APPROVE）`);
  }
  if (/if\s*\(\s*prHasMarker\([^\n]*summaryMarker[^\n]*\)\s*\)\s*return\s+prMarkerAuthorOk|return\s+prMarkerAuthorOk\([^\n]*summaryMarker/.test(src)) {
    violations.push(`${AUTH_AUTHORITY_FILE} 禁止 review-summary 无条件短路（必须走 reviewSummaryApproval 严格校验）`);
  }
  const fn = /function\s+prLatestVerdict\s*\([\s\S]*?\n\}/.exec(src);
  if (fn && /\.find\s*\(/.test(fn[0])) {
    violations.push(`${AUTH_AUTHORITY_FILE} 的 prLatestVerdict 禁止用 .find( 取最早评论（必须取时间序最新）`);
  }
  return { ok: violations.length === 0, violations };
}

/**
 * ③ 治理面 drift_guard：核心治理源码必须被 L1-Quick 节点覆盖，且节点的 unit_tests
 * 非空、声明文件真实存在（零孤儿治理文件、零悬空测试引用）。
 * @param {string} root
 * @param {{ nodes?: any[], verifyTestFiles?: boolean }} [opts]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkGovernanceDriftGuard(root, opts = {}) {
  const nodes = opts.nodes || ACCEPTANCE_TREE_NODES;
  const verifyTestFiles = opts.verifyTestFiles !== false;
  const quick = nodes.filter((n) => n && n.layer === LAYERS.L1_QUICK);
  /** @type {string[]} */
  const violations = [];
  for (const src of GOVERNANCE_SOURCES) {
    const covering = quick.filter((n) => (n.input_refs || []).some((ref) => refsOverlap(ref, src)));
    if (!covering.length) {
      violations.push(`治理源码 ${src} 未被任何 L1-Quick 节点 input_refs 覆盖（孤儿治理文件）`);
      continue;
    }
    if (!covering.some((n) => Array.isArray(n.unit_tests) && n.unit_tests.length > 0)) {
      violations.push(`治理源码 ${src} 的 L1-Quick 节点均未声明 unit_tests`);
    }
  }
  for (const n of quick) {
    for (const t of n.unit_tests || []) {
      if (verifyTestFiles && !fs.existsSync(path.join(root, t))) {
        violations.push(`L1-Quick 节点 ${n.id} 声明了不存在的测试文件: ${t}（悬空引用）`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/**
 * L1-Premerge 静态接线：auth-gate 必须导出结构化判定接口，AcceptanceTree 必须有对应节点。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkApprovalAuthenticityWiring(root) {
  /** @type {string[]} */
  const violations = [];
  const auth = path.join(root, AUTH_AUTHORITY_FILE);
  const src = fs.existsSync(auth) ? fs.readFileSync(auth, 'utf8') : '';
  for (const name of ['inspectApprovalAuthenticity', 'resolveReviewGate']) {
    if (!new RegExp(`\\b${name}\\b`).test(src)) {
      violations.push(`${AUTH_AUTHORITY_FILE} 缺少结构化判定接口 ${name}`);
    }
  }
  if (!ACCEPTANCE_TREE_NODES.some((n) => n.id === 'approval-authenticity-premerge' && n.layer === LAYERS.L1_PREMERGE)) {
    violations.push('AcceptanceTree 缺少 L1-Premerge 节点 approval-authenticity-premerge');
  }
  return { ok: violations.length === 0, violations };
}

/**
 * 聚合入口：L0/L1-Premerge 共用的治理不变量。
 * @param {string} root
 * @param {{ nodes?: any[], verifyTestFiles?: boolean }} [opts]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function runGovernanceInvariants(root, opts = {}) {
  const results = [
    checkSingleApprovalAuthority(root),
    checkApprovalShortCircuits(root),
    checkGovernanceDriftGuard(root, opts),
    checkApprovalAuthenticityWiring(root),
  ];
  const violations = results.flatMap((r) => r.violations);
  return { ok: violations.length === 0, violations };
}

module.exports = {
  checkAdrIndex,
  checkTestsCwdHygiene,
  runSyntaxAndHygiene,
  syntaxKind,
  listSyntaxCandidates,
  checkSingleApprovalAuthority,
  checkApprovalShortCircuits,
  checkGovernanceDriftGuard,
  checkApprovalAuthenticityWiring,
  runGovernanceInvariants,
  GOVERNANCE_SOURCES,
};
