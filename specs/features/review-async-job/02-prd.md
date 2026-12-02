# Lean PRD: review-async-job

- **Feature**: review-async-job
- **Goal**: review-async-job-goal
- **ADR**: ADR-0028 异步执行 (0028-async-review-execution.md：句柄、状态机、完成标记、detach 边界与命令语义——本切片产品行为的正文), ADR-0017 可靠性 (0017-review-pipeline-reliability.md：D1–D5，阶段状态/心跳/超时复用), ADR-0013 (review architecture), ADR-0011 (evidence traceability), ADR-0014 (tmp artifact 路径约束), ADR-0010 (command contracts)
- **Design**: §3.1 命令表 review 行；§8.4 异步审查作业（ADR-0028 异步执行）；§9 资产（`.loopx/jobs/`）；§10 失败矩阵
- **REQ Coverage**: `REQ-REVIEW-5`（本切片主需求）、`REQ-REVIEW-1/2`、`REQ-FACADE-1/2`、`REQ-CAPABILITY-1`、`REQ-FAILCLOSED-1`、`REQ-PR-BODY-1`、`REQ-CAPSULE-1`、`REQ-CHECKPOINT-1`

## 1. 核心目标与用户旅程

**背景**：`bin/loopx-flow review` 在调用方侧仍是「一次同步调用跑完整条管线」：调用方必须全程占用（单次真实评审约 23m30s，#78），被超时误杀或主动退出就留下孤儿管线，且没有作业句柄、没有可查询状态、没有可续跑入口。模型执行器本身已不是阻塞点——PR #89 已把执行器从 `spawnSync` 换成异步 `spawn`（`authentic-review.js:1740`），PR #73 已合入 `REVIEW_TIMEOUT_MS/_MAX`、分阶段 `<stage>.state.json`、detached 心跳、`retry_incomplete_previous` 与结构化 `pipeline.log`。本 Feature 落实 ADR-0028 异步执行的产品行为，补齐调用方侧的作业模型：前置便宜校验同步完成，校验通过后落句柄、fork detached worker、立即返回；worker 复用同一套管线，仅在关键节点写句柄；完成标记沿用 `.loopx/cache/reviews/<pr>@<head>.json`；`--status` 纯读聚合既有 stage state；`--resume` 同 head 续跑；`gc` 清理 terminal expired 句柄。

**用户旅程**：
1. 开发者 `loopx-flow review 77 --async` — 秒级返回句柄路径 `state=queued`，exit 0。
2. 开发者关闭终端，worker 继续跑完：父退出不牵死子（detached + logFd 重定向 + unref）。
3. 开发者 `loopx-flow review 77 --status` — 显示 `running phase=stage1 pid=... updated_at=...` 且阶段细节来自 `<stage>.state.json` 与 `pipeline.log`，纯读不触发模型。
4. worker 完成：句柄 `published`，`artifact` 指向 `.loopx/cache/reviews/77@<head>.json`；可信完成要求三条同时成立（`cache.schema_version==="loopx_flow_review_cache_v1"`、`native_check.ok`、`result_payload.schema_version==="pull_request_review_result_v1"`），任何调用方读此一文件即知完成。
5. 若卡死：`status` 派生 `stalled (resumable)`（`now-updated_at > REVIEW_JOB_STALL_SECONDS=900`），不持久化 stalled。
6. 开发者 `loopx-flow review 77 --resume` — 可续跑时从 stage2/check 续跑，日志证明未重跑 stage1；head 漂移 fail-closed。
7. 若 worker 崩溃：句柄 `failed` + `last_error`，不发布评论，stdout/stderr 全落 `log_file`。
8. `loopx-flow gc` 清理过期 published/failed 句柄与 paired log。

## 2. 需求切片（REQ → 本 Feature 映射 + 验收证据）

