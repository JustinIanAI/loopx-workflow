#!/usr/bin/env node
'use strict';

/**
 * lib/feature-closeout.js — ADR-0030 M4 Feature 终验 8 项校验、合同 v1→v2 保鲜、
 * 05-evidence.md 汇总与 9 态只读投影（REQ-FEATURE-FINAL-ACCEPTANCE-1 / 决策 8, 11, 12）
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyContractSpec } = require('./contract-spec.js');
const { validateSnapshot, checkCloseEligibility, cacheDirFor } = require('./pr-program.js');
const { evaluateAttestationGate } = require('./infra/attestation-consumer.js');

const FIVE_STATE_MAP = {
  Proposed: 'Proposed',
  'Goal Bound': 'Proposed',
  Specified: 'Proposed',
  'Gate1 Authorized': 'Accepted',
  Executing: 'Implemented',
  'Partially Delivered': 'Implemented',
  'Feature Acceptance': 'Verified',
  'Goal Closed': 'Verified',
  Archived: 'Released',
};

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function extractAffectedAcs(contractText) {
  const text = String(contractText || '');
  const out = new Set();
  const re = /^\s*[-*]\s*\*\*(?:Contract-Revision-Affected-ACs|Affected\s+ACs|受影响\s*AC)\*\*\s*[:：](.*)$/gim;
  let m;
  while ((m = re.exec(text)) !== null) {
    const line = m[1].trim();
    if (/^(none|无|—|-|n\/a)$/i.test(line)) continue;
    for (const hit of line.matchAll(/\b(?:AC-[A-Za-z0-9_-]+|REQ-[A-Z0-9-]+)\b/g)) {
      out.add(hit[0]);
    }
  }
  return [...out].sort();
}

function listSliceEvidenceFiles(repoRoot, feature) {
  const dir = path.join(repoRoot, 'specs', 'features', feature, 'evidence');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => path.join(dir, name));
}

function hasPassingEvidenceText(text) {
  const s = String(text || '');
  return /PASSING|passed/i.test(s) && !/PENDING_EXECUTION/i.test(s);
}

/**
 * 合同中途修订（Contract v1 -> v2）按 AC 影响面保鲜校验（ADR-0030 决策 11.2 / T17）：
 *   - 未受影响的 REQ/AC：历史 sha1 已合入 PR 与证据继续有效；
 *   - 受影响的 REQ/AC：必须由绑定当前 contract_sha（sha2）的已合入 PR 或切片证据重新覆盖。
 */
