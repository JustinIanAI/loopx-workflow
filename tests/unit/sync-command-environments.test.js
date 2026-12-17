'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');

const LOOPX = process.env.LOOPX_BIN || 'loopx';
const probe = spawnSync(LOOPX, ['--version'], { encoding: 'utf8' });
const realSkip = probe.status === 0 ? false : 'Real: LoopX unavailable; set LOOPX_BIN (not verified by Mock tests)';
const snapshot = p => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;

function sandbox(body, real = false) {
  const dir = h.makeSandbox('sync-environments-');
  const home = path.join(dir, '.home');
  const runtime = path.join(home, '.loopx');
  const globalRegistry = path.join(runtime, 'registry.global.json');
  const registry = path.join(dir, '.loopx/registry.json');
  const log = path.join(dir, '.loopx/calls.jsonl');
  const hostGlobal = path.join(process.env.HOME, '.loopx/registry.global.json');
  const hostBefore = snapshot(hostGlobal);
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(globalRegistry, JSON.stringify({ schema_version: '0.1', goals: [] }));
  const env = { ...process.env, HOME: home, LOOPX_REGISTRY: '', LOOPX_USAGE_PING: '0',
    LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp'), MOCK_GLOBAL: globalRegistry, MOCK_CALLS: log };
  if (real) {
    const resolved = execFileSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', LOOPX], { encoding: 'utf8' }).trim();
    fs.symlinkSync(resolved, path.join(dir, '.mockbin/loopx'));
  } else {
    h.mock(dir, 'loopx', `node -e '
const fs = require("fs"); const a = process.argv.slice(1);
fs.appendFileSync(process.env.MOCK_CALLS, JSON.stringify(a) + "\\n");
if (a.includes("status")) {
 console.log(JSON.stringify({projection_envelope:{schema_version:"loopx_projection_envelope_v0"},registry:process.env.MOCK_GLOBAL}));
} else {
 const source = a[a.indexOf("--registry") + 1];
 console.log(JSON.stringify({ok:true,skipped:source===process.env.MOCK_GLOBAL,
 reason:"source registry is already the global registry",synced_goal_ids:[],actions:[]}));
}' -- "$@"`);
  }
  env.PATH = path.join(dir, '.mockbin') + ':' + process.env.PATH;
  const run = (args = [], cwd = dir, extra = {}) => spawnSync(path.join(dir, 'bin/loopx-flow'), ['sync', ...args], {
    cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60000
  });
  const calls = () => (snapshot(log) || '').trim().split('\n').filter(Boolean).map(JSON.parse);
  try { body({ dir, registry, runtime, globalRegistry, env, run, calls }); }
  finally {
    h.cleanup(dir);
    assert.equal(snapshot(hostGlobal), hostBefore, 'host global registry must be untouched');
  }
}

function assertBlocked(r, calls, globalRegistry, before) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /同步完成/);
  assert.equal(calls.filter(a => a.includes('sync-global')).length, 0);
  assert.equal(calls.filter(a => a.includes('bootstrap')).length, 0);
  assert.equal(snapshot(globalRegistry), before);
}

test('Mock T4: ordinary Git repo without local/default registry fails without sync or bootstrap', () => sandbox(s => {
  fs.unlinkSync(s.registry);
  fs.unlinkSync(s.globalRegistry);
  const r = s.run();
  assertBlocked(r, s.calls(), s.globalRegistry, null);
  assert.ok(s.calls().some(a => a.includes('status')), 'must exercise implicit runtime resolution');
  assert.equal(fs.existsSync(s.registry), false);
}));

