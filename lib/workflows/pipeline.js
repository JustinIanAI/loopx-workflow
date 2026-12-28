// @ts-check
'use strict';

/**
 * Declarative L0 command table and single-process dispatch pipeline.
 *
 * Ordering is part of the contract (review #73 P0 / ADR-0015 / ADR-0024 / ADR-0027 / ADR-0028):
 * global args -> help -> local validation -> capability probe -> registry gate -> handler.
 */
const { parseArgs } = require('node:util');

function getRuntime() {
  return require('./runtime');
}

let VERSION = 'unknown';
try { VERSION = require('../../package.json').version; } catch (_) { /* partial runtime copy without package.json */ }

const USAGE = `===============================================================================
  LoopX AI-Native Flow Orchestrator (loopx-flow v${VERSION})
===============================================================================

用法:
  loopx-flow [--registry <path>] <command> [arguments...]

核心场景指令:
  feature <name>          开启新特性管线，生成 specs/features/<name> 资产包与 Goal (阶段 0~4)
  approve contract <name> [--prepare|--interactive]
                          【断点 1】规格授权：默认校验 accepted_by 的 GitHub gate=1 评论；
                          --prepare 打印评论模板；--interactive 走本机 TTY
  check [--with-ocr] [--goal-id <gid>]
                          执行四大硬门禁与代码审查，生成并校验 LoopX change-quality 严格收据
  pre-review [--allow-unverified-gates] [--base <ref>] [--l0-only] [--json]
                          预审准入：实时执行 L0 静态检查 + L1 双源门禁（本地四门禁收据 OR 远端 CI）
  pr <action> [feature]   按 PR #7545 官方标准从胶囊生成 4-Part 描述并提交/预览/更新 PR (create|preview|update|ready)
  review <pr_id> [--model <id>] [--reasoning-effort <level>]
                          执行 L2 交付审查并顶置 LoopX 原生五段式评审报告（复用 pr-review review_template）
  respond <pr_id>         复用 LoopX 原生五段式格式提交针对 Review findings 的逐项闭环汇报
  merge <pr_id> [feature] [--goal-id <gid>] [--close-feature|--no-close-feature]
                          【断点 2】按 authorization_mode 核验 Mode A/B 授权与 readiness，Squash 合入 PR
  close <feature> [--goal-id <gid>] [--snapshot <file>] [--affected-acs <csv>]
                          【Feature 终验】执行 ADR-0030 八项终验并聚合 05-evidence.md
  release-approve <pr> [--prepare|--interactive]
                          【断点 2 / Mode B】默认校验 accepted_by 的 GitHub gate=2 评论
  issue <issue_id> [--goal-id <gid>] [--impact R0|R1|R2] [--init-goal] [--execute]
                          Issue 修复管线：feasibility 因果路由 + workflow-plan
  integrate [--execute|--status]  LoopX 集成分支本地预集成 (默认 preview 不落盘)
  integrate configure --base-ref <ref> --integration-branch <ref> --source-branch <ref>
                      [--replace] [--execute] [--plan-file <path>]
  context <feature>       生成当前特性的长程上下文胶囊
  archive <feature>       原子归档已合入特性的资产包
  gate verify <stage> <f> 阶段流转物理熔断守卫 (decisions | contract)
  config set authorization-mode <single_owner|independent>
                          【授权模式切换】确认后原子写配置并轮换授权纪元（旧 Gate1/Gate2 立即失效）
  doctor                  前置环境与 LoopX 就绪度全维评分
  capabilities [--scope s] [--format text|json]
                          三层能力探针
  gc [--days N] [--force] 并发安全清理过期工件
  init                    初始化项目工作流骨架、依赖及本地 LoopX 连接
  status                  查看当前 Goal 进度
  status --next [feature] 只读投影 + 下一步建议
  sync [--goal-id <gid>]  同步已有 canonical registry 到全局，不创建 Goal 或改写授权
  todo list [goal_id]     列出 Todo
  todo claim <tid>        受管认领 Todo
  todo done <tid>         受管完成 Todo
  todo plan [feature]     只读规划检查点（零写入）；todo project [feature] 原生 Todo/Gate 幂等投影
  evidence attach <feature>  证据资料原生 authority-source 回挂（默认 dry-run）
                          受管 Todo 与写范围守卫
  help, --help, -h        显示本帮助信息
  -v, --version           显示版本号
`;

