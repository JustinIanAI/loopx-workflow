// @ts-check
'use strict';

/**
 * Optional CI workflow scaffolding helper for `loopx-flow init --with-ci` (Issue #242).
 * Never runs by default; refuses to overwrite existing workflows; fails closed on
 * unreadable workflow directories; rolls back created directories on copy errors.
 */
const fs = require('node:fs');
const path = require('node:path');

const TEMPLATE_REL = path.join('templates', 'ci.yml.template');
const TARGET_REL = path.join('.github', 'workflows', 'ci.yml');

/**
 * Inspect `.github/workflows` for existing workflow files.
 * Fails closed when `.github/workflows` exists but cannot be read as a directory.
 * @param {string} projectRoot
 * @returns {{ ok: boolean, files: string[], error?: string }}
 */
function inspectExistingWorkflows(projectRoot) {
  const dir = path.join(projectRoot, '.github', 'workflows');
  let st = null;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err && /** @type {any} */ (err).code === 'ENOENT') return { ok: true, files: [] };
    return {
      ok: false,
      files: [],
      error: `无法检查目标仓库 .github/workflows 状态（${err instanceof Error ? err.message : String(err)}），为防覆盖既有 CI 已 fail-closed 阻断。`,
    };
  }
  if (!st.isDirectory()) {
    return { ok: false, files: [], error: '目标仓库的 .github/workflows 不是目录，拒绝写入 CI 模板。' };
  }
  try {
    const files = fs.readdirSync(dir)
      .filter((name) => /\.(?:ya?ml)$/i.test(name))
      .sort()
      .map((name) => path.join('.github', 'workflows', name));
    return { ok: true, files };
  } catch (err) {
    return {
      ok: false,
      files: [],
      error: `无法读取目标仓库 .github/workflows 目录（${err instanceof Error ? err.message : String(err)}），为防覆盖既有 CI 已 fail-closed 阻断。`,
    };
  }
}

/** @param {string} projectRoot @returns {string[]} */
function findExistingWorkflows(projectRoot) {
  const res = inspectExistingWorkflows(projectRoot);
  return res.ok ? res.files : [];
}

/**
 * Roll back files/directories created by `scaffoldCiWorkflow`.
 * @param {string} projectRoot
 * @param {{ file?: string, createdDirs?: string[] } | null} result
 */
function rollbackCiScaffold(projectRoot, result) {
  if (!result) return;
  if (result.file) {
    try { fs.rmSync(path.join(projectRoot, result.file), { force: true }); } catch (_) {}
  }
  const dirs = Array.isArray(result.createdDirs) ? result.createdDirs : [];
  for (let i = dirs.length - 1; i >= 0; i -= 1) {
    try { fs.rmdirSync(path.join(projectRoot, dirs[i])); } catch (_) {}
  }
}

/**
 * Scaffold `.github/workflows/ci.yml` from the packaged template.
 * Uses exclusive copy (`COPYFILE_EXCL`) and rolls back newly created directories
 * immediately if writing fails.
 * @param {{ projectRoot: string, workflowRoot: string }} opts
 * @returns {{ ok: boolean, file?: string, createdDirs?: string[], error?: string }}
 */
function scaffoldCiWorkflow(opts) {
  const existing = inspectExistingWorkflows(opts.projectRoot);
  if (!existing.ok) return { ok: false, error: existing.error };
  if (existing.files.length > 0) {
    return {
      ok: false,
      error: `目标仓库已存在 CI workflow（${existing.files.join(', ')}），拒绝静默覆盖；请手工整合或直接复用现有 CI。`,
    };
  }
  const templatePath = path.join(opts.workflowRoot, TEMPLATE_REL);
  if (!fs.existsSync(templatePath)) {
    return { ok: false, error: `缺少随包 CI 模板: ${TEMPLATE_REL}` };
  }
  const createdDirs = [];
  for (const rel of ['.github', path.join('.github', 'workflows')]) {
    const abs = path.join(opts.projectRoot, rel);
    if (!fs.existsSync(abs)) createdDirs.push(rel);
  }
  const targetPath = path.join(opts.projectRoot, TARGET_REL);
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(templatePath, targetPath, fs.constants.COPYFILE_EXCL);
    return { ok: true, file: TARGET_REL, createdDirs };
  } catch (err) {
    const existed = Boolean(err && /** @type {any} */ (err).code === 'EEXIST');
    rollbackCiScaffold(opts.projectRoot, { file: existed ? '' : TARGET_REL, createdDirs });
    return {
      ok: false,
      error: existed
        ? `目标文件 ${TARGET_REL} 已存在，拒绝静默覆盖。`
        : `写入 CI 模板失败（${err instanceof Error ? err.message : String(err)}），已回滚新建目录。`,
    };
  }
}

module.exports = {
  TEMPLATE_REL,
  TARGET_REL,
  inspectExistingWorkflows,
  findExistingWorkflows,
  scaffoldCiWorkflow,
  rollbackCiScaffold,
};
