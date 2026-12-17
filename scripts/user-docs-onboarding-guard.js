#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * user-docs-onboarding-guard: permanent L0 guard for README.md / docs/QUICKSTART.md.
 * Rejects repo-relative entry instructions, internal ADR links in README, stale
 * LoopX >=2.0.0 claims and positive local registry defaults; requires onboarding sections.
 */
const fs = require('node:fs');
const path = require('node:path');

const REPO_RELATIVE_ENTRY = new RegExp('(?:^|[^A-Za-z0-9_.-])(?:\\.\\/)?bin\\/loopx-flow\\b');
const ADR_PATH = new RegExp('docs[\\\\/]adr', 'i');
const STALE_LOOPX_FLOOR = new RegExp('loopx\\s*>=\\s*2\\.0\\.0', 'i');
const LOCAL_REGISTRY_NEEDLE = ['.loopx', 'registry.json'].join('/');
const NEGATION = /(不创建|不会|不再|并非|没有|未创建|禁止|not create|does not|doesn't|no local|never)/i;
const STALE_REPO_SCRIPT_COMMAND = new RegExp('(?:^|[^A-Za-z0-9_.\\/-])(?:bash\\s+)?(?:\\.\\/)?scripts\\/[A-Za-z0-9._\\/-]+');

const README_SECTIONS = [
  { label: 'Install / 安装', re: /^#{1,6}\s+.*(?:install|安装)/im },
  { label: 'Prerequisites / 先决条件', re: /^#{1,6}\s+.*(?:prerequisites?|先决条件|环境先决条件)/im },
  { label: 'Quickstart / 快速开始', re: /^#{1,6}\s+.*(?:quick\s*start|quickstart|快速开始|快速上手)/im },
  { label: 'Environment Variables / 环境变量', re: /^#{1,6}\s+.*(?:environment\s+variables?|环境变量)/im },
  { label: 'Troubleshooting / 故障排查', re: /^#{1,6}\s+.*(?:troubleshooting|故障排查|排障)/im },
  { label: 'Agent', re: /^#{1,6}\s+.*(?:agent|智能体)/im },
];

/** @param {string} file @param {string} label @param {string} text @param {string[]} violations */
function checkCommon(file, label, text, violations) {
  const lines = text.split('\n');
  lines.forEach((line, idx) => {
    if (REPO_RELATIVE_ENTRY.test(line)) {
      violations.push(`${file}:${idx + 1} 禁止仓库相对入口，使用全局 loopx-flow 命令`);
    }
    if (STALE_LOOPX_FLOOR.test(line)) {
      violations.push(`${file}:${idx + 1} 过时的兼容声明；请改为实测兼容基线 2.3.0 / 2.4.2`);
    }
    if (STALE_REPO_SCRIPT_COMMAND.test(line)) {
      violations.push(`${file}:${idx + 1} 禁止仓库相对脚本命令（外部仓不存在该路径，请使用全局 loopx-flow）`);
    }
    if (line.includes(LOCAL_REGISTRY_NEEDLE) && !NEGATION.test(line)) {
      violations.push(`${file}:${idx + 1} 不得宣称创建本地 .loopx/registry.json 作为默认（registry 真相源在全局，仅通过 LOOPX_REGISTRY 显式覆盖）`);
    }
  });
  if (!/\bloopx-flow\b/.test(text)) violations.push(`${file} 必须包含全局 loopx-flow 命令用法`);
  if (!text.includes('2.3.0') || !text.includes('2.4.2')) {
    violations.push(`${file} 必须声明实测兼容基线 2.3.0 与 2.4.2`);
  }
}

/** @param {string} root @returns {string[]} */
function guardViolations(root) {
  /** @type {string[]} */
  const violations = [];
  const files = [
    { rel: 'README.md', abs: path.join(root, 'README.md'), needAdrCheck: true, needSections: true },
    { rel: path.join('docs', 'QUICKSTART.md'), abs: path.join(root, 'docs', 'QUICKSTART.md'), needAdrCheck: false, needSections: false },
  ];
  const texts = /** @type {Record<string, string>} */ ({});
  for (const entry of files) {
    if (!fs.existsSync(entry.abs)) {
      violations.push(`缺少文档文件: ${entry.rel}`);
      continue;
    }
    texts[entry.rel] = fs.readFileSync(entry.abs, 'utf8');
  }
  const readme = texts['README.md'];
  if (readme !== undefined) {
    checkCommon('README.md', 'README', readme, violations);
    const adrLines = readme.split('\n');
    adrLines.forEach((line, idx) => {
      if (ADR_PATH.test(line)) violations.push(`README.md:${idx + 1} 禁止引用内部 ADR 路径/链接（docs/adr）`);
    });
    for (const section of README_SECTIONS) {
      if (!section.re.test(readme)) violations.push(`README.md 缺少必需章节/关键词: ${section.label}`);
    }
  }
  const quickRel = files[1].rel;
  const quick = texts[quickRel];
  if (quick !== undefined) {
    checkCommon(quickRel, 'QUICKSTART', quick, violations);
  }
  return violations;
}

/** @param {string} [root] */
function runUserDocsOnboardingGuard(root = path.resolve(__dirname, '..')) {
  const violations = guardViolations(root);
  return { ok: violations.length === 0, violations };
}

function main() {
  let root = process.cwd();
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--root' && args[i + 1]) root = path.resolve(args[++i]);
  }
  const result = runUserDocsOnboardingGuard(root);
  if (!result.ok) {
    for (const violation of result.violations) process.stderr.write(`[-] [FAIL-CLOSED] user-docs-onboarding-guard: ${violation}\n`);
    process.exit(1);
  }
  process.stdout.write('[✓] user-docs-onboarding-guard PASS\n');
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  runUserDocsOnboardingGuard,
  checkUserDocsOnboarding: runUserDocsOnboardingGuard,
  guardViolations,
};