/** @typedef {{ name: string, aliases?: string[], summary: string, capabilityScope?: string, requiresRegistry?: boolean, localValidate?: (argv: string[]) => void, handler: string }} CommandSpec */

/** @type {Record<string, CommandSpec>} */
const COMMANDS = {
  sync: {
    name: 'sync', summary: '同步已有 registry 到全局', handler: 'sync.cmdSync',
  },
  feature: {
    name: 'feature', aliases: ['start'], summary: '初始化 Feature 胶囊与 Goal',
    capabilityScope: 'feature',
    localValidate: (argv) => {
      if (argv[0] && !argv[0].startsWith('-')) return;
      if (argv.includes('--help') || argv.includes('-h')) return;
      throw new (getRuntime().FlowFailure)('[-] 错误: 请指定特性名称，例如: loopx-flow feature user-auth');
    },
    handler: 'core.cmdFeature',
  },
  approve: {
    name: 'approve', summary: 'Gate1 契约审批',
    requiresRegistry: true, handler: 'approve.cmdApprove',
  },
  check: {
    name: 'check', summary: '四大门禁 + 质量收据',
    capabilityScope: 'check', requiresRegistry: true, handler: 'check.cmdCheck',
  },
  'pre-review': {
    name: 'pre-review', summary: '预审准入（L0 实时 + L1 双源）',
    handler: 'pre-review-check.cmdPreReviewCheck',
  },
  pr: {
    name: 'pr', summary: 'PR 创建/更新/预览/就绪',
    capabilityScope: 'pr',
    localValidate: (argv) => {
      if (argv[0] && !argv[0].startsWith('-')) return;
      if (argv.includes('--help') || argv.includes('-h')) return;
      throw new (getRuntime().FlowFailure)('[-] 错误: 请指定 PR 创建参数，例如: loopx-flow pr <feature>');
    },
    handler: 'pr.cmdPr',
  },
  review: {
    name: 'review', summary: 'L2 交付审查',
    capabilityScope: 'review',
    localValidate: (argv) => {
      if (argv.includes('--help') || argv.includes('-h')) return;
      require('./review').parseReviewArgs(argv);
    },
    handler: 'review.cmdReview',
  },
  respond: { name: 'respond', summary: 'Review findings 闭环汇报', handler: 'review.cmdRespond' },
  merge: {
    name: 'merge', summary: 'Gate2 合入',
    capabilityScope: 'merge', requiresRegistry: true,
    localValidate: (argv) => {
      if (argv[0] && !argv[0].startsWith('-')) return;
      if (argv.includes('--help') || argv.includes('-h')) return;
      throw new (getRuntime().FlowFailure)('[-] 错误: 请指定 PR 编号，例如: loopx-flow merge 12');
    },
    handler: 'merge.cmdMerge',
  },
  close: {
    name: 'close', summary: 'Feature 终验与归档',
    capabilityScope: 'merge', requiresRegistry: true, handler: 'merge.cmdClose',
  },
  'release-approve': {
    name: 'release-approve', summary: 'Gate2 Mode B 发布授权',
    capabilityScope: 'release-approve', requiresRegistry: true,
    localValidate: (argv) => {
      if (argv[0] && !argv[0].startsWith('-')) return;
      if (argv.includes('--help') || argv.includes('-h')) return;
      throw new (getRuntime().FlowFailure)('[-] 错误: 请指定 PR 编号，例如: loopx-flow release-approve 12');
    },
    handler: 'approve.cmdReleaseApprove',
  },
  gate: { name: 'gate', summary: '阶段流转熔断守卫', handler: 'approve.cmdGate' },
  config: {
    name: 'config', summary: '项目配置写入（authorization-mode 切换）',
    localValidate: (argv) => {
      if (argv[0] !== 'set') {
        throw new (getRuntime().FlowFailure)('[-] 错误: 用法: loopx-flow config set authorization-mode <single_owner|independent> [--confirm <mode>]', 2);
      }
      if (argv[1] !== 'authorization-mode') {
        throw new (getRuntime().FlowFailure)(`[-] 错误: 未知配置键: ${argv[1] || '<empty>'}（目前只支持 authorization-mode）`, 2);
      }
      const mode = argv[2];
      if (mode !== 'single_owner' && mode !== 'independent') {
        throw new (getRuntime().FlowFailure)(`[-] 错误: 未知 authorization-mode: ${mode || '<empty>'}（只支持 single_owner|independent）`, 2);
      }
    },
    handler: 'core.cmdConfig',
  },
  context: { name: 'context', summary: '读取特性上下文胶囊', handler: 'core.cmdContext' },
  archive: { name: 'archive', summary: '归档特性胶囊', handler: 'core.cmdArchive' },
  issue: {
    name: 'issue', summary: 'Issue 修复管线', requiresRegistry: true,
    handler: 'issue.cmdIssue',
  },
  integrate: {
    name: 'integrate', summary: 'LoopX 集成分支', requiresRegistry: true, handler: 'status.cmdIntegrate',
  },
  doctor: { name: 'doctor', summary: '环境与 LoopX 就绪度体检', handler: 'core.cmdDoctor' },
  capabilities: { name: 'capabilities', summary: '三层能力探针', handler: 'capabilities' },
  gc: { name: 'gc', summary: '清理运行工件', handler: 'core.cmdGc' },
  init: { name: 'init', summary: '初始化工作流', handler: 'core.cmdInit' },
  status: { name: 'status', summary: '状态投影', handler: 'status.cmdStatus' },
  todo: { name: 'todo', summary: '受管 Todo', requiresRegistry: true, handler: 'todo.cmdTodo' },
  evidence: { name: 'evidence', summary: '证据资料原生回挂', requiresRegistry: true, handler: 'evidence.cmdEvidence' },
  help: { name: 'help', summary: '显示帮助', handler: 'help' },
};

