// @ts-check
'use strict';

/**
 * Async review job handle manager (`lib/workflows/review-job.js`, ADR-0028).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

/**
 * @param {string} jobPath
 * @param {string} state
 * @param {string} phase
 * @param {number | string} pr
 * @param {string} head
 * @param {string} logFile
 * @param {string} [extraJson]
 * @param {boolean} [force]
 */
function writeJob(jobPath, state, phase, pr, head, logFile, extraJson, force) {
  const now = new Date().toISOString();
  /** @type {Record<string, any>} */
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch (_) {}
  /** @type {Record<string, any>} */
  let extra = {};
  if (extraJson) {
    extra = JSON.parse(extraJson);
  }
  const h = {
    schema_version: 'loopx_flow_review_job_v1',
    pr: Number(pr),
    head_oid: String(head || '').toLowerCase(),
    state,
    phase,
    pid: prev.pid || null,
    started_at: prev.started_at || now,
    updated_at: now,
    resumable: Boolean(prev.resumable),
    resume_from: prev.resume_from || null,
    log_file: logFile,
    stage_state_dir: prev.stage_state_dir || null,
    artifact: prev.artifact || null,
    last_error: prev.last_error || null,
    ...prev,
    ...extra,
  };
  h.schema_version = 'loopx_flow_review_job_v1';
  h.updated_at = now;
  h.state = state;
  h.phase = phase;
  const TERMINAL = new Set(['published', 'failed']);
  if (!force && prev.state && (TERMINAL.has(prev.state) || (prev.state === 'running' && h.state === 'queued'))) {
    h.state = prev.state;
    h.phase = prev.phase || h.phase;
  }
  fs.mkdirSync(path.dirname(jobPath), { recursive: true });
  const tmp = `${jobPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(h, null, 2) + '\n');
  fs.renameSync(tmp, jobPath);
}

/**
 * @param {string} jobPath
 * @param {number | string} pidVal
 */
function setJobPid(jobPath, pidVal) {
  /** @type {any} */
  let h = null;
  try { h = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch (_) { return; }
  if (!h) return;
  const pid = Number(pidVal);
  h.pid = Number.isFinite(pid) && pid > 0 ? pid : null;
  h.updated_at = new Date().toISOString();
  const tmp = `${jobPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(h, null, 2) + '\n');
  fs.renameSync(tmp, jobPath);
}

/**
 * @param {string} jobPath
 * @param {number} ownerPid
 * @returns {{ ok: boolean, owner?: string }}
 */
function claimJob(jobPath, ownerPid) {
  const claimPath = jobPath.replace(/\.json$/, '.claim');
  const now = Date.now();
  fs.mkdirSync(path.dirname(claimPath), { recursive: true });
  let cur = null;
  try { cur = JSON.parse(fs.readFileSync(claimPath, 'utf8')); } catch (_) {}
  if (cur && Number(cur.pid) > 0) {
    let alive = true;
    try { process.kill(Number(cur.pid), 0); } catch (_) { alive = false; }
    const started = Date.parse(cur.started_at || '');
    const fresh = Number.isFinite(started) && (now - started) / 1000 < 3600;
    if (alive && fresh) return { ok: false, owner: String(cur.pid) };
    try { fs.unlinkSync(claimPath); } catch (_) {}
  }
  try {
    const body = JSON.stringify({ pid: ownerPid, started_at: new Date(now).toISOString(), nonce: crypto.randomBytes(4).toString('hex') });
    const fd = fs.openSync(claimPath, 'wx');
    fs.writeSync(fd, body);
    fs.closeSync(fd);
    return { ok: true };
  } catch (_) {
    return { ok: false, owner: 'busy' };
  }
}

/** @param {string} jobPath */
function releaseClaim(jobPath) {
  try { fs.unlinkSync(jobPath.replace(/\.json$/, '.claim')); } catch (_) {}
}

