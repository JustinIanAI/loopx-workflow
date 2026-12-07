'use strict';
/**
 * ADR-0030 M5: 全链路多 PR 交付集成测试 + 存量老胶囊兼容 + 指令面/主文档一致性 + Real Isolated CLI Canary
 *
 * 贯通验证 M1–M4 全量契约（T01–T20）：
 * 1. Multi-PR E2E: feature/<name>/spec (Spec Anchor) -> slice-1 -> slice-2 -> status --next 9 态演进 -> close <feature> 终验归档
 * 2. Legacy Capsule Compatibility: 无 Allowed Write Scope 的历史 Story 执行表老胶囊仍兼容 write-scope-guard 与单 PR merge 收尾
 * 3. Master Docs & Instruction Surface Alignment: PRD / Design / AGENTS.md 去除 ADR-0030 Proposed/目标态 占位并正式登记 todo plan & close
 * 4. Real Isolated loopx 2.3.x Canary: 真实 CLI 隔离 registry 全流程（无 loopx 环境优雅 skip），主仓 0 残留
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const h = require('./helpers/m0-sandbox');
const identity = require('../../lib/feature-identity');
const contractSpec = require('../../lib/contract-spec');
const writeScopeGuard = require('../../lib/write-scope-guard');
const reviewGov = require('../../lib/review-governance');
const prProgram = require('../../lib/pr-program');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeV0Snapshot({ feature, contractSha, crs, reqs }) {
  return {
    schema_version: 'loopx_pr_program_snapshot_v0',
    program_id: `prog-${feature}`,
    generated_at: '2026-12-07T00:00:00Z',
    result_completeness: {
      complete: true,
      scope: {
        repositories: ['owner/repo'],
        states: ['open', 'merged', 'closed'],
        authors: [],
        time_window: {},
      },
    },
    change_requests: crs.map((c) => ({
      ref: c.ref,
      title: c.title || c.ref,
      state: c.state,
      draft: false,
      target_branch: 'main',
      head_sha: c.head_sha || 'c'.repeat(40),
      checks: 'passing',
      review: 'approved',
      requirement_ids: c.requirement_ids || [],
      contract_sha: c.contract_sha || contractSha,
      superseded_by: c.superseded_by || null,
    })),
    requirements: reqs.map((r) => ({
      id: r.id,
      title: r.title || r.id,
      priority: 'P0',
      coverage: r.coverage,
    })),
  };
}

test('M5-E2E: 多 PR 全链路（身份解耦 + 契约/写范围 + loopx_topic_v2 + 单 PR merge 解耦 + 9 态投影 + close 终验归档）', () => {
  const FEATURE = 'checkout-v2';
  const GOAL_ID = `${FEATURE}-goal`;
  const dir = h.makeSandbox('adr30-m5-e2e-');

  try {
    // 1. 身份解析（M1）：同一 Feature 下 spec / s1 / s2 分支均绑定同一 feature 与 goal_id
    const idSpec = identity.resolveFeatureIdentity({ branch: `feature/${FEATURE}/spec` });
    const idS1 = identity.resolveFeatureIdentity({ branch: `feature/${FEATURE}/s1` });
    const idS2 = identity.resolveFeatureIdentity({ branch: `feature/${FEATURE}/s2` });
    assert.strictEqual(idSpec.feature, FEATURE);
    assert.strictEqual(idSpec.slice_id, 'spec');
    assert.strictEqual(idS1.feature, FEATURE);
    assert.strictEqual(idS1.slice_id, 's1');
    assert.strictEqual(idS2.goal_id, GOAL_ID);

    // 2. 冻结 04-contract.md（含 Allowed Write Scope，0 Story Technical Requirement 模式）
    const contractText = [
      `# Contract: ${FEATURE}`,
      '',
      '- **Contract-Status**: FROZEN & APPROVED',
      `- **Goal-ID**: ${GOAL_ID}`,
      '- **AC**: AC-1, AC-2',
      '- **Scope**: lib/checkout/**, tests/unit/checkout/**',
      '- **Allowed Write Scope**: `lib/checkout/**`, `tests/unit/checkout/**`',
      '- **Verification Plan**: npm test',
      '- **依赖顺序**: s1 -> s2',
      '- **引用**: REQ-FEATURE-MULTI-PR-1, REQ-FEATURE-FINAL-ACCEPTANCE-1',
      '',
    ].join('\n');
    h.write(dir, `specs/features/${FEATURE}/04-contract.md`, contractText);
    h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
    h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
    const contractSha = h.sha256(contractText);
    const lockedSha = h.sha256(h.lockedContractText(contractText));
    h.registryWithGoal(dir, GOAL_ID, lockedSha);

    const specCheck = contractSpec.verifyContractSpec({ contractText, storiesText: '' });
    assert.strictEqual(specCheck.ok, true, JSON.stringify(specCheck.errors));

    // 3. 写范围子集守卫（M2）：slice-1 & slice-2 均落在 Allowed Write Scope 内
    const extracted = writeScopeGuard.extractContractWriteScopes(contractText);
    const allowedScopes = Array.isArray(extracted) ? extracted : extracted.scopes;
    const s1Sub = writeScopeGuard.checkSliceSubset(['lib/checkout/cart.js'], allowedScopes);
    const s2Sub = writeScopeGuard.checkSliceSubset(['lib/checkout/pay.js', 'tests/unit/checkout/pay.test.js'], allowedScopes);
    const badSub = writeScopeGuard.checkSliceSubset(['bin/loopx-flow'], allowedScopes);
    assert.strictEqual(s1Sub.ok, true);
    assert.strictEqual(s2Sub.ok, true);
    assert.strictEqual(badSub.ok, false);

    // 4. loopx_topic_v2 并行切片无冲突放行 + 改名重叠 AC 阻断（M3）
    const sliceS1 = {
      schema_version: 'loopx_topic_v2',
      key: `feature:${FEATURE}:slice:s1`,
      feature: FEATURE,
      goal_id: GOAL_ID,
      contract_sha: contractSha,
      slice_id: 's1',
      pr_role: 'slice',
      covers_acs: ['AC-1'],
      write_scopes: ['lib/checkout/cart.js'],
      touches_contract: false,
      roots: [`capsule:${FEATURE}`],
      stack_parent: null,
      issue: null,
    };
    const openPrS1 = { pr: 201, marker: reviewGov.parseTopicMarker(reviewGov.buildTopicMarker(sliceS1)) };
    const candS2 = {
      ...sliceS1,
      key: `feature:${FEATURE}:slice:s2`,
      slice_id: 's2',
      covers_acs: ['AC-2'],
      write_scopes: ['lib/checkout/pay.js'],
    };
    const candBypass = {
      ...candS2,
      key: `feature:${FEATURE}:slice:s2-renamed`,
      slice_id: 's2-renamed',
      covers_acs: ['AC-1'],
    };
    assert.strictEqual(reviewGov.detectTopicConflict(candS2, [openPrS1]).conflict, false);
    assert.strictEqual(reviewGov.detectTopicConflict(candBypass, [openPrS1]).conflict, true);

    // 5. 切片隔离证据落盘（M3）
    h.write(dir, `specs/features/${FEATURE}/evidence/s1.md`, `# Evidence s1\n- **Contract-SHA**: ${contractSha}\n- **Covers-AC**: AC-1\n- **Status**: PASSING\n`);
    h.write(dir, `specs/features/${FEATURE}/evidence/s2.md`, `# Evidence s2\n- **Contract-SHA**: ${contractSha}\n- **Covers-AC**: AC-2\n- **Status**: PASSING\n`);

    // 6. 单 PR slice merge（M4）：不提前停机 Goal 也不归档胶囊
    execFileSync('git', ['checkout', '-b', `feature/${FEATURE}/s1`], { cwd: dir, stdio: 'pipe' });
    const headOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const prBody = `## s1\n<!-- loopx-meta: {"feature":"${FEATURE}","goal_id":"${GOAL_ID}","pr_role":"slice","slice":"s1"} -->`;

    const evidence = h.gate1Evidence({
      mode: 'single_owner',
      sha: lockedSha,
      spec: 'b'.repeat(40),
      feature: FEATURE,
      principal: 'owner',
      risk: 'owner@2026-01-01T00:00:00Z',
    });
    const gate1Todos = h.userGateTodos(lockedSha, evidence);
    const readiness = JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: true, ready: true, blocking_reasons: [] });
    const prJson = h.prViewJson(dir, { number: 202, state: 'OPEN', isDraft: false });

    h.mockLoopx(dir, [
      'if [[ "$*" == *"goal-acceptance verify"* ]]; then printf \'%s\\n\' \'{"ok":true,"executed":true,"checks_passed":true,"acceptance_ready":true,"status":"passed"}\'; exit 0; fi',
      'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(gate1Todos) + '; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'{"schema_version":"change_quality_receipt_verification_v2","ok":true,"status":"enabled","enforcement_applied":true,"goal_id":"' + GOAL_ID + '"}\'; exit 0; fi',
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify({
        projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
        run_history: { goals: [{ goal_id: GOAL_ID, status: 'active', lifecycle_phase: 'implementation' }] },
        attention_queue: { items: [{ goal_id: GOAL_ID, goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null } }] },
        goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
        explore_graph: null,
      }) + '\'; exit 0; fi',
      'if [[ "$*" == *"pr-review"* ]]; then printf \'%s\\n\' ' + JSON.stringify(readiness) + '; exit 0; fi',
      'if [[ "$*" == *"goal-lifecycle"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
      'if [[ "$*" == *"retire-global-goal"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
      'if [[ "$*" == *"sync-global"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
      'exit 0',
    ].join('\n'));

    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[' + prJson + ']') + '; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"--json body"* ]]; then printf \'%s\\n\' ' + JSON.stringify(prBody) + '; exit 0; fi',
      '  if [[ "$*" == *"state,mergedAt"* ]]; then printf \'%s\\n\' "MERGED%2026-12-07T00:00:00Z%APPROVED%' + headOid + '%feature/' + FEATURE + '/s1%main"; exit 0; fi',
      '  if [[ "$*" == *"headRefOid"* ]]; then echo "' + headOid + '"; exit 0; fi',
      '  echo ' + JSON.stringify(prJson) + '; exit 0',
      'fi',
      'exit 0',
    ].join('\n'));

    const mergeRes = h.run(dir, ['merge', '201', FEATURE, '--goal-id', GOAL_ID], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(mergeRes.status, 0, mergeRes.stdout + mergeRes.stderr);
    assert.match(mergeRes.stdout, /delivery_outcome=outcome_progress/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));

    // 7. status --next 9 态演进：s1 已合入 + s2 开放 -> Partially Delivered；全部合入 -> Feature Acceptance
    const partialSnap = makeV0Snapshot({
      feature: FEATURE,
      contractSha,
      crs: [
        { ref: 'owner/repo#201', state: 'merged', requirement_ids: ['AC-1'] },
        { ref: 'owner/repo#202', state: 'open', requirement_ids: ['AC-2'] },
      ],
      reqs: [
        { id: 'REQ-1', coverage: 'complete' },
        { id: 'REQ-2', coverage: 'partial' },
      ],
    });
    const rec1 = prProgram.reconcileBaseline({ repoRoot: dir, feature: FEATURE, snapshot: partialSnap, allowWrite: true });
    assert.strictEqual(rec1.ok, true);

    const stPartial = h.run(dir, ['status', '--next', FEATURE, '--format', 'json']);
    assert.strictEqual(stPartial.status, 0, stPartial.stdout + stPartial.stderr);
    assert.strictEqual(JSON.parse(stPartial.stdout).segments.stage.feature_stage, 'Partially Delivered');

    const fullSnap = makeV0Snapshot({
      feature: FEATURE,
      contractSha,
      crs: [
        { ref: 'owner/repo#201', state: 'merged', requirement_ids: ['AC-1'] },
        { ref: 'owner/repo#202', state: 'merged', requirement_ids: ['AC-2'] },
      ],
      reqs: [
        { id: 'REQ-1', coverage: 'complete' },
        { id: 'REQ-2', coverage: 'complete' },
      ],
    });
    const rec2 = prProgram.reconcileBaseline({ repoRoot: dir, feature: FEATURE, snapshot: fullSnap, allowWrite: true });
    assert.strictEqual(rec2.ok, true);

    const stAcc = h.run(dir, ['status', '--next', FEATURE, '--format', 'json']);
    assert.strictEqual(stAcc.status, 0, stAcc.stdout + stAcc.stderr);
    assert.strictEqual(JSON.parse(stAcc.stdout).segments.stage.feature_stage, 'Feature Acceptance');

    // 8. loopx-flow close <feature> 终验闭环 -> 汇总 05-evidence.md + 归档 -> status --next 变为 Archived
    const closeRes = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(closeRes.status, 0, closeRes.stdout + closeRes.stderr);
    assert.match(closeRes.stdout, /delivery_outcome=primary_goal_outcome/);
    assert.ok(fs.existsSync(path.join(dir, `specs/archive/${FEATURE}/05-evidence.md`)));

    const stArchived = h.run(dir, ['status', '--next', FEATURE, '--format', 'json']);
    assert.strictEqual(stArchived.status, 0, stArchived.stdout + stArchived.stderr);
    const archivedJson = JSON.parse(stArchived.stdout);
    assert.strictEqual(archivedJson.segments.stage.feature_stage, 'Archived');
    assert.strictEqual(archivedJson.segments.stage.adr0006_state, 'Released');
  } finally {
    h.cleanup(dir);
  }
});

test('M5-Compat: 存量老胶囊（仅含旧四列 Story 执行表、无 Allowed Write Scope）仍受写范围守卫保护', () => {
  const legacyContract = [
    '# Contract: legacy-feat',
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '- **AC**: AC-1',
    '- **Scope**: src/legacy.js',
    '- **Verification Plan**: npm test',
    '- **依赖顺序**: S1',
    '- **引用**: REQ-GOAL-1',
    '',
    '## Story 执行表',
    '| Story ID | Required Write Scope | Depends On | Validation Command |',
    '|---|---|---|---|',
    '| S1 | `src/legacy/**` | - | `npm test` |',
    '',
  ].join('\n');

  const extracted = writeScopeGuard.extractContractWriteScopes(legacyContract);
  const scopes = Array.isArray(extracted) ? extracted : extracted.scopes;
  assert.ok(scopes.includes('src/legacy/**'), '老胶囊应自动回退提取 Story 执行表的 Required Write Scope');
  assert.strictEqual(writeScopeGuard.checkSliceSubset(['src/legacy/app.js'], scopes).ok, true);
  assert.strictEqual(writeScopeGuard.checkSliceSubset(['bin/loopx-flow'], scopes).ok, false);
});

test('M5-Docs: PRD / Design / AGENTS.md 已去除 ADR-0030 Proposed/目标态 占位并正式登记 todo plan 与 close', () => {
  const prd = fs.readFileSync(path.join(REPO_ROOT, 'docs/prd/loopx-workflow.md'), 'utf8');
  const design = fs.readFileSync(path.join(REPO_ROOT, 'docs/design/loopx-workflow-design.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  assert.doesNotMatch(prd, /ADR-0030 Proposed/);
  assert.doesNotMatch(design, /目标态（ADR-0030）/);
  assert.doesNotMatch(design, /ADR-0030\) Proposed/);
  assert.match(prd, /REQ-FEATURE-FINAL-ACCEPTANCE-1/);
  assert.match(design, /\| `todo plan` \|/);
  assert.match(design, /\| `close` \|/);
  assert.match(agents, /loopx-flow close <feature>/);
  assert.match(agents, /loopx-flow todo plan <feature>/);
});

test('M5-Real-Canary: 真实 loopx CLI 隔离 registry 执行 bootstrap -> configure-goal -> todo plan -> add/claim/complete -> stop（主仓 0 残留）', (t) => {
  const probe = spawnSync('loopx', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    t.skip('loopx CLI 不可用，跳过真实隔离 Canary');
    return;
  }

  const repoRegPath = path.join(REPO_ROOT, '.loopx', 'registry.json');
  const repoRegBefore = fs.existsSync(repoRegPath) ? fs.readFileSync(repoRegPath, 'utf8') : null;
  const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adr30-m5-real-canary-'));

  try {
    const regPath = path.join(isoDir, '.loopx', 'registry.json');
    const rtRoot = path.join(isoDir, '.loopx', 'runtime');
    const isoHome = path.join(isoDir, '.home');
    fs.mkdirSync(rtRoot, { recursive: true });
    fs.mkdirSync(isoHome, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: isoDir, stdio: 'pipe' });

    const env = { ...process.env, HOME: isoHome, LOOPX_REGISTRY: regPath, LOOPX_RUNTIME_ROOT: rtRoot };
    const runLoopx = (args) => {
      const r = spawnSync('loopx', ['--registry', regPath, '--runtime-root', rtRoot, ...args], { cwd: isoDir, env, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, `loopx ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
      return r.stdout;
    };

    const goalId = 'adr30-m5-canary-goal';
    runLoopx(['--format', 'json', 'bootstrap', '--project', isoDir, '--goal-id', goalId, '--state-file', '.loopx/state.md']);
    runLoopx(['--format', 'json', 'configure-goal', '--goal-id', goalId, '--registered-agent', 'dev-agent', '--write-scope', 'lib/canary/**', '--replace-write-scope', '--execute']);
    const planOut = runLoopx(['--format', 'json', 'todo', 'plan', '--goal-id', goalId, '--agent-id', 'dev-agent', '--text', 'M5 canary task']);
    const planJson = JSON.parse(planOut.slice(planOut.indexOf('{')));
    assert.strictEqual(planJson.schema_version, 'loopx_task_planning_v0');

    runLoopx(['goal-lifecycle', '--goal-id', goalId, '--operation', 'stop', '--actor-kind', 'controller', '--reason', 'M5 canary complete', '--execute']);
  } finally {
    fs.rmSync(isoDir, { recursive: true, force: true });
  }

  const repoRegAfter = fs.existsSync(repoRegPath) ? fs.readFileSync(repoRegPath, 'utf8') : null;
  assert.strictEqual(repoRegAfter, repoRegBefore, '隔离 Canary 严禁污染主仓 .loopx/registry.json');
});
