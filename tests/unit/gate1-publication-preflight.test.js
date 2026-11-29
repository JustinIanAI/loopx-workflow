'use strict';
/**
 * Gate1 发布前置（REQ-PR-LIFECYCLE-1 / ADR-0012 决策 3）Fail-Closed 验收。
 *
 * 场景：未跟踪 / 胶囊内未跟踪文件 / 未推送 / 无 PR / pr create --draft 失败（presentation=pending）
 *      / 远端领先 / 正常通过。
 * 全部在临时 git 仓库 + 临时裸远端中运行真实 bin/loopx-flow，控制面（loopx/gh）用 PATH mock；
 * 主仓 .loopx/registry.json 不参与，零残留。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');

const FEATURE = 'gate1-publication';

function approveLoopxMock(dir) {
  h.mockLoopx(dir, `args="$*"
if [[ "$args" == *"configure-goal"* ]]; then exit 0; fi
if [[ "$args" == *"register-agent"* ]]; then exit 0; fi
if [[ "$args" == *"todo add"* ]]; then echo '{"todo_id":"todo_pub","schema_version":"loopx_coordination_todo_create_result_v0"}'; exit 0; fi
if [[ "$args" == *"todo complete"* ]]; then echo '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'; exit 0; fi
if [[ "$args" == *"sync-global"* ]]; then exit 0; fi
exit 0
`);
}

function noPrGhMock(dir) {
  h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "executor"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then echo "no pull requests found for branch" >&2; exit 1; fi
exit 0
`);
}

function publishedCapsule(prefix = 'gate1-pub-') {
  const dir = h.makeSandbox(prefix);
  h.writeConfig(dir, 'independent');
  const capsule = h.writeCapsule(dir, FEATURE);
  const published = h.publishSpecPackage(dir, FEATURE);
  return { dir, capsule, published };
}

function assertNotApproved(contractPath) {
  assert.doesNotMatch(fs.readFileSync(contractPath, 'utf8'), /FROZEN & APPROVED/);
}

test('未跟踪规格包 → Gate1 非 0 且不写批准标记', () => {
  const dir = h.makeSandbox('gate1-untracked-');
  try {
    const { contractPath } = h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(contractPath) });
    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /未被 Git 跟踪/);
    assertNotApproved(contractPath);
  } finally { h.cleanup(dir); }
});

test('胶囊内仍有未跟踪文件 → Gate1 非 0（--untracked-files=all 覆盖 specs/features/**）', () => {
  const { dir, capsule } = publishedCapsule('gate1-spec-untracked-');
  try {
    h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, '# evidence (未提交)\n');
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });
    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /未提交或未跟踪/);
    assertNotApproved(capsule.contractPath);
  } finally { h.cleanup(dir); }
});

test('分支已提交但未推送 → Gate1 非 0', () => {
  const dir = h.makeSandbox('gate1-unpushed-');
  try {
    const { contractPath } = h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    h.addRemote(dir);
    execFileSync('git', ['add', '--', `specs/features/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-qm', 'docs: local only'], { cwd: dir, stdio: 'ignore' });
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(contractPath) });
    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /尚未推送到 origin/);
    assertNotApproved(contractPath);
  } finally { h.cleanup(dir); }
});

test('已推送但无对应 PR → Gate1 非 0', () => {
  const { dir, capsule } = publishedCapsule('gate1-nopr-');
  try {
    approveLoopxMock(dir);
    noPrGhMock(dir);
    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /没有可读的 PR/);
    assertNotApproved(capsule.contractPath);
  } finally { h.cleanup(dir); }
});

test('pr create --draft 失败 → presentation=pending 持久标记 + 非 0，且 Gate1 阻断', () => {
  const dir = h.makeSandbox('gate1-draftfail-');
  try {
    const capsule = h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    h.write(dir, 'skills/code-review/scripts/authentic-review.js', 'process.stdout.write("PR body for test\\n");\n');
    h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "executor"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then echo "gh: network unreachable" >&2; exit 1; fi
exit 0
`);

    const create = h.run(dir, ['pr', 'create', FEATURE, '--draft']);
    assert.strictEqual(create.status, 1, create.stdout + create.stderr);
    assert.match(create.stderr + create.stdout, /presentation=pending/);
    const marker = path.join(dir, '.loopx/presentation', FEATURE + '.json');
    assert.strictEqual(fs.existsSync(marker), true, 'presentation=pending 必须持久化');
    const state = JSON.parse(fs.readFileSync(marker, 'utf8'));
    assert.strictEqual(state.presentation, 'pending');
    assert.strictEqual(state.draft, true);
    assert.match(String(state.reason || ''), /network unreachable/);

    // 标记存在时即使规格包已推送，Gate1 也必须阻断（旧语义是 WARN）。
    h.publishSpecPackage(dir, FEATURE);
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });
    const approve = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(approve.status, 1, approve.stdout + approve.stderr);
    assert.match(approve.stderr + approve.stdout, /presentation=pending/);
    assertNotApproved(capsule.contractPath);
  } finally { h.cleanup(dir); }
});

// 读回口径是 `gh pr list --json ...,headRefOid` + jq `"url\theadRefOid"`；
// mock 用真实 HEAD 模拟「PR 头 == 本地 HEAD」，与生产同形。
function replayGhMock(dir, headExpr = '"$(git rev-parse HEAD)"', opts = {}) {
  const base = opts.base || 'main';
  const createFails = opts.createFails !== false;
  h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "executor"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then
  # 收紧 mock：生产读回必须取 headRefOid/baseRefName 并带 jq 过滤器；换成只认 url 的口径要让用例变红。
  [[ "$*" == *headRefOid* && "$*" == *baseRefName* && "$*" == *"--jq"* ]] || { echo "mock: pr list 缺少 headRefOid/baseRefName/--jq: $*" >&2; exit 64; }
  printf 'https://github.com/o/r/pull/12\\t%s\\t${base}\\n' ${headExpr}
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then ${createFails ? 'echo "a pull request for branch already exists" >&2; exit 1;' : 'echo "https://github.com/o/r/pull/34"; exit 0;'} fi
exit 0
`);
}

function pendingMarker(dir, feature = FEATURE) {
  const marker = path.join(dir, '.loopx/presentation', feature + '.json');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, JSON.stringify({ schema_version: 'loopx_flow_presentation_v0', feature, presentation: 'pending' }, null, 2));
  return marker;
}

test('pr create 读回既有 PR → 清除 pending 标记并成功（重跑不再永久阻断 Gate1）', () => {
  const dir = h.makeSandbox('gate1-draftreplay-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    replayGhMock(dir, undefined, { base: 'develop' });

    // 模拟上一次 create 在服务端已成功、本地却判定失败留下的标记。
    const marker = pendingMarker(dir);

    const r = h.run(dir, ['pr', 'create', FEATURE, '--draft', '--base', 'develop']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /presentation=published/);
    // base 已由读回匹配确认；--base 不再属于「未应用参数」，--draft 仍必须披露。
    assert.match(r.stderr, /既有 PR 未应用参数: .*--draft/, '被忽略的参数必须披露，避免退出码 0 误导');
    assert.doesNotMatch(r.stderr, /--base develop/, 'base 匹配成功时不得把 --base 列为未应用');
    assert.strictEqual(fs.existsSync(marker), false, '读回成功后必须清除 pending 标记');
  } finally { h.cleanup(dir); }
});

// #104 复审 P3：同一 head 的 open PR 指向别的 base 时，读回不能当成「已发布」退出 0。
test('既有 PR 的 base 与请求 base 不同 → 不视为已发布，继续创建', () => {
  const dir = h.makeSandbox('gate1-basemismatch-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    h.write(dir, 'skills/code-review/scripts/authentic-review.js', 'process.stdout.write("PR body for test\\n");\n');
    replayGhMock(dir, undefined, { base: 'main', createFails: false });
    const marker = pendingMarker(dir);

    const r = h.run(dir, ['pr', 'create', FEATURE, '--base', 'develop']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PR 创建成功/, 'base 不匹配时必须走创建路径');
    assert.match(r.stderr, /与请求的 base=develop 不同/);
    assert.doesNotMatch(r.stderr, /既有 PR 未应用参数/, '不得以退出码 0 加「未应用参数」掩盖什么都没建');
    assert.strictEqual(fs.existsSync(marker), false, '创建成功后清除 pending 标记');
  } finally { h.cleanup(dir); }
});

test('读回 PR 头与本地 HEAD 不一致 → fail-closed，保留 pending 标记', () => {
  const dir = h.makeSandbox('gate1-headmismatch-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    replayGhMock(dir, '"$(printf %040d 1)"');
    const marker = pendingMarker(dir);

    const r = h.run(dir, ['pr', 'create', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /与本地 HEAD .* 不一致/);
    assert.strictEqual(fs.existsSync(marker), true, '头部漂移时不得清除标记');
  } finally { h.cleanup(dir); }
});

test('请求 feature 与当前分支不一致 → fail-closed，不清另一特性的标记', () => {
  const dir = h.makeSandbox('gate1-featuremismatch-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    replayGhMock(dir);
    const other = 'another-feature';
    const marker = pendingMarker(dir, other);

    const r = h.run(dir, ['pr', 'create', other]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /与请求的 feature=another-feature 不一致/);
    // 跨名分支无法自动确认归属：必须给出人工核对后的受控恢复路径，而不是让人卡死在 Gate1。
    assert.match(r.stderr + r.stdout, /人工确认该 open PR 就是 another-feature 的展示/);
    assert.match(r.stderr + r.stdout, /presentation\/another-feature\.json/);
    assert.match(r.stderr + r.stdout, /重跑 loopx-flow approve contract another-feature/, '恢复提示必须指向真正能解锁的 Gate1 命令');
    assert.strictEqual(fs.existsSync(marker), true, '错配时不得清除其它特性标记');
  } finally { h.cleanup(dir); }
});

// feat/* 与 feature/* 并存（本仓库 #113/#110 等即 feat/ 前缀）：错配守卫必须同样生效，
// 否则同名 HEAD 的无关 PR 可清掉任意请求 feature 的 pending 标记（#104 复审 minor）。
test('feat/* 分支上的 feature 错配 → 同样 fail-closed，不清另一特性的标记', () => {
  const dir = h.makeSandbox('gate1-featmismatch-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feat/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    replayGhMock(dir);
    const other = 'another-feature';
    const marker = pendingMarker(dir, other);

    const r = h.run(dir, ['pr', 'create', other]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /与请求的 feature=another-feature 不一致/);
    // 跨名分支无法自动确认归属：必须给出人工核对后的受控恢复路径，而不是让人卡死在 Gate1。
    assert.match(r.stderr + r.stdout, /人工确认该 open PR 就是 another-feature 的展示/);
    assert.match(r.stderr + r.stdout, /presentation\/another-feature\.json/);
    assert.match(r.stderr + r.stdout, /重跑 loopx-flow approve contract another-feature/, '恢复提示必须指向真正能解锁的 Gate1 命令');
    assert.strictEqual(fs.existsSync(marker), true, '错配时不得清除其它特性标记');
  } finally { h.cleanup(dir); }
});

// 读回既有 PR 时 --no-draft 同样不生效（Draft PR 只能在页面上标记 ready），必须与 --draft 一样披露。
test('pr create --no-draft 命中既有 PR → 披露未生效参数，不静默返回 0', () => {
  const dir = h.makeSandbox('gate1-nodraft-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    replayGhMock(dir);

    const r = h.run(dir, ['pr', 'create', FEATURE, '--no-draft']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /既有 PR 未应用参数: .*--no-draft/, '被忽略的 --no-draft 必须披露');
  } finally { h.cleanup(dir); }
});

test('远端领先（本地未拉取）→ Gate1 非 0，禁止签落后于远端的 HEAD', () => {
  const { dir, capsule, published } = publishedCapsule('gate1-ahead-');
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'gate1-ahead-clone-'));
  try {
    execFileSync('git', ['clone', '-q', published.bare, clone], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: clone, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'other'], { cwd: clone, stdio: 'ignore' });
    fs.writeFileSync(path.join(clone, 'REMOTE_AHEAD.md'), '# remote ahead\n');
    execFileSync('git', ['add', 'REMOTE_AHEAD.md'], { cwd: clone, stdio: 'ignore' });
    execFileSync('git', ['commit', '-qm', 'remote ahead'], { cwd: clone, stdio: 'ignore' });
    execFileSync('git', ['push', '-q', 'origin', 'HEAD'], { cwd: clone, stdio: 'ignore' });

    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });
    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /不一致/);
    assertNotApproved(capsule.contractPath);
  } finally {
    h.cleanup(dir);
    fs.rmSync(clone, { recursive: true, force: true });
  }
});

test('已跟踪 + 已推送 + 可读 PR → approve 通过，spec_commit 指向包含 04-contract.md 的提交', () => {
  const { dir, capsule, published } = publishedCapsule('gate1-pass-');
  try {
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });
    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /Gate1 发布前置通过/);
    assert.match(fs.readFileSync(capsule.contractPath, 'utf8'), /- \*\*Contract-Status\*\*: FROZEN & APPROVED/);

    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    const completeLine = calls.split('\n').find((line) => line.includes('todo complete'));
    assert.ok(completeLine, '必须写 user_gate 授权记录');
    assert.match(completeLine, new RegExp('spec_commit=' + published.head));

    // spec_commit 必须真实指向包含规格包的 commit（不是只含旧骨架的 HEAD）。
    const tracked = execFileSync('git', ['show', `${published.head}:specs/features/${FEATURE}/04-contract.md`], {
      cwd: dir,
      encoding: 'utf8'
    });
    assert.match(tracked, /Feature Contract|Contract/);
  } finally { h.cleanup(dir); }
});

// #104 复审 P2：无法从分支名解析 feature 时不得跳过守卫。
// 旧实现只认 feature|feat|fix 前缀，chore/* 等分支上同 HEAD 的 open PR 会静默清掉任意标记。
test('chore/* 分支无法解析 feature → fail-closed，不清任何 marker', () => {
  const dir = h.makeSandbox('gate1-choremismatch-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', 'chore/unrelated'], { cwd: dir, stdio: 'ignore' });
    replayGhMock(dir);
    const other = 'another-feature';
    const marker = pendingMarker(dir, other);

    const r = h.run(dir, ['pr', 'create', other]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /无法从当前分支 chore\/unrelated 解析 feature/);
    assert.strictEqual(fs.existsSync(marker), true, '解析不出 feature 时不得清除标记');
  } finally { h.cleanup(dir); }
});
