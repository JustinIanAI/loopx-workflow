'use strict';
/**
 * AC-7 Real Isolated CLI Canary: real LoopX 2.4.4 CLI + isolated registry/runtime/HOME.
 * Verifies `loopx-flow todo project --execute` populates real tasks + user_gate, renders
 * ACTIVE_GOAL_STATE.md, is idempotent on second run, leaves real registry files untouched,
 * and never creates a second `.loopx/registry.json` in the repo/worktree.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const { resolveLoopxExecutable } = require('../../lib/paths.js');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const FLOW_BIN = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const realLoopxInfo = resolveLoopxExecutable();
const realLoopx = realLoopxInfo && realLoopxInfo.ok && realLoopxInfo.bin ? realLoopxInfo.bin : '';

function fileSnap(file) {
  if (!fs.existsSync(file)) return null;
  const st = fs.statSync(file);
  return { sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), mtimeMs: st.mtimeMs, size: st.size };
}

function findStateFile(dir) {
  const candidates = [
    path.join(dir, '.loopx/ACTIVE_GOAL_STATE.md'),
    path.join(dir, 'ACTIVE_GOAL_STATE.md'),
    path.join(dir, '.loopx/state.md'),
    path.join(dir, '.loopx/goals/slice2-canary-goal/ACTIVE_GOAL_STATE.md'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  const stack = [path.join(dir, '.loopx')];
  while (stack.length) {
    const cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (/ACTIVE_GOAL_STATE\.md$|^state\.md$/.test(ent.name)) return full;
    }
  }
  return '';
}

test('AC-7（Real Isolated CLI Canary）：真实 loopx todo project 投影任务 + user_gate + ACTIVE_GOAL_STATE 幂等且零 registry 残留', {
  skip: !realLoopx ? '本机未安装真实 loopx CLI，跳过 Real Canary' : false
}, () => {
  const hostGlobal = path.join(os.homedir(), '.loopx/registry.global.json');
  const repoRegistry = path.join(PROJECT_ROOT, '.loopx/registry.json');
  const hostGlobalBefore = fileSnap(hostGlobal);
  const repoRegistryBefore = fileSnap(repoRegistry);
  const dir = h.makeSandbox('m3-slice2-real-canary-');
  const runtimeRoot = path.join(dir, '.loopx/runtime');
  const regPath = path.join(dir, '.loopx/registry.json');
  const tmpDir = path.join(dir, '.loopx/tmp');
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const feature = 'slice2-canary';
  const goalId = 'slice2-canary-goal';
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
  const runRealLoopx = (args) => spawnSync(realLoopx, ['--registry', regPath, '--runtime-root', runtimeRoot, ...args], { cwd: dir, encoding: 'utf8', timeout: 30000, env: realEnv });
  const runRealFlow = (args) => spawnSync(FLOW_BIN, ['--registry', regPath, ...args], { cwd: dir, encoding: 'utf8', timeout: 90000, env: realEnv });
  try {
    h.writeConfig(dir, 'single_owner', { accepted_by: 'canary-owner', accepted_at: '2026-12-04T00:00:00Z' });
    const boot = runRealLoopx(['--format', 'json', 'bootstrap', '--project', dir, '--goal-id', goalId, '--state-file', '.loopx/state.md']);
    assert.equal(boot.status, 0, `${boot.stdout}\n${boot.stderr}`);
    const regAgent = runRealLoopx(['--format', 'json', 'configure-goal', '--goal-id', goalId, '--registered-agent', 'dev-agent', '--execute']);
    assert.equal(regAgent.status, 0, `${regAgent.stdout}\n${regAgent.stderr}`);

    const contractDraft = [
      `# Contract: ${feature}`, '',
      '- **Contract-Status**: DRAFT (Pending Approval)',
      `- **LoopX Goal**: \`${goalId}\``,
      '- **Spec Anchors**: `REQ-GOAL-PLANNING-1`, `REQ-TODO-TRACE-1`',
      `- **Scope**: ${feature}`,
      '- **Allowed Write Scope**: `lib/part-a.js`, `lib/part-b.js`',
      '- **Verification Plan**: npm run test',
      '- **依赖顺序**: Story-1 -> Story-2', '',
      '## AC 矩阵',
      '| AC | Story | 断言 |', '|---|---|---|',
      '| AC-1 | Story-1 | part-a behavior ok |',
      '| AC-2 | Story-2 | part-b behavior ok |', ''
    ].join('\n');
    const storiesText = '# Stories\n\n- Story-1: multi-phase story\n  - AC: AC-1\n- Story-2: second story\n  - AC: AC-2\n';
    const { contractPath } = h.writeCapsule(dir, feature, { contract: contractDraft, stories: storiesText });
    const spec = h.publishSpecPackage(dir, feature);
    const lockedSha = h.lockedShaFile(contractPath);
    const commentsFile = path.join(tmpDir, 'gh-comments.json');
    fs.writeFileSync(commentsFile, JSON.stringify([{ body: `<!-- loopx-flow:gate1-authorization:${feature}@${lockedSha} -->\ngate=1;mode=single_owner;contract_sha=${lockedSha};spec_commit=${spec.head};approver=canary-owner`, user: { login: 'canary-owner' } }]));
    const prJsonFile = path.join(tmpDir, 'gh-pr.json');
    const writePrSnapshot = (head) => fs.writeFileSync(prJsonFile, JSON.stringify({
      number: 101, state: 'OPEN', isDraft: true, url: 'https://example.test/pr/101',
      headRefOid: head, headRefName: h.currentBranch(dir), baseRefName: 'main'
    }));
    writePrSnapshot(spec.head);
    h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "canary-owner"; exit 0; fi
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "acme/${feature}"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "101"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then cat "${prJsonFile}"; exit 0; fi
if [[ "$1" == "api" && "$2" == "repos/acme/${feature}/issues/101/comments" ]]; then cat "${commentsFile}"; exit 0; fi
exit 0`);
    const approve = runRealFlow(['approve', 'contract', feature]);
    assert.equal(approve.status, 0, `approve contract failed:\n${approve.stdout}\n${approve.stderr}`);
    // task_repository 必须来自真实 HTTPS origin remote（publishSpecPackage 使用本地 bare remote）
    spawnSync('git', ['remote', 'set-url', 'origin', `https://github.com/acme/${feature}.git`], { cwd: dir, encoding: 'utf8' });
    spawnSync('git', ['add', '-A'], { cwd: dir });
    spawnSync('git', ['commit', '-qm', 'freeze contract'], { cwd: dir });
    writePrSnapshot(h.headSha(dir));

    // 隔离项目 registry 与真实宿主机/主仓 registry 快照
    const registryFiles = [regPath, hostGlobal, repoRegistry];
    const beforeRegs = registryFiles.map(fileSnap);
    const dry = runRealFlow(['todo', 'project', feature]);
    assert.equal(dry.status, 0, `todo project dry-run failed:\n${dry.stdout}\n${dry.stderr}`);
    const dryJson = JSON.parse(dry.stdout);
    assert.equal(dryJson.dry_run, true);
    assert.equal(dryJson.tasks.length, 2);
    const agentBefore = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'agent']).stdout);
    assert.equal((agentBefore.todos || []).length, 0, 'dry-run 零 agent Todo 写入');

    const exec1 = runRealFlow(['todo', 'project', feature, '--execute']);
    assert.equal(exec1.status, 0, `todo project execute failed:\n${exec1.stdout}\n${exec1.stderr}`);
    const out1 = JSON.parse(exec1.stdout);
    assert.equal(out1.executed, true);
    assert.equal(out1.task_domain, 'code');
    assert.equal(out1.task_repository, `git:github.com/acme/${feature}`);
    assert.equal(out1.tasks.length, 2);
    assert.equal(out1.gates.gate1.state, 'approved');
    assert.equal(out1.gates.gate2.state, 'open');

    // 真实读回 1：todo list agent
    const listAgent1 = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'agent']).stdout);
    assert.equal((listAgent1.todos || []).length, 2, JSON.stringify(listAgent1));
    for (const t of listAgent1.todos) {
      assert.equal(t.task_domain, 'code');
      assert.equal(t.task_repository, `git:github.com/acme/${feature}`);
      assert.ok(Array.isArray(t.required_write_scopes) && t.required_write_scopes.length > 0);
      assert.match(t.note || '', new RegExp(`^wf-task:${feature}:${out1.contract_sha12}:`));
      assert.match(t.text, /\[AC-[12]\]/);
    }
    // 真实读回 2：user_gate（Gate1 approved + Gate2 pending open）
    const listUser1 = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'user']).stdout);
    const gates1 = (listUser1.todos || []).filter((t) => t.task_class === 'user_gate');
    assert.equal(gates1.length, 2, JSON.stringify(listUser1));
    const g1 = gates1.find((t) => t.decision_scope && t.decision_scope.scope_key === out1.contract_sha);
    assert.ok(g1, 'Gate1 user_gate 必须存在');
    assert.equal(g1.decision_outcome, 'approve');
    const g2 = gates1.find((t) => t.decision_scope && t.decision_scope.scope_key === out1.gates.gate2.scope_key);
    assert.ok(g2, 'Gate2 user_gate 必须存在');
    assert.equal(g2.global_gate, true);
    assert.equal(g2.decision_outcome || null, null);
    assert.ok(String(g2.text).includes(`Gate2 release authorization: ${feature} PR #101`), String(g2.text));

    // 真实读回 3：status --include-task-graph 与 ACTIVE_GOAL_STATE.md
    const status = runRealLoopx(['--format', 'json', 'status', '--goal-id', goalId, '--include-task-graph']);
    assert.equal(status.status, 0, status.stderr);
    const statusJson = JSON.parse(status.stdout);
    assert.equal(statusJson.ok, true);
    const statusText = JSON.stringify(statusJson);
    assert.match(statusText, /AC-1/);
    assert.match(statusText, /Gate2 release authorization/);
    const stateFile = findStateFile(dir);
    assert.ok(stateFile, '必须找到 LoopX 渲染的 ACTIVE_GOAL_STATE.md');
    const stateContent1 = fs.readFileSync(stateFile, 'utf8');
    assert.match(stateContent1, /AC-1/);
    assert.match(stateContent1, /Gate2 release authorization/);
    assert.match(stateContent1, new RegExp(`git:github.com(?:/|%2F)acme(?:/|%2F)${feature}`));

    // 第二次执行：原生幂等重放，无新增、状态文件与 registry 不变
    const stateBefore2 = { agentCount: (listAgent1.todos || []).length, userCount: gates1.length, stateSha: fileSnap(stateFile).sha256 };
    const exec2 = runRealFlow(['todo', 'project', feature, '--execute']);
    assert.equal(exec2.status, 0, `second todo project execute failed:\n${exec2.stdout}\n${exec2.stderr}`);
    const out2 = JSON.parse(exec2.stdout);
    assert.equal(out2.tasks.length, 2);
    assert.equal(out2.plan_batch.attempted, false);
    const listAgent2 = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'agent']).stdout);
    const listUser2 = JSON.parse(runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'user']).stdout);
    assert.equal((listAgent2.todos || []).length, stateBefore2.agentCount, '第二次执行不得新增 agent Todo');
    assert.equal((listUser2.todos || []).filter((t) => t.task_class === 'user_gate').length, stateBefore2.userCount, '第二次执行不得新增 user_gate');
    assert.deepEqual((listAgent2.todos || []).map((t) => t.todo_id).sort(), (listAgent1.todos || []).map((t) => t.todo_id).sort());
    assert.equal(fileSnap(stateFile).sha256, stateBefore2.stateSha, '第二次 project-markdown 渲染色内容保持幂等');
    const afterRegs = registryFiles.map(fileSnap);
    assert.deepEqual(afterRegs, beforeRegs, '真实 registry 文件 SHA256/mtime/size 必须保持不变');
    assert.equal(fileSnap(repoRegistry) === null, repoRegistryBefore === null, '主仓不得新建 .loopx/registry.json');
    assert.equal(fileSnap(hostGlobal) === null, hostGlobalBefore === null, '宿主机 ~/.loopx 不得残留 registry');
    // 隔离沙箱内也只允许单一项目 registry
    const foundRegs = [];
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop();
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) { if (ent.name !== 'runtime' && ent.name !== '.git') stack.push(full); }
        else if (ent.name === 'registry.json' && !full.includes('/.loopx/runtime/')) foundRegs.push(full);
      }
    }
    assert.deepEqual(foundRegs, [regPath], '只允许唯一项目级 .loopx/registry.json');
  } finally {
    h.cleanup(dir);
  }
});
