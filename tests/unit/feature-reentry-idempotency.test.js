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
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8');
}

function loopxStateMarkdown(status) {
  return [
    '---',
    `status: ${status}`,
    'owner_mode: goal',
    'objective: demo goal',
    'updated_at: 2026-12-23T00:00:00Z',
    'adapter_id: demo-goal',
    '---',
    '',
    '# Active Goal State',
    '',
    '## Objective',
    '',
    '> demo goal',
    '',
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
test('feature 重入：已登记条目按 state_file 读回真实 YAML 状态并跳过 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-reentry-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'demo-goal',
        repo: dir,
        state_file: '.loopx/state/demo-goal-ACTIVE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/state/demo-goal-ACTIVE.md', loopxStateMarkdown('active'));

    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记的 Goal 不得重复 bootstrap（副作用不重放）');
    assert.match(res.stdout, /已登记，跳过 bootstrap/);
    assert.match(res.stdout, /读回 Goal 状态: active/, '必须按 registry 条目 state_file 读回真实 YAML frontmatter 状态');
    assert.match(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, '已登记重入不得切换分支');
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, '已登记重入不得写入胶囊');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：真实状态 PARTIAL 时非 0、不打印初始化完成并给出恢复指引', () => {
  const dir = sandbox.makeSandbox('feature-reentry-partial-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('partial'));

    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `PARTIAL 必须非 0: ${res.stdout}${res.stderr}`);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记的 Goal 不得重复 bootstrap');
    assert.match(calls(dir), /sync-global[\s\S]*--goal-id demo-goal/, '读回后仍应执行 sync-global 前向补偿');
    assert.match(res.stdout + res.stderr, /读回 Goal 状态: partial/);
    assert.match(res.stderr, /PARTIAL[\s\S]*未闭环/);
    assert.match(res.stderr, /修复指引[\s\S]*loopx-flow feature demo/);
    assert.doesNotMatch(res.stdout, /初始化完毕/, 'PARTIAL 绝不能打印初始化完成');
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, 'PARTIAL fail-closed 不得切换分支');
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, 'PARTIAL fail-closed 不得写胶囊');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入 P0 反例：仅 global registry 命中同名 Goal 不跳过 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-global-only-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const foreignGoal = [{
      id: 'demo-goal',
      repo: '/nonexistent/other-checkout',
      state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md',
    }];
    sandbox.write(dir, '.home/.loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: foreignGoal }, null, 2));
    sandbox.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: foreignGoal }, null, 2));
    // 项目 registry 保持模板的空 goals：本项目尚未登记。
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal'], { CODEX_HOME: path.join(dir, 'codexhome') });
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'global 命中不是本项目已登记，必须仍执行 bootstrap');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：项目 registry 条目 repo 指向其他 checkout 时不跳过 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-foreign-repo-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: '/nonexistent/other-checkout' }],
    }, null, 2));

    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'repo 不属于本项目时不得当作已登记');
    assert.match(res.stderr, /本项目 registry 未登记/, 'bootstrap 后仍未登记本项目 Goal 必须 fail-closed');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：项目 registry 条目 repo 为 null（非字符串）时不跳过 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-null-repo-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: null }],
    }, null, 2));

    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, '非字符串 repo 不得视为缺省');
    assert.match(res.stderr, /本项目 registry 未登记/, 'bootstrap 后 repo 仍非本项目必须 fail-closed');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：显式 registry 缺失时 fail-closed，不回落本地已登记 registry', () => {
  const dir = sandbox.makeSandbox('feature-explicit-missing-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: dir }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));

    const missing = path.join(dir, 'missing-registry.json');
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal'], { LOOPX_REGISTRY: missing });
    assert.notStrictEqual(res.status, 0, `显式 registry 缺失必须 fail-closed: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /显式指定的 LoopX registry 不存在/);
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/, '显式 registry 缺失不得用本地默认 registry 判定已登记');
    assert.doesNotMatch(calls(dir), /bootstrap --project/, 'fail-closed 发生在 bootstrap 之前，不得静默创建 registry');
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, 'registry 预检失败不得切换/创建特性分支');
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, 'registry 预检失败不得写入胶囊');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：显式 registry 损坏在任何分支/胶囊副作用前 fail-closed', () => {
  const dir = sandbox.makeSandbox('feature-explicit-corrupt-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: dir }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const corrupt = path.join(dir, 'corrupt-registry.json');
    fs.writeFileSync(corrupt, '{not-json');
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal'], { LOOPX_REGISTRY: corrupt });
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /显式指定的 LoopX registry 损坏\/无法解析/);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '损坏 registry 不得被 bootstrap 静默重建');
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, '损坏 registry 不得切换/创建分支');
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, '损坏 registry 不得写入胶囊');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：既有本地 registry 损坏时 fail-closed，不按未登记进入创建', () => {
  const dir = sandbox.makeSandbox('feature-local-corrupt-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', '{broken');
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /LoopX registry 损坏\/无法解析/);
    assert.doesNotMatch(calls(dir), /bootstrap --project/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入：state_file active 但 registry status/activation.state 非 active 时 fail-closed 零副作用', () => {
  const variants = [
    { name: 'status-stopped', extra: { status: 'stopped' } },
    { name: 'activation-stopped', extra: { status: 'active', activation: { schema_version: 'loopx_goal_activation_v1', state: 'stopped' } } },
    { name: 'activation-only-stopped', extra: { activation: { state: 'stopped' } } },
  ];
  for (const variant of variants) {
    const dir = sandbox.makeSandbox(`feature-registry-${variant.name}-`);
    try {
      sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
      sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
        schema_version: '0.1',
        goals: [{
          id: 'demo-goal',
          repo: dir,
          state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md',
          ...variant.extra,
        }],
      }, null, 2));
      sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
      const beforeBranch = sandbox.currentBranch(dir);
      const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
      assert.notStrictEqual(res.status, 0, `${variant.name}: ${res.stdout}${res.stderr}`);
      assert.match(res.stdout + res.stderr, /读回 Goal 状态: stopped/, `${variant.name} 必须采用 registry 的非 active 状态`);
      assert.match(res.stderr, /状态无法确认（stopped）/);
      assert.doesNotMatch(res.stdout, /初始化完毕/, `${variant.name} 不得打印初始化完成`);
      assert.doesNotMatch(calls(dir), /bootstrap --project/);
      assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, `${variant.name} 不得切换分支`);
      assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, `${variant.name} 不得写入胶囊`);
    } finally {
      sandbox.cleanup(dir);
    }
  }
});

test('feature 重入：已登记但 state_file 缺失/无法确认状态时 fail-closed 非 0', () => {
  const dir = sandbox.makeSandbox('feature-unknown-state-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: dir }],
    }, null, 2));

    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `已登记但无状态文件必须非 0: ${res.stdout}${res.stderr}`);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '已登记不得重复 bootstrap');
    assert.match(res.stdout + res.stderr, /UNKNOWN（无状态文件）/);
    assert.match(res.stderr, /FAIL-CLOSED[\s\S]*状态无法确认/);
    assert.doesNotMatch(res.stdout, /初始化完毕/, '状态无法确认不得打印初始化完成');
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, '状态无法确认不得切换分支');
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, '状态无法确认不得写胶囊');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 首次创建 bootstrap 返回成功但未生成 state_file 时 fail-closed 非 0', () => {
  const dir = sandbox.makeSandbox('feature-bootstrap-no-state-');
  try {
    sandbox.mockLoopx(dir, 'exit 0');
    const res = sandbox.run(dir, ['feature', 'fresh']);
    assert.notStrictEqual(res.status, 0, `bootstrap 未生成状态文件必须非 0: ${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap --project[\s\S]*--goal-id goal-/);
    assert.match(res.stderr, /未生成 state_file/);
    assert.doesNotMatch(res.stdout, /初始化完毕/, '状态文件缺失不得打印初始化完成');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 在 fix/fast-fix Issue 分支上新建 Feature 不得绑定分支 Issue Goal', () => {
  for (const [idx, issueBranch] of ['fix/issue-49', 'fast-fix/issue-49-1700000000'].entries()) {
    const dir = sandbox.makeSandbox(`feature-issue-branch-${idx}-`);
    try {
      sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
      sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
        schema_version: '0.1',
        goals: [{ id: 'issue-49-goal', repo: dir, state_file: '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md' }],
      }, null, 2));
      sandbox.write(dir, '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
      execFileSync('git', ['checkout', '-q', '-b', issueBranch], { cwd: dir });
      const res = sandbox.run(dir, ['feature', 'demo']);
      assert.strictEqual(res.status, 0, `${issueBranch}: ${res.stdout}${res.stderr}`);
      const contract = fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8');
      const gm = contract.match(/\*\*LoopX Goal\*\*:\s*`?([A-Za-z0-9._-]+)`?/);
      assert.ok(gm && /^goal-[0-9a-f-]{36}$/.test(gm[1]), `${issueBranch} 必须绑定新 Feature Goal: ${contract.slice(0, 300)}`);
      assert.notStrictEqual(gm[1], 'issue-49-goal');
      assert.match(calls(dir), new RegExp(`bootstrap --project[\\s\\S]*--goal-id ${gm[1]}`));
      assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/, '不得把 Issue Goal 当作新 Feature 的已登记重入');
    } finally {
      sandbox.cleanup(dir);
    }
  }
});

