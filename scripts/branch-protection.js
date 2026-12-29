#!/usr/bin/env node
'use strict';
// Thin delegation wrapper (Story-S6 AC-S6-1 / §6.3); canonical implementation lives in ../lib/packs/loopx-workflow/tools/branch-protection.js
if (require.main === module) {
  const r = require('node:child_process').spawnSync(process.execPath, [require.resolve('../lib/packs/loopx-workflow/tools/branch-protection.js'), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else {
  module.exports = require('../lib/packs/loopx-workflow/tools/branch-protection.js');
}
