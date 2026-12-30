'use strict';
/**
 * lib/packs/loopx-workflow/rules.js
 * Strict D6 governance rules for loopx-workflow source checkouts (AC-S3-1 / AC-S3-2).
 */
const path = require('node:path');
const acceptanceRules = require('../../infra/acceptance-rules');
const { runNoProseAudit } = require('../../infra/no-prose-audit');
const TRUSTED_ROOT = path.resolve(__dirname, '../../..');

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
  {
    id: 'source-package-metadata-guard',
    applicable: true,
    run({ repoRoot }) {
      const mod = require(path.join(TRUSTED_ROOT, 'scripts/package-metadata-guard.js'));
      const r = mod.runPackageMetadataGuard(repoRoot);
      return { ok: Boolean(r && r.ok), reason: r && r.ok ? 'package metadata guard pass' : 'package metadata violations', violations: (r && r.violations) || [] };
    },
  },
  {
    id: 'source-user-docs-onboarding-guard',
    applicable: true,
    run({ repoRoot }) {
      const mod = require(path.join(TRUSTED_ROOT, 'scripts/user-docs-onboarding-guard.js'));
      const r = mod.runUserDocsOnboardingGuard(repoRoot);
      return { ok: Boolean(r && r.ok), reason: r && r.ok ? 'user docs onboarding guard pass' : 'user docs onboarding violations', violations: (r && r.violations) || [] };
    },
  },
  {
    id: 'source-slimming-ratchet',
    applicable: true,
    run({ repoRoot }) {
      const r = require('./tools/l0-ratchet').runRatchet(repoRoot);
      return { ok: Boolean(r && r.ok), reason: r && r.ok ? 'slimming ratchet pass' : 'slimming ratchet violations', violations: (r && r.violations) || [], warnings: (r && r.warnings) || [] };
    },
  },
  {
    id: 'source-no-prose-audit',
    applicable: true,
    run({ repoRoot }) {
      const r = runNoProseAudit(repoRoot);
      return {
        ok: r.ok,
        reason: r.ok ? `/no-prose L0 audit passed (${r.checked_files.length} agent docs)` : `/no-prose L0 violations (${r.violations.length})`,
        violations: r.formatted_violations,
      };
    },
  },
];

module.exports = { rules };
