#!/usr/bin/env node
'use strict';

/**
 * lib/pr-program.js — ADR-0030 M3 多 PR Program 快照完整性与本地投影（REQ-PR-PROGRAM-1 / T20）
 *
 * 严格遵循 LoopX `loopx-pr-program` 的 `loopx_pr_program_snapshot_v0` 契约：
 *   1. 快照与 delta 本地缓存落盘于 `$REPO_ROOT/.loopx/cache/pr-program/<feature>/`（受 `.gitignore: .loopx/` 覆盖，严禁落 `.local/`）；
 *   2. 完整性硬门禁：仅当 `result_completeness.complete === true` 且前后 `result_completeness.scope` 归一化指纹一致时，
 *      才允许更新基线、推进监控 `result_hash` 或用于 `close <feature>` 放行；
 *   3. 不探测不存在的 `loopx pr-program` CLI 子命令；按需校验 `loopx-pr-program/scripts/diff_snapshot.py` 存在性。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const SNAPSHOT_SCHEMA = 'loopx_pr_program_snapshot_v0';
const VALID_COVERAGE = new Set(['none', 'partial', 'complete']);
const VALID_CR_STATES = new Set(['open', 'merged', 'closed', 'unknown']);
const FEATURE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function sha256Json(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    const items = value.map(canonicalize);
    // 无序过滤集合按 JSON 序列排序，确保 ["b","a"] 与 ["a","b"] 同指纹
    return items.sort((a, b) => {
      const sa = JSON.stringify(a);
      const sb = JSON.stringify(b);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function scopeFingerprint(scope) {
  return sha256Json(canonicalize(scope || {}));
}

function validateSnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return { ok: false, complete: false, scope_fingerprint: '', errors: ['快照必须是 JSON 对象'] };
  }
  if (snapshot.schema_version !== SNAPSHOT_SCHEMA) {
    errors.push(`schema_version 必须为 ${SNAPSHOT_SCHEMA}（实际: ${JSON.stringify(snapshot.schema_version)}）`);
  }
  if (typeof snapshot.program_id !== 'string' || !snapshot.program_id.trim()) {
    errors.push('缺少非空 program_id');
  }
  if (typeof snapshot.generated_at !== 'string' || !snapshot.generated_at.trim()) {
    errors.push('缺少 generated_at');
  }

  const rc = snapshot.result_completeness;
  let complete = false;
  let scopeFp = '';
  if (!rc || typeof rc !== 'object' || Array.isArray(rc)) {
    errors.push('缺少 result_completeness 对象');
  } else {
    if (typeof rc.complete !== 'boolean') {
      errors.push('result_completeness.complete 必须为布尔值');
    } else {
      complete = rc.complete;
    }
    const scope = rc.scope;
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
      errors.push('result_completeness.scope 必须为结构化对象');
    } else {
      for (const field of ['repositories', 'states', 'authors']) {
        if (!Array.isArray(scope[field])) {
          errors.push(`result_completeness.scope.${field} 必须为数组`);
        }
      }
      if (!scope.time_window || typeof scope.time_window !== 'object' || Array.isArray(scope.time_window)) {
        errors.push('result_completeness.scope.time_window 必须为对象');
      }
      scopeFp = scopeFingerprint(scope);
    }
  }

  if (!Array.isArray(snapshot.requirements)) {
    errors.push('requirements 必须为数组');
  } else {
    for (let i = 0; i < snapshot.requirements.length; i += 1) {
      const req = snapshot.requirements[i];
      if (!req || typeof req !== 'object') {
        errors.push(`requirements[${i}] 必须为对象`);
        continue;
      }
      if (typeof req.id !== 'string' || !req.id.trim()) errors.push(`requirements[${i}].id 缺失`);
      if (!VALID_COVERAGE.has(req.coverage)) {
        errors.push(`requirements[${i}].coverage 非法: ${JSON.stringify(req.coverage)}`);
      }
    }
  }

  if (!Array.isArray(snapshot.change_requests)) {
    errors.push('change_requests 必须为数组');
  } else {
    const seenRefs = new Set();
    for (let i = 0; i < snapshot.change_requests.length; i += 1) {
      const cr = snapshot.change_requests[i];
      if (!cr || typeof cr !== 'object') {
        errors.push(`change_requests[${i}] 必须为对象`);
        continue;
      }
      if (typeof cr.ref !== 'string' || !cr.ref.trim()) {
        errors.push(`change_requests[${i}].ref 缺失`);
      } else if (seenRefs.has(cr.ref)) {
        errors.push(`change_requests[].ref 重复: ${cr.ref}`);
      } else {
        seenRefs.add(cr.ref);
      }
      if (!VALID_CR_STATES.has(cr.state)) {
        errors.push(`change_requests[${i}].state 非法: ${JSON.stringify(cr.state)}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    complete,
    scope_fingerprint: scopeFp,
    errors,
  };
}

// 实质字段哈希：排除 observational 字段 generated_at / updated_at（snapshot-contract.md）
function materialProjection(snapshot) {
  const reqs = (snapshot.requirements || [])
    .map((r) => ({
      id: String(r.id || ''),
      title: String(r.title || ''),
      priority: String(r.priority || ''),
      coverage: String(r.coverage || ''),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const crs = (snapshot.change_requests || [])
    .map((c) => ({
      ref: String(c.ref || ''),
      title: String(c.title || ''),
      state: String(c.state || ''),
      draft: Boolean(c.draft),
      target_branch: String(c.target_branch || ''),
      head_sha: String(c.head_sha || ''),
      checks: String(c.checks || ''),
      review: String(c.review || ''),
      work_item: String(c.work_item || ''),
      theme: String(c.theme || ''),
      priority: String(c.priority || ''),
      requirement_ids: canonicalize(Array.isArray(c.requirement_ids) ? c.requirement_ids : []),
      depends_on: canonicalize(Array.isArray(c.depends_on) ? c.depends_on : []),
      supersedes: canonicalize(Array.isArray(c.supersedes) ? c.supersedes : []),
      description_digest: String(c.description_digest || ''),
      review_digest: String(c.review_digest || ''),
    }))
    .sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));

  return {
    program_id: String(snapshot.program_id || ''),
    scope_fingerprint: scopeFingerprint(snapshot.result_completeness && snapshot.result_completeness.scope),
    requirements: reqs,
    change_requests: crs,
  };
}

function materialResultHash(snapshot) {
  return sha256Json(materialProjection(snapshot));
}

function cacheDirFor(repoRoot, feature) {
  if (!FEATURE_NAME_RE.test(String(feature || ''))) {
    throw new Error(`非法 feature 名称: ${JSON.stringify(feature)}`);
  }
  return path.join(path.resolve(repoRoot), '.loopx', 'cache', 'pr-program', feature);
}

function computeDelta(previous, current) {
  const prevByRef = new Map(((previous && previous.change_requests) || []).map((c) => [c.ref, c]));
  const currByRef = new Map(((current && current.change_requests) || []).map((c) => [c.ref, c]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [ref, row] of currByRef.entries()) {
    if (!prevByRef.has(ref)) {
      added.push(ref);
    } else if (sha256Json(materialProjection({ change_requests: [prevByRef.get(ref)] })) !==
               sha256Json(materialProjection({ change_requests: [row] }))) {
      changed.push(ref);
    }
  }
  for (const ref of prevByRef.keys()) {
    if (!currByRef.has(ref)) removed.push(ref);
  }
  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    material_changed: added.length > 0 || removed.length > 0 || changed.length > 0,
  };
}

function reconcileBaseline({ repoRoot, feature, snapshot, allowWrite = true }) {
  const verdict = validateSnapshot(snapshot);
  if (!verdict.ok) {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT',
      message: `PR Program 快照不合法: ${verdict.errors.join('; ')}`,
      errors: verdict.errors,
      baseline_updated: false,
    };
  }
  if (verdict.complete !== true) {
    return {
      ok: false,
      code: 'INCOMPLETE_SNAPSHOT',
      message: 'result_completeness.complete !== true：禁止覆盖基线、推进监控 result_hash 或用于 close 放行（ADR-0030 T20）',
      scope_fingerprint: verdict.scope_fingerprint,
      baseline_updated: false,
    };
  }

  const dir = cacheDirFor(repoRoot, feature);
  const baselinePath = path.join(dir, 'baseline.json');
  const deltaPath = path.join(dir, 'latest-delta.json');
  let previous = null;
  if (fs.existsSync(baselinePath)) {
    try {
      previous = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    } catch (err) {
      return {
        ok: false,
        code: 'CORRUPT_BASELINE',
        message: `既有基线不可解析: ${err.message}`,
        baseline_updated: false,
      };
    }
    const prevFp = previous && previous.scope_fingerprint
      ? previous.scope_fingerprint
      : scopeFingerprint(previous && previous.snapshot && previous.snapshot.result_completeness && previous.snapshot.result_completeness.scope);
    if (prevFp && prevFp !== verdict.scope_fingerprint) {
      return {
        ok: false,
        code: 'SCOPE_FINGERPRINT_MISMATCH',
        message: `快照 scope 指纹漂移（prev=${prevFp.slice(0, 12)}, curr=${verdict.scope_fingerprint.slice(0, 12)}）：禁止覆盖基线或判定删除转移（ADR-0030 T20）`,
        previous_scope_fingerprint: prevFp,
        scope_fingerprint: verdict.scope_fingerprint,
        baseline_updated: false,
      };
    }
  }

  const resultHash = materialResultHash(snapshot);
  const delta = computeDelta(previous ? previous.snapshot : null, snapshot);
  const record = {
    schema_version: 'loopx_flow_pr_program_baseline_v0',
    feature,
    scope_fingerprint: verdict.scope_fingerprint,
    result_hash: resultHash,
    updated_at: new Date().toISOString(),
    snapshot,
  };

  if (allowWrite) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(baselinePath, `${JSON.stringify(record, null, 2)}\n`);
    fs.writeFileSync(deltaPath, `${JSON.stringify({ feature, scope_fingerprint: verdict.scope_fingerprint, result_hash: resultHash, delta }, null, 2)}\n`);
  }

  return {
    ok: true,
    code: null,
    complete: true,
    scope_fingerprint: verdict.scope_fingerprint,
    result_hash: resultHash,
    baseline_path: baselinePath,
    delta_path: deltaPath,
    baseline_updated: allowWrite,
    delta,
  };
}

function checkCloseEligibility(snapshot) {
  const verdict = validateSnapshot(snapshot);
  if (!verdict.ok) {
    return { ok: false, code: 'INVALID_SNAPSHOT', reasons: verdict.errors };
  }
  if (!verdict.complete) {
    return { ok: false, code: 'INCOMPLETE_SNAPSHOT', reasons: ['result_completeness.complete !== true，禁止放行 close <feature>'] };
  }
  const reasons = [];
  for (const req of snapshot.requirements || []) {
    if (req.coverage !== 'complete') {
      reasons.push(`requirement ${req.id} coverage=${req.coverage}（必须为 complete）`);
    }
  }
  const supersededRefs = new Set();
  for (const cr of snapshot.change_requests || []) {
    if (cr.state === 'merged' && Array.isArray(cr.supersedes)) {
      for (const s of cr.supersedes) supersededRefs.add(String(s));
    }
  }
  for (const cr of snapshot.change_requests || []) {
    if (cr.state === 'open') {
      reasons.push(`PR ${cr.ref} 仍处于 open 状态`);
    } else if (cr.state === 'closed' && !supersededRefs.has(cr.ref)) {
      reasons.push(`PR ${cr.ref} 已关闭且未被已合入 PR supersede`);
    } else if (cr.state === 'unknown') {
      reasons.push(`PR ${cr.ref} 状态未知`);
    }
  }
  return {
    ok: reasons.length === 0,
    code: reasons.length === 0 ? null : 'NOT_CLOSE_READY',
    scope_fingerprint: verdict.scope_fingerprint,
    reasons,
  };
}

function probeDiffSnapshotHelper(searchRoots) {
  const home = os.homedir();
  const candidates = Array.isArray(searchRoots) && searchRoots.length
    ? searchRoots
    : [
      path.join(home, '.agents', 'skills', 'loopx-pr-program', 'scripts', 'diff_snapshot.py'),
      path.join(home, '.codex', 'skills', 'loopx-pr-program', 'scripts', 'diff_snapshot.py'),
      path.join(home, '.gemini', 'antigravity', 'skills', 'loopx-pr-program', 'scripts', 'diff_snapshot.py'),
    ];
  const hit = candidates.find((p) => fs.existsSync(p));
  return {
    ok: Boolean(hit),
    helper_path: hit || null,
    checked: candidates,
  };
}

function cli(argv) {
  const [sub, ...rest] = argv;
  const opt = (flag, def = '') => {
    const i = rest.indexOf(flag);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : def;
  };
  const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);

  if (sub === 'probe-helper') {
    const r = probeDiffSnapshotHelper();
    out(r);
    return r.ok ? 0 : 1;
  }

  const snapPath = opt('--snapshot');
  if (sub === 'validate' || sub === 'reconcile' || sub === 'check-close') {
    if (!snapPath || !fs.existsSync(snapPath)) {
      out({ ok: false, code: 'MISSING_SNAPSHOT', message: `未找到快照文件: ${snapPath || '(未提供)'}` });
      return 1;
    }
    let snapshot;
    try {
      snapshot = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
    } catch (err) {
      out({ ok: false, code: 'INVALID_JSON', message: `快照 JSON 解析失败: ${err.message}` });
      return 1;
    }
    if (sub === 'validate') {
      const r = validateSnapshot(snapshot);
      out(r);
      return r.ok ? 0 : 1;
    }
    if (sub === 'check-close') {
      const r = checkCloseEligibility(snapshot);
      out(r);
      return r.ok ? 0 : 1;
    }
    const feature = opt('--feature');
    const repo = opt('--repo', process.cwd());
    if (!feature) {
      out({ ok: false, code: 'USAGE', message: 'reconcile 需要 --feature' });
      return 2;
    }
    const r = reconcileBaseline({ repoRoot: repo, feature, snapshot, allowWrite: !rest.includes('--dry-run') });
    out(r);
    return r.ok ? 0 : 1;
  }

  out({ ok: false, code: 'USAGE', message: `未知子命令: ${sub || '(空)'}` });
  return 2;
}

module.exports = {
  SNAPSHOT_SCHEMA,
  canonicalize,
  scopeFingerprint,
  validateSnapshot,
  materialResultHash,
  cacheDirFor,
  computeDelta,
  reconcileBaseline,
  checkCloseEligibility,
  probeDiffSnapshotHelper,
};

if (require.main === module) {
  process.exit(cli(process.argv.slice(2)));
}
