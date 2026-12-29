'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'repo-guards',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_REPO_GUARDS',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/repo-guards/index.js',
    owned_paths: ['lib/polyfills/repo-guards/**'],
  },
  parity_suite: 'tests/unit/polyfills/repo-guards-parity.test.js',
  replay_fixtures: ['tests/unit/governance-invariants-lint.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
