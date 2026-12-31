#!/usr/bin/env node
// @ts-check
'use strict';

const mod = require('../../../lib/workflows/respond');
if (require.main === module) process.exitCode = mod.main();
module.exports = mod;
