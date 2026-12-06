'use strict';
/**
 * ADR-0030 M3 `lib/pr-program.js` 单元测试（覆盖 T20）：
 *   1. `loopx_pr_program_snapshot_v0` 结构与 scope 归一化指纹校验
 *   2. 基线落盘隔离于 `.loopx/cache/pr-program/<feature>/`（不落 `.local/`），observational 字段变化不漂移 `result_hash`
 *   3. T20 完整性硬门禁：`complete=false` 或 `scope` 指纹漂移时禁止覆盖基线/推进 `result_hash`/放行 `close`
 *   4. `probeDiffSnapshotHelper` 校验（绝不探测不存在的 `loopx pr-program` 子命令）
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const prp = require('../../lib/pr-program.js');

const sandboxes = [];
after(() => {
  for (const dir of sandboxes) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-pr-program-'));
  sandboxes.push(dir);
  return dir;
}

function makeSnapshot(overrides = {}) {
  return {
    schema_version: 'loopx_pr_program_snapshot_v0',
    program_id: 'billing-program',
    generated_at: '2026-12-04T10:00:00Z',
    result_completeness: {
      complete: true,
      scope: {
        repositories: ['acme/billing', 'acme/shared'],
        states: ['open', 'merged'],
        authors: [],
        time_window: { since: null, until: null },
      },
    },
    requirements: [
      { id: 'REQ-1', title: 'Slice A', priority: 'P0', coverage: 'complete' },
      { id: 'REQ-2', title: 'Slice B', priority: 'P1', coverage: 'partial' },
    ],
    change_requests: [
      {
        ref: 'acme/billing#10',
        repository: 'acme/billing',
        number: 10,
        title: 'feat: slice-a',
        state: 'merged',
        draft: false,
        target_branch: 'main',
        head_sha: '1111111111111111111111111111111111111111',
        updated_at: '2026-12-04T09:00:00Z',
        checks: 'passed',
        review: 'approved',
        work_item: 'passed',
        theme: 'billing',
        priority: 'P0',
        requirement_ids: ['REQ-1'],
        depends_on: [],
        supersedes: [],
        description_digest: 'sha256:aaa',
        review_digest: 'sha256:bbb',
      },
      {
        ref: 'acme/billing#11',
        repository: 'acme/billing',
        number: 11,
        title: 'feat: slice-b',
        state: 'open',
        draft: false,
        target_branch: 'main',
        head_sha: '2222222222222222222222222222222222222222',
        updated_at: '2026-12-04T09:30:00Z',
        checks: 'passed',
        review: 'pending',
        work_item: 'action_required',
        theme: 'billing',
        priority: 'P1',
        requirement_ids: ['REQ-2'],
        depends_on: ['acme/billing#10'],
        supersedes: [],
        description_digest: 'sha256:ccc',
        review_digest: 'sha256:ddd',
      },
    ],
    ...overrides,
  };
}

test('scopeFingerprint 归一化无序集合，observational 时间戳变化不改变 materialResultHash', () => {
  const s1 = makeSnapshot();
  const s2 = makeSnapshot({
    generated_at: '2026-12-04T11:30:00Z',
    result_completeness: {
      complete: true,
      scope: {
        repositories: ['acme/shared', 'acme/billing'],
        states: ['merged', 'open'],
        authors: [],
        time_window: { until: null, since: null },
      },
    },
  });
  s2.change_requests[0].updated_at = '2026-12-04T11:29:00Z';

  assert.equal(prp.scopeFingerprint(s1.result_completeness.scope), prp.scopeFingerprint(s2.result_completeness.scope));
  assert.equal(prp.materialResultHash(s1), prp.materialResultHash(s2));
});

test('T20：complete=false 与 scope 指纹漂移均 Fail-Closed，严禁覆盖基线或放行 close', () => {
  const repo = makeRepo();
  const snap1 = makeSnapshot();

  // 1. 首次完整快照写入 .loopx/cache/pr-program/billing/baseline.json
  const r1 = prp.reconcileBaseline({ repoRoot: repo, feature: 'billing', snapshot: snap1 });
  assert.equal(r1.ok, true);
  assert.equal(r1.baseline_updated, true);
  assert.ok(r1.baseline_path.includes(path.join('.loopx', 'cache', 'pr-program', 'billing', 'baseline.json')));
  assert.equal(fs.existsSync(path.join(repo, '.local')), false, '严禁创建 .local/ 目录');
  const savedBefore = fs.readFileSync(r1.baseline_path, 'utf8');

  // 2. complete=false 的不完整快照 → Fail-Closed 且不得修改 baseline.json
  const incomplete = makeSnapshot({
    result_completeness: { ...snap1.result_completeness, complete: false },
    change_requests: [snap1.change_requests[0]],
  });
  const rInc = prp.reconcileBaseline({ repoRoot: repo, feature: 'billing', snapshot: incomplete });
  assert.equal(rInc.ok, false);
  assert.equal(rInc.code, 'INCOMPLETE_SNAPSHOT');
  assert.equal(rInc.baseline_updated, false);
  assert.equal(fs.readFileSync(r1.baseline_path, 'utf8'), savedBefore, '不完整快照不得覆盖基线');

  // 3. scope 指纹漂移（漏掉 acme/shared）→ Fail-Closed 且不得修改 baseline.json
  const driftedScope = makeSnapshot({
    result_completeness: {
      complete: true,
      scope: {
        repositories: ['acme/billing'],
        states: ['open', 'merged'],
        authors: [],
        time_window: { since: null, until: null },
      },
    },
  });
  const rDrift = prp.reconcileBaseline({ repoRoot: repo, feature: 'billing', snapshot: driftedScope });
  assert.equal(rDrift.ok, false);
  assert.equal(rDrift.code, 'SCOPE_FINGERPRINT_MISMATCH');
  assert.equal(rDrift.baseline_updated, false);
  assert.equal(fs.readFileSync(r1.baseline_path, 'utf8'), savedBefore, 'scope 漂移快照不得覆盖基线');

  // 4. checkCloseEligibility：不完整 / partial / open PR 均拒，全部 merged + complete 才放行
  assert.equal(prp.checkCloseEligibility(incomplete).ok, false);
  assert.equal(prp.checkCloseEligibility(snap1).ok, false);

  const allDone = makeSnapshot({
    requirements: [
      { id: 'REQ-1', title: 'Slice A', priority: 'P0', coverage: 'complete' },
      { id: 'REQ-2', title: 'Slice B', priority: 'P1', coverage: 'complete' },
    ],
  });
  allDone.change_requests[1].state = 'merged';
  const closeOk = prp.checkCloseEligibility(allDone);
  assert.equal(closeOk.ok, true);
});

test('CLI 子命令 validate / reconcile / check-close 与 probeDiffSnapshotHelper 正常工作', () => {
  const repo = makeRepo();
  const snapFile = path.join(repo, 'snap.json');
  fs.writeFileSync(snapFile, JSON.stringify(makeSnapshot()));

  const mod = path.resolve(__dirname, '../../lib/pr-program.js');
  const val = spawnSync(process.execPath, [mod, 'validate', '--snapshot', snapFile], { encoding: 'utf8' });
  assert.equal(val.status, 0, val.stderr);
  assert.equal(JSON.parse(val.stdout).ok, true);

  const rec = spawnSync(process.execPath, [mod, 'reconcile', '--feature', 'billing', '--repo', repo, '--snapshot', snapFile], { encoding: 'utf8' });
  assert.equal(rec.status, 0, rec.stderr);
  assert.equal(JSON.parse(rec.stdout).ok, true);

  const probeMiss = prp.probeDiffSnapshotHelper([path.join(repo, 'nonexistent/diff_snapshot.py')]);
  assert.equal(probeMiss.ok, false);
  const fakeHelper = path.join(repo, 'diff_snapshot.py');
  fs.writeFileSync(fakeHelper, '# helper\n');
  const probeHit = prp.probeDiffSnapshotHelper([fakeHelper]);
  assert.equal(probeHit.ok, true);
  assert.equal(probeHit.helper_path, fakeHelper);
});
