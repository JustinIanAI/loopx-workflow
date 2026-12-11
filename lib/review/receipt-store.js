'use strict';
/**
 * receipt-store — 四门禁收据发现/投影与反伪造（ADR-0027 / ADR-0031 / ADR-0033 D6）。
 *
 *   - 本地 scoped 收据优先，其次 canonical 主仓与 linked worktree；
 *   - 显式 `--receipt-file` 仅限 `.loopx/state/`；
 *   - 显式与自动发现双轨都用 `git ls-files --error-unmatch` 拒绝 Git 索引内的伪造收据。
 */
const fs = require('node:fs');
const path = require('node:path');
const { sh } = require('./shell');
const { buildValidationMatrix } = require('../workflows/evidence-builder');
const { resolveRepoRoot } = require('../paths');
const { appendPipelineLog } = require('./state-kernel');

let GATES_CACHE = null;

function isolatedGateEnv(baseEnv = process.env, opts = {}) {
  const clean = { ...baseEnv };
  delete clean.REVIEW_SHORTCIRCUIT;
  delete clean.REVIEW_DEBOUNCE_SECONDS;
  delete clean.REVIEW_UPSERT_PUBLISH;
  delete clean.REVIEW_BACKOFF_BASE_MS;
  delete clean.REVIEW_MAX_RETRIES;
  // bin/loopx-flow exports these for its own run directory. gates() spawns
  // `npm test`; inheriting them points issue-8 at a foreign sandbox and caps
  // the review verdict on a false failure.
  delete clean.LOOPX_TMP_DIR;
  delete clean.LOOPX_KEEP_TMP;
  delete clean.REVIEW_MODEL;
  delete clean.REVIEW_REASONING_EFFORT;
  // macOS has no C.UTF-8 locale; bash prints a setlocale warning to stderr
  // that pollutes JSON parsed by gate tests. Normalize to a valid locale.
  if ((opts.platform || process.platform) === 'darwin') {
    for (const k of ['LC_ALL', 'LANG', 'LC_CTYPE']) {
      if (clean[k] === 'C.UTF-8') clean[k] = 'en_US.UTF-8';
    }
  }
  return clean;
}

// 复用 `loopx-flow check` 刚跑出的四大门禁实测，但只在记录里的 head 与被审
// headRefOid 完全一致时才采信；否则整体返回 null，由调用方标 unverified，
// 不拿旧结果冒充新提交，也不在审查 worker 重跑全量套件。
function projectRecordedGates(record, reviewedHead) {
  if (!record || typeof record !== 'object') return null;
  if (record.schema_version !== 'loopx_flow_gate_results_v0') return null;
  if (record.ok === false) return null;
  const head = String(record.head || '').trim().toLowerCase();
  const target = String(reviewedHead || '').trim().toLowerCase();
  if (!head || !target || head !== target) return null;
  const out = {};
  for (const g of record.gates || []) {
    if (!g || typeof g.name !== 'string' || !g.name) continue;
    if (g.status === 'passed' && g.exit_code === 0) out[g.name] = 'PASSED';
    else if (g.status === 'failed' && typeof g.exit_code === 'number' && Number.isFinite(g.exit_code)) {
      out[g.name] = `FAILED (exit ${g.exit_code})`;
    } else {
      out[g.name] = 'NOT_RUN';
    }
  }
  return Object.keys(out).length ? out : null;
}

function gateResultsScopeName(scope) {
  return String(scope || '').replace(/[^A-Za-z0-9._-]/g, '_');
}

function gateReceiptFilesInStateDir(stateDir, scopeName) {
  const ordered = [];
  if (scopeName) ordered.push(path.join(stateDir, `gate-results-${scopeName}.json`));
  let names = [];
  try { names = fs.readdirSync(stateDir); } catch (_) { names = []; }
  for (const name of names.filter(n => /^gate-results-.+\.json$/.test(n)).sort()) {
    const full = path.join(stateDir, name);
    if (!ordered.includes(full)) ordered.push(full);
  }
  ordered.push(path.join(stateDir, 'gate-results.json'));
  return ordered;
}

