'use strict';
/**
 * Fake `loopx bootstrap` 写状态文件与项目 registry 的共用 shell 片段。
 * 供各测试 mock 在成功返回前调用，匹配真实 bootstrap 的最小副作用（不覆盖既有状态/条目）。
 */
const BOOTSTRAP_WRITER = [
  "node - \"$@\" <<'NODE'",
  'const fs = require("fs"); const path = require("path");',
  'const args = process.argv.slice(2);',
  'const val = (k) => { const i = args.indexOf(k); return i >= 0 ? (args[i + 1] || "") : ""; };',
  'if (args.includes("bootstrap")) {',
  '  const goalId = val("--goal-id");',
  '  const project = val("--project") || process.cwd();',
  '  const stateArg = val("--state-file");',
  '  const regArg = val("--registry") || process.env.LOOPX_REGISTRY || path.join(project, ".loopx", "registry.json");',
  '  if (goalId) {',
  '    const stateRel = stateArg || `.loopx/goals/${goalId}/ACTIVE_GOAL_STATE.md`;',
  '    const stateAbs = path.isAbsolute(stateRel) ? stateRel : path.join(project, stateRel);',
  '    fs.mkdirSync(path.dirname(stateAbs), { recursive: true });',
  '    if (!fs.existsSync(stateAbs)) fs.writeFileSync(stateAbs, "---\\nstatus: active\\n---\\n# Active Goal State\\n");',
  '    let reg = { schema_version: "0.1", goals: [] };',
  '    try { reg = JSON.parse(fs.readFileSync(regArg, "utf8")); } catch (_) {}',
  '    if (!Array.isArray(reg.goals)) reg.goals = [];',
  '    if (!reg.goals.some((g) => g && (g.id === goalId || g.goal_id === goalId))) {',
  '      reg.goals.push({ id: goalId, display_name: `Fixture ${goalId}`, status: "active", role: "primary", repo: fs.realpathSync(project), state_file: stateRel });',
  '    }',
  '    fs.mkdirSync(path.dirname(regArg), { recursive: true });',
  '    fs.writeFileSync(regArg, JSON.stringify(reg, null, 2));',
  '  }',
  '}',
  'NODE',
].join('\n');
module.exports = { BOOTSTRAP_WRITER };
