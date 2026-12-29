'use strict';
/**
 * lib/paths.js — loopx-workflow 唯一 Node 路径锚定、运行目录与可执行文件解析模块
 *
 * 职责边界（ADR-0007 / D1 / D2）：
 *   - WORKFLOW_ROOT：工作流代码/技能静态资产根（基于 __dirname 规范化）。
 *   - REPO_ROOT：被操作的目标 Git 仓库（当前 worktree 顶层，不把 WORKFLOW_ROOT 当目标仓）。
 *   - LOOPX_TMP_DIR：编排层进程临时沙箱（env > <REPO_ROOT>/.loopx/tmp）；每次运行独立目录，
 *     成功即删、失败保留供取证并交由 `loopx-flow gc` 回收。
 *   - LOOPX_REVIEW_CACHE_DIR：`<REPO_ROOT>/.loopx/cache/reviews`（D2 降级为可丢弃缓存）。
 *   - resolveLoopxExecutable / findOnPath：纯 Node 跨平台可执行探测，彻底移除外部 `which`。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(p);
  }
}

const WORKFLOW_ROOT = safeRealpath(path.resolve(__dirname, '..'));

function resolveGitRoot(cwd = process.cwd()) {
  const startDir = path.resolve(cwd || process.cwd());
  const res = spawnSync('git', ['-C', startDir, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  if (res.status === 0 && res.stdout && res.stdout.trim()) return safeRealpath(res.stdout.trim());
  return '';
}

function resolveRepoRoot(cwd = process.cwd(), { strict = false } = {}) {
  const startDir = path.resolve(cwd || process.cwd());
  const root = resolveGitRoot(startDir);
  if (root) return root;
  if (strict) throw new Error(`当前目录不是 Git 仓库（无法解析 REPO_ROOT）: ${startDir}`);
  return safeRealpath(startDir);
}

function resolveTmpDir(repoRoot) {
  const override = process.env.LOOPX_TMP_DIR;
  if (override) return path.resolve(override);
  const root = repoRoot ? safeRealpath(repoRoot) : resolveRepoRoot();
  return path.join(root, '.loopx', 'tmp');
}

function resolveReviewCacheDir(repoRoot) {
  const root = repoRoot ? safeRealpath(repoRoot) : resolveRepoRoot();
  return path.join(root, '.loopx', 'cache', 'reviews');
}

function resolveLegacyReviewDir(repoRoot) {
  const root = repoRoot ? safeRealpath(repoRoot) : resolveRepoRoot();
  return path.join(root, '.loopx', 'reviews');
}

function resolveCodexHome(env = process.env) {
  return (env && env.CODEX_HOME) ? path.resolve(env.CODEX_HOME) : path.join(os.homedir(), '.codex');
}

// 唯一临时工件路径（向后兼容 ingest-to-loopx-quality.js 既有导出）
function allocateTempArtifactPath(prefix = 'change-quality-agent-result', ext = 'json', repoRoot) {
  const tmpDir = resolveTmpDir(repoRoot);
  fs.mkdirSync(tmpDir, { recursive: true });
  const suffix = ext ? `.${String(ext).replace(/^\./, '')}` : '';
  return path.join(tmpDir, `${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}${suffix}`);
}

// 每次运行一个独占目录：成功即删（LOOPX_KEEP_TMP=1 时保留）；失败保留并打印路径供取证。
const _activeRunDirs = new Set();
let _signalHooksInstalled = false;

function _installSignalHooks() {
  if (_signalHooksInstalled) return;
  _signalHooksInstalled = true;
  process.on('exit', (code) => {
    for (const entry of Array.from(_activeRunDirs)) entry.cleanup(code);
  });
  /** @type {Array<[NodeJS.Signals, number]>} */
  const signals = [['SIGINT', 130], ['SIGTERM', 143]];
  for (const [sig, code] of signals) {
    process.once(sig, () => {
      for (const entry of Array.from(_activeRunDirs)) entry.cleanup(code);
      process.exit(code);
    });
  }
}