/** @param {string} jobPath */
function alivePid(jobPath) {
  let h = null;
  try { h = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch (_) { return ''; }
  if (!h || !h.pid || Number(h.pid) <= 0) return '';
  if (h.state !== 'queued' && h.state !== 'running') return '';
  try { process.kill(Number(h.pid), 0); } catch (_) { return ''; }
  return String(h.pid);
}

/**
 * @param {string} jobsDir
 * @param {string | number} pr
 */
function findJob(jobsDir, pr) {
  /** @type {{ p: string, key: string } | null} */
  let best = null;
  try {
    for (const f of fs.readdirSync(jobsDir)) {
      if (!f.startsWith(`review-${pr}@`) || !f.endsWith('.json')) continue;
      const p = path.join(jobsDir, f);
      let st;
      try { st = fs.statSync(p); } catch (_) { continue; }
      /** @type {Record<string, any>} */
      let d = {};
      try { d = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) {}
      const key = `${d.updated_at || ''}|${st.mtimeMs}`;
      if (!best || key > best.key) best = { p, key };
    }
  } catch (_) {}
  return best ? best.p : '';
}

/**
 * @param {string} repoRoot
 * @param {string | number} pr
 * @param {string} jobPath
 * @returns {number}
 */
function printJobStatus(repoRoot, pr, jobPath) {
  const out = (/** @type {string} */ s) => process.stdout.write(`${s}\n`);
  if (!jobPath) {
    process.stderr.write(`[-] [FAIL-CLOSED] 未找到 PR #${pr} 的作业句柄（.loopx/jobs/review-${pr}@<head10>.json）\n`);
    return 1;
  }
  /** @type {any} */
  let h = null;
  try { h = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch (_) {}
  if (!h) {
    process.stderr.write(`[-] [FAIL-CLOSED] 作业句柄不可解析: ${jobPath}\n`);
    return 1;
  }
  const stallSeconds = Number(process.env.REVIEW_JOB_STALL_SECONDS || 900) || 900;
  const updatedMs = Date.parse(h.updated_at || '');
  const stalled = h.state === 'running' && Number.isFinite(updatedMs) && (Date.now() - updatedMs) / 1000 > stallSeconds;
  out(`job: ${jobPath}`);
  out(`pr: ${h.pr}  head: ${h.head_oid || '-'}  state: ${h.state || '-'}  phase: ${h.phase || '-'}${stalled ? '  stalled (resumable)' : ''}`);
  out(`pid: ${h.pid == null ? '-' : h.pid}  started_at: ${h.started_at || '-'}  updated_at: ${h.updated_at || '-'}`);
  out(`resumable: ${Boolean(h.resumable)}  resume_from: ${h.resume_from || '-'}`);
  if (h.last_error) out(`last_error: ${h.last_error}`);
  const stageDir = h.stage_state_dir || '';
  if (stageDir) {
    /** @type {string[]} */
    let states = [];
    try { states = fs.readdirSync(stageDir).filter((f) => f.endsWith('.state.json')); } catch (_) {}
    for (const f of states) {
      /** @type {Record<string, any>} */
      let d = {};
      try { d = JSON.parse(fs.readFileSync(path.join(stageDir, f), 'utf8')); } catch (_) {}
      out(`stage: ${f.replace(/\.state\.json$/, '')}  status: ${d.status || '-'}  attempt: ${d.attempt == null ? '-' : d.attempt}  updated_at: ${d.updated_at || '-'}`);
    }
    try {
      const lines = fs.readFileSync(path.join(stageDir, 'pipeline.log'), 'utf8').trimEnd().split('\n').slice(-5);
      if (lines.length) out(`pipeline.log tail:\n  ${lines.join('\n  ')}`);
    } catch (_) {}
  }
  const markerPath = path.join(repoRoot, '.loopx', 'cache', 'reviews', `${pr}@${String(h.head_oid || '').toLowerCase()}.json`);
  let complete = false;
  if (h.head_oid && fs.existsSync(markerPath)) {
    try {
      const a = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      complete = a.schema_version === 'loopx_flow_review_cache_v1'
        && Boolean(a.native_check) && a.native_check.ok === true
        && Boolean(a.result_payload) && a.result_payload.schema_version === 'pull_request_review_result_v1';
    } catch (_) { complete = false; }
  }
  out(`completion_marker: ${markerPath}  complete: ${complete}`);
  return h.state === 'failed' ? 1 : 0;
}

/**
 * @param {string} logFile
 * @param {string} cwd
 * @param {string[]} cmd
 * @returns {number}
 */
function spawnDetached(logFile, cwd, cmd) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(cmd[0], cmd.slice(1), { cwd, detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  return child.pid || 0;
}

if (require.main === module) {
  const [sub, ...args] = process.argv.slice(2);
  if (sub === 'write') {
    const [jobPath, state, phase, pr, head, logFile, extraJson] = args;
    try {
      writeJob(jobPath, state, phase, pr, head, logFile, extraJson, process.env.REVIEW_JOB_FORCE === '1');
      process.exit(0);
    } catch (err) {
      process.stderr.write(`[FAIL-CLOSED] 非法 job extra: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  } else if (sub === 'set-pid') {
    setJobPid(args[0], args[1]);
    process.exit(0);
  } else if (sub === 'claim') {
    const res = claimJob(args[0], Number(args[1] || process.ppid));
    if (!res.ok) {
      process.stdout.write(res.owner || 'busy');
      process.exit(1);
    }
    process.exit(0);
  } else if (sub === 'release-claim') {
    releaseClaim(args[0]);
    process.exit(0);
  } else if (sub === 'alive-pid') {
    process.stdout.write(alivePid(args[0]));
    process.exit(0);
  } else if (sub === 'find') {
    process.stdout.write(findJob(args[0], args[1]));
    process.exit(0);
  } else if (sub === 'status') {
    process.exit(printJobStatus(args[0], args[1], args[2] || ''));
  } else if (sub === 'spawn') {
    const [logFile, cwd, ...cmd] = args;
    const pid = spawnDetached(logFile, cwd, cmd);
    process.stdout.write(`${pid}\n`);
    process.exit(0);
  } else {
    process.stderr.write(`review-job: unknown subcommand ${sub || ''}\n`);
    process.exit(2);
  }
}

module.exports = {
  writeJob,
  setJobPid,
  claimJob,
  releaseClaim,
  alivePid,
  findJob,
  printJobStatus,
  spawnDetached,
};
