# LoopX Workflow 详细设计

- **产品需求**：[docs/prd/loopx-workflow.md](../prd/loopx-workflow.md)
- **增量决策**：[docs/adr/README.md](../adr/README.md)
- **状态**：目标设计（ADR-0008~[ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md) 已 Accepted；现有实现差异由 M0~M5 跟踪）

本文是命令、阶段、资产和失败条件的唯一设计正文。`docs/guides/loopx-workflow-architecture.html` 是展示页，不参与需求或设计裁决。原 `docs/design/coding-workflow-tools-spec.md` 已删除，管线内容在这里。

需求编号的含义以 PRD 为准。本文只说明它们怎样落到命令和文件。

---

## 1. 所有者

| 事情 | 所有者 | 不归谁 |
|---|---|---|
| 谁、为什么、范围、`REQ-*` | `docs/prd/loopx-workflow.md` | feature 的 `02-prd.md` |
| 命令、阶段、失败矩阵、资产路径 | 本文 | README、HTML 展示页 |
| 对产品正文的修订 | `docs/adr/NNNN-*.md` | feature 的 `01-decisions.md` |
| 一次交付的故事、契约、证据 | `specs/features/<feature>/` | 产品正文 |
| 租约、收据、合入锁、可行性路由、Goal 停机 | LoopX CLI | `loopx-flow` 不得改写其结论 |
| 跨权威来源的绑定、校验、投影 | `bin/loopx-flow` + Conductor | 不拥有 Goal/Todo/Lease/Gate 权威 |
| 场景串联、参数、退出码、文件落点 | `bin/loopx-flow` | 临时脚本，除非 ADR 说明缺口 |

`01-decisions.md` 可以记录“这个胶囊选了哪条实现”，但产品行为的取舍写进 ADR，并改 PRD。

## 2. 运行结构

```mermaid
flowchart LR
  human[决策者]
  agent[编码Agent]
  flow[loopxFlow]
  loopx[LoopX控制面]
  gh[GitHub_gh]
  capsule[特性胶囊]
  human == approve_contract ==> flow
  human == GitHub_Approve ==> gh
  agent ==> flow
  flow ==> loopx
  flow ==> gh
  flow ==> capsule
  loopx == route_lease_receipt_lock ==> flow
```

编排器以 `bin/loopx-flow`（纯 `#!/usr/bin/env node` 薄入口，约 10 行）为入口，逻辑下沉至带类型的 `lib/{workflows,domain,adapters,infra}/*` 分层模块。`lib/workflows/pipeline.js` 用声明式 `COMMANDS` 表 + `node:util` `parseArgs` + `runL0Pipeline(argv, deps)` 统一执行顺序（全局 registry → help → 本地参数校验 → 能力门 → registry 门 → handler），旧 Shell 工作流目录与命令桥接层已 delete-first 退役，且由 arch-guard 禁止复生。零 I/O 纯领域层、单向依赖、workflow 禁止直接 spawn `gh`/`loopx`、禁止 `process.exit()` 以及 shell 目录复生均由 `scripts/arch-guard.js` 在 `npm run lint` 强制。GitHub 读取统一经 `lib/adapters/gh.js` 的 GraphQL Single-Flight（一次 `gh api graphql` 拉取 PR/评论/文件/评审，正向游标翻页，进程内缓存与写后失效，受限环境受控降级 REST）；LoopX 调用统一经 `lib/adapters/loopx.js`（含进程内 schema 校验）。原生技能拓扑遵循 [ADR-0032](../adr/archive/0032-empirical-context-governance-and-skill-topology.md) 收敛为 7 个原生技能（`workflow-conductor`、`spec-capsule`、`tdd-anti-entropy`、`systematic-debugging`、`verification-harness`、`code-review`、`open-code-review`），由 `scripts/agent-context-audit.mjs --check` 强制零漂移。Conductor 只读回状态、计算下一步、路由领域 Skill、校验产物并在 Gate 停，不拥有权威状态。编排器解析项目 registry：linked worktree 通过 `git-common-dir` 绑定主 checkout 的 `<main>/.loopx/registry.json`（[ADR-0027](../adr/archive/0027-canonical-project-registry-for-linked-worktrees.md)）；单独 checkout 存在本地 `.loopx/registry.json` 时直接使用；非 linked worktree 本地缺失时向 LoopX 探询其运行时 registry（`loopx --format json status` 的 `registry` 字段）再传 `--registry`，探询失败保持 fail-closed（[ADR-0024](../adr/archive/0024-resolve-runtime-registry-from-loopx.md)）。Goal 创建绑定 canonical 项目根，worktree 不生成第二份 registry。事实来源分三类：Git（规格/决策）、LoopX（执行控制）、GitHub/CI（交付/审批）。`review` 与 PR 正文底层由 `lib/pr/body-generator.js` 与 `lib/workflows/authentic-review.js` 驱动，`respond` 与质量收据适配由 `lib/workflows/{respond,quality-ingest}.js` 驱动，技能目录仅保留轻量渐进式入口脚本。

## 3. 命令与需求

用法以 `usage()` 为准。下表是设计映射，不是第二份帮助文本。

| 命令 | 实现函数 | 满足的需求 | 失败即停的要点 |
|---|---|---|---|
| `sync [--goal-id <gid>]` | `lib/workflows/pipeline.js` → `lib/workflows/sync.js::cmdSync` | `REQ-FACADE-1`、`REQ-FAILCLOSED-1`、`REQ-CONTRACT-LOCK-1` | 复用 canonical registry 与 Node adapter；参数先验拒绝 exit 2；最多三次同步；失败、skipped 或无效 payload 均非 0；不创建 Goal、不修改授权 |
| `doctor` | `cmd_doctor`、`cmd_doctor_control_plane` | 环境哨兵、`REQ-ENV-1`、`REQ-ENV-2`、`REQ-CAPABILITY-1`、`REQ-SKILL-READY-1` | preflight 失败（含本机已有 `loopx` 时 required skills/routes/新鲜度未通过）、`loopx doctor` 失败、本机没有 `loopx`、或集中式三层能力/`schema_version` 探针命中 BLOCK 缺口均非 0，并输出「能力→探测信号→PASS/WARN/BLOCK」矩阵与诊断卡（含原因/影响/修复命令）。控制面路由/registry 一致性、`~/.loopx` 半迁移残留、运行时工件被跟踪、GitHub API 50% 预算基线为 WARN 级检查（见 ADR-0007、ADR-0015） |
| `init` | `cmd_init` | `REQ-MAIN-1`、`REQ-AUTH-MODE-1`、`REQ-SKILL-READY-1` | 安装 pre-commit；确认 `authorization_mode` 与风险接受；preflight 在已有 `loopx` 时阻断缺失或过期的 required skills；有 `loopx` 时 `bootstrap` 失败则退出 |
| `feature <name>` | `cmd_feature` | `REQ-FAILCLOSED-2`、`REQ-CAPSULE-1` | 分支创建或切换失败则退出，不写胶囊 |
| `approve contract <feature>` | `cmd_approve` | `REQ-CHECKPOINT-1`、`REQ-GATE1-AUTH-1`、`REQ-AUTH-MODE-1`、`REQ-PR-LIFECYCLE-1` | 缺配置/规格不完整/未授权（默认校验 `accepted_by` 的 GitHub `gate=1` 评论；`--prepare` 打印模板；`--interactive` 回退 TTY）/规格包未跟踪或未推送/无 PR/`presentation=pending`/`configure-goal`/`user_gate` 写入失败均非 0；先核验发布前置与规格完整性，再锁最终内容 SHA256，成功后才原子写入批准标记 |
| `gate verify decisions/contract` | `cmd_gate` | `REQ-GATE-DECISIONS-1`、`REQ-CONTRACT-LOCK-1`、`REQ-GATE1-AUTH-1` | 见第 5 节：SHA + user_gate 授权记录 + evidence 串；没有 `pr` 这个 stage |
| `config set authorization-mode <mode>` | `cmdConfig` | `REQ-AUTH-MODE-SWITCH-1`、`REQ-AUTH-MODE-1` | 未知子命令/配置键/模式 exit 2；必须显式风险确认（TTY 逐字输入模式名，非 TTY 必须 `--confirm <mode>` 或管道 stdin 同值且真实可达），缺确认 fail-closed 零写入；临时文件 + `renameSync` 原子写入并保留其他合法键；每次成功切换轮换 `authorization_mode_epoch`，旧 Gate1/Gate2/ADR 接受授权立即失效且切回原模式不复活（ADR-0020） |
| `check [feature] [--goal-id] [--with-ocr]` | `cmd_check` | `REQ-GATE-1`、`REQ-QUALITY-1`、`REQ-QUALITY-3`、`REQ-EVIDENCE-1`、`REQ-CHECK-IDENTITY-1`、`REQ-FAILCLOSED-1` | 无 feature 且无 `--goal-id` 则非 0；有胶囊时先 `gate verify contract`；工作区必须干净（`.loopx/` 运行态除外；未提交改动无法被凭据覆盖，脏树 fail-closed）；前置解析真实远程基线并诊断 Goal 资格；四门禁后必须收据 `ok=true` 才打印成功 |
| `todo list/claim/done` | `cmd_todo` | `REQ-NATIVE-1`、`REQ-LEASE-1`、`REQ-CAPABILITY-1` | 没有 `loopx` 或三层能力/`schema_version` 探针不通过则退出。`claim` 先按 `next_cursor` 完整分页读完 `agent-directory` 解析已注册 owner（缺失、歧义、游标异常或 `LOOPX_AGENT_ID` 未注册时非 0 且不申领），随后直接委托受管 `loopx --format json todo claim --goal-id --todo-id --agent-id --claimed-by`，将 `claim_operation_id` 与五元组（`goal_id`/`todo_id`/`agent_id`/`registry_path`/`handoff_mode`）缓存至 `$LOOPX_TMP_DIR/claims/<gid>--<tid>.json`（透明适配 `hard_lease`/`soft_claim`）。`done` 委托 `loopx --format json todo complete` 原子完成并释放租约，执行 Q1 双分流停机恢复：缓存缺失或五元组不匹配时仅在租约有效且同 Owner 自动补领 receipt；已过期（`lease_state=expired`）/已释放/已转让/`deferred` 一律 Fail-Closed 非 0 停机并原样透出 LoopX `recovery` 指引，严禁静默重 `claim`（见 ADR-0015）。`done` 还在委托 `todo complete` **之前**做单任务增量写范围守卫：越界非 0 中止，租约/完成状态仍以 LoopX 输出为唯一权威，编排器不改写结论（见 ADR-0016 决策 9） |
| `todo plan <feature>` | `cmdTodo`（`plan` 分支，`lib/workflows/todo.js`） | `REQ-GOAL-PLANNING-1`、`REQ-FACADE-1`、`REQ-TODO-SYNC-1`（退役指针） | 只读规划检查点：契约存在且 Gate1 冻结、`todo.plan`/`todo.lease`/`todo.user_gate` 能力与 `loopx_task_planning_v0` 可用、解析唯一已注册 Agent；调用原生 `loopx todo plan` 输出契约 `Allowed Write Scope`、Story（允许 0 Story）与隔离三元组供原生 `loopx todo add` 使用，零 Todo 写入；`todo sync` 已按 ADR-0030 决策 5 退役并返回退出码 2（见 ADR-0016） |
| `todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]` | 原生 `status --include-task-graph` + `todo plan`（只读检查点）、`todo plan-batch` 预检、逐条 `todo add --operation-id wf-task:<feature>:<sha12>:<task_key>`、必要 `todo supersede`（先受管 claim）、`todo project-markdown --provider-revision --execute`、`todo list`/`status` 读回 | 默认 dry-run 零写入，`--execute` 与 `--dry-run` 互斥（同时给出退出 2）；统一 Resolver（写路径拒绝 legacy 派生）解析 Goal；契约 `FROZEN & APPROVED` 且 SHA256 等于 Goal 锁定 `contract_revision`；`--plan` 仅接受 `loopx_planning_batch_proposal_v1`；隔离三元组 `task_domain=code`/真实 remote `task_repository`/契约非空 `required_write_scopes` 缺一 Fail-Closed；契约 SHA 或任务键漂移的旧 open/claimed Todo 未显式 `--supersede` 非 0 且列出 todo-id，不覆盖历史；待决 Gate1/Gate2 以原生 `role=user`/`task_class=user_gate`/`decision_scope`/`--global-gate` open Todo 投影（Gate2 严格绑定 PR snapshot 的 `headRefOid`/`headRefName` 且本地 HEAD 必须一致，禁止以本地 HEAD 代替；Gate1 过期 scope 或 Gate2 head 漂移的旧 open user_gate 与漂移旧 Todo 一样须显式 `--supersede`，先原生 `todo complete --decision-outcome cancel` 保留历史再投影当前 scope；`release-approve` 自动取消同 PR 旧 head 的 open Gate2 并复核无残留；仅 `wf-task:<feature>:` 工作流标记 Todo 纳入漂移，无关原生 agent Todo 不误判/不 supersede）；不建本地账本或 Trace Registry |**前置**：`loopx` 与受管 Todo 能力可用；canonical 项目 registry 可读；契约已冻结并锁定；Agent 身份解析成功。<br>**后置**：`todo add --operation-id` 幂等重放（`already_exists`）无重复；旧任务经原生 claim+supersede 保留历史；`ACTIVE_GOAL_STATE.md` 由 LoopX 原生渲染；`status` 与 `todo list` 读回完整任务与 user_gate<br>未冻结/锁不匹配/Fake 能力缺失/非法 `--plan`/缺隔离三元组/漂移未显式 `--supersede` 一律非 0 且零写入；原生 `plan-batch`/`todo add`/`supersede`/`project-markdown` 失败透传非 0；重复同结果投影返回 0（原生重放）；Gate user_gate 拒绝/取消/证据不一致 Fail-Closed<br>LoopX 原生 Todo 载荷（`todo_domain_record_v0`/`todo list`/`status` 任务图）、`ACTIVE_GOAL_STATE.md` Todo 区、`user_gate` `decision_outcome=approve` + 固定 `evidence` 串；无第二份 Todo/Trace 账本|
| `evidence attach <feature> [--execute] [--goal-id <gid>] [--pr <n>] [--slice <id>] [--dry-run]` | `cmdEvidence`（`attach` 分支，`lib/workflows/evidence-builder.js`） | `REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-FAILCLOSED-1` | 默认 dry-run 零写入；`--execute --dry-run` 互斥退出 2；经统一 Resolver 解析 Goal（写路径拒绝 legacy 派生）并校验项目 registry；六类资料（PRD/Design/Contract/05-evidence/PR/review）经原生 `register-authority-source` / `update-authority-source`（始终 `--no-global-sync`）写入 `authority_registry.project_materials`，稳定 source-id 为 `wf.<feature>.<kind>[...]`（满足 LoopX 2.4.4 校验 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`；点号原生 ID 规范及查询兼容见本节 §8.2.4 与 `05-evidence.md` §14.7，绝不篡改原生 schema）；`source_ref` 仅存哈希/脱敏引用，禁止正文/凭据入 registry；revision/freshness 随文件 SHA、PR head、`contract_revision` 更新，旧 head 的 PR/review 来源经 `update-authority-source --freshness stale` 降级，绝不残留 `current`；`--execute` 先对全部动作原生 `--dry-run` 预检再写入并读回 `authority-sources` 校验；失败非 0；同一结果重复执行幂等零写入；投影不阻断 `approve`/`check`/`pr`/`review` 主流程，仅 WARN 告警且不触碰 Gate/exact_review/change-quality/05-evidence 结论 |
| `issue <id>` | `cmd_issue` | `REQ-NATIVE-1`、`REQ-ISSUE-PIPELINE-1`、`REQ-FAILCLOSED-1` | 读取 `decision.route`；`fix_pr` 走同一 Goal/Evidence/Gate2；不得直推 main |
| `integrate [--execute] [--status]` | `cmd_integrate` | `REQ-NATIVE-1` | 默认 preview，不落盘。`--execute` 才 sync 落盘 |
| `integrate configure --base-ref <ref> --integration-branch <ref> --source-branch <ref> [--replace] [--execute] [--plan-file <path>]` | `cmd_integrate_configure` | `REQ-FACADE-1`、`REQ-FACADE-2`、`REQ-NATIVE-1`、`REQ-FAILCLOSED-1` | 与 `integrate` 共用 `require_loopx_capabilities integrate` 能力门（integration-branch 缺失/UNKNOWN 即阻断）；仅首参数 configure 分派；三个必填项各一次。缺值/空白值/重复项/未知项 exit 2 且零 LoopX 调用；带值项不能吞掉后续 `--option`。原生非零 exit 1 并保留诊断；成功 exit 0，仅打印可读成功提示；旧的 `integrate configure` 不再退化为 sync |
| `pr create/preview/update/ready` | `cmd_pr` | `REQ-PR-BODY-1`、`REQ-PR-LIFECYCLE-1` | 调用 `authentic-review.js --generate-pr-body`；draft→ready 不代表合并授权；`create` 失败写 `presentation=pending` 持久标记并非 0（Gate1 据此阻断） |
| `review <pr>` | `cmd_review` | `REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-REVIEW-6`、`REQ-GATE2-MODE-1` | 发布 formal review（Agent 只发 COMMENT）；`--prepare`/`--submit` 薄宿主协议零 LLM；基于文件流契约与两阶段解耦；模板/审查不可用 `NOT_VERIFIED`，不发评论 |
| `respond <pr>` | `cmd_respond` | `REQ-RESPOND-1` | 只接受精确 head artifact；四门禁或既有产物失败不发评论；在任何本地门禁之前校验 PR snapshot 的 `headRefName`，缺失即 fail-closed；无 `loopx` 时 status 记为跳过 |
| `merge <pr> [feature]` | `cmd_merge` | `REQ-CHECKPOINT-2`、`REQ-CHECKPOINT-3`、`REQ-GATE2-MODE-1`、`REQ-GATE2-REBIND-1`、`REQ-CI-PROTECTION-1`、`REQ-GOAL-1`、`REQ-CAPSULE-1` | 见第 6 节；按 Mode A/B 校验审批与 readiness（可选 `gate2_rebind=patch_id` 仅在 ADR-0021 双条件下复用历史 Gate2 授权）；已 MERGED 可重跑补步骤，任何未完成步骤非 0 |
| `context <feature>` | `cmd_context` | 审阅入口 | 打印 `00-INDEX.md` |
| `status` | `cmd_status` | 观察 | 只读；`loopx` 不可用时的退出码保持现状，不纳入失败即停 |
| `status --next [feature] [--format text/json]` | `cmd_status_next` | `REQ-STATUS-NEXT-1`、`REQ-CONDUCTOR-1` | 只读多权威聚合投影 + 下一步建议，不写状态；活跃 Todo 统计与 `close` 终验第 6 项共用 `lib/feature-closeout.js#isTodoTerminal` 终态谓词；`--format json` 输出 `loopx_flow_status_next_v1`（含 `recommendation.skill`、`gate_requirements`、`drift_alarms[]` 200h+ 漂移恢复，以及 `segments.stage.feature_stage` 9 态推导与 `adr0006_state` 五态映射）；依赖本机 `loopx` 与 `gh`（缺失、未认证或离线时以非 `0` 的 `NOT_VERIFIED` 退出，不再恒 `0`）；不是 resume |
| `release-approve <pr>` | `cmd_release_approve` | `REQ-GATE2-MODE-1` | Mode B 专用；默认校验 `accepted_by` 的 GitHub `gate=2` 评论（`--prepare` 打印模板，`--interactive` 走 TTY 并写评论）；`--yes` 非 0 |
| `archive <feature>` | `cmd_archive` | 手动归档 | 纯手动清理命令（`merge`/`close` 不再自动调用，见 [ADR 0041](../adr/ADR%2D0041-decouple-post-merge-capsule-archival.md)）；有目录则移动；重复移动前判重 |
### 3.1 L0 命令契约与能力矩阵

L0 命令不是 LoopX 转发器，而是场景操作契约（遵循 [ADR-0010](../adr/0010-command-contracts-and-execution-protocol.md) `REQ-CMD-CONTRACT-1` 与 [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md)）。下表完整覆盖全部 L0 命令的 5 项必填契约维度（**原生能力映射 / Workflow 增强约束 / 前置与后置条件 / 失败与恢复策略 / 证据契约**，正式关闭 ADR-0010 项 1）：

