#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * package-metadata-guard: permanent L0 guard for publishable package metadata,
 * CLI executable bit/shebang and npm pack runtime whitelist (no test/docs leakage).
 * Pure local, no network; uses an isolated temp HOME/npm cache for `npm pack --dry-run`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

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

/** @param {string} root @param {{ verifyNpmPack?: boolean }} [opts] @returns {string[]} */
function guardViolations(root, opts = {}) {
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

  const packed = opts && opts.verifyNpmPack
    ? inspectPack(root)
    : require('./package-manifest-eval').evaluatePackManifest(root, pkg);
  if (packed.error) {
    violations.push(packed.error);
  } else {
    const files = packed.files || [];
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
    const outside = files.filter((file) => {
      if (ALLOWED_PACK_EXACT.has(file)) return false;
      return !ALLOWED_PACK_PREFIX.test(file);
    });
    if (outside.length) violations.push(`npm pack 清单包含运行时白名单之外的路径: ${outside.slice(0, 20).join(', ')}${outside.length > 20 ? ` 等 ${outside.length} 项` : ''}`);
  }
  return violations;
}

/** @returns {Array<{ command: string, prefix: string[] }>} */
function npmCandidates() {
  /** @type {Array<{ command: string, prefix: string[] }>} */
  const candidates = [{ command: 'npm', prefix: [] }];
  const execPath = process.env.npm_execpath;
  if (execPath && fs.existsSync(execPath) && /\.(?:c?js)$/i.test(execPath)) {
    candidates.push({ command: process.execPath, prefix: [execPath] });
  }
  try {
    const sibling = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
    if (fs.existsSync(sibling)) {
      const real = fs.realpathSync(sibling);
      if (/\.(?:c?js)$/i.test(real) && !candidates.some((candidate) => candidate.prefix[0] === real)) {
        candidates.push({ command: process.execPath, prefix: [real] });
      }
    }
  } catch (_) {}
  return candidates;
}

/** @param {import('node:child_process').SpawnSyncReturns<string>} res @returns {string[] | null} */
function parsePackFiles(res) {
  const raw = String(res.stdout || '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    const start = raw.indexOf('[');
    const end = raw.lastIndexOf(']');
    if (start >= 0 && end > start) {
      try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch (_) {}
    }
  }
  if (!Array.isArray(parsed) || !parsed[0] || !Array.isArray(parsed[0].files)) return null;
  return parsed[0].files.map((entry) => String((entry && (entry.path || entry.name)) || '').replace(/\\/g, '/')).filter(Boolean);
}

/** @param {string} root @returns {{ files?: string[], error?: string }} */
function inspectPack(root) {
  const base = process.env.LOOPX_TMP_DIR || process.env.TMPDIR || process.env.TEMP || '/tmp';
  let tmpDir = '';
  try {
    fs.mkdirSync(base, { recursive: true });
    tmpDir = fs.mkdtempSync(path.join(base, 'loopx-pkg-guard-'));
    const homeDir = path.join(tmpDir, 'home');
    const cacheDir = path.join(tmpDir, 'npm-cache');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    const env = {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      npm_config_cache: cacheDir,
      npm_config_userconfig: path.join(tmpDir, 'empty-npmrc'),
      npm_config_update_notifier: 'false',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_offline: 'true',
    };
    let lastError = '';
    for (const candidate of npmCandidates()) {
      const res = spawnSync(candidate.command, [...candidate.prefix, 'pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (res.error) {
        lastError = `npm pack --dry-run 执行失败: ${res.error.message}`;
        continue;
      }
      if (res.status !== 0) {
        const detail = `${res.stderr || ''}${res.stdout || ''}`.trim().split('\n').slice(-5).join(' | ');
        lastError = `npm pack --dry-run 退出码 ${res.status}: ${detail}`;
        continue;
      }
      const files = parsePackFiles(res);
      if (!files) {
        lastError = 'npm pack --dry-run 输出无法解析为文件清单 JSON';
        continue;
      }
      return { files };
    }
    return { error: lastError || 'npm pack --dry-run 输出无法解析为文件清单 JSON' };
  } catch (err) {
    return { error: `npm pack --dry-run 检查异常: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

/** @param {string} [root] @param {{ verifyNpmPack?: boolean }} [opts] */
function runPackageMetadataGuard(root = path.resolve(__dirname, '..'), opts = {}) {
  const violations = guardViolations(root, opts);
  return { ok: violations.length === 0, violations };
}

function main() {
  let root = process.cwd(), verifyNpmPack = false;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--root' && args[i + 1]) root = path.resolve(args[++i]);
    else if (args[i] === '--verify-npm-pack') verifyNpmPack = true;
  }
  const result = runPackageMetadataGuard(root, { verifyNpmPack });
  if (!result.ok) {
    for (const v of result.violations) process.stderr.write(`[-] [FAIL-CLOSED] package-metadata-guard: ${v}\n`);
    process.exit(1);
  }
  process.stdout.write('[✓] package-metadata-guard PASS\n');
  process.exit(0);
}

if (require.main === module) main();

module.exports = { runPackageMetadataGuard, checkPackageMetadata: runPackageMetadataGuard, guardViolations };
