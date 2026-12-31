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
const { spawnSync, execFile } = require('node:child_process'), { promisify } = require('node:util'), execFileAsync = promisify(execFile);
const paths = require('../paths');
const { createLoopxAdapter } = require('../adapters/loopx');
const { createGhClient } = require('../adapters/gh');
const { parseBranchIdentity, resolveFeatureIdentity } = require('../feature-identity');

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

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ platform?: string }} [opts]
 * @returns {NodeJS.ProcessEnv}
 */
function isolatedGateEnv(env = process.env, opts = {}) {
  const out = { ...env };
  for (const k of Object.keys(out)) {
    if (k === 'LOOPX_TMP_DIR' || k === 'LOOPX_KEEP_TMP' || k === 'LOOPX_REGISTRY' || k.startsWith('REVIEW_')) delete out[k];
  }
  if ((opts.platform || process.platform) === 'darwin') {
    for (const k of ['LC_ALL', 'LANG', 'LC_CTYPE']) if (out[k] === 'C.UTF-8') out[k] = 'en_US.UTF-8';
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
    const gitInfo = paths.probeGitRepo(this.cwd);
    this.repoRoot = gitInfo.repoRoot;
    this.isGitRepo = gitInfo.isGitRepo;
    this.projectRoot = this.repoRoot || this.workflowRoot;
    this.canonicalProjectRoot = this.isGitRepo
      ? (gitInfo.isLinkedWorktree ? paths.mainCheckoutRoot(this.projectRoot) : this.projectRoot)
      : '';
    this.goalProjectRootUnresolved = Boolean(this.isGitRepo && !this.canonicalProjectRoot && gitInfo.isLinkedWorktree);
    this.goalProjectRoot = this.canonicalProjectRoot || this.projectRoot;
    this.tmpDir = (opts.env || process.env).LOOPX_TMP_DIR
      ? path.resolve((opts.env || process.env).LOOPX_TMP_DIR)
      : path.join(this.projectRoot, '.loopx', 'tmp');
    const override = opts.registryOverride || (opts.env || process.env).LOOPX_REGISTRY || '';
    const regState = paths.resolveRegistryState({
      projectRoot: this.projectRoot,
      canonicalProjectRoot: this.canonicalProjectRoot,
      isGitRepo: this.isGitRepo,
      isLinkedWorktree: gitInfo.isLinkedWorktree,
      explicitRegistry: override,
    });
    this.registryPath = regState.registryPath;
    this.registryExplicit = regState.registryExplicit;
    /** @type {string} */
    this.registrySource = regState.registrySource;
    /** @type {string[]} */
    this.registryArgs = regState.registryArgs;
    /** @type {string[]} */
    this.bootstrapArgs = regState.bootstrapArgs;
    this.loopx = createLoopxAdapter({
      cwd: this.projectRoot,
      env: this.env,
      bin: opts.loopxBin,
      registryArgs: this.registryArgs,
      bootstrapArgs: this.bootstrapArgs,
    });
    // Availability comes solely from the adapter's paths.resolveLoopxAvailability
    // result; no second PATH lookup may override it.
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
    const res = spawnSync('git', args, { cwd: opts.cwd || this.projectRoot, env: opts.env || this.env, input: opts.input, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
    return { status: res.status ?? 1, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error };
  }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv }} [opts] */
  async gitAsync(args, opts = {}) {
    try {
      const p = execFileAsync('git', args, { cwd: opts.cwd || this.projectRoot, env: opts.env || this.env, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
      if (opts.input !== undefined && p.child && p.child.stdin) p.child.stdin.end(opts.input);
      const { stdout, stderr } = await p;
      return { status: 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: undefined };
    } catch (err) {
      return { status: typeof err.code === 'number' ? err.code : 1, stdout: String(err.stdout || ''), stderr: String(err.stderr || ''), error: err };
    }
  }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  loopxRun(args, opts = {}) { return this.loopx.run(args, opts); }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  loopxRunAsync(args, opts = {}) { return this.loopx.runAsync(args, opts); }

  /** @param {string[]} args @param {{ input?: string, cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  loopxBootstrap(args, opts = {}) {
    if (this.registryExplicit && (!this.registryPath || !fs.existsSync(this.registryPath))) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 显式指定的 LoopX registry 不存在，拒绝用 bootstrap 静默创建: ${this.registryPath}`);
    }
    return this.loopx.runBootstrap(args, opts);
  }

  /** @param {string} consumer @param {string[]} args @param {any} [opts] */
  readLoopxJson(consumer, args, opts = {}) { return this.loopx.readJson(consumer, args, opts); }

  /** @param {string} consumer @param {string[]} args @param {any} [opts] */
  readLoopxJsonAsync(consumer, args, opts = {}) { return this.loopx.readJsonAsync(consumer, args, opts); }

  /** @param {string} feature */
  featurePath(feature) { return path.join(this.projectRoot, 'specs', 'features', feature); }

  /** @param {string} feature */
  archivedFeaturePath(feature) { return path.join(this.projectRoot, 'specs', 'archive', feature); }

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
    const branch = this.branch(), feature = this.featureFromBranch(branch);
    const f = feature ? path.join(this.featurePath(feature), '04-contract.md') : '', a = feature ? path.join(this.archivedFeaturePath(feature), '04-contract.md') : '';
    const contractText = f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : (a && fs.existsSync(a) ? fs.readFileSync(a, 'utf8') : '');
    const r = resolveFeatureIdentity({ cliFeature: feature, cliGoalId: explicit, branch, contractText, registryPath: this.registryPath, projectRoot: this.goalProjectRoot || this.projectRoot || '', mode: 'write' });
    return { ok: r.ok, goalId: r.goal_id || '', code: r.code || '', message: r.message || '', goal: r.goal || null, source: r.source || '', legacy_derived: Boolean(r.legacy_derived), feature: r.feature || feature };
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
    if (this.registryPath && fs.existsSync(this.registryPath)) {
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
    if (paths.isLinkedWorktree(this.projectRoot)) {
      const main = paths.mainCheckoutRoot(this.projectRoot);
      let msg = `[-] [FAIL-CLOSED] 项目 registry 缺失: ${this.registryPath || '<unset>'}\n`;
      if (main) msg += `    可选：(1) 在主 checkout 执行 loopx bootstrap --project "${main}" --goal-id <goal>\n`;
      msg += `          (2) 显式指定 --registry "${this.registryPath || '<path>'}" 或导出 LOOPX_REGISTRY`;
      throw new FlowFailure(msg);
    }
    const resolved = this.resolveRuntimeRegistry();
    if (resolved) {
      this.registryPath = resolved;
      this.registrySource = 'loopx_runtime';
      this.registryArgs = ['--registry', resolved];
      this.loopx.registryArgs = this.registryArgs.slice();
      this.errt(`[i] 本地 .loopx/registry.json 缺失，改用 LoopX 运行时 registry: ${resolved}`);
      return;
    }
    throw new FlowFailure(`[-] [FAIL-CLOSED] 本地 LoopX registry 缺失（未默认绑定 <repo>/.loopx/registry.json）\n    修复指令: loopx bootstrap --project "${this.projectRoot}"（或通过 --registry / LOOPX_REGISTRY 显式指定）`);
  }

  resolveRuntimeRegistry() {
    const res = paths.resolveLoopxDefaultRegistry({
      env: this.env,
      cwd: this.projectRoot,
      runLoopx: (args, opts) => this.loopx.run(args, opts),
    });
    if (!res.ok) {
      if (res.diagnostic) this.errt(res.diagnostic);
      return '';
    }
    return res.path;
  }

  bindRegistry() {
    if (this.registryPath && fs.existsSync(this.registryPath)) {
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
  runShellModule(rel, args = [], opts = {}) {
    const file = path.isAbsolute(rel) ? rel : path.join(this.workflowRoot, rel);
    const env = opts.env || this.env;
    const bashBin = paths.findOnPath('bash', env.PATH) || '/bin/bash';
    const res = spawnSync(bashBin, [file, ...args], {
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

module.exports = {
  COLOR,
  FlowFailure,
  FlowContext,
  isolatedGateEnv,
  shellQuote,
};
