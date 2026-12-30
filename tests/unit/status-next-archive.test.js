'use strict';
/**
 * Issue #94：`status --next` 只读投影必须区分 active / archived / unknown。
 *
 * 已交付并归档到 specs/archive/<feature>/ 的特性不得再被建议 `approve contract`；
 * 活跃特性投影保持原样。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');

function writeContract(dir, feature, status) {
  const capsule = path.join(dir, 'specs/features', feature);
  fs.mkdirSync(capsule, { recursive: true });
  fs.writeFileSync(path.join(capsule, '04-contract.md'), `# Contract\n\n- **Contract-Status**: ${status}\n`);
}

test('已归档特性：输出 Archived (delivered)，不再建议 approve contract', () => {
  const dir = h.makeSandbox('status-next-archived-');
  try {
    const archived = path.join(dir, 'specs/archive', 'gate-signature');
    fs.mkdirSync(archived, { recursive: true });
    fs.writeFileSync(path.join(archived, '04-contract.md'), '# archived contract\n');

    const r = h.run(dir, ['status', '--next', 'gate-signature']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Archived \(delivered\)/);
    assert.doesNotMatch(r.stdout, /Next: loopx-flow approve contract/);
    assert.match(r.stdout, /Next: none/);
  } finally { h.cleanup(dir); }
});

test('两个目录都不存在：输出 Unknown feature', () => {
  const dir = h.makeSandbox('status-next-unknown-');
  try {
    const r = h.run(dir, ['status', '--next', 'no-such-feature']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Unknown feature/);
    assert.doesNotMatch(r.stdout, /Next: loopx-flow approve contract/);
  } finally { h.cleanup(dir); }
});

test('活跃特性投影不变：未授权仍建议 approve contract', () => {
  const dir = h.makeSandbox('status-next-active-');
  try {
    writeContract(dir, 'active-feature', 'DRAFT (Pending Approval)');
    h.registryWithGoal(dir, 'active-feature-goal', h.sha256(fs.readFileSync(path.join(dir, 'specs/features/active-feature/04-contract.md'), 'utf8')));
    // P5 注入 fake 四源，使活跃未授权命中 Inv-3a（其余四源可读 → SUCCESS 0）。
    // 只注入夹具，不修改本用例既有的退出码 0 断言。
    const statusPayload = {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: 'active-feature-goal', status: 'active', lifecycle_phase: 'implementation' }] },
      attention_queue: { items: [] },
      goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
      explore_graph: null
    };
    const cqPayload = { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled', enforcement_applied: true, goal_id: 'active-feature-goal' };
    h.mockLoopx(dir, [
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(statusPayload) + '\'; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(cqPayload) + '\'; exit 0; fi',
      'exit 0'
    ].join('\n'));
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "[]"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    const r = h.run(dir, ['status', '--next', 'active-feature']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Next: loopx-flow approve contract active-feature/);
    assert.doesNotMatch(r.stdout, /Archived/);
  } finally { h.cleanup(dir); }
});

test('ADR-0041：胶囊留在 specs/features/ 但绑定 Goal 已 stopped → 判定交付闭环，Next: none', () => {
  const dir = h.makeSandbox('status-next-goal-stopped-');
  try {
    writeContract(dir, 'closed-in-place', 'FROZEN & APPROVED');
    const sha = h.sha256(fs.readFileSync(path.join(dir, 'specs/features/closed-in-place/04-contract.md'), 'utf8'));
    h.registryWithGoal(dir, 'closed-in-place-goal', sha);
    const regPath = path.join(dir, '.loopx/registry.json');
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    reg.goals[0].status = 'stopped';
    fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
    const statusPayload = {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: 'closed-in-place-goal', status: 'stopped', lifecycle_phase: 'closed' }] },
      attention_queue: { items: [] },
      goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
      explore_graph: null,
    };
    const cqPayload = { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled', enforcement_applied: true, goal_id: 'closed-in-place-goal' };
    h.mockLoopx(dir, [
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(statusPayload) + '\'; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(cqPayload) + '\'; exit 0; fi',
      'exit 0',
    ].join('\n'));
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "[]"; exit 0; fi',
      'exit 0',
    ].join('\n'));
    const r = h.run(dir, ['status', '--next', 'closed-in-place', '--format', 'json']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const parsed = JSON.parse(r.stdout);
    assert.strictEqual(parsed.result, 'SUCCESS');
    assert.strictEqual(parsed.segments.recommendation.command, null);
    assert.strictEqual(parsed.segments.stage.stage, 'delivered');
    assert.strictEqual(parsed.segments.stage.feature_stage, 'Goal Closed');
  } finally { h.cleanup(dir); }
});