test('Mock T4: linked worktree with canonical main registry syncs through the main registry', () => sandbox(s => {
  const linked = path.join(s.dir, 'linked');
  execFileSync('git', ['worktree', 'add', '-qb', 'linked-test', linked], { cwd: s.dir, stdio: 'pipe' });
  const before = snapshot(s.globalRegistry);
  const mainBefore = snapshot(s.registry);
  const r = s.run([], linked);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /同步完成/);
  const syncs = s.calls().filter(a => a.includes('sync-global'));
  assert.equal(syncs.length, 1, JSON.stringify(s.calls()));
  const at = syncs[0].indexOf('--registry');
  assert.notEqual(at, -1, 'sync-global must receive --registry: ' + JSON.stringify(syncs[0]));
  assert.equal(fs.realpathSync(syncs[0][at + 1]), fs.realpathSync(s.registry), 'linked worktree must bind the main checkout registry');
  assert.equal(s.calls().filter(a => a.includes('bootstrap')).length, 0);
  assert.equal(fs.existsSync(path.join(linked, '.loopx/registry.json')), false, 'no worktree shadow registry');
  assert.equal(snapshot(s.registry), mainBefore, 'main registry is only read');
  assert.equal(snapshot(s.globalRegistry), before, 'host/sandbox global registry untouched by mock');
}));

test('Mock T4: linked worktree fails closed when canonical main registry is missing', () => sandbox(s => {
  const linked = path.join(s.dir, 'linked');
  execFileSync('git', ['worktree', 'add', '-qb', 'linked-missing', linked], { cwd: s.dir, stdio: 'pipe' });
  fs.unlinkSync(s.registry);
  const before = snapshot(s.globalRegistry);
  const r = s.run([], linked);
  assertBlocked(r, s.calls(), s.globalRegistry, before);
  assert.match(r.stderr, /FAIL-CLOSED/);
  assert.match(r.stderr, /项目 registry 缺失/);
  assert.equal(s.calls().length, 0, 'do not probe defaults in a linked worktree');
  assert.equal(fs.existsSync(path.join(linked, '.loopx/registry.json')), false, 'no worktree shadow registry');
  assert.equal(snapshot(s.registry), null, 'main registry must not be created');
}));

test('Mock T4: non-Git directory fails without native calls or registry creation', () => sandbox(s => {
  const outside = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sync-non-git-'));
  try {
    const before = snapshot(s.globalRegistry);
    const r = s.run([], outside);
    assertBlocked(r, s.calls(), s.globalRegistry, before);
    assert.match(r.stderr, /不是 Git 仓库/);
    assert.equal(s.calls().length, 0);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally { fs.rmSync(outside, { recursive: true, force: true }); }
}));

for (const explicit of [false, true]) {
  test(`Mock T7: ${explicit ? 'explicit' : 'default-resolved'} global registry reports skipped, not success`, () => sandbox(s => {
    fs.unlinkSync(s.registry);
    const before = snapshot(s.globalRegistry);
    const r = explicit
      ? spawnSync(path.join(s.dir, 'bin/loopx-flow'), ['--registry', s.globalRegistry, 'sync'], {
        cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 60000
      }) : s.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /未执行同步/);
    assert.match(r.stderr, /source registry is already the global registry/);
    assert.doesNotMatch(r.stdout, /同步完成/);
    assert.equal(s.calls().filter(a => a.includes('sync-global')).length, 1);
    assert.equal(s.calls().filter(a => a.includes('status')).length, explicit ? 0 : 1);
    assert.equal(snapshot(s.globalRegistry), before);
    assert.equal(fs.existsSync(s.registry), false);
  }));
}

