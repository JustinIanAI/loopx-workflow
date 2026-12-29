'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'host-review',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_HOST_REVIEW',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/host-review/index.js',
    owned_paths: ['lib/polyfills/host-review/**'],
  },
  parity_suite: 'tests/unit/polyfills/host-review-parity.test.js',
  replay_fixtures: ['tests/unit/mode-a-formal-review-switch.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
