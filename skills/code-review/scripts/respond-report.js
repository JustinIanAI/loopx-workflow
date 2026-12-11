#!/usr/bin/env node
// @ts-check
'use strict';

const mod = require('../../../lib/workflows/respond');
if (require.main === module) mod.main();
module.exports = mod;
