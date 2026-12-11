'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const { createHermeticRepo } = require('../helpers/hermetic-repo');
const { runFlow } = require('../helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const ENV_KEYS = ['HOME', 'LOOPX_REGISTRY', 'LOOPX_RUNTIME_ROOT', 'LOOPX_TMP_DIR'];
const ENV_PROBE = `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(ENV_KEYS)}.map(key => [key, process.env[key]]))));`;

function read(relative) {
  return fs.readFileSync(path.join(PROJECT_ROOT, relative), 'utf8');
}

test('pipeline branch cleanup cannot delete a matching caller branch', () => {
  const caller = createHermeticRepo({ prefix: 'issue-184-caller-' });
  const sandbox = createHermeticRepo({ prefix: 'issue-184-pipeline-' });
  const featureName = 'e2e-pipeline-demo';
  const branch = `feature/${featureName}`;
  try {
    for (const fixture of [caller, sandbox]) {
      execFileSync('git', ['branch', branch], { cwd: fixture.root });
    }
    const statement = read('tests/unit/pipeline-pr.test.js').match(
      /execSync\("git branch -D feature\/" \+ featureName, \{[^}]*\}\)/,
    );
    assert.ok(statement, 'exercise the actual pipeline branch cleanup statement');
    execFileSync(process.execPath, ['-e', [
      "const { execSync } = require('node:child_process');",
      `const PROJECT_ROOT = ${JSON.stringify(sandbox.root)};`,
      `const featureName = ${JSON.stringify(featureName)};`,
      statement[0],
    ].join('\n')], { cwd: caller.root, env: caller.env });
    const branches = fixture => execFileSync('git', ['branch', '--format=%(refname:short)'], {
      cwd: fixture.root, encoding: 'utf8',
    }).trim().split('\n');
    assert.ok(branches(caller).includes(branch), 'caller branch must survive cleanup');
    assert.ok(!branches(sandbox).includes(branch), 'cleanup must delete only the sandbox branch');
  } finally {
    caller.cleanup();
    sandbox.cleanup();
  }
});

test('every pipeline git invocation explicitly targets PROJECT_ROOT', () => {
  const calls = [...read('tests/unit/pipeline-pr.test.js').matchAll(
    /execSync\(['"`]git[\s\S]*?,\s*\{([^}]+)\}/g,
  )];
  assert.ok(calls.length >= 11, 'must inspect all pipeline git calls');
  for (const call of calls) {
    assert.match(call[1], /cwd:\s*PROJECT_ROOT\b/, call[0]);
  }
});

for (const expectedStatus of [0, 1]) {
  test(`runner replaces caller runtime paths and cleans up after exit ${expectedStatus}`, () => {
    const caller = createHermeticRepo({ prefix: 'issue-184-runner-' });
    try {
      const tests = path.join(caller.tmp, 'unit');
      const report = path.join(caller.tmp, 'environment.json');
      const wrapper = path.join(caller.tmp, 'runner.mjs');
      fs.mkdirSync(tests, { recursive: true });
      fs.writeFileSync(path.join(tests, 'environment.test.js'), [
        "const fs = require('node:fs');",
        `const keys = ${JSON.stringify(ENV_KEYS)};`,
        'const env = Object.fromEntries(keys.map(key => [key, process.env[key]]));',
        'const exists = Object.fromEntries(keys.map(key => [key, fs.existsSync(env[key])]));',
        'fs.writeFileSync(process.env.PROBE_REPORT, JSON.stringify({ env, exists, custom: process.env.PROBE_CUSTOM, registry: JSON.parse(fs.readFileSync(env.LOOPX_REGISTRY, "utf8")) }));',
        `process.exitCode = ${expectedStatus};`,
      ].join('\n'));
      const runnerUrl = pathToFileURL(path.join(PROJECT_ROOT, 'scripts/run-unit-tests.mjs')).href;
      fs.writeFileSync(wrapper, [
        `const { runUnitTests } = await import(${JSON.stringify(runnerUrl)});`,
        'process.exitCode = runUnitTests(process.env.PROBE_TESTS, [], { env: process.env });',
      ].join('\n'));
      const env = {
        ...caller.env,
        PROBE_TESTS: tests,
        PROBE_REPORT: report,
        PROBE_CUSTOM: 'preserved-option',
      };
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync(process.execPath, [wrapper], {
        cwd: caller.root, env, encoding: 'utf8', timeout: 120000,
      });
      assert.equal(result.status, expectedStatus, result.stdout + result.stderr);
      const observed = JSON.parse(fs.readFileSync(report, 'utf8'));
      assert.equal(observed.custom, env.PROBE_CUSTOM);
      assert.deepEqual(observed.registry.goals, []);
      for (const key of ENV_KEYS) {
        assert.notEqual(observed.env[key], caller.env[key], `${key} must not inherit the caller path`);
        assert.equal(observed.exists[key], true, `${key} must exist during execution`);
        assert.equal(fs.existsSync(observed.env[key]), false, `${key} must be removed after execution`);
        assert.equal(fs.existsSync(caller.env[key]), true, `${key} cleanup must not touch caller state`);
      }
    } finally {
      caller.cleanup();
    }
  });
}

test('authentic review run helper passes the full sandbox environment to a real child', async () => {
  const sandbox = createHermeticRepo({ prefix: 'issue-184-review-' });
  try {
    const source = read('tests/unit/authentic-review-pipeline.test.js');
    const start = source.indexOf('function run(sbx, args, envExtra) {');
    const end = source.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start, 'extract the actual review run helper');
    const probe = path.join(sandbox.tmp, 'environment.cjs');
    fs.writeFileSync(probe, ENV_PROBE);
    const run = vm.runInNewContext(`${source.slice(start, end + 2)}; run;`, {
      process, sandbox, execFile, SCRIPT: probe, PROJECT_ROOT: sandbox.root,
      HEAD: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sandbox.root, encoding: 'utf8' }).trim(),
    });
    const result = await run({ bin: path.dirname(process.execPath), tmpDir: sandbox.tmp }, []);
    assert.equal(result.code, 0, result.out);
    const observed = JSON.parse(result.out);
    for (const key of ENV_KEYS) assert.equal(observed[key], sandbox.env[key], key);
    const override = await run({ bin: path.dirname(process.execPath), tmpDir: sandbox.tmp }, [], {
      LOOPX_TMP_DIR: sandbox.home,
    });
    assert.equal(override.code, 0, override.out);
    assert.equal(JSON.parse(override.out).LOOPX_TMP_DIR, sandbox.home);
  } finally {
    sandbox.cleanup();
  }
});

test('standalone merge compensation invocation passes the full sandbox environment', () => {
  const sandbox = createHermeticRepo({ prefix: 'issue-184-merge-' });
  try {
    const statement = read('tests/unit/merge-compensation.test.js').match(
      /runFlow\(path\.join\(work, 'bin\/loopx-flow'\)[\s\S]*?\n    \}\)/,
    );
    assert.ok(statement, 'exercise the standalone merge invocation');
    fs.writeFileSync(sandbox.loopxFlow, `#!${process.execPath}\n${ENV_PROBE}\n`, { mode: 0o755 });
    const result = vm.runInNewContext(statement[0], {
      runFlow, path, process, sandbox, work: sandbox.root,
      mockBin: path.dirname(process.execPath), feature: 'isolation-probe',
    });
    assert.equal(result.status, 0, result.stderr);
    const observed = JSON.parse(result.stdout);
    for (const key of ENV_KEYS) assert.equal(observed[key], sandbox.env[key], key);
  } finally {
    sandbox.cleanup();
  }
});
