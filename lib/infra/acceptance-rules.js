// @ts-check
'use strict';

/**
 * Deterministic L0 acceptance rules shared by `scripts/lint-runner.js` and the
 * pre-review admission gate (ADR-0034 D1). Both callers must agree byte for
 * byte, so the rules live here rather than being duplicated.
 *
 * These checks are local only: no network and no git. `runSyntaxAndHygiene`
 * validates JS syntax in-process via `vm.Script` (falling back to
 * `node --check` for `.mjs` ES modules and `bash -n` for shell scripts).
 */
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { execFileSync } = require('node:child_process');
// Partial lint sandboxes (baseline hygiene fixtures) copy only the lint
// surface; keep the tree dependency optional there. The authoritative tree is
// `lib/domain/verify-tree.js`.
let TREE_MODULE = null;
try {
  // eslint-disable-next-line global-require
  TREE_MODULE = require('../domain/verify-tree');
} catch (_) { TREE_MODULE = null; }
const VERIFY_TREE_NODES = TREE_MODULE ? (TREE_MODULE.VERIFY_TREE_NODES || []) : [];
const ACCEPTANCE_TREE_NODES = VERIFY_TREE_NODES;
const LAYERS = TREE_MODULE ? TREE_MODULE.LAYERS : { L0: 'L0', L1_QUICK: 'L1-Quick', L1_PREMERGE: 'L1-Premerge' };
const refsOverlap = TREE_MODULE ? TREE_MODULE.refsOverlap : () => false;

/**
 * @param {string} dir
 * @param {(rel: string) => void} visitor
 * @param {string} base
 */
function walk(dir, visitor, base) {
  if (!fs.existsSync(dir)) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, visitor, base);
    else if (ent.isFile()) visitor(path.relative(base, full).replace(/\\/g, '/'));
  }
}

/** @param {string} dir @returns {string[]} sorted `NNNN-*.md` names */
function adrFileNames(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((name) => /^\d{4}-[a-z0-9-]+\.md$/.test(name))
      .sort();
  } catch (_) { return []; }
}

