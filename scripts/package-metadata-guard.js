#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * package-metadata-guard: permanent L0 guard for publishable package metadata,
 * CLI executable bit/shebang and npm pack runtime whitelist (no test/docs leakage).
 * Pure local, no network; resolves package.json#files and ignore rules in-process.
 */
const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_ENGINE = '>=22.22.3';
const REQUIRED_BIN = 'bin/loopx-flow';
const REQUIRED_FILES = [
  'package.json',
  'README.md',
  'LICENSE',
  'bin/loopx-flow',
  'lib/workflows/init-scaffold.js', 'lib/workflows/preflight.js',
  'lib/workflows/branch-protection.js', 'lib/workflows/ocr.js',
  'scripts/git-hooks/pre-commit', 'templates/gitignore.template', 'templates/ci.yml.template',
];
const REQUIRED_PREFIX_FILES = [
  { prefix: 'lib/', label: 'lib/**' },
  { prefix: 'skills/', label: 'skills/**' },
];
const FORBIDDEN_PREFIXES = ['tests/', 'specs/', 'evals/', '.github/', 'docs/'];
const FORBIDDEN_EXACT = ['.gitignore'];
const ALLOWED_FILES_ENTRY = /^(?:package\.json|README\.md|LICENSE|bin(?:\/.*)?|lib(?:\/.*)?|scripts(?:\/.*)?|skills(?:\/.*)?|templates\/(?:gitignore|ci\.yml)\.template)$/;
const ALLOWED_PACK_EXACT = new Set(['package.json', 'README.md', 'LICENSE', 'templates/gitignore.template', 'templates/ci.yml.template']);
const ALLOWED_PACK_PREFIX = /^(?:bin|lib|scripts|skills)\//;

