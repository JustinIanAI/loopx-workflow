'use strict';
const manifest = require('./manifest');
const { resolveCapability, evaluateRetireWhen } = require('../../negotiation');
const scriptPath = require.resolve('../../packs/loopx-workflow/tools/docs-static-check');

module.exports = {
  manifest,
  impl: { scriptPath },
  resolve: (facts = {}) => resolveCapability(manifest, { localSelfCheck: 'pass', ...facts }),
  evaluateRetireWhen: (ctx = {}) => evaluateRetireWhen(manifest, ctx),
};
