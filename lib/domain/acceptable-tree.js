// @ts-check
'use strict';

/**
 * @deprecated V1.2.1 KR1: retired `AcceptableTree` compatibility shell.
 *
 * The authoritative repository verification tree is `lib/domain/verify-tree.js`
 * (`VerifyTree`). This file is retained only so historical imports of
 * `lib/domain/acceptable-tree.js` keep resolving; it delegates to the thin
 * `lib/domain/acceptance-tree.js` shell, which re-exports every legacy name.
 * Do NOT add new behaviour here.
 */
module.exports = require('./acceptance-tree');
