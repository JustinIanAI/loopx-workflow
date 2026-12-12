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

/**
 * 真实模拟 gh 的 open PR inventory：第一次 create 成功后把提交的正文落盘，
 * 后续 `pr list`（无论是否带 --head）都返回该 PR。这样第二次 create 会读到
 * 一个带真实 loopx-topic 标记的在途 PR，而不是被 mock 成空列表绕过同主题检查。
 * `gh-open-as-other` 存在时，把在途 PR 伪装成另一个分支，用于验证仍会报冲突。
 */
function existingPrGhMock(dir, feature) {
  h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "executor"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then
  if [[ -f "$PWD/gh-created-body.txt" ]]; then
    head=""
    prev=""
    for a in "$@"; do
      if [[ "$prev" == "--head" ]]; then head="$a"; fi
      prev="$a"
    done
    if [[ -z "$head" ]]; then head="feature/${feature}"; fi
    if [[ -f "$PWD/gh-open-as-other" ]]; then head="feature/other-topic"; fi
    node -e 'const fs=require("fs");const body=fs.readFileSync(process.argv[1],"utf8");process.stdout.write(JSON.stringify([{number:9,url:"https://example.test/pr/9",state:"OPEN",headRefName:process.argv[2],isDraft:true,body:body,files:[]}])+"\\n")' "$PWD/gh-created-body.txt" "$head"
    exit 0
  fi
  printf '%s\\n' '[]'
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then
  echo called >> "$PWD/gh-create-called.log"
  cat > "$PWD/gh-created-body.txt"
  printf '%s\\n' 'https://example.test/pr/9'
  exit 0
fi
exit 0
`);
}

function setupExistingPrScenario(prefix) {
  const dir = h.makeSandbox(prefix);
  h.writeCapsule(dir, FEATURE);
  h.writeConfig(dir, 'independent');
  execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
  h.write(dir, 'skills/code-review/scripts/authentic-review.js', 'process.stdout.write("PR body for test\\n");\n');
  existingPrGhMock(dir, FEATURE);
  // 第一次 create：真实创建 PR，并把带 topic 标记的正文落盘供后续 pr list 返回。
  const first = h.run(dir, ['pr', 'create', FEATURE, '--draft']);
  assert.strictEqual(first.status, 0, first.stdout + first.stderr);
  assert.strictEqual(fs.existsSync(path.join(dir, 'gh-created-body.txt')), true, '首次 create 必须真实提交正文');
  // 模拟上一次创建后遗留的 presentation=pending。
  h.write(dir, `.loopx/presentation/${FEATURE}.json`, JSON.stringify({ presentation: 'pending', feature: FEATURE }));
  fs.rmSync(path.join(dir, 'gh-create-called.log'), { force: true });
  return dir;
}

test('常规连续两次 pr create：gh pr list 真实返回本分支已开 PR → 第二次幂等返回 0 并清除 presentation=pending', () => {
  const dir = setupExistingPrScenario('gate1-existingpr-');
  try {
    const pending = path.join(dir, '.loopx/presentation', FEATURE + '.json');
    const r = h.run(dir, ['pr', 'create', FEATURE, '--draft']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /presentation=published/);
    assert.match(r.stdout + r.stderr, /读回既有 PR/);
    assert.match(r.stdout + r.stderr, /#9/);
    assert.strictEqual(fs.existsSync(pending), false, 'pending 标记必须被清除');
    assert.strictEqual(fs.existsSync(path.join(dir, 'gh-create-called.log')), false, '已存在本分支 PR 时不应再调用 gh pr create');
  } finally { h.cleanup(dir); }
});

test('另一分支存在同主题 open PR → 仍报同主题冲突并退出 2，pending 保留', () => {
  const dir = setupExistingPrScenario('gate1-existingpr-other-');
  try {
    const pending = path.join(dir, '.loopx/presentation', FEATURE + '.json');
    h.write(dir, 'gh-open-as-other', '1');
    const r = h.run(dir, ['pr', 'create', FEATURE, '--draft']);
    assert.strictEqual(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /同一主题已有在途 PR/);
    assert.match(r.stdout + r.stderr, /#9/);
    assert.strictEqual(fs.existsSync(pending), true, '冲突时不得清除 pending 标记');
    assert.strictEqual(fs.existsSync(path.join(dir, 'gh-create-called.log')), false, '冲突检查必须在创建前阻断');
  } finally { h.cleanup(dir); }
});

test('gh pr create 报「已存在」→ 失败后读回既有 PR，不写 pending 并返回 0', () => {
  const dir = h.makeSandbox('gate1-existingpr-race-');
  try {
    h.writeCapsule(dir, FEATURE);
    h.writeConfig(dir, 'independent');
    execFileSync('git', ['checkout', '-q', '-b', `feature/${FEATURE}`], { cwd: dir, stdio: 'ignore' });
    h.write(dir, 'skills/code-review/scripts/authentic-review.js', 'process.stdout.write("PR body for test\\n");\n');
    // 首次 --head 查询看不到 PR（竞态窗口），创建失败后再查才出现。
    h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "executor"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then
  if [[ "$*" == *"--jq"* ]]; then echo "9"; exit 0; fi
  if [[ "$*" == *"--head"* ]]; then printf '%s\\n' '[]'; exit 0; fi
  printf '%s\\n' '[]'; exit 0
fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then
  echo create >> "$PWD/gh-create-called.log"
  echo 'a pull request for branch "feature/${FEATURE}" already exists' >&2
  exit 1
fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  printf '%s\\n' '{"number":9,"url":"https://example.test/pr/9","state":"OPEN","headRefName":"feature/${FEATURE}"}'
  exit 0
fi
exit 0
`);

    const r = h.run(dir, ['pr', 'create', FEATURE, '--draft']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /presentation=published/);
    assert.match(r.stdout + r.stderr, /读回既有 PR/);
    assert.strictEqual(fs.existsSync(path.join(dir, 'gh-create-called.log')), true, '应先尝试 gh pr create');
    assert.strictEqual(fs.existsSync(path.join(dir, '.loopx/presentation', FEATURE + '.json')), false, '读回成功后不得写 pending 标记');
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
