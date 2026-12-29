'use strict';
/**
 * lib/governance/engine.js
 * Generic, repository-neutral governance engine (thin-shell-capability-adapter AC-S3-1 / AC-S3-2).
 *
 * Hard rules:
 *   - ZERO hardcoded source-tree documentation paths.
 *   - Executes only explicit checks declared by the selected, validated pack.
 *   - `not_applicable` checks always include an explicit reason and never fake PASS.
 */
const { validatePack } = require('../packs/schema');

/**
 * @param {{
 *   repoRoot: string,
 *   pack: any,
 *   changedFiles?: string[],
 *   env?: NodeJS.ProcessEnv,
 *   strict?: boolean,
 * }} opts
 * @returns {{
 *   ok: boolean,
 *   pack_id: string,
 *   strict: boolean,
 *   provenance: { engine: string, pack_id: string, pack_schema: string, strict: boolean },
 *   nodes: Array<{ id: string, status: 'pass'|'fail'|'not_applicable', reason: string, violations: string[] }>,
 *   warnings: string[],
 * }}
 */
function evaluateGovernance(opts) {
  const v = validatePack(opts && opts.pack);
  if (!v.ok) {
    throw new Error(`[-] [FAIL-CLOSED] invalid governance pack: ${v.errors.join('; ')}`);
  }
  const pack = opts.pack;
  const repoRoot = opts.repoRoot;
  const changedFiles = Array.isArray(opts.changedFiles) ? opts.changedFiles : [];
  const env = opts.env || process.env;
  const strict = Boolean(opts.strict !== undefined ? opts.strict : pack.strict_d6);

  const nodes = [];
  const warnings = [];
  let ok = true;

  for (const rule of pack.rules) {
    if (!rule.applicable) {
      nodes.push({
        id: rule.id,
        status: 'not_applicable',
        reason: rule.not_applicable_reason || `not applicable under pack ${pack.id}`,
        violations: [],
      });
      continue;
    }
    const res = rule.run({ repoRoot, changedFiles, env, strict });
    const violations = Array.isArray(res && res.violations) ? res.violations : [];
    const passed = Boolean(res && res.ok);
    if (!passed) ok = false;
    nodes.push({
      id: rule.id,
      status: passed ? 'pass' : 'fail',
      reason: (res && res.reason) || (passed ? 'ok' : 'rule check failed'),
      violations,
    });
    if (res && Array.isArray(res.warnings)) warnings.push(...res.warnings);
  }

  return {
    ok,
    pack_id: pack.id,
    strict,
    provenance: {
      engine: 'lib/governance/engine.js',
      pack_id: pack.id,
      pack_schema: pack.schema_version,
      strict,
    },
    nodes,
    warnings,
  };
}

module.exports = { evaluateGovernance };
