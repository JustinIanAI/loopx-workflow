// @ts-check
'use strict';

/**
 * Goal 2 S3 thin-orchestration cuts (REQ-REVIEW-7 / AC-S3-1..4):
 * - AC-S3-1: static-pass-summary.md (never credits semantic coverage V)
 * - AC-S3-2: fail-closed validation for --risk-lane / --reviewer-model-family / suggested_reasoning_effort
 * - AC-S3-3: A1 capability-negotiation dispatch for external `loopx-ext-review-prefilter`
 * - AC-S3-4: --submit `anchor_gone` diff-hunk drift precheck
 */
const { spawnSync } = require('node:child_process');
const { resolveCapability } = require('../negotiation/resolver');

const EXTENSION_ID = 'loopx-ext-review-prefilter';
const RISK_LANES = new Set(['fast_lane', 'slow_lane', 'all']);
const REVIEWER_MODEL_FAMILIES = new Set(['gpt', 'gemini', 'claude', 'deepseek', 'qwen']);
const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const CONTROL_OR_SPACE_RE = /[\s\x00-\x1f]/;

const PREFILTER_MANIFEST = {
  schema_version: 'wf_polyfill_manifest_v0',
  id: EXTENSION_ID,
  enabled_by_default: false,
  target_native: {
    capability_id: EXTENSION_ID,
    status_floor: 'experimental',
    must_be_declared: true,
    protocols: [{ id: 'review_prefilter_v1', schema_version: '1' }],
  },
  switch: { kind: 'env', name: 'LOOPX_EXT_REVIEW_PREFILTER', default: 'disabled' },
  impl: { entry: 'lib/review/thin-cuts.js', owned_paths: ['lib/review/thin-cuts.js'] },
  parity_suite: 'tests/unit/review-s3-thin-cuts.test.js',
  replay_fixtures: ['tests/unit/review-s3-thin-cuts.test.js'],
  retire_when: { schema_version: 'wf_polyfill_retire_when_v0', all: [] },
};

/** @param {string} name @param {string|undefined} value @param {Set<string>} allowed */
function validateEnumFlag(name, value, allowed) {
  if (value === undefined) return { ok: true, value: '' };
  if (typeof value !== 'string' || !value || value.startsWith('--')) {
    return { ok: false, error: `${name} 为空，拒绝执行` };
  }
  if (CONTROL_OR_SPACE_RE.test(value)) {
    return { ok: false, error: `${name} 含换行、空白或控制字符，拒绝执行` };
  }
  if (!allowed.has(value)) {
    return { ok: false, error: `${name} 非法值 "${value}"，允许: ${[...allowed].join('|')}` };
  }
  return { ok: true, value };
}

/** @param {{ riskLane?: string, reviewerModelFamily?: string, suggestedReasoningEffort?: string }} opts */
function validateThinReviewFlags(opts = {}) {
  const checks = [
    validateEnumFlag('--risk-lane', opts.riskLane, RISK_LANES),
    validateEnumFlag('--reviewer-model-family', opts.reviewerModelFamily, REVIEWER_MODEL_FAMILIES),
    validateEnumFlag('--suggested-reasoning-effort', opts.suggestedReasoningEffort, REASONING_EFFORTS),
  ];
  const failed = checks.find((c) => !c.ok);
  if (failed) return { ok: false, error: failed.error };
  return {
    ok: true,
    riskLane: checks[0].value,
    reviewerModelFamily: checks[1].value,
    suggestedReasoningEffort: checks[2].value,
  };
}

/** @param {{ preReview?: any, gateProjection?: any, headOid: string }} opts */
function buildStaticPassSummary({ preReview, gateProjection, headOid }) {
  const lines = [
    '# Static Pass Summary (Deterministic Fast-Fail)',
    '',
    `- Head: \`${String(headOid || '').toLowerCase()}\``,
    `- Pre-review L0/L1: ${preReview && preReview.ok === true ? 'PASSED' : 'UNKNOWN'}`,
  ];
  if (gateProjection && typeof gateProjection === 'object') {
    for (const [k, v] of Object.entries(gateProjection)) {
      if (k === 'source_file') continue;
      lines.push(`- ${k}: ${String(v)}`);
    }
  }
  lines.push(
    '',
    '> **重要声明（Fail-Closed 契约）**：本静态检查通过摘要仅作防重复 lint/语法提示，**绝不抵扣语义覆盖集 `V`（`verified_reuse_units`）**（does NOT credit semantic coverage `V`）。所有变更单元仍须完成语义审查后方可计入覆盖。',
    '',
  );
  return lines.join('\n');
}

/**
 * A1 capability-negotiation dispatch for `loopx-ext-review-prefilter`.
 * Unbound -> explicit `degraded_unbound`; bound & failing/timeout/invalid JSON -> fail-closed `blocked`.
 * @param {{ repoRoot?: string, pr?: number|string, headOid?: string, workDir?: string, diffPath?: string, resolverFacts?: any, runExtension?: Function }} opts
 */
