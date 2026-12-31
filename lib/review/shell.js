'use strict';
/**
 * shell — 同步进程与节流原语（review 子模块共享）。
 *
 * 只封装 spawnSync 的固定选项（encoding/maxBuffer/timeout/stdin），
 * 不在这里做任何业务判定；调用方自行 fail-closed。
 */
const { spawnSync } = require('node:child_process'), { shAsync, runWithConcurrency } = require('./async-shell');

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [input]
 * @param {string} [cwd]
 */
function sh(bin, args, timeoutMs, env, input, cwd) {
  return spawnSync(bin, args, {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 120000,
    ...(env ? { env } : {}), ...(input !== undefined ? { input: String(input) } : {}), ...(cwd ? { cwd } : {}),
  });
}

/** 同步退避（Atomics.wait 不阻塞事件循环之外的线程语义，与改造前一致）。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

module.exports = { sh, sleepSync, shAsync, runWithConcurrency };