test('feature 首次创建：Goal 未登记时仍执行 bootstrap', () => {
  const dir = sandbox.makeSandbox('feature-first-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const res = sandbox.run(dir, ['feature', 'fresh']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap --project[\s\S]*--goal-id goal-/, '首次创建必须注册 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 重入跳过 bootstrap 且不覆盖既有胶囊内容', () => {
  const dir = sandbox.makeSandbox('feature-capsule-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal' }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    sandbox.write(dir, 'specs/features/demo/04-contract.md', [
      '# Feature Contract & Tasks: demo',
      '- **LoopX Goal**: `demo-goal`',
      'frozen contract sentinel',
      '',
    ].join('\n'));
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '重入必须真正跳过 bootstrap（不是仅靠文件已存在）');
    assert.match(res.stdout, /已登记，跳过 bootstrap/);
    assert.match(
      fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'),
      /frozen contract sentinel/,
      '已冻结的契约不得被重入模板覆盖',
    );
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 首次创建：bootstrap 后状态为 PARTIAL 时先 sync 再非 0，不打印初始化完成', () => {
  const dir = sandbox.makeSandbox('feature-bootstrap-partial-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const res = sandbox.run(dir, ['feature', 'fresh'], { BOOTSTRAP_STATUS: 'partial' });
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id goal-/);
    assert.match(calls(dir), /sync-global[\s\S]*--goal-id goal-/, 'PARTIAL 仍应执行 sync-global 前向补偿');
    assert.match(res.stdout + res.stderr, /PARTIAL[\s\S]*未闭环/);
    assert.doesNotMatch(res.stdout, /初始化完毕/, 'bootstrap 后 PARTIAL 不得打印初始化完成');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 首次创建：bootstrap 后状态无法确认（非 active/partial）时 fail-closed', () => {
  const dir = sandbox.makeSandbox('feature-bootstrap-unknown-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const res = sandbox.run(dir, ['feature', 'fresh'], { BOOTSTRAP_STATUS: 'mystery' });
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /状态无法确认（mystery）/);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id goal-/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 首次创建：bootstrap 成功但本项目 registry 未落项时 fail-closed', () => {
  const dir = sandbox.makeSandbox('feature-bootstrap-no-reg-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const res = sandbox.run(dir, ['feature', 'fresh'], { BOOTSTRAP_SKIP_REGISTRY: '1' });
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /本项目 registry 未登记/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('feature 首次创建：bootstrap 后 registry 条目 repo 指向他处时 fail-closed', () => {
  const dir = sandbox.makeSandbox('feature-bootstrap-foreign-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const res = sandbox.run(dir, ['feature', 'fresh'], { BOOTSTRAP_REPO: '/nonexistent/other-checkout' });
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /本项目 registry 未登记/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
  } finally {
    sandbox.cleanup(dir);
  }
});


test('feature 重入 P0：无 LOOPX_REGISTRY 且本地 registry 缺失时，不把 runtime/global 同名 Goal 当已登记', () => {
  const dir = sandbox.makeSandbox('feature-runtime-global-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
    sandbox.write(dir, '.home/.loopx/registry.global.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'demo-goal', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal'], { LOOPX_REGISTRY: '' });
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(calls(dir), /bootstrap[\s\S]*--goal-id demo-goal/, 'global 命中（即使 repo 匹配）也不得跳过 bootstrap');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R7：feature 禁止绑定 Issue Goal——已登记 Issue Goal 时在任何分支/胶囊/bootstrap 副作用前 GOAL_BINDING_CONFLICT', () => {
  const dir = sandbox.makeSandbox('feature-issue-goal-registered-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'issue-49-goal', repo: dir, state_file: '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md', status: 'active' }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'issue-49-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*Feature demo[\s\S]*Issue Goal issue-49-goal/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R7：feature 绑定 Issue Goal（含前导零/空白）无论 registry 是否已登记均 fail-closed 零副作用', () => {
  for (const goal of ['issue-49-goal', 'issue-049-goal', ' issue-049-goal ']) {
    const dir = sandbox.makeSandbox('feature-issue-goal-unregistered-');
    try {
      sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
      sandbox.write(dir, '.loopx/registry.json', JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
      const beforeBranch = sandbox.currentBranch(dir);
      const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', goal]);
      assert.notStrictEqual(res.status, 0, `${goal}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-49-goal/, goal);
      assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/, `${goal}: 不得执行写入型 LoopX 调用`);
      assert.doesNotMatch(res.stdout, /初始化完毕/);
      assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, `${goal}: 不得切换/创建分支`);
      assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, `${goal}: 不得写胶囊`);
    } finally {
      sandbox.cleanup(dir);
    }
  }
});


test('R8：项目 registry 重复定义同一 Goal 时 GOAL_AMBIGUOUS fail-closed 零副作用', () => {
  const dir = sandbox.makeSandbox('feature-ambiguous-duplicate-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [
        { id: 'demo-goal', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', status: 'active' },
        { id: ' demo-goal ', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', status: 'active' },
      ],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_AMBIGUOUS[\s\S]*重复定义/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R8：同一 Feature 在本项目 registry 绑定多个不同 Goal 时 GOAL_AMBIGUOUS fail-closed 零副作用', () => {
  const dir = sandbox.makeSandbox('feature-ambiguous-binding-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [
        { id: 'demo-goal', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', status: 'active' },
        { id: 'goal-custom-uuid', feature: 'demo', repo: dir, state_file: '.loopx/goals/goal-custom-uuid/ACTIVE_GOAL_STATE.md', status: 'active' },
      ],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    sandbox.write(dir, '.loopx/goals/goal-custom-uuid/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'demo-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_AMBIGUOUS[\s\S]*多个 Goal/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R9：feature 指定归属其他 Feature 的 Goal 时 GOAL_BINDING_CONFLICT fail-closed 零副作用', () => {
  const dir = sandbox.makeSandbox('feature-cross-goal-owner-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'beta-goal', feature: 'beta', display_name: 'Beta Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/beta-goal/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/beta-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'beta-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*beta-goal/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R10：未登记目标 Goal 名称归属其他 Feature 时 feature 重入零副作用拒绝', () => {
  const dir = sandbox.makeSandbox('feature-unregistered-beta-goal-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'beta-goal']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*beta-goal/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R10：项目 registry 已绑定不同 Goal 时 feature 重入拒绝第二 Goal 零副作用', () => {
  const dir = sandbox.makeSandbox('feature-bound-other-goal-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'demo-goal', feature: 'demo', display_name: 'Demo Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'goal-abc']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*demo-goal/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R10：registry 目标 Goal 显式归属其他 Feature（非命名可推导）时 feature 重入拒绝', () => {
  const dir = sandbox.makeSandbox('feature-foreign-owner-uuid-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'goal-beta-uuid', feature: 'beta', display_name: 'Beta Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/goal-beta-uuid/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/goal-beta-uuid/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'goal-beta-uuid']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*beta/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R14：从主干重入已有 feature 分支时先只读读取目标分支契约并复用原 Goal，不切换分支/不 bootstrap 新 Goal', () => {
  const dir = sandbox.makeSandbox('feature-reentry-branch-contract-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const baseBranch = sandbox.currentBranch(dir);
    execFileSync('git', ['checkout', '-q', '-b', 'feature/demo'], { cwd: dir });
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-reuse-uuid`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'demo contract'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', baseBranch], { cwd: dir });
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'goal-reuse-uuid', display_name: 'Demo Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/goal-reuse-uuid/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/goal-reuse-uuid/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /Goal goal-reuse-uuid 已登记，跳过 bootstrap/);
    assert.doesNotMatch(calls(dir), /bootstrap --project/, '重入不得 bootstrap 第二个 Goal');
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch, '已登记重入不得切换分支');
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false, '已登记重入不得在当前分支写胶囊');
    const reg = JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8'));
    assert.deepStrictEqual(reg.goals.map((g) => g.id), ['goal-reuse-uuid'], 'registry 不得新增第二个 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R14：当前工作树契约与目标分支契约明确 Goal 不同时 GOAL_BINDING_CONFLICT 零副作用', () => {
  const dir = sandbox.makeSandbox('feature-contract-goal-conflict-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const baseBranch = sandbox.currentBranch(dir);
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-base-uuid`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'base demo contract'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', '-b', 'feature/demo'], { cwd: dir });
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-branch-uuid`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'branch demo contract'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', baseBranch], { cwd: dir });
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'goal-base-uuid', display_name: 'Base Demo Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/goal-base-uuid/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/goal-base-uuid/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*goal-base-uuid[\s\S]*goal-branch-uuid/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.match(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), /goal-base-uuid/);
    const reg = JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8'));
    assert.deepStrictEqual(reg.goals.map((g) => g.id), ['goal-base-uuid']);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R14：无目标契约时只在项目 registry 唯一 Feature 绑定时复用原 Goal，多绑定/异 Goal 仍 fail-closed', () => {
  const dir = sandbox.makeSandbox('feature-reentry-registry-binding-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'goal-demo-uuid', feature: 'demo', display_name: 'Demo Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/goal-demo-uuid/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/goal-demo-uuid/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /Goal goal-demo-uuid 已登记，跳过 bootstrap/);
    assert.doesNotMatch(calls(dir), /bootstrap --project/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R14：当前契约缺 Goal 时显式 --goal-id 仍不得遮蔽目标分支契约 Goal，零副作用', () => {
  const dir = sandbox.makeSandbox('feature-contract-missing-goal-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const baseBranch = sandbox.currentBranch(dir);
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **Feature**: demo\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'base demo contract without goal'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', '-b', 'feature/demo'], { cwd: dir });
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `goal-target-uuid`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'branch demo contract with goal'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', baseBranch], { cwd: dir });
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'goal-explicit-uuid', display_name: 'Explicit Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/goal-explicit-uuid/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/goal-explicit-uuid/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const beforeContract = fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8');
    const res = sandbox.run(dir, ['feature', 'demo', '--goal-id', 'goal-explicit-uuid']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*goal-explicit-uuid[\s\S]*goal-target-uuid/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), beforeContract);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R14：从 registry 恢复 Feature 绑定时仍拒绝 Issue Goal 绕过，零副作用', () => {
  const dir = sandbox.makeSandbox('feature-registry-issue-goal-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'issue-49-goal', feature: 'demo', display_name: 'Issue Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*Issue Goal[\s\S]*issue-49-goal/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.existsSync(path.join(dir, 'specs/features/demo')), false);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('R14：当前工作树契约自身身份非法时不得被目标分支有效绑定遮蔽，零副作用', () => {
  const dir = sandbox.makeSandbox('feature-current-contract-invalid-');
  try {
    sandbox.mockLoopx(dir, BOOTSTRAP_MOCK);
    const baseBranch = sandbox.currentBranch(dir);
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `other-goal`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'base invalid demo contract'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', '-b', 'feature/demo'], { cwd: dir });
    sandbox.write(dir, 'specs/features/demo/04-contract.md', '# Feature Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'target valid demo contract'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', baseBranch], { cwd: dir });
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'demo-goal', feature: 'demo', display_name: 'Demo Goal', status: 'active', repo: dir,
        state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    sandbox.write(dir, '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md', loopxStateMarkdown('active'));
    const beforeBranch = sandbox.currentBranch(dir);
    const beforeContract = fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8');
    const res = sandbox.run(dir, ['feature', 'demo']);
    assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*(当前工作树契约|other-goal)/);
    assert.doesNotMatch(calls(dir), /bootstrap --project|configure-goal|sync-global/);
    assert.doesNotMatch(res.stdout, /初始化完毕/);
    assert.strictEqual(sandbox.currentBranch(dir), beforeBranch);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), 'utf8'), beforeContract);
    const reg = JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8'));
    assert.deepStrictEqual(reg.goals.map((g) => g.id), ['demo-goal']);
  } finally {
    sandbox.cleanup(dir);
  }
});
