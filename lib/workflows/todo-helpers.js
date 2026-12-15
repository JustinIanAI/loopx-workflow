// @ts-check
'use strict';

/** Typed Todo & Lease helpers + Slice 2 native Todo / user_gate projection. */
/* eslint-disable max-len */
const fs = require('node:fs'), path = require('node:path'), { FlowFailure } = require('./runtime'), { verifyContractSpec, extractAcMatrix } = require('../contract-spec'), { resolveFeatureIdentity } = require('../feature-identity'), { extractFirstJsonObject } = require('../infra/json'), PROPOSAL_SCHEMA = 'loopx_planning_batch_proposal_v1';

/** @param {string} file */
function agentDirPageMeta(file) {
  let raw = ''; try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return 'BAD'; }
  const payload = extractFirstJsonObject(raw); if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'BAD';
  if (payload.ok === false && payload.error_code === 'goal_not_registered') return 'GOAL_MISSING';
  if (payload.ok !== true) return 'BAD';
  const next = payload.next_cursor; if (next == null || next === '') return 'END';
  if (typeof next !== 'string' || /[\s\u0000]/.test(next)) return 'BAD';
  return `NEXT ${next}`;
}

/** @param {string} dir @param {string} envRaw */
function resolveAgentDirPages(dir, envRaw) {
  const fold = (/** @type {string} */ v) => String(v || '').trim().toLowerCase().replace(/ /g, '-');
  const write = (/** @type {string} */ verdict, /** @type {{ owner?: string, env?: string, registered?: string[] }} */ fields = {}) => {
    fs.writeFileSync(path.join(dir, 'verdict'), verdict); fs.writeFileSync(path.join(dir, 'owner'), fields.owner || ''); fs.writeFileSync(path.join(dir, 'env_id'), fields.env || ''); fs.writeFileSync(path.join(dir, 'registered'), (fields.registered || []).join('\n'));
  };
  const files = fs.readdirSync(dir).filter((name) => /^page-\d+\.json$/.test(name)).sort();
  let goalMissing = false; let declared = null; /** @type {string[]} */ const registered = [];
  for (const name of files) {
    const payload = extractFirstJsonObject(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { write('LOOKUP_FAILED'); return; }
    if (payload.ok === false && payload.error_code === 'goal_not_registered') { goalMissing = true; continue; }
    if (payload.ok !== true) { write('LOOKUP_FAILED'); return; }
    const count = Number(payload.registered_agent_count); if (Number.isFinite(count)) declared = declared == null ? count : Math.max(declared, count);
    for (const row of Array.isArray(payload.rows) ? payload.rows : []) { if (!row || row.registered !== true || typeof row.agent_id !== 'string' || !row.agent_id) continue; if (!registered.includes(row.agent_id)) registered.push(row.agent_id); }
  }
  if (goalMissing) { write('GOAL_MISSING'); return; }
  if (declared != null && declared > registered.length) { write('LOOKUP_FAILED'); return; }
  if (envRaw) { const match = registered.find((id) => id === envRaw || fold(id) === fold(envRaw)); if (match) write('OK', { owner: match }); else write('UNREGISTERED', { env: envRaw, registered }); return; }
  if (registered.length === 1) write('OK', { owner: registered[0] }); else if (registered.length === 0) write('MISSING'); else write('AMBIGUOUS', { registered });
}

/** @param {string} url */
function taskRepositoryFromRemote(url) {
  let u = String(url || '').trim(); let m = u.match(/^git@([^:]+):(.+)$/); if (m) u = `https://${m[1]}/${m[2]}`;
  m = u.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/); if (!m) return '';
  return `git:${m[1]}/${m[2]}`;
}

/** @param {NodeJS.ProcessEnv} env */
function renderTodoPlan(env) {
  const planRaw = env.PLAN_RAW || '', specRaw = env.SPEC_RAW || '{}', feature = env.FEATURE || '', goalId = env.GOAL_ID || '', agentId = env.AGENT_ID || '', contractSha = env.CONTRACT_SHA || '', taskRepo = env.TASK_REPO || '', formatJson = env.FORMAT_JSON === 'true';
  /** @type {any} */ let plan; try { plan = JSON.parse(planRaw); } catch (err) { process.stderr.write(`[-] [FAIL-CLOSED] loopx todo plan 输出非有效 JSON: ${err instanceof Error ? err.message : String(err)}\n`); return 1; }
  if (!plan || plan.ok !== true || plan.read_only !== true) { process.stderr.write(`[-] [FAIL-CLOSED] loopx todo plan 未确认只读成功 (ok=${plan && plan.ok}, read_only=${plan && plan.read_only})\n`); return 1; }
  /** @type {Record<string, any>} */ let spec = {}; try { spec = JSON.parse(specRaw); } catch (_) { spec = {}; }
  const summary = { ok: true, read_only: true, feature, goal_id: goalId, agent_id: agentId, contract_sha: contractSha, task_domain: 'code', task_repository: taskRepo || null, contract_summary: { zero_story: Boolean(spec.zero_story), story_ids: Array.isArray(spec.story_ids) ? spec.story_ids : [], allowed_write_scopes: Array.isArray(spec.allowed_write_scopes) ? spec.allowed_write_scopes : [] }, loopx_plan: plan };
  if (formatJson) { process.stdout.write(JSON.stringify(summary, null, 2) + '\n'); return 0; }
  const scopes = summary.contract_summary.allowed_write_scopes, stories = summary.contract_summary.story_ids, existing = Array.isArray(plan.existing_todos) ? plan.existing_todos.length : 0, runnable = Array.isArray(plan.runnable_todo_ids) ? plan.runnable_todo_ids.length : 0, blocking = Array.isArray(plan.blocking_todo_ids) ? plan.blocking_todo_ids.length : 0;
  console.log('[✓] todo plan 只读检查点完成（零 Todo 写入）'); console.log(`    Feature        : ${feature}`); console.log(`    Goal           : ${goalId}`); console.log(`    Agent          : ${agentId}`); console.log(`    Contract SHA   : ${contractSha}`);
  console.log(`    Stories        : ${stories.length ? stories.join(', ') : '(0 Story / Technical Requirement)'}`); console.log(`    Write Scopes   : ${scopes.length ? scopes.join(', ') : '(未声明)'}`); console.log(`    Task Repository: ${taskRepo || '(未解析到 origin remote)'}`);
  console.log(`    LoopX Frontier : existing=${existing}, runnable=${runnable}, blocking=${blocking}, input_digest=${plan.input_digest || ''}`);
  console.log(`    下一步         : 使用原生 loopx todo add --goal-id ${goalId} --role agent --task-domain code${taskRepo ? ` --task-repository ${taskRepo}` : ''} --required-write-scope <glob> --text '<task>' 创建受管 Todo。`);
  return 0;
}

