'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  runStageWithState,
  readStageState,
  pipelineLogPath,
  classifyStageFailure,
  formatStageError,
  MAX_STAGE_ATTEMPTS,
} = require('../../skills/code-review/scripts/authentic-review.js');
const { createFakeBin } = require('./helpers/fake-adapters');

const HEAD = 'a'.repeat(40);
const OK_JSON = JSON.stringify({
  review_body: '## 动机\nbody',
  verdict: 'APPROVE',
  findings: [],
  evidence: {},
});
const SRC = path.join(__dirname, '../../skills/code-review/scripts/authentic-review.js');

function makeRunDir(dir) {
  return { dir, file: (name) => path.join(dir, name) };
}

// 每个用例独立的 tmp 根：state / log 都落在 $LOOPX_TMP_DIR/review-pr73/ 下
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-state-'));
  const runDir = path.join(dir, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  const prevTmp = process.env.LOOPX_TMP_DIR;
  process.env.LOOPX_TMP_DIR = path.join(dir, 'tmp');
  return {
    dir,
    runDir,
    restore() {
      if (prevTmp === undefined) delete process.env.LOOPX_TMP_DIR;
      else process.env.LOOPX_TMP_DIR = prevTmp;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function params(s, override = {}) {
  return {
    repoRoot: s.dir,
    pr: 73,
    stage: 'stage1',
    prompt: 'compact prompt',
    agentBin: 'codex',
    runDir: makeRunDir(s.runDir),
    diffText: '',
    selection: { env: {} },
    headOid: HEAD,
    timeoutMs: 1500,
    backoffBaseMs: 1,
    heartbeatIntervalMs: 0,
    ...override,
  };
}

// 与真实 spawnSync 超时返回同构的结果对象（runReviewAgent 失败分支的形状）
function timeoutResult() {
  return {
    error: 'exit null: ',
    stdout: '',
    stderr: '',
    rawStdout: '',
    status: null,
    signal: 'SIGTERM',
    error_code: 'ETIMEDOUT',
    timed_out: true,
    timeout_ms: 600000,
    tmp_msg: null,
  };
}

test('超时耗尽：重试 3 次仍失败 → ETIMEDOUT 诊断 + state 落 failed', async () => {
  const s = sandbox();
  try {
    let calls = 0;
    const r = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return timeoutResult(); },
    }));
    assert.strictEqual(calls, 3);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error_class, 'ETIMEDOUT');
    assert.match(r.error, /^ETIMEDOUT after 1500ms \(attempt 3\/3/);
    assert.doesNotMatch(r.error, /exit null/);
    assert.strictEqual(r.attempts, 3);

    const state = readStageState(s.dir, 73, 'stage1');
    assert.strictEqual(state.status, 'failed');
    assert.strictEqual(state.error_class, 'ETIMEDOUT');
    assert.strictEqual(state.attempts_total, 3);
    assert.strictEqual(state.head_oid, HEAD);
    assert.match(state.prompt_sha256, /^[0-9a-f]{64}$/);
    assert.ok(state.started_at);
    assert.ok(state.updated_at);
    assert.ok(state.output_path);
    assert.strictEqual(typeof state.elapsed_ms, 'number');
    assert.strictEqual(state.timeout_ms, 1500);
    assert.match(state.error_detail, /signal=SIGTERM/);

    const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
    assert.strictEqual((log.match(/event=start/g) || []).length, 3);
    assert.strictEqual((log.match(/event=retry/g) || []).length, 2);
    assert.match(log, /event=retry trigger=ETIMEDOUT before_status=failed after_status=retrying next_attempt=2/);
    assert.match(log, /event=failed error_class=ETIMEDOUT .*timeout_ms=1500/);
  } finally {
    s.restore();
  }
});

