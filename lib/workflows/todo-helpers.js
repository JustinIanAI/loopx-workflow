// @ts-check
'use strict';

/**
 * Typed Todo & Lease helpers (`lib/workflows/todo-helpers.js`).
 * Replaces all inline `node -e` / `<<NODE` blocks in `cmd_todo*` & `resolve_claim_owner`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { extractFirstJsonObject } = require('../infra/json');

/** @param {string} file */
function agentDirPageMeta(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return 'BAD'; }
  const payload = extractFirstJsonObject(raw);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'BAD';
  if (payload.ok === false && payload.error_code === 'goal_not_registered') return 'GOAL_MISSING';
  if (payload.ok !== true) return 'BAD';
  const next = payload.next_cursor;
  if (next == null || next === '') return 'END';
  if (typeof next !== 'string' || /[\s\u0000]/.test(next)) return 'BAD';
  return `NEXT ${next}`;
}

/** @param {string} dir @param {string} envRaw */
function resolveAgentDirPages(dir, envRaw) {
  const fold = (/** @type {string} */ v) => String(v || '').trim().toLowerCase().replace(/ /g, '-');
  const write = (/** @type {string} */ verdict, /** @type {{ owner?: string, env?: string, registered?: string[] }} */ fields = {}) => {
    fs.writeFileSync(path.join(dir, 'verdict'), verdict);
    fs.writeFileSync(path.join(dir, 'owner'), fields.owner || '');
    fs.writeFileSync(path.join(dir, 'env_id'), fields.env || '');
    fs.writeFileSync(path.join(dir, 'registered'), (fields.registered || []).join('\n'));
  };
  const files = fs.readdirSync(dir).filter((name) => /^page-\d+\.json$/.test(name)).sort();
  let goalMissing = false;
  let declared = null;
  /** @type {string[]} */
  const registered = [];
  for (const name of files) {
    const payload = extractFirstJsonObject(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      write('LOOKUP_FAILED');
      return;
    }
    if (payload.ok === false && payload.error_code === 'goal_not_registered') {
      goalMissing = true;
      continue;
    }
    if (payload.ok !== true) {
      write('LOOKUP_FAILED');
      return;
    }
    const count = Number(payload.registered_agent_count);
    if (Number.isFinite(count)) declared = declared == null ? count : Math.max(declared, count);
    for (const row of Array.isArray(payload.rows) ? payload.rows : []) {
      if (!row || row.registered !== true || typeof row.agent_id !== 'string' || !row.agent_id) continue;
      if (!registered.includes(row.agent_id)) registered.push(row.agent_id);
    }
  }
  if (goalMissing) { write('GOAL_MISSING'); return; }
  if (declared != null && declared > registered.length) { write('LOOKUP_FAILED'); return; }
  if (envRaw) {
    const match = registered.find((id) => id === envRaw || fold(id) === fold(envRaw));
    if (match) write('OK', { owner: match });
    else write('UNREGISTERED', { env: envRaw, registered });
    return;
  }
  if (registered.length === 1) write('OK', { owner: registered[0] });
  else if (registered.length === 0) write('MISSING');
  else write('AMBIGUOUS', { registered });
}

/** @param {string} url */
function taskRepositoryFromRemote(url) {
  let u = String(url || '').trim();
  let m = u.match(/^git@([^:]+):(.+)$/);
  if (m) u = `https://${m[1]}/${m[2]}`;
  m = u.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/);
  if (!m) return '';
  return `git:${m[1]}/${m[2]}`;
}

