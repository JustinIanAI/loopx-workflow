'use strict';
const manifest = require('./manifest');
const { resolveCapability, evaluateRetireWhen } = require('../../negotiation');
const impl = { scriptPath: require.resolve('../../packs/loopx-workflow/tools/docs-static-check') };

function resolveWithEnv(facts = {}) {
  const env = facts.env || process.env;
  const swName = manifest.switch.name;
  const switchOverrides = Object.assign({}, facts.switchOverrides || {});
  if (Object.prototype.hasOwnProperty.call(env, swName) && !Object.prototype.hasOwnProperty.call(switchOverrides, swName)) {
    switchOverrides[swName] = env[swName];
  }
  return resolveCapability(manifest, { ...facts, switchOverrides });
}

module.exports = {
  manifest,
  impl,
  resolve: resolveWithEnv,
  evaluateRetireWhen: (ctx = {}) => evaluateRetireWhen(manifest, ctx),
};
