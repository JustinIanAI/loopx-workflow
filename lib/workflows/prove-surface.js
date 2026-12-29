#!/usr/bin/env node
'use strict';
// Thin delegation wrapper (Story-S6 AC-S6-1 / §6.3); canonical implementation lives in ../packs/loopx-workflow/tools/prove-surface.js
if (require.main === module) {
  const r = require('node:child_process').spawnSync(process.execPath, [require.resolve('../packs/loopx-workflow/tools/prove-surface.js'), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else {
  module.exports = require('../packs/loopx-workflow/tools/prove-surface.js');
}
