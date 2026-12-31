'use strict';
/**
 * 方案 A 回归：linked worktree 的 Goal 创建必须绑定主 checkout 的
 * 项目 registry，不能在 worktree 内生成第二份 registry。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const HELP_PRELUDE = require('./helpers/capability-stub').HELP_PRELUDE;
const h = require('./helpers/m0-sandbox');
const { createFakeBin, runFlow } = require('./helpers/fake-adapters');
const LOOPX_AVAILABLE = spawnSync('loopx', ['--version'], { encoding: 'utf8' }).status === 0;

function makeRepo(root) {
  fs.mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'wt@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'WT'], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), '# main\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
}

test('feature 在 linked worktree 中绑定主 checkout 项目 registry，且不生成 worktree registry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-wt-reg-'));
  const mainRepo = path.join(root, 'main');
  const wtRepo = path.join(root, 'linked-wt');
  const mockBin = path.join(root, 'mock-bin');
  const calls = path.join(root, 'calls.log');
  try {
    makeRepo(mainRepo);
    fs.mkdirSync(path.join(mainRepo, '.loopx'), { recursive: true });
    const mainReg = path.join(mainRepo, '.loopx', 'registry.json');
    fs.writeFileSync(mainReg, JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature/wt-reg', wtRepo], { cwd: mainRepo });

    createFakeBin(mockBin, 'loopx', `set -u
${HELP_PRELUDE}
printf '%s\\n' "$*" >> ${JSON.stringify(calls)}
args="$*"
if [[ "$args" == *"bootstrap"* ]]; then
  project=""; state=""; prev=""
  for a in "$@"; do
    if [[ "$prev" == "--project" ]]; then project="$a"; fi
    if [[ "$prev" == "--state-file" ]]; then state="$a"; fi
    prev="$a"
  done
  if [[ -n "$state" ]]; then
    target="$state"
    if [[ "$target" != /* && -n "$project" ]]; then target="$project/$target"; fi
    mkdir -p "$(dirname "$target")"
    printf -- "---\nstatus: active\n---\n# Active Goal State\n" > "$target"
  fi
  ${require('./helpers/mock-loopx-bootstrap').BOOTSTRAP_WRITER}
fi
exit 0
`);

    const env = {
      ...process.env,
      PATH: `${mockBin}:${process.env.PATH || ''}`,
      LOOPX_REGISTRY: '',
      HOME: path.join(root, 'home'),
    };
    const result = runFlow(LOOPX_FLOW, ['feature', 'wt-reg'], { cwd: wtRepo, env, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, result.stdout + result.stderr);

    const log = fs.readFileSync(calls, 'utf8');
    assert.ok(log.includes(`--registry ${fs.realpathSync(mainReg)}`), 'bootstrap 必须使用主 checkout 的项目 registry');
    assert.ok(log.includes(`--project ${fs.realpathSync(mainRepo)}`), 'bootstrap 必须绑定主 checkout，而不是 worktree');
    assert.strictEqual(fs.existsSync(path.join(wtRepo, '.loopx', 'registry.json')), false,
      'worktree 不得生成第二份 registry');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor 报告 linked worktree 的本地 registry 影子', () => {
  const mainRepo = h.makeSandbox('wt-shadow-');
  const wtRepo = `${mainRepo}-linked-wt`;
  try {
    const mainReg = path.join(mainRepo, '.loopx', 'registry.json');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt-shadow-branch', wtRepo], { cwd: mainRepo });
    fs.mkdirSync(path.join(wtRepo, '.loopx'), { recursive: true });
    fs.writeFileSync(path.join(wtRepo, '.loopx', 'registry.json'), JSON.stringify({
      schema_version: '0.1',
      goals: []
    }, null, 2));
    h.mockLoopx(mainRepo, [
      'if [[ "$*" == *"doctor --format json"* ]]; then',
      '  printf \'%s\' \'{"checks":[{"id":"installed_required_skills","ok":true,"applicable":false},{"id":"installed_required_skill_routes","ok":true,"applicable":false}]}\'',
      '  exit 0',
      'fi',
      'if [[ "$*" == *"--format json status"* ]]; then',
      `  printf '%s' '{"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"},"registry":"${mainReg}","runtime_root":"${mainRepo}/.loopx-runtime"}'`,
      '  exit 0',
      'fi',
      'exit 0',
    ].join('\n'));

    const env = {
      ...process.env,
      PATH: `${path.join(mainRepo, '.mockbin')}:${process.env.PATH || ''}`,
      HOME: path.join(mainRepo, '.home'),
      LOOPX_REGISTRY: '',
    };
    const result = spawnSync(path.join(mainRepo, 'bin/loopx-flow'), ['doctor'], {
      cwd: wtRepo,
      env,
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.strictEqual(result.status, 0, '影子 registry 只应告警，不应阻断阶段 0');
    assert.match(result.stdout + result.stderr, /检测到 worktree 本地 registry 影子/);
  } finally {
    try { execFileSync('git', ['worktree', 'remove', '--force', wtRepo], { cwd: mainRepo, stdio: 'ignore' }); } catch (_) {}
    h.cleanup(mainRepo);
  }
});

test('真实 loopx bootstrap 在主 checkout 创建 registry，worktree 不生成 registry', {
  skip: LOOPX_AVAILABLE ? false : 'real loopx CLI not available',
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-wt-real-'));
  const mainRepo = path.join(root, 'main');
  const wtRepo = path.join(root, 'linked-wt');
  try {
    makeRepo(mainRepo);
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature/real-wt', wtRepo], { cwd: mainRepo });
    const env = {
      ...process.env,
      HOME: path.join(root, 'home'),
      LOOPX_REGISTRY: '',
    };
    const result = spawnSync(LOOPX_FLOW, ['feature', 'real-wt'], {
      cwd: wtRepo,
      env,
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.strictEqual(result.status, 0, result.stdout + result.stderr);
    assert.strictEqual(fs.existsSync(path.join(mainRepo, '.loopx', 'registry.json')), true,
      '真实 bootstrap 必须在主 checkout 创建项目 registry');
    assert.strictEqual(fs.existsSync(path.join(wtRepo, '.loopx', 'registry.json')), false,
      '真实 bootstrap 不得在 worktree 创建第二份 registry');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('linked worktree 主 registry 缺失时，只读 status 仍保留运行时回落', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-wt-status-'));
  const mainRepo = path.join(root, 'main');
  const wtRepo = path.join(root, 'linked-wt');
  const mockBin = path.join(root, 'mock-bin');
  try {
    makeRepo(mainRepo);
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt-status', wtRepo], { cwd: mainRepo });
    createFakeBin(mockBin, 'loopx', `set -u
if [[ "$*" == *"--registry"* ]]; then
  echo "must not pass a missing canonical registry to status" >&2
  exit 1
fi
if [[ "$1" == "status" ]]; then echo "STATUS_OK"; exit 0; fi
exit 0
`);
    const env = {
      ...process.env,
      PATH: `${mockBin}:${process.env.PATH || ''}`,
      HOME: path.join(root, 'home'),
      LOOPX_REGISTRY: '',
    };
    const result = runFlow(LOOPX_FLOW, ['status'], { cwd: wtRepo, env, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /STATUS_OK/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('显式 registry 路径不存在时 feature 拒绝 bootstrap 创建孤儿 registry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-wt-explicit-'));
  const mainRepo = path.join(root, 'main');
  try {
    makeRepo(mainRepo);
    const mockBin = path.join(root, 'mock-bin');
    createFakeBin(mockBin, 'loopx', `set -u
${HELP_PRELUDE}
exit 0
`);
    const missing = path.join(root, 'missing', 'registry.json');
    const result = runFlow(LOOPX_FLOW, ['--registry', missing, 'feature', 'explicit-missing'], {
      cwd: mainRepo,
      env: {
        ...process.env,
        HOME: path.join(root, 'home'),
        LOOPX_REGISTRY: '',
        PATH: `${mockBin}:${process.env.PATH || ''}`,
      },
      encoding: 'utf8',
    });
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, /显式指定的 LoopX registry 不存在/);
    assert.strictEqual(fs.existsSync(missing), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R14：linked worktree 的 Resolver 归属校验使用 canonical 主 checkout projectRoot，可读回主 registry 已登记 Goal', () => {
  const { FlowContext } = require('../../lib/workflows/runtime');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-wt-resolver-'));
  const mainRepo = path.join(root, 'main');
  const wtRepo = path.join(root, 'linked-wt');
  try {
    makeRepo(mainRepo);
    execFileSync('git', ['checkout', '-q', '-b', 'feature/demo'], { cwd: mainRepo });
    fs.mkdirSync(path.join(mainRepo, 'specs/features/demo'), { recursive: true });
    fs.writeFileSync(path.join(mainRepo, 'specs/features/demo/04-contract.md'),
      '# Feature Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n');
    execFileSync('git', ['add', 'specs/features/demo/04-contract.md'], { cwd: mainRepo });
    execFileSync('git', ['commit', '-qm', 'demo contract'], { cwd: mainRepo });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: mainRepo });
    fs.mkdirSync(path.join(mainRepo, '.loopx'), { recursive: true });
    const mainReg = path.join(mainRepo, '.loopx/registry.json');
    fs.writeFileSync(mainReg, JSON.stringify({
      schema_version: '0.1',
      goals: [{
        id: 'demo-goal', display_name: 'Demo Goal', status: 'active', repo: mainRepo,
        state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md',
      }],
    }, null, 2));
    execFileSync('git', ['worktree', 'add', '-q', wtRepo, 'feature/demo'], { cwd: mainRepo });
    const ctx = new FlowContext({
      cwd: wtRepo,
      env: { ...process.env, HOME: path.join(root, 'home'), LOOPX_REGISTRY: '' },
    });
    const resolved = ctx.resolveGoalId();
    assert.strictEqual(resolved.ok, true, `${resolved.code}: ${resolved.message}`);
    assert.strictEqual(resolved.goalId, 'demo-goal');
    assert.strictEqual(resolved.goal && resolved.goal.id, 'demo-goal');
    const { resolveFeatureIdentity } = require('../../lib/feature-identity');
    const { resolveCanonicalProjectRoot } = require('../../lib/paths');
    const canonicalRoot = resolveCanonicalProjectRoot(wtRepo);
    const resolvedDirect = resolveFeatureIdentity({
      cliFeature: 'demo',
      cliGoalId: 'demo-goal',
      registryPath: mainReg,
      projectRoot: canonicalRoot,
    });
    assert.strictEqual(resolvedDirect.ok, true, `${resolvedDirect.code}: ${resolvedDirect.message}`);
    assert.strictEqual(resolvedDirect.goal_id, 'demo-goal', '自动探测 Git 根也必须 canonical 化为主 checkout');
  } finally {
    try { execFileSync('git', ['worktree', 'remove', '--force', wtRepo], { cwd: mainRepo, stdio: 'ignore' }); } catch (_) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
