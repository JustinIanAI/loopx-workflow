# ADR-0016：独立 todo sync 与双层写范围边界

- **状态**：Superseded by ADR-0030
- **日期**：2026-12-02
- **审批**：本文件只陈述决策；生效条件是 Owner（`accepted_by=JustinIanAI`）在本 PR 的精确 head 上发布 `adr-accepted: docs/adr/0016-todo-sync-and-write-scope-boundary.md` 与 `head=<40hex>` 授权评论（`merge` 会逐字核验）。在该评论出现之前，`docs-static` 与 Gate2 均 fail-closed，作者自写 `Accepted` 不构成授权。
- **关联**：[ADR-0006](0006-document-code-change-governance.md)（Docs-only 静态路径）、[ADR-0007](0007-environment-governance.md)（Worktree 隔离）、[ADR-0008](../0008-application-orchestration-layer.md)（编排层定位）、[ADR-0010](../0010-command-contracts-and-execution-protocol.md)（L0 命令契约）、[ADR-0012](0012-delivery-authorization-and-recovery.md)（交付授权）、[ADR-0014](0014-temp-artifact-path-remediation-and-history-sanitization.md)（沙箱与路径）、[ADR-0015](0015-todo-managed-execution-and-capability-probe.md)（受管 Todo 执行）、[ADR-0023](0023-issue-impact-levels-and-fix-delivery.md)（影响分级）、[ADR-0026](../0026-review-governance.md)（PR 主题与复审）、[ADR-0027](0027-canonical-project-registry-for-linked-worktrees.md)（canonical registry）
- **需求锚点**：`REQ-FACADE-1`、`REQ-FACADE-2`、`REQ-NATIVE-1`、`REQ-LEASE-1`、`REQ-TRACE-1`、`REQ-L0-PROTOCOL-1`、`REQ-CAPSULE-1`、`REQ-CHECK-IDENTITY-1`、`REQ-FAILCLOSED-1`，本 ADR 新增 `REQ-TODO-SYNC-1`
- **落地排期**：W10（GitHub `#48`，Multica TRE-95）一次性实现命令、`04-contract.md` 模板升级与双层越界核验。本 ADR 合入时 `main` **没有** `todo sync` 子命令，设计正文按目标态标注。
- **演进说明**：决策 1/2/3/5/7/8（Story 执行表机械注入 Todo）按 [ADR-0030](../0030-feature-object-model-and-multi-pr-delivery.md) 计划在 M2 一步 `delete-first` 退役，保留决策 4（隔离三元组）、决策 6（双层写范围原则，重锚至 `Contract Allowed Write Scope`）与决策 9（`todo done` 前置守卫）。

## 背景

[ADR-0015](0015-todo-managed-execution-and-capability-probe.md) 已把 `todo claim` / `todo done` 委托给 LoopX 受管事务（`manage_execution=True`），并把 `required_write_scopes` 冲突检测、Worktree 物理隔离与前置依赖检查交给 LoopX。但「`04-contract.md` 的 Story 如何变成 LoopX Todo」这一段仍无契约：

1. **注入时机与幂等键未定义**。把注入塞进 `approve contract` 会让 Gate1 从只读授权变成写入方，且合同修订后无法幂等重放；直接手敲 `loopx todo add` 则每次重跑都会产生重复 Todo。
2. **`04-contract.md` 没有 Story 执行表 Schema**。Story 的写范围、依赖与验证命令没有固定落点，W10 无法机械抽取 `--required-write-scope`、`--unblocks-todo-id`、`--validation-command`。
3. **写范围越界核验的尺子含糊**。若 `todo done` 与 `check` 复用同一把「全分支 diff」尺子，多 Story 会互相误杀；若 `check` 用单任务增量尺子，则跨 Story 越界不可见，且 `05-evidence.md` 回写会把自己判成越界而死锁。
4. **同仓异 Worktree 隔离的前置三元组未被写死**。LoopX 只有在 `task_domain=code`、`task_repository` 与非空 `required_write_scopes` 同时具备时才启用 `write_workspace` 物理隔离；缺项时会保守退化为全局互斥，静默接受会让并行度与证据失真。

## 决策

### 决策 1：独立命令，不耦合 Gate1

新增 L0 子命令：

```text
loopx-flow todo sync <feature> [--dry-run] [--supersede <tid>] [--goal-id <gid>]
```

