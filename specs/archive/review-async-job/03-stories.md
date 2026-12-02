# User Stories & Sizing: review-async-job

- **Feature**: review-async-job
- **Goal**: review-async-job-goal
- **来源**: PRD §1-8 / ADR-0028 异步执行（[0028-async-review-execution.md](../../../docs/adr/0028-async-review-execution.md)）决策 1–7 与验收 checklist / ADR-0017 可靠性 D1–D5 复用 / `REQ-REVIEW-5`、REQ-REVIEW-2、REQ-FACADE、REQ-CAPABILITY、REQ-FAILCLOSED-1

> 拆分原则：按独立可验证业务结果拆，不为减 LOC 切碎。每个 story 必须有 AC 在 contract 矩阵中一行、独立 E2E/单测证据、真实入口 vs Mock 区分。

## Story-REVIEW-ASYNC-1: 异步执行器（runReviewAgent async化，复用既有预算/心跳/state）

虽然既有可靠性契约把执行器视作前置（PR #73 已合入），但本 Feature 的 --async 依赖它。为了不造第二条阶段状态机，Stage2 的独立可验证结果定义为：既有 stage state 契约稳定且本 Feature 的 job handle 仅聚合不复制。

- **ID**: Story-REVIEW-ASYNC-1
- **Persona**: Agent/开发者
- **价值**: 慢推理不被强杀、调用方事件循环不阻塞（证据）
- **AC**:
  - 复用 `REVIEW_TIMEOUT_MS/_MAX` 语义（不新增超时规则），非法值 fail-closed
  - 慢推理场景下调用方可观测 "running" 且不被父强杀
  - 既有 `<stage>.state.json` 字段 `attempt/resumable/output_path` 仍为唯一事实源
- **Scope**: `authentic-review.js` runStageWithState 仍为执行核心
- **Verification**: 单测 heartbeat/timeout 语义；E2E 慢 codex (sleep) 不被 kill
- **Dependencies**: PR#73 已合入 state 心跳能力
- **REQ**: REQ-REVIEW-2, REQ-FAILCLOSED-1
- **Owner**: LoopX 研发--张尚

## Story-REVIEW-ASYNC-2: --async 分支 + detached fork + stdio 重定向 + job handle 落盘

核心独立结果：`loopx-flow review <pr> --async` 秒级返回句柄，父退出 worker 继续，全输出落 log_file。

- **ID**: Story-REVIEW-ASYNC-2
- **Persona**: 开发者
- **Scenario**: `loopx-flow review 77 --async` → `.loopx/jobs/review-77@<head10>.json` state=queued→running，父立即退出，worker 继续至 published
- **AC**:
  - 前置廉价 fail-closed 校验（gh、owner/repo 可解析、PR 非异常）同步完成，失败不落 job
  - 句柄 JSON: `schema_version=loopx_flow_review_job_v1, pr, head_oid(小写), state, phase, pid, started_at, updated_at, resumable, resume_from, log_file, stage_state_dir, artifact, last_error`
  - fork 实现：`fs.openSync(log,'a')` 得 logFd，`spawn(execPath, [authentic-review.js, --pr, --repo, --job, ...], {detached:true, stdio:['ignore', logFd, logFd]})`，`child.unref()`
  - stdout/stderr 全量落 `log_file`，父无 pipe 牵连
  - 发布时 artifact 指向 `.loopx/cache/reviews/<pr>@<head>.json` 且满足 `cache.schema_version==="loopx_flow_review_cache_v1" && native_check.ok && result_payload.schema_version==="pull_request_review_result_v1"`（三条同时成立；缺 schema 的 v0 缓存不算完成）
  - POSIX 边界写入 `--help`（容器/沙箱无效），REVIEW_ASYNC_MODE env 仅 test-only
- **Scope**: `bin/loopx-flow` cmd_review async 分支
- **Verification**: E2E: 秒级返回句柄存在、父退出后 worker 继续产 artifact published、全输出落 log_file、help 含边界说明
- **Dependencies**: Story1, lib/paths.js jobs dir
- **REQ**: REQ-FACADE-1, REQ-FAILCLOSED-1, REQ-CAPABILITY-1, REQ-REVIEW-5, ADR-0028 异步执行 决策 1/4/5
- **Gap/Next Owner**: log 清理交 Story-REVIEW-ASYNC-4；状态聚合交 Story-REVIEW-ASYNC-3

## Story-REVIEW-ASYNC-3: --status (纯读聚合既有 stage state) + --resume (同 head 续跑)

