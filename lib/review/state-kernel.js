'use strict';
/**
 * state-kernel — 阶段状态 / 心跳 / 可接续 / owner.lock 与 Salvage 内核。
 *
 * 严格移植 `#193@ef2316b` 的可靠性不变量（ADR-0033 D7 / ADR-0017 D2/D3）：
 *   - POSIX `tmp + linkSync` 单胜者 owner.lock，`owner.lock.reclaim.lock` 独占回收；
 *   - 跨进程总尝试 / 总时间上限与剩余额度裁剪；
 *   - 按阶段完整可核验件 Salvage（stage1 三件、stage2 非空 evidence）。
 *
 * P3-8：遗留 `owner.lock.reclaim.lock` 若持有者 PID 已死或超过 10s 宽限，
 * 允许安全回收，避免单次崩溃永久禁用锁所有权。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const {
  BUDGET_MS,
  resolveRetryBudgetMs,
  MAX_TOTAL_ATTEMPTS,
  resolveMaxTotalMs,
} = require('./budget');
const { resolveTmpDir } = require('../paths');
const { runReviewAgent } = require('./model-runner');

const STAGE_STATE_SCHEMA = 'loopx_flow_review_stage_state_v1';
// 单阶段在**一次进程内**的最大尝试次数（含首次）。超时类失败才重试；
// 结构类失败（CLI 缺失 / stdin 超限 / 截断）一次即终。
const MAX_STAGE_ATTEMPTS = 3;
const RETRY_BACKOFF_BASE_MS = 2000;
const RETRY_BACKOFF_CAP_MS = 30000;
const HEARTBEAT_INTERVAL_MS = 15000;
const OWNER_LOCK_SCHEMA = 'loopx_flow_review_owner_lock_v1';
const OWNER_LOCK_DEFAULT_EMPTY_GRACE_MS = 5000;
const RECLAIM_STALE_GRACE_MS = 10000;

function reviewStateDir(repoRoot, pr) {
  // 并发隔离：同一 PR 的多进程必须落在不同子目录，避免 stage*.state.json 与 attempt 输出互相覆盖。
  // 同进程内两次调用视为同一运行（可接续），不同进程（不同 pid）落不同目录（隔离）。
  // 跨进程续跑（Stage B P0）：runStageWithState 先调用 reviewStateDirForResume——
  // 它按本 PR 的 stage 状态文件发现上一轮中断留下的候选目录并 memo 锁定到它，
  // 新进程不再创建新子目录，避免 "pid 新目录里永远读不到旧状态"。
  const key = `${repoRoot || ''}|${pr}`;
  if (!Object.prototype.hasOwnProperty.call(reviewStateDir, '_memo')) {
    Object.defineProperty(reviewStateDir, '_memo', { value: Object.create(null), writable: true, enumerable: false, configurable: true });
  }
  const memo = /** @type {any} */ (reviewStateDir)._memo && typeof (/** @type {any} */ (reviewStateDir))._memo === 'object'
    ? (/** @type {any} */ (reviewStateDir))._memo
    : null;
  if (memo && memo[key]) return memo[key];
  const base = path.join(resolveTmpDir(repoRoot), `review-pr${pr}`);
  const suffix = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(base, suffix);
  fs.mkdirSync(dir, { recursive: true });
  if (memo) memo[key] = dir;
  return dir;
}

function resumeMemo(repoRoot, pr) {
  if (!Object.prototype.hasOwnProperty.call(reviewStateDir, '_memo')) {
    Object.defineProperty(reviewStateDir, '_memo', { value: Object.create(null), writable: true, enumerable: false, configurable: true });
  }
  return /** @type {any} */ (reviewStateDir)._memo && typeof (/** @type {any} */ (reviewStateDir))._memo === 'object'
    ? (/** @type {any} */ (reviewStateDir))._memo
    : null;
}

function pidIsAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    // EPERM 说明进程存在但无权限发信号：仍视为存活，不能接管。
    return Boolean(err && err.code === 'EPERM');
  }
}

// 跨进程发现：本 PR 父目录下，挑选包含 stage 状态文件、且按 mtime 最新的候选子目录。
// 进程崩溃/中断时，每轮都会把 attempts_total 带_forward —— 正是依赖这个可发现的目录。
function discoverPriorStateDir(repoRoot, pr) {
  const base = path.join(resolveTmpDir(repoRoot), `review-pr${pr}`);
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch (_) { return null; }
  let best = null;
  let bestMtime = -1;
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(base, ent.name);
    try {
      const files = fs.readdirSync(dir);
      const hasState = files.some((f) => f.endsWith('.state.json'));
      if (!hasState) continue;
      // #110：活进程持有的目录不接管、不删除；写 resume_skipped 审计后跳过。
      const lock = readOwnerLock(dir);
      const lockPid = lock && Number(lock.pid);
      if (pidIsAlive(lockPid) && lockPid !== process.pid) {
        appendLogToStateDir(dir, `event=resume_skipped reason=live_owner pid=${lockPid} current_pid=${process.pid} dir=${dir}`);
        continue;
      }
      const m = fs.statSync(dir).mtimeMs;
      if (m > bestMtime) { bestMtime = m; best = dir; }
    } catch (_) { /* ignore */ }
  }
  return best;
}

