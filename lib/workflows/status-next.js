// @ts-check
'use strict';

/**
 * `status --next` 7-segment read-only projection builder (`lib/workflows/status-next.js`).
 */
const path = require('node:path');
const fs = require('node:fs');
const { extractFirstJsonObject } = require('../infra/json');
const conductorMod = require('../domain/conductor');
const closeoutMod = require('../feature-closeout');
const prProgramMod = require('../pr-program');

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {number}
 */
function buildStatusNextProjection(env = process.env) {
  const now = new Date().toISOString();
  const parse = (/** @type {string} */ s) => { try { return JSON.parse(s); } catch (_) { return null; } };
  const feature = env.STATUS_NEXT_CONTEXT || ''; const goalId = env.STATUS_NEXT_GOAL || '';
  const goalMetadata = parse(env.STATUS_NEXT_GOAL_METADATA || '') || null; const goalError = env.STATUS_NEXT_GOAL_ERROR || '';
  const terminal = env.STATUS_NEXT_TERMINAL || 'unknown'; const mode = env.STATUS_NEXT_MODE || null; const principal = env.STATUS_NEXT_PRINCIPAL || null;
  const contractPresent = env.STATUS_NEXT_CONTRACT_PRESENT === 'true'; const contractFrozen = env.STATUS_NEXT_CONTRACT_FROZEN === 'true';
  const contractSha = env.STATUS_NEXT_CONTRACT_SHA || null; const gateRc = Number(env.STATUS_NEXT_GATE_RC); const gateOut = env.STATUS_NEXT_GATE_OUT || '';
  const loopxRc = Number(env.STATUS_NEXT_LOOPX_RC); const cqRc = Number(env.STATUS_NEXT_CQ_RC); const ghRc = Number(env.STATUS_NEXT_GH_RC); const prRc = Number(env.STATUS_NEXT_PR_RC);
  const prNumber = env.STATUS_NEXT_PR_NUMBER || ''; const prHead = env.STATUS_NEXT_PR_HEAD || ''; const currentHead = env.STATUS_NEXT_HEAD || '';
  const projectRoot = env.STATUS_NEXT_PROJECT_ROOT || process.cwd();

  const authority = (/** @type {string} */ source, /** @type {string} */ status, /** @type {string} */ query, /** @type {string | null} */ detail, /** @type {any} */ data) => (
    { source, status, observed_at: now, query, detail: detail || null, data: status === 'not_verified' ? null : data }
  );

  // ---- gate1_contract ----
  let gate1;
  if (terminal !== 'active') {
    gate1 = authority('gate1_contract', 'not_applicable', `loopx-flow gate verify contract ${feature}`, null, null);
  } else if (!contractPresent) {
    gate1 = authority('gate1_contract', 'absent', `loopx-flow gate verify contract ${feature}`, 'contract missing', {
      approved: false, contract_sha256: null, authorization_mode: mode, principal, reason_code: 'contract_missing',
    });
  } else if (gateRc === 0) {
    gate1 = authority('gate1_contract', 'ok', `loopx-flow gate verify contract ${feature}`, null, {
      approved: true, contract_sha256: contractSha, authorization_mode: mode, principal, reason_code: 'approved',
    });
  } else {
    const map = [
      ['未找到契约文件', 'contract_missing', 'absent'],
      ['阶段 4 契约未冻结或未批准', 'contract_not_frozen', 'absent'],
      ['CONTRACT_TAMPERED', 'contract_tampered', 'blocked'],
      ['契约已被篡改', 'contract_tampered', 'blocked'],
      ['GOAL_NOT_FOUND', 'goal_not_found', 'blocked'],
      ['MISSING_LOCKED_CONTRACT_REVISION', 'contract_revision_missing', 'blocked'],
      ['缺少当前 SHA 对应的 user_gate approve 授权记录', 'user_gate_missing', 'blocked'],
      ['读取 user_gate 授权记录失败', 'user_gate_unreadable', 'blocked'],
    ];
    let reason = 'probe_error';
    let status = 'not_verified';
    for (const [needle, code, st] of map) {
      if (gateOut.includes(needle)) { reason = code; status = st; break; }
    }
    gate1 = authority('gate1_contract', status, `loopx-flow gate verify contract ${feature}`, gateOut.trim().split('\n').slice(-2).join(' ').slice(0, 300), {
      approved: false, contract_sha256: contractSha, authorization_mode: mode, principal, reason_code: reason,
    });
  }

  // ---- loopx_status_task_graph ----
  const statusQuery = goalId
    ? `loopx status --goal-id ${goalId} --include-task-graph`
    : 'loopx status --include-task-graph';
  const cqQuery = goalId
    ? `loopx change-quality verify --goal-id ${goalId}`
    : 'loopx change-quality verify';
  let loopxAuth;
  /** 原始 Todo 载荷：终态判据与 close 终验共用 `closeoutMod.isTodoTerminal`（保持未归一化字段）。 */
  /** @type {Array<any>} */
  let loopxRawTodos = [];
  const loopxData = extractFirstJsonObject(env.STATUS_NEXT_LOOPX_OUT || '');
  if (terminal !== 'active') {
    loopxAuth = authority('loopx_status_task_graph', 'not_applicable', statusQuery, null, null);
  } else if (loopxRc !== 0 || !loopxData) {
    loopxAuth = authority('loopx_status_task_graph', 'not_verified', statusQuery, 'status payload unavailable', null);
  } else {
    const goals = (loopxData.run_history && Array.isArray(loopxData.run_history.goals)) ? loopxData.run_history.goals : [];
    const g = goals.find((/** @type {any} */ x) => x && x.goal_id === goalId) || null;
    const queue = (loopxData.attention_queue && Array.isArray(loopxData.attention_queue.items)) ? loopxData.attention_queue.items : [];
    const qi = queue.find((/** @type {any} */ x) => x && x.goal_id === goalId) || null;
    if (!g && !qi) {
      loopxAuth = authority('loopx_status_task_graph', 'not_verified', statusQuery, 'payload does not prove current goal', null);
    } else {
      const chan = (g && g.goal_channel_projection) || (qi && qi.goal_channel_projection) || loopxData.goal_channel_projection || {};
      /** @type {Array<any>} */
      const rawTodos = []
        .concat(Array.isArray(chan.user_todos) ? chan.user_todos : [])
        .concat(Array.isArray(chan.agent_todos) ? chan.agent_todos : []);
      const todoItems = rawTodos.length ? rawTodos : ((loopxData.todo_index && Array.isArray(loopxData.todo_index.items)) ? loopxData.todo_index.items : []);
      loopxRawTodos = todoItems;
      const sortById = (/** @type {Array<any>} */ arr) => [...arr].sort((a, b) => String(a.todo_id).localeCompare(String(b.todo_id)));
      /** @type {Array<any>} */
      const todos = sortById(todoItems.map((/** @type {any} */ t) => ({
        todo_id: String(t.todo_id || t.id || ''),
        status: ['open', 'done', 'blocked', 'deferred'].includes(t.status) ? t.status : 'unknown',
        role: t.role || null,
        task_class: t.task_class || null,
        owner: t.owner || t.claimed_by || null,
        unblocks: Array.isArray(t.unblocks) ? t.unblocks.map(String) : [],
      })));
      const leases = (Array.isArray(chan.active_leases) ? chan.active_leases : []).map((/** @type {any} */ l) => ({
        todo_id: String(l.todo_id || ''),
        owner: l.owner || null,
        state: ['active', 'expired', 'released'].includes(l.state) ? l.state : 'unknown',
        expires_at: l.expires_at || null,
      }));
      const graphSrc = Array.isArray(g && g.explore_graph) ? g.explore_graph : (Array.isArray(loopxData.explore_graph) ? loopxData.explore_graph : []);
      const graph = sortById(graphSrc.map((/** @type {any} */ n) => ({
        todo_id: String(n.todo_id || n.id || ''),
        depends_on: Array.isArray(n.depends_on) ? n.depends_on.map(String) : [],
        blocked_by: Array.isArray(n.blocked_by) ? n.blocked_by.map(String) : [],
      })));
      const sortedLeases = sortById(leases);
      loopxAuth = authority('loopx_status_task_graph', 'ok', statusQuery, null, {
        goal_id: goalId,
        goal_status: (g && g.status) || null,
        lifecycle_phase: (g && g.lifecycle_phase) || null,
        projection_schema_version: (loopxData.projection_envelope && loopxData.projection_envelope.schema_version) || '',
        todo_index_schema_version: (loopxData.todo_index && loopxData.todo_index.schema_version) || null,
        task_graph_schema_version: graph.length ? 'task_graph_projection_v0' : null,
        todos,
        leases: sortedLeases,
        task_graph: graph,
        next_action: chan.next_action || null,
      });
    }
  }

  // ---- change_quality_verify ----
  let cqAuth;
  const cqData = extractFirstJsonObject(env.STATUS_NEXT_CQ_OUT || '');
  if (terminal !== 'active') {
    cqAuth = authority('change_quality_verify', 'not_applicable', cqQuery, null, null);
  } else if (cqRc !== 0 && !cqData) {
    cqAuth = authority('change_quality_verify', 'not_verified', cqQuery, 'change-quality payload unavailable', null);
  } else if (!cqData || typeof cqData.ok !== 'boolean') {
    cqAuth = authority('change_quality_verify', 'not_verified', cqQuery, 'change-quality payload malformed', null);
  } else if (typeof cqData.enforcement_applied !== 'boolean') {
    cqAuth = authority('change_quality_verify', 'not_verified', cqQuery, 'enforcement_applied missing or non-boolean', null);
  } else if (cqData.status === 'disabled' || cqData.enforcement_applied === false) {
    cqAuth = authority('change_quality_verify', 'not_applicable', cqQuery, null, {
      goal_id: goalId, ok: cqData.ok, schema_version: cqData.schema_version || null,
      qualification_status: cqData.status === 'disabled' ? 'disabled' : 'unknown',
      enforcement_applied: cqData.enforcement_applied === true, base_ref: cqData.base_ref || null, scope_fingerprint: cqData.scope_fingerprint || null,
      head_commit: cqData.scope && cqData.scope.head_commit ? cqData.scope.head_commit : null,
    });
  } else if (cqData.ok === true) {
    cqAuth = authority('change_quality_verify', 'ok', cqQuery, null, {
      goal_id: goalId, ok: true, schema_version: cqData.schema_version || null, qualification_status: 'enabled',
      enforcement_applied: true, base_ref: cqData.base_ref || null, scope_fingerprint: cqData.scope_fingerprint || null,
      head_commit: cqData.scope && cqData.scope.head_commit ? cqData.scope.head_commit : null,
    });
  } else {
    cqAuth = authority('change_quality_verify', 'blocked', cqQuery, 'change-quality ok=false', {
      goal_id: goalId, ok: false, schema_version: cqData.schema_version || null, qualification_status: 'enabled',
      enforcement_applied: true, base_ref: cqData.base_ref || null, scope_fingerprint: cqData.scope_fingerprint || null,
      head_commit: cqData.scope && cqData.scope.head_commit ? cqData.scope.head_commit : null,
    });
  }

  // ---- github_pr ----
  let ghAuth;
  const ghData = parse(env.STATUS_NEXT_GH_OUT || '');
  const prList = Array.isArray(ghData) ? ghData : null;
  const pr = (() => {
    if (!prList || !prList.length) return null;
    const open = prList.filter((x) => x && x.state === 'OPEN');
    const pool = open.length ? open : prList;
    return [...pool].sort((a, b) => ((b.number || 0) - (a.number || 0)))[0] || null;
  })();
  if (terminal !== 'active') {
    ghAuth = authority('github_pr', 'not_applicable', 'gh pr list --head <branch>', null, null);
  } else if (ghRc !== 0 || !prList) {
    ghAuth = authority('github_pr', 'not_verified', 'gh pr list --head <branch> --state all --limit 1', 'gh payload unavailable', null);
  } else if (!pr) {
    ghAuth = authority('github_pr', 'absent', 'gh pr list --head <branch> --state all --limit 1', null, {
      present: false, selector: 'branch', number: null, url: null, state: 'NONE', is_draft: null,
      head_ref_oid: null, review_decision: null, mergeable: null,
    });
  } else if (!['OPEN', 'CLOSED', 'MERGED'].includes(pr.state)
    || typeof pr.number !== 'number'
    || typeof pr.isDraft !== 'boolean'
    || typeof pr.url !== 'string'
    || typeof pr.headRefOid !== 'string' || !/^[0-9a-f]{40}$/i.test(pr.headRefOid)) {
    ghAuth = authority('github_pr', 'not_verified', 'gh pr list --head <branch> --state all --limit 1', 'pr payload field type mismatch', null);
  } else {
    ghAuth = authority('github_pr', 'ok', 'gh pr list --head <branch> --state all --limit 1', null, {
      present: true, selector: String(pr.number), number: typeof pr.number === 'number' ? pr.number : null,
      url: pr.url || null, state: pr.state,
      is_draft: typeof pr.isDraft === 'boolean' ? pr.isDraft : null, head_ref_oid: pr.headRefOid || null,
      review_decision: pr.reviewDecision || null, mergeable: pr.mergeable || null,
    });
  }

  // ---- pr_review ----
  let prAuth;
  const prData = extractFirstJsonObject(env.STATUS_NEXT_PR_OUT || '');
  if (terminal !== 'active' || !pr) {
    prAuth = authority('pr_review', 'not_applicable', 'loopx pr-review --check-merge-readiness <pr>@<head>', null, null);
  } else if (prRc !== 0 && !prData) {
    prAuth = authority('pr_review', 'not_verified', `loopx pr-review --check-merge-readiness ${prNumber}@${prHead}`, 'readiness payload unavailable', null);
  } else if (!prData || typeof prData.ready !== 'boolean' || !Array.isArray(prData.blocking_reasons)) {
    prAuth = authority('pr_review', 'not_verified', `loopx pr-review --check-merge-readiness ${prNumber}@${prHead}`, 'readiness payload malformed', null);
  } else {
    prAuth = authority('pr_review', prData.ready ? 'ok' : 'blocked', `loopx pr-review --check-merge-readiness ${prNumber}@${prHead}`, prData.ready ? null : 'readiness ready=false', {
      target: `${prNumber}@${prHead}`, ok: typeof prData.ok === 'boolean' ? prData.ok : null, ready: prData.ready,
      blocking_reasons: prData.blocking_reasons.map((/** @type {any} */ r) => (typeof r === 'string' ? r : String((r && (r.code || r.reason || r.kind)) || ''))).filter(Boolean),
      schema_version: prData.schema_version || null,
    });
  }

  // ---- 结果域 ----
  const closedGoalRe = /^(stopped|retired|completed|closed|archived)$/i;
  const gStat = String((loopxAuth.data && loopxAuth.data.goal_status) || '').trim();
  const mStat = String((goalMetadata && (goalMetadata.status || (goalMetadata.activation && goalMetadata.activation.state))) || '').trim();
  const goalStopped = terminal === 'active' && (closedGoalRe.test(gStat) || closedGoalRe.test(mStat));

  const auths = [gate1, loopxAuth, cqAuth, ghAuth, prAuth];
  const goalNotVerified = Boolean(goalError) && terminal === 'active';
  const anyNotVerified = auths.some((a) => a.status === 'not_verified') || goalNotVerified;
  const gate2ApprovalReasons = new Set(['current_head_conclusion_not_approval', 'github_review_decision_not_approved']);
  const draftOnlyReasons = new Set(['draft_pull_request']);
  const prAuthGate2Only = prAuth.status === 'blocked' && prAuth.data && Array.isArray(prAuth.data.blocking_reasons)
    && prAuth.data.blocking_reasons.length > 0 && prAuth.data.blocking_reasons.every((/** @type {string} */ r) => gate2ApprovalReasons.has(r));
  const prAuthDraftOnly = prAuth.status === 'blocked' && prAuth.data && Array.isArray(prAuth.data.blocking_reasons)
    && prAuth.data.blocking_reasons.length > 0 && prAuth.data.blocking_reasons.every((/** @type {string} */ r) => draftOnlyReasons.has(r));
  const anyBlocked = auths.some((a) => a.status === 'blocked' && !(a.source === 'pr_review' && (prAuthGate2Only || prAuthDraftOnly)));
  const gate1Absent = gate1.status === 'absent' && terminal === 'active';
  const gate2Pending = prAuthGate2Only && ghAuth.status === 'ok' && ghAuth.data && ghAuth.data.present === true && ghAuth.data.is_draft === false;
  const hasActiveTodo = loopxRawTodos.some((/** @type {any} */ t) => t && !closeoutMod.isTodoTerminal(t));
  const hasOpenGhPr = Boolean(ghAuth.data && ghAuth.data.present && ghAuth.data.state === 'OPEN');
  const deliveredByGoal = goalStopped && !anyNotVerified && !anyBlocked && !gate2Pending && !hasOpenGhPr && !hasActiveTodo;

  let result, exitCode, humanGate = null, command = null, reason = '';
  if (terminal === 'unknown') {
    result = 'SUCCESS'; exitCode = 0; command = `loopx-flow feature ${feature}`; reason = `specs/features/${feature}/ 与 specs/archive/${feature}/ 均不存在。`;
  } else if (terminal === 'archived') {
    result = 'SUCCESS'; exitCode = 0; command = null; reason = `该特性已交付并归档到 specs/archive/${feature}/。`;
  } else if (anyNotVerified) {
    result = 'NOT_VERIFIED'; exitCode = 1; command = 'loopx-flow doctor';
    reason = '存在不可读/不可解析的必需权威源，禁止把缺失当空。';
  } else if (anyBlocked) {
    result = 'BLOCKED'; exitCode = 1; reason = '存在已核实的阻断事实。';
    if (gate1.status === 'blocked') command = `loopx-flow approve contract ${feature}`;
    else if (cqAuth.status === 'blocked') command = 'loopx-flow check';
    else if (prAuth.status === 'blocked') command = prNumber ? `loopx-flow review ${prNumber}` : null;
    else command = 'loopx-flow doctor';
  } else if (gate2Pending) {
    result = 'NEEDS_HUMAN'; exitCode = 1; humanGate = 'gate2';
    command = mode === 'single_owner' ? `loopx-flow release-approve ${prNumber}` : `GitHub: Approve PR #${prNumber}`;
    reason = '投影完整，等待 Gate2 人工授权。';
  } else if (deliveredByGoal) {
    result = 'SUCCESS'; exitCode = 0; command = null; reason = '该特性绑定 Goal 已停机/退役，交付闭环完成。';
  } else {
    result = 'SUCCESS'; exitCode = 0;
    if (gate1Absent) { humanGate = 'gate1'; command = `loopx-flow approve contract ${feature}`; reason = '规格包尚未授权（Gate1 未冻结）；其余权威源可读。'; }
    else if (cqAuth.status === 'ok' && env.STATUS_NEXT_HAS_EVIDENCE !== 'true') { command = 'loopx-flow check'; reason = '契约已批准，等待质量证据。'; }
    else if (ghAuth.status === 'absent') { command = 'loopx-flow pr create'; reason = '尚无 PR；按阶段推荐创建 Draft PR。'; }
    else if (ghAuth.data && ghAuth.data.is_draft) { command = `loopx-flow pr ready ${prNumber}`; reason = 'Draft PR 尚未 Ready。'; }
    else if (prAuth.status === 'ok') { command = `loopx-flow review ${prNumber}`; reason = 'readiness 通过，进入审查。'; }
    else { command = null; reason = '投影完整，暂无必需动作。'; }
  }

  const evidenceReady = env.STATUS_NEXT_HAS_EVIDENCE === 'true' && cqAuth.status === 'ok';
  const stage = (terminal === 'archived' || deliveredByGoal) ? 'delivered' : terminal === 'unknown' ? 'unknown'
    : !contractPresent
      ? (env.STATUS_NEXT_HAS_STORIES === 'true' ? '3_stories'
        : env.STATUS_NEXT_HAS_PRD === 'true' ? '2_slicing'
        : env.STATUS_NEXT_HAS_DECISIONS === 'true' ? '1_decisions' : '0_preflight')
    : !contractFrozen ? '4_contract'
    : gate1.status !== 'ok' ? 'gate1'
    : (gate2Pending && !anyBlocked && ghAuth.data && ghAuth.data.present && ghAuth.data.is_draft === false) ? 'gate2'
    : !evidenceReady ? '5_implementation'
    : !(ghAuth.data && ghAuth.data.present) ? '6_evidence'
    : ghAuth.data.is_draft === true ? '6_evidence'
    : '7_review';

  const branchName = env.STATUS_NEXT_BRANCH || null;
  const identity = {
    feature, goal_id: goalId, branch: branchName, capsule_path: env.STATUS_NEXT_CAPSULE || null,
    archive_path: env.STATUS_NEXT_ARCHIVE || null, terminal, authorization_mode: mode,
    goal: goalMetadata, goal_metadata: goalMetadata,
    goal_source: env.STATUS_NEXT_GOAL_SOURCE || 'none',
    goal_legacy_derived: env.STATUS_NEXT_GOAL_LEGACY === 'true',
    goal_error: goalError || null,
  };
  let featureLifecycle = { feature_stage: terminal === 'archived' ? 'Archived' : 'Proposed', adr0006_state: terminal === 'archived' ? 'Archived' : 'Proposed' };
  try {
    const snap = closeoutMod.loadSnapshotFromFileOrCache(projectRoot, feature, '');
    const goalBound = Boolean(goalMetadata) || (terminal === 'active' && Boolean(goalId) && loopxAuth.status !== 'absent');
    const snapPrs = (snap && Array.isArray(snap.change_requests)) ? snap.change_requests : [];
    const hasOpenPr = hasOpenGhPr || snapPrs.some((/** @type {any} */ p) => String(p.state || '').toLowerCase() === 'open');
    const hasMergedSlicePr = (ghAuth.data && ghAuth.data.present && ghAuth.data.state === 'MERGED')
      || snapPrs.some((/** @type {any} */ p) => String(p.state || '').toLowerCase() === 'merged');
    let allRequiredPrsMergedAndComplete = false;
    if (snap) {
      const snapCheck = prProgramMod.checkCloseEligibility(snap);
      allRequiredPrsMergedAndComplete = Boolean(snapCheck && snapCheck.ok);
    } else if (ghAuth.data && ghAuth.data.present && ghAuth.data.state === 'MERGED' && !hasActiveTodo) {
      allRequiredPrsMergedAndComplete = true;
    }
    featureLifecycle = closeoutMod.deriveFeatureLifecycle9State({
      terminal, goalBound, goalStopped,
      specComplete: contractPresent && contractFrozen,
      gate1Approved: gate1.status === 'ok',
      hasActiveTodoOrOpenPr: hasActiveTodo || hasOpenPr,
      hasMergedSlicePr,
      allRequiredPrsMergedAndComplete,
    });
  } catch (_) {}

  const stageSeg = {
    stage,
    label: stage,
    feature_stage: featureLifecycle.feature_stage,
    adr0006_state: featureLifecycle.adr0006_state,
    authority: 'git_capsule',
    reason: '由胶囊文件与权威源状态推导',
  };
  /** @type {Array<any>} */
  const completed = [];
  /** @type {Array<any>} */
  const pending = [];
  /** @type {Array<any>} */
  const blocked = [];
  if (gate1.status === 'ok') completed.push({ id: 'gate1', summary: 'Gate1 规格授权通过', authority: 'gate1_contract', ref: contractSha });
  else if (gate1.status === 'absent' && terminal === 'active') pending.push({ id: 'gate1', summary: '等待 Gate1 规格授权', authority: 'gate1_contract', ref: null });
  if (loopxRawTodos.length) {
    for (const t of loopxRawTodos) {
      const todoId = String(t.todo_id || t.id || '');
      const item = { id: todoId, summary: `${t.task_class || 'todo'} ${t.status}`, authority: 'loopx_status_task_graph', ref: todoId };
      if (closeoutMod.isTodoTerminal(t)) completed.push(item);
      else if (String(t.status || '').toLowerCase() === 'blocked') blocked.push(item);
      else pending.push(item);
    }
  }
  if (cqAuth.status === 'ok') completed.push({ id: 'change-quality', summary: 'change-quality 严格收据通过', authority: 'change_quality_verify', ref: cqAuth.data ? cqAuth.data.scope_fingerprint : null });
  if (cqAuth.status === 'blocked') blocked.push({ id: 'change-quality', summary: 'change-quality ok=false', authority: 'change_quality_verify', ref: null });
  if (ghAuth.data && ghAuth.data.present) {
    const prItem = { id: 'pr', summary: `PR #${ghAuth.data.number} ${ghAuth.data.state}`, authority: 'github_pr', ref: ghAuth.data.url };
    if (ghAuth.data.state === 'MERGED' || prAuth.status === 'ok') completed.push(prItem); else pending.push(prItem);
  }
  if (prAuth.status === 'blocked') blocked.push({ id: 'pr-review', summary: 'readiness ready=false', authority: 'pr_review', ref: prAuth.data ? prAuth.data.target : null });
  if (goalNotVerified) blocked.push({ id: 'goal_identity', summary: `Goal 元数据不可读: ${goalError}`, authority: 'git_capsule', ref: null });
  for (const a of auths) if (a.status === 'not_verified') blocked.push({ id: a.source, summary: '权威源不可读', authority: a.source, ref: null });
  /** @type {Record<string, number>} */
  const sourcePriority = { gate1_contract: 0, loopx_status_task_graph: 1, change_quality_verify: 2, github_pr: 3, pr_review: 4, git_capsule: 5 };
  for (const arr of [completed, pending, blocked]) {
    arr.sort((a, b) => ((sourcePriority[a.authority] ?? 5) - (sourcePriority[b.authority] ?? 5)) || String(a.id).localeCompare(String(b.id)));
  }

  const recommendedSkill = conductorMod.recommendSkillForStage(stageSeg.stage);
  const gateReqs = conductorMod.buildGateRequirements(stageSeg.stage, mode || '');
  const gateResultHead = cqAuth && cqAuth.data && cqAuth.data.head_commit
    ? cqAuth.data.head_commit
    : null;
  let proofBoundHead = null;
  try {
    const proofPath = path.join(projectRoot, 'specs/archive/verification-harness/proofs/cli-surface-proof.json');
    if (fs.existsSync(proofPath)) {
      const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
      proofBoundHead = proof && proof.bound_head ? proof.bound_head : null;
    }
  } catch (_) { proofBoundHead = null; }
  let artifactAlerts = [];
  try {
    const parsedAlerts = JSON.parse(env.STATUS_NEXT_ARTIFACT_ALERTS || '[]');
    if (Array.isArray(parsedAlerts)) {
      artifactAlerts = parsedAlerts.filter((a) => a && typeof a === 'object' && a.kind).map((a) => ({
        kind: String(a.kind),
        severity: a.severity === 'BLOCK' ? 'BLOCK' : 'WARN',
        detail: String(a.detail || ''),
        recovery_command: String(a.recovery_command || ''),
      }));
    }
  } catch (_) { artifactAlerts = []; }
  const driftAlarms = conductorMod.evaluateCrossAuthorityDrift({
    currentHead,
    gateResultHead,
    proofBoundHead,
    prHead: ghAuth && ghAuth.data && ghAuth.data.head_ref_oid ? ghAuth.data.head_ref_oid : null,
    activeLeases: (loopxAuth && loopxAuth.data && Array.isArray(loopxAuth.data.leases)) ? loopxAuth.data.leases : [],
  }).concat(artifactAlerts);

  const projection = {
    schema_version: 'loopx_flow_status_next_v1',
    feature,
    goal_id: goalId,
    goal_metadata: goalMetadata,
    branch: branchName,
    capsule: { active_path: env.STATUS_NEXT_CAPSULE || null, archive_path: env.STATUS_NEXT_ARCHIVE || null, terminal },
    result,
    exit_code: exitCode,
    read_only: true,
    gate_requirements: gateReqs,
    drift_alarms: driftAlarms,
    segments: {
      identity,
      stage: stageSeg,
      completed,
      pending,
      blocked,
      recommendation: { command, human_gate: humanGate, skill: recommendedSkill, reason },
      authorities: { gate1_contract: gate1, loopx_status_task_graph: loopxAuth, change_quality_verify: cqAuth, github_pr: ghAuth, pr_review: prAuth },
    },
  };

  if (env.STATUS_NEXT_FORMAT === 'json') {
    process.stdout.write(JSON.stringify(projection, null, 2) + '\n');
  } else {
    const a = projection.segments.authorities;
    const statusLabel = terminal === 'archived' ? 'Archived (delivered)' : terminal === 'unknown' ? 'Unknown feature' : 'Active';
    const lines = [
      `Result: ${result}`,
      `Status: ${statusLabel}`,
      'Read-only projection; no state mutation.',
      `Feature: ${feature}`,
      `Stage: ${stageSeg.stage}`,
      `Feature-Stage: ${stageSeg.feature_stage} (ADR-0006: ${stageSeg.adr0006_state})`,
      `Completed: ${completed.length ? completed.map((x) => x.summary).join('; ') : 'none'}`,
      `Pending: ${pending.length ? pending.map((x) => x.summary).join('; ') : 'none'}`,
      `Blocked: ${blocked.length ? blocked.map((x) => x.summary).join('; ') : 'none'}`,
      `Next: ${terminal === 'archived' ? 'none' : terminal === 'unknown' ? `loopx-flow feature ${feature}` : (command || 'none')}`,
      `Reason: ${reason}`,
      `Authorities: gate1_contract=${a.gate1_contract.status}, loopx_status_task_graph=${a.loopx_status_task_graph.status}, change_quality_verify=${a.change_quality_verify.status}, github_pr=${a.github_pr.status}, pr_review=${a.pr_review.status}`,
    ];
    process.stdout.write(lines.join('\n') + '\n');
  }
  return exitCode;
}

if (require.main === module) {
  process.exit(buildStatusNextProjection(process.env));
}

module.exports = { buildStatusNextProjection };
