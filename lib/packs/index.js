'use strict';
/**
 * lib/packs/index.js
 * Fail-closed governance pack loader (AC-S3-1).
 * `paths.isLoopxWorkflowSourceTree(repoRoot)` is ONLY the default pack selector.
 */
const { isLoopxWorkflowSourceTree } = require('../paths');
const { validatePack } = require('./schema');
const genericPack = require('./generic');
const sourceManifest = require('./loopx-workflow/manifest');
const { rules: sourceRules } = require('./loopx-workflow/rules');
const sourceNodes = require('./loopx-workflow/nodes');

const loopxWorkflowPack = {
  ...sourceManifest,
  rules: sourceRules,
  nodes: sourceNodes.VERIFY_TREE_NODES,
};

const BUILTIN_PACKS = Object.freeze({
  generic: genericPack,
  'loopx-workflow': loopxWorkflowPack,
});

/**
 * Select and validate a governance pack. Fails closed on unknown explicit pack id.
 * @param {string} repoRoot
 * @param {{ packId?: string }} [opts]
 */
function selectPack(repoRoot, opts = {}) {
  const explicit = opts.packId ? String(opts.packId).trim() : '';
  const packId = explicit || (isLoopxWorkflowSourceTree(repoRoot) ? 'loopx-workflow' : 'generic');
  const pack = BUILTIN_PACKS[packId];
  if (!pack) {
    throw new Error(`[-] [FAIL-CLOSED] unknown governance pack: ${packId} (available: ${Object.keys(BUILTIN_PACKS).join(', ')})`);
  }
  const v = validatePack(pack);
  if (!v.ok) {
    throw new Error(`[-] [FAIL-CLOSED] governance pack ${packId} failed validation: ${v.errors.join('; ')}`);
  }
  return pack;
}

module.exports = {
  BUILTIN_PACKS,
  selectPack,
  validatePack,
};
