'use strict';
/**
 * evidence-builder.js — 结构化证据图装配器（issue #15）
 *
 * 原则：
 *   - verified 只授予本次审查进程自己量到的事实（changed_line_classification / code_volume /
 *     validation_matrix 的四门禁与 repository_required_checks / symbol_map 的 path+line）。
 *   - changed_invariant_positive 与 material_negative_or_failure 默认 unverified，只能由审查者指定
 *     仓库内已存在的测试文件路径并由主机执行 `node --test <path>` 退出码 0 后写 passed。
 *   - 判断类 evidence id 由审查者填写，主机绝不预填或回填占位句；缺失或形状不合法保持 unverified。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const { FlowFailure } = require('./runtime');
const { resolveFeatureIdentity } = require('../feature-identity');

function listFiles(diff) {
  return [...new Set([...String(diff || '').matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)].map(m => m[2]))];
}

function splitFileDiffs(diff) {
  const map = new Map();
  const text = String(diff || '');
  const re = /^diff --git a\/(.+?) b\/(.+?)$/gm;
  const matches = [...text.matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    map.set(matches[i][2], text.slice(start, end));
  }
  return map;
}

function diffStats(diff) {
  let additions = 0, deletions = 0;
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { additions, deletions };
}

function firstChangedLine(fileDiff) {
  const lines = String(fileDiff || '').split('\n');
  const added = lines.find(l => l.startsWith('+') && !l.startsWith('+++'));
  return added ? added.slice(1).trim() : '';
}

function firstChangedLineNumber(fileDiff) {
  const lines = String(fileDiff || '').split('\n');
  let lineNo = 0;
  for (const line of lines) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) lineNo = Number(hunk[1]);
    else if (line.startsWith('+') && !line.startsWith('+++')) return lineNo;
    else if (!line.startsWith('-') && !line.startsWith('\\')) lineNo++;
  }
  return lineNo || 1;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isMissingValue(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim().length === 0;
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.keys(v).length === 0;
  return false;
}

function parseGateOutcome(raw) {
  if (typeof raw === 'number') {
    return {
      ran: true,
      passed: raw === 0,
      exitCode: raw,
      detail: raw === 0 ? 'command completed successfully (exit 0)' : `FAILED (exit ${raw})`,
    };
  }
  if (isPlainObject(raw)) {
    const statusStr = String(raw.status || '');
    const ran = statusStr !== 'not_run' && statusStr !== 'unverified';
    const code = typeof raw.exit_code === 'number'
      ? raw.exit_code
      : (typeof raw.exitCode === 'number' ? raw.exitCode : (/^passed$/i.test(statusStr) ? 0 : 1));
    const passed = ran && code === 0;
    return {
      ran,
      passed,
      exitCode: ran ? code : null,
      detail: passed ? 'command completed successfully (exit 0)' : String(raw.result || statusStr || `FAILED (exit ${code})`),
    };
  }
  if (typeof raw === 'string' && /exit\s+null\b/i.test(raw)) {
    return { ran: false, passed: false, exitCode: null, detail: 'NOT_RUN' };
  }
  if (typeof raw === 'string' && raw.trim() && raw !== 'NOT_RUN' && !/^unverified$/i.test(raw.trim())) {
    const passed = /^PASSED\b/i.test(raw) || raw.trim() === '0';
    const m = raw.match(/exit\s+(-?\d+)/i);
    const exitCode = passed ? 0 : (m ? Number(m[1]) : 1);
    return {
      ran: true,
      passed,
      exitCode,
      detail: passed ? 'command completed successfully' : raw,
    };
  }
  return { ran: false, passed: false, exitCode: null, detail: 'NOT_RUN' };
}

function buildUnresolvedAttribution(command, exitCode, headOid, label) {
  const head = String(headOid || '');
  return {
    disposition: 'unresolved',
    command,
    exit_code: exitCode,
    head,
    head_revision: head,
    causal_scope_analysis: `${command} exited with code ${exitCode} at head ${head || 'unknown'} without base comparison`,
    affected_invariant_evidence: `${label} (${command}, exit_code=${exitCode}, head=${head || 'unknown'})`,
  };
}

const REPO_TEST_FILE = /^(?:\.\/)?tests\/.+\.test\.(?:js|mjs|cjs|ts)$/;

function resolveRepoTestPath(candidate, repoRoot) {
  let raw = '';
  if (typeof candidate === 'string') {
    raw = candidate.trim();
  } else if (isPlainObject(candidate)) {
    raw = String(candidate.test_path || candidate.path || candidate.file || candidate.command_or_check || '').trim();
  }
  if (!raw) return null;
  if (/^node\s+--test\s+/.test(raw)) {
    raw = raw.replace(/^node\s+--test\s+/, '').trim();
  }
  if (!raw || /^npm\b/i.test(raw) || /^NOT_RUN$/i.test(raw) || raw.startsWith('-')) return null;
  if (!/^[A-Za-z0-9_./-]+$/.test(raw)) return null;
  if (!REPO_TEST_FILE.test(raw.replace(/\\/g, '/'))) return null;
  const root = path.resolve(repoRoot || process.cwd());
  const abs = path.resolve(root, raw);
  const rel = path.relative(root, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !REPO_TEST_FILE.test(rel)) return null;
  let realRoot;
  let realAbs;
  try {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    realRoot = fs.realpathSync(root);
    realAbs = fs.realpathSync(abs);
  } catch (_) {
    return null;
  }
  const realRel = path.relative(realRoot, realAbs).replace(/\\/g, '/');
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel) || !REPO_TEST_FILE.test(realRel)) return null;
  return { abs: realAbs, rel: realRel, root: realRoot };
}

const REVIEW_THROTTLE_ENV_KEYS = [
  'REVIEW_SHORTCIRCUIT',
  'REVIEW_DEBOUNCE_SECONDS',
  'REVIEW_UPSERT_PUBLISH',
  'REVIEW_BACKOFF_BASE_MS',
  'REVIEW_MAX_RETRIES',
  'REVIEW_KEEP_PROMPT',
  'REVIEW_TWO_STAGE_ALIGNMENT',
];

function isolatedNodeTestEnv(baseEnv) {
  const src = baseEnv || process.env;
  const out = {};
  for (const k of Object.keys(src)) {
    if (!REVIEW_THROTTLE_ENV_KEYS.includes(k)) out[k] = src[k];
  }
  return out;
}

// 点名文件的预算与全量套件相同。短于套件的 120s 会把慢文件记成未完成观测。
const NAMED_TEST_TIMEOUT_MS = 600000;

function hostObservationErrorClass(res) {
  if (!res) return 'HOST_INCOMPLETE';
  const code = res.error_code || (res.error && res.error.code);
  if (res.timed_out || code === 'ETIMEDOUT') return 'ETIMEDOUT';
  if (res.signal === 'SIGKILL') return 'HOST_KILLED';
  if (res.signal) return 'HOST_SIGNAL';
  if (typeof res.status !== 'number') return 'HOST_INCOMPLETE';
  return 'ETIMEDOUT';
}

function defaultRunNodeTest(relPath, cwd) {
  return spawnSync(process.execPath, ['--test', relPath], {
    cwd,
    env: isolatedNodeTestEnv(process.env),
    encoding: 'utf8',
    timeout: NAMED_TEST_TIMEOUT_MS,
  });
}

function resolveRepoTestPaths(candidate, repoRoot) {
  let arr = null;
  if (Array.isArray(candidate)) {
    arr = candidate;
  } else if (isPlainObject(candidate)) {
    const field = candidate.test_path ?? candidate.path ?? candidate.file ?? candidate.command_or_check;
    if (Array.isArray(field)) arr = field;
  }
  if (arr) {
    if (!arr.length) return null;
    const list = [];
    for (const item of arr) {
      const r = resolveRepoTestPath(item, repoRoot);
      if (!r) return null;
      list.push(r);
    }
    return list;
  }
  const single = resolveRepoTestPath(candidate, repoRoot);
  return single ? [single] : null;
}

function buildInvariantRow(caseId, label, candidate, opts = {}) {
  // 精确 head 守卫：本地检出与审查目标不是同一提交时，在它上面跑出来的
  // passed 属于另一份代码的证据。此时不执行、不判失败，直接标 unverified。
  if (opts.headAnchored === false) {
    return {
      case_id: caseId,
      invariant_or_case: label,
      command_or_check: 'NOT_RUN',
      status: 'unverified',
      result: 'unverified: local HEAD != review target headRefOid',
      required: true,
      skip_or_failure_reason: 'unverified: repository is not checked out at the reviewed head',
    };
  }
  const resolvedList = resolveRepoTestPaths(candidate, opts.repoRoot);
  if (!resolvedList || !resolvedList.length) {
    return {
      case_id: caseId,
      invariant_or_case: label,
      command_or_check: 'NOT_RUN',
      status: 'unverified',
      result: 'unverified: requires reviewer-designated repository test path',
      required: true,
      skip_or_failure_reason: 'unverified: npm run test passing does not prove this invariant',
    };
  }
  const runner = typeof opts.runNodeTest === 'function'
    ? opts.runNodeTest
    : defaultRunNodeTest;
  for (const resolved of resolvedList) {
    const res = runner(resolved.rel, resolved.root);
    const timedOut = !res
      || typeof res.status !== 'number'
      || res.timed_out
      || res.error_code === 'ETIMEDOUT'
      || (res.error && res.error.code === 'ETIMEDOUT');
    if (timedOut) {
      const failCmd = `node --test ${resolved.rel}`;
      const head = String(opts.headOid || 'unknown');
      const errorClass = hostObservationErrorClass(res);
      return {
        case_id: caseId,
        invariant_or_case: label,
        command_or_check: failCmd,
        status: 'unverified',
        result: `NOT_RUN: ${failCmd} @ ${head}`,
        required: true,
        skip_or_failure_reason: `NOT_RUN: ${failCmd} did not finish at head ${head} (${errorClass})`,
        host_observation_incomplete: true,
        host_observation_error_class: errorClass,
      };
    }
    const exitCode = res.status;
    if (exitCode !== 0) {
      const failCmd = `node --test ${resolved.rel}`;
      return {
        case_id: caseId,
        invariant_or_case: label,
        command_or_check: failCmd,
        exit_code: exitCode,
        status: 'failed',
        result: `${failCmd} failed (exit ${exitCode})`,
        required: true,
        skip_or_failure_reason: `${failCmd} exited with code ${exitCode}`,
        failure_attribution: buildUnresolvedAttribution(failCmd, exitCode, opts.headOid, label),
      };
    }
  }
  const cmd = `node --test ${resolvedList.map(r => r.rel).join(' ')}`;
  return {
    case_id: caseId,
    invariant_or_case: label,
    command_or_check: cmd,
    exit_code: 0,
    status: 'passed',
    result: `${cmd} (exit 0)`,
    required: true,
    skip_or_failure_reason: 'not applicable: command passed',
  };
}

function summarizeValidationForSixQuestions(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const counts = { real: 0, mock: 0, not_applicable: 0 };
  const commands = [];
  const gaps = [];
  for (const row of list) {
    if (!isPlainObject(row)) continue;
    const value = row.real_vs_mock === 'real' || row.real_vs_mock === 'mock' || row.real_vs_mock === 'not_applicable'
      ? row.real_vs_mock
      : 'not_applicable';
    counts[value] += 1;
    const command = String(row.command_or_check || '').trim();
    if (command && !commands.includes(command)) commands.push(command);
    const status = String(row.status || '').toLowerCase();
    if (status && status !== 'passed') gaps.push(`${command || 'check'} (${status})`);
  }
  return { counts, commands, gaps, total: list.length };
}

function buildValidationMatrix(gates, opts = {}) {
  const names = ['typecheck', 'lint', 'build', 'test'];
  const labels = {
    typecheck: 'TypeScript strict noEmit',
    lint: 'Shell syntax + JS AST lint',
    build: 'Build artifacts and entrypoint permissions',
    test: 'Unit/integration test suite',
  };
  const rows = names.map(name => {
    const hasKey = Boolean(gates) && Object.prototype.hasOwnProperty.call(gates, name);
    const outcome = parseGateOutcome(hasKey ? gates[name] : undefined);
    const cmd = 'npm run ' + name;
    if (outcome.passed) {
      return {
        case_id: name,
        invariant_or_case: labels[name],
        command_or_check: cmd,
        exit_code: 0,
        status: 'passed',
        result: outcome.detail,
        required: true,
        skip_or_failure_reason: 'not applicable: command passed',
        ...(opts.receiptBound ? { receipt_bound: true } : {}),
      };
    }
    if (!outcome.ran) {
      const head = String(opts.headOid || 'unknown');
      const gap = `NOT_RUN: ${cmd} @ ${head}`;
      return {
        case_id: name,
        invariant_or_case: labels[name],
        command_or_check: cmd,
        status: 'unverified',
        result: gap,
        required: true,
        skip_or_failure_reason: gap,
        ...(opts.receiptBound ? { receipt_bound: true } : {}),
      };
    }
    const exitCode = outcome.exitCode == null ? 1 : outcome.exitCode;
    return {
      case_id: name,
      invariant_or_case: labels[name],
      command_or_check: cmd,
      exit_code: exitCode,
      status: 'failed',
      result: outcome.detail,
      required: true,
      skip_or_failure_reason: outcome.detail,
      failure_attribution: buildUnresolvedAttribution(cmd, exitCode, opts.headOid, labels[name]),
      ...(opts.receiptBound ? { receipt_bound: true } : {}),
    };
  });
  const inv = isPlainObject(opts.invariantTests) ? opts.invariantTests : {};
  rows.push(buildInvariantRow(
    'changed_invariant_positive',
    'changed invariant has a positive test',
    inv.changed_invariant_positive,
    opts,
  ));
  rows.push(buildInvariantRow(
    'material_negative_or_failure',
    'negative/failure path exercised',
    inv.material_negative_or_failure,
    opts,
  ));
  const allFourPassed = names.every(n => rows.find(r => r.case_id === n)?.status === 'passed');
  const remoteChecks = Array.isArray(opts.remoteChecks) ? opts.remoteChecks.filter(isPlainObject) : [];
  const remoteSummary = remoteChecks.length
    ? remoteChecks.map(c => `${c.name || 'check'}=${c.bucket || c.state || 'unknown'}`).join(', ')
    : '';
  rows.push({
    case_id: 'repository_required_checks',
    invariant_or_case: 'repository-required checks',
    command_or_check: remoteChecks.length
      ? 'npm run typecheck && npm run lint && npm run build && npm run test ; gh pr checks'
      : 'npm run typecheck && npm run lint && npm run build && npm run test',
    status: allFourPassed ? 'passed' : 'unverified',
    result: allFourPassed
      ? (remoteSummary ? `all repository gates executed; remote checks: ${remoteSummary}` : 'all repository gates executed')
      : (remoteSummary ? `not all repository gates passed; remote checks: ${remoteSummary}` : 'not all repository gates passed'),
    required: true,
    skip_or_failure_reason: allFourPassed ? 'not applicable: all gates passed' : 'unverified: not all repository gates exited 0',
  });
  for (const rc of remoteChecks) {
    const bucket = String(rc.bucket || '').toLowerCase();
    if (bucket === 'pass') continue;
    const slug = String(rc.name || 'check').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'check';
    const status = bucket === 'fail'
      ? 'failed'
      : (bucket === 'pending' ? 'pending' : ((bucket === 'skipping' || bucket === 'cancel') ? 'skipped' : 'unverified'));
    rows.push({
      case_id: `remote_check_${slug}`,
      invariant_or_case: `remote CI check: ${rc.name || slug}`,
      command_or_check: `gh pr checks (${rc.name || slug})`,
      status,
      result: `${rc.name || slug}: ${rc.state || rc.bucket || 'unknown'}`,
      required: status === 'failed',
      skip_or_failure_reason: status === 'failed'
        ? `remote CI check failed (${rc.state || rc.bucket || 'unknown'})`
        : `diagnostic remote CI observation (${rc.state || rc.bucket || 'unknown'})`,
    });
  }
  return rows.map((row) => ({ ...row, real_vs_mock: realVsMockForRow(row) }));
}

/**
 * Real-vs-Mock classification for a validation-matrix row. A row is `real` only
 * when a real command actually ran; any unverified/NOT_RUN row is
 * `not_applicable` so the PR body can never infer coverage from a placeholder.
 * @param {any} row
 * @returns {'real'|'not_applicable'}
 */
