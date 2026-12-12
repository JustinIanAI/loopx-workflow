'use strict';
/**
 * model-runner — 模型子进程执行与运行时选择（codex / claude）。
 *
 * 边界：只负责 argv 构造、stdin 紧凑性、子进程生命周期与截断检测；
 * 不解释审查语义、不发请求给 GitHub/LoopX、不决定发布。
 *
 * default-off：未显式传 `--model` / `--reasoning-effort` 且未设置对应环境变量时，
 * 不向 CLI 追加任何模型参数，与改造前的 argv 完全一致。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { findOnPath, resolveTmpDir } = require('../paths');
const { BUDGET_MS } = require('./budget');
const { assertCompactStdin, novelHostTruncation } = require('./prompt-builder');

// loopx 2.3.0 reasoning_effort.REASONING_EFFORTS。非法值 Fail-Closed，不静默降级。
const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const REASONING_EFFORT_SET = new Set(REASONING_EFFORTS);
const DECLARED_MODEL_PREFIXES = [/^agy-cli\//i, /^auto\//i, /^magpie\//i, /^provider:/i];

function failClosed(message) {
  const err = /** @type {any} */ (new Error(`[FAIL-CLOSED] ${message}`));
  err.failClosed = true;
  return err;
}

function assertPlainToken(value, label) {
  const s = String(value);
  if (s.trim() === '') throw failClosed(`${label} 为空，拒绝执行`);
  if (/[\u0000-\u001F\u007F]/.test(s) || /\s/.test(s)) {
    throw failClosed(`${label} 含换行、空白或控制字符，拒绝执行`);
  }
  return s.trim();
}

// CLI 显式值优先于环境变量；两者都缺省时返回 null，调用方不得追加参数（default-off）。
function resolveReviewRuntimeSelection(selection) {
  const input = selection || {};
  const env = input.env || process.env;
  const modelSource = Object.prototype.hasOwnProperty.call(input, 'model')
    ? input.model
    : (Object.prototype.hasOwnProperty.call(env, 'REVIEW_MODEL') ? env.REVIEW_MODEL : null);
  const effortSource = Object.prototype.hasOwnProperty.call(input, 'reasoningEffort')
    ? input.reasoningEffort
    : (Object.prototype.hasOwnProperty.call(env, 'REVIEW_REASONING_EFFORT') ? env.REVIEW_REASONING_EFFORT : null);
  const model = modelSource == null ? null : assertPlainToken(modelSource, '--model / REVIEW_MODEL');
  let reasoningEffort = null;
  if (effortSource != null) {
    reasoningEffort = assertPlainToken(effortSource, '--reasoning-effort / REVIEW_REASONING_EFFORT');
    if (!REASONING_EFFORT_SET.has(reasoningEffort)) {
      throw failClosed(`--reasoning-effort / REVIEW_REASONING_EFFORT 非法值 "${reasoningEffort}"，允许: ${REASONING_EFFORTS.join('|')}`);
    }
  }
  return { model, reasoningEffort };
}

