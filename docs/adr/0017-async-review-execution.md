# ADR-0017：审查管线异步执行（后台作业、状态机、完成标记）

- **状态**：Accepted
- **日期**：2026-12-01
- **关联**：Issue [#79](https://github.com/JustinIanAI/loopx-workflow/issues/79)（W13 专项）、[#78](https://github.com/JustinIanAI/loopx-workflow/issues/78)（超时硬编码）、PR [#80](https://github.com/JustinIanAI/loopx-workflow/pull/80)（可靠性前置）、[ADR-0017 前置可靠性契约](0017-review-pipeline-reliability.md)（D1–D5 阶段状态/心跳/超时/重试/日志，见本仓同编号可靠性 ADR，本文件为异步作业扩展）、[ADR-0013](0013-align-review-architecture-with-loopx-philosophy.md)（输入契约与两阶段解耦）、[ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令契约）、[ADR-0026](0026-review-governance.md)（复审轮次与 carryover）、`REQ-REVIEW-5`（本 ADR 新增）、`REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-FAILCLOSED-1`
- **编号说明**：`0016 文件（W9 预留，未落库）` 已由 W9（GitHub #47）预留给 `0016-todo-sync-and-write-scope-boundary.md`，不得占用；本 ADR 占用 `0017`，为异步执行模型的产品行为正文。`0017-review-pipeline-reliability.md` 为本 ADR 的前置可靠性契约（PR #73 已合入），与本文件共同构成 0017 域。

## 背景

`loopx-flow review` 同步阻塞调用方：模型推理可达 20 分钟以上，调用方盲等、被超时误杀或退出后留下孤儿管线（Issue #78）。PR #73 已合入可调超时预算 `REVIEW_TIMEOUT_MS/_MAX`、分阶段 `<stage>.state.json`、detached 心跳、`retry_incomplete_previous` 与结构化 `pipeline.log`，但模型步骤仍以同步方式占用调用方生命周期。调用方没有作业句柄、没有可查询状态、没有可续跑入口；同一行为此前只存在于实现里，没有产品需求与 ADR 承接。

本 ADR 把「审查作为后台作业」定为产品行为：句柄 schema、状态机、完成标记、detach 边界与命令语义是产品级承诺；具体怎么实现（fork / 队列 / 平台）由 Feature 胶囊的 `01-decisions.md` 记录取舍，并受本 ADR 约束。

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

- 「完成」只有一种判据：`.loopx/cache/reviews/<pr>@<head>.json` 存在，且 `native_check.ok === true`、`result_payload.schema_version === "pull_request_review_result_v1"`。句柄 `artifact` 在 `published` 时指向该绝对路径，未完成时为 `null`。
- `published` 只允许出现在 `persistReviewArtifact` 成功之后；任何失败路径不得写 `published`，也不得发布评论。

**完成标记读取约定（供调用方/外部轮询使用）**：

1. 路径公式：`<repo>/.loopx/cache/reviews/<pr>@<head>.json`，其中 `<pr>` 为 PR number，`<head>` 为远端 `headRefOid` 全量小写（读取方可按需用前 10 位定位 job 句柄，但完成判据必须读全量 `<pr>@<head>.json`）。
2. 完成即满足：文件存在、`JSON.parse` 成功、`native_check.ok === true`、`result_payload.schema_version === "pull_request_review_result_v1"` 四条件**全部**成立。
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

## 否决

- **常驻 runner + 队列 + 文件锁**：引入第二套进程生命周期与状态机，违反「不新建第二套阶段状态」与零外部依赖；锁在网络文件系统/容器下不可靠。
- **把整个 review 丢给持续集成交互**：平台耦合，仓库将依赖特定平台的交互；detach 边界之外的环境应由使用方把 review 当 CI job，而不是让仓库感知平台。
- **父进程 pipe 输出或同步阻塞轮询**：父退出会挂起或杀死子进程，等于没有异步。
- **把 `stalled` 写成第五个持久化状态**：读取时钟差异会被固化，恢复语义错。
- **用本地缓存或句柄替代原生 `check-result` 作为完成判据**：形成第二权威源，违反 ADR-0008 / ADR-0017 可靠性 D5。

## 修订

- **PRD**：新增 `REQ-REVIEW-5`（异步作业：句柄、状态机、命令语义、detach 边界与 GC）；`REQ-REVIEW-2` 不新增条目。
- **设计**：§3.1 `review` 命令行补 `--async/--status/--resume`；新增 §8.4「异步审查作业（本 ADR）」；§9 资产补 `.loopx/jobs/`；§10 失败矩阵补异步作业行。
- **退役**：无。同步路径保留为默认，不删除。

## 不做什么

- 不修改 LoopX 原生 `pr-review` 的队列、`review-batch`、`autonomous-observation` 或结论有效性语义。
- 不自动回写任何外部任务系统或项目管理工具。
- 不改变 `REQ-REVIEW-1` 的五段式版式与发布条件，也不改变 Gate1 / Gate2 授权主体。
- 不把异步作业扩展成通用任务队列；只服务 `review`。

## 验收

- [ ] `review --async` 秒级返回句柄，父进程退出后 worker 继续至 `published`，全输出落 `log_file`。
- [ ] `review --status` 纯读、阶段细节来自既有 `<stage>.state.json`，`stalled` 由旧 `updated_at` 派生，`failed` 时非 0。
- [ ] `review --resume` 日志证明未重跑阶段 1；`HEAD DRIFT` 与不可续跑场景 fail-closed。
- [ ] worker 崩溃写 `failed` + `last_error`，不发布评论。
- [ ] `gc` 只清 terminal 且过期的句柄与配对日志，活跃作业与 symlink 受保护。
- [ ] 全文无外部平台引用；`--help` 含 POSIX detach 边界。
- [ ] 完成标记读取约定：路径 `.loopx/cache/reviews/<pr>@<head>.json`，判据 `native_check.ok === true && result_payload.schema_version === "pull_request_review_result_v1"`。
