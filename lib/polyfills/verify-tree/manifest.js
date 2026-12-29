'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'verify-tree',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_VERIFY_TREE',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/verify-tree/index.js',
    owned_paths: ['lib/polyfills/verify-tree/**'],
  },
  parity_suite: 'tests/unit/polyfills/verify-tree-parity.test.js',
  replay_fixtures: ['tests/unit/acceptance-tree.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