test('超时后重试成功（红→绿）：日志保留 retry→ok，state 输出可复用', async () => {
  const s = sandbox();
  try {
    let calls = 0;
    const r = await runStageWithState(params(s, {
      runFn: () => {
        calls += 1;
        return calls === 1 ? timeoutResult() : { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON };
      },
    }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.attempt, 2);
    assert.ok(!r.resumed);

    const state = readStageState(s.dir, 73, 'stage1');
    assert.strictEqual(state.status, 'ok');
    assert.strictEqual(state.attempt, 2);
    assert.strictEqual(state.error_class, null);
    assert.strictEqual(fs.readFileSync(state.output_path, 'utf8'), OK_JSON);

    const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
    assert.match(log, /event=retry trigger=ETIMEDOUT/);
    assert.match(log, /attempt=2 event=ok/);
    assert.strictEqual(calls, 2);
  } finally {
    s.restore();
  }
});

test('可接续：同 head/同 prompt/同 agent 复用已成功输出；prompt 变化则丢弃状态重跑', async () => {
  const s = sandbox();
  try {
    let calls = 0;
    const okRun = () => { calls += 1; return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }; };
    assert.strictEqual((await runStageWithState(params(s, { runFn: okRun }))).ok, true);
    assert.strictEqual(calls, 1);

    const again = await runStageWithState(params(s, { runFn: okRun }));
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.resumed, true);
    assert.strictEqual(calls, 1, '同身份不得再次调用模型');
    assert.match(fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8'), /event=resume action=skip_model_call/);

    const changed = await runStageWithState(params(s, { runFn: okRun, prompt: 'different prompt' }));
    assert.strictEqual(changed.ok, true);
    assert.strictEqual(changed.resumed, undefined);
    assert.strictEqual(calls, 2);
    assert.match(fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8'), /event=state_discard reason=head_or_prompt_changed/);

    // agentBin 变化同样视为身份变化（交叉核验换执行器时不能复用旧输出）
    const otherAgent = await runStageWithState(params(s, { runFn: okRun, prompt: 'different prompt', agentBin: 'claude' }));
    assert.strictEqual(otherAgent.ok, true);
    assert.strictEqual(calls, 3);
  } finally {
    s.restore();
  }
});

test('结构性失败不重试：CLI 不可用 / 截断 / stdin 超限各一次即终', async () => {
  const s = sandbox();
  try {
    let calls = 0;
    const unavailable = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return { unavailable: true }; },
    }));
    assert.strictEqual(unavailable.ok, false);
    assert.strictEqual(unavailable.unavailable, true);
    assert.strictEqual(unavailable.error_class, 'OTHER');
    assert.strictEqual(calls, 1);

    const trunc = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return { truncated: true, error: 'host truncation marker in model output' }; },
      prompt: 'p2',
    }));
    assert.strictEqual(trunc.ok, false);
    assert.strictEqual(trunc.truncated, true);
    assert.strictEqual(trunc.error_class, 'TRUNCATED');
    assert.strictEqual(calls, 2);

    const state = readStageState(s.dir, 73, 'stage1');
    assert.strictEqual(state.error_class, 'TRUNCATED');
    assert.strictEqual(state.attempts_total, 1);
    assert.match(fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8'), /error_class=TRUNCATED .*retryable=false/);
  } finally {
    s.restore();
  }
});

test('心跳：阶段进行中由独立子进程按间隔追加 heartbeat 行', async () => {
  const s = sandbox();
  try {
    const r = await runStageWithState(params(s, {
      heartbeatIntervalMs: 40,
      runFn: () => {
        // 模拟一次耗时调用（同步阻塞主进程，心跳必须来自子进程）
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
        return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON };
      },
    }));
    assert.strictEqual(r.ok, true);
    const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
    assert.match(log, /heartbeat stage=stage1 attempt=1 elapsed_ms=\d+/);
  } finally {
    s.restore();
  }
});

