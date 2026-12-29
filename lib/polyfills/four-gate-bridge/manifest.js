'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'four-gate-bridge',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_FOUR_GATE_BRIDGE',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/four-gate-bridge/index.js',
    owned_paths: ['lib/polyfills/four-gate-bridge/**'],
  },
  parity_suite: 'tests/unit/polyfills/four-gate-bridge-parity.test.js',
  replay_fixtures: ['tests/unit/gate-cache.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