function createRunDir(prefix = 'flow', repoRoot) {
  const tmpRoot = resolveTmpDir(repoRoot);
  fs.mkdirSync(tmpRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpRoot, `${prefix}-`));
  let cleaned = false;
  const cleanup = (exitCode = 0) => {
    if (cleaned) return;
    cleaned = true;
    _activeRunDirs.delete(handle);
    if (exitCode === 0 && process.env.LOOPX_KEEP_TMP !== '1') {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    } else if (fs.existsSync(dir)) {
      process.stderr.write(`[i] 运行工件保留于: ${dir}\n`);
    }
  };
  const handle = {
    dir,
    file: (name) => path.join(dir, name),
    cleanup,
  };
  _activeRunDirs.add(handle);
  _installSignalHooks();
  return handle;
}

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function findOnPath(program, pathEnv) {
  if (!program) return null;
  if (program.includes('/') || program.includes('\\')) {
    const resolved = path.resolve(program);
    return isExecutableFile(resolved) ? resolved : null;
  }
  const dirs = String(pathEnv || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, program);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function activeRuntimeCandidates(env) {
  const out = [];
  const push = (dir, source) => {
    if (!dir) return;
    out.push({ file: path.join(dir, 'bin', 'loopx'), source });
    out.push({ file: path.join(dir, 'Scripts', 'loopx.exe'), source });
  };
  push(env.CONDA_PREFIX, 'CONDA_PREFIX');
  if (env.CONDA_EXE) {
    out.push({ file: path.join(path.dirname(env.CONDA_EXE), 'loopx'), source: 'CONDA_EXE' });
  }
  push(env.VIRTUAL_ENV, 'VIRTUAL_ENV');
  push(env.MAMBA_ROOT_PREFIX, 'MAMBA_ROOT_PREFIX');
  return out;
}

function resolveLoopxExecutable(env = process.env) {
  const explicit = env.LOOPX_BIN && String(env.LOOPX_BIN).trim();
  if (explicit) {
    if (explicit.includes('/') || explicit.includes('\\')) {
      const resolved = path.resolve(explicit);
      if (isExecutableFile(resolved)) return { ok: true, bin: resolved, source: 'LOOPX_BIN' };
      return {
        ok: false,
        error: `LOOPX_BIN=${explicit} does not point to an executable file. Refusing to fall back to PATH (fail-closed).`,
      };
    }
    const fromExplicit = findOnPath(explicit, env.PATH);
    if (fromExplicit) return { ok: true, bin: fromExplicit, source: 'LOOPX_BIN' };
    return {
      ok: false,
      error: `LOOPX_BIN=${explicit} was not found as an executable file. Refusing to fall back to PATH (fail-closed).`,
    };
  }
  const fromPath = findOnPath('loopx', env.PATH);
  if (fromPath) return { ok: true, bin: fromPath, source: 'PATH' };
  for (const item of activeRuntimeCandidates(env)) {
    if (isExecutableFile(item.file)) return { ok: true, bin: item.file, source: item.source };
  }
  return {
    ok: false,
    error: 'No executable loopx found via LOOPX_BIN, PATH, or the active runtime (CONDA_PREFIX, CONDA_EXE, VIRTUAL_ENV, MAMBA_ROOT_PREFIX). Set LOOPX_BIN to an executable path (fail-closed).',
  };
}

/**
 * Single availability wrapper shared by adapter, FlowContext, capability-probe and doctor.
 * An explicit bin (--loopx-bin / adapter opts.bin) is validated without falling back.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [explicitBin]
 * @returns {{ available: boolean, bin: string, source: string, error: string }}
 */
function resolveLoopxAvailability(env = process.env, explicitBin = '') {
  const explicit = explicitBin && String(explicitBin).trim();
  if (explicit) {
    let found = null;
    if (explicit.includes('/') || explicit.includes('\\')) {
      const resolved = path.resolve(explicit);
      if (isExecutableFile(resolved)) found = { ok: true, bin: resolved, source: 'EXPLICIT' };
    } else {
      const fromPath = findOnPath(explicit, env.PATH);
      if (fromPath) found = { ok: true, bin: fromPath, source: 'EXPLICIT' };
    }
    if (found) return { available: true, bin: found.bin, source: found.source, error: '' };
    return {
      available: false,
      bin: '',
      source: 'EXPLICIT',
      error: `explicit loopx bin=${explicit} does not point to an executable file. Refusing to fall back (fail-closed).`,
    };
  }
  const envExplicit = env && env.LOOPX_BIN && String(env.LOOPX_BIN).trim();
  const found = resolveLoopxExecutable(env);
  return found.ok
    ? { available: true, bin: found.bin, source: found.source || 'PATH', error: '' }
    : {
      available: false,
      bin: '',
      source: envExplicit ? 'EXPLICIT' : '',
      error: found.error || 'No executable loopx found (fail-closed).',
    };
}

/**
 * Detect a loopx-workflow source checkout or linked worktree from the target
 * root itself (not by comparing against the running CLI's install root). This
 * keeps source-only governance checks active when a globally installed
 * loopx-flow is invoked inside a checkout/worktree of this repository.
 * @param {string | undefined} root
 * @returns {boolean}
 */
function isLoopxWorkflowSourceTree(root) {
  if (!root) return false;
  let realRoot = '';
  try { realRoot = fs.realpathSync(root); } catch (_) { return false; }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(realRoot, 'package.json'), 'utf8'));
    if (!pkg || pkg.name !== 'loopx-workflow') return false;
  } catch (_) {
    return false;
  }
  return fs.existsSync(path.join(realRoot, 'bin', 'loopx-flow'))
    && fs.existsSync(path.join(realRoot, 'lib', 'workflows', 'auth-gate.js'))
    && fs.existsSync(path.join(realRoot, 'scripts', 'lint-runner.js'));
}