/**
 * `docs/adr/*.md`、`docs/adr/archive/*.md` 与 `docs/adr/README.md` 必须双向索引。
 * Active 热读索引上限 12 份（ADR-0035 D2）。两个方向都聚合报告，不提前退出。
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
  const files = adrFileNames(adrDir);
  const archived = adrFileNames(path.join(adrDir, 'archive'));
  const fileset = new Set([...files, ...archived]);
  for (const name of files) {
    if (!readmeText.includes(name)) {
      violations.push(`docs/adr/${name} 未登记在 docs/adr/README.md 索引中`);
    }
  }
  for (const name of archived) {
    if (!readmeText.includes(`archive/${name}`)) {
      violations.push(`docs/adr/archive/${name} 未登记在 docs/adr/README.md 归档索引中`);
    }
  }
  if (files.length > 12) {
    violations.push(`Active ADR 索引超过上限 12 份（当前 ${files.length} 份）`);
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

/** @param {string} src @param {string} filename */
function checkJsSyntax(src, filename) {
  const noBom = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src;
  const clean = noBom.startsWith('#!') ? noBom.replace(/^#![^\r\n]*(\r?\n|$)/, '$1') : noBom;
  new vm.Script(clean, { filename });
}

/**
 * @param {string} root
 * @returns {string[]} repo-relative candidate files
 */
function listSyntaxCandidates(root) {
  /** @type {string[]} */
  const out = [];
  for (const top of SYNTAX_ROOTS) walk(path.join(root, top), (rel) => out.push(rel), root);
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
  const candidates = Array.isArray(opts.files) ? opts.files : listSyntaxCandidates(root);
  const seen = new Set();
  for (const raw of candidates) {
    const rel = String(raw).replace(/\\/g, '/');
    if (seen.has(rel)) continue;
    seen.add(rel);
    const kind = syntaxKind(root, rel);
    if (!kind) continue;
    const abs = path.join(root, rel);
    try {
      if (kind === 'js' && !rel.endsWith('.mjs')) {
        checkJsSyntax(fs.readFileSync(abs, 'utf8'), rel);
      } else if (kind === 'js') {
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

// `checker`/`input` 的隔离性由 VerifyTree 负责；这里只做确定性文本扫描。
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
 * L1-Premerge 静态接线：auth-gate 必须导出结构化判定接口，VerifyTree 必须有对应节点。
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
  if (!VERIFY_TREE_NODES.some((n) => n.id === 'approval-authenticity-premerge' && n.layer === LAYERS.L1_PREMERGE)) {
    violations.push('VerifyTree 缺少 L1-Premerge 节点 approval-authenticity-premerge');
  }
  return { ok: violations.length === 0, violations };
}

// ---------------------------------------------------------------- V1.2.1 KR1
// 四类确定性 L0 守卫，全部纯本地、无网络、无 git（<1s）：
//   ① 已废止旧术语回流（Q5 之前的仓库树命名）
//   ② 已退役的 Git 入库 Proof 读取
//   ③ 全仓 ADR-NNNN 引用完整性
//   ④ VerifyTree 反孤儿覆盖（每个 lib 模块至少映射一个单测）

const LEGACY_TREE_TERM = 'Acceptable' + 'Tree';
const LEGACY_TERM_SCAN_ROOTS = Object.freeze(['lib', 'scripts', 'skills', 'docs', 'bin']);
const LEGACY_TERM_SCAN_FILES = Object.freeze(['AGENTS.md', 'README.md', 'CLAUDE.md']);
const TEXT_FILE_RE = /\.(?:js|mjs|cjs|sh|md|json|yml|yaml)$/;

/**
 * 已废止旧术语的合法出现位置：归档、发布说明、CHANGELOG、
 * 历史 ADR、测试夹具与两个兼容壳。
 * @param {string} rel
 */
function isLegacyTermExempt(rel) {
  const p = String(rel || '').replace(/\\/g, '/');
  return p.startsWith('docs/releases/')
    || p.startsWith('specs/archive/')
    || p === 'CHANGELOG.md'
    || p.startsWith('docs/adr/')
    || p.startsWith('tests/');
}

/**
 * ① 术语回流守卫：活跃代码/文档/skills 只能使用 `VerifyTree`（仓库级）与
 * `AcceptanceTree`（LoopX Goal 级动态验收），禁止再出现该旧术语。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkLegacyTreeTerminology(root) {
  /** @type {string[]} */
  const violations = [];
  /** @type {string[]} */
  const files = [];
  for (const top of LEGACY_TERM_SCAN_ROOTS) {
    walk(path.join(root, top), (rel) => {
      if (TEXT_FILE_RE.test(rel) || rel === 'bin/loopx-flow') files.push(rel);
    }, root);
  }
  for (const rel of LEGACY_TERM_SCAN_FILES) {
    if (fs.existsSync(path.join(root, rel))) files.push(rel);
  }
  for (const rel of files) {
    if (isLegacyTermExempt(rel)) continue;
    let lines;
    try { lines = fs.readFileSync(path.join(root, rel), 'utf8').split('\n'); } catch (_) { continue; }
    lines.forEach((line, idx) => {
      if (line.includes(LEGACY_TREE_TERM)) {
        violations.push(`${rel}:${idx + 1} 禁止回流已废止术语 ${LEGACY_TREE_TERM}（仓库级验证树称 VerifyTree，Goal 级动态验收称 AcceptanceTree）`);
      }
    });
  }
  return { ok: violations.length === 0, violations };
}

// 拼接而非字面量：lint-runner/acceptance-rules 自身不得被此守卫误伤。
const RETIRED_PROOF_NEEDLE = 'specs/archive/verification-harness/' + 'proofs/';
const RETIRED_PROOF_SCAN_ROOTS = Object.freeze(['skills', 'scripts']);

/**
 * ② 退役入库 Proof 守卫（ADR-0034 D2 / ADR-0035 D3.1）：`skills/**` 与活跃
 * `scripts/**`（含已退役 legacy 分支的 `scripts/prove-freshness.js`）不得再
 * require/读取 `specs/archive/verification-harness/proofs/`；唯一合法路径是
 * CI/runtime `--verify-live` 只读叶节点裁决。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkRetiredCommittedProof(root) {
  /** @type {string[]} */
  const violations = [];
  /** @type {string[]} */
  const files = [];
  for (const top of RETIRED_PROOF_SCAN_ROOTS) {
    walk(path.join(root, top), (rel) => {
      if (TEXT_FILE_RE.test(rel) || rel === 'bin/loopx-flow') files.push(rel);
    }, root);
  }
  for (const rel of files) {
    let lines;
    try { lines = fs.readFileSync(path.join(root, rel), 'utf8').split('\n'); } catch (_) { continue; }
    lines.forEach((line, idx) => {
      if (line.includes(RETIRED_PROOF_NEEDLE)) {
        violations.push(`${rel}:${idx + 1} 禁止读取已退役的入库 Proof（ADR-0034 D2）；改用 CI/runtime --verify-live 只读叶节点裁决`);
      }
    });
  }
  return { ok: violations.length === 0, violations };
}

const ADR_REF_SCAN_ROOTS = Object.freeze(['docs', 'skills', 'lib', 'scripts', 'bin']);
const ADR_REF_RE = /\bADR-(\d{4})\b/g;
// 已记录在案的空号：0033 保留未使用，允许被正文引用。
const ADR_RESERVED_NUMBERS = new Set(['0033']);
const ADR_REF_EXEMPT_PREFIXES = Object.freeze(['docs/releases/', 'specs/archive/', 'tests/']);

/**
 * ③ ADR-NNNN 引用完整性：全仓引用的编号必须存在对应 `docs/adr/NNNN-*.md`
 * （记录在案的空号除外）。防止文档引用已删除/从未存在的 ADR。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkAdrReferenceIntegrity(root) {
  const adrDir = path.join(root, 'docs', 'adr');
  /** @type {string[]} */
  const violations = [];
  if (!fs.existsSync(adrDir)) return { ok: true, violations };
  // Partial fixtures (pre-review / review CLI sandboxes) copy the `lib` surface
  // without the ADR corpus or its index. Only a repository that maintains the
  // canonical `docs/adr/README.md` index is held to reference integrity.
  if (!fs.existsSync(path.join(adrDir, 'README.md'))) return { ok: true, violations };
  const existing = new Set([
    ...adrFileNames(adrDir),
    ...adrFileNames(path.join(adrDir, 'archive')),
  ].map((name) => name.slice(0, 4)));
  // A README without any numbered ADR files is a partial fixture, not a corpus.
  if (existing.size === 0) return { ok: true, violations };
  /** @type {string[]} */
  const files = [];
  for (const top of ADR_REF_SCAN_ROOTS) {
    walk(path.join(root, top), (rel) => {
      if (TEXT_FILE_RE.test(rel) || rel === 'bin/loopx-flow') files.push(rel);
    }, root);
  }
  for (const rel of files) {
    if (ADR_REF_EXEMPT_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;
    let lines;
    try { lines = fs.readFileSync(path.join(root, rel), 'utf8').split('\n'); } catch (_) { continue; }
    lines.forEach((line, idx) => {
      ADR_REF_RE.lastIndex = 0;
      let m;
      while ((m = ADR_REF_RE.exec(line)) !== null) {
        const num = m[1];
        if (existing.has(num) || ADR_RESERVED_NUMBERS.has(num)) continue;
        violations.push(`${rel}:${idx + 1} 引用了不存在的 ADR-${num}（docs/adr/${num}-*.md 缺失）`);
      }
    });
  }
  return { ok: violations.length === 0, violations };
}

const ORPHAN_LIB_DIRS = Object.freeze(['adapters', 'domain', 'infra', 'pr', 'review', 'workflows']);
const DEPRECATED_MARKER_RE = /@deprecated/;
const ENTRYPOINT_MARKER_RE = /@entrypoint/;
const STATIC_IMPORT_RE = /(?:require(?:\.resolve)?\(\s*['"]([^'"]+)['"]\s*\)|\bfrom\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\))/g;

/**
 * Resolve a relative JS module specifier from `callerRel` to a repo-relative `.js` path.
 * @param {string} root
 * @param {string} callerRel
 * @param {string} spec
 * @returns {string | null}
 */
function resolveLocalModuleRef(root, callerRel, spec) {
  if (!spec || !spec.startsWith('.')) return null;
  const baseDir = path.posix.dirname(callerRel);
  const raw = path.posix.normalize(path.posix.join(baseDir, spec));
  if (raw.startsWith('..')) return null;
  const candidates = raw.endsWith('.js')
    ? [raw]
    : [raw, `${raw}.js`, `${raw}/index.js`];
  for (const cand of candidates) {
    const abs = path.join(root, cand);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return cand;
    } catch (_) {}
  }
  return null;
}

