'use strict';
/**
 * cache-store — 可丢弃评审缓存、节流与幂等发布。
 *
 * 缓存锚定 `<repo>/.loopx/cache/reviews/<pr>@<head>.json`（D2：非权威状态）。
 * 发布复用 `host-delegation` 的共享幂等 upsert / 分页底座，禁止第二套实现。
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  resolveRepoRoot,
  resolveReviewCacheDir,
  resolveLegacyReviewDir,
} = require('../paths');
const { sh, sleepSync } = require('./shell');
const hostDelegation = require('./host-delegation');

const REVIEW_CACHE_SCHEMA_V1 = 'loopx_flow_review_cache_v1';

// --- 降载三件套（契约: specs/features/review-pipeline-throttle/04-contract.md）---
// INV-T3: 节流与退避失败一律 fail-closed（非零退出），不静默吞掉。
// 短路/节流仅在编排器显式开启（REVIEW_SHORTCircuit=1）时生效，
// 避免本地残留 artifact 误触发；默认行为与改造前完全一致（完整管线重跑）。
const THROTTLE = {
  // 短路开关：编排器/CI 在重复执行场景显式置 1；默认关闭以不改变既有测试行为
  shortCircuit: process.env.REVIEW_SHORTCIRCUIT === '1',
  // 同一 pr@head 两次完整执行最小间隔（秒），窗口内短路复用 artifact
  debounceSeconds: parseInt(process.env.REVIEW_DEBOUNCE_SECONDS || '60', 10),
  // gh api 429/503 退避参数
  backoffBaseMs: parseInt(process.env.REVIEW_BACKOFF_BASE_MS || '1000', 10),
  maxRetries: parseInt(process.env.REVIEW_MAX_RETRIES || '3', 10),
};

let _legacyCacheNoticePrinted = false;

// 评审缓存目录（D2：锚定目标仓库 REPO_ROOT/.loopx/cache/reviews，可丢弃缓存，非权威状态）
function getReviewCacheDir(repoRoot) {
  const root = repoRoot || resolveRepoRoot(process.cwd());
  const cacheDir = resolveReviewCacheDir(root);
  if (!_legacyCacheNoticePrinted && !fs.existsSync(cacheDir) && fs.existsSync(resolveLegacyReviewDir(root))) {
    _legacyCacheNoticePrinted = true;
    console.error('[i] 检测到旧目录 .loopx/reviews/ 已弃用（现已降级迁至 .loopx/cache/reviews/），缓存不自动迁移。');
  }
  return cacheDir;
}

// comment upsert 标记行（HTML 注释，GitHub 页面不可见；INV-T2: 必须含 pr@headOid）
function reviewCommentMarker(pr, headOid) {
  return `<!-- loopx-flow:review:${pr}@${String(headOid).toLowerCase()} -->`;
}
// 读既有评审缓存（v1）；旧 v0 缺 result_payload 自动视为 cache miss 触发重跑（D2 / R16）。
function loadReviewArtifact(pr, headOid, repoRoot) {
  const cacheDir = getReviewCacheDir(repoRoot);
  const p = path.join(cacheDir, `${pr}@${String(headOid).toLowerCase()}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    const a = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (a.schema_version !== REVIEW_CACHE_SCHEMA_V1) return null;
    if (!a.native_check || a.native_check.ok !== true) return null;
    if (!a.result_payload || a.result_payload.schema_version !== 'pull_request_review_result_v1') return null;
    return a;
  } catch (_) { return null; }
}

// 列出某 PR 的全部评审 artifact（按 pr 数字前缀匹配），仅供 T3 节流计算"上次完整执行"时间；
// 绝不用它跨 head 复用评审结果（那会把旧 head 的结论当作当前 head 发布）。
function listReviewArtifactsForPr(pr, repoRoot) {
  try {
    const cacheDir = getReviewCacheDir(repoRoot);
    if (!fs.existsSync(cacheDir)) return [];
    const prefix = `${pr}@`;
    const out = [];
    for (const f of fs.readdirSync(cacheDir)) {
      if (!f.startsWith(prefix) || !f.endsWith('.json')) continue;
      try {
        const a = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
        if (a.schema_version === REVIEW_CACHE_SCHEMA_V1 && a.native_check && a.native_check.ok === true) {
          out.push(a);
        }
      } catch (_) { /* 跳过损坏 artifact */ }
    }
    out.sort((x, y) => String(y.reviewed_at || '').localeCompare(String(x.reviewed_at || '')));
    return out;
  } catch (_) { return []; }
}
// T3 节流：距该 PR 上次完整管线执行还需等待的毫秒数（窗口内为剩余量，窗口外/无记录为 0）。
// 只用于"合并突发完整执行"，不参与 head-oid 幂等判定。
function throttleRemainingMs(pr, repoRoot) {
  if (THROTTLE.debounceSeconds <= 0) return 0;
  const latest = listReviewArtifactsForPr(pr, repoRoot)[0];
  if (!latest || !latest.reviewed_at) return 0;
  const ageMs = Date.now() - Date.parse(latest.reviewed_at);
  if (!(ageMs >= 0)) return 0;
  const remain = THROTTLE.debounceSeconds * 1000 - ageMs;
  return remain > 0 ? remain : 0;
}