### REQ-REVIEW-5（异步审查作业，承接 ADR-0028 异步执行 决策 1–7）
- **切片**：`review --async/--status/--resume` 三种模式与默认同步路径；句柄 schema `loopx_flow_review_job_v1` 落 `.loopx/jobs/`；持久化状态仅 `queued/running/published/failed`，`stalled` 由读取方派生；完成判据只认 `.loopx/cache/reviews/<pr>@<head>.json` 且 `cache.schema_version==="loopx_flow_review_cache_v1"`、`native_check.ok`、`result_payload.schema_version==="pull_request_review_result_v1"` 三条同时成立（缺 schema 的旧 v0 缓存视为 cache miss）；detach 仅 POSIX 本机，`--help` 披露边界；`gc` 只清 terminal 且过期句柄。
- **证据**：单测句柄 schema/stall/resumable/gc；E2E 覆盖 async 秒级返回、父退出 worker 继续、status 纯读、resume 不重跑阶段 1、crash 不发布、全输出落 `log_file`。

### REQ-REVIEW-2（两阶段解耦 + 文件/stdin 契约）
- **切片**：worker 模式复用现有 `main()`、`reviewStateDir`、`runStageWithState`，不新建第二套阶段状态机。
- **证据**：`authentic-review.js` 内部 `--job` 分支只增写句柄 phase/state；stage 目录由既有 `reviewStateDir` 产出，job 句柄 `stage_state_dir` 指向它；`--status` 读 `*.state.json` + `pipeline.log` 聚合。

### REQ-REVIEW-1（五段式报告契约）
- **切片**：完成标记仍为 `persistReviewArtifact` 产物，`published` 才视为完成；报告结构不变。
- **证据**：E2E 中 artifact 存在且 `cache.schema_version==="loopx_flow_review_cache_v1" && native_check.ok && result_payload.schema_version==="pull_request_review_result_v1"`；构造 v0 缓存断言判为「未完成」；`--status` 不产报告，只报状态。

### REQ-FACADE-1 / REQ-FACADE-2 / REQ-CAPABILITY-1
- **切片**：`bin/loopx-flow` 新增 `review --async/--status/--resume` 分支，`--help` 自含 Modes 与 POSIX 边界；能力探针 `loopx pr-review --help` 需含 `--check-merge-readiness --check-result --print-policy-revision`，`policy_revision` 来自 `agent_response_contract.review_execution_contract`。
- **证据**：`./scripts/preflight-check.sh --fix` + `loopx-flow doctor` PASS；`loopx pr-review --help` 探针信号 PASS。

### REQ-FAILCLOSED-1
- **切片**：前置校验（gh、owner/repo、PR 非异常）、非法 reasoning-effort/空值/控制字符、resume 不可续跑、HEAD DRIFT 均 fail-closed；worker 崩溃走 `failClosed()` 写 failed 不发布。
- **证据**：单测覆盖 fail-closed 分支；E2E 中 crash 场景无评论发布 + failed 状态。

### ADR-0014（临时工件路径约束）
- **切片**：spawn_script 用 `mktemp "$LOOPX_TMP_DIR/review-spawn-XXXXXX"`，禁止裸 mktemp；job/log 文件落在 `.loopx/jobs/`，stage state 落 `.loopx/state/review-pr*/`。
- **证据**：lint 禁 bare mktemp；`gc` 扩展清理 jobs，`resolveReviewJobsDir` / `gcReviewJobs` 单测；`--gc --output json` 含 jobs 计数。

### REQ-CAPSULE-1 / REQ-CHECKPOINT-1
- **切片**：本胶囊产出 00-INDEX/01-decisions/02-prd/03-stories/04-contract/05-evidence + receipt，经 Gate1 SHA256 锁 + user_gate。
- **证据**：`loopx-flow check` 4 门禁 + `change-quality verify` Receipt；PR 含 `<!-- loopx-topic -->`。

### REQ-PR-BODY-1
- **切片**：`pr create` 正文四段 + 验证矩阵 + Real-vs-Mock + 六问，逐文件说明来自真实 diff。
- **证据**：PR body 检查。

## 3. 承重假设矩阵（来源+反例+探测+失败影响）

