'use strict';
/**
 * cli — Standalone 审查脚本的参数解析与帮助文本。
 *
 * 纯解析层：缺值/后接 flag/非法模型 ID 一律 Fail-Closed；不触碰网络与状态。
 */
function parseArgs(argv, opts = {}) {
  const exit = typeof opts.exit === 'function' ? opts.exit : (code) => process.exit(code);
  const err = typeof opts.err === 'function' ? opts.err : (msg) => console.error(msg);
  const o = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--async' || a === '--status' || a === '--resume') { err(`[-] [FAIL-CLOSED] review ${a} 已退役（ADR-0035 D3.3）：请改用薄宿主协议 \`loopx-flow review <pr> --prepare\` / \`--submit <draft.json>\`，或同步 \`loopx-flow review <pr>\`。`); exit(2); }
    if (a === '--cross-validate') o.crossValidate = true;
    else if (a === '--rebuild-body') o.rebuildBody = true;
    else if (a === '--generate-pr-body' || a === '--preview-pr-body') o.generatePrBody = true;
    else if (a === '--carryover-file') o.carryoverFile = argv[++i];
    else if (a === '--diff-file') o.diffFile = argv[++i];
    else if (a === '--output-file') o.outputFile = argv[++i];
    else if (a === '--pr') o.pr = argv[++i];
    else if (a === '--repo') o.repo = argv[++i];
    else if (a === '--feature') o.feature = argv[++i];
    else if (a === '--goal-id') o.goalId = argv[++i];
    else if (a === '--issue-body-file') o.issueBodyFile = argv[++i];
    else if (a === '--impact') o.impact = argv[++i];
    else if (a === '--gate-results') o.gateResultsFile = argv[++i];
    else if (a === '--agent-bin' || a.startsWith('--agent-bin=')) {
      if (!a.startsWith('--agent-bin=')) o.agentBin = argv[++i];
      else o.agentBin = a.slice(a.indexOf('=') + 1);
      if (!o.agentBin || String(o.agentBin).startsWith('--')) { err('[FAIL-CLOSED] --agent-bin 需要 codex 或 claude'); exit(1); }
    }
    else if (a === '--packet-file') o.packetFile = argv[++i];
    else if (a === '--receipt-file') {
      const file = argv[++i];
      // P3 卫生：与 review.js 对齐，缺值/后接 flag 一律 FAIL-CLOSED，不静默忽略。
      if (!file || String(file).startsWith('--')) {
        err('[-] [FAIL-CLOSED] --receipt-file 需要文件或目录路径');
        exit(1);
      }
      o.receiptFiles = Array.isArray(o.receiptFiles) ? o.receiptFiles : [];
      o.receiptFiles.push(file);
    }
    else if (a === '--force-recheck') o.forceRecheck = true;
    else if (a === '--verify-fixes') o.verifyFixes = true;
    else if (a === '--allow-pending-ci') o.allowPendingCi = true;
    else if (a === '--no-publish') o.noPublish = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (/^--(model|reasoning-effort)(=|$)/.test(a)) {
      const eq = a.indexOf('=');
      const name = eq < 0 ? a : a.slice(0, eq);
      const key = name === '--model' ? 'model' : 'reasoningEffort';
      if (eq >= 0) o[key] = a.slice(eq + 1);
      else o[key] = (argv[i + 1] == null || String(argv[i + 1]).startsWith('--')) ? '' : argv[++i];
    }
  }
  return o;
}

const REVIEW_CLI_HELP = [
  '用法: node authentic-review.js --pr <id> --repo <owner/repo> [options]',
  '',
  '可选参数（default-off：未传且未设置对应环境变量时，不向 codex/claude 附加模型参数）:',
  '  --model <id>                 透传模型。优先级: 该参数 > REVIEW_MODEL > runtime 默认',
  '                               codex: -m <id>；claude: --model <id>',
  '  --reasoning-effort <level>   透传推理强度。优先级: 该参数 > REVIEW_REASONING_EFFORT > runtime 默认',
  '                               允许: none|minimal|low|medium|high|xhigh|max|ultra',
  '                               codex: -c model_reasoning_effort=<level>；claude: --effort <level>',
  '  --agent-bin <codex|claude>   审查执行器，默认 codex（或 REVIEW_AGENT_BIN）',
  '  --receipt-file <path>        额外 gate-results 收据（文件或目录）；默认按 ADR-0027 跨 worktree 发现',
  '  --verify-fixes               第 3 轮后独立验证周期（Issue #133，最多 2 周期；绑定 findings manifest hash）',
  '  --allow-pending-ci           诊断降级：CI checks 为空/未完成时继续（失败仍阻断；绝不静默按通过）',
  '',
  '空值、换行/空白/控制字符、非法 reasoning-effort 一律 Fail-Closed。',
  '传给 CLI 的是原始模型 ID；result.json 与 Reviewer 行的 declared_model 只保留产品家族名。',
].join('\n');

module.exports = { parseArgs, REVIEW_CLI_HELP };