/**
 * ⑤ VerifyTree L0 孤儿模块 / 仅测试引用守卫（ADR-0034 Goal 3 S3 / REQ-EVIDENCE-2）：
 * 扫描 `lib/{adapters,domain,infra,pr,review,workflows}/*.js` 非 `@deprecated` /
 * 非 `@entrypoint` 模块，核对静态生产调用图与测试调用图：
 *   - 既无生产调用方又无测试调用方 → 孤儿模块；
 *   - 仅被 `tests/**` 引用而无任何生产调用方 → 仅测试引用伪活跃模块。
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[], orphan_modules: string[], test_only_modules: string[] }}
 */
function checkProductionModuleReferences(root) {
  // Partial fixtures (e.g. packaging-install-e2e minimal sandboxes) copy only a
  // single governance file + stub bin without the workflow pipeline. Only evaluate
  // the full production reference graph when `lib/workflows/pipeline.js` exists.
  if (!fs.existsSync(path.join(root, 'lib', 'workflows', 'pipeline.js'))) {
    return { ok: true, violations: [], orphan_modules: [], test_only_modules: [] };
  }
  /** @type {string[]} */
  const targets = [];
  for (const dir of ORPHAN_LIB_DIRS) {
    const absDir = path.join(root, 'lib', dir);
    if (!fs.existsSync(absDir)) continue;
    for (const name of fs.readdirSync(absDir)) {
      if (!name.endsWith('.js')) continue;
      const rel = `lib/${dir}/${name}`;
      let head = '';
      try { head = fs.readFileSync(path.join(root, rel), 'utf8').slice(0, 1200); } catch (_) { continue; }
      if (DEPRECATED_MARKER_RE.test(head) || ENTRYPOINT_MARKER_RE.test(head)) continue;
      targets.push(rel);
    }
  }
  if (targets.length === 0) {
    return { ok: true, violations: [], orphan_modules: [], test_only_modules: [] };
  }
  const targetSet = new Set(targets);

  /** @type {string[]} */
  const prodCallers = [];
  for (const top of ['bin', 'lib', 'scripts', 'skills']) {
    walk(path.join(root, top), (rel) => {
      if (/\.(?:js|mjs|cjs|sh)$/.test(rel) || rel === 'bin/loopx-flow') prodCallers.push(rel);
    }, root);
  }
  /** @type {string[]} */
  const testCallers = [];
  walk(path.join(root, 'tests'), (rel) => {
    if (/\.(?:js|mjs|cjs)$/.test(rel)) testCallers.push(rel);
  }, root);

  const prodRefs = new Set();
  const testRefs = new Set();

  /** @param {string[]} callers @param {Set<string>} bucket */
  const scanCallers = (callers, bucket) => {
    for (const caller of callers) {
      let src = '';
      try { src = fs.readFileSync(path.join(root, caller), 'utf8'); } catch (_) { continue; }
      STATIC_IMPORT_RE.lastIndex = 0;
      let m;
      while ((m = STATIC_IMPORT_RE.exec(src)) !== null) {
        const spec = m[1] || m[2] || m[3] || '';
        const resolved = resolveLocalModuleRef(root, caller, spec);
        if (resolved && resolved !== caller && targetSet.has(resolved)) {
          bucket.add(resolved);
        }
      }
      // Also match explicit repo-relative module path strings (e.g. runNodeModule('lib/workflows/x.js')).
      for (const t of targets) {
        if (t === caller || bucket.has(t)) continue;
        if (src.includes(t)) bucket.add(t);
      }
    }
  };

  scanCallers(prodCallers, prodRefs);
  scanCallers(testCallers, testRefs);

  /** @type {string[]} */
  const orphanModules = [];
  /** @type {string[]} */
  const testOnlyModules = [];
  /** @type {string[]} */
  const violations = [];

  for (const rel of targets.sort()) {
    if (prodRefs.has(rel)) continue;
    if (testRefs.has(rel)) {
      testOnlyModules.push(rel);
      violations.push(`${rel} 仅被 tests/** 引用而无任何生产调用方（仅测试引用伪活跃模块；请接入生产调用链或执行 delete-first 删除）`);
    } else {
      orphanModules.push(rel);
      violations.push(`${rel} 未被任何生产模块引用（孤儿模块；请接入生产调用链或执行 delete-first 删除）`);
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    orphan_modules: orphanModules,
    test_only_modules: testOnlyModules,
  };
}

/**
 * ④ VerifyTree 反孤儿覆盖：`lib/{adapters,domain,infra,pr,review,workflows}/*.js`
 * 每个非 `@deprecated` 模块都必须被至少一个节点映射到单测。
 * @param {string} root
 * @param {{ nodes?: any[] }} [opts]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function checkVerifyTreeOrphanCoverage(root, opts = {}) {
  /** @type {string[]} */
  const violations = [];
  const nodes = opts.nodes || VERIFY_TREE_NODES;
  if (!nodes.length || !TREE_MODULE || typeof TREE_MODULE.testsForChangedFiles !== 'function') {
    return { ok: true, violations };
  }
  for (const dir of ORPHAN_LIB_DIRS) {
    const absDir = path.join(root, 'lib', dir);
    if (!fs.existsSync(absDir)) continue;
    for (const name of fs.readdirSync(absDir)) {
      if (!name.endsWith('.js')) continue;
      const rel = `lib/${dir}/${name}`;
      let head = '';
      try { head = fs.readFileSync(path.join(root, rel), 'utf8').slice(0, 1200); } catch (_) { continue; }
      if (DEPRECATED_MARKER_RE.test(head)) continue;
      const mapped = TREE_MODULE.testsForChangedFiles([rel], nodes).tests || [];
      if (mapped.length < 1) {
        violations.push(`${rel} 未被任何 VerifyTree 节点映射到单测（反孤儿覆盖缺口）`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/**
 * V1.2.1 KR1 聚合入口：四类 L0 漂移守卫。
 * @param {string} root
 * @param {{ nodes?: any[] }} [opts]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function runVerifyTreeDriftGuards(root, opts = {}) {
  const results = [
    checkLegacyTreeTerminology(root),
    checkRetiredCommittedProof(root),
    checkAdrReferenceIntegrity(root),
    checkVerifyTreeOrphanCoverage(root, opts),
    checkProductionModuleReferences(root),
  ];
  const violations = results.flatMap((r) => r.violations);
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
  checkLegacyTreeTerminology,
  checkRetiredCommittedProof,
  checkAdrReferenceIntegrity,
  checkVerifyTreeOrphanCoverage,
  checkProductionModuleReferences,
  runVerifyTreeDriftGuards,
  runGovernanceInvariants,
  GOVERNANCE_SOURCES,
};
