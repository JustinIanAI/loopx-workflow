'use strict';
/**
 * Feature: acceptable-tree-l0-l1 — check 缓存命中刷新绑定当前 HEAD（F5 / Codex #issuecomment-7614308492）。
 *
 * `lib/workflows/check.js` 的缓存命中分支（原第 104-127 行）会把聚合收据重写为
 * 绑定当前 HEAD 的新收据（`cache_hit: true` + `cached_from` + 新 `head` +
 * `acceptable_tree_source_digest`）。此前仓库里没有任何测试覆盖这条刷新路径，
 * `05-evidence.md` 却声称有回归证据。本测试用真实 `cmdCheck` 驱动该分支：
 *   - 预置一份“旧 HEAD + 同源摘要”的收据，让 `readValidGateReceipt` 命中 digest 快速路径；
 *   - 断言写回的收据 `head` 等于当前 HEAD、带 `cache_hit`/`cached_from`/源摘要；
 *   - 旧 HEAD 不得再残留在写回的收据里。
 */
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const check = require('../../lib/workflows/check');
const { gateReceiptPath, computeAcceptableTreeSourceDigest } = require('../../lib/workflows/gate-cache');

const tempDirs = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function git(repo, args) {
  try {
    const out = execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, stdout: out, stderr: '' };
  } catch (err) {
    return { status: typeof err.status === 'number' ? err.status : 1, stdout: String(err.stdout || ''), stderr: String(err.stderr || '') };
  }
}

const HEAD_OF = (repo) => git(repo, ['rev-parse', 'HEAD']).stdout.trim();

function makeRepoWithStaleDigestReceipt() {
  const repo = scratch('check-refresh-');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'refresh@example.com'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'refresh'], { cwd: repo, stdio: 'ignore' });
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# fixture\n');
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['update-ref', 'refs/remotes/origin/main', HEAD_OF(repo)], { cwd: repo, stdio: 'ignore' });

  const oldHead = 'c'.repeat(40);
  const digest = computeAcceptableTreeSourceDigest(repo);
  fs.mkdirSync(path.join(repo, '.loopx/state'), { recursive: true });
  const stale = {
    schema_version: 'loopx_flow_gate_results_v0',
    gates: [
      { name: 'typecheck', command: 'npm run typecheck', status: 'passed', exit_code: 0 },
      { name: 'lint', command: 'npm run lint', status: 'passed', exit_code: 0 },
      { name: 'build', command: 'npm run build', status: 'passed', exit_code: 0 },
      { name: 'test', command: 'npm run test', status: 'passed', exit_code: 0 },
    ],
    head: oldHead,
    acceptable_tree_source_digest: digest,
  };
  fs.writeFileSync(gateReceiptPath(repo, 'g'), JSON.stringify(stale, null, 2));
  return { repo, oldHead, digest };
}

function makeCtx(repo) {
  const runDir = scratch('check-refresh-run-');
  return {
    projectRoot: repo,
    workflowRoot: path.join(repo, 'no-such-workflow'),
    env: { ...process.env },
    loopx: { available: true },
    branch: () => 'main',
    featureFromBranch: () => '',
    sliceFromBranch: () => '',
    featurePath: () => path.join(repo, 'specs/features/none'),
    archivedFeaturePath: () => path.join(repo, 'specs/archive/none'),
    runDir: () => runDir,
    git: (args) => git(repo, args),
    readLoopxJson: () => ({ status: 0, payload: { ok: true, status: 'ok' } }),
    runNodeModule: () => ({ status: 0, stdout: '', stderr: '' }),
    out: () => {},
    errt: () => {},
    runDirPath: runDir,
  };
}

test('缓存命中刷新为绑定当前 HEAD 的新收据（cache_hit/cached_from/源摘要）', async () => {
  const { repo, oldHead } = makeRepoWithStaleDigestReceipt();
  const ctx = makeCtx(repo);
  const prev = process.env.LOOPX_CHECK_CLI_SURFACE;
  delete process.env.LOOPX_CHECK_CLI_SURFACE;
  try {
    const code = await check.cmdCheck(ctx, ['--goal-id', 'g']);
    assert.strictEqual(code, 0, '缓存命中路径应成功返回 0');
    const currentHead = HEAD_OF(repo);

    for (const file of [gateReceiptPath(repo), gateReceiptPath(repo, 'g'), path.join(ctx.runDirPath, 'gate-results.json')]) {
      assert.ok(fs.existsSync(file), `应写回收据: ${file}`);
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.strictEqual(receipt.head, currentHead, `${file} 必须绑定当前 HEAD`);
      assert.notStrictEqual(receipt.head, oldHead, `${file} 不得残留旧 HEAD`);
      assert.strictEqual(receipt.cache_hit, true, `${file} 必须标记 cache_hit`);
      assert.ok(receipt.cached_from, `${file} 必须记录 cached_from`);
      assert.strictEqual(receipt.acceptable_tree_source_digest, computeAcceptableTreeSourceDigest(repo), `${file} 必须带当前源摘要`);
      assert.strictEqual(receipt.tree_oid, git(repo, ['rev-parse', 'HEAD^{tree}']).stdout.trim());
    }
  } finally {
    if (prev === undefined) delete process.env.LOOPX_CHECK_CLI_SURFACE;
    else process.env.LOOPX_CHECK_CLI_SURFACE = prev;
  }
});