/**
 * Classify GitHub CLI readiness as missing | unauthenticated | ready.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ authStatus?: number|null }} [opts]
 */
function classifyGhCli(env = process.env, opts = {}) {
  const bin = findOnPath('gh', env.PATH);
  if (!bin) {
    return {
      status: 'missing', available: false, authenticated: false, bin: '',
      detail: '未安装 gh；本地 init/doctor/feature/pre-review L0 仍可用，pr/review/merge/issue/release-approve 需要安装 gh',
    };
  }
  const status = Object.prototype.hasOwnProperty.call(opts, 'authStatus')
    ? opts.authStatus
    : spawnSync(bin, ['auth', 'status'], { encoding: 'utf8', env, timeout: 10000 }).status;
  if (status === 0) {
    return { status: 'ready', available: true, authenticated: true, bin, detail: '已登录 GitHub' };
  }
  return {
    status: 'unauthenticated', available: true, authenticated: false, bin,
    detail: 'gh CLI 已安装但未认证；请运行 gh auth login',
  };
}

const GITIGNORE_BLOCK_START = '# >>> loopx-workflow >>>';
const GITIGNORE_BLOCK_END = '# <<< loopx-workflow <<<';

/**
 * Load the runtime .gitignore template. Only a source tree with a missing
 * template may fall back to its root .gitignore (with a loud WARN); when both
 * are absent it fails closed and names the missing path.
 * @param {{ workflowRoot?: string, warn?: (msg: string) => void }} [opts]
 * @returns {string}
 */
function readGitignoreTemplate(opts = {}) {
  const root = opts.workflowRoot || WORKFLOW_ROOT;
  const templatePath = path.join(root, 'templates', 'gitignore.template');
  if (fs.existsSync(templatePath)) return fs.readFileSync(templatePath, 'utf8');
  const fallbackPath = path.join(root, '.gitignore');
  if (fs.existsSync(fallbackPath)) {
    const warn = opts.warn || ((msg) => process.stderr.write(`${msg}\n`));
    warn(`[WARN] gitignore template missing at ${templatePath}; falling back to source-tree .gitignore: ${fallbackPath}`);
    return fs.readFileSync(fallbackPath, 'utf8');
  }
  throw new Error(`[FAIL-CLOSED] gitignore template missing: ${templatePath} (source-tree fallback ${fallbackPath} also absent)`);
}

/**
 * Apply the managed .gitignore block idempotently, preserving all user content
 * outside the stable markers. When markers exist only the block body is replaced.
 * @param {string} targetPath
 * @param {string} template
 * @returns {{ changed: boolean, status: 'created'|'updated'|'unchanged', path: string }}
 */
