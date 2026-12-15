'use strict';
/**
 * GitHub Issue #156 回归守卫：
 *
 * 1. base(main) 的 pre-commit 钩子拒绝直提归档提交时，`loopx-flow merge` 必须进入
 *    既有 archive-PR fallback（在 chore/archive-<feature> 上提交并建 PR），
 *    不得误报 `push failed (archive commit failed)`，且退出码为 0；
 * 2. 归档快照不写易变时间戳，重复执行 merge 不产生新 diff，重跑幂等；
 * 3. 归档分支提交真实失败时仍 fail-closed 非 0，不制造成功假象。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execSync } = require('node:child_process');
const { createFakeBin, runFlow } = require('../helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const HELP_PRELUDE = require('../helpers/capability-stub').HELP_PRELUDE;
const HEAD_SHA = 'a'.repeat(40);

function run(cmd, cwd) {
  return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function goalRecord(repo, goalId) {
  return {
    id: goalId,
    display_name: `Fixture Goal ${goalId}`,
    status: 'active',
    role: 'primary',
    repo,
    state_file: `.loopx/goals/${goalId}/ACTIVE_GOAL_STATE.md`,
    authority_sources: [],
    coordination: {
      write_scope: [],
      storage_target: { schema_version: 'loopx_new_goal_storage_target_v1', provider: 'sqlite', handoff_mode: 'hard_lease' },
      registered_agents: ['test-agent'],
      agent_model: 'peer_v1',
    },
  };
}

/**
 * 构造「远端 bare 仓库 + 已包含胶囊的 main + 工作 clone」的最小真实 Git 环境。
 * hookMode: 'main' 只拒绝 main 上的提交；'always' 拒绝一切提交；'none' 不装钩子。
 */
