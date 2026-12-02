# Feature Contract & Tasks: review-async-job

- **Contract-Status**: FROZEN & APPROVED
- **Feature Branch**: feature/review-async-job
- **LoopX Goal**: review-async-job-goal
- **ADR**: ADR-0028 异步执行 (0028-async-review-execution.md：句柄/状态机/完成标记/detach 边界/命令语义——产品行为正文), ADR-0017 可靠性 (0017-review-pipeline-reliability.md：D1–D5 复用), ADR-0013, ADR-0011, ADR-0014, ADR-0010
- **REQ**: REQ-REVIEW-1/2/3/4/5, REQ-FACADE-1/2, REQ-CAPABILITY-1, REQ-FAILCLOSED-1, REQ-CAPSULE-1, REQ-CHECKPOINT-1, REQ-PR-BODY-1

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

### 1.1 Review Job Handle（文件契约，依据 ADR-0028 异步执行 决策 1）

```typescript
/** .loopx/jobs/review-<pr>@<head10>.json */
export const REVIEW_JOB_SCHEMA_V1 = "loopx_flow_review_job_v1" as const;
export const REVIEW_JOB_STALL_SECONDS = 900; // 可 REVIEW_JOB_STALL_SECONDS env 覆盖，默认 900

export type ReviewJobState = "queued" | "running" | "published" | "failed";
/** running 内的可观测摘要，来源于 stage state 聚合 */
export type ReviewJobPhase = "evidence" | "stage1" | "stage2" | "check" | "publish";

export interface LoopxFlowReviewJobHandle {
  /** 固定 "loopx_flow_review_job_v1" */
  schema_version: typeof REVIEW_JOB_SCHEMA_V1;
  /** PR number */
  pr: number;
  /** head oid 小写 */
  head_oid: string;
  /** 作业级状态，stalled 不持久化，读取方派生 */
  state: ReviewJobState;
  /** running 内的 phase 摘要，published/failed 可为末 phase */
  phase: ReviewJobPhase;
  /** worker pid（queued 时可为 null） */
  pid: number | null;
  started_at: string; // ISO
  updated_at: string; // ISO，worker 心跳节点更新，stalled 判定依据
  resumable: boolean;  // 是否可从 resume_from 续跑
  resume_from: ReviewJobPhase | null; // 可续跑起点
  log_file: string; // ".loopx/jobs/review-<pr>@<head10>.log"
  /** 指向既有分阶段状态目录 "$LOOPX_TMP_DIR/review-pr<pr>/<pid>-<rand>/"（默认 ".loopx/tmp/..."）, 唯一阶段事实源 */
  stage_state_dir: string | null;
  /** 完成时指向 ".loopx/cache/reviews/<pr>@<head>.json" 绝对路径，未完成 null */
  artifact: string | null;
  last_error: string | null;
}

/** 不变量 */
export const INVARIANTS = {
  /** 句柄只聚合不复制第二套阶段状态，阶段细节以 <stage>.state.json 与 pipeline.log 为唯一事实源 */
  no_second_state_machine: true,
  /** stalled 不作为持久化状态，由读取方派生：state=running && now-updated_at > REVIEW_JOB_STALL_SECONDS */
  stalled_derived: true,
  /** 完成标记判据与 loadReviewArtifact（authentic-review.js:132）完全一致：三条同时成立，缺 cache schema 的旧 v0 缓存视为 cache miss */
  completion_marker_criteria: "exists && cache.schema_version==='loopx_flow_review_cache_v1' && native_check.ok===true && result_payload.schema_version==='pull_request_review_result_v1'",
  /** stdout/stderr 全量落 log_file，detached fork 必用 stdio ['ignore', logFd, logFd] */
  detached_stdio_redirect: true,
  /** worker 崩溃不发布评论，失败路径不调 publish */
  crash_no_publish: true,
  /** 超时语义沿用 REVIEW_TIMEOUT_MS/_MAX，不新增 */
  reuse_timeout_semantics: true,
  /** 零外部平台依赖，仓库不引用任务系统 CLI/API/env */
  zero_external_deps: true,
} as const;
```

### 1.2 Paths 扩展（lib/paths.js 新增）