function applyGitignoreBlock(targetPath, template) {
  const body = String(template || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const coversLoopx = body.split(/\r?\n/).some((line) => /^\/?\.loopx(?:\/\*?)?$/.test(line.trim()));
  if (!coversLoopx) throw new Error(`[FAIL-CLOSED] gitignore template must cover /.loopx/: ${targetPath}`);
  const block = `${GITIGNORE_BLOCK_START}\n${body}\n${GITIGNORE_BLOCK_END}`;
  const tailStart = '# >>> loopx-workflow-profile-override >>>';
  const tailEnd = '# <<< loopx-workflow-profile-override <<<';
  const tailBlock = `${tailStart}\n!/.loopx/\n/.loopx/*\n!/.loopx/pr-review-profile.json\n${tailEnd}`;
  let writePath = targetPath;
  let isSymlink = false;
  try {
    const lst = fs.lstatSync(targetPath);
    isSymlink = lst.isSymbolicLink();
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (isSymlink) {
    try {
      writePath = fs.realpathSync(targetPath);
    } catch (_) {
      throw new Error(`[FAIL-CLOSED] .gitignore is a dangling or unresolvable symlink: ${targetPath}`);
    }
    const st = fs.statSync(writePath);
    if (!st.isFile()) throw new Error(`[FAIL-CLOSED] .gitignore symlink does not point to a regular file: ${targetPath}`);
  }
  const exists = isSymlink || fs.existsSync(targetPath);
  const existing = exists ? fs.readFileSync(writePath, 'utf8') : '';
  const startIdx = existing.indexOf(GITIGNORE_BLOCK_START);
  const endIdx = existing.indexOf(GITIGNORE_BLOCK_END);
  let next;
  if (startIdx !== -1 || endIdx !== -1) {
    if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
      throw new Error(`[FAIL-CLOSED] malformed loopx-workflow .gitignore block in ${targetPath}: both markers required and ordered`);
    }
    const endStop = endIdx + GITIGNORE_BLOCK_END.length;
    next = existing.slice(0, startIdx) + block + existing.slice(endStop);
  } else if (!existing) {
    next = `${block}\n`;
  } else {
    const sep = existing.endsWith('\n') ? '\n' : '\n\n';
    next = `${existing}${sep}${block}\n`;
  }
  const tStart = next.indexOf(tailStart), tEnd = next.indexOf(tailEnd);
  if (tStart !== -1 && tEnd > tStart) {
    next = (next.slice(0, tStart).replace(/\n+$/, '\n') + next.slice(tEnd + tailEnd.length).replace(/^\n+/, '')).replace(/\n?$/, '\n');
  }
  const afterBlock = next.slice(next.indexOf(GITIGNORE_BLOCK_END) + GITIGNORE_BLOCK_END.length);
  const hasTrailingLoopxDir = afterBlock.split(/\r?\n/).some((line) => /^\/?\.loopx\/?$/.test(line.trim()));
  if (hasTrailingLoopxDir && body.includes('!/.loopx/pr-review-profile.json')) {
    next = `${next.replace(/\n*$/, '')}\n\n${tailBlock}\n`;
  }
  if (exists && next === existing) return { changed: false, status: 'unchanged', path: targetPath };
  const tmp = `${writePath}.loopx-workflow.tmp.${process.pid}`;
  fs.writeFileSync(tmp, next, { mode: exists ? fs.statSync(writePath).mode : 0o644 });
  fs.renameSync(tmp, writePath);
  return { changed: true, status: exists ? 'updated' : 'created', path: targetPath };
}

/** @param {string} targetPath */
function gitignoreCoversLoopx(targetPath) {
  try {
    const text = fs.readFileSync(targetPath, 'utf8');
    return text.split(/\r?\n/).some((line) => /^\/?\.loopx(?:\/\*?)?$/.test(line.trim()));
  } catch (_) {
    return false;
  }
}

// 按仓库真实存在的远程默认基线解析：origin/HEAD → origin/main → origin/master（Issue #13）。
function discoverBaseRef(repoPath = process.cwd()) {
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master']) {
    try {
      execFileSync('git', ['-C', repoPath, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], {
        stdio: 'ignore',
      });
      return ref;
    } catch (_) {
      // try next candidate
    }
  }
  throw new Error('无法解析远程默认基线：origin/HEAD / origin/main / origin/master 均不存在；请先 git fetch origin && git remote set-head origin -a');
}

