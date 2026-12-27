'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { FlowFailure, shellQuote } = require('./runtime');

const USAGE = '用法: loopx-flow [--registry <path>] sync [--goal-id <gid>]';

function parseSyncArgs(argv) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) return { help: true, goalId: '' };
  let goalId = '';
  let seen = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--goal-id') throw new FlowFailure(`[-] 未知或多余参数: ${argv[index]}\n${USAGE}`, 2);
    const value = argv[index + 1];
    if (seen || !value || !value.trim() || value.startsWith('-')) {
      throw new FlowFailure(`[-] --goal-id 需提供一个非空 Goal ID，且只能指定一次。\n${USAGE}`, 2);
    }
    seen = true;
    goalId = value;
    index += 1;
  }
  return { help: false, goalId };
}

function syncVerdict(raw, goalId) {
  try {
    const payload = JSON.parse(raw);
    if (!payload || payload.ok !== true || (payload.skipped !== undefined && typeof payload.skipped !== 'boolean') || !Array.isArray(payload.synced_goal_ids)) return '';
    const ids = payload.synced_goal_ids;
    if (ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) return '';
    if (payload.skipped !== true && goalId && !ids.includes(goalId)) return '';
    return payload.skipped === true ? 'skipped' : 'synced';
  } catch (_) {
    return '';
  }
}

async function cmdSync(ctx, argv) {
  const { help, goalId } = parseSyncArgs(argv);
  if (help) {
    ctx.out(`${USAGE}\n`);
    return 0;
  }
  if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 未安装 loopx CLI，无法同步。请安装 loopx 后重跑。');
  if (!ctx.registryExplicit) ctx.requireGoalProjectRoot();
  ctx.requireRegistry();
  const args = ['--format', 'json', 'sync-global'];
  if (goalId) args.push('--goal-id', goalId);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = ctx.loopxRun(args);
    if (result.stderr) ctx.err(result.stderr);
    const verdict = result.status === 0 ? syncVerdict(result.stdout, goalId) : '';
    if (verdict === 'skipped') {
      ctx.errt(`[-] 未执行同步：原生 LoopX 返回 skipped=true。请核对所选源 registry。\n${result.stdout}`);
      return 1;
    }
    if (verdict === 'synced') {
      ctx.out(`[✓] 全局 registry 同步完成${goalId ? `: ${goalId}` : ''}\n`);
      return 0;
    }
    ctx.errt(`[!] sync-global 第 ${attempt}/3 次失败（exit ${result.status || 1} 或结果无效）\n${result.stdout}`);
    if (attempt < 3) await delay(1000);
  }
  const quoteArg = value => /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : shellQuote(value);
  const retry = ['loopx-flow', ...ctx.registryArgs.map(quoteArg), 'sync'];
  if (goalId) retry.push('--goal-id', quoteArg(goalId));
  throw new FlowFailure(`[-] [FAIL-CLOSED] sync-global 三次尝试仍失败；未确认同步完成。\n修复后重跑: ${retry.join(' ')}`);
}

module.exports = { cmdSync, parseSyncArgs };
