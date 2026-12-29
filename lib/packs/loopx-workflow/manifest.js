'use strict';
/**
 * lib/packs/loopx-workflow/manifest.js
 * Source-checkout governance pack manifest preserving v1.2.4 D6 strict governance (AC-S3-1 / AC-S3-2).
 */
const { PACK_SCHEMA } = require('../schema');

module.exports = {
  schema_version: PACK_SCHEMA,
  id: 'loopx-workflow',
  strict_d6: true,
  required_skills: [
    'workflow-conductor',
    'spec-capsule',
    'tdd-anti-entropy',
    'systematic-debugging',
    'verification-harness',
    'code-review',
    'open-code-review',
  ],
  tools: {
    'lint-runner': 'lib/packs/loopx-workflow/tools/lint-runner.js',
    'docs-static-check': 'lib/packs/loopx-workflow/tools/docs-static-check.js',
    'l0-ratchet': 'lib/packs/loopx-workflow/tools/l0-ratchet.js',
  },
};