function realVsMockForRow(row) {
  const status = String((row && row.status) || '').toLowerCase();
  if (status !== 'passed' && status !== 'failed') return 'not_applicable';
  const command = String((row && row.command_or_check) || '');
  if (/NOT_RUN/.test(command)) return 'not_applicable';
  if (row && row.case_id === 'repository_required_checks' && status !== 'passed') return 'not_applicable';
  return 'real';
}

function extractModelInvariantCandidate(modelValidation, caseId) {
  if (!isPlainObject(modelValidation)) return null;
  if (modelValidation[caseId] !== undefined) return modelValidation[caseId];
  if (Array.isArray(modelValidation.items)) {
    const found = modelValidation.items.find(it => isPlainObject(it) && it.case_id === caseId);
    if (found) return found;
  }
  return null;
}

function buildHostValidationRow(ctx, modelValidation) {
  const baseItems = Array.isArray(ctx.validation) && ctx.validation.length
    ? ctx.validation.map(item => ({ ...item }))
    : buildValidationMatrix({}, { headOid: ctx.headOid, repoRoot: ctx.repoRoot, runNodeTest: ctx.runNodeTest });
  const labels = {
    changed_invariant_positive: 'changed invariant has a positive test',
    material_negative_or_failure: 'negative/failure path exercised',
  };
  for (const caseId of ['changed_invariant_positive', 'material_negative_or_failure']) {
    const candidate = extractModelInvariantCandidate(modelValidation, caseId);
    if (!candidate) continue;
    const evaluated = buildInvariantRow(caseId, labels[caseId], candidate, {
      headOid: ctx.headOid,
      repoRoot: ctx.repoRoot,
      runNodeTest: ctx.runNodeTest,
      headAnchored: ctx.headAnchored,
    });
    const idx = baseItems.findIndex(item => item && item.case_id === caseId);
    if (idx >= 0) baseItems[idx] = evaluated;
    else baseItems.push(evaluated);
  }
  relaxUnprojectedGates(baseItems);
  return {
    status: 'verified',
    items: baseItems,
  };
}

