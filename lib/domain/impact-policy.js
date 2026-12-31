// @ts-check
'use strict';

/**
 * Zero-I/O Issue R0/R1/R2 Impact Policy & ADR Acceptance Validation (REQ-ISSUE-PIPELINE-1).
 */

const { normalizePath } = require('./write-scope'),
  { inspectHtmlCommentJson } = require('./markers'),
  VALID_LEVELS = new Set(['R0', 'R1', 'R2']),
  /** @type {Record<string, number>} */
  LEVEL_RANK = { R0: 0, R1: 1, R2: 2 };

/**
 * Parse `Impact: R0|R1|R2` or `<!-- loopx-impact: {"level":"R1"} -->` from an Issue body.
 * @param {string} body
 * @returns {{ level: string, valid: boolean, explicit: boolean }}
 */
function parseIssueImpactFromBody(body) {
  const s = String(body || '');
  const inspected = inspectHtmlCommentJson(s, 'loopx-impact');
  for (const entry of inspected) {
    if (!entry.ok) return { level: `INVALID:${entry.reason}`, valid: false, explicit: true };
  }
  const obj = inspected[0] && inspected[0].ok ? inspected[0].value : null;
  if (obj && obj.level !== undefined) {
    const lvl = String(obj.level).trim().toUpperCase();
    return { level: lvl, valid: VALID_LEVELS.has(lvl), explicit: true };
  }
  const lineMatch = s.match(/(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*)?Impact(?:\*\*)?\s*:\s*([^\s\n<]+)/i);
  if (lineMatch) {
    const lvl = String(lineMatch[1]).trim().toUpperCase();
    return { level: lvl, valid: VALID_LEVELS.has(lvl), explicit: true };
  }
  return { level: 'R1', valid: true, explicit: false };
}

function issueMarkerValue(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!/^[0-9]+$/.test(text)) return text;
  const canonical = text.replace(/^0+(?=\d)/, '');
  const numeric = Number(canonical);
  return numeric > 0 && Number.isSafeInteger(numeric) ? numeric : canonical;
}

/**
 * Build canonical `loopx-impact` JSON payload.
 * @param {{
 *   issue: string | number,
 *   level: string,
 *   contract?: string,
 *   adrs?: string[],
 *   regressions?: string[],
 *   prev?: Record<string, any> | null,
 *   rationale?: string,
 *   rollback?: string
 * }} input
 * @returns {Record<string, any>}
 */
function buildImpactMarkerPayload(input) {
  const prev = input.prev && typeof input.prev === 'object' ? input.prev : {};
  const adrs = Array.from(new Set([...(Array.isArray(prev.adrs) ? prev.adrs : []), ...(input.adrs || [])].filter(Boolean))).sort();
  const regressions = (input.regressions && input.regressions.length)
    ? input.regressions
    : (Array.isArray(prev.regression) ? prev.regression : []);
  const contract = input.contract || prev.contract_impact || 'none';
  const rationale = input.rationale || prev.contract_rationale || '';
  const rollback = input.rollback || prev.rollback || '';
  /** @type {Record<string, any>} */
  const out = {
    issue: issueMarkerValue(input.issue),
    level: input.level || prev.level || 'R1',
    contract_impact: contract,
    adrs,
    regression: regressions,
  };
  if (rationale) out.contract_rationale = rationale;
  if (rollback) out.rollback = rollback;
  return out;
}

/**
 * Return true if the normalized path is a pure documentation file under docs/ or specs/ (.md).
 * @param {string} filePath
 * @returns {boolean}
 */
function isDocsFile(filePath) {
  return /^(?:docs|specs)\/.+\.md$/.test(normalizePath(filePath));
}

/**
 * Validate whether changed files are pure docs (under docs/ or specs/ .md) or require test/ADR gates.
 * @param {string[]} files
 * @returns {{ pureDocs: boolean, adrFiles: string[], codeFiles: string[] }}
 */
function classifyChangedFiles(files) {
  const list = Array.isArray(files) ? files.map(normalizePath).filter(Boolean) : [];
  const adrFiles = list.filter((f) => /^docs\/adr\/\d{4}-.+\.md$/.test(f));
  const pureDocs = list.length > 0 && list.every(isDocsFile);
  const codeFiles = list.filter((f) => !isDocsFile(f));
  return { pureDocs, adrFiles, codeFiles };
}

/**
 * Compare impact levels (R0 < R1 < R2).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareImpactLevel(a, b) {
  return (LEVEL_RANK[a] ?? -1) - (LEVEL_RANK[b] ?? -1);
}

module.exports = {
  VALID_LEVELS, LEVEL_RANK, isDocsFile, parseIssueImpactFromBody,
  buildImpactMarkerPayload, classifyChangedFiles, compareImpactLevel,
};