/** @param {string} action */
function resolveCommand(action) {
  if (action === '--help' || action === '-h') return COMMANDS.help;
  if (COMMANDS[action]) return COMMANDS[action];
  for (const cmd of Object.values(COMMANDS)) {
    if ((cmd.aliases || []).includes(action)) return cmd;
  }
  return null;
}

/** @param {string} id */
function loadHandler(id) {
  if (id === 'help') return async (ctx) => { ctx.out(USAGE); return 0; };
  if (id === 'capabilities') return async (ctx, argv) => runCapabilities(ctx, argv);
  const [mod, fn] = id.split('.');
  if (mod === 'core') return require('./core')[fn];
  if (mod === 'sync') return require('./sync')[fn];
  if (mod === 'approve') return require('./approve')[fn];
  if (mod === 'check') return require('./check')[fn];
  if (mod === 'pre-review-check') return require('./pre-review-check')[fn];
  if (mod === 'pr') return require('./pr')[fn];
  if (mod === 'review') return require('./review')[fn];
  if (mod === 'merge') return require('./merge')[fn];
  if (mod === 'issue') return require('./issue')[fn];
  if (mod === 'status') return require('./status')[fn];
  if (mod === 'todo') return require('./todo')[fn];
  if (mod === 'evidence') return require('./evidence-builder')[fn];
  throw new Error(`unknown handler ${id}`);
}

/** @param {any} ctx @param {string[]} argv */
async function runCapabilities(ctx, argv) {
  const { probeCapabilitiesAsync, formatMatrix } = require('../capability-probe');
  let scope = 'doctor';
  let format = 'text';
  for (let i = 0; i < argv.length; i += 1) {
    if ((argv[i] === '--scope' || argv[i] === '--command') && argv[i + 1]) scope = argv[++i];
    else if (argv[i] === '--format' && argv[i + 1]) format = argv[++i];
    else if (argv[i] === '--json') format = 'json';
  }
  const result = await probeCapabilitiesAsync({
    loopxBin: ctx.loopx.available ? ctx.loopx.bin : '',
    loopxAvailable: ctx.loopx.available,
    scope,
  });
  if (format === 'json') ctx.out(JSON.stringify(result, null, 2) + '\n');
  else ctx.out(formatMatrix(result) + '\n');
  return 0;
}