/** @param {string} raw @param {string} todoId */
function todoScopeInfo(raw, todoId) {
  try { const d = JSON.parse(raw), arr = Array.isArray(d.todos) ? d.todos : [], t = arr.find((/** @type {any} */ x) => x && x.todo_id === todoId) || (d.todo && d.todo.todo_id === todoId ? d.todo : null); return `${(t && t.role) || 'unknown'}|${((t && t.required_write_scopes) || []).join(',')}`; } catch (_) { return ''; }
}

/** @param {string} raw */
function writeScopeVerdict(raw) { try { const d = JSON.parse(raw); if (d.ok === true) return 'true'; for (const v of (d.violations || [])) process.stderr.write(`    - 越界: ${v}\n`); return 'false'; } catch (_) { if (raw.trim()) process.stderr.write(`${raw.trim()}\n`); return 'false'; } }

/** @param {string} raw */
function checkScopeVerdict(raw) {
  try {
    const d = JSON.parse(raw); if (d.ok && d.skipped) { process.stderr.write(`[!] WARN ${d.message || '跳过写范围核验'}\n`); return 'SKIP'; }
    if (d.ok) return `PASS|${d.source || ''}`;
    process.stderr.write(`[-] [FAILED] ${d.message || '写范围核验失败'}，不写收据。\n`);
    for (const v of (d.slice_violations || [])) process.stderr.write(`    - Slice 越出契约 Allowed Write Scope: ${v}\n`);
    for (const v of (d.path_violations || [])) process.stderr.write(`    - 越界: ${v}\n`);
    return 'FAIL';
  } catch (_) { process.stderr.write(`[-] [FAIL-CLOSED] 写范围守卫返回异常: ${raw}\n`); return 'FAIL'; }
}

/** @param {string} raw */
function canonicalPath(raw) { const absolute = path.resolve(raw); try { return fs.realpathSync(absolute); } catch (_) { return absolute; } }

/** @param {string} target @param {string[]} args */
function writeClaimCache(target, args) {
  const [op, goalId, todoId, agentId, registryPath, handoffMode, baselineHead] = args, payload = { schema_version: 'loopx_flow_claim_cache_v0', claim_operation_id: op, goal_id: goalId, todo_id: todoId, agent_id: agentId, registry_path: registryPath, handoff_mode: handoffMode, baseline_head: baselineHead || null, created_at: new Date().toISOString() }, tmp = `${target}.tmp.${process.pid}`;
  try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 }); fs.renameSync(tmp, target); return 0; } catch (err) { try { fs.unlinkSync(tmp); } catch (_) {} process.stderr.write(`无法写入 claim 凭证缓存: ${err instanceof Error ? err.message : String(err)}\n`); return 1; }
}

