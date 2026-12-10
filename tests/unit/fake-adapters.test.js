'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  assertValidFakePayload,
  createFakeLoopxBin,
  createFakeGhBin,
  runFlowInProcess,
} = require('./helpers/fake-adapters');

describe('tests/unit/helpers/fake-adapters.js', () => {
  test('rejects unknown consumer and schema-drifted payloads fail-closed', () => {
    assert.throws(() => assertValidFakePayload('unknown.consumer', {}), /unknown LoopX schema consumer/);
    assert.throws(
      () => assertValidFakePayload('status', { projection_envelope: { schema_version: 'bogus_v99' } }),
      /failed schema contract/,
    );
    assert.throws(
      () => assertValidFakePayload('todo.claim', { schema_version: 'wrong' }),
      /failed schema contract/,
    );
    const valid = assertValidFakePayload('status', {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      registry: '/tmp/reg.json',
    });
    assert.equal(valid.registry, '/tmp/reg.json');
  });

  test('createFakeLoopxBin and createFakeGhBin emit working schema-valid stubs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-adapters-test-'));
    try {
      const logFile = path.join(dir, 'calls.log');
      const loopx = createFakeLoopxBin(dir, {
        logFile,
        responses: {
          status: {
            projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
            registry: '/tmp/r.json',
          },
          'todo.plan': {
            schema_version: 'loopx_task_planning_v0',
            ok: true,
          },
        },
      });
      const gh = createFakeGhBin(dir, { repo: 'org/proj', user: 'alice', logFile });

      const v = spawnSync(loopx, ['--version'], { encoding: 'utf8' });
      assert.equal(v.status, 0);
      assert.match(v.stdout, /loopx 2\.3\.0/);

      const st = spawnSync(loopx, ['--format', 'json', 'status'], { encoding: 'utf8' });
      assert.equal(st.status, 0, st.stderr);
      assert.equal(JSON.parse(st.stdout).registry, '/tmp/r.json');

      const repo = spawnSync(gh, ['repo', 'view'], { encoding: 'utf8' });
      assert.equal(repo.status, 0);
      assert.equal(repo.stdout.trim(), 'org/proj');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('runFlowInProcess executes the L0 pipeline without spawning Node', async () => {
    const ok = await runFlowInProcess(['help']);
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /LoopX AI-Native Flow Orchestrator/);
  });
});
