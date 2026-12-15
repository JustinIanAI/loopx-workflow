'use strict';
/**
 * Slice 2: `loopx-flow todo project` native Todo / user_gate idempotent projection (AC-5/AC-6/AC-7).
 * Fake CLI matrix + Real Isolated CLI Canary.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const { resolveLoopxExecutable } = require('../../lib/paths.js');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const FLOW_BIN = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const sandboxes = [];
after(() => { for (const dir of sandboxes) h.cleanup(dir); });

const FAKE_LOOPX_JS = `'use strict';
const fs = require('fs');
const stateFile = process.env.LOOPX_STATE_PATH;
const load = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const save = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const args = process.argv.slice(2);
const val = (n) => { const i = args.indexOf(n); return i >= 0 && i + 1 < args.length ? args[i + 1] : ''; };
const vals = (n) => { const r = []; for (let i = 0; i < args.length; i += 1) if (args[i] === n && i + 1 < args.length) r.push(args[i + 1]); return r; };
const has = (n) => args.includes(n);
const out = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
const fail = (msg, code = 1) => { process.stderr.write(msg + '\\n'); process.exit(code); };
if (args.includes('agent-directory')) out({ ok: true, schema_version: 'peer_agent_directory_v0', rows: [{ agent_id: 'dev-agent', registered: true }], registered_agent_count: 1, next_cursor: null });
const si = args.indexOf('status');
if (si >= 0) { const s = load(); out({ ok: true, projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }, authority_read: { provider_revision: s.provider_revision }, attention_queue: { items: [] }, todo_index: { todos: s.todos.map((t) => ({ todo_id: t.todo_id, role: t.role, task_class: t.task_class, status: t.status })) } }); }
const ti = args.indexOf('todo');
if (ti < 0) out({ ok: true });
const sub = args[ti + 1];
if (sub === 'plan') { const s = load(); out({ ok: true, read_only: true, dry_run: true, command: 'plan', schema_version: 'loopx_task_planning_v0', goal_id: val('--goal-id'), agent_id: val('--agent-id'), text: val('--text'), input_digest: 'digest:' + s.provider_revision, existing_todos: [], runnable_todo_ids: [], blocking_todo_ids: [], goal_acceptance: { provider_revision: s.provider_revision } }); }
if (sub === 'list') { const s = load(); const role = val('--role'); const todos = role ? s.todos.filter((t) => t.role === role) : s.todos; out({ projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }, authority_read: { provider_revision: s.provider_revision }, todos }); }
if (sub === 'plan-batch') {
  const s = load(); s.plan_batch_calls = (s.plan_batch_calls || 0) + 1;
  if (s.planBatchMode === 'fatal') { save(s); fail('boom plan-batch failure'); }
  if (s.planBatchMode === 'ordinary') { save(s); fail('Use the ordinary planning path for a Goal wait or blocker'); }
  save(s); out({ ok: true, status: 'planned', changed: false, planned_todo_count: 0 });
}
if (sub === 'add') {
  const s = load(); const op = val('--operation-id');
  const existing = op ? s.todos.find((t) => t.operation_id === op) : null;
  if (existing) out({ schema_version: 'loopx_coordination_todo_create_result_v0', ok: true, todo_id: existing.todo_id, already_exists: true, added: false, provider_revision: s.provider_revision });
  if (s.failAdd) { save(s); fail('native add rejected'); }
  const id = 'todo-' + String(s.todos.length + 1).padStart(3, '0');
  const ds = val('--decision-scope');
  const rec = { todo_id: id, role: val('--role'), status: 'open', done: false, text: val('--text'), title: val('--text').replace(/^\\[P\\d\\]\\s*/, ''), task_class: val('--task-class') || null, action_kind: val('--action-kind') || null, task_domain: val('--task-domain') || null, task_repository: val('--task-repository') || null, required_write_scopes: vals('--required-write-scope'), decision_scope: ds ? { schema_version: 'decision_scope_v0', scope_key: ds.replace(/^other:goal:/, '') } : null, decision_outcome: null, evidence: '', note: val('--note') || null, priority: val('--priority') || null, global_gate: has('--global-gate'), goal_bound: true, operation_id: op, superseded_by: null };
  s.todos.push(rec); s.provider_revision = 'sqlite:rev:' + (s.todos.length + 1); save(s);
  out({ schema_version: 'loopx_coordination_todo_create_result_v0', ok: true, todo_id: id, already_exists: false, added: true, provider_revision: s.provider_revision });
}
if (sub === 'complete') {
  const s = load(); const id = val('--todo-id'); const t = s.todos.find((x) => x.todo_id === id); if (!t) fail('todo not found: ' + id);
  const outcome = val('--decision-outcome'); const evidence = val('--evidence');
  if (t.decision_outcome && t.decision_outcome !== outcome) fail('coordination_operation_identity_mismatch');
  const same = t.decision_outcome === outcome;
  if (!same) { t.decision_outcome = outcome; t.evidence = evidence; t.done = outcome === 'approve'; t.status = outcome === 'approve' ? 'done' : t.status; }
  s.provider_revision = 'sqlite:rev:' + (s.todos.length + 1); save(s);
  out({ schema_version: 'loopx_coordination_todo_terminal_lifecycle_result_v0', ok: true, changed: !same, idempotent_replay: same, completed: t.done, status: t.status, todo_id: id, decision_outcome: t.decision_outcome, evidence: t.evidence });
}
if (sub === 'claim') {
  const s = load(); const id = val('--todo-id'); const t = s.todos.find((x) => x.todo_id === id); if (!t) fail('todo not found: ' + id);
  if (t.claimed_by && t.claimed_by !== val('--agent-id')) fail('todo already claimed');
  t.claimed_by = val('--agent-id'); save(s);
  out({ schema_version: 'loopx_coordination_todo_claim_result_v0', ok: true, claim_operation_id: 'claim-' + id, handoff_mode: 'hard_lease', todo_id: id });
}
if (sub === 'supersede') {
  const s = load(); const id = val('--todo-id'); const t = s.todos.find((x) => x.todo_id === id); if (!t) fail('todo not found: ' + id);
  t.done = true; t.status = 'done'; t.superseded_by = val('--successor-todo-id'); t.reason = val('--reason'); save(s);
  out({ ok: true, todo_id: id, superseded_by: t.superseded_by });
}
if (sub === 'project-markdown') { const s = load(); s.markdown_calls = (s.markdown_calls || 0) + 1; if (s.projectMarkdownFail) { save(s); fail('project-markdown failed'); } save(s); out({ ok: true, status: 'applied', changed: true }); }
if (sub === 'register-agent' || sub === 'sync-global' || sub === 'configure-goal') out({ ok: true });
out({ ok: true });
`;

const CONTRACT_FROZEN = [
  '# Contract: proj-demo',
  '',
  '- **Contract-Status**: FROZEN & APPROVED',
  '- **LoopX Goal**: `proj-demo-goal`',
  '- **Spec Anchors**: `REQ-GOAL-PLANNING-1`, `REQ-TODO-TRACE-1`',
  '- **Scope**: proj-demo',
  '- **Allowed Write Scope**: `lib/a.js`, `lib/b.js`',
  '- **Verification Plan**: npm run test',
  '- **依赖顺序**: Story-1 -> Story-2',
  '',
  '## AC 矩阵',
  '| AC | Story | 断言 |',
  '|---|---|---|',
  '| AC-1 | Story-1 | first behavior ok |',
  '| AC-2 | Story-2 | second behavior ok |',
  ''
].join('\n');
const STORIES = '# Stories\n\n- Story-1: alpha\n  - AC: AC-1\n- Story-2: beta\n  - AC: AC-2\n';

function setup(opts = {}) {
  const dir = h.makeSandbox('m3-project-');
  sandboxes.push(dir);
  const feature = opts.feature || 'proj-demo';
  const goalId = opts.goalId || 'proj-demo-goal';
  const contract = opts.contract || CONTRACT_FROZEN.replace(/proj-demo-goal/g, goalId).replace(/proj-demo/g, feature);
  const capsule = h.writeCapsule(dir, feature, { contract, stories: opts.stories || STORIES });
  const sha = h.sha256(contract);
  h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-12-04T00:00:00Z' });
  if (opts.lockSha !== undefined) h.registryWithGoal(dir, goalId, opts.lockSha);
  try { execSync('git remote remove origin', { cwd: dir, stdio: 'ignore' }); } catch (_) {}
  if (opts.remote !== false) execSync(`git remote add origin ${opts.remoteUrl || 'https://github.com/acme/demo.git'}`, { cwd: dir });
  const statePath = path.join(dir, '.loopx/fake-state.json');
  const state = { provider_revision: 'sqlite:rev:1', todos: [], ...(opts.state || {}) };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const js = path.join(dir, 'fake-loopx.js');
  fs.writeFileSync(js, FAKE_LOOPX_JS);
  h.mockLoopx(dir, `exec node "${js}" "$@"`);
  h.mockGh(dir, opts.gh || `if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "42"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then echo "1%https://example.test/pr/1%OPEN%%%${'a'.repeat(40)}%feature/${feature}%main"; exit 0; fi