/** @param {string} target @param {NodeJS.ProcessEnv} env */
function readClaimCache(target, env) {
  const expected = { goal_id: env.CACHE_GOAL_ID || '', todo_id: env.CACHE_TODO_ID || '', agent_id: env.CACHE_AGENT_ID || '', registry_path: env.CACHE_REGISTRY_PATH || '', handoff_mode: env.CACHE_HANDOFF_MODE || '' };
  if (!fs.existsSync(target)) return 'missing\t凭证缓存不存在\n';
  /** @type {any} */ let payload; try { payload = JSON.parse(fs.readFileSync(target, 'utf8')); } catch (err) { return `invalid\t凭证缓存 JSON 损坏: ${err instanceof Error ? err.message : String(err)}\n`; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'invalid\t凭证缓存不是 JSON 对象\n';
  if (payload.schema_version !== 'loopx_flow_claim_cache_v0') return 'invalid\t凭证缓存 schema_version 不兼容\n';
  if (typeof payload.claim_operation_id !== 'string' || !payload.claim_operation_id) return 'invalid\t凭证缓存缺少 claim_operation_id\n';
  for (const field of ['goal_id', 'todo_id', 'agent_id', 'registry_path', 'handoff_mode']) if (payload[field] !== expected[field]) return `invalid\t五元组字段 ${field} 不匹配: cache=${JSON.stringify(payload[field])} current=${JSON.stringify(expected[field])}\n`;
  return `ok\t${payload.claim_operation_id}\n`;
}

/** @param {string} raw */
function parseClaimResult(raw) {
  const payload = extractFirstJsonObject(raw);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'bad\tclaim 返回不是可解析 JSON\n';
  if (payload.ok !== true) return `bad\tLoopX claim 拒绝: ${payload.error_code || 'unknown'}\n`;
  if (payload.schema_version !== 'loopx_coordination_todo_claim_result_v0') return `bad\tclaim schema_version 不在白名单: ${payload.schema_version || 'missing'}\n`;
  if (typeof payload.claim_operation_id !== 'string' || !payload.claim_operation_id) return 'bad\tclaim 返回缺少 claim_operation_id\n';
  if (payload.handoff_mode !== 'hard_lease' && payload.handoff_mode !== 'soft_claim') return `bad\tclaim handoff_mode 未知: ${payload.handoff_mode || 'missing'}\n`;
  return `ok\t${payload.claim_operation_id}\t${payload.handoff_mode}\n`;
}

/** @param {string} raw */
function parseCompleteResult(raw) {
  const payload = extractFirstJsonObject(raw);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'bad\tcomplete 返回不是可解析 JSON\n';
  if (payload.ok !== true) return `bad\tLoopX complete 拒绝: ${payload.error_code || payload.reason_code || 'unknown'}\n`;
  if (payload.schema_version !== 'loopx_coordination_todo_terminal_lifecycle_result_v0') return `bad\tcomplete schema_version 不在白名单: ${payload.schema_version || 'missing'}\n`;
  if (payload.completed !== true || payload.status !== 'done') return `bad\tcomplete 未确认原子完成: status=${payload.status || 'missing'} completed=${payload.completed}\n`;
  return 'ok\n';
}

/** @param {string} inspectRaw @param {string} todoRaw */
function parseObservation(inspectRaw, todoRaw) {
  const inspect = extractFirstJsonObject(inspectRaw), todoPayload = extractFirstJsonObject(todoRaw);
  if (!inspect || typeof inspect !== 'object' || Array.isArray(inspect)) return 'bad\t无法解析 task-lease inspect\n';
  if (inspect.ok !== true) return `bad\ttask-lease inspect 拒绝: ${inspect.error_code || 'unknown'}\n`;
  if (!todoPayload || typeof todoPayload !== 'object' || Array.isArray(todoPayload)) return 'bad\t无法解析 todo list\n';
  if (todoPayload.ok !== true) return `bad\ttodo list 拒绝: ${todoPayload.error_code || 'unknown'}\n`;
  const todo = todoPayload.todo && typeof todoPayload.todo === 'object' ? todoPayload.todo : null; if (!todo) return 'bad\ttodo list 未返回目标 Todo\n';
  const lease = inspect.lease && typeof inspect.lease === 'object' ? inspect.lease : null;
  const mode = typeof inspect.handoff_mode === 'string' ? inspect.handoff_mode : '', active = inspect.active === true ? 'true' : 'false', leaseStatus = lease && typeof lease.status === 'string' ? lease.status : '', leaseOwner = lease && typeof lease.owner === 'string' ? lease.owner : '', expiresAt = lease && typeof lease.expires_at === 'string' ? lease.expires_at : '', todoStatus = typeof todo.status === 'string' ? todo.status : '', todoClaimed = typeof todo.claimed_by === 'string' ? todo.claimed_by : '', todoDone = todo.done === true ? 'true' : 'false';
  return `${['ok', mode, active, leaseStatus, leaseOwner, expiresAt, todoStatus, todoClaimed, todoDone].join('|')}\n`;
}

/** @param {NodeJS.ProcessEnv} env */
function emitQ1Failure(env) {
  const goalId = env.Q1_GOAL_ID || '', todoId = env.Q1_TODO_ID || '', owner = env.Q1_OWNER || '', action = env.Q1_ACTION || 'claim_task';
  const payload = { ok: false, schema_version: 'loopx_flow_todo_q1_result_v0', error_code: env.Q1_CODE || 'claim_receipt_unavailable', recovery: { action, execution_authority_granted: false, reason: env.Q1_REASON || '', next: env.Q1_NEXT || '', claim: { command: 'loopx todo claim', cli_args: ['--goal-id', goalId, '--todo-id', todoId, '--agent-id', owner, '--claimed-by', owner] } }, loopx_task_lease_inspect: extractFirstJsonObject(env.INSPECT_RAW || ''), loopx_todo: extractFirstJsonObject(env.TODO_RAW || '') };
  return `${JSON.stringify(payload)}\n`;
}

if (require.main === module) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === 'agent-dir-page-meta') { process.stdout.write(agentDirPageMeta(rest[0] || '')); process.exit(0); }
  if (sub === 'agent-dir-resolve') { resolveAgentDirPages(rest[0] || '', process.env.LOOPX_AGENT_ID || ''); process.exit(0); }
  if (sub === 'repo-from-remote') { const out = taskRepositoryFromRemote(rest[0] || ''); if (!out) process.exit(1); process.stdout.write(out); process.exit(0); }
  if (sub === 'todo-plan-render') process.exit(renderTodoPlan(process.env));
  if (sub === 'todo-scope-info') { process.stdout.write(todoScopeInfo(fs.readFileSync(0, 'utf8'), rest[0] || '')); process.exit(0); }
  if (sub === 'write-scope-verdict') { process.stdout.write(writeScopeVerdict(fs.readFileSync(0, 'utf8'))); process.exit(0); }
  if (sub === 'check-scope-verdict') { process.stdout.write(checkScopeVerdict(fs.readFileSync(0, 'utf8'))); process.exit(0); }
  if (sub === 'canonical-path') { process.stdout.write(canonicalPath(rest[0] || '')); process.exit(0); }
  if (sub === 'claim-cache-write') process.exit(writeClaimCache(process.env.CLAIM_CACHE_PATH || '', rest));
  if (sub === 'claim-cache-read') { process.stdout.write(readClaimCache(process.env.CLAIM_CACHE_PATH || '', process.env)); process.exit(0); }
  if (sub === 'parse-claim') { process.stdout.write(parseClaimResult(process.env.CLAIM_RAW || '')); process.exit(0); }
  if (sub === 'parse-complete') { process.stdout.write(parseCompleteResult(process.env.COMPLETE_RAW || '')); process.exit(0); }
  if (sub === 'parse-observation') { process.stdout.write(parseObservation(process.env.INSPECT_RAW || '', process.env.TODO_RAW || '')); process.exit(0); }
  if (sub === 'emit-q1-failure') { process.stdout.write(emitQ1Failure(process.env)); process.exit(0); }
  if (sub === 'is-expired') { const t = Date.parse(process.env.EXPIRES_AT || ''); process.stdout.write(Number.isFinite(t) && t <= Date.now() ? '1' : '0'); process.exit(0); }
  process.stderr.write(`todo-helpers: unknown subcommand ${sub || ''}\n`); process.exit(2);
}

