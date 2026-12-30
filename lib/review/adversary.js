// @ts-check
'use strict';

/**
 * Independent read-only `adversary` counterexample lens (ADR-0013 Goal 4 S1 / REQ-REVIEW-8).
 *
 * Strictly read-only (`read_only: true`, `can_approve: false`): receives only
 * the exact-head diff, changed file list, and optional `runDir/repo/` path — never
 * author rationalizations or approval drafts. Emits validated P0–P2 counterexamples.
 */

const ADVERSARY_SCHEMA = 'adversary_counterexamples_v0';
const ALLOWED_SEVERITIES = new Set(['P0', 'P1', 'P2']);

/**
 * Build an isolated read-only prompt envelope for the `adversary` perspective.
 * @param {{
 *   pr: number | string,
 *   headOid: string,
 *   changedFiles: string[],
 *   repoDir?: string,
 *   diffPath?: string,
 * }} opts
 */
function buildAdversaryPrompt(opts) {
  const files = Array.isArray(opts.changedFiles) ? opts.changedFiles.filter(Boolean) : [];
  const prompt = [
    '# Independent Read-Only Adversary Counterexample Audit',
    '',
    `- PR: #${opts.pr}`,
    `- Exact HEAD: ${opts.headOid}`,
    `- Mode: read_only (can_approve=false; never mutate files or issue APPROVE)`,
    opts.repoDir ? `- Read-Only Repo Tree: ${opts.repoDir}` : '',
    opts.diffPath ? `- Diff Artifact: ${opts.diffPath}` : '',
    '',
    '## Target Changed Files',
    ...files.map((f) => `- ${f}`),
    '',
    '## Objective',
    'Construct concrete, reproducible counterexamples (P0/P1/P2) that falsify invariants, boundary checks, fail-closed guards, or concurrency/error paths in the changed code.',
    `Respond strictly in JSON matching schema_version="${ADVERSARY_SCHEMA}" with { schema_version, read_only: true, can_approve: false, counterexamples: [{ id, severity, file, line, claim_attacked, counterexample_input, expected_vs_actual, evidence_ref }] }.`,
  ].filter(Boolean).join('\n');

  return {
    schema_version: ADVERSARY_SCHEMA,
    role: 'adversary',
    read_only: true,
    can_approve: false,
    pr: Number(opts.pr),
    head_oid: String(opts.headOid || '').toLowerCase(),
    changed_files: files,
    prompt,
  };
}

/**
 * Parse and validate an `adversary_counterexamples_v0` payload (fail-closed).
 * @param {any} raw
 * @returns {{ ok: boolean, errors: string[], counterexamples: Array<{ id: string, severity: 'P0'|'P1'|'P2', file: string, line: number|null, claim_attacked: string, counterexample_input: string, expected_vs_actual: string, evidence_ref: string }> }}
 */
function parseAdversaryFindings(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch (err) {
      return { ok: false, errors: [`ADVERSARY_INVALID_JSON: ${err instanceof Error ? err.message : String(err)}`], counterexamples: [] };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['ADVERSARY_INVALID_PAYLOAD: 负载必须是 JSON 对象'], counterexamples: [] };
  }
  /** @type {string[]} */
  const errors = [];
  if (obj.schema_version !== ADVERSARY_SCHEMA) {
    errors.push(`ADVERSARY_SCHEMA_MISMATCH: schema_version 必须为 ${ADVERSARY_SCHEMA}`);
  }
  if (obj.read_only !== true) {
    errors.push('ADVERSARY_READ_ONLY_REQUIRED: read_only 必须为 true');
  }
  if (obj.can_approve === true || String(obj.verdict || '').toUpperCase() === 'APPROVE') {
    errors.push('ADVERSARY_APPROVE_FORBIDDEN: 独立 adversary 视角严禁签发 APPROVE');
  }
  if (!Array.isArray(obj.counterexamples)) {
    errors.push('ADVERSARY_MISSING_COUNTEREXAMPLES: 缺少 counterexamples 数组');
    return { ok: false, errors, counterexamples: [] };
  }
  const out = [];
  for (let i = 0; i < obj.counterexamples.length; i += 1) {
    const item = obj.counterexamples[i];
    if (!item || typeof item !== 'object') {
      errors.push(`counterexamples[${i}] 必须是对象`);
      continue;
    }
    const sev = String(item.severity || '').toUpperCase();
    if (!ALLOWED_SEVERITIES.has(sev)) {
      errors.push(`counterexamples[${i}].severity 非法: ${sev}（仅允许 P0/P1/P2）`);
      continue;
    }
    const file = String(item.file || '').trim();
    const claim = String(item.claim_attacked || '').trim();
    const input = String(item.counterexample_input || '').trim();
    const expAct = String(item.expected_vs_actual || '').trim();
    const evRef = String(item.evidence_ref || '').trim();
    if (!file || !claim || !input || !expAct) {
      errors.push(`counterexamples[${i}] 缺少必填字段 (file/claim_attacked/counterexample_input/expected_vs_actual)`);
      continue;
    }
    out.push({
      id: String(item.id || `ADV-${i + 1}`),
      severity: /** @type {'P0'|'P1'|'P2'} */ (sev),
      file,
      line: Number.isInteger(item.line) && item.line > 0 ? item.line : null,
      claim_attacked: claim,
      counterexample_input: input,
      expected_vs_actual: expAct,
      evidence_ref: evRef || `${file}${Number.isInteger(item.line) ? `:${item.line}` : ''}`,
    });
  }
  return { ok: errors.length === 0, errors, counterexamples: errors.length === 0 ? out : [] };
}

/**
 * Merge validated adversary counterexamples into existing `findings[]` with dedupe.
 * @param {any[]} existingFindings
 * @param {ReturnType<typeof parseAdversaryFindings>['counterexamples']} counterexamples
 */
function mergeAdversaryFindings(existingFindings, counterexamples) {
  const merged = Array.isArray(existingFindings) ? existingFindings.slice() : [];
  const seen = new Set(merged.map((f) => {
    if (!f || typeof f !== 'object') return '';
    return `${String(f.file || '')}|${f.line == null ? '-' : f.line}|${String(f.summary || '')}`;
  }));
  for (const ce of Array.isArray(counterexamples) ? counterexamples : []) {
    const summary = `[Adversary] ${ce.claim_attacked} — 反例输入: ${ce.counterexample_input}; 差异: ${ce.expected_vs_actual}`;
    const key = `${ce.file}|${ce.line == null ? '-' : ce.line}|${summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      id: ce.id,
      severity: ce.severity,
      file: ce.file,
      line: ce.line,
      summary,
      evidence_ref: ce.evidence_ref,
      source: 'adversary',
    });
  }
  return merged;
}

module.exports = {
  ADVERSARY_SCHEMA,
  ALLOWED_SEVERITIES,
  buildAdversaryPrompt,
  parseAdversaryFindings,
  mergeAdversaryFindings,
};