exit 0`);
  const runP = (args, envExtra = {}) => h.run(dir, args, { LOOPX_STATE_PATH: statePath, LOOPX_AGENT_ID: 'dev-agent', ...envExtra });
  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const setState = (mut) => { const s = readState(); mut(s); fs.writeFileSync(statePath, JSON.stringify(s, null, 2)); };
  return { dir, feature, goalId, sha, capsule, contractPath: capsule.contractPath, statePath, js, runP, readState, setState };
}

function callLog(dir) {
  const file = path.join(dir, 'loopx-calls.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
}

test('todo project 默认 dry-run 零写入；--execute --dry-run 退出 2；输出任务与待决 gate 计划', () => {
  const sb = setup();
  const dry = sb.runP(['todo', 'project', sb.feature]);
  assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
  const out = JSON.parse(dry.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.dry_run, true);
  assert.equal(out.task_domain, 'code');
  assert.equal(out.task_repository, 'git:github.com/acme/demo');
  assert.deepEqual(out.tasks.map((t) => t.task_key), ['ac-1', 'ac-2']);
  assert.equal(out.tasks[0].operation_id, `wf-task:${sb.feature}:${sb.sha.slice(0, 12)}:ac-1`);
  assert.deepEqual(out.tasks[0].required_write_scopes, ['lib/a.js', 'lib/b.js']);
  assert.equal(out.gates.gate1.state, 'pending_add');
  assert.equal(out.gates.gate1.operation_id, `wf-gate:${sb.feature}:gate1:${sb.sha.slice(0, 12)}`);
  assert.equal(out.gates.gate1.decision_scope, `other:goal:${sb.sha}`);
  assert.equal(out.gates.gate2.state, 'pending_add');
  assert.equal(out.gates.gate2.pr, '42');
  assert.equal(sb.readState().todos.length, 0, 'dry-run 零 Todo 写入');
  assert.equal(sb.readState().markdown_calls, undefined, 'dry-run 不调用 project-markdown');
  const writes = callLog(sb.dir).filter((l) => !l.includes('--help')).filter((l) => /\btodo (add|complete|claim|supersede|project-markdown|plan-batch)\b/.test(l));
  assert.deepEqual(writes, [], 'dry-run 禁止任何原生写调用');

  const conflict = sb.runP(['todo', 'project', sb.feature, '--execute', '--dry-run']);
  assert.equal(conflict.status, 2);
  assert.match(conflict.stderr, /互斥/);
  assert.equal(sb.readState().todos.length, 0);
});

test('todo project 前置与隔离三元组/--plan 校验：失败均零写入并给出字段明细', () => {
  const unfrozen = setup({ contract: CONTRACT_FROZEN.replace('FROZEN & APPROVED', 'DRAFT (Pending Approval)') });
  const r1 = unfrozen.runP(['todo', 'project', unfrozen.feature]);
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /未冻结|approve contract/);
  assert.equal(unfrozen.readState().todos.length, 0);

  const tampered = setup({ lockSha: '0'.repeat(64) });
  const r2 = tampered.runP(['todo', 'project', tampered.feature]);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /CONTRACT_TAMPERED|指纹/);
  assert.equal(tampered.readState().todos.length, 0);

  const noRemote = setup({ remote: false });
  const r3 = noRemote.runP(['todo', 'project', noRemote.feature, '--execute']);
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr, /隔离三元组缺失.*task_repository/);
  assert.equal(noRemote.readState().todos.length, 0);

  const noScopesContract = CONTRACT_FROZEN.replace(/- \*\*Allowed Write Scope\*\*: `lib\/a\.js`, `lib\/b\.js`\n/, '');
  const noScopes = setup({ contract: noScopesContract });
  const r4 = noScopes.runP(['todo', 'project', noScopes.feature, '--execute']);
  assert.notEqual(r4.status, 0);
  assert.match(r4.stderr, /隔离三元组缺失.*required_write_scopes/);
  assert.equal(noScopes.readState().todos.length, 0);

  const sb = setup();
  const badPlan = path.join(sb.dir, 'bad-plan.json');
  fs.writeFileSync(badPlan, JSON.stringify({ expected_provider_revision: '', outcome: { objective: '', requirements: [] }, todos: [{ text: 'x', action_kind: 'BAD' }, { text: 'x', action_kind: 'implement' }] }));
  const r5 = sb.runP(['todo', 'project', sb.feature, '--plan', badPlan, '--execute']);
  assert.notEqual(r5.status, 0);
  assert.match(r5.stderr, /expected_provider_revision/);
  assert.match(r5.stderr, /requirements/);
  assert.match(r5.stderr, /action_kind/);
  assert.match(r5.stderr, /text 重复/);
  assert.equal(sb.readState().todos.length, 0);
  assert.ok(!callLog(sb.dir).filter((l) => !l.includes('--help')).some((l) => /\btodo add\b/.test(l)), '非法 plan 不得先写入');

  fs.writeFileSync(badPlan, '{not-json');
  const r6 = sb.runP(['todo', 'project', sb.feature, '--plan', badPlan, '--execute']);
  assert.notEqual(r6.status, 0);
  assert.match(r6.stderr, /有效 JSON/);
});

test('todo project --execute 原生写入：三元组/operation-id/note + 待决 Gate1/Gate2 + project-markdown + 读回；重复执行幂等', () => {
  const sb = setup();
  const planFile = path.join(sb.dir, 'plan.json');
  const proposal = {
    schema_version: 'loopx_planning_batch_proposal_v1',
    expected_provider_revision: 'sqlite:rev:1',
    outcome: { objective: 'Deliver via plan', requirements: [{ id: 'REQ-1', description: 'req one' }], source: { ref: 'contract:proj-demo', summary: 'plan file' } },
    todos: [{ text: '[AC-1][REQ-GOAL-PLANNING-1] custom task one', action_kind: 'implement', target_key: 'T1', priority: 'P1' }, { text: '[AC-2][REQ-TODO-TRACE-1] custom task two', action_kind: 'verify', target_key: 'T2' }]
  };
  fs.writeFileSync(planFile, JSON.stringify(proposal));
  const run1 = sb.runP(['todo', 'project', sb.feature, '--plan', planFile, '--execute']);
  assert.equal(run1.status, 0, `${run1.stdout}\n${run1.stderr}`);
  const out1 = JSON.parse(run1.stdout);
  assert.equal(out1.executed, true);
  assert.equal(out1.tasks.length, 2);
  assert.equal(out1.plan_batch.attempted, true);
  assert.equal(out1.gates.gate1.state, 'open');
  assert.equal(out1.gates.gate2.state, 'open');
  const st1 = sb.readState();
  const agent = st1.todos.filter((t) => t.role === 'agent');
  const gates = st1.todos.filter((t) => t.task_class === 'user_gate');
  assert.equal(agent.length, 2);
  assert.equal(gates.length, 2);
  for (const t of agent) {
    assert.equal(t.task_domain, 'code');
    assert.equal(t.task_repository, 'git:github.com/acme/demo');
    assert.deepEqual(t.required_write_scopes, ['lib/a.js', 'lib/b.js']);
    assert.match(t.note, new RegExp(`^wf-task:${sb.feature}:${sb.sha.slice(0, 12)}:`));
  }
  assert.ok(agent.some((t) => t.operation_id === `wf-task:${sb.feature}:${sb.sha.slice(0, 12)}:T1` && t.text === proposal.todos[0].text));
  assert.ok(gates.some((t) => t.operation_id === `wf-gate:${sb.feature}:gate1:${sb.sha.slice(0, 12)}` && t.text === `Gate1 specification authorization: ${sb.feature}` && t.decision_scope.scope_key === sb.sha && t.global_gate === true));
  const g2 = gates.find((t) => t.operation_id === `wf-gate:${sb.feature}:gate2:42:${out1.gates.gate2.head.slice(0, 12)}`);
  assert.ok(g2, 'Gate2 user_gate 必须投影');
  assert.equal(g2.decision_scope.scope_key, `${sb.sha}:gate2:42:${out1.gates.gate2.head.slice(0, 12)}`);
  assert.equal(g2.text, `Gate2 release authorization: ${sb.feature} PR #42`);
  assert.equal(st1.markdown_calls, 1);
  const log1 = callLog(sb.dir);
  assert.ok(log1.some((l) => /todo add .*--role agent .*--operation-id wf-task:/.test(l)));
  assert.ok(log1.some((l) => /todo add .*--role user .*--task-class user_gate .*--global-gate .*--agent-id dev-agent/.test(l)));
  assert.ok(log1.some((l) => /todo project-markdown .*--execute/.test(l)));
  assert.ok(log1.some((l) => /todo plan-batch .*--dry-run/.test(l)));

  const before = sb.readState();
  const run2 = sb.runP(['todo', 'project', sb.feature, '--plan', planFile, '--execute']);
  assert.equal(run2.status, 0, `${run2.stdout}\n${run2.stderr}`);
  const out2 = JSON.parse(run2.stdout);
  assert.equal(out2.plan_batch.attempted, false, '已有当前 Todo 时跳过 plan-batch 预检');
  const after = sb.readState();
  assert.equal(after.todos.length, before.todos.length, '第二次执行不得新增 Todo');
  assert.deepEqual(after.todos.map((t) => t.todo_id), before.todos.map((t) => t.todo_id));
  assert.equal(out2.supersede.applied.length, 0);
});