function relaxUnprojectedGates(items) {
  const names = ['typecheck', 'lint', 'build', 'test'];
  const invariantPassed = items.some(it =>
    (it.case_id === 'changed_invariant_positive' || it.case_id === 'material_negative_or_failure')
    && it.status === 'passed');
  if (!invariantPassed) return;
  const gateRows = items.filter(it => names.includes(it.case_id));
  if (!gateRows.length || gateRows.every(it => it.status === 'passed')) return;
  if (gateRows.some(it => it.status === 'failed')) return;
  // 没有同一 head 收据时，NOT_RUN 仍是必填缺口。点名测试不能代替缺失的四门禁。
  if (!gateRows.every(it => it.receipt_bound === true)) return;
  const reason = 'NOT_RUN: same-head receipt recorded this gate as not run; a named test passed and no gate exited with a numeric failure';
  for (const it of gateRows) {
    if (it.status !== 'passed') {
      it.required = false;
      it.skip_or_failure_reason = reason;
    }
  }
  const repo = items.find(it => it.case_id === 'repository_required_checks');
  if (repo && repo.status !== 'passed') {
    repo.required = false;
    repo.skip_or_failure_reason = reason;
  }
}

const OBJECT_FACT_FIELDS = new Set(['compatibility_assessment']);

function copyReviewerFactField(modelRow, key) {
  if (!isPlainObject(modelRow) || isMissingValue(modelRow[key])) return undefined;
  if (OBJECT_FACT_FIELDS.has(key) && !isPlainObject(modelRow[key])) return undefined;
  return modelRow[key];
}

const COMPAT_DEFAULT_FIELDS = ['decision', 'reason'];
const COMPAT_DEFAULT_APPLICABLE_FIELDS = [
  'deployment_boundary',
  'consumer_inventory',
  'persisted_contract',
  'simpler_alternative',
  'validation_evidence',
];

// LoopX result_check rejects a partial compatibility_assessment; a truthy
// object alone must not mark code_volume verified, or Stage 2 skips repair.
function compatibilityAssessmentComplete(spec, ca) {
  if (!isPlainObject(ca)) return false;
  const s = isPlainObject(spec) ? spec : {};
  const list = (v, d) => (Array.isArray(v) && v.length ? v : d);
  if (list(s.fields, COMPAT_DEFAULT_FIELDS).some(f => isMissingValue(ca[f]))) return false;
  const decisions = list(s.decision_values, []);
  if (decisions.length && !decisions.includes(ca.decision)) return false;
  if (ca.decision === 'not_applicable') return true;
  if (list(s.applicable_fields, COMPAT_DEFAULT_APPLICABLE_FIELDS).some(f => isMissingValue(ca[f]))) return false;
  const boundaries = list(s.deployment_boundary_values, []);
  if (boundaries.length && !boundaries.includes(ca.deployment_boundary)) return false;
  return true;
}

function factRowStatus(req, row) {
  const fields = Array.isArray(req && req.fields) ? req.fields : [];
  if (fields.some(field => isMissingValue(row[field]))) return 'unverified';
  if (fields.includes('compatibility_assessment')
    && !compatibilityAssessmentComplete(req && req.compatibility_assessment, row.compatibility_assessment)) {
    return 'unverified';
  }
  if (Array.isArray(req && req.verdict_values) && req.verdict_values.length && !req.verdict_values.includes(row.verdict)) {
    return 'unverified';
  }
  return 'verified';
}

function buildChangedLineClassificationRow(ctx, req, modelRow) {
  const row = {
    files: ctx.files.slice(),
    additions: ctx.stats.additions,
    deletions: ctx.stats.deletions,
  };
  const behaviorRole = copyReviewerFactField(modelRow, 'behavior_role');
  if (behaviorRole !== undefined) row.behavior_role = behaviorRole;
  row.status = factRowStatus(req, row);
  return row;
}

function buildCodeVolumeRow(ctx, req, modelRow) {
  const row = {
    additions: ctx.stats.additions,
    deletions: ctx.stats.deletions,
    changed_line_shape: `${ctx.stats.additions} additions / ${ctx.stats.deletions} deletions`,
  };
  for (const key of [
    'largest_production_hotspots',
    'active_call_site_evidence',
    'compatibility_assessment',
    'verdict',
    'highest_value_simplification',
    'behavior_preserving_validation',
  ]) {
    const value = copyReviewerFactField(modelRow, key);
    if (value !== undefined) row[key] = value;
  }
  row.additions = ctx.stats.additions;
  row.deletions = ctx.stats.deletions;
  row.changed_line_shape = `${ctx.stats.additions} additions / ${ctx.stats.deletions} deletions`;
  row.status = factRowStatus(req, row);
  return row;
}

function buildSymbolMapRow(req, ctx, modelRow) {
  const anchors = ctx.files.map(file => ({
    path: file,
    line: firstChangedLineNumber(ctx.fileDiffs.get(file) || ''),
  }));
  const byPath = new Map(anchors.map(item => [item.path, item]));
  const itemFields = Array.isArray(req.item_fields) && req.item_fields.length
    ? req.item_fields
    : [
        'path',
        'line',
        'symbol',
        'responsibility',
        'before_after_behavior',
        'input_or_pre_state',
        'critical_branch_or_invariant',
        'callee_or_side_effect',
        'return_or_consumer',
        'failure_fallback_or_retry_owner',
        'caller_evidence',
      ];
  const minItems = req.item_count && typeof req.item_count.minimum === 'number' ? req.item_count.minimum : 2;
  const maxItems = req.item_count && typeof req.item_count.maximum === 'number' ? req.item_count.maximum : 5;
  const hostItems = anchors.slice(0, maxItems);
  const unverified = { status: 'unverified', items: hostItems };
  if (!isPlainObject(modelRow) || modelRow.status !== 'verified' || !Array.isArray(modelRow.items)) {
    return unverified;
  }
  const candidateItems = modelRow.items.slice(0, maxItems);
  if (candidateItems.length < minItems || candidateItems.some(it => !isPlainObject(it))) {
    return unverified;
  }
  if (candidateItems.some(it => !byPath.has(it.path))) return unverified;
  const mergedItems = candidateItems.map(it => {
    const anchor = byPath.get(it.path);
    return { ...it, path: anchor.path, line: anchor.line };
  });
  const complete = mergedItems.every(it => itemFields.every(f => !isMissingValue(it[f])));
  if (!complete) return unverified;
  return { status: 'verified', items: mergedItems };
}

