'use strict';
/**
 * Feature: ADR-0017 Stage 1 — 审查管线异步执行器。
 *
 * 验证 PR-A 的唯一核心增量：runReviewAgent 由 spawnSync 改为异步 spawn 后，
 *   * 等待模型期间调用方事件循环保持可用（并发计时器持续推进）；
 *   * 预算内的慢推理一律 wait-out，不被提前强杀；
 *   * 预算耗尽才终止，且诊断形状与既有 REVIEW_TIMEOUT_MS 语义一致（ETIMEDOUT）；
 *   * 预算默认值 600000 与非法值 Fail-Closed 规则未被重定义；
 *   * runStageWithState 走真实异步执行器时，心跳与 wait_out 日志并存（可观测证据）。
 *
 * 时序类断言一律使用宽松阈值（>= 间隔的一半），避免 CI 抖动误报。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { createFakeBin, createFakeNodeBin } = require('./helpers/fake-adapters');
const {
  runReviewAgent,
  runStageWithState,
  pipelineLogPath,
  readStageState,
  TIMEOUT_MS,
  BUDGET_MS,
} = require('../../skills/code-review/scripts/authentic-review.js');

const SRC = path.join(__dirname, '../../skills/code-review/scripts/authentic-review.js');
const IMPL_SRC = path.join(__dirname, '../../lib/workflows/authentic-review.js');
const JOB_SRC = path.join(__dirname, '../../lib/workflows/review-job.js');
const HEAD = 'b'.repeat(40);
const OK_JSON = JSON.stringify({
  review_body: '## 动机\nbody',
  verdict: 'APPROVE',
  findings: [],
  evidence: {},
});

// 用 node 写假执行器：不产生孙进程，SIGTERM 能立即结束，避免管道被孤儿进程牵住。
function writeAgent(dir, name, { delayMs = 0, body = '', exitCode = 0 } = {}) {
  const script = [
    'process.stdin.resume();',
    "process.stdin.on('data', () => {});",
    'const finish = () => {',
    `  process.stdout.write(${JSON.stringify(body)});`,
    `  process.exit(${exitCode});`,
    '};',
    delayMs > 0 ? `setTimeout(finish, ${delayMs});` : 'finish();',
    '',
  ].join('\n');
  return createFakeNodeBin(dir, name, script);
}

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'async-exec-'));
  const bin = path.join(dir, 'bin');
  const runDir = path.join(dir, 'run');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  const prevPath = process.env.PATH;
  const prevTmp = process.env.LOOPX_TMP_DIR;
  process.env.PATH = `${bin}${path.delimiter}${prevPath}`;
  process.env.LOOPX_TMP_DIR = path.join(dir, 'tmp');
  return {
    dir,
    bin,
    runDir: { dir: runDir, file: (name) => path.join(runDir, name) },
    restore() {
      process.env.PATH = prevPath;
      if (prevTmp === undefined) delete process.env.LOOPX_TMP_DIR;
      else process.env.LOOPX_TMP_DIR = prevTmp;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('异步执行：等待模型期间调用方事件循环持续可用（并发计时器推进）', async () => {
  const s = sandbox();
  try {
    writeAgent(s.bin, 'claude', { delayMs: 400, body: '{"ok":true}' });
    const ticks = [];
    const ticker = setInterval(() => ticks.push(Date.now()), 25);
    const started = Date.now();
    const pending = runReviewAgent('claude', 'compact prompt', 5000, s.runDir, '');
    assert.strictEqual(typeof pending.then, 'function', 'runReviewAgent 必须返回 Promise（非阻塞调用方）');
    let result;
    try {
      result = await pending;
    } finally {
      clearInterval(ticker);
    }
    const elapsed = Date.now() - started;
    assert.ok(!result.error, `unexpected error: ${result.error}`);
    assert.match(result.stdout, /\{"ok":true\}/);
    assert.ok(elapsed >= 300, `fake agent 应耗时 ~400ms，实际 ${elapsed}ms`);
    assert.ok(
      ticks.length >= Math.floor(elapsed / 25) / 2,
      `事件循环应在等待期间推进，实际 ${ticks.length} 次 / ${elapsed}ms`,
    );
    // 首个 tick 必须远早于模型返回，证明计时器与模型等待是并发而非串行。
    assert.ok(ticks[0] - started < elapsed / 2, '事件循环 tick 应发生在模型返回之前');
  } finally {
    s.restore();
  }
});

// ---------------------------------------------------------------------------
// ADR-0028 Stage 2：作业句柄 + `review --async/--status/--resume`
// ---------------------------------------------------------------------------
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { readJobHandle, writeJobHandle } = require('../../skills/code-review/scripts/authentic-review.js');

// P2 Round 3: `review` now requires the local HEAD to equal the PR
// `headRefOid`, so the mock PR head must be this sandbox's actual HEAD.
let JOB_HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

test('AC4.4 writeJobHandle 原子写并强制 schema/updated_at，readJobHandle 可读回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-handle-'));
  try {
    const p = path.join(dir, 'review-1@aaaaaaaaaa.json');
    const first = writeJobHandle(p, { pr: 1, head_oid: JOB_HEAD, state: 'running', phase: 'stage1', pid: 42 });
    assert.strictEqual(first.schema_version, 'loopx_flow_review_job_v1');
    assert.ok(first.updated_at);
    const back = readJobHandle(p);
    assert.strictEqual(back.state, 'running');
    assert.strictEqual(back.pid, 42);
    writeJobHandle(p, { phase: 'stage2' });
    const again = readJobHandle(p);
    assert.strictEqual(again.phase, 'stage2');
    assert.strictEqual(again.pr, 1, 'patch 必须保留既有字段');
    assert.strictEqual(readJobHandle(path.join(dir, 'missing.json')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ADR-0028 review jobs: CLI', () => {
  const sandbox = createHermeticRepo({ prefix: 'review-jobs-cli-' });
  const root = sandbox.root;
  JOB_HEAD = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const BIN = path.join(root, 'bin/loopx-flow');
  const ghLog = path.join(root, '.loopx/tmp/gh-calls.log');

  function fakeBins({ withLoopx = true } = {}) {
    const dir = path.join(root, '.loopx/tmp/fakebin');
    fs.mkdirSync(dir, { recursive: true });
    createFakeBin(dir, 'gh', `echo "$*" >> "${ghLog}"
case "$*" in
  *"repo view"*) echo "acme/demo" ;;
  *"isDraft"*) echo "false" ;;
  *"headRefOid"*) echo "${JOB_HEAD}" ;;
  *"pulls/"*"files"*) echo "src/app.js" ;;
  *) echo "[]" ;;
esac
`);
    if (withLoopx) {
      createFakeBin(dir, 'loopx', `case "$*" in
  *--version*) echo "loopx 2.3.0" ;;
  *"pr-review --help"*) echo "--check-merge-readiness --check-result --print-policy-revision" ;;
  *) echo "{}" ;;
esac
`);
    }
    return dir;
  }

  function envWith(binDir) {
    return {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
      LOOPX_TMP_DIR: path.join(root, '.loopx/tmp'),
    };
  }

  function run(args, env) {
    return spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env });
  }

  function jobPath(pr = 321) {
    return path.join(root, '.loopx/jobs', `review-${pr}@${JOB_HEAD.slice(0, 10).toLowerCase()}.json`);
  }

  test('AC2.1 前置校验失败（无 gh）不落句柄且非 0', () => {
    const only = path.join(root, '.loopx/tmp/nodeonly');
    fs.mkdirSync(only, { recursive: true });
    try { fs.symlinkSync(process.execPath, path.join(only, 'node')); } catch (_) { /* ignore */ }
    const res = spawnSync(process.execPath, [BIN, 'review', '321', '--async'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: only, LOOPX_TMP_DIR: path.join(root, '.loopx/tmp') },
    });
    assert.notStrictEqual(res.status, 0);
    assert.strictEqual(fs.existsSync(jobPath()), false, '前置校验失败不得落句柄');
  });

  test('AC2.2/2.3/2.4 --async 秒级返回 queued 句柄 + detached + stdio 落 log', () => {
    const started = Date.now();
    const res = run(['review', '321', '--async'], envWith(fakeBins()));
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(Date.now() - started < 30000);
    const handle = JSON.parse(fs.readFileSync(jobPath(), 'utf8'));
    assert.strictEqual(handle.schema_version, 'loopx_flow_review_job_v1');
    assert.strictEqual(handle.head_oid, JOB_HEAD.toLowerCase());
    assert.ok(['queued', 'running', 'failed', 'published'].includes(handle.state));
    assert.match(handle.log_file, /\.log$/);
  });

  test('AC2.3/AC4.5 源码断言：detached+stdio+unref，mktemp 模板以 X 结尾', () => {
    const jobSrc = fs.readFileSync(JOB_SRC, 'utf8');
    const spawnBlock = jobSrc.slice(jobSrc.indexOf('function spawnDetached'));
    assert.match(spawnBlock, /detached: true/);
    assert.match(spawnBlock, /stdio: \['ignore', fd, fd\]/);
    assert.match(spawnBlock, /\.unref\(\)/);
    assert.doesNotMatch(spawnBlock, /pipe/);
    // ADR-0034 / KR4-Wave 1B：exit 兜底下沉到 lib/review/job-handle.js；生产入口必须真的装它。
    assert.match(fs.readFileSync(IMPL_SRC, 'utf8'), /initJobWorker\(o\)/, 'AC4.4：worker 必须安装 job-handle 的 exit 兜底');
    assert.match(fs.readFileSync(path.join(__dirname, '../../lib/review/job-handle.js'), 'utf8'), /process\.on\('exit'/, 'AC4.4：job-handle 必须有 exit 兜底');
  });

  test('AC2.5 v0 缓存（缺 cache schema）不算完成', () => {
    const marker = path.join(root, '.loopx/cache/reviews', `321@${JOB_HEAD.toLowerCase()}.json`);
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({
      schema_version: 'loopx_flow_review_cache_v0',
      native_check: { ok: true },
      result_payload: { schema_version: 'pull_request_review_result_v1' },
    }));
    const res = run(['review', '321', '--status'], envWith(fakeBins()));
    assert.match(res.stdout, /complete: false/);

    fs.writeFileSync(marker, JSON.stringify({
      schema_version: 'loopx_flow_review_cache_v1',
      native_check: { ok: true },
      result_payload: { schema_version: 'pull_request_review_result_v1' },
    }));
    const ok = run(['review', '321', '--status'], envWith(fakeBins()));
    assert.match(ok.stdout, /complete: true/);
  });

  test('AC3.6 崩溃不发布评论：worker 失败后句柄 failed、无 gh 评论调用', () => {
    if (fs.existsSync(ghLog)) fs.rmSync(ghLog, { force: true });
    run(['review', '321', '--async'], envWith(fakeBins()));
    const deadline = Date.now() + 30000;
    let handle = null;
    while (Date.now() < deadline) {
      try { handle = JSON.parse(fs.readFileSync(jobPath(), 'utf8')); } catch (_) { handle = null; }
      if (handle && (handle.state === 'failed' || handle.state === 'published')) break;
      spawnSync('sleep', ['0.5']);
    }
    assert.ok(handle, '句柄必须存在');
    assert.strictEqual(handle.state, 'failed', `worker 应失败收场，实际 ${handle && handle.state}`);
    assert.match(String(handle.last_error), /exit|failed/i);
    const calls = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8') : '';
    assert.doesNotMatch(calls, /pr comment/, '失败路径不得发布评论');
    assert.doesNotMatch(calls, /comments.*(-X POST|--input)/, '失败路径不得 POST 评论');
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

    const res = run(['review', '321', '--resume'], envWith(fakeBins()));
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /续跑前置未满足/);
  });

  test('AC3.4 --resume 在 resumable=false 时 fail-closed', () => {
    const handle = JSON.parse(fs.readFileSync(jobPath(), 'utf8'));
    handle.head_oid = JOB_HEAD.toLowerCase();
    handle.resumable = false;
    fs.writeFileSync(jobPath(), `${JSON.stringify(handle)}\n`);
    const res = run(['review', '321', '--resume'], envWith(fakeBins()));
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /续跑前置未满足/);
  });

  test('--status 在 loopx 缺失时仍可用（纯读观测面）', () => {
    const res = run(['review', '321', '--status'], envWith(fakeBins({ withLoopx: false })));
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /state:/);
  });

  test('复审 #1：--resume 不追加 --force-recheck（不得重跑阶段 1）', () => {
    const src = fs.readFileSync(path.join(root, 'lib/workflows/review.js'), 'utf8');
    const startIdx = src.indexOf('if (h.resumable !== true)');
    assert.ok(startIdx >= 0, '应能定位 review-job-resume-check');
    const resumeBlock = src.slice(startIdx, src.indexOf('runReviewJob', startIdx));
    assert.doesNotMatch(resumeBlock, /--force-recheck/, '续跑必须复用阶段 1，不得强制重检');
    assert.match(resumeBlock, /stage1\.state\.json|resume_from/);
    assert.match(resumeBlock, /'--job',\s*jobPath/);
  });

  test('复审 #3：同 head 已有活跃 worker 时第二次 --async 复用句柄，不再 fork', () => {
    // 用真实的存活 pid 造「另一个 --async 正在启动」的窗口（claim 文件），
    // 这是 pid 尚未回写句柄时唯一可靠的互斥面。
    const { spawn } = require('node:child_process');
    const sleeper = spawn('sleep', ['60'], { stdio: 'ignore', detached: true });
    sleeper.unref();
    const alivePid = sleeper.pid;
    try {
      const claim = jobPath().replace(/\.json$/, '.claim');
      fs.writeFileSync(claim, JSON.stringify({ pid: alivePid, started_at: new Date().toISOString() }));
      const res = run(['review', '321', '--async'], envWith(fakeBins()));
      assert.strictEqual(res.status, 0, res.stderr);
      assert.match(`${res.stdout}${res.stderr}`, /已有作业正在启动|复用现有句柄/);
    } finally {
      try { process.kill(alivePid, 'SIGKILL'); } catch (_) { /* ignore */ }
      try { fs.rmSync(jobPath().replace(/\.json$/, '.claim'), { force: true }); } catch (_) { /* ignore */ }
    }
  });
});