// 将证据文本中的宿主机本机绝对路径替换为可移植占位符（R9）。
/** @param {string} text @param {{ repoRoot?: string, runtimeRoot?: string }} [opts] */
function sanitizeEvidenceText(text, { repoRoot, runtimeRoot } = {}) {
  let out = String(text || '');
  const pairs = [];
  if (runtimeRoot) pairs.push([safeRealpath(runtimeRoot), '<loopx-runtime-root>']);
  const home = os.homedir();
  if (home) {
    pairs.push([path.join(home, '.codex', 'loopx'), '<loopx-runtime-root>']);
    pairs.push([path.join(home, '.loopx'), '<loopx-runtime-root>']);
  }
  if (repoRoot) pairs.push([safeRealpath(repoRoot), '<repo-root>']);
  pairs.sort((a, b) => b[0].length - a[0].length);
  for (const [needle, repl] of pairs) {
    if (needle && out.includes(needle)) out = out.split(needle).join(repl);
  }
  return out;
}


/**
 * linked worktree / canonical project root helpers (ADR-0027).
 * Kept in paths.js so every workflow and diagnostic shares one definition.
 */
function isLinkedWorktree(root) {
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--git-dir'], { encoding: 'utf8' });
  const c = spawnSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' });
  if (r.status !== 0 || c.status !== 0) return false;
  const gd = safeRealpath(path.resolve(root, String(r.stdout || '').trim()));
  const cd = safeRealpath(path.resolve(root, String(c.stdout || '').trim()));
  return gd !== cd;
}

/** @param {string} root */
function mainCheckoutRoot(root) {
  const bare = spawnSync('git', ['-C', root, 'rev-parse', '--is-bare-repository'], { encoding: 'utf8' });
  if (bare.status !== 0 || String(bare.stdout || '').trim() === 'true') return '';
  const wt = spawnSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  if (wt.status !== 0) return '';
  let current = '';
  let isBare = false;
  for (const line of String(wt.stdout || '').split('\n')) {
    if (line.startsWith('worktree ')) { current = line.slice('worktree '.length); isBare = false; }
    else if (line.trim() === 'bare') isBare = true;
    else if (line.startsWith('HEAD ') && !isBare && current && fs.existsSync(current)) {
      const resolved = safeRealpath(current);
      return isLinkedWorktree(resolved) ? '' : resolved;
    }
  }
  return '';
}

/** @param {string} root */
function resolveCanonicalProjectRoot(root) {
  return isLinkedWorktree(root) ? mainCheckoutRoot(root) : root;
}

/**
 * ADR-0024 / TR-REGISTRY-1: Ask LoopX itself for its active runtime registry.
 * Never guesses ~/.loopx/registry.global.json; validates `loopx --format json status`
 * output via capability-probe schema whitelist even when exit code is non-zero.
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   explicitBin?: string,
 *   cwd?: string,
 *   runLoopx?: (args: string[], opts?: any) => { status?: number|null, stdout?: string, stderr?: string },
 * }} [opts]
 * @returns {{ ok: boolean, path: string, reason: string, diagnostic: string }}
 */
function resolveLoopxDefaultRegistry(opts = {}) {
  const env = opts.env || process.env;
  let res;
  if (typeof opts.runLoopx === 'function') {
    res = opts.runLoopx(['--format', 'json', 'status'], { env, cwd: opts.cwd });
  } else {
    const avail = resolveLoopxAvailability(env, opts.explicitBin || '');
    if (!avail.available) {
      return { ok: false, path: '', reason: 'loopx_missing', diagnostic: avail.error || '' };
    }
    res = spawnSync(avail.bin, ['--format', 'json', 'status'], {
      cwd: opts.cwd || process.cwd(),
      env,
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    });
  }
  const raw = String((res && res.stdout) || '');
  if (!raw.trim()) {
    return { ok: false, path: '', reason: 'empty_output', diagnostic: '' };
  }
  const { assertSchemaVersion, schemaDiagnosticCard } = require('./capability-probe');
  const { extractFirstJsonObject } = require('./infra/json');
  const payload = extractFirstJsonObject(raw);
  const verdict = assertSchemaVersion('status', payload);
  if (!verdict.ok) {
    const diagnostic = schemaDiagnosticCard
      ? schemaDiagnosticCard('status', verdict, raw)
      : '[-] [FAIL-CLOSED] loopx status 载荷不可解析、schema_version 不在白名单或缺 registry 字段，拒绝按成功解析（REQ-CAPABILITY-1②）。';
    return { ok: false, path: '', reason: 'schema_invalid', diagnostic };
  }
  const value = payload && payload.registry;
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, path: '', reason: 'missing_field', diagnostic: '' };
  }
  if (!fs.existsSync(value)) {
    return { ok: false, path: '', reason: 'file_missing', diagnostic: '' };
  }
  return { ok: true, path: value, reason: 'ok', diagnostic: '' };
}