| # | 假设 | 来源 | 反例 / 红队攻击 | 探测 | 失败影响 |
|---|---|---|---|---|---|
| H1 | 既有 `<stage>.state.json`、stateDir、pipeline.log、REVIEW_TIMEOUT_MS/_MAX 可复用，句柄只聚合 | ADR-0028 异步执行 决策 2/6 + ADR-0017 可靠性 D3 + PR#73 已合入 main | stage state schema 变更未同步，job 读不到 resumable；runStageWithState 缺 deadline 转发 | `reviewStateDirForResume` 单测 + status 聚合验证 | 第二套状态机漂移，resume 语义错 |
| H2 | POSIX detached+unref+stdio重定向本机可靠，容器无效诚实披露 | ADR-0028 异步执行 决策 4（detach 边界） | 沙箱回收进程组导致 worker 被杀；logFd 未重定向父挂起 | E2E: async 后父退出 worker 继续 + log 全落；help 含边界 | 异步假成功，父阻塞或子被杀无感知 |
| H3 | 完成标记 `.loopx/cache/reviews/<pr>@<head>.json` 判据与 loadReviewArtifact 一致 | ADR-0028 异步执行 决策 3（完成标记） | artifact schema_version 不匹配或 native_check.ok=false 被误判完成 | E2E 验 published artifact 判据 | 调用方误读完成，Review 未发布却认为完成 |
| H4 | stalled 不持久化，由读取方派生 now-updated_at>900 | ADR-0028 异步执行 决策 2（状态机） | worker 心跳停但 updated_at 仍新；STALL_SECONDS 环境覆盖未验证 | status 对 stalled 注入 updated_at 旧时间单测 | 卡死进程永 running，无法触发 resume |
| H5 | --status 纯读不触发模型；--resume 需 resumable+产物+同head，漂移拒绝 | ADR-0028 异步执行 决策 5（命令语义表） | resume 强制放行导致 stage1 重跑或 prompt 丢失；status 误触发 spawn | E2E: resume 不重跑 stage1 日志证据 + HEAD DRIFT 拒绝单测 | 资源浪费、结果不一致 |
| H6 | 零外部平台依赖，仓库只提供句柄/完成标记/轮询节奏 | ADR-0028 异步执行 决策 4/6 | 引入任务系统 env/CLI/API | grep 仓库无外部平台引用；code-review 检查 | 平台耦合，违反架构边界 |
| H7 | 前置便宜校验同步：gh/owner/repo/PR 合法性 | ADR-0028 异步执行 决策 5 | PR Draft/不存在未 fast-fail | 校验分支单测 | queued 无效 job，gc 堆积 |
| H8 | crash 不发布评论，全输出落 log_file | ADR-0028 异步执行 决策 6 + 验收 | worker 异常退出仍走 publish 路径 | E2E crash 场景 assert 无评论文件 + log 包含 stdout/stderr | 误发布错误报告 |

## 4. 范围（Scope）

**In**:
- `bin/loopx-flow review --async` 快速返回句柄 + fork detached worker（handled via spawn_script + logFd + unref）
- `bin/loopx-flow review --status <pr>` 聚合 `*.state.json` + `pipeline.log` + 句柄
- `bin/loopx-flow review --resume` 同 head 续跑，日志证明不重跑 stage1
- `skills/code-review/scripts/authentic-review.js --job <path>` 内部 worker 模式：复用 main()，关键节点写 phase/state，`process.exit` 猴子补丁写 failed，publish 写 published+artifact
- `lib/paths.js` `resolveReviewJobsDir` / `gcReviewJobs` + gc 扩展
- `--help` Modes 与环境边界说明，`REVIEW_ASYNC_MODE` test-only env
- E2E + 单测 + 4 门禁

**Out**:
- 第二套阶段状态机（禁止）
- 新超时预算语义（沿用 REVIEW_TIMEOUT_MS/_MAX）
- 任务系统/外部平台写入/轮询结果的自动回写（不在仓库实现）
- Runner 常驻进程/队列/文件锁
- docs/adr 产品正文（本切片产品行为已落库为 ADR-0028 异步执行并置 Accepted，胶囊只引用）