// 跨 worktree 收据发现（ADR-0027）：独立审查 worktree 的 `.loopx/registry.json` 与
// canonical 主仓共享；作者在另一个 worktree 跑出的 gate-results 必须能被找到，
// 否则「0 代码问题」会被误封顶 REQUEST_CHANGES。
// 解析顺序：本 worktree → git-common-dir 指向的 canonical 主仓 → 所有已登记 linked worktree。
function gitObjectExists(repoRoot, oid) {
  if (!oid) return false;
  const r = sh('git', ['-C', repoRoot, 'cat-file', '-e', `${String(oid)}^{commit}`], 15000);
  return Boolean(r && r.status === 0);
}

function resolveReviewReceiptRoots(repoRoot) {
  const roots = [];
  const add = (candidate) => {
    if (!candidate) return;
    let abs;
    try { abs = path.resolve(candidate); } catch (_) { return; }
    if (!roots.includes(abs)) roots.push(abs);
  };
  add(repoRoot);
  const common = sh('git', ['-C', repoRoot, 'rev-parse', '--git-common-dir'], 15000);
  if (common.status === 0) {
    const raw = String(common.stdout || '').trim();
    if (raw) {
      const abs = path.isAbsolute(raw) ? raw : path.resolve(repoRoot, raw);
      // canonical 主仓根 = `.git` 的父目录；bare/其它布局退回 common dir 自身。
      if (path.basename(abs) === '.git') add(path.dirname(abs));
      else add(abs);
    }
  }
  const worktrees = sh('git', ['-C', repoRoot, 'worktree', 'list', '--porcelain'], 15000);
  if (worktrees.status === 0) {
    for (const line of String(worktrees.stdout || '').split('\n')) {
      if (line.startsWith('worktree ')) add(line.slice('worktree '.length).trim());
    }
  }
  return roots;
}

function canonicalFsPath(file) {
  try { return fs.realpathSync(file); } catch (_) {
    try { return path.resolve(file); } catch (_e) { return String(file); }
  }
}