function seedReal(s) {
  for (const goal of ['sync-real-a', 'sync-real-b']) {
    const r = spawnSync(LOOPX, ['--registry', s.registry, '--runtime-root', s.runtime, '--format', 'json',
      'bootstrap', '--project', s.dir, '--goal-id', goal, '--objective', `real sync ${goal}`], {
      cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 60000
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  const source = JSON.parse(snapshot(s.registry));
  // Reset only this sandbox's target after bootstrap, so a successful exit cannot hide a no-op.
  fs.writeFileSync(s.globalRegistry, JSON.stringify({ schema_version: '0.1', common_runtime_root: s.runtime, goals: [], projects: [] }));
  return source;
}

for (const selected of [false, true]) {
  test(`Real T8: native LoopX ${selected ? 'selected Goal' : 'all Goals'} sync writes actual target content`, { skip: realSkip }, () => sandbox(s => {
    const source = seedReal(s);
    const before = snapshot(s.registry);
    const r = s.run(selected ? ['--goal-id', 'sync-real-a'] : []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /同步完成/);
    const target = JSON.parse(snapshot(s.globalRegistry));
    assert.deepEqual(target.goals.map(g => g.id).sort(), selected ? ['sync-real-a'] : ['sync-real-a', 'sync-real-b']);
    for (const goal of target.goals) {
      const original = source.goals.find(g => g.id === goal.id);
      assert.equal(goal.state_file, original.state_file);
      assert.equal(goal.project_id, original.project_id);
      assert.equal(fs.realpathSync(goal.source_registry), fs.realpathSync(s.registry));
      assert.ok(fs.existsSync(path.resolve(s.dir, goal.state_file)), JSON.stringify(goal));
    }
    assert.equal(snapshot(s.registry), before, 'source registry remains unchanged');
  }, true));
}

for (const explicit of [false, true]) {
  test(`Real T7: native ${explicit ? 'explicit' : 'default'} global self-sync is skipped without success`, { skip: realSkip }, () => sandbox(s => {
    seedReal(s);
    fs.unlinkSync(s.registry);
    const before = snapshot(s.globalRegistry);
    const r = explicit ? s.run([], s.dir, { LOOPX_REGISTRY: s.globalRegistry }) : s.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /未执行同步/);
    assert.match(r.stderr, /source registry is already the global registry/);
    assert.doesNotMatch(r.stdout, /同步完成/);
    assert.equal(snapshot(s.globalRegistry), before);
    assert.equal(fs.existsSync(s.registry), false);
  }, true));
}

test('Real T4: linked worktree syncs from the canonical main registry', { skip: realSkip }, () => sandbox(s => {
  const source = seedReal(s);
  const linked = path.join(s.dir, 'linked');
  execFileSync('git', ['worktree', 'add', '-qb', 'real-linked-ok', linked], { cwd: s.dir, stdio: 'pipe' });
  const before = snapshot(s.registry);
  const r = s.run([], linked);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /同步完成/);
  const target = JSON.parse(snapshot(s.globalRegistry));
  assert.deepEqual(target.goals.map(g => g.id).sort(), ['sync-real-a', 'sync-real-b']);
  for (const goal of target.goals) {
    const original = source.goals.find(g => g.id === goal.id);
    assert.equal(goal.state_file, original.state_file);
    assert.equal(goal.project_id, original.project_id);
    assert.equal(fs.realpathSync(goal.source_registry), fs.realpathSync(s.registry));
    assert.ok(fs.existsSync(path.resolve(s.dir, goal.state_file)), JSON.stringify(goal));
  }
  assert.equal(snapshot(s.registry), before, 'source registry remains unchanged');
  assert.equal(fs.existsSync(path.join(linked, '.loopx/registry.json')), false, 'no worktree shadow registry');
}, true));

test('Real T4: linked worktree fails closed when canonical main registry is missing', { skip: realSkip }, () => sandbox(s => {
  seedReal(s);
  const linked = path.join(s.dir, 'linked');
  execFileSync('git', ['worktree', 'add', '-qb', 'real-linked-missing', linked], { cwd: s.dir, stdio: 'pipe' });
  fs.unlinkSync(s.registry);
  const before = snapshot(s.globalRegistry);
  const r = s.run([], linked);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /FAIL-CLOSED/);
  assert.match(r.stderr, /项目 registry 缺失/);
  assert.doesNotMatch(r.stdout, /同步完成/);
  assert.equal(snapshot(s.registry), null, 'main registry must not be created');
  assert.equal(fs.existsSync(path.join(linked, '.loopx/registry.json')), false, 'no worktree shadow registry');
  assert.equal(snapshot(s.globalRegistry), before, 'global target receives zero writes');
}, true));

test('Real T4: non-Git directory is blocked and cannot bootstrap or modify registries', { skip: realSkip }, () => sandbox(s => {
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sync-real-non-git-'));
  try {
    const sourceBefore = snapshot(s.registry);
    const targetBefore = snapshot(s.globalRegistry);
    const r = s.run([], cwd);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /不是 Git 仓库/);
    assert.doesNotMatch(r.stdout, /同步完成/);
    assert.equal(snapshot(s.registry), sourceBefore);
    assert.equal(snapshot(s.globalRegistry), targetBefore);
    assert.equal(fs.existsSync(path.join(cwd, '.loopx')), false);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}, true));