function extractNotApplicableReason(modelRow) {
  if (!isPlainObject(modelRow)) return '';
  if (typeof modelRow.reason === 'string' && modelRow.reason.trim()) return modelRow.reason.trim();
  for (const [k, v] of Object.entries(modelRow)) {
    if (k === 'status' || k === 'verdict') continue;
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function isNotApplicableDeclaration(id, modelRow, req) {
  if (!isPlainObject(modelRow)) return false;
  if (id === 'problem_context' || id === 'walkthroughs') return false;
  if (Array.isArray(req && req.verdict_values) && req.verdict_values.length && !req.verdict_values.includes('not_applicable')) {
    return false;
  }
  const hasNaTag = modelRow.status === 'not_applicable'
    || (modelRow.verdict === 'not_applicable' && (!Array.isArray(req.verdict_values) || req.verdict_values.includes('not_applicable')));
  if (!hasNaTag) return false;
  return Boolean(extractNotApplicableReason(modelRow));
}

function coerceScalarText(val) {
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && val.length && val.every(item => typeof item === 'string')) {
    const joined = val.map(s => s.trim()).filter(Boolean).join('；');
    if (joined) return joined;
  }
  return val;
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

const PROBLEM_CONTEXT_TEXT_FIELDS = [
  'goal_basis',
  'author_claim',
  'old_behavior',
  'affected_caller_or_operator',
  'compounding_cost',
  'before_after_scenario',
  'smaller_fix_analysis',
  'observable_outcome',
  'non_goals',
  'remaining_gap',
  'next_step',
  'boundary_reason',
  'reason',
  'minimum_repair',
];

const PROBLEM_PUBLICATION_FIELDS = [
  'affected_caller_or_operator',
  'before_after_scenario',
  'observable_outcome',
  'non_goals',
];

const ARCH_MECHANISM_FIELDS = [
  'mechanism',
  'responsibility',
  'owning_boundary',
  'activation_and_default',
  'failure_and_recovery',
  'placement_basis',
];

const ARCH_RESPONSIBILITIES = new Set(['invariant', 'policy', 'provider_io', 'projection', 'local_helper']);

function normalizeJudgmentInput(id, modelRow) {
  if (!isPlainObject(modelRow)) return modelRow;
  const copy = { ...modelRow };
  if (id === 'problem_context') {
    for (const f of PROBLEM_CONTEXT_TEXT_FIELDS) {
      if (copy[f] !== undefined) copy[f] = coerceScalarText(copy[f]);
    }
  } else if (id === 'change_proportionality' && isPlainObject(copy.architecture_assessment)) {
    const aa = { ...copy.architecture_assessment };
    for (const f of ['decision', 'reason', 'current_pr_boundary', 'validation_evidence']) {
      if (aa[f] !== undefined) aa[f] = coerceScalarText(aa[f]);
    }
    if (Array.isArray(aa.mechanisms)) {
      aa.mechanisms = aa.mechanisms.map(m => {
        if (!isPlainObject(m)) return m;
        const nm = { ...m };
        for (const mf of ARCH_MECHANISM_FIELDS) {
          if (nm[mf] !== undefined) nm[mf] = coerceScalarText(nm[mf]);
        }
        if (isPlainObject(nm.effect_check)) { const ec = { ...nm.effect_check }; for (const ef of ['verdict', 'comparison', 'evidence']) if (ec[ef] !== undefined) ec[ef] = coerceScalarText(ec[ef]); nm.effect_check = ec; }
        return nm;
      });
    }
    copy.architecture_assessment = aa;
  }
  return copy;
}

function isValidJudgmentRow(id, modelRow, req, plan) {
  if (!isPlainObject(modelRow)) return false;
  if (isNotApplicableDeclaration(id, modelRow, req)) {
    return true;
  }
  const effectiveStatus = modelRow.status === undefined ? 'verified' : modelRow.status;
  if (effectiveStatus !== 'verified') return false;
  for (const field of req.fields || []) {
    if (isMissingValue(modelRow[field])) return false;
  }
  if (Array.isArray(req.verdict_values) && req.verdict_values.length) {
    if (!req.verdict_values.includes(modelRow.verdict)) return false;
  }
  if (isPlainObject(req.fields_by_verdict) && typeof modelRow.verdict === 'string') {
    for (const field of req.fields_by_verdict[modelRow.verdict] || []) {
      if (isMissingValue(modelRow[field])) return false;
    }
  }
  if (typeof req.positive_field === 'string') {
    const pos = modelRow[req.positive_field];
    if (!isPlainObject(pos)) return false;
    for (const f of req.positive_fields || []) {
      if (isMissingValue(pos[f])) return false;
    }
  }
  const negRequired = !plan || !plan.applicability || plan.applicability.negative_walkthrough_required !== false;
  if (typeof req.negative_field === 'string' && negRequired) {
    const neg = modelRow[req.negative_field];
    if (!isPlainObject(neg)) return false;
    for (const f of req.negative_fields || []) {
      if (isMissingValue(neg[f])) return false;
    }
  }
  if (id === 'problem_context') {
    for (const f of PROBLEM_PUBLICATION_FIELDS) {
      if ((req.fields || []).includes(f) && !isNonEmptyString(modelRow[f])) return false;
    }
    if (modelRow.verdict === 'justified_increment' && !isNonEmptyString(modelRow.remaining_gap)) return false;
    const oi = modelRow.outcome_impact;
    if (!isPlainObject(oi) || !isPlainObject(oi.long_horizon) || !isPlainObject(oi.user_experience)) return false;
    if (isMissingValue(oi.long_horizon.decision) || isMissingValue(oi.long_horizon.reason)) return false;
    if (isMissingValue(oi.user_experience.decision) || isMissingValue(oi.user_experience.reason)) return false;
    const vr = oi.user_experience.visual_review;
    if (!isPlainObject(vr) || isMissingValue(vr.decision) || isMissingValue(vr.reason)) return false;
    const sb = modelRow.spec_basis;
    if (!isPlainObject(sb) || isMissingValue(sb.decision) || isMissingValue(sb.spec_source) || isMissingValue(sb.reason)) return false;
    if (sb.decision === 'mapped') {
      if (isMissingValue(sb.spec_ref) || isMissingValue(sb.spec_revision) || !Array.isArray(sb.criteria) || !sb.criteria.length) return false;
    }
  }
  if (id === 'change_proportionality') {
    const aa = modelRow.architecture_assessment;
    if (!isPlainObject(aa) || !isNonEmptyString(aa.decision) || !isNonEmptyString(aa.reason)) return false;
    if (aa.decision === 'not_applicable') return aa.mechanisms == null || (Array.isArray(aa.mechanisms) && !aa.mechanisms.length);
    if (!Array.isArray(aa.mechanisms) || !aa.mechanisms.length || !isNonEmptyString(aa.current_pr_boundary) || !isNonEmptyString(aa.validation_evidence)) return false;
    const aaSpec = isPlainObject(req.architecture_assessment) ? req.architecture_assessment : {}, ecSpec = isPlainObject(aaSpec.effect_check) ? aaSpec.effect_check : null, ecReq = Boolean(ecSpec) || (Array.isArray(aaSpec.mechanism_fields) && aaSpec.mechanism_fields.includes('effect_check'));
    for (const m of aa.mechanisms) {
      if (!isPlainObject(m)) return false;
      if (ARCH_MECHANISM_FIELDS.some(mf => !isNonEmptyString(m[mf]))) return false;
      if (!ARCH_RESPONSIBILITIES.has(m.responsibility)) return false;
      if (ecReq) { const ec = m.effect_check, fields = (ecSpec && ecSpec.fields) || ['verdict', 'comparison', 'evidence'], verdicts = (ecSpec && ecSpec.verdict_values) || ['aligned', 'violated', 'not_yet_proven']; if (!isPlainObject(ec)) return false; for (const f of fields) if (!isNonEmptyString(ec[f])) return false; if (!verdicts.includes(ec.verdict)) return false; }
    }
  }
  if (id === 'observable_semantics') {
    if ((req.fields || []).includes('scope_coverage')) {
      const sc = modelRow.scope_coverage;
      if (!isPlainObject(sc) || !isNonEmptyString(sc.decision) || !isNonEmptyString(sc.reason)) return false;
      if (sc.decision !== 'not_applicable') {
        for (const f of ['authorized_scope', 'scope_source', 'enforcement_selector', 'recovery_owner']) {
          if (isMissingValue(sc[f])) return false;
        }
        if (!Array.isArray(sc.cases) || sc.cases.length < 5) return false;
      }
    }
    if ((req.fields || []).includes('decision_text_assessment')) {
      const dt = modelRow.decision_text_assessment;
      if (!isPlainObject(dt) || !isNonEmptyString(dt.verdict) || !isNonEmptyString(dt.checked_scope) || !isNonEmptyString(dt.reason)) return false;
      if (dt.verdict !== 'not_applicable') {
        if (isMissingValue(dt.consumer) || !Array.isArray(dt.clause_comparisons) || !dt.clause_comparisons.length
            || !Array.isArray(dt.counterfactuals) || !dt.counterfactuals.length || isMissingValue(dt.evidence_refs)) {
          return false;
        }
        if (dt.verdict === 'intentional_change_validated' && isMissingValue(dt.authorization_basis)) return false;
      }
    }
  }
  if (id === 'repository_reuse' && (req.fields || []).includes('state_model_assessment')) {
    const sm = modelRow.state_model_assessment;
    if (!isPlainObject(sm) || isMissingValue(sm.classification) || isMissingValue(sm.reason)) return false;
  }
  return true;
}

function buildJudgmentRow(id, req, plan, modelRow) {
  if (!isPlainObject(modelRow)) return { status: 'unverified' };
  const normalized = normalizeJudgmentInput(id, modelRow);
  if (!isValidJudgmentRow(id, normalized, req, plan)) {
    if (id === 'problem_context') {
      const out = { status: 'unverified' };
      for (const k of ['affected_caller_or_operator', 'before_after_scenario', 'observable_outcome', 'non_goals', 'remaining_gap']) {
        if (typeof normalized[k] === 'string' && normalized[k].trim()) out[k] = normalized[k].trim();
      }
      return out;
    }
    return { status: 'unverified' };
  }
  const out = { ...normalized };
  if (isNotApplicableDeclaration(id, normalized, req)) {
    const reason = extractNotApplicableReason(normalized);
    // LoopX result_check.py requires status === 'verified' for all approval-consistent rows,
    // while using verdict === 'not_applicable' (when in verdict_values) and non-empty fields.
    out.status = 'verified';
    if (Array.isArray(req.verdict_values) && req.verdict_values.includes('not_applicable')) {
      out.verdict = 'not_applicable';
    }
    for (const field of req.fields || []) {
      if (isMissingValue(out[field])) {
        out[field] = `not_applicable: ${reason}`;
      }
    }
    if (id === 'semantic_alignment' && out.verdict === 'not_applicable') {
      const allowedCandidates = Array.isArray(req.candidate_decisions) ? req.candidate_decisions : [];
      if (!allowedCandidates.includes(out.candidate_decision)
          || ['extend_vocabulary', 'create_vocabulary', 'compatibility_only'].includes(out.candidate_decision)) {
        delete out.candidate_decision;
      }
    }
    return out;
  }
  if (out.status === undefined) out.status = 'verified';
  return out;
}

function buildEvidenceGraph({ contract, plan, diff, headOid, pr, motivation, validation, modelEvidence, repoRoot, runNodeTest, headAnchored }) {
  const reqs = new Map((contract && contract.evidence_requirements || []).map(r => [r.evidence_id, r]));
  const requiredIds = Array.isArray(plan && plan.required_evidence_ids) ? plan.required_evidence_ids : [];
  const ctx = {
    feature: (plan && plan.feature) || 'review-evidence-graph',
    headOid: String(headOid || ''),
    pr,
    motivation,
    diff: String(diff || ''),
    files: listFiles(diff),
    fileDiffs: splitFileDiffs(diff),
    stats: diffStats(diff),
    validation: Array.isArray(validation) ? validation : [],
    repoRoot,
    runNodeTest,
    headAnchored,
  };
  const out = {};
  for (const id of requiredIds) {
    const req = reqs.get(id) || {};
    const modelRow = isPlainObject(modelEvidence) ? modelEvidence[id] : null;
    if (id === 'validation_matrix') {
      out[id] = buildHostValidationRow(ctx, modelRow);
    } else if (id === 'changed_line_classification') {
      out[id] = buildChangedLineClassificationRow(ctx, req, modelRow);
    } else if (id === 'code_volume') {
      out[id] = buildCodeVolumeRow(ctx, req, modelRow);
    } else if (id === 'symbol_map') {
      out[id] = buildSymbolMapRow(req, ctx, modelRow);
    } else {
      out[id] = buildJudgmentRow(id, req, plan, modelRow);
    }
  }
  return out;
}

function describeFileFromDiff(file, fileDiff) {
  if (!fileDiff) return 'NOT_PROVIDED（diff 中无该文件明细）';
  if (/Binary files/.test(fileDiff)) return '二进制文件，diff 不可读（NOT_PROVIDED）';
  const stats = diffStats(fileDiff);
  const first = firstChangedLine(fileDiff) || '无新增行';
  return '实际 diff：+' + stats.additions + ' / -' + stats.deletions + '；首个新增行：' + first.slice(0, 160);
}

function scanDiff(diff) {
  const findings = [];
  const rules = [
    { re: /\beval\s*\(/, rule: 'dynamic-eval' },
    { re: /dangerouslySetInnerHTML/, rule: 'raw-html-injection' },
    { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, rule: 'private-key' },
    { re: /\bTODO\b|\bFIXME\b/, rule: 'tracked-todo' },
  ];
  for (const line of String(diff || '').split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const { re, rule } of rules) if (re.test(line)) findings.push({ rule, line: line.slice(0, 200) });
  }
  return findings;
}

const ATTACH_SCHEMA = 'loopx_flow_evidence_attach_v1';
const SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const J = (/** @type {any} */ value) => JSON.stringify(value, null, 2) + '\n';
const EVIDENCE_HELP = [
  '用法: loopx-flow evidence attach <feature> [options]',
  '',
  '将 PRD/Design/Contract/05-evidence/PR/review 六类资料经 LoopX 原生',
  'authority-source 接口回挂到 Goal。默认 dry-run 零写入。',
  '',
  '选项:',
  '  --execute         真实写入原生 authority registry',
  '  --dry-run         仅预检（默认，与 --execute 互斥）',
  '  --goal-id <gid>   显式指定 Goal（须与 Resolver 一致）',
  '  --pr <number>     指定 PR 编号（否则按当前分支查 open PR）',
  '  --slice <id>      指定切片（默认读取分支/全量 05-evidence.md）',
  '',
].join('\n');

class EvidenceError extends FlowFailure {
  /** @param {string} message @param {number} [exitCode] @param {string} [code] */
  constructor(message, exitCode = 1, code = '') {
    super(message, exitCode);
    this.name = 'EvidenceError';
    this.code = code;
  }
}

/** @param {string} message @param {number} [code] @param {string} [errCode] */
function fail(message, code = 1, errCode = '') {
  throw new EvidenceError(`[-] [FAIL-CLOSED] ${message}`, code, errCode);
}

/** @param {string} text @param {string[]} refs */
function scrub(text, refs) {
  let out = String(text || '');
  for (const ref of refs) {
    if (ref) out = out.split(ref).join('[redacted-ref]');
  }
  return out;
}

/** @param {string} file */
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** @param {string} abs @param {string} root */
function relPath(abs, root) {
  return path.relative(root, abs).split(path.sep).join('/');
}

/** @param {any} ctx */
function gitHead(ctx) {
  try {
    if (!ctx || typeof ctx.git !== 'function') return '';
    const r = ctx.git(['-C', ctx.projectRoot, 'rev-parse', 'HEAD']);
    return String((r && r.stdout) || '').trim().toLowerCase();
  } catch (_) {
    return '';
  }
}

/** @param {string[]} argv */
function parseAttachArgs(argv) {
  const out = {
    feature: '', slice: '', pr: '', execute: false, dryRun: false, goalId: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (['--goal-id', '--pr', '--slice'].includes(arg)) {
      const value = argv[++i] || '';
      if (!value) fail(`evidence attach ${arg} 需要参数值`, 2);
      if (arg === '--goal-id') out.goalId = value;
      else if (arg === '--slice') out.slice = value;
      else {
        if (!/^\d+$/.test(value)) fail('evidence attach --pr 必须是正整数 PR 编号', 2);
        out.pr = value;
      }
    } else if (arg === '--execute') out.execute = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg.startsWith('--')) fail(`evidence attach 未知参数: ${arg}`, 2);
    else if (out.feature) fail(`evidence attach 只接受一个 <feature>，多余参数: ${arg}`, 2);
    else out.feature = arg;
  }
  if (out.execute && out.dryRun) fail('evidence attach --execute 与 --dry-run 互斥，不能同时指定。', 2);
  if (!out.feature) fail('evidence attach 缺少 <feature>。', 2);
  return out;
}

/** @param {any} ctx @param {string} feature */
function capsuleDir(ctx, feature) {
  const active = ctx.featurePath(feature);
  if (fs.existsSync(active)) return { dir: active, archived: false };
  const archived = ctx.archivedFeaturePath(feature);
  if (fs.existsSync(archived)) return { dir: archived, archived: true };
  fail(`未找到 Feature 胶囊: ${feature}`);
  return { dir: '', archived: false };
}

/**
 * @param {any} ctx
 * @param {string} feature
 */
function resolveGoal(ctx, feature, opts) {
  const cap = capsuleDir(ctx, feature);
  const contractFile = path.join(cap.dir, '04-contract.md');
  if (!fs.existsSync(contractFile)) fail(`未找到契约文件: ${relPath(contractFile, ctx.projectRoot)}`);
  if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry();
  if (!ctx.registryPath || !fs.existsSync(ctx.registryPath)) {
    fail(`未找到 LoopX 项目 registry: ${ctx.registryPath || '(empty)'}`);
  }
  const contractText = fs.readFileSync(contractFile, 'utf8');
  const ident = resolveFeatureIdentity({
    cliFeature: feature,
    cliGoalId: opts.goalId || '',
    cliSlice: opts.slice || (typeof ctx.sliceFromBranch === 'function' ? ctx.sliceFromBranch() : ''),
    branch: typeof ctx.branch === 'function' ? ctx.branch() : '',
    contractText,
    registryPath: ctx.registryPath,
    projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '',
    mode: 'write',
  });
  if (!ident || !ident.ok || !ident.goal_id) {
    const code = ident && ident.code ? ident.code : 'GOAL_RESOLVE_FAILED';
    const message = ident && ident.message ? ident.message : 'unknown resolver error';
    fail(`evidence attach Goal 身份解析失败 (${code}): ${message}`);
  }
  let registry = null;
  try { registry = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8')); } catch (_) { registry = null; }
  const goals = registry && Array.isArray(registry.goals) ? registry.goals : [];
  const names = [ident.goal_id, `${feature}-feature`];
  const goal = goals.find((/** @type {any} */ item) => item && names.includes(String(item.id || item.goal_id || '')));
  if (!goal) fail(`目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: ${ident.goal_id})`);
  const progress = goal.control_plane && goal.control_plane.progress_review
    ? goal.control_plane.progress_review
    : goal.progress_review;
  const locked = String((progress && progress.contract_revision) || '');
  if (!locked) fail(`契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION): ${ident.goal_id}`);
  return {
    feature,
    goalId: ident.goal_id,
    cap,
    contractFile,
    contractSha: sha256File(contractFile),
    lockedContractSha: locked,
  };
}

/**
 * Native readback. Any non-native / unsupported shape is isolated so that
 * non-blocking hooks can skip silently instead of warning on legacy fakes.
 * @param {any} ctx
 * @param {string} goalId
 */
function listSources(ctx, goalId) {
  const all = [];
  let offset = 0;
  for (let page = 0; page < 100; page += 1) {
    const r = ctx.loopxRun([
      '--format', 'json', 'authority-sources', '--goal-id', goalId,
      '--offset', String(offset), '--limit', '100',
    ]);
    if (!r || r.status !== 0) {
      const detail = String((r && (r.stderr || r.stdout || r.error)) || '').trim().slice(0, 300);
      return { supported: false, reason: detail || 'authority-sources command failed' };
    }
    let payload = null;
    try { payload = JSON.parse(String(r.stdout || '').trim()); } catch (_) { payload = null; }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.sources)) {
      return { supported: false, reason: 'authority-sources payload lacks sources array' };
    }
    all.push(...payload.sources);
    const next = typeof payload.next_offset === 'number' ? payload.next_offset : null;
    if (next === null || next <= offset || payload.sources.length === 0) break;
    offset = next;
  }
  return { supported: true, sources: all };
}