function pathWithinRoots(file, roots) {
  const abs = canonicalFsPath(file);
  return roots.some((root) => {
    const base = canonicalFsPath(root);
    const rel = path.relative(base, abs);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

// F1：显式 --receipt-file 只允许落在仓库/已登记 worktree 的 `.loopx/state/` 内。
// 运行时收据目录不是源码树，作者不能借 `--receipt-file` 指向仓库任意文件。
function receiptFileWithinStateDir(file, roots) {
  const abs = canonicalFsPath(file);
  return roots.some((root) => {
    const stateDir = path.join(canonicalFsPath(root), '.loopx', 'state');
    const rel = path.relative(stateDir, abs);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

// F1：拒绝任何被 git 跟踪的收据文件，防止作者提交伪造 gate-results JSON 绕过门禁。
// `git ls-files --error-unmatch` 命中 index 即视为已跟踪（含 `git add -f` 的忽略文件）。
// 注意：这里校验的是「路径是否属于 Git 索引」，不是「内容是否允许被跟踪」。
function isGitTrackedPath(file, roots) {
  const abs = canonicalFsPath(file);
  for (const root of roots) {
    const base = canonicalFsPath(root);
    const rel = path.relative(base, abs);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const r = sh('git', ['-C', base, 'ls-files', '--error-unmatch', '--', rel], 15000);
    if (r && r.status === 0) return true;
  }
  return false;
}

// 读取同 head 的 gate-results 收据并投影为四门禁结果。
// P2-5 / ADR-0033 D6：
//   - 返回 `{ projected, source_file }`，来源写入 validation_matrix 证据；
//   - 显式 --receipt-file 只在仓库或已登记 worktree 路径内采信；
//   - 按「显式 > 本地 scoped > 其它 worktree」分层收敛冲突；
//     无关 worktree 的残缺收据不得毒化本地 scoped 收据。
function readReviewGateReceipt(repoRoot, reviewedHead, scope, opts) {
  const scopeName = gateResultsScopeName(scope);
  const explicitFiles = Array.isArray(opts && opts.receiptFiles)
    ? opts.receiptFiles.filter(f => typeof f === 'string' && f.trim())
    : [];
  let roots = [];
  try { roots = resolveReviewReceiptRoots(repoRoot); } catch (_) { roots = [repoRoot]; }
  if (!roots.length) roots = [repoRoot];
  const rootSet = roots.map(r => path.resolve(r));
  const normalizedRepoRoot = (() => { try { return path.resolve(repoRoot); } catch (_) { return repoRoot; } })();

  const explicitOrdered = [];
  for (const raw of explicitFiles) {
    if (!pathWithinRoots(raw, rootSet)) {
      console.warn(`[WARN] 忽略仓库/已登记 worktree 之外的 --receipt-file：${raw}`);
      continue;
    }
    // F1：显式收据必须位于 `.loopx/state/`，且不得是 git 跟踪文件。
    if (!receiptFileWithinStateDir(raw, rootSet)) {
      console.warn(`[WARN] 忽略不在仓库/已登记 worktree 的 .loopx/state/ 内的 --receipt-file：${raw}`);
      continue;
    }
    let stat = null;
    try { stat = fs.statSync(raw); } catch (_) { stat = null; }
    if (!stat) continue;
    if (stat.isDirectory()) {
      for (const file of gateReceiptFilesInStateDir(raw, scopeName)) {
        const abs = path.resolve(file);
        if (isGitTrackedPath(abs, rootSet)) {
          console.warn(`[WARN] 拒绝 git 跟踪的伪造收据（--receipt-file 目录内）：${abs}`);
          continue;
        }
        if (!explicitOrdered.includes(abs)) explicitOrdered.push(abs);
      }
    } else {
      const abs = path.resolve(raw);
      if (isGitTrackedPath(abs, rootSet)) {
        console.warn(`[WARN] 拒绝 git 跟踪的伪造收据（--receipt-file）：${abs}`);
        continue;
      }
      if (!explicitOrdered.includes(abs)) explicitOrdered.push(abs);
    }
  }

  const localScoped = scopeName
    ? path.resolve(path.join(normalizedRepoRoot, '.loopx', 'state', `gate-results-${scopeName}.json`))
    : null;
  // P3：自动发现（本地 + 跨 worktree）同样必须拒绝被 git 跟踪的伪造收据，
  // 否则作者只要提交一份 gate-results*.json 就能绕过四门禁。
  const rejectTrackedReceipt = (file, label) => {
    if (!isGitTrackedPath(file, rootSet)) return false;
    console.warn(`[WARN] 拒绝 git 跟踪的伪造收据（${label}）：${file}`);
    return true;
  };
  const localOrdered = gateReceiptFilesInStateDir(path.join(normalizedRepoRoot, '.loopx', 'state'), scopeName)
    .map(file => path.resolve(file))
    .filter(file => !rejectTrackedReceipt(file, '本地自动发现'));
  const otherOrdered = [];
  for (const root of rootSet) {
    if (root === normalizedRepoRoot) continue;
    for (const file of gateReceiptFilesInStateDir(path.join(root, '.loopx', 'state'), scopeName)) {
      const abs = path.resolve(file);
      if (rejectTrackedReceipt(abs, '跨 worktree 自动发现')) continue;
      if (!otherOrdered.includes(abs)) otherOrdered.push(abs);
    }
  }

  const projectionSignature = (p) => JSON.stringify(Object.keys(p).sort().map(k => [k, p[k]]));
  const resolveTier = (files) => {
    const matches = [];
    for (const file of [...new Set(files)]) {
      let record = null;
      try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { record = null; }
      const projected = projectRecordedGates(record, reviewedHead);
      if (projected) matches.push({ file, projected });
    }
    if (!matches.length) return null;
    const signatures = new Set(matches.map(m => projectionSignature(m.projected)));
    // 同一层级内签名冲突 -> fail-closed（不猜哪份是对的）。
    if (signatures.size > 1) return { conflict: true };
    const preferred = localScoped ? matches.find(m => m.file === localScoped) : null;
    const chosen = preferred || matches[0];
    return { projected: chosen.projected, source_file: chosen.file };
  };

  for (const tier of [explicitOrdered, localOrdered, otherOrdered]) {
    const result = resolveTier(tier);
    if (!result) continue;
    if (result.conflict) return null;
    return result;
  }
  return null;
}

function incompleteHostObservation(autoEvidence) {
  const items = autoEvidence && autoEvidence.validation_matrix && autoEvidence.validation_matrix.items;
  if (!Array.isArray(items)) return null;
  return items.find(it => it && it.host_observation_incomplete) || null;
}

function refuseIncompleteHostObservation(autoEvidence, repoRoot, pr, headOid) {
  const hit = incompleteHostObservation(autoEvidence);
  if (!hit) return;
  const errorClass = hit.host_observation_error_class || 'HOST_INCOMPLETE';
  appendPipelineLog(repoRoot, pr,
    `stage=evidence event=failed error_class=${errorClass} detail="${String(hit.command_or_check || '').replace(/"/g, "'")} @ ${headOid}" retryable=false`);
  console.error(`[NOT_VERIFIED] 主机观测未完成 (${errorClass})，拒绝发布：${hit.command_or_check} @ ${headOid}`);
  process.exit(1);
}

function recordedGates(file, repoRoot) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const r = sh('git', ['-C', repoRoot, 'rev-parse', 'HEAD']);
    const head = r.status === 0 ? String(r.stdout || '').trim() : '';
    if (!d.head || !head || d.head !== head) return null;
    const out = {};
    for (const g of d.gates || []) {
      out[g.name] = g.status === 'passed' ? 'PASSED' : `FAILED (${g.status})`;
    }
    return Object.keys(out).length ? out : null;
  } catch (e) {
    return null;
  }
}

function gates(opts = {}) {
  if (!opts.noCache && GATES_CACHE) return GATES_CACHE;
  const bin = process.env.AUTHENTIC_REVIEW_GATES_BIN || 'npm';
  const names = ['typecheck', 'lint', 'build', 'test'];
  const out = {};
  const gateEnv = isolatedGateEnv(opts.env || process.env);
  for (const g of names) {
    // `npm test` 在本仓库已稳定超过 5 分钟；test 门禁单独放宽到 10 分钟，
    // 其余门禁维持 5 分钟。超时会被记录为 exit null（假失败），不能作为证据。
    const r = sh(bin, ['run', g], g === 'test' ? 600000 : 300000, gateEnv);
    out[g] = r.status === 0 ? 'PASSED' : `FAILED (exit ${r.status})`;
  }
  if (!opts.noCache) GATES_CACHE = out;
  return out;
}

// P0（G2 锚定纠偏）：仅当本地 HEAD 与审查目标精确 headRefOid 一致时才允许本地四门禁实测；
// 否则跳过本地实测（保留远端 CI 证据），validation 行保持 unverified（宁缺毋假）。
function localGateAnchor(repoRoot, headOid) {
  const r = sh('git', ['-C', repoRoot, 'rev-parse', 'HEAD']);
  const localHead = r.status === 0 ? String(r.stdout || '').trim() : '';
  const target = String(headOid || '').trim();
  return { match: Boolean(localHead && target && localHead === target), localHead, headOid: target };
}

// 跳过本地门禁时的 validation 行。空 gates 经 parseGateOutcome 落成 ran=false，
// 写 unverified/NOT_RUN 而不是 failed，避免把「没跑」谎报成「跑了但失败」。
function buildSkippedValidation(headOid, remoteChecks) {
  return buildValidationMatrix({}, { headOid, remoteChecks });
}

module.exports = {
  isolatedGateEnv,
  projectRecordedGates,
  gateResultsScopeName,
  gateReceiptFilesInStateDir,
  gitObjectExists,
  resolveReviewReceiptRoots,
  canonicalFsPath,
  pathWithinRoots,
  receiptFileWithinStateDir,
  isGitTrackedPath,
  readReviewGateReceipt,
  incompleteHostObservation,
  refuseIncompleteHostObservation,
  recordedGates,
  gates,
  localGateAnchor,
  buildSkippedValidation,
};
