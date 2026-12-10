#!/usr/bin/env node
// @ts-check
'use strict';

// Progressive-disclosure skill entry point; implementation lives in lib/workflows/prove-surface.js
const mod = require('../../../lib/workflows/prove-surface');
if (require.main === module) {
  mod.main();
}
module.exports = mod;
