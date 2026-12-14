#!/usr/bin/env node
// @ts-check
'use strict';

const mod = require('../../../lib/workflows/authentic-review');
if (require.main === module) mod.runEntry(mod.main);
module.exports = mod;
