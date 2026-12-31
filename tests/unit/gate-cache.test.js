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
    assert.strictEqual(typeof gc.writePassed, 'undefined', 'write-passed 不得再导出');
    const r = spawnSync(process.execPath, [GATE_CACHE, 'write-passed', dir], { encoding: 'utf8' });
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
    const hit = gc.readValidGateReceipt(dir);
    assert.strictEqual(hit.hit, true);

    fs.writeFileSync(path.join(stateDir, 'gate-results.json'), receipt('b'.repeat(40), tree));
    const miss = gc.readValidGateReceipt(dir);
    assert.strictEqual(miss.hit, false, 'head 不一致必须 miss');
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

test('computeAcceptanceTreeSourceDigest 覆盖 package-lock.json / .github / skills（P2-5）', () => {
  const dir = makeRichRepo();
  try {
    const before = gc.computeAcceptanceTreeSourceDigest(dir);

    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"v":2}\n');
    commit(dir, 'lock');
    const afterLock = gc.computeAcceptanceTreeSourceDigest(dir);
    assert.notStrictEqual(afterLock, before, 'package-lock.json 变更必须改变源摘要');

    fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: ci-v2\n');
    commit(dir, 'ci');
    const afterCi = gc.computeAcceptanceTreeSourceDigest(dir);
    assert.notStrictEqual(afterCi, afterLock, '.github/** 变更必须改变源摘要');

    fs.writeFileSync(path.join(dir, 'skills/demo/SKILL.md'), '# skill v2\n');
    commit(dir, 'skill');
    const afterSkill = gc.computeAcceptanceTreeSourceDigest(dir);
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
      acceptable_tree_source_digest: gc.computeAcceptanceTreeSourceDigest(dir),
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

test('createIndexDigestReader：干净工作区零磁盘文件读取且复用 blob OID', () => {
  const dir = makeRichRepo();
  const origReadFileSync = fs.readFileSync;
  let trackedReads = 0;
  try {
    const reader = gc.createIndexDigestReader(dir);
    assert.strictEqual(reader.indexAvailable, true);
    assert.strictEqual(reader.isClean, true);

    fs.readFileSync = function wrappedReadFileSync(filePath, ...rest) {
      if (String(filePath).startsWith(dir)) trackedReads += 1;
      return origReadFileSync.call(fs, filePath, ...rest);
    };

    const lockDigest = reader.readRefDigest('package-lock.json');
    const ciDirDigest = reader.readRefDigest('.github');
    const skillsDirDigest = reader.readRefDigest('skills');
    const sourceDigest = gc.computeVerifyTreeSourceDigest(dir, undefined, { reader });

    assert.match(String(lockDigest), /^file:blob:[0-9a-f]{40,}$/);
    assert.match(String(ciDirDigest), /^dir:[0-9a-f]{64}$/);
    assert.match(String(skillsDirDigest), /^dir:[0-9a-f]{64}$/);
    assert.match(sourceDigest, /^[0-9a-f]{64}$/);
    assert.strictEqual(trackedReads, 0, '干净仓库不得读取已跟踪文件的磁盘字节');
  } finally {
    fs.readFileSync = origReadFileSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createIndexDigestReader：脏编辑 / 暂存 / 未跟踪文件回退工作区哈希并使收据失效', () => {
  const dir = makeRichRepo();
  try {
    const cleanFileDigest = gc.readRefDigest(dir, 'package-lock.json');
    const cleanDirDigest = gc.readRefDigest(dir, 'skills');
    const cleanSourceDigest = gc.computeVerifyTreeSourceDigest(dir);

    writeGreenReceipt(dir, {
      head: 'b'.repeat(40),
      verify_tree_source_digest: cleanSourceDigest,
    });
    const hit = gc.readValidGateReceipt(dir);
    assert.strictEqual(hit.hit, true);
    assert.strictEqual(hit.source_digest, cleanSourceDigest);

    // 1. 工作区未暂存编辑
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"dirty":1}\n');
    const dirtyReader = gc.createIndexDigestReader(dir);
    assert.strictEqual(dirtyReader.isClean, false);
    const dirtyFileDigest = dirtyReader.readRefDigest('package-lock.json');
    assert.match(String(dirtyFileDigest), /^file:wt:[0-9a-f]{64}$/);
    assert.notStrictEqual(dirtyFileDigest, cleanFileDigest, '脏文件必须改变 ref 摘要');
    assert.strictEqual(gc.readValidGateReceipt(dir, undefined, { reader: dirtyReader }).hit, false, '脏工作区不得命中门禁收据');

    // 2. 暂存编辑（git add）
    execFileSync('git', ['-C', dir, 'add', 'package-lock.json']);
    const stagedReader = gc.createIndexDigestReader(dir);
    assert.strictEqual(stagedReader.isClean, false);
    const stagedFileDigest = stagedReader.readRefDigest('package-lock.json');
    assert.match(String(stagedFileDigest), /^file:wt:[0-9a-f]{64}$/);
    assert.notStrictEqual(stagedFileDigest, cleanFileDigest, '暂存改动必须改变 ref 摘要');

    // 3. 目录内脏文件编辑
    fs.writeFileSync(path.join(dir, 'skills/demo/SKILL.md'), '# skill dirty\n');
    const dirtyDirDigest = gc.createIndexDigestReader(dir).readRefDigest('skills');
    assert.notStrictEqual(dirtyDirDigest, cleanDirDigest, '目录内脏文件必须改变目录摘要');

    // 4. 未跟踪文件回退工作区 SHA-256
    fs.writeFileSync(path.join(dir, 'untracked.txt'), 'hello\n');
    const untrackedDigest = gc.createIndexDigestReader(dir).readRefDigest('untracked.txt');
    assert.match(String(untrackedDigest), /^file:wt:[0-9a-f]{64}$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createIndexDigestReader：删除已跟踪文件标记为 missing 并使收据失效', () => {
  const dir = makeRichRepo();
  try {
    const cleanFileDigest = gc.readRefDigest(dir, 'package-lock.json');
    const cleanDirDigest = gc.readRefDigest(dir, 'skills');

    // 工作区删除单个已跟踪文件
    fs.unlinkSync(path.join(dir, 'package-lock.json'));
    const afterUnlink = gc.createIndexDigestReader(dir);
    assert.strictEqual(afterUnlink.readRefDigest('package-lock.json'), 'file:missing');
    assert.notStrictEqual(afterUnlink.readRefDigest('package-lock.json'), cleanFileDigest);

    // 工作区删除目录内已跟踪文件
    fs.unlinkSync(path.join(dir, 'skills/demo/SKILL.md'));
    const afterDirUnlink = gc.createIndexDigestReader(dir);
    assert.notStrictEqual(afterDirUnlink.readRefDigest('skills'), cleanDirDigest);

    // 暂存删除（git rm）后单个文件返回 null（fail-closed）
    execFileSync('git', ['-C', dir, 'rm', '-q', 'package-lock.json']);
    const afterGitRm = gc.createIndexDigestReader(dir);
    assert.strictEqual(afterGitRm.readRefDigest('package-lock.json'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createIndexDigestReader：符号链接（mode 120000）回退工作区读取且断链 fail-closed', () => {
  const dir = makeRichRepo();
  try {
    fs.symlinkSync('package-lock.json', path.join(dir, 'lock-link.json'));
    commit(dir, 'add symlink');
    const reader = gc.createIndexDigestReader(dir);
    const linkDigest = reader.readRefDigest('lock-link.json');
    assert.match(String(linkDigest), /^file:wt:[0-9a-f]{64}$/, '符号链接必须回退工作区读取而非直接返回 blob OID');

    // 破坏符号链接目标 -> missing
    fs.unlinkSync(path.join(dir, 'package-lock.json'));
    const brokenReader = gc.createIndexDigestReader(dir);
    assert.strictEqual(brokenReader.readRefDigest('lock-link.json'), 'file:missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readValidGateReceipt：返回 source_digest 且支持传入共享 reader', () => {
  const dir = makeRichRepo();
  try {
    const reader = gc.createIndexDigestReader(dir);
    const expectedDigest = gc.computeVerifyTreeSourceDigest(dir, undefined, { reader });
    writeGreenReceipt(dir, {
      head: 'b'.repeat(40),
      verify_tree_source_digest: expectedDigest,
    });
    const res = gc.readValidGateReceipt(dir, undefined, { reader });
    assert.strictEqual(res.hit, true);
    assert.strictEqual(res.source, 'verify-tree-digest');
    assert.strictEqual(res.source_digest, expectedDigest);
    assert.ok(res.head && res.tree_oid);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