```typescript
/** 解析 .loopx/jobs 目录 */
export function resolveReviewJobsDir(repoRoot: string): string;
/** GC 清理 terminal expired 句柄与 paired log */
export function gcReviewJobs(opts: {
  repoRoot: string;
  days?: number; // 保留期，默认 14（实现默认值，不构成产品语义；产品只规定「终态 + 过期 + 1h 活跃保护」）
  force?: boolean;
  nowMs?: number;
}): {
  dir: string;
  scanned: number;
  removed: number;
  expired: number;
  kept_active: number;
  kept_symlink: number;
  jobs: Array<{ path: string; state: string; expired: boolean; removed: boolean }>;
};

/** 既有 gcWorkspaceArtifacts 扩展：新增 jobs report 字段 */
export interface GcWorkspaceReport {
  repoRoot: string;
  days: number;
  force: boolean;
  cache: unknown;      // 既有评审缓存目录报告
  jobs: ReturnType<typeof gcReviewJobs>; // NEW
  tmp: unknown;        // 既有沙箱目录报告
  removedCount: number;
  skippedActiveCount: number;
  skippedSymlinkCount: number;
}
```

### 1.3 bin/loopx-flow review 命令面（新增分支）

```typescript
/**
 * Modes（互斥，与原有 --model 等正交）：
 * - sync (default): 同步执行 authentic-review.js（原有行为）
 * - --async: 同步做便宜 fail-closed 校验 → 落 queued 句柄 → fork detached worker → 打印句柄并立即 exit 0，不触发模型（模型在 worker 内）
 * - --status: 纯读句柄 + 聚合 *.state.json + pipeline.log tail + 完成 marker，stalled 派生，不触发模型，failed 时非零退出
 * - --resume: 校验 resumable + 阶段1产物已落盘 + 同 head (case-insensitive compare)，re-fork 复用 stage_state_dir，立即返回
 *
 * 环境边界（写入 --help）：
 *  - detached+unref POSIX 本机可靠，容器/沙箱无效时 async 应为 CI job 本身
 *  - REVIEW_ASYNC_MODE (test-only) 内部短路，不作公开契约
 */

export interface ReviewAsyncOptions {
  pr: number;
  model?: string;
  reasoning_effort?: "low" | "medium" | "high";
  agent_bin?: string;
  force_recheck?: boolean;
  async?: boolean;
  status?: boolean;
  resume?: boolean;
}

/** handle 路径公式 */
export function jobHandlePathFor(pr: number, headOid: string): string; // .loopx/jobs/review-<pr>@<head10>.json, head10=headOid.slice(0,10).toLowerCase()
export function jobLogPathFor(pr: number, headOid: string): string;   // .loopx/jobs/review-<pr>@<head10>.log
```

### 1.4 authentic-review.js 内部 --job worker 模式（内部 flag）

```typescript
/** 新增内部 flag，非用户公开，解析于 parseArgs */
export interface AuthenticReviewArgs {
  pr?: number;
  repo?: string;
  head?: string;
  model?: string;
  reasoning_effort?: string;
  agent_bin?: string;
  force_recheck?: boolean;
  generate_pr_body?: boolean;
  print_selected_model?: boolean;
  jobFile?: string; // NEW internal: --job <path>
}

/** worker 关键节点写句柄 */
export function writeJobHandle(jobPath: string, patch: Partial<LoopxFlowReviewJobHandle>): void;
export function readJobHandle(jobPath: string): LoopxFlowReviewJobHandle;

/** global hooks 由 main 注入，供 reviewStateDir / runStageWithState / persistReviewArtifact / failClosed 同步 handle */
declare global {
  var __loopx_updateJobPhase: (phase: ReviewJobPhase, extra?: Partial<LoopxFlowReviewJobHandle>) => void;
  var __loopx_updateJobState: (patch: Partial<LoopxFlowReviewJobHandle>) => void;
}
```

## 2. AC 矩阵（Story → 验收条件 → 证据）