// gh api 调用 + 429/503 指数退避（Retry-After 优先，上限 maxRetries 次）
/** @param {string[]} apiArgs @param {{ input?: string }} [opts] */
function ghApiWithBackoff(apiArgs, { input } = {}) {
  let attempt = 0;
  for (;;) {
    const r = sh('gh', ['api', ...apiArgs], 60000, undefined, input);
    if (r.status === 0) return { ok: true, out: r.stdout };
    const text = (r.stderr || r.stdout || '');
    const m429 = text.match(/(?:429|503)[\s\S]{0,200}retry[- ]?after[:\s]+([0-9]+)/i)
      || text.match(/retry[- ]?after[:\s]+([0-9]+)/i);
    if (attempt < THROTTLE.maxRetries && /429|503|abuse|rate.?limit|secondary/i.test(text)) {
      const waitMs = m429 ? Math.min(parseInt(m429[1], 10) * 1000, 120000) : THROTTLE.backoffBaseMs * 2 ** attempt;
      console.error(`[THROTTLE-RETRY] gh api 限流 (429/503)，${Math.ceil(waitMs / 1000)}s 后重试 (${attempt + 1}/${THROTTLE.maxRetries})...`);
      sleepSync(waitMs);
      attempt += 1;
      continue;
    }
    return { ok: false, out: text.slice(0, 400), status: r.status };
  }
}

/** 把 gh 调用适配为 host-delegation 共享发布底座的 transport（保留 429/503 退避）。 */
function backoffGhExec(args, opts = {}) {
  if (args[0] === 'api') {
    const r = ghApiWithBackoff(args.slice(1), opts);
    return { status: r.ok ? 0 : (r.status == null ? 1 : r.status), stdout: r.out || '', stderr: r.ok ? '' : (r.out || '') };
  }
  return sh('gh', args, 120000, undefined, opts.input);
}

