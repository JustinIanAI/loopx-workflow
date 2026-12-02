'use strict';
/**
 * ADR-0028：异步审查作业句柄（.loopx/jobs/）与 gc / --status 的验收用例。
 *
 * 覆盖：
 *   AC4.1 resolveReviewJobsDir → <root>/.loopx/jobs
 *   AC4.2 gcReviewJobs 只清 terminal(published/failed)+过期，1h 活跃保护，symlink 保护，配对 log 同删
 *   AC4.3 gcWorkspaceArtifacts 含 jobs report
 *   AC3.1/3.2/3.3 --status 纯读聚合 + stalled 派生 + failed 非零
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHermeticRepo } = require('./helpers/hermetic-repo');

const OLD_MS = Date.now() - 15 * 86400 * 1000;
const RECENT_MS = Date.now() - 60 * 1000;

function writeHandle(dir, name, handle, mtimeMs) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, `${JSON.stringify(handle, null, 2)}\n`, 'utf8');
  if (mtimeMs) fs.utimesSync(p, new Date(mtimeMs), new Date(mtimeMs));
  return p;
}

describe('ADR-0028 review jobs: paths + gc', () => {
  const sandbox = createHermeticRepo({ prefix: 'review-jobs-paths-' });
  const root = sandbox.root;
  const paths = require(path.join(root, 'lib/paths.js'));

  test('AC4.1 resolveReviewJobsDir 指向 <root>/.loopx/jobs', () => {
    assert.strictEqual(paths.resolveReviewJobsDir(root), path.join(paths.safeRealpath(root), '.loopx', 'jobs'));
  });

  test('AC4.2 gc 只清 terminal+过期；活跃/非终态/symlink 保留；配对 log 同删', () => {
    const dir = paths.resolveReviewJobsDir(root);
    fs.mkdirSync(dir, { recursive: true });
    const base = { schema_version: 'loopx_flow_review_job_v1', pr: 9, head_oid: 'a'.repeat(40) };

    const oldPublished = writeHandle(dir, 'review-9@aaaaaaaaaa.json', { ...base, state: 'published' }, OLD_MS);
    const oldPublishedLog = oldPublished.replace(/\.json$/, '.log');
    fs.writeFileSync(oldPublishedLog, 'done\n');

    const oldRunning = writeHandle(dir, 'review-9@bbbbbbbbbb.json', { ...base, state: 'running' }, OLD_MS);
    const recentFailed = writeHandle(dir, 'review-9@cccccccccc.json', { ...base, state: 'failed' }, RECENT_MS);
    const oldFailed = writeHandle(dir, 'review-9@dddddddddd.json', { ...base, state: 'failed' }, OLD_MS);

    const linkPath = path.join(dir, 'review-9@eeeeeeeeee.json');
    try { fs.symlinkSync(oldFailed, linkPath); } catch (_) { /* 平台不支持则跳过 */ }

    const report = paths.gcReviewJobs({ repoRoot: root });
    assert.ok(report.removed >= 2, `应至少清掉两个过期终态句柄，实际 ${report.removed}`);
    assert.strictEqual(fs.existsSync(oldPublished), false);
    assert.strictEqual(fs.existsSync(oldPublishedLog), false, '配对 log 必须同删');
    assert.strictEqual(fs.existsSync(oldRunning), true, '非终态永不清');
    assert.strictEqual(fs.existsSync(recentFailed), true, '1h 活跃保护');
    assert.strictEqual(fs.existsSync(oldFailed), false);
    assert.ok(report.kept_active >= 2);
    if (fs.existsSync(linkPath) || fs.lstatSync(linkPath, { throwIfNoEntry: false })) {
      assert.strictEqual(fs.lstatSync(linkPath).isSymbolicLink(), true, 'symlink 不得被跟随删除');
    }
  });

  test('AC4.3 gcWorkspaceArtifacts 含 jobs report', () => {
    const res = paths.gcWorkspaceArtifacts({ repoRoot: root });
    assert.ok(res.jobs && typeof res.jobs.removed === 'number');
    assert.strictEqual(res.jobs.dir, paths.resolveReviewJobsDir(root));
  });
});

describe('ADR-0028 review jobs: CLI --status', () => {
  const sandbox = createHermeticRepo({ prefix: 'review-jobs-status-' });
  const root = sandbox.root;
  const BIN = path.join(root, 'bin/loopx-flow');
  const HEAD = 'f'.repeat(40);

  function seed(state, { stalled = false } = {}) {
    const jobsDir = path.join(root, '.loopx/jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    const stageDir = path.join(root, '.loopx/tmp', `review-pr321-test`);
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'stage1.state.json'), JSON.stringify({ status: 'ok', attempt: 1, updated_at: new Date().toISOString() }));
    fs.writeFileSync(path.join(stageDir, 'pipeline.log'), 'stage=stage1 event=ok\n');
    const updatedAt = new Date(Date.now() - (stalled ? 3600 * 1000 : 1000)).toISOString();
    const handle = {
      schema_version: 'loopx_flow_review_job_v1',
      pr: 321,
      head_oid: HEAD,
      state,
      phase: 'stage1',
      pid: 1234,
      started_at: new Date().toISOString(),
      updated_at: updatedAt,
      resumable: true,
      resume_from: 'stage2',
      log_file: path.join(jobsDir, `review-321@${HEAD.slice(0, 10)}.log`),
      stage_state_dir: stageDir,
      artifact: null,
      last_error: state === 'failed' ? 'boom' : null,
    };
    fs.writeFileSync(path.join(jobsDir, `review-321@${HEAD.slice(0, 10)}.json`), `${JSON.stringify(handle)}\n`);
    return { jobsDir, stageDir };
  }

  function runStatus() {
    return spawnSync('bash', [BIN, 'review', '321', '--status'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, LOOPX_TMP_DIR: path.join(root, '.loopx/tmp') },
    });
  }

  test('AC3.1 running 句柄聚合 stage state 与 pipeline.log，退出 0', () => {
    seed('running');
    const res = runStatus();
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /state: running/);
    assert.match(res.stdout, /stage: stage1\s+status: ok/);
    assert.match(res.stdout, /pipeline\.log tail:/);
    assert.match(res.stdout, /complete: false/);
  });

  test('AC3.2 stalled 由旧 updated_at 派生，不持久化', () => {
    seed('running', { stalled: true });
    const res = runStatus();
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /stalled \(resumable\)/);
    const handlePath = path.join(root, '.loopx/jobs', `review-321@${HEAD.slice(0, 10)}.json`);
    const handle = JSON.parse(fs.readFileSync(handlePath, 'utf8'));
    assert.notStrictEqual(handle.state, 'stalled', 'stalled 不得写回句柄');
  });

  test('AC3.3 failed 句柄 --status 非零退出', () => {
    seed('failed');
    const res = runStatus();
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /last_error: boom/);
  });

  test('句柄缺失 --status 非零退出', () => {
    for (const f of fs.readdirSync(path.join(root, '.loopx/jobs'))) {
      fs.rmSync(path.join(root, '.loopx/jobs', f), { force: true });
    }
    const res = runStatus();
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /未找到 PR #321 的作业句柄/);
  });
});