/** @param {string} feature @param {string} kind @param {string} [suffix] */
function sourceIds(feature, kind, suffix = '') {
  const tail = suffix ? `.${suffix}` : '';
  return {
    source_id: `wf.${feature}.${kind}${tail}`,
    logical_source_id: `wf:${feature}:${kind}${tail.replace(/\./g, ':')}`,
  };
}

/** @param {any} ctx @param {string} base @param {string} scope */
function readGateReceipt(ctx, base, scope) {
  const stateDir = path.join(ctx.projectRoot, '.loopx', 'state');
  const candidates = [];
  if (scope && scope !== 'full') {
    candidates.push(path.join(stateDir, `gate-results-${scope.replace(/[^A-Za-z0-9._-]/g, '_')}.json`));
  }
  candidates.push(path.join(stateDir, 'gate-results.json'));
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && typeof data === 'object') return data;
    } catch (_) { /* try next */ }
  }
  return null;
}

/** @param {any} receipt */
function gateStatusOf(receipt) {
  if (!receipt) return 'not_run';
  const gates = Array.isArray(receipt.gates) ? receipt.gates : [];
  const required = ['typecheck', 'lint', 'build', 'test'];
  const passed = required.every((name) =>
    gates.some((/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0));
  return passed ? 'gates_passed' : 'gates_not_green';
}

/**
 * @param {any} ctx
 * @param {any} env
 * @param {string} feature
 * @param {string} kind
 * @param {string} suffix
 * @param {string} file
 * @param {Record<string, string>} fields
 */
function docArtifact(ctx, env, feature, kind, suffix, file, fields) {
  const ids = sourceIds(feature, kind, suffix);
  const exists = Boolean(file) && fs.existsSync(file);
  const revision = exists ? sha256File(file) : 'missing';
  return {
    ...ids,
    source_ref: exists ? relPath(file, ctx.projectRoot) : `${env.featureRel}/${path.basename(file || 'file')}`,
    source_kind: 'doc',
    role: fields.role,
    revision,
    freshness: exists ? (fields.freshness || 'current') : 'unavailable',
    owner_status: fields.owner_status || 'workflow_owned',
    gate_status: exists ? (fields.gate_status || 'not_applicable') : 'not_available',
    exists,
  };
}

/** @param {any} ctx @param {any} opts @param {any} resolved */
function resolvePr(ctx, opts, resolved) {
  let pr = String(opts.pr || '').trim();
  const branch = opts.branch || (typeof ctx.branch === 'function' ? ctx.branch() : '');
  if (!pr && opts.autoPr) {
    try {
      if (ctx.gh && typeof ctx.gh.findPrNumberByHead === 'function') {
        const found = String(ctx.gh.findPrNumberByHead(branch || `feature/${resolved.feature}`) || '').trim();
        if (/^\d+$/.test(found)) pr = found;
      }
    } catch (_) { /* discovery is best-effort */ }
  }
  if (!pr) return null;
  let snap = opts.prSnapshot || null;
  if (!snap || !snap.pr) {
    try {
      if (ctx.gh && typeof ctx.gh.getPrSnapshot === 'function') snap = ctx.gh.getPrSnapshot(pr);
    } catch (_) { snap = null; }
  }
  if (!snap || !snap.ok || !snap.pr || typeof snap.pr !== 'object') {
    fail(`无法读取 PR #${pr} 快照，拒绝伪造 PR/review 来源`);
  }
  const prObj = snap.pr;
  const state = String(prObj.state || 'OPEN').toUpperCase();
  const head = String(prObj.headRefOid || prObj.head || opts.head || '').toLowerCase();
  const localHead = opts.head ? String(opts.head).toLowerCase() : gitHead(ctx);
  const url = String(prObj.url || prObj.html_url || '');
  const ref = url || `pr-ref://${pr}@${head || 'unknown'}`;
  return {
    number: pr,
    head,
    state,
    ref,
    current: state === 'OPEN' && (!localHead || !head || localHead === head),
  };
}

/** @param {any} ctx @param {any} opts @param {any} prInfo @param {string} feature */
function reviewArtifact(ctx, opts, prInfo, feature) {
  if (!prInfo) return null;
  const head = prInfo.head;
  const cacheRel = `.loopx/cache/reviews/${prInfo.number}@${head}.json`;
  const cacheAbs = path.join(ctx.projectRoot, cacheRel);
  let payload = null;
  let hasCache = false;
  if (fs.existsSync(cacheAbs)) {
    hasCache = true;
    try { payload = JSON.parse(fs.readFileSync(cacheAbs, 'utf8')); } catch (_) { payload = null; }
  }
  let verdict = '';
  let reviewHead = head;
  if (payload && typeof payload === 'object') {
    verdict = String(payload.verdict || (payload.result_payload && payload.result_payload.verdict) || '').trim();
    if (payload.head_oid) reviewHead = String(payload.head_oid).toLowerCase();
  }
  if (!verdict && opts.verdict && opts.head) {
    verdict = String(opts.verdict).trim();
    reviewHead = String(opts.head).toLowerCase();
  }
  if (!verdict || !reviewHead) return null;
  const head12 = reviewHead.slice(0, 12);
  const ids = sourceIds(feature, 'review', `${prInfo.number}.${head12}`);
  const current = prInfo.current && reviewHead === prInfo.head && prInfo.state === 'OPEN';
  return {
    ...ids,
    source_ref: hasCache ? cacheRel : `review-ref://${prInfo.number}@${head12}`,
    source_kind: 'review',
    role: 'review_verdict',
    revision: `${head12}:${verdict}`,
    freshness: current ? 'current' : 'stale',
    owner_status: verdict,
    gate_status: current ? 'exact_head' : 'stale_head',
    exists: true,
  };
}

/** @param {any} ctx @param {any} opts @param {any} resolved @param {any} sources */
function buildDesired(ctx, opts, resolved, sources) {
  const feature = resolved.feature;
  const baseRel = relPath(resolved.cap.dir, ctx.projectRoot);
  const env = { featureRel: baseRel };
  const artifacts = [];
  const prdFile = path.join(resolved.cap.dir, '00-prd.md');
  artifacts.push(docArtifact(ctx, env, feature, 'prd', '', prdFile, { role: 'workflow_prd' }));
  const designFile = path.join(resolved.cap.dir, '02-design.md');
  artifacts.push(docArtifact(ctx, env, feature, 'design', '', designFile, { role: 'workflow_design' }));
  const contract = docArtifact(ctx, env, feature, 'contract', '', resolved.contractFile, { role: 'workflow_contract' });
  const contractMatch = resolved.lockedContractSha === resolved.contractSha;
  contract.freshness = contractMatch ? 'current' : 'stale';
  contract.gate_status = contractMatch ? 'gate1_locked' : 'gate1_stale';
  artifacts.push(contract);

  const slice = String(opts.slice || '').trim();
  const scope = slice && slice !== 'full' && slice !== 'spec' ? slice : 'full';
  let evidenceFile = '';
  if (scope !== 'full') {
    const scoped = path.join(resolved.cap.dir, 'evidence', `${scope}.md`);
    if (fs.existsSync(scoped)) evidenceFile = scoped;
  }
  if (!evidenceFile) evidenceFile = path.join(resolved.cap.dir, '05-evidence.md');
  const receipt = evidenceFile && fs.existsSync(evidenceFile)
    ? readGateReceipt(ctx, resolved.cap.dir, scope)
    : null;
  const localHead = gitHead(ctx);
  const receiptHead = receipt && (receipt.head || receipt.head_commit) ? String(receipt.head || receipt.head_commit).toLowerCase() : '';
  const evidence = docArtifact(ctx, env, feature, 'evidence', scope, evidenceFile, {
    role: 'workflow_evidence',
    owner_status: 'generated',
    gate_status: gateStatusOf(receipt),
  });
  if (evidence.exists) {
    if (receiptHead) {
      // Keep receipt head for freshness while binding same-head content changes into revision.
      evidence.revision = `${receiptHead}:${sha256File(evidenceFile)}`;
      evidence.freshness = !localHead || receiptHead === localHead ? 'current' : 'stale';
    } else {
      evidence.revision = sha256File(evidenceFile);
      evidence.freshness = 'current';
    }
  }
  artifacts.push(evidence);

  const prInfo = resolvePr(ctx, opts, resolved);
  if (prInfo) {
    const prIds = sourceIds(feature, 'pr', prInfo.number);
    artifacts.push({
      ...prIds,
      source_ref: prInfo.ref,
      source_kind: 'github_pr',
      role: 'change_request',
      revision: prInfo.head || 'unknown',
      freshness: prInfo.current ? 'current' : 'stale',
      owner_status: prInfo.state.toLowerCase(),
      gate_status: prInfo.current ? 'current_head' : 'stale_head',
      exists: true,
    });
    const review = reviewArtifact(ctx, opts, prInfo, feature);
    if (review) artifacts.push(review);
  }
  const warnings = [];
  if (!prInfo) warnings.push('未发现当前 PR，跳过 PR/review 来源投影');
  else if (!artifacts.some((a) => a.role === 'review_verdict')) {
    warnings.push(`PR #${prInfo.number} 尚无精确 head 审查缓存，跳过 review 来源投影`);
  }
  for (const item of artifacts) {
    if (existingById(sources, item.source_id) == null && !item.exists && item.freshness === 'unavailable') {
      warnings.push(`来源文件缺失，登记为 unavailable: ${item.logical_source_id}`);
    }
  }
  return { artifacts, warnings };
}

/** @param {any[]} sources @param {string} id */
function existingById(sources, id) {
  return (sources || []).find((s) => s && s.id === id) || null;
}

/** @param {any} desired @param {any} existing */
function sameMetadata(desired, existing) {
  if (!existing) return false;
  return String(existing.role || '') === desired.role
    && String(existing.source_kind || '') === desired.source_kind
    && String(existing.revision || '') === String(desired.revision || '')
    && String(existing.freshness || '') === desired.freshness
    && String(existing.owner_status || '') === String(desired.owner_status || '')
    && String(existing.gate_status || '') === String(desired.gate_status || '');
}

/** @param {any[]} desiredArtifacts @param {any[]} existingSources @param {string} feature @param {boolean} hasPrContext */
function buildOps(desiredArtifacts, existingSources, feature, hasPrContext) {
  const ops = [];
  const desiredIds = new Set();
  for (const item of desiredArtifacts) {
    desiredIds.add(item.source_id);
    const existing = existingById(existingSources, item.source_id);
    let action = 'unchanged';
    if (!existing) action = 'register';
    else if (String(existing.role || '') !== item.role || String(existing.source_kind || '') !== item.source_kind) {
      action = 'register';
    } else if (!sameMetadata(item, existing)) action = 'update';
    item.action = action;
    if (action === 'register') {
      ops.push({ action, source_id: item.source_id, logical_source_id: item.logical_source_id, payload: item, artifact: item });
    } else if (action === 'update') {
      const updates = {
        freshness: item.freshness,
        owner_status: item.owner_status,
        gate_status: item.gate_status,
        revision: item.revision,
      };
      ops.push({ action, source_id: item.source_id, logical_source_id: item.logical_source_id, updates, artifact: item });
    }
  }
  const prefix = `wf.${feature}.`;
  const staleSources = [];
  // No PR context (check/approve hooks): preserve existing PR/review freshness.
  if (!hasPrContext) return { ops, staleSources };
  for (const existing of existingSources || []) {
    if (!existing || typeof existing !== 'object') continue;
    const id = String(existing.id || '');
    if (!id.startsWith(prefix)) continue;
    const isPr = id.startsWith(`${prefix}pr.`);
    const isReview = id.startsWith(`${prefix}review.`);
    if (!isPr && !isReview) continue;
    if (desiredIds.has(id)) continue;
    if (String(existing.freshness || '') === 'stale') continue;
    const updates = { freshness: 'stale' };
    if (existing.revision) updates.revision = String(existing.revision);
    const tail = id.slice(prefix.length).split('.').join(':');
    const logical = `wf:${feature}:${tail}`;
    const op = { action: 'stale', source_id: id, logical_source_id: logical, updates, existing };
    ops.push(op);
    staleSources.push({ source_id: id, logical_source_id: logical, revision: String(existing.revision || ''), action: 'stale' });
  }
  return { ops, staleSources };
}

/** @param {any} item */
function publicArtifact(item) {
  return {
    source_id: item.source_id,
    logical_source_id: item.logical_source_id,
    source_kind: item.source_kind,
    role: item.role,
    revision: item.revision,
    freshness: item.freshness,
    owner_status: item.owner_status,
    gate_status: item.gate_status,
    action: item.action,
  };
}

/** @param {string} goalId @param {any} p @param {boolean} dry */
function registerArgs(goalId, p, dry) {
  const args = [
    'register-authority-source', '--goal-id', goalId, '--source-id', p.source_id,
    '--source-ref', p.source_ref, '--source-kind', p.source_kind, '--role', p.role,
    '--freshness', p.freshness,
  ];
  if (p.owner_status) args.push('--owner-status', p.owner_status);
  if (p.gate_status) args.push('--gate-status', p.gate_status);
  args.push('--boundary', 'private_redacted');
  if (p.revision) args.push('--revision', p.revision);
  args.push('--no-global-sync');
  if (dry) args.push('--dry-run');
  return args;
}

/** @param {string} goalId @param {string} sourceId @param {any} updates @param {boolean} dry */
function updateArgs(goalId, sourceId, updates, dry) {
  const args = ['update-authority-source', '--goal-id', goalId, '--source-id', sourceId];
  if (updates.freshness) args.push('--freshness', updates.freshness);
  if (updates.owner_status) args.push('--owner-status', updates.owner_status);
  if (updates.gate_status) args.push('--gate-status', updates.gate_status);
  if (updates.revision) args.push('--revision', updates.revision);
  args.push('--no-global-sync');
  if (dry) args.push('--dry-run');
  return args;
}

/** @param {any} ctx @param {string} goalId @param {any[]} ops */
function preflightOps(ctx, goalId, ops) {
  for (const op of ops) {
    const refs = op.payload ? [op.payload.source_ref] : [];
    const args = op.action === 'register'
      ? registerArgs(goalId, op.payload, true)
      : updateArgs(goalId, op.source_id, op.updates, true);
    const r = ctx.loopxRun(args);
    if (!r || r.status !== 0) {
      const detail = String((r && (r.stderr || r.stdout || r.error)) || '').trim().slice(0, 400);
      fail(`原生 ${op.action} 预检失败 (${op.source_id}, exit ${r ? r.status : 'null'}): ${scrub(detail, refs)}`);
    }
  }
}

/** @param {any} ctx @param {string} goalId @param {any[]} ops */
function applyOps(ctx, goalId, ops) {
  for (const op of ops) {
    const refs = op.payload ? [op.payload.source_ref] : [];
    const args = op.action === 'register'
      ? registerArgs(goalId, op.payload, false)
      : updateArgs(goalId, op.source_id, op.updates, false);
    const label = op.action === 'register' ? 'register-authority-source' : 'update-authority-source';
    const r = ctx.loopxRun(args);
    if (!r || r.status !== 0) {
      const detail = String((r && (r.stderr || r.stdout || r.error)) || '').trim().slice(0, 400);
      fail(`${label} 失败 (${op.source_id}, exit ${r ? r.status : 'null'}): ${scrub(detail, refs)}`);
    }
  }
}

/** @param {any} source @param {string} label */
function assertSourceRedacted(source, label) {
  if (!source || typeof source !== 'object') return;
  if (source.source_ref_redacted === false || source.source_ref || source.raw_source_ref) {
    fail(`原生 authority-source 未脱敏 source_ref，需原生清理或迁移: ${label}`);
  }
}

/** @param {any[]} sources @param {string} feature */
function verifyFeatureRedaction(sources, feature) {
  const prefix = `wf.${feature}.`;
  for (const source of sources || []) {
    if (!source || typeof source !== 'object') continue;
    const id = String(source.id || '');
    if (!id.startsWith(prefix)) continue;
    assertSourceRedacted(source, id);
  }
}

/** @param {any[]} desiredArtifacts @param {any[]} staleSources @param {any} readback @param {string} feature */
function verifyReadback(desiredArtifacts, staleSources, readback, feature) {
  if (!readback.supported) fail(`原生 authority-sources 读回失败: ${readback.reason}`);
  verifyFeatureRedaction(readback.sources, feature);
  const byId = new Map();
  for (const s of readback.sources) if (s && s.id) byId.set(String(s.id), s);
  for (const item of desiredArtifacts) {
    const got = byId.get(item.source_id);
    if (!got) fail(`原生读回缺少 source-id: ${item.source_id}`);
    const checks = [
      ['role', item.role], ['source_kind', item.source_kind], ['revision', item.revision],
      ['freshness', item.freshness], ['gate_status', item.gate_status], ['owner_status', item.owner_status],
    ];
    for (const [field, expected] of checks) {
      if (expected && String(got[field] == null ? '' : got[field]) !== String(expected)) {
        fail(`原生读回字段不一致 (${item.source_id}.${field}): 期望 ${expected}，实际 ${got[field]}`);
      }
    }
    assertSourceRedacted(got, item.source_id);
  }
  for (const stale of staleSources) {
    const got = byId.get(stale.source_id);
    if (!got || String(got.freshness || '') !== 'stale') {
      fail(`旧 head 来源未降级为 stale: ${stale.source_id}`);
    }
  }
}

/** @param {any} ctx @param {any} opts */
function attachEvidence(ctx, opts = {}) {
  const feature = String(opts.feature || '').trim();
  if (!feature || !SOURCE_ID_RE.test(feature)) {
    fail('evidence attach Feature 名称非法（仅允许 [A-Za-z0-9._-] 且以字母数字开头）', 2);
  }
  if (!ctx || !ctx.loopx || !ctx.loopx.available) fail('未检测到 loopx CLI，无法执行 evidence attach。');
  const resolved = resolveGoal(ctx, feature, opts);
  const before = listSources(ctx, resolved.goalId);
  if (!before.supported) {
    fail(`原生 authority-sources 能力不可用: ${before.reason}`, 1, 'AUTHORITY_SOURCES_UNSUPPORTED');
  }
  verifyFeatureRedaction(before.sources, feature);
  const { artifacts, warnings } = buildDesired(ctx, opts, resolved, before.sources);
  const hasPrContext = artifacts.some((item) => item && item.source_kind === 'github_pr');
  const { ops, staleSources } = buildOps(artifacts, before.sources, feature, hasPrContext);
  const execute = Boolean(opts.execute);
  const dryRun = !execute || Boolean(opts.dryRun);
  if (dryRun) {
    preflightOps(ctx, resolved.goalId, ops);
    const planned = ops.length;
    const result = {
      schema_version: ATTACH_SCHEMA,
      feature,
      goal_id: resolved.goalId,
      dry_run: true,
      executed: false,
      changed: false,
      planned_changes: planned,
      operations: ops.map((op) => ({ action: op.action, source_id: op.source_id, logical_source_id: op.logical_source_id })),
      artifacts: artifacts.map(publicArtifact),
      stale_sources: staleSources,
      warnings,
    };
    return result;
  }
  preflightOps(ctx, resolved.goalId, ops);
  applyOps(ctx, resolved.goalId, ops);
  const readback = listSources(ctx, resolved.goalId);
  verifyReadback(artifacts, staleSources, readback, feature);
  return {
    schema_version: ATTACH_SCHEMA,
    feature,
    goal_id: resolved.goalId,
    dry_run: false,
    executed: true,
    changed: ops.length > 0,
    planned_changes: ops.length,
    operations: ops.map((op) => ({ action: op.action, source_id: op.source_id, logical_source_id: op.logical_source_id })),
    artifacts: artifacts.map(publicArtifact),
    stale_sources: staleSources,
    warnings,
  };
}

/** @param {any} ctx @param {string[]} argv */
function cmdEvidence(ctx, argv) {
  const sub = argv[0] || '';
  if (!sub || sub === '--help' || sub === '-h') { ctx.out(EVIDENCE_HELP); return 0; }
  if (sub !== 'attach') fail(`未知 evidence 操作: ${sub}。可用操作: attach`, 2);
  const opts = parseAttachArgs(argv.slice(1));
  const result = attachEvidence(ctx, { ...opts, autoPr: true });
  ctx.out(J(result));
  return 0;
}

/**
 * Non-blocking hook used by approve/check/pr/review. Never throws and never
 * changes the caller's exit code or Gate/Receipt/Review conclusions.
 * @param {any} ctx
 * @param {any} opts
 */
function safeProjectEvidence(ctx, opts = {}) {
  try {
    if (!ctx || !ctx.loopx || !ctx.loopx.available) return { ok: false, skipped: true, reason: 'loopx_unavailable' };
    const feature = String(opts.feature || '').trim();
    if (!feature) return { ok: false, skipped: true, reason: 'no_feature' };
    if (!ctx.registryPath || !fs.existsSync(ctx.registryPath)) {
      return { ok: false, skipped: true, reason: 'registry_missing' };
    }
    const active = typeof ctx.featurePath === 'function' ? ctx.featurePath(feature) : '';
    const archived = typeof ctx.archivedFeaturePath === 'function' ? ctx.archivedFeaturePath(feature) : '';
    if ((!active || !fs.existsSync(active)) && (!archived || !fs.existsSync(archived))) {
      return { ok: false, skipped: true, reason: 'capsule_missing' };
    }
    const result = attachEvidence(ctx, {
      ...opts,
      feature,
      execute: true,
      dryRun: false,
      autoPr: Boolean(opts.autoPr),
    });
    return { ok: true, changed: Boolean(result.changed), artifacts: result.artifacts, warnings: result.warnings };
  } catch (err) {
    if (err && err.code === 'AUTHORITY_SOURCES_UNSUPPORTED') {
      return { ok: false, skipped: true, reason: 'unsupported' };
    }
    const message = err instanceof Error ? err.message : String(err);
    if (ctx && typeof ctx.errt === 'function') {
      const first = message.split('\n')[0];
      ctx.errt(`[WARN] evidence 原生投影失败（不阻断，不改写 Gate/Receipt/审查结论）: ${first}\n`);
    }
    return { ok: false, warning: message };
  }
}

/**
 * Read-only artifact alert projection for `status --next`.
 * Returns drift_alarm-shaped items only when native authority-sources is
 * supported/readable; unsupported legacy fakes yield an empty list.
 * @param {any} ctx
 * @param {{feature?:string, goalId?:string, terminal?:string, prNumber?:string}} opts
 */
function collectArtifactAlerts(ctx, opts = {}) {
  try {
    if (opts.terminal && opts.terminal !== 'active') return [];
    const feature = String(opts.feature || '').trim();
    const goalId = String(opts.goalId || '').trim();
    if (!feature || !goalId || !ctx || !ctx.loopx || !ctx.loopx.available) return [];
    if (!ctx.registryPath || !fs.existsSync(ctx.registryPath)) return [];
    const data = listSources(ctx, goalId);
    if (!data.supported) return [];
    const sources = data.sources || [];
    const prefix = `wf.${feature}.`;
    const recovery = `loopx-flow evidence attach ${feature} --execute`;
    const alerts = [];
    const missing = (logical) => {
      alerts.push({
        kind: 'authority_source_missing',
        severity: 'WARN',
        detail: `原生 authority-source 缺失: ${logical}`,
        recovery_command: recovery,
      });
    };
    if (!sources.some((s) => s && s.id === `${prefix}prd`)) missing(`wf:${feature}:prd`);
    if (!sources.some((s) => s && s.id === `${prefix}design`)) missing(`wf:${feature}:design`);
    if (!sources.some((s) => s && s.id === `${prefix}contract`)) missing(`wf:${feature}:contract`);
    if (!sources.some((s) => s && String(s.id || '').startsWith(`${prefix}evidence.`))) {
      missing(`wf:${feature}:evidence`);
    }
    const prNumber = String(opts.prNumber || '').trim();
    if (/^\d+$/.test(prNumber)) {
      if (!sources.some((s) => s && s.id === `${prefix}pr.${prNumber}`)) {
        missing(`wf:${feature}:pr:${prNumber}`);
      }
      if (!sources.some((s) => s && String(s.id || '').startsWith(`${prefix}review.${prNumber}.`))) {
        missing(`wf:${feature}:review:${prNumber}`);
      }
    }
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      const id = String(source.id || '');
      if (!id.startsWith(prefix)) continue;
      const freshness = String(source.freshness || '').trim().toLowerCase();
      if (!freshness || freshness === 'current') continue;
      const token = freshness.replace(/[^a-z0-9_]/g, '_');
      const tail = id.slice(prefix.length).split('.').join(':');
      const logical = `wf:${feature}:${tail}`;
      alerts.push({
        kind: `authority_source_${token}`,
        severity: 'WARN',
        detail: `原生 authority-source 新鲜度=${freshness}: ${logical} revision=${source.revision || '-'}`,
        recovery_command: recovery,
      });
    }
    alerts.sort((a, b) => String(a.kind + a.detail).localeCompare(String(b.kind + b.detail)));
    return alerts;
  } catch (_) {
    return [];
  }
}

module.exports = {
  compatibilityAssessmentComplete,
  listFiles,
  splitFileDiffs,
  diffStats,
  buildValidationMatrix,
  summarizeValidationForSixQuestions,
  realVsMockForRow,
  buildEvidenceGraph,
  describeFileFromDiff,
  scanDiff,
  isolatedNodeTestEnv,
  // ADR-0036 Slice 3: native authority-source evidence projection.
  cmdEvidence,
  parseAttachArgs,
  attachEvidence,
  safeProjectEvidence,
  collectArtifactAlerts,
  sourceIds,
  _internal: { listSources, resolveGoal, buildDesired, buildOps },
};
