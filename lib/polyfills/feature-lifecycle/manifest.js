'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'feature-lifecycle',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_FEATURE_LIFECYCLE',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/feature-lifecycle/index.js',
    owned_paths: ['lib/polyfills/feature-lifecycle/**'],
  },
  parity_suite: 'tests/unit/polyfills/feature-lifecycle-parity.test.js',
  replay_fixtures: ['tests/unit/close-archive-idempotency.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
