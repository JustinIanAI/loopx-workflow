'use strict';
/**
 * ADR-0010 决策 7 / T6：`feature` 重入必须先读回真实状态，再决定是否重放副作用。
 *
 * 修复前：`cmd_feature` 无条件 `loopx bootstrap`，Goal 已登记也会重复注册；
 * `PARTIAL`（副作用已发生但未完成）状态没有任何读回路径，只能靠再次 bootstrap 掩盖。
 * 修复后：仅本项目作用域 registry 已登记时跳过 bootstrap，按条目 state_file 读回真实
 * YAML frontmatter 状态（含 PARTIAL，非 0 且不打印初始化完成）；
 * 显式 registry 缺失时交由 bootstrap fail-closed；global registry 命中不构成已登记。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sandbox = require('./helpers/m0-sandbox');

function calls(dir) {
  const file = path.join(dir, 'loopx-calls.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function loopxStateMarkdown(status) {
  return [
    '---', `status: ${status}`, 'owner_mode: goal', 'objective: demo goal',
    'updated_at: 2026-12-23T00:00:00Z', 'adapter_id: demo-goal', '---', '',
    '# Active Goal State', '', '## Objective', '', '> demo goal', '',
  ].join('\n');
}

const BOOTSTRAP_MOCK = [
  'args="$*"',
  'if [[ "$args" == *"bootstrap"* ]]; then',
  '  node - "$@" <<\'NODE\'',
  'const fs=require("fs"),path=require("path");',
  'const a=process.argv.slice(2); const val=(f)=>{const i=a.indexOf(f);return i>=0?a[i+1]||"":"";};',
  'const gid=val("--goal-id"), project=path.resolve(val("--project")||process.cwd()), state=val("--state-file")||`.loopx/goals/${gid}/ACTIVE_GOAL_STATE.md`;',
  'const abs=path.isAbsolute(state)?state:path.join(project,state); fs.mkdirSync(path.dirname(abs),{recursive:true}); const st=process.env.BOOTSTRAP_STATUS||"active"; if(!fs.existsSync(abs)) fs.writeFileSync(abs,"---\\nstatus: "+st+"\\n---\\n# Active Goal State\\n");',
  'if(process.env.BOOTSTRAP_SKIP_REGISTRY==="1") process.exit(0);',
  'const reg=process.env.LOOPX_REGISTRY||path.join(project,".loopx","registry.json"); let data={schema_version:"0.1",goals:[]}; try{data=JSON.parse(fs.readFileSync(reg,"utf8"));}catch(_){}',
  'if(gid&&!data.goals.some((g)=>g&&g.id===gid)) data.goals.push({id:gid,repo:process.env.BOOTSTRAP_REPO||project,state_file:state,status:"active"});',
  'fs.mkdirSync(path.dirname(reg),{recursive:true}); fs.writeFileSync(reg,JSON.stringify(data,null,2));',
  'NODE',
  'fi',
  'exit 0',
].join('\n');

function withSandbox(prefix, fn, mock = BOOTSTRAP_MOCK) {
  const dir = sandbox.makeSandbox(prefix);
  try {
    sandbox.mockLoopx(dir, mock);
    return fn(dir);
  } finally {
    sandbox.cleanup(dir);
  }
}

/** @param {string} dir @param {any[]} goals @param {string} [file] */
function writeRegistry(dir, goals, file = '.loopx/registry.json') {
  sandbox.write(dir, file, JSON.stringify({ schema_version: '0.1', goals }, null, 2));
}
function writeState(dir, goalId, status, file) {
  sandbox.write(dir, file || `.loopx/goals/${goalId}/ACTIVE_GOAL_STATE.md`, loopxStateMarkdown(status));
}
function goalRecord(dir, id, extra = {}) {
  return { id, repo: dir, state_file: `.loopx/goals/${id}/ACTIVE_GOAL_STATE.md`, ...extra };
}
function runFeature(dir, args = [], env = {}) {
  return sandbox.run(dir, ['feature', ...args], env);
}
function commit(dir, rel, text, msg) {
  sandbox.write(dir, rel, text);
  execFileSync('git', ['add', rel], { cwd: dir });
  execFileSync('git', ['commit', '-qm', msg], { cwd: dir });
}
function git(dir, args) { execFileSync('git', args, { cwd: dir }); }

