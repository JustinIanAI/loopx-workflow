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
const gc = require('../../lib/workflows/gate-cache');

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-cache-'));
  execFileSync('git', ['-C', dir, 'init', '-q']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# gate cache\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.loopx/\n');
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  return dir;
}

function commit(dir, message) {
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', message]);
}

/** A repo that also carries every persistent source-digest input. */
function makeRichRepo() {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'skills/demo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n');
  fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: ci\n');
  fs.writeFileSync(path.join(dir, 'skills/demo/SKILL.md'), '# skill v1\n');
  commit(dir, 'add digest inputs');
  return dir;
}

function writeGreenReceipt(dir, extra = {}) {
  const stateDir = path.join(dir, '.loopx/state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'gate-results.json'), JSON.stringify({
    schema_version: 'loopx_flow_gate_results_v0',
    gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({ name, status: 'passed', exit_code: 0 })),
    ...extra,
  }));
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

test('isDocOnlyRef：skills/**/*.md 不是纯文档（ADR-0026），docs/*.md 是', () => {
  assert.strictEqual(gc.isDocOnlyRef('docs/design/x.md'), true);
  assert.strictEqual(gc.isDocOnlyRef('specs/archive/x/y.md'), true);
  assert.strictEqual(gc.isDocOnlyRef('README.md'), true);
  assert.strictEqual(gc.isDocOnlyRef('skills/verification-harness/SKILL.md'), false);
  assert.strictEqual(gc.isDocOnlyRef('specs/features/x/04-contract.md'), false);
  assert.strictEqual(gc.isDocOnlyRef('scripts/lint-runner.js'), false);
});

test('computeAcceptableTreeSourceDigest 覆盖 package-lock.json / .github / skills（P2-5）', () => {
  const dir = makeRichRepo();
  try {
    const before = gc.computeAcceptableTreeSourceDigest(dir);

    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"v":2}\n');
    commit(dir, 'lock');
    const afterLock = gc.computeAcceptableTreeSourceDigest(dir);
    assert.notStrictEqual(afterLock, before, 'package-lock.json 变更必须改变源摘要');

    fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: ci-v2\n');
    commit(dir, 'ci');
    const afterCi = gc.computeAcceptableTreeSourceDigest(dir);
    assert.notStrictEqual(afterCi, afterLock, '.github/** 变更必须改变源摘要');

    fs.writeFileSync(path.join(dir, 'skills/demo/SKILL.md'), '# skill v2\n');
    commit(dir, 'skill');
    const afterSkill = gc.computeAcceptableTreeSourceDigest(dir);
    assert.notStrictEqual(afterSkill, afterCi, 'skills/**/*.md 变更必须改变源摘要');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readValidGateReceipt：acceptable_tree_source_digest 命中，lockfile 变更后失效（P2-8）', () => {
  const dir = makeRichRepo();
  try {
    writeGreenReceipt(dir, {
      head: 'b'.repeat(40),
      acceptable_tree_source_digest: gc.computeAcceptableTreeSourceDigest(dir),
    });
    const hit = gc.readValidGateReceipt(dir);
    assert.strictEqual(hit.hit, true);
    assert.strictEqual(hit.source, 'acceptable-tree-digest');

    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"v":9}\n');
    commit(dir, 'lock bump');
    const miss = gc.readValidGateReceipt(dir);
    assert.strictEqual(miss.hit, false, 'lockfile 变更后旧摘要收据必须失效');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
