// @ts-check
'use strict';

/** Slice 2 native Todo / user_gate idempotent projection. LoopX remains the sole Todo authority. */
const fs = require('node:fs');
const path = require('node:path');
const { FlowFailure } = require('./runtime');
const { verifyContractSpec, extractAcMatrix } = require('../contract-spec');
const { resolveFeatureIdentity } = require('../feature-identity');
const { extractFirstJsonObject } = require('../infra/json');
const PROPOSAL_SCHEMA = 'loopx_planning_batch_proposal_v1';
const TERMINAL = new Set(['done', 'completed', 'closed', 'cancelled', 'canceled', 'archived', 'deferred']);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/;
const J = (/** @type {any} */ v) => JSON.stringify(v, null, 2) + '\n';

/** @param {string} message @param {number} [code] */
function fail(message, code) { throw new FlowFailure(`[-] [FAIL-CLOSED] ${message}`, code); }
/** @param {any} result @param {string} label */
function needResult(result, label) {
  if (result.status !== 0 || !result.payload) fail(`${label}: ${result.raw || result.stderr || result.diagnostic || ''}`);
  return result.payload;
}
/** @param {string|undefined} a @param {string|undefined} b */
const same = (a, b) => String(a || '').trim() === String(b || '').trim();
/** @param {string} url */
function taskRepositoryFromRemote(url) {
  let value = String(url || '').trim();
  const ssh = value.match(/^git@([^:]+):(.+)$/);
  if (ssh) value = `https://${ssh[1]}/${ssh[2]}`;
  const m = value.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/);
  return m ? `git:${m[1]}/${m[2]}` : '';
}
/** @param {string} raw */
function parseClaimResult(raw) {
  /** @type {any} */
  const p = extractFirstJsonObject(raw);
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'bad\tclaim 返回不是可解析 JSON\n';
  if (p.ok !== true) return `bad\tLoopX claim 拒绝: ${p.error_code || 'unknown'}\n`;
  if (p.schema_version !== 'loopx_coordination_todo_claim_result_v0') return `bad\tclaim schema_version 不在白名单: ${p.schema_version || 'missing'}\n`;
  if (typeof p.claim_operation_id !== 'string' || !p.claim_operation_id) return 'bad\tclaim 返回缺少 claim_operation_id\n';
  if (p.handoff_mode !== 'hard_lease' && p.handoff_mode !== 'soft_claim') return `bad\tclaim handoff_mode 未知: ${p.handoff_mode || 'missing'}\n`;
  return `ok\t${p.claim_operation_id}\t${p.handoff_mode}\n`;
}
/** @param {any} ctx @param {string} goalId @param {string} role */
function listTodos(ctx, goalId, role) {
  const r = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', role]);
  if (r.status === 0 && r.payload && Array.isArray(r.payload.todos)) {
    return { ok: true, todos: r.payload.todos, payload: r.payload };
  }
  const raw = String(r.raw || '').trim();
  const err = String(r.stderr || '').trim();
  return { ok: false, unavailable: !raw && !err, todos: [], diagnostic: r.diagnostic || err || raw || '无法读取 todo list' };
}
/** @param {any} todo */
function isTerminalTodo(todo) {
  if (!todo || typeof todo !== 'object') return false;
  if (todo.done === true || todo.archive_state === 'archived' || todo.superseded_by) return true;
  if (TERMINAL.has(String(todo.status || '').toLowerCase())) return true;
  return String(todo.task_class || '') === 'user_gate'
    && ['approve', 'cancel'].includes(String(todo.decision_outcome || '').toLowerCase());
}
/** @param {any} todo */
function isOpenUserGate(todo) {
  return Boolean(todo && todo.task_class === 'user_gate' && !todo.decision_outcome && !isTerminalTodo(todo));
}
/** @param {any} todo */
function scopeKeyOf(todo) {
  return todo && todo.decision_scope ? String(todo.decision_scope.scope_key || '') : '';
}
/** @param {any} todo @param {string} feature @param {1|2} gate @param {string|number} [pr] */
function gateMatches(todo, feature, gate, pr) {
  if (!todo || todo.task_class !== 'user_gate') return false;
  const text = String(todo.text || '');
  const op = String(todo.operation_id || '');
  if (gate === 1) {
    return text.includes(`Gate1 specification authorization: ${feature}`)
      || op.startsWith(`wf-gate:${feature}:gate1:`);
  }
  const featureToken = String(feature).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prToken = String(pr).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const textMatch = new RegExp(`Gate2 release authorization: ${featureToken} PR #${prToken}(?!\\d)`).test(text);
  return textMatch || op.startsWith(`wf-gate:${feature}:gate2:${pr}:`);
}
/** @param {any[]} todos @param {string} feature @param {string} scope */
function staleGate1Rows(todos, feature, scope) {
  return (todos || []).filter((t) => gateMatches(t, feature, 1) && scopeKeyOf(t) !== scope && isOpenUserGate(t));
}
/** @param {any[]} todos @param {string} feature @param {string|number} pr @param {string} scope */
function staleGate2Rows(todos, feature, pr, scope) {
  return (todos || []).filter((t) => gateMatches(t, feature, 2, pr) && scopeKeyOf(t) !== scope && isOpenUserGate(t));
}
/** @param {string[]} argv */
function parseProjectArgs(argv) {
  const out = { feature: '', planFile: '', execute: false, dryRun: false, goalId: '', supersede: /** @type {string[]} */ ([]) };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (['--plan', '--goal-id', '--supersede'].includes(arg)) {
      const value = argv[++i] || '';
      if (!value) fail(`todo project ${arg} 需要参数值`, 2);
      if (arg === '--plan') out.planFile = value;
      else if (arg === '--goal-id') out.goalId = value;
      else out.supersede.push(...value.split(',').map((x) => x.trim()).filter(Boolean));
    } else if (arg === '--execute') out.execute = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg.startsWith('--')) fail(`todo project 未知参数: ${arg}`, 2);
    else if (out.feature) fail(`todo project 只接受一个 <feature>，多余参数: ${arg}`, 2);
    else out.feature = arg;
  }
  if (out.execute && out.dryRun) fail('todo project --execute 与 --dry-run 互斥，不能同时指定。', 2);
  return out;
}
/** @param {any} ctx @param {any} opts */
function loadFrozenContract(ctx, opts) {
  const feature = opts.feature || ctx.featureFromBranch();
  if (!feature) fail('todo project 无法解析 Feature 身份：请指定 <feature> 或检出 feature/<name>[/<slice>] 分支。', 2);
  const file = path.join(ctx.featurePath(feature), '04-contract.md');
  if (!fs.existsSync(file)) fail(`未找到契约文件: ${file}`);
  const contractText = fs.readFileSync(file, 'utf8');
  if (!/Contract-Status.*FROZEN & APPROVED/.test(contractText)) {
    fail(`阶段 4 契约未冻结或未批准: ${file}\n💡 修复指令: 先执行 loopx-flow approve contract ${feature}`);
  }
  const ident = resolveFeatureIdentity({ cliFeature: feature, cliGoalId: opts.goalId, branch: ctx.branch(),
    contractText, registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
  if (!ident.ok) fail(`todo project Goal 身份解析失败 (${ident.code}): ${ident.message}`);
  /** @type {any} */ let registry = null;
  try { registry = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8')); } catch (_) {}
  const goals = registry && Array.isArray(registry.goals) ? registry.goals : [], names = [ident.goal_id, `${feature}-feature`];
  const goal = goals.find((/** @type {any} */ item) => item && names.some((name) => name === String(item.id || item.goal_id || '')));
  if (!goal) fail(`目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: ${ident.goal_id})`);
  const progress = goal.control_plane && goal.control_plane.progress_review ? goal.control_plane.progress_review : goal.progress_review;
  const locked = String((progress && progress.contract_revision) || ''), contractSha = ctx.sha256File(file);
  if (!locked) fail(`契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION)：${ident.goal_id}`);
  if (locked !== contractSha) fail(`契约指纹与 Goal 锁定值不一致 (CONTRACT_TAMPERED): 当前 ${contractSha}，锁定 ${locked}`);
  const stories = path.join(ctx.featurePath(feature), '03-stories.md'), hasStories = fs.existsSync(stories);
  const spec = verifyContractSpec({ contractText, storiesText: hasStories ? fs.readFileSync(stories, 'utf8') : '', hasStoriesFile: hasStories });
  return { feature, goalId: ident.goal_id, contract: file, contractText, contractSha, spec };
}
/** @param {any} raw */
function validateProposal(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`--plan 必须是 JSON 对象（${PROPOSAL_SCHEMA}）。`);
  const errors = [], has = (/** @type {any} */ v) => typeof v === 'string' && Boolean(v.trim());
  if (raw.schema_version !== PROPOSAL_SCHEMA) errors.push(`schema_version 必须为 ${PROPOSAL_SCHEMA}`);
  if (!has(raw.expected_provider_revision)) errors.push('缺少字段: expected_provider_revision');
  const outcome = raw.outcome, o = outcome && typeof outcome === 'object' && !Array.isArray(outcome) ? outcome : null;
  if (!o) errors.push('缺少字段: outcome');
  else {
    if (!has(o.objective)) errors.push('outcome 缺少字段: objective');
    const reqs = Array.isArray(o.requirements) ? o.requirements : [], ids = new Set();
    if (!reqs.length) errors.push('outcome 缺少字段: requirements');
    for (const [i, r] of reqs.entries()) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) { errors.push(`outcome.requirements[${i}] 必须是对象`); continue; }
      if (!has(r.id) || !ID_RE.test(r.id)) errors.push(`outcome.requirements[${i}].id 非法或缺失`);
      else if (ids.has(r.id)) errors.push(`outcome.requirements[${i}].id 重复: ${r.id}`);
      else ids.add(r.id);
      if (!has(r.description)) errors.push(`outcome.requirements[${i}] 缺少字段: description`);
    }
    const src = o.source;
    if (!src || typeof src !== 'object' || Array.isArray(src)) errors.push('outcome 缺少字段: source');
    else if (!has(src.ref) || !ID_RE.test(src.ref) || !has(src.summary)) errors.push('outcome.source.ref/summary 缺失或非法');
  }
  const todos = Array.isArray(raw.todos) ? raw.todos : [];
  if (!todos.length) errors.push('缺少字段: todos');
  else {
    if (todos.length > 64) errors.push('todos 超过 64 项');
    const texts = new Set();
    for (const [i, t] of todos.entries()) {
      if (!t || typeof t !== 'object' || Array.isArray(t)) { errors.push(`todos[${i}] 必须是对象`); continue; }
      if (!has(t.text)) errors.push(`todos[${i}] 缺少字段: text`);
      else if (texts.has(t.text)) errors.push(`todos[${i}].text 重复`);
      else texts.add(t.text);
      if (typeof t.action_kind !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(t.action_kind)) errors.push(`todos[${i}].action_kind 非法或缺失`);
      if (t.priority !== undefined && !/^P[0-4]$/.test(String(t.priority))) errors.push(`todos[${i}].priority 非法`);
    }
  }
  if (errors.length) fail(`--plan 不符合 ${PROPOSAL_SCHEMA}: ${errors.join('; ')}`);
  return { expected_provider_revision: String(raw.expected_provider_revision).trim(), outcome,
    todos: todos.map((/** @type {any} */ t) => ({ text: t.text, action_kind: t.action_kind,
      ...(t.priority ? { priority: String(t.priority) } : {}), ...(t.target_key ? { target_key: String(t.target_key) } : {}) })),
    ...(raw.input_digest ? { input_digest: String(raw.input_digest) } : {}),
    ...(raw.outcome_id ? { outcome_id: String(raw.outcome_id) } : {}),
    ...(raw.operation_id ? { operation_id: String(raw.operation_id) } : {}) };
}
/** @param {any} contract */
function defaultProposal(contract) {
  const sha12 = contract.contractSha.slice(0, 12), rows = [];
  for (const rawLine of extractAcMatrix(contract.contractText).split(/\r?\n/)) {
    if (!rawLine.trim().startsWith('|')) continue;
    const cells = rawLine.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const ac = cells[0].replace(/`/g, '').trim();
    if (!/^AC-[A-Za-z0-9_-]+$/.test(ac)) continue;
    const rest = cells.slice(1), tags = [ac];
    for (const cell of rest) for (const m of cell.matchAll(/\b(?:REQ-[A-Z0-9-]+|TR-[A-Za-z0-9_-]+|Story-[A-Za-z0-9_-]+|ADR-\d{4})\b/g)) {
      if (!tags.includes(m[0])) tags.push(m[0]);
    }
    const assertion = rest.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || ac, key = ac.toLowerCase();
    rows.push({ key, ac, requirement: assertion.slice(0, 2000), todo: {
      text: `${tags.map((tag) => `[${tag}]`).join('')} ${assertion} [wf-task:${contract.feature}:${sha12}:${key}]`,
      action_kind: 'implement', priority: 'P1', target_key: key } });
  }
  if (!rows.length) fail('契约中未找到可投影的 AC 任务行（需要 AC 矩阵 / Feature-level AC）；请提供 --plan 或补齐契约 AC 矩阵。');
  const requirements = [], ids = new Set();
  for (const row of rows) {
    const id = ids.has(row.ac) ? `${row.ac}-${requirements.length + 1}` : row.ac;
    ids.add(id); requirements.push({ id, description: row.requirement });
  }
  return { expected_provider_revision: '', outcome: { objective: `Deliver ${contract.feature} under frozen contract ${sha12}`,
    requirements, source: { ref: `contract:${contract.feature}`, summary: 'Frozen 04-contract.md AC / task projection' } },
    todos: rows.map((row) => row.todo) };
}
/** @param {any[]} todos @param {string} scopeKey @param {string} [evidence] */
function classifyGate(todos, scopeKey, evidence) {
  const rows = (todos || []).filter((t) => t && t.task_class === 'user_gate' && scopeKeyOf(t) === scopeKey && !t.superseded_by);
  const approved = rows.find((t) => t.decision_outcome === 'approve');
  const conflict = rows.find((t) => t.decision_outcome && t.decision_outcome !== 'approve');
  const open = rows.find((t) => !t.decision_outcome);
  if (approved) {
    if (evidence !== undefined && String(approved.evidence || '') !== evidence) {
      fail(`user_gate 冲突：既有 approve evidence 与本次不一致 (todo_id=${approved.todo_id || ''})；拒绝覆盖历史授权。`);
    }
    return { state: 'approved', row: approved };
  }
  if (conflict) fail(`user_gate 冲突：既有记录 decision_outcome=${conflict.decision_outcome} (todo_id=${conflict.todo_id || ''})，不得覆盖为 approve。`);
  if (rows.length > 1) fail('user_gate 冲突：同一 decision_scope 存在多条待决记录。');
  return open ? { state: 'open', row: open } : { state: 'none' };
}
/** @param {any} ctx @param {any} o @param {string} outcome @param {string} evidence */
function finishUserGate(ctx, o, outcome, evidence) {
  const r = ctx.readLoopxJson('todo.complete', ['--format', 'json', 'todo', 'complete', '--goal-id', o.goalId,
    '--todo-id', o.todoId, '--agent-id', o.agent, '--decision-outcome', outcome, '--evidence', evidence]);
  if (r.status !== 0 || !r.payload || r.payload.ok === false) {
    fail(`${outcome === 'cancel' ? '取消过期' : '完成'} user_gate 失败 (${o.todoId}): ${r.raw || r.stderr || r.diagnostic || ''}`);
  }
  return true;
}
/** @param {any} ctx @param {any} o */
function addUserGate(ctx, o) {
  const r = ctx.readLoopxJson('todo.add', ['--format', 'json', 'todo', 'add', '--goal-id', o.goalId, '--role', 'user',
    '--task-class', 'user_gate', '--text', o.text, '--decision-scope', o.decisionScope,
    '--global-gate', '--agent-id', o.agent, '--operation-id', o.operationId]);
  if (r.status !== 0 || !r.payload || r.payload.ok === false) fail(`写 user_gate 失败: ${r.raw || r.stderr || r.diagnostic || ''}`);
  const id = r.payload.todo_id || (r.payload.todo && r.payload.todo.todo_id);
  if (!id) fail('user_gate 未返回 todo_id');
  return { todo_id: String(id), already_exists: Boolean(r.payload.already_exists) };
}
/** @param {any} ctx @param {any} o */
function cancelUserGate(ctx, o) {
  return finishUserGate(ctx, o, 'cancel', o.evidence);
}
/** @param {any} ctx @param {any} o */
function completeUserGate(ctx, o) {
  const listed = listTodos(ctx, o.goalId, 'user');
  if (!listed.ok && listed.unavailable && o.skipIfUnavailable) {
    return { ok: true, todo_id: '', idempotent: false, skipped: true, verified: false };
  }
  if (!listed.ok && !listed.unavailable) fail(`读取 user_gate 授权记录失败: ${listed.diagnostic}`);
  let todoId = '';
  if (listed.ok) {
    const c = classifyGate(listed.todos, o.scopeKey, o.evidence);
    if (c.state === 'approved') return { ok: true, todo_id: String(c.row.todo_id || ''), idempotent: true, verified: true };
    if (c.state === 'open') todoId = String(c.row.todo_id || '');
  }
  if (!todoId) todoId = addUserGate(ctx, o).todo_id;
  finishUserGate(ctx, { ...o, todoId }, 'approve', o.evidence);
  if (listed.ok) {
    const after = listTodos(ctx, o.goalId, 'user');
    if (after.ok) classifyGate(after.todos, o.scopeKey, o.evidence);
  }
  return { ok: true, todo_id: todoId, idempotent: false, verified: listed.ok };
}
/** @param {string} contractSha @param {string|number} pr @param {string} head */
function gate2ScopeKey(contractSha, pr, head) {
  return `${contractSha}:gate2:${String(pr)}:${String(head || '').slice(0, 12)}`;
}
/** @param {any} ctx @param {any} o */
function completeGate1(ctx, o) {
  const listed = listTodos(ctx, o.goalId, 'user');
  if (listed.ok) {
    for (const row of staleGate1Rows(listed.todos, o.feature, o.contractSha)) {
      cancelUserGate(ctx, {
        goalId: o.goalId, todoId: String(row.todo_id || ''), agent: o.agent,
        evidence: `wf-project-stale;gate=1;feature=${o.feature};contract_sha=${o.contractSha}`
        + `;old_scope=${scopeKeyOf(row)}`,
      });
    }
  }
  return completeUserGate(ctx, {
    goalId: o.goalId, agent: o.agent, evidence: o.evidence, scopeKey: o.contractSha,
    decisionScope: `other:goal:${o.contractSha}`, text: `Gate1 specification authorization: ${o.feature}`,
    operationId: `wf-gate:${o.feature}:gate1:${o.contractSha.slice(0, 12)}`,
  });
}
/** @param {any} ctx @param {any} o */
function completeGate2(ctx, o) {
  const scope = gate2ScopeKey(o.contractSha, o.pr, o.head);
  return completeUserGate(ctx, {
    goalId: o.goalId, agent: o.agent, evidence: o.evidence, scopeKey: scope,
    skipIfUnavailable: o.skipIfUnavailable !== false,
    decisionScope: `other:goal:${scope}`, text: `Gate2 release authorization: ${o.feature} PR #${o.pr}`,
    operationId: `wf-gate:${o.feature}:gate2:${String(o.pr)}:${String(o.head || '').slice(0, 12)}`,
  });
}
/** @param {any} todo @param {string} feature */
function markerFromTodo(todo, feature) {
  const escaped = String(feature).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const note = typeof todo.note === 'string' ? todo.note.trim() : '';
  const m = note.match(new RegExp(`^wf-task:${escaped}:([0-9a-f]{12}):([A-Za-z0-9._-]+)$`))
    || (typeof todo.text === 'string'
      ? todo.text.match(new RegExp(`\\[wf-task:${escaped}:([0-9a-f]{12}):([A-Za-z0-9._-]+)\\]`)) : null);
  return m ? { sha12: m[1], key: m[2] } : null;
}
/** @param {any} ctx @param {any} contract @param {any} proposal */
function buildTasks(ctx, contract, proposal) {
  const sha12 = contract.contractSha.slice(0, 12);
  const repo = taskRepositoryFromRemote(String(ctx.git(['remote', 'get-url', 'origin']).stdout || '').trim());
  const contractScopes = Array.isArray(contract.spec.allowed_write_scopes) ? contract.spec.allowed_write_scopes : [];
  const missing = [!repo && 'task_repository', !contractScopes.length && 'required_write_scopes'].filter(Boolean);
  if (missing.length) fail(`隔离三元组缺失: ${missing.join(', ')}（task_domain=code / task_repository 取自真实 origin remote / required_write_scopes 来自契约非空声明）`);
  const seen = new Set();
  const tasks = proposal.todos.map((/** @type {any} */ input, /** @type {number} */ i) => {
    const base = input.target_key ? String(input.target_key).replace(/[^A-Za-z0-9._-]/g, '-') : `task-${String(i + 1).padStart(3, '0')}`;
    const key = seen.has(base) ? `${base}-${i + 1}` : base;
    if (!/^[A-Za-z0-9._-]+$/.test(key)) fail(`非法 task_key: ${base}`);
    seen.add(key);
    let scopes = contractScopes.slice();
    if (Array.isArray(input.required_write_scopes) && input.required_write_scopes.length) {
      scopes = input.required_write_scopes.map((/** @type {any} */ raw) => String(raw).trim()).filter(Boolean);
      for (const scope of scopes) if (!contractScopes.includes(scope)) fail(`任务 required_write_scopes 未在契约声明内: ${scope}`);
    }
    if (!scopes.length) fail('隔离三元组缺失: required_write_scopes');
    const marker = `wf-task:${contract.feature}:${sha12}:${key}`;
    return { key, text: input.text, action_kind: input.action_kind, ...(input.priority ? { priority: input.priority } : {}),
      task_domain: 'code', task_repository: repo, required_write_scopes: scopes, operation_id: marker, note: marker };
  });
  const desired = new Set(tasks.map((task) => `${sha12}:${task.key}`)), agentRows = listTodos(ctx, contract.goalId, 'agent');
  if (!agentRows.ok) fail(`读取 agent Todo 列表失败: ${agentRows.diagnostic}`);
  const stale = [];
  for (const todo of agentRows.todos) {
    if (!todo || isTerminalTodo(todo)) continue;
    const marker = markerFromTodo(todo, contract.feature);
    if (!marker || desired.has(`${marker.sha12}:${marker.key}`)) continue;
    stale.push({ todo_id: String(todo.todo_id || ''), key: marker.key, sha12: marker.sha12, text: String(todo.text || '') });
  }
  return { tasks, stale, contractScopes, taskRepository: repo, sha12 };
}
/** @param {any} contract @param {any[]} userRows @param {string} head @param {string|number} pr */
function planGates(contract, userRows, head, pr) {
  const g1 = classifyGate(userRows, contract.contractSha, undefined);
  const gate1 = { scope_key: contract.contractSha, operation_id: `wf-gate:${contract.feature}:gate1:${contract.contractSha.slice(0, 12)}`,
    text: `Gate1 specification authorization: ${contract.feature}`, decision_scope: `other:goal:${contract.contractSha}`,
    state: g1.state === 'none' ? 'pending_add' : g1.state, todo_id: g1.row ? String(g1.row.todo_id || '') : '' };
  if (!pr || !head) return { gate1, gate2: { state: 'skipped', reason: '未解析到当前分支的 open PR' } };
  const scope = gate2ScopeKey(contract.contractSha, pr, head), g2 = classifyGate(userRows, scope, undefined);
  const gate2 = { scope_key: scope, operation_id: `wf-gate:${contract.feature}:gate2:${String(pr)}:${String(head).slice(0, 12)}`,
    text: `Gate2 release authorization: ${contract.feature} PR #${pr}`, decision_scope: `other:goal:${scope}`,
    pr: String(pr), head: String(head), state: g2.state === 'none' ? 'pending_add' : g2.state,
    todo_id: g2.row ? String(g2.row.todo_id || '') : '' };
  return { gate1, gate2 };
}
/** @param {any} ctx */
function resolveGate2Pr(ctx) {
  const branch = ctx.branch();
  if (!branch || branch === 'HEAD') return { pr: '', head: '' };
  let pr = '';
  try { if (ctx.gh && typeof ctx.gh.findPrNumberByHead === 'function') pr = String(ctx.gh.findPrNumberByHead(branch) || ''); } catch (_) { pr = ''; }
  if (!pr) return { pr: '', head: '' };
  if (!ctx.gh || typeof ctx.gh.getPrSnapshot !== 'function') fail(`无法读取 PR #${pr} snapshot：缺少 getPrSnapshot，拒绝用本地 HEAD 代替 Gate2 headRefOid。`);
  /** @type {any} */ let snapshot;
  try { snapshot = ctx.gh.getPrSnapshot(pr); } catch (err) { fail(`读取 PR #${pr} snapshot 失败: ${err instanceof Error ? err.message : String(err)}`); }
  const head = snapshot && snapshot.ok === true && snapshot.pr ? String(snapshot.pr.headRefOid || '').trim() : '';
  if (!/^[0-9a-f]{40}$/i.test(head)) fail(`PR #${pr} snapshot 缺少合法 headRefOid: ${head || 'missing'}`);
  const headRefName = snapshot.pr.headRefName ? String(snapshot.pr.headRefName) : '';
  if (!headRefName || headRefName !== branch) fail(`PR #${pr} headRefName=${headRefName || 'missing'} 与当前分支 ${branch} 不一致，拒绝投影 Gate2。`);
  const local = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
  if (!local || local !== head) {
    fail(`本地 HEAD ${local || 'missing'} 与 PR #${pr} headRefOid ${head} 不一致；请先推送并检出 PR 当前 head 后再投影 Gate2（不得用本地 HEAD 代替 PR headRefOid）。`);
  }
  return { pr, head };
}
/** @param {any} ctx @param {any} o @param {any} auth */
function syncGate2UserGate(ctx, o, auth) {
  if (!o.feature || !o.contractSha || o.contractSha === 'none') return;
  const file = path.join(ctx.featurePath(o.feature), '04-contract.md');
  if (!fs.existsSync(file)) fail(`缺少 feature ${o.feature} 的 04-contract.md，无法同步 Gate2 user_gate。`);
  const ident = resolveFeatureIdentity({ cliFeature: o.feature, branch: ctx.branch(), contractText: fs.readFileSync(file, 'utf8'),
    registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
  if (!ident.ok) fail(`Gate2 user_gate 身份解析失败 (${ident.code}): ${ident.message}`);
  const listed = listTodos(ctx, ident.goal_id, 'user');
  if (!listed.ok && listed.unavailable) return;
  if (!listed.ok) fail(`读取 Gate2 user_gate 授权记录失败: ${listed.diagnostic}`);
  const agent = ctx.env.LOOPX_AGENT_ID || 'loopx-flow-agent';
  const reg = ctx.loopxRun(['register-agent', '--goal-id', ident.goal_id, '--agent-id', agent, '--execute']);
  if (reg.status !== 0 && !/already|exist|duplicate|idempot|已注册|已存在|重复/i.test(`${reg.stdout}${reg.stderr}`)) {
    ctx.errt(`[WARN] register-agent 失败（非幂等冲突，继续审批但需人工核查）: ${reg.stdout}${reg.stderr}\n`);
  }
  const scope = gate2ScopeKey(o.contractSha, o.pr, o.head);
  for (const row of staleGate2Rows(listed.todos, o.feature, o.pr, scope)) {
    cancelUserGate(ctx, { goalId: ident.goal_id, todoId: String(row.todo_id || ''), agent,
      evidence: `wf-project-stale;gate=2;feature=${o.feature};pr=${o.pr};old_scope=${scopeKeyOf(row)}`
        + `;new_scope=${scope};source=release-approve` });
  }
  const epoch = auth.authEpoch(ctx) ? `;authorization_mode_epoch=${auth.authEpoch(ctx)}` : '';
  const evidence = `authorization_mode=single_owner;gate=2;contract_sha=${o.contractSha};feature=${o.feature}`
    + `;principal=${o.principal};risk_acceptance=${auth.authRisk(ctx)};pr=${o.pr};head=${o.head}${epoch}`;
  completeGate2(ctx, { goalId: ident.goal_id, feature: o.feature, agent, contractSha: o.contractSha, pr: o.pr,
    head: o.head, evidence, skipIfUnavailable: true });
  const after = listTodos(ctx, ident.goal_id, 'user'), remaining = after.ok ? staleGate2Rows(after.todos, o.feature, o.pr, scope) : [];
  if (remaining.length) fail(`release-approve 后仍存在旧 open Gate2 user_gate: ${remaining.map((row) => row.todo_id).join(' ')}`);
}
/** @param {any} run @param {string} text */
function runOk(run, text) {
  if (run.status !== 0) return false;
  if (!String(text || '').trim().startsWith('{')) return true;
  try { return JSON.parse(text).ok !== false; } catch (_) { return true; }
}
/** @param {any} ctx @param {string[]} argv */
async function cmdTodoProject(ctx, argv) {
  const args = parseProjectArgs(argv);
  if (!ctx.loopx.available) fail('未检测到 loopx CLI，无法执行 todo project。');
  const contract = loadFrozenContract(ctx, { feature: args.feature, goalId: args.goalId });
  const cap = await ctx.loopx.requireCapabilities('todo');
  if (!cap.ok) fail(`todo project 需要受管 Todo 能力；当前 LoopX CLI 不满足。\n${cap.diagnostic}`);
  const { resolveClaimOwner } = require('./todo');
  const agentId = await resolveClaimOwner(ctx, contract.goalId);
  if (!agentId) fail('todo project 无法解析唯一已注册 Agent 身份，已阻断。');
  const statusBefore = needResult(ctx.readLoopxJson('status', ['--format', 'json', 'status', '--goal-id', contract.goalId,
    '--include-task-graph']), '原生 status 检查点读取失败');
  const planRes = ctx.readLoopxJson('todo.plan', ['--format', 'json', 'todo', 'plan', '--goal-id', contract.goalId,
    '--agent-id', agentId, '--text', `Plan execution todos for feature ${contract.feature} under frozen contract`]);
  if (planRes.status !== 0 || !planRes.payload) {
    fail(`原生 todo plan 检查点失败或 schema_version 不匹配（期望 loopx_task_planning_v0）。\n${planRes.raw || planRes.stderr || planRes.diagnostic || ''}`);
  }
  let proposal;
  if (args.planFile) {
    let raw = '';
    try { raw = fs.readFileSync(args.planFile, 'utf8'); } catch (_) { fail(`无法读取 --plan 文件: ${args.planFile}`); }
    let parsed;
    try { parsed = JSON.parse(raw); } catch (err) { fail(`--plan 文件不是有效 JSON: ${err instanceof Error ? err.message : String(err)}`); }
    proposal = validateProposal(parsed);
  } else proposal = defaultProposal(contract);
  const gate2Pr = resolveGate2Pr(ctx);
  const userRowsRes = listTodos(ctx, contract.goalId, 'user');
  if (!userRowsRes.ok) fail(`读取 user Gate Todo 列表失败: ${userRowsRes.diagnostic}`);
  const gates = planGates(contract, userRowsRes.todos, gate2Pr.head, gate2Pr.pr);
  const built = buildTasks(ctx, contract, proposal);
  const gateRow = (/** @type {any} */ row, /** @type {string} */ kind) => ({ todo_id: String(row.todo_id || ''), kind, old_scope: scopeKeyOf(row) });
  const staleGates = staleGate1Rows(userRowsRes.todos, contract.feature, contract.contractSha).map((row) => gateRow(row, 'gate1'));
  if (gates.gate2.scope_key) {
    staleGates.push(...staleGate2Rows(userRowsRes.todos, contract.feature, gate2Pr.pr, gates.gate2.scope_key).map((row) => gateRow(row, 'gate2')));
  }
  const required = [...new Set([...built.stale.map((row) => row.todo_id), ...staleGates.map((row) => row.todo_id)])];
  const supIds = [...new Set(args.supersede)];
  for (const id of supIds) {
    if (!required.includes(id)) fail(`--supersede 只接受本 Feature 漂移的 open/claimed 工作流 Todo 或过期 user_gate；无法 supersede: ${id}`);
  }
  const need = required.filter((id) => !supIds.includes(id));
  if (need.length) {
    const hint = need.map((id) => ` --supersede ${id}`).join('');
    fail(`契约 SHA/任务键漂移或过期 user_gate 未显式处理: ${need.join(' ')}\n🛠️ 修复指令: 重跑时追加${hint}（仅追加显式 supersede/取消，不覆盖历史）。`);
  }
  const pa = planRes.payload.goal_acceptance || {}, ar = statusBefore.authority_read || {};
  const checkpointRev = String(pa.provider_revision || ar.provider_revision || '');
  const expectedRevision = args.planFile ? proposal.expected_provider_revision : (checkpointRev || proposal.expected_provider_revision || '');
  const base = { ok: true, dry_run: !args.execute, feature: contract.feature, goal_id: contract.goalId, agent_id: agentId,
    contract_sha: contract.contractSha, contract_sha12: built.sha12, task_domain: 'code', task_repository: built.taskRepository,
    gates, supersede: { required, applied: [] }, tasks: built.tasks.map((task) => ({ task_key: task.key,
      operation_id: task.operation_id, text: task.text, action_kind: task.action_kind, task_domain: task.task_domain,
      task_repository: task.task_repository, required_write_scopes: task.required_write_scopes, note: task.note })) };
  if (!args.execute) { ctx.out(J(base)); return 0; }
  let planBatch = { attempted: false, ok: false, fallback: '' };
  const currentRows = listTodos(ctx, contract.goalId, 'agent');
  const hasCurrent = currentRows.ok && currentRows.todos.some((todo) => {
    if (!todo || todo.done || todo.superseded_by) return false;
    const marker = markerFromTodo(todo, contract.feature);
    return Boolean(marker && marker.sha12 === built.sha12 && built.tasks.some((task) => task.key === marker.key));
  });
  if (!hasCurrent) {
    const doc = { expected_provider_revision: expectedRevision || checkpointRev || 'unknown',
      operation_id: proposal.operation_id || `wf-batch:${contract.feature}:${built.sha12}`,
      ...(proposal.input_digest ? { input_digest: proposal.input_digest } : {}), ...(proposal.outcome_id ? { outcome_id: proposal.outcome_id } : {}),
      outcome: proposal.outcome, todos: built.tasks.map((task) => ({ text: task.text, action_kind: task.action_kind,
        ...(task.priority ? { priority: task.priority } : {}) })) };
    const tmp = path.join(ctx.tmpDir, `todo-project-${process.pid}-${Date.now()}.json`);
    try {
      fs.mkdirSync(ctx.tmpDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(doc));
      const pb = ctx.loopxRun(['--format', 'json', 'todo', 'plan-batch', '--goal-id', contract.goalId,
        '--agent-id', agentId, '--document', tmp, '--dry-run']);
      const pbText = `${pb.stdout || ''}${pb.stderr || ''}`;
      /** @type {any} */
      let pbPayload = null;
      try { pbPayload = JSON.parse(pb.stdout); } catch (_) {}
      if (pb.status !== 0 || (pbPayload && pbPayload.ok === false)) {
        const recoverable = /ordinary planning path|wait or blocker|unsupported|not implemented/i.test(pbText)
          || /unrecognized arguments|unknown command|invalid choice/i.test(pbText);
        if (pb.status === 0 || recoverable) {
          planBatch = { attempted: true, ok: false, fallback: String((pbPayload && pbPayload.error) || pb.stderr || pb.stdout || '').trim() };
        } else fail(`原生 todo plan-batch 预检失败（exit ${pb.status}）: ${pbText.trim()}`);
      } else planBatch = { attempted: true, ok: true, fallback: '' };
    } finally { try { fs.rmSync(tmp, { force: true }); } catch (_) {} }
  }
  let revision = checkpointRev;
  const addedByKey = new Map();
  for (const task of built.tasks) {
    const addArgs = ['--format', 'json', 'todo', 'add', '--goal-id', contract.goalId, '--role', 'agent',
      '--operation-id', task.operation_id, '--text', task.text, '--action-kind', task.action_kind,
      '--task-domain', 'code', '--task-repository', task.task_repository];
    for (const scope of task.required_write_scopes) addArgs.push('--required-write-scope', scope);
    if (task.priority) addArgs.push('--priority', task.priority);
    addArgs.push('--note', task.note);
    const r = ctx.readLoopxJson('todo.add', addArgs);
    if (r.status !== 0 || !r.payload || r.payload.ok === false) {
      fail(`原生 todo add 失败 (${task.operation_id}): ${r.raw || r.stderr || r.diagnostic || ''}`);
    }
    const id = String(r.payload.todo_id || (r.payload.todo && r.payload.todo.todo_id) || '');
    if (!id) fail(`原生 todo add 未返回 todo_id (${task.operation_id})`);
    addedByKey.set(task.key, id);
    if (r.payload.provider_revision) revision = String(r.payload.provider_revision);
  }
  const successor = addedByKey.values().next().value || '';
  const applied = [];
  for (const stale of built.stale) {
    const claim = ctx.readLoopxJson('todo.claim', ['--format', 'json', 'todo', 'claim', '--goal-id', contract.goalId,
      '--todo-id', stale.todo_id, '--agent-id', agentId, '--claimed-by', agentId]);
    const meta = claim.status === 0 ? parseClaimResult(claim.raw) : `bad\t${claim.raw || claim.stderr || claim.diagnostic || ''}`;
    if (!meta.startsWith('ok\t')) fail(`漂移旧 Todo 受管 claim 失败 (${stale.todo_id}): ${meta.replace(/^bad\t/, '').trim()}`);
    const nextId = addedByKey.get(stale.key) || successor;
    const sup = ctx.loopxRun(['--format', 'json', 'todo', 'supersede', '--goal-id', contract.goalId,
      '--todo-id', stale.todo_id, '--agent-id', agentId, '--claim-operation-id', meta.split('\t')[1],
      '--successor-todo-id', nextId, '--reason', `wf-project-drift successor=${nextId}`]);
    if (!runOk(sup, sup.stdout)) fail(`原生 todo supersede 失败 (${stale.todo_id}): ${sup.stdout || sup.stderr}`);
    applied.push(stale.todo_id);
  }
  for (const stale of staleGates) {
    if (!supIds.includes(stale.todo_id)) continue;
    const newScope = stale.kind === 'gate1' ? contract.contractSha : gates.gate2.scope_key;
    cancelUserGate(ctx, { goalId: contract.goalId, todoId: stale.todo_id, agent: agentId,
      evidence: `wf-project-stale;gate=${stale.kind === 'gate1' ? 1 : 2};feature=${contract.feature};pr=${gate2Pr.pr}`
        + `;old_scope=${stale.old_scope};new_scope=${newScope};source=todo-project` });
    applied.push(stale.todo_id);
  }
  for (const key of ['gate1', 'gate2']) {
    const gate = gates[key];
    if (!gate || gate.state !== 'pending_add') continue;
    const result = addUserGate(ctx, { goalId: contract.goalId, agent: agentId, text: gate.text,
      decisionScope: gate.decision_scope, operationId: gate.operation_id });
    gate.todo_id = result.todo_id;
    gate.state = result.already_exists ? 'existing' : 'open';
  }
  const afterAgent = listTodos(ctx, contract.goalId, 'agent');
  if (!afterAgent.ok) fail(`写入后读取 agent Todo 失败: ${afterAgent.diagnostic}`);
  const afterAuth = afterAgent.payload && afterAgent.payload.authority_read;
  revision = String((afterAuth && afterAuth.provider_revision) || revision || 'unknown');
  const pm = ctx.loopxRun(['--format', 'json', 'todo', 'project-markdown', '--goal-id', contract.goalId,
    '--provider-revision', revision, '--execute']);
  if (!runOk(pm, pm.stdout)) fail(`原生 todo project-markdown 失败: ${pm.stdout || pm.stderr}`);
  const statusAfter = ctx.readLoopxJson('status', ['--format', 'json', 'status', '--goal-id', contract.goalId, '--include-task-graph']);
  if (statusAfter.status !== 0 || !statusAfter.payload) {
    fail(`读回 status 失败: ${statusAfter.raw || statusAfter.stderr || statusAfter.diagnostic || ''}`);
  }
  const rbAgent = listTodos(ctx, contract.goalId, 'agent'), rbUser = listTodos(ctx, contract.goalId, 'user');
  if (!rbAgent.ok || !rbUser.ok) fail('读回 todo list 失败，无法确认投影结果。');
  const byId = (/** @type {any[]} */ rows, /** @type {string} */ id) => rows.find((item) => item && String(item.todo_id || '') === id);
  for (const task of built.tasks) {
    const marker = `${built.sha12}:${task.key}`;
    const found = rbAgent.todos.some((row) => {
      if (!row || row.superseded_by) return false;
      const parsed = markerFromTodo(row, contract.feature);
      return (parsed && `${parsed.sha12}:${parsed.key}` === marker)
        || (typeof row.text === 'string' && row.text.includes(task.text));
    });
    if (!found) fail(`读回校验失败：缺少任务 ${task.operation_id}`);
  }
  for (const stale of built.stale) {
    const row = byId(rbAgent.todos, stale.todo_id);
    if (!row || !(row.superseded_by || row.done === true || row.status === 'done')) fail(`读回校验失败：漂移旧 Todo 未被 supersede: ${stale.todo_id}`);
  }
  for (const stale of staleGates) {
    const row = byId(rbUser.todos, stale.todo_id);
    if (!row || String(row.decision_outcome || '') !== 'cancel' || !isTerminalTodo(row)) fail(`读回校验失败：过期 user_gate 未被取消保留历史: ${stale.todo_id}`);
  }
  if (gates.gate2.scope_key) {
    const remaining = staleGate2Rows(rbUser.todos, contract.feature, gate2Pr.pr, gates.gate2.scope_key);
    if (remaining.length) fail(`读回校验失败：仍存在旧 open Gate2 user_gate: ${remaining.map((row) => row.todo_id).join(' ')}`);
  }
  for (const key of ['gate1', 'gate2']) {
    const gate = gates[key];
    if (!gate || !['open', 'existing', 'approved'].includes(gate.state)) continue;
    const rows = rbUser.todos.filter((row) => row && row.task_class === 'user_gate'
      && scopeKeyOf(row) === gate.scope_key && !row.superseded_by);
    if (!rows.length) fail(`读回校验失败：缺少 ${key} user_gate (${gate.scope_key})`);
  }
  ctx.out(J({
    ...base, dry_run: false, executed: true, provider_revision: revision, plan_batch: planBatch,
    supersede: { required, applied },
    readback: {
      status_ok: true, agent_todo_count: rbAgent.todos.length, user_gate_count: rbUser.todos.length,
      todo_ids: Object.fromEntries(addedByKey),
    },
  }));
  return 0;
}
module.exports = {
  parseProjectArgs, loadFrozenContract, validateProposal, defaultProposal, listTodos, classifyGate,
  addUserGate, cancelUserGate, completeUserGate, completeGate1, completeGate2, gate2ScopeKey,
  markerFromTodo, buildTasks, planGates, resolveGate2Pr, syncGate2UserGate, staleGate1Rows,
  staleGate2Rows, isTerminalTodo, taskRepositoryFromRemote, parseClaimResult, cmdTodoProject,
};
