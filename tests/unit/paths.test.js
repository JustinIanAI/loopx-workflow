'use strict';
/**
 * ADR-0028 决策 1/7：异步审查作业目录与 GC。
 *
 *   AC4.1 resolveReviewJobsDir → <root>/.loopx/jobs
 *   AC4.2 gcReviewJobs 只清 terminal(published/failed)+过期；1h 活跃保护；symlink 保护；配对 log 同删
 *   AC4.3 gcWorkspaceArtifacts 含 jobs report
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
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
    let linkCreated = false;
    try {
      fs.symlinkSync(oldFailed, linkPath);
      linkCreated = true;
    } catch (_) { /* 平台不支持则跳过 */ }

    const report = paths.gcReviewJobs({ repoRoot: root });
    assert.ok(report.removed >= 2, `应至少清掉两个过期终态句柄，实际 ${report.removed}`);
    assert.strictEqual(fs.existsSync(oldPublished), false);
    assert.strictEqual(fs.existsSync(oldPublishedLog), false, '配对 log 必须同删');
    assert.strictEqual(fs.existsSync(oldRunning), true, '非终态永不清');
    assert.strictEqual(fs.existsSync(recentFailed), true, '1h 活跃保护');
    assert.strictEqual(fs.existsSync(oldFailed), false);
    assert.ok(report.kept_active >= 2);
    if (linkCreated) {
      assert.strictEqual(fs.lstatSync(linkPath).isSymbolicLink(), true, 'symlink 不得被跟随删除');
    }
  });

  test('AC4.3 gcWorkspaceArtifacts 含 jobs report', () => {
    const res = paths.gcWorkspaceArtifacts({ repoRoot: root });
    assert.ok(res.jobs && typeof res.jobs.removed === 'number');
    assert.strictEqual(res.jobs.dir, paths.resolveReviewJobsDir(root));
  });
});
