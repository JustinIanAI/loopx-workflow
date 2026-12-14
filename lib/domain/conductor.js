// @ts-check
'use strict';

/**
 * Zero-I/O Conductor & Cross-Authority Drift Detection (REQ-STATUS-NEXT-1 / REQ-CONDUCTOR-1 / G5).
 */

/**
 * Map a status --next stage to the canonical native skill name.
 * @param {string} stage
 * @returns {string | null}
 */
function recommendSkillForStage(stage) {
  switch (String(stage || '')) {
    case '0_preflight':
    case '1_decisions':
    case '2_slicing':
    case '3_stories':
    case '4_contract':
      return 'spec-capsule';
    case '5_implementation':
      return 'tdd-anti-entropy';
    case '6_evidence':
      return 'verification-harness';
    case '7_review':
      return 'code-review';
    case 'gate1':
    case 'gate2':
    case 'delivered':
    case 'unknown':
    default:
      return 'workflow-conductor';
  }
}

/**
 * Self-describing gate requirements so agents never need to grep docs/prd or docs/design.
 * @param {string} stage
 * @param {string} mode
 * @returns {{ gate1_required: boolean, gate2_required: boolean, verify_command: string }}
 */
function buildGateRequirements(stage, mode) {
  const st = String(stage || '');
  const gate1Stages = new Set(['0_preflight', '1_decisions', '2_slicing', '3_stories', '4_contract', 'gate1']);
  return {
    gate1_required: gate1Stages.has(st),
    gate2_required: st !== 'delivered',
    verify_command: mode ? 'npm run verify' : 'npm run typecheck && npm run lint && npm run build && npm run test',
  };
}

/**
 * Validate 05-evidence.md content without being fooled by "NOT PASSING" or stale placeholders (V5).
 * @param {string} text
 * @returns {boolean}
 */
function hasValidEvidenceContent(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (/\b(?:NOT|NO)\b[\s_-]*(?:PASS|PASSED|PASSING)\b|\bPENDING_EXECUTION\b|\bFAILED\b/i.test(s)) return false;
  return /\|\s*(?:PASS|PASSED|PASSING)\s*\|/i.test(s) || /\b(?:PASS|PASSED|PASSING)\b/i.test(s);
}

/**
 * Detect cross-authority drift across HEAD, gate-results, Proof, PR headRefOid, and Todo leases (200h+ recovery).
 * @param {{
 *   currentHead?: string | null,
 *   gateResultHead?: string | null,
 *   proofBoundHead?: string | null,
 *   prHead?: string | null,
 *   activeLeases?: Array<{ todo_id?: string, expires_at?: string, holder?: string }>,
 *   nowMs?: number
 * }} input
 * @returns {Array<{ kind: string, severity: 'BLOCK' | 'WARN', detail: string, recovery_command: string }>}
 */
function evaluateCrossAuthorityDrift(input) {
  const {
    currentHead = null,
    gateResultHead = null,
    proofBoundHead = null,
    prHead = null,
    activeLeases = [],
    nowMs = Date.now(),
  } = input || {};
  /** @type {Array<{ kind: string, severity: 'BLOCK' | 'WARN', detail: string, recovery_command: string }>} */
  const alarms = [];

  const norm = /** @param {unknown} h */ (h) => String(h || '').trim().toLowerCase();
  const head = norm(currentHead);

  if (head && gateResultHead && norm(gateResultHead) !== head) {
    alarms.push({
      kind: 'gate_results_head_mismatch',
      severity: 'BLOCK',
      detail: `gate-results head (${norm(gateResultHead).slice(0, 10)}) != HEAD (${head.slice(0, 10)})`,
      recovery_command: 'loopx-flow check',
    });
  }
  if (head && proofBoundHead && norm(proofBoundHead) !== head) {
    alarms.push({
      kind: 'proof_head_mismatch',
      severity: 'WARN',
      detail: `Proof bound_head (${norm(proofBoundHead).slice(0, 10)}) != HEAD (${head.slice(0, 10)})`,
      recovery_command: 'npm run prove:freshness',
    });
  }
  if (head && prHead && norm(prHead) !== head) {
    alarms.push({
      kind: 'pr_head_mismatch',
      severity: 'BLOCK',
      detail: `PR headRefOid (${norm(prHead).slice(0, 10)}) != local HEAD (${head.slice(0, 10)})`,
      recovery_command: 'git push && loopx-flow check',
    });
  }

  for (const lease of Array.isArray(activeLeases) ? activeLeases : []) {
    if (!lease || !lease.expires_at) continue;
    const expMs = Date.parse(String(lease.expires_at));
    if (Number.isFinite(expMs) && expMs < nowMs) {
      const tid = String(lease.todo_id || 'unknown');
      alarms.push({
        kind: 'lease_expired',
        severity: 'BLOCK',
        detail: `Todo ${tid} lease expired at ${lease.expires_at}`,
        recovery_command: `loopx-flow todo claim ${tid}`,
      });
    }
  }

  return alarms;
}

module.exports = {
  recommendSkillForStage,
  buildGateRequirements,
  hasValidEvidenceContent,
  evaluateCrossAuthorityDrift,
};
