// @ts-check
'use strict';

/**
 * In-process safe init scaffold (`lib/workflows/init-scaffold.js`).
 * Consolidates `scripts/workflow-init.sh` with zero Bash spawns and zero auto git add/commit.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const paths = require('../paths'), { snapshotPathState, restorePathState } = require('../infra/path-containment');
const { runPreflight } = require('./preflight');
const { FlowFailure } = require('./runtime');

/** @param {string} targetDir @param {NodeJS.ProcessEnv} [env] */
function resolvePreCommitHookPath(targetDir, env = process.env) {
  const r = spawnSync('git', ['-C', targetDir, 'rev-parse', '--git-path', 'hooks/pre-commit'], {
    encoding: 'utf8',
    env,
    timeout: 15000,
  });
  const raw = r.status === 0 && r.stdout ? r.stdout.trim() : '';
  if (!raw) return '';
  return path.isAbsolute(raw) ? raw : path.resolve(targetDir, raw);
}

/**
 * Roll back global skill symlinks written during init.
 * @param {Array<{ linkPath: string, existed: boolean, prevTarget: string | null }>} records
 * @param {string} [createdDir]
 */
function rollbackGlobalSkillLinks(records, createdDir = '') {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    try {
      const st = fs.lstatSync(rec.linkPath);
      if (st.isSymbolicLink()) fs.unlinkSync(rec.linkPath);
    } catch (_) {}
    if (rec.existed && rec.prevTarget !== null) {
      try { fs.symlinkSync(rec.prevTarget, rec.linkPath); } catch (_) {}
    }
  }
  if (createdDir) {
    try { fs.rmdirSync(createdDir); } catch (_) {}
  }
}

/**
 * Execute safe repository initialization in-process:
 * 1. Run preflight sentinel with --fix (creates specs/features & specs/archive, git init if needed)
 * 2. Idempotently apply managed .gitignore block (unless --no-gitignore)
 * 3. Atomically install pre-commit hook (respects linked worktrees & core.hooksPath)
 * 4. Optionally link workflow skills into global CODEX_HOME/skills (--link-global-skills)
 *
 * Caller (`cmdInit` in `core.js`) owns pre-init snapshotting and rollback on any failure.
 *
 * @param {any} ctx
 * @param {{ noGitignore?: boolean, linkGlobalSkills?: boolean, withCi?: boolean }} [opts]
 */
