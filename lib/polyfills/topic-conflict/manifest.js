'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'topic-conflict',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: true,
  switch: {
    kind: 'env',
    name: 'LOOPX_DISABLE_POLYFILL_TOPIC_CONFLICT',
    default: 'enabled',
  },
  impl: {
    entry: 'lib/polyfills/topic-conflict/index.js',
    owned_paths: ['lib/polyfills/topic-conflict/**'],
  },
  parity_suite: 'tests/unit/polyfills/topic-conflict-parity.test.js',
  replay_fixtures: ['tests/unit/adr-0030-m3-multi-pr-topic.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