// 发布用产品家族名。原始模型 ID 仍原样传给 CLI。剥离 router/gateway/协议前缀与 URL，
// 去掉 model@version 的版本限定，使 declared_model 通过 loopx REVIEWER_DECLARATION（禁止 / : @）。
function declaredModelFamily(value, fallback) {
  let s = String(value == null ? '' : value).trim();
  if (!s) s = String(fallback == null ? '' : fallback).trim();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  s = s.split(/[?#]/)[0].trim();
  for (let i = 0; i < 8; i += 1) {
    const next = DECLARED_MODEL_PREFIXES.reduce((acc, re) => acc.replace(re, ''), s).trim();
    if (next === s) break;
    s = next;
  }
  if (s.includes('/')) {
    const parts = s.split('/').filter(Boolean);
    s = parts.length ? parts[parts.length - 1] : s;
  }
  if (s.includes('@')) s = s.split('@')[0];
  s = s.replace(/[\u0000-\u001F\u007F]/g, '').replace(/[\/:@`]/g, '').trim();
  if (!s) {
    const fb = String(fallback == null ? '' : fallback).replace(/[\/:@`]/g, '').trim();
    return fb || 'codex';
  }
  return s;
}

// codex --add-dir 在 `codex exec --help` 中是可写附加目录，故不用它。
// 只读边界：`--sandbox read-only` + `-C <runDir>`。claude 仅开放 Read，并用 --add-dir 访问沙箱。
// selection 缺省时读取 REVIEW_MODEL / REVIEW_REASONING_EFFORT；都未设置则 argv 与历史默认完全一致。
function reviewAgentArgs(agentBin, runDir, tmpMsg, selection) {
  const { model, reasoningEffort } = resolveReviewRuntimeSelection(selection);
  if (String(agentBin || '').includes('claude')) {
    const args = ['-p', '--tools', 'Read', '--permission-mode', 'dontAsk'];
    if (runDir && runDir.dir) args.push('--add-dir', runDir.dir);
    if (model) args.push('--model', model);
    if (reasoningEffort) args.push('--effort', reasoningEffort);
    return args;
  }
  const args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral'];
  if (runDir && runDir.dir) args.push('-C', runDir.dir);
  if (model) args.push('-m', model);
  if (reasoningEffort) args.push('-c', `model_reasoning_effort=${reasoningEffort}`);
  if (tmpMsg) args.push('-o', tmpMsg);
  args.push('-');
  return args;
}

async function runReviewAgent(agentBin, prompt, timeoutMs, runDir, diffText, selection) {
  const resolvedBin = findOnPath(agentBin, process.env.PATH);
  if (!resolvedBin) return { unavailable: true };
  const compact = assertCompactStdin(prompt);
  if (!compact.ok) {
    return {
      stdinRejected: true,
      error: `inline stdin is ${compact.bytes} bytes, over the fail-closed limit ${compact.limit}`,
    };
  }
  // ADR-0013 / REQ-REVIEW-2: stdin 只送紧凑引导。codex 用 --sandbox read-only 与 -C runDir；
  // claude 只用 Read，并用 --add-dir 访问沙箱。禁止 --add-dir 加到 codex（该 flag 为可写目录）。
  let tmpMsg = null;
  if (!String(agentBin).includes('claude')) {
    if (runDir) {
      tmpMsg = runDir.file(`codex-review-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`);
    } else {
      const tmpRoot = resolveTmpDir();
      fs.mkdirSync(tmpRoot, { recursive: true });
      tmpMsg = path.join(tmpRoot, `codex-review-${process.pid}-${crypto.randomBytes(6).toString('hex')}.txt`);
    }
  }
  let args;
  try {
    args = reviewAgentArgs(agentBin, runDir, tmpMsg, selection);
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
  const budget = timeoutMs || BUDGET_MS;
  let child = null;
  let timeoutId = null;
  let timedOutFlag = false;
  try {
    const result = await new Promise((resolve, reject) => {
      let stdoutAcc = '';
      let stderrAcc = '';
      // 与改造前 spawnSync 的 maxBuffer 语义对齐：stdout/stderr 分别计数，
      // 超过 64MB 即视为输出溢出（ENOBUFS），不得当作成功。
      const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let overflow = false;
      try {
        child = spawn(resolvedBin, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        resolve({
          __spawn_error: true,
          error: e && e.message ? e.message : String(e),
        });
        return;
      }
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdoutBytes += Buffer.byteLength(chunk);
        if (stdoutBytes > MAX_OUTPUT_BYTES) { overflow = true; try { child.kill('SIGTERM'); } catch (_) { /* ignore */ } return; }
        stdoutAcc += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderrBytes += Buffer.byteLength(chunk);
        if (stderrBytes > MAX_OUTPUT_BYTES) { overflow = true; try { child.kill('SIGTERM'); } catch (_) { /* ignore */ } return; }
        stderrAcc += chunk;
      });
      // 单次收口：'error' 与 'close' 可能都触发，只有第一次 resolve 生效。
      let settled = false;
      const settle = (value) => {
        if (settled) return;
        settled = true;
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
        resolve(value);
      };
      let spawnError = null;
      child.on('error', (err) => {
        spawnError = err;
        // 进程根本没拉起时不会再有携带真实退出码的 close，按 spawn 失败收口。
        if (!child.pid) {
          settle({ __spawn_error: true, error: err && err.message ? err.message : String(err) });
        }
      });
      child.on('close', (code, signal) => {
        settle({
          status: code,
          signal: signal || null,
          stdout: stdoutAcc,
          stderr: stderrAcc,
          timedOut: timedOutFlag,
          overflow,
          spawnError: spawnError ? (spawnError.message || String(spawnError)) : null,
        });
      });
      // 子进程可能不读 stdin 就退出：EPIPE 不得升级为未捕获异常（Linux CI 实测）。
      child.stdin.on('error', () => { /* ignore */ });
      if (prompt != null) {
        try { child.stdin.write(String(prompt)); } catch (_) { /* ignore */ }
      }
      try { child.stdin.end(); } catch (_) { /* ignore */ }

      if (budget > 0) {
        timeoutId = setTimeout(() => {
          timedOutFlag = true;
          try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
          // Give grace then SIGKILL (best-effort)
          setTimeout(() => {
            try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
          }, 5000);
        }, budget);
      }
    });

    if (result.__spawn_error) {
      return { error: result.error };
    }

    // If timed out, set ETIMEDOUT compatible fields for upstream classifyStageFailure
    if (result.timedOut) {
      const rawStdout = result.stdout || '';
      const msgOut = (tmpMsg && fs.existsSync(tmpMsg)) ? fs.readFileSync(tmpMsg, 'utf8') : '';
      const stderr = result.stderr || '';
      const modelChannel = String(msgOut).trim() ? msgOut : rawStdout;
      return {
        error: `exit ${result.status}: ${(stderr || rawStdout || msgOut || '').slice(0, 300)}`,
        stdout: modelChannel,
        stderr,
        rawStdout,
        status: result.status,
        signal: result.signal || 'SIGTERM',
        error_code: 'ETIMEDOUT',
        timed_out: true,
        timeout_ms: budget,
        tmp_msg: tmpMsg || null,
      };
    }

    const rawStdout = result.stdout || '';
    const msgOut = (tmpMsg && fs.existsSync(tmpMsg)) ? fs.readFileSync(tmpMsg, 'utf8') : '';
    const stderr = result.stderr || '';
    const modelChannel = String(msgOut).trim() ? msgOut : rawStdout;
    const codex = !String(agentBin).includes('claude');
    const modelReady = result.status === 0 && String(modelChannel).trim().length > 0;
    const truncParts = [modelChannel];
    if (rawStdout && rawStdout !== modelChannel) truncParts.push(rawStdout);
    if (!(codex && modelReady)) truncParts.push(stderr);
    if (novelHostTruncation(diffText, ...truncParts)) {
      return { truncated: true, stdout: modelChannel, stderr, rawStdout, error: 'host truncation marker in model output' };
    }
    if (result.status !== 0 || result.overflow || result.spawnError) {
      const diag = result.overflow
        ? `${String(stderr || rawStdout || msgOut || '').slice(0, 120)} (maxBuffer exceeded 64MB)`
        : String(stderr || rawStdout || msgOut || result.spawnError || '');
      return {
        error: `exit ${result.status}: ${diag.slice(0, 300)}`,
        stdout: modelChannel,
        stderr,
        rawStdout,
        status: result.status,
        signal: result.signal || null,
        error_code: result.overflow ? 'ENOBUFS' : null,
        timed_out: false,
        timeout_ms: budget,
        tmp_msg: tmpMsg || null,
      };
    }
    return { stdout: modelChannel, stderr, rawStdout };
  } finally {
    if (timeoutId) { try { clearTimeout(timeoutId); } catch (_) {} }
    if (tmpMsg && !runDir) {
      try { fs.rmSync(tmpMsg, { force: true }); } catch (_) {}
    }
  }
}

module.exports = {
  REASONING_EFFORTS,
  REASONING_EFFORT_SET,
  DECLARED_MODEL_PREFIXES,
  failClosed,
  assertPlainToken,
  resolveReviewRuntimeSelection,
  declaredModelFamily,
  reviewAgentArgs,
  runReviewAgent,
};