/**
 * Single decision source for registry path state (TR-REGISTRY-1 / AC-S1-1 / AC-S1-2).
 * Ordinary repos no longer default to `<repo>/.loopx/registry.json` when absent.
 * Explicit `--registry` / `LOOPX_REGISTRY` always wins. Linked worktrees remain
 * canonically bound to their main checkout registry without creating local shadows.
 * @param {{
 *   projectRoot: string,
 *   canonicalProjectRoot?: string,
 *   isGitRepo?: boolean,
 *   explicitRegistry?: string,
 * }} opts
 * @returns {{
 *   registryPath: string,
 *   registryExplicit: boolean,
 *   registrySource: 'explicit'|'canonical_worktree'|'canonical_worktree_missing'|'canonical_worktree_unresolved'|'legacy_local'|'unset',
 *   registryArgs: string[],
 *   bootstrapArgs: string[],
 *   exists: boolean,
 * }}
 */
function resolveRegistryState(opts) {
  const projectRoot = opts.projectRoot || '';
  const isGitRepo = Boolean(opts.isGitRepo);
  const canonicalProjectRoot = opts.canonicalProjectRoot || (isGitRepo ? resolveCanonicalProjectRoot(projectRoot) : '');
  const explicit = opts.explicitRegistry ? String(opts.explicitRegistry) : '';
  if (explicit) {
    const resolved = path.resolve(explicit);
    const exists = fs.existsSync(resolved);
    return {
      registryPath: resolved,
      registryExplicit: true,
      registrySource: 'explicit',
      registryArgs: exists ? ['--registry', resolved] : [],
      bootstrapArgs: [],
      exists,
    };
  }
  if (isGitRepo && isLinkedWorktree(projectRoot)) {
    if (!canonicalProjectRoot) {
      return {
        registryPath: '',
        registryExplicit: false,
        registrySource: 'canonical_worktree_unresolved',
        registryArgs: [],
        bootstrapArgs: [],
        exists: false,
      };
    }
    const candidate = path.join(canonicalProjectRoot, '.loopx', 'registry.json');
    const exists = fs.existsSync(candidate);
    return {
      registryPath: candidate,
      registryExplicit: false,
      registrySource: exists ? 'canonical_worktree' : 'canonical_worktree_missing',
      registryArgs: exists ? ['--registry', candidate] : [],
      bootstrapArgs: exists ? [] : ['--registry', candidate],
      exists,
    };
  }
  const legacyLocal = projectRoot ? path.join(projectRoot, '.loopx', 'registry.json') : '';
  if (legacyLocal && fs.existsSync(legacyLocal)) {
    return {
      registryPath: legacyLocal,
      registryExplicit: false,
      registrySource: 'legacy_local',
      registryArgs: ['--registry', legacyLocal],
      bootstrapArgs: [],
      exists: true,
    };
  }
  return {
    registryPath: '',
    registryExplicit: false,
    registrySource: 'unset',
    registryArgs: [],
    bootstrapArgs: [],
    exists: false,
  };
}

// 并发安全的临时目录与评审缓存回收器（§3.2 / R18）：
//   1. realpath 前缀校验 + lstat 禁止跟随符号链接；
//   2. 1 小时活跃保护窗（mtime < 3600s 一律跳过，除非显式 force=true），防止误删并行 Agent 活跃目录。
const ACTIVE_PROTECTION_WINDOW_MS = 3600 * 1000;