test('复审 #1：runStageWithState 同身份第二次调用复用阶段 1（resumed=true，不新增 attempt）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-resume-'));
  try {
    let calls = 0;
    const runFn = async () => { calls += 1; return { stdout: OK_JSON, stderr: '', code: 0, timedOut: false }; };
    const base = {
      repoRoot: dir,
      pr: 777,
      stage: 'stage1',
      prompt: 'same-prompt',
      agentBin: 'node',
      runDir: { dir, file: (n) => path.join(dir, n) },
      diffText: '',
      selection: { model: 'm', reasoningEffort: 'low' },
      headOid: HEAD,
      timeoutMs: 5000,
      backoffBaseMs: 1,
      heartbeatIntervalMs: 50,
      runFn,
    };
    const first = await runStageWithState(base);
    assert.strictEqual(first.ok, true, first.error);
    const second = await runStageWithState(base);
    assert.strictEqual(second.ok, true, second.error);
    assert.strictEqual(second.resumed, true, '同 head/同 prompt 的第二次调用必须复用，而不是重跑模型');
    assert.strictEqual(calls, 1, `阶段 1 只应执行一次，实际 ${calls}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ADR-0028 review jobs: --status / --help / env 继承', () => {
  const sandbox = createHermeticRepo({ prefix: 'review-jobs-status2-' });
  const root = sandbox.root;
  const BIN = path.join(root, 'bin/loopx-flow');
  const HEAD2 = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const jobsDir = path.join(root, '.loopx/jobs');
  const jobPath2 = path.join(jobsDir, `review-321@${HEAD2.slice(0, 10)}.json`);
  const stageDir = path.join(root, '.loopx/tmp/review-pr321-test');

  function seed(state, { stalled = false } = {}) {
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'stage1.state.json'), JSON.stringify({ status: 'ok', attempt: 1, updated_at: new Date().toISOString() }));
    fs.writeFileSync(path.join(stageDir, 'pipeline.log'), 'stage=stage1 event=ok\n');
    const updatedAt = new Date(Date.now() - (stalled ? 3600 * 1000 : 1000)).toISOString();
    fs.writeFileSync(jobPath2, JSON.stringify({
      schema_version: 'loopx_flow_review_job_v1',
      pr: 321, head_oid: HEAD2, state, phase: 'stage1', pid: 1234,
      started_at: new Date().toISOString(), updated_at: updatedAt,
      resumable: true, resume_from: 'stage2',
      log_file: path.join(jobsDir, `review-321@${HEAD2.slice(0, 10)}.log`),
      stage_state_dir: stageDir, artifact: null,
      last_error: state === 'failed' ? 'boom' : null,
    }));
  }

  function status() {
    return spawnSync(process.execPath, [BIN, 'review', '321', '--status'], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, LOOPX_TMP_DIR: path.join(root, '.loopx/tmp') },
    });
  }

  test('AC3.1 running 句柄聚合 stage state 与 pipeline.log，退出 0', () => {
    seed('running');
    const res = status();
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /state: running/);
    assert.match(res.stdout, /stage: stage1\s+status: ok/);
    assert.match(res.stdout, /pipeline\.log tail:/);
    assert.match(res.stdout, /complete: false/);
  });

  test('AC3.2 stalled 由旧 updated_at 派生且不写回句柄', () => {
    seed('running', { stalled: true });
    const res = status();
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /stalled \(resumable\)/);
    const h = JSON.parse(fs.readFileSync(jobPath2, 'utf8'));
    assert.strictEqual(h.state, 'running', 'stalled 不得持久化');
  });

  test('AC3.3 failed 句柄 --status 非零退出', () => {
    seed('failed');
    const res = status();
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /last_error: boom/);
  });

  test('句柄缺失 --status 非零退出', () => {
    fs.rmSync(jobPath2, { force: true });
    const res = status();
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /未找到 PR #321 的作业句柄/);
  });

  test('AC2.6 --help 披露 POSIX detach 边界（引用 ADR-0028，不引用 0017）', () => {
    const res = spawnSync(process.execPath, [BIN, 'review', '--help'], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /POSIX/);
    assert.match(res.stdout, /CI job/);
    assert.match(res.stdout, /ADR-0028/);
    assert.doesNotMatch(res.stdout, /ADR-0017/);
  });

  test('复审 #3 P2：降载三件套 export 必须在作业分支之前（worker 需继承）', () => {
    const src = fs.readFileSync(path.join(root, 'lib/workflows/review.js'), 'utf8');
    const exportIdx = src.indexOf("process.env.REVIEW_UPSERT_PUBLISH");
    const jobBranchIdx = src.indexOf('if (opts.async || opts.resume)');
    assert.ok(exportIdx > 0 && jobBranchIdx > 0);
    assert.ok(exportIdx < jobBranchIdx, 'REVIEW_UPSERT_PUBLISH 必须先于 async 分支导出');
  });

  test('复审 #3 P2：句柄已有活跃 pid 时 --async 复用，不再 fork', () => {
    const { spawn } = require('node:child_process');
    const sleeper = spawn('sleep', ['60'], { stdio: 'ignore', detached: true });
    sleeper.unref();
    try {
      seed('running');
      const h = JSON.parse(fs.readFileSync(jobPath2, 'utf8'));
      h.pid = sleeper.pid;
      fs.writeFileSync(jobPath2, JSON.stringify(h));
      const dir = path.join(root, '.loopx/tmp/fakebin2');
      fs.mkdirSync(dir, { recursive: true });
      createFakeBin(dir, 'gh', `case "$*" in
  *"repo view"*) echo "acme/demo" ;;
  *"isDraft"*) echo "false" ;;
  *"headRefOid"*) echo "${HEAD2}" ;;
  *) echo "[]" ;;
