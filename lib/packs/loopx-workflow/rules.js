'use strict';
/**
 * lib/packs/loopx-workflow/rules.js
 * Strict D6 governance rules for loopx-workflow source checkouts (AC-S3-1 / AC-S3-2).
 */
const acceptanceRules = require('../../infra/acceptance-rules');

const rules = [
  {
    id: 'source-syntax-and-hygiene',
    applicable: true,
    run({ repoRoot }) {
      const r = acceptanceRules.runSyntaxAndHygiene(repoRoot);
      return { ok: r.ok, reason: r.ok ? 'syntax and hygiene pass' : 'syntax/hygiene violations', violations: r.violations || [] };
    },
  },
  {
    id: 'source-adr-index',
    applicable: true,
    run({ repoRoot }) {
      const r = acceptanceRules.checkAdrIndex(repoRoot);
      return { ok: r.ok, reason: r.ok ? 'ADR index bidirectional match' : 'ADR index violations', violations: r.violations || [] };
    },
  },
  {
    id: 'source-governance-invariants',
    applicable: true,
    run({ repoRoot }) {
      const r = acceptanceRules.runGovernanceInvariants(repoRoot);
      return { ok: r.ok, reason: r.ok ? 'governance invariants pass' : 'governance invariant violations', violations: r.violations || [] };
    },
  },
  {
    id: 'source-verify-tree-drift',
    applicable: true,
    run({ repoRoot }) {
      const r = acceptanceRules.runVerifyTreeDriftGuards(repoRoot);
      return { ok: r.ok, reason: r.ok ? 'VerifyTree drift guards pass' : 'VerifyTree drift violations', violations: r.violations || [] };
    },
  },
];

module.exports = { rules };
