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

/**
 * Goal 是否已登记在任一权威 registry（canonical / project / global）。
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
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if ((data.goals || []).some((g) => g && (g.id === gid || g.goal_id === gid))) return true;
    } catch (_) { /* 缺失或不可解析的 registry 不构成登记证据 */ }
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

module.exports = { isGoalRegistered, readGoalStateStatus };