test('todo project 契约 SHA 漂移：无 --supersede 失败并列出 todo-id 零写入；显式 --supersede 先 claim 再 supersede 并保留历史', () => {
  const sb = setup();
  const run1 = sb.runP(['todo', 'project', sb.feature, '--execute']);
  assert.equal(run1.status, 0, `${run1.stdout}\n${run1.stderr}`);
  const oldIds = sb.readState().todos.filter((t) => t.role === 'agent').map((t) => t.todo_id);
  assert.equal(oldIds.length, 2);
  // 契约漂移：新增 AC-3 并使契约重新冻结锁定
  const drifted = CONTRACT_FROZEN.replace('- **Contract-Status**: FROZEN & APPROVED', '- **Contract-Status**: FROZEN & APPROVED\n- **Revision**: r2').replace('| AC-2 | Story-2 | second behavior ok |', '| AC-2 | Story-2 | second behavior ok changed |\n| AC-3 | Story-2 | third behavior ok |');
  fs.writeFileSync(sb.contractPath, drifted);
  execSync('git add -A && git commit -qm "drift contract"', { cwd: sb.dir });
  const newSha = h.sha256(drifted);
  h.registryWithGoal(sb.dir, sb.goalId, newSha);
  const before = sb.readState();
  const blocked = sb.runP(['todo', 'project', sb.feature, '--execute']);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /契约 SHA\/任务键漂移/);
  for (const id of oldIds) assert.match(blocked.stderr, new RegExp(id));
  const mid = sb.readState();
  assert.equal(mid.todos.length, before.todos.length, '漂移未显式 supersede 时零新增');
  assert.ok(mid.todos.filter((t) => t.role === 'agent').every((t) => !t.done && !t.superseded_by));

  const superseded = sb.runP(['todo', 'project', sb.feature, '--execute', ...oldIds.flatMap((id) => ['--supersede', id])]);
  assert.equal(superseded.status, 0, `${superseded.stdout}\n${superseded.stderr}`);
  const out = JSON.parse(superseded.stdout);
  assert.deepEqual(out.supersede.applied.sort(), oldIds.slice().sort());
  const st = sb.readState();
  for (const id of oldIds) {
    const old = st.todos.find((t) => t.todo_id === id);
    assert.equal(old.done, true);
    assert.equal(old.status, 'done');
    assert.ok(old.superseded_by, '旧 Todo 必须保留历史并指向 successor');
    assert.match(old.reason, /^wf-project-drift successor=/);
  }
  const activeAgent = st.todos.filter((t) => t.role === 'agent' && !t.superseded_by);
  assert.equal(activeAgent.length, 3, '新契约 3 个 AC 对应 3 条新 Todo');
  assert.ok(activeAgent.every((t) => t.operation_id.includes(newSha.slice(0, 12))));
  const claims = callLog(sb.dir).filter((l) => !l.includes('--help')).filter((l) => /\btodo claim\b/.test(l));
  assert.equal(claims.length, oldIds.length, '每条旧 Todo 必须先经过原生 claim');
  const supersedes = callLog(sb.dir).filter((l) => !l.includes('--help')).filter((l) => /\btodo supersede\b/.test(l));
  assert.equal(supersedes.length, oldIds.length);
  assert.ok(supersedes.every((l) => /--reason wf-project-drift successor=todo-/.test(l)));
  assert.ok(supersedes.every((l) => /--claim-operation-id claim-todo-/.test(l)));
});

