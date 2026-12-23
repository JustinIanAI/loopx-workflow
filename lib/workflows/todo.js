// @ts-check
'use strict';

/**
 * Managed Todo commands and write-scope guards (`todo list|claim|done|plan`).
 */
const fs = require('node:fs');
const path = require('node:path');
const { FlowFailure, COLOR } = require('./runtime');
const helpers = require('./todo-helpers');
const { buildCheckVerdict, matchScopes, checkSliceSubset } = require('../write-scope-guard');
const { verifyContractSpec } = require('../contract-spec'), { resolveFeatureIdentity } = require('../feature-identity');
const { verifyContractStage } = require('./approve');
const binding = require('../contract-binding');

/** @param {any} ctx @param {string} goalId */
async function resolveClaimOwner(ctx, goalId) {
  const dir = ctx.runDir('todo-claim');
  const pages = path.join(dir, 'agents');
  fs.mkdirSync(pages, { recursive: true });
  const seen = new Set();
  let cursor = '';
  for (let index = 1; index <= 128; index += 1) {
    const args = ['--format', 'json', 'agent-directory', '--goal-id', goalId];
    if (cursor) args.push('--cursor', cursor);
    const r = ctx.readLoopxJson('agent-directory', args);
    if (r.status !== 0) {
      if (r.diagnostic) ctx.errt(r.diagnostic);
      ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 无法读取 Goal ${goalId} 的已注册 Agent 身份，已阻断租约申领。${COLOR.nc}`);
      if (r.stderr) ctx.errt(r.stderr);
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    }
    const pageFile = path.join(pages, `page-${String(index).padStart(3, '0')}.json`);
    fs.writeFileSync(pageFile, JSON.stringify(r.payload));
    const meta = helpers.agentDirPageMeta(pageFile);
    if (meta === 'END' || meta === 'GOAL_MISSING') break;
    if (!meta.startsWith('NEXT ')) {
      ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 无法读取 Goal ${goalId} 的已注册 Agent 身份，已阻断租约申领。${COLOR.nc}`);
      if (r.diagnostic) ctx.errt(r.diagnostic);
      if (r.status !== 0) ctx.errt(`${COLOR.yellow}    修复: loopx --format json agent-directory --goal-id ${goalId}${COLOR.nc}`);
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    }
    const next = meta.slice(5);
    if (seen.has(next)) {
      ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] Goal ${goalId} 的 agent-directory 游标重复，已停止翻页并阻断租约申领。${COLOR.nc}`);
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    }
    if (!next || next === cursor) {
      ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] Goal ${goalId} 的 agent-directory 游标没有前进，已阻断租约申领。${COLOR.nc}`);
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    }
    seen.add(next);
    cursor = next;
  }
  helpers.resolveAgentDirPages(pages, ctx.env.LOOPX_AGENT_ID || '');
  const read = (name) => { try { return fs.readFileSync(path.join(pages, name), 'utf8').trim(); } catch (_) { return ''; } };
  const verdict = read('verdict');
  const owner = read('owner');
  const envId = read('env_id');
  const known = read('registered').split('\n').filter(Boolean).join(' ');
  fs.rmSync(dir, { recursive: true, force: true });
  if (verdict === 'OK' && owner) return owner;
  if (verdict === 'MISSING') {
    ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] Goal ${goalId} 尚未注册 Agent 身份，已阻断租约申领。${COLOR.nc}`);
    ctx.errt(`${COLOR.yellow}    修复: loopx --format json register-agent --goal-id ${goalId} --agent-id <registered-agent-id> --execute${COLOR.nc}`);
    return null;
  }
  if (verdict === 'GOAL_MISSING') {
    ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] Goal ${goalId} 不在 LoopX registry 中，无法解析已注册 Agent，已阻断租约申领。${COLOR.nc}`);
    return null;
  }
  if (verdict === 'AMBIGUOUS') {
    ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] Goal ${goalId} 有多个已注册 Agent，未设置唯一的 LOOPX_AGENT_ID，已阻断租约申领。${COLOR.nc}`);
    if (known) ctx.errt(`${COLOR.yellow}    已注册: ${known}${COLOR.nc}`);
    return null;
  }
  if (verdict === 'UNREGISTERED') {
    ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 当前 Agent 身份 ${envId} 尚未在 Goal ${goalId} 注册，已阻断租约申领。${COLOR.nc}`);
    if (known) ctx.errt(`${COLOR.yellow}    该 Goal 已注册: ${known}${COLOR.nc}`);
    ctx.errt(`${COLOR.yellow}    修复: loopx --format json register-agent --goal-id ${goalId} --agent-id ${envId} --execute${COLOR.nc}`);
    return null;
  }
  ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 无法读取 Goal ${goalId} 的已注册 Agent 身份，已阻断租约申领。${COLOR.nc}`);
  if (verdict === 'LOOKUP_FAILED') ctx.errt(`${COLOR.yellow}    agent-directory 在翻页结束后仍少于 registered_agent_count，编排器不会把残页判成缺失或歧义。${COLOR.nc}`);
  return null;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdTodo(ctx, argv) {
  const sub = argv[0] || 'list';
  const rest = argv.slice(1);
  if (!ctx.loopx.available) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法调度 LoopX 原生控制面命令。${COLOR.nc}`);
  if (sub === 'list') {
    const r = ctx.loopxRun(['todo', 'list', ...rest]);
    if (r.stdout) ctx.out(r.stdout);
    if (r.stderr) ctx.errt(r.stderr);
    return r.status;
  }
  if (sub === 'sync') {
    throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] todo sync 已按 ADR-0030 决策 5 退役（delete-first）。${COLOR.nc}\n💡 为什么阻断？Story 机械注入已废除；Todo 必须在 Goal 上下文中动态规划并经原生 CLI 产生。\n🛠️ 替代路径: 先执行 loopx-flow todo plan <feature> 获取规划检查点，再使用原生 loopx todo add ... 创建受管 Todo。`, 2);
  }
  if (sub === 'plan') return todoPlan(ctx, rest);
  if (sub === 'project') return helpers.cmdTodoProject(ctx, rest);
  if (sub === 'claim' || sub === 'done') return todoLease(ctx, sub, rest);
  const r = ctx.loopxRun(['todo', sub, ...rest]);
  if (r.stdout) ctx.out(r.stdout);
  if (r.stderr) ctx.errt(r.stderr);
  return r.status;
}

/** @param {any} ctx @param {string[]} argv */
async function todoPlan(ctx, argv) {
  let feature = '';
  let goalId = '';
  let agentId = '';
  let planText = '';
  let formatJson = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--feature') feature = argv[++i] || '';
    else if (a === '--goal-id') goalId = argv[++i] || '';
    else if (a === '--agent-id') agentId = argv[++i] || '';
    else if (a === '--text') planText = argv[++i] || '';
    else if (a === '--json') formatJson = true;
    else if (a.startsWith('--')) throw new FlowFailure(`[-] [FAIL-CLOSED] todo plan 未知参数: ${a}`, 2);
    else if (!feature) feature = a;
    else throw new FlowFailure(`[-] [FAIL-CLOSED] todo plan 只接受一个 <feature>，多余参数: ${a}`, 2);
  }
  if (!feature) feature = ctx.featureFromBranch();
  if (!feature) throw new FlowFailure('[-] [FAIL-CLOSED] todo plan 无法解析 Feature 身份：请指定 <feature> 或检出 feature/<name>[/<slice>] 分支。', 2);
  const contract = path.join(ctx.featurePath(feature), '04-contract.md');
  const stories = path.join(ctx.featurePath(feature), '03-stories.md');
  if (!fs.existsSync(contract)) throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到契约文件: ${contract}`);
  const contractText = fs.readFileSync(contract, 'utf8');
  const spec = verifyContractSpec({ contractText, storiesText: fs.existsSync(stories) ? fs.readFileSync(stories, 'utf8') : '', hasStoriesFile: fs.existsSync(stories) });
  const specJson = JSON.stringify(spec);
  const goalIdent = resolveFeatureIdentity({ cliFeature: feature, cliGoalId: goalId, branch: ctx.branch(), contractText, registryPath: ctx.registryPath, projectRoot: ctx.projectRoot || ctx.goalProjectRoot || '', mode: 'read' });
  if (!goalIdent.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] todo plan Goal 身份解析失败 (${/** @type {any} */ (goalIdent).code}): ${/** @type {any} */ (goalIdent).message}`);
  goalId = goalIdent.goal_id;
  const cap = await ctx.loopx.requireCapabilities('todo');
  if (!cap.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] todo plan 需要 todo.plan / todo.lease / todo.user_gate 能力；当前 LoopX CLI 不满足。${COLOR.nc}\n${cap.diagnostic}`);
  const savedOut = ctx.stdout;
  const savedErr = ctx.stderr;
  ctx.stdout = () => {};
  ctx.stderr = () => {};
  const gate = verifyContractStage(ctx, feature, { capture: true, mode: 'read', goalId });
  ctx.stdout = savedOut;
  ctx.stderr = savedErr;
  if (!gate.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] todo plan 需要 Gate1 已冻结且指纹一致的契约；先执行: loopx-flow approve contract ${feature}${COLOR.nc}`);
  if (agentId) {
    const saved = ctx.env.LOOPX_AGENT_ID;
    ctx.env.LOOPX_AGENT_ID = agentId;
    const owner = await resolveClaimOwner(ctx, goalId);
    if (saved === undefined) delete ctx.env.LOOPX_AGENT_ID; else ctx.env.LOOPX_AGENT_ID = saved;
    if (!owner) return 1;
    agentId = owner;
  } else {
    agentId = await resolveClaimOwner(ctx, goalId);
    if (!agentId) return 1;
  }
  if (!planText) planText = `Plan execution todos for feature ${feature} under frozen contract`;
  const plan = ctx.readLoopxJson('todo.plan', ['--format', 'json', 'todo', 'plan', '--goal-id', goalId, '--agent-id', agentId, '--text', planText]);
  if (plan.status !== 0 || !plan.payload) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 原生 loopx todo plan 调用失败或返回契约不匹配（期望 schema_version=loopx_task_planning_v0）。${COLOR.nc}\n${plan.raw || plan.stderr}`);
  const contractSha = ctx.sha256File(contract);
  const remote = String(ctx.git(['remote', 'get-url', 'origin']).stdout || '').trim();
  const taskRepo = helpers.taskRepositoryFromRemote(remote);
  const summary = {
    ok: true,
    read_only: true,
    feature,
    goal_id: goalId,
    agent_id: agentId,
    contract_sha: contractSha,
    task_domain: 'code',
    task_repository: taskRepo || null,
    contract_summary: {
      zero_story: Boolean(spec.zero_story),
      story_ids: Array.isArray(spec.story_ids) ? spec.story_ids : [],
      allowed_write_scopes: Array.isArray(spec.allowed_write_scopes) ? spec.allowed_write_scopes : [],
    },
    loopx_plan: plan.payload,
  };
  if (formatJson) { ctx.out(JSON.stringify(summary, null, 2) + '\n'); return 0; }
  const planPayload = plan.payload;
  const existing = Array.isArray(planPayload.existing_todos) ? planPayload.existing_todos.length : 0;
  const runnable = Array.isArray(planPayload.runnable_todo_ids) ? planPayload.runnable_todo_ids.length : 0;
  const blocking = Array.isArray(planPayload.blocking_todo_ids) ? planPayload.blocking_todo_ids.length : 0;
  const scopes = summary.contract_summary.allowed_write_scopes;
  const storyIds = summary.contract_summary.story_ids;
  ctx.out('[✓] todo plan 只读检查点完成（零 Todo 写入）\n');
  ctx.out(`    Feature        : ${feature}\n    Goal           : ${goalId}\n    Agent          : ${agentId}\n    Contract SHA   : ${contractSha}\n`);
  ctx.out(`    Stories        : ${storyIds.length ? storyIds.join(', ') : '(0 Story / Technical Requirement)'}\n`);
  ctx.out(`    Write Scopes   : ${scopes.length ? scopes.join(', ') : '(未声明)'}\n`);
  ctx.out(`    Task Repository: ${taskRepo || '(未解析到 origin remote)'}\n`);
  ctx.out(`    LoopX Frontier : existing=${existing}, runnable=${runnable}, blocking=${blocking}, input_digest=${planPayload.input_digest || ''}\n`);
  ctx.out(`    下一步         : 使用原生 loopx todo add --goal-id ${goalId} --role agent --task-domain code${taskRepo ? ` --task-repository ${taskRepo}` : ''} --required-write-scope <glob> --text '<task>' 创建受管 Todo。\n`);
  return 0;
}