**前置**：`04-contract.md` 必须已通过 Gate1 冻结——`Contract-Status: FROZEN & APPROVED`，且文件 SHA256 等于 Goal 锁定的 `contract_revision`（等价于先跑 `gate verify contract <feature>` 通过）。未冻结或未审批时一律非 0，不得从草稿契约注入 Todo。它只做「合同 → Todo」的幂等投影，不改契约、不签授权、不推进阶段；`approve contract` 保持只读授权语义（`REQ-CHECKPOINT-1`、`REQ-CONTRACT-LOCK-1`）。

### 决策 2：`operation_id` 是幂等键

```text
operation_id = wf-sync:<feature>:<sha12>:<story>
```

- `<sha12>` 是当前 `04-contract.md` 的 SHA256 前 12 位小写十六进制；
- `<story>` 是 `03-stories.md` 中的 `Story-*` 标识；
- 同一 `operation_id` 已存在时跳过，不重复 `todo add`、不改写既有 Todo；已 `done` 的 Todo 保留。
- `todo list` 不投影 `operation_id`（LoopX 2.3.0 投影字段已核对），因此判重以 `loopx todo add --operation-id <op>` 的幂等重放为权威：返回 `already_exists=true` 即视为已注入、不再写入（LoopX 由该键确定性派生 `todo_id`，当前实现为 `todo_ + sha256(operation_id)[:24]`）。`--dry-run` 复用 `todo add --dry-run --operation-id <op>`，不自行实现第二套判重。禁止另建 `operation_id` 索引文件。

### 决策 3：`04-contract.md` Story 执行表 Schema

契约内固定四列（列名逐字固定，顺序固定，额外列不参与解析）：

| Story ID | Required Write Scope | Depends On | Validation Command |
|---|---|---|---|
| `Story-1` | `bin/loopx-flow` | — | `npm run lint` |

- `Story ID` 必须在 `03-stories.md` 与 AC 矩阵中存在；
- `Required Write Scope` 支持逗号分隔的多个仓库相对 glob，空值即 fail-closed；
- `Depends On` 为空表示无依赖，否则为逗号分隔的 `Story-*`；
- **归属标识**：注入的 Todo 文本固定前缀 `[wf-sync:<feature>] `，`todo list` 投影的 `text` 即归属凭据；`--supersede` 只接受带该前缀的 Todo。
- **依赖方向**：`Story-1 Depends On Story-2` 表示 Story-2 解锁 Story-1，对应注入 Story-2 时传 `--unblocks-todo-id <Story-1 的 todo_id>`；禁止反向绑定。
- **注入顺序**：按依赖拓扑序注入，被依赖的 Story 必须先注入（否则目标 `todo_id` 不存在，缺依赖 fail-closed）；环依赖直接非 0。
- `Validation Command` 由 LoopX 以 **无 shell** 方式执行：只接受单条 argv 安全的命令（如 `npm run lint`）；含 `&&`、`|`、重定向等 shell 元字符必须改用 `--validation-command-json` 或拆成单条命令，否则 LoopX 拒绝。

### 决策 4：隔离三元组与降级披露

注入时透传 `task_domain=code`、`task_repository=git:github.com/<owner>/<repo>`（取自真实 remote，不手填）与 `required_write_scopes`。三者齐备才启用同仓异 Worktree 物理隔离；缺任一项必须显式披露并保守退化为全局 `write_scope_conflict`，**不得静默按隔离放行**。

### 决策 5：合同漂移必须显式 supersede

合同修订导致 `<sha12>` 变化后：

- 已 `done` 的旧 Todo 保留，不回写、不删除；
- 处于进行中/待办的旧 Todo 一律阻断，列出 `tid` 并要求显式 `--supersede <tid>`；
- `--supersede` 只接受带 `[wf-sync:<feature>] ` 文本前缀且非 `done` 的 Todo，并**委托原生 `loopx todo supersede`** 落审计。LoopX 2.3.0 的约束是：successor 必须已存在，而同文本 `todo add` 会与仍 active 的旧 Todo 冲突（`todo_semantic_duplicate_conflict`），因此只能**先 supersede 旧 Todo（不带 successor）再注入新 Todo**；successor 以 `--reason "wf-sync-drift successor=<新 todo_id>"` 记录在原生 `reason` 字段。旧 Todo 未持租时先经受管 `todo claim` 取得租约栅栏（`--task-lease-idempotency-key` + `--task-lease-expected-version`）。审计始终以 LoopX `reason`/终态为权威，编排层不写第二份账本；未显式 supersede 时严禁静默改写或重新注入。

### 决策 6：双层写范围基准（禁止同一把尺子）

