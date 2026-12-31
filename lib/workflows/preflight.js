// @ts-check
'use strict';

/**
 * In-process preflight sentinel (`lib/workflows/preflight.js`).
 * Consolidates `scripts/preflight-check.sh` and `scripts/loopx-skill-readiness.js`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const paths = require('../paths');
const { evaluateDoctorPayload, formatFailure } = require('../domain/skill-readiness');
const { createLoopxAdapter } = require('../adapters/loopx');
const { createGhClient } = require('../adapters/gh');
const { COLOR } = require('./runtime');

const CORE_SKILLS = [
  'workflow-conductor',
  'spec-capsule',
  'tdd-anti-entropy',
  'systematic-debugging',
  'verification-harness',
  'code-review',
  'open-code-review',
];

const REQUIRED_GATES = ['typecheck', 'lint', 'build', 'test'];
const REQUIRED_DIRS = ['specs/features', 'specs/archive'];

/** @param {string} p */
function isDirFollowingSymlinks(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

/** @param {string} p */
function isFileFollowingSymlinks(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

/** @param {string} [versionStr] */
function isNodeVersionSupported(versionStr = process.versions.node) {
  const [major, minor, patch] = String(versionStr || '').replace(/^v/, '').split('.').map(Number);
  return major > 22 || (major === 22 && (minor > 22 || (minor === 22 && patch >= 3)));
}

/**
 * REQ-SKILL-READY-1: fail-closed check of `loopx doctor --format json` when loopx is available.
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, loopx?: any, out: (s: string) => void, err: (s: string) => void }} opts
 */
function checkLoopxSkillReadiness(opts) {
  const adapter = opts.loopx || createLoopxAdapter({ cwd: opts.cwd, env: opts.env });
  if (!adapter.available) {
    const detail = (adapter.availability && adapter.availability.error) || 'loopx CLI unavailable';
    opts.out(`      - LoopX skills/routes/新鲜度: ${COLOR.red}FAIL${COLOR.nc} (loopx 不可用, fail-closed)\n`);
    opts.out(`        ${COLOR.red}[FAIL-CLOSED] ${detail}${COLOR.nc}\n`);
    opts.out('        修复指令: 检查 LOOPX_BIN 或 PATH / active runtime 中的 loopx 可执行文件\n');
    return false;
  }
  const r = adapter.run(['doctor', '--format', 'json'], { cwd: opts.cwd, env: opts.env });
  if (r.status !== 0) {
    opts.out(`      - LoopX skills/routes/新鲜度: ${COLOR.red}FAIL${COLOR.nc} (loopx doctor 退出码 ${r.status ?? 1})\n`);
    opts.out(`        ${COLOR.red}[FAIL-CLOSED] loopx doctor 验证未通过，不得把环境标记为就绪。${COLOR.nc}\n`);
    if (r.stderr && r.stderr.trim()) {
      for (const line of r.stderr.replace(/\n$/, '').split('\n')) {
        opts.out(`        ${line}\n`);
      }
    }
    opts.out('        修复指令: loopx doctor --format json\n');
    opts.out('        若提示 skills 缺失或过期，再执行: loopx workflow-skills --install && loopx slash-commands --install && loopx doctor --format json\n');
    return false;
  }
  let payload = null;
  try { payload = r.stdout && r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (_) {}
  const result = evaluateDoctorPayload(payload);
  if (!result.ok) {
    opts.err(formatFailure(result));
    opts.out(`      - LoopX skills/routes/新鲜度: ${COLOR.red}FAIL${COLOR.nc}\n`);
    return false;
  }
  opts.out('LoopX required skills、routes 与安装新鲜度通过。\n');
  opts.out(`      - LoopX skills/routes/新鲜度: ${COLOR.green}PASS${COLOR.nc}\n`);
  return true;
}

/**
 * Run the 6-step preflight sentinel in-process.
 * @param {{
 *   projectRoot?: string,
 *   workflowRoot?: string,
 *   env?: NodeJS.ProcessEnv,
 *   autoFix?: boolean,
 *   strict?: boolean,
 *   gh?: any,
 *   loopx?: any,
 *   _gitProbe?: { gitCheck: { status: number|null, stdout?: string }, remotes: { status: number|null, stdout?: string } },
 * }} [opts]
 */
function runPreflight(opts = {}) {
  const env = opts.env || process.env;
  const workflowRoot = path.resolve(opts.workflowRoot || paths.WORKFLOW_ROOT);
  const rawRoot = opts.projectRoot ? path.resolve(opts.projectRoot) : (paths.resolveGitRoot(process.cwd()) || process.cwd());
  const targetRoot = paths.safeRealpath(rawRoot);
  const isWorkflowSource = paths.isLoopxWorkflowSourceTree(targetRoot);
  const strict = Boolean(opts.strict || isWorkflowSource || env.LOOPX_PREFLIGHT_STRICT === '1');
  const autoFix = Boolean(opts.autoFix);

  let stdout = '';
  let stderr = '';
  const out = (/** @type {string} */ s) => { stdout += s; };
  const err = (/** @type {string} */ s) => { stderr += s; };

  let errors = 0;
  let warnings = 0;

  out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  out(`${COLOR.blue}        LoopX AI-Native 研发流水线前置环境自检 (Pre-flight Sentinel)   ${COLOR.nc}\n`);
  out(strict
    ? `${COLOR.blue}        模式: 严格（外部仓/源码仓四门禁缺失为阻断级错误）           ${COLOR.nc}\n`
    : `${COLOR.blue}        模式: 外部仓轻量（缺四门禁/空目录降级 WARN，不阻断接入）    ${COLOR.nc}\n`);
  out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);

  // 1. Git repo status
  out('[1/6] 检查 Git 版本控制状态... ');
  const gitCheck = opts._gitProbe
    ? opts._gitProbe.gitCheck
    : spawnSync('git', ['-C', targetRoot, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', env });
  if (gitCheck.status === 0) {
    out(`${COLOR.green}PASS${COLOR.nc} (已在 Git 仓库内)\n`);
    const remotes = opts._gitProbe
      ? opts._gitProbe.remotes
      : spawnSync('git', ['-C', targetRoot, 'remote', '-v'], { encoding: 'utf8', env });
    if (!/origin/.test(remotes.stdout || '')) {
      out(`      ${COLOR.yellow}[!] 警告: 未配置名为 'origin' 的 Git Remote${COLOR.nc}\n`);
      warnings += 1;
    }
  } else {
    out(`${COLOR.red}FAIL${COLOR.nc} (当前目录未初始化为 Git 仓库)\n`);
    errors += 1;
    if (autoFix) {
      out(`      ${COLOR.blue}[Auto-Fix] 正在执行 git init...${COLOR.nc}\n`);
      const initRes = spawnSync('git', ['-C', targetRoot, 'init'], { encoding: 'utf8', env });
      if (initRes.status === 0) {
        out(`      ${COLOR.green}[✓] git init 完成${COLOR.nc}\n`);
        errors -= 1;
      }
    }
  }

  // 2. Core CLI toolchain
  out('[2/6] 检查核心 CLI 工具链...\n');
  for (const tool of ['git', 'node', 'npm']) {
    const found = paths.findOnPath(tool, env.PATH);
    if (found) {
      if (tool === 'node') {
        const ver = process.versions.node;
        if (isNodeVersionSupported(ver)) {
          out(`      - 必需工具 node: ${COLOR.green}INSTALLED${COLOR.nc} (${found}, v${ver} >= 22.22.3)\n`);
        } else {
          out(`      - 必需工具 node: ${COLOR.red}VERSION MISMATCH${COLOR.nc} (v${ver} < 22.22.3, LoopX 2.x 要求 Node >= 22.22.3)\n`);
          errors += 1;
        }
      } else {
        out(`      - 必需工具 ${tool}: ${COLOR.green}INSTALLED${COLOR.nc} (${found})\n`);
      }
    } else {
      out(`      - 必需工具 ${tool}: ${COLOR.red}NOT FOUND${COLOR.nc}\n`);
      errors += 1;
    }
  }

  const loopxAvail = paths.resolveLoopxAvailability(env);
  if (loopxAvail.available) {
    out(`      - 推荐工具 loopx: ${COLOR.green}INSTALLED${COLOR.nc} (${loopxAvail.bin})\n`);
    if (!checkLoopxSkillReadiness({ cwd: targetRoot, env, loopx: opts.loopx, out, err })) {
      errors += 1;
    }
  } else {
    out(`      - 推荐工具 loopx: ${COLOR.yellow}NOT FOUND (部分控制面特性受限)${COLOR.nc}\n`);
    if (loopxAvail.source === 'EXPLICIT') {
      out(`      ${COLOR.red}[FAIL-CLOSED] ${loopxAvail.error}${COLOR.nc}\n`);
      errors += 1;
    } else {
      warnings += 1;
    }
  }

  // 3. GitHub CLI status (missing or unauthenticated -> WARN)
  out('[3/6] 检查 GitHub CLI 状态... ');
  const ghAvail = paths.classifyGhCli(env, { authStatus: null });
  if (!ghAvail.available) {
    out(`${COLOR.yellow}WARN${COLOR.nc} (未安装 gh；本地 init/doctor/feature/pre-review L0 仍可用，pr/review/merge/issue/release-approve 需要安装 gh)\n`);
    warnings += 1;
  } else {
    const gh = opts.gh || createGhClient({ cwd: targetRoot, env });
    if (gh.tryExec(['auth', 'status']).ok) {
      out(`${COLOR.green}PASS${COLOR.nc} (已登录 GitHub)\n`);
    } else {
      out(`${COLOR.yellow}WARN${COLOR.nc} (gh CLI 已安装但未认证；请运行 gh auth login)\n`);
      warnings += 1;
    }
  }

  // 4. package.json & 4 hard gates
  out('[4/6] 检查本地四大硬门禁 (Typecheck, Lint, Build, Test)... ');
  const pkgPath = path.join(targetRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkgText = fs.readFileSync(pkgPath, 'utf8');
    const missingGates = REQUIRED_GATES.filter((g) => !pkgText.includes(`"${g}":`));
    if (missingGates.length === 0) {
      out(`${COLOR.green}PASS${COLOR.nc} (四大硬门禁配置完整)\n`);
    } else if (strict) {
      out(`${COLOR.red}FAIL${COLOR.nc} (缺失门禁 scripts: ${missingGates.join(' ')})\n`);
      errors += 1;
    } else {
      out(`${COLOR.yellow}WARN${COLOR.nc} (缺失门禁 scripts: ${missingGates.join(' ')}；缺少四门禁，loopx-flow check 的本地门禁收据不可用，但不阻断 init/pre-review L0)\n`);
      warnings += 1;
    }
  } else if (strict) {
    out(`${COLOR.red}FAIL${COLOR.nc} (缺失 package.json)\n`);
    errors += 1;
  } else {
    out(`${COLOR.yellow}WARN${COLOR.nc} (缺失 package.json；缺少四门禁，loopx-flow check 的本地门禁收据不可用，但不阻断 init/pre-review L0)\n`);
    warnings += 1;
  }

  // 5. Required workflow directories
  out('[5/6] 检查必要的工作流目录骨架...\n');
  /** @type {string[]} */
  const missingDirs = [];
  for (const dir of REQUIRED_DIRS) {
    const full = path.join(targetRoot, dir);
    if (isDirFollowingSymlinks(full)) {
      out(`      - 目录 ${dir}: ${COLOR.green}EXISTS${COLOR.nc}\n`);
    } else if (fs.existsSync(full)) {
      out(`      - 目录 ${dir}: ${COLOR.red}FAIL${COLOR.nc} (存在同名非目录文件，阻断初始化)\n`);
      errors += 1;
    } else {
      out(`      - 目录 ${dir}: ${COLOR.yellow}MISSING${COLOR.nc}\n`);
      missingDirs.push(dir);
    }
  }
  if (missingDirs.length > 0) {
    if (autoFix) {
      out(`      ${COLOR.blue}[Auto-Fix] 正在创建必要目录...${COLOR.nc}\n`);
      for (const dir of missingDirs) {
        fs.mkdirSync(path.join(targetRoot, dir), { recursive: true });
        out(`        ${COLOR.green}[✓] 已创建: ${dir}${COLOR.nc}\n`);
      }
    } else {
      out(`      ${COLOR.yellow}[!] 存在 ${missingDirs.length} 个缺失的必要目录（可用 loopx-flow init 仅补必要目录）${COLOR.nc}\n`);
      warnings += 1;
    }
  }

  // 6. Core skills presence
  out('[6/6] 检查核心技能文件完整性... ');
  let missingSkills = 0;
  for (const s of CORE_SKILLS) {
    const localSkill = path.join(targetRoot, 'skills', s, 'SKILL.md');
    const wfSkill = path.join(workflowRoot, 'skills', s, 'SKILL.md');
    if (!isFileFollowingSymlinks(localSkill) && !isFileFollowingSymlinks(wfSkill)) {
      missingSkills += 1;
    }
  }
  if (missingSkills === 0) {
    out(`${COLOR.green}PASS${COLOR.nc} (核心技能全部在位，PR Review / Issue Fix 已下沉 LoopX 原生生态)\n`);
  } else {
    out(`${COLOR.red}FAIL${COLOR.nc} (缺失 ${missingSkills} 项核心技能)\n`);
    errors += 1;
  }

  out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  if (errors > 0) {
    out(`${COLOR.red}[✗] 前置环境体检失败: 发现 ${errors} 项阻断级错误, ${warnings} 项警告。${COLOR.nc}\n`);
    out('    请按上方修复提示处理后重试；全局命令: loopx-flow init / loopx-flow doctor\n');
    return { ok: false, status: 1, errors, warnings, stdout, stderr, isWorkflowSource, strict };
  }
  if (warnings > 0) {
    out(`${COLOR.yellow}[!] 前置环境体检通过（带警告）: 0 阻断错误, ${warnings} 项警告。可正常运行流水线。${COLOR.nc}\n`);
  } else {
    out(`${COLOR.green}[✓] 前置环境体检 100% 完美通过！流水线已具备无缝执行条件。${COLOR.nc}\n`);
  }
  return { ok: true, status: 0, errors, warnings, stdout, stderr, isWorkflowSource, strict };
}

/**
 * Async preflight sentinel for concurrent doctor probes.
 * Runs git, loopx doctor, and gh auth probes asynchronously without blocking the event loop.
 * @param {{
 *   projectRoot?: string, workflowRoot?: string, env?: NodeJS.ProcessEnv,
 *   autoFix?: boolean, strict?: boolean, gh?: any, loopx?: any, timeoutMs?: number,
 *   execAsync?: (bin: string, args: string[], cwd?: string, timeoutMs?: number, env?: NodeJS.ProcessEnv) =>
 *     Promise<{ status: number, stdout: string, stderr: string }>
 * }} [opts]
 */
async function runPreflightAsync(opts = {}) {
  const execAsync = opts.execAsync;
  if (typeof execAsync !== 'function' || opts.autoFix || opts.gh || opts.loopx) {
    return runPreflight(opts);
  }
  const env = opts.env || process.env;
  const timeoutMs = opts.timeoutMs || 15000;
  const workflowRoot = path.resolve(opts.workflowRoot || paths.WORKFLOW_ROOT);
  const rawRoot = opts.projectRoot
    ? path.resolve(opts.projectRoot)
    : (paths.resolveGitRoot(process.cwd()) || process.cwd());
  const targetRoot = paths.safeRealpath(rawRoot);
  const loopxAvail = paths.resolveLoopxAvailability(env);
  const ghAvail = paths.classifyGhCli(env, { authStatus: null });

  const [gitCheck, remotes, loopxDoc, ghAuth] = await Promise.all([
    execAsync('git', ['-C', targetRoot, 'rev-parse', '--is-inside-work-tree'], targetRoot, timeoutMs, env),
    execAsync('git', ['-C', targetRoot, 'remote', '-v'], targetRoot, timeoutMs, env),
    loopxAvail.available
      ? execAsync(loopxAvail.bin, ['doctor', '--format', 'json'], targetRoot, timeoutMs, env)
      : Promise.resolve(null),
    ghAvail.available
      ? execAsync('gh', ['auth', 'status'], targetRoot, timeoutMs, env)
      : Promise.resolve(null),
  ]);

  const stubLoopx = loopxAvail.available
    ? { available: true, availability: loopxAvail, run: () => loopxDoc || { status: 1, stdout: '', stderr: '' } }
    : undefined;
  const stubGh = ghAvail.available
    ? { tryExec: () => ({ ok: Boolean(ghAuth && ghAuth.status === 0), status: ghAuth ? ghAuth.status : 1 }) }
    : undefined;

  return runPreflight({
    ...opts,
    projectRoot: targetRoot,
    workflowRoot,
    env,
    loopx: stubLoopx,
    gh: stubGh,
    _gitProbe: { gitCheck, remotes },
  });
}

module.exports = {
  CORE_SKILLS,
  isNodeVersionSupported,
  checkLoopxSkillReadiness,
  runPreflight,
  runPreflightAsync,
};
