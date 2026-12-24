// @ts-check
'use strict';

/**
 * Optional CI workflow scaffolding helper for `loopx-flow init --with-ci` (Issue #242).
 * Never runs by default; refuses to overwrite existing workflows; supports atomic rollback.
 */
const fs = require('node:fs');
const path = require('node:path');

const TEMPLATE_REL = path.join('templates', 'ci.yml.template');
const TARGET_REL = path.join('.github', 'workflows', 'ci.yml');

/** @param {string} projectRoot @returns {string[]} */
function findExistingWorkflows(projectRoot) {
  const dir = path.join(projectRoot, '.github', 'workflows');
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir)
      .filter((name) => /\.(?:ya?ml)$/i.test(name))
      .sort()
      .map((name) => path.join('.github', 'workflows', name));
  } catch (_) {
    return [];
  }
}

/**
 * Scaffold `.github/workflows/ci.yml` from the packaged template.
 * @param {{ projectRoot: string, workflowRoot: string }} opts
 * @returns {{ ok: boolean, file?: string, createdDirs?: string[], error?: string }}
 */
function scaffoldCiWorkflow(opts) {
  const existing = findExistingWorkflows(opts.projectRoot);
  if (existing.length > 0) {
    return {
      ok: false,
      error: `目标仓库已存在 CI workflow（${existing.join(', ')}），拒绝静默覆盖；请手工整合或直接复用现有 CI。`,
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
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.copyFileSync(templatePath, targetPath);
  return { ok: true, file: TARGET_REL, createdDirs };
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

module.exports = {
  TEMPLATE_REL,
  TARGET_REL,
  findExistingWorkflows,
  scaffoldCiWorkflow,
  rollbackCiScaffold,
};