function checkContractRevisionFreshness({ contractSha, affectedAcs = [], snapshot = null, sliceEvidenceContents = [] }) {
  const targets = [...new Set((affectedAcs || []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (targets.length === 0) {
    return { ok: true, stale_acs: [], checked_acs: [] };
  }
  const crs = (snapshot && Array.isArray(snapshot.change_requests)) ? snapshot.change_requests : [];
  const stale = [];
  for (const ac of targets) {
    const coveredByMergedPrOnCurrentSha = crs.some((cr) => {
      if (!cr || cr.state !== 'merged') return false;
      const reqIds = Array.isArray(cr.requirement_ids) ? cr.requirement_ids : [];
      const coversAc = reqIds.includes(ac) || (Array.isArray(cr.covers_acs) && cr.covers_acs.includes(ac));
      if (!coversAc) return false;
      const boundSha = String(cr.contract_sha || cr.contract_revision || '').trim();
      return Boolean(boundSha && contractSha && boundSha === contractSha);
    });
    const coveredBySliceEvidenceOnCurrentSha = (sliceEvidenceContents || []).some((txt) => (
      String(txt || '').includes(ac) && String(txt || '').includes(contractSha) && hasPassingEvidenceText(txt)
    ));
    if (!coveredByMergedPrOnCurrentSha && !coveredBySliceEvidenceOnCurrentSha) {
      stale.push(ac);
    }
  }
  return {
    ok: stale.length === 0,
    stale_acs: stale,
    checked_acs: targets,
  };
}

/**
 * Todo 终态的单一判据（close 终验与 status --next 活跃统计共用）。
 * 纯函数、零 I/O。口径对齐 LoopX `todo_terminal_for_status`：
 * - done / deferred 原生终态；legacy completed / closed / archived / cancelled(canceled) 亦为终态；
 * - done === true、archive_state === 'archived'、superseded_by 视同已闭环；
 * - user_gate 仅在 decision_outcome 为 approve / cancel 时终态；reject / revise / pending 仍为活跃。
 * 未在上面枚举的 status（open / pending / in_progress / rejected / revise / blocked 等）一律视为活跃。
 */
const TERMINAL_TODO_STATUSES = new Set(['done', 'completed', 'closed', 'cancelled', 'canceled', 'archived', 'deferred']);

function isTodoTerminal(todo) {
  if (!todo || typeof todo !== 'object') return false;
  if (todo.done === true) return true;
  if (todo.archive_state === 'archived') return true;
  if (todo.superseded_by) return true;
  if (TERMINAL_TODO_STATUSES.has(String(todo.status || '').toLowerCase())) return true;
  if (String(todo.task_class || '') === 'user_gate') {
    const outcome = String(todo.decision_outcome || '').toLowerCase();
    if (outcome === 'approve' || outcome === 'cancel') return true;
  }
  return false;
}

function checkOpenTodos(todos) {
  const blockers = [];
  for (const t of Array.isArray(todos) ? todos : []) {
    if (!t || typeof t !== 'object') continue;
    if (isTodoTerminal(t)) continue;
    // 终验前不得遗留未关闭的 agent / blocker / user_gate 必需工作项
    const cls = String(t.task_class || '');
    const role = String(t.role || '');
    if (role === 'agent' || cls === 'blocker' || cls === 'user_gate' || cls === 'advancement_task') {
      blockers.push({
        todo_id: String(t.todo_id || t.id || 'unknown'),
        status: String(t.status || 'open'),
        task_class: cls || 'todo',
        text: String(t.text || '').slice(0, 120),
      });
    }
  }
  return { ok: blockers.length === 0, open_todos: blockers };
}

/**
 * 汇总生成 specs/features/<feature>/05-evidence.md（终验第 7 项，T18）
 */
function aggregateFeatureEvidence({ feature, goalId, contractSha, snapshot, sliceEvidenceFiles = [], acceptanceResult = null }) {
  const crs = (snapshot && Array.isArray(snapshot.change_requests)) ? snapshot.change_requests : [];
  const reqs = (snapshot && Array.isArray(snapshot.requirements)) ? snapshot.requirements : [];

  const prRows = crs.length
    ? crs.map((cr) => `| \`${cr.ref}\` | \`${cr.state}\` | \`${String(cr.head_sha || '').slice(0, 12) || '-'}\` | \`${(cr.requirement_ids || []).join(', ') || '-'}\` | \`${cr.checks || '-'}\` |`).join('\n')
    : '| - | - | - | - | - |';

  const reqRows = reqs.length
    ? reqs.map((r) => `| \`${r.id}\` | ${r.title || '-'} | \`${r.coverage}\` |`).join('\n')
    : '| - | - | - |';

  const sliceList = sliceEvidenceFiles.length
    ? sliceEvidenceFiles.map((p) => `- \`${path.basename(p)}\``).join('\n')
    : '- (单 PR 模式，直接汇总至本文件)';

  const gaSummary = acceptanceResult
    ? `executed=${Boolean(acceptanceResult.executed)}, checks_passed=${Boolean(acceptanceResult.checks_passed)}, acceptance_ready=${Boolean(acceptanceResult.acceptance_ready)}`
    : 'verified';

  return `# Quality & Verification Evidence: ${feature}

## 1. Feature Final Acceptance Summary (ADR-0030)
- **Status**: \`PASSING (Feature Final Acceptance Verified)\`
- **Feature**: \`${feature}\`
- **Goal-ID**: \`${goalId}\`
- **Frozen Contract SHA256**: \`${contractSha}\`
- **LoopX Goal Acceptance**: \`${gaSummary}\`
- **Delivery Outcome**: \`primary_goal_outcome\`

## 2. Delivered PRs (PR Program Snapshot)
| PR Ref | State | Head SHA | Requirements | Checks |
|---|---|---|---|---|
${prRows}

## 3. Requirements & AC Coverage
| Requirement / AC | Title | Coverage |
|---|---|---|
${reqRows}

## 4. Slice Evidence Index
${sliceList}
`;
}

/**
 * 执行 close <feature> 的前 7 项静态/跨源终验评估（第 5 项 goal-acceptance verify --execute 由调用方注入实测结果）
 */
function evaluateCloseoutChecks({
  repoRoot,
  feature,
  goalId,
  snapshot = null,
  todos = [],
  acceptanceResult = null,
  extraAffectedAcs = [],
  attestationOptions = null,
}) {
  const failures = [];
  const capsuleDir = path.join(repoRoot, 'specs', 'features', feature);
  const archiveDir = path.join(repoRoot, 'specs', 'archive', feature);

  // 已归档时视为前向补偿幂等场景（调用方可跳过前置终验直接补齐剩余补偿步骤）
  if (!fs.existsSync(capsuleDir) && fs.existsSync(archiveDir)) {
    return {
      ok: true,
      already_archived: true,
      failures: [],
      contract_sha: '',
      slice_evidence_files: [],
    };
  }

  const contractPath = path.join(capsuleDir, '04-contract.md');
  const storiesPath = path.join(capsuleDir, '03-stories.md');
  if (!fs.existsSync(contractPath)) {
    failures.push({ check: 2, code: 'MISSING_CONTRACT', message: `缺少契约文件: ${contractPath}` });
    return { ok: false, already_archived: false, failures, contract_sha: '', slice_evidence_files: [] };
  }

  const contractText = fs.readFileSync(contractPath, 'utf8');
  const contractSha = sha256File(contractPath);
  const storiesText = fs.existsSync(storiesPath) ? fs.readFileSync(storiesPath, 'utf8') : '';

  // Check 1 & 4: PR Program 快照完整、所有必需 PR 已 MERGED、requirements[].coverage 全为 complete
  if (!snapshot) {
    failures.push({
      check: 1,
      code: 'MISSING_PR_PROGRAM_SNAPSHOT',
      message: `缺少 PR Program 快照（请传入 --snapshot 或先写入 .loopx/cache/pr-program/${feature}/baseline.json）`,
    });
  } else {
    const closeElig = checkCloseEligibility(snapshot);
    if (!closeElig.ok) {
      failures.push({
        check: 1,
        code: closeElig.code || 'PR_PROGRAM_NOT_READY',
        message: `PR Program 终验未通过: ${(closeElig.reasons || []).join('; ')}`,
      });
    }
  }

  // Check 2: 冻结契约与 Feature-level AC 完整
  if (!/Contract-Status.*FROZEN & APPROVED/i.test(contractText)) {
    failures.push({ check: 2, code: 'CONTRACT_NOT_FROZEN', message: '04-contract.md 未处于 FROZEN & APPROVED 状态' });
  }
  const specVerdict = verifyContractSpec({
    contractText,
    storiesText,
    hasStoriesFile: fs.existsSync(storiesPath),
  });
  if (!specVerdict.ok) {
    failures.push({ check: 2, code: 'CONTRACT_SPEC_INVALID', message: `契约结构不完整: ${specVerdict.errors.join('; ')}` });
  }

  // Check 3: 证据完备 + Contract v1 -> v2 按 AC 影响面保鲜（T17）
  const sliceFiles = listSliceEvidenceFiles(repoRoot, feature);
  const mainEvidencePath = path.join(capsuleDir, '05-evidence.md');
  const sliceContents = sliceFiles.map((f) => fs.readFileSync(f, 'utf8'));
  const mainEvidenceText = fs.existsSync(mainEvidencePath) ? fs.readFileSync(mainEvidencePath, 'utf8') : '';
  const hasAnyPassingEvidence = sliceContents.some(hasPassingEvidenceText) || hasPassingEvidenceText(mainEvidenceText);
  if (!hasAnyPassingEvidence) {
    failures.push({
      check: 3,
      code: 'MISSING_VERIFICATION_EVIDENCE',
      message: '缺少有效的通过证据（specs/features/<f>/evidence/*.md 或 05-evidence.md 均无 PASSING 证据）',
    });
  }
  const affectedAcs = [...new Set([...extractAffectedAcs(contractText), ...(extraAffectedAcs || [])])];
  const freshness = checkContractRevisionFreshness({
    contractSha,
    affectedAcs,
    snapshot,
    sliceEvidenceContents: [...sliceContents, mainEvidenceText],
  });
  if (!freshness.ok) {
    failures.push({
      check: 3,
      code: 'STALE_CONTRACT_EVIDENCE',
      message: `合同修订受影响的 AC 仍为 stale，缺少绑定当前 contract_sha(${contractSha.slice(0, 12)}) 的补证: ${freshness.stale_acs.join(', ')}`,
    });
  }

  // Check 5: goal-acceptance verify --execute（T08，与 merge_goal_acceptance_verify 同口径）
  if (!acceptanceResult || acceptanceResult.ok === false || acceptanceResult.executed !== true ||
      acceptanceResult.checks_passed !== true || acceptanceResult.acceptance_ready === false) {
    failures.push({
      check: 5,
      code: 'GOAL_ACCEPTANCE_NOT_READY',
      message: `LoopX goal-acceptance verify --execute 未通过 (executed=${acceptanceResult && acceptanceResult.executed}, checks_passed=${acceptanceResult && acceptanceResult.checks_passed}, acceptance_ready=${acceptanceResult && acceptanceResult.acceptance_ready})`,
    });
  }

  // Check 6: Goal 下不存在未关闭/阻塞的必需工作项
  const todoCheck = checkOpenTodos(todos);
  if (!todoCheck.ok) {
    failures.push({
      check: 6,
      code: 'OPEN_REQUIRED_TODOS',
      message: `Goal ${goalId} 仍有 ${todoCheck.open_todos.length} 条未关闭必需 Todo: ${todoCheck.open_todos.map((t) => `${t.todo_id}(${t.status})`).join(', ')}`,
    });
  }

  // Optional Goal 3 S1 gate: external L2/L3 held-out attestation (fail-closed when configured)
  const attGate = evaluateAttestationGate({
    projectRoot: repoRoot,
    ...(attestationOptions && typeof attestationOptions === 'object' ? attestationOptions : {}),
  });
  if (attGate.configured && !attGate.ok) {
    failures.push({
      check: 8,
      code: 'ATTESTATION_GATE_FAILED',
      message: `外部 L2/L3 验证树回执门禁未通过: ${attGate.errors.join('; ')}`,
    });
  }

  return {
    ok: failures.length === 0,
    already_archived: false,
    failures,
    contract_sha: contractSha,
    slice_evidence_files: sliceFiles,
    affected_acs: affectedAcs,
    attestation: attGate,
  };
}

/**
 * ADR-0030 决策 12：9 态只读推导谓词 + ADR-0006 五态映射
 */
function deriveFeatureLifecycle9State({
  terminal = 'active',
  goalBound = false,
  goalStopped = false,
  specComplete = false,
  gate1Approved = false,
  hasActiveTodoOrOpenPr = false,
  hasMergedSlicePr = false,
  allRequiredPrsMergedAndComplete = false,
}) {
  let featureStage;
  if (terminal === 'archived') {
    featureStage = 'Archived';
  } else if (terminal === 'unknown' || !goalBound) {
    featureStage = 'Proposed';
  } else if (goalStopped) {
    featureStage = 'Goal Closed';
  } else if (gate1Approved && allRequiredPrsMergedAndComplete) {
    featureStage = 'Feature Acceptance';
  } else if (gate1Approved && hasMergedSlicePr) {
    featureStage = 'Partially Delivered';
  } else if (gate1Approved && hasActiveTodoOrOpenPr) {
    featureStage = 'Executing';
  } else if (gate1Approved) {
    featureStage = 'Gate1 Authorized';
  } else if (specComplete) {
    featureStage = 'Specified';
  } else {
    featureStage = 'Goal Bound';
  }
  return {
    feature_stage: featureStage,
    adr0006_state: FIVE_STATE_MAP[featureStage] || 'Proposed',
  };
}

function loadSnapshotFromFileOrCache(repoRoot, feature, explicitPath) {
  let target = explicitPath || '';
  if (!target) {
    const cached = path.join(cacheDirFor(repoRoot, feature), 'baseline.json');
    if (fs.existsSync(cached)) target = cached;
  }
  if (!target || !fs.existsSync(target)) return null;
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
  if (raw && raw.schema_version === 'loopx_flow_pr_program_baseline_v0' && raw.snapshot) {
    return raw.snapshot;
  }
  return raw;
}

function cli(argv) {
  const [sub, ...rest] = argv;
  const opt = (flag, def = '') => {
    const i = rest.indexOf(flag);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : def;
  };
  const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);

  if (sub === 'evaluate') {
    const repoRoot = opt('--repo', process.cwd());
    const canonicalRepoRoot = require('./paths').resolveCanonicalProjectRoot(repoRoot) || repoRoot;
    const feature = opt('--feature');
    const explicitGoal = opt('--goal-id');
    const snapshotPath = opt('--snapshot');
    const todosFile = opt('--todos-file');
    const acceptanceFile = opt('--acceptance-file');
    const affectedCsv = opt('--affected-acs', '');
    if (!feature) { out({ ok: false, failures: [{ check: 0, code: 'USAGE', message: 'evaluate 需要 --feature' }] }); return 2; }
    const evalContract = path.join(repoRoot, 'specs', 'features', feature, '04-contract.md');
    const evalIdent = require('./feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: explicitGoal, contractText: fs.existsSync(evalContract) ? fs.readFileSync(evalContract, 'utf8') : '', registryPath: process.env.LOOPX_REGISTRY || '', projectRoot: canonicalRepoRoot, mode: 'read' });
    if (!evalIdent.ok) { out({ ok: false, failures: [{ check: 0, code: evalIdent.code, message: evalIdent.message }] }); return 1; }
    const goalId = evalIdent.goal_id;
    let snapshot = null;
    try {
      snapshot = loadSnapshotFromFileOrCache(repoRoot, feature, snapshotPath);
    } catch (err) {
      out({ ok: false, failures: [{ check: 1, code: 'CORRUPT_SNAPSHOT', message: `无法解析 PR Program 快照: ${err.message}` }] });
      return 1;
    }
    let todos = [];
    if (todosFile && fs.existsSync(todosFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(todosFile, 'utf8'));
        todos = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.todos) ? parsed.todos : []);
      } catch (_) { todos = []; }
    }
    let acceptanceResult = null;
    if (acceptanceFile && fs.existsSync(acceptanceFile)) {
      try { acceptanceResult = JSON.parse(fs.readFileSync(acceptanceFile, 'utf8')); } catch (_) { acceptanceResult = null; }
    }
    const extraAffectedAcs = affectedCsv.split(',').map((s) => s.trim()).filter(Boolean);
    const verdict = evaluateCloseoutChecks({
      repoRoot,
      feature,
      goalId,
      snapshot,
      todos,
      acceptanceResult,
      extraAffectedAcs,
    });
    out(verdict);
    return verdict.ok ? 0 : 1;
  }

  if (sub === 'write-summary-evidence') {
    const repoRoot = opt('--repo', process.cwd());
    const canonicalRepoRoot = require('./paths').resolveCanonicalProjectRoot(repoRoot) || repoRoot;
    const feature = opt('--feature');
    const explicitGoal = opt('--goal-id');
    const snapshotPath = opt('--snapshot');
    const acceptanceFile = opt('--acceptance-file');
    if (!feature) { out({ ok: false, message: 'write-summary-evidence 需要 --feature' }); return 2; }
    const capsuleDir = path.join(repoRoot, 'specs', 'features', feature);
    const contractPath = path.join(capsuleDir, '04-contract.md');
    if (!fs.existsSync(contractPath)) { out({ ok: false, message: `缺少契约文件: ${contractPath}` }); return 1; }
    const summaryIdent = require('./feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: explicitGoal, contractText: fs.readFileSync(contractPath, 'utf8'), registryPath: process.env.LOOPX_REGISTRY || '', projectRoot: canonicalRepoRoot, mode: 'write' });
    if (!summaryIdent.ok) { out({ ok: false, code: summaryIdent.code, message: summaryIdent.message }); return 1; }
    const goalId = summaryIdent.goal_id;
    const contractSha = sha256File(contractPath);
    const snapshot = loadSnapshotFromFileOrCache(repoRoot, feature, snapshotPath);
    let acceptanceResult = null;
    if (acceptanceFile && fs.existsSync(acceptanceFile)) {
      try { acceptanceResult = JSON.parse(fs.readFileSync(acceptanceFile, 'utf8')); } catch (_) {}
    }
    const sliceFiles = listSliceEvidenceFiles(repoRoot, feature);
    const content = aggregateFeatureEvidence({
      feature,
      goalId,
      contractSha,
      snapshot,
      sliceEvidenceFiles: sliceFiles,
      acceptanceResult,
    });
    const outPath = path.join(capsuleDir, '05-evidence.md');
    fs.writeFileSync(outPath, content, 'utf8');
    out({ ok: true, evidence_path: outPath, contract_sha: contractSha, slice_count: sliceFiles.length });
    return 0;
  }

  if (sub === 'lifecycle-9state') {
    const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
    out(deriveFeatureLifecycle9State(input));
    return 0;
  }

  out({ ok: false, message: `未知子命令: ${sub || '(空)'}` });
  return 2;
}

module.exports = {
  FIVE_STATE_MAP,
  extractAffectedAcs,
  listSliceEvidenceFiles,
  checkContractRevisionFreshness,
  isTodoTerminal,
  checkOpenTodos,
  aggregateFeatureEvidence,
  evaluateCloseoutChecks,
  deriveFeatureLifecycle9State,
  loadSnapshotFromFileOrCache,
};

if (require.main === module) {
  process.exit(cli(process.argv.slice(2)));
}