function invokePrefilterExtension(opts = {}) {
  const facts = opts.resolverFacts || { catalogAvailable: false, probeStatus: 'missing', required: false };
  const resolution = resolveCapability(PREFILTER_MANIFEST, {
    required: false,
    ...facts,
  });
  const bound = Boolean(facts.bound === true || resolution.decision === 'native');
  if (!bound) {
    return {
      bound: false,
      status: 'degraded_unbound',
      extension_id: EXTENSION_ID,
      resolution: { decision: resolution.decision, reason: resolution.reason, row: resolution.row },
    };
  }
  try {
    let raw;
    if (typeof opts.runExtension === 'function') {
      raw = opts.runExtension({
        repoRoot: opts.repoRoot, pr: opts.pr, headOid: opts.headOid,
        workDir: opts.workDir, diffPath: opts.diffPath,
      });
    } else if (facts.command && Array.isArray(facts.command) && facts.command.length) {
      const [bin, ...args] = facts.command;
      const r = spawnSync(String(bin), args.map(String), {
        cwd: opts.repoRoot, encoding: 'utf8', timeout: Number(facts.timeoutMs) || 30000,
      });
      raw = { status: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error };
    } else {
      return { bound: true, status: 'blocked', extension_id: EXTENSION_ID, error: 'bound extension has no executable runner' };
    }
    if (!raw || raw.error) {
      return { bound: true, status: 'blocked', extension_id: EXTENSION_ID, error: String((raw && raw.error && raw.error.message) || (raw && raw.error) || 'extension invocation failed') };
    }
    if (typeof raw.status === 'number' && raw.status !== 0) {
      return { bound: true, status: 'blocked', extension_id: EXTENSION_ID, error: `extension exited with status ${raw.status}: ${String(raw.stderr || raw.stdout || '').slice(0, 300)}` };
    }
    const parsed = raw.parsed && typeof raw.parsed === 'object'
      ? raw.parsed
      : JSON.parse(String(raw.stdout || ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { bound: true, status: 'blocked', extension_id: EXTENSION_ID, error: 'extension output must be a JSON object' };
    }
    return { bound: true, status: 'ok', extension_id: EXTENSION_ID, output: parsed };
  } catch (err) {
    return {
      bound: true,
      status: 'blocked',
      extension_id: EXTENSION_ID,
      error: `extension fail-closed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** @param {string} diff @returns {Map<string, Array<[number, number]>>} */
function parseDiffHunkRanges(diff) {
  const map = new Map();
  let currentFile = '';
  for (const line of String(diff || '').split('\n')) {
    const fileMatch = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (fileMatch) {
      currentFile = fileMatch[2];
      if (!map.has(currentFile)) map.set(currentFile, []);
      continue;
    }
    if (!currentFile) continue;
    const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch) {
      const start = Number(hunkMatch[1]);
      const count = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      const end = count === 0 ? start : start + count - 1;
      map.get(currentFile).push([start, end]);
    }
  }
  return map;
}

/** @param {{ diff: string, findings?: any[], carryover?: any[] }} opts */
function checkAnchorDrift({ diff, findings = [], carryover = [] }) {
  const ranges = parseDiffHunkRanges(diff);
  /** @type {Array<{ file: string, line: number|null, status: 'valid'|'anchor_gone', reason?: string }>} */
  const results = [];
  const items = [
    ...(Array.isArray(findings) ? findings : []),
    ...(Array.isArray(carryover) ? carryover.filter((c) => c && c.status === 'reproducible') : []),
  ];
  for (const item of items) {
    if (!item || typeof item !== 'object' || !item.file) continue;
    const file = String(item.file).replace(/^b\//, '').replace(/^\.\//, '');
    const line = typeof item.line === 'number' && Number.isInteger(item.line) && item.line > 0 ? item.line : null;
    if (!ranges.has(file)) {
      results.push({ file, line, status: 'anchor_gone', reason: 'file_not_in_diff' });
      continue;
    }
    const hunks = ranges.get(file);
    if (line !== null && hunks.length > 0 && !hunks.some(([s, e]) => line >= s && line <= e)) {
      results.push({ file, line, status: 'anchor_gone', reason: 'line_not_in_diff_hunks' });
      continue;
    }
    results.push({ file, line, status: 'valid' });
  }
  const anchorGone = results.filter((r) => r.status === 'anchor_gone');
  return { ok: anchorGone.length === 0, results, anchor_gone: anchorGone };
}

module.exports = {
  EXTENSION_ID,
  RISK_LANES,
  REVIEWER_MODEL_FAMILIES,
  REASONING_EFFORTS,
  PREFILTER_MANIFEST,
  validateThinReviewFlags,
  buildStaticPassSummary,
  invokePrefilterExtension,
  parseDiffHunkRanges,
  checkAnchorDrift,
};
