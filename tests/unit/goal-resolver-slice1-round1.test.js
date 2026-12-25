'use strict';
/**
 * Codex Round 1（PR #226 @ e3a5000）回归：
 *   R1-F1 (P1) merge 显式 --goal-id 不得绕过统一 Resolver；
 *   R1-F2 (P1) review 必须无条件走 Resolver，非 feature 分支也读取 meta 所指契约交叉校验；
 *   R1-F3 (P2) 只读 todo plan 保持 read 模式兼容 legacy 胶囊，claim 写路径仍拒绝；
 *   R1-F4 (P2) pr / review 复用 requireRegistry() 的 runtime-registry 回退链。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const { FlowContext } = require('../../lib/workflows/runtime');
const preReview = require('../../lib/workflows/pre-review-check');
const review = require('../../lib/workflows/review');

const HEAD = 'd'.repeat(40);

function writeRegistry(file, dir, goalIds) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    schema_version: '0.1',
    goals: goalIds.map((id) => h.fixtureGoalRecord(dir, id, '0'.repeat(64))),
  }, null, 2));
}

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

function reviewCtx(root, opts = {}) {
  const calls = [];
  const printed = [];
  const errors = [];
  const registryPath = opts.registryPath !== undefined ? opts.registryPath : '';
  const ctx = {
    projectRoot: root,
    env: {},
    branch: opts.branch || (() => 'JustinIanAI/slice1-goal-resolver'),
    featureFromBranch: opts.featureFromBranch || (() => ''),
    featurePath: (feature) => path.join(root, 'specs/features', feature),
    archivedFeaturePath: (feature) => path.join(root, 'specs/archive', feature),
    registryPath,
    requireRegistry: opts.requireRegistry || (() => {}),
    out: (line) => printed.push(String(line)),
    errt: (line) => errors.push(String(line)),
    loopxRun: (args) => {
      calls.push(args.slice());
      return { status: 0, stdout: opts.packet ? opts.packet(args) : JSON.stringify(packetFor()), stderr: '' };
    },
    gh: {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      tryExec: () => ({ ok: true, stdout: '' }),
    },
  };
  return { ctx, calls, printed, errors };
}

function parsePrinted(printed) {
  const text = printed.join('');
  try { return JSON.parse(text); } catch (_) { return null; }
}

test('R1-F1：merge 显式 --goal-id 与契约 Goal 冲突时 fail-closed，且零 merge / goal-lifecycle 调用', () => {
  const dir = h.makeSandbox('r1-merge-goal-');
  try {
    const contract = '# Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n';
    const contractFile = h.write(dir, 'specs/features/demo/04-contract.md', contract);
    const sha = h.sha256(fs.readFileSync(contractFile, 'utf8'));
    const regPath = path.join(dir, '.loopx/registry.json');
    fs.writeFileSync(regPath, JSON.stringify({
      schema_version: '0.1',
      goals: [
        h.fixtureGoalRecord(dir, 'demo-goal', sha),
        h.fixtureGoalRecord(dir, 'goal-other', '0'.repeat(64)),
      ],
    }, null, 2));
    const ghLog = path.join(dir, 'gh-calls.log');
    const loopxLog = path.join(dir, 'loopx-calls.log');
    h.mockGh(dir, `echo "gh $*" >> "${ghLog}"
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  if [[ "$*" == *"state,mergedAt"* ]]; then printf '%s\\n' "OPEN%%APPROVED%aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa%feature/demo%main"; exit 0; fi
  if [[ "$*" == *"--jq .headRefOid"* ]]; then echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; exit 0; fi
  if [[ "$*" == *"--jq .headRefName"* ]]; then echo "feature/demo"; exit 0; fi
fi
if [[ "$1" == "pr" && "$2" == "merge" ]]; then echo "MERGED"; exit 0; fi
exit 0`);
    h.mockLoopx(dir, `if [[ "$*" == *"goal-lifecycle"* ]]; then echo "goal-lifecycle" >> "${dir}/lifecycle.log"; exit 0; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then echo "ready"; exit 0; fi
exit 0`);
    const r = h.run(dir, ['merge', '12', 'demo', '--goal-id', 'goal-other'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.notStrictEqual(r.status, 0, `冲突必须非 0：\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /GOAL_BINDING_CONFLICT|Goal 绑定冲突/);
    const ghCalls = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8') : '';
    assert.doesNotMatch(ghCalls, /pr merge/, '冲突时不得执行 gh pr merge');
    assert.strictEqual(fs.existsSync(path.join(dir, 'lifecycle.log')), false, '冲突时不得调用 goal-lifecycle');
    assert.doesNotMatch((fs.existsSync(loopxLog) ? fs.readFileSync(loopxLog, 'utf8') : '').split(/\r?\n/).filter((l) => !l.includes('--help')).join('\n'), /goal-lifecycle/);
  } finally { h.cleanup(dir); }
});

test('R1-F2：review 非 feature 分支也读取 meta.feature 对应契约并交叉校验（不得输出 goal-other）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-review-conflict-'));
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = () => ({ ok: true, violations: [], lines: [] });
  try {
    h.write(root, 'specs/features/demo/04-contract.md', '# Contract: demo\n\n- **LoopX Goal**: `goal-d6ce`\n');
    const regPath = path.join(root, 'registry.json');
    writeRegistry(regPath, root, ['goal-d6ce', 'goal-other']);
    const { ctx, calls } = reviewCtx(root, { registryPath: regPath });
    const body = '<!-- loopx-meta: {"feature":"demo","goal_id":"goal-other"} -->';
    await assert.rejects(
      () => review.runHostDelegation(ctx, { pr: 196, prepare: true, json: true }, { repo: 'o/r', head: HEAD, snap: { pr: { body } } }),
      /GOAL_BINDING_CONFLICT|Goal 绑定冲突/,
    );
    assert.strictEqual(calls.length, 0, '冲突时不得拉取原生 pr-review packet');
  } finally {
    preReview.runPreReviewCheck = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R1-F2：review 无显式/meta/契约输入时写路径 fail-closed，不静默留给分支推导', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-review-empty-'));
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = () => ({ ok: true, violations: [], lines: [] });
  try {
    const { ctx, calls } = reviewCtx(root);
    await assert.rejects(
      () => review.runHostDelegation(ctx, { pr: 196, prepare: true, json: true }, { repo: 'o/r', head: HEAD, snap: { pr: { body: '' } } }),
      /IDENTITY_UNRESOLVED|GOAL_LEGACY_WRITE_FORBIDDEN|review Goal 身份解析失败/,
    );
    assert.strictEqual(calls.length, 0, '未解析身份时不得拉取 pr-review packet');
  } finally {
    preReview.runPreReviewCheck = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R1-F3：legacy 胶囊 todo plan 只读兼容成功且零写入；写路径 claim 仍拒绝 legacy', () => {
  const dir = h.makeSandbox('r1-todo-legacy-');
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
    h.registryWithGoal(dir, 'legacy-demo-goal', sha);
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
  echo '{"ok":true,"read_only":true,"dry_run":true,"command":"plan","schema_version":"loopx_task_planning_v0","goal_id":"legacy-demo-goal","agent_id":"dev-agent","text":"plan","input_digest":"abc","existing_todos":[],"runnable_todo_ids":[],"blocking_todo_ids":[]}'
  exit 0
fi
exit 0
`);
    h.mockGh(dir, 'exit 0');
    const planned = h.run(dir, ['todo', 'plan', 'legacy-demo', '--agent-id', 'dev-agent', '--json']);
    assert.strictEqual(planned.status, 0, `${planned.stdout}\n${planned.stderr}`);
    const payload = JSON.parse(planned.stdout);
    assert.strictEqual(payload.ok, true);
    assert.strictEqual(payload.read_only, true);
    assert.strictEqual(payload.goal_id, 'legacy-demo-goal');
    assert.strictEqual(fs.readFileSync(regFile, 'utf8'), regBefore, 'todo plan 必须零 registry 写入');
    const log = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    const nonHelp = log.split(/\r?\n/).filter((l) => !l.includes('--help')).join('\n');
    assert.doesNotMatch(nonHelp, /\btodo add\b/);
    assert.doesNotMatch(nonHelp, /\btodo claim\b/);

    execSync('git checkout -qb feature/legacy-demo', { cwd: dir, stdio: 'ignore' });
    const claimed = h.run(dir, ['todo', 'claim', 'todo_1234567890ab']);
    assert.notStrictEqual(claimed.status, 0, '写路径 claim 必须拒绝 legacy 派生 Goal');
    assert.match(claimed.stderr, /GOAL_LEGACY_WRITE_FORBIDDEN|无法推导 Goal ID/);
    const logAfter = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8').split(/\r?\n/).filter((l) => !l.includes('--help')).join('\n');
    assert.doesNotMatch(logAfter, /\btodo claim\b/);
  } finally { h.cleanup(dir); }
});

test('R1-F4：pr create 在本地 registry 缺失时经 runtime-registry fallback 解析 Goal 成功', () => {
  const dir = h.makeSandbox('r1-pr-runtime-');
  try {
    const contract = '# Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n';
    h.write(dir, 'specs/features/demo/04-contract.md', contract);
    h.write(dir, 'lib/workflows/authentic-review.js', 'console.log("## 动机\\n\\n含动机、改动思路、具体改动、对主干的风险、我的整体评价五段。");\n');
    const sha = h.sha256(contract);
    const runtimeReg = path.join(dir, '.loopx/runtime/registry.json');
    fs.mkdirSync(path.dirname(runtimeReg), { recursive: true });
    fs.writeFileSync(runtimeReg, JSON.stringify({
      schema_version: '0.1',
      goals: [h.fixtureGoalRecord(dir, 'demo-goal', sha)],
    }, null, 2));
    fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
    execSync('git add -A && git commit -qm demo && git checkout -qb feature/demo', { cwd: dir, stdio: 'ignore' });
    const statusFile = path.join(dir, 'status.json');
    fs.writeFileSync(statusFile, JSON.stringify({
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      registry: runtimeReg,
    }));
    h.mockLoopx(dir, `
if [[ "$*" == *"--format json status"* ]]; then cat "${statusFile}"; exit 0; fi
exit 0
`);
    const bodyFile = path.join(dir, 'pr-body.md');
    h.mockGh(dir, `
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "[]"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "${bodyFile}"; echo "https://example.test/pr/77"; exit 0; fi
if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi
exit 0
`);
    const r = h.run(dir, ['pr', 'create', 'demo', '--title', 'feat(demo): test', '--slice', 's1', '--role', 'slice'], {
      LOOPX_REGISTRY: '',
      LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp'),
    });
    assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8'), /--format json status/);
    assert.match(fs.readFileSync(bodyFile, 'utf8'), /"goal_id":"demo-goal"/);
  } finally { h.cleanup(dir); }
});

test('R1-F4：显式 registry 不存在时 pr create 保持 ADR-0027 fail-closed，不探询 runtime status', () => {
  const dir = h.makeSandbox('r1-pr-explicit-missing-');
  try {
    h.write(dir, 'specs/features/demo/04-contract.md', '# Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n');
    fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
    execSync('git add -A && git commit -qm demo && git checkout -qb feature/demo', { cwd: dir, stdio: 'ignore' });
    const statusFile = path.join(dir, 'status.json');
    fs.writeFileSync(statusFile, JSON.stringify({
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      registry: path.join(dir, 'other-registry.json'),
    }));
    h.mockLoopx(dir, `if [[ "$*" == *"--format json status"* ]]; then cat "${statusFile}"; exit 0; fi
exit 0
`);
    h.mockGh(dir, 'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi\nexit 0\n');
    const missing = path.join(dir, 'nowhere', 'registry.json');
    const r = h.run(dir, ['pr', 'create', 'demo', '--title', 'feat(demo): test'], {
      LOOPX_REGISTRY: missing,
      LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp'),
    });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /显式指定的 LoopX registry 不存在/);
    const log = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    assert.doesNotMatch(log, /--format json status/, '显式路径错误不得回退探询');
  } finally { h.cleanup(dir); }
});

test('R1-F4：review 宿主委派在本地 registry 缺失时经 requireRegistry() runtime fallback 解析 Goal', async () => {
  const dir = h.makeSandbox('r1-review-runtime-');
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = () => ({ ok: true, violations: [], lines: [] });
  try {
    const contract = '# Contract: demo\n\n- **LoopX Goal**: `demo-goal`\n';
    h.write(dir, 'specs/features/demo/04-contract.md', contract);
    const sha = h.sha256(contract);
    const runtimeReg = path.join(dir, '.loopx/runtime/registry.json');
    fs.mkdirSync(path.dirname(runtimeReg), { recursive: true });
    fs.writeFileSync(runtimeReg, JSON.stringify({
      schema_version: '0.1',
      goals: [h.fixtureGoalRecord(dir, 'demo-goal', sha)],
    }, null, 2));
    fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
    execSync('git add -A && git commit -qm demo && git checkout -qb feature/demo', { cwd: dir, stdio: 'ignore' });
    const head = execSync('git rev-parse HEAD', { cwd: dir, encoding: 'utf8' }).trim();
    const statusFile = path.join(dir, 'status.json');
    fs.writeFileSync(statusFile, JSON.stringify({
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      registry: runtimeReg,
    }));
    const packetFile = path.join(dir, 'packet.json');
    fs.writeFileSync(packetFile, JSON.stringify(packetFor(196, head)));
    h.mockLoopx(dir, `
if [[ "$*" == *"--format json status"* ]]; then cat "${statusFile}"; exit 0; fi
if [[ "$*" == *"pr-review"* ]]; then cat "${packetFile}"; exit 0; fi
exit 0
`);
    const env = {
      ...process.env,
      PATH: path.join(dir, '.mockbin') + ':' + (process.env.PATH || ''),
      HOME: path.join(dir, '.home'),
      LOOPX_REGISTRY: '',
      LOOPX_MOCK_LOG: path.join(dir, 'loopx-calls.log'),
      LOOPX_CAPABILITY_CACHE: path.join(dir, 'cap-cache.json'),
    };
    const errLines = [];
    const gh = {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      getPrSnapshot: () => ({ ok: true, pr: { number: 196, headRefOid: head, headRefName: 'feature/demo', body: '', comments: [], reviews: [], files: [] } }),
      tryExec: (args) => (args[0] === 'pr' && args[1] === 'diff'
        ? { ok: true, status: 0, stdout: 'diff --git a/lib/x.js b/lib/x.js\n+x\n', stderr: '' }
        : { ok: false, status: 1, stdout: '', stderr: 'unexpected gh' }),
      exec: () => { throw new Error('unexpected gh exec'); },
    };
    const ctx = new FlowContext({ cwd: dir, env, stdin: '', gh });
    ctx.env = env;
    const origErr = ctx.errt.bind(ctx);
    ctx.errt = (line) => { errLines.push(String(line)); origErr(line); };
    const printed = [];
    const origOut = ctx.out.bind(ctx);
    ctx.out = (line) => { printed.push(String(line)); origOut(line); };
    const code = await review.runHostDelegation(
      ctx,
      { pr: 196, prepare: true, json: true },
      { repo: 'o/r', head, snap: { pr: { body: '' } } },
    );
    assert.strictEqual(code, 0, printed.join('') + '\n' + errLines.join(''));
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(log, /--format json status/);
    assert.match(log, new RegExp('--registry ' + runtimeReg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(log, /pr-review .*--goal-id demo-goal/);
  } finally {
    preReview.runPreReviewCheck = original;
    h.cleanup(dir);
  }
});
