// @ts-check
'use strict';

/**
 * Process-local runtime shared by every L0 workflow (`lib/workflows/runtime.js`).
 * Owns path anchoring, registry resolution, LoopX/Git adapters and output helpers.
 * No command implementation may terminate the process directly; failures are returned/raised
 * as FlowFailure and translated once by `pipeline.js`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const paths = require('../paths');
const { createLoopxAdapter } = require('../adapters/loopx');
const { createGhClient } = require('../adapters/gh');
const { parseBranchIdentity } = require('../feature-identity');

const COLOR = {
  red: '\x1b[0;31m',
  green: '\x1b[0;32m',
  yellow: '\x1b[0;33m',
  blue: '\x1b[0;34m',
  bold: '\x1b[1m',
  nc: '\x1b[0m',
};

class FlowFailure extends Error {
  /** @param {string} message @param {number} [exitCode] */
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'FlowFailure';
    this.exitCode = exitCode;
  }
}

/** @param {string} value */
function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** @param {string} p */
function realpath(p) {
  try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); }
}

/** @param {string} cwd */
function resolveRepoRoot(cwd) {
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 15000 });
  if (r.status === 0 && String(r.stdout || '').trim()) return realpath(String(r.stdout).trim());
  return '';
}

/** @param {string} root */
function isLinkedWorktree(root) {
  const gitDir = spawnSync('git', ['-C', root, 'rev-parse', '--git-dir'], { encoding: 'utf8' });
  const commonDir = spawnSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' });
  if (gitDir.status !== 0 || commonDir.status !== 0) return false;
  const gd = realpath(path.resolve(root, String(gitDir.stdout || '').trim()));
  const cd = realpath(path.resolve(root, String(commonDir.stdout || '').trim()));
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
      const resolved = realpath(current);
      if (isLinkedWorktree(resolved)) return '';
      return resolved;
    }
  }
  return '';
}

/** @param {string} root */
function canonicalProjectRoot(root) {
  if (isLinkedWorktree(root)) return mainCheckoutRoot(root);
  return root;
}

/** @param {NodeJS.ProcessEnv} env */
function isolatedGateEnv(env = process.env) {
  const out = { ...env };
  for (const key of Object.keys(out)) {
    if (key === 'LOOPX_TMP_DIR' || key === 'LOOPX_REGISTRY' || key.startsWith('REVIEW_')) delete out[key];
  }
  if (process.platform === 'darwin') {
    if (out.LC_ALL === 'C.UTF-8') out.LC_ALL = 'en_US.UTF-8';
    if (out.LANG === 'C.UTF-8') out.LANG = 'en_US.UTF-8';
    if (out.LC_CTYPE === 'C.UTF-8') out.LC_CTYPE = 'en_US.UTF-8';
  }
  return out;
}

