# ADR-0028：审查管线异步执行（后台作业、状态机、完成标记）

- **状态**：Accepted
- **日期**：2026-12-01
- **关联**：Issue [#79](https://github.com/JustinIanAI/loopx-workflow/issues/79)（W13 专项）、[#78](https://github.com/JustinIanAI/loopx-workflow/issues/78)（超时硬编码）、PR [#80](https://github.com/JustinIanAI/loopx-workflow/pull/80)（可靠性前置）、PR [#89](https://github.com/JustinIanAI/loopx-workflow/pull/89)（Stage 1 执行器，已合入）、PR [#137](https://github.com/JustinIanAI/loopx-workflow/pull/137)（Stage 2 命令面，OPEN）、[ADR-0017](./archive/0017-review-pipeline-reliability.md)（可靠性前置：D1–D5 阶段状态/心跳/超时/重试/日志，Proposed）、[ADR-0013](0013-align-review-architecture-with-loopx-philosophy.md)（输入契约与两阶段解耦）、[ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令契约）、[ADR-0026](0026-review-governance.md)（复审轮次与 carryover）、`REQ-REVIEW-5`（本 ADR 新增）、`REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-FAILCLOSED-1`
- **编号说明**：`0016` 已由 W9（GitHub #47）落库为 [`0016-todo-sync-and-write-scope-boundary.md`](./archive/0016-todo-sync-and-write-scope-boundary.md)（Accepted），本文件不复用该编号。`0017` 已由 `0017-review-pipeline-reliability.md`（Proposed，可靠性）占用，本文件不复用该编号。`0028` 为本 ADR 的异步作业编号，**前置依赖 ADR-0017（可靠性）**，两者不是同一编号域。

## 背景

`loopx-flow review` 的产品契约长期只承诺「同步执行」：调用方盲等模型推理（可达 20 分钟以上），被超时误杀或退出后留下孤儿管线（Issue #78，实测真实评审耗时 23m30s）。PR #73 / #80 已合入可调超时预算 `REVIEW_TIMEOUT_MS/_MAX`、分阶段 `<stage>.state.json`、detached 心跳、`retry_incomplete_previous` 与结构化 `pipeline.log`，但当时的契约没有作业句柄、没有可查询状态、没有可续跑入口。

**当前事实：`main` 仅完成 Stage 1 执行器 async 化。** `skills/code-review/scripts/authentic-review.js:1740` 已改用异步 `spawn` 取代 `spawnSync`（PR #89 / `b5ca169`），`:2786` 注释明确「ADR-0017 Stage 1 起 main 为 async」（该注释与入口拒绝守卫由 PR #88 / `0a84e01` 补入）。**Stage 2 命令面仍未合入**：`--async/--status/--resume`、作业句柄与 detach 只存在于 `OPEN` 的 PR #137，`bin/loopx-flow` 上不存在这些子命令。

因此本 ADR 分两段承接：Stage 1 是对 `main` 既成实现的契约追认（见「治理例外：实现先于决策」）；Stage 2 是尚未实现的**目标态契约**，由 PR #137 按正常顺序（本 ADR → 设计 §8.4 → 实现）落地。本 ADR 不把这两段的时序混为一谈。

Stage 1 实现先于本 ADR 合入的时序是治理例外，单列见「治理例外：实现先于决策」一节。本 ADR 不把该顺序描述为正常流程，也不让 Stage 2 援引该例外。

## 决策

### 决策 1：作业句柄是一等本地文件契约

- schema `loopx_flow_review_job_v1`，路径 `.loopx/jobs/review-<pr>@<head10>.json`（`head10 = head_oid.slice(0, 10).toLowerCase()`），同目录配对日志 `review-<pr>@<head10>.log`。
- 字段固定为：`schema_version`、`pr`、`head_oid`（小写）、`state`、`phase`、`pid`、`started_at`、`updated_at`、`resumable`、`resume_from`、`log_file`、`stage_state_dir`、`artifact`、`last_error`。新增字段只能追加，不得改变既有字段语义。
- 句柄原子写（临时文件 + rename），只由持有该作业的进程写；读取方只读。

### 决策 2：状态机与派生状态

- 持久化状态只有四个：`queued`、`running`、`published`、`failed`。
- `running` 内的 `phase ∈ {evidence, stage1, stage2, check, publish}` 只是可观测摘要，阶段事实源仍是既有 `<stage>.state.json` 与 `pipeline.log`。
- `stalled` **不持久化**：读取方按 `state === "running" && now - updated_at > REVIEW_JOB_STALL_SECONDS` 派生（默认 900 秒，可被同名环境变量覆盖）。这样时钟漂移不会把卡死写成永久状态。
- `resumable` / `resume_from` 由 worker 在阶段之间更新；只有阶段 1 产物已落盘时才允许 `true`。

### 决策 3：完成标记与发布判据

- 「完成」只有一种判据：`.loopx/cache/reviews/<pr>@<head>.json` 存在，且 `cache.schema_version === "loopx_flow_review_cache_v1"`、`native_check.ok === true`、`result_payload.schema_version === "pull_request_review_result_v1"`。其中 `loopx_flow_review_cache_v1` 与 `loadReviewArtifact`（`authentic-review.js:132`）的缓存读取前置校验对齐（常量在 `authentic-review.js:78`），缺该字段的旧 v0 缓存一律视为 cache miss。句柄 `artifact` 在 `published` 时指向该绝对路径，未完成时为 `null`。
- `published` 只允许出现在 `persistReviewArtifact` 成功之后；任何失败路径不得写 `published`，也不得发布评论。

**完成标记读取约定（供调用方/外部轮询使用）**：

1. 路径公式：`<repo>/.loopx/cache/reviews/<pr>@<head>.json`，其中 `<pr>` 为 PR number，`<head>` 为远端 `headRefOid` 全量小写（读取方可按需用前 10 位定位 job 句柄，但完成判据必须读全量 `<pr>@<head>.json`）。
2. 完成即满足：文件存在、`JSON.parse` 成功、`cache.schema_version === "loopx_flow_review_cache_v1"`、`native_check.ok === true`、`result_payload.schema_version === "pull_request_review_result_v1"` 五条件**全部**成立。
3. 句柄 `.loopx/jobs/review-<pr>@<head10>.json` 的 `artifact` 字段在 `published` 时为上述完成标记的绝对路径，未完成时为 `null`；调用方不得仅以句柄 `state=published` 或 `artifact` 非空作为完成依据，必须额外核验完成标记内容。
4. 完成标记是可丢弃缓存但为**唯一完成权威**：LoopX `check-result` 语义的本职校验以该文件为准，不得以句柄、`stage_state_dir` 或日志替代。

### 决策 4：detach 边界必须诚实披露

- 支持的基线是 POSIX 本机：`spawn(..., { detached: true, stdio: ["ignore", logFd, logFd] })` + `child.unref()`，父进程立即退出；worker 的标准输出与错误全量落入 `log_file`，不得使用 pipe（父退出后 pipe 会挂起或毁掉子进程输出）。
- **容器、沙箱与受管进程组可能回收 detached 子进程**；这些环境应把审查本身当作 CI job，`review --help` 必须写明该边界，不得宣称全环境通用。
- 作业不得依赖任何外部平台 CLI/API/环境变量：仓库只提供句柄、完成标记与轮询节奏。

### 决策 5：命令语义

| 模式 | 语义 | 失败处置 |
| :--- | :--- | :--- |
| 默认（同步） | 保持既有行为：同步执行、同步发布 | 沿用 ADR-0017 可靠性 / `REQ-REVIEW-2` |
| `--async` | 同步完成便宜前置校验（`gh` 可用、owner/repo 可解析、PR 合法），落 `queued` 句柄后 fork worker 并立即返回句柄路径，退出 0 | 前置校验失败不落句柄，非 0 |
| `--status` | 纯读：句柄 + `stage_state_dir` 的 `*.state.json` + `pipeline.log` 尾部 + 完成标记；`stalled` 派生；**不触发模型** | 句柄 `failed` 时非 0；句柄缺失非 0 |
| `--resume` | 仅当 `resumable === true`、阶段 1 产物已落盘、且远端 head 与句柄 `head_oid` 大小写不敏感相等时，re-fork 从 `resume_from` 续跑 | 任一条件不满足即 fail-closed（含 `HEAD DRIFT`），不得重跑阶段 1 冒充续跑 |

### 决策 6：复用既有状态与预算，不建第二套

- 阶段状态、心跳、重试与超时语义全部沿用可靠性契约（`0017-review-pipeline-reliability.md` D1–D5）；句柄只聚合，不复制、不替代。
- 不新增超时规则；预算仍由 `REVIEW_TIMEOUT_MS` / `REVIEW_TIMEOUT_MS_MAX` 决定。
- worker 崩溃走 `failed` + `last_error`，不发布评论；全量输出留在 `log_file` 供取证。

### 决策 7：GC 边界

- `loopx-flow gc` 扩展清理 `.loopx/jobs/`：只删 `published` / `failed` 且过期的句柄与配对日志；1 小时内活跃作业与 `running` 一律保留；symlink 不跟随、不删除。
- 清理数量进入 `--gc --output json` 的 jobs 报告，缺失即为未实现。

### 决策 8：执行器必须是异步 spawn，不得回退 spawnSync

- Stage 1 的核心增量是 `authentic-review.js:1740` 用异步 `spawn` 取代 `spawnSync`：模型子进程不得再阻塞调用方事件循环与进程生命周期（`:2786`）。
- 异步执行不得改变既有退出码与 `stderr` 判定契约（`runEntry` 统一收口未捕获 rejection），否则会丢失 `[NOT_VERIFIED]` 诊断并误判「审查已跑完」。
- 该增量是本 ADR 的产品承诺；任何回退到 `spawnSync` 的实现变更都视为违反 `REQ-REVIEW-5`。

## 治理例外：实现先于决策

本 ADR 是**倒序落地**：Stage 1 实现先合入 `main`，决策与契约后补。事实与补偿必须显式记录，不得包装成正常流程。

**已发生的顺序**

- Stage 1（执行器 `spawnSync` → 异步 `spawn`）已经 PR [#89](https://github.com/JustinIanAI/loopx-workflow/pull/89)（`b5ca169`，2026-11-28 合入）进入 `main`：`skills/code-review/scripts/authentic-review.js:1740` 为异步 `spawn`，`:2786` 注释声明「ADR-0017 Stage 1 起 main 为 async」（该注释与入口拒绝守卫由 PR [#88](https://github.com/JustinIanAI/loopx-workflow/pull/88) `0a84e01` 补入）。
- Stage 1 进入 `main` 时，仓库里没有对应的 `REQ-*`、ADR 或设计小节承接它。
- **Stage 2 未进入 `main`**：`bin/loopx-flow` 上不存在 `--async/--status/--resume`，这些子命令与作业句柄只在 `OPEN` 的 PR #137。Stage 2 不构成本例外的既成事实。

**原因**

- Issue #78 实测单次真实评审阻塞 23m30s，同步调用在长程 Agent 任务里持续造成超时误杀与孤儿管线，属于必须优先止血的阻塞缺陷；先落实现是当时的止血取舍。

**补偿项（本 PR 内逐项完成，交 Owner 在 Gate2 一并签核）**

1. **设计同步**：`docs/design/loopx-workflow-design.md` §3.1 补 `--async/--status/--resume` 语义，新增 §8.4（标注 Stage 2 为目标态），§9 资产补 `.loopx/jobs/`，§10 失败矩阵补异步作业行。
2. **REQ 回写**：`docs/prd/loopx-workflow.md` 的 `REQ-REVIEW-5` 承接异步作业契约与完成判据。
3. **完成判据恢复**：补回 `cache.schema_version === "loopx_flow_review_cache_v1"`，与 `loadReviewArtifact`（`authentic-review.js:132`）对齐。
4. **编号归位**：本 ADR 使用 `0028`，不复用已被可靠性 ADR 占用的 `0017`。
5. **Owner 签核**：ADR 状态为 `Accepted`，由 Owner 在 PR 上发布 `adr-accepted: docs/adr/0028-async-review-execution.md` + 新 head 的授权评论，并在 Gate2 一并签核本例外。

**边界**

- 本例外的范围**仅限 Stage 1**。Stage 2（`--async/--status/--resume`、作业句柄、detach）不得援引本节先行，必须按正常顺序落地：本 ADR Accepted → 设计 §8.4 定稿 → PR #137 实现并合入。
- 本 ADR **不据此追认后续同类例外**：任何新的「实现先于决策」都必须走正常顺序（ADR → PRD/设计 → 实现），不得引用本节作为先例。
- 本节不改变 ADR-0017（可靠性，Proposed）的效力，也不把其提案项追认为已实现。
- **#137 收口约束**：PR #137 合入前必须 rebase 于本 ADR 之上，删除其分支内的 `docs/adr/0017-async-review-execution.md` 与 `docs/adr/0027-async-review-job.md`，并把 design/PRD 指针改指 ADR-0028。

## 否决

- **常驻 runner + 队列 + 文件锁**：引入第二套进程生命周期与状态机，违反「不新建第二套阶段状态」与零外部依赖；锁在网络文件系统/容器下不可靠。
- **把整个 review 丢给持续集成交互**：平台耦合，仓库将依赖特定平台的交互；detach 边界之外的环境应由使用方把 review 当 CI job，而不是让仓库感知平台。
- **父进程 pipe 输出或同步阻塞轮询**：父退出会挂起或杀死子进程，等于没有异步。
- **把 `stalled` 写成第五个持久化状态**：读取时钟差异会被固化，恢复语义错。
- **用本地缓存或句柄替代原生 `check-result` 作为完成判据**：形成第二权威源，违反 ADR-0008 / ADR-0017 可靠性 D5。
- **回退到 `spawnSync` 以求实现简单**：等于撤销本 ADR 的核心增量并复活 Issue #78 的阻塞缺陷。

## 修订

- **PRD**：新增 `REQ-REVIEW-5`（异步作业：句柄、状态机、命令语义、detach 边界与 GC，含缓存完成判据）；`REQ-REVIEW-2` 不新增条目。
- **设计**：§3.1 `review` 命令行补 `--async/--status/--resume`；新增 §8.4「异步审查作业（ADR-0028）」；§9 资产补 `.loopx/jobs/`；§10 失败矩阵补异步作业行。以上随本 PR 一并落库。
- **退役**：无。同步路径保留为默认，不删除。

## 不做什么

- 不修改 LoopX 原生 `pr-review` 的队列、`review-batch`、`autonomous-observation` 或结论有效性语义。
- 不自动回写任何外部任务系统或项目管理工具。
- 不改变 `REQ-REVIEW-1` 的五段式版式与发布条件，也不改变 Gate1 / Gate2 授权主体。
- 不把异步作业扩展成通用任务队列；只服务 `review`。

## 验收

- [ ] `review --async` 秒级返回句柄，父进程退出后 worker 继续至 `published`，全输出落 `log_file`。**依赖 PR #137，未合入前不可核验。**
- [ ] `review --status` 纯读、阶段细节来自既有 `<stage>.state.json`，`stalled` 由旧 `updated_at` 派生，`failed` 时非 0。**依赖 PR #137，未合入前不可核验。**
- [ ] `review --resume` 日志证明未重跑阶段 1；`HEAD DRIFT` 与不可续跑场景 fail-closed。**依赖 PR #137，未合入前不可核验。**
- [ ] worker 崩溃写 `failed` + `last_error`，不发布评论。**依赖 PR #137，未合入前不可核验。**
- [ ] `gc` 只清 terminal 且过期的句柄与配对日志，活跃作业与 symlink 受保护。**依赖 PR #137，未合入前不可核验。**
- [ ] 全文无外部平台引用；`--help` 含 POSIX detach 边界。**依赖 PR #137 的 `bin/loopx-flow`，本 PR 不可核验，由 #137 承接。**
- [ ] 完成标记读取约定：路径 `.loopx/cache/reviews/<pr>@<head>.json`；判据为 `cache.schema_version === "loopx_flow_review_cache_v1"`、`native_check.ok === true` 与 `result_payload.schema_version === "pull_request_review_result_v1"` 同时成立。

## 实现收敛注记（#151）

既有决策 1/4/6 的并发安全与 CLI 语义不变：作业级所有权直接原子发布在句柄 pid 中，不再维护独立 `.claim` 与父进程 pid 回写。复用 state-kernel 的单胜者发布和死亡记录独占回收协议；阶段目录锁不变。短生命周期 IPC 仅确认启动结果，立即断开，不承载评审输出或后续生命周期。此项是既有互斥保证的实现收敛，不改变状态机、预算、完成判据或 Gate 授权。
