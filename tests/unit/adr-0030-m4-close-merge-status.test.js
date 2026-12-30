'use strict';
/**
 * ADR-0030 M4: 单 PR 合入解耦 + loopx-flow close 终验闭环 + status --next 9 态推导
 *
 * 覆盖验证矩阵：
 * - T08: Todo 全 done 但 goal-acceptance verify --execute 未过 → close 拒签
 * - T13: 多 PR Feature（slice / spec_anchor）merge 仅合入该 PR，不提前停机/归档；--close-feature 可显式覆盖
 * - T15: PR Program 快照含 open PR 或未 supersede 的 closed PR → close 拒签
 * - T16: 全部 PR 已合入但 REQ coverage=partial → close 拒签
 * - T17: Contract v1 -> v2 按 AC 影响面保鲜（未受影响 AC 有效，受影响 AC 过期 → 拒签；补证绑定新 SHA 后放行）
 * - T18: 全部 8 项终验通过 → close 执行 goal-acceptance verify --execute、汇总 05-evidence.md、停机/退役/归档
 * - T19: 终验补偿中断（sync-global 首次失败、二次成功）→ 重跑 close 幂等续跑完成闭环
 * - 9-State: ADR-0030 决策 12 九态只读推导 + ADR-0006 五态映射 + status --next JSON 投影集成
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const closeout = require('../../lib/feature-closeout');
const statusNext = require('../../lib/workflows/status-next');

const FEATURE = 'multi-pay';
const GOAL_ID = `${FEATURE}-goal`;

function frozenContract(extraLines = []) {
  return [
    `# Contract: ${FEATURE}`,
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    `- **Goal-ID**: ${GOAL_ID}`,
    '- **AC**: AC-1, AC-2',
    '- **Scope**: lib/pay.js, tests/unit/pay.test.js',
    '- **Verification Plan**: npm test',
    '- **依赖顺序**: slice-1 -> slice-2',
    '- **引用**: REQ-PAY-1, REQ-PAY-2',
    ...extraLines,
    '',
  ].join('\n');
}

function writeSliceEvidence(dir, sliceId, contractSha, acs) {
  h.write(dir, `specs/features/${FEATURE}/evidence/${sliceId}.md`, [
    `# Slice Evidence: ${sliceId}`,
    '',
    `- **Feature**: ${FEATURE}`,
    `- **Slice**: ${sliceId}`,
    `- **Contract-SHA**: ${contractSha}`,
    `- **Covers-AC**: ${acs.join(', ')}`,
    '- **Status**: PASSING',
    '',
    'Four Gates: PASSING',
    '',
  ].join('\n'));
}

function makeProgramSnapshot({ contractSha, prs, requirements }) {
  return {
    schema_version: 'loopx_pr_program_snapshot_v0',
    program_id: `prog-${FEATURE}`,
    generated_at: '2026-01-02T00:00:00Z',
    result_completeness: {
      complete: true,
      scope: {
        repositories: ['owner/repo'],
        states: ['open', 'merged', 'closed'],
        authors: [],
        time_window: {},
      },
    },
    change_requests: prs.map((p) => ({
      ref: p.ref || `owner/repo#${p.number}`,
      title: p.title || `PR #${p.number}`,
      state: p.state,
      draft: Boolean(p.draft),
      target_branch: p.target_branch || 'main',
      head_sha: p.head_sha || 'b'.repeat(40),
      checks: p.checks || 'passing',
      review: p.review || 'approved',
      requirement_ids: p.covers_ac || p.requirement_ids || [],
      contract_sha: p.contract_sha || contractSha,
      superseded_by: p.superseded_by || null,
    })),
    requirements: requirements.map((r) => ({
      id: r.id,
      title: r.title || r.id,
      priority: r.priority || 'P0',
      coverage: r.coverage,
    })),
  };
}

function setupCloseSandbox({
  contractExtra = [],
  snapshot = null,
  todos = [],
  acceptance = { ok: true, executed: true, checks_passed: true, acceptance_ready: true, status: 'applied' },
  syncFailOnce = false,
  skipSliceEvidence = false,
} = {}) {
  const dir = h.makeSandbox('adr30-m4-close-');
  const body = frozenContract(contractExtra);
  h.write(dir, `specs/features/${FEATURE}/04-contract.md`, body);
  h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
  h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });

  const contractSha = h.sha256(body);
  h.registryWithGoal(dir, GOAL_ID, contractSha);

  if (!skipSliceEvidence) {
    writeSliceEvidence(dir, 's1', contractSha, ['AC-1']);
    writeSliceEvidence(dir, 's2', contractSha, ['AC-2']);
  }

  let snapshotPath = '';
  if (snapshot) {
    const resolved = typeof snapshot === 'function' ? snapshot(contractSha) : snapshot;
    snapshotPath = path.join(dir, 'pr-program-snapshot.json');
    fs.writeFileSync(snapshotPath, JSON.stringify(resolved, null, 2));
  }

  const syncFlag = path.join(dir, 'sync-failed-once.flag');
  const stopFlag = path.join(dir, 'goal-stopped.flag');

  const loopxScript = [
    'if [[ "$*" == *"goal-acceptance verify"* ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify(acceptance)) + '; exit 0; fi',
    'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify({ projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }, todos })) + '; exit 0; fi',
    'if [[ "$*" == *"goal-lifecycle"* ]]; then',
    `  if [[ -f "${stopFlag}" ]]; then echo "already stopped"; exit 1; fi`,
    `  touch "${stopFlag}"; echo '{"ok":true}'; exit 0`,
    'fi',
    'if [[ "$*" == *"retire-global-goal"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'if [[ "$*" == *"sync-global"* ]]; then',
    syncFailOnce
      ? `  if [[ ! -f "${syncFlag}" ]]; then touch "${syncFlag}"; echo "transient sync error" >&2; exit 1; fi`
      : '  :',
    '  echo \'{"ok":true}\'; exit 0',
    'fi',
    'exit 0',
  ].join('\n');

  h.mockLoopx(dir, loopxScript);
  h.mockGh(dir, 'exit 0');
  return { dir, contractSha, snapshotPath };
}

test('T08: Todo 全 done 但 goal-acceptance verify --execute 未通过 → close 拒签且不归档/不停机', () => {
  const { dir, snapshotPath } = setupCloseSandbox({
    snapshot: (sha) => makeProgramSnapshot({
      contractSha: sha,
      prs: [{ number: 101, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1', 'AC-2'], contract_sha: sha }],
      requirements: [{ id: 'REQ-PAY-1', coverage: 'complete' }],
    }),
    todos: [{ todo_id: 't1', status: 'done', required: true }],
    acceptance: { ok: true, executed: true, checks_passed: false, acceptance_ready: false, status: 'applied' },
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.notStrictEqual(r.status, 0, 'goal-acceptance 失败时 close 必须非 0 退出');
    assert.match(r.stderr, /GOAL_ACCEPTANCE_NOT_READY/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)), '胶囊不得被归档');
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)), '归档目录不得创建');
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.doesNotMatch(calls, /goal-lifecycle --goal-id/, '未过终验不得调用 goal-lifecycle stop');
  } finally {
    h.cleanup(dir);
  }
});

test('T13: 多 PR Feature（pr_role=slice / spec_anchor）merge 默认仅合入 PR，不停机也不归档；--close-feature 可显式覆盖', () => {
  const dir = h.makeSandbox('adr30-m4-t13-');
  try {
    const body = frozenContract();
    h.write(dir, `specs/features/${FEATURE}/04-contract.md`, body);
    h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
    const contractSha = h.sha256(body);
    h.registryWithGoal(dir, GOAL_ID, contractSha);

    // 创建一个已提交的 feature/<name>/<slice> 分支
    execFileSync('git', ['checkout', '-b', `feature/${FEATURE}/s1`], { cwd: dir, stdio: 'pipe' });
    const headOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const prBody = [
      '## Slice PR',
      `<!-- loopx-meta: {"feature":"${FEATURE}","goal_id":"${GOAL_ID}","pr_role":"slice","slice":"s1"} -->`,
    ].join('\n');
    const gate2Comment = [
      '<!-- loopx-gate-approval: {"gate":2,"pr":42,"head":"' + headOid + '","mode":"single_owner","principal":"owner","risk_ack":"owner@2026-01-01T00:00:00Z"} -->',
    ].join('\n');

    h.mockLoopx(dir, [
      'if [[ "$*" == *"pr-review"* ]]; then printf \'%s\\n\' \'{"schema_version":"pull_request_merge_readiness_v0","ok":true,"ready":true,"blocking_reasons":[]}\'; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'{"schema_version":"change_quality_receipt_verification_v2","ok":true,"status":"enabled","enforcement_applied":true,"goal_id":"' + GOAL_ID + '"}\'; exit 0; fi',
      'if [[ "$*" == *"goal-lifecycle"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
      'if [[ "$*" == *"retire-global-goal"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
      'if [[ "$*" == *"sync-global"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
      'exit 0',
    ].join('\n'));

    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"--jq .body"* || "$*" == *"--jq .body //"* || "$*" == *"--json body"* ]]; then printf \'%s\\n\' ' + JSON.stringify(prBody) + '; exit 0; fi',
      '  if [[ "$*" == *"headRefOid"* && "$*" == *"state,mergedAt"* ]]; then printf \'%s\\n\' "MERGED%2026-01-02T00:00:00Z%APPROVED%' + headOid + '%feature/' + FEATURE + '/s1%main"; exit 0; fi',
      '  if [[ "$*" == *"headRefOid"* ]]; then echo "' + headOid + '"; exit 0; fi',
      '  printf \'%s\\n\' ' + JSON.stringify(JSON.stringify({ body: prBody, headRefName: `feature/${FEATURE}/s1`, headRefOid: headOid, baseRefName: 'main', state: 'MERGED', mergedAt: '2026-01-02T00:00:00Z', reviewDecision: 'APPROVED', comments: [{ author: { login: 'owner' }, body: gate2Comment }] })) + '; exit 0',
      'fi',
      'if [[ "$1" == "pr" && "$2" == "merge" ]]; then exit 0; fi',
      'exit 0',
    ].join('\n'));

    // 1) 默认 slice merge：不调用 goal-lifecycle stop，也不归档胶囊
    const r1 = h.run(dir, ['merge', '42', FEATURE, '--goal-id', GOAL_ID], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /delivery_outcome=outcome_progress/);
    assert.match(r1.stdout, /loopx-flow close multi-pay/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)), 'slice 合入后胶囊必须保持活跃');
    const calls1 = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.doesNotMatch(calls1, /goal-lifecycle --goal-id/, 'slice 合入默认不得停机 Goal');

    // 2) 显式 --close-feature：触发停机/退役/同步，按 ADR-0041 不移动胶囊
    const r2 = h.run(dir, ['merge', '42', FEATURE, '--goal-id', GOAL_ID, '--close-feature'], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    const calls2 = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls2, /goal-lifecycle --goal-id/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)), 'ADR-0041: --close-feature 保持胶囊在 specs/features/');
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)), 'ADR-0041: --close-feature 不创建 specs/archive/');
  } finally {
    h.cleanup(dir);
  }
});

test('T15: PR Program 含 open PR 或未 supersede 的 closed PR → close 拒签', () => {
  const { dir, snapshotPath } = setupCloseSandbox({
    snapshot: (sha) => makeProgramSnapshot({
      contractSha: sha,
      prs: [
        { number: 101, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1'], contract_sha: sha },
        { number: 102, state: 'open', pr_role: 'slice', covers_ac: ['AC-2'], contract_sha: sha },
        { number: 103, state: 'closed', pr_role: 'slice', covers_ac: ['AC-2'], contract_sha: sha },
      ],
      requirements: [{ id: 'REQ-PAY-1', coverage: 'complete' }],
    }),
    todos: [{ todo_id: 't1', status: 'done', required: true }],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /NOT_CLOSE_READY/);
    assert.match(r.stderr, /owner\/repo#102/);
    assert.match(r.stderr, /owner\/repo#103/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));
  } finally {
    h.cleanup(dir);
  }
});

test('T16: 全部 PR 已合入但 REQ coverage=partial → close 拒签', () => {
  const { dir, snapshotPath } = setupCloseSandbox({
    snapshot: (sha) => makeProgramSnapshot({
      contractSha: sha,
      prs: [
        { number: 101, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1'], contract_sha: sha },
        { number: 102, state: 'merged', pr_role: 'slice', covers_ac: ['AC-2'], contract_sha: sha },
      ],
      requirements: [
        { id: 'REQ-PAY-1', coverage: 'complete' },
        { id: 'REQ-PAY-2', coverage: 'partial' },
      ],
    }),
    todos: [{ todo_id: 't1', status: 'done', required: true }],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /NOT_CLOSE_READY/);
    assert.match(r.stderr, /REQ-PAY-2/);
  } finally {
    h.cleanup(dir);
  }
});

test('T17: Contract v1 -> v2 按 AC 影响面保鲜：受影响 AC 仍绑定旧 SHA 拒签，补证新 SHA 后通过', () => {
  const oldSha = 'a'.repeat(64);
  const { dir, contractSha, snapshotPath } = setupCloseSandbox({
    contractExtra: ['- **Contract-Revision-Affected-ACs**: AC-2'],
    skipSliceEvidence: true,
    snapshot: (sha) => makeProgramSnapshot({
      contractSha: sha,
      prs: [
        // AC-1 未受修订影响，沿用 v1 oldSha 仍有效
        { number: 101, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1'], contract_sha: oldSha },
        // AC-2 受修订影响，但仅覆盖了 oldSha → 必须判为 stale
        { number: 102, state: 'merged', pr_role: 'slice', covers_ac: ['AC-2'], contract_sha: oldSha },
      ],
      requirements: [
        { id: 'REQ-PAY-1', coverage: 'complete' },
        { id: 'REQ-PAY-2', coverage: 'complete' },
      ],
    }),
    todos: [{ todo_id: 't1', status: 'done', required: true }],
  });
  try {
    writeSliceEvidence(dir, 's1', oldSha, ['AC-1']);
    writeSliceEvidence(dir, 's2', oldSha, ['AC-2']);

    // 1) 未补证 AC-2 → 拒签
    const r1 = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.notStrictEqual(r1.status, 0);
    assert.match(r1.stderr, /STALE_CONTRACT_EVIDENCE/);
    assert.match(r1.stderr, /AC-2/);

    // 2) 为 AC-2 补证绑定当前 contractSha（无需重跑未受影响的 AC-1）→ 通过
    writeSliceEvidence(dir, 's2-reverify', contractSha, ['AC-2']);
    const r2 = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /delivery_outcome=primary_goal_outcome/);
  } finally {
    h.cleanup(dir);
  }
});

test('T18: 全部 8 项终验通过 → close 汇总 05-evidence.md、停机/退役/同步（ADR-0041 不移动胶囊）', () => {
  const { dir, contractSha, snapshotPath } = setupCloseSandbox({
    snapshot: (sha) => makeProgramSnapshot({
      contractSha: sha,
      prs: [
        { number: 101, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1'], contract_sha: sha },
        { number: 102, state: 'merged', pr_role: 'slice', covers_ac: ['AC-2'], contract_sha: sha },
      ],
      requirements: [
        { id: 'REQ-PAY-1', coverage: 'complete' },
        { id: 'REQ-PAY-2', coverage: 'complete' },
      ],
    }),
    todos: [{ todo_id: 't1', status: 'done', required: true }],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /delivery_outcome=primary_goal_outcome/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)), 'ADR-0041: close 不应物理迁移到 specs/archive/');
    const summaryEvidence = path.join(dir, `specs/features/${FEATURE}/05-evidence.md`);
    assert.ok(fs.existsSync(summaryEvidence), '胶囊内应存在汇总 05-evidence.md');
    const evText = fs.readFileSync(summaryEvidence, 'utf8');
    assert.match(evText, /PASSING/);
    assert.match(evText, new RegExp(contractSha));
    assert.match(evText, /owner\/repo#101/);
    assert.match(evText, /owner\/repo#102/);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls, /goal-acceptance verify/);
    assert.match(calls, /goal-lifecycle/);
    assert.match(calls, /retire-global-goal/);
    assert.match(calls, /sync-global/);
  } finally {
    h.cleanup(dir);
  }
});

test('T19: 终验补偿中断后重跑 close 幂等续跑完成闭环', () => {
  const { dir, snapshotPath } = setupCloseSandbox({
    snapshot: (sha) => makeProgramSnapshot({
      contractSha: sha,
      prs: [{ number: 101, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1', 'AC-2'], contract_sha: sha }],
      requirements: [{ id: 'REQ-PAY-1', coverage: 'complete' }],
    }),
    todos: [{ todo_id: 't1', status: 'done', required: true }],
    syncFailOnce: true,
  });
  try {
    // 第一次运行：sync-global 失败，返回非 0 并提示重跑 close
    const r1 = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.notStrictEqual(r1.status, 0);
    assert.match(r1.stderr, /loopx-flow close multi-pay/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));

    // 第二次运行：stop 返回 already stopped (skipped)，sync-global 成功，闭环完成（不移动胶囊）
    const r2 = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, '--snapshot', snapshotPath], {
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    });
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /stop: skipped/);
    assert.match(r2.stdout, /sync: done/);
    assert.match(r2.stdout, /delivery_outcome=primary_goal_outcome/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('T06-closeOpenTodos: completed / closed / 已 approve 的 user_gate 视为已闭环，open / pending 继续阻断', () => {
  // 终验判据必须与 status-next.js 同口径：status=completed|closed 与已批准 user_gate 不再阻断
  const closedTodos = [
    { todo_id: 't-completed', status: 'completed', role: 'agent' },
    { todo_id: 't-closed', status: 'closed', task_class: 'blocker' },
    { todo_id: 't-gate', status: 'open', task_class: 'user_gate', decision_outcome: 'approve' },
    { todo_id: 't-done', status: 'done', role: 'agent' },
    { todo_id: 't-archived', status: 'open', role: 'agent', archive_state: 'archived' },
    { todo_id: 't-superseded', status: 'open', role: 'agent', superseded_by: 't-new' },
  ];
  const closedVerdict = closeout.checkOpenTodos(closedTodos);
  assert.strictEqual(closedVerdict.ok, true, `不应阻断: ${JSON.stringify(closedVerdict.open_todos)}`);
  assert.deepStrictEqual(closedVerdict.open_todos, []);

  const blockingTodos = [
    { todo_id: 't-open', status: 'open', role: 'agent' },
    { todo_id: 't-pending', status: 'pending', task_class: 'blocker' },
    { todo_id: 't-gate-pending', status: 'open', task_class: 'user_gate' },
    { todo_id: 't-gate-rejected', status: 'open', task_class: 'user_gate', decision_outcome: 'reject' },
    { todo_id: 't-advance', status: 'open', task_class: 'advancement_task' },
  ];
  const blockingVerdict = closeout.checkOpenTodos(blockingTodos);
  assert.strictEqual(blockingVerdict.ok, false, '未闭环必需工作项必须继续阻断');
  assert.deepStrictEqual(
    blockingVerdict.open_todos.map((t) => t.todo_id).sort(),
    ['t-advance', 't-gate-pending', 't-gate-rejected', 't-open', 't-pending'],
  );
});

test('T06b-shared-terminal: checkOpenTodos 与 status --next 对同一 Todo 终态样本逐状态同口径', () => {
  // 同一组样本同时驱动 close 终验与 status --next 活跃统计，逐状态断言两处一致。
  const samples = [
    { todo_id: 't-done', status: 'done', role: 'agent' },
    { todo_id: 't-completed', status: 'completed', role: 'agent' },
    { todo_id: 't-closed', status: 'closed', task_class: 'blocker' },
    { todo_id: 't-cancelled', status: 'cancelled', role: 'agent' },
    { todo_id: 't-canceled', status: 'canceled', role: 'agent' },
    { todo_id: 't-archived-status', status: 'archived', role: 'agent' },
    { todo_id: 't-deferred', status: 'deferred', role: 'agent' },
    { todo_id: 't-gate-approve', status: 'open', task_class: 'user_gate', decision_outcome: 'approve' },
    { todo_id: 't-gate-cancel', status: 'open', task_class: 'user_gate', decision_outcome: 'cancel' },
    { todo_id: 't-superseded', status: 'open', role: 'agent', superseded_by: 't-new' },
    { todo_id: 't-archive-state', status: 'open', role: 'agent', archive_state: 'archived' },
    { todo_id: 't-gate-reject', status: 'open', task_class: 'user_gate', decision_outcome: 'reject' },
    { todo_id: 't-gate-revise', status: 'open', task_class: 'user_gate', decision_outcome: 'revise' },
    { todo_id: 't-gate-pending', status: 'open', task_class: 'user_gate', decision_outcome: 'pending' },
    { todo_id: 't-open', status: 'open', role: 'agent' },
    { todo_id: 't-pending', status: 'pending', role: 'agent' },
    { todo_id: 't-in-progress', status: 'in_progress', role: 'agent' },
    { todo_id: 't-rejected', status: 'rejected', role: 'agent' },
    { todo_id: 't-revise', status: 'revise', role: 'agent' },
    { todo_id: 't-blocked', status: 'blocked', role: 'agent' },
  ];
  const expectedTerminal = new Set([
    't-done', 't-completed', 't-closed', 't-cancelled', 't-canceled',
    't-archived-status', 't-deferred', 't-gate-approve', 't-gate-cancel',
    't-superseded', 't-archive-state',
  ]);

  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adr30-todo-terminal-'));
  const buildProjection = (todos) => {
    const env = {
      STATUS_NEXT_CONTEXT: FEATURE,
      STATUS_NEXT_GOAL: GOAL_ID,
      STATUS_NEXT_TERMINAL: 'active',
      STATUS_NEXT_MODE: 'single_owner',
      STATUS_NEXT_CONTRACT_PRESENT: 'true',
      STATUS_NEXT_CONTRACT_FROZEN: 'true',
      STATUS_NEXT_CONTRACT_SHA: 'a'.repeat(64),
      STATUS_NEXT_GATE_RC: '0',
      STATUS_NEXT_LOOPX_RC: '0',
      STATUS_NEXT_LOOPX_OUT: JSON.stringify({
        projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
        run_history: { goals: [{ goal_id: GOAL_ID, status: 'active' }] },
        attention_queue: { items: [{ goal_id: GOAL_ID, goal_channel_projection: { user_todos: [], agent_todos: todos, active_leases: [], next_action: null } }] },
        goal_channel_projection: { user_todos: [], agent_todos: todos, active_leases: [], next_action: null },
      }),
      STATUS_NEXT_CQ_RC: '1',
      STATUS_NEXT_GH_RC: '1',
      STATUS_NEXT_PR_RC: '1',
      STATUS_NEXT_PROJECT_ROOT: projectRoot,
      STATUS_NEXT_FORMAT: 'json',
    };
    const origWrite = process.stdout.write;
    let buf = '';
    process.stdout.write = (chunk) => { buf += chunk; return true; };
    try {
      statusNext.buildStatusNextProjection(env);
    } finally {
      process.stdout.write = origWrite;
    }
    return JSON.parse(buf);
  };

  try {
    const projection = buildProjection(samples);
    const completedIds = new Set(projection.segments.completed.map((x) => x.id));
    const pendingIds = new Set(projection.segments.pending.map((x) => x.id));
    const blockedIds = new Set(projection.segments.blocked.map((x) => x.id));

    for (const s of samples) {
      const isTerminal = expectedTerminal.has(s.todo_id);
      // close 终验：仅终态放行，其余必需项继续阻断
      assert.strictEqual(closeout.checkOpenTodos([s]).ok, isTerminal, `checkOpenTodos(${s.todo_id}) 口径错误`);
      // status --next 活跃统计：终态进 completed，活跃进 pending / blocked
      assert.strictEqual(completedIds.has(s.todo_id), isTerminal, `status --next(${s.todo_id}) 终态口径错误`);
      assert.strictEqual(
        pendingIds.has(s.todo_id) || blockedIds.has(s.todo_id), !isTerminal,
        `status --next(${s.todo_id}) 活跃口径错误`,
      );
      // 共享纯函数谓词：唯一判据
      assert.strictEqual(closeout.isTodoTerminal(s), isTerminal, `isTodoTerminal(${s.todo_id}) 口径错误`);
    }

    // hasActiveTodo 驱动 stage：全活跃 -> Executing，全终态 -> Gate1 Authorized
    const activeOnly = samples.filter((s) => !expectedTerminal.has(s.todo_id));
    const terminalOnly = samples.filter((s) => expectedTerminal.has(s.todo_id));
    assert.strictEqual(buildProjection(activeOnly).segments.stage.feature_stage, 'Executing');
    assert.strictEqual(buildProjection(terminalOnly).segments.stage.feature_stage, 'Gate1 Authorized');
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('9-State: ADR-0030 决策 12 九态只读推导与 ADR-0006 五态映射全覆盖', () => {
  const cases = [
    [{ terminal: 'unknown', goalBound: false }, 'Proposed', 'Proposed'],
    [{ terminal: 'active', goalBound: true, specComplete: false }, 'Goal Bound', 'Proposed'],
    [{ terminal: 'active', goalBound: true, specComplete: true, gate1Approved: false }, 'Specified', 'Proposed'],
    [{ terminal: 'active', goalBound: true, specComplete: true, gate1Approved: true }, 'Gate1 Authorized', 'Accepted'],
    [{ terminal: 'active', goalBound: true, gate1Approved: true, hasActiveTodoOrOpenPr: true }, 'Executing', 'Implemented'],
    [{ terminal: 'active', goalBound: true, gate1Approved: true, hasMergedSlicePr: true }, 'Partially Delivered', 'Implemented'],
    [{ terminal: 'active', goalBound: true, gate1Approved: true, allRequiredPrsMergedAndComplete: true }, 'Feature Acceptance', 'Verified'],
    [{ terminal: 'active', goalBound: true, goalStopped: true }, 'Goal Closed', 'Verified'],
    [{ terminal: 'archived' }, 'Archived', 'Released'],
  ];
  for (const [input, expectedStage, expected5] of cases) {
    const res = closeout.deriveFeatureLifecycle9State(input);
    assert.strictEqual(res.feature_stage, expectedStage);
    assert.strictEqual(res.adr0006_state, expected5);
  }
});

test('9-State CLI: status --next --format json 输出 segments.stage.feature_stage 与 adr0006_state（零写入）', () => {
  const dir = h.makeSandbox('adr30-m4-status9-');
  try {
    const body = frozenContract();
    h.write(dir, `specs/features/${FEATURE}/04-contract.md`, body);
    h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
    h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
    const lockedSha = h.sha256(h.lockedContractText(body));
    h.registryWithGoal(dir, GOAL_ID, lockedSha);

    const evidence = h.gate1Evidence({
      mode: 'single_owner',
      sha: lockedSha,
      spec: 'b'.repeat(40),
      feature: FEATURE,
      principal: 'owner',
      risk: 'owner@2026-01-01T00:00:00Z',
    });
    const todos = h.userGateTodos(lockedSha, evidence);
    const prJson = h.prViewJson(dir, { number: 7, state: 'OPEN', isDraft: false });
    const readiness = JSON.stringify({ schema_version: 'pull_request_merge_readiness_v0', ok: true, ready: true, blocking_reasons: [] });

    // 写入只读 PR Program baseline 缓存：1 个已合入 slice + 1 个进行中 slice → Partially Delivered
    h.write(dir, `.loopx/cache/pr-program/${FEATURE}/baseline.json`, JSON.stringify({
      schema_version: 'loopx_flow_pr_program_baseline_v0',
      snapshot: makeProgramSnapshot({
        contractSha: lockedSha,
        prs: [
          { number: 6, state: 'merged', pr_role: 'slice', covers_ac: ['AC-1'], contract_sha: lockedSha },
          { number: 7, state: 'open', pr_role: 'slice', covers_ac: ['AC-2'], contract_sha: lockedSha },
        ],
        requirements: [{ id: 'REQ-PAY-1', coverage: 'partial' }],
      }),
    }));

    h.mockLoopx(dir, [
      'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(todos) + '; exit 0; fi',
      'if [[ "$*" == *"change-quality verify"* ]]; then printf \'%s\\n\' \'{"schema_version":"change_quality_receipt_verification_v2","ok":true,"status":"enabled","enforcement_applied":true,"goal_id":"' + GOAL_ID + '"}\'; exit 0; fi',
      'if [[ "$*" == *"--include-task-graph"* ]]; then printf \'%s\\n\' \'' + JSON.stringify({
        projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
        run_history: { goals: [{ goal_id: GOAL_ID, status: 'active', lifecycle_phase: 'implementation' }] },
        attention_queue: { items: [{ goal_id: GOAL_ID, goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null } }] },
        goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
        explore_graph: null,
      }) + '\'; exit 0; fi',
      'if [[ "$*" == *"pr-review"* ]]; then printf \'%s\\n\' ' + JSON.stringify(readiness) + '; exit 0; fi',
      'exit 0',
    ].join('\n'));
    h.mockGh(dir, [
      'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
      'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo ' + JSON.stringify('[' + prJson + ']') + '; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then echo ' + JSON.stringify(prJson) + '; exit 0; fi',
      'exit 0',
    ].join('\n'));

    const r = h.run(dir, ['status', '--next', FEATURE, '--format', 'json']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const json = JSON.parse(r.stdout);
    assert.strictEqual(json.read_only, true);
    assert.strictEqual(json.segments.stage.feature_stage, 'Partially Delivered');
    assert.strictEqual(json.segments.stage.adr0006_state, 'Implemented');
  } finally {
    h.cleanup(dir);
  }
});