test('user_gate 已完成/拒绝冲突：project 不覆盖历史；approve/release-approve 幂等且冲突 Fail-Closed', () => {
  const sb = setup();
  const r1 = sb.runP(['todo', 'project', sb.feature, '--execute']);
  assert.equal(r1.status, 0, `${r1.stdout}\n${r1.stderr}`);
  // 把 Gate1 标成 reject，project 必须 fail-closed 且不覆盖
  sb.setState((s) => {
    const g1 = s.todos.find((t) => t.task_class === 'user_gate' && t.decision_scope.scope_key === sb.sha);
    g1.decision_outcome = 'reject';
    g1.evidence = 'rejected-by-human';
  });
  const rejected = sb.runP(['todo', 'project', sb.feature, '--execute']);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /user_gate 冲突.*reject/);
  const stillRejected = sb.readState().todos.find((t) => t.task_class === 'user_gate' && t.decision_scope.scope_key === sb.sha);
  assert.equal(stillRejected.decision_outcome, 'reject');
  assert.equal(stillRejected.evidence, 'rejected-by-human');

  // Gate2 侧：既有 cancel → project 冲突 Fail-Closed 且不覆盖历史
  const sha2 = setup();
  const HEAD = execSync('git rev-parse HEAD', { cwd: sha2.dir, encoding: 'utf8' }).trim();
  const scope2 = `${sha2.sha}:gate2:42:${HEAD.slice(0, 12)}`;
  sha2.setState((s) => {
    s.todos.push({ todo_id: 'todo-g2', role: 'user', status: 'open', done: false, task_class: 'user_gate', text: `Gate2 release authorization: ${sha2.feature} PR #42`, decision_scope: { schema_version: 'decision_scope_v0', scope_key: scope2 }, decision_outcome: 'cancel', evidence: 'cancelled-by-human', global_gate: true, goal_bound: true, operation_id: null, superseded_by: null });
  });
  const conflict = sha2.runP(['todo', 'project', sha2.feature, '--execute']);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /user_gate 冲突.*cancel/);
  assert.equal(sha2.readState().todos.find((t) => t.todo_id === 'todo-g2').decision_outcome, 'cancel');
  assert.equal(sha2.readState().todos.find((t) => t.todo_id === 'todo-g2').evidence, 'cancelled-by-human');
});