describe('ADR-0028 review jobs: --async / --resume', () => {
  const sandbox = createHermeticRepo({ prefix: 'review-jobs-async-' });
  const root = sandbox.root;
  const BIN = path.join(root, 'bin/loopx-flow');
  const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

  function fakeBinDir() {
    const dir = path.join(root, '.loopx/tmp/fakebin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
args="$*"
case "$args" in
  *"repo view"*) echo "acme/demo" ;;
  *"isDraft"*) echo "false" ;;
  *"headRefOid"*) echo "${HEAD}" ;;
  *"pulls/"*"files"*) echo "src/app.js" ;;
  *"issues/"*"comments"*) echo "[]" ;;
  *"pulls/"*"reviews"*) echo "[]" ;;
  *) echo "[]" ;;
esac
`, { mode: 0o755 });
    return dir;
  }

  function asyncRun(extraEnv = {}) {
    const started = Date.now();
    const res = spawnSync('bash', [BIN, 'review', '321', '--async'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBinDir()}${path.delimiter}${process.env.PATH}`,
        LOOPX_TMP_DIR: path.join(root, '.loopx/tmp'),
        ...extraEnv,
      },
    });
    return { res, elapsed: Date.now() - started };
  }

  function jobPath() {
    return path.join(root, '.loopx/jobs', `review-321@${HEAD.slice(0, 10).toLowerCase()}.json`);
  }

  test('AC2.2/2.3/2.4/2.6 --async 秒级返回 queued 句柄 + detached + stdio 落 log', () => {
    const { res, elapsed } = asyncRun();
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(elapsed < 30000, `应秒级返回，实际 ${elapsed}ms`);
    assert.match(res.stdout, /异步审查已排队/);
    const handle = JSON.parse(fs.readFileSync(jobPath(), 'utf8'));
    assert.strictEqual(handle.schema_version, 'loopx_flow_review_job_v1');
    assert.strictEqual(handle.pr, 321);
    assert.strictEqual(handle.head_oid, HEAD.toLowerCase());
    assert.ok(['queued', 'running', 'failed', 'published'].includes(handle.state));
    assert.ok(handle.log_file.endsWith('.log'), 'log_file 必须指向配对日志');
  });

  test('源码断言：detach + stdio 重定向 + unref', () => {
    const src = fs.readFileSync(BIN, 'utf8');
    const spawnBlock = src.slice(src.indexOf('review_async_spawn'), src.indexOf('cmd_review() {'));
    assert.match(spawnBlock, /detached: true/);
    assert.match(spawnBlock, /stdio: \['ignore', fd, fd\]/);
    assert.match(spawnBlock, /\.unref\(\)/);
    assert.doesNotMatch(spawnBlock, /pipe/);
  });

  test('AC3.5 --resume 在 HEAD DRIFT 时 fail-closed', () => {
    const handle = JSON.parse(fs.readFileSync(jobPath(), 'utf8'));
    handle.head_oid = 'deadbeef'.repeat(5);
    handle.state = 'running';
    handle.resumable = true;
    handle.stage_state_dir = path.join(root, '.loopx/tmp/review-pr321-test');
    fs.writeFileSync(jobPath(), `${JSON.stringify(handle)}\n`);
    fs.mkdirSync(handle.stage_state_dir, { recursive: true });
    fs.writeFileSync(path.join(handle.stage_state_dir, 'stage1.state.json'), JSON.stringify({ status: 'ok' }));

    const res = spawnSync('bash', [BIN, 'review', '321', '--resume'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBinDir()}${path.delimiter}${process.env.PATH}`, LOOPX_TMP_DIR: path.join(root, '.loopx/tmp') },
    });
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /续跑前置未满足/);
  });

  test('AC3.4 --resume 在 resumable=false 时 fail-closed', () => {
    const handle = JSON.parse(fs.readFileSync(jobPath(), 'utf8'));
    handle.head_oid = HEAD.toLowerCase();
    handle.resumable = false;
    fs.writeFileSync(jobPath(), `${JSON.stringify(handle)}\n`);
    const res = spawnSync('bash', [BIN, 'review', '321', '--resume'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBinDir()}${path.delimiter}${process.env.PATH}`, LOOPX_TMP_DIR: path.join(root, '.loopx/tmp') },
    });
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /续跑前置未满足/);
  });
});
