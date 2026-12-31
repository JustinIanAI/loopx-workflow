'use strict';
/**
 * Issue #279 / ADR-0041 回归守卫：
 *   1. merge 收尾只执行 Goal stop/retire/sync-global，不移动 specs/features/<f>、
 *      不写 ACTIVE_STATE.snapshot.md、不创建 chore/archive-* 分支或收尾 PR；
 *   2. status --next 仅在 LoopX 权威 goal_status 为关闭终态且无未验证权威源、
 *      无 OPEN PR（含 PR-program snapshot）、无活跃 Todo 时输出 delivered；
 *      权威 goal_status 缺失时即使本地 registry 元数据为 stopped 也不得短路为 delivered。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/m0-sandbox');

test('Issue #279: LoopX 权威 goal_status 缺失时，过期本地 stopped 元数据不得短路为 delivered', () => {
  const dir = h.makeSandbox('issue279-auth-only-');
  try {
    const feature = 'issue279-demo';
    const goalId = `${feature}-goal`;
    const capsule = path.join(dir, 'specs/features', feature);
    fs.mkdirSync(capsule, { recursive: true });
    const contract = `# Contract\n\n- **Contract-Status**: FROZEN & APPROVED\n- **LoopX Goal**: \`${goalId}\`\n`;
    fs.writeFileSync(path.join(capsule, '04-contract.md'), contract);
    const sha = h.sha256(contract);
    h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
    h.registryWithGoal(dir, goalId, sha);
    const regPath = path.join(dir, '.loopx/registry.json');
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    reg.goals[0].status = 'stopped';
    fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

    const statusPayload = {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: goalId, lifecycle_phase: 'implementation' }] },
      attention_queue: { items: [] },
      goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
      explore_graph: null,
    };
    const gate1Evidence = `authorization_mode=single_owner;contract_sha=${sha};spec_commit=HEAD;feature=${feature};principal=owner;risk_acceptance=owner@2026-01-01T00:00:00Z`;
    const todoListPayload = {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      todos: [{ todo_id: 'ug-1', task_class: 'user_gate', status: 'done', decision_outcome: 'approve', decision_scope: { scope_key: sha }, evidence: gate1Evidence, superseded_by: null }],
    };
    const cqPayload = { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled', enforcement_applied: true, goal_id: goalId };
    h.mockLoopx(dir, [
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(statusPayload) + '\'; exit 0; fi',
      'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(todoListPayload) + '\'; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(cqPayload) + '\'; exit 0; fi',
      'exit 0',
    ].join('\n'));
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "[]"; exit 0; fi',
      'exit 0',
    ].join('\n'));

    const r = h.run(dir, ['status', '--next', feature, '--format', 'json']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const parsed = JSON.parse(r.stdout);
    assert.notStrictEqual(parsed.segments.stage.stage, 'delivered', '权威 goal_status 缺失时不得回退本地 stopped 判为 delivered');
    assert.notStrictEqual(parsed.segments.recommendation.command, null);
  } finally {
    h.cleanup(dir);
  }
});