function buildRepo(feature, hookMode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-issue156-'));
  const remote = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  const work = path.join(root, 'work');
  const mockBin = path.join(root, 'mockbin');
  const prLog = path.join(root, 'pr-create.log');
  const prState = path.join(root, 'pr-state.txt');

  execSync(`git init --bare -q -b main "${remote}"`);
  execSync(`git clone -q "${remote}" "${seed}"`);
  run('git config user.email t@example.com && git config user.name test', seed);
  fs.mkdirSync(path.join(seed, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(seed, 'lib'), { recursive: true });
  fs.copyFileSync(LOOPX_FLOW, path.join(seed, 'bin/loopx-flow'));
  fs.chmodSync(path.join(seed, 'bin/loopx-flow'), 0o755);
  fs.cpSync(path.join(PROJECT_ROOT, 'lib'), path.join(seed, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(seed, '.gitignore'), '.loopx/\n');
  fs.writeFileSync(path.join(seed, 'README.md'), '# seed\n');
  run('git add -A && git commit -qm init && git push -q -u origin main', seed);

  execSync(`git clone -q "${remote}" "${work}"`);
  run('git config user.email t@example.com && git config user.name test', work);
  run(`git checkout -qb "feature/${feature}"`, work);
  const goalId = `${feature}-goal`;
  fs.mkdirSync(path.join(work, '.loopx'), { recursive: true });
  fs.writeFileSync(path.join(work, '.loopx/registry.json'), JSON.stringify({ schema_version: '0.1', goals: [goalRecord(work, goalId)] }, null, 2));
  fs.mkdirSync(path.join(work, 'specs/features', feature), { recursive: true });
  fs.writeFileSync(path.join(work, 'specs/features', feature, '04-contract.md'), `# Contract: ${feature}\n\n- **LoopX Goal**: \`${goalId}\`\n`);
  run('git add specs/features && git commit -qm "feature contract"', work);

  if (hookMode !== 'none') {
    const hooks = path.join(work, 'test-hooks');
    fs.mkdirSync(hooks, { recursive: true });
    const hookBody = hookMode === 'always'
      ? `echo "blocked by pre-commit (always)" >&2\nexit 1\n`
      : `branch="$(git branch --show-current 2>/dev/null || true)"
if [[ "$branch" == "main" || "$branch" == "master" ]]; then
  echo "blocked by pre-commit (branch=$branch)" >&2
  exit 1
fi
exit 0\n`;
    createFakeBin(hooks, 'pre-commit', hookBody);
    run(`git config core.hooksPath "${hooks}"`, work);
  }

  // Simulate the PR squash merge landing specs/features/<feature> on origin/main.
  fs.mkdirSync(path.join(seed, 'specs/features', feature), { recursive: true });
  fs.writeFileSync(path.join(seed, 'specs/features', feature, '00-INDEX.md'), '# demo capsule\n');
  run('git add -A && git commit -qm "squash feature onto main" && git push -q origin main', seed);

  fs.mkdirSync(mockBin, { recursive: true });
  createFakeBin(mockBin, 'gh', `if [[ "$1" == "pr" && "$2" == "view" ]]; then
  if [[ "$*" == *"state,mergedAt,reviewDecision"* ]]; then
    printf '%s\\n' "MERGED%2026-11-18T00:00:00Z%APPROVED%${HEAD_SHA}%feature/${feature}%main"
    exit 0
  fi
  echo "${HEAD_SHA}"; exit 0
fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then
  if [[ -s "\${PR_STATE_FILE}" ]]; then sed -n '1p' "\${PR_STATE_FILE}"; fi
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then
  echo "$*" >> "\${PR_LOG}"
  echo "https://github.com/owner/repo/pull/999" >> "\${PR_STATE_FILE}"
  echo "https://github.com/owner/repo/pull/999"
  exit 0
fi
exit 0
`);
  createFakeBin(mockBin, 'loopx', `${HELP_PRELUDE}
exit 0
`);

  return { root, remote, work, mockBin, prLog, prState };
}

function runMerge(ctx, feature, envExtra = {}) {
  return runFlow(path.join(ctx.work, 'bin/loopx-flow'), ['merge', '88', feature], {
    cwd: ctx.work,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${ctx.mockBin}:${process.env.PATH}`,
      PR_LOG: ctx.prLog,
      PR_STATE_FILE: ctx.prState,
      LOOPX_REGISTRY: path.join(ctx.work, '.loopx/registry.json'),
      ...envExtra,
    },
    timeout: 60000,
  });
}

test('1. main pre-commit 拒绝归档提交时进入 archive-PR fallback 并退出 0', () => {
  const feature = 'issue156-hook-reject';
  const ctx = buildRepo(feature, 'main');
  try {
    const r = runMerge(ctx, feature);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /拒绝直提/);
    assert.match(r.stdout, /push: pr_created/);
    assert.doesNotMatch(r.stdout + r.stderr, /push failed/);
    assert.match(fs.readFileSync(ctx.prLog, 'utf8'), new RegExp(`--head chore/archive-${feature}`));
    // 本地 main 已回到 origin/main，不留 features+archive 双份目录
    assert.strictEqual(fs.existsSync(path.join(ctx.work, 'specs/archive', feature)), false);
    const branches = execSync(`git --git-dir="${ctx.remote}" branch`, { encoding: 'utf8' });
    assert.match(branches, new RegExp(`chore/archive-${feature}`));
    const archivedTree = execSync(
      `git --git-dir="${ctx.remote}" ls-tree -r --name-only "chore/archive-${feature}" specs/`,
      { encoding: 'utf8' });
    assert.match(archivedTree, new RegExp(`specs/archive/${feature}/ACTIVE_STATE\\.snapshot\\.md`));
    assert.doesNotMatch(archivedTree, new RegExp(`specs/features/${feature}/`));
    const snapshot = execSync(
      `git --git-dir="${ctx.remote}" show "chore/archive-${feature}:specs/archive/${feature}/ACTIVE_STATE.snapshot.md"`,
      { encoding: 'utf8' });
    assert.doesNotMatch(snapshot, /generated_at\*\*: ``|undefined/);
    assert.match(snapshot, /generated_at\*\*: `\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('2. 归档快照时间戳稳定：重复 merge 不产生新 diff，重跑幂等', () => {
  const feature = 'issue156-idempotent';
  const ctx = buildRepo(feature, 'none');
  try {
    const first = runMerge(ctx, feature);
    assert.strictEqual(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /push: done/);
    const snapRel = `specs/archive/${feature}/ACTIVE_STATE.snapshot.md`;
    const snapAfterFirst = execSync(`git --git-dir="${ctx.remote}" show main:${snapRel}`, { encoding: 'utf8' });
    const generatedAt = snapAfterFirst.match(/- \*\*generated_at\*\*: `([^`]+)`/);
    assert.ok(generatedAt, '快照必须写入 generated_at 行');
    assert.match(generatedAt[1], /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|not_recorded)$/,
      `generated_at 必须是稳定的真实时间戳或 not_recorded，实际为 ${generatedAt[1]}`);

    const second = runMerge(ctx, feature);
    assert.strictEqual(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /push: skipped \(no archive diff\)/);
    assert.doesNotMatch(second.stdout + second.stderr, /push failed/);
    const snapAfterSecond = execSync(`git --git-dir="${ctx.remote}" show main:${snapRel}`, { encoding: 'utf8' });
    assert.strictEqual(snapAfterSecond, snapAfterFirst, '快照内容必须逐字节稳定');
    assert.strictEqual(run('git status --porcelain', ctx.work), '', '重跑后工作区必须干净');
    const archiveCommits = execSync(`git --git-dir="${ctx.remote}" log --format=%s main`, { encoding: 'utf8' })
      .split('\n').filter((line) => line.includes('archive capsule after merge'));
    assert.strictEqual(archiveCommits.length, 1, '重跑不得追加第二个归档提交');
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('3. 快照 goal_status 采用 activation 停机态，而不是遗留的顶层 status', () => {
  const feature = 'issue156-goal-status';
  const ctx = buildRepo(feature, 'none');
  try {
    fs.writeFileSync(path.join(ctx.work, '.loopx/registry.json'), JSON.stringify({
      schema_version: '0.1',
      goals: [{
        ...goalRecord(ctx.work, `${feature}-goal`),
        goal_id: `${feature}-goal`,
        status: 'active',
        activation: { schema_version: 'loopx_goal_activation_v1', state: 'stopped' },
      }],
    }, null, 2));
    const r = runMerge(ctx, feature);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const snap = execSync(
      `git --git-dir="${ctx.remote}" show main:specs/archive/${feature}/ACTIVE_STATE.snapshot.md`,
      { encoding: 'utf8' });
    assert.match(snap, /goal_status.*`stopped`/, '快照不得报告与补偿日志矛盾的遗留 active 状态');
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('4. 归档分支提交也失败时 fail-closed 非 0 且不建 PR', () => {
  const feature = 'issue156-hard-fail';
  const ctx = buildRepo(feature, 'always');
  try {
    const r = runMerge(ctx, feature);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /push: failed \(archive branch commit failed\)/);
    assert.match(r.stdout + r.stderr, /未闭环/);
    assert.strictEqual(fs.existsSync(ctx.prLog), false, '失败路径不得创建归档 PR');
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('5. 归档 PR 已存在时 fallback 重跑复用，不重复创建也不报 already exists', () => {
  const feature = 'issue156-pr-reuse';
  const ctx = buildRepo(feature, 'main');
  try {
    const first = runMerge(ctx, feature);
    assert.strictEqual(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /push: pr_created/);
    assert.strictEqual(fs.readFileSync(ctx.prLog, 'utf8').trim().split('\n').length, 1);

    const second = runMerge(ctx, feature);
    assert.strictEqual(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /push: pr_reused/);
    assert.match(second.stdout, /归档 PR 已存在，复用/);
    assert.doesNotMatch(second.stdout + second.stderr, /already exists|push failed/);
    assert.strictEqual(fs.readFileSync(ctx.prLog, 'utf8').trim().split('\n').length, 1,
      '第二次必须复用既有 PR，不得再次调用 gh pr create');
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});