/**
 * Parse global `--registry` (before the command) and return the remaining argv.
 * @param {string[]} argv
 * @returns {{ registry: string, rest: string[] }}
 */
function parseGlobal(argv) {
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--registry') {
      if (!argv[i + 1]) throw new (getRuntime().FlowFailure)('[-] [FAIL-CLOSED] --registry 需要指定文件路径', 2);
      i += 2;
    } else if (a.startsWith('--registry=')) {
      if (!a.slice('--registry='.length)) throw new (getRuntime().FlowFailure)('[-] [FAIL-CLOSED] --registry= 需要指定文件路径', 2);
      i += 1;
    } else if (a === '--') {
      i += 1;
      break;
    } else break;
  }
  const prefix = argv.slice(0, i);
  let registry = '';
  if (prefix.length > 0) {
    const parsed = parseArgs({
      args: prefix,
      options: { registry: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    registry = String(parsed.values.registry || '');
  }
  return { registry, rest: argv.slice(i) };
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, stdout?: (s: string) => void, stderr?: (s: string) => void, stdin?: string, isTTY?: boolean, gh?: any, loopxBin?: string }} [deps]
 * @returns {Promise<number>}
 */
async function runL0Pipeline(argv, deps = {}) {
  let ctx;
  const out = typeof deps.stdout === 'function' ? deps.stdout : (s) => process.stdout.write(s);
  const err = typeof deps.stderr === 'function' ? deps.stderr : (s) => process.stderr.write(s);
  try {
    const global = parseGlobal(argv);
    const rest = global.rest;
    const action = rest[0] || 'help';
    const args = rest.slice(1);
    if (action === '--version' || action === '-v') {
      out(`${VERSION}\n`);
      return 0;
    }
    const command = resolveCommand(action);
    if (!command) {
      err(`\x1b[0;31m[-] 未知命令: ${action}\x1b[0m\n\n`);
      out(USAGE);
      return 1;
    }
    const firstIsHelp = args.length > 0 && (args[0] === '--help' || args[0] === '-h');
    const helpRequested = firstIsHelp || action === 'help' || action === '--help' || action === '-h';
    if (helpRequested && (action === 'help' || action === '--help' || action === '-h')) {
      out(USAGE);
      return 0;
    }
    // A help flag after positional/subcommand arguments must never turn into a
    // real action. Print the general usage instead of skipping gates and running
    // the handler with an unrecognized trailing flag.
    if (action !== 'sync' && !firstIsHelp && (args.includes('--help') || args.includes('-h'))) {
      out(USAGE);
      return 0;
    }
    const { FlowContext } = getRuntime();
    ctx = new FlowContext({ ...deps, registryOverride: global.registry });
    if (!helpRequested && command.localValidate) command.localValidate(args);
    if (command.capabilityScope && !helpRequested) {
      const cap = await ctx.loopx.requireCapabilities(command.capabilityScope);
      if (!cap.ok) {
        ctx.errt(`\x1b[0;31m[-] [FAIL-CLOSED] LoopX 能力探针未通过（scope=${command.capabilityScope}），${action} 命令在第一个不可逆动作之前已阻断。\x1b[0m\n`);
        ctx.errt(cap.diagnostic);
        return 1;
      }
    }
    if (command.requiresRegistry && !helpRequested) ctx.requireRegistry();
    if (action === 'status' && args[0] === '--next') {
      return require('./status').cmdStatusNext(ctx, args.slice(1));
    }
    const handler = loadHandler(command.handler);
    return await handler(ctx, args);
  } catch (e) {
    const code = e && typeof /** @type {any} */ (e).exitCode === 'number'
      ? /** @type {any} */ (e).exitCode
      : 1;
    const msg = e instanceof Error ? e.message : String(e);
    if (ctx && typeof ctx.errt === 'function') ctx.errt(msg.endsWith('\n') ? msg : `${msg}\n`);
    else err(msg.endsWith('\n') ? msg : `${msg}\n`);
    return code;
  }
}

async function main(argv) {
  const code = await runL0Pipeline(argv);
  process.exitCode = code;
  return code;
}

module.exports = { COMMANDS, USAGE, VERSION, runL0Pipeline, main, parseGlobal, resolveCommand };
