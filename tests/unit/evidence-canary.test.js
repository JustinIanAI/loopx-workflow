'use strict';
/**
 * AC-10 / TR-7 Real Isolated Completeness Canary (LoopX 2.4.2 CLI, no mock LoopX).
 * Full chain: Goal metadata + native Todo/user_gate + six native authority-source
 * artifacts, read back via status/todo/authority-sources and canonical registry,
 * idempotent second projection, isolated registry and untouched real registries.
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
    path.join(dir, `.loopx/goals/slice3-canary-goal/ACTIVE_GOAL_STATE.md`),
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

function parseJsonStdout(r, label) {
  try { return JSON.parse(r.stdout); } catch (_) {
    assert.fail(`${label} stdout 不是 JSON:\n${r.stdout}\n${r.stderr}`);
  }
}

test('AC-10（Real Isolated CLI Canary）：Goal + Todo/user_gate + 六类原生 authority-sources 全链路幂等', {
  skip: !realLoopx ? '本机未安装真实 loopx CLI，跳过 Real Canary' : false,
}, () => {
  const hostGlobal = path.join(os.homedir(), '.loopx/registry.global.json');
  const repoRegistry = path.join(PROJECT_ROOT, '.loopx/registry.json');
  const realProjectRegistry = path.join(os.homedir(), '.loopx-2.4/loopx-workflow-dev.registry.json');
  const externalRegs = [hostGlobal, repoRegistry, realProjectRegistry];
  const externalBefore = externalRegs.map(fileSnap);

  const dir = h.makeSandbox('m3-slice3-real-canary-');
  const runtimeRoot = path.join(dir, '.loopx/runtime');
  const regPath = path.join(dir, '.loopx/registry.json');
  const tmpDir = path.join(dir, '.loopx/tmp');
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const feature = 'slice3-canary';
  const goalId = 'slice3-canary-goal';
  const displayName = 'Slice 3 Completeness Canary';
  const realEnv = {
    ...process.env,
    PATH: `${path.dirname(realLoopx)}:${path.join(dir, '.mockbin')}:${process.env.PATH || ''}`,
    HOME: path.join(dir, '.home'),
    LOOPX_REGISTRY: regPath,
    LOOPX_RUNTIME_ROOT: runtimeRoot,
    LOOPX_TMP_DIR: tmpDir,
    LOOPX_BIN: realLoopx,
    LOOPX_AGENT_ID: 'dev-agent',
  };
  const runRealLoopx = (args) => spawnSync(
    realLoopx, ['--registry', regPath, '--runtime-root', runtimeRoot, ...args],
    { cwd: dir, encoding: 'utf8', timeout: 30000, env: realEnv },
  );
  const runRealFlow = (args) => spawnSync(
    FLOW_BIN, ['--registry', regPath, ...args],
    { cwd: dir, encoding: 'utf8', timeout: 120000, env: realEnv },
  );
  try {
    h.writeConfig(dir, 'single_owner', { accepted_by: 'canary-owner', accepted_at: '2026-12-04T00:00:00Z' });
    const boot = runRealLoopx([
      '--format', 'json', 'bootstrap', '--project', dir, '--goal-id', goalId,
      '--display-name', displayName, '--state-file', '.loopx/state.md', '--no-global-sync',
    ]);
    assert.equal(boot.status, 0, `${boot.stdout}\n${boot.stderr}`);
    const regAgent = runRealLoopx([
      '--format', 'json', 'configure-goal', '--goal-id', goalId, '--registered-agent', 'dev-agent', '--execute',
    ]);
    assert.equal(regAgent.status, 0, `${regAgent.stdout}\n${regAgent.stderr}`);

    const contractDraft = [
      `# Contract: ${feature}`, '',
      '- **Contract-Status**: DRAFT (Pending Approval)',
      `- **LoopX Goal**: \`${goalId}\``,
      '- **Spec Anchors**: `REQ-EVIDENCE-1`, `REQ-EVIDENCE-FRESH-1`',
      `- **Scope**: ${feature}`,
      '- **Allowed Write Scope**: `lib/part-a.js`, `lib/part-b.js`',
      '- **Verification Plan**: npm run test',
      '- **依赖顺序**: Story-1 -> Story-2', '',
      '## AC 矩阵',
      '| AC | Story | 断言 |', '|---|---|---|',
      '| AC-1 | Story-1 | part-a behavior ok |',
      '| AC-2 | Story-2 | part-b behavior ok |', '',
    ].join('\n');
    const storiesText = '# Stories\n\n- Story-1: multi-phase story\n  - AC: AC-1\n- Story-2: second story\n  - AC: AC-2\n';
    const { contractPath } = h.writeCapsule(dir, feature, { contract: contractDraft, stories: storiesText });
    const prdBody = '# PRD Slice 3 Canary\n\nUNIQUE_PRD_BODY_DO_NOT_COPY\n';
    const designBody = '# Design Slice 3 Canary\n\nUNIQUE_DESIGN_BODY_DO_NOT_COPY\n';
    h.write(dir, `specs/features/${feature}/00-prd.md`, prdBody);
    h.write(dir, `specs/features/${feature}/02-design.md`, designBody);
    const spec = h.publishSpecPackage(dir, feature);
    const lockedSha = h.lockedShaFile(contractPath);
    const commentsFile = path.join(tmpDir, 'gh-comments.json');
    fs.writeFileSync(commentsFile, JSON.stringify([{
      body: `<!-- loopx-flow:gate1-authorization:${feature}@${lockedSha} -->\n`
        + `gate=1;mode=single_owner;contract_sha=${lockedSha};spec_commit=${spec.head};approver=canary-owner`,
      user: { login: 'canary-owner' },
    }]));
    const prJsonFile = path.join(tmpDir, 'gh-pr.json');
    const writePrSnapshot = (head, draft = false) => fs.writeFileSync(prJsonFile, JSON.stringify({
      number: 101, state: 'OPEN', isDraft: draft,
      url: `https://example.test/acme/${feature}/pull/101`,
      headRefOid: head, headRefName: h.currentBranch(dir), baseRefName: 'main',
    }));
    writePrSnapshot(spec.head, true);
    h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "canary-owner"; exit 0; fi
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "acme/${feature}"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "101"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then cat "${prJsonFile}"; exit 0; fi
if [[ "$1" == "api" && "$2" == "repos/acme/${feature}/issues/101/comments" ]]; then cat "${commentsFile}"; exit 0; fi
exit 0`);

    const approve = runRealFlow(['approve', 'contract', feature]);
    assert.equal(approve.status, 0, `approve contract failed:\n${approve.stdout}\n${approve.stderr}`);
    spawnSync('git', ['remote', 'set-url', 'origin', `https://github.com/acme/${feature}.git`], { cwd: dir, encoding: 'utf8' });
    spawnSync('git', ['add', '-A'], { cwd: dir });
    spawnSync('git', ['commit', '-qm', 'freeze contract'], { cwd: dir });
    const head = h.headSha(dir).toLowerCase();
    writePrSnapshot(head, false);
    const evidenceBody = `# Evidence\n\n- **Status**: current\n- **Head**: ${head}\nUNIQUE_EVIDENCE_BODY_DO_NOT_COPY\n`;
    h.write(dir, `specs/features/${feature}/05-evidence.md`, evidenceBody);
    const receiptFile = path.join(dir, '.loopx/state/gate-results.json');
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    const treeOid = String(spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: dir, encoding: 'utf8' }).stdout || '').trim();
    fs.writeFileSync(receiptFile, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0', head, tree_oid: treeOid,
      gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({ name, status: 'passed', exit_code: 0 })),
    }, null, 2));
    const reviewDir = path.join(dir, '.loopx/cache/reviews');
    fs.mkdirSync(reviewDir, { recursive: true });
    const reviewBody = 'UNIQUE_REVIEW_BODY_DO_NOT_COPY';
    fs.writeFileSync(path.join(reviewDir, `101@${head}.json`), JSON.stringify({
      schema_version: 'loopx_flow_review_cache_v1', pr: 101, head_oid: head,
      reviewed_at: '2026-12-04T00:00:00Z', verdict: 'APPROVE',
      findings: [], review_body: reviewBody, native_check: { ok: true },
      result_payload: { verdict: 'APPROVE', review_body: reviewBody },
    }, null, 2));

    // Slice 2 native Todo/user_gate projection (full chain requirement)
    const todoDry = runRealFlow(['todo', 'project', feature]);
    assert.equal(todoDry.status, 0, `${todoDry.stdout}\n${todoDry.stderr}`);
    const todoExec1 = runRealFlow(['todo', 'project', feature, '--execute']);
    assert.equal(todoExec1.status, 0, `${todoExec1.stdout}\n${todoExec1.stderr}`);
    const todoOut1 = parseJsonStdout(todoExec1, 'todo project #1');
    assert.equal(todoOut1.executed, true);
    assert.equal(todoOut1.tasks.length, 2);
    assert.equal(todoOut1.gates.gate1.state, 'approved');
    assert.equal(todoOut1.gates.gate2.state, 'open');

    const sourceList0 = parseJsonStdout(
      runRealLoopx(['--format', 'json', 'authority-sources', '--goal-id', goalId, '--limit', '100']),
      'authority-sources before attach',
    );
    const beforeAttach = fileSnap(regPath);
    const dry = runRealFlow(['evidence', 'attach', feature, '--pr', '101']);
    assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
    const dryOut = parseJsonStdout(dry, 'evidence attach dry-run');
    assert.equal(dryOut.dry_run, true);
    assert.equal(dryOut.executed, false);
    assert.ok(dryOut.planned_changes >= 1);
    assert.deepEqual(fileSnap(regPath), beforeAttach, 'dry-run 必须零写入 registry');
    const sourceListAfterDry = parseJsonStdout(
      runRealLoopx(['--format', 'json', 'authority-sources', '--goal-id', goalId, '--limit', '100']),
      'authority-sources after dry-run',
    );
    assert.equal((sourceListAfterDry.sources || []).length, (sourceList0.sources || []).length);

    const exec1 = runRealFlow(['evidence', 'attach', feature, '--pr', '101', '--execute']);
    assert.equal(exec1.status, 0, `evidence attach execute failed:\n${exec1.stdout}\n${exec1.stderr}`);
    const out1 = parseJsonStdout(exec1, 'evidence attach #1');
    assert.equal(out1.executed, true);
    assert.equal(out1.dry_run, false);
    assert.equal(out1.changed, true);
    assert.equal(out1.artifacts.length, 6, JSON.stringify(out1.artifacts));
    const byId = Object.fromEntries(out1.artifacts.map((a) => [a.source_id, a]));
    const ids = [
      `wf.${feature}.prd`, `wf.${feature}.design`, `wf.${feature}.contract`,
      `wf.${feature}.evidence.full`, `wf.${feature}.pr.101`,
      `wf.${feature}.review.101.${head.slice(0, 12)}`,
    ].sort();
    assert.deepEqual(Object.keys(byId).sort(), ids);
    const sourceIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
    for (const a of out1.artifacts) {
      assert.match(a.source_id, sourceIdPattern, a.source_id);
      assert.equal(a.logical_source_id, `wf:${feature}:${a.source_id.slice(`wf.${feature}.`.length).replace(/\./g, ':')}`);
    }
    assert.equal(byId[`wf.${feature}.prd`].role, 'workflow_prd');
    assert.equal(byId[`wf.${feature}.design`].role, 'workflow_design');
    assert.equal(byId[`wf.${feature}.contract`].revision, lockedSha);
    const evidenceSha = h.sha256(fs.readFileSync(path.join(dir, `specs/features/${feature}/05-evidence.md`), 'utf8'));
    assert.equal(byId[`wf.${feature}.evidence.full`].revision, `${head}:${evidenceSha}`);
    assert.equal(byId[`wf.${feature}.pr.101`].revision, head);
    assert.equal(byId[`wf.${feature}.review.101.${head.slice(0, 12)}`].revision, `${head.slice(0, 12)}:APPROVE`);
    for (const a of out1.artifacts) assert.equal(a.freshness, 'current', JSON.stringify(a));

    // Real readback 1: authority-sources CLI
    const srcRes = runRealLoopx(['--format', 'json', 'authority-sources', '--goal-id', goalId, '--limit', '100']);
    assert.equal(srcRes.status, 0, srcRes.stderr);
    const srcJson = parseJsonStdout(srcRes, 'authority-sources readback');
    assert.equal((srcJson.sources || []).length, 6, JSON.stringify(srcJson));
    const cliById = Object.fromEntries(srcJson.sources.map((s) => [s.id, s]));
    for (const id of ids) {
      assert.match(id, sourceIdPattern, `规范点号 source-id: ${id}`);
      assert.ok(cliById[id], `authority-sources 缺少 ${id}`);
      assert.equal(cliById[id].freshness, 'current', id);
      assert.equal(cliById[id].source_ref_redacted, true, id);
      assert.match(cliById[id].source_ref_sha256 || '', /^[0-9a-f]{64}$/, id);
    }

    // Real readback 2: canonical project registry JSON
    const regJson = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    const goal = (regJson.goals || []).find((g) => g && (g.id || g.goal_id) === goalId);
    assert.ok(goal, '隔离 registry 缺少 Goal');
    assert.equal(goal.display_name, displayName);
    assert.equal(goal.state_file, '.loopx/state.md');
    assert.equal(fs.realpathSync(goal.repo), fs.realpathSync(dir));
    assert.ok(goal.coordination && Array.isArray(goal.coordination.registered_agents)
      && goal.coordination.registered_agents.includes('dev-agent'), JSON.stringify(goal.coordination));
    assert.ok(goal.coordination.storage_target, 'Goal storage_target 元数据缺失');
    const materials = (goal.authority_registry && Array.isArray(goal.authority_registry.project_materials))
      ? goal.authority_registry.project_materials
      : (Array.isArray(goal.authority_sources) ? goal.authority_sources : []);
    assert.equal(materials.length, 6, JSON.stringify(goal.authority_registry || goal.authority_sources));
    const matIds = materials.map((m) => String(m.id || m.source_id || '')).sort();
    assert.deepEqual(matIds, ids);
    const regText = fs.readFileSync(regPath, 'utf8');
    for (const raw of [
      `specs/features/${feature}/00-prd.md`, `specs/features/${feature}/02-design.md`,
      `specs/features/${feature}/04-contract.md`, `specs/features/${feature}/05-evidence.md`,
      `https://example.test/acme/${feature}/pull/101`, `.loopx/cache/reviews/101@${head}.json`,
      'UNIQUE_PRD_BODY_DO_NOT_COPY', 'UNIQUE_DESIGN_BODY_DO_NOT_COPY',
      'UNIQUE_EVIDENCE_BODY_DO_NOT_COPY', 'UNIQUE_REVIEW_BODY_DO_NOT_COPY',
    ]) {
      assert.equal(regText.includes(raw), false, `registry 不得包含原始引用/正文: ${raw}`);
    }

    // Real readback 3: status --include-task-graph, todo list, ACTIVE_GOAL_STATE.md
    const listAgent = parseJsonStdout(
      runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'agent']),
      'todo list agent',
    );
    assert.equal((listAgent.todos || []).length, 2, JSON.stringify(listAgent));
    for (const t of listAgent.todos) {
      assert.match(t.note || '', new RegExp(`^wf-task:${feature}:`));
      assert.match(t.text, /\[AC-[12]\]/);
    }
    const listUser = parseJsonStdout(
      runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'user']),
      'todo list user',
    );
    const gates = (listUser.todos || []).filter((t) => t.task_class === 'user_gate');
    assert.equal(gates.length, 2, JSON.stringify(listUser));
    const gate2 = gates.find((t) => String(t.text).includes(`Gate2 release authorization: ${feature} PR #101`));
    assert.ok(gate2, 'Gate2 user_gate 缺失');
    assert.equal(gate2.decision_outcome || null, null);
    const statusRes = runRealLoopx(['--format', 'json', 'status', '--goal-id', goalId, '--include-task-graph']);
    assert.equal(statusRes.status, 0, statusRes.stderr);
    const statusJson = parseJsonStdout(statusRes, 'status readback');
    assert.equal(statusJson.ok, true);
    const statusText = JSON.stringify(statusJson);
    assert.match(statusText, /AC-1/);
    assert.match(statusText, /Gate2 release authorization/);
    const stateFile = findStateFile(dir);
    assert.ok(stateFile, '必须找到 LoopX 渲染的 ACTIVE_GOAL_STATE.md');
    const stateContent1 = fs.readFileSync(stateFile, 'utf8');
    assert.match(stateContent1, /AC-1/);
    assert.match(stateContent1, /Gate2 release authorization/);

    // Second projection: idempotent, no duplicate todos/sources, registry bytes unchanged after attach replay
    const stateShaBefore = fileSnap(stateFile).sha256;
    const regAfterFirst = fileSnap(regPath);
    const todoExec2 = runRealFlow(['todo', 'project', feature, '--execute']);
    assert.equal(todoExec2.status, 0, `${todoExec2.stdout}\n${todoExec2.stderr}`);
    const todoOut2 = parseJsonStdout(todoExec2, 'todo project #2');
    assert.equal(todoOut2.plan_batch.attempted, false);
    const listAgent2 = parseJsonStdout(
      runRealLoopx(['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'agent']),
      'todo list agent #2',
    );
    assert.equal((listAgent2.todos || []).length, 2);
    assert.deepEqual((listAgent2.todos || []).map((t) => t.todo_id).sort(), (listAgent.todos || []).map((t) => t.todo_id).sort());
    assert.equal(fileSnap(stateFile).sha256, stateShaBefore, '重复投影不得重写状态文件内容');
    const attachExec2 = runRealFlow(['evidence', 'attach', feature, '--pr', '101', '--execute']);
    assert.equal(attachExec2.status, 0, `${attachExec2.stdout}\n${attachExec2.stderr}`);
    const out2 = parseJsonStdout(attachExec2, 'evidence attach #2');
    assert.equal(out2.executed, true);
    assert.equal(out2.changed, false);
    assert.equal(out2.planned_changes, 0);
    assert.deepEqual(fileSnap(regPath), regAfterFirst, '重复 evidence attach 不得改写 registry');
    const srcRes2 = parseJsonStdout(
      runRealLoopx(['--format', 'json', 'authority-sources', '--goal-id', goalId, '--limit', '100']),
      'authority-sources #2',
    );
    assert.equal((srcRes2.sources || []).length, 6);

    // Isolation: only one registry in temp worktree; external registries untouched
    const foundRegs = [];
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop();
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) { if (!['runtime', '.git'].includes(ent.name)) stack.push(full); }
        else if (ent.name === 'registry.json' && !full.includes('/.loopx/runtime/')) foundRegs.push(full);
      }
    }
    assert.deepEqual(foundRegs, [regPath], '只允许唯一隔离项目级 .loopx/registry.json');
    assert.deepEqual(externalRegs.map(fileSnap), externalBefore, '真实/全局 registry 不得被触碰');
    const stateFiles = [];
    const walkState = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walkState(full);
        else if (/ACTIVE_GOAL_STATE\.md$|^state\.md$/.test(ent.name)) stateFiles.push(full);
      }
    };
    for (const root of [dir]) walkState(root);
    assert.ok(stateFiles.length >= 1);
  } finally {
    h.cleanup(dir);
  }
});
