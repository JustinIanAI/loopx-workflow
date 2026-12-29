#!/usr/bin/env node
'use strict';
// Thin delegation wrapper (Story-S3 AC-S3-1 / §6.3); canonical implementation lives in ../lib/packs/loopx-workflow/tools/docs-static-check.js
if (require.main === module) {
  const r = require('node:child_process').spawnSync(process.execPath, [require.resolve('../lib/packs/loopx-workflow/tools/docs-static-check.js'), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else {
  module.exports = require('../lib/packs/loopx-workflow/tools/docs-static-check.js');
}
