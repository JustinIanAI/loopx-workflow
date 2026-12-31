'use strict';

/**
 * ADR-0030 M1 实现验收测试（T01–T05）
 *
 * 覆盖：
 *   - T01: 创建 Feature 仅在 canonical registry 创建一个 Goal，linked worktree 共享同一 goal_id
 *   - T02: 同一 Feature 重入幂等复用原 Goal，不重复创建
 *   - T03: 多切片分支（feature/<name>/<slice>）复用同一 Goal，不按分支/Story 数量建多个 Goal
 *   - T04: 0 Story + Technical Requirement + Feature-level AC + 非空 Allowed Write Scope → Gate1 通过且 configure-goal 透传 --write-scope --replace-write-scope
 *   - T05: 缺失结构化 Requirement 或 Allowed Write Scope 显式为空 → Gate1 Fail-Closed 拒绝
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const contractSpec = require('../../lib/contract-spec.js');
const { createFakeBin, runFlow } = require('./helpers/fake-adapters');
const h = require('./helpers/m0-sandbox');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const repoRoot = path.resolve(__dirname, '../..');

function resolveRealLoopx() {
  const candidates = [
    process.env.LOOPX_BIN,
    '/Users/freecisco_yan/miniconda3/bin/loopx',
    '/opt/homebrew/bin/loopx',
    '/usr/local/bin/loopx',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c) && spawnSync(c, ['--version'], { encoding: 'utf8' }).status === 0) return c;
  }
  const r = spawnSync('sh', ['-c', 'command -v loopx'], { encoding: 'utf8' });
  if (r.status === 0) {
    const found = r.stdout.trim();
    if (found && spawnSync(found, ['--version'], { encoding: 'utf8' }).status === 0) return found;
  }
  return '';
}

function initGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', dir]).status, 0);
  assert.equal(spawnSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']).status, 0);
  assert.equal(spawnSync('git', ['-C', dir, 'config', 'user.name', 'Test User']).status, 0);
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  assert.equal(spawnSync('git', ['-C', dir, 'add', 'README.md']).status, 0);
  assert.equal(spawnSync('git', ['-C', dir, 'commit', '-q', '-m', 'init']).status, 0);
}

test('T04 & T05（纯函数）：0 Story + Technical Requirement + 非空 Allowed Write Scope 通过；缺 Requirement 或空 Scope 拒绝', () => {
  const validZeroStory = `# Feature Contract: tech-refactor
- **Contract-Status**: DRAFT
- **LoopX Goal**: tech-refactor-goal

## 1. Technical Requirements
- **TR-1**: 抽离身份解析纯函数模块（关联 REQ-FEATURE-GOAL-BINDING-1）

## 2. Feature-level AC
| AC | Requirement | 可核验断言 |
|---|---|---|
| AC-1 | TR-1 | feature/<name>/<slice> 解析出 <name> |

## 3. Scope
- **In scope**: lib/feature-identity.js
- **Out of scope**: UI
- **Allowed Write Scope**: \`lib/feature-identity.js\`, \`bin/loopx-flow\`

## 4. Verification Plan
- unit tests

## 5. Dependency Order
无
`;
  const okRes = contractSpec.verifyContractSpec({
    contractText: validZeroStory,
    storiesText: '# Stories\n无 Story，直接使用 Technical Requirement。\n',
    hasStoriesFile: true,
  });
  assert.equal(okRes.ok, true, JSON.stringify(okRes.errors));
  assert.equal(okRes.zero_story, true);
  assert.equal(okRes.goal_id, 'tech-refactor-goal');
  assert.deepEqual(okRes.allowed_write_scopes, ['lib/feature-identity.js', 'bin/loopx-flow']);

  // T05a: 缺少任何结构化 Requirement
  const noReq = validZeroStory
    .replace('## 1. Technical Requirements', '## 1. 背景说明')
    .replaceAll('TR-1', '条目一')
    .replace('REQ-FEATURE-GOAL-BINDING-1', '见上文');
  const failNoReq = contractSpec.verifyContractSpec({ contractText: noReq, hasStoriesFile: false });
  assert.equal(failNoReq.ok, false);
  assert.ok(failNoReq.errors.some((e) => /Requirement/.test(e)));

  // T05b: Allowed Write Scope 显式声明但为空 / 占位符
  const emptyScope = validZeroStory.replace(
    '`lib/feature-identity.js`, `bin/loopx-flow`',
    '<glob>'
  );
  const failEmptyScope = contractSpec.verifyContractSpec({ contractText: emptyScope, hasStoriesFile: false });
  assert.equal(failEmptyScope.ok, false);
  assert.ok(failEmptyScope.errors.some((e) => /Allowed Write Scope/.test(e)));
});

test('T01–T03（Real Isolated CLI Canary）：创建 Feature、重入幂等、多切片分支与 linked worktree 共享唯一 Goal 且主仓 0 残留', (t) => {
  const realLoopx = resolveRealLoopx();
  if (!realLoopx) {
    t.skip('real loopx CLI not found on host');
    return;
  }

  const mainRegPath = path.join(repoRoot, '.loopx', 'registry.json');
  const mainRegBefore = fs.existsSync(mainRegPath) ? fs.readFileSync(mainRegPath, 'utf8') : null;

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-adr0030-m1-'));
  const repo = path.join(sandbox, 'repo');
  const wt = path.join(sandbox, 'wt-slice-a');
  const runtimeRoot = path.join(sandbox, 'runtime');
  const tmpDir = path.join(sandbox, 'tmp');
  const binDir = path.join(sandbox, 'bin');

  try {
    initGitRepo(repo);
    fs.mkdirSync(runtimeRoot, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    // 包装真实 loopx，强制将 --runtime-root 锚定到隔离沙箱，确保宿主机 ~/.loopx 0 残留
    createFakeBin(binDir, 'loopx', `exec "${realLoopx}" --runtime-root "${runtimeRoot}" "$@"`);

    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      LOOPX_REGISTRY: '',
      LOOPX_TMP_DIR: tmpDir,
      LOOPX_RUNTIME_ROOT: runtimeRoot,
    };

    // T01: 首次创建 Feature demo
    const r1 = runFlow(flow, ['feature', 'demo'], { cwd: repo, env });
    assert.equal(r1.status, 0, `T01 failed:\n${r1.stdout}\n${r1.stderr}`);

    const regFile = path.join(repo, '.loopx', 'registry.json');
    assert.equal(fs.existsSync(regFile), true, 'canonical registry should be created in main checkout');
    const reg1 = JSON.parse(fs.readFileSync(regFile, 'utf8'));
    const contractText = fs.readFileSync(path.join(repo, 'specs/features/demo/04-contract.md'), 'utf8');
    const demoGoalMatch = contractText.match(/\*\*LoopX Goal\*\*:\s*`?([A-Za-z0-9._-]+)`?/);
    assert.ok(demoGoalMatch, 'T01: contract must persist LoopX Goal');
    const demoGoal = demoGoalMatch[1];
    assert.match(demoGoal, /^goal-[0-9a-f-]{36}$/, 'T01: new feature must bind native goal-<uuid>');
    const demoGoals1 = (reg1.goals || []).filter((g) => (g.id || g.goal_id) === demoGoal);
    assert.equal(demoGoals1.length, 1, 'T01: exactly 1 bound demo goal');

    // 验证模板包含 Allowed Write Scope 与 0..N Story 说明
    assert.match(contractText, /Allowed Write Scope/);
    const storiesText = fs.readFileSync(path.join(repo, 'specs/features/demo/03-stories.md'), 'utf8');
    assert.match(storiesText, /0\.\.N/);

    // T02: 同一 Feature 再次初始化幂等复用原 Goal
    const r2 = runFlow(flow, ['feature', 'demo'], { cwd: repo, env });
    assert.equal(r2.status, 0, `T02 failed:\n${r2.stdout}\n${r2.stderr}`);
    const reg2 = JSON.parse(fs.readFileSync(regFile, 'utf8'));
    assert.equal((reg2.goals || []).length, 1, 'T02: idempotent reuse, still 1 goal');
    const contractAfterReopen = fs.readFileSync(path.join(repo, 'specs/features/demo/04-contract.md'), 'utf8');
    assert.match(contractAfterReopen, new RegExp(`\\*\\*LoopX Goal\\*\\*:\\s*\`?${demoGoal}\`?`), 'T02: reuse same Goal binding');

    // T03: 多 PR 切片分支（feature/multi/spec 与 linked worktree 的 feature/multi/slice-a）共享主 checkout 同一 multi-goal，不新建影子 registry
    assert.equal(spawnSync('git', ['-C', repo, 'add', 'specs/features/demo']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'commit', '-q', '-m', 'docs(demo): init capsule']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'checkout', '-q', 'main']).status, 0);

    const r3Spec = runFlow(flow, ['feature', 'multi', '--slice', 'spec'], { cwd: repo, env });
    assert.equal(r3Spec.status, 0, `T03 spec failed:\n${r3Spec.stdout}\n${r3Spec.stderr}`);
    assert.equal(spawnSync('git', ['-C', repo, 'add', 'specs/features/multi']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'commit', '-q', '-m', 'docs(multi): init spec']).status, 0);

    assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feature/multi/slice-a', wt, 'HEAD']).status, 0);
    const r3Slice = runFlow(flow, ['feature', 'multi', '--slice', 'slice-a'], { cwd: wt, env });
    assert.equal(r3Slice.status, 0, `T03 slice failed:\n${r3Slice.stdout}\n${r3Slice.stderr}`);
    assert.equal(fs.existsSync(path.join(wt, '.loopx', 'registry.json')), false, 'T03: no shadow registry in linked worktree');
    const reg3 = JSON.parse(fs.readFileSync(regFile, 'utf8'));
    const multiContract = fs.readFileSync(path.join(wt, 'specs/features/multi/04-contract.md'), 'utf8');
    const multiGoalMatch = multiContract.match(/\*\*LoopX Goal\*\*:\s*`?([A-Za-z0-9._-]+)`?/);
    assert.ok(multiGoalMatch, 'T03: multi contract must bind LoopX Goal');
    const multiGoal = multiGoalMatch[1];
    assert.match(multiGoal, /^goal-[0-9a-f-]{36}$/, 'T03: native goal-<uuid>');
    assert.notEqual(multiGoal, demoGoal, 'T03: different features bind different Goals');
    const multiGoals = (reg3.goals || []).filter((g) => (g.id || g.goal_id) === multiGoal);
    assert.equal(multiGoals.length, 1, 'T03: exactly 1 multi goal shared across spec & slice-a worktrees');
    assert.equal((reg3.goals || []).length, 2, 'T03: total 2 goals (demo + multi), no per-slice goal');

    // 校验主仓 .loopx/registry.json 0 残留
    const mainRegAfter = fs.existsSync(mainRegPath) ? fs.readFileSync(mainRegPath, 'utf8') : null;
    assert.equal(mainRegAfter, mainRegBefore, 'main repo registry must have zero residue');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('T04（Fake CLI 契约验证）：cmd_approve 在声明 Allowed Write Scope 时向 configure-goal 透传 --write-scope 与 --replace-write-scope', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-adr0030-m1-approve-'));
  const repo = path.join(sandbox, 'repo');
  const bare = path.join(sandbox, 'origin.git');
  const binDir = path.join(sandbox, 'bin');
  const registry = path.join(sandbox, 'registry.json');
  const configureLog = path.join(sandbox, 'configure-goal.args');

  try {
    initGitRepo(repo);
    fs.writeFileSync(
      path.join(repo, 'loopx-workflow.config.json'),
      JSON.stringify({
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'single_owner',
        single_owner_risk_acceptance: {
          accepted_by: 'tester',
          accepted_at: '2026-12-04T00:00:00Z',
        },
      }, null, 2)
    );
    assert.equal(spawnSync('git', ['-C', repo, 'add', 'loopx-workflow.config.json']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'commit', '-qm', 'chore: base config']).status, 0);
    assert.equal(spawnSync('git', ['init', '--bare', '-q', bare]).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', bare]).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'push', '-q', '-u', 'origin', 'main']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'checkout', '-q', '-b', 'feature/zero-story']).status, 0);

    fs.mkdirSync(binDir, { recursive: true });
    const specDir = path.join(repo, 'specs/features/zero-story');
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(
      path.join(specDir, '01-decisions.md'),
      '# Decisions\n- **Status**: PROPOSED\n\n采用 0 Story 技术重构方案（ADR-0030）。\n'
    );
    // 故意不创建 03-stories.md（验证 0 Story 胶囊通过 Gate1）
    fs.writeFileSync(
      path.join(specDir, '04-contract.md'),
      `# Feature Contract: zero-story
- **Contract-Status**: DRAFT
- **LoopX Goal**: zero-story-goal

## 1. Technical Requirements
- **TR-1**: 身份解析重构（REQ-FEATURE-GOAL-BINDING-1）

## 2. Feature-level AC
| AC | Requirement | 可核验断言 |
|---|---|---|
| AC-1 | TR-1 | feature/<name>/<slice> 解析一致 |

## 3. Scope
- **In scope**: lib/feature-identity.js
- **Out of scope**: none
- **Allowed Write Scope**: \`lib/feature-identity.js\`, \`bin/loopx-flow\`

## 4. Verification Plan
- unit tests

## 5. Dependency Order
无
`
    );
    assert.equal(spawnSync('git', ['-C', repo, 'add', '.']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'commit', '-q', '-m', 'docs: add zero-story spec']).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'push', '-q', '-u', 'origin', 'feature/zero-story']).status, 0);
    const headSha = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

    fs.writeFileSync(registry, JSON.stringify({ schema_version: '0.1', goals: [h.fixtureGoalRecord(repo, 'zero-story-goal', '0'.repeat(64))] }));

    // 先跑 --prepare 取最终 contract_sha
    createFakeBin(binDir, 'loopx', `args=("$@")
cmd=""; i=0
while (( i < \${#args[@]} )); do
  case "\${args[i]}" in
    --registry|--format|--runtime-root) i=\$((i+2)) ;;
    *) cmd="\${args[i]}"; break ;;
  esac
done
if [[ "$cmd" == "--version" ]]; then printf 'loopx 2.3.0\\n'; exit 0; fi
if [[ "$cmd" == "configure-goal" ]]; then
  printf '%s\\n' "\${args[@]}" > "${configureLog}"
  printf '{"ok":true}\\n'
  exit 0
fi
if [[ "$cmd" == "register-agent" || "$cmd" == "sync-global" ]]; then
  printf '{"ok":true}\\n'
  exit 0
fi
if [[ "$cmd" == "todo" ]]; then
  if printf '%s' "$*" | grep -q 'list'; then
    printf '{"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"},"todos":[]}\\n'
  elif printf '%s' "$*" | grep -q 'complete'; then
    printf '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0","ok":true,"todo_id":"todo_123"}\\n'
  else
    printf '{"schema_version":"loopx_coordination_todo_create_result_v0","ok":true,"todo_id":"todo_123"}\\n'
  fi
  exit 0
fi
exit 0`);

    const envBase = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      LOOPX_TMP_DIR: path.join(sandbox, 'tmp'),
    };

    const prep = runFlow(flow, ['--registry', registry, 'approve', 'contract', 'zero-story', '--prepare'], {
      cwd: repo,
      env: envBase,
    });
    assert.equal(prep.status, 0, `prepare failed:\n${prep.stdout}\n${prep.stderr}`);
    const shaMatch = prep.stdout.match(/contract_sha\s*:\s*([0-9a-f]{64})/);
    assert.ok(shaMatch, `expected contract_sha in prepare output:\n${prep.stdout}`);
    const contractSha = shaMatch[1];

    // 构造 Fake gh 返回 OPEN PR 与合法 single_owner gate=1 评论
    const gate1Comment = `<!-- loopx-flow:gate1-authorization:zero-story@${contractSha} -->\ngate=1;mode=single_owner;contract_sha=${contractSha};spec_commit=${headSha};approver=tester`;
    const commentsFile = path.join(sandbox, 'comments.json');
    fs.writeFileSync(commentsFile, JSON.stringify([{ user: { login: 'tester' }, body: gate1Comment }]));
    createFakeBin(binDir, 'gh', `if [[ "$1" == "repo" && "$2" == "view" ]]; then printf 'owner/repo\\n'; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then
  if printf '%s' "$*" | grep -q 'headRefOid'; then
    printf '[{"number":1,"state":"OPEN","headRefOid":"%s"}]\\n' "${headSha}"
  else
    printf '1\\n'
  fi
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  printf '{"number":1,"state":"OPEN","headRefOid":"%s","url":"https://example.invalid/1"}\\n' "${headSha}"
  exit 0
fi
if [[ "$1" == "api" && "$2" == "user" ]]; then printf 'tester\\n'; exit 0; fi
if [[ "$1" == "api" ]]; then
  cat "${commentsFile}"
  exit 0
fi
exit 0`);

    const approve = runFlow(flow, ['--registry', registry, 'approve', 'contract', 'zero-story'], {
      cwd: repo,
      env: envBase,
    });
    assert.equal(approve.status, 0, `approve failed:\n${approve.stdout}\n${approve.stderr}`);

    const logged = fs.readFileSync(configureLog, 'utf8').split('\n').filter(Boolean);
    assert.ok(logged.includes('--write-scope'), `configure-goal should pass --write-scope: ${logged.join(' ')}`);
    assert.ok(logged.includes('lib/feature-identity.js'), `missing lib/feature-identity.js: ${logged.join(' ')}`);
    assert.ok(logged.includes('bin/loopx-flow'), `missing bin/loopx-flow: ${logged.join(' ')}`);
    assert.ok(logged.includes('--replace-write-scope'), `configure-goal should pass --replace-write-scope: ${logged.join(' ')}`);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