独立可验证：`--status` 不触发模型，阶段细节来自既有 `<stage>.state.json` 与 `pipeline.log`；`--resume` 不重跑 stage1。

- **ID**: Story-REVIEW-ASYNC-3
- **Persona**: 开发者
- **Scenario**:
  - `loopx-flow review 77 --status` → `state=running phase=stage1 pid=...` + 列出各 `<stage>.state.json` status/attempt/output + `pipeline.log` tail；stalled 由 `now-updated_at>900` 派生显示 `stalled (resumable)`
  - 前次 stalled/failed 且 stage1 产物已落盘：`loopx-flow review 77 --resume` re-fork 从 stage2/check 续跑，head 漂移 case-insensitive compare fail-closed HEAD DRIFT
- **AC**:
  - status 4 种读取源：job handle JSON + stage_state_dir `*.state.json` + pipeline.log + completion marker .loopx/cache/reviews/
  - status 对 running 且 updated_at 旧于 STALL_SECONDS 报 stalled (resumable)，failed 时非零退出
  - resume 仅当句柄 resumable=true 且阶段1产物已落盘放行，日志证据无 stage1 重跑
  - crash 不发布评论（failed 路径不调 publish）
- **Scope**: `bin/loopx-flow` status/resume 分支 + `authentic-review.js` --job 对 resumable/stage_state_dir 同步
- **Verification**: E2E: status 含 stage 细节、stalled 注入旧 updated_at 显示、resume 日志无 stage1 标记、HEAD DRIFT 用大小写不一致 head 模拟 fail-closed、crash 无评论
- **Dependencies**: Story-REVIEW-ASYNC-2
- **REQ**: REQ-REVIEW-1/2/5, REQ-FAILCLOSED-1, ADR-0028 异步执行 决策 2/5

## Story-REVIEW-ASYNC-4: paths jobs 能力 + gc 清理 + failure handling

独立可验证：`lib/paths.js` 新增 jobs dir/gc 且 GC 仅清 terminal expired，crash 写 failed+last_error，全输出落 log_file，三文件边界干净。

- **ID**: Story-REVIEW-ASYNC-4
- **Persona**: 平台运维/开发者
- **Scenario**: `loopx-flow gc --days 0 --output json` 清理 `.loopx/jobs/` 中 published/failed 且 expired 的句柄与 paired log，active (1h 保护) 与 running 不清，symlink 不清，report 含 jobs 计数
- **AC**:
  - `resolveReviewJobsDir(repoRoot)` → `<root>/.loopx/jobs`
  - `gcReviewJobs({repoRoot,days,force,nowMs})` → {scanned,removed,expired,kept_active,kept_symlink}，仅清 terminal (published/failed) 且 expired，paired log 同删，1h 内 active 保护，symlink 保护
  - `gcWorkspaceArtifacts` 扩展含 jobs report
  - `authentic-review.js` `process.exit` monkey-patch：非零退出先写 failed + last_error再_origExit；global hooks `__loopx_updateJobPhase/__loopx_updateJobState` 写 phase/state；`reviewStateDir` hook 同步 stage_state_dir 到 handle
  - `persistReviewArtifact` 后写 published + artifact 绝对路径；catch 写 failed
  - worker 崩溃不发布评论，stdout/stderr 全落 log_file
- **Scope**: `lib/paths.js` + `bin/loopx-flow --gc` + `authentic-review.js` job hooks
- **Verification**: 单测 gcReviewJobs; lint 禁 bare mktemp; E2E gc 清理断言; crash E2E
- **Dependencies**: Story-REVIEW-ASYNC-2/3
- **REQ**: ADR-0014, REQ-FAILCLOSED-1, ADR-0028 异步执行 决策 3/4/7

## Sizing & Priority

| Story | Size | Priority | 独立验证产物 |
|---|---|---|---|
| Story-REVIEW-ASYNC-1 | M | P1 | state schema 单测 |
| Story-REVIEW-ASYNC-2 | L | P0 | async 秒级返回+父退出worker继续+E2E |
| Story-REVIEW-ASYNC-3 | L | P0 | status聚合+resume不重跑+E2E |
| Story-REVIEW-ASYNC-4 | M | P1 | paths gc单测+crash不发布+E2E |

> 增量 PR 声明 gap/下一 owner/可测性：本 Feature 单 PR 交付 4 stories；若拆：Story-REVIEW-ASYNC-2 先，可测 handle+detach；Story-REVIEW-ASYNC-3 可测 status/resume；Story-REVIEW-ASYNC-4 可测 gc/crash。
