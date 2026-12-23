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
const { normalizeIssueGoalId, featureFromGoalId, goalFeatureOwner } = require('./feature-identity');

/** @param {string} file */
function canonicalPath(file) {
  const abs = path.resolve(String(file || ''));
  try { return fs.realpathSync(abs); } catch (_) {
    try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch (__) { return abs; }
  }
}

/** @param {any} goal @param {string} gid */
function matchGoal(goal, gid) {
  if (!goal) return false;
  const target = normalizeIssueGoalId(gid);
  return [goal.id, goal.goal_id].some((v) => typeof v === 'string' && normalizeIssueGoalId(v) === target);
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
 * 校验并读取本项目作用域 registry（feature 重入在分支/胶囊写入前的只读门）。
 * - 显式 `ctx.registryExplicit`：只认 `ctx.registryPath`，缺失或损坏均 fail-closed；
 * - 非显式：只认 `<projectRoot>/.loopx/registry.json`，缺失视为目标未登记，
 *   但既有文件损坏/非对象/无 goals 数组时 fail-closed，避免把损坏当未登记后重建。
 * @param {any} ctx
 * @param {string} projectRoot
 * @returns {{ ok: boolean, file: string, explicit: boolean, exists: boolean, goals: any[], reason: string, error: string }}
 */
function inspectProjectRegistry(ctx, projectRoot) {
  const explicit = Boolean(ctx && ctx.registryExplicit);
  const root = String(projectRoot || '').trim();
  const file = explicit
    ? String(ctx && ctx.registryPath || '').trim()
    : (root ? path.join(root, '.loopx', 'registry.json') : '');
  const fail = (reason, error) => ({ ok: false, file, explicit, exists: reason === 'corrupt', goals: [], reason, error });
  if (!file) {
    return explicit
      ? fail('missing', '显式指定的 LoopX registry 路径为空，拒绝用 bootstrap 静默创建。')
      : fail('missing', '项目根为空，无法定位 LoopX registry。');
  }
  if (!fs.existsSync(file)) {
    if (explicit) return fail('missing', `显式指定的 LoopX registry 不存在，拒绝用 bootstrap 静默创建: ${file}`);
    return { ok: true, file, explicit, exists: false, goals: [], reason: 'missing', error: '' };
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return fail('corrupt', `${explicit ? '显式指定的 ' : ''}LoopX registry 损坏/无法解析: ${file} (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.goals)) {
    return fail('corrupt', `${explicit ? '显式指定的 ' : ''}LoopX registry 格式非法（缺少 goals 数组）: ${file}`);
  }
  return { ok: true, file, explicit, exists: true, goals: data.goals, reason: '', error: '' };
}

/**
 * Goal 是否已在本项目登记的权威 registry（project / global 均须 `repo` 归属当前项目）。
 * 用于 `issue` / `merge` 的登记门：其他仓库/checkout 的同名 Issue Goal 不得污染本项目登记判定。
 * 项目本地 registry 条目缺省 `repo` 兼容历史文件；非本地（显式外部/global）必须声明并匹配项目根。
 * @param {any} ctx
 * @param {string} goalId
 * @param {string} [projectArg]
 * @returns {{ file: string, goal: any } | null}
 */
function findRegisteredGoal(ctx, goalId, projectArg = '') {
  const gid = normalizeIssueGoalId(String(goalId || '').trim());
  const root = String(projectArg || (ctx && (ctx.goalProjectRoot || ctx.projectRoot)) || '').trim();
  if (!gid || !root) return null;
  const localFile = path.join(root, '.loopx', 'registry.json');
  const explicitPath = ctx && ctx.registryPath ? String(ctx.registryPath) : '';
  const files = [
    explicitPath,
    localFile,
    path.join(os.homedir(), '.loopx', 'registry.global.json'),
    path.join(resolveCodexHome(ctx && ctx.env ? ctx.env : {}), 'loopx', 'registry.global.json'),
  ].filter(Boolean);
  for (const file of [...new Set(files)]) {
    const local = canonicalPath(file) === canonicalPath(localFile);
    const matches = readGoals(file).filter((g) => {
      if (!matchGoal(g, gid)) return false;
      if (local) return repoMatchesRoot(g && g.repo, file, root);
      return Boolean(g) && typeof g.repo === 'string' && Boolean(g.repo.trim()) && repoMatchesRoot(g.repo, file, root);
    });
    if (!matches.length) continue;
    const rawIds = (g) => [g && g.id, g && g.goal_id].filter((v) => typeof v === 'string').map((v) => v.trim());
    const exact = matches.find((g) => rawIds(g).includes(gid));
    return { file, goal: exact || matches[0] };
  }
  return null;
}

/** @param {any} ctx @param {string} goalId @param {string} [projectArg] @returns {boolean} */
function isGoalRegistered(ctx, goalId, projectArg = '') {
  return findRegisteredGoal(ctx, goalId, projectArg) !== null;
}

/**
 * 条目 `repo` 是否属于本项目：仅缺省（`undefined`）兼容历史条目；
 * 其余必须是字符串，按绝对路径或相对该 registry 文件所在目录解析后等于 `projectRoot`（含 realpath 归一）。
 * 非字符串（null / 对象 / 数字）与空字符串一律不匹配。
 * @param {any} repo
 * @param {string} registryFile
 * @param {string} projectRoot
 */
function repoMatchesRoot(repo, registryFile, projectRoot) {
  if (repo === undefined) return true;
  if (typeof repo !== 'string') return false;
  const raw = repo.trim();
  if (!raw) return false;
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(path.dirname(registryFile), raw);
  const roots = [path.resolve(projectRoot)];
  try { roots.push(fs.realpathSync(projectRoot)); } catch (_) {}
  const forms = [candidate];
  try { forms.push(fs.realpathSync(candidate)); } catch (_) {}
  return forms.some((form) => roots.includes(form));
}

/**
 * registry 条目是否属于本项目作用域：仅规范化后等于 `<projectRoot>/.loopx/registry.json`
 * 的本地文件兼容缺省 `repo`；外部/global registry 条目必须声明非空字符串 `repo` 且匹配项目根。
 * @param {any} goal
 * @param {string} file
 * @param {string} root
 */
function goalInProjectScope(goal, file, root) {
  if (!goal || typeof goal !== 'object' || !file || !root) return false;
  const local = canonicalPath(file) === canonicalPath(path.join(root, '.loopx', 'registry.json'));
  if (local) return repoMatchesRoot(goal.repo, file, root);
  return typeof goal.repo === 'string' && Boolean(goal.repo.trim()) && repoMatchesRoot(goal.repo, file, root);
}

/**
 * 本项目作用域 registry 中匹配的 Goal 条目（`feature` 重入的 bootstrap 决策专用）。
 *
 * - 未显式指定 registry 时只读 `<goalProjectRoot>/.loopx/registry.json`（不信任可能已被
 *   `requireRegistry` 回退改写的 `ctx.registryPath`，避免把 runtime global 当成本项目作用域）；
 * - 显式 `--registry` / `LOOPX_REGISTRY` 时只认 `ctx.registryPath`，不回落本地默认 registry，
 *   缺失时返回 null 交由 `loopxBootstrap` 走显式 registry fail-closed；
 * - 不读 global registry：另一个 checkout / 仓库里的同名 Goal 不构成本项目已登记。
 * @param {any} ctx
 * @param {string} goalId
 * @param {string} projectRoot
 * @returns {{ file: string, goal: any } | null}
 */
function findGoalInProject(ctx, goalId, projectRoot) {
  const gid = String(goalId || '').trim();
  const root = String(projectRoot || '').trim();
  if (!gid || !root) return null;
  const explicitPath = ctx && ctx.registryPath ? String(ctx.registryPath) : '';
  const files = ctx && ctx.registryExplicit
    ? (explicitPath ? [explicitPath] : [])
    : [path.join(root, '.loopx', 'registry.json')];
  for (const file of files) {
    const goal = readGoals(file).find((g) => g && matchGoal(g, gid) && goalInProjectScope(g, file, root));
    if (goal) return { file, goal };
  }
  return null;
}

/** @param {any} ctx @param {string} goalId @param {string} projectRoot */
function isGoalRegisteredInProject(ctx, goalId, projectRoot) {
  return findGoalInProject(ctx, goalId, projectRoot) !== null;
}

/** @param {any} goal */
function goalFeatureBinding(goal) {
  if (!goal || typeof goal !== 'object') return '';
  const gid = normalizeIssueGoalId(String(goal.id || goal.goal_id || '').trim());
  return goalFeatureOwner(goal, gid);
}

/**
 * 项目作用域 registry 歧义门：重复 Goal ID 或同一 Feature 绑定多个 Goal 时不得按首条重入。
 * @param {{ ok?: boolean, file?: string, goals?: any[] } | null} registryCheck
 * @param {string} goalId
 * @param {string} feature
 * @param {string} projectRoot
 * @returns {{ code: string, message: string } | null}
 */
/**
 * 本项目作用域内声明归属于指定 Feature 的 Goal ID 列表（按出现顺序去重）。
 * 供 feature 重入在生成随机 UUID 前发现既有唯一绑定并复用，避免按新 ID bootstrap 第二 Goal。
 * @param {{ ok?: boolean, file?: string, goals?: any[] } | null} registryCheck
 * @param {string} feature
 * @param {string} projectRoot
 * @returns {string[]}
 */
function featureBoundGoals(registryCheck, feature, projectRoot) {
  if (!registryCheck || !registryCheck.ok) return [];
  const file = String(registryCheck.file || '').trim();
  const root = String(projectRoot || '').trim();
  const feat = String(feature || '').trim();
  if (!file || !root || !feat) return [];
  const ids = [];
  for (const g of (Array.isArray(registryCheck.goals) ? registryCheck.goals : [])) {
    if (!g || typeof g !== 'object' || !goalInProjectScope(g, file, root)) continue;
    const id = normalizeIssueGoalId(String(g.id || g.goal_id || '').trim());
    if (id && goalFeatureBinding(g) === feat && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function projectGoalAmbiguity(registryCheck, goalId, feature, projectRoot) {
  if (!registryCheck || !registryCheck.ok) return null;
  const file = String(registryCheck.file || '').trim();
  const root = String(projectRoot || '').trim();
  const gid = normalizeIssueGoalId(String(goalId || '').trim());
  const goals = (Array.isArray(registryCheck.goals) ? registryCheck.goals : [])
    .filter((g) => goalInProjectScope(g, file, root));
  if (gid) {
    const same = goals.filter((g) => matchGoal(g, gid));
    if (same.length > 1) {
      return { code: 'GOAL_AMBIGUOUS', message: `Goal ${gid} 在本项目 registry 重复定义（${same.length} 条），无法确定权威条目` };
    }
  }
  const feat = String(feature || '').trim();
  if (gid) {
    const nameOwner = featureFromGoalId(gid);
    if (feat && nameOwner && nameOwner !== feat) {
      return { code: 'GOAL_BINDING_CONFLICT', message: `目标 Goal ${gid} 名称归属 Feature ${nameOwner}，与当前 Feature ${feat} 不一致（1 Feature : 1 Goal）` };
    }
    const target = goals.find((g) => matchGoal(g, gid));
    const owner = target ? goalFeatureBinding(target) : '';
    if (feat && owner && owner !== feat) {
      return { code: 'GOAL_BINDING_CONFLICT', message: `目标 Goal ${gid} 归属 Feature ${owner}，与当前 Feature ${feat} 不一致（1 Feature : 1 Goal）` };
    }
  }
  if (feat) {
    const bound = [];
    for (const g of goals) {
      const id = normalizeIssueGoalId(String(g.id || g.goal_id || '').trim());
      if (id && goalFeatureBinding(g) === feat && !bound.includes(id)) bound.push(id);
    }
    if (bound.length > 1) {
      return { code: 'GOAL_AMBIGUOUS', message: `同一 Feature ${feat} 在本项目 registry 绑定多个 Goal: ${bound.join(', ')}，拒绝按首个条目重入` };
    }
    if (bound.length === 1 && bound[0] !== gid) {
      return { code: 'GOAL_BINDING_CONFLICT', message: `Feature ${feat} 在本项目 registry 已绑定 Goal ${bound[0]}，与目标 Goal ${gid || '(空)'} 不一致（1 Feature : 1 Goal）` };
    }
  }
  return null;
}

/** @param {string} raw */
function cleanStatusValue(raw) {
  return String(raw || '').replace(/\r$/, '').trim().replace(/^['"]|['"]$/g, '').trim();
}

/**
 * 读回 Goal 状态文件状态：优先真实 LoopX 状态文件的 YAML frontmatter `status: ...`，
 * 兼容本地模板/历史文件的 `- **Status**: ...` 行。
 * @param {string} stateFile 绝对路径
 * @returns {string}
 */
function readGoalStateStatus(stateFile) {
  let text = '';
  try {
    text = fs.readFileSync(stateFile, 'utf8');
  } catch (_) {
    return 'UNKNOWN（无状态文件）';
  }
  const fm = /^---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (fm) {
    const m = fm[1].match(/^[ \t]*status[ \t]*:[ \t]*(.+?)[ \t]*$/im);
    if (m) {
      const value = cleanStatusValue(m[1]);
      if (value) return value;
    }
  }
  const list = text.match(/^[ \t]*[-*][ \t]*\*\*Status\*\*[ \t]*:[ \t]*(.+?)[ \t]*$/m);
  if (list) {
    const value = cleanStatusValue(list[1]);
    if (value) return value;
  }
  return 'UNKNOWN（状态文件未声明 Status）';
}

/** @param {string} status */
function isPartialGoalStatus(status) {
  return /^partial\b/i.test(cleanStatusValue(status));
}

/** @param {string} status */
function isActiveGoalStatus(status) {
  return /^active\b/i.test(cleanStatusValue(status));
}

/**
 * 读取 registry 条目声明的生命周期状态（`status` / `activation.state` / `activation.status`）。
 * 任一已声明字段非 active 即返回该阻断状态；全部为 active 返回 active；均未声明返回空串。
 * @param {any} goal
 * @returns {string}
 */
function registryGoalStatus(goal) {
  if (!goal || typeof goal !== 'object') return '';
  const values = [];
  const push = (v) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s) values.push(s);
  };
  push(goal.status);
  if (goal.activation && typeof goal.activation === 'object') {
    push(goal.activation.state);
    push(goal.activation.status);
  }
  const blocking = values.find((v) => !isActiveGoalStatus(v));
  return blocking || values[0] || '';
}

/**
 * 合成 registry 条目与状态文件的真实状态：registry 声明任一非 active 一律以阻断状态为准，
 * 否则回落到状态文件状态（再由 active/partial/unknown 判定）。
 * @param {any} goal
 * @param {string} fileStatus
 * @returns {string}
 */
function effectiveGoalStatus(goal, fileStatus) {
  const registryStatus = registryGoalStatus(goal);
  if (registryStatus && !isActiveGoalStatus(registryStatus)) return registryStatus;
  return String(fileStatus || '');
}

module.exports = {
  inspectProjectRegistry,
  findRegisteredGoal,
  isGoalRegistered,
  findGoalInProject,
  projectGoalAmbiguity,
  featureBoundGoals,
  isGoalRegisteredInProject,
  readGoalStateStatus,
  isPartialGoalStatus,
  isActiveGoalStatus,
  registryGoalStatus,
  effectiveGoalStatus,
};