esac
`);
      createFakeBin(dir, 'loopx', `case "$*" in
  *--version*) echo "loopx 2.3.0" ;;
  *"pr-review --help"*) echo "--check-merge-readiness --check-result --print-policy-revision" ;;
  *) echo "{}" ;;
esac
`);
      const res = spawnSync(process.execPath, [BIN, 'review', '321', '--async'], {
        cwd: root, encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, LOOPX_TMP_DIR: path.join(root, '.loopx/tmp') },
      });
      assert.strictEqual(res.status, 0, res.stderr);
      assert.match(`${res.stdout}${res.stderr}`, /复用现有句柄|已有作业正在启动/);
    } finally {
      try { process.kill(sleeper.pid, 'SIGKILL'); } catch (_) { /* ignore */ }
      try { fs.rmSync(`${jobPath2.replace(/\.json$/, '.claim')}`, { force: true }); } catch (_) { /* ignore */ }
    }
  });
});

test('预算内慢推理 wait-out：不提前 SIGTERM，正常返回模型输出', async () => {
  const s = sandbox();
  try {
    writeAgent(s.bin, 'claude', { delayMs: 300, body: '{"slow":true}' });
    const started = Date.now();
    const result = await runReviewAgent('claude', 'p', 5000, s.runDir, '');
    const elapsed = Date.now() - started;
    assert.ok(!result.error, `unexpected error: ${result.error}`);
    assert.strictEqual(result.timed_out, undefined, '预算内的慢推理不得被标记超时');
    assert.strictEqual(result.signal, undefined, '预算内的慢推理不得被信号强杀');
    assert.match(result.stdout, /\{"slow":true\}/);
    assert.ok(elapsed >= 250, `应等待模型跑完，实际 ${elapsed}ms`);
  } finally {
    s.restore();
  }
});

test('预算耗尽才终止：ETIMEDOUT 诊断沿用既有预算语义', async () => {
  const s = sandbox();
  try {
    writeAgent(s.bin, 'claude', { delayMs: 5000, body: '' });
    const started = Date.now();
    const result = await runReviewAgent('claude', 'p', 120, s.runDir, '');
    const elapsed = Date.now() - started;
    assert.strictEqual(result.timed_out, true);
    assert.strictEqual(result.error_code, 'ETIMEDOUT');
    assert.strictEqual(result.signal, 'SIGTERM');
    assert.strictEqual(result.timeout_ms, 120);
    assert.match(result.error, /^exit null:/);
    assert.ok(elapsed < 3000, `预算 120ms 后应尽快终止，实际 ${elapsed}ms`);
  } finally {
    s.restore();
  }
});

test('预算语义回归：默认 600000，非法 REVIEW_TIMEOUT_MS 仍 Fail-Closed', () => {
  assert.strictEqual(TIMEOUT_MS, 600000);
  assert.strictEqual(BUDGET_MS, TIMEOUT_MS, 'REVIEW_TIMEOUT_MS 未设置时预算即默认 600000');
  const run = (env) => spawnSync(process.execPath, ['-e', 'require(process.argv[1])', SRC], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  const bad = run({ REVIEW_TIMEOUT_MS: 'not-a-number' });
  assert.notStrictEqual(bad.status, 0, '非法 REVIEW_TIMEOUT_MS 必须非零退出');
  assert.match(String(bad.stderr || ''), /FAIL-CLOSED.*REVIEW_TIMEOUT_MS/);
  const ok = run({ REVIEW_TIMEOUT_MS: '120000' });
  assert.strictEqual(ok.status, 0, String(ok.stderr || ''));
});

test('runStageWithState 走真实异步执行器：心跳与 wait_out 日志并存', async () => {
  const s = sandbox();
  try {
    writeAgent(s.bin, 'claude', { delayMs: 220, body: OK_JSON });
    const r = await runStageWithState({
      repoRoot: s.dir,
      pr: 154,
      stage: 'stage1',
      prompt: 'compact prompt',
      agentBin: 'claude',
      runDir: s.runDir,
      diffText: '',
      selection: { env: {} },
      headOid: HEAD,
      timeoutMs: 5000,
      backoffBaseMs: 1,
      heartbeatIntervalMs: 40,
    });
    assert.strictEqual(r.ok, true, `stage failed: ${r.error}`);
    assert.strictEqual(r.attempt, 1);
    const state = readStageState(s.dir, 154, 'stage1');
    assert.strictEqual(state.status, 'ok');
    assert.strictEqual(fs.readFileSync(state.output_path, 'utf8'), OK_JSON);
    const log = fs.readFileSync(pipelineLogPath(s.dir, 154), 'utf8');
    assert.match(log, /heartbeat stage=stage1 attempt=1 elapsed_ms=\d+/, '等待期间应由心跳子进程持续留痕');
    assert.match(log, /event=wait_out .*heartbeat_interval_ms=40 .*outcome=ok/, '慢推理 wait-out 必须留日志');
  } finally {
    s.restore();
  }
});
