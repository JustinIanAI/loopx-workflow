'use strict';
/**
 * Feature: acceptable-tree-l0-l1 — 大 diff 不再经 stdin 死锁（ADR-0034 D1）
 *
 * `createHermeticRepo()` 曾把工作区 diff 通过同步 stdin 管道喂给 `git apply`。
 * 当 diff > 256KB 时子进程会一边填满 stdout 管道一边等 stdin，父进程写不进去，
 * 观测到 601s 挂死。修复是把 diff 落到临时 patch 文件，再用文件参数 apply。
 *
 * 该测试不触碰真实 checkout：它在一个独立仓库里复现同样的「大 diff → patch 文件
 * → git apply」路径，并静态锁定 helper 不再回到 stdin 管道。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const HELPER_SRC = fs.readFileSync(path.join(PROJECT_ROOT, 'tests/unit/helpers/hermetic-repo.js'), 'utf8');

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermetic-large-diff-'));
  const git = (args, opts = {}) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', ...opts }).trim();
  git(['init', '-q']);
  git(['config', 'user.email', 'large-diff@example.com']);
  git(['config', 'user.name', 'large-diff']);
  git(['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# base\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, git };
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

describe('hermetic-repo 大 diff 修复', () => {
  test('不再通过 stdin 管道喂 diff（静态锁定）', () => {
    assert.match(HELPER_SRC, /hermetic-wt-\$\{process\.pid\}\.patch/, '必须把 diff 落到临时 patch 文件');
    assert.match(HELPER_SRC, /writeFileSync\(patchPath/, '必须先写 patch 文件');
    assert.match(HELPER_SRC, /apply', '--binary', patchPath/, '必须用文件参数 apply，而不是 stdin');
    assert.doesNotMatch(HELPER_SRC, /input:\s*diff/, '禁止再把 diff 塞进 stdin input');
  });

  test('>1MB 二进制 + 文本 diff 经 patch 文件 apply 成功且不挂死', () => {
    const { dir: source, git } = makeRepo();
    const cloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermetic-large-diff-clone-'));
    try {
      // Build a large uncommitted working-tree diff: 1MB binary + 1MB text.
      const bin = crypto.randomBytes(1024 * 1024);
      fs.writeFileSync(path.join(source, 'big.bin'), bin);
      const lines = [];
      for (let i = 0; i < 40000; i += 1) lines.push(`line-${i}-${'x'.repeat(40)}`);
      fs.writeFileSync(path.join(source, 'large.txt'), lines.join('\n') + '\n');
      // `git diff HEAD` only sees tracked paths; mark the new files intent-to-add
      // so the patch carries the full binary payload.
      git(['add', '-N', '--', 'big.bin', 'large.txt']);

      const diff = execFileSync('git', ['-C', source, 'diff', '--binary', 'HEAD'], {
        maxBuffer: 64 * 1024 * 1024,
      });
      assert.ok(diff.length > 1024 * 1024, `diff must exceed 1MB (got ${diff.length} bytes)`);

      const patchPath = path.join(source, '.git', 'large.patch');
      fs.writeFileSync(patchPath, diff);

      // Clone the same HEAD into an independent repo and apply the patch file.
      const clone = spawnSync('git', ['clone', '--no-hardlinks', '--quiet', source, cloneDir], {
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.strictEqual(clone.status, 0, `clone must succeed: ${clone.stderr}`);

      const started = Date.now();
      const applied = spawnSync('git', ['-C', cloneDir, 'apply', '--binary', patchPath], {
        encoding: 'utf8',
        timeout: 30000,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      const elapsed = Date.now() - started;
      assert.strictEqual(applied.status, 0, `git apply must succeed: ${applied.stderr}`);
      assert.ok(elapsed < 30000, `large-diff apply must not hang (took ${elapsed}ms)`);

      assert.deepStrictEqual(fs.readFileSync(path.join(cloneDir, 'big.bin')), bin, 'binary file must round-trip');
      assert.strictEqual(fs.readFileSync(path.join(cloneDir, 'large.txt'), 'utf8'), lines.join('\n') + '\n');
    } finally {
      cleanup(source);
      cleanup(cloneDir);
    }
  });

  test('createHermeticRepo 产出独立仓库且不改动真实项目快照', () => {
    const hermetic = require('./helpers/hermetic-repo');
    const before = hermetic.snapshotRealProject();
    const repo = hermetic.createHermeticRepo({ prefix: 'hermetic-selfcheck-' });
    try {
      assert.ok(fs.existsSync(path.join(repo.root, '.git')), 'hermetic repo must have its own .git');
      assert.notStrictEqual(path.resolve(repo.root), hermetic.REAL_PROJECT_ROOT, 'must not be the real checkout');
      const origin = execFileSync('git', ['-C', repo.root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
      assert.ok(origin.includes('hermetic-origin.git'), `origin must point at the temp bare repo (got ${origin})`);
      const head = execFileSync('git', ['-C', repo.root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      assert.match(head, /^[0-9a-f]{40,64}$/, 'hermetic repo must have a real HEAD commit');
    } finally {
      repo.cleanup();
    }
    hermetic.assertRealProjectUnchanged(before);
  });
});