module.exports = {
  agentDirPageMeta, resolveAgentDirPages, taskRepositoryFromRemote, renderTodoPlan, todoScopeInfo, writeScopeVerdict, checkScopeVerdict, canonicalPath, writeClaimCache, readClaimCache, parseClaimResult, parseCompleteResult, parseObservation, emitQ1Failure,
  parseProjectArgs(argv) {
    const o = { feature: '', planFile: '', execute: false, dryRun: false, goalId: '', supersede: [] };
    for (let i = 0; i < argv.length; i += 1) { const a = argv[i];
      if (a === '--plan' || a === '--goal-id' || a === '--supersede') { const v = argv[++i] || ''; if (!v) throw new FlowFailure(`[-] [FAIL-CLOSED] todo project ${a} 需要参数值`, 2); if (a === '--plan') o.planFile = v; else if (a === '--goal-id') o.goalId = v; else for (const id of v.split(',')) { const t = id.trim(); if (t) o.supersede.push(t); } }
      else if (a === '--execute') o.execute = true; else if (a === '--dry-run') o.dryRun = true; else if (a.startsWith('--')) throw new FlowFailure(`[-] [FAIL-CLOSED] todo project 未知参数: ${a}`, 2);
      else if (!o.feature) o.feature = a; else throw new FlowFailure(`[-] [FAIL-CLOSED] todo project 只接受一个 <feature>，多余参数: ${a}`, 2);
    }
    if (o.execute && o.dryRun) throw new FlowFailure('[-] [FAIL-CLOSED] todo project --execute 与 --dry-run 互斥，不能同时指定。', 2);
    return o;
  },
  loadFrozenContract(ctx, opts) {
    const feature = opts.feature || ctx.featureFromBranch(); if (!feature) throw new FlowFailure('[-] [FAIL-CLOSED] todo project 无法解析 Feature 身份：请指定 <feature> 或检出 feature/<name>[/<slice>] 分支。', 2);
    const file = path.join(ctx.featurePath(feature), '04-contract.md'); if (!fs.existsSync(file)) throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到契约文件: ${file}`);
    const contractText = fs.readFileSync(file, 'utf8'); if (!/Contract-Status.*FROZEN & APPROVED/.test(contractText)) throw new FlowFailure(`[-] [FAIL-CLOSED] 阶段 4 契约未冻结或未批准: ${file}\n💡 修复指令: 先执行 loopx-flow approve contract ${feature}`);
    const ident = resolveFeatureIdentity({ cliFeature: feature, cliGoalId: opts.goalId, branch: ctx.branch(), contractText, registryPath: ctx.registryPath, mode: 'write' }); if (!ident.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] todo project Goal 身份解析失败 (${ident.code}): ${ident.message}`);
    let reg = null; try { reg = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8')); } catch (_) { reg = null; }
    const goals = reg && Array.isArray(reg.goals) ? reg.goals : [], names = [ident.goal_id, `${feature}-feature`]; let g = null; for (const x of goals) if (x && (names.includes(String(x.id || '')) || names.includes(String(x.goal_id || '')))) { g = x; break; }
    if (!g) throw new FlowFailure(`[-] [FAIL-CLOSED] 目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: ${ident.goal_id})`);
    const locked = String((g.control_plane && g.control_plane.progress_review && g.control_plane.progress_review.contract_revision) || (g.progress_review && g.progress_review.contract_revision) || ''), contractSha = ctx.sha256File(file);
    if (!locked) throw new FlowFailure(`[-] [FAIL-CLOSED] 契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION)：${ident.goal_id}`);
    if (locked !== contractSha) throw new FlowFailure(`[-] [FAIL-CLOSED] 契约指纹与 Goal 锁定值不一致 (CONTRACT_TAMPERED): 当前 ${contractSha}，锁定 ${locked}`);
    const stories = path.join(ctx.featurePath(feature), '03-stories.md'), hasStories = fs.existsSync(stories);
    return { feature, goalId: ident.goal_id, contract: file, contractText, contractSha, spec: verifyContractSpec({ contractText, storiesText: hasStories ? fs.readFileSync(stories, 'utf8') : '', hasStoriesFile: hasStories }) };
  },
  validateProposal(raw) {
    const errs = []; if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new FlowFailure('[-] [FAIL-CLOSED] --plan 必须是 JSON 对象（loopx_planning_batch_proposal_v1）。');
    if (raw.schema_version !== undefined && raw.schema_version !== PROPOSAL_SCHEMA) errs.push(`schema_version 必须为 ${PROPOSAL_SCHEMA}`);
    if (typeof raw.expected_provider_revision !== 'string' || !raw.expected_provider_revision.trim()) errs.push('缺少字段: expected_provider_revision');
    const o = raw.outcome;
    if (!o || typeof o !== 'object' || Array.isArray(o)) errs.push('缺少字段: outcome');
    else {
      if (typeof o.objective !== 'string' || !o.objective.trim()) errs.push('outcome 缺少字段: objective');
      if (!Array.isArray(o.requirements) || o.requirements.length === 0) errs.push('outcome 缺少字段: requirements');
      else { const ids = new Set(); for (let i = 0; i < o.requirements.length; i += 1) { const r = o.requirements[i]; if (!r || typeof r !== 'object' || Array.isArray(r)) { errs.push(`outcome.requirements[${i}] 必须是对象`); continue; }
        if (typeof r.id !== 'string' || !r.id.trim()) errs.push(`outcome.requirements[${i}] 缺少字段: id`); else { if (ids.has(r.id)) errs.push(`outcome.requirements[${i}].id 重复: ${r.id}`); ids.add(r.id); if (!/^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/.test(r.id)) errs.push(`outcome.requirements[${i}].id 格式非法: ${r.id}`); }
        if (typeof r.description !== 'string' || !r.description.trim()) errs.push(`outcome.requirements[${i}] 缺少字段: description`); } }
      if (!o.source || typeof o.source !== 'object' || Array.isArray(o.source)) errs.push('outcome 缺少字段: source');
      else { if (typeof o.source.ref !== 'string' || !o.source.ref.trim()) errs.push('outcome.source 缺少字段: ref'); else if (!/^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/.test(o.source.ref)) errs.push('outcome.source.ref 格式非法');
        if (typeof o.source.summary !== 'string' || !o.source.summary.trim()) errs.push('outcome.source 缺少字段: summary'); }
    }
    if (!Array.isArray(raw.todos) || raw.todos.length === 0) errs.push('缺少字段: todos');
    else { if (raw.todos.length > 64) errs.push('todos 超过 64 项'); const texts = new Set(); for (let i = 0; i < raw.todos.length; i += 1) { const t = raw.todos[i]; if (!t || typeof t !== 'object' || Array.isArray(t)) { errs.push(`todos[${i}] 必须是对象`); continue; }
      if (typeof t.text !== 'string' || !t.text.trim()) errs.push(`todos[${i}] 缺少字段: text`); else { if (texts.has(t.text)) errs.push(`todos[${i}].text 重复`); texts.add(t.text); }
      if (typeof t.action_kind !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(t.action_kind)) errs.push(`todos[${i}].action_kind 非法或缺失`);
      if (t.priority !== undefined && !/^P[0-4]$/.test(String(t.priority))) errs.push(`todos[${i}].priority 非法`); } }
    if (errs.length) throw new FlowFailure(`[-] [FAIL-CLOSED] --plan 不符合 ${PROPOSAL_SCHEMA}: ${errs.join('; ')}`);
    const todos = []; for (const t of raw.todos) todos.push({ text: t.text, action_kind: t.action_kind, ...(t.priority ? { priority: String(t.priority) } : {}), ...(t.target_key ? { target_key: String(t.target_key) } : {}) });
    return { expected_provider_revision: raw.expected_provider_revision.trim(), outcome: o, todos, ...(raw.input_digest ? { input_digest: String(raw.input_digest) } : {}), ...(raw.outcome_id ? { outcome_id: String(raw.outcome_id) } : {}), ...(raw.operation_id ? { operation_id: String(raw.operation_id) } : {}) };
  },
  defaultProposal(c) {
    const sha12 = c.contractSha.slice(0, 12), rows = [];
    for (const raw of extractAcMatrix(c.contractText).split(/\r?\n/)) {
      const line = raw.trim(); if (!line.startsWith('|')) continue; const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|'); for (let i = 0; i < cells.length; i += 1) cells[i] = cells[i].trim();
      if (!cells.length) continue; const ac = cells[0].replace(/`/g, '').trim(); if (!/^AC-[A-Za-z0-9_-]+$/.test(ac)) continue;
      const tags = [ac], rest = cells.slice(1); for (const cell of rest) { for (const m of cell.matchAll(/\b(?:REQ-[A-Z0-9-]+|TR-[A-Za-z0-9_-]+|Story-[A-Za-z0-9_-]+|ADR-\d{4})\b/g)) if (!tags.includes(m[0])) tags.push(m[0]); }
      const parts = []; for (const cell of rest) if (cell) parts.push(cell); const assertion = parts.join(' ').replace(/\s+/g, ' ').trim() || ac, key = ac.toLowerCase(), marker = `wf-task:${c.feature}:${sha12}:${key}`;
      let tagText = ''; for (const t of tags) tagText += `[${t}]`;
      rows.push({ key, ac, requirement: assertion.slice(0, 2000), todo: { text: `${tagText} ${assertion} [${marker}]`, action_kind: 'implement', priority: 'P1', target_key: key } });
    }
    if (!rows.length) throw new FlowFailure('[-] [FAIL-CLOSED] 契约中未找到可投影的 AC 任务行（需要 AC 矩阵 / Feature-level AC）；请提供 --plan 或补齐契约 AC 矩阵。');
    const requirements = [], ids = new Set(); for (const r of rows) { const id = ids.has(r.ac) ? `${r.ac}-${requirements.length + 1}` : r.ac; ids.add(id); requirements.push({ id, description: r.requirement }); }
    const todos = []; for (const r of rows) todos.push(r.todo);
    return { expected_provider_revision: '', outcome: { objective: `Deliver ${c.feature} under frozen contract ${sha12}`, requirements, source: { ref: `contract:${c.feature}`, summary: 'Frozen 04-contract.md AC / task projection' } }, todos };
  },
  listTodos(ctx, goalId, role) {
    const r = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', role]);
    if (r.status === 0 && r.payload && Array.isArray(r.payload.todos)) return { ok: true, todos: r.payload.todos, payload: r.payload };
    const raw = String(r.raw || '').trim(), err = String(r.stderr || '').trim();
    return { ok: false, unavailable: !raw && !err, todos: [], diagnostic: r.diagnostic || err || raw || '无法读取 todo list' };
  },
  classifyGate(todos, scopeKey, evidence) {
    const rows = []; for (const t of todos || []) if (t && t.task_class === 'user_gate' && t.decision_scope && t.decision_scope.scope_key === scopeKey && !t.superseded_by) rows.push(t);
    let approved = null, conflict = null, open = null; for (const t of rows) { if (t.decision_outcome === 'approve') approved = t; else if (t.decision_outcome && t.decision_outcome !== 'approve' && !conflict) conflict = t; else if (!t.decision_outcome) open = t; }
    if (approved) { if (evidence !== undefined && String(approved.evidence || '') !== evidence) throw new FlowFailure(`[-] [FAIL-CLOSED] user_gate 冲突：既有 approve evidence 与本次不一致 (todo_id=${approved.todo_id || ''})；拒绝覆盖历史授权。`); return { state: 'approved', row: approved }; }
    if (conflict) throw new FlowFailure(`[-] [FAIL-CLOSED] user_gate 冲突：既有记录 decision_outcome=${conflict.decision_outcome} (todo_id=${conflict.todo_id || ''})，不得覆盖为 approve。`);
    if (rows.length > 1) throw new FlowFailure('[-] [FAIL-CLOSED] user_gate 冲突：同一 decision_scope 存在多条待决记录。');
    if (open) return { state: 'open', row: open }; return { state: 'none' };
  },
  addUserGate(ctx, o) {
    const add = ctx.readLoopxJson('todo.add', ['--format', 'json', 'todo', 'add', '--goal-id', o.goalId, '--role', 'user', '--task-class', 'user_gate', '--text', o.text, '--decision-scope', o.decisionScope, '--global-gate', '--agent-id', o.agent, '--operation-id', o.operationId]);
    if (add.status !== 0 || !add.payload || add.payload.ok === false) throw new FlowFailure(`[-] [FAIL-CLOSED] 写 user_gate 失败: ${add.raw || add.stderr || (add.diagnostic || '')}`);
    const todoId = add.payload.todo_id || (add.payload.todo && add.payload.todo.todo_id); if (!todoId) throw new FlowFailure('[-] [FAIL-CLOSED] user_gate 未返回 todo_id');
    return { todo_id: String(todoId), already_exists: Boolean(add.payload.already_exists) };
  },
  completeUserGate(ctx, o) {
    const listed = this.listTodos(ctx, o.goalId, 'user');
    if (!listed.ok && listed.unavailable && o.skipIfUnavailable) return { ok: true, todo_id: '', idempotent: false, skipped: true, verified: false };
    if (!listed.ok && !listed.unavailable) throw new FlowFailure(`[-] [FAIL-CLOSED] 读取 user_gate 授权记录失败: ${listed.diagnostic}`);
    let todoId = ''; if (listed.ok) { const cls = this.classifyGate(listed.todos, o.scopeKey, o.evidence); if (cls.state === 'approved') return { ok: true, todo_id: String(cls.row.todo_id || ''), idempotent: true, verified: true }; if (cls.state === 'open') todoId = String(cls.row.todo_id || ''); }
    if (!todoId) todoId = this.addUserGate(ctx, o).todo_id;
    const complete = ctx.readLoopxJson('todo.complete', ['--format', 'json', 'todo', 'complete', '--goal-id', o.goalId, '--todo-id', todoId, '--agent-id', o.agent, '--decision-outcome', 'approve', '--evidence', o.evidence]);
    if (complete.status !== 0 || !complete.payload || complete.payload.ok === false) throw new FlowFailure(`[-] [FAIL-CLOSED] 完成 user_gate 授权记录失败: ${complete.raw || complete.stderr || (complete.diagnostic || '')}`);
    if (listed.ok) { const after = this.listTodos(ctx, o.goalId, 'user'); if (after.ok) this.classifyGate(after.todos, o.scopeKey, o.evidence); }
    return { ok: true, todo_id: todoId, idempotent: false, verified: listed.ok };
  },
  completeGate1(ctx, o) { return this.completeUserGate(ctx, { goalId: o.goalId, agent: o.agent, evidence: o.evidence, scopeKey: o.contractSha, decisionScope: `other:goal:${o.contractSha}`, text: `Gate1 specification authorization: ${o.feature}`, operationId: `wf-gate:${o.feature}:gate1:${o.contractSha.slice(0, 12)}` }); },
  gate2ScopeKey(contractSha, pr, head) { return `${contractSha}:gate2:${String(pr)}:${String(head || '').slice(0, 12)}`; },
  completeGate2(ctx, o) { const scopeKey = this.gate2ScopeKey(o.contractSha, o.pr, o.head), h12 = String(o.head || '').slice(0, 12); return this.completeUserGate(ctx, { goalId: o.goalId, agent: o.agent, evidence: o.evidence, scopeKey, skipIfUnavailable: o.skipIfUnavailable !== false, decisionScope: `other:goal:${scopeKey}`, text: `Gate2 release authorization: ${o.feature} PR #${o.pr}`, operationId: `wf-gate:${o.feature}:gate2:${String(o.pr)}:${h12}` }); },
  markerFromTodo(t, feature) {
    const esc = String(feature).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), reNote = new RegExp(`^wf-task:${esc}:([0-9a-f]{12}):([A-Za-z0-9._-]+)$`), reText = new RegExp(`\\[wf-task:${esc}:([0-9a-f]{12}):([A-Za-z0-9._-]+)\\]`);
    const note = typeof t.note === 'string' ? t.note.trim() : ''; let m = note.match(reNote); if (!m && typeof t.text === 'string') m = t.text.match(reText); return m ? { sha12: m[1], key: m[2] } : null;
  },
  buildTasks(ctx, c, proposal, supersede) {
    const sha12 = c.contractSha.slice(0, 12), repo = taskRepositoryFromRemote(String(ctx.git(['remote', 'get-url', 'origin']).stdout || '').trim()), contractScopes = Array.isArray(c.spec.allowed_write_scopes) ? c.spec.allowed_write_scopes : [], missing = [];
    if (!repo) missing.push('task_repository'); if (!contractScopes.length) missing.push('required_write_scopes');
    if (missing.length) throw new FlowFailure(`[-] [FAIL-CLOSED] 隔离三元组缺失: ${missing.join(', ')}（task_domain=code / task_repository 取自真实 origin remote / required_write_scopes 来自契约非空声明）`);
    const seen = new Set(), tasks = [];
    for (let i = 0; i < proposal.todos.length; i += 1) { const t = proposal.todos[i], base = t.target_key ? String(t.target_key).replace(/[^A-Za-z0-9._-]/g, '-') : `task-${String(i + 1).padStart(3, '0')}`, key = seen.has(base) ? `${base}-${i + 1}` : base;
      if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 task_key: ${base}`); seen.add(key); let scopes = contractScopes.slice();
      if (Array.isArray(t.required_write_scopes) && t.required_write_scopes.length) { scopes = []; for (const raw of t.required_write_scopes) { const s = String(raw).trim(); if (s) scopes.push(s); } for (const s of scopes) if (!contractScopes.includes(s)) throw new FlowFailure(`[-] [FAIL-CLOSED] 任务 required_write_scopes 未在契约声明内: ${s}`); }
      if (!scopes.length) throw new FlowFailure('[-] [FAIL-CLOSED] 隔离三元组缺失: required_write_scopes');
      tasks.push({ key, text: t.text, action_kind: t.action_kind, ...(t.priority ? { priority: t.priority } : {}), task_domain: 'code', task_repository: repo, required_write_scopes: scopes, operation_id: `wf-task:${c.feature}:${sha12}:${key}`, note: `wf-task:${c.feature}:${sha12}:${key}` }); }
    const desired = new Set(); for (const t of tasks) desired.add(`${sha12}:${t.key}`);
    const agentRows = this.listTodos(ctx, c.goalId, 'agent'); if (!agentRows.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 读取 agent Todo 列表失败: ${agentRows.diagnostic}`);
    const stale = []; for (const t of agentRows.todos) { if (!t || t.done === true || t.status === 'done' || t.superseded_by) continue; const marker = this.markerFromTodo(t, c.feature); if (marker && marker.sha12 === sha12 && desired.has(`${marker.sha12}:${marker.key}`)) continue;
      const looks = marker || (t.task_domain === 'code' && t.task_repository === repo && Array.isArray(t.required_write_scopes) && t.required_write_scopes.length > 0); if (!looks) continue; stale.push({ todo_id: String(t.todo_id || ''), key: marker ? marker.key : '', sha12: marker ? marker.sha12 : '', text: String(t.text || '') }); }
    const supIds = [...new Set(supersede)]; for (const id of supIds) { let ok = false; for (const s of stale) if (s.todo_id === id) { ok = true; break; } if (!ok) throw new FlowFailure(`[-] [FAIL-CLOSED] --supersede 只接受本 Feature 漂移的 open/claimed 工作流 Todo；无法 supersede: ${id}`); }
    const need = []; for (const s of stale) if (!supIds.includes(s.todo_id) && s.todo_id) need.push(s.todo_id);
    if (need.length) { let hint = ''; for (const id of need) hint += ` --supersede ${id}`; throw new FlowFailure(`[-] [FAIL-CLOSED] 契约 SHA/任务键漂移：旧 open/claimed Todo 必须先显式 --supersede: ${need.join(' ')}\n🛠️ 修复指令: 重跑时追加${hint}（仅追加显式 supersede，不覆盖历史）。`); }
    return { tasks, stale, supIds, contractScopes, taskRepository: repo, sha12 };
  },
  planGates(c, userRows, head, pr) {
    const decisionScope = `other:goal:${c.contractSha}`, scopeKey = c.contractSha, g1 = this.classifyGate(userRows, scopeKey, undefined);
    const gates = { gate1: { scope_key: scopeKey, operation_id: `wf-gate:${c.feature}:gate1:${c.contractSha.slice(0, 12)}`, text: `Gate1 specification authorization: ${c.feature}`, decision_scope: decisionScope, state: g1.state === 'none' ? 'pending_add' : g1.state, todo_id: g1.row ? String(g1.row.todo_id || '') : '' } };
    if (pr && head) { const k2 = this.gate2ScopeKey(c.contractSha, pr, head), h12 = String(head).slice(0, 12), g2 = this.classifyGate(userRows, k2, undefined); gates.gate2 = { scope_key: k2, operation_id: `wf-gate:${c.feature}:gate2:${String(pr)}:${h12}`, text: `Gate2 release authorization: ${c.feature} PR #${pr}`, decision_scope: `other:goal:${k2}`, pr: String(pr), head: String(head), state: g2.state === 'none' ? 'pending_add' : g2.state, todo_id: g2.row ? String(g2.row.todo_id || '') : '' }; }
    else gates.gate2 = { state: 'skipped', reason: '未解析到当前分支的 open PR' }; return gates;
  },
  resolveGate2Pr(ctx) {
    const branch = ctx.branch(); if (!branch || branch === 'HEAD') return { pr: '', head: '' }; let pr = '';
    try { if (ctx.gh && typeof ctx.gh.findPrNumberByHead === 'function') pr = String(ctx.gh.findPrNumberByHead(branch) || ''); } catch (_) { pr = ''; }
    if (!pr) return { pr: '', head: '' }; return { pr, head: String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim() };
  },
  syncGate2UserGate(ctx, o, auth) {
    if (!o.feature || !o.contractSha || o.contractSha === 'none') return;
    const file = path.join(ctx.featurePath(o.feature), '04-contract.md'); if (!fs.existsSync(file)) return;
    const ident = resolveFeatureIdentity({ cliFeature: o.feature, branch: ctx.branch(), contractText: fs.readFileSync(file, 'utf8'), registryPath: ctx.registryPath, mode: 'write' }); if (!ident.ok) return;
    const listed = this.listTodos(ctx, ident.goal_id, 'user'); if (!listed.ok && listed.unavailable) return;
    if (!listed.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 读取 Gate2 user_gate 授权记录失败: ${listed.diagnostic}`);
    const agent = ctx.env.LOOPX_AGENT_ID || 'loopx-flow-agent', reg = ctx.loopxRun(['register-agent', '--goal-id', ident.goal_id, '--agent-id', agent, '--execute']), out = `${reg.stdout}${reg.stderr}`;
    if (reg.status !== 0 && !/already|exist|duplicate|idempot|已注册|已存在|重复/i.test(out)) ctx.errt(`[WARN] register-agent 失败（非幂等冲突，继续审批但需人工核查）: ${out}\n`);
    const epoch = auth.authEpoch(ctx) ? `;authorization_mode_epoch=${auth.authEpoch(ctx)}` : '';
    const evidence = `authorization_mode=single_owner;gate=2;contract_sha=${o.contractSha};feature=${o.feature};principal=${o.principal};risk_acceptance=${auth.authRisk(ctx)};pr=${o.pr};head=${o.head}${epoch}`;
    this.completeGate2(ctx, { goalId: ident.goal_id, feature: o.feature, agent, contractSha: o.contractSha, pr: o.pr, head: o.head, evidence, skipIfUnavailable: true });
  },
  async cmdTodoProject(ctx, argv) {
    const args = this.parseProjectArgs(argv); if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 todo project。');
    const c = this.loadFrozenContract(ctx, { feature: args.feature, goalId: args.goalId }), cap = await ctx.loopx.requireCapabilities('todo');
    if (!cap.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] todo project 需要受管 Todo 能力；当前 LoopX CLI 不满足。\n${cap.diagnostic}`);
    const { resolveClaimOwner } = require('./todo'), agentId = await resolveClaimOwner(ctx, c.goalId); if (!agentId) throw new FlowFailure('[-] [FAIL-CLOSED] todo project 无法解析唯一已注册 Agent 身份，已阻断。');
    const statusBefore = ctx.readLoopxJson('status', ['--format', 'json', 'status', '--goal-id', c.goalId, '--include-task-graph']); if (statusBefore.status !== 0 || !statusBefore.payload) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 status 检查点读取失败: ${statusBefore.raw || statusBefore.stderr || statusBefore.diagnostic || ''}`);
    const planRes = ctx.readLoopxJson('todo.plan', ['--format', 'json', 'todo', 'plan', '--goal-id', c.goalId, '--agent-id', agentId, '--text', `Plan execution todos for feature ${c.feature} under frozen contract`]); if (planRes.status !== 0 || !planRes.payload) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 todo plan 检查点失败或 schema_version 不匹配（期望 loopx_task_planning_v0）。\n${planRes.raw || planRes.stderr || planRes.diagnostic || ''}`);
    let proposal; if (args.planFile) { let raw; try { raw = fs.readFileSync(args.planFile, 'utf8'); } catch (_) { throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 --plan 文件: ${args.planFile}`); } let parsed; try { parsed = JSON.parse(raw); } catch (e) { throw new FlowFailure(`[-] [FAIL-CLOSED] --plan 文件不是有效 JSON: ${e instanceof Error ? e.message : String(e)}`); } if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.read_only === true && parsed.loopx_plan) { if (parsed.feature && parsed.feature !== c.feature) throw new FlowFailure(`[-] [FAIL-CLOSED] --plan 规划映射 feature 不匹配: ${parsed.feature} != ${c.feature}`); proposal = this.defaultProposal(c); const pr = String((parsed.loopx_plan.goal_acceptance && parsed.loopx_plan.goal_acceptance.provider_revision) || parsed.expected_provider_revision || ''); if (pr) proposal.expected_provider_revision = pr; } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.loopx_plan && parsed.loopx_plan.planning_batch && parsed.loopx_plan.planning_batch.todos) proposal = this.validateProposal(parsed.loopx_plan.planning_batch); else proposal = this.validateProposal(parsed); } else proposal = this.defaultProposal(c);
    const built = this.buildTasks(ctx, { ...c, agentId }, proposal, args.supersede), userRowsRes = this.listTodos(ctx, c.goalId, 'user'); if (!userRowsRes.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 读取 user Gate Todo 列表失败: ${userRowsRes.diagnostic}`);
    const g2 = this.resolveGate2Pr(ctx), gates = this.planGates(c, userRowsRes.todos, g2.head, g2.pr), checkpointRev = String((planRes.payload.goal_acceptance && planRes.payload.goal_acceptance.provider_revision) || (statusBefore.payload.authority_read && statusBefore.payload.authority_read.provider_revision) || ''), expectedRevision = args.planFile ? proposal.expected_provider_revision : (checkpointRev || proposal.expected_provider_revision || '');
    const taskRows = []; for (const t of built.tasks) taskRows.push({ task_key: t.key, operation_id: t.operation_id, text: t.text, action_kind: t.action_kind, task_domain: t.task_domain, task_repository: t.task_repository, required_write_scopes: t.required_write_scopes, note: t.note });
    const reqIds = []; for (const s of built.stale) reqIds.push(s.todo_id);
    const base = { ok: true, dry_run: !args.execute, feature: c.feature, goal_id: c.goalId, agent_id: agentId, contract_sha: c.contractSha, contract_sha12: built.sha12, task_domain: 'code', task_repository: built.taskRepository, tasks: taskRows, gates, supersede: { required: reqIds, applied: [] } };
    if (!args.execute) { ctx.out(JSON.stringify(base, null, 2) + '\n'); return 0; }
    let planBatch = { attempted: false, ok: false, fallback: '' }, hasCurrent = false; const currentRows = this.listTodos(ctx, c.goalId, 'agent');
    if (currentRows.ok) for (const t of currentRows.todos) { if (!t || t.done || t.superseded_by) continue; const m = this.markerFromTodo(t, c.feature); if (m && m.sha12 === built.sha12) { for (const x of built.tasks) if (x.key === m.key) { hasCurrent = true; break; } } if (hasCurrent) break; }
    if (!hasCurrent) {
      const doc = { expected_provider_revision: expectedRevision || checkpointRev || 'unknown', operation_id: proposal.operation_id || `wf-batch:${c.feature}:${built.sha12}`, ...(proposal.input_digest ? { input_digest: proposal.input_digest } : {}), ...(proposal.outcome_id ? { outcome_id: proposal.outcome_id } : {}), outcome: proposal.outcome, todos: [] };
      for (const t of built.tasks) doc.todos.push({ text: t.text, action_kind: t.action_kind, ...(t.priority ? { priority: t.priority } : {}) });
      const tmp = path.join(ctx.tmpDir, `todo-project-${process.pid}-${Date.now()}.json`);
      try { fs.mkdirSync(ctx.tmpDir, { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(doc)); const pb = ctx.loopxRun(['--format', 'json', 'todo', 'plan-batch', '--goal-id', c.goalId, '--agent-id', agentId, '--document', tmp, '--dry-run']), pbText = `${pb.stdout || ''}${pb.stderr || ''}`; let pbPayload = null; try { pbPayload = JSON.parse(pb.stdout); } catch (_) {}
        if (pb.status !== 0 || (pbPayload && pbPayload.ok === false)) { if (pb.status === 0 || /ordinary planning path|wait or blocker|unsupported|not implemented|unrecognized arguments|unknown command|invalid choice/i.test(pbText)) planBatch = { attempted: true, ok: false, fallback: String((pbPayload && pbPayload.error) || pb.stderr || pb.stdout || '').trim() }; else throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 todo plan-batch 预检失败（exit ${pb.status}）: ${pbText.trim()}`); } else planBatch = { attempted: true, ok: true, fallback: '' };
      } finally { try { fs.rmSync(tmp, { force: true }); } catch (_) {} }
    }
    let revision = checkpointRev; const addedByKey = new Map();
    for (const t of built.tasks) { const addArgs = ['--format', 'json', 'todo', 'add', '--goal-id', c.goalId, '--role', 'agent', '--operation-id', t.operation_id, '--text', t.text, '--action-kind', t.action_kind, '--task-domain', 'code', '--task-repository', t.task_repository]; for (const s of t.required_write_scopes) addArgs.push('--required-write-scope', s); if (t.priority) addArgs.push('--priority', t.priority); addArgs.push('--note', t.note);
      const a = ctx.readLoopxJson('todo.add', addArgs); if (a.status !== 0 || !a.payload || a.payload.ok === false) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 todo add 失败 (${t.operation_id}): ${a.raw || a.stderr || a.diagnostic || ''}`); const id = String(a.payload.todo_id || (a.payload.todo && a.payload.todo.todo_id) || ''); if (!id) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 todo add 未返回 todo_id (${t.operation_id})`); addedByKey.set(t.key, id); if (a.payload.provider_revision) revision = String(a.payload.provider_revision); }
    let successor = ''; for (const id of addedByKey.values()) { successor = id; break; }
    const applied = [];
    for (const s of built.stale) { const claim = ctx.readLoopxJson('todo.claim', ['--format', 'json', 'todo', 'claim', '--goal-id', c.goalId, '--todo-id', s.todo_id, '--agent-id', agentId, '--claimed-by', agentId]), meta = claim.status === 0 ? parseClaimResult(claim.raw) : `bad\t${claim.raw || claim.stderr || claim.diagnostic || ''}`; if (!meta.startsWith('ok\t')) throw new FlowFailure(`[-] [FAIL-CLOSED] 漂移旧 Todo 受管 claim 失败 (${s.todo_id}): ${meta.replace(/^bad\t/, '').trim()}`);
      const claimOp = meta.split('\t')[1], succ = addedByKey.get(s.key) || successor, sup = ctx.loopxRun(['--format', 'json', 'todo', 'supersede', '--goal-id', c.goalId, '--todo-id', s.todo_id, '--agent-id', agentId, '--claim-operation-id', claimOp, '--successor-todo-id', succ, '--reason', `wf-project-drift successor=${succ}`]); let supOk = sup.status === 0; if (supOk && String(sup.stdout || '').trim().startsWith('{')) { try { if (JSON.parse(sup.stdout).ok === false) supOk = false; } catch (_) {} }
      if (!supOk) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 todo supersede 失败 (${s.todo_id}): ${sup.stdout || sup.stderr}`); applied.push(s.todo_id); }
    for (const key of ['gate1', 'gate2']) { const g = gates[key]; if (!g || g.state !== 'pending_add') continue; const r = this.addUserGate(ctx, { goalId: c.goalId, agent: agentId, text: g.text, decisionScope: g.decision_scope, operationId: g.operation_id }); g.todo_id = r.todo_id; g.state = r.already_exists ? 'existing' : 'open'; }
    const afterAgent = this.listTodos(ctx, c.goalId, 'agent'); if (!afterAgent.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 写入后读取 agent Todo 失败: ${afterAgent.diagnostic}`);
    revision = String((afterAgent.payload && afterAgent.payload.authority_read && afterAgent.payload.authority_read.provider_revision) || revision || 'unknown');
    const pm = ctx.loopxRun(['--format', 'json', 'todo', 'project-markdown', '--goal-id', c.goalId, '--provider-revision', revision, '--execute']); let pmOk = pm.status === 0; if (pmOk && String(pm.stdout || '').trim().startsWith('{')) { try { if (JSON.parse(pm.stdout).ok === false) pmOk = false; } catch (_) {} }
    if (!pmOk) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 todo project-markdown 失败: ${pm.stdout || pm.stderr}`);
    const statusAfter = ctx.readLoopxJson('status', ['--format', 'json', 'status', '--goal-id', c.goalId, '--include-task-graph']); if (statusAfter.status !== 0 || !statusAfter.payload) throw new FlowFailure(`[-] [FAIL-CLOSED] 读回 status 失败: ${statusAfter.raw || statusAfter.stderr || statusAfter.diagnostic || ''}`);
    const rbAgent = this.listTodos(ctx, c.goalId, 'agent'), rbUser = this.listTodos(ctx, c.goalId, 'user'); if (!rbAgent.ok || !rbUser.ok) throw new FlowFailure('[-] [FAIL-CLOSED] 读回 todo list 失败，无法确认投影结果。');
    for (const t of built.tasks) { const marker = `${built.sha12}:${t.key}`; let ok = false; for (const r of rbAgent.todos) { if (!r || r.superseded_by) continue; const m = this.markerFromTodo(r, c.feature); if ((m && `${m.sha12}:${m.key}` === marker) || (typeof r.text === 'string' && r.text.includes(t.text))) { ok = true; break; } } if (!ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 读回校验失败：缺少任务 ${t.operation_id}`); }
    for (const s of built.stale) { let found = null; for (const r of rbAgent.todos) if (r && String(r.todo_id || '') === s.todo_id) { found = r; break; } if (!found || !(found.superseded_by || found.done === true || found.status === 'done')) throw new FlowFailure(`[-] [FAIL-CLOSED] 读回校验失败：漂移旧 Todo 未被 supersede: ${s.todo_id}`); }
    for (const key of ['gate1', 'gate2']) { const g = gates[key]; if (!g || (g.state !== 'open' && g.state !== 'existing' && g.state !== 'approved')) continue; const rows = []; for (const r of rbUser.todos) if (r && r.task_class === 'user_gate' && r.decision_scope && r.decision_scope.scope_key === g.scope_key && !r.superseded_by) rows.push(r); if (!rows.length) throw new FlowFailure(`[-] [FAIL-CLOSED] 读回校验失败：缺少 ${key} user_gate (${g.scope_key})`); }
    const summary = { ...base, dry_run: false, executed: true, provider_revision: revision, plan_batch: planBatch, supersede: { required: reqIds, applied }, readback: { status_ok: true, agent_todo_count: rbAgent.todos.length, user_gate_count: rbUser.todos.length, todo_ids: Object.fromEntries(addedByKey) } };
    ctx.out(JSON.stringify(summary, null, 2) + '\n'); return 0;
  },
};
