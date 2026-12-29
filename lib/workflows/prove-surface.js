#!/usr/bin/env node
'use strict';
// Thin delegation wrapper (Story-S6 AC-S6-1 / §6.3); canonical implementation lives in ../packs/loopx-workflow/tools/prove-surface.js
const impl = require('../packs/loopx-workflow/tools/prove-surface.js');
if (require.main === module) {
  impl.main();
} else {
  module.exports = impl;
}
