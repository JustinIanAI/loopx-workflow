# Architecture Decisions: review-async-job
- **Status**: APPROVED BY HUMAN (zshugehard@2026-11-30 16:31:14)
- **Feature**: review-async-job
- **ADR Refs**: ADR-0017 (review pipeline async execution / reliability), ADR-0013 (review arch with LoopX philosophy), ADR-0011 (evidence traceability), ADR-0014 (temp artifact path), ADR-0010 (command contracts)
- **PRD Refs**: REQ-REVIEW-1/2/3/4, REQ-FACADE-1/2, REQ-CAPABILITY-1, REQ-FAILCLOSED-*, REQ-CHECKPOINT-1

## 1. 问题与承重假设（it-depends 消除）

**问题**：`bin/loopx-flow review` 同步阻塞调用方生命周期，无作业句柄、无状态查询、无续跑，模型慢推理绑死调用方。需要 `--async/--status/--resume` + 作业句柄 `.loopx/jobs/review-<pr>@<head10>.json` + detach/stdio 重定向 + 聚合既有 `<stage>.state.json` & `pipeline.log` + gc 清理。

**承重假设**：
- H1: 既有 `<stage>.state.json` 契约稳定（来自 PR #73），`reviewStateDir` / `reviewStateDirForResume` / `runStageWithState` / `REVIEW_TIMEOUT_MS/_MAX` / `pipeline.log` 可复用，句柄只聚合不复制第二套状态机。来源：ADR-0017 D3。
- H2: POSIX `detached:true + unref + stdio ['ignore', logFd, logFd]` 本机可靠存活，容器/沙箱无效需诚实写入 help。来源：ADR-0017 实现边界 2/5。
- H3: 完成标记 `.loopx/cache/reviews/<pr>@<head>.json` 判据与 `loadReviewArtifact` 一致 (`native_check.ok && result_payload.schema_version == pull_request_review_result_v1`)，`published` 时句柄 artifact 指向它。来源：ADR-0017 完成标记。
- H4: `stalled` 不持久化，由读取方派生 `running && now-updated_at > REVIEW_JOB_STALL_SECONDS(900)`。来源：ADR-0017 状态机。
- H5: `--status` 纯读不触发模型；`--resume` 需 resumable 且 stage1 产物已落盘，HEAD漂移 case-insensitive 拒绝；worker crash 不发布评论，全输出落 log_file。
- H6: 命令治理边界：只在 `bin/loopx-flow` 与 `authentic-review.js` / `lib/paths.js` 实现，零外部平台 CLI/API/env，仓库只提供句柄、完成标记与轮询节奏。

## 2. 方案对比（≥2 选项，代价/风险/寿命/可逆性/证据与测试方向）

### 选项 A: 文件句柄 + fork detached 子进程 + 内部 --job worker 模式（推荐）

- **设计**: `bin/loopx-flow review` 的 `--async` 分支同步做便宜的 fail-closed 校验（gh、owner/repo、PR非异常），落 queued 句柄 `loopx_flow_review_job_v1`，fork 子进程执行 `node authentic-review.js --pr --repo --job <handle> --model ...`，stdio 重定向到 log_file，父进程立即 exit 0 返回句柄。worker 复用同一套 `main()`，仅在关键节点写句柄 phase/state。`--status` 聚合 `*.state.json` + `pipeline.log` tail。`--resume` 校验 resumable + 产物，re-fork。lib/paths.js 新增 `resolveReviewJobsDir` / `gcReviewJobs`，gc 仅清 terminal+expired。
- **代价**: 需处理 logFd 打开、spawn_script 临时文件、child.unref 时机、process.exit 猴子补丁、job handle 原子写、spawn 失败回退 path。
- **风险**: detach 在容器/沙箱无效（需 help 边界说明）；并发重入需同 head 去重；logFd 泄漏导致父挂起（必须 `['ignore', logFd, logFd]` 而非 pipe）。
- **寿命/可逆**: 逆向仅删 jobs 目录与新增分支，不影响既有同步链路；契约稳定，handle schema v1 可扩展。
- **证据/测试**: 单测验证 schema/load/save/resumable/stall 判定；E2E 用 fake gh/loopx/codex 验证 async 秒级返回、parent退出worker继续、status含stage细节、resume不重跑stage1、crash不发布、stdout全落log、gc清理。

### 选项 B: 队列 + 后台常驻 runner + 文件锁（备选，不推荐）