/** @param {any} ctx @param {string} mode @param {string[]} argv */
async function todoLease(ctx, mode, argv) {
  const cap = await ctx.loopx.requireCapabilities('todo');
  if (!cap.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 能力探针未通过（受管 todo 签名），todo ${mode} 已阻断。${COLOR.nc}\n${cap.diagnostic}`);
  let todoId = '';
  let goalId = '';
  let agentId = '';
  let claimOperationId = '';
  let evidence = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--goal-id') goalId = argv[++i] || '';
    else if (a === '--owner' || a === '--agent-id') agentId = argv[++i] || '';
    else if (a === '--claim-operation-id') claimOperationId = argv[++i] || '';
    else if (a === '--evidence') evidence = argv[++i] || '';
    else if (a.startsWith('--idempotency-key')) throw new FlowFailure('[-] [FAIL-CLOSED] --idempotency-key 已随 ADR-0015 退役；请使用受管 todo claim/complete。');
    else if (!todoId) todoId = a;
  }
  if (!todoId) throw new FlowFailure('[-] 错误: 请指定 Todo ID，例如: loopx-flow todo claim todo_ab12cd34ef56');
  if (!goalId) {
    const resolved = ctx.resolveGoalId();
    if (!resolved.ok) throw new FlowFailure('[-] [FAIL-CLOSED] 无法推导 Goal ID: 当前分支非 feature/* 且未显式传入 --goal-id。');
    goalId = resolved.goalId;
  }
  const cachePath = claimCachePath(ctx, goalId, todoId);
  const registryPath = helpers.canonicalPath(ctx.registryPath);
  if (mode === 'claim') {
    ctx.out(`${COLOR.blue}==> [受管 Todo] 正在认领: ${todoId} @ ${goalId} ...${COLOR.nc}\n`);
    const owner = agentId
      ? await (async () => { const saved = ctx.env.LOOPX_AGENT_ID; ctx.env.LOOPX_AGENT_ID = agentId; const x = await resolveClaimOwner(ctx, goalId); if (saved === undefined) delete ctx.env.LOOPX_AGENT_ID; else ctx.env.LOOPX_AGENT_ID = saved; return x; })()
      : await resolveClaimOwner(ctx, goalId);
    if (!owner) return 1;
    const claim = ctx.readLoopxJson('todo.claim', ['--format', 'json', 'todo', 'claim', '--goal-id', goalId, '--todo-id', todoId, '--agent-id', owner, '--claimed-by', owner]);
    if (claim.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] 受管 Todo 认领失败: LoopX 拒绝了 todo claim（或载荷 schema_version 不在白名单），操作已阻断。\n${claim.raw || claim.stderr}`);
    const meta = helpers.parseClaimResult(claim.raw);
    if (!meta.startsWith('ok\t')) throw new FlowFailure(`[-] [FAIL-CLOSED] ${meta.replace(/^bad\t/, '').trim()}`);
    const [, op, handoff] = meta.split('\t');
    if (!cachePath) throw new FlowFailure('[-] [FAIL-CLOSED] Goal/Todo ID 含路径分隔符，拒绝写入 claim 凭证缓存。');
    const baseline = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
    if (helpers.writeClaimCache(cachePath, [op, goalId, todoId, owner, registryPath, handoff.trim(), baseline]) !== 0) {
      throw new FlowFailure('[-] [FAIL-CLOSED] claim_operation_id 凭证缓存写入失败，拒绝放行。');
    }
    ctx.out(claim.raw + '\n');
    ctx.out(`${COLOR.green}[✓] 受管 Todo 已认领 (CLAIMED): ${todoId} (handoff_mode=${handoff.trim()})${COLOR.nc}\n`);
    return 0;
  }
  if (!agentId) {
    agentId = await resolveClaimOwner(ctx, goalId);
    if (!agentId) return 1;
  }
  const inspect = ctx.readLoopxJson('task-lease.inspect', ['--format', 'json', 'task-lease', 'inspect', '--goal-id', goalId, '--todo-id', todoId]);
  if (inspect.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 Todo ${todoId} 的租约状态，拒绝变更 Todo 状态。\n${inspect.raw || inspect.stderr}`);
  const todo = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--todo-id', todoId]);
  if (todo.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 Todo ${todoId} 的当前状态，拒绝变更。\n${todo.raw || todo.stderr}`);
  const obs = helpers.parseObservation(inspect.raw, todo.raw);
  if (!obs.startsWith('ok|')) throw new FlowFailure(`[-] [FAIL-CLOSED] ${obs.replace(/^bad\t/, '').trim()}`);
  const parts = obs.trim().split('|');
  const currentMode = parts[1] || '';
  let claimOp = claimOperationId;
  let claimSource = claimOp ? 'explicit' : '';
  let cacheReason = '';
  if (!claimOp && cachePath) {
    const meta = helpers.readClaimCache(cachePath, {
      CACHE_GOAL_ID: goalId, CACHE_TODO_ID: todoId, CACHE_AGENT_ID: agentId,
      CACHE_REGISTRY_PATH: registryPath, CACHE_HANDOFF_MODE: currentMode,
    });
    const [status, value] = meta.split('\t');
    if (status === 'ok') { claimOp = value.trim(); claimSource = 'cache'; }
    else cacheReason = value || '';
  }
  if (!claimOp) {
    const leaseStatus = parts[3] || '';
    const leaseOwner = parts[4] || '';
    const leaseExpires = parts[5] || '';
    const todoStatus = parts[6] || '';
    const todoClaimed = parts[7] || '';
    let sameOwner = false;
    let reason = '无法确认有效且同 Owner 的 claim receipt；不得静默重新 claim。';
    if (currentMode === 'soft_claim') {
      if (todoStatus === 'open' && todoClaimed === agentId) sameOwner = true;
      else reason = `Todo 当前未处于 ${agentId} 的活跃认领态 (status=${todoStatus || 'unknown'}, claimed_by=${todoClaimed || 'none'})。`;
    } else if (currentMode === 'hard_lease') {
      if (leaseStatus === 'active' && leaseOwner === agentId && parts[2] === 'true') sameOwner = true;
      else reason = `无法确认有效且同 Owner 的活动租约 (active=${parts[2]}, lease_status=${leaseStatus || 'none'}, owner=${leaseOwner || 'none'})。`;
    }
    if (!sameOwner) {
      let q1Code = 'claim_receipt_unavailable';
      let q1Action = 'claim_task';
      if (todoStatus === 'deferred') { q1Code = 'todo_not_open'; q1Action = 'reopen_todo'; }
      else if (leaseStatus === 'released') q1Code = 'lease_released';
      else if (leaseStatus === 'active' && leaseOwner && leaseOwner !== agentId) { q1Code = 'owner_conflicts_with_claim'; q1Action = 'reconcile_lease_owner'; }
      else if (leaseStatus === 'active' && leaseExpires && Date.parse(leaseExpires) < Date.now()) q1Code = 'lease_expired';
      const q1 = helpers.emitQ1Failure({
        Q1_CODE: q1Code, Q1_ACTION: q1Action, Q1_REASON: reason,
        Q1_NEXT: `核对现状后显式重跑: loopx-flow todo claim ${todoId} --goal-id ${goalId}`,
        Q1_GOAL_ID: goalId, Q1_TODO_ID: todoId, Q1_OWNER: agentId,
        INSPECT_RAW: inspect.raw, TODO_RAW: todo.raw,
      });
      ctx.out(q1);
      throw new FlowFailure(`[-] [FAIL-CLOSED] ${reason}\n    LoopX recovery: action=${q1Action}\n    恢复指引: 核对现状后显式重跑: loopx-flow todo claim ${todoId} --goal-id ${goalId}`);
    }
    ctx.errt(`${COLOR.yellow}[i] ${cacheReason || '凭证缓存不可用'}；租约有效且同 Owner，按 Q1 分流 A 自动补领 receipt。${COLOR.nc}`);
    const reclaim = ctx.readLoopxJson('todo.claim', ['--format', 'json', 'todo', 'claim', '--goal-id', goalId, '--todo-id', todoId, '--agent-id', agentId, '--claimed-by', agentId]);
    if (reclaim.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] Q1 分流 A 自动补领失败: LoopX 拒绝了 todo claim（或载荷 schema_version 不在白名单）。\n${reclaim.raw || reclaim.stderr}`);
    const meta = helpers.parseClaimResult(reclaim.raw);
    if (!meta.startsWith('ok\t')) throw new FlowFailure(`[-] [FAIL-CLOSED] ${meta.replace(/^bad\t/, '').trim()}`);
    const [, op, handoff] = meta.split('\t');
    const baseline = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
    if (!cachePath || helpers.writeClaimCache(cachePath, [op, goalId, todoId, agentId, registryPath, handoff.trim(), baseline]) !== 0) {
      throw new FlowFailure('[-] [FAIL-CLOSED] 自动补领后的凭证缓存写入失败，拒绝放行。');
    }
    claimOp = op;
    claimSource = 'reclaimed';
  }
  doneScopeGuard(ctx, goalId, todoId);
  ctx.out(`${COLOR.blue}==> [受管 Todo] 正在完成: ${todoId} @ ${goalId} (owner=${agentId}, claim=${claimSource})...${COLOR.nc}\n`);
  const completeArgs = ['--format', 'json', 'todo', 'complete', '--goal-id', goalId, '--todo-id', todoId, '--agent-id', agentId, '--claim-operation-id', claimOp];
  if (evidence) completeArgs.push('--evidence', evidence);
  const complete = ctx.readLoopxJson('todo.complete', completeArgs);
  if (complete.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] Todo 完成回写失败: ${todoId}；LoopX 拒绝语义为唯一权威，未自动重新 claim。\n${complete.raw || complete.stderr}`);
  const meta = helpers.parseCompleteResult(complete.raw);
  if (!String(meta).trim().startsWith('ok')) throw new FlowFailure(`[-] [FAIL-CLOSED] ${meta.replace(/^bad\t/, '').trim()}`);
  if (cachePath) fs.rmSync(cachePath, { force: true });
  ctx.out(complete.raw + '\n');
  ctx.out(`${COLOR.green}[✓] Todo 已完成且受管租约已原子释放 (DONE): ${todoId}${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string} goalId @param {string} todoId */
function claimCachePath(ctx, goalId, todoId) {
  if (!goalId || !todoId) return '';
  if (/^\.\.?$|[/\n\r]/.test(goalId) || /^\.\.?$|[/\n\r]/.test(todoId)) return '';
  return path.join(ctx.tmpDir, 'claims', `${goalId}--${todoId}.json`);
}

/**
 * @param {any} ctx @param {string} feature @param {string} baseRef @param {string} sliceScopes
 * @param {{ sliceId?: string, prRole?: string, branch?: string, prMeta?: any, goalId?: string, gateMetadata?: any }} [opts]
 */
function checkScopeGuard(ctx, feature, baseRef, sliceScopes = '', opts = {}) {
  const contract = path.join(ctx.featurePath(feature), '04-contract.md');
  // Resolve the binding before any missing-file shortcut: a strict implementation
  // branch may commit a deletion of 04-contract.md, which must still run the
  // frozen-anchor immutable lock (SLICE_ANCHOR_MODIFIED) and cross-slice checks.
  const live = binding.resolveLiveBinding({
    repoRoot: ctx.projectRoot,
    feature,
    branch: opts.branch || (typeof ctx.branch === 'function' ? ctx.branch() : ''),
    cliSlice: opts.sliceId || '',
    cliRole: opts.prRole || '',
    prMeta: opts.prMeta || null,
    goalId: opts.goalId || '',
    registryPath: ctx.registryPath || '',
    ctx,
    gateMetadata: opts.gateMetadata || null,
  });
  const sel = live.selection;
  if (!sel.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] ${sel.code}: ${sel.message}`);
  // Only legacy features without an applicable contract keep the historical
  // no-op; strict mode always enforces selector + lock + scope checks.
  if (!sel.strictScope && !fs.existsSync(contract)) return true;
  const mergeBase = String(ctx.git(['merge-base', baseRef, 'HEAD']).stdout || '').trim();
  if (!mergeBase) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法计算 ${baseRef} 与 HEAD 的 merge-base。`);
  const paths = String(ctx.git(['diff', '--name-only', mergeBase, 'HEAD', '--']).stdout || '').split('\n').filter(Boolean);
  let contractText = '';
  try { contractText = binding.readScopeContractText(ctx.projectRoot, feature, sel); } catch (err) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] SLICE_ANCHOR_UNVERIFIED: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (sel.strictScope) {
    const lock = binding.checkFrozenAnchorImmutability({
      repoRoot: ctx.projectRoot,
      feature,
      approvedBaseRevision: sel.approvedBaseRevision,
      frozenAnchorDigests: live.trusted.frozenAnchorDigests,
      useWorktree: true,
    });
    if (!lock.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] ${lock.message}`);
  }
  const verdict = buildCheckVerdict({
    feature,
    contractText,
    repoRoot: ctx.projectRoot,
    sliceScopes: String(sliceScopes || '').split(',').map((s) => s.trim()).filter(Boolean),
    changedPaths: paths,
    strictScope: sel.strictScope === true,
  });
  if (verdict.skipped) { ctx.errt(`[!] WARN ${verdict.message || '跳过写范围核验'}`); return true; }
  if (!verdict.ok) {
    const lines = [];
    if (verdict.message) lines.push(`[-] [FAILED] ${verdict.message}`);
    for (const v of verdict.slice_violations || []) lines.push(`    - Slice 越出契约 Allowed Write Scope: ${v}`);
    for (const v of verdict.path_violations || []) lines.push(`    - 越界: ${v}`);
    throw new FlowFailure(lines.join('\n'));
  }
  ctx.out(`${COLOR.green}[✓] 写范围核验通过（${verdict.source}; ${sel.source}）${COLOR.nc}\n`);
  return true;
}