/** 零副作用断言：无写入型 LoopX 调用、无初始化完成输出、分支未切换、未写胶囊。 */
function assertNoWrites(dir, res, beforeBranch, loopxCallsRe = /bootstrap --project|configure-goal|sync-global/, checkCapsule = true) {
  assert.doesNotMatch(calls(dir), loopxCallsRe);
  assert.doesNotMatch(res.stdout, /初始化完毕/);
  assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
  if (checkCapsule) assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
}
function registryIds(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8')).goals.map((g) => g.id);
}

test('feature 重入：已登记条目按 state_file 读回真实 YAML 状态并跳过 bootstrap', () => withSandbox('feature-reentry-', (dir) => {
  writeRegistry(dir, [{ id: 'demo-goal', repo: dir, state_file: '.loopx/state/demo-goal-ACTIVE.md' }]);
  sandbox.write(dir, '.loopx/state/demo-goal-ACTIVE.md', loopxStateMarkdown('active'));
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记的 Goal 不得重复 bootstrap（副作用不重放）');
  assert.match(res.stdout, /已登记，跳过 bootstrap/);
  assert.match(res.stdout, /读回 Goal 状态: active/, '必须按 registry 条目 state_file 读回真实 YAML frontmatter 状态');
  assert.match(res.stdout, /初始化完毕/);
  assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, '已登记重入不得切换分支');
  assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, '已登记重入不得写入胶囊');
}));

test('feature 重入：真实状态 PARTIAL 时非 0、不打印初始化完成并给出恢复指引', () => withSandbox('feature-reentry-partial-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'demo-goal')]);
  writeState(dir, 'demo-goal', 'partial');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
  assert.notStrictEqual(res.status, 0, `PARTIAL 必须非 0: ${res.stdout}${res.stderr}`);
  assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记的 Goal 不得重复 bootstrap');
  assert.match(calls(dir), /sync-global[\s\S]*--goal-id demo-goal/, '读回后仍应执行 sync-global 前向补偿');
  assert.match(res.stdout + res.stderr, /读回 Goal 状态: partial/);
  assert.match(res.stderr, /PARTIAL[\s\S]*未闭环/);
  assert.match(res.stderr, /修复指引[\s\S]*loopx-flow feature demo/);
  assertNoWrites(dir, res, beforeBranch, /bootstrap --project/);
}));

test('feature 重入 P0 反例：仅 global registry 命中同名 Goal 不跳过 bootstrap', () => withSandbox('feature-global-only-', (dir) => {
  const foreignGoal = [{ id: 'demo-goal', repo: '/nonexistent/other-checkout', state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' }];
  sandbox.write(dir, '.home/.loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: foreignGoal }, null, 2));
  sandbox.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: foreignGoal }, null, 2));
  // 项目 registry 保持模板的空 goals：本项目尚未登记。
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal'], { CODEX_HOME: path.join(dir, 'codexhome') });
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'global 命中不是本项目已登记，必须仍执行 bootstrap');
  assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
}));

for (const [label, goal] of [
  ['repo 指向其他 checkout', { id: 'demo-goal', repo: '/nonexistent/other-checkout' }],
  ['repo 为 null（非字符串）', { id: 'demo-goal', repo: null }],
]) {
  test(`feature 重入：项目 registry 条目 ${label} 时不跳过 bootstrap`, () => withSandbox('feature-foreign-repo-', (dir) => {
    writeRegistry(dir, [goal]);
    const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'repo 非本项目时不得当作已登记');
    assert.match(res.stderr, /本项目 registry 未登记/, 'bootstrap 后仍未登记本项目 Goal 必须 fail-closed');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  }));
}

