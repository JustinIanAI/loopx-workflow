// @ts-check
'use strict';

/**
 * Thin backward-compatibility shell (Q5 naming alignment, ADR-0034).
 *
 * The canonical engine now lives in `lib/domain/acceptance-tree.js` to match the
 * LoopX `verify-tree-v0` RFC naming (`AcceptanceTree`). Historical imports of
 * `lib/domain/acceptable-tree.js` keep working through this single re-export.
 */
module.exports = require('./acceptance-tree');
