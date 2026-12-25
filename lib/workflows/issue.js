// @ts-check
'use strict';

/**
 * Issue repair pipeline (`loopx-flow issue`): feasibility -> workflow-plan -> branch.
 */
const fs = require('node:fs');
const { FlowFailure, COLOR } = require('./runtime');
const auth = require('./auth-gate');
const { preflightCqQualification } = require('./check');
const { probeCapabilitiesAsync } = require('../capability-probe');
const { isGoalRegistered, findRegisteredGoal } = require('../goal-registry');
const { normalizeIssueId, normalizeIssueGoalId } = require('../feature-identity');

const ISSUE_HELP = `用法: loopx-flow issue <issue_id> [--goal-id <gid>] [--impact R0|R1|R2] [--init-goal] [--execute]

Issue 修复管线：feasibility 因果路由 + workflow-plan；--execute 才建/领 fix/issue-<id>
（默认 dry-run 不写 domain state；--execute 必须绑定每 Issue Goal）
  --reproduction confirmed|planned|missing|blocked
  --scope bounded|uncertain|oversized
  --reproduction-label <l>
  --validation-label <l>
  --comment-value none|clarification|diagnosis
  --repository-context-json <path|->
  --base-branch <ref> --issue-branch <ref> --project <path>
`;

/** @param {any} ctx @param {string[]} argv */
async function cmdIssue(ctx, argv) {
  let issueId = '';
  let repro = 'missing';
  let scope = 'uncertain';
  let goalId = '';
  let projectRoot = ctx.projectRoot;
  let goalProjectRoot = ctx.goalProjectRoot;
  let impact = '';
  let baseBranch = 'main';
  let issueBranch = '';
  let execute = false;
  let initGoal = false;
  let reproLabel = '';
  let validationLabel = '';
  let commentValue = 'none';
  let contextJson = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (!v) throw new FlowFailure(`[-] 错误: ${a} 需要取值`);
      return v;
    };
    if (a === '--reproduction') repro = val();
    else if (a === '--reproduction-label') reproLabel = val();
    else if (a === '--validation-label') validationLabel = val();
    else if (a === '--comment-value') commentValue = val();
    else if (a === '--repository-context-json') contextJson = val();
    else if (a === '--scope') scope = val();
    else if (a === '--goal-id') goalId = val();
    else if (a === '--project') { projectRoot = val(); goalProjectRoot = projectRoot; }
    else if (a === '--impact') impact = val();
    else if (a === '--base-branch') baseBranch = val();
    else if (a === '--issue-branch') issueBranch = val();
    else if (a === '--execute') execute = true;
    else if (a === '--init-goal') initGoal = true;
    else if (a === '-h' || a === '--help') { ctx.out(ISSUE_HELP); return 0; }
    else if (a.startsWith('-')) throw new FlowFailure(`[-] 错误: 未知参数 ${a}`);
    else if (!issueId) issueId = a;
    else throw new FlowFailure(`[-] 错误: 未知参数 ${a}`);
  }
  if (!issueId) throw new FlowFailure('[-] 错误: 请指定 Issue 编号，例如: loopx-flow issue 123');
  issueId = normalizeIssueId(issueId);
  goalId = normalizeIssueGoalId(goalId);
  const goalIssueMatch = /^issue-([0-9]+)-goal$/.exec(goalId);
  if (goalIssueMatch && normalizeIssueId(goalIssueMatch[1]) !== issueId) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Issue #${issueId} 不得绑定到其他 Issue Goal ${goalId}；显式非 issue-*-goal 自定义 Goal 仍可使用。`);
  }
  if (!ctx.loopx.available) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 LoopX 原生缺陷可行性裁决。${COLOR.nc}`);
  const cap = await ctx.loopx.requireCapabilities('issue');
  if (!cap.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 能力探针未通过（issue-fix.feasibility），issue 命令已阻断。${COLOR.nc}\n${cap.diagnostic}`);
  if (!issueBranch) issueBranch = `fix/issue-${issueId}`;
  if (impact && !/^R[012]$/.test(impact)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法影响分级 --impact ${impact}（只接受 R0|R1|R2）`);
  ctx.out(`${COLOR.blue}==> 正在提取 GitHub Issue #${issueId} 真实元数据...${COLOR.nc}\n`);
  const issueRes = ctx.gh.getIssue(issueId);
  const repoRes = ctx.gh.getRepo();
  if (!issueRes.ok || !issueRes.issue) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 Issue #${issueId} 元数据（gh issue view 失败）。`);
  const issue = issueRes.issue;
  const repoLabel = repoRes.ok ? repoRes.repo : '';
  const issueTitle = String(issue.title || '');
  const issueImpactRaw = auth.issueImpactFromBody(String(issue.body || ''));
  if (issueImpactRaw.startsWith('INVALID:')) throw new FlowFailure(`[-] [FAIL-CLOSED] Issue #${issueId} 的影响分级非法: ${issueImpactRaw.slice(8)}（只接受 R0|R1|R2）。`);
  if (impact && issueImpactRaw && impact !== issueImpactRaw && require('../domain/impact-policy').compareImpactLevel(impact, issueImpactRaw) < 0) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] --impact ${impact} 低于 Issue #${issueId} 声明的 ${issueImpactRaw}：不能降级。\n    💡 若确实需要下调，先修正 Issue 正文的分级（ADR-0023：Issue 是分级的事实来源）。`);
  }
  if (!impact) impact = issueImpactRaw || 'R1';
  if (impact === 'R0' && (initGoal || execute)) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] impact:R0 不建 Goal、不跑 check（ADR-0023）；但仍需在 fix/issue-${issueId} 分支上开 PR 并标记 loopx-impact 走 Gate2（禁止直推 main），因此不接受 --init-goal/--execute。`);
  }
  ctx.out(`    Issue 标题: ${COLOR.bold}${issueTitle || '<unknown>'}${COLOR.nc} | Repo: ${COLOR.bold}${repoLabel || 'unknown'}${COLOR.nc}\n`);
  if (!['confirmed', 'planned', 'missing', 'blocked'].includes(repro)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --reproduction ${repro}（只接受 confirmed|planned|missing|blocked）`);
  if (!['bounded', 'uncertain', 'oversized'].includes(scope)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --scope ${scope}（只接受 bounded|uncertain|oversized）`);
  if (!['none', 'clarification', 'diagnosis'].includes(commentValue)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --comment-value ${commentValue}（只接受 none|clarification|diagnosis）`);
  if (contextJson && contextJson !== '-' && !fs.existsSync(contextJson)) throw new FlowFailure(`[-] [FAIL-CLOSED] --repository-context-json 指向的文件不存在: ${contextJson}`);
  if (!reproLabel && (repro === 'confirmed' || repro === 'planned')) { reproLabel = `issue-${issueId}-repro`; ctx.out(`    ${COLOR.yellow}[i] 未提供 --reproduction-label，使用公开安全的默认标签: ${reproLabel}${COLOR.nc}\n`); }
  if (!validationLabel) { validationLabel = 'npm-run-test'; ctx.out(`    ${COLOR.yellow}[i] 未提供 --validation-label，使用默认验证面标签: ${validationLabel}${COLOR.nc}\n`); }
  ctx.out(`    影响分级: ${COLOR.bold}impact:${impact}${COLOR.nc} | 观察量: reproduction=${repro} | scope=${scope}\n`);
  ctx.out(`${COLOR.blue}==> 调用 LoopX issue-fix feasibility 执行因果路由裁决...${COLOR.nc}\n`);
  const feasArgs = ['issue-fix', 'feasibility', '--repo', repoLabel, '--issue-ref', issueId, '--reproduction-status', repro, '--scope-class', scope, '--format', 'json'];
  if (reproLabel) feasArgs.push('--reproduction-label', reproLabel);
  if (validationLabel) feasArgs.push('--validation-label', validationLabel);
  if (commentValue !== 'none') feasArgs.push('--comment-value', commentValue);
  if (contextJson) feasArgs.push('--repository-context-json', contextJson);
  const feas = ctx.readLoopxJson('issue-fix.feasibility', feasArgs, { parseFailure: true });
  if (feas.advisory) ctx.errt(`[WARN] issue-fix.feasibility schema 协商: ${feas.advisory}`);
  const feasPayload = feas.payload;
  const decision = feasPayload && feasPayload.decision && typeof feasPayload.decision === 'object' ? feasPayload.decision : {};
  if (!decision.route) {
    if (feas.diagnostic) ctx.errt(feas.diagnostic);
    throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX 缺陷可行性裁决失败: Issue #${issueId} 无法获取因果路由，操作已阻断。\n${feas.raw || feas.stderr}`);
  }
  const route = String(decision.route || '');
  const reasonCodes = Array.isArray(decision.reason_codes) ? decision.reason_codes.join(', ') : '';
  if (!route) throw new FlowFailure('[-] [FAIL-CLOSED] LoopX issue-fix feasibility 未输出 decision.route (fix_pr|comment_only|triage_only)，操作已阻断。');
  ctx.out(`    ${COLOR.green}[✓] LoopX 因果路由裁决: ${COLOR.bold}${route}${COLOR.nc}${COLOR.green}${reasonCodes ? ` (${reasonCodes})` : ''}${COLOR.nc}\n`);
  if (route === 'comment_only') { ctx.out(`  - 裁决为 ${COLOR.bold}仅评论响应${COLOR.nc}: 在 GitHub Issue #${issueId} 补充澄清/诊断评论，不启动代码修复。\n`); return 0; }
  if (route === 'triage_only') { ctx.out(`  - 裁决为 ${COLOR.bold}仅分诊处理${COLOR.nc}: 记录分诊结论并更新 Issue 标签，等待更多信息后再评估。\n`); return 0; }
  if (route !== 'fix_pr') throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX 输出未知路由: ${route}，请人工核查。`);
  if (execute || initGoal) {
    const dirty = ctx.git(['status', '--porcelain', '--', '.', ':(exclude).loopx'], { cwd: projectRoot });
    if (dirty.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取工作区状态（git status 失败），不能证明工作区干净，任何 LoopX 写入已阻断。');
    if (dirty.stdout.trim()) throw new FlowFailure(`[-] [FAIL-CLOSED] --init-goal/--execute 要求工作区干净：请先提交或暂存改动。\n${dirty.stdout.trim()}`);
  }
  if (initGoal) {
    if (!goalId) goalId = `issue-${issueId}-goal`;
    if (!issueEnsureGoal(ctx, goalId, issueTitle, goalProjectRoot)) return 1;
  }
  if (execute && !goalId) throw new FlowFailure(`[-] [FAIL-CLOSED] --execute 需要 --goal-id <gid> 或 --init-goal：Issue 修复必须绑定每 Issue Goal。\n    💡 修复: loopx-flow issue ${issueId} --init-goal  或  loopx-flow issue ${issueId} --goal-id issue-${issueId}-goal --execute`);
  if (execute && !initGoal) {
    if (!issueGoalRegistered(ctx, goalId, goalProjectRoot)) throw new FlowFailure(`[-] [FAIL-CLOSED] --execute 绑定的 Goal '${goalId}' 尚未登记。\n    💡 修复: loopx-flow issue ${issueId} --init-goal，或先 loopx bootstrap --project "${goalProjectRoot}" --goal-id ${goalId}`);
    preflightCqQualification(ctx, goalId, 'check');
  }
  const probe = await probeCapabilitiesAsync({ loopxBin: ctx.loopx.available ? ctx.loopx.bin : '', loopxAvailable: ctx.loopx.available, scope: 'issue' });
  const statusOf = (id) => (probe.entries || []).find((e) => e && e.id === id)?.status || '';
  const wpStatus = statusOf('issue-fix.workflow-plan');
  const crbStatus = statusOf('issue-fix.caller-repo-branch');
  if (execute && crbStatus !== 'PASS') throw new FlowFailure(`[-] [FAIL-CLOSED] --execute 需要 LoopX issue-fix caller-repo-branch 能力（当前: ${crbStatus || 'UNKNOWN'}）。`);
  if (wpStatus === 'PASS' || execute) {
    const planArgs = ['issue-fix', 'workflow-plan', '--repo', repoLabel, '--issue-ref', issueId, '--repo-path', projectRoot, '--base-branch', baseBranch, '--issue-branch', issueBranch, '--format', 'json'];
    if (goalId) planArgs.push('--goal-id', goalId, '--project', projectRoot);
    if (validationLabel) planArgs.push('--validation-label', validationLabel);
    if (contextJson) planArgs.push('--repository-context-json', contextJson);
    if (!execute) planArgs.push('--no-write-domain-state');
    const plan = ctx.loopxRun(planArgs);
    if (plan.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX issue-fix workflow-plan 失败，操作已阻断。\n${plan.stdout}${plan.stderr}`);
    ctx.out(`    ${COLOR.green}[✓] workflow-plan 已生成（todo_writeback_preview 仅为规划建议，不等于已写入 Todo）${COLOR.nc}\n`);
    try {
      const payload = JSON.parse(plan.stdout);
      for (const key of ['branch_plan', 'validation_plan', 'next_safe_action', 'ordered_loopx_todo_writeback_preview']) {
        if (payload[key] !== undefined && payload[key] !== null) ctx.out(`    ${key}: ${JSON.stringify(payload[key])}\n`);
      }
    } catch (_) { ctx.out('    [WARN] workflow-plan 输出不是 JSON\n'); }
  } else {
    ctx.out(`    ${COLOR.yellow}[WARN] 当前 loopx 缺少 issue-fix workflow-plan（${wpStatus || 'UNKNOWN'}）；dry-run 跳过计划生成。${COLOR.nc}\n`);
  }
  if (execute) {
    if (!repoLabel) throw new FlowFailure('[-] [FAIL-CLOSED] --execute 需要可解析的 GitHub 仓库标识（gh repo view 失败）。');
    const branch = ctx.loopxRun(['issue-fix', 'caller-repo-branch', '--repo-path', projectRoot, '--repo', repoLabel, '--issue-ref', issueId, '--base-branch', baseBranch, '--issue-branch', issueBranch, '--validation-command', 'npm run test', '--execute', '--format', 'json']);
    if (branch.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX issue-fix caller-repo-branch 失败，未创建修复分支。\n${branch.stdout}${branch.stderr}`);
    try {
      const payload = JSON.parse(branch.stdout);
      ctx.out(`    branch_action: ${payload.branch_action || payload.action || 'unknown'}${payload.issue_branch || payload.branch ? ` | issue_branch: ${payload.issue_branch || payload.branch}` : ''}\n`);
    } catch (_) {}
    ctx.out(`    ${COLOR.green}[✓] 修复分支已就绪: ${COLOR.bold}${issueBranch}${COLOR.nc}\n`);
  }
  ctx.out(`  - 裁决为 ${COLOR.bold}Issue 修复管线${COLOR.nc}: 复现测试先 FAIL (tests/unit/issues/issue-${issueId}.test.js) → 修复 → 四门禁 → check → PR → Gate2。Impact=${COLOR.bold}${impact}${COLOR.nc}\n`);
  if (impact === 'R0') {
    if (goalId) ctx.out(`    ${COLOR.yellow}[WARN] impact:R0 不使用 Goal ${goalId}（ADR-0023）。${COLOR.nc}\n`);
    ctx.out(`  - impact:R0（纯文档/隔离配置）按 ADR-0023 不建 Goal、不跑 check；但仍在 fix/issue-${issueId} 分支上开 PR，禁止直推 main，Gate2 仍是必需项：\n`);
    ctx.out(`  1. git checkout -b fix/issue-${issueId} 并完成文档改动\n  2. loopx-flow pr create --issue ${issueId} --impact R0\n  3. loopx-flow review <pr_id>\n  4. loopx-flow release-approve <pr_id> --prepare（Owner 发布 gate=2 评论后 merge）\n`);
  } else if (goalId) {
    ctx.out(`${COLOR.blue}下一步:${COLOR.nc}\n  1. loopx-flow check --goal-id ${goalId}\n  2. loopx-flow pr create --issue ${issueId} --goal-id ${goalId} --impact ${impact}\n  3. loopx-flow review <pr_id>\n  4. loopx-flow release-approve <pr_id> --prepare\n  5. loopx-flow merge <pr_id> --goal-id ${goalId}\n`);
  } else {
    ctx.out(`  首次接入: loopx-flow issue ${issueId} --init-goal（创建 issue-${issueId}-goal）\n  或指定既有 Goal: loopx-flow issue ${issueId} --goal-id <gid>\n`);
  }
  return 0;
}

/** 向后兼容别名：Goal 登记读回已收敛到 `lib/goal-registry.js`（`issue`/`merge` 与 doctor 同源，含 global registry）。 */
const issueGoalRegistered = isGoalRegistered;

/** @param {any} ctx @param {string} gid @param {string} title @param {string} projectRoot */
function issueEnsureGoal(ctx, gid, title, projectRoot) {
  ctx.requireGoalProjectRoot();
  const goalId = normalizeIssueGoalId(gid);
  const existing = findRegisteredGoal(ctx, goalId, projectRoot);
  if (existing) {
    const rawIds = [existing.goal && existing.goal.id, existing.goal && existing.goal.goal_id]
      .filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
    if (!rawIds.includes(goalId)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: registry 中仅存在非规范前导零 Goal ${rawIds.join('/')}；请先迁移为 ${goalId} 后重跑，禁止跳过 bootstrap 后以另一 ID 配置。`);
    }
    ctx.out(`    ${COLOR.yellow}[i] Goal ${goalId} 已登记，跳过 bootstrap${COLOR.nc}\n`);
  } else {
    ctx.out(`${COLOR.blue}==> 初始化每 Issue Goal: ${goalId}${COLOR.nc}\n`);
    const stateFile = `.loopx/goals/${goalId}/ACTIVE_GOAL_STATE.md`;
    const b = ctx.loopxBootstrap(['bootstrap', '--project', projectRoot, '--goal-id', goalId, '--display-name', `Issue fix: ${title || goalId}`, '--state-file', stateFile]);
    if (b.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] Goal bootstrap 失败: ${goalId}`);
    ctx.bindRegistry();
  }
  const cfg = ctx.loopxRun(['configure-goal', '--goal-id', goalId, '--change-quality-enabled', '--change-quality-strict-receipt', '--execute']);
  if (cfg.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] configure-goal 失败: ${goalId}（无法启用 change-quality 严格收据）`);
  ctx.out(`    ${COLOR.green}[✓] Goal ${goalId} 已启用 change-quality 严格收据${COLOR.nc}\n`);
  return true;
}

module.exports = { cmdIssue, issueGoalRegistered, issueEnsureGoal };