## 5. 验证计划（Verification Plan）

- 单测（Stage 5 在 `tests/unit/review-async-executor.test.js` 新增；main 现有 187 行只覆盖 Stage 1 执行器）：job handle schema v1 字段校验、resolveReviewJobsDir、gcReviewJobs terminal+expired、stalled 派生、resumable 判定、artifact 指向完成标记（含 v0 缓存不算完成）。
- 4 门禁：`npm run typecheck/lint/build/test`（test 至少覆盖新增 paths 函数）。
- E2E（POSIX 本机）：fake `gh`（repo view / pr view with --jq handling / diff）、fake `loopx`（pr-review packet with review_template + agent_response_contract.policy_revision + check-result ok + merge-readiness ready + doctor json + --version）、fake `codex` sleep 产 review_body JSON。
  1. `loopx-flow review 77 --async` 秒级返回句柄 `.loopx/jobs/review-77@<head10>.json`，state=queued→running。
  2. 父进程退出后 worker 继续跑完 artifact 存在 + published。
  3. `--status` 报 state/phase/pid/updated_at/resumable，且 stage 细节来自 `<stage>.state.json`，pipeline.log tail 可见。
  4. `--resume` 日志无 stage1 重跑痕迹，phase 从 stage2/check 起。
  5. worker 崩溃（mock codex 非零）→ failed + last_error，不发布评论，全输出落 log_file。
  6. `loopx-flow gc` 清 published/failed expired + paired log，active 1h 保护，symlink 保护。
- 能力探针：`loopx pr-review --help` 含所需 flags，`loopx-flow doctor` PASS。
- Gate1：`loopx-flow approve contract review-async-job` 按 `single_owner` 验 `accepted_by=JustinIanAI` gate=1 评论 + SHA256 锁 + user_gate，写 FROZEN&APPROVED。
- Gate2：`release-approve` + `merge` 二次 HEAD 校验 Squash。

## 6. 依赖与顺序

- 依赖 PR #73 已合入 main 的阶段 state / pipeline.log / heartbeat / timeout 能力（ADR-0017 可靠性 D1–D5）。
- 依赖 ADR-0028 异步执行（Accepted）与 `REQ-REVIEW-5`：异步作业的句柄、状态机、完成标记、detach 边界与命令语义以 ADR-0028 异步执行为唯一正文，本胶囊不另立产品决策。
- 前置：`gh` + `loopx` + `node` 可用，repoRoot 可解析。
- 后继：Gate1 后的 Stage5-8。

## 7. 不做

见 §4 Out + ADR-0028 异步执行「不做什么」：不引入外部平台 CLI/API/env，不自动回写任务系统，不改 LoopX 原生门禁/`check-result`/`review_template` 五段式，不新建第二套阶段状态机，不重定义超时。

## 8. 验收标准（对应 ADR-0028 异步执行 验收 checklist）

- 本机 `--async` 秒级返回句柄，父退出 worker 继续
- `--status` 报准 state/phase 且阶段细节读自既有 `<stage>.state.json`
- `--resume` 续跑不重跑阶段1（日志证据）
- worker 崩溃不发布评论
- stdout/stderr 全量落入 `log_file`
- `gc` 清理语义符合 ADR-0028 异步执行 决策 7
- 全文无外部平台引用，零外部依赖
- 实现仅 `bin/loopx-flow` + `authentic-review.js` + `lib/paths.js` 三处，无第二状态机

## 9. 附：handle JSON 示例（ADR-0028 异步执行 决策 1）

```json
{
  "schema_version": "loopx_flow_review_job_v1",
  "pr": 77,
  "head_oid": "e2ee74...",
  "state": "running",
  "phase": "stage1",
  "pid": 12345,
  "started_at": "2026-11-27T...",
  "updated_at": "2026-11-27T...",
  "resumable": true,
  "resume_from": "stage2",
  "log_file": ".loopx/jobs/review-77@e2ee74....log",
  "stage_state_dir": ".loopx/state/review-pr77-.../",
  "artifact": null,
  "last_error": null
}
```
