'use strict';
/**
 * ADR-0030 M2 `todo plan` 与 `todo sync` 退役验收测试（覆盖 T06 / T07 / T09）：
 *   1. `delete-first` 退役验证：`lib/todo-sync.js` 已删除、`todo sync` 退出码 2、`usage` 与模板切换到 `todo plan`
 *   2. `todo.plan` 能力探针（第 1 层 `--help` 缺失阻断 + 第 2 层 `loopx_task_planning_v0` 白名单）
 *   3. `loopx-flow todo plan` Fake CLI 契约验证（Gate1 前置、只读零写入、schema 漂移阻断）
 *   4. Real Isolated CLI Canary（真实 loopx 2.3.x）：T06（1 Story 多阶段 Todo + 三元组）、T07（1 Todo 覆盖多 Story）、
 *      T09（真实 `todo claim` + `todo done` 越界阻断与范围内放行，主仓 `.loopx/registry.json` 与 `~/.loopx` 0 残留）
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  makeSandbox,
  write,
  writeConfig,
  writeCapsule,
  publishSpecPackage,
  lockedShaFile,
  registryWithGoal,
  userGateTodos,
  gate1Evidence,
  mockLoopx,
  mockGh,
  run,
  cleanup
} = require('./helpers/m0-sandbox');
const { resolveLoopxExecutable } = require('../../lib/paths.js');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const FLOW_BIN = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const PROBE_MOD = path.join(PROJECT_ROOT, 'lib/capability-probe.js');

const sandboxes = [];
after(() => {
  for (const dir of sandboxes) cleanup(dir);
});

function shaFileOrNull(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

test('delete-first 退役验证：lib/todo-sync.js 已删除，todo sync 返回退出码 2，usage 与模板切至 todo plan', () => {
  assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'lib/todo-sync.js')), false, 'lib/todo-sync.js 必须已物理删除');

  const dir = makeSandbox('m2-retire-');
  sandboxes.push(dir);
  mockLoopx(dir, [
    'args="$*"',
    'if [[ "$args" == *"bootstrap"* ]]; then',
    '  state="" ; prev=""',
    '  for a in "$@"; do if [[ "$prev" == "--state-file" ]]; then state="$a"; fi; prev="$a"; done',
    '  if [[ -n "$state" ]]; then mkdir -p "$(dirname "$state")"; printf -- "---\\nstatus: active\\n---\\n# Active Goal State\\n" > "$state"; fi',
    'fi',
    ...require('./helpers/mock-loopx-bootstrap').BOOTSTRAP_WRITER.split('\n'),
    'exit 0',
  ].join('\n'));

  const helpRes = run(dir, ['--help']);
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /todo plan \[feature\]/);
  assert.doesNotMatch(helpRes.stdout, /todo sync <feature>/);

  const syncRes = run(dir, ['todo', 'sync', 'demo']);
  assert.equal(syncRes.status, 2);
  assert.match(syncRes.stderr, /已按 ADR-0030 决策 5 退役/);
  assert.match(syncRes.stderr, /todo plan/);

  // 验证 feature 脚手架模板不再生成 Story 执行表
  const featRes = run(dir, ['feature', 'm2-tmpl-demo']);
  assert.equal(featRes.status, 0, `${featRes.stdout}\n${featRes.stderr}`);
  const contractText = fs.readFileSync(path.join(dir, 'specs/features/m2-tmpl-demo/04-contract.md'), 'utf8');
  assert.doesNotMatch(contractText, /\| Story ID \| Required Write Scope \| Depends On \| Validation Command \|/);
  assert.match(contractText, /Allowed Write Scope/);
  assert.match(contractText, /todo plan/);
});

test('todo.plan 能力探针：第 2 层白名单只放行 loopx_task_planning_v0', () => {
  const okRes = spawnSync(process.execPath, [PROBE_MOD, 'assert-schema', '--consumer', 'todo.plan'], {
    input: JSON.stringify({ ok: true, read_only: true, schema_version: 'loopx_task_planning_v0' }),
    encoding: 'utf8'
  });
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.equal(okRes.stdout.trim(), 'loopx_task_planning_v0');

  const badRes = spawnSync(process.execPath, [PROBE_MOD, 'assert-schema', '--consumer', 'todo.plan'], {
    input: JSON.stringify({ ok: true, read_only: true, schema_version: 'loopx_task_planning_v99' }),
    encoding: 'utf8'
  });
  assert.notEqual(badRes.status, 0);
  assert.match(badRes.stderr, /LoopX 升级契约差异诊断卡/);
});

test('todo plan（Fake CLI）：未冻结契约 fail-closed；已冻结契约只读返回规划检查点且零写入', () => {
  const dir = makeSandbox('m2-plan-fake-');
  sandboxes.push(dir);
  writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-12-04T00:00:00Z' });

  const contract = [
    '# Contract: demo-plan',
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '- **LoopX Goal**: `demo-plan-goal`',
    '- **Spec Anchors**: `REQ-GOAL-PLANNING-1`',
    '- **Scope**: demo-plan',
    '- **Allowed Write Scope**: `lib/demo/**`, `tests/unit/demo.test.js`',
    '- **Verification Plan**: npm run test',
    '- **依赖顺序**: Story-1 -> Story-2',
    '',
    '## AC 矩阵',
    '| AC | Story | 断言 |',
    '|---|---|---|',
    '| AC-1 | Story-1 | ok |',
    '| AC-2 | Story-2 | ok |',
    ''
  ].join('\n');
  const stories = '# Stories\n\n- Story-1: alpha\n  - AC: AC-1\n- Story-2: beta\n  - AC: AC-2\n';
  const { contractPath } = writeCapsule(dir, 'demo-plan', { contract, stories });
  const sha = lockedShaFile(contractPath);
  const spec = publishSpecPackage(dir, 'demo-plan');

  // 1. registry 未锁定契约 SHA 时，todo plan 必须 fail-closed（先登记 Goal 元数据，使前置检查走到 Gate1）
  registryWithGoal(dir, 'demo-plan-goal', '0'.repeat(64));
  mockLoopx(dir, `
if [[ "$*" == *"agent-directory"* ]]; then
  echo '{"ok":true,"schema_version":"peer_agent_directory_v0","rows":[{"agent_id":"dev-agent","registered":true}],"registered_agent_count":1,"next_cursor":null}'
  exit 0
fi
if [[ "$*" == *"todo list"* ]]; then
  echo '${userGateTodos('0'.repeat(64), gate1Evidence({ sha: '0'.repeat(64), spec: spec.head, feature: 'demo-plan', principal: 'owner' }))}'
  exit 0
fi
exit 0
`);
  const unapproved = run(dir, ['todo', 'plan', 'demo-plan']);
  assert.notEqual(unapproved.status, 0);
  assert.match(unapproved.stderr, /Gate1|approve contract/);

  // 2. Gate1 已锁定后，todo plan 必须只读返回 JSON 且不调用 todo add
  registryWithGoal(dir, 'demo-plan-goal', sha);
  const ev = gate1Evidence({ mode: 'single_owner', sha, spec: spec.head, feature: 'demo-plan', principal: 'owner', risk: 'owner@2026-12-04T00:00:00Z' });
  mockLoopx(dir, `
if [[ "$*" == *"agent-directory"* ]]; then
  echo '{"ok":true,"schema_version":"peer_agent_directory_v0","rows":[{"agent_id":"dev-agent","registered":true}],"registered_agent_count":1,"next_cursor":null}'
  exit 0
fi
if [[ "$*" == *"todo list"* ]]; then
  echo '${userGateTodos(sha, ev)}'
  exit 0
fi
if [[ "$*" == *"todo plan"* ]]; then
  echo '{"ok":true,"read_only":true,"dry_run":true,"command":"plan","schema_version":"loopx_task_planning_v0","goal_id":"demo-plan-goal","agent_id":"dev-agent","text":"plan slice","input_digest":"abc123","existing_todos":[],"runnable_todo_ids":[],"blocking_todo_ids":[]}'
  exit 0
fi
exit 0
`);
  mockGh(dir, 'exit 0');
  const callsLog = path.join(dir, 'loopx-calls.log');
  fs.rmSync(callsLog, { force: true });

  const planned = run(dir, ['todo', 'plan', 'demo-plan', '--agent-id', 'dev-agent', '--text', 'plan slice', '--json']);
  assert.equal(planned.status, 0, `${planned.stdout}\n${planned.stderr}`);
  const payload = JSON.parse(planned.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.read_only, true);
  assert.equal(payload.feature, 'demo-plan');
  assert.equal(payload.goal_id, 'demo-plan-goal');
  assert.equal(payload.agent_id, 'dev-agent');
  assert.deepEqual(payload.contract_summary.allowed_write_scopes, ['lib/demo/**', 'tests/unit/demo.test.js']);
  assert.deepEqual(payload.contract_summary.story_ids, ['Story-1', 'Story-2']);
  assert.equal(payload.loopx_plan.schema_version, 'loopx_task_planning_v0');

  const logLines = fs.readFileSync(callsLog, 'utf8').split(/\r?\n/).filter((l) => !l.includes('--help'));
  assert.doesNotMatch(logLines.join('\n'), /\btodo add\b/, 'todo plan 严禁写入任何 Todo');
});

const realLoopxInfo = resolveLoopxExecutable();
const realLoopx = realLoopxInfo && realLoopxInfo.ok && realLoopxInfo.bin ? realLoopxInfo.bin : '';
test('T06 / T07 / T09（Real Isolated CLI Canary）：真实 loopx todo plan + 原生 todo add（1 Story 多阶段 & 1 Todo 多 Story）+ 双层写范围守卫（0 残留）', {
  skip: !realLoopx ? '本机未安装真实 loopx CLI，跳过 Real Canary' : false
}, () => {
  const hostRegistryBefore = shaFileOrNull(path.join(os.homedir(), '.loopx/registry.global.json'));
  const repoRegistryBefore = shaFileOrNull(path.join(PROJECT_ROOT, '.loopx/registry.json'));

  const dir = makeSandbox('m2-real-canary-');
  sandboxes.push(dir);
  const runtimeRoot = path.join(dir, '.loopx/runtime');
  const regPath = path.join(dir, '.loopx/registry.json');
  const tmpDir = path.join(dir, '.loopx/tmp');
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const realEnv = {
    ...process.env,
    PATH: `${path.dirname(realLoopx)}:${path.join(dir, '.mockbin')}:${process.env.PATH || ''}`,
    HOME: path.join(dir, '.home'),
    LOOPX_REGISTRY: regPath,
    LOOPX_RUNTIME_ROOT: runtimeRoot,
    LOOPX_TMP_DIR: tmpDir,
    LOOPX_BIN: realLoopx,
    LOOPX_AGENT_ID: 'dev-agent'
  };

  function runRealLoopx(args) {
    return spawnSync(realLoopx, ['--registry', regPath, '--runtime-root', runtimeRoot, ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30000,
      env: realEnv
    });
  }

  function runRealFlow(args) {
    return spawnSync(FLOW_BIN, ['--registry', regPath, ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60000,
      env: realEnv
    });
  }

  // 1. 初始化配置与远端
  writeConfig(dir, 'single_owner', { accepted_by: 'canary-owner', accepted_at: '2026-12-04T00:00:00Z' });
  const boot = runRealLoopx(['--format', 'json', 'bootstrap', '--project', dir, '--goal-id', 'm2-canary-goal', '--state-file', '.loopx/state.md']);
  assert.equal(boot.status, 0, `${boot.stdout}\n${boot.stderr}`);
  const regAgent = runRealLoopx(['--format', 'json', 'configure-goal', '--goal-id', 'm2-canary-goal', '--registered-agent', 'dev-agent', '--execute']);
  assert.equal(regAgent.status, 0, `${regAgent.stdout}\n${regAgent.stderr}`);

  const contractDraft = [
    '# Contract: m2-canary',
    '',
    '- **Contract-Status**: DRAFT (Pending Approval)',
    '- **LoopX Goal**: `m2-canary-goal`',
    '- **Spec Anchors**: `REQ-GOAL-PLANNING-1`, `REQ-TODO-TRACE-1`',
    '- **Scope**: m2-canary',
    '- **Allowed Write Scope**: `lib/part-a.js`, `lib/part-b.js`, `lib/shared.js`',
    '- **Verification Plan**: npm run test',
    '- **依赖顺序**: Story-1 -> Story-2',
    '',
    '## AC 矩阵',
    '| AC | Story | 断言 |',
    '|---|---|---|',
    '| AC-1 | Story-1 | part-a & part-b ok |',
    '| AC-2 | Story-2 | shared ok |',
    ''
  ].join('\n');
  const storiesText = '# Stories\n\n- Story-1: multi-phase story\n  - AC: AC-1\n- Story-2: cross-story work\n  - AC: AC-2\n';
  const { contractPath } = writeCapsule(dir, 'm2-canary', { contract: contractDraft, stories: storiesText });
  const spec = publishSpecPackage(dir, 'm2-canary');
  const lockedSha = lockedShaFile(contractPath);

  // Mock gh for Gate1 single_owner comment verification
  const commentsFile = path.join(tmpDir, 'gh-comments.json');
  fs.writeFileSync(commentsFile, JSON.stringify([{
    body: `<!-- loopx-flow:gate1-authorization:m2-canary@${lockedSha} -->\ngate=1;mode=single_owner;contract_sha=${lockedSha};spec_commit=${spec.head};approver=canary-owner`,
    user: { login: 'canary-owner' }
  }]));
  const prJson = JSON.stringify({ number: 101, state: 'OPEN', isDraft: true, url: 'https://example.test/pr/101', headRefOid: spec.head });
  mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "canary-owner"; exit 0; fi
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "acme/m2-canary"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "101"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then printf '%s\\n' '${prJson}'; exit 0; fi
if [[ "$1" == "api" && "$2" == "repos/acme/m2-canary/issues/101/comments" ]]; then cat "${commentsFile}"; exit 0; fi
exit 0`);

  // 2. 真实执行 Gate1 approve contract（同时初始化 SQLite canonical authority 并写入 write_scope）
  const approve = runRealFlow(['approve', 'contract', 'm2-canary']);
  assert.equal(approve.status, 0, `approve contract failed:\n${approve.stdout}\n${approve.stderr}`);
  // 模拟真实阶段 4 冻结后提交干净基线，进入阶段 5
  const commitFrozen = spawnSync('git', ['-C', dir, 'add', '-A'], { encoding: 'utf8' });
  assert.equal(commitFrozen.status, 0, commitFrozen.stderr);
  const commitFrozen2 = spawnSync('git', ['-C', dir, 'commit', '-qm', 'freeze contract'], { encoding: 'utf8' });
  assert.equal(commitFrozen2.status, 0, commitFrozen2.stderr);

  // 3. 真实执行 loopx-flow todo plan（只读零写入）
  const planRes = runRealFlow(['todo', 'plan', 'm2-canary', '--agent-id', 'dev-agent', '--text', 'Plan Story-1 phases and Story-2', '--json']);
  assert.equal(planRes.status, 0, `todo plan failed:\n${planRes.stdout}\n${planRes.stderr}`);
  const planJson = JSON.parse(planRes.stdout);
  assert.equal(planJson.ok, true);
  assert.equal(planJson.read_only, true);
  assert.equal(planJson.loopx_plan.schema_version, 'loopx_task_planning_v0');
  assert.deepEqual(planJson.contract_summary.allowed_write_scopes, ['lib/part-a.js', 'lib/part-b.js', 'lib/shared.js']);

  // 确认 todo plan 零 agent Todo 写入
  const listBeforeAdd = runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', 'm2-canary-goal', '--role', 'agent']);
  assert.equal(listBeforeAdd.status, 0, listBeforeAdd.stderr);
  assert.equal((JSON.parse(listBeforeAdd.stdout).todos || []).length, 0, 'todo plan 不得写入任何 agent Todo');

  // 4. T06：同一个 Story-1 拆为 2 个阶段 Todo，通过原生 loopx todo add 写入并保留三元组
  const addPhase1 = runRealLoopx([
    '--format', 'json', 'todo', 'add',
    '--goal-id', 'm2-canary-goal',
    '--role', 'agent',
    '--task-domain', 'code',
    '--task-repository', 'git:github.com/acme/m2-canary',
    '--required-write-scope', 'lib/part-a.js',
    '--text', '[Story-1][AC-1] Phase 1: implement part-a'
  ]);
  assert.equal(addPhase1.status, 0, `${addPhase1.stdout}\n${addPhase1.stderr}`);
  const tid1 = JSON.parse(addPhase1.stdout).todo_id;
  assert.ok(tid1);

  const addPhase2 = runRealLoopx([
    '--format', 'json', 'todo', 'add',
    '--goal-id', 'm2-canary-goal',
    '--role', 'agent',
    '--task-domain', 'code',
    '--task-repository', 'git:github.com/acme/m2-canary',
    '--required-write-scope', 'lib/part-b.js',
    '--text', '[Story-1][AC-1] Phase 2: implement part-b'
  ]);
  assert.equal(addPhase2.status, 0, `${addPhase2.stdout}\n${addPhase2.stderr}`);
  const tid2 = JSON.parse(addPhase2.stdout).todo_id;
  assert.ok(tid2 && tid2 !== tid1);

  // 5. T07：一个 Todo 同时覆盖 Story-1 与 Story-2（N:M 追溯）
  const addMultiStory = runRealLoopx([
    '--format', 'json', 'todo', 'add',
    '--goal-id', 'm2-canary-goal',
    '--role', 'agent',
    '--task-domain', 'code',
    '--task-repository', 'git:github.com/acme/m2-canary',
    '--required-write-scope', 'lib/shared.js',
    '--text', '[Story-1][Story-2][AC-1][AC-2] Shared adapter'
  ]);
  assert.equal(addMultiStory.status, 0, `${addMultiStory.stdout}\n${addMultiStory.stderr}`);
  const tid3 = JSON.parse(addMultiStory.stdout).todo_id;
  assert.ok(tid3);

  const listed = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', 'm2-canary-goal', '--role', 'agent']).stdout);
  assert.equal(listed.todos.length, 3);
  const t1Obj = listed.todos.find((t) => t.todo_id === tid1);
  assert.deepEqual(t1Obj.required_write_scopes, ['lib/part-a.js']);

  // 6. T09（真实 CLI）：todo claim -> 越界改动 -> todo done 被拦截 -> 修正为范围内改动 -> todo done 通过
  const claim = runRealFlow(['todo', 'claim', tid1, '--goal-id', 'm2-canary-goal', '--agent-id', 'dev-agent']);
  assert.equal(claim.status, 0, `todo claim failed:\n${claim.stdout}\n${claim.stderr}`);

  // 写入越界未提交文件
  write(dir, 'docs/leak-out-of-scope.md', '# leak\n');
  const doneBlocked = runRealFlow(['todo', 'done', tid1, '--goal-id', 'm2-canary-goal', '--agent-id', 'dev-agent']);
  assert.notEqual(doneBlocked.status, 0, '越界改动时 todo done 必须非 0');
  assert.match(doneBlocked.stderr, /越界.*docs\/leak-out-of-scope\.md/);

  // 清理越界文件并写入范围内改动
  fs.rmSync(path.join(dir, 'docs/leak-out-of-scope.md'));
  write(dir, 'lib/part-a.js', 'module.exports = { ok: true };\n');
  const doneOk = runRealFlow(['todo', 'done', tid1, '--goal-id', 'm2-canary-goal', '--agent-id', 'dev-agent']);
  assert.equal(doneOk.status, 0, `todo done in-scope failed:\n${doneOk.stdout}\n${doneOk.stderr}`);

  // 验证真实 LoopX 中 tid1 已 done
  const afterDone = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', 'm2-canary-goal', '--todo-id', tid1]).stdout);
  const doneRecord = afterDone.todo || (afterDone.todos || []).find((t) => t.todo_id === tid1);
  assert.equal(doneRecord && doneRecord.done, true, '真实 LoopX 中 tid1 必须已标记 done');

  // 确认宿主机 ~/.loopx 与主仓 .loopx/registry.json 0 残留
  assert.equal(shaFileOrNull(path.join(os.homedir(), '.loopx/registry.global.json')), hostRegistryBefore, '宿主机 ~/.loopx 必须 0 残留');
  assert.equal(shaFileOrNull(path.join(PROJECT_ROOT, '.loopx/registry.json')), repoRegistryBefore, '主仓 .loopx/registry.json 必须 0 残留');
});