/** @param {NodeJS.ProcessEnv} env */
function renderTodoPlan(env) {
  const planRaw = env.PLAN_RAW || '';
  const specRaw = env.SPEC_RAW || '{}';
  const feature = env.FEATURE || '';
  const goalId = env.GOAL_ID || '';
  const agentId = env.AGENT_ID || '';
  const contractSha = env.CONTRACT_SHA || '';
  const taskRepo = env.TASK_REPO || '';
  const formatJson = env.FORMAT_JSON === 'true';

  /** @type {any} */
  let plan;
  try { plan = JSON.parse(planRaw); } catch (err) {
    process.stderr.write(`[-] [FAIL-CLOSED] loopx todo plan 输出非有效 JSON: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
  if (!plan || plan.ok !== true || plan.read_only !== true) {
    process.stderr.write(`[-] [FAIL-CLOSED] loopx todo plan 未确认只读成功 (ok=${plan && plan.ok}, read_only=${plan && plan.read_only})\n`);
    return 1;
  }
  /** @type {Record<string, any>} */
  let spec = {};
  try { spec = JSON.parse(specRaw); } catch (_) { spec = {}; }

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
    loopx_plan: plan,
  };
  if (formatJson) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    return 0;
  }
  const scopes = summary.contract_summary.allowed_write_scopes;
  const stories = summary.contract_summary.story_ids;
  const existing = Array.isArray(plan.existing_todos) ? plan.existing_todos.length : 0;
  const runnable = Array.isArray(plan.runnable_todo_ids) ? plan.runnable_todo_ids.length : 0;
  const blocking = Array.isArray(plan.blocking_todo_ids) ? plan.blocking_todo_ids.length : 0;
  console.log('[✓] todo plan 只读检查点完成（零 Todo 写入）');
  console.log(`    Feature        : ${feature}`);
  console.log(`    Goal           : ${goalId}`);
  console.log(`    Agent          : ${agentId}`);
  console.log(`    Contract SHA   : ${contractSha}`);
  console.log(`    Stories        : ${stories.length ? stories.join(', ') : '(0 Story / Technical Requirement)'}`);
  console.log(`    Write Scopes   : ${scopes.length ? scopes.join(', ') : '(未声明)'}`);
  console.log(`    Task Repository: ${taskRepo || '(未解析到 origin remote)'}`);
  console.log(`    LoopX Frontier : existing=${existing}, runnable=${runnable}, blocking=${blocking}, input_digest=${plan.input_digest || ''}`);
  console.log(`    下一步         : 使用原生 loopx todo add --goal-id ${goalId} --role agent --task-domain code${taskRepo ? ` --task-repository ${taskRepo}` : ''} --required-write-scope <glob> --text '<task>' 创建受管 Todo。`);
  return 0;
}

/** @param {string} raw @param {string} todoId */
function todoScopeInfo(raw, todoId) {
  try {
    const d = JSON.parse(raw);
    const arr = Array.isArray(d.todos) ? d.todos : [];
    const t = arr.find((/** @type {any} */ x) => x && x.todo_id === todoId)
      || (d.todo && d.todo.todo_id === todoId ? d.todo : null);
    const role = (t && t.role) || 'unknown';
    const scopes = ((t && t.required_write_scopes) || []).join(',');
    return `${role}|${scopes}`;
  } catch (_) {
    return '';
  }
}

/** @param {string} raw */
function writeScopeVerdict(raw) {
  try {
    const d = JSON.parse(raw);
    if (d.ok === true) return 'true';
    for (const v of (d.violations || [])) process.stderr.write(`    - 越界: ${v}\n`);
    return 'false';
  } catch (_) {
    if (raw.trim()) process.stderr.write(`${raw.trim()}\n`);
    return 'false';
  }
}

/** @param {string} raw */
function checkScopeVerdict(raw) {
  try {
    const d = JSON.parse(raw);
    if (d.ok && d.skipped) {
      process.stderr.write(`[!] WARN ${d.message || '跳过写范围核验'}\n`);
      return 'SKIP';
    }
    if (d.ok) return `PASS|${d.source || ''}`;
    process.stderr.write(`[-] [FAILED] ${d.message || '写范围核验失败'}，不写收据。\n`);
    for (const v of (d.slice_violations || [])) process.stderr.write(`    - Slice 越出契约 Allowed Write Scope: ${v}\n`);
    for (const v of (d.path_violations || [])) process.stderr.write(`    - 越界: ${v}\n`);
    return 'FAIL';
  } catch (_) {
    process.stderr.write(`[-] [FAIL-CLOSED] 写范围守卫返回异常: ${raw}\n`);
    return 'FAIL';
  }
}

/** @param {string} raw */
function canonicalPath(raw) {
  const absolute = path.resolve(raw);
  try { return fs.realpathSync(absolute); } catch (_) { return absolute; }
}

/** @param {string} target @param {string[]} args */
function writeClaimCache(target, args) {
  const [op, goalId, todoId, agentId, registryPath, handoffMode, baselineHead] = args;
  const payload = {
    schema_version: 'loopx_flow_claim_cache_v0',
    claim_operation_id: op,
    goal_id: goalId,
    todo_id: todoId,
    agent_id: agentId,
    registry_path: registryPath,
    handoff_mode: handoffMode,
    baseline_head: baselineHead || null,
    created_at: new Date().toISOString(),
  };
  const tmp = `${target}.tmp.${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, target);
    return 0;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    process.stderr.write(`无法写入 claim 凭证缓存: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** @param {string} target @param {NodeJS.ProcessEnv} env */
function readClaimCache(target, env) {
  /** @type {Record<string, string>} */
  const expected = {
    goal_id: env.CACHE_GOAL_ID || '',
    todo_id: env.CACHE_TODO_ID || '',
    agent_id: env.CACHE_AGENT_ID || '',
    registry_path: env.CACHE_REGISTRY_PATH || '',
    handoff_mode: env.CACHE_HANDOFF_MODE || '',
  };
  if (!fs.existsSync(target)) return 'missing\t凭证缓存不存在\n';
  /** @type {any} */
  let payload;
  try { payload = JSON.parse(fs.readFileSync(target, 'utf8')); } catch (err) {
    return `invalid\t凭证缓存 JSON 损坏: ${err instanceof Error ? err.message : String(err)}\n`;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'invalid\t凭证缓存不是 JSON 对象\n';
  if (payload.schema_version !== 'loopx_flow_claim_cache_v0') return 'invalid\t凭证缓存 schema_version 不兼容\n';
  if (typeof payload.claim_operation_id !== 'string' || !payload.claim_operation_id) return 'invalid\t凭证缓存缺少 claim_operation_id\n';
  for (const field of ['goal_id', 'todo_id', 'agent_id', 'registry_path', 'handoff_mode']) {
    if (payload[field] !== expected[field]) {
      return `invalid\t五元组字段 ${field} 不匹配: cache=${JSON.stringify(payload[field])} current=${JSON.stringify(expected[field])}\n`;
    }
  }
  return `ok\t${payload.claim_operation_id}\n`;
}

/** @param {string} raw */
function parseClaimResult(raw) {
  const payload = extractFirstJsonObject(raw);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'bad\tclaim 返回不是可解析 JSON\n';
  if (payload.ok !== true) return `bad\tLoopX claim 拒绝: ${payload.error_code || 'unknown'}\n`;
  if (payload.schema_version !== 'loopx_coordination_todo_claim_result_v0') {
    return `bad\tclaim schema_version 不在白名单: ${payload.schema_version || 'missing'}\n`;
  }
  if (typeof payload.claim_operation_id !== 'string' || !payload.claim_operation_id) return 'bad\tclaim 返回缺少 claim_operation_id\n';
  if (payload.handoff_mode !== 'hard_lease' && payload.handoff_mode !== 'soft_claim') {
    return `bad\tclaim handoff_mode 未知: ${payload.handoff_mode || 'missing'}\n`;
  }
  return `ok\t${payload.claim_operation_id}\t${payload.handoff_mode}\n`;
}

/** @param {string} raw */
function parseCompleteResult(raw) {
  const payload = extractFirstJsonObject(raw);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'bad\tcomplete 返回不是可解析 JSON\n';
  if (payload.ok !== true) return `bad\tLoopX complete 拒绝: ${payload.error_code || payload.reason_code || 'unknown'}\n`;
  if (payload.schema_version !== 'loopx_coordination_todo_terminal_lifecycle_result_v0') {
    return `bad\tcomplete schema_version 不在白名单: ${payload.schema_version || 'missing'}\n`;
  }
  if (payload.completed !== true || payload.status !== 'done') {
    return `bad\tcomplete 未确认原子完成: status=${payload.status || 'missing'} completed=${payload.completed}\n`;
  }
  return 'ok\n';
}

/** @param {string} inspectRaw @param {string} todoRaw */
function parseObservation(inspectRaw, todoRaw) {
  const inspect = extractFirstJsonObject(inspectRaw);
  const todoPayload = extractFirstJsonObject(todoRaw);
  if (!inspect || typeof inspect !== 'object' || Array.isArray(inspect)) return 'bad\t无法解析 task-lease inspect\n';
  if (inspect.ok !== true) return `bad\ttask-lease inspect 拒绝: ${inspect.error_code || 'unknown'}\n`;
  if (!todoPayload || typeof todoPayload !== 'object' || Array.isArray(todoPayload)) return 'bad\t无法解析 todo list\n';
  if (todoPayload.ok !== true) return `bad\ttodo list 拒绝: ${todoPayload.error_code || 'unknown'}\n`;
  const todo = todoPayload.todo && typeof todoPayload.todo === 'object' ? todoPayload.todo : null;
  if (!todo) return 'bad\ttodo list 未返回目标 Todo\n';
  const lease = inspect.lease && typeof inspect.lease === 'object' ? inspect.lease : null;
  const mode = typeof inspect.handoff_mode === 'string' ? inspect.handoff_mode : '';
  const active = inspect.active === true ? 'true' : 'false';
  const leaseStatus = lease && typeof lease.status === 'string' ? lease.status : '';
  const leaseOwner = lease && typeof lease.owner === 'string' ? lease.owner : '';
  const expiresAt = lease && typeof lease.expires_at === 'string' ? lease.expires_at : '';
  const todoStatus = typeof todo.status === 'string' ? todo.status : '';
  const todoClaimed = typeof todo.claimed_by === 'string' ? todo.claimed_by : '';
  const todoDone = todo.done === true ? 'true' : 'false';
  return `${['ok', mode, active, leaseStatus, leaseOwner, expiresAt, todoStatus, todoClaimed, todoDone].join('|')}\n`;
}

/** @param {NodeJS.ProcessEnv} env */
function emitQ1Failure(env) {
  const goalId = env.Q1_GOAL_ID || '';
  const todoId = env.Q1_TODO_ID || '';
  const owner = env.Q1_OWNER || '';
  const action = env.Q1_ACTION || 'claim_task';
  const payload = {
    ok: false,
    schema_version: 'loopx_flow_todo_q1_result_v0',
    error_code: env.Q1_CODE || 'claim_receipt_unavailable',
    recovery: {
      action,
      execution_authority_granted: false,
      reason: env.Q1_REASON || '',
      next: env.Q1_NEXT || '',
      claim: {
        command: 'loopx todo claim',
        cli_args: ['--goal-id', goalId, '--todo-id', todoId, '--agent-id', owner, '--claimed-by', owner],
      },
    },
    loopx_task_lease_inspect: extractFirstJsonObject(env.INSPECT_RAW || ''),
    loopx_todo: extractFirstJsonObject(env.TODO_RAW || ''),
  };
  return `${JSON.stringify(payload)}\n`;
}

if (require.main === module) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === 'agent-dir-page-meta') {
    process.stdout.write(agentDirPageMeta(rest[0] || ''));
    process.exit(0);
  }
  if (sub === 'agent-dir-resolve') {
    resolveAgentDirPages(rest[0] || '', process.env.LOOPX_AGENT_ID || '');
    process.exit(0);
  }
  if (sub === 'repo-from-remote') {
    const out = taskRepositoryFromRemote(rest[0] || '');
    if (!out) process.exit(1);
    process.stdout.write(out);
    process.exit(0);
  }
  if (sub === 'todo-plan-render') {
    process.exit(renderTodoPlan(process.env));
  }
  if (sub === 'todo-scope-info') {
    process.stdout.write(todoScopeInfo(fs.readFileSync(0, 'utf8'), rest[0] || ''));
    process.exit(0);
  }
  if (sub === 'write-scope-verdict') {
    process.stdout.write(writeScopeVerdict(fs.readFileSync(0, 'utf8')));
    process.exit(0);
  }
  if (sub === 'check-scope-verdict') {
    process.stdout.write(checkScopeVerdict(fs.readFileSync(0, 'utf8')));
    process.exit(0);
  }
  if (sub === 'canonical-path') {
    process.stdout.write(canonicalPath(rest[0] || ''));
    process.exit(0);
  }
  if (sub === 'claim-cache-write') {
    process.exit(writeClaimCache(process.env.CLAIM_CACHE_PATH || '', rest));
  }
  if (sub === 'claim-cache-read') {
    process.stdout.write(readClaimCache(process.env.CLAIM_CACHE_PATH || '', process.env));
    process.exit(0);
  }
  if (sub === 'parse-claim') {
    process.stdout.write(parseClaimResult(process.env.CLAIM_RAW || ''));
    process.exit(0);
  }
  if (sub === 'parse-complete') {
    process.stdout.write(parseCompleteResult(process.env.COMPLETE_RAW || ''));
    process.exit(0);
  }
  if (sub === 'parse-observation') {
    process.stdout.write(parseObservation(process.env.INSPECT_RAW || '', process.env.TODO_RAW || ''));
    process.exit(0);
  }
  if (sub === 'emit-q1-failure') {
    process.stdout.write(emitQ1Failure(process.env));
    process.exit(0);
  }
  if (sub === 'is-expired') {
    const t = Date.parse(process.env.EXPIRES_AT || '');
    process.stdout.write(Number.isFinite(t) && t <= Date.now() ? '1' : '0');
    process.exit(0);
  }
  process.stderr.write(`todo-helpers: unknown subcommand ${sub || ''}\n`);
  process.exit(2);
}

module.exports = {
  agentDirPageMeta,
  resolveAgentDirPages,
  taskRepositoryFromRemote,
  renderTodoPlan,
  todoScopeInfo,
  writeScopeVerdict,
  checkScopeVerdict,
  canonicalPath,
  writeClaimCache,
  readClaimCache,
  parseClaimResult,
  parseCompleteResult,
  parseObservation,
  emitQ1Failure,
};
