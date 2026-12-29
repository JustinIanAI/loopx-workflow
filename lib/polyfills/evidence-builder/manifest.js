'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'evidence-builder',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_EVIDENCE_BUILDER',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/evidence-builder/index.js',
    owned_paths: ['lib/polyfills/evidence-builder/**'],
  },
  parity_suite: 'tests/unit/polyfills/evidence-builder-parity.test.js',
  replay_fixtures: ['tests/unit/evidence-attach.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
