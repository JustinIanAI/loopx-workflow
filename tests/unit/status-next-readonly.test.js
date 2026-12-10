'use strict';
const { readFlowSource } = require('./helpers/flow-source');
/**
 * status-next-readonly：`status --next` 纯只读多权威聚合投影。
 *
 * 覆盖契约 specs/features/status-next-readonly/04-contract.md 的 AC-S1..AC-S5：
 * 七段 JSON/文本、五权威源 ok/absent/blocked/not_verified、Gate1 复用、
 * 结果域退出码（SUCCESS 0 / NOT_VERIFIED 非 0）、零写入与 PARTIAL 禁止。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');
const { HELP_PRELUDE } = require('./helpers/capability-stub');

const FEATURE = 'proj-x';

function sha256(text) {
  return h.sha256(text);
}

function contractBody(frozen) {
  return [
    '# Contract: ' + FEATURE,
    '',
    '- **Contract-Status**: ' + (frozen ? 'FROZEN & APPROVED' : 'DRAFT (Pending Approval)'),
    '- **AC**: AC-1',
    '- **Scope**: ' + FEATURE,
    '- **Verification Plan**: npm test',
    '- **依赖顺序**: S1',
    '- **引用**: REQ-STATUS-NEXT-1',
    ''
  ].join('\n');
}

function setup(opts = {}) {
  const dir = h.makeSandbox('status-next-ro-');
  const frozen = opts.frozen !== false;
  const body = contractBody(frozen);
  h.write(dir, `specs/features/${FEATURE}/04-contract.md`, body);
  h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
  h.write(dir, `specs/features/${FEATURE}/00-INDEX.md`, '# Index\n');
  h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });

  const fileSha = sha256(body);
  const lockedSha = sha256(h.lockedContractText(body));
  h.registryWithGoal(dir, `${FEATURE}-goal`, lockedSha);

  const evidence = h.gate1Evidence({ mode: 'single_owner', sha: lockedSha, spec: 'b'.repeat(40), feature: FEATURE, principal: 'owner', risk: 'owner@2026-01-01T00:00:00Z' });
  const todos = h.userGateTodos(lockedSha, evidence);

  const prJson = h.prViewJson(dir, { number: 7, state: 'OPEN', isDraft: false });
  const readiness = opts.readiness || JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: true, ready: true, blocking_reasons: [] });

  const loopx = [
    'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(todos) + '; exit 0; fi',
    'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(opts.cq || { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled', enforcement_applied: true, goal_id: `${FEATURE}-goal` }) + '\'; exit 0; fi',
    'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(opts.status || {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: `${FEATURE}-goal`, status: 'active', lifecycle_phase: 'implementation' }] },
      attention_queue: { items: [{ goal_id: `${FEATURE}-goal`, goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null } }] },
      goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
      explore_graph: null
    }) + '\'; exit 0; fi',
    'if [[ "$*" == *"pr-review"* && "$*" == *"--check-merge-readiness"* ]]; then printf \'%s\\n\' ' + JSON.stringify(readiness) + '; exit 0; fi',
    'if [[ "$*" == *"pr-review"* ]]; then printf \'%s\\n\' ' + JSON.stringify(readiness) + '; exit 0; fi'
  ].join('\n');

  h.mockLoopx(dir, loopx);
  // 预建 mock 调用日志，避免零写入用例把它当作被测命令的新增写文件（它是夹具产物）。
  fs.writeFileSync(path.join(dir, 'loopx-calls.log'), '');
  h.mockGh(dir, [
    'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[' + prJson + ']') + '; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "view" ]]; then echo ' + JSON.stringify(prJson) + '; exit 0; fi',
    'exit 0'
  ].join('\n'));
  return { dir, fileSha, lockedSha };
}

function runJson(dir) {
  const r = h.run(dir, ['status', '--next', FEATURE, '--format', 'json']);
  let json = null;
  try { json = JSON.parse(r.stdout); } catch (_) {}
  return { r, json };
}

test('AC-S1-1: JSON 投影恰好七段且 read_only=true', () => {
  const { dir } = setup();
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(json, 'stdout 必须是 JSON: ' + r.stdout);
    assert.strictEqual(json.schema_version, 'loopx_flow_status_next_v1');
    assert.strictEqual(json.read_only, true);
    assert.deepStrictEqual(Object.keys(json.segments).sort(), ['authorities', 'blocked', 'completed', 'identity', 'pending', 'recommendation', 'stage']);
    assert.deepStrictEqual(Object.keys(json.segments.authorities).sort(), ['change_quality_verify', 'gate1_contract', 'github_pr', 'loopx_status_task_graph', 'pr_review']);
  } finally { h.cleanup(dir); }
});

test('drift_alarms 在 gate 收据 head 与本地 HEAD 不一致时报警（顶层路径）', () => {
  const { dir } = setup({
    cq: {
      schema_version: 'change_quality_receipt_verification_v2',
      ok: true,
      status: 'valid',
      enforcement_applied: true,
      goal_id: `${FEATURE}-goal`,
      scope: { head_commit: 'a'.repeat(40) },
    },
  });
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(Array.isArray(json.drift_alarms), 'drift_alarms 必须是顶层数组');
    assert.ok(
      json.drift_alarms.some((a) => a.kind === 'gate_results_head_mismatch'),
      'gate 收据 head 与 HEAD 不一致时必须报警: ' + JSON.stringify(json.drift_alarms),
    );
    assert.strictEqual(json.segments.drift_alarms, undefined, 'drift_alarms 契约路径是顶层');
  } finally { h.cleanup(dir); }
});

test('AC-S1-2: 默认文本含稳定标签', () => {
  const { dir } = setup();
  try {
    const r = h.run(dir, ['status', '--next', FEATURE]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    for (const label of ['Result:', 'Feature:', 'Stage:', 'Completed:', 'Pending:', 'Blocked:', 'Next:', 'Reason:', 'Authorities:']) {
      assert.match(r.stdout, new RegExp(label), '缺少标签 ' + label);
    }
  } finally { h.cleanup(dir); }
});

test('AC-S2-1: Gate1 已批准 → ok/approved/SUCCESS 0', () => {
  const { dir, lockedSha } = setup();
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const g = json.segments.authorities.gate1_contract;
    assert.strictEqual(g.status, 'ok');
    assert.strictEqual(g.data.approved, true);
    assert.strictEqual(g.data.reason_code, 'approved');
    assert.strictEqual(g.data.contract_sha256, lockedSha);
    assert.strictEqual(json.result, 'SUCCESS');
  } finally { h.cleanup(dir); }
});

test('AC-S2-3: 契约未冻结且四源可读 → absent + SUCCESS 0 + human_gate=gate1', () => {
  const { dir } = setup({ frozen: false });
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(json.segments.authorities.gate1_contract.status, 'absent');
    assert.strictEqual(json.result, 'SUCCESS');
    assert.strictEqual(json.exit_code, 0);
    assert.strictEqual(json.segments.recommendation.human_gate, 'gate1');
    assert.match(json.segments.recommendation.command, new RegExp('approve contract ' + FEATURE));
  } finally { h.cleanup(dir); }
});

test('Inv-3a: 契约未冻结但 loopx status 不可读 → NOT_VERIFIED 非 0', () => {
  const { dir } = setup({ frozen: false });
  try {
    h.mockLoopx(dir, [
      'if [[ "$*" == *"status"* ]]; then echo "boom" >&2; exit 1; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.ok(json);
    assert.strictEqual(json.result, 'NOT_VERIFIED');
    assert.strictEqual(json.segments.authorities.loopx_status_task_graph.status, 'not_verified');
    assert.strictEqual(json.segments.authorities.loopx_status_task_graph.data, null);
  } finally { h.cleanup(dir); }
});

test('AC-S2-2: 契约篡改 → BLOCKED 非 0', () => {
  const { dir } = setup();
  try {
    fs.appendFileSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`), '\n- tampered\n');
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.ok(json);
    assert.strictEqual(json.segments.authorities.gate1_contract.status, 'blocked');
    assert.strictEqual(json.result, 'BLOCKED');
  } finally { h.cleanup(dir); }
});

test('AC-S3-3: change-quality ok=false → BLOCKED；disabled → not_applicable', () => {
  const bad = setup({ cq: { schema_version: 'change_quality_receipt_verification_v2', ok: false, status: 'enabled', enforcement_applied: true } });
  try {
    const { r, json } = runJson(bad.dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.segments.authorities.change_quality_verify.status, 'blocked');
    assert.strictEqual(json.result, 'BLOCKED');
  } finally { h.cleanup(bad.dir); }
  const off = setup({ cq: { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'disabled', enforcement_applied: false } });
  try {
    const { r, json } = runJson(off.dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(json.segments.authorities.change_quality_verify.status, 'not_applicable');
  } finally { h.cleanup(off.dir); }
});

test('AC-S4-2/4: 无 PR → absent；pr-review 不传 --goal-id', () => {
  const { dir } = setup();
  try {
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "[]"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(json.segments.authorities.github_pr.status, 'absent');
    assert.strictEqual(json.segments.authorities.pr_review.status, 'not_applicable');
  } finally { h.cleanup(dir); }
  const calls = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
  assert.doesNotMatch(calls, /pr-review[^\n]*--goal-id/);
});

test('AC-S4-3: gh 失败 → github_pr not_verified 非 0', () => {
  const { dir } = setup();
  try {
    h.mockGh(dir, 'echo "gh down" >&2; exit 1');
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.segments.authorities.github_pr.status, 'not_verified');
    assert.strictEqual(json.result, 'NOT_VERIFIED');
  } finally { h.cleanup(dir); }
});

test('AC-S5-2: 零写入（Git/HEAD 前后一致，argv 只读）', () => {
  const { dir } = setup();
  try {
    const before = h.headSha(dir);
    const statusBefore = require('node:child_process').execSync('git status --porcelain', { cwd: dir, encoding: 'utf8' });
    // 契约 §6：.loopx 树与生效 Registry 的文件哈希也必须前后一致（不只是 git 状态）。
    const snapshot = (root) => {
      const out = new Map();
      const walk = (rel) => {
        const abs = path.join(root, rel);
        if (!fs.existsSync(abs)) return;
        for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
          const childRel = rel ? path.join(rel, ent.name) : ent.name;
          // .loopx/tmp 是允许的临时沙箱（运行结束应净零），其存在本身不计入持久状态。
          if (childRel.split(path.sep)[0] === 'tmp') continue;
          const childAbs = path.join(root, childRel);
          if (ent.isDirectory()) walk(childRel);
          else if (ent.isFile()) out.set(childRel, h.sha256(fs.readFileSync(childAbs)));
        }
      };
      walk('');
      return out;
    };
    const loopxBefore = snapshot(path.join(dir, '.loopx'));
    const registryPath = path.join(dir, '.loopx/registry.json');
    const registryBefore = h.sha256(fs.readFileSync(registryPath));
    const { r } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const after = h.headSha(dir);
    const statusAfter = require('node:child_process').execSync('git status --porcelain', { cwd: dir, encoding: 'utf8' });
    assert.strictEqual(before, after);
    assert.strictEqual(statusBefore, statusAfter);
    assert.deepStrictEqual([...snapshot(path.join(dir, '.loopx')).entries()], [...loopxBefore.entries()]);
    assert.strictEqual(h.sha256(fs.readFileSync(registryPath)), registryBefore);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.doesNotMatch(calls, /\b(todo claim|todo complete|todo add|configure-goal|register-agent|task-lease)\b/);
  } finally { h.cleanup(dir); }
});

test('AC-S5-4: 任何路径都不输出 PARTIAL', () => {
  const { dir } = setup();
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.notStrictEqual(json.result, 'PARTIAL');
    assert.doesNotMatch(r.stdout, /"PARTIAL"/);
  } finally { h.cleanup(dir); }
});

test('AC-S3-1: loopx status 的 todos/leases/task_graph 映射到投影', () => {
  const { dir } = setup({
    status: {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: `${FEATURE}-goal`, status: 'active', lifecycle_phase: 'implementation', explore_graph: [{ todo_id: 't2', depends_on: ['t1'], blocked_by: [] }] }] },
      attention_queue: { items: [{ goal_id: `${FEATURE}-goal`, goal_channel_projection: {
        user_todos: [{ todo_id: 't1', status: 'done', role: 'user', task_class: 'user_gate', owner: 'owner', unblocks: ['t2'] }],
        agent_todos: [{ todo_id: 't2', status: 'open', role: 'agent', task_class: 'advancement_task', owner: 'agent-1', unblocks: [] }],
        active_leases: [{ todo_id: 't2', owner: 'agent-1', state: 'active', expires_at: '2026-12-04T10:00:00Z' }],
        next_action: 't2'
      } }] },
      goal_channel_projection: {},
      explore_graph: null
    }
  });
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const d = json.segments.authorities.loopx_status_task_graph;
    assert.strictEqual(d.status, 'ok');
    assert.strictEqual(d.data.projection_schema_version, 'loopx_projection_envelope_v0');
    assert.strictEqual(d.data.task_graph_schema_version, 'task_graph_projection_v0');
    assert.deepStrictEqual(d.data.todos.map((t) => t.todo_id), ['t1', 't2']);
    assert.strictEqual(d.data.todos[0].status, 'done');
    assert.strictEqual(d.data.leases[0].state, 'active');
    assert.deepStrictEqual(d.data.task_graph[0], { todo_id: 't2', depends_on: ['t1'], blocked_by: [] });
  } finally { h.cleanup(dir); }
});

test('AC-S4-1: 有 PR 时投影 number/state/isDraft/headRefOid/reviewDecision/mergeable', () => {
  const { dir } = setup();
  try {
    const prJson = JSON.stringify({ number: 7, state: 'OPEN', isDraft: false, url: 'https://example.test/pr/7', headRefOid: h.headSha(dir), reviewDecision: 'APPROVED', mergeable: 'MERGEABLE' });
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo \'[' + prJson + ']\'; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const g = json.segments.authorities.github_pr;
    assert.strictEqual(g.status, 'ok');
    assert.strictEqual(g.data.number, 7);
    assert.strictEqual(g.data.state, 'OPEN');
    assert.strictEqual(g.data.is_draft, false);
    assert.strictEqual(g.data.head_ref_oid, h.headSha(dir));
    assert.strictEqual(g.data.review_decision, 'APPROVED');
    assert.strictEqual(g.data.mergeable, 'MERGEABLE');
  } finally { h.cleanup(dir); }
});

test('AC-S4-5: shell 侧 PR 选择与 Node 侧同规则（OPEN 优先 + number DESC）', () => {
  const { dir } = setup();
  try {
    const head = h.headSha(dir);
    const mk = (number, state) => ({ number, state, isDraft: false, url: 'https://example.test/pr/' + number, headRefOid: head, reviewDecision: 'APPROVED', mergeable: 'MERGEABLE' });
    const list = JSON.stringify([mk(99, 'CLOSED'), mk(12, 'OPEN'), mk(20, 'OPEN')]);
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo \'' + list + '\'; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const g = json.segments.authorities.github_pr;
    const pv = json.segments.authorities.pr_review;
    assert.strictEqual(g.data.number, 20);
    assert.strictEqual(pv.data.target, '20@' + head);
  } finally { h.cleanup(dir); }
});

test('AC-S4-4: pr-review argv 不含 --goal-id；ready/blocking_reasons 缺失 → not_verified', () => {
  const { dir } = setup();
  try {
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.doesNotMatch(calls, /pr-review[^\n]*--goal-id/);
    const bad = setup({ readiness: JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0' }) });
    try {
      const { r: rb, json: jb } = runJson(bad.dir);
      assert.notStrictEqual(rb.status, 0);
      assert.strictEqual(jb.segments.authorities.pr_review.status, 'not_verified');
      assert.strictEqual(jb.result, 'NOT_VERIFIED');
    } finally { h.cleanup(bad.dir); }
  } finally { h.cleanup(dir); }
});

test('AC-S5-1: exit_code===0 当且仅当 result==="SUCCESS"', () => {
  const ok = setup();
  try {
    const { r, json } = runJson(ok.dir);
    assert.strictEqual(json.result, 'SUCCESS');
    assert.strictEqual(r.status, 0);
    assert.strictEqual(json.exit_code, 0);
  } finally { h.cleanup(ok.dir); }
  const bad = setup();
  try {
    h.mockGh(bad.dir, 'echo "gh down" >&2; exit 1');
    const { r, json } = runJson(bad.dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.result, 'NOT_VERIFIED');
    assert.notStrictEqual(json.exit_code, 0);
  } finally { h.cleanup(bad.dir); }
});

test('Gate2 纯审批待办 → NEEDS_HUMAN 非 0 且 human_gate=gate2', () => {
  const { dir } = setup({
    readiness: JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: false, ready: false, blocking_reasons: ['current_head_conclusion_not_approval', 'github_review_decision_not_approved'] })
  });
  try {
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.result, 'NEEDS_HUMAN');
    assert.strictEqual(json.segments.recommendation.human_gate, 'gate2');
    assert.strictEqual(json.segments.authorities.pr_review.status, 'blocked');
    // stage 必须与 Next 一致：仅剩 Gate2 授权时不能还停在 5_implementation。
    assert.strictEqual(json.segments.stage.stage, 'gate2');
  } finally { h.cleanup(dir); }
});

test('R-4c4aa49-F2: stage 随证据/PR 推进（5_implementation → 6_evidence → 7_review）', () => {
  const noEvidence = setup();
  try {
    const { json } = runJson(noEvidence.dir);
    assert.strictEqual(json.segments.stage.stage, '5_implementation');
    assert.match(json.segments.recommendation.command, /check/);
  } finally { h.cleanup(noEvidence.dir); }

  const draft = setup();
  try {
    h.write(draft.dir, `specs/features/${FEATURE}/05-evidence.md`, '# Evidence\n- **Status**: PASSING\n');
    h.mockGh(draft.dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[' + h.prViewJson(draft.dir, { number: 7, state: 'OPEN', isDraft: true }) + ']') + '; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { json } = runJson(draft.dir);
    assert.strictEqual(json.segments.stage.stage, '6_evidence');
    assert.match(json.segments.recommendation.command, /pr ready/);
  } finally { h.cleanup(draft.dir); }

  const ready = setup();
  try {
    h.write(ready.dir, `specs/features/${FEATURE}/05-evidence.md`, '# Evidence\n- **Status**: PASSING\n');
    const { json } = runJson(ready.dir);
    assert.strictEqual(json.segments.stage.stage, '7_review');
  } finally { h.cleanup(ready.dir); }
});

test('R-4c4aa49-F3: 切片分支按真实分支定位 PR，identity.branch 不再是 null', () => {
  const { dir } = setup();
  try {
    const { execFileSync } = require('node:child_process');
    execFileSync('git', ['checkout', '-q', '-b', `${FEATURE}/s1`], { cwd: dir });
    execFileSync('git', ['branch', '-q', '-m', `feature/${FEATURE}/s1`], { cwd: dir });
    const branch = `feature/${FEATURE}/s1`;
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then',
      '  if [[ "$*" == *"--head ' + branch + '"* ]]; then echo ' + JSON.stringify('[' + h.prViewJson(dir, { number: 9, state: 'OPEN', isDraft: false }) + ']') + '; exit 0; fi',
      '  echo "[]"; exit 0',
      'fi',
      'exit 0'
    ].join('\n'));
    const r = h.run(dir, ['status', '--next', '--format', 'json']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const json = JSON.parse(r.stdout);
    assert.strictEqual(json.branch, branch);
    assert.strictEqual(json.segments.identity.branch, branch);
    assert.strictEqual(json.segments.authorities.github_pr.status, 'ok');
    assert.strictEqual(json.segments.authorities.github_pr.data.number, 9);
  } finally { h.cleanup(dir); }
});

test('R-4c4aa49-F4: enforcement_applied 缺失/非布尔 → NOT_VERIFIED，不伪造 true', () => {
  const { dir } = setup({ cq: { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled' } });
  try {
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.segments.authorities.change_quality_verify.status, 'not_verified');
    assert.strictEqual(json.segments.authorities.change_quality_verify.data, null);
    assert.strictEqual(json.result, 'NOT_VERIFIED');
    // 契约 §5/§12：非 SUCCESS 也要给出可执行诊断命令，不能 Next: none。
    assert.match(String(json.segments.recommendation.command), /doctor/);
  } finally { h.cleanup(dir); }
});

test('R-ab54b79-F1: Draft PR 的 draft_pull_request 不是阻断，SUCCESS 建议 pr ready', () => {
  const { dir } = setup({
    readiness: JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: false, ready: false, blocking_reasons: ['draft_pull_request'] })
  });
  try {
    h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, '# Evidence\n- **Status**: PASSING\n');
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[' + h.prViewJson(dir, { number: 7, state: 'OPEN', isDraft: true }) + ']') + '; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(json.result, 'SUCCESS');
    assert.match(json.segments.recommendation.command, /pr ready 7/);
  } finally { h.cleanup(dir); }
});

test('R-ab54b79-F2: 尚未审查不是 Gate2 审批待办，BLOCKED 建议先 review', () => {
  const { dir } = setup({
    readiness: JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: false, ready: false, blocking_reasons: ['current_head_review_missing_or_invalid'] })
  });
  try {
    h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, '# Evidence\n- **Status**: PASSING\n');
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.notStrictEqual(json.result, 'NEEDS_HUMAN');
    assert.strictEqual(json.segments.recommendation.human_gate, null);
    assert.match(String(json.segments.recommendation.command), /review 7/);
  } finally { h.cleanup(dir); }
});

test('R-ab54b79-F4: 显式 feature 且 PR 在切片分支时仍能定位 PR', () => {
  const { dir } = setup();
  try {
    const { execFileSync } = require('node:child_process');
    const base = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}/s1`], { cwd: dir });
    execFileSync('git', ['checkout', '-q', base], { cwd: dir });
    const slicePr = JSON.parse(h.prViewJson(dir, { number: 11, state: 'OPEN', isDraft: false }));
    slicePr.headRefName = `feature/${FEATURE}/s1`;
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then',
      '  if [[ "$*" == *"--head feature/' + FEATURE + '"* ]]; then echo "[]"; exit 0; fi',
      '  echo ' + JSON.stringify('[' + JSON.stringify(slicePr) + ']') + '; exit 0',
      'fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(json.segments.authorities.github_pr.status, 'ok');
    assert.strictEqual(json.segments.authorities.github_pr.data.number, 11);
    assert.strictEqual(json.branch, `feature/${FEATURE}/s1`);
  } finally { h.cleanup(dir); }
});

test('R-4c4aa49-F5: 未知 PR state 不被默认化成 OPEN', () => {
  const { dir } = setup();
  try {
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[{"number":7,"state":"WEIRD","isDraft":false,"url":"u","headRefOid":"' + 'c'.repeat(40) + '"}]') + '; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.segments.authorities.github_pr.status, 'not_verified');
    assert.strictEqual(json.segments.authorities.github_pr.data, null);
  } finally { h.cleanup(dir); }
});

test('R-4c4aa49-F1: 运行窗口内其他进程的 .loopx/tmp 沙箱不被删除', () => {
  const { dir } = setup();
  try {
    // 模拟并行 Agent：在本次投影的采集窗口内于 .loopx/tmp 下新建沙箱目录。
    h.mockLoopx(dir, [
      'if [[ "$*" == *"change-quality verify"* ]]; then mkdir -p .loopx/tmp/peer-agent-sandbox; printf \'%s\\n\' \'' + JSON.stringify({ schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled', enforcement_applied: true }) + '\'; exit 0; fi',
      'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(h.userGateTodos(h.sha256(h.lockedContractText(contractBody(true))), h.gate1Evidence({ mode: 'single_owner', sha: h.sha256(h.lockedContractText(contractBody(true))), spec: 'b'.repeat(40), feature: FEATURE, principal: 'owner', risk: 'owner@2026-01-01T00:00:00Z' }))) + '; exit 0; fi',
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify({ projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }, run_history: { goals: [{ goal_id: `${FEATURE}-goal`, status: 'active' }] }, attention_queue: { items: [{ goal_id: `${FEATURE}-goal`, goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [] } }] } }) + '\'; exit 0; fi',
      'if [[ "$*" == *"pr-review"* ]]; then printf \'%s\\n\' \'' + JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: true, ready: true, blocking_reasons: [] }) + '\'; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r } = runJson(dir);
    assert.ok(r.status === 0 || r.status === 1, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(dir, '.loopx/tmp/peer-agent-sandbox')), '其他进程的沙箱不应被删除');
    const leftovers = fs.readdirSync(path.join(dir, '.loopx/tmp')).filter((n) => n.startsWith('status-next.'));
    assert.deepStrictEqual(leftovers, [], '本次投影的私有沙箱必须自我清理');
  } finally { h.cleanup(dir); }
});

test('AC-S2-4: cmd_status_next 不重写 SHA/user_gate 解析，Gate1 复用 cmd_gate', () => {
  const src = readFlowSource(path.join(h.PROJECT_ROOT, 'bin/loopx-flow'));
  const start = src.indexOf('cmd_status_next() {');
  const end = src.indexOf('\n# Issue 正文的 impact 分级', start);
  assert.ok(start > 0 && end > start, '应能定位 cmd_status_next 函数体');
  const body = src.slice(start, end);
  // Gate1 判定必须委托既有 cmd_gate/gate1_verify_authorization，而不是在本函数里重算：
  // - 不得直接读取 registry 的 progress_review / contract_revision 做裁决；
  // - 不得自行 grep user_gate 记录；
  // - 必须通过子 shell 调用既有 `gate verify contract`。
  assert.doesNotMatch(body, /progress_review\s*\.|\.contract_revision|todo list[^\n]*user_gate/);
  assert.doesNotMatch(body, /gate1_verify_authorization\s+"\$feature"/);
  assert.match(body, /gate verify contract/);
});

test('归档/未知仍 SUCCESS 0', () => {
  const dir = h.makeSandbox('status-next-ro-term-');
  try {
    fs.mkdirSync(path.join(dir, 'specs/archive', FEATURE), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs/archive', FEATURE, '04-contract.md'), '# archived\n');
    const r1 = h.run(dir, ['status', '--next', FEATURE, '--format', 'json']);
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    const j1 = JSON.parse(r1.stdout);
    assert.strictEqual(j1.result, 'SUCCESS');
    // Inv-8：归档/未知终态的五权威源一律 not_applicable，不得伪造 Gate1 缺失。
    for (const [name, auth] of Object.entries(j1.segments.authorities)) {
      assert.strictEqual(auth.status, 'not_applicable', name + ' 应为 not_applicable');
    }
    const r2 = h.run(dir, ['status', '--next', 'no-such', '--format', 'json']);
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.strictEqual(JSON.parse(r2.stdout).result, 'SUCCESS');
  } finally { h.cleanup(dir); }
});

test('R-5462e22-F2: PR 字段类型不符（isDraft 非布尔/headRefOid 非法）→ not_verified', () => {
  const { dir } = setup();
  try {
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[{"number":7,"state":"OPEN","isDraft":"no","url":"u","headRefOid":"deadbeef"}]') + '; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const { r, json } = runJson(dir);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(json.segments.authorities.github_pr.status, 'not_verified');
    assert.strictEqual(json.segments.authorities.github_pr.data, null);
  } finally { h.cleanup(dir); }
});

test('R-5462e22-F5: cmd_status_next 不重算 SHA256，展示哈希复用 contract_sha_for', () => {
  const src = readFlowSource(path.join(h.PROJECT_ROOT, 'bin/loopx-flow'));
  const start = src.indexOf('cmd_status_next() {');
  const end = src.indexOf('\n# Issue 正文的 impact 分级', start);
  assert.ok(start > 0 && end > start);
  const body = src.slice(start, end);
  assert.doesNotMatch(body, /sha256_file/);
  assert.doesNotMatch(body, /createHash\(/);
  assert.match(body, /contract_sha_for/);
});

test('R-5462e22-F6: 开放 PR 属待办，不冒充完成里程碑', () => {
  const { dir } = setup({
    readiness: JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: false, ready: false, blocking_reasons: ['current_head_review_missing_or_invalid'] })
  });
  try {
    h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, '# Evidence\n- **Status**: PASSING\n');
    const { json } = runJson(dir);
    assert.ok(!json.segments.completed.some((x) => x.id === 'pr'), '开放 PR 不应出现在 completed');
    assert.ok(json.segments.pending.some((x) => x.id === 'pr'), '开放 PR 应出现在 pending');
  } finally { h.cleanup(dir); }
});
