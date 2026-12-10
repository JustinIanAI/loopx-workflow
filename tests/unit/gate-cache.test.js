'use strict';
/**
 * Four-gate receipt cache: only real executions may produce a receipt.
 * A standalone `write-passed` entry point would let any local process skip the
 * gates; it must stay removed.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const GATE_CACHE = path.join(PROJECT_ROOT, 'lib/workflows/gate-cache.js');

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-cache-'));
  execFileSync('git', ['-C', dir, 'init', '-q']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# gate cache\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.loopx/\n');
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  return dir;
}

test('write-passed 入口已移除：不能伪造四门禁收据', () => {
  const dir = makeRepo();
  try {
    const r = spawnSync(process.execPath, [GATE_CACHE, 'write-passed', dir], { encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, 'write-passed 不得再成功');
    assert.strictEqual(fs.existsSync(path.join(dir, '.loopx/state/gate-results.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-hit 只接受同 head+tree 的四槽位 passed 收据', () => {
  const dir = makeRepo();
  try {
    const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const tree = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
    const stateDir = path.join(dir, '.loopx/state');
    fs.mkdirSync(stateDir, { recursive: true });
    const gates = ['typecheck', 'lint', 'build', 'test'].map((name) => ({
      name,
      command: `npm run ${name}`,
      exit_code: 0,
      status: 'passed',
    }));
    const receipt = (h, t) => JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head: h,
      tree_oid: t,
      gates,
    });

    fs.writeFileSync(path.join(stateDir, 'gate-results.json'), receipt(head, tree));
    const hit = spawnSync(process.execPath, [GATE_CACHE, 'check-hit', dir], { encoding: 'utf8' });
    assert.strictEqual(hit.status, 0, hit.stderr);

    fs.writeFileSync(path.join(stateDir, 'gate-results.json'), receipt('b'.repeat(40), tree));
    const miss = spawnSync(process.execPath, [GATE_CACHE, 'check-hit', dir], { encoding: 'utf8' });
    assert.strictEqual(miss.status, 1, 'head 不一致必须 miss');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