function gcDirectory(baseDir, { days = 14, force = false, nowMs = Date.now() } = {}) {
  const report = { baseDir, removed: [], skippedSymlink: [], skippedActive: [], kept: [] };
  if (!baseDir || !fs.existsSync(baseDir)) return report;
  const baseLstat = fs.lstatSync(baseDir);
  if (baseLstat.isSymbolicLink() || !baseLstat.isDirectory()) return report;
  const baseReal = fs.realpathSync(baseDir);
  const maxAgeMs = Math.max(0, Number(days)) * 86400 * 1000;

  for (const name of fs.readdirSync(baseDir)) {
    const fullPath = path.join(baseDir, name);
    let lst;
    try {
      lst = fs.lstatSync(fullPath);
    } catch (_) {
      continue;
    }
    if (lst.isSymbolicLink()) {
      report.skippedSymlink.push(fullPath);
      continue;
    }
    let entryReal;
    try {
      entryReal = fs.realpathSync(fullPath);
    } catch (_) {
      continue;
    }
    if (entryReal !== path.join(baseReal, name) || !entryReal.startsWith(baseReal + path.sep)) {
      report.skippedSymlink.push(fullPath);
      continue;
    }
    const ageMs = nowMs - lst.mtimeMs;
    if (!force && ageMs < ACTIVE_PROTECTION_WINDOW_MS) {
      report.skippedActive.push(fullPath);
      continue;
    }
    if (ageMs >= maxAgeMs) {
      fs.rmSync(fullPath, { recursive: true, force: true });
      report.removed.push(fullPath);
    } else {
      report.kept.push(fullPath);
    }
  }
  return report;
}

