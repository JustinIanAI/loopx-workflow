#!/usr/bin/env node
// @ts-check
'use strict';

const mod = require('../../../lib/workflows/quality-ingest');
if (require.main === module) mod.main();
module.exports = mod;