| 核验点 | diff 基准 | 允许范围 | 失败语义 |
|---|---|---|---|
| `todo done` | 本次 `claim` 基线到 `done` 的单任务增量 | 该 Todo 的 `required_write_scopes` | 越界 `FAILED`，Todo 保持未完成 |
| `check` | `merge-base(resolve_change_quality_base_ref, HEAD)` 到**已提交 HEAD**（工作区必须干净，`.loopx/` 运行态除外） | 本 Feature 所有已同步 Story 的 `required_write_scopes` 并集 ∪ `specs/features/<feature>/**` ∪ `specs/archive/**/proofs/**` ∪ 契约引用的 `docs/adr/NNNN-*.md`；当本 PR 变更了 `04-contract.md` 时，另允许 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md` 回写 | 越界 `FAILED`，不写收据 |

并集里显式包含 `specs/features/<feature>/**`，因此 `05-evidence.md` 回写合法；显式包含 `specs/archive/**/proofs/**`（任意 Feature 的 Proof 生成物）与契约引用的 ADR；产品 PRD/Design 只在**本 PR 变更了契约**时放行（契约修订必须回写产品正文），避免普通代码 PR 借此绕过写范围核验。单任务增量尺子保证多 Story 并行时不互相误杀。`check` 与现有「脏树 fail-closed」一致，不存在「未提交改动」的基线。

### 决策 7：`--dry-run` 只读

`--dry-run` 只按决策 2 的确定性 `todo_id` 对 `todo list` 判重，并打印将注入的 `operation_id`、`todo_id`、scope 与依赖映射；零 `todo add`、零 supersede、零 registry 写入。

### 决策 8：失败即停与可重入

无 `loopx`、无胶囊、无 Story 执行表、Story 缺 scope、`Depends On` 无法解析、漂移未显式 supersede、`todo add` 失败，均返回非 0。已注入部分必须靠 `operation_id` 幂等跳过实现可重入，不建第二套操作账本。

### 决策 9：`todo done` 只做前置守卫，不改写 LoopX 结论

单任务增量越界必须在调用 `loopx todo complete` **之前**非 0 中止；租约、完成状态与恢复指引仍以 LoopX 输出为唯一权威（`REQ-NATIVE-1`、`REQ-LEASE-1`）。编排器不得在 `done` 结果上做第二套判定、补偿或改写。

## 否决

- **把注入耦合进 `approve contract`**：Gate1 变成写入方，合同修订后无法幂等重放，且授权失败会留下半注入状态。
- **自造文件锁或 Glob 冲突检测器**：与 LoopX `claim_execution` / `write_workspace` 重复，违反「不建第二控制面」。
- **`todo done` 用全分支 diff 尺子**：多 Story 并行时互相误杀，`05-evidence.md` 回写自我死锁。
- **`check` 用单任务增量尺子**：跨 Story 越界不可见，越界写范围静默通过。
- **自动 supersede 在途 Todo**：静默改写正在执行的租约，破坏证据链。
- **新建 `todo sync` 专属账本文件**：原生 `todo add --operation-id` 的幂等重放 + 确定性 `todo_id` 已是权威判重来源。

## 修订

- **PRD**：`REQ-FACADE-1` 的 L0 命令面标注 `todo` 含 `sync` 子命令（W10 实现）；新增 `REQ-TODO-SYNC-1` 承载命令语义、Story 执行表、幂等/漂移与双层写范围基准。
- **设计**：§3 命令表新增 `todo sync` 行并在 `todo list/claim/done` 行补 `done` 的写范围守卫；§3.1 L0 契约表新增该命令的五维契约；§4 阶段表 Stage 5 前置补 `todo sync`；§9 资产说明 `04-contract.md` 含 Story 执行表；§10 失败矩阵新增 6 行。
- **退役**：不删除既有命令；`cmd_feature` 的 `04-contract.md` 模板由 W10 一次性升级为含 Story 执行表（与旧夹具兼容），此前手工补表的胶囊在 `todo sync` 首次运行时按缺表 fail-closed。

## 不做什么

- 不在本 ADR 实现 `todo sync`、模板升级或越界核验（W10 `#48` 交付）。
- 不改 `todo claim` / `todo done` 的租约语义（沿用 [ADR-0015](0015-todo-managed-execution-and-capability-probe.md)）。
- 不做跨仓库写范围、跨 Feature 并集或第三方任务系统同步。
- 不引入任何外部平台 CLI/API/env。
- 不修改 `AGENTS.md`、`skills/**` 与根 `README.md`：这些是行为指令/模板面，不属于 Docs-only 静态路径。W10 `#48` 合入时同步更新 `AGENTS.md` 阶段 5 与相关 Skill 文本，作为该次交付的显式剩余 gap。
