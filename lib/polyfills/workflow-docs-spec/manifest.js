'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'workflow-docs-spec',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_WORKFLOW_DOCS_SPEC',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/workflow-docs-spec/index.js',
    owned_paths: ['lib/polyfills/workflow-docs-spec/**'],
  },
  parity_suite: 'tests/unit/polyfills/workflow-docs-spec-parity.test.js',
  replay_fixtures: ['tests/unit/docs-static-check.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
