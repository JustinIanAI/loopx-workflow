'use strict';

/**
 * Goal 登记读回（ADR-0010 决策 7 / T6）。
 *
 * 重入类命令（`feature` / `issue --init-goal` / `merge` 补偿）必须先读回真实状态，
 * 再决定是否重放 `loopx bootstrap` 这类有副作用的外部写入。判断口径只保留这一份。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { resolveCodexHome } = require('./paths');

/** @param {any} goal @param {string} gid */
function matchGoal(goal, gid) {
  return Boolean(goal) && (goal.id === gid || goal.goal_id === gid);
}

/** @param {string} file */
function readGoals(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && Array.isArray(data.goals) ? data.goals : [];
  } catch (_) {
    return [];
  }
}

/**
 * Goal 是否已登记在任一权威 registry（canonical / project / global）。
 * 用于 `issue` / `merge` 的登记门（与 doctor 同源，global registry 同样是 LoopX 权威来源）。
 * @param {any} ctx
 * @param {string} goalId
 * @param {string} [projectArg]
 * @returns {boolean}
 */
function isGoalRegistered(ctx, goalId, projectArg = '') {
  const gid = String(goalId || '').trim();
  if (!gid) return false;
  const files = [
    ctx.registryPath,
    projectArg ? path.join(projectArg, '.loopx', 'registry.json') : '',
    path.join(os.homedir(), '.loopx', 'registry.global.json'),
    path.join(resolveCodexHome(ctx.env), 'loopx', 'registry.global.json'),
  ].filter(Boolean);
  for (const file of files) {
    if (readGoals(file).some((g) => matchGoal(g, gid))) return true;
  }
  return false;
}

/**
 * 条目 `repo` 是否属于本项目：缺省（历史/夹具条目）视为兼容；
 * 否则按绝对路径或相对该 registry 的路径解析后必须等于 `projectRoot`（含 realpath 归一）。
 * @param {any} repo
 * @param {string} registryFile
 * @param {string} projectRoot
 */
function repoMatchesRoot(repo, registryFile, projectRoot) {
  const raw = typeof repo === 'string' ? repo.trim() : '';
  if (!raw) return true;
  const candidates = path.isAbsolute(raw)
    ? [path.resolve(raw)]
    : [path.resolve(path.dirname(registryFile), raw), path.resolve(projectRoot, raw)];
  const roots = [path.resolve(projectRoot)];
  try { roots.push(fs.realpathSync(projectRoot)); } catch (_) {}
  for (const candidate of candidates) {
    const forms = [candidate];
    try { forms.push(fs.realpathSync(candidate)); } catch (_) {}
    for (const form of forms) if (roots.includes(form)) return true;
  }
  return false;
}

/**
 * 项目作用域内的 Goal 登记判定（`feature` 重入的 bootstrap 决策专用）。
 *
 * 只读本项目 registry（`ctx.registryPath` 与 `<goalProjectRoot>/.loopx/registry.json`），
 * 不把 `~/.loopx/registry.global.json` / `$CODEX_HOME` 的跨仓库命中当作本项目已登记：
 * 另一个 checkout / 仓库里的同名 Goal 不构成本项目跳过 bootstrap 的理由。
 * 条目带 `repo` 时必须解析为 `goalProjectRoot`；缺省 `repo` 仅兼容历史条目。
 * @param {any} ctx
 * @param {string} goalId
 * @param {string} projectRoot
 * @returns {boolean}
 */
function isGoalRegisteredInProject(ctx, goalId, projectRoot) {
  const gid = String(goalId || '').trim();
  const root = String(projectRoot || '').trim();
  if (!gid || !root) return false;
  const files = [...new Set([
    ctx && ctx.registryPath ? String(ctx.registryPath) : '',
    path.join(root, '.loopx', 'registry.json'),
  ].filter(Boolean))];
  for (const file of files) {
    const matched = readGoals(file).some((g) => matchGoal(g, gid) && repoMatchesRoot(g && g.repo, file, root));
    if (matched) return true;
  }
  return false;
}

/**
 * 读回 Goal 状态文件里的 `- **Status**: ...`，用于重入时报告真实状态。
 * @param {string} stateFile 绝对路径
 * @returns {string}
 */
function readGoalStateStatus(stateFile) {
  try {
    const text = fs.readFileSync(stateFile, 'utf8');
    const m = text.match(/^\s*[-*]\s*\*\*Status\*\*:\s*(.+?)\s*$/m);
    return m ? m[1] : 'UNKNOWN（状态文件未声明 Status）';
  } catch (_) {
    return 'UNKNOWN（无状态文件）';
  }
}

module.exports = { isGoalRegistered, isGoalRegisteredInProject, readGoalStateStatus };
