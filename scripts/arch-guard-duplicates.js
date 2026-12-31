// @ts-check
'use strict';

/**
 * Duplicate-definition guard for consolidated security parser and gate helpers.
 * Wired into `scripts/arch-guard.js`.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/** @type {Record<string, string>} */
const CANONICAL_HELPER_MODULES = {
  protectedCodeRanges: 'lib/domain/markers.js',
  findJsonObjectEnd: 'lib/domain/markers.js',
  assertJsonNoDuplicateKeys: 'lib/domain/markers.js',
  hasDuplicateJsonKeys: 'lib/domain/markers.js',
  encodeMarkerJson: 'lib/domain/markers.js',
  stripFencedCodeBlocks: 'lib/domain/markers.js',
  stripProtectedCode: 'lib/domain/markers.js',
  unwrapFencedCode: 'lib/domain/markers.js',
  stripFences: 'lib/domain/markers.js',
  stripFencesAndCode: 'lib/domain/markers.js',
  reviewMarker: 'lib/domain/markers.js',
  isolatedGateEnv: 'lib/workflows/runtime.js',
  normalizePath: 'lib/domain/write-scope.js',
  isScopeCoveredBy: 'lib/domain/write-scope.js',
  classifyChangedFiles: 'lib/domain/impact-policy.js',
  parseBranchIdentity: 'lib/feature-identity.js',
  matchPacketPr: 'lib/review/result-normalizer.js',
};

/** @type {Record<string, Set<string>>} */
const ALLOWED_IMPL_MODULES = {
  'lib/domain/markers.js': new Set(['lib/domain/markers.js', 'lib/domain/marker-primitives.js']),
};

/**
 * Recursively list `.js`/`.mjs` files under `relDir`.
 * @param {string} rootDir
 * @param {string} relDir
 * @returns {string[]}
 */
function walkCode(rootDir, relDir) {
  const full = path.join(rootDir, relDir);
  if (!fs.existsSync(full)) return [];
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const child = path.posix.join(relDir, e.name);
    if (e.isDirectory()) out.push(...walkCode(rootDir, child));
    else if (e.isFile() && /\.(?:js|mjs)$/.test(e.name)) out.push(child);
  }
  return out;
}

/**
 * Reject local definitions of consolidated security parser and gate helpers outside their canonical modules.
 * @param {string} [rootDir]
 * @returns {string[]}
 */
function checkDuplicateDefinitions(rootDir = ROOT) {
  /** @type {string[]} */
  const violations = [];
  const rules = Object.entries(CANONICAL_HELPER_MODULES).map(([name, canonical]) => ({
    name,
    canonical,
    allowed: ALLOWED_IMPL_MODULES[canonical] || new Set([canonical]),
    re: new RegExp(
      `\\bfunction\\s+${name}\\s*\\(|`
      + `\\b(?:const|let|var)\\s+${name}\\s*=\\s*(?:(?:async\\s*)?(?:function\\b|\\()|(?:async\\s+)?[A-Za-z_$][\\w$]*\\s*=>)`,
    ),
  }));
  const files = [...walkCode(rootDir, 'lib'), ...walkCode(rootDir, 'scripts')].sort();
  for (const rel of files) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const lines = src.split('\n');
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (/^\s*\/\//.test(line)) continue;
      for (const rule of rules) {
        if (rule.allowed.has(rel)) continue;
        if (rule.re.test(line)) {
          violations.push(`${rel}:${idx + 1}: duplicate definition of ${rule.name}; import from ${rule.canonical}`);
        }
      }
    }
  }
  return violations;
}

module.exports = { CANONICAL_HELPER_MODULES, checkDuplicateDefinitions };