| Story | AC ID | 描述 | 验证手段 | REQ/ADR |
|---|---|---|---|---|
| Story-REVIEW-ASYNC-1 | AC1.1 | 沿用 REVIEW_TIMEOUT_MS/_MAX，非法 fail-closed，不新增超时规则 | 单测 + `runStageWithState` 仍含 deadline 转发 | REQ-REVIEW-2, ADR-0017 可靠性 D4, ADR-0028 异步执行 决策 6 |
| Story-REVIEW-ASYNC-1 | AC1.2 | 阶段状态 `loopx_flow_review_stage_state_v1` 为唯一事实源，handle 只聚合 | status 聚合 `*.state.json` 验证 + code-review 无第二状态机 | ADR-0017 可靠性 D3, ADR-0028 异步执行 决策 2/6 |
| Story-REVIEW-ASYNC-2 | AC2.1 | 前置便宜校验同步（gh存在/owner/repo可解析/PR合法），失败不落job | 单测校验分支 | REQ-FAILCLOSED-1, REQ-REVIEW-5, ADR-0028 异步执行 决策 5 |
| Story-REVIEW-ASYNC-2 | AC2.2 | async 秒级返回句柄 `.loopx/jobs/review-<pr>@<head10>.json` state=queued→running | E2E timing + 文件存在断言 | REQ-REVIEW-5, ADR-0028 异步执行 决策 1/5 |
| Story-REVIEW-ASYNC-2 | AC2.3 | detach fork: `openSync(log,'a')` + `spawn(..., {detached:true, stdio:['ignore',logFd,logFd]})` + unref + 父立即退出 | E2E parent exit + 源码 grep `detached:true` + `unref()` + `openSync` | ADR-0028 异步执行 决策 4 |
| Story-REVIEW-ASYNC-2 | AC2.4 | stdout/stderr 全落 log_file | E2E log 含 worker 输出 | ADR-0028 异步执行 决策 4 |
| Story-REVIEW-ASYNC-2 | AC2.5 | published 时 artifact 指向 completion marker 且判据 `cache.schema_version==="loopx_flow_review_cache_v1" && native_check.ok && result_payload.schema_version==="pull_request_review_result_v1"` 三条同时成立（缺 schema 的旧 v0 缓存不算完成） | E2E artifact 存在 + 源码判据 + 构造 v0 缓存断言非完成 | REQ-REVIEW-5, ADR-0028 异步执行 决策 3 |
| Story-REVIEW-ASYNC-2 | AC2.6 | POSIX 边界写入 --help | `loopx-flow review --help` grep 边界文案 | ADR-0028 异步执行 决策 4 |
| Story-REVIEW-ASYNC-3 | AC3.1 | --status 纯读不触发模型，聚合 job handle + `*.state.json` + pipeline.log tail + completion marker | E2E status 不调 codex + 输出含 stage 细节 | REQ-REVIEW-5, ADR-0028 异步执行 决策 5 |
| Story-REVIEW-ASYNC-3 | AC3.2 | stalled 由 `running && now-updated_at>STALL_SECONDS` 派生显示 `stalled (resumable)`，不持久化 | 单测旧 updated_at + E2E stalled 注入 | REQ-REVIEW-5, ADR-0028 异步执行 决策 2 |
| Story-REVIEW-ASYNC-3 | AC3.3 | failed 时 --status 非零退出 | E2E failed 退出码非零 | REQ-FAILCLOSED-1, REQ-REVIEW-5 |
| Story-REVIEW-ASYNC-3 | AC3.4 | --resume 仅 resumable + stage1产物已落盘放行，日志证据不重跑stage1 | E2E resume 日志 grep 无 stage1 重跑 | REQ-REVIEW-5, ADR-0028 异步执行 决策 5 |
| Story-REVIEW-ASYNC-3 | AC3.5 | HEAD_DRIFT 大小写不敏感 compare，漂移 fail-closed | 单测 HEAD compare + E2E HEAD漂移场景 | REQ-FAILCLOSED-1, REQ-REVIEW-5 |
| Story-REVIEW-ASYNC-3 | AC3.6 | worker 崩溃不发布评论 | E2E crash 无评论文件 | ADR-0028 异步执行 决策 6 |
| Story-REVIEW-ASYNC-4 | AC4.1 | resolveReviewJobsDir → `<root>/.loopx/jobs` | 单测 | ADR-0014 |
| Story-REVIEW-ASYNC-4 | AC4.2 | gcReviewJobs 仅清 terminal(published/failed)+expired，1h active 保护，symlink 保护，paired log 同删 | 单测 + E2E gc --days 0 | REQ-REVIEW-5, ADR-0028 异步执行 决策 7 |
| Story-REVIEW-ASYNC-4 | AC4.3 | gcWorkspaceArtifacts 扩展含 jobs report，`--gc --output json` 含 jobs 计数 | 源码 grep + E2E json 字段 | ADR-0028 异步执行 决策 7 |
| Story-REVIEW-ASYNC-4 | AC4.4 | authentic-review.js process.exit monkey-patch 写 failed+last_error，global hooks 写 phase/state，reviewStateDir 同步 stage_state_dir，persist 后写 published+artifact | 源码 grep + E2E crash 断言 | ADR-0028 异步执行 决策 2/3 |
| Story-REVIEW-ASYNC-4 | AC4.5 | 禁 bare mktemp，spawn_script 用 `$LOOPX_TMP_DIR/review-spawn-XXXXXX` | lint + 源码 grep | ADR-0014 |

## 3. Scope（In/Out）

In: 见 PRD §4 In + AC 矩阵三文件改动 (`bin/loopx-flow` async/status/resume 分支 + `authentic-review.js` --job worker + `lib/paths.js` jobs dir/gc) + 单测 + 4 门禁 + E2E + help 边界 + REVIEW_ASYNC_MODE test-only。

