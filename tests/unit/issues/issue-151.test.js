'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jobs = require('../../../lib/workflows/review-job');

async function race(seed, resume = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pid-'));
  const jobPath = path.join(root, 'review-151@abcdef0123.json');
  const log = path.join(root, 'worker.log');
  const marker = path.join(root, 'starts');
  const fixture = path.join(root, 'worker.js');
  const record = { pr: 151, head_oid: 'abcdef0123456789', state: 'queued', phase: 'evidence', log_file: log, resume };
  fs.writeFileSync(fixture, `exports.main = async () => {
    require('node:fs').appendFileSync(${JSON.stringify(marker)}, process.pid + '\\n');
    await new Promise(resolve => setTimeout(resolve, 60000));
  }; exports.runEntry = main => main().catch(() => process.exit(1));`);
  if (resume) {
    seed = { ...seed, resumable: true, resume_from: 'stage2', head_oid: record.head_oid, stage_state_dir: path.join(root, 'stages') };
    fs.mkdirSync(seed.stage_state_dir);
    fs.writeFileSync(path.join(seed.stage_state_dir, 'stage1.state.json'), '{}');
  }
  if (seed) fs.writeFileSync(jobPath, JSON.stringify(seed));
  let results = [];
  try {
    const settled = await Promise.allSettled(Array.from({ length: 16 }, () => jobs.spawnDetached(log, root, [process.execPath, fixture], { jobPath, ...record })));
    results = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
    assert.equal(results.length, 16, JSON.stringify(settled));
    assert.equal(results.filter(result => result.started).length, 1, 'exactly one worker must own the atomically published pid');
    const winner = results.find(result => result.started);
    assert.ok(results.every(result => (result.pid === winner.pid || (!result.started && result.pid === 0))), 'losers must observe the live owner or yield during atomic reclamation');
    const handle = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    assert.equal(handle.pid, winner.pid);
    assert.equal(handle.state, 'queued');
    assert.equal(handle.schema_version, 'loopx_flow_review_job_v1');
    for (const field of ['pr', 'head_oid', 'state', 'phase', 'pid', 'started_at', 'updated_at', 'resumable', 'resume_from', 'log_file', 'stage_state_dir', 'artifact', 'last_error']) assert.ok(Object.hasOwn(handle, field), `required handle field: ${field}`);
    assert.equal(jobs.alivePid(jobPath), String(winner.pid));
    assert.equal(fs.existsSync(jobPath.replace(/\.json$/, '.claim')), false);
    assert.equal(fs.existsSync(path.join(root, 'owner.lock')), false, 'job handle itself is the pid authority');
    if (seed) assert.equal(handle.stage_state_dir, seed.stage_state_dir);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1, 'only one review body may execute');
  } finally {
    for (const result of results.filter(result => result.started)) {
      try { process.kill(result.pid, 'SIGKILL'); } catch (_) {}
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('issue #151: fresh simultaneous launches use one atomic job pid, no independent claim', () => race());
test('issue #151: simultaneous dead-pid recovery still starts exactly one worker', () => race({ pid: 2147483647, state: 'running', stage_state_dir: 'preserved-stage-dir' }));
test('issue #151: resume races preserve stage state and allow only one worker', () => race({ pid: 2147483647, state: 'failed', stage_state_dir: 'preserved-stage-dir' }, true));

test('issue #151: retired claim and parent-side pid setters are absent', () => {
  for (const retired of ['claimJob', 'releaseClaim', 'setJobPid']) assert.equal(jobs[retired], undefined);
  const source = fs.readFileSync(require.resolve('../../../lib/workflows/review'), 'utf8');
  assert.doesNotMatch(source, /jobs\.(?:claimJob|releaseClaim|setJobPid)/);
});

test('issue #151: live pid is never stolen even when a terminal handle is still owned', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-live-pid-'));
  const jobPath = path.join(root, 'job.json');
  const original = JSON.stringify({ pid: process.pid, state: 'published', phase: 'publish' });
  fs.writeFileSync(jobPath, original);
  try {
    const result = await jobs.spawnDetached(path.join(root, 'log'), root, [process.execPath, '/missing-worker.js'], { jobPath, pr: 151, head_oid: 'abcdef', phase: 'evidence' });
    assert.equal(result.started, false);
    assert.equal(result.pid, process.pid);
    assert.equal(fs.readFileSync(jobPath, 'utf8'), original);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('issue #151: spawn failure is reported instead of acknowledging a queued worker', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-spawn-failure-'));
  const jobPath = path.join(root, 'job.json');
  try {
    await assert.rejects(jobs.spawnDetached(path.join(root, 'log'), root, ['/missing-node', 'worker.js'], { jobPath }), /ENOENT/);
    assert.equal(fs.existsSync(jobPath), false);
    await assert.rejects(jobs.spawnDetached(path.join(root, 'log'), root, [process.execPath, path.join(root, 'missing.js')], { jobPath, pr: 151, head_oid: 'abcdef', phase: 'evidence', log_file: path.join(root, 'log') }), /Cannot find module/);
    assert.equal(JSON.parse(fs.readFileSync(jobPath, 'utf8')).state, 'failed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('issue #151: parent never overwrites a fast worker terminal state', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-fast-worker-'));
  const jobPath = path.join(root, 'job.json');
  const fixture = path.join(root, 'worker.js');
  fs.writeFileSync(fixture, `exports.main = () => {
    const fs = require('node:fs');
    const handle = JSON.parse(fs.readFileSync(${JSON.stringify(jobPath)}, 'utf8'));
    fs.writeFileSync(${JSON.stringify(jobPath)}, JSON.stringify({ ...handle, state: 'published', phase: 'publish' }));
  }; exports.runEntry = main => main();`);
  try {
    const result = await jobs.spawnDetached(path.join(root, 'log'), root, [process.execPath, fixture], { jobPath, pr: 151, head_oid: 'abcdef', phase: 'evidence', log_file: path.join(root, 'log') });
    assert.equal(result.started, true);
    await new Promise(resolve => setTimeout(resolve, 100));
    const handle = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    assert.equal(handle.state, 'published');
    assert.equal(handle.phase, 'publish');
    assert.equal(handle.pid, result.pid);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('issue #151: stale snapshots cannot overwrite a changed dead-pid record', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pid-snapshot-'));
  const jobPath = path.join(root, 'job.json');
  const previous = { pid: 2147483647, state: 'failed', phase: 'stage1' };
  const current = { ...previous, phase: 'stage2', resumable: true };
  fs.writeFileSync(jobPath, JSON.stringify(current));
  try {
    const result = require('../../../lib/review/state-kernel').claimOwnerLock(root, process.pid, { lockPath: jobPath, record: { ...previous, state: 'queued' }, previous });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'record_changed');
    assert.deepEqual(JSON.parse(fs.readFileSync(jobPath, 'utf8')), current);
    assert.deepEqual(fs.readdirSync(root), ['job.json']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('issue #151: a detached worker survives its launching process after acknowledgement', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-detach-'));
  const jobPath = path.join(root, 'job.json');
  const fixture = path.join(root, 'worker.js');
  fs.writeFileSync(fixture, 'exports.main = () => setTimeout(() => {}, 60000); exports.runEntry = main => main();');
  let pid;
  try {
    const driver = `require(${JSON.stringify(require.resolve('../../../lib/workflows/review-job'))}).spawnDetached(${JSON.stringify(path.join(root, 'log'))}, ${JSON.stringify(root)}, [process.execPath, ${JSON.stringify(fixture)}], ${JSON.stringify({ jobPath, pr: 151, head_oid: 'abcdef', phase: 'evidence' })}).then(result => console.log(JSON.stringify(result)));`;
    const result = require('node:child_process').spawnSync(process.execPath, ['-e', driver], { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    const acknowledged = JSON.parse(result.stdout);
    pid = acknowledged.pid;
    assert.equal(acknowledged.started, true);
    assert.equal(require('../../../lib/review/state-kernel').pidIsAlive(pid), true);
    assert.equal(JSON.parse(fs.readFileSync(jobPath, 'utf8')).pid, pid);
  } finally {
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch (_) {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('issue #151: rejected resume leaves the original terminal handle unchanged', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-resume-refusal-'));
  const jobPath = path.join(root, 'job.json');
  const original = JSON.stringify({ pid: 2147483647, state: 'published', phase: 'publish', head_oid: 'abcdef', resumable: false, artifact: 'completion-marker' });
  fs.writeFileSync(jobPath, original);
  try {
    await assert.rejects(jobs.spawnDetached(path.join(root, 'log'), root, [process.execPath, '/missing-worker.js'], { jobPath, resume: true, pr: 151, head_oid: 'abcdef', phase: 'stage2', log_file: path.join(root, 'log') }), /续跑前置未满足/);
    assert.equal(fs.readFileSync(jobPath, 'utf8'), original);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