test('feature 重入：显式 registry 缺失时 fail-closed，不回落本地已登记 registry', () => withSandbox('feature-explicit-missing-', (dir) => {
  writeRegistry(dir, [{ id: 'demo-goal', repo: dir }]);
  writeState(dir, 'demo-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal'], { LOOPX_REGISTRY: path.join(dir, 'missing-registry.json') });
  assert.notStrictEqual(res.status, 0, `显式 registry 缺失必须 fail-closed: ${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /显式指定的 LoopX registry 不存在/);
  assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/, '显式 registry 缺失不得用本地默认 registry 判定已登记');
  assertNoWrites(dir, res, beforeBranch, /bootstrap --project/);
}));

test('feature 重入：显式 registry 损坏在任何分支/胶囊副作用前 fail-closed', () => withSandbox('feature-explicit-corrupt-', (dir) => {
  writeRegistry(dir, [{ id: 'demo-goal', repo: dir }]);
  writeState(dir, 'demo-goal', 'active');
  const corrupt = path.join(dir, 'corrupt-registry.json');
  fs.writeFileSync(corrupt, '{not-json');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal'], { LOOPX_REGISTRY: corrupt });
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /显式指定的 LoopX registry 损坏\/无法解析/);
  assertNoWrites(dir, res, beforeBranch, /bootstrap --project/);
}));

test('feature 重入：既有本地 registry 损坏时 fail-closed，不按未登记进入创建', () => withSandbox('feature-local-corrupt-', (dir) => {
  sandbox.write(dir, '.loopx/registry.json', '{broken');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /LoopX registry 损坏\/无法解析/);
  assertNoWrites(dir, res, beforeBranch, /bootstrap --project/);
}));

test('feature 重入：state_file active 但 registry status/activation.state 非 active 时 fail-closed 零副作用', () => {
  const variants = [
    { name: 'status-stopped', extra: { status: 'stopped' } },
    { name: 'activation-stopped', extra: { status: 'active', activation: { schema_version: 'loopx_goal_activation_v1', state: 'stopped' } } },
    { name: 'activation-only-stopped', extra: { activation: { state: 'stopped' } } },
  ];
  for (const variant of variants) {
    withSandbox(`feature-registry-${variant.name}-`, (dir) => {
      writeRegistry(dir, [goalRecord(dir, 'demo-goal', variant.extra)]);
      writeState(dir, 'demo-goal', 'active');
      const beforeBranch = sandbox.currentBranch(dir);
      const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
      assert.notStrictEqual(res.status, 0, `${variant.name}: ${res.stdout}${res.stderr}`);
      assert.match(res.stdout + res.stderr, /读回 Goal 状态: stopped/, `${variant.name} 必须采用 registry 的非 active 状态`);
      assert.match(res.stderr, /状态无法确认（stopped）/);
      assertNoWrites(dir, res, beforeBranch, /bootstrap --project/);
    });
  }
});

test('feature 重入：已登记但 state_file 缺失/无法确认状态时 fail-closed 非 0', () => withSandbox('feature-unknown-state-', (dir) => {
  writeRegistry(dir, [{ id: 'demo-goal', repo: dir }]);
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
  assert.notStrictEqual(res.status, 0, `已登记但无状态文件必须非 0: ${res.stdout}${res.stderr}`);
  assert.match(res.stdout + res.stderr, /UNKNOWN（无状态文件）/);
  assert.match(res.stderr, /FAIL-CLOSED[\s\S]*状态无法确认/);
  assertNoWrites(dir, res, beforeBranch, /bootstrap --project/);
}));

test('feature 首次创建 bootstrap 返回成功但未生成 state_file 时 fail-closed 非 0', () => withSandbox('feature-bootstrap-no-state-', (dir) => {
  const res = runFeature(dir, ['fresh']);
  assert.notStrictEqual(res.status, 0, `bootstrap 未生成状态文件必须非 0: ${res.stdout}${res.stderr}`);
  assert.match(calls(dir), /bootstrap --project[\s\S]*--goal-id goal-/);
  assert.match(res.stderr, /未生成 state_file/);
  assert.doesNotMatch(res.stdout, /初始化完毕/, '状态文件缺失不得打印初始化完成');
}, 'exit 0'));

test('feature 在 fix/fast-fix Issue 分支上新建 Feature 不得绑定分支 Issue Goal', () => {
  for (const [idx, issueBranch] of ['fix/issue-49', 'fast-fix/issue-49-1700000000'].entries()) {
    withSandbox(`feature-issue-branch-${idx}-`, (dir) => {
      writeRegistry(dir, [goalRecord(dir, 'issue-49-goal')]);
      writeState(dir, 'issue-49-goal', 'active');
      git(dir, ['checkout', '-q', '-b', issueBranch]);
      const res = runFeature(dir, ['demo']);
      assert.strictEqual(res.status, 0, `${issueBranch}: ${res.stdout}${res.stderr}`);
      const contract = fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8');
      const gm = contract.match(/\*\*LoopX Goal\*\*:\s*`?([A-Za-z0-9._-]+)`?/);
      assert.ok(gm && /^goal-[0-9a-f-]{36}$/.test(gm[1]), `${issueBranch} 必须绑定新 Feature Goal: ${contract.slice(0, 300)}`);
      assert.notStrictEqual(gm[1], 'issue-49-goal');
      assert.match(calls(dir), new RegExp(`bootstrap --project[\\s\\S]*--goal-id ${gm[1]}`));
      assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/, '不得把 Issue Goal 当作新 Feature 的已登记重入');
    });
  }
});

test('feature 首次创建：Goal 未登记时仍执行 bootstrap', () => withSandbox('feature-first-', (dir) => {
  const res = runFeature(dir, ['fresh']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(calls(dir), /bootstrap --project[\s\S]*--goal-id goal-/, '首次创建必须注册 Goal');
}));

test('feature 重入跳过 bootstrap 且不覆盖既有胶囊内容', () => withSandbox('feature-capsule-', (dir) => {
  writeRegistry(dir, [{ id: 'demo-goal' }]);
  writeState(dir, 'demo-goal', 'active');
  sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract & Tasks: demo\n- **LoopX Goal**: `demo-goal`\nfrozen contract sentinel\n');
  const res = runFeature(dir, ['demo']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.doesNotMatch(calls(dir), /bootstrap --project/, '重入必须真正跳过 bootstrap（不是仅靠文件已存在）');
  assert.match(res.stdout, /已登记，跳过 bootstrap/);
  assert.match(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), /frozen contract sentinel/, '已冻结的契约不得被重入模板覆盖');
}));

test('feature 首次创建：bootstrap 后状态为 PARTIAL 时先 sync 再非 0，不打印初始化完成', () => withSandbox('feature-bootstrap-partial-', (dir) => {
  const res = runFeature(dir, ['fresh'], { BOOTSTRAP_STATUS: 'partial' });
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(calls(dir), /bootstrap[\s\S]*--goal-id goal-/);
  assert.match(calls(dir), /sync-global[\s\S]*--goal-id goal-/, 'PARTIAL 仍应执行 sync-global 前向补偿');
  assert.match(res.stdout + res.stderr, /PARTIAL[\s\S]*未闭环/);
  assert.doesNotMatch(res.stdout, /初始化完毕/, 'bootstrap 后 PARTIAL 不得打印初始化完成');
}));

test('feature 首次创建：bootstrap 后状态无法确认（非 active/partial）时 fail-closed', () => withSandbox('feature-bootstrap-unknown-', (dir) => {
  const res = runFeature(dir, ['fresh'], { BOOTSTRAP_STATUS: 'mystery' });
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /状态无法确认（mystery）/);
  assert.match(calls(dir), /bootstrap[\s\S]*--goal-id goal-/);
  assert.doesNotMatch(res.stdout, /初始化完毕/);
}));

for (const [label, env, prefix] of [
  ['bootstrap 成功但本项目 registry 未落项', { BOOTSTRAP_SKIP_REGISTRY: '1' }, 'feature-bootstrap-no-reg-'],
  ['bootstrap 后 registry 条目 repo 指向他处', { BOOTSTRAP_REPO: '/nonexistent/other-checkout' }, 'feature-bootstrap-foreign-'],
]) {
  test(`feature 首次创建：${label} 时 fail-closed`, () => withSandbox(prefix, (dir) => {
    const res = runFeature(dir, ['fresh'], env);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /本项目 registry 未登记/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  }));
}

test('feature 重入 P0：无 LOOPX_REGISTRY 且本地 registry 缺失时，不把 runtime/global 同名 Goal 当已登记', () => withSandbox('feature-runtime-global-', (dir) => {
  fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
  sandbox.write(dir, '.home/.loopx/registry.global.json', JSON.stringify({
    schema_version: '0.1', goals: [goalRecord(dir, 'demo-goal', { state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' })],
  }, null, 2));
  writeState(dir, 'demo-goal', 'active');
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal'], { LOOPX_REGISTRY: '' });
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'global 命中（即使 repo 匹配）也不得跳过 bootstrap');
  assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
}));

test('R7：feature 禁止绑定 Issue Goal——已登记 Issue Goal 时在任何分支/胶囊/bootstrap 副作用前 GOAL_BINDING_CONFLICT', () => withSandbox('feature-issue-goal-registered-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'issue-49-goal', { status: 'active' })]);
  writeState(dir, 'issue-49-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'issue-49-goal']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*Feature demo[\s\S]*Issue Goal issue-49-goal/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R7：feature 绑定 Issue Goal（含前导零/空白）无论 registry 是否已登记均 fail-closed 零副作用', () => {
  for (const goal of ['issue-49-goal', 'issue-049-goal', ' issue-049-goal ']) {
    withSandbox('feature-issue-goal-unregistered-', (dir) => {
      writeRegistry(dir, []);
      const beforeBranch = sandbox.currentBranch(dir);
      const res = runFeature(dir, ['demo', '--goal-id', goal]);
      assert.notStrictEqual(res.status, 0, `${goal}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-49-goal/, goal);
      assertNoWrites(dir, res, beforeBranch);
    });
  }
});