| 命令 | 原生能力映射（LoopX/GitHub） | Workflow 增强约束 | 前置与后置条件 | 失败与恢复策略 | 证据契约 |
|---|---|---|---|---|---|
| `feature` | `loopx bootstrap --goal-id <gid> --state-file` + `sync-global`（`<gid>` 来自显式 `--goal-id`、既有 `04-contract.md` 绑定，或首次创建生成原生 `goal-<uuid>` 并写入契约 `LoopX Goal`） | 强制 `1 Feature : 1 Goal`；创建/切换 `feature/<name>` 分支、初始化胶囊骨架；运行态 `ACTIVE_STATE.md` 归 LoopX runtime 不入 Git | **前置**：工作区允许建/切分支；若含 LoopX 则 `goal.bootstrap` 能力可用。<br>**后置**：位于 `feature/<name>` 分支，胶囊文件存在，Goal 已注册且 `sync-global` 完成 | 分支创建/切换失败立即非 0 且不创建胶囊；重入先读回 Goal 是否已存在，不重复建 Goal；`sync-global` 重试后仍失败返回 `PARTIAL`（非 0） | 胶囊目录 `specs/features/<feature>/`（`00-INDEX.md`～`05-evidence.md`）与 LoopX registry Goal 条目（均不含运行态 `ACTIVE_STATE.md` 入 Git） |
| `approve contract` | `loopx configure-goal --progress-review-contract-revision <sha>` + `loopx todo add/complete`（`user_gate`）+ `gh api`（Mode A 核验）+ `git ls-files`/`git ls-remote`/`gh pr view`（发布前置） | 发布前置核验（规格包三件套被 Git 跟踪、`specs/features/<feature>/**` 无未提交/未跟踪文件、`HEAD == origin/<branch>`、存在 `OPEN` 且 `headRefOid == HEAD` 的可读 PR、无 `presentation=pending` 标记）；规格包完整性核验（`01-decisions` 存在、可审阅且未被否决（状态白名单口径见第 5 节）——其 APPROVED 落款由本命令在授权通过后写入，不作前置、`04-contract` 含 AC/Scope/Verification Plan/依赖顺序、Story 与 AC 对齐、引用 ≥1 条 REQ/ADR）；按 `authorization_mode`（`single_owner` 默认 `accepted_by` 的 GitHub `gate=1` 评论，`--interactive` 回退 TTY + 风险接受 / `independent` 第二账号 Draft PR `gate=1` 评论）核验审批主体 | **前置**：`loopx` 与 `todo.user_gate` 可用；`loopx-workflow.config.json` 合法；规格包完整且审批主体通过；规格包已提交并推送、存在可读 PR。<br>**后置**：最终带 `Contract-Status: FROZEN & APPROVED` 的 SHA256 已写入 Goal `contract_revision`、`user_gate` 审计记录落盘、契约批准标记原子写入且 `sync-global` 完成 | 任一步失败非 0 且不得在 `04-contract.md` 留下批准标记；规格包未跟踪/未推送/无 PR/`presentation=pending` 一律阻断（不得降级 WARN）；重跑以新 SHA 与新 `user_gate` 记录取代旧授权 | LoopX `progress_review.contract_revision` + `user_gate` 记录（`decision-scope=other:goal:<sha>`、`decision-outcome=approve`、固定 `evidence` 串）+ `04-contract.md` 批准标记 |
| `todo` | `loopx agent-directory` + 受管 `loopx --format json todo claim` / `loopx --format json todo complete` / `loopx todo list`（ADR-0015） | 完整分页解析已注册 Agent 身份；直接委托受管执行（`manage_execution=True`，透明适配 `hard_lease` / `soft_claim`）；在 `$LOOPX_TMP_DIR/claims/<gid>--<tid>.json` 缓存 `claim_operation_id` 与五元组（`goal_id`/`todo_id`/`agent_id`/`registry_path`/`handoff_mode`）；禁止编排层手工调用 `task-lease acquire/release/renew` | **前置**：`loopx` 可用、三层能力/`schema_version` 探针通过、当前 Goal 存在且已解析唯一合法已注册 `agent_id`；`done` 需有效 `claim_operation_id`。<br>**后置**：`claim` 成功写入五元组缓存并返回 `claim_operation_id`；`done` 原子置 Todo 为 `done` 并释放租约（`released`）且清理缓存 | 身份缺失/歧义/游标异常非 0 且不申领；`done` 走 Q1 双分流：缓存缺失或五元组失配时仅租约有效且同 Owner 自动补领 receipt；租约已过期（`lease_state=expired`）/已释放/已转让/`deferred` 一律 Fail-Closed 非 0 停机并原样透出 LoopX `recovery`，严禁静默重 `claim`；`todo update` CAS 冲突先 `todo list` 对账 `provider_revision` | LoopX Todo/Lease 权威状态（`loopx_coordination_todo_*_v0` 返回体）+ 临时跨进程凭证缓存 `$LOOPX_TMP_DIR/claims/<gid>--<tid>.json`（非第二权威状态源） |
| `todo plan` | `loopx todo plan`（只读规划检查点）+ `loopx agent-directory`（ADR-0030） | 替代已退役的 `todo sync`（调用 `todo sync` 退出码 2）；校验 `04-contract.md` Gate1 冻结与 `loopx_task_planning_v0` 载荷，输出契约 `Allowed Write Scope`、Story（允许 0 Story）与隔离三元组供原生 `loopx todo add` 规划，零 Todo 写入 | **前置**：`loopx` 与 `todo.plan` / `todo.lease` / `todo.user_gate` 能力可用；`04-contract.md` 已 Gate1 冻结；已解析唯一合法已注册 `agent_id`。<br>**后置**：纯只读输出规划检查点与写范围边界，零写入副作用 | 契约未冻结、`todo.plan` 能力/Schema 不匹配、无 `loopx` 或 Agent 身份缺失/歧义一律非 0；`todo sync` 显式退出码 2 引导至 `todo plan` + 原生 `loopx todo add` | `04-contract.md` `Allowed Write Scope` + `loopx_task_planning_v0` 只读投影 |
| `integrate` | `loopx integration-branch status` / `sync` | 严格分离默认 preview（只读预演）与显式 `--execute`（落盘同步），不改写 LoopX 结论 | **前置**：`loopx` 与 `integration-branch` 能力探测通过（缺失/UNKNOWN 仅阻断本命令）；有效仓库与目标上下文。<br>**后置**：preview 零落盘副作用；`--execute` 完成目标分支同步且返回 LoopX 状态 | 缺能力/探针失败立即 `BLOCKED`（非 0）；同步冲突按 LoopX 输出停机，先读回真实状态不重复落盘 | LoopX `integration-branch` JSON/状态输出及同步后的 Git 分支状态 |
| `integrate configure` | `loopx integration-branch configure --repo-path "$PROJECT_ROOT" ...` | 复用 `run_loopx`、现有 registry 与目标仓库根；原顺序数组透传三项 refs 及显式可选项，不推断、不缓存配置 | **前置**：有效 repo/registry、原生 CLI、参数校验通过。<br>**后置**：默认仅预演；`--execute` 才配置落盘；不伪造原生 JSON | 原生错误原样保留并非 0；不自动 replace/retry，不改变旧 sync/status 语义 | 原生 configure stdout/stderr；fake CLI argv 测试证明参数边界与零调用拒绝 |
| `sync [--goal-id <gid>]` | `loopx --registry <canonical> --format json sync-global [--goal-id <gid>]` | `cmdSync` 通过 FlowContext / LoopX adapter 复用路径与 argv；stdout 独立校验 ok、skipped、唯一非空目标列表与指定 ID，stderr 保留 | **前置**：参数合法、CLI 与既有 registry；**后置**：仅真实同步完成 exit 0；不建 Goal/不改授权 | 失败/无效结果最多三次、间隔 1 秒，耗尽 exit 1；skipped 不重试；错误参数 exit 2；提供带 shell 安全转义的重跑命令，不回滚原生写入 | sync-command*.test.js 隔离入口、argv、重试次数、负向 payload 与 linked worktree/真实 CLI Canary；实时 Proof 不替代严格 Receipt |
| `check` | 本地四大门禁（`npm run typecheck/lint/build/test`）+ `loopx change-quality prepare/record/verify`（via `ingest-to-loopx-quality.js`） | 无 feature 且无 `--goal-id` 直接阻断；有胶囊先跑 `gate verify contract`；前置解析真实远程基线（`origin/HEAD→origin/main→origin/master`）与 Goal 资格；Adapter 只翻译不造假；四门禁禁标 `not_applicable`；可选 `--with-ocr`。缓存键含 `acceptable_tree_source_digest`（只覆盖代码/配置/契约 `input_refs`，纯文档变更命中 `0ms`）；未命中时第一步并行 `typecheck+lint+build`，任一失败短路 `test`（ADR-0034 D1） | **前置**：契约锁定有效（有胶囊时）；远程基线可解析；Goal 已启用 `change-quality` 资格；`change-quality.strict-receipt` 能力与 `change_quality_*_v2` Schema 探针通过。<br>**后置**：四门禁全部退出码 0，`05-evidence.md` 按六状态更新，LoopX `change-quality verify` 收据 `ok=true` | 任一前置/门禁/收据校验失败非 0（`BLOCKED`/`FAILED`/`NOT_VERIFIED`），不写入 `passed` 也不打印成功；缺资格打印带 `--execute` 的 `configure-goal` 修复指令 | `specs/features/<feature>/05-evidence.md`（六状态与 `Real-vs-Mock` 验证矩阵）+ LoopX `change_quality_receipt_v2` / `change_quality_receipt_verification_v2` 权威收据 |
| `issue` | `gh issue view` + `gh repo view` + `loopx issue-fix feasibility --format json` | 严格读取 `decision.route`（仅接受 `fix_pr` / `comment_only` / `triage_only`）；`fix_pr` 复用管线 A 的 Goal/Todo/Evidence/Gate2，Fast Path 不得绕过 Gate2 且禁止直推 `main` | **前置**：`loopx`、`gh` 与 `issue-fix.feasibility` 能力探针通过；目标 Issue 可读。<br>**后置**：输出合法路由；进入 `fix_pr` 后落入同标准 Goal/Branch/Evidence/Gate2 轨迹 | 缺 `loopx`/`gh`/`issue-fix.feasibility` 或路由为空/非法值立即 `BLOCKED`/`NOT_VERIFIED`（非 0），不进入直推分支 | LoopX `issue-fix feasibility` JSON（`decision.route`）与后续 `fix_pr` 对应的 Goal/PR/证据链 |
| `gate verify` | 只读核验 `${LOOPX_REGISTRY:-.loopx/registry.json}` + LoopX `user_gate` 记录 | 校验 `decisions` APPROVED 标记或 `contract` 双重锁定（文件 SHA256 == Goal `contract_revision` + 最新未 supersede `user_gate` 记录 + `evidence` 固定串与 `authorization_mode` 一致） | **前置**：目标胶囊存在（活跃或归档）；`contract` 校验需可读有效 registry（附属 worktree 缺 registry Fail-Closed）。<br>**后置**：纯只读核验通过返回 0，零写入副作用 | 缺文件/缺 `FROZEN & APPROVED`/SHA 不匹配/缺授权记录/模式不一致/缺键均返回 `BLOCKED`（非 0）并打印差异诊断 | 只读核验输出（对比 `04-contract.md` SHA256、`registry.json` 与 `user_gate` 审计记录），不产出第二份授权文件 |
| `config` | 本地原子写 `loopx-workflow.config.json`（无 LoopX/GitHub 原生调用，`single_owner` 缺少风险接受时用 `gh api user` 取 `accepted_by`） | 唯一受支持的授权模式切换入口；只改 `authorization_mode`/`single_owner_risk_acceptance`/`authorization_mode_epoch`，保留其他键；不提供 `--yes`，TTY 逐字输入目标模式，非 TTY 必须显式 `--confirm <mode>` | **前置**：配置文件存在且 `validateAuthConfig` 通过；显式确认与目标模式一致。<br>**后置**：配置原子替换、授权纪元已轮换、写入前复验通过 | 非法参数 exit 2、缺确认/配置缺失/写入失败 fail-closed（非 0）且零写入；切换后旧 Gate1/Gate2 授权立即失效，切回原模式也不复活 | `loopx-workflow.config.json`（`authorization_mode` + `authorization_mode_epoch`）随 Git 跟踪 |
| `pr` | `gh pr create` / `edit` / `ready`（正文经 stdin 传入）+ `authentic-review.js --generate-pr-body` | 固定四段正文（动机/改动思路/具体改动/对主干的风险）+ 含 `Real-vs-Mock` 列的验证矩阵 + 六问；支持阶段 4 `create --draft` 与阶段 7 `ready`；正文经 stdin 零落盘临时文件；缺信息写 `NOT_PROVIDED` | **前置**：`gh` 可用且已认证；当前为非主干特性分支；胶囊与真实 Git diff 可读。<br>**后置**：PR 创建/更新/就绪完成，远端 PR 正文与当前 diff / 胶囊一致；`draft→ready` 不代表合并授权 | 缺 `gh` 或正文生成/远端 API 失败非 0；重入 `create` 先读回当前分支是否已有 PR 禁止重复建 PR；`create` 失败写 `.loopx/presentation/<feature>.json`（`presentation=pending`）并打印明确 stderr，非 0 且阻断 Gate1（不再降级 WARN） | GitHub PR 元数据与四段正文 + 验证矩阵 + 六问（来源于胶囊与真实 `git diff`） |
| `review` | `loopx pr-review` 原生评审包 + `loopx pr-review --check-result` + 审查者 CLI（stdin 管道）+ `gh api` formal review | 遵循 ADR-0013 文件/流输入契约与两阶段解耦；仅发布 Agent `COMMENT`/`REQUEST_CHANGES` formal review（严禁自动生成 author-owned 批准标题）；评审缓存落入 `$REPO_ROOT/.loopx/cache/reviews/`（`v1`）且命中仍须重跑 `--check-result`；旧异步参数 `--async`/`--status`/`--resume` 已在 Wave 3-C3 退役：入口 fail-closed 退出码 2 并引导改用 `--prepare`/`--submit` 或同步 `review`（ADR-0035 D3.3）。**前置准入**（ADR-0034 D1）：调用任何模型前先跑 `<2s` `pre-review-check.js` L0/L1 聚合快退 | **前置**：`loopx`、`gh`、`pr-review.check-result` 能力与 `pull_request_review_*` Schema 探针通过；PR 非 Draft；原生 `review_template` 章节非空且审查者 CLI 可用；结构化标记完整且同 head 双源门禁凭据存在。<br>**后置**：`check-result` 返回 `ok=true` 且 formal review 已发布至当前 `headRefOid` | 模板缺失/审查者不可用/输出不可解析/`check-result` 未通过均返回 `NOT_VERIFIED`（非 0）且不发布自造报告；复审存在未清 `reproducible` 时 verdict 上限 `REQUEST_CHANGES`；L0/L1 准入失败一次性聚合全报并快退 | GitHub formal review（绑定精确 `headRefOid`、五段报告、verdict 与模型声明）+ LoopX `pull_request_review_result_v1` 校验通过 + 可丢弃缓存 `loopx_flow_review_cache_v1`（`loopx_flow_review_cache_v1`）与只读工作包 `.loopx/tmp/review-pr<pr>-<head10>/`（`--prepare`） |
| `respond` | 本地四门禁 + `loopx status`（若本机有 `loopx`）+ `gh api` 评论（via `respond-report.js`，stdin 传输） | 复用五段结构回复审阅意见；**只接受与当前 PR `headRefOid` 精确匹配的既有审查产物**，严禁回退旧 head 缓存 | **前置**：`gh` 可用；当前 PR `headRefOid` 存在精确对应的既有审查产物；本地 HEAD 与 PR `headRefOid` 一致；四门禁全绿（本机有 `loopx` 时 `loopx status` 亦须成功，Goal 按 PR `headRefName` 分支解析）。<br>**后置**：回复评论已发布至目标 PR | 精确 head 审查产物缺失、四门禁任一失败或 `loopx status` 失败均 Fail-Closed 非 0 且不发评论（无 `loopx` 时 `loopx status` 记为跳过） | GitHub PR 审阅回复评论（绑定精确 `headRefOid` 与实测四门禁结果） |
| `merge` | `gh pr view` + `loopx pr-review --check-merge-readiness <pr>@<oid>` + `gh pr merge --squash --delete-branch` + （单 PR / Issue / `--close-feature` 时）共享补偿内核 `runGoalCloseoutAndArchive`（`lib/workflows/merge.js`） | 按 `authorization_mode`（Mode A 非作者 `APPROVED` / Mode B Agent COMMENT + `release-approve` 评论 + `blocking_reasons` 三档判定）校验 Gate2；二次核对 `headRefOid` 防换头；多 PR Feature（`pr_role` 为 `slice` / `spec_anchor`，或分支为 `feature/<name>/<slice>`）默认仅合入本 PR，保持 Goal 活跃并输出 `delivery_outcome=outcome_progress` / `surface_only` 及 `loopx-flow close <feature>` 指引（`--close-feature`/`--no-close-feature` 可显式覆盖）；单 PR Feature 与 Issue 保持合入即收尾；已 `MERGED` 时跳过合并进入幂等前向补偿；**按 [ADR 0041](../adr/ADR%2D0041-decouple-post-merge-capsule-archival.md)，收尾仅执行 LoopX Goal `stop + retire + sync-global`，不再移动胶囊目录、不再写入 `ACTIVE_STATE.snapshot.md`、不再创建 `chore/archive-*` 收尾 PR**；**ADR-0022 收据门禁**：`merge_require_quality_receipt`（默认关闭）为 JSON 布尔 `true` 时，在 `[2.5/4]` 对**所有可解析 Goal 的 PR**（Feature + Issue R1/R2）核验 `change-quality verify` 的 `ok=true` / `status=valid` / 收据 `head_commit` 绑定当前 PR head（存在远程基线时再校验 `base_commit`），同一 Goal 单次 merge 只调用一次；`loopx-impact.adrs` 的短 ID 先规范化为 canonical ADR 路径（唯一匹配）再进入结构化 `ADR_CHECK` 计划 | **前置**：`loopx`、`gh`、`pr-review.merge-readiness`、`goal.lifecycle` 能力与 Schema 探针通过；PR 非 Draft 且满足 Mode A/B Gate2 授权与 CI/分支保护；二次读取 `headRefOid` 一致；收据开关开启时本地检出 HEAD == PR head 且存在有效同 head 收据。<br>**后置**：PR 已 Squash 合入；多 PR 切片默认不提前停机；单 PR / Issue / `--close-feature` 执行 `stop + retire + sync-global`（零 Git 树改写、零收尾 PR） | 授权/readiness/HEAD 校验失败非 0 且不调用 `gh pr merge`；收据开关开启时收据缺失、`status!=valid`、head/base 失配或 `loopx` 不可用均非 0 且不调用 `gh pr merge`，无法解析 Goal 的 R0/纯文档 PR 跳过并打印审计行；`gate2_rebind=patch_id` 时 rebind 仅复用 Gate2 人类授权，post-image 内容指纹（精确 blob OID）/verbatim patch-id/第二父链（非第一父节点须为 base 祖先）/提交图/contract_sha/授权纪元任一漂移均非 0；收尾补偿失败返回 `PARTIAL`（非 0）并打印重跑命令，重跑先读回真实状态补齐剩余步骤、不重复合并 | GitHub `MERGED` 状态 + Gate2 授权记录 + （收尾时）LoopX 已退役 Goal 状态 + `merge_require_quality_receipt` 配置（随 Git 跟踪） |
| `close` | `loopx goal-acceptance verify --goal-id <gid> --execute --format json` + `loopx todo list` + 共享补偿内核 `runGoalCloseoutAndArchive`（`lib/workflows/merge.js`） | ADR-0030 Feature 终验命令：未显式提供 `--snapshot` 且不存在 `.loopx/cache/pr-program/<feature>/baseline.json` 时，先做单 PR Feature 权威 GitHub 读回——用 `gh api --paginate --slurp .../pulls?state=all` **全量分页**读取归属 PR（`feature/<feature>`、`feature/<feature>/<slice>` 分支或 `loopx-meta.feature`），拒绝 `--limit` 截断误判；仅当归属 PR 有且仅有一个、状态 `MERGED` 且无多 slice 信号（`feature/<f>/<slice>`、`meta.slice_id`、`pr_role=slice/spec_anchor`）时，按其构造单 PR `loopx_pr_program_snapshot_v0`；`contract_sha` 只取 PR 权威绑定（`loopx-meta.contract_sha` 或绑定该 head 的 `release-authorization` Gate2 评论）并要求与当前 `04-contract.md` 一致；`checks` / `review` 按真实 check-runs（全部 `completed` 且 `success/neutral/skipped`）与 APPROVED review / Gate2 评论读回，缺失或非通过即阻断；多 PR Feature 仍强制真实快照，未合入 / 契约漂移 / CI 或审批失败 / 零归属 PR / 读回失败一律 fail-closed。执行 8 项终验（`loopx_pr_program_snapshot_v0` 完整且无 open/未 supersede closed PR、REQ 全 `complete`、契约冻结结构、证据完备与 `Contract v1 -> v2` 受影响 AC 保鲜、`goal-acceptance verify --execute` 通过、必需 Todo 全关闭（`done`/`deferred`、legacy `completed`/`closed`/`archived`/`cancelled` 与已 `approve`/`cancel` 的 `user_gate` 由共享终态谓词 `isTodoTerminal` 判为闭环，`open`/`pending`/`in_progress`/`rejected`/`revise` 仍阻断），汇总生成 `specs/features/<feature>/05-evidence.md`，再幂等执行 `stop/retire/sync-global`（按 [ADR 0041](../adr/ADR%2D0041-decouple-post-merge-capsule-archival.md) 不再物理移动胶囊或建归档 PR）并输出 `delivery_outcome=primary_goal_outcome` | **前置**：`loopx` 与 `merge` scope 能力探针通过；PR Program 快照完整（或单 PR Feature 权威读回成功）；8 项终验全过（历史已归档胶囊直接进入幂等补偿续跑）。<br>**后置**：汇总 `05-evidence.md` 已落盘，Goal 已停机退役同步（不产生收尾 PR） | 任一终验项未通过（含 `todo list` 读取失败/契约失配，不得写空 `todos` 继续）即 Fail-Closed 非 0，Goal 保持活跃；补偿中断返回非 0 并打印 `loopx-flow close <feature> --goal-id <gid>` 幂等续跑指令；`<feature>` 非安全单一路径段（`../`、`/`、`\`、`.`、`..`）退出码 2 | `specs/features/<feature>/05-evidence.md` + LoopX `goal-acceptance` 实测结果与已退役 Goal 状态 |
| `archive` | 本地 `git mv` + Git commit / push | 将已完成特性胶囊从 `specs/features/<feature>/` 移至 `specs/archive/<feature>/`；归档快照仅允许独立命名 `ACTIVE_STATE.snapshot.md`（`historical_snapshot: true`），其 `generated_at` 取胶囊来源提交时间（稳定值）而非运行时钟，重复归档不产生新 diff；`goal_status` 优先读 `activation.state` 停机态 | **前置**：目标特性目录存在（或已归档用于幂等判重）；`<feature>` 是单一安全路径段；工作区可安全提交推送。<br>**后置**：胶囊位于 `specs/archive/<feature>/` 且已提交推送至远端 | 移动前判重（源不存在且归档已存在 → 幂等 exit 0；源与归档同时存在 → Fail-Closed 非 0，拒绝嵌套覆盖；两侧皆不存在 → Fail-Closed 非 0，不得假成功）；`<feature>` 含 `../`、`/`、`\`、`.`、`..` → 退出码 2；commit 或 push 失败返回 `PARTIAL`/`FAILED`（非 0） | Git 归档提交与 `specs/archive/<feature>/` 不可变目录快照 |
| `release-approve` | `gh api user` + `gh api` 发布结构化 PR 评论（stdin 传输） | Mode B（`single_owner`）专用 Gate2 人工发布授权；默认校验 `accepted_by` 的 GitHub `gate=2` 评论（`--prepare` 打印模板，`--interactive` 走 TTY 并写评论）；拒绝 `--yes`；不宣称 `separation_of_duties` | **前置**：`gh` 可用；配置 `authorization_mode == single_owner` 且风险接受有效；存在 `accepted_by` 的合法 `gate=2` 评论（或 `--interactive` TTY 确认通过）；当前 PR 非 Draft 且存在合法 `headRefOid` 与 `contract_sha`。<br>**后置**：PR 上存在绑定当前 `head` 与 `contract_sha` 的结构化 `gate=2` 评论（评论路径复用不重复写；`--interactive` 写入） | 无 `accepted_by` 合法评论且未加 `--interactive`、传入 `--yes`、配置模式非 `single_owner`（或 `--interactive` 下 `principal != accepted_by`）均返回 `BLOCKED`/`NEEDS_HUMAN`（非 0），不写授权评论 | GitHub PR 结构化评论（标记 `<!-- loopx-flow:release-authorization:<pr>@<head> -->` 与固定键值串 `gate=2;mode=single_owner;head=...;contract_sha=...;principal=...;risk_acceptance=...（`approved_at` 为 `--interactive` 写入的可选字段，评论路径不要求）`） |

**上游契约锚点与三层能力探针矩阵（`REQ-CAPABILITY-1` / [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md)）**：

- **上游锚点**：金丝雀主锚点 `loopx-project/loopx@v2.4.4`（本机实测 `loopx 2.4.4`），兼容区间 `>=2.3.0 <3.0.0`（保留已验证下限 `2.3.0`，覆盖全部 2.x 补丁/小版本；`3.0.0` 等区间外版本走第 3 层软提示）。不 Pin 精确补丁号，通过集中式 `probe_loopx_capabilities` 执行三层校验：
  1. **第 1 层（`--help` 子命令与必填 Flag 签名探针 · Fail-Closed）**：按子命令实际帮助入口探测，不依赖顶层 `--help` 粗匹配；
  2. **第 2 层（JSON `schema_version` 白名单探针 · Fail-Closed）**：所有经 `read_loopx_json` 统一入口消费的载荷都按其登记路径校验，当前 9 个 `schema_version` 白名单消费方（锚点 `loopx 2.4.4` 实测）：`status` / `todo.list` 读 `projection_envelope.schema_version=loopx_projection_envelope_v0`；`agent-directory=peer_agent_directory_v0`、`task-lease.inspect=task_lease_v0`、`todo.add=loopx_coordination_todo_create_result_v0`、`todo.claim=loopx_coordination_todo_claim_result_v0`、`todo.complete=loopx_coordination_todo_terminal_lifecycle_result_v0`、`change-quality.prepare=change_quality_prepare_packet_v2`、`change-quality.verify=change_quality_receipt_verification_v2` 读顶层 `schema_version`。另有 1 个无 `schema_version` 的结构契约消费方：`goal-acceptance.verify`（启用可选验收时）按 `ok` / `status` / `executed` / `checks_passed` / `acceptance_ready` 真实字段校验，契约失配同样 Fail-Closed。L0 命令消费路径遇到白名单外或缺失 `schema_version` 立即 Fail-Closed 非 0 并输出《LoopX 升级契约差异诊断卡》（`doctor` 的 `status` 视图按 ADR 降级为 WARN）；**协商式字段契约与薄适配层**：`goal-acceptance.verify`、`issue-fix.feasibility`、`pr-review --check-merge-readiness` 的附加/新增可选字段仅产生 `schema_additive` advisory（不阻断核心业务），核心字段缺失/类型不符仍 Fail-Closed；成功/错误包混合输出与噪音前缀容错统一收口在 `lib/adapters/loopx.js`，核心 workflow 只消费稳定核心字段（`decision.route`、`ready`、`blocking_reasons`）；
  3. **第 3 层（版本号软提示 · 非阻断）**：`loopx --version` 落在兼容区间 `>=2.3.0 <3.0.0` 内且第 1、2 层全通过时不输出提示；偏离区间时仅输出 `WARN` 软提示而不阻断。
  - **LoopX 2.4.4 policy revision 28 证据契约适配**：`change_proportionality.architecture_assessment.mechanisms[*]` 按契约新增必填对象 `effect_check`（`verdict ∈ aligned|violated|not_yet_proven`、`comparison`、`evidence`，blocking verdict=`violated|not_yet_proven` 由原生 blocker 阻断 APPROVE）；`decision=="not_applicable"` 时禁止非空 `mechanisms`。`lib/review/prompt-builder.js` 透传该契约，`lib/workflows/evidence-builder.js` 逐机制校验/归一化 `effect_check`（blocking verdict 保留为 schema 合法交原生裁决），`lib/review/result-normalizer.js` 归一化嵌套 `string[]` 并预检结构、blocking verdict 与 `unexpected_mechanisms`；`lib/workflows/authentic-review.js` 动态写入 packet 的 `policy.revision`（28）。
- **PR 审查声明行契约（LoopX 2.3/2.4 双向兼容）**：`authentic-review.js` 产出的 `Reviewer:` 行严格限定在 `model`、`provider`、`source`（`self_reported` / `runtime_reported`）与可选 `reasoning_effort` 四个键内（满足 LoopX `2.4.0+` `parse_model_reviewer_line` 校验，且不破坏 `2.3.0`），精确 `head` OID 独立发布于正文 `Reviewed head:` 行，禁止拼接未知键。
- **Proof Freshness 只读投影核验边界（ADR-0034 D2）**：机器生成的 `cli-surface-proof.{json,md}` 已退役、不再入库；CI `Proof Freshness` Job 在 `$RUNNER_TEMP` 通过 `node scripts/prove-freshness.js --verify-live --output-dir "$RUNNER_TEMP/cli-surface-proof"` 实时生成，并在校验同 `HEAD` `scope_fingerprint` 与 `contract_revision` 的同时只读核验叶节点裁决（`overall_status === 'passed'`，显式区分 `failed`、`unavailable` 与带条件 `not_applicable`，任一失败或不可用均 Fail-Closed exit 2）；本地回执只写 `.loopx/state/verify-tree/`，零状态写入、不建平行账本，LoopX 始终是唯一状态控制面。
- **隔离 Registry Real-CLI Canary 边界**：本地 `loopx` 主路径与边界验证须在 `$LOOPX_TMP_DIR` / 测试临时目录创建的独立 `--registry` 与 `--runtime-root` 中运行真实 `loopx` 二进制并在结束时清理，主仓 `.loopx/registry.json` 与宿主机 `~/.loopx` 保持 **0 残留**；Contract Fake CLI 仅用于隔离 `gh` 外部网络与负向能力/Schema 故障注入（ADR-0010 T2/T3）。

`doctor` 输出「能力 → 探测信号 → PASS / WARN / BLOCK」矩阵：

| 档位 | 能力标识 | 探测信号（`--help` 子命令入口与 `schema_version` 白名单） | 缺失 / `UNKNOWN` 处置 |
|---|---|---|---|
| **BLOCK**（关键） | `goal.bootstrap` | `loopx bootstrap --help`（`--goal-id` / `--state-file`） | 阻断 `feature` / `init`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `todo.lease`（受管 Todo 执行） | `loopx todo claim --help`（`--goal-id` / `--todo-id` / `--agent-id` / `--claimed-by` / `--claim-operation-id`）、`loopx todo complete --help` + `loopx_coordination_todo_*_v0` | 阻断 `todo claim/done`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `todo.plan`（只读规划检查点） | `loopx todo plan --help` + `loopx_task_planning_v0` | 阻断 `todo plan`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `todo.user_gate` | `loopx todo add --help`（`--task-class` / `--decision-scope` / `--decision-outcome` / `--global-gate`） | 阻断 `approve contract` / `gate verify`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `change-quality.strict-receipt` | `loopx change-quality prepare/record/verify --help`（`--goal-id` / `--result-json` / `--execute` / `--base-ref`）+ `change_quality_*_v2` | 阻断 `check`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `pr-review.merge-readiness` | `loopx pr-review --help`（`--check-merge-readiness`）+ `pull_request_review_*` | 阻断 `merge`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `pr-review.check-result` | `loopx pr-review --help`（`--check-result`）+ `pull_request_review_execution_contract_v2` / `pull_request_review_result_v1` | 阻断 `review`（非 0 + 诊断卡） |
| **BLOCK**（关键） | `goal.lifecycle` | `loopx goal-lifecycle --help`（`stop`）+ `sync-global` | 阻断 `merge` / `approve` 收尾（非 0 + 诊断卡） |
| **BLOCK**（命令专属） | `issue-fix.feasibility` | `loopx issue-fix --help`（`feasibility`） | 仅阻断 `issue`（非 0）；`doctor` 查其他命令时 WARN |
| **BLOCK**（命令专属） | `integration-branch` | `loopx integration-branch --help`（`configure/status/sync`） | 仅阻断 `integrate`（非 0）；`doctor` 查其他命令时 WARN |
| **BLOCK**（外部 CLI） | `gh` | `command -v gh` 与认证状态 | 阻断 `pr` / `review` / `merge` / `issue` / `release-approve`（非 0） |
| **WARN**（非关键） | `goal.acceptance`、`change-quality.safe-fix`、OCR/open-code-review、Lark/goal-channel | 对应子命令 `--help` 或可选二进制/配置探针（`goal.acceptance` 显式启用时切入真实字段结构契约校验：`ok` / `status` / `executed` / `checks_passed` / `acceptance_ready`，无顶层 `schema_version`） | 输出 WARN 并披露降级，不阻断主流程 |

**`goal.acceptance` 全局启用边界（有意设计，非缺陷）**：在 `loopx-workflow.config.json` 设 `merge_goal_acceptance.enabled=true` 后，`merge` 对无法解析目标 Goal 的 PR（`--goal-id` 缺失且无法从 PR 推导）一律 Fail-Closed 阻断并输出 `blocking_reasons: goal-acceptance enabled but goal_id unresolved`；R0/纯文档 PR 同样被阻断，必须显式 `--no-goal-acceptance` 才能放行。这是有意的 fail-closed 设计，不做 R0 自动豁免。

**合入质量收据边界（ADR-0022 / REQ-QUALITY-4，V1.1.0 Wave 1A）**：`merge_require_quality_receipt` 默认关闭；只有 JSON 布尔 `true` 点亮门禁（字符串 `"true"` 等非布尔值按关闭处理并在 stderr 打 `[WARN]`）。开启后在 `[2.5/4]` 调用一次 `loopx change-quality verify --goal-id <goal> --repo-path <PROJECT_ROOT> [--base-ref <discoverBaseRef>] --format json`，判据为 `ok === true` 且 `status === "valid"`，且 `pr_evidence.head_commit`（或 `scope.head_commit`）等于当前 `headRefOid`；存在远程基线时 `pr_evidence.base_commit` 必须等于本地 `rev-parse <base-ref>^{commit}`。`disabled` / `no_changes` / `missing` / `stale` / `invalid` 都不是有效收据；任一失败非 0 且不调用 `gh pr merge`。同一 Goal 在一次 `merge` 内复用一个 verify 结果（Issue R1/R2 的既有收据核验与新门禁共享），不重跑四门禁或审查。无法解析 Goal 的 R0/纯文档 PR 跳过并打印显式审计行。`loopx-impact.adrs` 支持四位短 ID：在「本地 `docs/adr` ∪ PR diff」中唯一匹配才解析为 canonical 路径，0 匹配/歧义匹配 fail-closed；`enforceIssueImpact` ↔ `verifyAdrAcceptance` 以结构化 `{ adrs, changed, declared, declaredInDiff }` 计划传递，不再拼接 `ADR_CHECK` 字符串。审查正文的 `English verdict:` 行接受破折号/括号说明性尾注与 `COMMENT`，但对 `NOT APPROVE`、`APPROVE?`、`APPROVED` 等否定/歧义文本返回空（fail-closed）。

`feature` 在分支成功后创建尚不存在的胶囊文件，并注册 Goal。它不代替阶段 1–4 的正文；契约审批与 `gate verify contract` 会按 `REQ-TRACE-2` 检查契约是否引用至少一条 REQ/ADR。

### 3.2 L0 7 步执行协议及六结果语义 (ADR-0010 / REQ-L0-PROTOCOL-1)

所有 L0 命令必须遵循统一的 7 步执行协议，并将操作结果映射到统一的六结果语义视图，供 Conductor/Agent 决定继续、停机等待人类、或读回状态后前向补偿。

#### 3.2.1 统一 7 步执行协议

```text
1. Resolve Context
   ↓
