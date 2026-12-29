'use strict';
const manifest = require('./manifest');
const { resolveCapability, evaluateRetireWhen } = require('../../negotiation');
const impl = require('../../domain/verify-tree');

module.exports = {
  manifest,
  impl,
  resolve: (facts = {}) => resolveCapability(manifest, { localSelfCheck: 'pass', ...facts }),
  evaluateRetireWhen: (ctx = {}) => evaluateRetireWhen(manifest, ctx),
};