class FlowContext {
  /**
   * @param {{
   *   cwd?: string, env?: NodeJS.ProcessEnv, stdout?: (s: string) => void,
   *   stderr?: (s: string) => void, stdin?: string, isTTY?: boolean,
   *   registryOverride?: string, gh?: any, loopxBin?: string,
   * }} [opts]
   */
  constructor(opts = {}) {
    this.cwd = path.resolve(opts.cwd || process.cwd());
    this.env = opts.env || process.env;
    this.stdout = opts.stdout || ((s) => process.stdout.write(s));
    this.stderr = opts.stderr || ((s) => process.stderr.write(s));
    this.stdin = opts.stdin;
    this.isTTY = opts.isTTY !== undefined ? opts.isTTY : Boolean(process.stdin.isTTY);
    this.workflowRoot = paths.WORKFLOW_ROOT;
    this.repoRoot = resolveRepoRoot(this.cwd);
    this.isGitRepo = Boolean(this.repoRoot);
    this.projectRoot = this.repoRoot || this.workflowRoot;
    this.canonicalProjectRoot = this.isGitRepo ? canonicalProjectRoot(this.projectRoot) : '';
    this.goalProjectRootUnresolved = false;
    if (this.isGitRepo && !this.canonicalProjectRoot && isLinkedWorktree(this.projectRoot)) this.goalProjectRootUnresolved = true;
    this.goalProjectRoot = this.canonicalProjectRoot || this.projectRoot;
    this.tmpDir = (opts.env || process.env).LOOPX_TMP_DIR
      ? path.resolve((opts.env || process.env).LOOPX_TMP_DIR)
      : path.join(this.projectRoot, '.loopx', 'tmp');
    /** @type {string[]} */
    this.registryArgs = [];
    /** @type {string[]} */
    this.bootstrapArgs = [];
    this.registryExplicit = false;
    const override = opts.registryOverride || (opts.env || process.env).LOOPX_REGISTRY || '';
    if (override) {
      this.registryPath = path.resolve(override);
      this.registryExplicit = true;
    } else {
      this.registryPath = path.join(this.canonicalProjectRoot || this.projectRoot, '.loopx', 'registry.json');
    }
    if (fs.existsSync(this.registryPath)) {
      this.registryArgs = ['--registry', this.registryPath];
    } else if (this.canonicalProjectRoot && this.canonicalProjectRoot !== this.projectRoot) {
      this.bootstrapArgs = ['--registry', this.registryPath];
    }
    this.loopx = createLoopxAdapter({
      cwd: this.projectRoot,
      env: this.env,
      bin: opts.loopxBin,
      registryArgs: this.registryArgs,
      bootstrapArgs: this.bootstrapArgs,
    });
    // Preserve `command -v loopx` semantics: PATH (or an explicit LOOPX_BIN)
    // decides availability; runtime prefixes are only a last-resort executable
    // locator, never a silent availability upgrade.
    const pathLoopx = paths.findOnPath('loopx', this.env.PATH);
    if (opts.loopxBin || this.env.LOOPX_BIN) {
      this.loopx.available = Boolean(this.loopx.available);
    } else if (pathLoopx) {
      this.loopx.bin = pathLoopx;
      this.loopx.available = true;
    } else {
      this.loopx.available = false;
    }
    this.gh = opts.gh || createGhClient({ cwd: this.projectRoot, env: this.env });
  }

