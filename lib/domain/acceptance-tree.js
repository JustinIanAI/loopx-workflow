'use strict';
/**
 * @deprecated Story-S3 retained this 1-line re-export solely because
 * `tests/unit/mode-a-formal-review-switch.test.js:29` (outside S3 write scope, owned by S4)
 * still requires `lib/domain/acceptance-tree`. Delete in S4 after migrating that import.
 */
module.exports = require('./verify-tree');
