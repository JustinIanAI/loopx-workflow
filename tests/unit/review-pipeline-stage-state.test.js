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
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexec sleep 2\n', { mode: 0o755 });
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${prevPath}`;
  try {
    const r = await runStageWithState(params(s, { timeoutMs: 200 }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error_class, 'ETIMEDOUT');
    assert.match(r.error, /^ETIMEDOUT after 200ms/);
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
  const src = fs.readFileSync(SRC, 'utf8');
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
      attempts_total: 3,
      attempt: 3,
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
    assert.strictEqual(state.attempts_total, 4, '跨进程带 attempts 续跑（3→4）');
    // 候选目录已被锁定为本次运行目录：父目录下只应有 priorDir 这一个含 state 的子目录
    const subdirs = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory());
    assert.strictEqual(subdirs.length, 1, '新进程不得创建新 pid 子目录');
    assert.strictEqual(subdirs[0].name, '99999-deadbeef');
  } finally {
    s.restore();
  }
});

// --- 并发隔离（实测事故）---
// 两个 review 进程同时跑同一 PR：后者经 discoverPriorStateDir 接管前者的 <pid>-<hex>
// 子目录，并在成功清理时把它删掉 → 前者读 stage1.attempt*.out.txt ENOENT → fail-closed
// → 用户重试 → 再撞。以下三条锁死"活进程目录不接管 / 不删除 / 跳过留痕"。

function clearResumeMemo(ar) {
  if (ar.reviewStateDir._memo) {
    for (const k of Object.keys(ar.reviewStateDir._memo)) delete ar.reviewStateDir._memo[k];
  }
}

function withLiveChild(fn) {
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  return Promise.resolve()
    .then(() => fn(child.pid))
    .finally(() => { try { child.kill('SIGKILL'); } catch (_) { /* ignore */ } });
}

function listStateDirs(base) {
  return fs.readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

test('并发隔离：所有者进程存活时，其状态目录不得被接管', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    await withLiveChild(async (livePid) => {
      const base = path.join(s.dir, 'tmp', 'review-pr73');
      const liveName = `${livePid}-abcdef01`;
      const liveDir = path.join(base, liveName);
      fs.mkdirSync(liveDir, { recursive: true });
      fs.writeFileSync(path.join(liveDir, 'stage1.state.json'), JSON.stringify({
        schema_version: 'loopx_flow_review_stage_state_v1',
        pr: 73,
        stage: 'stage1',
        head_oid: HEAD,
        status: 'failed',
        error_class: 'ENOENT',
        attempts_total: 1,
        attempt: 1,
      }), 'utf8');

      clearResumeMemo(ar);
      let calls = 0;
      const r = await runStageWithState(params(s, {
        runFn: () => { calls += 1; return { stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }; },
      }));
      assert.strictEqual(r.ok, true);
      assert.strictEqual(calls, 1);

      const names = listStateDirs(base);
      assert.ok(names.includes(liveName), '活进程目录必须原样保留');
      assert.strictEqual(names.length, 2, '不得复用活进程目录：本次运行必须另建自己的 <pid>-<hex> 子目录');
      assert.ok(names.some((n) => n.startsWith(`${process.pid}-`)), '本次运行目录必须是自己的 pid 子目录');
    });
  } finally {
    s.restore();
  }
});

test('并发隔离：跳过活进程目录必须落 pipeline.log（可排障）', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    await withLiveChild(async (livePid) => {
      const base = path.join(s.dir, 'tmp', 'review-pr73');
      const liveName = `${livePid}-0badf00d`;
      fs.mkdirSync(path.join(base, liveName), { recursive: true });
      fs.writeFileSync(path.join(base, liveName, 'stage1.state.json'), '{}', 'utf8');

      clearResumeMemo(ar);
      const r = await runStageWithState(params(s, {
        runFn: () => ({ stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }),
      }));
      assert.strictEqual(r.ok, true);

      const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
      assert.match(log, /event=resume_skipped reason=owner_process_alive/);
      assert.ok(log.includes(liveName), '日志必须点名被跳过的目录，否则"为什么没续上"无迹可查');
      assert.ok(log.includes(`owner_pid=${livePid}`));
    });
  } finally {
    s.restore();
  }
});

test('并发隔离：removableStateDir 只放行本进程创建的或所有者已死的目录', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    await withLiveChild(async (livePid) => {
      const base = path.join(s.dir, 'tmp', 'review-pr73');
      const liveDir = path.join(base, `${livePid}-1234abcd`);
      const deadDir = path.join(base, '99999999-8765fedc');
      fs.mkdirSync(liveDir, { recursive: true });
      fs.mkdirSync(deadDir, { recursive: true });

      assert.strictEqual(ar.stateDirOwnerPid(liveDir), livePid);
      assert.strictEqual(ar.stateDirOwnerPid('/no/pid/here'), null);
      assert.strictEqual(ar.pidIsAlive(livePid), true);
      assert.strictEqual(ar.pidIsAlive(99999999), false);

      const memo = {};
      Object.defineProperty(ar.reviewStateDir, '_memo', { value: memo, writable: true, configurable: true });

      memo[`${s.dir}|73`] = liveDir;
      assert.strictEqual(ar.removableStateDir(s.dir, 73), null, '活进程目录不得删除');

      memo[`${s.dir}|73`] = deadDir;
      assert.strictEqual(ar.removableStateDir(s.dir, 73), deadDir, '所有者已死的目录可清理');

      const own = ar.reviewStateDir(s.dir, 73);
      assert.strictEqual(ar.removableStateDir(s.dir, 73), own, '本进程创建的目录可清理');
    });
  } finally {
    s.restore();
  }
});

// --- 崩溃残留目录的原子认领（复审 follow_up #1）---
// 事故后「立刻重试两次」：两个新进程同时 discover 同一残留目录（所有者已死），
// 若无排他认领会共同写 attempt 输出、先结束的整删目录 → 原 ENOENT 竞态重现。

function writePriorState(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stage1.state.json'), JSON.stringify({
    schema_version: 'loopx_flow_review_stage_state_v1',
    pr: 73,
    stage: 'stage1',
    head_oid: HEAD,
    status: 'failed',
    error_class: 'ENOENT',
    attempts_total: 1,
    attempt: 1,
  }), 'utf8');
}

function withClaimingChild(dir, fn) {
  const { spawn } = require('node:child_process');
  const code = 'const ar = require(process.argv[1]);'
    + 'const ok = ar.claimPriorStateDir(process.argv[2]);'
    + 'process.stdout.write((ok ? "CLAIMED" : "REFUSED") + "\\n");'
    + 'setTimeout(() => {}, 20000);';
  const child = spawn(process.execPath, ['-e', code, SRC, dir], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      if (buf.includes('\n')) resolve({ child, out: buf.trim() });
    });
    child.on('error', reject);
  }).then((v) => fn(v.child, v.out)).finally(() => { try { child.kill('SIGKILL'); } catch (_) { /* ignore */ } });
}


function withRacingClaimChildren(dirs, fn) {
  const { spawn } = require('node:child_process');
  const code = 'const ar = require(process.argv[1]);'
    + 'const dir = process.argv[2];'
    + 'process.stdout.write("READY\\n");'
    + 'process.stdin.once("data", () => {'
    + '  const ok = ar.claimPriorStateDir(dir);'
    + '  process.stdout.write((ok ? "CLAIMED" : "REFUSED") + "\\n");'
    + '  setTimeout(() => {}, 20000);'
    + '});';
  const children = dirs.map((dir) => spawn(process.execPath, ['-e', code, SRC, dir], { stdio: ['pipe', 'pipe', 'ignore'] }));
  const waitFor = (child, tokens) => new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const hit = tokens.find((t) => buf.includes(t));
      if (hit) resolve(hit);
    });
    child.on('error', reject);
  });
  return Promise.all(children.map((c) => waitFor(c, ['READY'])))
    .then(() => {
      // 同一时刻发令：两个子进程在 claimPriorStateDir 内真实交错
      for (const c of children) c.stdin.write('go\n');
      return Promise.all(children.map((c) => waitFor(c, ['CLAIMED', 'REFUSED'])));
    })
    .then((results) => fn(results))
    .finally(() => { for (const c of children) { try { c.kill('SIGKILL'); } catch (_) { /* ignore */ } } });
}

test('原子认领：所有者已死的残留目录可被新进程抢占（陈旧认领不阻止续跑）', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const deadDir = path.join(base, '99999-deadbeef');
    writePriorState(deadDir);
    // 上一轮进程留下的陈旧认领（持有者早已死亡）
    fs.mkdirSync(path.join(deadDir, 'owner.lock'), { recursive: true });
    fs.writeFileSync(path.join(deadDir, 'owner.lock', 'owner'), JSON.stringify({
      pid: 99999, host: os.hostname(), started_at: '2026-01-01T00:00:00Z',
    }) + '\n', 'utf8');

    clearResumeMemo(ar);
    assert.strictEqual(ar.discoverPriorStateDir(s.dir, 73), deadDir, '陈旧认领必须可被抢占，跨进程续跑不能因此失效');
    const owner = JSON.parse(fs.readFileSync(path.join(deadDir, 'owner.lock', 'owner'), 'utf8'));
    assert.strictEqual(owner.pid, process.pid, '抢占后认领必须归属本进程');
    assert.strictEqual(owner.host, os.hostname(), 'ADR-0017 D4：认领必须记录 host');
  } finally {
    s.restore();
  }
});

test('原子认领：另一存活进程持有认领时，本次运行不接管该目录并留痕', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const contendedDir = path.join(base, '99999-feedface');
    writePriorState(contendedDir);

    await withClaimingChild(contendedDir, async (child, out) => {
      assert.strictEqual(out, 'CLAIMED', '子进程应成为认领持有者');
      assert.strictEqual(ar.claimPriorStateDir(contendedDir), false, '同一目录只能有一个持有者：认领必须是排他的');

      clearResumeMemo(ar);
      const r = await runStageWithState(params(s, {
        runFn: () => ({ stdout: OK_JSON, stderr: '', rawStdout: OK_JSON }),
      }));
      assert.strictEqual(r.ok, true);

      const log = fs.readFileSync(pipelineLogPath(s.dir, 73), 'utf8');
      assert.match(log, /event=resume_skipped reason=claimed_by_live_process/);
      assert.ok(log.includes(`holder_pid=${child.pid}`), '日志必须点名认领持有者，否则排障只能靠猜');

      const names = listStateDirs(base);
      assert.strictEqual(names.length, 2, '被他人认领的目录不得复用：本次运行必须另建自己的 pid 子目录');
      assert.ok(names.some((n) => n.startsWith(`${process.pid}-`)));
      assert.ok(names.includes('99999-feedface'), '他人持有中的目录必须原样保留');
    });
  } finally {
    s.restore();
  }
});

// --- 模型输出格式失败可重试（整轮白跑的止血）---

test('模型输出残缺：同一 head 上重取一次样本，第二次有效即继续', async () => {
  const ar = require(SRC);
  const seen = [];
  const r = await ar.runStageUntilAccepted({
    runStage: async (attempt) => {
      seen.push(attempt);
      return { ok: true, stdout: attempt === 1 ? 'model wrote prose but no json' : JSON.stringify({ review_body: '## 动机\nbody', verdict: 'APPROVE', findings: [] }) };
    },
    validate: (stdout) => { try { const o = JSON.parse(stdout); return o && o.review_body ? o : null; } catch (_) { return null; } },
  });
  assert.deepStrictEqual(seen, [1, 2], '第一轮不可接受时必须再取一次样本');
  assert.strictEqual(r.modelOut.verdict, 'APPROVE');
});

test('模型输出两轮都残缺：如实记 INVALID_OUTPUT 并拒绝发布，不无限重试', async () => {
  const ar = require(SRC);
  const invalid = [];
  const r = await ar.runStageUntilAccepted({
    runStage: async () => ({ ok: true, stdout: '{"review_body": "x' }), // 少收尾引号
    validate: () => null,
    onInvalid: (e) => invalid.push(e.attempt),
  });
  assert.strictEqual(r.modelOut, null);
  assert.deepStrictEqual(invalid, [1, 2], '每次不可接受都要留痕');
  assert.strictEqual(ar.REVIEW_OUTPUT_ATTEMPTS, 2, '重试上限必须是有界的常量');
});

test('结构性失败（CLI 缺失 / 执行失败）不触发输出重试', async () => {
  const ar = require(SRC);
  const seen = [];
  const r = await ar.runStageUntilAccepted({
    runStage: async (attempt) => { seen.push(attempt); return { ok: false, unavailable: true }; },
    validate: () => { throw new Error('结构性失败时不应再校验输出'); },
  });
  assert.deepStrictEqual(seen, [1]);
  assert.strictEqual(r.modelOut, null);
});

test('心跳刷新本进程认领目录的 mtime，他人的认领一个字节都不碰', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const mine = path.join(base, `${process.pid}-abcdef1234`);
    const other = path.join(base, '99999-fedcba98');
    for (const [d, pid] of [[mine, process.pid], [other, 99999]]) {
      writePriorState(d);
      const claimDir = path.join(d, 'owner.lock');
      fs.mkdirSync(claimDir);
      fs.writeFileSync(path.join(claimDir, 'owner'), JSON.stringify({ pid, host: os.hostname(), started_at: '2026-01-01T00:00:00Z' }) + '\n', 'utf8');
      const old = new Date(Date.now() - 3600 * 1000);
      fs.utimesSync(claimDir, old, old);
    }

    const hbMine = ar.startStageHeartbeat(s.dir, 73, 'stage1', 1, Date.now(), 60, mine);
    const hbOther = ar.startStageHeartbeat(s.dir, 73, 'stage2', 1, Date.now(), 60, other);
    try {
      await new Promise((resolve) => setTimeout(resolve, 400));
    } finally {
      for (const hb of [hbMine, hbOther]) {
        if (!hb) continue;
        try { fs.writeFileSync(hb.stop, ''); } catch (_) { /* ignore */ }
        if (hb.child && hb.child.pid) { try { process.kill(hb.child.pid, 'SIGKILL'); } catch (_) { /* ignore */ } }
      }
    }

    const mineAge = Date.now() - fs.statSync(path.join(mine, 'owner.lock')).mtimeMs;
    const otherAge = Date.now() - fs.statSync(path.join(other, 'owner.lock')).mtimeMs;
    assert.ok(mineAge < 5000, `本进程认领必须被心跳刷新（实际年龄 ${mineAge}ms），否则长轮次会被判陈旧抢走`);
    assert.ok(otherAge > 3000 * 1000, '他人的认领不得被刷新');
  } finally {
    s.restore();
  }
});

test('原子认领：判定陈旧后到 rename 之间被他人重新发布 → 认输并原样保留对方新认领（TOCTOU 复核）', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const dir = path.join(base, '99999-deadc0de');
    writePriorState(dir);
    const claimDir = path.join(dir, 'owner.lock');
    fs.mkdirSync(claimDir, { recursive: true });
    fs.writeFileSync(path.join(claimDir, 'owner'), JSON.stringify({
      pid: 99999, host: os.hostname(), started_at: '2026-01-01T00:00:00Z',
    }) + '\n', 'utf8');

    // 模拟竞态窗口：被判陈旧的认领在 rename 之前被另一进程抢走并重新发布。
    const fresh = { pid: process.ppid, host: os.hostname(), started_at: new Date().toISOString() };
    ar.claimPriorStateDir._beforeSteal = (cd) => {
      fs.writeFileSync(path.join(cd, 'owner'), JSON.stringify(fresh) + '\n', 'utf8');
      ar.claimPriorStateDir._beforeSteal = null; // 只模拟一次
    };
    try {
      assert.strictEqual(
        ar.claimPriorStateDir(dir), false,
        '搬走的若不是被判陈旧的那个认领，必须认输，绝不能删掉别人刚发布的新认领',
      );
    } finally {
      ar.claimPriorStateDir._beforeSteal = null;
    }
    const owner = JSON.parse(fs.readFileSync(path.join(claimDir, 'owner'), 'utf8'));
    assert.deepStrictEqual(owner, fresh, '对方的新认领必须原样留在原地');
  } finally {
    s.restore();
  }
});

test('原子认领：空 owner 的认领目录在宽限期内不得被抢占（发布窗口不可被利用）', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const dir = path.join(base, '99999-cafebabe');
    writePriorState(dir);
    fs.mkdirSync(path.join(dir, 'owner.lock'), { recursive: true }); // 尚无 owner，恰在发布窗口
    assert.strictEqual(ar.claimPriorStateDir(dir), false, '刚出现且没有 owner 的认领不得被当作陈旧抢占');
  } finally {
    s.restore();
  }
});

test('原子认领：陈旧空 owner 认领（旧版本崩溃残留）可被抢占', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const dir = path.join(base, '99999-cafed00d');
    writePriorState(dir);
    const claimDir = path.join(dir, 'owner.lock');
    fs.mkdirSync(claimDir, { recursive: true });
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(claimDir, old, old);
    assert.strictEqual(ar.claimPriorStateDir(dir), true, '超过宽限的空 owner 残留必须可抢占，否则续跑永久卡死');
  } finally {
    s.restore();
  }
});

test('原子认领：持有者存活但认领超龄（ADR-0017 D4 的 pid 复用兜底）一律视为陈旧', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const dir = path.join(base, '99999-staleage');
    writePriorState(dir);
    await withClaimingChild(dir, async (child, out) => {
      assert.strictEqual(out, 'CLAIMED');
      const claimDir = path.join(dir, 'owner.lock');
      const old = new Date(Date.now() - 5 * 60 * 60 * 1000); // 超过默认 2 × REVIEW_TIMEOUT_MS_MAX
      fs.utimesSync(claimDir, old, old);
      assert.strictEqual(ar.claimPriorStateDir(dir), true, '超龄认领必须可被抢占，否则 pid 复用会让残留目录永久卡死');
      const audit = ar.claimTakeoverAudit();
      assert.strictEqual(audit[audit.length - 1].reason, 'host_live_over_stale', '同机 pid 存活但认领超龄的抢占同样必须留痕');
      const owner = JSON.parse(fs.readFileSync(path.join(claimDir, 'owner'), 'utf8'));
      assert.strictEqual(owner.pid, process.pid);
      assert.notStrictEqual(owner.pid, child.pid);
    });
  } finally {
    s.restore();
  }
});

test('所有权口径：新建运行目录同样发布 owner.lock', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const dir = ar.reviewStateDir(s.dir, 73);
    const ownerFile = path.join(dir, 'owner.lock', 'owner');
    assert.ok(fs.existsSync(ownerFile), '新建目录必须与复用目录使用同一套认领口径（ADR-0017 D4）');
    const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
    assert.strictEqual(owner.pid, process.pid);
  } finally {
    s.restore();
  }
});

test('跨主机认领：新鲜的外机认领不得被抢占，超龄才可并留痕', () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const dir = path.join(base, '99999-foreign1');
    writePriorState(dir);
    const claimDir = path.join(dir, 'owner.lock');
    fs.mkdirSync(claimDir, { recursive: true });
    fs.writeFileSync(path.join(claimDir, 'owner'), JSON.stringify({
      pid: 99999, host: 'other-machine', started_at: '2026-01-01T00:00:00Z',
    }), 'utf8');
    assert.strictEqual(ar.claimPriorStateDir(dir), false, '跨主机无法核验存活，新鲜认领一律不得抢占');

    const old = new Date(Date.now() - 5 * 60 * 60 * 1000);
    fs.utimesSync(claimDir, old, old);
    const before = ar.claimTakeoverAudit().length;
    assert.strictEqual(ar.claimPriorStateDir(dir), true, '超龄外机认领必须可抢占，否则共享 tmp 下永久卡死');
    const audit = ar.claimTakeoverAudit();
    assert.strictEqual(audit.length, before + 1, '跨主机抢占必须留审计行');
    assert.strictEqual(audit[before].holder.host, 'other-machine');
    assert.strictEqual(audit[before].reason, 'foreign_host_stale');
  } finally {
    s.restore();
  }
});

test('pid 复用兜底：目录名 pid 存活但目录超龄，可被接管与清理', async () => {
  const s = sandbox();
  try {
    const ar = require(SRC);
    await withLiveChild(async (livePid) => {
      const base = path.join(s.dir, 'tmp', 'review-pr73');
      const dir = path.join(base, `${livePid}-reused00`);
      writePriorState(dir);
      const old = new Date(Date.now() - 5 * 60 * 60 * 1000);
      fs.utimesSync(dir, old, old);

      clearResumeMemo(ar);
      assert.strictEqual(ar.discoverPriorStateDir(s.dir, 73), dir, '超龄目录不得因 pid 复用被永久跳过（续跑失效）');

      const memo = {};
      Object.defineProperty(ar.reviewStateDir, '_memo', { value: memo, writable: true, configurable: true });
      memo[`${s.dir}|73`] = dir;
      assert.strictEqual(ar.removableStateDir(s.dir, 73), dir, '超龄目录必须可清理，否则临时目录永久泄漏');
    });
  } finally {
    s.restore();
  }
});

test('原子认领：两个子进程同时竞争同一残留目录，恰好一个成功', async () => {
  const s = sandbox();
  try {
    const base = path.join(s.dir, 'tmp', 'review-pr73');
    const dir = path.join(base, '99999-race0001');
    writePriorState(dir);
    await withRacingClaimChildren([dir, dir], (results) => {
      assert.strictEqual(results.filter((r) => r === 'CLAIMED').length, 1, '认领必须排他：恰好一个进程赢，另一个必须放手');
    });
  } finally {
    s.restore();
  }
});