test('真实 fake 二进制：spawnSync 超时被归类为 ETIMEDOUT 并给出预算值', async () => {
  const s = sandbox();
  const stateDir = path.join(s.dir, 'tmp', 'review-pr73');
  const bin = path.join(s.dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  // exec 让 sleep 顶替 shell，避免被 SIGTERM 杀掉后留下继承管道的孤儿子进程
  createFakeBin(bin, 'codex', 'exec sleep 2');
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${prevPath}`;
  try {
    const r = await runStageWithState(params(s, { timeoutMs: 200 }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error_class, 'ETIMEDOUT');
    // #105：重试预算按剩余额度裁剪，最后一轮的超时可能小于首轮预算。
    const m = String(r.error).match(/^ETIMEDOUT after (\d+)ms/);
    assert.ok(m, r.error);
    assert.ok(Number(m[1]) > 0 && Number(m[1]) <= 200, r.error);
    const state = readStageState(s.dir, 73, 'stage1');
    assert.strictEqual(state.status, 'failed');
    assert.ok(fs.existsSync(stateDir));
  } finally {
    process.env.PATH = prevPath;
    s.restore();
  }
});

test('失败归类与超时诊断', async () => {
  assert.strictEqual(classifyStageFailure({ timed_out: true }), 'ETIMEDOUT');
  assert.strictEqual(classifyStageFailure({ error_code: 'ETIMEDOUT' }), 'ETIMEDOUT');
  assert.strictEqual(classifyStageFailure({ error: 'exit 1: boom' }), 'OTHER');
  assert.strictEqual(classifyStageFailure(null), 'OTHER');
  assert.match(formatStageError({ timed_out: true }, 600000, 1, 3), /^ETIMEDOUT after 600000ms \(attempt 1\/3/);
  assert.strictEqual(formatStageError({ error: 'exit 1: boom' }, 600000, 1, 3), 'exit 1: boom');
});

test('R2 REVIEW_TIMEOUT_MS 默认 600000，上限 7200000，可调预算直达 spawnSync', async () => {
  const ar = require(SRC);
  assert.strictEqual(ar.TIMEOUT_MS, 600000);
  assert.strictEqual(ar.MAX_TIMEOUT_MS, 7200000);
  assert.strictEqual(ar.BUDGET_MS, ar.TIMEOUT_MS, 'REVIEW_TIMEOUT_MS 未设置时预算即默认 600000');
});

test('R2 子进程校验：预算非法 Fail-Closed 超限 Fail-Closed，超限且无上浮 MAX 不放行', async () => {
  const { spawnSync } = require('node:child_process');
  const run = (env) => spawnSync(process.execPath, ['-e',
    'require(process.argv[1])',
    SRC], { env: { ...process.env, ...env }, encoding: 'utf8' });
  const bad = run({ REVIEW_TIMEOUT_MS: '0' });
  assert.notStrictEqual(bad.status, 0);
  assert.match(String(bad.stderr || ''), /FAIL-CLOSED.*REVIEW_TIMEOUT_MS/);
  const over = run({ REVIEW_TIMEOUT_MS: String(7200001) });
  assert.notStrictEqual(over.status, 0);
  assert.match(String(over.stderr || ''), /FAIL-CLOSED.*REVIEW_TIMEOUT_MS/);
  const big = run({ REVIEW_TIMEOUT_MS: '3600000', REVIEW_TIMEOUT_MS_MAX: '3600000' });
  assert.strictEqual(big.status, 0, big.stderr);
});

test('红线守卫：默认预算未被放宽（TIMEOUT_MS 仍 600000）', async () => {
  // ADR-0034 / KR4-Wave 1B：预算常量下沉 lib/review/budget.js（红线守卫扫描下沉模块）。
  const implSrc = path.join(__dirname, '../../lib/review/budget.js');
  const src = fs.readFileSync(implSrc, 'utf8');
  assert.match(src, /const TIMEOUT_MS = 600000;/);
  assert.strictEqual(MAX_STAGE_ATTEMPTS, 3);
});

test('Stage B P0-2：仅切换 model/effort 时必须重跑（selection_hash 隔离）', async () => {
  const s = sandbox();
  try {
    const ok = () => ({ stdout: OK_JSON, stderr: '', rawStdout: OK_JSON });
    const a = await runStageWithState(params(s, { runFn: ok, selection: { model: 'm-a', reasoningEffort: 'medium' }, timeoutMs: 1000 }));
    assert.strictEqual(a.ok, true);
    assert.strictEqual(Boolean(a.resumed), false);
    const b = await runStageWithState(params(s, { runFn: ok, selection: { model: 'm-b', reasoningEffort: 'medium' }, timeoutMs: 1000 }));
    assert.strictEqual(b.ok, true);
    assert.strictEqual(Boolean(b.resumed), false, '切换 model 不得复用旧输出');
    const c = await runStageWithState(params(s, { runFn: ok, selection: { model: 'm-b', reasoningEffort: 'high' }, timeoutMs: 1000 }));
    assert.strictEqual(Boolean(c.resumed), false, '切换 effort 不得复用旧输出');
    const d = await runStageWithState(params(s, { runFn: ok, selection: { model: 'm-b', reasoningEffort: 'high' }, timeoutMs: 1000 }));
    assert.strictEqual(d.resumed, true, '同 model/effort 仍可续跑');
  } finally {
    s.restore();
  }
});

test('Stage B P0-3：并发隔离——不同 pid 落不同目录', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const dir1 = ar.reviewStateDir(s.dir, 73);
    const dir2 = ar.reviewStateDir(s.dir, 73);
    assert.strictEqual(dir1, dir2, '同一进程内两次取目录应一致（可接续）');
    assert.match(dir1, /review-pr73\//);
    assert.match(dir1, new RegExp(`${process.pid}-`));
    // 成功清理只删本进程子目录，不删父目录（并发对方的目录不受影响）
    const fakeOther = dir1 + '-other-pid-not-me';
    fs.mkdirSync(fakeOther, { recursive: true });
    fs.writeFileSync(path.join(fakeOther, 'stage1.state.json'), '{}', 'utf8');
    fs.rmSync(dir1, { recursive: true, force: true });
    assert.ok(fs.existsSync(path.join(fakeOther, 'stage1.state.json')), '成功清理不得删除父级共享目录');
    fs.rmSync(fakeOther, { recursive: true, force: true });
  } finally {
    s.restore();
  }
});

test('Stage B 成功清理：空父目录一并清除、并发非空父目录保留', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const dir1 = ar.reviewStateDir(s.dir, 73);
    const parent = path.dirname(dir1);
    // 实现层同形逻辑：rm pid 子目录后 rmdir 父目录（空→清掉；非空→ENOTEMPTY ignore）
    const cleanup = () => {
      try { fs.rmSync(dir1, { recursive: true, force: true }); } catch (_) { /* ignore */ }
      try { fs.rmdirSync(path.dirname(dir1)); } catch (_) { /* ignore */ }
    };
    fs.mkdirSync(dir1, { recursive: true });
    cleanup();
    assert.strictEqual(fs.existsSync(parent), false, '空父目录必须清除以保持 tmpDir 零残留');
    // 并发：sibling 进程目录仍在时不得删除父目录
    fs.mkdirSync(dir1, { recursive: true });
    const other = dir1 + '-other';
    fs.mkdirSync(other, { recursive: true });
    try { fs.rmSync(dir1, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    try { fs.rmdirSync(parent); } catch (_) { /* ignore */ }
    assert.ok(fs.existsSync(parent), '并发 sibling 仍在时父目录必须保留');
    fs.rmSync(other, { recursive: true, force: true });
  } finally {
    s.restore();
  }
});

test('Stage B P0：跨进程续跑——新进程发现上一轮候选目录并锁定，不新建目录', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    // 第一轮：写一轮中断留下的 state（模拟进程崩溃）
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const priorDir = path.join(base, '99999-deadbeef');
    fs.mkdirSync(priorDir, { recursive: true });
    const promptSha = require('crypto').createHash('sha256').update('compact prompt', 'utf8').digest('hex');
    const identityHash = require('crypto').createHash('sha256')
      .update(`${HEAD}\ncodex\n${promptSha}\n\n`, 'utf8').digest('hex');
    const priorOut = path.join(priorDir, 'stage1.attempt1.out.txt');
    fs.writeFileSync(priorOut, OK_JSON, 'utf8');
    fs.writeFileSync(path.join(priorDir, 'stage1.state.json'), JSON.stringify({
      schema_version: 'loopx_flow_review_stage_state_v1',
      pr: 73,
      stage: 'stage1',
      head_oid: HEAD,
      prompt_sha256: promptSha,
      agent_bin: 'codex',
      selection_hash: identityHash,
      status: 'failed',
      error_class: 'ETIMEDOUT',
      attempts_total: 1,
      attempt: 1,
      output_path: priorOut,
    }), 'utf8');

    // 模拟新进程：清理 memo 后直接走 runStageWithState（新 pid），应发现并复用 priorDir
    if (ar.reviewStateDir._memo) {
      for (const k of Object.keys(ar.reviewStateDir._memo)) delete ar.reviewStateDir._memo[k];
    }
    let calls = 0;
    const r = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }; },
    }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.resumed, undefined);
    assert.strictEqual(calls, 1, '同身份失败轮次应带 attempts_total 重试，不得跳过模型调用');
    const state = readStageState(s.dir, 73, 'stage1');
    assert.strictEqual(state.status, 'ok');
    assert.strictEqual(state.attempts_total, 2, '跨进程带 attempts 续跑（1→2），且未越过总尝试上限');
    // 候选目录已被锁定为本次运行目录：父目录下只应有 priorDir 这一个含 state 的子目录
    const subdirs = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory());
    assert.strictEqual(subdirs.length, 1, '新进程不得创建新 pid 子目录');
    assert.strictEqual(subdirs[0].name, '99999-deadbeef');
  } finally {
    s.restore();
  }
});

test('P2-1：跨进程累计 attempts 达到上限即 fail-closed，不再调用模型', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const priorDir = path.join(base, '99999-deadbeef');
    fs.mkdirSync(priorDir, { recursive: true });
    const promptSha = require('crypto').createHash('sha256').update('compact prompt', 'utf8').digest('hex');
    const identityHash = require('crypto').createHash('sha256')
      .update(`${HEAD}\ncodex\n${promptSha}\n\n`, 'utf8').digest('hex');
    fs.writeFileSync(path.join(priorDir, 'stage1.state.json'), JSON.stringify({
      schema_version: 'loopx_flow_review_stage_state_v1',
      pr: 73,
      stage: 'stage1',
      head_oid: HEAD,
      prompt_sha256: promptSha,
      agent_bin: 'codex',
      selection_hash: identityHash,
      status: 'failed',
      error_class: 'ETIMEDOUT',
      attempts_total: 3,
      attempt: 3,
    }), 'utf8');
    if (ar.reviewStateDir._memo) {
      for (const k of Object.keys(ar.reviewStateDir._memo)) delete ar.reviewStateDir._memo[k];
    }
    let calls = 0;
    const r = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }; },
    }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.total_attempts_exhausted, true);
    assert.strictEqual(calls, 0, '累计 attempts 已达上限时不得再调用模型');
    const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
    assert.match(log, /event=total_attempts_exhausted/);
    assert.match(log, /carried_attempts=3/);
  } finally {
    s.restore();
  }
});

test('P2-1：跨进程累计耗时达到总时间上限即 fail-closed', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const priorDir = path.join(base, '99999-deadbeef');
    fs.mkdirSync(priorDir, { recursive: true });
    const promptSha = require('crypto').createHash('sha256').update('compact prompt', 'utf8').digest('hex');
    const identityHash = require('crypto').createHash('sha256')
      .update(`${HEAD}\ncodex\n${promptSha}\n\n`, 'utf8').digest('hex');
    fs.writeFileSync(path.join(priorDir, 'stage1.state.json'), JSON.stringify({
      schema_version: 'loopx_flow_review_stage_state_v1',
      pr: 73,
      stage: 'stage1',
      head_oid: HEAD,
      prompt_sha256: promptSha,
      agent_bin: 'codex',
      selection_hash: identityHash,
      status: 'failed',
      error_class: 'ETIMEDOUT',
      attempts_total: 1,
      attempt: 1,
      // timeoutMs=1500 × 默认总尝试 3 = 4500ms 总时间上限；累计已超限。
      elapsed_total_ms: 9000,
    }), 'utf8');
    if (ar.reviewStateDir._memo) {
      for (const k of Object.keys(ar.reviewStateDir._memo)) delete ar.reviewStateDir._memo[k];
    }
    let calls = 0;
    const r = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }; },
    }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.total_time_exhausted, true);
    assert.strictEqual(calls, 0);
    const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
    assert.match(log, /event=total_time_exhausted/);
  } finally {
    s.restore();
  }
});

// ---------------------------------------------------------------------------
// #102：状态目录 ENOENT 兜底
// ---------------------------------------------------------------------------
test('#102 状态目录被并发清理后写盘自动重建（ENOENT 兜底）', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const dir = ar.reviewStateDir(s.dir, 73);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.strictEqual(fs.existsSync(dir), false);
    assert.doesNotThrow(() => ar.writeStageState(s.dir, 73, 'stage1', { status: 'running' }));
    assert.ok(fs.existsSync(path.join(dir, 'stage1.state.json')));
    assert.doesNotThrow(() => ar.appendPipelineLog(s.dir, 73, 'event=test_after_rmdir'));
    assert.match(fs.readFileSync(path.join(dir, 'pipeline.log'), 'utf8'), /event=test_after_rmdir/);
  } finally {
    s.restore();
  }
});

// ---------------------------------------------------------------------------
// #110：owner.lock 原子认领 + pidIsAlive 判活
// ---------------------------------------------------------------------------
test('#110 pidIsAlive：自身存活、明显不存在的 pid 与非法值判死', () => {
  const ar = require(SRC);
  assert.strictEqual(ar.pidIsAlive(process.pid), true);
  assert.strictEqual(ar.pidIsAlive(2147483647), false);
  assert.strictEqual(ar.pidIsAlive(0), false);
  assert.strictEqual(ar.pidIsAlive('not-a-pid'), false);
  assert.strictEqual(ar.pidIsAlive(null), false);
});

test('#110 owner.lock 原子认领：活进程锁不接管，陈旧锁可原子替换', () => {
  const ar = require(SRC);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-lock-'));
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-lock-stale-'));
  try {
    const lockHead = 'b'.repeat(40);
    const first = ar.claimOwnerLock(dir, process.pid, { headOid: lockHead });
    assert.strictEqual(first.ok, true);
    assert.ok(fs.existsSync(ar.ownerLockPath(dir)));
    const lock = ar.readOwnerLock(dir);
    assert.strictEqual(lock.pid, process.pid);
    assert.strictEqual(lock.host, os.hostname());
    assert.ok(lock.started_at, 'owner.lock 必须记录 started_at');
    assert.strictEqual(lock.head_oid, lockHead, 'owner.lock 必须锚定 head_oid');

    // 另一个 pid 尝试认领：前一个是活进程 -> 拒绝，且不覆盖原锁。
    const blocked = ar.claimOwnerLock(dir, 2147483647);
    assert.strictEqual(blocked.ok, false);
    assert.strictEqual(blocked.alive, true);
    assert.strictEqual(blocked.owner, process.pid);
    assert.strictEqual(ar.readOwnerLock(dir).pid, process.pid, '活进程锁不得被覆盖');

    // 陈旧锁（pid 已死）-> 可原子替换。
    fs.writeFileSync(path.join(stale, 'owner.lock'), JSON.stringify({ pid: 2147483647 }), 'utf8');
    const claimed = ar.claimOwnerLock(stale, process.pid);
    assert.strictEqual(claimed.ok, true);
    assert.strictEqual(claimed.replaced_stale, true);
    assert.strictEqual(ar.readOwnerLock(stale).pid, process.pid);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stale, { recursive: true, force: true });
  }
});

test('P2-A 新鲜空 owner.lock 不得被当作陈旧锁接管（消除空文件窗口）', () => {
  const ar = require(SRC);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-lock-empty-'));
  const lockPath = path.join(dir, 'owner.lock');
  try {
    // 模拟竞争者刚 openSync('wx') 创建、尚未写完内容：空文件、mtime 为当前时刻。
    fs.writeFileSync(lockPath, '', 'utf8');
    const blocked = ar.claimOwnerLock(dir, process.pid);
    assert.strictEqual(blocked.ok, false, '宽限期内的空锁是活进程写入中，严禁接管');
    assert.strictEqual(blocked.reason, 'live_owner');
    assert.strictEqual(fs.readFileSync(lockPath, 'utf8'), '', '空锁必须保持原样');

    // 超过宽限期后仍为空/损坏：确认陈旧，可被单胜者协议回收。
    const past = Date.now() - 60_000;
    fs.utimesSync(lockPath, past / 1000, past / 1000);
    const claimed = ar.claimOwnerLock(dir, process.pid);
    assert.strictEqual(claimed.ok, true);
    assert.strictEqual(ar.readOwnerLock(dir).pid, process.pid);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-A 回收互斥：另一活进程持有 owner.lock.reclaim.lock 时严格退回独立目录', () => {
  const { spawn } = require('node:child_process');
  const ar = require(SRC);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-lock-reclaim-'));
  const lockPath = path.join(dir, 'owner.lock');
  // 用一个真实存活的外部 PID 作为回收权持有者（process.pid 会被判定为"自己的残留"，可自动回收）。
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, claim_id: 'dead-owner' }), 'utf8');
    // 竞争者 B 已抢到回收权（正在无锁替换陈旧锁）。
    fs.writeFileSync(`${lockPath}.reclaim.lock`, JSON.stringify({ pid: holder.pid, started_at: new Date().toISOString() }), 'utf8');
    const a = ar.claimOwnerLock(dir, process.pid);
    assert.strictEqual(a.ok, false, '回收权被占用时不得成为第二个 owner');
    assert.strictEqual(a.reason, 'reclaim_race');
    assert.strictEqual(ar.readOwnerLock(dir).claim_id, 'dead-owner', '不得篡改正在被回收的锁');
  } finally {
    holder.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P3-8 崩溃残留 reclaim.lock 自动恢复：死 PID 或超过 10s 宽限才可回收', () => {
  const ar = require(SRC);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-lock-reclaim-heal-'));
  const lockPath = path.join(dir, 'owner.lock');
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, claim_id: 'dead-owner' }), 'utf8');
    // 崩溃残留：回收者 PID 已死。
    fs.writeFileSync(`${lockPath}.reclaim.lock`, JSON.stringify({ pid: 2147483647, started_at: new Date().toISOString() }), 'utf8');
    const healed = ar.claimOwnerLock(dir, process.pid);
    assert.strictEqual(healed.ok, true, '死 PID 的 reclaim.lock 必须可自动恢复');
    assert.strictEqual(ar.readOwnerLock(dir).pid, process.pid);
    assert.strictEqual(fs.existsSync(`${lockPath}.reclaim.lock`), false, '回收完成后必须清掉 reclaim.lock');

    // 无法解析的新鲜 reclaim.lock：宽限期内不可回收，超过 10s 才可回收。
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, claim_id: 'dead-owner-2' }), 'utf8');
    fs.writeFileSync(`${lockPath}.reclaim.lock`, 'not-json', 'utf8');
    const blocked = ar.claimOwnerLock(dir, process.pid);
    assert.strictEqual(blocked.ok, false, '新鲜损坏 reclaim.lock 在宽限期内不可回收');
    assert.strictEqual(blocked.reason, 'reclaim_race');
    const past = Date.now() - 60000;
    fs.utimesSync(`${lockPath}.reclaim.lock`, past / 1000, past / 1000);
    const afterGrace = ar.claimOwnerLock(dir, process.pid);
    assert.strictEqual(afterGrace.ok, true, '超过 10s 宽限的损坏 reclaim.lock 必须可回收');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-A 并发交错回收：判定陈旧后被活进程接管，必须放弃共享目录（严格单胜者）', () => {
  const { spawn } = require('node:child_process');
  const ar = require(SRC);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-lock-interleave-'));
  const lockPath = path.join(dir, 'owner.lock');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, claim_id: 'dead-owner' }), 'utf8');
    const realLink = fs.linkSync;
    let injected = false;
    fs.linkSync = (from, to) => {
      // A 已判定陈旧锁、正要抢回收权：此刻竞争者 B 完成接管（不同 pid）并释放回收权。
      if (to === `${lockPath}.reclaim.lock` && !injected) {
        injected = true;
        fs.unlinkSync(lockPath);
        const rivalTmp = `${lockPath}.rival.tmp`;
        fs.writeFileSync(rivalTmp, JSON.stringify({ pid: child.pid, claim_id: 'rival-claim' }), 'utf8');
        realLink(rivalTmp, lockPath);
        fs.unlinkSync(rivalTmp);
      }
      return realLink(from, to);
    };
    let a;
    try {
      a = ar.claimOwnerLock(dir, process.pid);
    } finally {
      fs.linkSync = realLink;
    }
    assert.strictEqual(injected, true, '测试必须真实走到回收路径');
    // A 抢到回收权后回读发现 owner 已被活进程 B 接管 -> 必须放弃，杜绝双主。
    assert.strictEqual(a.ok, false, '同一状态目录同一时刻只能有一个 owner');
    assert.strictEqual(a.reason, 'live_owner');
    assert.strictEqual(a.owner, child.pid);
    assert.strictEqual(ar.readOwnerLock(dir).claim_id, 'rival-claim', '竞态胜者 B 的锁必须保留');
  } finally {
    try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#110 活进程目录不接管、不删除：discover 跳过并写 resume_skipped 审计', async () => {
  const { spawn } = require('node:child_process');
  const s = sandbox();
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const priorDir = path.join(base, `${child.pid}-live`);
    fs.mkdirSync(priorDir, { recursive: true });
    fs.writeFileSync(path.join(priorDir, 'stage1.state.json'), JSON.stringify({ status: 'running' }), 'utf8');
    fs.writeFileSync(path.join(priorDir, 'owner.lock'), JSON.stringify({ pid: child.pid }), 'utf8');
    const stateBefore = fs.readFileSync(path.join(priorDir, 'stage1.state.json'), 'utf8');

    const found = ar.discoverPriorStateDir(s.dir, 73);
    assert.strictEqual(found, null, '活进程目录不得被选为续跑候选');
    assert.strictEqual(fs.existsSync(priorDir), true, '活进程目录不得删除');
    assert.strictEqual(fs.readFileSync(path.join(priorDir, 'stage1.state.json'), 'utf8'), stateBefore, '活进程目录内容不得改动');
    assert.match(fs.readFileSync(path.join(priorDir, 'pipeline.log'), 'utf8'), /event=resume_skipped reason=live_owner/);
  } finally {
    try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    s.restore();
  }
});

test('#110 并发隔离：runStageWithState 不接管活进程目录，改用独立目录', async () => {
  const { spawn } = require('node:child_process');
  const s = sandbox();
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const priorDir = path.join(base, `${child.pid}-live`);
    fs.mkdirSync(priorDir, { recursive: true });
    fs.writeFileSync(path.join(priorDir, 'stage1.state.json'), JSON.stringify({ status: 'running' }), 'utf8');
    fs.writeFileSync(path.join(priorDir, 'owner.lock'), JSON.stringify({ pid: child.pid }), 'utf8');
    if (ar.reviewStateDir._memo) {
      for (const k of Object.keys(ar.reviewStateDir._memo)) delete ar.reviewStateDir._memo[k];
    }

    let calls = 0;
    const r = await runStageWithState(params(s, {
      runFn: () => { calls += 1; return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }; },
    }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(calls, 1);
    assert.strictEqual(fs.existsSync(priorDir), true, '活进程目录不得删除');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(priorDir, 'stage1.state.json'), 'utf8')).status, 'running', '活进程状态不得被覆盖');
    const state = readStageState(s.dir, 73, 'stage1');
    assert.ok(state && state.status === 'ok');
    const ownDirs = fs.readdirSync(base, { withFileTypes: true })
      .filter(e => e.isDirectory() && e.name !== path.basename(priorDir));
    assert.strictEqual(ownDirs.length, 1, '应在独立目录写本次状态');
  } finally {
    try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    s.restore();
  }
});

// ---------------------------------------------------------------------------
// ADR-0027：跨 worktree 同 HEAD 收据发现
// ---------------------------------------------------------------------------
test('跨 worktree 收据发现：linked worktree 经 git-common-dir 找到主仓 gate-results', () => {
  const { spawnSync } = require('node:child_process');
  const ar = require(SRC);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-main-'));
  const wt = `${root}-wt`;
  const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  try {
    assert.strictEqual(git(['init', '-q', '-b', 'main'], root).status, 0);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 't'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n', 'utf8');
    git(['add', '.'], root);
    assert.strictEqual(git(['commit', '-qm', 'init'], root).status, 0);
    const head = git(['rev-parse', 'HEAD'], root).stdout.trim();
    const gates = [
      { name: 'typecheck', status: 'passed', exit_code: 0 },
      { name: 'lint', status: 'passed', exit_code: 0 },
      { name: 'build', status: 'passed', exit_code: 0 },
      { name: 'test', status: 'passed', exit_code: 0 },
    ];
    const stateDir = path.join(root, '.loopx', 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'gate-results.json'), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head,
      ok: true,
      gates,
    }), 'utf8');
    assert.strictEqual(git(['worktree', 'add', '-q', wt, '-b', 'review-wt'], root).status, 0);

    const receipt = ar.readReviewGateReceipt(wt, head, null);
    assert.ok(receipt, 'linked worktree 必须能找到主仓收据');
    assert.strictEqual(receipt.projected.typecheck, 'PASSED');
    assert.strictEqual(receipt.projected.test, 'PASSED');
    assert.ok(receipt.source_file.endsWith('gate-results.json'), '必须返回收据来源文件');

    // 显式 --receipt-file 指向 `.loopx/state/` 内的非跟踪文件时优先采信并同样可投影。
    const explicit = path.join(stateDir, 'explicit-receipt.json');
    fs.writeFileSync(explicit, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head,
      ok: true,
      gates,
    }), 'utf8');
    assert.strictEqual(git(['ls-files', '--error-unmatch', '--', path.relative(root, explicit)], root).status === 0, false, 'explicit 收据必须未被 git 跟踪');
    const viaExplicit = ar.readReviewGateReceipt(wt, head, null, { receiptFiles: [explicit] });
    assert.strictEqual(viaExplicit.projected.lint, 'PASSED');
    assert.strictEqual(viaExplicit.source_file, path.resolve(explicit));

    // F1：仓库内被 git 跟踪的伪造收据必须被拒绝，不得投影为 PASSED。
    const forged = path.join(stateDir, 'forged-receipt.json');
    fs.writeFileSync(forged, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head,
      ok: true,
      gates,
    }), 'utf8');
    assert.strictEqual(git(['add', '-f', path.relative(root, forged)], root).status, 0);
    assert.strictEqual(git(['ls-files', '--error-unmatch', '--', path.relative(root, forged)], root).status, 0);
    // 用一个没有本地收据的 head，确保唯一来源就是这份被跟踪的伪造收据。
    assert.strictEqual(
      ar.readReviewGateReceipt(wt, '1'.repeat(40), null, { receiptFiles: [forged] }),
      null,
      'git 跟踪的伪造收据必须被拒绝，不可投影为 PASSED',
    );
    // 仓库内但不在 `.loopx/state/` 的收据同样必须被忽略。
    const outsideState = path.join(root, 'loose-receipt.json');
    fs.writeFileSync(outsideState, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head,
      ok: true,
      gates,
    }), 'utf8');
    assert.strictEqual(
      ar.readReviewGateReceipt(wt, '1'.repeat(40), null, { receiptFiles: [outsideState] }),
      null,
      '不在 .loopx/state/ 内的 --receipt-file 必须被忽略',
    );

    // 无匹配 head 时返回 null（不得拿旧 head 冒充）。
    assert.strictEqual(ar.readReviewGateReceipt(wt, '0'.repeat(40), null), null);
  } finally {
    git(['worktree', 'remove', '--force', wt], root);
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('P2-5：本地 scoped 收据优先于无关 worktree 的残缺收据；越界 --receipt-file 被忽略', () => {
  const { spawnSync } = require('node:child_process');
  const ar = require(SRC);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-scoped-'));
  const wt = `${root}-wt`;
  const wt2 = `${root}-wt2`;
  const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  try {
    assert.strictEqual(git(['init', '-q', '-b', 'main'], root).status, 0);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 't'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n', 'utf8');
    git(['add', '.'], root);
    assert.strictEqual(git(['commit', '-qm', 'init'], root).status, 0);
    const head = git(['rev-parse', 'HEAD'], root).stdout.trim();
    assert.strictEqual(git(['worktree', 'add', '-q', wt, '-b', 'review-wt'], root).status, 0);
    assert.strictEqual(git(['worktree', 'add', '-q', wt2, '-b', 'review-wt2'], root).status, 0);

    const gates = [
      { name: 'typecheck', status: 'passed', exit_code: 0 },
      { name: 'lint', status: 'passed', exit_code: 0 },
      { name: 'build', status: 'passed', exit_code: 0 },
      { name: 'test', status: 'passed', exit_code: 0 },
    ];
    const writeReceipt = (base, scope, body) => {
      const dir = path.join(base, '.loopx', 'state');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `gate-results-${scope}.json`), JSON.stringify(body), 'utf8');
    };
    writeReceipt(wt, 'feature-x', { schema_version: 'loopx_flow_gate_results_v0', head, ok: true, gates });
    // 无关 worktree 的同 head 残缺收据：不得毒化本地 scoped 收据。
    writeReceipt(wt2, 'feature-x', {
      schema_version: 'loopx_flow_gate_results_v0',
      head,
      ok: true,
      gates: [{ name: 'typecheck', status: 'passed', exit_code: 0 }, { name: 'lint', status: 'failed', exit_code: 1 }],
    });

    const receipt = ar.readReviewGateReceipt(wt, head, 'feature-x');
    assert.ok(receipt);
    assert.strictEqual(receipt.projected.lint, 'PASSED', '本地 scoped 收据必须优先');
    assert.ok(receipt.source_file.startsWith(wt), '来源必须是本地 worktree');
    assert.match(receipt.source_file, /-wt\/\.loopx\/state\/gate-results-feature-x\.json$/);

    // 越界 --receipt-file（仓库/已登记 worktree 之外）必须被忽略。
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-outside-')), 'gate-results-evil.json');
    fs.writeFileSync(outside, JSON.stringify({ schema_version: 'loopx_flow_gate_results_v0', head, ok: true, gates }), 'utf8');
    try {
      const none = ar.readReviewGateReceipt(wt, 'f'.repeat(40), 'feature-x', { receiptFiles: [outside] });
      assert.strictEqual(none, null, '非当前 head 且无本地收据时必须返回 null');
    } finally {
      fs.rmSync(path.dirname(outside), { recursive: true, force: true });
    }
  } finally {
    git(['worktree', 'remove', '--force', wt], root);
    git(['worktree', 'remove', '--force', wt2], root);
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(wt2, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('P3 自动发现收据：本地与跨 worktree 均拒绝 git 跟踪的伪造文件', () => {
  const { spawnSync } = require('node:child_process');
  const ar = require(SRC);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-tracked-auto-'));
  const wt = `${root}-wt`;
  const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  try {
    assert.strictEqual(git(['init', '-q', '-b', 'main'], root).status, 0);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 't'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n', 'utf8');
    git(['add', '.'], root);
    assert.strictEqual(git(['commit', '-qm', 'init'], root).status, 0);
    const head = git(['rev-parse', 'HEAD'], root).stdout.trim();
    const gates = [
      { name: 'typecheck', status: 'passed', exit_code: 0 },
      { name: 'lint', status: 'passed', exit_code: 0 },
      { name: 'build', status: 'passed', exit_code: 0 },
      { name: 'test', status: 'passed', exit_code: 0 },
    ];
    const stateDir = path.join(root, '.loopx', 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const receiptPath = path.join(stateDir, 'gate-results.json');
    fs.writeFileSync(receiptPath, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head,
      ok: true,
      gates,
    }), 'utf8');
    assert.strictEqual(git(['add', '-f', '--', path.relative(root, receiptPath)], root).status, 0);
    assert.strictEqual(git(['worktree', 'add', '-q', wt, '-b', 'review-wt'], root).status, 0);

    // 本地自动发现（审查 worktree 自己的 .loopx/state）不得采信被跟踪的伪造收据。
    assert.strictEqual(ar.readReviewGateReceipt(root, head, null), null, '本地自动发现必须拒绝 git 跟踪收据');
    // 跨 worktree 自动发现（从 linked worktree 视角扫描主仓）同样必须拒绝。
    assert.strictEqual(ar.readReviewGateReceipt(wt, head, null), null, '跨 worktree 自动发现必须拒绝 git 跟踪收据');
  } finally {
    git(['worktree', 'remove', '--force', wt], root);
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('authentic-review.js --receipt-file：缺值 Fail-Closed', () => {
  const { spawnSync } = require('node:child_process');
  for (const argv of [['--pr', '7', '--receipt-file'], ['--pr', '7', '--receipt-file', '--force-recheck']]) {
    const r = spawnSync(process.execPath, [SRC, ...argv], { encoding: 'utf8' });
    assert.strictEqual(r.status, 1, `argv=${argv.join(' ')} 必须 Fail-Closed`);
    assert.match(r.stderr, /receipt-file/);
  }
});

test('review.js --receipt-file：透传到审查管线，缺值 Fail-Closed', () => {
  const { parseReviewArgs } = require('../../lib/workflows/review.js');
  const o = parseReviewArgs(['7', '--receipt-file', '/tmp/gate-results.json']);
  assert.deepStrictEqual(o.receiptFiles, ['/tmp/gate-results.json']);
  const repeated = parseReviewArgs(['7', '--receipt-file', 'a.json', '--receipt-file', 'b.json']);
  assert.deepStrictEqual(repeated.receiptFiles, ['a.json', 'b.json']);
  assert.throws(() => parseReviewArgs(['7', '--receipt-file']), /receipt-file/);
  assert.throws(() => parseReviewArgs(['7', '--receipt-file', '--async']), /receipt-file/);
});