/** @param {{ repoRoot?: string, tmpDir?: string, days?: number, force?: boolean, nowMs?: number }} [opts] */
function gcWorkspaceArtifacts({ repoRoot, tmpDir, days = 14, force = false, nowMs = Date.now() } = {}) {
  const root = repoRoot ? safeRealpath(repoRoot) : resolveRepoRoot(process.cwd());
  const cacheDir = resolveReviewCacheDir(root);
  const sandboxDir = tmpDir ? path.resolve(tmpDir) : resolveTmpDir(root);
  const cacheReport = gcDirectory(cacheDir, { days, force, nowMs });
  const tmpReport = gcDirectory(sandboxDir, { days, force, nowMs });
  return {
    repoRoot: root,
    days: Math.max(0, Number(days)),
    force: Boolean(force),
    cache: cacheReport,
    tmp: tmpReport,
    removedCount: cacheReport.removed.length + tmpReport.removed.length,
    skippedActiveCount: cacheReport.skippedActive.length + tmpReport.skippedActive.length,
    skippedSymlinkCount: cacheReport.skippedSymlink.length + tmpReport.skippedSymlink.length,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--resolve-registry-state') {
    const projectRoot = args[1] || process.cwd();
    const getFlag = (name) => {
      const idx = args.indexOf(name);
      return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : '';
    };
    const isGitRepo = getFlag('--is-git') === '1';
    const canonicalProjectRoot = getFlag('--canonical');
    const explicitRegistry = getFlag('--explicit');
    const st = resolveRegistryState({ projectRoot, canonicalProjectRoot, isGitRepo, explicitRegistry });
    const lines = [
      `PATH=${st.registryPath}`,
      `EXPLICIT=${st.registryExplicit ? '1' : '0'}`,
      `SOURCE=${st.registrySource}`,
      `HAS_REG_ARG=${st.registryArgs.length === 2 ? '1' : '0'}`,
      `HAS_BOOT_ARG=${st.bootstrapArgs.length === 2 ? '1' : '0'}`,
    ];
    process.stdout.write(lines.join('\n') + '\n');
    process.exit(0);
  }
  if (args[0] === '--resolve-loopx') {
    const asJson = args.includes('--json');
    const explicitIdx = args.indexOf('--explicit');
    const explicitBin = explicitIdx !== -1 && args[explicitIdx + 1] ? args[explicitIdx + 1] : '';
    const avail = resolveLoopxAvailability(process.env, explicitBin);
    if (asJson) {
      process.stdout.write(JSON.stringify(avail) + '\n');
      process.exit(avail.available ? 0 : 1);
    }
    if (avail.available) {
      process.stdout.write(avail.bin);
      process.exit(0);
    }
    process.stderr.write(`${avail.error || 'No executable loopx found (fail-closed).'}\n`);
    process.exit(1);
  }
  if (args[0] === '--is-linked-worktree') {
    const dir = args[1] || process.cwd();
    process.exit(isLinkedWorktree(dir) ? 0 : 1);
  }
  if (args[0] === '--main-checkout-root') {
    const dir = args[1] || process.cwd();
    const out = mainCheckoutRoot(dir);
    if (!out) process.exit(1);
    process.stdout.write(out);
    process.exit(0);
  }
  if (args[0] === '--canonical-project-root') {
    const dir = args[1] || process.cwd();
    const out = resolveCanonicalProjectRoot(dir);
    if (!out) process.exit(1);
    process.stdout.write(out);
    process.exit(0);
  }
  if (args[0] === '--loopx-default-registry') {
    const res = resolveLoopxDefaultRegistry({ env: process.env, cwd: args[1] || process.cwd() });
    if (res.ok && res.path) {
      process.stdout.write(res.path);
      process.exit(0);
    }
    if (res.diagnostic) process.stderr.write(`${res.diagnostic}\n`);
    process.exit(1);
  }
  if (args[0] === '--discover-base-ref') {
    try {
      process.stdout.write(discoverBaseRef(args[1] || process.cwd()));
      process.exit(0);
    } catch (err) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
  }
  if (args[0] === '--gc') {
    let repoRoot = '';
    let tmpDir = '';
    let days = 14;
    let force = false;
    let asJson = false;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--repo-root' && args[i + 1]) repoRoot = args[++i];
      else if (args[i] === '--tmp-dir' && args[i + 1]) tmpDir = args[++i];
      else if (args[i] === '--days' && args[i + 1]) days = Number(args[++i]);
      else if (args[i] === '--force') force = true;
      else if (args[i] === '--json') asJson = true;
    }
    if (!Number.isFinite(days) || days < 0) {
      process.stderr.write('[FAIL-CLOSED] --days 必须是非负数字。\n');
      process.exit(2);
    }
    const res = gcWorkspaceArtifacts({ repoRoot: repoRoot || undefined, tmpDir: tmpDir || undefined, days, force });
    if (asJson) {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    } else {
      process.stdout.write(
        `[✓] GC 完成 (days=${res.days}, force=${res.force}): 清理 ${res.removedCount} 项 ` +
        `(cache=${res.cache.removed.length}, tmp=${res.tmp.removed.length})，` +
        `保护活跃项 ${res.skippedActiveCount}，跳过符号链接 ${res.skippedSymlinkCount}。\n`,
      );
    }
    process.exit(0);
  }
  if (args[0] === '--gitignore-template') {
    try {
      process.stdout.write(readGitignoreTemplate());
      process.exit(0);
    } catch (err) {
      process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }
  if (args[0] === '--init-gitignore' && args[1]) {
    try {
      const template = readGitignoreTemplate();
      const res = applyGitignoreBlock(path.resolve(args[1]), template);
      process.stdout.write(`${res.status}\n`);
      process.exit(0);
    } catch (err) {
      process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }
}

module.exports = {
  WORKFLOW_ROOT,
  safeRealpath,
  resolveGitRoot,
  resolveRepoRoot,
  resolveTmpDir,
  resolveReviewCacheDir,
  resolveLegacyReviewDir,
  resolveCodexHome,
  allocateTempArtifactPath,
  createRunDir,
  isExecutableFile,
  findOnPath,
  activeRuntimeCandidates,
  resolveLoopxExecutable,
  resolveLoopxAvailability,
  isLoopxWorkflowSourceTree,
  classifyGhCli,
  GITIGNORE_BLOCK_START,
  GITIGNORE_BLOCK_END,
  readGitignoreTemplate,
  applyGitignoreBlock,
  gitignoreCoversLoopx,
  isLinkedWorktree,
  mainCheckoutRoot,
  resolveCanonicalProjectRoot,
  resolveLoopxDefaultRegistry,
  resolveRegistryState,
  discoverBaseRef,
  sanitizeEvidenceText,
  ACTIVE_PROTECTION_WINDOW_MS,
  gcDirectory,
  gcWorkspaceArtifacts,
};