test('R8：项目 registry 重复定义同一 Goal 时 GOAL_AMBIGUOUS fail-closed 零副作用', () => withSandbox('feature-ambiguous-duplicate-', (dir) => {
  const rec = { repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', status: 'active' };
  writeRegistry(dir, [{ id: 'demo-goal', ...rec }, { id: ' demo-goal ', ...rec }]);
  writeState(dir, 'demo-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_AMBIGUOUS[\s\S]*重复定义/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R8：同一 Feature 在本项目 registry 绑定多个不同 Goal 时 GOAL_AMBIGUOUS fail-closed 零副作用', () => withSandbox('feature-ambiguous-binding-', (dir) => {
  writeRegistry(dir, [{ id: 'demo-goal', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', status: 'active' }, goalRecord(dir, 'goal-custom-uuid', { feature: 'demo', status: 'active' })]);
  writeState(dir, 'demo-goal', 'active');
  writeState(dir, 'goal-custom-uuid', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'demo-goal']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_AMBIGUOUS[\s\S]*多个 Goal/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R9：feature 指定归属其他 Feature 的 Goal 时 GOAL_BINDING_CONFLICT fail-closed 零副作用', () => withSandbox('feature-cross-goal-owner-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'beta-goal', { feature: 'beta', display_name: 'Beta Goal', status: 'active' })]);
  writeState(dir, 'beta-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'beta-goal']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*beta-goal/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R10：未登记目标 Goal 名称归属其他 Feature 时 feature 重入零副作用拒绝', () => withSandbox('feature-unregistered-beta-goal-', (dir) => {
  writeRegistry(dir, []);
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'beta-goal']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*beta-goal/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R10：项目 registry 已绑定不同 Goal 时 feature 重入拒绝第二 Goal 零副作用', () => withSandbox('feature-bound-other-goal-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'demo-goal', { feature: 'demo', display_name: 'Demo Goal', status: 'active' })]);
  writeState(dir, 'demo-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'goal-abc']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*demo-goal/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R10：registry 目标 Goal 显式归属其他 Feature（非命名可推导）时 feature 重入拒绝', () => withSandbox('feature-foreign-owner-uuid-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'goal-beta-uuid', { feature: 'beta', display_name: 'Beta Goal', status: 'active' })]);
  writeState(dir, 'goal-beta-uuid', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo', '--goal-id', 'goal-beta-uuid']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*beta/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R14：从主干重入已有 feature 分支时先只读读取目标分支契约并复用原 Goal，不切换分支/不 bootstrap 新 Goal', () => withSandbox('feature-reentry-branch-contract-', (dir) => {
  const baseBranch = sandbox.currentBranch(dir);
  git(dir, ['checkout', '-q', '-b', 'feature/demo']);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-reuse-uuid`\n', 'demo contract');
  git(dir, ['checkout', '-q', baseBranch]);
  writeRegistry(dir, [goalRecord(dir, 'goal-reuse-uuid', { display_name: 'Demo Goal', status: 'active' })]);
  writeState(dir, 'goal-reuse-uuid', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stdout, /Goal goal-reuse-uuid 已登记，跳过 bootstrap/);
  assert.doesNotMatch(calls(dir), /bootstrap --project/, '重入不得 bootstrap 第二个 Goal');
  assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, '已登记重入不得切换分支');
  assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, '已登记重入不得在当前分支写胶囊');
  assert.deepStrictEqual(registryIds(dir), ['goal-reuse-uuid'], 'registry 不得新增第二个 Goal');
}));

test('R14：当前工作树契约与目标分支契约明确 Goal 不同时 GOAL_BINDING_CONFLICT 零副作用', () => withSandbox('feature-contract-goal-conflict-', (dir) => {
  const baseBranch = sandbox.currentBranch(dir);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-base-uuid`\n', 'base demo contract');
  git(dir, ['checkout', '-q', '-b', 'feature/demo']);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-branch-uuid`\n', 'branch demo contract');
  git(dir, ['checkout', '-q', baseBranch]);
  writeRegistry(dir, [goalRecord(dir, 'goal-base-uuid', { display_name: 'Base Demo Goal', status: 'active' })]);
  writeState(dir, 'goal-base-uuid', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*goal-base-uuid[\s\S]*goal-branch-uuid/);
  assertNoWrites(dir, res, beforeBranch, undefined, false);
  assert.match(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), /goal-base-uuid/);
  assert.deepStrictEqual(registryIds(dir), ['goal-base-uuid']);
}));

test('R14：无目标契约时只在项目 registry 唯一 Feature 绑定时复用原 Goal，多绑定/异 Goal 仍 fail-closed', () => withSandbox('feature-reentry-registry-binding-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'goal-demo-uuid', { feature: 'demo', display_name: 'Demo Goal', status: 'active' })]);
  writeState(dir, 'goal-demo-uuid', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stdout, /Goal goal-demo-uuid 已登记，跳过 bootstrap/);
  assert.doesNotMatch(calls(dir), /bootstrap --project/);
  assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
  assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
}));

test('R14：当前契约缺 Goal 时显式 --goal-id 仍不得遮蔽目标分支契约 Goal，零副作用', () => withSandbox('feature-contract-missing-goal-', (dir) => {
  const baseBranch = sandbox.currentBranch(dir);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **Feature**: demo\n', 'base demo contract without goal');
  git(dir, ['checkout', '-q', '-b', 'feature/demo']);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-target-uuid`\n', 'branch demo contract with goal');
  git(dir, ['checkout', '-q', baseBranch]);
  writeRegistry(dir, [goalRecord(dir, 'goal-explicit-uuid', { display_name: 'Explicit Goal', status: 'active' })]);
  writeState(dir, 'goal-explicit-uuid', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const beforeContract = fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8');
  const res = runFeature(dir, ['demo', '--goal-id', 'goal-explicit-uuid']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*goal-explicit-uuid[\s\S]*goal-target-uuid/);
  assertNoWrites(dir, res, beforeBranch, undefined, false);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), beforeContract);
}));

test('R14：从 registry 恢复 Feature 绑定时仍拒绝 Issue Goal 绕过，零副作用', () => withSandbox('feature-registry-issue-goal-', (dir) => {
  writeRegistry(dir, [goalRecord(dir, 'issue-49-goal', { feature: 'demo', display_name: 'Issue Goal', status: 'active' })]);
  writeState(dir, 'issue-49-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const res = runFeature(dir, ['demo']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*Issue Goal[\s\S]*issue-49-goal/);
  assertNoWrites(dir, res, beforeBranch);
}));

test('R14：当前工作树契约自身身份非法时不得被目标分支有效绑定遮蔽，零副作用', () => withSandbox('feature-current-contract-invalid-', (dir) => {
  const baseBranch = sandbox.currentBranch(dir);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `other-goal`\n', 'base invalid demo contract');
  git(dir, ['checkout', '-q', '-b', 'feature/demo']);
  commit(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n', 'target valid demo contract');
  git(dir, ['checkout', '-q', baseBranch]);
  writeRegistry(dir, [goalRecord(dir, 'demo-goal', { feature: 'demo', display_name: 'Demo Goal', status: 'active' })]);
  writeState(dir, 'demo-goal', 'active');
  const beforeBranch = sandbox.currentBranch(dir);
  const beforeContract = fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8');
  const res = runFeature(dir, ['demo']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*(当前工作树契约|other-goal)/);
  assertNoWrites(dir, res, beforeBranch, undefined, false);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), beforeContract);
  assert.deepStrictEqual(registryIds(dir), ['demo-goal']);
}));
