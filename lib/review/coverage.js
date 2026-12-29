'use strict';
/**
 * coverage — Goal 2 S2 semantic U - V coverage set tracker (ADR-0026 r4 / REQ-REVIEW-7).
 *
 * Invariants:
 *   1. U = complete reviewed change set (disclosed generated files excluded; NEVER
 *      excludes code comments, README.md, AGENTS.md, skills/**, .github/**).
 *   2. V = ONLY units semantically reviewed in a prior round with no file, 1-hop
 *      dependency, base, or policy drift. Static pass summaries NEVER credit V.
 *   3. required_units = (U - V) U prior_uncovered_applicable U invalidated U open_findings U cross_slice.
 *   4. approval_gap = |required_units \ covered_this_round|. When approval_gap > 0,
 *      APPROVE is forbidden across BOTH --submit and synchronous authentic-review.
 */
const COVERAGE_SCHEMA = 'loopx_review_coverage_v1';
const GENERATED_RE = [
  /(^|\/)package-lock\.json$/, /(^|\/)yarn\.lock$/, /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)npm-shrinkwrap\.json$/, /(^|\/)node_modules\//, /(^|\/)(dist|build|coverage|\.next|\.nuxt)\//,
  /\.min\.(js|css)$/, /\.(map)$/, /(^|\/)\.git\//,
];

/** @param {string} file */
function isNeverExemptSensitivePath(file) {
  const f = String(file || '').trim();
  return f === 'README.md' || f === 'AGENTS.md' || f.startsWith('skills/') || f.startsWith('.github/');
}

/** @param {string} diff */
function extractUniverseUnits(diff) {
  const units = new Set();
  for (const line of String(diff || '').split('\n')) {
    const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (!m) continue;
    const file = m[2].trim();
    if (!file) continue;
    if (!isNeverExemptSensitivePath(file) && GENERATED_RE.some((re) => re.test(file))) continue;
    units.add(file);
  }
  return [...units].sort();
}

/** @param {string} text */
function stripFences(text) {
  return String(text || '').replace(/```[\s\S]*?```/g, '');
}

/**
 * Compute U - V coverage state. `staticPassedUnits` is intentionally accepted and
 * ignored for V so static checks can NEVER credit semantic coverage.
 * @param {{
 *   pr: number|string, headOid: string, baseOid?: string, policyDigest?: string,
 *   universeUnits: string[], priorCoverage?: any, invalidatedUnits?: string[],
 *   openFindingUnits?: string[], crossSliceUnits?: string[],
 *   coveredThisRound?: string[], staticPassedUnits?: string[]
 * }} opts
 */
function computeCoverageState({
  pr, headOid, baseOid = '', policyDigest = '', universeUnits = [],
  priorCoverage = null, invalidatedUnits = [], openFindingUnits = [],
  crossSliceUnits = [], coveredThisRound = [],
}) {
  const uSet = new Set((universeUnits || []).map(String).filter(Boolean));
  const invSet = new Set((invalidatedUnits || []).map(String).filter(Boolean));
  const openSet = new Set((openFindingUnits || []).map(String).filter(Boolean));
  const crossSet = new Set((crossSliceUnits || []).map(String).filter(Boolean));
  const priorValid = Boolean(
    priorCoverage && typeof priorCoverage === 'object'
    && priorCoverage.schema_version === COVERAGE_SCHEMA
    && (!baseOid || !priorCoverage.base_oid || String(priorCoverage.base_oid).toLowerCase() === String(baseOid).toLowerCase())
    && (!policyDigest || !priorCoverage.policy_digest || priorCoverage.policy_digest === policyDigest),
  );
  const vSet = new Set();
  const priorUncovered = new Set();
  if (priorValid) {
    for (const u of Array.isArray(priorCoverage.covered_units) ? priorCoverage.covered_units : []) {
      const s = String(u);
      if (uSet.has(s) && !invSet.has(s) && !openSet.has(s)) vSet.add(s);
    }
    for (const u of Array.isArray(priorCoverage.uncovered_units) ? priorCoverage.uncovered_units : []) {
      const s = String(u);
      if (uSet.has(s)) priorUncovered.add(s);
    }
  }
  const reqSet = new Set();
  for (const u of uSet) { if (!vSet.has(u)) reqSet.add(u); }
  for (const u of priorUncovered) reqSet.add(u);
  for (const u of invSet) { if (uSet.has(u)) reqSet.add(u); }
  for (const u of openSet) { if (uSet.has(u)) reqSet.add(u); }
  for (const u of crossSet) reqSet.add(u);

  const coveredSet = new Set();
  for (const u of Array.isArray(coveredThisRound) ? coveredThisRound : []) {
    const s = String(u);
    if (uSet.has(s) || reqSet.has(s)) coveredSet.add(s);
  }
  const uncovered = [...reqSet].filter((u) => !coveredSet.has(u)).sort();
  return {
    schema_version: COVERAGE_SCHEMA,
    pr: Number(pr),
    head_oid: String(headOid || '').toLowerCase(),
    base_oid: String(baseOid || '').toLowerCase(),
    ...(policyDigest ? { policy_digest: policyDigest } : {}),
    universe_units: [...uSet].sort(),
    verified_reuse_units: [...vSet].sort(),
    required_units: [...reqSet].sort(),
    covered_units: [...coveredSet].sort(),
    uncovered_units: uncovered,
    approval_gap: uncovered.length,
  };
}

