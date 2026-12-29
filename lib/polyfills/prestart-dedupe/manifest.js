'use strict';
const { MANIFEST_SCHEMA, RETIRE_WHEN_SCHEMA } = require('../../negotiation');

module.exports = {
  schema_version: MANIFEST_SCHEMA,
  id: 'prestart-dedupe',
  target_native: {
    capability_id: null,
    protocols: [],
    status_floor: 'active-preview',
    must_be_declared: true,
  },
  enabled_by_default: false,
  switch: {
    kind: 'env',
    name: 'LOOPX_ENABLE_POLYFILL_PRESTART_DEDUPE',
    default: 'disabled',
  },
  impl: {
    entry: 'lib/polyfills/prestart-dedupe/index.js',
    owned_paths: ['lib/polyfills/prestart-dedupe/**'],
  },
  parity_suite: 'tests/unit/polyfills/prestart-dedupe-parity.test.js',
  replay_fixtures: ['tests/unit/thin-shell/s4/review-host-delegation.test.js'],
  retire_when: {
    schema_version: RETIRE_WHEN_SCHEMA,
    all: [],
  },
};