  /** @param {string} text */
  out(text) { this.stdout(String(text)); }
  /** @param {string} text */
  err(text) { this.stderr(String(text)); }
  /** @param {string} text */
  errt(text) { this.stderr(String(text).endsWith('\n') ? String(text) : `${text}\n`); }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv }} [opts] */
  git(args, opts = {}) {
    const res = spawnSync('git', args, {
      cwd: opts.cwd || this.projectRoot,
      env: opts.env || this.env,
      input: opts.input,
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { status: res.status ?? 1, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error };
  }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  loopxRun(args, opts = {}) {
    return this.loopx.run(args, opts);
  }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  loopxBootstrap(args, opts = {}) {
    if (this.registryExplicit && !fs.existsSync(this.registryPath)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 显式指定的 LoopX registry 不存在，拒绝用 bootstrap 静默创建: ${this.registryPath}`);
    }
    return this.loopx.runBootstrap(args, opts);
  }

  /** @param {string} consumer @param {string[]} args @param {any} [opts] */
  readLoopxJson(consumer, args, opts = {}) {
    return this.loopx.readJson(consumer, args, opts);
  }

  /** @param {string} feature */
  featurePath(feature) {
    return path.join(this.projectRoot, 'specs', 'features', feature);
  }

  /** @param {string} feature */
  archivedFeaturePath(feature) {
    return path.join(this.projectRoot, 'specs', 'archive', feature);
  }

  /** @param {string} [branch] */
  branch(branch) {
    return branch !== undefined ? String(branch) : String(this.git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout || '').trim();
  }

  /** @param {string} [branch] */
  featureFromBranch(branch) {
    const info = parseBranchIdentity(branch !== undefined ? branch : this.branch());
    return info.kind === 'feature' ? info.feature : '';
  }

  /** @param {string} [branch] */
  sliceFromBranch(branch) {
    const info = parseBranchIdentity(branch !== undefined ? branch : this.branch());
    return info.kind === 'feature' && info.slice_id ? info.slice_id : '';
  }

  /** @param {string} [explicit] */
  resolveGoalId(explicit = '') {
    if (explicit) return { ok: true, goalId: explicit };
    const feature = this.featureFromBranch();
    if (feature) return { ok: true, goalId: `${feature}-goal` };
    return { ok: false, goalId: '' };
  }

  /** @param {string} goalId */
  async requireCapabilities(goalId) {
    const res = await this.loopx.requireCapabilities(goalId);
    return res;
  }

  requireGoalProjectRoot() {
    if (this.goalProjectRootUnresolved) {
      throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析 linked worktree 的 canonical 主 checkout；拒绝把 Goal 写回 worktree。\n🛠️ 修复: 检查主 checkout 是否被删除/改名，或先修复 git worktree 拓扑。');
    }
  }

  requireRegistry() {
    if (!this.isGitRepo) {
      throw new FlowFailure('[-] [FAIL-CLOSED] 当前目录不是 Git 仓库（无法锚定 REPO_ROOT）');
    }
    if (fs.existsSync(this.registryPath)) {
      this.registryArgs = ['--registry', this.registryPath];
      this.loopx.registryArgs = this.registryArgs.slice();
      return;
    }
    if (this.registryExplicit) {
      throw new FlowFailure(
        `[-] [FAIL-CLOSED] 显式指定的 LoopX registry 不存在: ${this.registryPath}\n`
        + '    修复指令: 检查 --registry / LOOPX_REGISTRY 指向的路径是否正确（显式路径错误时不要改用 bootstrap——那会覆盖你写错的路径）',
      );
    }
    if (isLinkedWorktree(this.projectRoot)) {
      const main = mainCheckoutRoot(this.projectRoot);
      let msg = `[-] [FAIL-CLOSED] 项目 registry 缺失: ${this.registryPath}\n`;
      if (main) msg += `    可选：(1) 在主 checkout 执行 loopx bootstrap --project "${main}" --goal-id <goal>\n`;
      msg += `          (2) 显式指定 --registry "${this.registryPath}" 或导出 LOOPX_REGISTRY`;
      throw new FlowFailure(msg);
    }
    const resolved = this.resolveRuntimeRegistry();
    if (resolved) {
      this.registryPath = resolved;
      this.registryArgs = ['--registry', resolved];
      this.loopx.registryArgs = this.registryArgs.slice();
      this.errt(`[i] 本地 .loopx/registry.json 缺失，改用 LoopX 运行时 registry: ${resolved}`);
      return;
    }
    throw new FlowFailure(`[-] [FAIL-CLOSED] 本地 LoopX registry 缺失: ${this.registryPath}\n    修复指令: loopx bootstrap --project "${this.projectRoot}"（或通过 --registry / LOOPX_REGISTRY 显式指定）`);
  }

  resolveRuntimeRegistry() {
    const res = this.loopx.run(['--format', 'json', 'status'], { env: this.env });
    const raw = String(res.stdout || '');
    if (!raw) return '';
    let payload = null;
    try { payload = JSON.parse(raw); } catch (_) { return ''; }
    const { assertSchemaVersion, schemaDiagnosticCard } = require('../capability-probe');
    const verdict = assertSchemaVersion('status', payload);
    if (!verdict.ok) {
      this.errt(schemaDiagnosticCard('status', verdict, raw));
      return '';
    }
    const value = payload && payload.registry;
    return typeof value === 'string' && fs.existsSync(value) ? value : '';
  }

  bindRegistry() {
    if (fs.existsSync(this.registryPath)) {
      this.registryArgs = ['--registry', this.registryPath];
      this.loopx.registryArgs = this.registryArgs.slice();
    }
  }

  /** @param {string} file */
  sha256File(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }

  /** @param {string} prefix */
  runDir(prefix = 'flow') {
    fs.mkdirSync(this.tmpDir, { recursive: true });
    return fs.mkdtempSync(path.join(this.tmpDir, `${prefix}-`));
  }

  /** @param {string} text */
  static color(text) { return text; }

  /** @param {string} rel @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, cwd?: string }} [opts] */
  runNodeModule(rel, args = [], opts = {}) {
    const file = path.join(this.workflowRoot, rel);
    const env = opts.env || this.env;
    const nodeBin = paths.findOnPath('node', env.PATH) || process.execPath;
    const res = spawnSync(nodeBin, [file, ...args], {
      cwd: opts.cwd || this.projectRoot,
      env,
      input: opts.input,
      encoding: 'utf8',
      timeout: 30 * 60 * 1000,
      maxBuffer: 128 * 1024 * 1024,
    });
    return { status: res.status ?? 1, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error };
  }
}

/** @param {string} text */
function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

module.exports = {
  COLOR,
  FlowFailure,
  FlowContext,
  isolatedGateEnv,
  realpath,
  resolveRepoRoot,
  isLinkedWorktree,
  mainCheckoutRoot,
  canonicalProjectRoot,
  shellQuote,
  stripAnsi,
};