/**
 * Shared coverage gate for BOTH `--submit` and synchronous `authentic-review.js`.
 * @param {{ verdict: string, coverageState: any }} opts
 */
function enforceCoverageGate({ verdict, coverageState }) {
  const v = String(verdict || '').trim().toUpperCase();
  const gap = Number(coverageState && coverageState.approval_gap) || 0;
  if (v === 'APPROVE' && gap > 0) {
    return {
      allowed: false,
      code: 'approval_gap_nonzero',
      effective_verdict: 'REQUEST_CHANGES',
      approval_gap: gap,
      uncovered_units: (coverageState && coverageState.uncovered_units) || [],
    };
  }
  return { allowed: true, code: 'ok', effective_verdict: v || 'REQUEST_CHANGES', approval_gap: gap, uncovered_units: (coverageState && coverageState.uncovered_units) || [] };
}

/** @param {any} state */
function buildCoverageMarker(state) {
  return `<!-- loopx-review-coverage: ${JSON.stringify(state)} -->`;
}

/** @param {string} body */
function parseCoverageMarker(body) {
  const text = stripFences(body);
  const re = /<!--\s*loopx-review-coverage:\s*(\{[\s\S]*?\})\s*-->/g;
  let last = null;
  let m;
  while ((m = re.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && parsed.schema_version === COVERAGE_SCHEMA) last = parsed;
    } catch (_) { /* ignore malformed */ }
  }
  return last;
}

/** @param {string[]} bodies @param {string} [currentHead] */
function latestPriorCoverage(bodies, currentHead = '') {
  const cur = String(currentHead || '').toLowerCase();
  let found = null;
  for (const b of Array.isArray(bodies) ? bodies : []) {
    const parsed = parseCoverageMarker(b);
    if (!parsed) continue;
    if (cur && String(parsed.head_oid || '').toLowerCase() === cur) continue;
    found = parsed;
  }
  return found;
}

/** @param {string} body @param {any} state */
function withCoverageMarker(body, state) {
  const text = String(body || '');
  if (!state || typeof state !== 'object') return text;
  const cleaned = text.replace(/\n*<!--\s*loopx-review-coverage:\s*\{[\s\S]*?\}\s*-->\s*/g, '').replace(/\s+$/, '');
  return `${cleaned}\n\n${buildCoverageMarker(state)}\n`;
}

module.exports = {
  COVERAGE_SCHEMA,
  isNeverExemptSensitivePath,
  extractUniverseUnits,
  computeCoverageState,
  enforceCoverageGate,
  buildCoverageMarker,
  parseCoverageMarker,
  latestPriorCoverage,
  withCoverageMarker,
};