function runInitScaffold(ctx, opts = {}) {
  const noGitignore = Boolean(opts.noGitignore);
  const linkGlobalSkills = Boolean(opts.linkGlobalSkills);
  const withCi = Boolean(opts.withCi);
  const workflowRoot = path.resolve(ctx.workflowRoot || paths.WORKFLOW_ROOT);
  const resolvedGitRoot = paths.resolveGitRoot(ctx.projectRoot);
  const isGitRepo = Boolean(resolvedGitRoot);
  const targetDir = paths.safeRealpath(resolvedGitRoot || ctx.projectRoot);
  const ignoreFile = path.join(targetDir, '.gitignore');
  const ignoreSnap = snapshotPathState(ignoreFile, { allowedRoot: targetDir });
  const createdDirs = ['specs', 'specs/features', 'specs/archive'].filter(
    (d) => !fs.existsSync(path.join(targetDir, d)),
  );
  /** @type {Array<{ linkPath: string, existed: boolean, prevTarget: string | null }>} */
  const linkedSkills = [];
  let createdGlobalSkillsDir = '';

  ctx.out('==> [Workflow Init] 开始初始化 LoopX AI-Native 研发环境...\n');

  try {
    if (!noGitignore && ignoreSnap.escaped) {
      throw new Error(`[FAIL-CLOSED] .gitignore symlink resolves outside repository root (${targetDir}): ${ignoreFile} -> ${ignoreSnap.realTarget}`);
    }
    // 1. In-process preflight with --fix
    const pre = runPreflight({ projectRoot: ctx.projectRoot, workflowRoot, env: ctx.env, autoFix: true, gh: ctx.gh });
    if (pre.stdout) ctx.out(pre.stdout);
    if (pre.stderr) ctx.errt(pre.stderr);
    const retryFlags = `${noGitignore ? ' --no-gitignore' : ''}`
      + `${withCi ? ' --with-ci' : ''}`
      + `${linkGlobalSkills ? ' --link-global-skills' : ''}`;
    if (pre.status !== 0) {
      throw new FlowFailure(
        `[-] [FAIL-CLOSED] init 前置体检失败 (exit=${pre.status})`
        + `\n🛠️ 修复指令: 按上方输出修复后重试 loopx-flow init${retryFlags}。`,
      );
    }

    // 2. Managed .gitignore block via lib/paths.js
    if (noGitignore) {
      ctx.out('==> [Workflow Init] 跳过 .gitignore 管理块（--no-gitignore）：.loopx/ 运行态可能出现在 git status\n');
    } else {
      const res = paths.applyGitignoreBlock(ignoreFile, paths.readGitignoreTemplate(), { projectRoot: targetDir });
      ctx.out(`==> [Workflow Init] .gitignore 管理块已就绪（${res.status}）\n`);
    }

    // 3. Atomic pre-commit hook installation
    const hookSource = path.join(workflowRoot, 'scripts', 'git-hooks', 'pre-commit');
    let installedHook = '';
    if (isGitRepo && fs.existsSync(hookSource)) {
      const hookFile = resolvePreCommitHookPath(targetDir, ctx.env);
      if (hookFile) {
        ctx.out('==> [Workflow Init] 正在安装 Git pre-commit 熔断守卫...\n');
        fs.mkdirSync(path.dirname(hookFile), { recursive: true });
        const tmpHook = `${hookFile}.wf-tmp.${process.pid}`;
        try {
          fs.copyFileSync(hookSource, tmpHook);
          fs.chmodSync(tmpHook, 0o755);
          fs.renameSync(tmpHook, hookFile);
        } catch (err) {
          try { fs.rmSync(tmpHook, { force: true }); } catch (_) {}
          throw err;
        }
        installedHook = hookFile;
        const display = hookFile.startsWith(`${targetDir}${path.sep}`)
          ? hookFile.slice(targetDir.length + 1)
          : hookFile;
        ctx.out(`    - 已安装: ${display}\n`);
      }
    }

    // 4. Optional global skill symlinks (--link-global-skills)
    if (linkGlobalSkills) {
      const globalSkillsDir = path.join(paths.resolveCodexHome(ctx.env), 'skills');
      if (!fs.existsSync(globalSkillsDir)) {
        fs.mkdirSync(globalSkillsDir, { recursive: true });
        createdGlobalSkillsDir = globalSkillsDir;
      }
      ctx.out(`==> [Workflow Init] 正在挂载项目核心技能至 ${globalSkillsDir} ...\n`);
      const skillsRoot = path.join(workflowRoot, 'skills');
      if (fs.existsSync(skillsRoot)) {
        for (const ent of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const skillReal = paths.safeRealpath(path.join(skillsRoot, ent.name));
          const linkPath = path.join(globalSkillsDir, ent.name);
          let existingStat = null;
          try {
            existingStat = fs.lstatSync(linkPath);
          } catch (e) {
            if (!e || e.code !== 'ENOENT') throw e;
          }
          if (existingStat) {
            if (!existingStat.isSymbolicLink()) {
              throw new FlowFailure(
                `[-] [FAIL-CLOSED] 全局技能目标已存在且非软链，拒绝覆盖用户目录/文件: ${linkPath}`
                + '\n🛠️ 修复指令: 备份并移走该路径后重试，或去掉 --link-global-skills。',
              );
            }
            const prevTarget = fs.readlinkSync(linkPath);
            fs.unlinkSync(linkPath);
            fs.symlinkSync(skillReal, linkPath);
            linkedSkills.push({ linkPath, existed: true, prevTarget });
          } else {
            fs.symlinkSync(skillReal, linkPath);
            linkedSkills.push({ linkPath, existed: false, prevTarget: null });
          }
          ctx.out(`    - 已挂载: ${ent.name} -> ${skillReal}\n`);
        }
      }
    } else {
      ctx.out('==> [Workflow Init] 跳过宿主机全局技能软链挂载（防多 worktree 污染；如需显式挂载请传 --link-global-skills）\n');
    }

    ctx.out('==> [✓] LoopX AI-Native 研发流水线初始化就绪！\n');
    ctx.out('    说明: 未自动暂存或提交任何文件；请按以下步骤审核并提交：\n');
    ctx.out('      1. git status\n');
    ctx.out('      2. git checkout -b feature/<name> && git add .gitignore specs/ && git commit -m "chore: init loopx-workflow"\n');
    ctx.out('      3. loopx-flow doctor && loopx-flow status --next <feature>\n');
    return {
      targetDir,
      isGitRepo,
      installedHook,
      rollback: () => rollbackGlobalSkillLinks(linkedSkills, createdGlobalSkillsDir),
    };
  } catch (err) {
    rollbackGlobalSkillLinks(linkedSkills, createdGlobalSkillsDir);
    try {
      restorePathState(ignoreSnap, { allowedRoot: targetDir });
      for (const rel of createdDirs.slice().reverse()) {
        const p = path.join(targetDir, rel);
        try { fs.rmdirSync(p); } catch (_) {}
      }
    } catch (_) {}
    if (err instanceof FlowFailure) throw err;
    const msg = err && err.message ? err.message : String(err);
    const retryFlags = `${noGitignore ? ' --no-gitignore' : ''}`
      + `${withCi ? ' --with-ci' : ''}`
      + `${linkGlobalSkills ? ' --link-global-skills' : ''}`;
    throw new FlowFailure(
      `[-] [FAIL-CLOSED] init 初始化失败: ${msg}`
      + `\n🛠️ 修复指令: 按上方输出修复后重试 loopx-flow init${retryFlags}。`,
    );
  }
}

module.exports = {
  runInitScaffold,
  resolvePreCommitHookPath,
  rollbackGlobalSkillLinks,
};