- **设计**: 引入独立 runner 进程轮询 `.loopx/jobs/queue/*.json`，用文件锁抢占，worker 由 runner spawn。
- **代价**: 需常驻进程生命周期管理、锁竞争、队列清理、心跳超期策略，引入第二套状态机与 runner 契约。
- **风险**: 违反 ADR-0017 D6 零外部依赖 + 不新建第二套阶段状态；runner 崩溃导致 queue 堆积；与原生 `pr_review_queue` target key 去重语义冲突；单进程锁在 NFS/容器下不可靠。
- **证据**: 需额外 runner 存活与锁正确性证据，复杂度高于 A 且无收益。
- **结论**: 排除。

### 选项 C: 直接把整个 review 放到 CI job / Task 系统异步（备选，禁止）

- 违反约束：不允许引用/感知任何上层编排或项目管理工具，仓库只依赖 node/gh/loopx + fs/OS 原语。本选项禁止。

## 3. 推荐方案与取舍

选择 **A**。理由：
- 与 ADR-0017 D1-D6 精确对齐：复用既有 `<stage>.state.json` + `REVIEW_TIMEOUT_MS/_MAX` + completion marker，不建第二套状态机。
- POSIX detached 边界已在 ADR 明确，help 自含说明，诚实不伪装全环境通用。
- 实现边界最小：三文件改动 `bin/loopx-flow` (branch) + `authentic-review.js` (internal --job) + `lib/paths.js` (jobs dir + gc)，符合 delete-first 反熵增。
- 与 PR #73 / 现有 main 已合入的 stage state 能力兼容（`reviewStateDirForResume` discovery）。

## 4. 契约影响（Contract Impact）

- `bin/loopx-flow` 新增 `review --async/--status/--resume` 分支，`--help` 扩展 Modes 与 POSIX 边界，`REVIEW_ASYNC_MODE` 环境变量（test-only）：command 契约变化，已在 ADR-0017 预览，AC 覆盖。
- `authentic-review.js` 新增内部 `--job <path>` worker 模式（内部 flag，非用户公开）：扩展但不破坏原有 CLI。
- `lib/paths.js` 新增 `resolveReviewJobsDir` / `gcReviewJobs` + gc report 扩展：public API 新增，不破坏旧调用。
- 无持久化状态机第二套、无外部平台引用、无新超时规则（沿用 REVIEW_TIMEOUT）。

## 5. 验证计划

- 单测：`resolveReviewJobsDir` / `gcReviewJobs` / job schema 读写/stall/resumable。
- 本地 4 门禁：typecheck/lint/build/unit 全绿。
- E2E（capability-probe 风格 fake gh/loopx/codex）：async 秒级返回句柄 + parent退出worker继续 + status聚合stage细节 + resume不重跑stage1 + crash不发布 + stdout全落log_file。
- Gate1/2 人工授权：本阶段 Gate1 `loopx-flow approve contract review-async-job` 按 `single_owner` 验 `accepted_by=JustinIanAI` gate=1 评论 + SHA256 锁 + user_gate。

## 6. 风险与缓解

| 风险 | 缓解 |
|---|---|
| detached 在容器/沙箱无效 | help 写入环境边界，不假装通用；E2E 本机验证 |
| logFd 未重定向导致父挂起 | 强制 `['ignore', logFd, logFd]`，code-review 检查项 |
| head_oid 提取解析错误导致 handle 文件名 JSON 污染 | gh pr view `--jq .headRefOid` plain 返回，失败回退 gh JSON + jq 分离；单测覆盖 |
| 并发重入同 head | status 发现 running 未 expired 时拒接新 async 或提示 resume |
| spawn_script 裸 mktemp 触发 lint 门禁 | 用 `$LOOPX_TMP_DIR/...` 前缀 |

## 7. 回滚

- 删除 `.loopx/jobs/` 句柄与日志。
- `bin/loopx-flow` 去除 async/status/resume 分支回同步唯一路径。
- `authentic-review.js` 去除 --job 模式与 job hooks。
- `lib/paths.js` 去除 jobs dir/gc 函数。
- 不影响既有 sync review 链路。

## 8. 依赖与决策链

- 依赖 ADR-0017 Accepted（已在主干 docs/adr/0017-review-pipeline-reliability.md 为 Proposed，需与本 Feature 对齐为正式 Accepted 语义，引用 REQ-* 索引）。
- 依赖 PR #73 已合入的 `<stage>.state.json` / `pipeline.log` / `REVIEW_TIMEOUT_MS` / heartbeat 能力（main 已有）。
- 依赖 `loopx pr-review --help` 含 `--check-merge-readiness --check-result --print-policy-revision` 能力探针。

## 9. 落款

待 Gate1 人工授权后由 `loopx-flow approve contract` 命令写入 `APPROVED BY HUMAN` 落款（前置不作 Gate1 阻断，按 AGENTS.md & #109 fix）。