/** @param {any} ctx @param {string} goalId @param {string} todoId */
function doneScopeGuard(ctx, goalId, todoId) {
  const cache = claimCachePath(ctx, goalId, todoId);
  if (!cache || !fs.existsSync(cache)) {
    // agent Todo without a claim baseline cannot prove a single-task delta.
    const scope = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--todo-id', todoId]);
    const info = scope.status === 0 ? helpers.todoScopeInfo(scope.raw, todoId) : '';
    if (info.startsWith('agent|')) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] agent Todo ${todoId} 缺少 claim 凭证（无 baseline_head），无法核验单任务增量。\n🛠️ 修复指令: 先 loopx-flow todo claim ${todoId} --goal-id ${goalId}（幂等）记录基线，再 done。`);
    }
    return true;
  }
  let baseline = '';
  try { baseline = JSON.parse(fs.readFileSync(cache, 'utf8')).baseline_head || ''; } catch (_) {}
  if (!baseline) throw new FlowFailure(`[-] [FAIL-CLOSED] claim 凭证缺少 baseline_head，无法核验单任务增量。\n🛠️ 修复指令: 重跑 loopx-flow todo claim ${todoId} --goal-id ${goalId}（幂等）记录基线后再 done。`);
  const scope = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--todo-id', todoId]);
  const info = scope.status === 0 ? helpers.todoScopeInfo(scope.raw, todoId) : '';
  if (!info) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 Todo ${todoId} 的投影（role/required_write_scopes）。`);
  const [role, scopeCsv = ''] = info.split('|');
  if (role !== 'agent') { ctx.errt(`${COLOR.blue}[i] Todo ${todoId} 为 ${role} 角色（无写范围语义），跳过单任务写范围守卫。${COLOR.nc}`); return true; }
  if (!scopeCsv) throw new FlowFailure(`[-] [FAIL-CLOSED] agent Todo ${todoId} 未声明 required_write_scopes，无法核验单任务增量（不得 fail-open）。\n🛠️ 修复指令: 先执行 loopx-flow todo plan <feature> 规划，再用原生 loopx todo add --required-write-scope <glob> 创建带写范围的 Todo（或补齐写范围后重试）。`);
  const tracked = String(ctx.git(['diff', '--name-only', baseline, '--']).stdout || '');
  const untracked = String(ctx.git(['ls-files', '--others', '--exclude-standard']).stdout || '');
  const paths = `${tracked}\n${untracked}`.split('\n').filter(Boolean);
  const m = matchScopes(paths, scopeCsv.split(',').map((s) => s.trim()).filter(Boolean));
  if (!m.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 单任务增量越界（越出 required_write_scopes）: ${m.violations.join(', ')}`);
  return true;
}

module.exports = { cmdTodo, resolveClaimOwner, checkScopeGuard, doneScopeGuard, claimCachePath };