function reviewStateDirForResume(repoRoot, pr) {
  // 供 runStageWithState 调用的入口：优先复用跨进程发现的上一轮目录；
  // 无则返回 null，调用方按新运行处理（创建新目录）。
  const key = `${repoRoot || ''}|${pr}`;
  const memo = resumeMemo(repoRoot, pr);
  if (memo && memo[key]) return memo[key];
  const dir = discoverPriorStateDir(repoRoot, pr);
  if (dir && memo) memo[key] = dir;
  return dir;
}

function stageStatePath(repoRoot, pr, stage) {
  return path.join(reviewStateDir(repoRoot, pr), `${stage}.state.json`);
}

function pipelineLogPath(repoRoot, pr) {
  return path.join(reviewStateDir(repoRoot, pr), 'pipeline.log');
}

// 观测面写入失败必须显式告警，但不得反过来阻断审查主流程。
function appendPipelineLog(repoRoot, pr, line) {
  try {
    const p = pipelineLogPath(repoRoot, pr);
    // #102：状态目录可能被并发清理/首次创建失败后重试 —— 写盘前统一兜底 mkdir。
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch (err) {
    console.error(`[i] 观测面写入失败（pipeline.log）: ${err && err.message ? err.message : String(err)}`);
  }
}

// 向指定状态目录追加审计行（用于被跳过的候选目录；不接管、不删除活进程目录）。
function appendLogToStateDir(stateDir, line) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.appendFileSync(path.join(stateDir, 'pipeline.log'), `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch (_) { /* 审计日志尽力而为 */ }
}

function ownerLockPath(stateDir) {
  return path.join(stateDir, 'owner.lock');
}

function readOwnerLock(stateDir, lockPath = ownerLockPath(stateDir)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

// P2-A：空/损坏 owner.lock 的宽限期。`openSync('wx')` 后到写完内容之间存在空文件窗口，
// 此时另一个进程会把它误判为陈旧锁。宽限期内一律视为「活进程正在写入」，严禁接管。
function ownerLockEmptyGraceMs() {
  const raw = Number(process.env.LOOPX_OWNER_LOCK_EMPTY_GRACE_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : OWNER_LOCK_DEFAULT_EMPTY_GRACE_MS;
}

function ownerLockAgeMs(lockPath) {
  try {
    const stat = fs.statSync(lockPath);
    return Math.max(0, Date.now() - stat.mtimeMs);
  } catch (_) {
    return null;
  }
}

// 空文件/不可解析且未超过宽限期 => 活进程写入中，不能接管。
function ownerLockInWriteWindow(stateDir, lockPath = ownerLockPath(stateDir)) {
  const age = ownerLockAgeMs(lockPath);
  if (age === null) return false;
  return age < ownerLockEmptyGraceMs();
}

// P3-8：读 reclaim.lock 的 {pid, started_at}。解析失败返回 null（空/损坏）。
function readReclaimLock(reclaimLock) {
  return readOwnerLock('', reclaimLock);
}

// P3-8：遗留 reclaim.lock 的安全回收判定。
//   - 解析出活进程（非本进程）=> 不可回收；
//   - 空/损坏且仍在宽限期内 => 视为活进程写入中，不可回收；
//   - 解析出已死 PID，或文件年龄超过 RECLAIM_STALE_GRACE_MS => 可回收。
function reclaimLockIsStale(reclaimLock) {
  const age = ownerLockAgeMs(reclaimLock);
  if (age === null) return false;
  const record = readReclaimLock(reclaimLock);
  if (record) {
    const holder = Number(record.pid);
    if (pidIsAlive(holder) && holder !== process.pid) return false;
    return !pidIsAlive(holder) || holder === process.pid || age >= RECLAIM_STALE_GRACE_MS;
  }
  return age >= RECLAIM_STALE_GRACE_MS;
}

/**
 * 原子认领状态目录所有权（POSIX 单胜者协议）。
 *
 * P2-A：旧实现用 `openSync('wx')` 直接写 owner.lock，存在两个竞态：
 *   ① 创建后、写内容前的空 owner.lock 会被并发进程 JSON.parse 成 null 并当陈旧锁抢占；
 *   ② 两个竞争者都判定锁陈旧并各自 `renameSync` 覆盖，双方回读前都返回 ok:true（双主）。
 * 新协议：
 *   1. 先把完整 JSON 写入独立临时文件（落盘即非空），再 `linkSync(tmp, owner.lock)`
 *      原子创建锁——目标已存在时 link 失败，不存在空文件窗口；
 *   2. EEXIST 后读取 owner.lock：活进程（pid 存活且非本进程）或仍在宽限期的空/损坏文件
 *      一律返回 `{ ok:false, reason:'live_owner' }`，调用方退回独立目录；
 *   3. 确认陈旧后，用 `linkSync(reclaimTmp, owner.lock.reclaim.lock)` 抢占唯一回收权；
 *      EEXIST 说明另一个竞争者正在回收：若持有者已死/超宽限则可安全回收（P3-8），
 *      否则返回 `{ ok:false, reason:'reclaim_race' }`；
 *   4. 拿到回收权后再次读取 owner.lock 确认仍是原陈旧锁，才 unlink + link 安装新锁，
 *      回读校验 pid + claim_id 后才宣称成功。
 *
 * @param {string} stateDir
 * @param {number} [pid]
 * @param {{headOid?: string|null, lockPath?: string, record?: Record<string, any>, previous?: any}} [meta]
 */
function claimOwnerLock(stateDir, pid = process.pid, meta = {}) {
  fs.mkdirSync(stateDir, { recursive: true });
  const lock = meta.lockPath || ownerLockPath(stateDir);
  const reclaimLock = `${lock}.reclaim.lock`;
  const now = new Date().toISOString();
  // F2 / ADR-0033 D7：每次认领写入唯一 claim_id，使并发替换陈旧锁后可回读识别胜者。
  const claimId = `${pid}-${crypto.randomBytes(8).toString('hex')}`;
  // ADR-0017 D4 / ADR-0033 D7：锁内容必须可审计进程身份与锚定 head。
  const body = JSON.stringify({
    ...meta.record,
    schema_version: (meta.record && meta.record.schema_version) || OWNER_LOCK_SCHEMA,
    pid,
    claim_id: claimId,
    host: os.hostname(),
    started_at: (meta.record && meta.record.started_at) || now,
    acquired_at: now,
    head_oid: meta && meta.headOid ? String(meta.headOid) : null,
  });
  const tmp = `${lock}.${pid}.${claimId}.tmp`;
  const reclaimTmp = `${lock}.${pid}.${claimId}.reclaim.tmp`;
  // 先把完整载荷落到独立临时文件：发布到 owner.lock 的那一刻内容必然非空。
  fs.writeFileSync(tmp, body, 'utf8');
  try {
    try {
      fs.linkSync(tmp, lock);
      return { ok: true, path: lock, pid, claim_id: claimId };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
    }

    const prev = readOwnerLock(stateDir, lock);
    const prevPid = prev && Number(prev.pid);
    if (prev && pidIsAlive(prevPid) && (prevPid !== pid || meta.record)) {
      return { ok: false, path: lock, owner: prevPid, alive: true, reason: 'live_owner' };
    }
    if (!prev && ownerLockInWriteWindow(stateDir, lock)) {
      // 空/损坏文件仍在宽限期内：极可能是活进程刚创建、尚未写完，严禁接管。
      return { ok: false, path: lock, alive: true, reason: 'live_owner' };
    }

    // 确认为陈旧锁：用独立的回收互斥锁抢占唯一回收权，保证只有 1 个胜者。
    fs.writeFileSync(reclaimTmp, body, 'utf8');
    let reclaimedStaleReclaim = false;
    try {
      fs.linkSync(reclaimTmp, reclaimLock);
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      // P3-8：回收锁持有者崩溃后遗留的锁必须可自愈，否则单次崩溃永久禁用锁所有权。
      if (!reclaimLockIsStale(reclaimLock)) {
        return { ok: false, path: lock, lost_race: true, reason: 'reclaim_race' };
      }
      try { fs.unlinkSync(reclaimLock); } catch (_) { /* 并发清理尽力而为 */ }
      try {
        fs.linkSync(reclaimTmp, reclaimLock);
        reclaimedStaleReclaim = true;
      } catch (err2) {
        if (err2 && err2.code === 'EEXIST') {
          return { ok: false, path: lock, lost_race: true, reason: 'reclaim_race' };
        }
        throw err2;
      }
    }
    try {
      // 抢到回收权后必须再次确认 owner.lock 仍是陈旧锁（未被活进程接管）。
      const current = readOwnerLock(stateDir, lock);
      const currentPid = current && Number(current.pid);
      if (current && pidIsAlive(currentPid) && (currentPid !== pid || meta.record)) {
        return { ok: false, path: lock, owner: currentPid, alive: true, reason: 'live_owner' };
      }
      if (!current && ownerLockInWriteWindow(stateDir, lock)) {
        return { ok: false, path: lock, alive: true, reason: 'live_owner' };
      }
      if (meta.record && JSON.stringify(current) !== JSON.stringify(meta.previous)) {
        return { ok: false, path: lock, reason: 'record_changed' };
      }
      try { fs.unlinkSync(lock); } catch (_) { /* 可能已被并发清理 */ }
      try {
        fs.linkSync(tmp, lock);
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          // 窗口期内另一个进程抢先发布了新锁：输掉竞态，退回独立目录。
          return { ok: false, path: lock, lost_race: true, reason: 'race_lost' };
        }
        throw err;
      }
      const settled = readOwnerLock(stateDir, lock);
      if (!settled
          || Number(settled.pid) !== Number(pid)
          || String(settled.claim_id || '') !== claimId) {
        return {
          ok: false,
          path: lock,
          lost_race: true,
          reason: 'race_lost',
          owner: settled ? Number(settled.pid) : undefined,
          alive: settled ? pidIsAlive(Number(settled.pid)) : false,
        };
      }
      return {
        ok: true,
        path: lock,
        pid,
        claim_id: claimId,
        replaced_stale: Boolean(prevPid && !pidIsAlive(prevPid)),
        ...(reclaimedStaleReclaim ? { recovered_stale_reclaim_lock: true } : {}),
      };
    } finally {
      try { fs.unlinkSync(reclaimLock); } catch (_) { /* 回收权释放尽力而为 */ }
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) { /* 临时文件清理尽力而为 */ }
    try { fs.unlinkSync(reclaimTmp); } catch (_) { /* 临时文件清理尽力而为 */ }
  }
}

// 隔离目录分配：不接管活进程目录，也不删除它；只新建自己的 pid 子目录。
function allocateIsolatedStateDir(repoRoot, pr) {
  const base = path.join(resolveTmpDir(repoRoot), `review-pr${pr}`);
  const dir = path.join(base, `${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  const memo = resumeMemo(repoRoot, pr);
  if (memo) memo[`${repoRoot || ''}|${pr}`] = dir;
  return dir;
}

function readStageState(repoRoot, pr, stage) {
  try {
    const p = stageStatePath(repoRoot, pr, stage);
    if (!fs.existsSync(p)) return null;
    const s = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!s || s.schema_version !== STAGE_STATE_SCHEMA) return null;
    return s;
  } catch (_) {
    return null;
  }
}

function writeStageState(repoRoot, pr, stage, patch) {
  const prev = readStageState(repoRoot, pr, stage) || {};
  const next = {
    ...prev,
    ...patch,
    schema_version: STAGE_STATE_SCHEMA,
    pr,
    stage,
    updated_at: new Date().toISOString(),
  };
  const p = stageStatePath(repoRoot, pr, stage);
  const tmp = `${p}.tmp-${process.pid}`;
  // #102：状态目录可能尚未创建或被并发清理，写盘前统一兜底 mkdir。
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  return next;
}

// 心跳子进程：spawnSync 会阻塞事件循环，宿主无法在主进程里发心跳，
// 因此用 detached 子进程按固定间隔追加 heartbeat 行；parent 结束时由 stop 文件 + kill 收尾。
function startStageHeartbeat(repoRoot, pr, stage, attempt, startedMs, intervalMs) {
  if (!(Number(intervalMs) > 0)) return null;
  const log = pipelineLogPath(repoRoot, pr);
  const stop = path.join(reviewStateDir(repoRoot, pr), `.heartbeat-${stage}-${attempt}-${process.pid}.stop`);
  const script = [
    "const fs=require('fs');",
    'const [log,stop,stage,attempt,started,interval]=process.argv.slice(1);',
    'const t=setInterval(()=>{',
    'if(fs.existsSync(stop)){clearInterval(t);process.exit(0);}',
    "try{fs.appendFileSync(log,new Date().toISOString()+' heartbeat stage='+stage+' attempt='+attempt+' elapsed_ms='+(Date.now()-Number(started))+'\\n');}catch(e){process.exit(0);}",
    '},Number(interval));',
    // 注意：绝不能 unref 定时器，否则子进程会立刻退出，心跳形同虚设；生命周期由 stop 文件/kill 收尾。
  ].join('');
  let child = null;
  try {
    child = spawn(process.execPath, ['-e', script, log, stop, stage, String(attempt), String(startedMs), String(intervalMs)], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  } catch (_) {
    child = null;
  }
  return { child, stop };
}

function stopStageHeartbeat(handle) {
  if (!handle) return;
  try { fs.writeFileSync(handle.stop, '', 'utf8'); } catch (_) { /* ignore */ }
  if (handle.child) {
    try { handle.child.kill('SIGTERM'); } catch (_) { /* ignore */ }
  }
  try { fs.rmSync(handle.stop, { force: true }); } catch (_) { /* ignore */ }
}

// 单次失败归类：只把"预算耗尽"视为可重试，其余一律结构性失败。
function classifyStageFailure(run) {
  if (!run) return 'OTHER';
  if (run.timed_out || run.error_code === 'ETIMEDOUT') return 'ETIMEDOUT';
  return 'OTHER';
}

function formatStageError(run, budgetMs, attempt, maxAttempts) {
  if (run && (run.timed_out || run.error_code === 'ETIMEDOUT')) {
    return `ETIMEDOUT after ${budgetMs}ms (attempt ${attempt}/${maxAttempts}, signal=${run.signal || 'SIGTERM'})`;
  }
  return run && run.error ? run.error : 'unknown stage failure';
}

// 部分输出挽救：被杀进程的 -o 文件通常为空；只有能解析出当前阶段**全部可核验件**才接受，
// 否则如实记录路径与字节数，绝不把半截内容当结果（#100）。
//
// 可核验件定义（ADR-0017 D3 / ADR-0033 D4）：
//   - stage1 / cross-validate：review_body（非空）+ verdict（非空）+ declaration（可解析）。
//   - stage2：evidence（非空 plain object）。
// 缺任一即拒绝 salvage，按结构失败 fail-closed。
function hasModelDeclaration(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  const declaration = parsed.declaration;
  if (declaration && typeof declaration === 'object' && !Array.isArray(declaration)) {
    if (Object.keys(declaration).some(key => {
      const value = declaration[key];
      return typeof value === 'string' ? value.trim().length > 0 : value != null;
    })) return true;
  }
  const reviewer = parsed.reviewer;
  if (reviewer && typeof reviewer === 'object' && !Array.isArray(reviewer)) {
    if (Object.keys(reviewer).some(key => {
      const value = reviewer[key];
      return typeof value === 'string' ? value.trim().length > 0 : value != null;
    })) return true;
  }
  // 兼容：Reviewer 行本身即声明（含 source=<declaration_source>）。
  const body = typeof parsed.review_body === 'string' ? parsed.review_body : '';
  return /^Reviewer:\s*model_agent\b[^\n]*\bsource=[A-Za-z_]+/m.test(body);
}

function salvageCompleteness(stage, parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (stage === 'stage2') {
    const ev = parsed.evidence;
    if (!ev || typeof ev !== 'object' || Array.isArray(ev) || Object.keys(ev).length === 0) return null;
    return { scope: ['evidence'], evidence_keys: Object.keys(ev) };
  }
  const body = typeof parsed.review_body === 'string' && parsed.review_body.trim().length > 0;
  const verdict = typeof parsed.verdict === 'string' && parsed.verdict.trim().length > 0;
  const declaration = hasModelDeclaration(parsed);
  if (!body || !verdict || !declaration) return null;
  const scope = ['review_body', 'verdict', 'declaration'];
  return { scope, evidence_keys: null };
}

function readPartialStageOutput(run, stage = 'stage1') {
  const candidates = [];
  if (run && run.tmp_msg) candidates.push(run.tmp_msg);
  let text = '';
  let file = null;
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        const t = fs.readFileSync(c, 'utf8');
        if (t && t.trim()) { text = t; file = c; break; }
      }
    } catch (_) { /* ignore */ }
  }
  if (!text && run && run.stdout && String(run.stdout).trim()) text = String(run.stdout);
  const bytes = Buffer.byteLength(text || '');
  if (bytes > 0) {
    let parsed = null;
    try { parsed = extractJson(text); } catch (_) { parsed = null; }
    const complete = salvageCompleteness(stage, parsed);
    if (complete) {
      return { path: file, bytes, salvaged: true, text, scope: complete.scope, evidence_keys: complete.evidence_keys };
    }
  }
  return { path: file, bytes, salvaged: false, text: '', scope: [], evidence_keys: null };
}

