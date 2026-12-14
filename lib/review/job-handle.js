'use strict';
/**
 * job-handle — 异步作业句柄（ADR-0028）。
 *
 * 句柄只聚合既有阶段状态，不复制第二套状态机；`stalled` 不持久化。
 * `markPublished()` 让成功/短路路径把句柄收敛到 published，退出兜底不会再误判 failed。
 */
const fs = require('node:fs');
const path = require('node:path');
const { resolveRepoRoot } = require('../paths');
const { REVIEW_CACHE_SCHEMA_V1 } = require('./cache-store');

function readJobHandle(jobPath) {
  try {
    return JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeJobHandle(jobPath, patch) {
  const prev = readJobHandle(jobPath) || {};
  const now = new Date().toISOString();
  const next = { ...prev, ...patch, updated_at: now };
  if (!next.schema_version) next.schema_version = 'loopx_flow_review_job_v1';
  if (!next.started_at) next.started_at = now;
  const tmp = `${jobPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, jobPath);
  return next;
}

function installJobHooks(jobPath) {
  global.__loopx_updateJobPhase = (phase, extra) => writeJobHandle(jobPath, { phase, ...(extra || {}) });
  global.__loopx_updateJobState = (patch) => writeJobHandle(jobPath, patch || {});
}

/**
 * worker 模式初始化：写 running 句柄 + 安装 exit 兜底（ADR-0028 决策 1/2）。
 * @param {{jobFile?:string}} o
 * @returns {{jobActive:boolean, jobPhase:(phase:string)=>void, jobPatch:(patch:any)=>void, markPublished:()=>void, exit:(code:number)=>never}}
 */
function initJobWorker(o) {
  let jobActive = false;
  let jobPublished = false;
  /** @type {(patch:any)=>void} */
  let jobPatch = () => {};
  const jobPhase = (phase) => {
    if (!jobActive) return;
    try { global.__loopx_updateJobPhase(phase); } catch (_) { /* 句柄写失败不阻断审查本身 */ }
  };
  const markPublished = () => { jobPublished = true; };
  if (!o || !o.jobFile) return { jobActive, jobPhase, jobPatch, markPublished, exit: (code) => process.exit(code) };
  jobActive = true;
  installJobHooks(o.jobFile);
  jobPatch = (patch) => {
    if (!jobActive) return;
    try { global.__loopx_updateJobState(patch); } catch (_) { /* 同上 */ }
  };
  try {
    writeJobHandle(o.jobFile, { state: 'running', pid: process.pid, phase: 'evidence', last_error: null });
  } catch (err) {
    console.error(`[BLOCKED] 无法写入作业句柄 ${o.jobFile}: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
  process.on('exit', (code) => {
    if (jobPublished) return;
    const patch = (p) => { try { writeJobHandle(o.jobFile, p); } catch (_) { /* 退出路径尽力而为 */ } };
    if (code === 0) {
      // 退出码 0 却未显式 publish：只有缓存完成标记三条成立才算成功
      // （幂等短路之外的提前返回），否则按未完成处理，避免把故障学成完成。
      const h = readJobHandle(o.jobFile) || {};
      const head = String(h.head_oid || '').toLowerCase();
      const marker = path.join(resolveRepoRoot(process.cwd()), '.loopx', 'cache', 'reviews', `${h.pr}@${head}.json`);
      let complete = false;
      try {
        const a = JSON.parse(fs.readFileSync(marker, 'utf8'));
        complete = a.schema_version === REVIEW_CACHE_SCHEMA_V1
          && Boolean(a.native_check) && a.native_check.ok === true
          && Boolean(a.result_payload) && a.result_payload.schema_version === 'pull_request_review_result_v1';
      } catch (_) { complete = false; }
      if (complete) {
        patch({ state: 'published', artifact: marker, last_error: null });
        return;
      }
    }
    patch({ state: 'failed', last_error: `worker exited with code ${code}` });
  });
  return { jobActive, jobPhase, jobPatch, markPublished, exit: (code) => process.exit(code) };
}

module.exports = {
  readJobHandle,
  writeJobHandle,
  installJobHooks,
  initJobWorker,
};