2. Validate Preconditions
   ↓
3. Execute
   ↓
4. Validate Postconditions
   ↓
5. Persist Evidence
   ↓
6. Commit Checkpoint
   ↓
7. Return Result
```

| 步骤 | 职责与边界 | 失败时的处置要求 |
|---|---|---|
| **1. Resolve Context** | 通过 `lib/paths.sh` / `lib/paths.js` 锚定 `REPO_ROOT`、`GOAL_PROJECT_ROOT` 与 `WORKFLOW_ROOT`；解析 `--registry` / `LOOPX_REGISTRY`（linked worktree 使用主 checkout 项目 registry，缺失时 Fail-Closed；独立 clone 保持 ADR-0024 回落）；加载 `loopx-workflow.config.json` 与目标 `feature` / `goal_id` / `pr` / `headRefOid` | 上下文不可解析或配置 JSON 非法 → `BLOCKED` / `FAILED`（非 0），不触发任何写入 |
| **2. Validate Preconditions** | 执行集中式三层能力与 `schema_version` 探针（[ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md)）；校验分支/工作区、契约双重锁定、审批主体、Goal 资格、已注册 Agent 身份或租约状态 | 任一前置不满足 → `BLOCKED` / `NEEDS_HUMAN` / `NOT_VERIFIED`（非 0），零业务副作用 |
| **3. Execute** | 委托 LoopX 原生高层事务入口（如 `todo claim/complete`、`change-quality`、`pr-review`、`goal-lifecycle`）或 Git / `gh` 命令；严禁自造第二控制面或改写 LoopX 结论 | 执行失败且未产生不可逆远端副作用 → `FAILED`；若跨系统副作用已部分发生 → 进入 `PARTIAL` 诊断路径 |
| **4. Validate Postconditions** | 校验 LoopX JSON 载荷的 `schema_version` 白名单与权威结论（如收据 `ok=true`、`check-result` 通过、`merge` 二次读取 `headRefOid` 一致） | 后置不成立或上游载荷不可解析 → `NOT_VERIFIED` / `FAILED`（非 0），不得宣称成功 |
| **5. Persist Evidence** | 写入或刷新该命令对应的证据工件（`05-evidence.md`、评审缓存 `loopx_flow_review_cache_v1`、PR 评论/结构化授权记录、或 `$LOOPX_TMP_DIR/claims/<gid>--<tid>.json` 凭证缓存） | 证据持久化失败 → 阻断完成上报（`FAILED` / `PARTIAL`，非 0） |
| **6. Commit Checkpoint** | **Checkpoint = 本次操作的持久化产物**（LoopX Receipt、`user_gate` 记录、Git Commit、GitHub PR、归档胶囊目录），**严禁新建独立 checkpoint 日志文件或第二状态账本** | 检查点写入/推送未闭环 → 返回 `PARTIAL`（非 0）并给出可重跑补偿命令 |
| **7. Return Result** | 按六结果语义输出结构化结论、诊断卡或原样透出的 LoopX `recovery` 指引，并以对应退出码退出 | 仅 `SUCCESS` 返回退出码 `0`；其余 5 种语义一律返回非 `0` |

#### 3.2.2 六结果语义与退出码映射

六结果语义是面向 Conductor 与 Agent 的统一控制语义视图，**不是 6 个新的 Shell 退出码**；底层进程退出码契约维持二元规则——**只有 `SUCCESS` 对应退出码 `0`，其余 5 种语义一律返回非 `0`**。

| 结果语义 | 退出码 | 精确含义 | 典型触发场景 | Conductor / 调用方规定动作 |
|---|---|---|---|---|
| **`SUCCESS`** | `0` | 7 步全部完成，后置校验与检查点产物已落盘 | 四门禁与收据均绿、`todo claim/done` 完成、`merge` 全链路收尾完毕 | 按编排流转继续下一非 Gate 步骤 |
| **`FAILED`** | 非 `0` | 执行期确定性失败或校验未通过，未进入半完成态（或未写入批准/完成标记） | 任一 `npm run` 门禁红灯、质量扫描含 blocker、`configure-goal` 失败且未写批准标记 | 修复根因后重跑当前命令，不得跳过或伪造通过 |
| **`BLOCKED`** | 非 `0` | 前置条件、契约锁、关键能力探针或 `schema_version` 白名单阻断 | 缺 BLOCK 能力或探测 `UNKNOWN`、`schema_version` 失配、契约 SHA 漂移、租约异主持有/`deferred` | 按诊断卡或 LoopX `recovery` 指引解除阻塞后重跑 |
| **`PARTIAL`** | 非 `0` | 跨系统副作用已部分发生但闭环未完成；**绝不能当成已完成** | PR 已 `MERGED` 但 `goal-lifecycle stop` / `retire` / `sync-global` 某步失败；`feature` 建分支后 `sync-global` 失败 | **先读回真实状态再执行前向幂等补偿**（禁止重复建 PR、重复合并、伪造完成） |
| **`NEEDS_HUMAN`** | 非 `0` | 命中必须由人类显式介入的断点或授权裁决 | Gate1 `approve contract`、Gate2 Mode A GitHub Approve / Mode B `release-approve`、过期租约（`lease_state=expired`）待人类/显式确认后重新 `todo claim` | 停机并输出精确人工动作指引，严禁自动化越权代签或静默重 `claim` |
| **`NOT_VERIFIED`** | 非 `0` | 权威验证信号缺失、模板或审查者 CLI 不可用、上游输出无法解析 | `review` 缺 `review_template` 或审查者 CLI 失败、`respond` 缺精确 head 产物、`status --next` 缺失权威来源、JSON 无法解析 | 保持未验证态并停机，严禁将缺失/异常当成“通过”或“状态为空” |

#### 3.2.3 跨系统副作用恢复不变式

- **先读回、再决策**：任何发生 `PARTIAL` 或中断的 L0 命令重入时，必须先读回 Git / LoopX / GitHub 真实状态，再决定重试或前向补偿：
  - `merge`：已 `MERGED` 则跳过合并与 readiness，仅补齐未完成的 stop/retire/sync（不再执行物理归档或创建归档 PR，见 [ADR 0041](../adr/ADR%2D0041-decouple-post-merge-capsule-archival.md)）；
  - `feature`：重入在任何分支切换/胶囊写入之前先校验项目作用域 registry 可读有效（显式 `--registry`/`LOOPX_REGISTRY` 时只认 `ctx.registryPath`，缺失或损坏立即 fail-closed；否则只认 `<goalProjectRoot>/.loopx/registry.json`，缺失视为目标 Goal 未登记、既有文件损坏立即 fail-closed；不信任可能被 runtime 回退改写的 `ctx.registryPath`，条目 `repo` 仅缺省兼容，否则须为解析到 `goalProjectRoot` 的非空字符串）；只有 registry 可读且目标 Goal 未登记（将执行 `bootstrap`）才进入分支与胶囊创建流程，已登记重入不创建分支或胶囊；已登记则跳过 `bootstrap`，按条目 `state_file`（缺省回落默认路径）读回既有状态（YAML frontmatter `status:` 优先，兼容模板 `- **Status**:`）并同时核对 registry 条目 `status` / `activation.state`（任一已声明字段非 `active` 即按非 active fail-closed，覆盖 `goal-lifecycle stop` 只写 registry 不改状态文件的情形）；状态无法确认或 `PARTIAL` 同步后非 0 且不得打印初始化完成、不得留下分支/胶囊副作用，global registry 命中不构成跳过理由；bootstrap 后同样复核本项目 registry 已落项（`repo` 匹配）并读回状态（含 registry 生命周期状态），缺失/`PARTIAL`/UNKNOWN/非 active 一律非 0 且不打印初始化完成；分别解析显式 `--goal-id`、当前工作树与目标既有分支契约，任一明确 Goal 不同、当前工作树契约自身身份非法或目标契约非法在任何切换/注册前 `GOAL_BINDING_CONFLICT`，当前契约缺绑定时保留目标契约绑定；从 registry 恢复 Feature 绑定同样拒绝 Issue Goal；
  - `review` / `pr update` / `issue` / `merge` 身份：`review`（含 `--summary`、`--prepare`/`--submit`、`--verify-fixes`）以 PR snapshot `headRefName` 解析 Feature/Goal（Issue 分支或非 Feature 分支不回落本地分支，detached HEAD 亦然）；`pr` 预审目标在快照明确为 Issue 分支/Issue 交付时 `feature` 为空，仅在无目标分支信息时回落本地分支；所有 Issue Goal 统一经 `normalizeIssueGoalId` 归一前导零（显式/契约/meta/分支比较、registry 查询、bootstrap、PR meta 写回一致），禁止生成第二份 `issue-0*<n>-goal`。
  - 身份与投影一致：`feature` 新建/重入禁止绑定 `issue-N-goal`（在任何 registry/bootstrap/分支/胶囊副作用前 `GOAL_BINDING_CONFLICT`）；PR `loopx-meta` 同时含 `feature` 与 `issue-*-goal` 时预审及 `approve`/`merge`/`pr` 身份解析统一 `META_IDENTITY_CONFLICT` fail-closed；`approve`/`merge`/`pr` 以 Resolver 的 `kind`（Issue Goal 归一空白/前导零）而非 raw `meta.goal_id` 正则判定 Issue/Feature；`pr create|update|ready` 成功后的 evidence hook 只以解析目标身份为输入，Issue 目标 feature 为空、不得投影本地 Feature；`pr update --issue` 既有 meta 指向其他 Issue Goal 时不得被显式 `--goal-id` 覆盖；registry 归一命中旧前导零 Issue Goal 时 `issue --init-goal` 在 bootstrap/configure 前 fail-closed 并提示迁移；impact/topic 标记的 issue 比较与重复计数按规范化字符串或安全整数同口径归一并保留精度：超安全整数（如 `9007199254740993`）以字符串写入/比较，不得经 `Number` 静默舍入；Issue 分支编号解析与 issue 偏移/Goal ID 归一同样保留规范字符串精度。 `approve`/`merge` 无论在 Feature、Issue 还是其他分支，只要 PR snapshot 存在 `loopx-meta` 就始终经统一 Resolver 校验（Feature 分支同时以分支 Feature 作为 `cliFeature`），`META_IDENTITY_CONFLICT`/`GOAL_BINDING_CONFLICT` 直接 fail-closed（不得因分支名提前返回绕过；`feature/<name>` 分支经 PR meta/显式/契约绑定 Issue Goal 或与 meta feature 不一致一律 `GOAL_BINDING_CONFLICT`）；`feature` 重入在 registry 预检后、任何查找/bootstrap/分支/胶囊副作用前校验项目作用域歧义：归一重复 Goal 或同一 Feature 绑定多个不同 Goal 一律 `GOAL_AMBIGUOUS` fail-closed；`pr create`/`pr update` Feature 写路径无论 `--goal-id` 是否显式/meta 继承都始终经统一 Resolver，拒绝 Issue Goal（`GOAL_BINDING_CONFLICT`）、未登记 Goal（`GOAL_NOT_FOUND`）并将 `gh editPr`/evidence hook 置于校验之后；`pr update|ready` 的 evidence hook 目标 PR 号必须按选项安全的 positional 扫描取得（选项在前如 `pr update --title fix 115 demo` 仍取 `115`）。Resolver registry 写路径必须校验目标 Goal 归属：条目显式 Feature（`feature`/`feature_name`/`feature_id`/`metadata.feature`/`coordination.feature`）或 `*-goal` 命名归属存在且不等于当前 Feature 返回 `GOAL_BINDING_CONFLICT`；`feature` 重入在 `GOAL_AMBIGUOUS` 同时检查目标 Goal 归属（任何副作用前）；`approve`/`merge` 在 Issue 分支解析 Feature 归属时忽略无 `feature` 的单一非 Issue 自定义 Goal meta（仍以分支 `issue-N-goal` 为权威），真实跨 Issue/meta 冲突仍 fail-closed；`pr create|update --issue` 对当前分支/目标 PR head `feature/*`（含多段/畸形 `feature/*`，与 binding 解析统一识别）在 `gh createPr`/`editPr` 前 `GOAL_BINDING_CONFLICT`；`pr ready` 在转 Ready 前以 PR snapshot `headRefName`/`loopx-meta`/显式 `--goal-id` 调用统一 Resolver，首次快照失败或缺失 `headRefName` 直接 fail-closed，任何冲突或 Feature 分支绑定 Issue Goal 一律 fail-closed 且不调用 `gh readyPr`，`readyPr` 按 `scanPrArgs` 位置参数取 PR 号并以 `getPrSnapshot(pr,{fresh:true})` 最终二次读取 snapshot，重建目标后在 `gh readyPr` 前重新执行全部 ready 前置门（Resolver 身份、跨模式/Issue 归属、拒绝 fresh 丢失/切换 Feature 或 Issue 分类与 head 分支、本地 HEAD 对 fresh `headRefOid` 无条件校验），并以 fresh 目标的 feature/slice/role/prMeta/prBaseRef/currentHead 重新执行预审后调用 `gh readyPr`，evidence 使用 fresh 解析身份；存在 Feature 身份（分支 Feature 或 meta.feature）时 Resolver 读取 `04-contract.md`（真实 `goal-<uuid>`）并透传 `ctx.registryPath`/项目默认 registry 与 `ctx.projectRoot` 校验显式 Feature/repo 归属，拒绝归属其他 Feature 的 UUID Goal；Resolver 对未登记/已登记目标 Goal 均按名称归属（`featureFromGoalId`）与 registry 显式 Feature 归属（按字段顺序取首个 trim 非空值，空串/空白不遮蔽后续字段）拒绝跨 Feature 绑定，registry 条目按 `repo` 归属当前项目根作用域过滤（仅 `<projectRoot>/.loopx/registry.json` 本地文件兼容缺省 `repo`；显式外部/global 条目必须声明非空字符串 `repo` 且匹配项目根），缺少可验证 `projectRoot` 的外部 registry 在 Resolver 与独立 CLI 均 fail-closed（CLI 支持 `--project-root`，显式值原样保留，缺省将当前 Git 项目根 canonical 化为主 checkout 根），`projectGoalAmbiguity` 复用同一 canonical 本地/外部作用域过滤（外部缺省/异 repo 条目不参与歧义或归属阻断），`feature` 重入在 bootstrap 后复核 registry 归属并拒绝在已绑定单一不同 Goal 时创建第二 Goal；`cmdMerge` 实际路径与 `resolvePrFeature`/`featureFromPr` 对 Issue 分支无显式 `--goal-id` 的单一非 Issue 自定义 Goal meta 使用相同 sanitize 口径，不误报 stray 且不掩盖真实冲突；`cmdMerge` 外层条件含 `meta.feature` 声明（无 `goal_id` 也不跳过 Resolver），显式 `--goal-id` 或 `meta.feature` 存在时即使外层 Feature 为空也向 Resolver 传项目 registry 与项目根校验目标 Goal 显式 Feature 归属；`resolvePrFeature`/`featureFromPr`/`pr ready` 存在 Feature 身份时同样透传 registry 路径且不得吞掉 Resolver 任何失败。
  - `archive`：移动前判重，已归档则不嵌套；
  - `approve contract`：重跑以新 SHA 与新 `user_gate` 记录取代旧授权；
  - `todo done`：按 [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md) Q1 双分流契约处理（有效同 Owner 补领 receipt；过期/释放/转让/`deferred` 一律 Fail-Closed 停机并原样透出 `recovery`）。

### 3.2.2 分包、初始化与外部仓 L0 作用域（TR-1..TR-8 / TR-10）

- **分发包**：`package.json` 保持现有 semver，移除 `private`，声明 `bin.loopx-flow`、`license`、`repository` 与 runtime-only `files`；`templates/gitignore.template` 提供最小运行态忽略规则。`pipeline.js` 在 FlowContext/capability/registry 之前处理 `--version`/`-v`（读取 `package.json.version`，exit 0），`USAGE` 头动态拼接版本。
- **模板 helper**：`lib/paths.js#readGitignoreTemplate()` 优先读取 `templates/gitignore.template`；仅模板缺失且同根存在源码树 `.gitignore` 时回退并 stderr WARN；两者皆无 fail-closed 并指出路径。`lib/workflows/init-scaffold.js` 通过同一 helper 幂等维护 `# >>> loopx-workflow >>>` / `# <<< loopx-workflow <<<` 标记块（仅替换块内，保留块外用户内容，`--no-gitignore` 跳过并提示）；`prove-surface.js` 两处 `.gitignore` 写入也使用该 helper。
- **安全 init**：`cmdInit` 在 TTY 授权确认后进程内调用 `lib/workflows/init-scaffold.js#runInitScaffold`，完整透传输出与失败退出码；`runInitScaffold` 零自动 `git add`/`git commit`，只写受控文件并输出 `git status`/人工提交/`loopx-flow doctor` 指引；仅显式传 `--link-global-skills` 时向 `CODEX_HOME/skills` 挂载技能软链（以 `lstatSync` 校验仅替换已有软链，遇到真实文件/目录立即 fail-closed 保护用户内容），并返回 `rollback()` 句柄供 `cmdInit` 在后续 `--with-ci` / `bootstrap` 失败时与授权配置、目录、hook、`.gitignore` 一同原子回滚。`--no-gitignore` 不创建 `.loopx/tmp` 且不声称已 gitignore。
- **分支保护 CLI**：`loopx-flow branch-protection [--mode independent|single_owner] [--branch main] [--check|--apply]` 由 `lib/workflows/branch-protection.js` 进程内实现，`--check` 只读输出 JSON（0 合规 / 1 漂移 / 2 配置或参数错误，显式 `--branch ""` exit 2 拒绝），`--apply` 幂等 PUT 后二次 `--check`；`doctor` 通过 `checkBranchProtectionAsync` / `runPreflightAsync` 并发探测，避免同步阻塞。
- **轻量 preflight**：`gh` 区分 missing/unauthenticated 均为 WARN；`loopx` WARN 且存在时执行 skill readiness；外部仓缺失 `package.json`/四门禁为 WARN（明确本地收据不可用），`--strict`/`LOOPX_PREFLIGHT_STRICT=1`/源码仓自身为 ERROR；必要目录仅 `specs/features`、`specs/archive`（`--fix` 可补），不创建空 `bin`/`scripts`/`skills`；结束提示使用全局 `loopx-flow init`/`doctor`。
- **Scoped pre-review L0**：`isWorkflowSourceTree(root, opts)` 以 realpath 比对 `WORKFLOW_ROOT`/显式 `workflowRoot` 并要求治理面（`docs/adr/README.md` + `lib/workflows/auth-gate.js`）存在；仅此时执行 `governance-invariants-lint` 与 `verify-tree-drift-guards`。外部仓节点返回 `{ ok: true, violations: [], skipped: true, status: 'skipped', reason }`，`evaluatePreReview` 输出显式 skipped 行与结果字段，不记作治理 PASS。
- **统一可用性**：`paths.resolveLoopxAvailability(env, explicitBin)` 作为 `resolveLoopxExecutable` 之上的薄封装（返回 `{ available, bin, source, error }`），供 adapter、`FlowContext`、capability-probe 与 doctor 共用；adapter/runtime 删除 PATH 二次覆写，显式 `LOOPX_BIN` 无效一致 fail-closed；capability-probe 未显式传 bin 时先经 resolver，显式 `--loopx-bin`/`loopxBin` 兼容测试注入。`paths.classifyGhCli` 统一 `missing`/`unauthenticated`/`ready` 三态（`gh auth status` 非 0 为 unauthenticated），preflight/doctor 按 WARN 呈现并提示 `gh auth login`，能力矩阵仍按现有 BLOCK 语义。
- **只读投影边界**：`status --next` 与 `merge` 的 `change-quality verify` 仅在解析出非空 Goal 时附加 `--goal-id <id>`，不传空参数；`status --next` 继续保持零写入与 `not_verified` 语义。

### 3.3 环境治理与 API 预算前置检查 (ADR-0007)

`doctor` 在原生 `loopx doctor` 之后追加 3 段检查，输出统一为“状态 + 原因 + 影响 + 修复指令”，
非阻断但必须可见：

1. **控制面一致性**：`loopx status` 的 `runtime_root` 对比项目 `.loopx/registry.json` 的
   `common_runtime_root`；不一致时提示重新 bootstrap 或统一声明。
2. **迁移可行性**：`~/.loopx` 若存在半迁移残留（有内容但无 `registry.global.json`）则告警，
   因为 `loopx migrate-local-state` 会以 `target runtime root already exists` 失败；
   registry 中缺 `state_file` 的 goal 单独列出（迁移校验会拒绝）。
3. **测试隔离**：写 registry 的测试必须用 `LOOPX_REGISTRY` 指向临时 registry；
   `cmd_gate` 指纹核验读 `${LOOPX_REGISTRY:-<project>/.loopx/registry.json}`，真实 registry 不得被造出
   缺 `state_file` 的 orphan goal（会阻塞迁移）。
4. **运行时工件隔离**：`git ls-files` 中不得出现 `.codex/` 或 `.loopx/**/*.lock`；
   出现则提示 `git rm --cached` 并确认 `.gitignore`（收据证据污染源，见 `REQ-ENV-3`）。
5. **API 预算**：`gh api rate_limit` 展示 core limit/remaining 与 50% 基线对比；
   固定打印 secondary 与 content-generating 的官方上限和基线值。

收据证据 refs 只取已提交 scope：`ingest-to-loopx-quality.js` 的 `committedScopeFiles(baseCommit)`
使用 `git diff --name-only <base>...HEAD`，并用 `isRuntimeArtifact()` 过滤
`.codex/**`、`.loopx/**`、`*.lock`、`node_modules/**`、`.DS_Store`。

## 4. 管线 A：特性

阶段由 Conductor 依据 LoopX/GitHub/Capsule 读回状态建议推进；**非 Gate 步骤可连续执行，Gate1/Gate2 必须显式人工触发**。阶段号仍是人读的顺序，命令不会替人签授权。

| 阶段 | 人要留下的文件 | 命令 |
|---|---|---|
| 0 体检 | 无 | `doctor`，必要时 `init`（确认 `authorization_mode`） |
| 1 实现取舍 | `01-decisions.md`，产品级取舍另写 ADR | `gate verify decisions` 检查 APPROVED 标记（否决优先、白名单口径；见第 5 节） |
| 2 需求切片 | `02-prd.md` 列出 `REQ-*` 或 ADR | 若行为超出 PRD，先改 PRD |
| 3 故事 | `03-stories.md` | 按独立可验证的业务结果与边界拆分（不设 diff 行数上限，禁止为减小行数切碎代码；增量 PR 须声明剩余 gap、下一 owner 与独立可测性） |
| 4 规格包与断点 1 | `04-contract.md`（签名/不变量 + AC 矩阵/Scope/Verification Plan/依赖顺序 + Story 执行表）；`00-INDEX.md` 规格包视图 | `approve contract`（Specification Authorization） |
| 5 实现 | 代码与测试 | `todo plan` 只读检查点 → 原生 `todo add` / `todo claim` 后再改；红灯测试先写 |
| 6 门禁 | `05-evidence.md` | `check` |
| 7 预集成与 PR | GitHub PR | `integrate`，`pr ready`，`review` |
| 8 断点 2 | 已合入的主 PR 与已停机退役的 Goal | Mode A：GitHub 非作者 Approve；Mode B：`release-approve`；之后 `merge` |


**Gate1（Specification Authorization）**：`approve contract` 读取 `loopx-workflow.config.json` 的 `authorization_mode`；先核验发布前置（规格包三件套被 Git 跟踪、`specs/features/<feature>/**` 无未提交/未跟踪文件、`HEAD == origin/<branch>`、存在 `OPEN` 且 `headRefOid == HEAD` 的可读 PR、无 `presentation=pending` 标记）；`single_owner` 默认由 `accepted_by` 的 GitHub `gate=1` 评论授权（`--prepare` / `--interactive` 见 ADR-0019）并需风险接受，`independent` 需 Draft PR 上另一 GitHub 账号的 `gate=1` 评论；核对 01-decisions 存在、可审阅且未被否决（状态白名单口径见第 5 节；`APPROVED BY HUMAN` 落款由本命令在人工授权通过后写入，不作为前置——把自身输出当输入会让新胶囊永远进不了 Gate1）、04-contract 的 AC/Scope/Verification Plan/依赖顺序、每个 story id 在 AC 矩阵中的一行、至少一条 REQ/ADR；锁 04-contract SHA 并写 `user_gate` 授权记录（固定 evidence 串）；任一失败非 0 且不写批准标记。

**Gate2（Release Authorization）**：Mode A（`independent`）要求非作者 formal review `APPROVED` 且 `review.commit_id == headRefOid`；Mode B（`single_owner`）要求当前 head 的 Agent COMMENT + `release-approve` 评论（head/contract 与当前 PR 一致）；`merge` 按模式复核 readiness、二次 HEAD 后合入。Gate1 批准不得继承为 Gate2。

断点 1 之前改契约，等于还没锁定。断点 1 之后改契约，下一次 `gate verify contract` 会因 SHA256 不一致失败，直到决策者再次 `approve contract`。

> **多 PR 交付模式（[ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md)，Accepted / M1–M5 已合入）**：多 PR 模式下由 Spec Anchor PR 承载 `00~04` 与 Gate1 评论入主干，后续并行/堆叠/顺序 Slice PR 共享同一 `goal_id`（含多 linked worktree 共享主 checkout canonical registry）并仅写各自切片证据 `evidence/<slice>.md`，终验收敛于 `close <feature>`；单 PR 模式保持向后兼容。

**重入与 linked worktree 身份**：所有 Resolver 调用的 registry 归属校验使用 canonical `goalProjectRoot`（读取契约、diff 等仍用当前 worktree）；`feature <name>` 在生成随机 UUID 前只读解析目标分支既有 `04-contract.md` 与项目 registry 唯一 Feature 绑定，交叉核对后复用原 Goal；当前/目标契约身份非法、歧义或冲突零副作用 fail-closed；已登记重入跳过分支切换与胶囊写入。

## 5. 契约双重锁定

`gate verify contract` 的顺序：

1. 找到 `specs/features/<feature>/04-contract.md`，否则找 `specs/archive/<feature>/04-contract.md`。都没有则失败。
2. 文件中须有 `Contract-Status` 且包含 `FROZEN & APPROVED`。
3. 用 node、`sha256sum` 或 `shasum -a 256` 计算当前文件 SHA256。
4. 读 `.loopx/registry.json`。没有文件则失败。
5. 用统一 Resolver（`lib/feature-identity.js`：显式 `--goal-id` > 冻结契约 `LoopX Goal` 与 PR `loopx-meta`（须一致）> 分支仅确定 Feature）解析 Goal 并从 canonical registry 读回；冲突/缺失/多 Goal 歧义/元数据不全一律 Fail-Closed（`GOAL_BINDING_CONFLICT`/`GOAL_NOT_FOUND`/`GOAL_AMBIGUOUS`/`GOAL_METADATA_INCOMPLETE`），不得回退派生 Goal。
6. 读取 `control_plane.progress_review.contract_revision`，缺省再看 `progress_review.contract_revision`。空则失败。
7. 与当前 SHA256 比较，不等则失败，并打印两个指纹。
8. 读最新 `user_gate` 授权记录：`decision-scope == other:goal:<当前 SHA>`、`decision_outcome=approve`、未被 supersede。
9. 解析其 `--evidence` 固定串：`authorization_mode` 与 `loopx-workflow.config.json` 一致；`contract_sha` == 当前 SHA；`single_owner` 要求 `principal == 配置 accepted_by` 且 `risk_acceptance == accepted_by@accepted_at`；`independent` 要求 `principal` 等于 ADR-0012 `gate=1` 评论的 approver（评论在 `approve` 时核验）。缺键/值不一致非 0。`spec_commit` 只作追溯，不参与比对。配置存在 `authorization_mode_epoch` 时还要求 evidence 绑定同一纪元，否则非 0（ADR-0020）。

`gate verify decisions` 只做文本标记检查，不计算指纹。状态载体识别、白名单（`PROPOSED`/`DRAFT`/`APPROVED`/中文等价态）、否决优先、混合载体阻断与落款改写逻辑均唯一收敛在 `lib/domain/decisions.js`（由 `tests/unit/` 覆盖，此处不复述正则细则）。`approve contract` 要求 `01-decisions.md` 存在、有有效正文且未被否决；`APPROVED BY HUMAN` 落款由命令在人工授权通过后回写，不作前置（ADR-0025）。

`hard-guard` 胶囊里写过的 `docs/decisions/<feature>-decisions.md` 和 `.feat/specs/<feature>/tasks.md` 不是当前路径。不要按那份历史 PRD 恢复这两处。

## 6. 合入

`cmd_merge` 的顺序（ADR-0002）：

1. 未传 feature 时，用 `headRefName` 匹配 `feature/<name>`。
2. 读取 `gh pr view --json state,mergedAt,reviewDecision,headRefOid`。
3. 若 PR 未合并：读取 `headRefOid`；没有 `loopx` 则退出；按 `authorization_mode` 校验授权——**Mode A**：formal review `commit_id == headRefOid`、author ≠ PR author、`reviewDecision == APPROVED`；**Mode B**：`auth-gate.resolveReviewGate(ctx, pr, head, { baseRef })` 统一裁决，当前 head 必须命中以下之一（其余一律 fail-closed）：① `exact_review`——作者为 `accepted_by` 的 `<!-- loopx-flow:review:<pr>@<head> -->` 评论（时间序最新），正文 `English verdict: APPROVE`，且与 `<!-- loopx-review-findings: {...} -->` 的 pr/head/verdict 一致、未闭环 P0–P2 为 0；② `verified_summary`——受控终局 `review-summary`（正文「可进入 Gate2」且「遗留 P0–P2：0」，当前 head 有真实 APPROVE 或 #133 `review-verify` 标记，正文引用的每个 head 线上可证）；③ `patch_id_rebind`——`gate2_rebind=patch_id` 且 ADR-0021 `verifyGate2Rebind` 验真通过时复用历史已审 head 的 APPROVE，并打印 `review_rebind` 审计行。随后 `release-approve` 评论的 `head`/`contract_sha` 必须与当前 PR 一致。**审查证据门（ADR-0026）**：纯文档 PR 额外接受 `docs-static:<pr>@<head>`。随后有 feature 时用统一 Resolver 解析的 `--goal-id <gid>` 附加 Goal 上下文；调用 `loopx pr-review --check-merge-readiness <pr>@<oid>`：Mode A 以 `ready` 字段为准；Mode B 解析 `blocking_reasons` 做三档判定（允许列表→非0；忽略列表→跳过；其余/缺失/解析失败→非0），不看退出码与 `ok`。再读 `headRefOid`，与前面不同则退出；`gh pr merge --squash --delete-branch`。
4. 若 PR 已 `MERGED`：跳过第 3 步的合并与 readiness，只进入补偿。
5. 有 feature 且有 `loopx` 时执行 `goal-lifecycle --operation stop`。失败时检查 Goal 是否已停止；已停止视为成功，否则非 0。
6. `retire-global-goal` 与 `sync-global`：失败时先判断是否已退役/已同步；未完成则非 0。
7. 只有 `stop`/`retire`/`sync-global` 全部完成才打印“交付闭环完成”（按 [ADR 0041](../adr/ADR%2D0041-decouple-post-merge-capsule-archival.md)，不再刷新本地 base 分支、不再移动 `specs/features/<feature>` 至 `specs/archive/<feature>`、不再写入 `ACTIVE_STATE.snapshot.md` 或创建 `chore/archive-*` 收尾 PR）。部分失败打印“已合入、未闭环”与重跑命令：仅操作者实际显式传入 `--goal-id` 才在重跑命令保留显式参数，隐式分支/PR meta（含全局登记的标准 Issue Goal）保持隐式解析；操作者显式传入的 Feature 参数在重跑命令中保留。

squash 不可回滚，merge 只做前向补偿；补偿以 PR/Goal 的可观测状态为准，不新增独立状态机。

> **已合入演进（[ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md) M4 / [ADR 0041](../adr/ADR%2D0041-decouple-post-merge-capsule-archival.md)）**：多 PR Feature 下 `merge <pr>` 仅完成单 PR Gate2 + Squash 合入 + PR Program 投影刷新（单 PR Feature 兼容 `--close-feature`），Goal Closeout 前向补偿由 `close <feature>` 在 Feature Final Acceptance 全部通过后执行；`merge` 与 `close` 均不再触发物理归档或收尾 PR。

Issue PR 正文仅含标准 `loopx-meta.goal_id=issue-<n>-goal` 且无 Feature/meta.feature/显式 `--goal-id` 时，身份解析交回 `issueGoalRegistered` 按项目、显式与全局 registry（均校验条目 `repo` 归属当前项目根）判定登记；显式 `--goal-id`、`meta.feature` 与 Feature 路径仍强制走项目 registry 作用域校验与跨 Issue 冲突门。

## 7. 管线 B：Issue

`cmd_issue`：

1. 要求本机有 `loopx` 和 `gh`。
2. 解析 `--goal-id`、`--project`、`--impact R0|R1|R2`、`--base-branch`、`--issue-branch`、`--execute`、`--init-goal`；保留 `--reproduction`、`--scope`，默认 `missing` 与 `uncertain`。
3. `gh issue view` 取 number/title/state/body/labels；从 body 的 `Impact:` 或 `<!-- loopx-impact: {...} -->` 读影响级别，缺省 R1，非法值非 0。`gh repo view` 取 `nameWithOwner`。
4. 调用 `loopx issue-fix feasibility --format json`，读 `decision.route` 与 `decision.reason_codes[]`（不是 `decision.rationale`）。
5. 只接受 `fix_pr`、`comment_only`、`triage_only`。空路由或其他值退出。
6. `fix_pr`：
   - 默认 dry-run：调 `issue-fix workflow-plan --repo-path <root> --base-branch <base> --issue-branch fix/issue-<id> --no-write-domain-state --format json`；无 Goal 时省略 `--goal-id`，只打印 `branch_plan`/`validation_plan`/`next_safe_action`/`ordered_loopx_todo_writeback_preview` 与下一步命令，不建分支、不写 domain state。
   - `--init-goal` / `--execute` 共享同一个工作区守卫，且守卫排在首次 LoopX 写入之前：`--init-goal` 先要求工作区干净（`.loopx/` 运行态除外），再做 `loopx bootstrap --goal-id issue-<id>-goal --project <root> --display-name ... --state-file .loopx/goals/issue-<id>-goal/ACTIVE_GOAL_STATE.md` 与 `loopx configure-goal --goal-id ... --change-quality-enabled --change-quality-strict-receipt --execute`；已存在幂等跳过。脏树不得留下已登记的 Goal。
   - `--execute`：要求 `--goal-id` 或 `--init-goal`；沿用同一守卫（守卫已先于 `--init-goal` 执行），显式 `--goal-id` 还必须已登记并启用 change-quality（否则 `--init-goal` 指引后退出）；随后调 `issue-fix caller-repo-branch --repo-path <root> --issue-branch fix/issue-<id> --validation-command "npm run test" --execute --format json`，建/领分支。
   - `ordered_loopx_todo_writeback_preview` 是 preview-only（`would_write=false`），不得直接当 Todo 写入。
7. `comment_only` / `triage_only` 只打印响应建议，不建 Goal/分支。
8. R0/R1/R2：R0 纯文档 0 Goal、不跑 `check`（仍需在 `fix/issue-<id>` 分支开 PR 并走 Gate2，禁止直推 `main`）；`fast-fix/issue-<id>[-<epoch>]` 与 `fix/issue-<id>` 同口径（`check` 的 Goal 推断、`pr create|update --issue` 的分支归属核对、`merge` 的 impact 与 Goal 解析共用 `issueIdFromBranch`，改分支名不得绕过；`issue <id>` 位置参数与 `--issue` 均按数值归一化，`049` 等价 `49`；`issue <id> --goal-id` 命中 `issue-<M>-goal` 且 M≠id 在任何 LoopX 调用前 `GOAL_BINDING_CONFLICT`，显式非 `issue-*-goal` 自定义 Goal 仍允许）；`feature` 重入仅以本项目作用域 registry（显式 `--registry`/`LOOPX_REGISTRY` 时只认 `ctx.registryPath`，否则只认 `<goalProjectRoot>/.loopx/registry.json`（不信任可能被 runtime 回退改写的 `ctx.registryPath`），条目 `repo` 仅缺省兼容，否则须为解析为 `goalProjectRoot` 的非空字符串）判定已登记，global registry 命中不跳过 `bootstrap`，登记查询与状态校验先于任何分支切换/胶囊写入，已登记重入不创建分支或胶囊（状态无法确认或 `PARTIAL` 失败不得留下分支/胶囊副作用），并按条目 `state_file` 读回既有 `ACTIVE_GOAL_STATE.md` 状态（真实 YAML frontmatter `status:` 优先，兼容模板行；状态无法确认或 `PARTIAL` 时非 0 且不打印初始化完成）；bootstrap 后必须复核本项目 registry 已落项（`repo` 匹配）并读回状态，`state_file` 未生成/未落项/`PARTIAL`/UNKNOWN 一律 fail-closed 非 0 且不打印初始化完成；Issue 分支 N 以 `issue-N-goal` 为权威 Goal，PR meta 或显式目标命中 `issue-<M>-goal` 且 M≠N 统一 `GOAL_BINDING_CONFLICT`（交叉校验前 trim 空白并归一前导零；Issue 分支无显式 `--goal-id` 时固定以分支 `issue-N-goal` 为权威，PR meta/契约中的他 Issue Goal 一律 `GOAL_BINDING_CONFLICT`；无显式 `--goal-id` 时 PR meta/契约中的单一非 `issue-*-goal` 自定义 Goal 在 `approve`/`merge` 主路径忽略（仍以分支 `issue-N-goal` 为权威），非 `issue-*-goal` 自定义 Goal 只能由显式 `--goal-id` 授权；`merge`/`close` 的 `--goal-id` 先 trim 空白，纯空白按未提供）；`issue`/`merge` 登记门（`isGoalRegistered`）对 `project`/`global` registry 的条目同样核对 `repo` 归属当前项目根（非项目本地条目须声明非空 `repo` 且匹配，其他仓库同名 Issue Goal 不得污染登记门），Issue 分支上 `pr create`/`check`/`merge` 拒绝 Feature/位置参数路径，`feature <name>` 在 Issue 分支上不读取当前分支目标 Goal（新建 Feature 生成独立 `goal-<uuid>`）；R1/R2 绑定每 Issue Goal，先 red test，再修复、`loopx-flow check --goal-id`、`pr create --issue`、`review`、Gate2、`merge --goal-id`。Issue 路径不写 `05-evidence.md`。R2 留在 Issue 管线；只有 `contract_impact=changed` 才要求 Accepted ADR，且该义务与影响级别正交（R1 标记声明 `changed` 同样受检；R0 断言的 `contract_impact` 必须是 `none`，否则 `INVALID`），被本 PR 新增/修改的 ADR 还需外部主体的 `adr-accepted: <path>` + `head=<oid>` 授权评论（`single_owner` 为 `accepted_by`，`independent` 为绑定 head 的非作者 approver；自证无效，`release-approve --prepare` 两种模式都打印模板）。受检 ADR 集合 = `adrs[]` ∪ diff 中的 `docs/adr/*.md`（漏报不算数，`pr update --adr` 只做并集；声明的 ADR 无一随本 PR 变更时需 `contract_rationale` 说明相关性，否则 `ADR_NOT_IN_DIFF`），Accepted 只认状态字段行。`merge` 解析 PR body 时按分支 Issue 编号选取 `loopx-impact` 标记（Issue 正文自带标记不参与判定），issue 字段与分支不一致 fail-closed；`loopx-meta`/`loopx-impact` 都只认 HTML 注释标记（围栏与行内 code 里的示例、正文任意位置的 `"goal_id": "..."` 文本都不算声明），同一 Issue 的 `loopx-impact` 必须唯一，重复标记在 `merge` 与 `pr update --issue` 都 fail-closed（追加弱标记不能覆盖 ADR/回滚义务），正文读取失败一律 fail-closed，不回落默认值；impact 校验对**带标记的任意分支**生效，改分支名不能绕过，Goal 门与 impact 校验共用同一份标记解析；`pr update --issue` 未显式传参时继承现有 `loopx-meta.goal_id` 与标记的 level/contract_impact/adrs/regression/rollback/contract_rationale（避免一次改标题就把权威 Goal 重绑）；非 `fix/*` 分支但 `loopx-meta.goal_id` 为 `issue-<id>-goal` 时同样按 Issue 交付校验；`regression[]` 必须是测试文件（`tests/` 下或无前缀的 `*.test.*`/`*.spec.*`），否则 `REGRESSION_NOT_TEST` 阻断；R2 且 `contract_impact=none` 必须有 `contract_rationale`，否则 `CONTRACT_RATIONALE_MISSING` 阻断；`pr create` 的显式 `--impact` 覆盖 Issue 声明时告警；`issue --impact` 与 `pr update --issue` 同样只允许上调（Issue 声明是下限而非上限，显式值高于声明是合法上调），`pr update` 还校验目标 PR 的 head 分支属于同一 Issue（读取 head 分支失败一律 fail-closed，不把「读不到」当成不冲突；head 非 `fix/issue-<id>` 时必须已有 `loopx-meta` 绑定 `issue-<id>-goal` 或正文已声明 `issue:<id>`）；`merge` 回读 Issue 正文，标记低于声明即阻断（读不到或声明值不可解析——如 `R7`、`R2x`——同样 fail-closed，不能按较低标记放行），`--rollback` 可写明具体回滚动作（显式值覆盖标记继承）；`impact:R0` 不写 `loopx-meta`；`feature/*` 分支上未声明 `issue` 的标记按 Feature PR 处理。合入后的 Goal 停机/退役只对本次交付的 Goal 执行（显式 `--goal-id`、Issue 交付、`feature/*` 分支或有本地胶囊的 Feature）；正文里无关的 `loopx-meta` Goal 只告警不补偿。Fast Path 不得绕过 Gate2；Issue 分支与 PR 仅经 `loopx-flow issue <id> --execute` + `loopx-flow pr create --issue <id>` 创建，禁止直推 `main`。

AGENTS 管线 B 的规程必须在 `REQ-ISSUE-PIPELINE-1` 内执行，不能把 Fast-Path 当作绕过 Gate2 的例外。`fix_pr` 进入 Review 时，审查输入遵循 §8：大 Diff 落在运行沙箱并以只读路径传给审查者，stdin 超限或宿主截断标记一律 Fail-Closed，不在本管线内联大 Diff。

## 8. 审查

**薄宿主协议（ADR-0034 D3 / REQ-REVIEW-6，Wave 1B）**：`loopx-flow review <pr> --prepare` 完成确定性预审、原生 packet 获取与只读工作包物化（`.loopx/tmp/review-pr<pr>-<head10>/`，`review_action_kind === null` 时零模型秒退）；当前宿主会话据此直接撰写 `draft-result.json`；`review <pr> --submit <draft.json>` 完成无损归一化（`lib/review/result-normalizer.js`）、本地预检、原生 `check-result`、HEAD 零漂移、按 `<!-- loopx-flow:review:<pr>@<head> -->` 幂等 Upsert 发布、Readback 二次校验并写 `.loopx/cache/reviews/<pr>@<head>.json`。两者均零 LLM 子进程；本地确定性装配目标 `<2s`，但端到端包含 GitHub/LoopX packet 拉取与发布，实测通常 5–30s（不承诺端到端 `<2s`）。失败保留工作包并返回精确 key；`--dry-run` 只校验不发布；`--prepare`/`--submit` 与 `--summary` 互斥；旧 `--async`/`--status`/`--resume` 已在入口退出 2 并引导迁移，且不启动模型。大 diff 由 `lib/review/bundled-runner.js` 按 VerifyTree 表面拆 2–4 包并发，`REVIEW_IDLE_TIMEOUT_MS`（默认 180000ms）空闲看门狗兜底，`CHECK_RESULT_REJECTED` 允许最多 1 轮 `low` effort 微修。`authentic-review.js` 仍保留为同步兜底执行器（阶段状态、预算、续跑仍由 ADR-0017 承接）。

`skills/code-review/scripts/authentic-review.js` 的发布条件：

- 先取 LoopX 原生评审包。没有 `review_template`，或章节为空，则 `NOT_VERIFIED`，退出码非 0，不发布自造五段。
- 提示词把模板的 `agent_instruction` 原样带上。章节就是 PRD `REQ-REVIEW-1` 的五段。
- 审查者使用本机默认模型的 CLI（主路径是 `codex exec`，不在编排器里写死型号）。CLI 不存在、执行失败、输出缺 `review_body` / verdict / declaration，均 `NOT_VERIFIED`。
- 代码类变更要在「具体改动」下有 `### 关键代码讲解`。
- 仅当原生 `check-result` 的 `ok === true` 才发布。
- PR 准入遵循 LoopX「结果锚定 + 证据核验 + 边界声明」三判据：核验可观察的 `before -> after`、逐条标注 `implemented`/`deferred`/`out_of_scope`/`not_met`（杜绝 `not_met`）及增量 PR 的剩余 gap / 下一 owner / 独立可测性；禁止以代码行数（LOC）评判质量或拒绝有效 PR，禁止要求仅为减小行数而切碎代码；测试文件超过 500 行的提醒仅作人工 Review Prompt，绝非自动阻断门禁。
- 复审：上轮 findings 必须逐条判定 `fixed` / `reproducible` / `obsolete`，并在 `check-result` **之前**进入 `review_body`；`reproducible` 未清时 verdict 上限 `REQUEST_CHANGES`。
- 审查者 CLI 缺失时不得隐式改用另一个 CLI；只有显式 `--agent-bin` / `--cross-validate` 才换审查者。Reviewer 行与证据必须记录实际使用的模型。
- **输入契约与两阶段解耦 (ADR-0013 / REQ-REVIEW-2)**：
  - **输入通道**：严禁通过 CLI argv 传递全量 Prompt（避免 `ARG_MAX`）。240,000 字符静默截断已删除。`packet.json`、`pr.diff`、`evidence-output.md`、`remote-checks.txt`、`prior-findings.md` 与阶段 2 的 `stage1-review.md` 写入 `$LOOPX_TMP_DIR/review-pr<N>-XXXXXX/`。`stdin` 只含紧凑引导、原生模板/契约与路径及字节/行数清单；有清单时远端检查与上轮 findings 只留 1 行计数或 id 摘要。`codex exec` 使用 `--sandbox read-only -C <runDir>`（`--add-dir` 在 codex 中表示可写，禁止使用）。`claude -p` 使用 `--tools Read --permission-mode dontAsk --add-dir <runDir>`。stdin 超过 `REVIEW_STDIN_BYTE_LIMIT`（默认 65536）或输出含未出现在本次 `pr.diff` 的 `[... N bytes omitted ...]` 时 `[NOT_VERIFIED]`、非 0 退出、保留沙箱且不发布。`codex` 退出码为 0 且模型输出非空时不把 stderr 工具回显当作截断。
  - **两阶段解耦**：阶段 1 由模型产出对抗性缺陷与五段式报告正文；阶段 2 由主机静态装配四门禁、代码行分类、代码体量与符号行号等事实性证据，禁止在单轮 Prompt 中强迫模型手写庞大深层嵌套 JSON。
  - **非适用字段标准化免除**：`default_off_isolation` 等不适用字段提供标准化的 `not_applicable` 声明规范，本地校验与 LoopX 结果检查视同合规放行，杜绝伪造数据与封顶死锁。
  - **临时文件治理**：审查产生的全部中间 Prompt、Packet 与 Result 统一存放于 `.loopx/tmp/`，严禁写入系统根 `/tmp/`。

`respond` 不调用 `authentic-review.js`。它要求 `.loopx/reviews/` 里已有对应该 PR HEAD 的审查产物，并在发布前跑完四门禁。没有 `loopx` 时不把 `loopx status` 当作失败。

`review` 通过 `gh api` 发布 formal review：Agent 发 COMMENT/REQUEST_CHANGES，正文含精确 head + 五段 + verdict；**自动化绝不生成 author-owned 批准标题**。Mode A 的人类审批来自非作者 formal review；Mode B 来自 `release-approve`。

PR 正文的逐文件说明来自真实 diff hunk/符号或模型输出；无法生成时写 `NOT_PROVIDED`。不得使用 `describeFile` 的固定路径映射，也不得写静态“已通过”。PR 正文增六问（依据/缺口/AC/真实 vs mock/Head/未验证）与 `Real-vs-Mock` 列。

`--with-ocr` 只影响 `check` 里的扫描脚本，不改变 `review` 的发布条件。

`pr create|update|ready` 的目标分类在清空 Feature 前必须检查跨模式冲突：Feature 分支或 `loopx-meta.feature` 与带数字 `issue` 的 `loopx-impact` 标记并存一律 fail-closed，首次与 fresh 二次快照使用同一规则，避免空 Feature 绕过写范围预审。

### 8.1 纯文档 PR 的静态路径 (ADR-0006 / ADR-0026)

**适用面（收窄）**：仅当 PR 的完整文件集全部匹配 `docs/**/*.md` 或 `specs/**/*.md` 时，才走纯文档路径。`AGENTS.md`、`README.md`、`skills/**/*.md`、`.github/**` 是常驻指令/模板面，改一行即改变 Agent 行为，**不属于**纯文档路径，仍走完整模型审查。

- **豁免 L2 模型审查**：不调用 `authentic-review.js`，不要求 `### 关键代码讲解`，不阻塞于缺失的 CI 状态，不强制生成代码质量收据；`review` 的模型轮次不计入 3 轮上限。
- **替代门禁：`scripts/docs-static-check.js` 静态三项**（只扫本次 diff 的文件及其直接引用，不因历史遗留失败）：
  1. ADR 元数据：改动的 `docs/adr/*.md` 必须有合法 `- **状态**：` 与 `- **日期**：YYYY-MM-DD`；状态改为 `Accepted` 时必须有绑定当前 head 的 `adr-accepted: <path>` 授权评论；配置存在 `authorization_mode_epoch` 时评论还须包含同一纪元。
  2. 交叉引用：相对链接可解析；`ADR-NNNN` 指向存在的 ADR；`REQ-*` 在 PRD 中有定义。
  3. Markdown：代码围栏成对、HTML 注释成对、表格列数一致。
- **通过标记**：静态三项通过时发布 `<!-- loopx-flow:docs-static:<pr>@<head> -->`；失败只打印诊断，不发布可用于 `merge` 的标记。
- **合入依据**：`merge` 的 Mode B 审查证据门接受 `docs-static` 标记，但要求当前 PR 文件集仍全部是 `docs/**` 或 `specs/**`（防止“先文档后偷偷加代码”）。人类 Gate2 仍是唯一合并授权。
- **强制逃生口**：`review --full-review` 可让纯文档 PR 走完整模型审查；`review --docs` 用于断言“必须是纯文档”，对含代码的 PR 直接非 0。

### 8.1.1 复审轮次、carryover 与终局汇总 (ADR-0026)

- **轮次**：按 GitHub 上 `<!-- loopx-flow:review:<pr>@<head> -->` 去重计数；`docs-static` 与 `review-summary` 不计轮。`review.max_rounds` 默认 3（范围 1–5），第 4 次模型复审退出码 2。
- **carryover**：每份报告尾部写 `<!-- loopx-review-findings: {...} -->`；下一轮自动继承上一条不同 head 的 P0–P2，模型必须逐条裁决 `fixed`/`reproducible`/`obsolete`。轮次 ≥2 但取不到结构化 findings 时 fail-closed。
- **P3**：不进入 carryover、不改变 verdict；P3-only 时 verdict 为 `APPROVE`，只在正文“非阻塞建议（仅记录一次）”出现。
- **终局汇总**：第 3 轮修复后的唯一出口是 `review --summary`。summary 不产生新 finding，输出轮次总览、findings 账本（id/首见/最后/严重度/位置/问题/类型/处置/依据/对 main 风险）、修复核验与结论；`类型` 缺省写 `未标注`，不得猜测。末轮 verdict 在账本闭环后只作历史结论展示，正文不得同时出现「本轮要求修改」与「可进入 Gate2」。有未闭环 P0–P2 时非 0 且不发布；成功时发布 `<!-- loopx-flow:review-summary:<pr>@<head> -->` 并写 `结论: 可进入 Gate2`。
- **合入门禁**：Mode B 对**任意轮次（含 Round 1）**都要求当前 head 命中 `exact_review`/`verified_summary`/`patch_id_rebind` 之一；Round 1 的 `English verdict: REQUEST_CHANGES`、无 verdict 的普通 `COMMENTED` review、仅有 marker 而无正文终局判定的 summary 均 fail-closed。同 head 多条评论按 `createdAt`（同刻按评论 id）取最新；最新评论与 findings JSON 冲突时不放行。
- **信任根**：`docs-static`/`review`/`review-summary` 标记只信任 PR 作者或 `accepted_by` 发布的评论；代码 PR 的 summary 必须通过 `loopx change-quality verify --goal-id` 严格收据，`--evidence` 只作补充。第 3 轮模型复审后的修复裁决通道是 `--ledger`（必须与 `--reports-file` 一起使用，覆盖全部 review head；`fixed` 与 `declined` 都必须带 evidence）；账本裁决条目在 findings 表「处置」列显式标注。非账本的模型 marker 沿用既有口径（`fixed` 自评可关闭，`declined` 必须带理由）。**`--reports-file` 只是补充**：emitSummary 始终读取线上真实评论，禁止注入线上不存在 review 评论的 head，也禁止把线上 `REQUEST_CHANGES` 篡改为 `APPROVE`。
- **独立验证周期（V1.2 / Refs #133）**：`review <pr> --verify-fixes --goal-id <gid>` 仅在常规对抗审查用满 `review.max_rounds` 且当前精确 HEAD 存在严格 `change-quality` 收据时启动（第 4 次普通 `review` 仍 exit 2）。最多 2 个验证周期；1 周期 = 1 新 HEAD + 1 次验证，同 HEAD 重跑幂等。验证产物绑定 `{pr, head, verify_cycle, manifest_hash, receipt_id}`，发布 `<!-- loopx-flow:review-verify:<pr>@<head> -->` + `<!-- loopx-review-verify: {...} -->`（schema `loopx_review_verify_v1`）。`manifest_hash` 取自「验证轮之前」历史未闭环 P0–P2 的稳定键集合，防删除/重排复用。逐条核销：`fixed` 需分级证据（P0/P1 测试/命令 + 代码引用；P2 代码引用 + 断言），`declined` 仅人类 `accepted_by` 可给；新 P0/P1 立即 `NOT_VERIFIED`，新 P2/P3 只记录。`review-summary` 读取在线 `review-verify` 逐条核销并投影回账本，仍是终局凭证；`auth-gate` 对 `review-verify` 内嵌 JSON 做 pr/head/verdict/manifest 交叉校验，损坏/缺失/冲突一律 fail-closed。验证基线与轮次/周期判定只信任 `accepted_by` 本人发布的评论；同 HEAD upsert 只接受 REST 数字评论 ID（GraphQL `IC_...` Node ID 会 404），匹配 marker 前剥离围栏代码块；证据约束在发布侧与 `auth-gate` 终局侧共用同一 `evaluateVerification`（含分级证据与重复 key 拒绝）。
- **CI 时序强校验（V1.2 / Refs #176 B3）**：`review`（含 `--prepare`/`--submit`）与独立 `authentic-review` 在启动前核验精确 HEAD 的 CI checks；checks 为空或仍 `pending`/`in_progress`/`queued` 时 fail-closed，绝不静默按通过处理。仅诊断场景可显式 `--allow-pending-ci` 降级（失败结论仍阻断）。review 提示词固定注入「凭证绑定语义表」与可复现只读命令清单（B1/B2）。

### 8.2 证据契约与新鲜度 (ADR-0011)

`05-evidence.md` 由 `ingest` 生成：Evidence Ref 用既有 REQ/Story/AC/Test 拼接，不新开编号；六状态 `passed/failed/blocked/not_run/not_applicable/deferred`；四门禁不得标 `not_applicable`。`ingest` 只消费 `check` 的退出码，缺结果拒绝写 `passed`。

LoopX `validation.status` 只映射 `passed/failed/skipped`：`not_run/blocked/deferred → skipped + required:true`（check 非 0）；`not_applicable` 只留 05-evidence。Freshness 对齐 `scope_fingerprint` / `headRefOid` / `contract_revision`。**ADR-0034 D2 之后**：机器生成的 `cli-surface-proof.{json,md}` 不再入库；本地回执只写 `.loopx/state/verify-tree/`，CI `Proof Freshness` Job 在 `$RUNNER_TEMP` 通过 `node scripts/prove-freshness.js --verify-live --output-dir "$RUNNER_TEMP/cli-surface-proof"` 实时生成并做只读叶节点裁决（`overall_status === 'passed'`、无 `failed`/`unavailable` 叶、`not_applicable` 必带理由，见 ADR-0011 决策 5 的 2026-12-08 增补）；纯 docs（全部在 `docs/**` 与非契约 `*.md`）不使代码证据失效；`package.json`/`package-lock.json` blob 变化使全部 Test 行失效。**ADR-0035（Accepted，Wave 2 已落地）**：`prove:freshness` 只保留 `--verify-live`，legacy 读取入库 Proof 的分支已删除；无 `--verify-live` 调用 fail-closed 退出 2 并打印修复指令（`npm run prove:freshness` 或 `node scripts/prove-freshness.js --verify-live`），未给 `--output-dir` 时落 `$LOOPX_TMP_DIR/cli-surface-proof`（运行时目录，绝不写入 Git 工作树）；退出码 `0/1/2`（实证通过 / stale-dirty / indeterminate-fail-closed）与叶节点裁决不变。

#### 8.2.1 证据核验清单投影与 Stage 2 Fail-Closed（ADR-0013 2026-11-25 增补）

本节区分**已实现**与**目标态**。2026-11-28 之前本节把两者写混，把尚未落地的能力描述成现状（Issue #76 审查 P1）；修订后凡未实现的条目一律标注「未实现」，不得作为现状引用。

**现状（本仓已实现）**

- **Stage 2 Fail-Closed**：`truncated`（模型输出含宿主截断标记）、`stdinRejected`（stdin 超限拒绝）、任何 `ok !== true`（超时 / 非 0 / CLI 不可用），以及输出无法解析为 JSON，一律 `[NOT_VERIFIED]` + 非 0 退出、不调用 `gh` 发布，并把 `error_class` 写入 `pipeline.log`；运行目录 `$LOOPX_TMP_DIR/review-pr<N>-XXXXXX/` 保留留证。**仍放行的一类**：JSON 合法但缺少 `evidence` 对象——此时不合并证据、继续走封顶，这是与目标态之间剩下的差距（见下）。
- **封顶只改裁决**：`capVerdictInBody` 做两件事——`authorOwned` 时把 APPROVE 标题降为 REQUEST_CHANGES；把 `English verdict: APPROVE` 行替换为封顶说明 + `REQUEST_CHANGES`。**不**投影 `approval_blockers`。
- **精确 head 锚定只有 P0**：`localGateAnchor` 比较本地 `HEAD` 与 `headRefOid`。不一致时不在本地执行 `node --test`。**没有** `runDir/repo` 精确 head 检出。
- **四门禁投影（ADR-0031）**：审查主路径不调用 `gates()`。按 `gate_evidence_path` 读取 scoped 收据，再读 `.loopx/state/gate-results.json`，且 `head` 与被审 `headRefOid` 一致时写入 `validation_matrix`。超时、`exit null` 与 `NOT_RUN` 不是 `failed`。没有同一 head 收据时四门禁保持 `required`。`node --test` 未完成则按 `ETIMEDOUT` / `HOST_KILLED` / `HOST_SIGNAL` / `HOST_INCOMPLETE` 记并 `NOT_VERIFIED` 退出、不发布。远端 CI 失败是必填失败行。
- **发布前硬门禁**：`loopx pr-review --check-result` 必须 `ok === true` 才允许发布（唯一裁决，不自行判定版式通过）。

**目标态（ADR-0013 增补决策 2 / 4 的要求，尚未实现）**

- Stage 2 返回 JSON 但未补到任何被请求的证据（`evidence` 缺失或为空）时也拒绝发布；当前这类仍按「该证据未补到」继续走封顶。
- 封顶触发时将 `approval_blockers` 完整明细机械投影为第 5 段 `### 证据核验清单（LoopX 契约投影）`（位于 `## 我的整体评价` 之前），列示「应审 N / 通过 X / 未通过 Y + 逐项原因」；数据 100% 来自 `check-result.json`/`result.json`，编排层不改写 LoopX 结论，注入后二次过 `check-result`。
- `runDir/repo/` 精确 head 检出仍未实现。审查主路径已不再用 `gates()` 重跑四门禁（ADR-0031）。
- 补证由 `check-result` 报错驱动按内聚域分批（≤3 域、≤2 轮有界收敛）。

INV2/INV4/INV5 不变量分别挂靠 `REQ-RESPOND-1`/`REQ-EVIDENCE-1`/`REQ-REVIEW-2`（见 ADR-0013 增补决策 4），不新开编号体系。

#### 8.2.2 审查管线可靠性契约（ADR-0017）

以下契约以 ADR-0017 与 [ADR-0034 D4](../adr/0034-acceptable-tree-and-thin-review-adapter.md) 为准；`REVIEW_MAX_TOTAL_ATTEMPTS`、`REVIEW_MAX_TOTAL_MS`、`REVIEW_STATE_STALE_MS`、`owner.lock` 与三件齐全 salvage 判据已由 ADR-0034 D4 固化并保留为现行实现不变量（`REVIEW_MAX_TOTAL_ATTEMPTS` / `REVIEW_MAX_TOTAL_MS` 默认值见 `lib/review/budget.js`），不再作为“ADR 接受前不改变行为”的提案项。

**阶段状态**：`loopx_flow_review_stage_state_v1` 是本地运行状态，不是证据。身份组（`pr`/`stage`/`head_oid`/`prompt_sha256`/`agent_bin`/`selection_hash`）任一变化即作废旧状态；`attempts_total` 跨进程累计；产物只落本进程运行目录；`pipeline.log` 写失败只告警，不阻断审查。

**预算**：单次 `REVIEW_TIMEOUT_MS` 默认 600000、硬上限 `REVIEW_TIMEOUT_MS_MAX` 默认 7200000，非法值 fail-closed；单 head 总尝试 `REVIEW_MAX_TOTAL_ATTEMPTS` 默认 3、硬上限 6，总时间 `REVIEW_MAX_TOTAL_MS` 默认 `REVIEW_TIMEOUT_MS × 总尝试上限`，两者必须跨进程累计，达上限即停止重试；只有 `ETIMEDOUT` 可重试，CLI 缺失、stdin 超限、截断一次即终。

**salvage**：只有 `review_body` + `verdict` + `declaration` 三件齐全且可解析才按成功恢复；缺一即按 `TRUNCATED` fail-closed。被接受的 salvage 必须在 `## 我的整体评价` 机械披露恢复字段清单，并写入 `05-evidence.md`，`Status` 不得因 salvage 升为 `passed`。

**并发与续跑**：运行子目录 `review-pr<N>/<pid>-<random>/` 创建时原子写 `owner.lock`（`O_EXCL`）；发现候选目录必须跳过活跃锁；`pid` 不存在或 mtime 超过 `REVIEW_STATE_STALE_MS`（默认 `2 × REVIEW_TIMEOUT_MS_MAX`）视为陈旧；只删本进程子目录，父目录仅在已空时删除。

**复用分工**：阶段状态只复用"同 head + 同 prompt + 同模型身份"的模型输出；`.loopx/cache/reviews` 只做整轮短路且命中必须重跑 `--check-result`；结论是否仍有效只由原生 `--fresh-audit-exact-head` 判定。三者都不得替代发布前的 `--check-result ok === true`。

**Goal 身份**：`review` 必须通过统一 Resolver 解析 Goal（显式 `--goal-id` > 冻结契约 `LoopX Goal` 与 PR `loopx-meta`（须一致）> 历史胶囊只读兼容；写路径拒绝 `legacy_derived` 并返回 `GOAL_LEGACY_WRITE_FORBIDDEN`），并以 `--goal-id` 传给 `loopx pr-review`；拉包与 `--check-result` 必须使用同一 Goal 配置与同一 packet；无法解析/冲突/元数据不全时 fail-closed，不得回落机器默认。

**证据交叉**：`05-evidence.md` 必须同时记录本轮 `check-result` 摘要（`ok`、`approval_blockers` 计数、`reviewed_head`）与 `change-quality` receipt 标识（goal、diff SHA、receipt 路径/ID），两者绑定同一 `headRefOid` 与 `scope_fingerprint`。

> 关系说明：本节只约束可靠性语义（阶段状态、预算、salvage、并发与续跑）。原异步作业面（句柄、四态、`stalled`、完成判据、detach）已随 ADR-0035 D3.3 Wave 3-C3 退役，ADR-0028 归档为 `Superseded by ADR-0035`（[archive/0028-async-review-execution.md](../adr/archive/0028-async-review-execution.md)）；两者互不覆盖。

#### 8.2.3 VerifyTree L0→L1 聚合快退（ADR-0034 D1）

`lib/domain/verify-tree.js` 是零外部写入的纯函数验证树，声明 `L0` / `L1-Quick` / `L1-Premerge` 节点。每个节点严格隔离三角色：`checker`（校验器与参数）、`input_refs`（受检源码/契约）、`output_refs`（运行时回执）；构造期硬校验三者**两两无路径交集**，交集即抛协议错误。`computeNodeInputDigest` 只覆盖 `checker + input_refs`，显式排除 `output_refs`，因此刷新回执、修改纯 `docs/**` 都不会使代码节点失效。`observeVerifyTree` 返回六态只读投影：

| 状态 | 条件 | 处置 |
|---|---|---|
| `current` | 回执 digest === 当前 digest 且 leaf `passed` | `0ms` 免跑 |
| `recorded` | 回执存在且 digest 匹配，状态为 `recorded` | 保留待裁决 |
| `stale` | 回执存在但 digest 漂移 | 进入 L1 重跑 |
| `failed` | 回执 digest 匹配且 leaf `failed` | 立即阻断 |
| `unavailable` | `checker`/必填 `input_refs` 不可读 | 立即阻断 |
| `unverified` | 无回执 | 进入最低必跑层 |

`pre-review-check.js` 是 L0/L1 聚合快退器（`<2s`）。**L0 六个节点（`syntax-and-hygiene`/`arch-layer-boundary`/`adr-and-context-index`/`write-scope-guard`/`pr-structured-consistency`/`governance-invariants-lint`）全部实时执行裁决**，不读取任何磁盘运行时回执：语法与 `tests/**` 隔离卫生、`arch-guard` 分层边界、`docs/adr` 双向索引、胶囊 `Allowed Write Scope` 结构与分支 diff 归位、PR 结构化标记生成器与正文标记闭合性均当场计算。`governance-invariants-lint` 额外强制：① 只有 `lib/workflows/auth-gate.js` 可定义 `reviewGateOk`/`resolveReviewGate`/`releaseAuthorizationOk` 或直接校验 summary/release-authorization 标记；② `auth-gate.js` 不得回退到 `rounds < 2 → true`、summary 无条件短路、`prLatestVerdict` 用 `.find(` 取最早评论；③ 核心治理源码被 L1-Quick 节点 `input_refs` 覆盖且测试引用不悬空。因此 Gate1 后提交 `05-evidence.md` 不会因「L0 无回执生产者」重新锁死 review 入口。

L1 准入采用**双源等价放行**：受影响 L1 节点由以下任一来源担保——**源 A：** 本 worktree 或（经 `git --git-common-dir` 解析的）主 checkout 的 `.loopx/state/gate-results*.json`（非 Git 跟踪、四门禁全绿，且 `head === 当前 HEAD` **或** `acceptable_tree_source_digest === 当前源指纹`）；**源 B：** 远端 GitHub CI 在该精确 HEAD 上必选 status checks（由 `loopx-workflow.config.json` 的 `required_status_checks` 配置，未配置时默认 `Four Gates`；PR `#243` / Issue `#241`）与 `Proof Freshness` 均 `SUCCESS`。`stale`/`failed` 回执永远阻断；`--allow-unverified-gates` 只豁免 `unverified`/`unavailable`（缺失/不可用），绝不豁免 `stale`/`failed`。

**不存在「无 `.loopx/state` 即 inert 放行」的后门**：删除运行时状态后，若双源皆无或远端 CI 红灯，review 明确 fail-closed，除非显式传 `--allow-unverified-gates`。`check` 命中同源摘要缓存时会把聚合收据**刷新重写为绑定当前 HEAD** 的新收据（`cache_hit: true` + `acceptable_tree_source_digest`），打通 `check → 提交 05-evidence.md → review`。需要诚实标注的是：本地四门禁收据是可自行书写、可删除的**快速路径**；真正不可自证的强制力是 GitHub CI 的 `Four Gates`/`Proof Freshness` 与 LoopX 原生 `change-quality verify`、`pr-review --check-result` 门禁。`pr create/update` 在 Gate1 之前只执行 L0（此时不可能已有四门禁收据），L1 强制准入只作用于 `review` 与 `pre-review` CLI。PR 正文标记闭合性、`adr-accepted` 授权边界与远端 CI 状态核验的完整薄宿主适配属于 Wave 1B。


#### 8.2.4 原生 authority-sources 证据回挂（ADR-0036 Slice 3）

`lib/workflows/evidence-builder.js#cmdEvidence`（复用既有 evidence 模块，避免新增未映射生产模块）实现显式命令 `evidence attach`，只通过原生 LoopX 2.4.4 `register-authority-source` / `update-authority-source` / `authority-sources` 读写，不建本地账本、不自定义 registry schema。默认 dry-run 零写入；`--execute --dry-run` 互斥退出 2；写路径经统一 Resolver 解析 Goal 并拒绝 legacy 派生。

| 资料 | 原生 source-id（`^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`） | 兼容输出 `logical_source_id` | `source-kind` | `role` | `revision` | freshness |
|---|---|---|---|---|---|---|
| PRD | `wf.<feature>.prd` | `wf:<feature>:prd` | `doc` | `workflow_prd` | 文件 blob SHA256 | 文件存在 `current`，缺失 `unavailable` |
| Design | `wf.<feature>.design` | `wf:<feature>:design` | `doc` | `workflow_design` | 文件 blob SHA256 | 同上 |
| Contract | `wf.<feature>.contract` | `wf:<feature>:contract` | `doc` | `workflow_contract` | 完整 SHA256（与 Gate1 锁定一致） | SHA 变化且未重签 `stale` |
| 05-evidence | `wf.<feature>.evidence.<scope>` | `wf:<feature>:evidence:<scope>` | `doc` | `workflow_evidence` | `${head}:${文件 SHA256}`（缺 receipt 时文件 SHA256） | receipt head 与本地 head 一致 `current`，不一致 `stale`；缺 receipt 时文件存在 `current`，否则 `unavailable` |
| PR | `wf.<feature>.pr.<n>` | `wf:<feature>:pr:<n>` | `github_pr` | `change_request` | PR headRefOid（40 位） | 当前 head `current`，旧 head/已关 `stale` |
| review | `wf.<feature>.review.<pr>.<head12>` | `wf:<feature>:review:<pr>:<head12>` | `review` | `review_verdict` | `<head12>:<verdict>` | 缓存存在且 head 当前 `current`，旧 head `stale` |

原生 source-id 统一采用合规点号编码 `wf.<feature>.<kind>[...]`（满足 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`）；原生 `loopx authority-sources --goal-id <gid>` 返回 `id=wf.<feature>.*`，本仓命令 JSON 兼容输出 `logical_source_id=wf:<feature>:*`，下游映射为单向确定性替换（原生点号 → 逻辑冒号，仅按已定义字段段解析），与 `05-evidence.md` §14.7 一致。`source_ref` 传本地路径或 URL 前即只传规范引用，由 LoopX 原生持久化为 `source_ref_kind=opaque_ref`、`source_ref_sha256`、`source_ref_redacted=true`；命令输出不打印原始引用。`--execute` 先以 `--dry-run` 对各原生动作预检，再写入（始终 `--no-global-sync`）并分页读回 `authority-sources --format json` 校验 source-id/角色/revision/freshness。内容漂移时用 `update-authority-source` 更新 revision/freshness；仅在解析出当前 PR 上下文时，将已登记同 PR 但旧 `head12` 的 review 与旧 head 的 PR 来源降级 `stale`，无 PR 上下文的 `check`/`approve` 钩子保留既有 PR/review 来源不变。每次 `--execute`（含零操作幂等重放）均先校验既有来源并读回校验全部脱敏字段，发现既有未脱敏 `source_ref` 立即 fail-closed 并提示原生清理/迁移，不打印成功结果。同一结果重复执行不发写调用。投影失败只作为非阻断告警进入 `approve`/`check`/`pr`/`review` 摘要与 `status --next` 的 `drift_alarms`（`kind=authority_source_*`），不阻断主命令、不改写 Gate/exact_review/change-quality 或 `05-evidence.md` 结论。

### 8.3 原生 pr-review 能力消费矩阵（ADR-0017）

编排层只做绑定、校验与投影；审查队列与结论有效性以 `loopx pr-review` 为准。新增消费项必须先在本节登记并写明失败条件。

| 原生能力 | 当前状态 | 消费约束 |
| :--- | :--- | :--- |
| `--target-exact-head` 评审包 | 已消费 | 只按精确 head 拉包；命令失败 `NOT_VERIFIED` |
| `review_template` 五段 | 已消费 | 版式唯一来源；缺失 `NOT_VERIFIED`，不自造五段 |
| `agent_response_contract.review_execution_contract` | 已消费 | 证据项由主机装配，模型不手写全量 JSON |
| `review_plan.required_evidence_ids` / `evidence_commands` | 已消费 | 只执行清单内命令；输出落沙箱 |
| `--check-result` | 已消费（硬门禁） | `ok === true` 才允许发布；封顶时投影 `approval_blockers` |
| `--check-merge-readiness` | 已消费 | Mode A/B/默认三种判定；exact head + 二次 HEAD 校验 |
| `--goal-id` | 待实现（D6） | 当前 `review` 未传；实现后 `review` 与 `merge` 都必须传，缺失 fail-closed |
| `--fresh-audit-exact-head` | 待收敛（D5） | 结论有效性唯一权威；`--force-recheck` 必须对齐，不得只清本地缓存 |
| `--check-approval-closeout` | 未消费 | 归 ADR-0012；Mode A/B 审批事实源待从 `gh pr view` 收敛 |
| 队列 `--state` / `--review-order` / `--since` / `--limit` | 未消费 | 当前单 PR 定向；他人 PR 优先无执行保障 |
| `--autonomous-observation` 系列 | 未消费 | 自主巡检未启用；启用前登记状态目录与幂等键 |
| `loopx review-batch` | 未消费 | 批量审查走独立 Issue；禁止自建第三套批量逻辑 |
| `loopx review-packet` | 未消费 | Goal 交付包，与本管线不同层；需要时显式接入 |

**写权限边界**：原生 skill 是只读入口，不 comment / approve / merge。`loopx-flow review` 发布 formal review 的前提是：PR 非 Draft、精确 head、`check-result ok === true`、人类断点授权（Mode A 非作者 Approve / Mode B `release-approve`）。Agent 只发 COMMENT / REQUEST_CHANGES，不生成 author-owned 批准标题。`respond` 与复审 carryover 复用同一五段，不另立报告格式。

### 8.4 审查后台作业面（已退役，ADR-0035 D3.3）

ADR-0028 曾定义 `--async`/`--status`/`--resume` 后台作业、四态句柄（`queued`/`running`/`published`/`failed`）、`stalled` 派生、完成标记与 POSIX detach 边界；该命令面在 V1.2.2 Wave 3-C3 已退役，ADR-0028 归档为 `Superseded by ADR-0035`（[archive/0028-async-review-execution.md](../adr/archive/0028-async-review-execution.md)）。

- **现行替代路径**：宿主委派 `review --prepare` / `--submit`（ADR-0034 D3 / `REQ-REVIEW-6`）覆盖长审查，同步 `review` 覆盖短审查；`authentic-review.js` 保留为同步兜底执行器与阶段状态/预算/续跑可靠性语义（ADR-0017）。
- **退役后行为**：旧 `--async`/`--status`/`--resume` 在能力探针之前 fail-closed 退出码 2，并打印迁移指引到 `--prepare`/`--submit` 或同步 `review`；不启动模型、不落句柄。
- **删除与回流阻断**：后台作业句柄、worker 模块、轮询/续跑分支与作业目录清理逻辑已删除；L0 精简棘轮的退役路径守卫在旧作业模块同名回流时立即 fail-closed 失败。
- **零退化证明**：退役前后由原生 `loopx pr-review` 契约黄金测试、同步契约黄金测试与 Real-CLI Canary 证明 packet、`--check-result`、`pull_request_review_result_v1` 归一化、失败退出码与五段式发布零退化。

### 8.5 审查薄编排、三切口与 `U − V` 语义覆盖集（Goal 2 Proposed，尚未实现）

> **状态注记**：本节为 Goal 2（`review-thin-orchestration-and-coverage-goal`，`REQ-REVIEW-7`、ADR-0026 r4、ADR-0034 Wave 2 Amendment）的目标设计，尚未实现；实现随 Goal 2 `S1`–`S4` 切片逐步合入并回填实测证据。

1. **S1 · 墙钟基线、请求去重与 Base 可信配置**：
   - `lib/review/host-delegation.js` 与 `lib/workflows/review.js` 引入请求级只读 snapshot/check-runs 去重上下文（显式豁免 `--submit` 发布前的远端 HEAD 零漂移复核，发布前必须绕过缓存重读），并输出分阶段耗时 `timings.json`（落 `.loopx/tmp/review-pr<pr>-<head10>/`）。
   - `lib/review/packet.js` 新增可信本地 diff 路径：先校验本地仓库非浅克隆（`git rev-parse --is-shallow-repository === 'false'`）、`baseOid` 与 `headRefOid` 均存在于本地对象库且 `git merge-base <baseOid> <headRefOid>` 成功解析共同祖先，再执行 `git diff --no-ext-diff <baseOid>...<headRefOid>`（`diff_source === 'local_git'`）；任何浅克隆、缺对象、无法解析共同祖先或本地 diff 失败时一律 fail-closed 透明回退 `gh pr diff`（`diff_source === 'gh_pr_diff'`）。
   - 读取 `.loopx/pr-review-profile.json` 严格经 `git show <trustedBaseRef>:.loopx/pr-review-profile.json`（只信 base ref，绝不读 PR Head 或未提交工作树）；`.gitignore` 与 `templates/gitignore.template` 采用 `!/.loopx/` + `/.loopx/*` + `!/.loopx/pr-review-profile.json`（先放行根目录遍历以兼容旧项目管理块外既有 `.loopx/`，再忽略运行态子项并仅放行策略文件），同步更新 `lib/paths.js`（兼容旧规则与新受限例外）、`scripts/git-hooks/pre-commit` 与 `lib/packs/loopx-workflow/tools/lint-runner.js`（仅豁免 `.loopx/pr-review-profile.json` 路径，保留内容凭据扫描与其他 `.loopx/*` 拦截）。
2. **S2 · `U − V` 覆盖集、早退保真与模板纯净复用**：
   - 新增纯领域/审查辅助模块计算并校验 `U − V` 覆盖集：`V` 仅来自上轮经验证的语义审查覆盖标记且未发生文件/1-hop 依赖/base/策略漂移的单元；`static-pass-summary.md` 绝不抵扣 `V`；`approval_gap > 0` 时所有可发布 `APPROVE` 的语义审查路径（`--submit` 与同步 `lib/workflows/authentic-review.js`）均拒绝 `APPROVE`。
   - `REQUEST_CHANGES` 早退报告持久化 `covered_units` 与 `uncovered_units` 尾部结构化标记，确保次轮不丢未审面。
   - 清理 `lib/review/body-format.js` 对中文标题的正则硬插，全面对齐 `loopx-core` 原生五段式模板与 trailing HTML markers。
3. **S3 · 三薄切口、原生参数透传与 A1 扩展调用**：
   - `--prepare` 确定性 fast-fail 并生成 `static-pass-summary.md`；
   - `lib/workflows/review.js` 解析并透传 `--risk-lane {fast_lane,slow_lane,all}`、`--reviewer-model-family {gpt,gemini,claude,deepseek,qwen}` 与 `suggested_reasoning_effort`；非法值 fail-closed 退出码 2；
   - 通过 `lib/negotiation/resolver.js`（A1）按需调用外部扩展 `loopx-ext-review-prefilter`（已绑定扩展故障 fail-closed `BLOCK`）；
   - `--submit` 在 `check-result` 前执行 `anchor_gone` 锚点漂移预检与 `approval_gap` 门禁。
4. **S4 · Q01–Q10 反例与真实 PR 回放**：
   - 落地覆盖 Q01–Q10 反例矩阵的自动化单测与真实 PR 配对回放套件，并在 `loopx-flow close review-thin-orchestration-and-coverage` 终验前归档证据。

### 8.6 外部回执只读消费、Oracle Kind 防伪与反熵守卫（Goal 3）

> **状态注记**：本节为 Goal 3（`evidence-attestation-and-anti-entropy-goal`，`REQ-EVIDENCE-2`、ADR-0034 Wave 2 Goal 3 Amendment）的设计契约，与 Goal 2（§8.5）写域正交。

1. **S1 · L2/L3 外部回执只读消费者与可选门禁**：
   - `lib/domain/attestation.js`（零 I/O 纯领域模块）实现 `held_out_verify_tree_attestation_v0` 与 `private_verify_tree_mount_v0` 协议校验、四类身份隔离（`business_repo_sha`、`core_version`、`verify_tree_version`、`issuer`）、路径泄漏扫描（拒绝宿主机绝对路径与 `loopx-verify-trees` 内部路径/凭据泄漏）及脱敏场景数据源导出（`exportRedactedScenarios`）。
   - `lib/infra/attestation-consumer.js` 负责只读加载配置/文件并执行门禁求值，永不写入目标挂载目录；接入 `lib/workflows/doctor.js`、`lib/feature-closeout.js`（`close`）与 `lib/workflows/approve.js`（`release-approve`）可选门禁。
2. **S2 · `quality-ingest.js` 本地 `Oracle Kind`、`ocr_block_severity` 与机械反熵投影**：
   - 新增 `ORACLE_KINDS`（`proven | tested | trusted | na`）与 `classifyOracleKind`：无实证回执自称 `proven` 一律 `ORACLE_KIND_UNPROVEN` fail-closed 拒绝；保留 16 字段 `EVIDENCE_FIELDS` 兼容，独立输出 `Oracle Kind` 归因。
   - `parseOcrBlockSeverities` 解析 `--ocr-block-severity` 或 `loopx-workflow.config.json` `review.ocr_block_severity`（默认 `high+medium`，非法值 fail-closed）。
   - 删除 `buildEvidenceContent` / `qualityResult.simplification` 中的硬编码反熵口号，改为由真实 diff 统计与机械守卫结果生成的 `buildAntiEntropyProjection` 输出。
3. **S3 · VerifyTree L0 孤儿/仅测试引用守卫与通用 Pack `/no-prose` L0 节点**：
   - `lib/infra/acceptance-rules.js` 新增 `checkProductionModuleReferences`，基于静态 `require`/`import` 引用图检出无生产调用方的孤儿模块与仅测试引用的伪活跃生产模块，并入 `verify-tree-drift-guards`。
   - `lib/infra/no-prose-audit.js` 抽离仓库无关的 `/no-prose` 审计核心（死链、预算超限、机械可检规则重复），每条违规强制附带具体替代写法建议；接入 `lib/packs/generic/index.js`（`generic-no-prose`）、`lib/packs/loopx-workflow/rules.js` 与 `lib/domain/verify-tree.js` L0 节点 `no-prose-context-audit`。

### 8.7 对抗性审查沙箱 V2、慢通道并发与 L3 双盲消融（Goal 4）

> **状态注记**：本节为 Goal 4（`adversarial-review-and-l3-ablation-goal`，`REQ-REVIEW-8`、ADR-0013 Wave 3 Goal 4 Amendment）的设计契约。

1. **S1 · 沙箱 V2、独立只读 `adversary` 与第五段机械投影**：
   - `lib/review/sandbox-v2.js` 实现 `materializeHeadRepo`（精确 40-hex `headRefOid` 校验、本地 `cat-file -e` 命中零拉取、未命中 `git fetch` + `FETCH_HEAD === headRefOid` 硬校验、`git worktree add --detach` 只读树与原子 `cleanup()`）与 `buildArtifactIndex`（`meta/artifact-index.json`）。
   - `lib/review/adversary.js` 实现独立只读反例视角（`buildAdversaryPrompt`、`parseAdversaryFindings`、`mergeAdversaryFindings`），输出 `adversary_counterexamples_v0` 并强制 `read_only: true` / `can_approve: false`。
   - `lib/review/body-format.js` 新增 `renderApprovalBlockersChecklist` 并在 `capVerdictInBody` 中将非空 `approval_blockers` 机械投影为 `### 证据核验清单（LoopX 契约投影）` 插入 `## 我的整体评价` 之前。
2. **S2 · `slow_lane` Map-Reduce、L3 双盲消融定量清洗与 `run-ocr.sh` 退役门禁**：
   - `lib/review/slow-lane.js` 实现 `planSlowLaneShards` 与 `runSlowLaneMapReduce`（确定性分片 + 独立 `adversary` 与跨片检查分片 + 有界并发 + 确定性去重归约），在 `host-delegation.js` `--prepare` 命中 `risk_lane === 'slow_lane'` 时自动物化 `slow-lane-plan.json`。
   - `lib/eval/ablation-pruner.js` 消费 `scripts/agent-context-eval.mjs` 双盲 A/B/C 运行结果，按 `delta_score >= -1.0`、`regressions === 0`、`reps >= 2` 定量裁决 `prune_safe | keep_required | insufficient_evidence`。
   - `lib/workflows/check.js` 新增 `evaluateOcrRetirementGate`，在外部扩展完成对等实证前保留 `run-ocr.sh`，对等实证通过后路由至外部扩展并允许 `delete-first` 退役。

### 8.8 零依赖 Layer 1 审查预筛工具层（Goal 5 · 方案 B）

> **状态注记**：本节为 Goal 5 方案 B（`review-prefilter-tool-layer-goal`，`REQ-REVIEW-9`、ADR-0034 Wave 3 Goal 5 Amendment）的设计契约。

1. **目录与纯 JSON 隔离边界（`lib/prefilter/`）**：
   - `lib/prefilter/sharder.js`：实现 `<=80KB` 确定性 diff 分片、不可拆超限单元有序续片（`unit_id` / `part_index` / `part_total` / `byte_range` / `sha256`）与无损重组 `reassembleContinuationShards()`，以及 `allowContinuation: false` 时的 `oversized_unit` fail-closed 阻断。
   - `lib/prefilter/context-expander.js`：实现零外部依赖的 JS/TS 静态 1-hop 依赖扩圈（解析异常保守回退）、新增符号的仓内复用候选检索（产出 `reuse-candidates.md`）与 Precision-over-Recall 三级严重度信号分类（`high | medium | low`）。
   - `lib/prefilter/index.js`：统一纯 JSON 入口 `runLocalPrefilter()`（`schema_version: loopx_review_prefilter_v1`、`read_only: true`），严禁依赖 `lib/workflows/`，未来可随时无痛抽离为独立外部扩展仓。
2. **A1 外部扩展优先权接线（`lib/review/host-delegation.js`）**：
   - `prepareReview` 保持 `invokePrefilterExtension` 优先（已绑定外部扩展故障仍 fail-closed `BLOCK`）；仅在 `prefilter.status === 'degraded_unbound'` 时调用 `runLocalPrefilter()`，写入 `prefilter-manifest.json` / `reuse-candidates.md` 并在顶层返回 `local_prefilter`（不改变 `written.files` 黄金契约键）。

## 9. 资产

```
specs/features/<feature>/
├── 00-INDEX.md
├── 01-decisions.md      # 实现取舍；产品决策指向 docs/adr/
├── 02-prd.md            # 本胶囊覆盖的 REQ-* / ADR
├── 03-stories.md
├── 04-contract.md       # Contract-Status + 签名 + Allowed Write Scope（ADR-0030）；SHA256 被控制面锁定
├── evidence/<slice>.md  # 多 PR 切片隔离证据（单 PR 模式直接写 05-evidence.md）
└── 05-evidence.md       # 单 PR 门禁与收据，或由 close <feature> 汇总生成的 Feature 终验证据

specs/archive/<feature>/  # merge（单 PR）或 close/archive 移入后的整包
docs/prd/loopx-workflow.md
docs/design/loopx-workflow-design.md
docs/adr/NNNN-title.md
.loopx/cache/pr-program/<feature>/ # 多 PR 交付快照与 delta（运行态，不入 Git；ADR-0030）
```

胶囊可以随特性归档。PRD、本文、ADR 不归档、不按 feature 拆分。

Goal 标识：唯一入口为 `lib/feature-identity.js` Resolver；`cmd_feature` 使用显式 `--goal-id`、既有契约绑定，或在首次创建时生成原生 `goal-<uuid>` 并写入契约 `LoopX Goal`；禁止在调用点拼接 `<feature>-goal`。Resolver 从 canonical 项目 registry 读回 `1 Feature : 1 Goal` 与完整元数据并投影到 `status --next`；旧胶囊无绑定仅允许 Resolver 内 `legacy_derived` 只读兼容，写路径返回 `GOAL_LEGACY_WRITE_FORBIDDEN`。运行态 `ACTIVE_STATE.md` 归 LoopX runtime，不入 Git；胶囊归档只允许 `ACTIVE_STATE.snapshot.md`（`historical_snapshot: true`，不得作为当前权威恢复依据）。合入停机使用 Resolver 解析的 `--goal-id <gid>`。

### 9.1 特性与规范生命周期五态模型 (ADR-0006)

严禁在代码未落地验证时在胶囊中标记 `DELIVERED`。全流程统一采用五态模型：
1. **`Proposed`**（方案研讨）：ADR 或 Feature 方案刚提出，消除“it depends”。
2. **`Accepted`**（决策获批）：决策通过人类审批（docs-only 决策 PR 合并，或阶段 4 `approve contract` 规格授权 + 契约指纹锁定），允许认领实现。
3. **`Implemented`**（代码就绪）：代码编写完毕，四大门禁本地通过。
4. **`Verified`**（验证完成）：真实路径测试与质量收据融合通过，0 未决 Blocker。
5. **`Released`**（主干发布）：`loopx-flow merge` 完成 Squash 合入，胶囊原子归档至 `specs/archive/<feature>/`。

## 10. 失败矩阵

> 下表按 §3.2 六结果语义（`SUCCESS / FAILED / BLOCKED / PARTIAL / NEEDS_HUMAN / NOT_VERIFIED`）标注每项条件的语义归类与退出处置；除 `SUCCESS` 返回退出码 `0` 外，其余 5 种语义一律返回非 `0`（详见 [ADR-0010](../adr/0010-command-contracts-and-execution-protocol.md) 与 [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md)）。

| 条件 | 命令 | 结果语义 | 结果与处置 |
|---|---|---|---|
| 工作区阻止分支切换 | `feature` | `BLOCKED` | 非 0，不创建胶囊 |
| 契约 SHA256 与锁定值不同 | `gate verify contract` | `BLOCKED` | 非 0，打印期望与当前指纹 |
| 注册表或锁定指纹缺失（含附属 worktree 缺 registry） | `gate verify contract` | `BLOCKED` | 非 0，Fail-Closed 停机 |
| 任一 npm 门禁失败 | `check` | `FAILED` | 非 0，不进入后续门禁 |
| `typecheck`/`lint`/`build` 任一并行门禁失败 | `check` | `FAILED` | 非 0，短路跳过 `test`，一次性输出错误 |
| VerifyTree 节点 `checker`/`input_refs`/`output_refs` 路径交集 | 构造/加载 | `FAILED` | 抛协议错误，拒绝构建验证树 |
| 节点回执 digest 漂移 | `check` / `review --prepare` | `FAILED` / 重跑 | 仅对 `stale` 节点重跑最低必跑层 |
| PR 结构化标记重复键/未闭合，或结构化文件表与 diff 不一致 | `pr create/update/ready` / `review` | `BLOCKED` | 非 0，一次聚合全部违规，不派发模型 |
| 同 head 无本机收据且远端 CI 未全绿 | `review` | `BLOCKED` | `<2s` 非 0 快退；`--allow-unverified-gates` 仅供离线诊断 |
| 有 feature 但无 `loopx` 或收据 `ok !== true` | `check` | `FAILED` / `NOT_VERIFIED` | 非 0，不打印成功 |
| 无 feature 且无 `--goal-id` | `check` | `BLOCKED` | 非 0，不执行收据核验 |
| 无 `loopx` | `todo` / `issue` / `integrate` / `merge` | `BLOCKED` | 非 0 |
| Goal 无已注册 Agent，或 `LOOPX_AGENT_ID` 未注册 | `todo claim` / `todo done` | `BLOCKED` | 非 0，打印带 `--execute` 的 `loopx register-agent`（占位符 `<registered-agent-id>` 原样输出），不调用 `loopx todo claim` |
| 多个已注册 Agent 且未设置 `LOOPX_AGENT_ID` | `todo claim` / `todo done` | `BLOCKED` | 非 0，列出完整分页读取后的已注册身份并要求设置 `LOOPX_AGENT_ID`，不申领 |
| `agent-directory` 游标重复/停滞，或翻页后仍少于 `registered_agent_count` | `todo claim` / `todo done` | `NOT_VERIFIED` | 非 0，不把残页报成缺失或歧义，不申领 |
| 受管 `loopx todo claim` 被 LoopX 拒绝（写范围冲突 / 前置未解封 / `idempotency_key_reuse` 等） | `todo claim` | `BLOCKED` | 非 0，原样保留 LoopX 拒绝与 `recovery` 输出；`idempotency_key_reuse` 严禁改写为“已被其他 Agent 持有” |
| 凭证缓存 `$LOOPX_TMP_DIR/claims/<gid>--<tid>.json` 缺失、JSON 损坏或五元组（`goal_id`/`todo_id`/`agent_id`/`registry_path`/`handoff_mode`）不匹配，但目标租约仍**有效且同 Owner** | `todo done` | `SUCCESS`（补领后） | 按 ADR-0015 Q1 分流 A：拒绝直接复用失效缓存，自动调用受管 `loopx todo claim` 补领 receipt、刷新五元组缓存后再执行 `loopx todo complete` 并清理缓存 |
| 租约已过期（`lease_state=expired`）、已释放（`released`）、已转让/异主持有（`owner_conflicts_with_claim`）、Todo 处于 `deferred` 挂起态（`todo_not_open`）或 `execution_authority_granted=false` | `todo done` | `BLOCKED` / `NEEDS_HUMAN` | 按 ADR-0015 Q1 分流 B：**一律 Fail-Closed 非 0 停机并原样透出 LoopX `recovery` 指引**（过期态提示核对现状后显式重跑 `loopx-flow todo claim`；`deferred` 提示先 `loopx todo update --status open --clear-resume-when` 再认领），**严禁静默重新 `claim`** |
| `todo update` 携带 `--update-expected-provider-revision` 触发 CAS 冲突 | `todo`（恢复路径） | `BLOCKED` | 非 0，先调用 `loopx todo list --todo-id` 对账最新 `authority_read.provider_revision` 后再重试，禁止静默 rebase |
| 调用已退役的 `todo sync` | `todo sync` | `BLOCKED` | 退出码 2，提示已由 ADR-0030 决策 5 退役并引导至 `todo plan` + 原生 `loopx todo add` |
| `04-contract.md` 未通过 Gate1，或 `todo.plan` 能力/Schema 不可用、Agent 身份缺失/歧义 | `todo plan` | `BLOCKED` / `NOT_VERIFIED` | 非 0，零 Todo 写入 |
| 同时传入 `--execute --dry-run` | `todo project` | `BLOCKED`（退出码 2） | 非 0，零写入 |
| Resolver 失败（含写路径 legacy 派生）、契约未冻结或 SHA256 与 Goal 锁定 `contract_revision` 不一致 | `todo project` | `BLOCKED` | 非 0 Fail-Closed，零写入 |
| `--plan` 文件不符合 `loopx_planning_batch_proposal_v1`（缺 `schema_version`/`expected_provider_revision`/`outcome`/`todos` 或字段非法，含 summary 形态输入） | `todo project` | `FAILED` | 非 0，输出字段错误明细，零写入 |
| 契约 SHA 或任务键漂移（仅 `wf-task:<feature>:` 标记 Todo）或 Gate1/Gate2 过期 open `user_gate` 未显式 `--supersede` | `todo project` | `BLOCKED` | 非 0，列出待 supersede/cancel 的 todo-id，零写入，不覆盖历史 |
| PR snapshot 缺 `headRefOid`/`headRefName` 不匹配当前分支或本地 HEAD 与 `headRefOid` 不同 | `todo project` | `BLOCKED` | 非 0 Fail-Closed，拒绝投影 Gate2，零写入 |
| 缺少隔离三元组任一项（`task_domain=code`/`task_repository`/`required_write_scopes`） | `todo project` | `BLOCKED` | 非 0，披露缺失字段，零写入 |
| 原生 `todo plan-batch`/`todo add`/`todo supersede`/`todo project-markdown` 失败 | `todo project` | `FAILED` / `NOT_VERIFIED` | 透传原生非 0 与 stderr；重入靠 `operation_id` 幂等，不伪造成功 |
| 重复同结果 `todo project --execute` | `todo project` | `SUCCESS` | 0，原生 `already_exists`/幂等读回，无新增 |
| 待决 Gate1/Gate2 `user_gate` 被 reject/cancel 或既有 approve evidence 与本次不一致 | `approve contract` / `release-approve` / `todo project` | `BLOCKED` | 非 0 Fail-Closed，不把拒绝覆盖为 approve，不改写授权语义 |
| 单任务增量越出该 Todo 的 `required_write_scopes` | `todo done` | `FAILED` | 非 0，Todo 保持未完成 |
| 同时传入 `--execute --dry-run`、未知参数或非法 `--pr` | `evidence attach` | `BLOCKED`（退出码 2） | 非 0，零写入 |
| 缺少 `loopx` 原生 `authority-sources` 能力 / Resolver 失败 / 写路径 legacy 派生 / 契约未锁定 | `evidence attach` | `BLOCKED` / `NOT_VERIFIED` | 非 0，零写入，不打印成功 |
| 原生 `register-authority-source`/`update-authority-source` 失败或读回不一致 | `evidence attach` | `FAILED` / `NOT_VERIFIED` | 透传原生非 0 与 stderr，不伪造成功 |
| 文件 SHA / head / `contract_revision` 漂移 | `evidence attach` / 投影钩子 | `SUCCESS`（更新新鲜度） | 更新 revision/freshness；旧 head review/PR 标 `stale`，不残留 `current` |
| 投影钩子失败或原生不支持 authority-sources 形状 | `approve` / `check` / `pr` / `review` / `status --next` | `SUCCESS`（带 WARN） | 仅 WARN 告警/`drift_alarms`，不阻断主命令、不改 Gate/exact_review/change-quality 结论 |
| 重复同结果 `evidence attach --execute` | `evidence attach` | `SUCCESS` | 0，幂等零写入 |
| 全分支/切片 diff 越出 `Contract Allowed Write Scope`（兼容历史胶囊 Story 执行表并集）∪ 胶囊目录 ∪ `specs/archive/**/proofs/**` ∪ 契约引用 ADR | `check` | `FAILED` | 非 0，不写收据；`05-evidence.md` / `evidence/<slice>.md` 回写在允许范围内 |
| BLOCK 档必需能力缺失或 `--help` 子命令签名探测为 `UNKNOWN`（含 `issue` 缺 `issue-fix.feasibility`、`integrate` 缺 `integration-branch`） | 相关 L0 命令 / `doctor` | `BLOCKED` | 非 0，输出《LoopX 升级契约差异诊断卡》（`issue-fix.feasibility`/`integration-branch` 在 `doctor` 查其他命令时仅 WARN） |
| LoopX JSON 载荷缺失 `schema_version`、返回白名单外 `schema_version` 或非预期 JSON 结构 | 消费 LoopX JSON 的 L0 命令 / `doctor` | `NOT_VERIFIED` / `BLOCKED` | 非 0 Fail-Closed，输出《LoopX 升级契约差异诊断卡》，严禁静默降级或 fail-open |
| WARN 档非关键能力缺失或 `UNKNOWN`（`goal.acceptance` 未启用时、`change-quality.safe-fix`、OCR、Lark） | `doctor` / 相关命令 | `SUCCESS`（带 WARN） | 输出 WARN 并披露降级，不阻断主流程 |
| `loopx --version` 偏离已验证锚点（`2.3.0` / `2.4.4`，主锚点 `loopx-project/loopx@v2.4.4`），但 `--help` 签名与 `schema_version` 白名单全部通过 | `doctor` / L0 命令 | `SUCCESS`（带 WARN） | 输出版本号软提示（建议运行隔离 Registry Real-CLI Canary），不阻断执行 |
| 无 `loopx` | `doctor` | `BLOCKED` | 非 0，输出诊断卡 |
| 本机有 `loopx`，required skills 缺失、路由过期或冲突，新鲜度为 `stale` / `repair_recommended` / `missing`，或 `skill_delivery` 为 `repair_recommended` | `preflight` / `init` / `doctor` | `BLOCKED` | 非 0，打印修复指令。`loopx doctor` 退出码 0 也不放行 |
| 本机有 `loopx`，但 `loopx doctor` 非 0 或 stdout 不是 JSON | `preflight` / `init` / `doctor` | `NOT_VERIFIED` | 非 0，不把环境标为就绪 |
| 技能检查 `applicable: false` | `preflight` / `init` | `SUCCESS` | 不因宿主自管技能阻断 |
| 本机没有 `loopx` | `preflight` / `init` | `SUCCESS`（带 WARN） | 只告警；退出码仍由其余阻断项决定（ADR-0003） |
| Mode A `reviewDecision != APPROVED` 或 review `commit_id != headRefOid` | `merge` | `NEEDS_HUMAN` / `BLOCKED` | 非 0，不调用 `gh pr merge` |
| 合入锁失败或 HEAD 在锁后变化 | `merge` | `BLOCKED` | 非 0，不调用 `gh pr merge` |
| 无 `loopx` | `approve` | `BLOCKED` | 非 0，且不写批准标记 |
| `configure-goal` 失败 | `approve` | `FAILED` | 非 0，契约保持未批准 |
| `sync-global` 重试后仍失败 | `feature` / `approve` | `PARTIAL` | 非 0，先读回真实状态后重跑补偿 |
| 质量扫描存在 blocker | `ingest` / `check` | `FAILED` | record 前非 0 |
| 远程默认基线为 `origin/master`（无 `origin/main`） | `check` / `ingest` | `SUCCESS` | 按 `origin/HEAD` → `origin/main` → `origin/master` 解析真实基线并透传 `--base-ref`，正常生成收据 |
| 三种远程默认基线均不存在 | `check` / `ingest` | `BLOCKED` | 前置非 0，提示 `git fetch origin && git remote set-head origin -a` |
| Goal 未启用 change-quality 资格 | `check` / `doctor` | `BLOCKED` | `check` 前置非 0（先于四大门禁）并输出诊断卡与 `loopx configure-goal --goal-id <goal> --change-quality-enabled --execute`；`doctor` 输出同类诊断卡并告警 |
| PR 已 MERGED 且仍有未完成步骤 | `merge` | `PARTIAL` → 补偿至 `SUCCESS` | 不重复合并，补步骤；全部完成才成功 |
| `goal-lifecycle stop` 失败 | `merge` | `PARTIAL` | 非 0；GitHub squash 可能已完成，打印重跑补偿指令 |
| 全局退役、`sync-global` 或 archive 失败 | `merge` | `PARTIAL` | 非 0；打印「已合入、未闭环」与重跑命令 |
| 审查模板或审查者不可用 | `review` | `NOT_VERIFIED` | 非 0，不发评论 |
| 旧异步参数（`review --async` / `--status` / `--resume`） | `review` | `BLOCKED`（退出码 2） | 入口 fail-closed，不启动模型/不落句柄，打印迁移到 `--prepare`/`--submit` 或同步 `review` 的指引 |
| 四门禁失败或没有既有精确 head 审查产物 | `respond` | `FAILED` / `NOT_VERIFIED` | 非 0，不发评论 |
| 无 `loopx` | `respond` | `SUCCESS`（按其余条件） | `loopx status` 记为跳过，其余条件仍生效 |
| 当前分支是 `main` 或 `master` | 已安装的 pre-commit | `BLOCKED` | 拒绝 `git commit` |
| 未跑过 `init` | `git commit` on `main` | —（未安装钩子） | 钩子不存在，本仓库命令不会拦截 |
| 缺 `loopx-workflow.config.json` 或 Gate1 配置无效 | `approve contract` | `BLOCKED` | 非 0，不写批准标记 |
| 规格包缺 AC/Scope/Verification Plan、Story 无 AC，或 story id 在 AC 矩阵无行 | `approve contract` | `BLOCKED` | 非 0，不写批准标记 |
| 规格包三件套未被 Git 跟踪、`specs/features/<feature>/**` 有未提交/未跟踪文件，或 `HEAD != origin/<branch>` | `approve contract` | `BLOCKED` | 非 0，不写批准标记 |
| 当前分支无可读 `OPEN` PR，或存在 `presentation=pending` 标记 | `approve contract` | `BLOCKED` | 非 0，不写批准标记（不再降级 WARN） |
| `pr create --draft` 失败 | `pr create` | `FAILED` | 非 0 + 明确 stderr + `.loopx/presentation/<feature>.json` 持久标记，阻断 Gate1 |
| 配置文件存在但 JSON 非法或 `authorization_mode` 非法 | `merge` | `BLOCKED` | 非 0，不退回 `reviewDecision`，不调用 `gh pr merge` |
| `single_owner` 缺风险接受 | `approve contract` | `NEEDS_HUMAN` / `BLOCKED` | 非 0 |
| `independent` 缺有效第二账号 `gate=1` 评论 | `approve contract` | `NEEDS_HUMAN` | 非 0 |
| 授权记录缺失/被取代/evidence 缺键/模式不一致 | `gate verify contract` | `BLOCKED` | 非 0 |
| Mode A formal review `commit_id != headRefOid` | `merge` | `BLOCKED` | 非 0 |
| Mode B 缺 Agent COMMENT 或 `release-approve` head/contract 不匹配 | `merge` | `NEEDS_HUMAN` / `BLOCKED` | 非 0 |
| Mode B `blocking_reasons` 缺失/解析失败/命中允许列表 | `merge` | `BLOCKED` / `NOT_VERIFIED` | 非 0 |
| 四门禁结果缺失或 receipt 失效 | `check` | `NOT_VERIFIED` / `FAILED` | 非 0，不写 passed |
| 四门禁被标 `not_applicable` | `check` | `FAILED` | 非 0 |
| 同 Delivery Slice 重复 OPEN PR 或改 `slice_id` 但 `covers_acs`/`write_scopes` 实质重叠（ADR-0030） | `pr create` / `pr update` | `BLOCKED` | 退出码 2，要求 `--stack-on` 或显式 `supersede` |
| PR Program 快照 `complete=false` 或 `scope` 指纹失配（ADR-0030） | `close` / PR Program 投影 | `NOT_VERIFIED` | 非 0，禁止推进监控基线或放行关闭 |
| Feature AC 未全满足、`coverage != complete` 或 `goal-acceptance` 未通过（ADR-0030） | `close` | `BLOCKED` / `FAILED` | 非 0，禁止停机、退役与归档 |
| 合同中途修订 `v1 → v2` 受影响 `REQ / AC` 历史证据失配（ADR-0030） | `approve contract` / `close` | `BLOCKED` | 非 0，受影响 AC 须基于新 SHA 补证 |


## 11. 需求到现有胶囊

胶囊是这些需求的历史实现记录。它们的 `02-prd.md` 正文不改。产品含义以 PRD 编号为准。

| 需求 | 历史胶囊 | 代码落点 |
|---|---|---|
| `REQ-FACADE-1` `REQ-FACADE-2` | `cli-flow` | `bin/loopx-flow` `usage()` |
| `REQ-CHECKPOINT-1` `REQ-CONTRACT-LOCK-1` `REQ-FAILCLOSED-2` | `fail-closed-hardening` | `cmd_approve`、`cmd_gate`、`cmd_feature` |
| `REQ-CHECKPOINT-2` `REQ-MAIN-1` `REQ-GATE-DECISIONS-1` | `hard-guard` | `cmd_merge` 前段、`scripts/git-hooks/pre-commit`、`cmd_gate` decisions |
| `REQ-CHECKPOINT-3` | `delivery-review-merge-lock` | `cmd_merge` 的 readiness 与二次 HEAD |
| `REQ-GATE-1` | `core-gates-hardening` | `cmd_check` 的四个 `npm run` |
| `REQ-QUALITY-1` | `change-quality-failclosed` | `ingest-to-loopx-quality.js`、`change-quality verify` |
| `REQ-REVIEW-1` `REQ-REVIEW-2` `REQ-PR-BODY-1` `REQ-RESPOND-1` | `authentic-review-pipeline`、`loopx-ecosystem-alignment` | `authentic-review.js`、`respond-report.js`、`cmd_pr`、`cmd_respond` |
| `REQ-NATIVE-1` | `native-dispatch-deep-integration` | `cmd_todo`、`cmd_issue`、`cmd_integrate` |
| `REQ-LEASE-1` | 历史修复 GitHub #12（手工 `task-lease` 已由 [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md) 取代，待 W3 `#41` 实施受管委托） | `resolve_claim_owner`、`cmd_todo`（受管 `todo claim/complete` 与五元组缓存迁移目标见 ADR-0015） |
| `REQ-SKILL-READY-1` | 本次修复 GitHub #11，无新胶囊 | `scripts/preflight-check.sh`、`scripts/loopx-skill-readiness.js`、`scripts/workflow-init.sh` |
| `REQ-GOAL-1` | `loopx-ecosystem-alignment`、`fail-closed-hardening` | `cmd_merge` 的 goal stop/retire/sync/archive 补偿 |
| `REQ-CHECK-IDENTITY-1` | `fail-closed-hardening` | `cmd_check`、`ingest-to-loopx-quality.js` |
| `REQ-QUALITY-2` | `change-quality-failclosed` | `ingest-to-loopx-quality.js`、`authentic-review.js` 的 PR body |
| `REQ-CAPSULE-*` `REQ-TRACE-*` | 本次文档变更，无新胶囊 | `docs/prd`、`docs/design`、`docs/adr`、`AGENTS.md` |

## 12. 以后改设计时删什么

- 改一条命令的失败条件：改 PRD 里对应 `REQ-*` 或新增编号，改本文矩阵的同一行，删掉与之矛盾的句子。不要在 README 再写一遍。
- 退役一条命令：从 `usage()`、本文第 3 节和 PRD `REQ-FACADE-1` 一起删。
- 不要把产品需求写回某个 `02-prd.md` 来“补充正文”。那个文件只加编号。
- 仍暴露的 LoopX 原生命令封装按 issue #6 的清单逐步收敛；每关闭一条，同步更新本节、PRD `REQ-FACADE-*` 与 usage。

## 13. 精简与硬化护栏（ADR-0035，Accepted）

Wave 0–3 护栏与退役边界已按切片落地（Wave 3-C1/C2/C3 含中期 Gate 报告）；Wave 4–6 未授权，须由人类按 AC-13 决策后再启动。

### 13.1 生产面预算与单调棘轮（REQ-SLIMMING-1）

- **统计口径**：与 `scripts/bench-baseline.mjs` 对齐，覆盖 `lib/**`、`bin/loopx-flow`、`scripts/**` 的代码文件；行数去掉纯空行与纯注释行，另以 AST 统计顶层/函数节点数。基线提交 `2211723` 为 32,457 行。
- **基线文件**：`slimming-baseline.json` 记录逐模块行数与 AST 计数、基线提交、更新时间与到期波次。任一模块高于基线即 L0 失败；低于基线时在 PR 中写回新值。实现切片对本文件的有界更新按 `04-contract.md` §4.2 执行（仅自身锚点内实际新增/修改/删除生产模块的精确行；合同所需变化按实测值记录依据、不设余量；禁止改他片行或无依据抬高无关阈值），不视为弱化棘轮；Issue 修复管线无 Feature 胶囊时同样只允许对本 PR 实际新增/修改的模块按实测值精确登记/调整（无余量，PR 正文记录模块前后值与依据），禁止改写本 PR 未改动模块，并以 `origin/main` 为参比校验增量范围；基线上调范围守卫以 `git merge-base origin/main HEAD` 同一提交读取旧基线并计算本分支改动文件，避免主线后续独立精简造成误报。
- **硬目标**：最终 ≤16,330 行（约 -50%）；Wave 0–3 结束 ≤23,000 行（约 -30%）为中期 Gate 复核点。中期 Gate 只在四门禁、Real-CLI Canary、墙钟基准与安全断言均零退化时放行。
- **拆分规则**：行数只是预算，**严禁按行数硬切文件**；拆分必须按职责与调用边界，并用差分测试证明行为不变。

### 13.2 `// shortcut:` 与 worktree/分支守卫（REQ-SHORTCUT-1）

- **shortcut 格式**：`// shortcut: <reason>; target=ADR-NNNN; remove-by=Wave-N`。L0 要求 `target` 与 `remove-by` 同时存在；到期波次后仍存在即失败。禁止用无到期日的 TODO 保留新旧双轨。
- **worktree/分支泄漏守卫**：L0 只用本地 Git 事实——已合入 base 的本地分支、指向已删除分支或未注册的 worktree、超过保留期的 `loopx-workbench/*`。命中在 `verify` 严格模式阻断；远端 squash-merged 判定由 `doctor` 做非阻断告警，避免把 GitHub API 引入 L0。
- **回流阻断**：已退役脚本（如 `scripts/fast-fix-push.sh`）与已退役异步审查作业模块不得以同名或等价参数组装重新出现；由 L0 精简棘轮（`scripts/l0-ratchet.js`）的退役路径守卫 fail-closed 阻断。

### 13.3 harness 并发抖动根治

`tests/unit/helpers/verification-harness-helper.js` 的 `buildSourceTemplate()` 改为从 `git archive HEAD` 解包到独立临时目录，不再从活动工作树 `fastCopyDir` 后提交可变快照。shell 计时/门禁脚本统一 `set -euo pipefail`；Node 计时脚本显式传播子进程退出码，禁止管道吞错。

### 13.4 ADR 生命周期与归档（REQ-ADR-LIFECYCLE-1）

- **终态**：`Absorbed` 与 `Superseded` 并列。归档文件状态行写 `Absorbed by ADR-NNNN` 或 `Superseded by ADR-NNNN`。
- **目录与索引**：归档固定 `docs/adr/archive/`；`docs/adr/README.md` 拆为 Active 热读索引（≤12）与 Archive 索引。
- **检查器**：`scripts/docs-static-check.js` 接受 `Absorbed`，归档的 `Absorbed`/`Superseded` 不要求 `adr-accepted` 评论，`ADR-NNNN` 引用完整性同时扫描顶层与 archive；`lib/infra/acceptance-rules.js` 的双向索引覆盖 archive；`lib/workflows/doctor.js` 将 `Absorbed` 视为 settled。
- **名单**：Wave 0.4 现行 Active 10 份为 `0001`、`0008`、`0010`、`0013`、`0020`、`0026`、`0030`、`0034`、`0035`、`0036`（腾出 2 个名额供 `0037`/`0038` 转正）；归档 25 份（含新归档 `0021` `Absorbed by ADR-0020`、`0022` `Absorbed by ADR-0030` 及 `0016`/`0018`/`0028` 三份 `Superseded`）。`0033` 为保留空号。
- **波次**：历史 Wave 0 归档 20 份 `Absorbed` + `0016`/`0018`（Active=12）；Wave 3-C3 归档 `0028`（Active=11）；Wave 0.4 归档 `0021`/`0022` 并把核心判据分别吸收至 `0020`/`0030`（Active=10、Archive=25）。

### 13.5 三条退役边界

| 对象 | 波次 | 删除内容 | 替代路径 | 退役后行为 |
|---|---|---|---|---|
| `scripts/prove-freshness.js` legacy 分支 | Wave 2 | 读取入库 Proof 的无 `--verify-live` 入口 | `--verify-live [--output-dir <dir>]`（`npm run prove:freshness` 等价） | 退出 2 并打印 `npm run prove:freshness` / `--verify-live` 修复指令 |
| `scripts/fast-fix-push.sh` | Wave 1 | 建分支 + `git add -A` + push + `gh pr create` | `loopx-flow issue <id> --execute` + `loopx-flow pr create --issue <id>` | 脚本不存在；同名回流由守卫阻断 |
| `review --async/--status/--resume` | Wave 3-C3 | 后台句柄、worker 与轮询轨（已删除） | `review --prepare`/`--submit` 与同步 `review` | 旧参数退出 2 并引导到宿主委派；旧作业模块回流被 L0 守卫阻断 |

### 13.6 切片与验收铁律

Wave 3 的 C1/C2/C3 拆为 3 个独立 Slice PR，各自绑定同一 Feature/Goal/Contract 并独立 Gate 2。每个 Slice PR 必须同时满足：`deletions > insertions`、四门禁全绿、Real-CLI Canary、墙钟基准不退化、原生 `loopx pr-review` 契约黄金测试与差分测试通过、安全断言无删除。四门禁与 Real-CLI Canary 的命令面写入 `04-contract.md` 的 Verification Plan。

## 14. 薄接入壳与能力自适应架构契约（ADR 0038，Proposed；Phase 0 仅规格，未实现）

> 本节是 Phase 0 规格锚点，描述目标架构契约；当前实现仍是第 2、3、8 节所述的现有结构。ADR 0038 被授权接受且对应实现切片合入前，不得把本节当作已实现行为，也不得据此删除或改写现有命令语义。目标需求见 PRD 的 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`；完整切片、AC 与机器契约见 [契约胶囊](../../specs/features/thin-shell-capability-adapter/04-contract.md)。

### 14.1 目标分层与不变量

建议在现有代码上重组边界，目录名为目标形态，不表示当前已存在：

```text
bin/loopx-flow                         # 薄入口（保留）
lib/shell/                             # 永久薄壳：命令路由、策略、投影、呈现、错误/退出码
lib/adapters/{loopx,gh}.js             # 唯一外部执行边界（保留/增强）
lib/negotiation/                       # 能力协商：原生目录读取 + 三层探针确认 + resolver + cache
lib/polyfills/<capability-id>/         # 每个 polyfill：manifest + impl + parity tests
lib/packs/<repo-or-project-pack>/      # 仓库/项目治理 pack（如 loopx-workflow 自身）
  ├─ manifest / rules / nodes / checks
  └─ tools/                            # 仅源码仓 CLI 工具（源码检出安装态可解析）
```

六条不变量必须在每个切片保持：① 单一原生执行边界（只有 `lib/adapters/loopx.js` 执行 `loopx`、只有 `gh.js` 执行 `gh`，由 `scripts/arch-guard.js` 守护）；② 不建第二状态权威（权威仍在 LoopX/Git/GitHub，本地仅可丢弃运行态）；③ fail-closed、绝不静默降级（无原生且无启用 polyfill 阻断并给修复命令；原生存在但不兼容阻断且不允许 polyfill 覆盖；可选能力缺失才 WARN）；④ Polyfill 先声明、后可退役（同一能力同一时刻只允许一个生效实现，退役 delete-first）；⑤ 保留离线价值面（无 LoopX/无 gh 时 `init`、`doctor`、`pre-review --l0-only`、只读 `status` 与本地 todo 投影仍可用）；⑥ 不新增第二套能力注册表（能力 ID 以原生目录为准，manifest 只做目标原生 capability/protocol 外键映射）。

### 14.2 能力协商决策规程（A1）

1. **发现层**：LoopX 可用且支持 `capability list/show --format json` 时，经 `lib/adapters/loopx.js` 读取并校验 `loopx_capability_catalog_v0` / `loopx_capability_detail_v0`，获取能力存在性、status、provider readiness 与 `implemented_protocols`。目录仅用于发现；读取失败或旧版无命令不得误判为“无能力”。目录不提供 flag/字段级契约，不能替代执行契约层。
2. **执行契约层**：保留现有三层探针（`--help` 签名 → JSON `schema_version` 白名单/payload 契约 → `--version` 软提示）作为权威。缓存键包含 `loopx` 真实二进制路径/版本、目录摘要、协议 schema 集合与探针实现版本；任一项变化即失效。
3. **裁决表**：

| 场景 | 原生目录/探针事实 | 裁决 | 开关与修复 |
|---|---|---|---|
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true`，或 `default_enabled: false/未知` 且有显式启用证据），`provider_state.ready: true`，协议探针通过 | 兼容 | `native`（永远优先；含 `status_floor: experimental` + 能力 status `experimental` + 显式启用 + ready + 探针通过；即使 polyfill 开关开启） | 不启用 polyfill；任何 polyfill 不得接管 |
| 目录可用，能力已声明，已启用，`provider_state.ready: true`，status 有效且 rank ≥ `status_floor`，但协议/签名/payload 不兼容、失败或未知 | 不兼容/未知 | `blocked`（fail-closed） | 禁止 polyfill 接管；不自动重试 polyfill；输出缺失协议与升级/修复命令 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，`provider_state.ready: true`，但 `default_enabled: false/未知` 且无显式启用证据 | 未启用/无显式启用证据 | `blocked`（fail-closed；不得判 `native`，也不得当作能力缺失走 polyfill） | 提示显式启用或配置修复；polyfill 开关不得接管 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true` 或显式启用证据），但 `provider_state.ready: false/缺失/未知` | provider 未就绪 | `blocked`（fail-closed；不得判定为能力缺失、不得走 polyfill、不自动重试） | 输出 provider 就绪修复/等待诊断；polyfill 开关不得接管 |
| 目录可用，能力已声明，已启用且 `provider_state.ready: true`，但 status 有效且 rank < `status_floor` | 低于显式 floor | `blocked`（不得判 `native`；不得被 polyfill 覆盖） | 提示升级原生或合规调整显式 floor；不得当缺失 |
| 目录可用，能力已声明，但 status 缺失/未知/枚举外，无法确认 rank | 状态未知/枚举外 | `blocked`（fail-closed） | 不得推断为缺失或低于门槛；输出未知状态诊断 |
| manifest 的 `status_floor` 缺失或不在枚举内 | 不适用 | manifest 校验失败并 fail-closed，不进入 native/polyfill 裁决 | 拒绝加载；不得默认 ready |
| 目标能力未确认：manifest 使用 `04-contract.md` §7.2 唯一未确认形态（`target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`；非目录明确缺失/未声明，也不是已声明原生能力或探针事实） | 未确认目标 | polyfill 的有效开关为开启（§7.2 统一规则：显式 `true`/`enabled` 或 `false`/`disabled` 覆盖始终优先于默认值；无显式覆盖时 `switch.default: enabled` 且 `enabled_by_default: true`）且本地自检通过 → `polyfill`，`resolution` 必须披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、本地自检失败或未知）必需能力 `blocked`、可选能力 `WARN` | 永不判 `native`，不得复用“目录明确缺失/未声明”行或猜测/查询目录；披露目标未确认与不退役修复说明；开关开启仅影响本行是否允许本包 polyfill，不改变原生优先 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用，`provider_state.ready: true`，目录/探针明确目标协议 `not_declared`（非执行错误/未知） | 目标协议未声明 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅明确未声明才按 `switch` 裁决；必需能力关闭开关不得静默降级 |
| 目录可用，能力明确不存在/未声明 | 缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅在明确缺失时按 `switch` 裁决 |
| 目录不可用（旧版 2.3.0 无目录、读取失败、未知目录 schema）且旧三层探针确认原生存在且兼容 | 探针兼容 | `native`（即使 polyfill 开关开启；不得因缺目录判缺失） | 不启用 polyfill；不因目录缺失新增阻断 |
| 目录不可用且旧三层探针确认原生存在但不兼容 | 探针不兼容 | `blocked`（fail-closed） | 禁止 polyfill 接管覆盖 |
| 目录不可用且旧三层探针明确报告目标能力/协议缺失（未声明/`not_declared`，非错误/未知） | 仅明确缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 按开关裁决；必需能力关闭开关阻断 |
| 目录不可用且旧三层探针执行失败、结果未知或无法判定 | 未知 | `blocked`（fail-closed） | 禁止推断为缺失，禁止 polyfill 接管 |

本表 14 行与 `04-contract.md` §7.0 权威 A1 裁决表、`01-decisions.md` D1 逐行等价；`status_floor` 唯一枚举与门槛顺序见 `04-contract.md` §7.2：`experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，manifest 缺失/枚举外 fail-closed。`status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性是独立维度：`status_floor: experimental` + 显式启用 + `provider_state.ready: true` + 探针通过必须判 `native`；能力已声明 + `provider_state.ready: false/未知` 必须判 `blocked`（不得当缺失/polyfill）；`default_enabled: false/未知` 且无显式启用证据必须判 `blocked`（不得判 native/缺失）；只有“明确缺失/目标协议 `not_declared`”，或“目标能力未确认”行且 有效开关开启（显式覆盖始终优先于默认值）并通过本地自检时才按开关进入 polyfill；`capability_id: null` 的未确认目标必须独立走该行（有效开关开启（显式覆盖始终优先于默认值）且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需能力 `blocked`、可选能力 `WARN`；永不判 `native`、不得当作目录明确缺失或已声明原生能力，禁止原生委派且 `retire_when` 恒 false）。

4. **旧版兼容与无拆分权威**：LoopX `2.3.0` 等无目录命令的版本必须**先运行现有三层探针**：探针确认原生存在且兼容 → `native`（即使 polyfill 开启）；原生存在但不兼容 → `blocked`（禁止 polyfill 静默覆盖）；只有探针明确确认能力/协议缺失（`absent`/`not_declared`，非执行错误或未知）才按开关裁决为 `polyfill` 或必需 `blocked`/可选 WARN；探针失败/未知一律 `blocked` fail-closed。不得因目录缺失新增阻断；绝不在原生执行失败后自动改用 polyfill 重试。原生负责的写入、Gate、change-quality 严格收据与 Goal 验收永远只由原生写。
5. **可观测性与版本**：`doctor`、`status --next --format json`、`pre-review --json` 输出机器可读解析清单（实现、原因、目标原生契约、`retire_when` 求值状态）；不另造版本体系，只消费原生 `requires_loopx_api`、协议 `schema_version` 与目录 schema。

### 14.3 Polyfill 载体、清单与无损退役（B1）

1. **单元形态与唯一 schema**：`lib/polyfills/<id>/` 含 `manifest.js`、实现入口（`impl.entry`）与可求值 `retire_when`；对等测试位于 `tests/unit/polyfills/<id>-*.test.js`。`04-contract.md` §7.2 是 `wf_polyfill_manifest_v0` 的唯一机器规范，字段与示例必须同形：`schema_version`、`id`、`target_native`（`capability_id`、`protocols[{id,schema_version}]`、`status_floor`、`must_be_declared`）、`enabled_by_default`、`switch{kind,name,default}`、`impl{entry,owned_paths}`、`parity_suite`、`replay_fixtures[]`、`retire_when`。`target_native.capability_id` 在能力已确认时必须为目录/探针可验证的非空字符串（禁止空串/占位/猜测/伪造）；能力整体未确认时唯一合法形态为 JSON `null` + `protocols: []` + `must_be_declared: true`，裁决严格走 §14.2“目标能力未确认”行（有效开关开启（显式覆盖始终优先于默认值）且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false），validator 与 fixture 必须接受该唯一 null 形态并拒绝伪造 ID/空串/null 配非空协议/缺 flag。`status_floor` 枚举与顺序固定 `experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，缺失/枚举外 fail-closed。`enabled_by_default` 必须为布尔值并严格等于 `(switch.default === "enabled")`，缺字段/类型错误/枚举外/不一致时 validator fail-closed 拒绝加载、绝不默认开启；**唯一有效开关状态**按 `04-contract.md` §7.2：声明通道针对 `switch.name` 的显式 operator override `true`/`enabled`→开启、`false`/`disabled`→关闭，显式 override 始终优先于 `enabled_by_default` 与 `switch.default`（default enabled + 显式禁用必关、default disabled + 显式启用必开），无显式 override 才严格取 `switch.default`（不得仅凭 `enabled_by_default: true` 推断开启），显式值非法/不可解析 fail-closed；该有效开关统一适用于明确缺失/未声明、协议 `not_declared` 与未确认目标（`capability_id: null`）三类 absence 行。
2. **不新增第二能力注册表**：manifest 仅做目标原生 capability/protocol 外键映射与本包实现声明；目标协议当前不存在时必须标 `must_be_declared: true`，能力已确认时 `protocols` 非空对象数组且协议对象仅允许在 `must_be_declared: true` 下对 `schema_version` 空字符串占位，不得伪造已存在协议或 schema；能力未确认时只允许 §7.2 唯一 `capability_id: null` + `protocols: []` + `must_be_declared: true` 形态且不得原生委派。`// shortcut:` 继续管理内部行内临时分支（`REQ-SHORTCUT-1`），不替代 manifest。
3. **`retire_when` 机器可判与退役前回执**：`schema_version: wf_polyfill_retire_when_v0`，由 `all` 条件数组组成，支持：`native_capability`（按 §7.0/§7.2 枚举达到 `status_floor`、provider ready、已启用/显式启用证据成立且 capability 已确认；`capability_id: null`/未确认恒 false）、`native_protocol`（协议/命令已声明且签名+payload 探针通过；未声明/能力未确认恒 false）、`parity_suite`（全绿）、`replay_fixtures`（无回归）、`resolver_ci`（非循环求值 `retire_ready === true`）；`all` 为空为 false。`parity_suite`/`replay_fixtures` 必须由既有不可变测试基线提交 **B**（R 的严格祖先，含 polyfill 实现/manifest/fixtures/对等套件）对应的 `wf_polyfill_retirement_receipt_v0`（提交于 R，`baseline_revision` = B、不含 R/D/E 自身哈希、不预填 D 结果）证明，并以 B 树重算 manifest/fixtures/protocol 指纹一致；R 自身提交身份由 E 验证回执 `receipt_commit`/`receipt_digest` 外部绑定。回执缺失/过期/摘要不符/指纹漂移/自哈希占位/无法由 B 重算均为 false；`must_be_declared: true` 未声明协议条件恒 false。
4. **无损退役协议（先对等、后删除、再无 LoopX 验证；B→R→D→E 回执链）**：对等基准是原生协议 schema 与归一化 verdict/receipt/错误码/退出码/只读或显式写入副作用，差异必须为零或有书面豁免；影子比对不双写，权威执行只选一路。测试基线 **B** 是已存在且不可变的祖先提交（含实现/manifest/fixtures）；回执提交 **R** 只新增 `specs/features/<feature>/retirement-receipts/<polyfill-id>.json`（`wf_polyfill_retirement_receipt_v0`，引用 B、不含自身哈希、不预填 D 结果）；删除提交 **D** 是 R 严格后代：`git diff R..D --name-status` 只允许 `D`/`M`；`D` 必须精确覆盖期望删除集合（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js`），不得出现 `A`/`C`/`R`/`T` 或范围外 `D`；`M` 只允许 R 树已存在且同时属于执行该退役的所属切片（S3/S4/S5）锚点 `Allowed Write Scope` 的白名单伴随清理：`slimming-baseline.json`（D 提交仅删除自有已删除/修改模块的过期行或下调对应缩小行，不新增/不上调；不得修改其它切片行，R 基线引用被删路径时必需），以及该锚点内、R blob 直接字面引用 `lib/polyfills/<id>/`/manifest/`LOOPX_DISABLE_POLYFILL_<ID>` 或静态 `import/export from`/字面动态 `import()`/`require()`/`require.resolve()` 模块说明符（相对说明符按 caller 目录 POSIX 规范化且不逃出 repo root，按 R 树 exact/扩展名/目录 `index.js` 解析命中该 polyfill 预期删除集/manifest/polyfill 目录；非字面或解析到删除集外不算）的既有共享 dispatcher/调用方/import-export/测试文件（只移除或重定向开关分支、导入导出、注册或测试引用，可重定向到既有原生/共享模块；不得新增实现、新文件、兼容 shim、第二实现或新 polyfill 引用；不得修改 `05-evidence.md`、`docs/adr/*.md`、本节设计文档或任何锚点外路径；未知/锚点外/白名单外 `M` 拒绝；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`，若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1）。删除不得保留兼容 shim 或第二实现；P1/P2 仅删除重复 adapter/节点。验证提交 **E** 是 D 严格后代，只新增 `retirement-receipts/<polyfill-id>.verification.json`（`wf_polyfill_deletion_verification_v0`，绑定实际 B/R/D 提交、R 回执摘要、D tree/diff 摘要、`delete_first_verified`、D 零引用与 P1/P2 D 上无 LoopX 旅程结果）。退役 PR **合入前**以 PR 分支对象为权威机械校验 B→R→D→E 严格祖先链、R/D 回执字节与摘要、B 重算指纹、`R..D` name-status 白名单与 D 零引用，并由所属 S3/S4/S5 切片更新自身锚点内 `slimming-baseline.json` 行（S6 做最终基线审计与自身模块行写回，不执行 D 删除）；合入前把每个 attempt 的 B/R/D/E 推至持久不可变 attempt-scoped refs `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>` 固定为该 attempt 的 E 全 40-hex OID；命名空间不允许时回退附注 tags `refs/tags/loopx-retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 并在 PR/audit 记录实际 ref 名，每个 attempt refs 只增不移动/删除/复用；修订 retirement PR 的新 E OID 使用新 namespace，旧 attempt refs 保持原 OID 可恢复；E 回执不自写 E hash/attempt-id，selected attempt 仅记外部 PR/audit）。因 `loopx-flow merge` 是 `gh pr merge --squash --delete-branch`，合入后**不得**要求在 squash 后的 `origin/main` 上用 `git log`/`merge-base` 重放 R/D/E 祖先或查找原始 R/D 提交；改为验证可达 squash commit `S` 在 `origin/main` 上、`S^{tree} == E^{tree}`、S 树内 R 回执/verification 字节与摘要同 E、且 S 唯一引入 verification 路径，产出机器可读 `wf_polyfill_post_merge_audit_v0`（`squash_commit`、`pr_head_commit`=E、`attempt_id` selected 且必等于 `pr_head_commit`/E OID、`original_refs` selected attempt refs 映射、可选只读 `prior_attempt_refs`、`squash_tree_digest`、`receipt_digest`、`deletion_tree_digest`、`deletion_diff_digest`、`post_merge_reproducible`、`audit_scope`、`command`、`exit_code`）。新 clone 按 selected `<attempt-id>` 执行 `git fetch origin 'refs/loopx/retirements/<polyfill-id>/<attempt-id>/*:refs/loopx/retirements/<polyfill-id>/<attempt-id>/*'`（或回退 `git fetch --tags origin`）恢复 selected B/R/D/E 并核对 audit `attempt_id`/`original_refs` 后重跑树/字节绑定校验（旧 attempt 可独立恢复取证但不得替代 selected）；refs 不可恢复/不可重算时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露，不得声称合入后可复现。合入前验证是权威审计边界；不在 D HEAD 重算已删套件，拒绝自哈希/回执缺失/摘要不符/指纹漂移/陈旧/E 缺失。P1/P2 永久保留通用引擎/仓库 pack 的离线 L0/L1 与 fail-closed 写范围守卫；其 R 回执 `offline_value_check.required: true`，D 上真实执行安装态无 LoopX 外部仓旅程并在 E 验证回执记录 `no_loopx_installed_package_journey: "pass"`（附真实 command/exit_code/observed 与离线 L0/L1/守卫观察），否则禁止退役，不得删给原生、弱化为 WARN 或仅在线。
5. **Delete-first 初始清理**：遗留同步评审回退双轨（`authentic-review` 同步模型审查路径及 `pipeline-steps`/`state-kernel`/`model-runner`/`bundled-runner`/`prompt-builder` 等专属模块；PR 正文生成迁至既有 body generator 路径）；空 re-export 壳 `lib/domain/acceptance-tree.js`/`lib/domain/acceptable-tree.js` 及引用；重复 LoopX/registry 解析默认；与原生重叠且原生已可承担的检查（delete-first 校验优先委托 `anti-entropy` 等满足消费门槛的原生能力，未就绪时不伪造结论）。`lint-runner`/`docs-static-check`/`l0-ratchet` 由 S3、其余源码工具由 S6 迁入 pack `tools/`，旧路径由所属切片保留无逻辑薄委托入口并删除重复实现，调用方/CI/测试/旧路径 owner 以 `04-contract.md` §6.3 为准。

### 14.4 Polyfill 映射（P1–P10）

| ID | Polyfill | 目标原生边界/缺口 | 归属切片 | 退役触发要点 |
|---|---|---|---|---|
| P1 | 仓库本地三层 VerifyTree 引擎 + 通用 L0/L1 节点 | 原生 VerifyTree 挂载 pack 为 L2/L3、Goal AcceptanceTree 在 Goal 级，不含外部普通仓本地离线 L0/L1 | S3 | 能力未确认时唯一 manifest 形态 `capability_id: null` + `protocols: []` + `must_be_declared: true`（走 §14.2 未确认目标行：按 §7.2 唯一有效开关（显式 override 始终优先于默认值；有效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，显式禁用覆盖 default enabled 或 default disabled 无显式启用/自检失败/未知→必需 `blocked`/可选 `WARN`）；禁止原生委派、`retire_when` false）；原生声明并探针通过“仓库本地离线 L0/L1 节点/收据”协议 + 对等测试 + 回放 + B→R→D→E 回执链 + E 验证回执记录 D tree 无 LoopX 安装态旅程 `pass` 证明通用引擎/pack 仍提供离线 L0/L1（否则禁止退役；仅删 polyfill 重复适配/节点副本） |
| P2 | Write-scope 切片子集守卫 | change-quality 校验 exact diff 质量，不校验“PR declared slice scope ⊆ 合约 Allowed Write Scope” | S3 | 能力未确认时唯一 manifest 形态 `capability_id: null` + `protocols: []` + `must_be_declared: true`（走 §14.2 未确认目标行：按 §7.2 唯一有效开关（显式 override 始终优先于默认值；有效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，显式禁用覆盖 default enabled 或 default disabled 无显式启用/自检失败/未知→必需 `blocked`/可选 `WARN`）；禁止原生委派、`retire_when` false）；原生声明一致 scope 关系校验协议或胶囊模型被原生日志契约取代；退役前 B→R→D→E 回执链与 E 验证回执记录 D tree 无 LoopX 安装态旅程 `pass` 证明通用引擎/pack 仍 fail-closed 执行本地写范围守卫（否则禁止退役；不得弱化为 WARN 或仅在线） |
| P3 | PR 主题冲突/重复主题检测（`loopx_topic_v2`） | pr-review 提供评审包/合并就绪，不含跨 PR topic 冲突比较 | S4 | 原生 pr-review/控制面声明跨 PR 主题冲突协议并覆盖相同输入；退役遵循 §7.5 B→R→D→E 回执链 |
| P4 | 启动前语义查重只读建议（非阻断） | 无通用 Goal/Todo 启动前语义查重（仅 issue-fix 证据、同文本 Todo 去重、operation_id 幂等） | S4 | 原生提供只读既有 goal/issue/PR 意图候选查询协议；未提供时仅提示不阻断；退役遵循 §7.5 B→R→D→E 回执链 |
| P5 | 工作流文档规范检查（归仓库 pack） | 原生不检查项目自定义 docs 结构 | S3 | 仅当原生声明通用文档引用检查协议并探针通过；退役遵循 §7.5 B→R→D→E 回执链 |
| P6 | 仓库级架构/棘轮/shortcut/包元数据/单批准权威守卫 | 原生 anti-entropy 为任务级 delete-first 校验，不含架构/棘轮/元数据等守卫 | S3 | 通用引擎 + 仓库 pack；逐项在原生等价协议按 §7.0 满足声明门槛（含显式 floor、已启用、provider ready、探针通过）且对等后退役，delete-first 子集优先委托 anti-entropy；其余显式 polyfill 或阻断 |
| P7 | 薄宿主评审委托包装（`--prepare`/`--submit`、归一化、verify-fixes） | 原生提供 packet/结果检查/执行契约，宿主草稿/提交/carryover/复核封装仍在 workflow | S4 | 原生提供等价宿主提交/复核协议 + 对等测试通过；退役遵循 §7.5 B→R→D→E 回执链 |
| P8 | 本地四门禁收据桥接与 gate-cache | change-quality 负责质量资格，不替宿主跑本地四门禁；gate-cache 为可丢弃优化 | S5 | 本地门禁执行属宿主适配；仅当原生声明等价本地门禁/收据协议后退役对应桥接，缓存键含协商指纹与原生版本/协议版本；退役遵循 §7.5 B→R→D→E 回执链 |
| P9 | 证据组装器（六问、验证矩阵、sources、05-evidence） | 原生不定义胶囊 05-evidence 的六问/文档级证据图 | S5 | 原生 acceptance/evidence 协议覆盖相同字段 + 对等测试通过；退役遵循 §7.5 B→R→D→E 回执链 |
| P10 | Feature 多 PR 生命周期/归档/closeout 判定 | 原生提供 Goal 生命周期，多 PR 快照/基线对账/归档快照为 workflow 产品语义 | S5 | 委托原生 Goal 生命周期事件；原生覆盖 Feature 聚合层且对等通过后删除纯状态副本；退役遵循 §7.5 B→R→D→E 回执链 |

> 所有 P1–P10 的无损退役统一遵循 `04-contract.md` §7.5 B→R→D→E 回执链（既有不可变测试基线 B → 回执提交 R 引用 B 且不含自身哈希 → 白名单 delete-first 删除提交 D → D-bound 验证回执提交 E）与合入前校验 + 持久 attempt-scoped `refs/loopx/retirements/<id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>`=selected E 全 40-hex OID，旧 attempt refs 保留可恢复；audit evidence 记 selected `attempt_id`/`original_refs`；或回退 tags）+ `S^{tree} == E^{tree}` squash 后审计，禁止自哈希、自写 E hash、R 预填 D 结果、移动/删除/复用旧 attempt refs，也不得在 squash 后的 main 上要求 R/D/E 为祖先；能力未确认时唯一 manifest 形态为 `capability_id: null` + `protocols: []` + `must_be_declared: true`，全部按 §14.2“目标能力未确认”行裁决（有效开关开启（显式覆盖始终优先于默认值）且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false）。P1/P2 永久保留通用引擎/仓库 pack 离线 L0/L1 与 fail-closed 写范围守卫，E 验证回执必须记录 D tree 实际无 LoopX 安装态旅程 `no_loopx_installed_package_journey: "pass"`，否则禁止退役。

### 14.5 仓库级治理归属、pack 与统一解析（C1）

1. **引擎与 pack**：通用治理引擎负责树执行、节点/扫描器接口、摘要、收据、呈现与规则加载；`lib/packs/loopx-workflow/` 与外部仓默认通用 pack 声明节点、扫描器、文档契约、仓库写范围白名单、核心技能清单与工具入口。`isLoopxWorkflowSourceTree` 只作默认 pack 选择器，不决定整块规则是否跳过。
2. **外部仓与源码仓**：外部仓零配置使用通用 pack 执行有意义的通用 applicable 本地 L0/L1，不适用节点显式披露原因且不伪造 PASS；`loopx-workflow` 源码 checkout（含已安装全局 `loopx-flow`）执行完整严格治理，保留 v1.2.4 D6 承诺。源码仓专属工具迁入 pack `tools/`，不在外部仓默认路径执行且源码检出仍可解析：`lint-runner`、`docs-static-check`、`l0-ratchet` 由 S3 迁移；`prove-surface`、`blind-review`、`branch-protection`、`setup-branch-protection.sh`、`prove-freshness` 由 S6 迁移；旧路径保留为所属切片的无逻辑薄委托入口并删除重复实现，全部调用方/CI/测试/旧路径 owner 见 `04-contract.md` §6.3。 S3 迁 `lint-runner` 时同步更新 `tests/unit/baseline-hygiene-guards.test.js` 的 `makeSandbox` 复制规范 `lib/packs/loopx-workflow/tools/lint-runner.js` 实现及必要依赖（或受控链接真实 pack 实现，禁止复制第二实现），保留全部负向 mutation 断言。
3. **通用路径不硬编码源码仓规则**：`write-scope-guard.js` 移除 workflow PRD/Design 白名单；`docs-static-check.js` 移除 workflow PRD/ADR 固定路径；`verify-tree.js` 节点目录迁入 pack；`preflight-check.sh` 核心技能清单由 pack 声明。
4. **Pack 信任边界**：加载 fail-closed；只允许显式启用/已提交且解析在仓内的受控声明与脚本，不静默执行目标仓任意未声明代码，不成为绕过 Gate/审批/安全断言的通路。
5. **统一 registry/路径解析**：Node 单一入口（`lib/paths.js`/`runtime.js`）遵循 `LOOPX_REGISTRY` 显式优先及现有 LoopX 运行时/全局默认解析，外部仓不再默认 `<root>/.loopx/registry.json`；显式路径无效或无法解析 fail-closed；linked worktree 绑定主 checkout canonical registry 的既有行为不变，本地残留由诊断显式报告，不创建第二份 registry。`lib/paths.sh` 收缩为最小薄包装，`scripts/preflight-check.sh` 删除第三份 `resolve_loopx_bin` 并复用同一 Node 解析器。

### 14.6 外部仓接入、离线面与失败语义

- **外部仓通用离线面**：`init`、`doctor`（无 LoopX 时降级诊断）、`pre-review --l0-only --json`、只读 `status` 与本地 todo 投影不依赖 LoopX/gh；通用 pack 提供适用的本地语法/卫生、结构化/写范围/文档引用等 L0/L1；缺失能力按必需阻断/可选 WARN 披露，不伪造成功。
- **原生优先与显式降级**：原生已声明且 status 达 floor、已启用（`default_enabled: true` 或显式启用证据）、`provider_state.ready: true` 且探针通过时永远 `native`（含 `status_floor: experimental` + `status: experimental` + 显式启用 + ready + 探针通过）；provider 未就绪、默认关闭无显式启用证据、不兼容、低于 floor 或状态枚举外/未知均 `blocked`（不得当缺失/polyfill/不重试）；只有原生明确缺失目标能力、目标协议 `not_declared`，或目标能力未确认（`capability_id: null` + `protocols: []` + `must_be_declared: true`）行且按 §7.2 唯一有效开关为开启（显式 `true`/`enabled` 或 `false`/`disabled` 覆盖始终优先于 `enabled_by_default`/`switch.default`；无覆盖按 `switch.default`；`enabled_by_default` 与 `switch.default` 不一致/非法 fail-closed；显式禁用覆盖 default enabled 时不接管）并通过本地自检时才由已启用且校验通过的 polyfill 接管，并在 JSON 中带 `resolution`（目标未确认时含 `target_native_unconfirmed: true`）与 `retire_when`。
- **版本与协议**：不新增 workflow 版本体系；只消费/校验原生 `requires_loopx_api`、协议 `schema_version` 与目录 schema；指纹/缓存/输出变更不得改变裁决语义。
- **安全语义不变**：Gate1/Gate2 授权主体、评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据与 `loopx-flow merge` 语义保持原样；不提供绕过 Gate 或自我批准的路径。

### 14.7 切片依赖与文档同步

实现按 Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6 依赖推进（写范围按单契约文件逐片绑定，显式共享 token 与有序写权见 `04-contract.md` §6.2）：S0 是强制前置、非 Story 的 Pre-S1 Contract-Binding Integration 预置，独立分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`，在 S1 前落地 `lib/contract-binding.js` 选择器（仅主 `04-contract.md` 顶部逐字节精确声明 `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->` 的显式 opt-in Feature 启用严格锚点模式，从可信 Gate1 `approved_base_revision` 不可变 tree 读取并校验 `frozenAnchorDigests`（该 40-hex 提交在 Gate1 冻结时由授权人/CI 发布至持久不可变 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>` 或等价 annotated tag fallback；fresh clone 按确定 ref 从 `origin` 自动 fetch 并核验 OID，`loopx-flow merge` squash+`--delete-branch` 后仍可解析且不要求其为 `main` 祖先，冻结记录合并后不改写）；未声明 marker 的 legacy Feature 含 ADR 0030 `billing` 的 `slice-a`/`slice-b` 保留主契约行为、不限制切片 ID 为 `S0`–`S6` 且不要求独立锚点；实现 PR 按受保护路径内容/摘要（非 ancestry/merge-base）修改冻结主契约/任意锚点/自定义 `00`–`04` 即使 `contract_sha` 未变均 `SLICE_ANCHOR_MODIFIED` 非零）、`lib/write-scope-guard.js` 严格模式（禁用 `buildCheckVerdict` 全部隐式 allowlist：不自动加入 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、ADR auto-allow、PRD/Design 自动放行）并把 `pr.js`/`pre-review-check.js`/`todo.js`/`check.js`/`review.js` 的实时 scope guard 选择接到对应冻结 `slices/<Sn>-contract.md` 或主 `04-contract.md`（不 union、不回退，主 `04-contract.md` 保持 Phase 0 身份并拒绝所有实现路径，opt-in 切片锚点下仅接受显式 token，跨片与 04/05/PRD/Design/ADR 等锚点外变更仍拒绝；实时选择与严格模式规则见 `04-contract.md` §6.4；S0 验收必须含 Gate1 冻结发布持久不可变 freeze ref/tag（`refs/loopx/contract-freezes/<feature>/<approved-base-revision>` 或等价 annotated tag fallback）→`gh pr merge --squash --delete-branch`→经 upload-pack 远端传输 fresh clone `main` 的正负回归，fresh clone 自动 fetch 并核验批准提交 OID/摘要后 live 守卫通过，未持久化/ref 缺失或指向非该提交/对象不可达/摘要不符 `SLICE_ANCHOR_UNVERIFIED` fail-closed，squash 后自改冻结锚点仍 `SLICE_ANCHOR_MODIFIED`）。每个切片（含 S0）独立 PR、独立 Gate2 并经 `loopx-flow merge` 合入；S0–S5 不修改冻结的 `00`–`04`、任意 `slices/*-contract.md` 锚点与 `05-evidence.md`（`slimming-baseline.json` 由 S0–S6 各按 `04-contract.md` §4.2 有界写权仅处理自身锚点内实际新增/修改/删除生产模块的精确行：新增登记实测指标、合同所需变化按实测调整并记录依据、删除/缩小则删除/下调；禁止越界改他片行或无依据抬高无关既有阈值），S6 除自身模块行写回外负责最终基线审计（异常阻断并要求所属切片修复，不越权代改）并额外允许最终证据汇总更新 `05-evidence.md`，其它 Phase 0 文档不授权；P1–P10 的 D 退役删除与伴随清理仅由所属 S3/S4/S5 锚点内执行，S6 不删除 `lib/polyfills/**`。切片落地时若需修订本设计第 2、3、8、13 节或 PRD/ADR 语义，须另开 Spec 修订 PR 并重过 Gate1（实现切片 PR 不修改 Design/PRD/ADR/冻结 `00`–`04`），不得在未修订语义前改变行为，也不得让文档停留在与代码矛盾的状态。Phase 0 仅新增本节与 PRD 四条 Proposed 需求，不改生产代码/测试。切片机器写范围采用主契约 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；按规范 `ADR-NNNN` 文件名与同后缀只命中本 ADR，不命中 `ADR-003*9-...`，是受限匹配而非任意全路径单文件排他） + 七个独立锚点 `specs/features/thin-shell-capability-adapter/slices/S0-contract.md` 与 `S1-contract.md`…`S6-contract.md`（S0 锚点 9 个精确 token、S1 13、S2 12、S3 52、S4 33、S5 31、S6 27，每锚点只含自身 §6.1 行精确 token；`write-scope-guard check-subset` 按单契约文件校验并拒绝任意有序跨片混合/并集替代；显式共享仅限 §6.2 表列 baseline、S0-S3/S4/S5 接线文件与主契约-S6 `05-evidence.md` 的有序写权；最终门禁仍由 S0 接线的 live `pr create --write-scope`/`pre-review --l0-only`/`todo`/`check` 回归验证）。