Out: 第二套阶段状态机、新超时语义、任务系统/外部平台写入、runner常驻/队列/文件锁、docs/adr 落库（PR-C）。

## 4. Verification Plan（分层）

- 单测：`tests/unit/review-async-executor.test.js` + `tests/unit/paths.test.js` jobs 相关，覆盖 resolveReviewJobsDir/gcReviewJobs/schema/stall/resumable/artifact/head compare。
- 4 门禁：`npm run typecheck/lint/build/test` 绿（test 至少新增 jobs 函数）。
- E2E fake gh/loopx/codex：如 PRD §5 6 项。
- 能力探针：`loopx pr-review --help` 含 required flags，`loopx-flow doctor` PASS。
- Gate1：`loopx-flow approve contract review-async-job` single_owner 验 `accepted_by=JustinIanAI` gate=1 评论 + SHA256 锁 + user_gate → FROZEN&APPROVED。
- Gate2：`release-approve` + `merge` 二次 HEAD 校验 Squash。

## 5. 依赖顺序

PR #73（REVIEW_TIMEOUT_MS / stage state / pipeline.log / heartbeat）→ PR #89（Stage 1 执行器 `spawnSync`→异步 `spawn`）→ #145（ADR-0028 / `REQ-REVIEW-5` / design §8.4 落 main）→ 本 Feature（Stage 2：`--async/--status/--resume` + 句柄 + detach + gc）。

## 6. 任务清单 (Tasks)

- [x] 【Story-REVIEW-ASYNC-2/3 计】t1: 阶段 1 架构决策落实 (`01-decisions.md`) + 产品正文 `ADR-0028 异步执行`/`REQ-REVIEW-5` — 已完成，Gate1 已批准（2026-12-02）
- [x] 【全 AC 计】t2: 阶段 2 PRD slice + 红队 (`02-prd.md`) — 已完成
- [x] 【全 Story 计】t3: 阶段 3 stories 拆分 (`03-stories.md`) — 已完成，按独立可验证业务结果拆
- [x] 【AC2.x/3.x/4.x 计】t4: 阶段 5 TDD 核心实现与单测 — bin/loopx-flow async/status/resume + authentic-review.js --job + lib/paths.js jobs/gc，delete-first，4 门禁
- [x] 【全 AC】t5: 阶段 6 check 收据 + evidence — `loopx-flow check` + `ingest-to-loopx-quality.js` → Receipt + 05-evidence.md，verify 零 Blocker
- [ ] 【交付】t6: 阶段 7 预集成与 L2 审查 — `integrate` → `pr ready` → `review` formal，native template，carryover，P3 单次，cap 3
- [ ] 【归档】t7: 阶段 8 断点2 Gate2 → merge --goal-id → archive

## 7. 00-INDEX 视图（供 Gate1 核验）

- 00-INDEX: feature 元数据 + AC 矩阵视图（本文件 §2 为权威，19 行）
- 01-decisions: 只记实现取舍——3 选项对比（A 文件句柄+fork、B 队列+锁、C CI/Task 禁止），推荐 A，契约影响，验证，风险与回滚；产品级决策（句柄 schema、状态机、detach 边界）以 ADR-0028 异步执行为正文
- 02-prd: REQ 切片映射 H1-H8，红队攻击表，验证计划，范围，验收标准 Handle JSON 示例
- 03-stories: 4 stories 独立可验证（Story-REVIEW-ASYNC-1~4），Size/Priority/Gap
- 04-contract: (本文件) TS 冻结签名 + 不变量 + Paths 扩展 + review 命令面 + --job 内部 flag + AC 矩阵 + Scope + Verification + 依赖 + Tasks
- 05-evidence: 待 Stage6 填验证矩阵 (Real-vs-Mock)

## 8. 风险与回滚

见 01-decisions §6-7。

## 9. Gate1 前置检查清单（按 AGENTS.md 单一权威）

- [x] 01-decisions 存在、内容可审阅、未被否决（批准后由 `approve` 落 `APPROVED BY HUMAN` 款）
- [x] 04-contract AC/Scope/Verification/依赖/REQ/ADR 齐，每 story id 在 AC 矩阵一行，至少一条 REQ/ADR 引用
- [x] 00-INDEX 视图与 04-contract一致
- [x] 无 untracked，HEAD==origin/branch，OPEN PR #137 可读
- [x] `authorization_mode=single_owner` → `accepted_by=JustinIanAI` 的 `gate=1` 评论 + SHA256 锁 + `user_gate`（`gate verify contract` GATE PASS）
