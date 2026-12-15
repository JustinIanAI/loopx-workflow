'use strict';
/**
 * Codex Round 2（PR #226 @ 627e7b7）回归：
 *   R2-F1 (P2) status --next 在 Resolver 前对齐 runtime-registry 回退，保持只读；
 *   R2-F2 (P2) archive 在 Resolver 前对齐 runtime-registry 回退，保持 fail-closed；
 *   R2-F3 (P2) review 在 detached exact-head 下按 PR headRefName 定位 Feature 契约并交叉校验；
 *   R2-F4 (P2) todo plan 二次 Gate1 解析透传显式 --goal-id，legacy 契约只读兼容。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const { FlowContext } = require('../../lib/workflows/runtime');
const preReview = require('../../lib/workflows/pre-review-check');
const review = require('../../lib/workflows/review');

const HEAD = 'd'.repeat(40);
const NATIVE_GOAL = 'goal-12345678-1234-1234-1234-123456789abc';

function packetFor(pr = 196, headOid = HEAD) {
  return {
    pull_requests: [{
      number: pr,
      head_oid: headOid,
      review_action_kind: 'review',
      evidence_commands: [],
      review_template: {
        sections: [
          { label: '动机', minimum_prose_characters: 40 },
          { label: '改动思路', minimum_prose_characters: 80 },
          { label: '具体改动', minimum_prose_characters: 180 },
          { label: '对主干的风险', minimum_prose_characters: 120 },
          { label: '我的整体评价', minimum_prose_characters: 60 },
        ],
      },
      review_plan: { required_evidence_ids: [] },
    }],
  };
}

function writeRuntimeRegistry(dir, goals) {
  const runtimeReg = path.join(dir, '.loopx/runtime/registry.json');
  fs.mkdirSync(path.dirname(runtimeReg), { recursive: true });
  fs.writeFileSync(runtimeReg, JSON.stringify({ schema_version: '0.1', goals }, null, 2));
  fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
  const statusFile = path.join(dir, 'runtime-status.json');
  fs.writeFileSync(statusFile, JSON.stringify({
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
    registry: runtimeReg,
  }));
  return { runtimeReg, statusFile };
}

test('R2-F1：status --next 本地 registry 缺失时经 runtime-registry fallback 投影 Goal 元数据且只读', () => {
  const dir = h.makeSandbox('r2-status-runtime-');
  const feature = 'proj-x';
  try {
    const body = [
      '# Contract: proj-x',
      '',
      '- **Contract-Status**: FROZEN & APPROVED',
      '- **AC**: AC-1',
      '- **Scope**: proj-x',
      '- **Verification Plan**: npm test',
      '- **依赖顺序**: S1',
      '- **引用**: REQ-STATUS-NEXT-1',
      '',
    ].join('\n');
    h.write(dir, `specs/features/${feature}/04-contract.md`, body);
    h.write(dir, `specs/features/${feature}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
    h.write(dir, `specs/features/${feature}/00-INDEX.md`, '# Index\n');
    h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
    const lockedSha = h.sha256(h.lockedContractText(body));
    const goalId = `${feature}-goal`;
    const { runtimeReg, statusFile } = writeRuntimeRegistry(dir, [h.fixtureGoalRecord(dir, goalId, lockedSha)]);
    const runtimeBefore = fs.readFileSync(runtimeReg, 'utf8');
    const evidence = h.gate1Evidence({ mode: 'single_owner', sha: lockedSha, spec: 'b'.repeat(40), feature, principal: 'owner', risk: 'owner@2026-01-01T00:00:00Z' });
    const todos = h.userGateTodos(lockedSha, evidence);
    const prJson = h.prViewJson(dir, { number: 7, state: 'OPEN', isDraft: false });
    const readiness = JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: true, ready: true, blocking_reasons: [] });
    const statusPayload = {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: goalId, status: 'active', lifecycle_phase: 'implementation' }] },
      attention_queue: { items: [{ goal_id: goalId, goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null } }] },
      goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
      explore_graph: null,
    };
    const cqPayload = { schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled', enforcement_applied: true, goal_id: goalId };
    h.mockLoopx(dir, [
      `if [[ "$*" == "--format json status" ]]; then cat "${statusFile}"; exit 0; fi`,
      'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' \'' + todos + '\'; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(cqPayload) + '\'; exit 0; fi',
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify(statusPayload) + '\'; exit 0; fi',
      'if [[ "$*" == *"pr-review"* ]]; then printf \'%s\\n\' \'' + readiness + '\'; exit 0; fi',
      'exit 0',
    ].join('\n'));
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[' + prJson + ']') + '; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then echo ' + JSON.stringify(prJson) + '; exit 0; fi',
      'exit 0',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'loopx-calls.log'), '');
    const r = h.run(dir, ['status', '--next', feature, '--format', 'json'], { LOOPX_REGISTRY: '' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const json = JSON.parse(r.stdout);
    assert.strictEqual(json.read_only, true);
    assert.strictEqual(json.goal_id, goalId, `必须经 runtime fallback 解析 Goal：${JSON.stringify(json.segments.identity)}`);
    assert.ok(json.goal_metadata && json.goal_metadata.id === goalId, '必须投影完整 Goal 元数据');
    assert.notStrictEqual(json.segments.identity.goal_source, 'none');
    assert.strictEqual(json.segments.identity.goal_error, null);
    assert.strictEqual(json.segments.authorities.gate1_contract.status, 'ok');
    assert.strictEqual(fs.readFileSync(runtimeReg, 'utf8'), runtimeBefore, 'status --next 必须只读');
    assert.strictEqual(fs.existsSync(path.join(dir, '.loopx/registry.json')), false, '不得创建本地第二 registry');
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(log, /--format json status/);
    assert.ok(log.includes(`--registry ${runtimeReg}`), '后续只读调用必须绑定 runtime registry');
    assert.doesNotMatch(log, /\btodo (?:add|claim)\b/);
  } finally { h.cleanup(dir); }
});

test('R2-F2：archive 本地 registry 缺失时经 runtime-registry fallback 完成仅源归档与幂等重入，且保持 fail-closed', () => {
  const dir = h.makeSandbox('r2-archive-runtime-');
  const feature = 'runtime-arch';
  try {
    const contract = `# Contract: ${feature}\n\n- **LoopX Goal**: \`${feature}-goal\`\n`;
    h.write(dir, `specs/features/${feature}/04-contract.md`, contract);
    const { runtimeReg, statusFile } = writeRuntimeRegistry(dir, [h.fixtureGoalRecord(dir, `${feature}-goal`, h.sha256(contract))]);
    const runtimeBefore = fs.readFileSync(runtimeReg, 'utf8');
    h.mockLoopx(dir, `if [[ "$*" == "--format json status" ]]; then cat "${statusFile}"; exit 0; fi
exit 0`);
    h.mockGh(dir, 'exit 0');
    fs.writeFileSync(path.join(dir, 'loopx-calls.log'), '');

    const moved = h.run(dir, ['archive', feature], { LOOPX_REGISTRY: '' });
    assert.strictEqual(moved.status, 0, moved.stdout + moved.stderr);
    assert.match(moved.stdout, /已成功归档/);
    assert.ok(fs.existsSync(path.join(dir, `specs/archive/${feature}/04-contract.md`)));
    assert.strictEqual(fs.existsSync(path.join(dir, `specs/features/${feature}`)), false);
    assert.strictEqual(fs.readFileSync(runtimeReg, 'utf8'), runtimeBefore, 'archive 不得写入 runtime registry');

    const reentry = h.run(dir, ['archive', feature], { LOOPX_REGISTRY: '' });
    assert.strictEqual(reentry.status, 0, reentry.stdout + reentry.stderr);
    assert.match(reentry.stdout, /幂等重入/);
    assert.strictEqual(fs.readFileSync(path.join(dir, `specs/archive/${feature}/04-contract.md`), 'utf8'), contract);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${feature}/${feature}`)), '幂等重入不得嵌套归档');
    assert.strictEqual(fs.readFileSync(runtimeReg, 'utf8'), runtimeBefore, '幂等重入不得写入 runtime registry');
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.strictEqual((log.match(/--format json status/g) || []).length, 2, '仅源归档与幂等重入各走一次 runtime fallback');

    const beforeExplicit = (log.match(/--format json status/g) || []).length;
    const missing = path.join(dir, 'nowhere', 'registry.json');
    const failed = h.run(dir, ['archive', feature], { LOOPX_REGISTRY: missing });
    assert.notStrictEqual(failed.status, 0, '显式 registry 缺失必须 fail-closed');
    assert.match(failed.stderr, /显式指定的 LoopX registry 不存在/);
    const afterLog = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.strictEqual((afterLog.match(/--format json status/g) || []).length, beforeExplicit, '显式路径错误不得回退探询 runtime');
  } finally { h.cleanup(dir); }
});

function detachedReviewSandbox(prefix) {
  const dir = h.makeSandbox(prefix);
  const contract = '# Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n';
  h.write(dir, 'specs/features/demo/04-contract.md', contract);
  const regPath = path.join(dir, '.loopx/registry.json');
  fs.writeFileSync(regPath, JSON.stringify({
    schema_version: '0.1',
    goals: [
      h.fixtureGoalRecord(dir, 'demo-goal', h.sha256(contract)),
      h.fixtureGoalRecord(dir, 'goal-other', '0'.repeat(64)),
    ],
  }, null, 2));
  execSync('git add -A && git commit -qm demo && git checkout -qb feature/demo && git checkout --detach HEAD', { cwd: dir, stdio: 'ignore' });
  return { dir, head: execSync('git rev-parse HEAD', { cwd: dir, encoding: 'utf8' }).trim() };
}

async function runDetachedReview(dir, head, extraOpts = {}, body = '') {
  const packetFile = path.join(dir, 'packet.json');
  fs.writeFileSync(packetFile, JSON.stringify(packetFor(196, head)));
  h.mockLoopx(dir, `if [[ "$*" == *"pr-review"* ]]; then cat "${packetFile}"; exit 0; fi
exit 0`);
  const calls = [];
  h.mockGh(dir, 'exit 0');
  fs.writeFileSync(path.join(dir, 'loopx-calls.log'), '');
  const env = {
    ...process.env,
    PATH: path.join(dir, '.mockbin') + ':' + (process.env.PATH || ''),
    HOME: path.join(dir, '.home'),
    LOOPX_REGISTRY: path.join(dir, '.loopx/registry.json'),
    LOOPX_MOCK_LOG: path.join(dir, 'loopx-calls.log'),
    LOOPX_CAPABILITY_CACHE: path.join(dir, 'cap-cache.json'),
  };
  const gh = {
    getRepo: () => ({ ok: true, repo: 'o/r' }),
    getPrSnapshot: () => ({ ok: true, pr: { number: 196, headRefOid: head, headRefName: 'feature/demo', body, comments: [], reviews: [], files: [] } }),
    tryExec: (args) => (args[0] === 'pr' && args[1] === 'diff'
      ? { ok: true, status: 0, stdout: 'diff --git a/lib/x.js b/lib/x.js\n+x\n', stderr: '' }
      : { ok: false, status: 1, stdout: '', stderr: 'unexpected gh' }),
    exec: () => { throw new Error('unexpected gh exec'); },
  };
  const ctx = new FlowContext({ cwd: dir, env, stdin: '', gh });
  ctx.env = env;
  const printed = [];
  const origOut = ctx.out.bind(ctx);
  ctx.out = (line) => { printed.push(String(line)); origOut(line); };
  const origErr = ctx.errt.bind(ctx);
  ctx.errt = (line) => { origErr(line); };
  let preOpts = null;
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = (c, o) => { preOpts = o; return { ok: true, violations: [], lines: [] }; };
  try {
    let code = 0; let error = null;
    try {
      code = await review.runHostDelegation(
        ctx,
        { pr: 196, prepare: true, json: true, ...extraOpts },
        { repo: 'o/r', head, snap: { pr: { number: 196, headRefOid: head, headRefName: 'feature/demo', body } } },
      );
    } catch (e) { error = e; }
    return { code, error, printed: printed.join(''), preOpts, calls };
  } finally {
    preReview.runPreReviewCheck = original;
  }
}

test('R2-F3：detached exact-head + 无 loopx-meta 时按 PR headRefName 的 feature 读取契约并解析 Goal', async () => {
  const { dir, head } = detachedReviewSandbox('r2-review-detached-');
  try {
    const r = await runDetachedReview(dir, head);
    assert.strictEqual(r.error, null, String(r.error && r.error.message));
    assert.strictEqual(r.code, 0, r.printed);
    assert.strictEqual(r.preOpts && r.preOpts.feature, 'demo', '预审必须收到 PR headRefName 解析出的 feature');
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(log, /pr-review .*--goal-id demo-goal/);
  } finally { h.cleanup(dir); }
});

test('R2-F3：detached exact-head 下 PR headRefName 契约与显式 --goal-id 冲突必须 fail-closed 且零 packet', async () => {
  const { dir, head } = detachedReviewSandbox('r2-review-detached-conflict-');
  try {
    const r = await runDetachedReview(dir, head, { goalId: 'goal-other' });
    assert.ok(r.error, '契约 demo-goal 与显式 goal-other 冲突必须失败');
    assert.match(String(r.error.message), /GOAL_BINDING_CONFLICT|Goal 绑定冲突/);
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.doesNotMatch(log, /pr-review/);
  } finally { h.cleanup(dir); }
});

test('R2-F4：legacy 契约 + 显式 native Goal 的 todo plan 只读兼容，二次 Gate1 解析不得丢失 --goal-id', () => {
  const dir = h.makeSandbox('r2-todo-explicit-');
  try {
    h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-12-04T00:00:00Z' });
    const contract = [
      '# Contract: legacy-demo',
      '',
      '- **Contract-Status**: FROZEN & APPROVED',
      '- **Spec Anchors**: `REQ-GOAL-PLANNING-1`',
      '- **Scope**: legacy-demo',
      '- **Allowed Write Scope**: `lib/demo/**`',
      '- **Verification Plan**: npm run test',
      '- **依赖顺序**: Story-1 -> Story-2',
      '',
      '## AC 矩阵',
      '| AC | Story | 断言 |',
      '|---|---|---|',
      '| AC-1 | Story-1 | ok |',
      '| AC-2 | Story-2 | ok |',
      '',
    ].join('\n');
    const stories = '# Stories\n\n- Story-1: alpha\n  - AC: AC-1\n- Story-2: beta\n  - AC: AC-2\n';
    const { contractPath } = h.writeCapsule(dir, 'legacy-demo', { contract, stories, registerGoal: false });
    const sha = h.lockedShaFile(contractPath);
    const spec = h.publishSpecPackage(dir, 'legacy-demo');
    h.registryWithGoal(dir, NATIVE_GOAL, sha);
    const regFile = path.join(dir, '.loopx/registry.json');
    const regBefore = fs.readFileSync(regFile, 'utf8');
    const ev = h.gate1Evidence({ mode: 'single_owner', sha, spec: spec.head, feature: 'legacy-demo', principal: 'owner', risk: 'owner@2026-12-04T00:00:00Z' });
    h.mockLoopx(dir, `
if [[ "$*" == *"agent-directory"* ]]; then
  echo '{"ok":true,"schema_version":"peer_agent_directory_v0","rows":[{"agent_id":"dev-agent","registered":true}],"registered_agent_count":1,"next_cursor":null}'
  exit 0
fi
if [[ "$*" == *"todo list"* ]]; then
  echo '${h.userGateTodos(sha, ev)}'
  exit 0
fi
if [[ "$*" == *"todo plan"* ]]; then
  echo '{"ok":true,"read_only":true,"dry_run":true,"command":"plan","schema_version":"loopx_task_planning_v0","goal_id":"${NATIVE_GOAL}","agent_id":"dev-agent","text":"plan","input_digest":"abc","existing_todos":[],"runnable_todo_ids":[],"blocking_todo_ids":[]}'
  exit 0
fi
exit 0
`);
    h.mockGh(dir, 'exit 0');
    const planned = h.run(dir, ['todo', 'plan', 'legacy-demo', '--goal-id', NATIVE_GOAL, '--agent-id', 'dev-agent', '--json']);
    assert.strictEqual(planned.status, 0, `${planned.stdout}\n${planned.stderr}`);
    const payload = JSON.parse(planned.stdout);
    assert.strictEqual(payload.ok, true);
    assert.strictEqual(payload.read_only, true);
    assert.strictEqual(payload.goal_id, NATIVE_GOAL, '显式 native Goal 不得被二次解析回退为 legacy 派生');
    assert.strictEqual(fs.readFileSync(regFile, 'utf8'), regBefore, 'todo plan 必须零 registry 写入');
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    const nonHelp = log.split(/\r?\n/).filter((l) => !l.includes('--help')).join('\n');
    assert.match(nonHelp, new RegExp(`todo list .*--goal-id ${NATIVE_GOAL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(nonHelp, new RegExp(`todo plan .*--goal-id ${NATIVE_GOAL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.doesNotMatch(nonHelp, /\btodo add\b/);
  } finally { h.cleanup(dir); }
});
