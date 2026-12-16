// @ts-check
'use strict';

/**
 * Typed Todo & Lease helpers (`lib/workflows/todo-helpers.js`).
 * Slice 2 projection lives in `todo-project.js` and is re-exported below.
 */
const fs = require('node:fs');
const path = require('node:path');
const { extractFirstJsonObject } = require('../infra/json');
const todoProject = require('./todo-project');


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


module.exports = {
  ...todoProject,
  agentDirPageMeta,
  resolveAgentDirPages,
  todoScopeInfo,
  canonicalPath,
  writeClaimCache,
  readClaimCache,
  parseCompleteResult,
  parseObservation,
  emitQ1Failure,
};
