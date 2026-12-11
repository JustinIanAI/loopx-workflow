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
        ...(opts.receiptSource ? { receipt_source: String(opts.receiptSource) } : {}),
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
        ...(opts.receiptSource ? { receipt_source: String(opts.receiptSource) } : {}),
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
  return rows;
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
    if (aa.decision !== 'not_applicable') {
      if (!Array.isArray(aa.mechanisms) || !aa.mechanisms.length || !isNonEmptyString(aa.current_pr_boundary) || !isNonEmptyString(aa.validation_evidence)) {
        return false;
      }
      for (const m of aa.mechanisms) {
        if (!isPlainObject(m)) return false;
        if (ARCH_MECHANISM_FIELDS.some(mf => !isNonEmptyString(m[mf]))) return false;
        if (!ARCH_RESPONSIBILITIES.has(m.responsibility)) return false;
      }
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

// VerifyTree L2 主机剪枝白名单：只有显式支持 `not_applicable` 的判断类维度
// （且不在主机事实 / 跨 PR 判断范围内）才允许由主机确定性写成 not_applicable。
// 与 verify-tree.js 共用同一份集合，避免两处漂移。
const HOST_PRUNABLE_JUDGMENT_IDS = new Set([
  'default_off_isolation',
  'domain_neutrality',
  'authority_semantics',
  'typed_state_rule',
  'behavior_change_disclosure',
  'guidance_vs_obligation',
  'semantic_alignment',
  'state_projection_counterfactuals',
  'scope_coverage',
  'decision_text_assessment',
]);

// LoopX 跨切面必填维度：任何 code/behavior-bearing 变更都必须逐项核实。
// 这些维度永久禁止主机剪枝（P1-1 / ADR-0033 D1）——子树「未变」只是路径层面的
// 事实，不能证明 authority/semantics/default-off 等跨切面性质不受本次变更影响。
const LOOPX_REQUIRED_CROSS_CUTTING_DIMENSIONS = new Set([
  'authority_semantics',
  'semantic_alignment',
  'default_off_isolation',
  'domain_neutrality',
  'behavior_change_disclosure',
  'guidance_vs_obligation',
]);

// 主机剪枝候选维度：白名单内且不属于永久禁剪的跨切面必填维度。
function isHostPrunableJudgmentId(id) {
  if (!HOST_PRUNABLE_JUDGMENT_IDS.has(id)) return false;
  if (LOOPX_REQUIRED_CROSS_CUTTING_DIMENSIONS.has(id)) return false;
  if (id === 'problem_context' || id === 'walkthroughs') return false;
  return true;
}

// P2-B / ADR-0033 D10：fail-closed。只有顶层契约显式声明 `not_applicable` 枚举时，
// 主机才允许把该行确定性写成 `{ status:'verified', verdict:'not_applicable' }`。
// 缺失 `verdict_values`（例如 Codex 探针的 `{evidence_id:'typed_state_rule', fields:[...]}`）
// 或不含 `not_applicable` 时一律返回 false，绝不伪造契约未声明的裁决值。
function hostPrunableRequirement(id, req) {
  if (!isHostPrunableJudgmentId(id)) return false;
  if (!isPlainObject(req)) return false;
  return Array.isArray(req.verdict_values) && req.verdict_values.includes('not_applicable');
}

// 模型给出的实质裁决（violated/misleading/unintended_drift/blocking/...）绝不能被
// 主机剪枝覆盖成 not_applicable（P1-2 / ADR-0033 D2）。
// 只有「模型行缺失」或「原始 verdict/status 为空或 not_applicable」才允许宿主兜底。
const NON_SUBSTANTIVE_JUDGMENT_VALUES = new Set([
  '', 'not_applicable', 'not applicable', 'n/a', 'na', 'none',
]);

function hasSubstantiveModelVerdict(modelRow) {
  if (!isPlainObject(modelRow)) return false;
  for (const key of ['verdict', 'status']) {
    const raw = modelRow[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') return true;
    const value = raw.trim().toLowerCase();
    if (!NON_SUBSTANTIVE_JUDGMENT_VALUES.has(value)) return true;
  }
  return false;
}

// F3：以下字段是结构化对象/枚举/数组，绝不能塞入同一段自由文本。
// 主机剪枝要么按子契约构造合法的 `not_applicable` 形状，要么整体 fail-closed。
const STRUCTURED_EVIDENCE_FIELDS = new Set([
  'scope_coverage',
  'decision_text_assessment',
  'compatibility_assessment',
  'architecture_assessment',
  'state_model_assessment',
  'outcome_impact',
  'spec_basis',
  'rule_ownership',
  'state_projection_counterfactuals',
  'mechanisms',
  'cases',
  'clause_comparisons',
  'counterfactuals',
  'decision',
  'verdict',
  'status',
]);

// 按子契约构造最小的合法 `not_applicable` 对象（如 scope_coverage / decision_text_assessment）。
// 子契约没有 not_applicable 枚举、缺少 decision/verdict 键或含无法安全兜底的结构化字段时返回 null。
function buildNotApplicableSubObject(sub, fill) {
  if (!isPlainObject(sub)) return null;
  const fields = Array.isArray(sub.fields) ? sub.fields : [];
  const decisionKey = fields.includes('decision')
    ? 'decision'
    : (fields.includes('verdict') ? 'verdict' : null);
  if (!decisionKey) return null;
  const enumValues = Array.isArray(sub.decision_values)
    ? sub.decision_values
    : (Array.isArray(sub.verdict_values) ? sub.verdict_values : null);
  if (enumValues && !enumValues.includes('not_applicable')) return null;
  const out = { [decisionKey]: 'not_applicable' };
  for (const field of fields) {
    if (field === decisionKey) continue;
    // 子契约的必填字段里再出现结构化字段 => 无法构造合法形状，宁缺毋假。
    if (STRUCTURED_EVIDENCE_FIELDS.has(field)) return null;
    if (isMissingValue(out[field])) out[field] = fill;
  }
  return out;
}

// 主机确定性写入的 not_applicable 行：附 reason=unchanged_subtree 与精确 tree_sha 证明。
// 形状与模型自报 not_applicable 对齐（status=verified + verdict=not_applicable + 必填字段非空），
// 从而满足 LoopX result_check 的 approval-consistent 要求。
// F3：结构化/枚举/数组字段绝不接收自由文本；没有合法 not_applicable 快捷路径时输出
// `{ status:'unverified', pruned:true, tree_sha, reason }`，绝不伪造合法形状。
function buildHostPrunedRow(id, req, prune) {
  const reason = String((prune && prune.reason) || 'unchanged_subtree');
  const treeSha = prune && prune.tree_sha ? String(prune.tree_sha) : 'unavailable';
  const fill = `not_applicable: ${reason} (tree_sha=${treeSha})`;
  const base = {
    pruned: true,
    tree_sha: treeSha,
    subtree_id: (prune && prune.subtree_id) || null,
  };
  const failClosed = () => ({ status: 'unverified', ...base, reason: fill });

  // P2-B / ADR-0033 D10：顶层契约未显式声明 not_applicable 时 fail-closed。
  if (!hostPrunableRequirement(id, req)) return failClosed();

  const fields = Array.isArray(req.fields) ? req.fields : [];
  const nested = {};
  for (const field of fields) {
    if (field === 'verdict' || field === 'status') continue;
    if (!STRUCTURED_EVIDENCE_FIELDS.has(field)) continue;
    const built = (!Array.isArray(req[field]) && isPlainObject(req[field]))
      ? buildNotApplicableSubObject(req[field], fill)
      : null;
    if (!built) return failClosed();
    nested[field] = built;
  }

  const fieldsByNA = isPlainObject(req.fields_by_verdict)
    && Array.isArray(req.fields_by_verdict.not_applicable)
    ? req.fields_by_verdict.not_applicable
    : [];
  // fields_by_verdict 只承载标量字段；若出现结构化字段则无法安全兜底。
  if (fieldsByNA.some(field => STRUCTURED_EVIDENCE_FIELDS.has(field))) return failClosed();

  const out = {
    status: 'verified',
    verdict: 'not_applicable',
    reason: fill,
    not_applicable_reason: reason,
    ...base,
  };
  for (const field of fields) {
    if (field === 'verdict' || field === 'status') continue;
    if (nested[field] !== undefined) {
      out[field] = nested[field];
      continue;
    }
    if (isMissingValue(out[field])) out[field] = fill;
  }
  for (const field of fieldsByNA) {
    if (isMissingValue(out[field])) out[field] = fill;
  }
  return out;
}

function buildEvidenceGraph({ contract, plan, diff, headOid, pr, motivation, validation, modelEvidence, repoRoot, runNodeTest, headAnchored, notApplicable }) {
  const reqs = new Map((contract && contract.evidence_requirements || []).map(r => [r.evidence_id, r]));
  const pruneById = new Map();
  if (Array.isArray(notApplicable)) {
    for (const item of notApplicable) {
      if (item && typeof item.evidence_id === 'string' && !pruneById.has(item.evidence_id)) {
        pruneById.set(item.evidence_id, item);
      }
    }
  }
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
      const judged = buildJudgmentRow(id, req, plan, modelRow);
      const prune = pruneById.get(id);
      // 仅当模型行缺失、或模型原始 verdict/status 为空/N/A 时才允许 host prune；
      // 任何实质裁决（即使字段不全）必须保持 unverified（fail-closed）。
      // P2-B：维度可剪枝不等于可写 not_applicable——buildHostPrunedRow 会再按
      // hostPrunableRequirement（verdict_values 必须显式含 not_applicable）fail-closed。
      if (prune
        && judged
        && judged.status !== 'verified'
        && isHostPrunableJudgmentId(id)
        && isPlainObject(req)
        && !hasSubstantiveModelVerdict(modelRow)) {
        out[id] = buildHostPrunedRow(id, req, prune);
      } else {
        out[id] = judged;
      }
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

module.exports = {
  compatibilityAssessmentComplete,
  listFiles,
  splitFileDiffs,
  diffStats,
  buildValidationMatrix,
  buildEvidenceGraph,
  describeFileFromDiff,
  scanDiff,
  isolatedNodeTestEnv,
  HOST_PRUNABLE_JUDGMENT_IDS,
  LOOPX_REQUIRED_CROSS_CUTTING_DIMENSIONS,
  hostPrunableRequirement,
  hasSubstantiveModelVerdict,
};