/** @param {string} root @returns {string[]} */
function guardViolations(root) {
  /** @type {string[]} */
  const violations = [];
  const pkgPath = path.join(root, 'package.json');
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (err) {
    return [`package.json 无法读取或不是合法 JSON: ${err instanceof Error ? err.message : String(err)}`];
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    return ['package.json 顶层必须是 JSON 对象'];
  }
  if (pkg.private === true) violations.push('package.json#private 必须移除或不为 true（禁止私有包导致无法发布）');
  if (!pkg.bin || typeof pkg.bin !== 'object' || pkg.bin['loopx-flow'] !== REQUIRED_BIN) {
    violations.push(`package.json#bin 必须声明 {"loopx-flow":"${REQUIRED_BIN}"}（当前: ${JSON.stringify(pkg.bin)}）`);
  }
  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    violations.push('package.json#files 必须为非空的 runtime-only 白名单数组');
  } else {
    const badEntries = pkg.files.filter((entry) => typeof entry !== 'string' || !ALLOWED_FILES_ENTRY.test(entry));
    if (badEntries.length) {
      violations.push(`package.json#files 含非 runtime 白名单条目: ${badEntries.map((v) => JSON.stringify(v)).join(', ')}`);
    }
    if (!pkg.files.includes('templates/gitignore.template')) {
      violations.push('package.json#files 必须包含 templates/gitignore.template');
    }
    for (const required of ['bin', 'lib', 'scripts', 'skills']) {
      if (!pkg.files.some((entry) => entry === required || (typeof entry === 'string' && entry.startsWith(`${required}/`)))) {
        violations.push(`package.json#files 必须覆盖 ${required}/ 运行时目录`);
      }
    }
  }
  if (typeof pkg.license !== 'string' || !pkg.license.trim()) violations.push('package.json#license 必须为非空字符串');
  const repositoryUrl = typeof pkg.repository === 'string'
    ? pkg.repository
    : (pkg.repository && typeof pkg.repository === 'object' ? pkg.repository.url : '');
  if (typeof repositoryUrl !== 'string' || !repositoryUrl.trim()) violations.push('package.json#repository 必须存在（字符串或 { url }）');
  const engine = pkg.engines && typeof pkg.engines === 'object' ? String(pkg.engines.node || '').trim() : '';
  if (engine !== REQUIRED_ENGINE) violations.push(`package.json#engines.node 必须保持 "${REQUIRED_ENGINE}"（当前: ${JSON.stringify(engine)}）`);

  const binPath = path.join(root, REQUIRED_BIN);
  if (!fs.existsSync(binPath)) {
    violations.push(`缺少 CLI 入口文件: ${REQUIRED_BIN}`);
  } else {
    const stat = fs.statSync(binPath);
    if (!stat.isFile()) {
      violations.push(`${REQUIRED_BIN} 必须是普通文件`);
    } else {
      const firstLine = fs.readFileSync(binPath, 'utf8').split('\n', 1)[0].replace(/\r$/, '');
      if (firstLine !== '#!/usr/bin/env node') {
        violations.push(`${REQUIRED_BIN} 首行 shebang 必须为 "#!/usr/bin/env node"（当前: ${JSON.stringify(firstLine)}）`);
      }
      const mode = stat.mode & 0o777;
      if (mode !== 0o755) {
        violations.push(`${REQUIRED_BIN} 可执行权限必须为 755（当前: ${mode.toString(8)}）`);
      }
    }
  }

  for (const tpl of ['templates/gitignore.template', 'templates/ci.yml.template']) {
    if (!fs.existsSync(path.join(root, tpl))) violations.push(`缺少模板文件: ${tpl}`);
  }

  /** @type {string[] | null} */
  let files = null;
  try { files = resolvePackFiles(root, pkg); } catch (err) {
    violations.push(`npm pack 清单解析异常: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (files) {
    for (const required of REQUIRED_FILES) {
      if (!files.includes(required)) violations.push(`npm pack 清单缺少必需运行时文件: ${required}`);
    }
    for (const req of REQUIRED_PREFIX_FILES) {
      if (!files.some((file) => file.startsWith(req.prefix))) violations.push(`npm pack 清单缺少必需目录内容: ${req.label}`);
    }
    for (const forbidden of FORBIDDEN_EXACT) {
      if (files.includes(forbidden)) violations.push(`npm pack 清单泄漏禁止打包文件: ${forbidden}`);
    }
    const leaked = files.filter((file) => FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix)));
    if (leaked.length) violations.push(`npm pack 清单泄漏禁止打包前缀路径: ${leaked.slice(0, 20).join(', ')}${leaked.length > 20 ? ` 等 ${leaked.length} 项` : ''}`);
    const outside = files.filter((file) => !ALLOWED_PACK_EXACT.has(file) && !ALLOWED_PACK_PREFIX.test(file));
    if (outside.length) violations.push(`npm pack 清单包含运行时白名单之外的路径: ${outside.slice(0, 20).join(', ')}${outside.length > 20 ? ` 等 ${outside.length} 项` : ''}`);
  }
  return violations;
}

/** @param {string} raw @param {string} baseRel @param {boolean} [forceAnchored] */
function compileGlobRule(raw, baseRel, forceAnchored = false) {
  let line = raw.replace(/\r$/, '').trim();
  if (!line || line.startsWith('#')) return null;
  const negated = line.startsWith('!');
  if (negated) line = line.slice(1).trim();
  const dirOnly = line.endsWith('/');
  line = line.replace(/\/+$/, '');
  let anchored = forceAnchored || line.startsWith('/');
  line = line.replace(/^\/+/, '').replace(/^\.\//, '');
  if (!line) return null;
  if (line.includes('/')) anchored = true;
  const esc = line.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\x01').replace(/\/\*\*/g, '\x02').replace(/\*\*/g, '\x03');
  const glob = esc.replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\x01/g, '(?:.*/)?').replace(/\x02/g, '(?:/.*)?').replace(/\x03/g, '.*');
  const prefix = baseRel ? `${baseRel.replace(/[.+^${}()|[\]\\]/g, '\\$&')}/` : '';
  return { re: new RegExp(anchored ? `^${prefix}${glob}(?:/.*)?$` : `^${prefix}(?:.*/)?${glob}(?:/.*)?$`), negated, dirOnly };
}

/** @param {string} dir @param {string} baseRel @param {Array<{ re: RegExp, negated: boolean, dirOnly: boolean }>} inherited */
function loadDirRules(dir, baseRel, inherited) {
  const rules = inherited.slice();
  const npmIgn = path.join(dir, '.npmignore');
  const ign = fs.existsSync(npmIgn) ? npmIgn : (fs.existsSync(path.join(dir, '.gitignore')) ? path.join(dir, '.gitignore') : '');
  if (ign) {
    for (const line of fs.readFileSync(ign, 'utf8').split('\n')) {
      const rule = compileGlobRule(line, baseRel);
      if (rule) rules.push(rule);
    }
  }
  return rules;
}

/**
 * @param {string} root @param {string} dir @param {Set<string>} out
 * @param {Array<{ re: RegExp, negated: boolean, dirOnly: boolean }>} inherited
 * @param {RegExp | null} [filterRe]
 */
function walkPackDir(root, dir, inherited, out, filterRe = null) {
  const skipRe = /^(?:\.git|node_modules|\.npmrc|\.DS_Store|CVS|\.svn|\.hg|\.lock-wscript|npm-debug\.log|\.(?:git|npm)ignore|\._.*|\..*\.swp|\.wafpickle-.*)$/;
  const baseRel = path.relative(root, dir).replace(/\\/g, '/');
  const rules = loadDirRules(dir, baseRel, inherited);
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipRe.test(ent.name)) continue;
    const full = path.join(dir, ent.name);
    const rel = baseRel ? `${baseRel}/${ent.name}` : ent.name;
    let isDir = ent.isDirectory(), isFile = ent.isFile();
    if (ent.isSymbolicLink()) {
      try { const st = fs.statSync(full); isDir = st.isDirectory(); isFile = st.isFile(); } catch (_) { continue; }
    }
    let ignored = false;
    for (const rule of rules) {
      if ((!rule.dirOnly || isDir) && rule.re.test(rel)) ignored = !rule.negated;
    }
    if (ignored) continue;
    if (isDir) walkPackDir(root, full, rules, out, filterRe);
    else if (isFile && (!filterRe || filterRe.test(rel))) out.add(rel);
  }
}

/** @param {string} root @param {Record<string, any>} [pkgInput] @returns {string[]} */
function resolvePackFiles(root, pkgInput) {
  const pkg = pkgInput || JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  /** @type {Set<string>} */
  const included = new Set();
  /** @type {Set<string>} */
  const defaultRoot = new Set();
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!/^(?:package\.json|(?:readme|licen[cs]e)(?:\..+)?)$/i.test(ent.name)) continue;
    try { if (fs.statSync(path.join(root, ent.name)).isFile()) { included.add(ent.name); defaultRoot.add(ent.name); } } catch (_) {}
  }
  if (!Array.isArray(pkg.files)) {
    walkPackDir(root, root, [], included);
    return Array.from(included).sort();
  }
  const rootRules = loadDirRules(root, '', []);
  /** @type {RegExp[]} */
  const negations = [];
  for (const rawEntry of pkg.files) {
    if (typeof rawEntry !== 'string') continue;
    const trimmed = rawEntry.trim().replace(/\\/g, '/');
    if (!trimmed) continue;
    if (trimmed.startsWith('!')) { const neg = compileGlobRule(trimmed.slice(1), '', true); if (neg) negations.push(neg.re); continue; }
    const clean = trimmed.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!clean) continue;
    if (/[*?[\]]/.test(clean)) { const rule = compileGlobRule(clean, '', true); if (rule) walkPackDir(root, root, [], included, rule.re); continue; }
    try {
      const st = fs.statSync(path.join(root, clean));
      if (st.isFile()) included.add(clean);
      else if (st.isDirectory()) walkPackDir(root, path.join(root, clean), rootRules, included);
    } catch (_) {}
  }
  for (const negRe of negations) {
    for (const rel of Array.from(included)) if (!defaultRoot.has(rel) && negRe.test(rel)) included.delete(rel);
  }
  return Array.from(included).sort();
}

/** @param {string} [root] */
function runPackageMetadataGuard(root = path.resolve(__dirname, '..')) {
  const violations = guardViolations(root);
  return { ok: violations.length === 0, violations };
}

function main() {
  let root = process.cwd();
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--root' && args[i + 1]) root = path.resolve(args[++i]);
  }
  const result = runPackageMetadataGuard(root);
  if (!result.ok) {
    for (const violation of result.violations) process.stderr.write(`[-] [FAIL-CLOSED] package-metadata-guard: ${violation}\n`);
    process.exit(1);
  }
  process.stdout.write('[✓] package-metadata-guard PASS\n');
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  runPackageMetadataGuard,
  checkPackageMetadata: runPackageMetadataGuard,
  guardViolations,
  resolvePackFiles,
};
