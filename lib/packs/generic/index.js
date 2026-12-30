'use strict';
/**
 * lib/packs/generic/index.js
 * Default repository-neutral pack for external repositories (AC-S3-1 / AC-S3-2).
 * Marks source-tree-only D6 checks `not_applicable` with explicit reasons; never fakes PASS.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gitignoreCoversLoopx } = require('../../paths');
const { runNoProseAudit } = require('../../infra/no-prose-audit');
const { PACK_SCHEMA } = require('../schema');

const genericPack = {
  schema_version: PACK_SCHEMA,
  id: 'generic',
  strict_d6: false,
  required_skills: [],
  rules: [
    {
      id: 'generic-repo-root',
      applicable: true,
      run({ repoRoot }) {
        const exists = Boolean(repoRoot && fs.existsSync(repoRoot));
        return {
          ok: exists,
          reason: exists ? 'repository root accessible' : 'repository root missing',
          violations: exists ? [] : [`missing repoRoot: ${repoRoot}`],
        };
      },
    },
    {
      id: 'generic-syntax-and-hygiene',
      applicable: true,
      run({ repoRoot, changedFiles }) {
        const files = Array.isArray(changedFiles) ? changedFiles : [];
        if (files.length === 0) {
          return { ok: true, reason: 'no changed files supplied for syntax check', violations: [] };
        }
        const violations = [];
        for (const rel of files) {
          const full = path.resolve(repoRoot, rel);
          if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
          if (/\.(?:js|cjs|mjs)$/.test(rel)) {
            const r = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
            if (r.status !== 0) violations.push(`JS syntax error in ${rel}: ${(r.stderr || '').trim().split('\n')[0]}`);
          } else if (/\.sh$/.test(rel)) {
            const r = spawnSync('bash', ['-n', full], { encoding: 'utf8' });
            if (r.status !== 0) violations.push(`Shell syntax error in ${rel}: ${(r.stderr || '').trim().split('\n')[0]}`);
          }
        }
        return {
          ok: violations.length === 0,
          reason: violations.length === 0 ? `syntax check passed (${files.length} changed files)` : 'syntax violations',
          violations,
        };
      },
    },
    {
      id: 'generic-gitignore-loopx',
      applicable: true,
      run({ repoRoot }) {
        const gi = path.join(repoRoot, '.gitignore');
        if (!fs.existsSync(gi)) {
          return { ok: true, reason: 'no .gitignore yet', warnings: ['consider running loopx-flow init to add /.loopx/ ignore block'], violations: [] };
        }
        const covered = gitignoreCoversLoopx(gi);
        return {
          ok: true,
          reason: covered ? 'ignore rule present' : 'ignore rule missing',
          warnings: covered ? [] : ['consider running loopx-flow init to update .gitignore block'],
          violations: [],
        };
      },
    },
    {
      id: 'generic-no-prose',
      applicable: true,
      run({ repoRoot }) {
        const r = runNoProseAudit(repoRoot);
        return {
          ok: r.ok,
          reason: r.ok
            ? `/no-prose L0 audit passed (${r.checked_files.length} agent docs)`
            : `/no-prose L0 violations (${r.violations.length})`,
          violations: r.formatted_violations,
        };
      },
    },
    {
      id: 'source-adr-index',
      applicable: false,
      not_applicable_reason: 'external repository: loopx-workflow source ADR index governance applies only to loopx-workflow source checkouts',
    },
    {
      id: 'source-verify-tree-drift',
      applicable: false,
      not_applicable_reason: 'external repository: VerifyTree drift guards apply only to loopx-workflow source checkouts',
    },
    {
      id: 'source-package-metadata',
      applicable: false,
      not_applicable_reason: 'external repository: loopx-workflow npm package metadata guard applies only to loopx-workflow source checkouts',
    },
    {
      id: 'source-user-docs-onboarding',
      applicable: false,
      not_applicable_reason: 'external repository: loopx-workflow onboarding docs guard applies only to loopx-workflow source checkouts',
    },
  ],
};

module.exports = genericPack;