test('release-approve 授权完成后幂等完成对应 Gate2 user_gate；reject/cancel/evidence 冲突 Fail-Closed', () => {
  const HEAD = 'c'.repeat(40);
  const sb = setup();
  const commentsFile = path.join(sb.dir, 'comments.json');
  fs.writeFileSync(commentsFile, JSON.stringify([{ body: `<!-- loopx-flow:release-authorization:1@${HEAD} -->\ngate=2;mode=single_owner;head=${HEAD};contract_sha=${sb.sha};principal=owner;risk_acceptance=owner@2026-12-04T00:00:00Z`, user: { login: 'owner' } }]));
  h.mockGh(sb.dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then echo "${HEAD}%feature/proj-demo%false"; exit 0; fi
if [[ "$1" == "api" && "$2" == "repos/owner/repo/issues/1/comments" ]]; then cat "${commentsFile}"; exit 0; fi
exit 0`);
  const scope2 = `${sb.sha}:gate2:1:${HEAD.slice(0, 12)}`;
  sb.setState((s) => {
    s.todos.push({ todo_id: 'todo-g2', role: 'user', status: 'open', done: false, task_class: 'user_gate', text: `Gate2 release authorization: ${sb.feature} PR #1`, decision_scope: { schema_version: 'decision_scope_v0', scope_key: scope2 }, decision_outcome: null, evidence: '', global_gate: true, goal_bound: true, operation_id: `wf-gate:${sb.feature}:gate2:1:${HEAD.slice(0, 12)}`, superseded_by: null });
  });
  const r1 = sb.runP(['release-approve', '1']);
  assert.equal(r1.status, 0, `${r1.stdout}\n${r1.stderr}`);
  assert.match(r1.stdout, /已检测到 Gate2 GitHub 授权评论/);
  const st1 = sb.readState();
  const g2 = st1.todos.find((t) => t.todo_id === 'todo-g2');
  assert.equal(g2.decision_outcome, 'approve');
  assert.equal(g2.done, true);
  assert.match(g2.evidence, /gate=2;contract_sha=/);
  assert.ok(g2.evidence.includes(`contract_sha=${sb.sha}`));
  const completeCount1 = callLog(sb.dir).filter((l) => !l.includes('--help')).filter((l) => /\btodo complete\b/.test(l)).length;
  assert.equal(completeCount1, 1);
  // 重复同结果：幂等读回，不再调用 todo complete
  const r2 = sb.runP(['release-approve', '1']);
  assert.equal(r2.status, 0, `${r2.stdout}\n${r2.stderr}`);
  assert.equal(callLog(sb.dir).filter((l) => !l.includes('--help')).filter((l) => /\btodo complete\b/.test(l)).length, completeCount1, '重复 release-approve 不得重复 complete');
  // reject 冲突
  sb.setState((s) => { const t = s.todos.find((x) => x.todo_id === 'todo-g2'); t.decision_outcome = 'reject'; t.evidence = 'human reject'; });
  const r3 = sb.runP(['release-approve', '1']);
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr, /user_gate 冲突.*reject/);
  // evidence 冲突
  sb.setState((s) => { const t = s.todos.find((x) => x.todo_id === 'todo-g2'); t.decision_outcome = 'approve'; t.evidence = 'different-evidence'; });
  const r4 = sb.runP(['release-approve', '1']);
  assert.notEqual(r4.status, 0);
  assert.match(r4.stderr, /user_gate 冲突.*evidence/);
});
