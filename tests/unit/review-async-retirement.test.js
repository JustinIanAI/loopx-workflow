'use strict';
/**
 * V1.2.2 Wave 3-C3（AC-11 / ADR-0035 D3.3）：退役 --async/--status/--resume 与异步作业轨。
 * 先红后绿：旧参数必须立刻 exit 2 并给出迁移引导；已删除模块不得回流（L0 守卫阻断）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const BIN = path.join(ROOT, 'bin/loopx-flow');
const ratchet = require('../../scripts/l0-ratchet');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(root, rel, body) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function runReview(args) {
  const dir = tempDir('review-retired-');
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    return spawnSync(process.execPath, [BIN, 'review', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: '/usr/bin:/bin', LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp') },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('旧参数 --async/--status/--resume 一律 exit 2 并引导 --prepare/--submit 或同步 review', () => {
  for (const flag of ['--async', '--status', '--resume']) {
    for (const args of [['12', flag], [flag]]) {
      const r = runReview(args);
      assert.strictEqual(r.status, 2, `${args.join(' ')}: expected exit 2, got ${r.status} (${r.stderr})`);
      const out = `${r.stdout}${r.stderr}`;
      assert.match(out, /已退役/);
      assert.match(out, /--prepare/);
      assert.match(out, /--submit/);
      assert.match(out, /同步/);
      assert.doesNotMatch(out, /能力探针/);
    }
  }
});

test('standalone review cli 同样拒绝旧参数并退出 2，且 --job/ADR-0028 已从帮助移除', () => {
  const cli = path.join(ROOT, 'lib/review/cli.js');
  for (const flag of ['--async', '--status', '--resume']) {
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(cli)}).parseArgs(['node','review','--pr','1','--repo','o/r','${flag}'])`], { encoding: 'utf8' });
    assert.strictEqual(r.status, 2, `${flag}: expected exit 2, got ${r.status}`);
    assert.match(r.stderr, /已退役/);
    assert.match(r.stderr, /--prepare/);
    assert.match(r.stderr, /--submit/);
    assert.match(r.stderr, /同步/);
  }
  const { parseArgs, REVIEW_CLI_HELP } = require('../../lib/review/cli');
  assert.doesNotMatch(REVIEW_CLI_HELP, /--job|ADR-0028|--async|--status|--resume/);
  const o = parseArgs(['node', 'review', '--pr', '1', '--repo', 'o/r']);
  assert.strictEqual(o.pr, '1');
  assert.strictEqual('jobFile' in o, false);
});

test('review --help 与 parseReviewArgs 收敛为同步 + --prepare/--submit/--verify-fixes', () => {
  const help = runReview(['--help']);
  assert.strictEqual(help.status, 0, help.stderr);
  assert.match(help.stdout, /--prepare/);
  assert.match(help.stdout, /--submit/);
  assert.match(help.stdout, /--verify-fixes/);
  assert.doesNotMatch(help.stdout, /--async|--status|--resume|ADR-0028|review-job|job-handle/);

  const { parseReviewArgs } = require('../../lib/workflows/review');
  const sync = parseReviewArgs(['12']);
  assert.strictEqual('async' in sync, false);
  assert.strictEqual('status' in sync, false);
  assert.strictEqual('resume' in sync, false);
  assert.strictEqual(parseReviewArgs(['12', '--prepare']).prepare, true);
  assert.strictEqual(parseReviewArgs(['12', '--submit', 'draft.json']).submit, 'draft.json');
  assert.strictEqual(parseReviewArgs(['12', '--verify-fixes']).verifyFixes, true);
});

test('已删除异步轨模块/API 不再存在', () => {
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'lib/workflows/review-job.js')), false);
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'lib/review/job-handle.js')), false);
  const paths = require('../../lib/paths');
  assert.strictEqual(paths.resolveReviewJobsDir, undefined);
  assert.strictEqual(paths.gcReviewJobs, undefined);
  const authentic = require('../../lib/workflows/authentic-review');
  assert.strictEqual(authentic.readJobHandle, undefined);
  assert.strictEqual(authentic.writeJobHandle, undefined);
  const gc = paths.gcWorkspaceArtifacts({ repoRoot: ROOT, days: 14, force: false, nowMs: Date.now() });
  assert.strictEqual('jobs' in gc, false);
});

test('L0 防回流守卫：重新引入 review-job.js 或 job-handle.js 立刻阻断', () => {
  for (const rel of ['lib/workflows/review-job.js', 'lib/review/job-handle.js']) {
    const root = tempDir('review-reflow-');
    try {
      write(root, rel, 'module.exports = {};\n');
      write(root, 'slimming-baseline.json', JSON.stringify({
        schema_version: 1,
        current_wave: 3,
        modules: { [rel]: { lines: 999, top_level: 999, functions: 999 } },
      }));
      const r = ratchet.runRatchet(root, {});
      assert.strictEqual(r.ok, false, `${rel} 回流必须 L0 失败`);
      assert.ok(r.violations.some((v) => v.includes(rel) && v.includes('ADR-0035') && v.includes('--prepare') && v.includes('--submit')),
        `violations 缺少退役引导: ${JSON.stringify(r.violations)}`);
      const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts/l0-ratchet.js'), '--root', root], { encoding: 'utf8' });
      assert.strictEqual(cli.status, 1);
      assert.match(cli.stdout, /退役路径回流/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