// comment upsert（T2）：GET 检索本管线标记 comment；命中 → PATCH，未命中 → POST（gh pr comment）。
// 短路/节流路径始终生效（避免重复推送刷量）；但完整管线的发布阶段受
// REVIEW_UPSERT_PUBLISH 开关控制（默认关闭 → 直接 gh pr comment，与改造前行为一致，
// 不干扰既有管线测试断言）。
function publishReviewCommentUpsert({ repo, pr, headOid, body, useUpsert }) {
  const marker = reviewCommentMarker(pr, headOid);
  const trimmed = String(body).replace(/\s+$/g, '');
  if (!useUpsert) {
    const cm = sh('gh', ['pr', 'comment', String(pr), '--repo', repo, '--body-file', '-'], 120000, undefined, trimmed);
    if (cm.status !== 0) {
      throw new Error(`gh pr comment failed: ${(cm.stderr || cm.stdout || '').slice(0, 200)}`);
    }
    let commentId = null;
    try { commentId = Number(JSON.parse(cm.stdout || '{}').id || null) || null; } catch (_) { /* gh 输出非 JSON */ }
    console.log(trimmed); // 与改造前一致：完整管线发布时将正文回显到 stdout
    console.log(`[✓] 原生五段式第三方评审报告已发布至 PR #${pr}（head ${String(headOid).slice(0, 10)}）。`);
    return { mode: 'created', commentId };
  }
  // 复用 host-delegation 的共享幂等 Upsert（内部 --paginate 分页遍历全部评论）。
  const res = hostDelegation.publishReviewComment({
    repo, pr, headOid, body: trimmed, mode: 'upsert', exec: backoffGhExec,
  });
  if (!res || res.ok === false) {
    console.error(`[THROTTLE-UPSERT] 幂等发布失败，回退 POST 新建: ${(res && res.error) || 'unknown'}`);
    const cm = sh('gh', ['pr', 'comment', String(pr), '--repo', repo, '--body-file', '-'], 120000, undefined, trimmed);
    if (cm.status !== 0) {
      throw new Error(`gh pr comment failed: ${(cm.stderr || cm.stdout || '').slice(0, 200)}`);
    }
    let commentId = null;
    try { commentId = Number(JSON.parse(cm.stdout || '{}').id || null) || null; } catch (_) { /* gh 输出非 JSON */ }
    return { mode: 'created', commentId };
  }
  if (res.mode === 'updated') {
    console.log(`[THROTTLE-UPSERT] 复用既有评审 comment id=${res.commentId}（PATCH 更新，不再新增）`);
  } else {
    console.log(`[THROTTLE-UPSERT] 新建评审 comment（POST）${res.commentId ? ` id=${res.commentId}` : ''}，head ${String(headOid).slice(0, 10)}。`);
  }
  return { mode: res.mode, commentId: res.commentId };
}

// 落盘评审缓存 v1（D2 可丢弃缓存，含完整 result_payload 支撑命中重验 --check-result）。
function persistReviewArtifact({ pr, headOid, verdict, reviewBody, findings, reviewer, nativeCheck, published, resultPayload, repoRoot }) {
  try {
    const cacheDir = getReviewCacheDir(repoRoot);
    fs.mkdirSync(cacheDir, { recursive: true });
    const artifactPath = path.join(cacheDir, `${pr}@${headOid.toLowerCase()}.json`);
    const payload = {
      schema_version: REVIEW_CACHE_SCHEMA_V1,
      pr: Number(pr),
      head_oid: headOid.toLowerCase(),
      reviewed_at: new Date().toISOString(),
      verdict,
      reviewer,
      findings,
      native_check: nativeCheck || null,
      review_body: reviewBody,
      result_payload: resultPayload || null,
      ...(published ? { published } : {}),
    };
    fs.writeFileSync(artifactPath, JSON.stringify(payload, null, 2));
    console.log(`[✓] 评审缓存已落盘: ${artifactPath}`);
    return artifactPath;
  } catch (e) {
    console.error(`[NOT_VERIFIED] 评审产物落盘失败，无法支撑 respond 核销: ${e.message}`);
    process.exit(1);
  }
}

module.exports = {
  REVIEW_CACHE_SCHEMA_V1,
  THROTTLE,
  getReviewCacheDir,
  reviewCommentMarker,
  loadReviewArtifact,
  listReviewArtifactsForPr,
  throttleRemainingMs,
  ghApiWithBackoff,
  backoffGhExec,
  publishReviewCommentUpsert,
  persistReviewArtifact,
};
