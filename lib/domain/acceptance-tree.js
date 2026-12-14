// @ts-check
'use strict';

/**
 * @deprecated V1.2.1 KR1: the authoritative repository verification tree now
 * lives in `lib/domain/verify-tree.js` as `VerifyTree`. This module is a thin
 * re-export shell kept only so historical imports of
 * `lib/domain/acceptance-tree.js` (and the `AcceptanceTree*` / `AcceptableTree*`
 * names) never break. Do NOT add new behaviour here.
 *
 * Boundary: `AcceptanceTree` now refers ONLY to the LoopX-native Goal-level
 * dynamic acceptance tree (`loopx goal-acceptance`). The repo-level tree exported
 * here is `VerifyTree` (see `VERIFY_TREE_NODES`).
 */
const verifyTree = require('./verify-tree');

module.exports = {
  ...verifyTree,

  // `AcceptanceTree*` aliases (pre-v1.2.1 repository-tree name).
  AcceptanceTreeProtocolError: verifyTree.VerifyTreeProtocolError,
  buildAcceptanceTree: verifyTree.buildVerifyTree,
  ACCEPTANCE_TREE_NODES: verifyTree.VERIFY_TREE_NODES,
  observeAcceptanceTree: verifyTree.observeVerifyTree,

  // `AcceptableTree*` aliases (retired Q5 coinage; kept for historical imports).
  AcceptableTreeProtocolError: verifyTree.VerifyTreeProtocolError,
  buildAcceptableTree: verifyTree.buildVerifyTree,
  ACCEPTABLE_TREE_NODES: verifyTree.VERIFY_TREE_NODES,
  observeAcceptableTree: verifyTree.observeVerifyTree,
};