// 局部 JSON 提取（救援路径只依赖此最小解析，避免与策略模块耦合）。
function extractJson(text) {
  if (!text) return null;
  const fence = text.match(/```json\s*([\s\S]*?)```/);
  const candidates = [];
  if (fence) candidates.push(fence[1]);
  const brace = text.match(/\{[\s\S]*\}/);
  if (brace) candidates.push(brace[0]);
  for (const c of candidates) {
    try { return JSON.parse(c); } catch (_) { /* try next */ }
  }
  return null;
}

/**
 * 带阶段状态、心跳、超时重试与可接续的模型阶段执行器。
 * 返回：{ ok:true, stdout, resumed|salvaged, attempt, elapsed_ms }
 *   或 { ok:false, error_class, error, unavailable|stdinRejected|truncated?, attempts }
 */
async function runStageWithState(options) {
  const {
    repoRoot,
    pr,
    stage,
    prompt,
    agentBin,
    runDir,
    diffText,
    selection,
    headOid,
    timeoutMs,
    maxAttempts = MAX_STAGE_ATTEMPTS,
    backoffBaseMs = RETRY_BACKOFF_BASE_MS,
    heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
    force = false,
    runFn,
  } = options || {};
  // runFn 仅作为单测注入点（默认就是真实的 runReviewAgent），生产调用方不传。
  const execStage = typeof runFn === 'function' ? runFn : runReviewAgent;
  const promptSha = crypto.createHash('sha256').update(String(prompt || ''), 'utf8').digest('hex');
  const budgetMs = timeoutMs || BUDGET_MS;
  // 身份哈希：headOid + prompt + agentBin + selection(model/effort)；更换模型或强度即视为不同身份，强制重跑。
  const selectionCanonical = {
    model: selection ? (selection.model || '') : '',
    reasoningEffort: selection ? (selection.reasoningEffort || '') : '',
  };
  const identityHash = crypto.createHash('sha256')
    .update(`${headOid}\n${agentBin || ''}\n${promptSha}\n${selectionCanonical.model}\n${selectionCanonical.reasoningEffort}`, 'utf8')
    .digest('hex');
  // 跨进程续跑（P0）：新进程先在父目录下发现上一轮未成功轮次的候选目录并锁定，
  // 使 readStageState 能读到它；无可续轮次才创建新的 pid 子目录。
  const resumedFromPrior = reviewStateDirForResume(repoRoot, pr);
  let stateDir = resumedFromPrior || reviewStateDir(repoRoot, pr);
  // #102：目录可能已被并发清理；后续 writeStageState / attempt 写盘前统一兜底。
  fs.mkdirSync(stateDir, { recursive: true });
  // #110：原子认领 owner.lock。活进程目录不接管；竞争失败时退回独立目录。
  const owner = claimOwnerLock(stateDir, process.pid, { headOid });
  if (!owner.ok) {
    appendLogToStateDir(stateDir,
      `stage=${stage} event=resume_skipped reason=${owner.lost_race ? 'stale_race_lost' : 'live_owner'} pid=${owner.owner || '-'} current_pid=${process.pid} dir=${stateDir} action=allocate_isolated_dir`);
    stateDir = allocateIsolatedStateDir(repoRoot, pr);
    claimOwnerLock(stateDir, process.pid, { headOid });
  }
  const prior = readStageState(repoRoot, pr, stage);
  const sameIdentity = Boolean(prior)
    && prior.head_oid === headOid
    && prior.prompt_sha256 === promptSha
    && (prior.agent_bin || null) === (agentBin || null)
    && (prior.selection_hash || null) === identityHash;

  if (prior && !sameIdentity) {
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} event=state_discard reason=head_or_prompt_changed prev_head=${prior.head_oid || '-'} head=${headOid} prev_prompt_sha256=${String(prior.prompt_sha256 || '').slice(0, 12)} prompt_sha256=${promptSha.slice(0, 12)}`);
  }

  // 可接续：同 head + 同 prompt 且上一轮已成功 -> 直接复用已保存输出，不再花预算重跑模型。
  if (sameIdentity && !force && prior.status === 'ok' && prior.output_path) {
    try {
      const saved = fs.readFileSync(prior.output_path, 'utf8');
      if (saved && saved.trim()) {
        writeStageState(repoRoot, pr, stage, {
          status: 'ok',
          resumed: true,
          elapsed_ms: 0,
          output_bytes: Buffer.byteLength(saved),
        });
        appendPipelineLog(repoRoot, pr,
          `stage=${stage} event=resume action=skip_model_call trigger=state_ok_same_prompt_head head=${headOid} prompt_sha256=${promptSha} attempt=${prior.attempt} elapsed_ms=0 output=${prior.output_path} output_bytes=${Buffer.byteLength(saved)}`);
        return { ok: true, stdout: saved, resumed: true, attempt: prior.attempt, elapsed_ms: 0 };
      }
    } catch (_) { /* 输出文件读不到 -> 走重跑 */ }
  }

  const carriedAttempts = sameIdentity ? Number(prior.attempts_total || 0) : 0;
  const carriedElapsedMs = sameIdentity ? Number(prior.elapsed_total_ms || 0) : 0;
  const totalAttemptsCap = MAX_TOTAL_ATTEMPTS;
  const totalMsCap = resolveMaxTotalMs(budgetMs);
  if (sameIdentity && prior.status !== 'ok') {
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} event=resume action=retry_incomplete_previous trigger=previous_stage_status_${prior.status} prev_error_class=${prior.error_class || '-'} attempts_total=${carriedAttempts} elapsed_total_ms=${carriedElapsedMs}`);
  }
  // 跨进程总尝试上限（ADR-0017 D2）：carriedAttempts 已达上限时不再启动新尝试。
  if (sameIdentity && carriedAttempts >= totalAttemptsCap) {
    const detail = `total attempt budget exhausted (carried_attempts=${carriedAttempts}, cap=${totalAttemptsCap})`;
    writeStageState(repoRoot, pr, stage, { status: 'failed', error_class: 'OTHER', error_detail: detail, elapsed_total_ms: carriedElapsedMs });
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} event=total_attempts_exhausted carried_attempts=${carriedAttempts} cap=${totalAttemptsCap} reason=no_remaining_attempts`);
    return {
      ok: false,
      error_class: 'OTHER',
      error: detail,
      attempts: 0,
      total_attempts_exhausted: true,
      total_attempts_cap: totalAttemptsCap,
      carried_attempts: carriedAttempts,
    };
  }
  // 跨进程总时间预算（ADR-0017 D2）：累计耗时已达上限时 fail-closed。
  if (sameIdentity && carriedElapsedMs >= totalMsCap) {
    const detail = `total time budget exhausted (carried_elapsed_ms=${carriedElapsedMs}, cap=${totalMsCap})`;
    writeStageState(repoRoot, pr, stage, { status: 'failed', error_class: 'OTHER', error_detail: detail, elapsed_total_ms: carriedElapsedMs });
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} event=total_time_exhausted carried_elapsed_ms=${carriedElapsedMs} cap=${totalMsCap} reason=no_remaining_total_time`);
    return {
      ok: false,
      error_class: 'OTHER',
      error: detail,
      attempts: 0,
      total_time_exhausted: true,
      total_time_cap_ms: totalMsCap,
      carried_elapsed_ms: carriedElapsedMs,
    };
  }

  let lastFailure = null;
  let attemptsUsed = 0;
  let retryBudgetExhausted = false;
  let totalAttemptsExhausted = false;
  let totalTimeExhausted = false;
  const retryBudgetMs = resolveRetryBudgetMs(budgetMs);
  const stageStartedMs = Date.now();
  // #105 / #120：每一轮的超时按「剩余总预算」裁剪，绝不默认再吃满一个 budgetMs。
  let attemptBudgetMs = budgetMs;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attemptsUsed = attempt;
    // 跨进程总尝试上限：carriedAttempts + 本轮序号不得超过 cap。
    const totalAttemptNo = carriedAttempts + attempt;
    if (totalAttemptNo > totalAttemptsCap) {
      totalAttemptsExhausted = true;
      appendPipelineLog(repoRoot, pr,
        `stage=${stage} attempt=${attempt} event=total_attempts_exhausted carried_attempts=${carriedAttempts} total_attempt_no=${totalAttemptNo} cap=${totalAttemptsCap} reason=no_remaining_attempts`);
      break;
    }
    if (attempt > 1) {
      const left = retryBudgetMs - (Date.now() - stageStartedMs);
      if (left <= 0) {
        retryBudgetExhausted = true;
        appendPipelineLog(repoRoot, pr,
          `stage=${stage} attempt=${attempt} event=retry_budget_exhausted elapsed_total_ms=${Date.now() - stageStartedMs} retry_budget_ms=${retryBudgetMs} reason=no_remaining_budget_before_attempt`);
        break;
      }
      attemptBudgetMs = Math.min(attemptBudgetMs, left);
    }
    // 跨进程总时间预算：累计耗时触顶即停机，不再吃下一轮。
    const elapsedSoFar = carriedElapsedMs + (Date.now() - stageStartedMs);
    if (elapsedSoFar >= totalMsCap) {
      totalTimeExhausted = true;
      appendPipelineLog(repoRoot, pr,
        `stage=${stage} attempt=${attempt} event=total_time_exhausted elapsed_total_ms=${elapsedSoFar} cap=${totalMsCap} reason=no_remaining_total_time`);
      break;
    }
    attemptBudgetMs = Math.min(attemptBudgetMs, totalMsCap - elapsedSoFar);
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const outputPath = path.join(stateDir, `${stage}.attempt${attempt}.out.txt`);
    writeStageState(repoRoot, pr, stage, {
      head_oid: headOid,
      selection_hash: identityHash,
      selection_model: selectionCanonical.model,
      selection_reasoning_effort: selectionCanonical.reasoningEffort,
      started_at: startedAt,
      prompt_sha256: promptSha,
      attempt,
      attempts_total: carriedAttempts + attempt,
      elapsed_total_ms: carriedElapsedMs + (Date.now() - stageStartedMs),
      status: 'running',
      elapsed_ms: 0,
      error_class: null,
      error_detail: null,
      output_path: outputPath,
      output_bytes: 0,
      partial_output_path: null,
      partial_output_bytes: 0,
      timeout_ms: attemptBudgetMs,
      deadline_at: new Date(startedMs + attemptBudgetMs).toISOString(),
      agent_bin: agentBin,
      resumed: sameIdentity,
    });
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} attempt=${attempt} event=start head=${headOid} prompt_sha256=${promptSha} timeout_ms=${attemptBudgetMs} deadline_at=${new Date(startedMs + attemptBudgetMs).toISOString()}`);

    const hb = startStageHeartbeat(repoRoot, pr, stage, attempt, startedMs, heartbeatIntervalMs);
    let run;
    try {
      const maybePromise = execStage(agentBin, prompt, attemptBudgetMs, runDir, diffText, selection);
      run = maybePromise && typeof maybePromise.then === 'function' ? await maybePromise : maybePromise;
    } finally {
      stopStageHeartbeat(hb);
    }
    const elapsed = Date.now() - startedMs;
    if (Number(heartbeatIntervalMs) > 0 && elapsed >= Number(heartbeatIntervalMs)) {
      // wait-out 证据：慢推理在既有预算内被等待完成（或按预算终止），
      // 同窗口内心跳行可证明等待期间调用方事件循环未被阻塞。
      appendPipelineLog(repoRoot, pr,
        `stage=${stage} attempt=${attempt} event=wait_out elapsed_ms=${elapsed} heartbeat_interval_ms=${heartbeatIntervalMs} timeout_ms=${attemptBudgetMs} outcome=${(run && (run.error || run.timed_out)) ? 'failed' : 'ok'}`);
    }

    if (run.unavailable) {
      const detail = `${agentBin} CLI unavailable on PATH`;
      writeStageState(repoRoot, pr, stage, { status: 'failed', elapsed_ms: elapsed, error_class: 'OTHER', error_detail: detail });
      appendPipelineLog(repoRoot, pr, `stage=${stage} attempt=${attempt} event=failed error_class=OTHER detail="${detail}" retryable=false elapsed_ms=${elapsed}`);
      return { ok: false, unavailable: true, error_class: 'OTHER', error: detail, attempts: attempt };
    }
    if (run.stdinRejected) {
      writeStageState(repoRoot, pr, stage, { status: 'failed', elapsed_ms: elapsed, error_class: 'OTHER', error_detail: run.error });
      appendPipelineLog(repoRoot, pr, `stage=${stage} attempt=${attempt} event=failed error_class=OTHER detail="stdin rejected: ${String(run.error || '').slice(0, 200)}" retryable=false elapsed_ms=${elapsed}`);
      return { ok: false, stdinRejected: true, error_class: 'OTHER', error: run.error, attempts: attempt };
    }
    if (run.truncated) {
      writeStageState(repoRoot, pr, stage, { status: 'failed', elapsed_ms: elapsed, error_class: 'TRUNCATED', error_detail: run.error });
      appendPipelineLog(repoRoot, pr, `stage=${stage} attempt=${attempt} event=failed error_class=TRUNCATED detail="${String(run.error || '').slice(0, 200)}" retryable=false elapsed_ms=${elapsed}`);
      return { ok: false, truncated: true, error_class: 'TRUNCATED', error: run.error, attempts: attempt };
    }

    if (!run.error) {
      const out = String(run.stdout || '');
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, out, 'utf8');
      writeStageState(repoRoot, pr, stage, {
        status: 'ok',
        elapsed_ms: elapsed,
        elapsed_total_ms: carriedElapsedMs + elapsed,
        error_class: null,
        error_detail: null,
        output_path: outputPath,
        output_bytes: Buffer.byteLength(out),
      });
      appendPipelineLog(repoRoot, pr,
        `stage=${stage} attempt=${attempt} event=ok elapsed_ms=${elapsed} output=${outputPath} output_bytes=${Buffer.byteLength(out)}`);
      return { ok: true, stdout: out, attempt, elapsed_ms: elapsed };
    }

    const errorClass = classifyStageFailure(run);
    const partial = readPartialStageOutput(run, stage);
    const detail = formatStageError(run, attemptBudgetMs, attempt, maxAttempts);
    lastFailure = { error_class: errorClass, error: detail, attempts: attempt };

    writeStageState(repoRoot, pr, stage, {
      status: 'failed',
      elapsed_ms: elapsed,
      error_class: errorClass,
      error_detail: `raw=${String(run.error || '').slice(0, 300)} signal=${run.signal || '-'} status=${run.status === undefined ? '-' : String(run.status)}`,
      output_path: outputPath,
      output_bytes: partial.bytes,
      partial_output_path: partial.path,
      partial_output_bytes: partial.bytes,
    });
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} attempt=${attempt} event=failed error_class=${errorClass} elapsed_ms=${elapsed} detail="${detail}" raw_error="${String(run.error || '').slice(0, 200)}" signal=${run.signal || '-'} timeout_ms=${attemptBudgetMs} partial_output=${partial.path || '-'} partial_bytes=${partial.bytes}`);

    if (partial.salvaged) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, partial.text, 'utf8');
      writeStageState(repoRoot, pr, stage, {
        status: 'ok',
        salvage: true,
        salvage_scope: partial.scope,
        elapsed_ms: elapsed,
        elapsed_total_ms: carriedElapsedMs + elapsed,
        output_path: outputPath,
        output_bytes: Buffer.byteLength(partial.text),
      });
      appendPipelineLog(repoRoot, pr,
        `stage=${stage} attempt=${attempt} event=salvage action=accept_partial_output trigger=${errorClass} why=complete_verifiable_artifacts_recovered scope=${partial.scope.join('+')} elapsed_ms=${elapsed} partial_output=${partial.path || '-'} partial_bytes=${partial.bytes}`);
      return {
        ok: true,
        stdout: partial.text,
        salvaged: true,
        salvage_scope: partial.scope,
        salvage_bytes: partial.bytes,
        error_class: errorClass,
        attempt,
        elapsed_ms: elapsed,
      };
    }

    if (errorClass !== 'ETIMEDOUT' || attempt >= maxAttempts) break;

    // 总预算闸门（#105 / #120）：按**剩余额度**判定是否还允许下一轮，
    // 并按 Math.min(budgetMs, remaining) 裁剪下一轮超时。
    // 旧实现用 `elapsedTotal + budgetMs > retryBudgetMs`，把「下一轮能否跑满」
    // 误当成「是否允许再来一轮」，剩余 1ms 也会被停机。
    const elapsedTotal = Date.now() - stageStartedMs;
    const remaining = retryBudgetMs - elapsedTotal;
    if (remaining <= 0) {
      retryBudgetExhausted = true;
      writeStageState(repoRoot, pr, stage, { status: 'failed', error_class: errorClass, error_detail: detail, elapsed_ms: elapsed });
      appendPipelineLog(repoRoot, pr,
        `stage=${stage} attempt=${attempt} event=retry_budget_exhausted elapsed_total_ms=${elapsedTotal} retry_budget_ms=${retryBudgetMs} remaining_ms=${remaining} reason=no_remaining_budget`);
      break;
    }
    attemptBudgetMs = Math.min(budgetMs, remaining);

    const backoff = Math.min(backoffBaseMs * Math.pow(2, attempt - 1), RETRY_BACKOFF_CAP_MS);
    writeStageState(repoRoot, pr, stage, {
      status: 'retried',
      error_class: errorClass,
      error_detail: detail,
      elapsed_ms: elapsed,
    });
    appendPipelineLog(repoRoot, pr,
      `stage=${stage} attempt=${attempt} event=retry trigger=${errorClass} before_status=failed after_status=retrying next_attempt=${attempt + 1} backoff_ms=${backoff} next_budget_ms=${attemptBudgetMs} remaining_ms=${remaining} elapsed_ms=${elapsed}`);
    if (backoff > 0) await new Promise((resolve) => setTimeout(resolve, backoff));
  }

  return {
    ok: false,
    error_class: lastFailure ? lastFailure.error_class : 'OTHER',
    error: lastFailure ? lastFailure.error : 'unknown stage failure',
    attempts: attemptsUsed,
    retry_budget_exhausted: retryBudgetExhausted,
    retry_budget_ms: retryBudgetMs,
    ...(totalAttemptsExhausted ? { total_attempts_exhausted: true, total_attempts_cap: totalAttemptsCap } : {}),
    ...(totalTimeExhausted ? { total_time_exhausted: true, total_time_cap_ms: totalMsCap } : {}),
  };
}

module.exports = {
  STAGE_STATE_SCHEMA,
  MAX_STAGE_ATTEMPTS,
  RETRY_BACKOFF_BASE_MS,
  RETRY_BACKOFF_CAP_MS,
  HEARTBEAT_INTERVAL_MS,
  OWNER_LOCK_SCHEMA,
  OWNER_LOCK_DEFAULT_EMPTY_GRACE_MS,
  RECLAIM_STALE_GRACE_MS,
  reviewStateDir,
  reviewStateDirForResume,
  discoverPriorStateDir,
  stageStatePath,
  pipelineLogPath,
  appendPipelineLog,
  appendLogToStateDir,
  pidIsAlive,
  ownerLockPath,
  readOwnerLock,
  ownerLockEmptyGraceMs,
  ownerLockAgeMs,
  ownerLockInWriteWindow,
  readReclaimLock,
  reclaimLockIsStale,
  claimOwnerLock,
  allocateIsolatedStateDir,
  readStageState,
  writeStageState,
  startStageHeartbeat,
  stopStageHeartbeat,
  classifyStageFailure,
  formatStageError,
  hasModelDeclaration,
  salvageCompleteness,
  readPartialStageOutput,
  runStageWithState,
};
