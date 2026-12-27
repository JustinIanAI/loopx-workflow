# ADR-0030：Feature 对象模型与多 PR 交付生命周期

- **状态**：Accepted（生效以 Owner `accepted_by=JustinIanAI` 在本 PR 精确 head 发布 `adr-accepted: docs/adr/0030-feature-object-model-and-multi-pr-delivery.md` 授权评论为准）
- **日期**：2026-12-04
- **编号说明**：编号 `0029` 已由远端分支 `origin/fix/issue-192`（PR `#150` / `TRE-192`）的 `docs/adr/0029-proof-field-list-additive.md` 占用；参照 [ADR-0028](0028-async-review-execution.md) 避让惯例，本 ADR 使用递增编号 `0030` 避免合入撞号。
- **审批与生效条件**：本文件只陈述目标态决策；生效条件是 Owner（`accepted_by=JustinIanAI`）在本 PR 的精确 head 上发布 `adr-accepted: docs/adr/0030-feature-object-model-and-multi-pr-delivery.md` 与 `head=<40hex>` 授权评论（按 [ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md) 与 [ADR-0026](0026-review-governance.md)，作者自写 `Accepted` 不构成授权）。
- **关联**：
  - [ADR-0001](0001-product-source-of-truth.md)（产品正文唯一）
  - [ADR-0002](./archive/0002-merge-compensation.md)（合入后幂等前向补偿）
  - [ADR-0006](./archive/0006-document-code-change-governance.md)（文档分级与五态生命周期）
  - [ADR-0008](0008-application-orchestration-layer.md)（应用编排层定位与对象模型）
  - [ADR-0009](./archive/0009-specification-authorization.md)（Gate1 规格授权与 Contract Revision）
  - [ADR-0010](0010-command-contracts-and-execution-protocol.md)（L0 命令契约与执行协议）
  - [ADR-0011](./archive/0011-evidence-traceability-and-quality.md)（证据契约、追溯与新鲜度）
  - [ADR-0012](./archive/0012-delivery-authorization-and-recovery.md)（Gate2 交付授权与跨系统恢复）
  - [ADR-0014](./archive/0014-temp-artifact-path-remediation-and-history-sanitization.md)（沙箱与路径锚定）
  - [ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md)（受管 Todo 执行与三层能力探针）
  - [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md)（Todo Sync 与双层写范围边界）
  - [ADR-0019](./archive/0019-gate-signature-via-github.md)（Gate 评论签名面）
  - [ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md)（Issue 影响分级与交付边界）
  - [ADR-0025](./archive/0025-gate1-decisions-checkpoint-not-a-precondition.md)（Gate1 决策核验口径）
  - [ADR-0026](0026-review-governance.md)（审查治理、单在途主题与三轮上限）
  - [ADR-0027](./archive/0027-canonical-project-registry-for-linked-worktrees.md)（linked worktree canonical registry）
- **需求锚点**：`REQ-GOAL-1`、`REQ-CHECKPOINT-1`、`REQ-CHECKPOINT-2`、`REQ-CONTRACT-LOCK-1`、`REQ-TRACE-3`、`REQ-TODO-SYNC-1`、`REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-PR-TOPIC-1`、`REQ-CAPABILITY-1`、`REQ-FACADE-1`、`REQ-FEATURE-GOAL-BINDING-1`、`REQ-FEATURE-REQUIREMENT-1`、`REQ-FEATURE-AC-1`、`REQ-GOAL-PLANNING-1`、`REQ-TODO-TRACE-1`、`REQ-FEATURE-MULTI-PR-1`、`REQ-PR-GATE2-1`、`REQ-FEATURE-FINAL-ACCEPTANCE-1`、`REQ-PR-PROGRAM-1`、`REQ-PR-SLICE-CONFLICT-1`
- **决策目的**：在彻底贯彻 `1 Feature : 1 Goal` 与不引入第二控制面的前提下，统一 Feature、Goal、Requirement、Story、AC、Todo、PR、Evidence 的对象定义、权威边界、并发隔离、追溯关系与生命周期，支持一个 Feature 由多个 PR 完成交付，并完全复用 LoopX 原生 Goal / Todo / Acceptance / Lease / PR Program 能力。

---

## 1. 背景

当前 LoopX-workflow 已经明确三类权威来源（[ADR-0008](0008-application-orchestration-layer.md)）：

| 权威来源 | 权威事实 | 不负责什么 |
|---|---|---|
| Git | PRD、ADR、Feature Contract、规格版本和决策事实 | Agent 执行状态 |
| LoopX | Goal、Todo、Lease、Gate、Receipt、Change Quality、Goal Acceptance 等执行控制事实 | GitHub PR 审批和合入事实 |
| GitHub / CI | PR、Review、Approval、CI、Merge 等交付事实 | LoopX Goal 生命周期 |

Workflow 只负责跨来源绑定、校验和投影，不得创建第二套权威执行状态，也不得假设 LoopX 原生存在 Workflow 自定义字段。

对照 `main`（`ee8fea1`）现码与既有 ADR 体系，当前设计存在三组必须统一收口的结构性问题：

### 1.1 Story 与 Todo 已被耦合为固定生成关系（且已落地实现）

[ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 已于 PR `#164` / `#166` 落地至 `main`：`04-contract.md` 通过四列 Story Execution Table 描述执行任务，`bin/loopx-flow#cmd_todo_sync` 与 `lib/todo-sync.js` 将每个 Story 按 `operation_id = wf-sync:<feature>:<sha12>:<story>` 一一注入为 LoopX Todo，`cmd_check` 也通过 `todo_check_scope_guard` 读取该表计算 Feature 写范围并集。

这把需求建模单元（Story）变成了执行任务模板（Todo）。但 LoopX 的原生执行模型是：

- Goal 是执行控制边界；
- Todo 是 Goal 内可被 Agent 规划、拆分、认领、执行、交接或替代的工作单元；
- LoopX 原生 `todo plan` 是**只读规划检查点**，返回当前 frontier、typed result schema 与 execution handoff，由 Agent 消费后通过原生 Todo CLI 完成实际任务写入；
- `cmd_check` 的双层写范围守卫（[ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 决策 6）需要从「Story 执行表并集」重锚到 Feature 契约自身的边界声明，避免退役 Story 表后写范围守卫出现真空。

### 1.2 一个 Feature 的代码交付被强制绑定为单个 PR

[ADR-0012](./archive/0012-delivery-authorization-and-recovery.md) 与 `bin/loopx-flow#cmd_merge` 当前默认：

`pr create --draft → Gate1 → 同一 PR 内实现与验证 → pr ready → Gate2 → merge → goal-lifecycle stop → retire → sync-global → archive`

这导致单个 PR 的 Squash 合入直接触发整个 Feature Goal 的停机、退役与胶囊归档。同时：

- 单个复杂 Feature 常包含多个独立可审查的交付切片（顺序、堆叠或并行），强制塞进单 PR 会放大审查风险、阻塞并行开发；
- 硬编码 `^feature/(.+)` 分支推导 `goal_id="${feature}-goal"`、单 PR 承载 Gate1 评论、所有 PR 共享同一份 `05-evidence.md` 等现码假设，在多 PR 与多 linked worktree 并行场景下会直接产生写冲突与身份解析失败；
- LoopX 已提供 `loopx-pr-program` Skill（含 `loopx_pr_program_snapshot_v0`、需求覆盖追踪、依赖排序、grouped `continuous_monitor` 与 `integration-branch` 组合能力），但编排层尚未在 `1 Feature : 1 Goal` 下将其与单 PR `merge`、Feature 最终关闭拆开；
- 当前 `main` 已落地可选 `goal-acceptance verify --execute`（PR `#130` / [ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md) r1），但挂在单 PR `merge` 阶段难以适用于「局部切片合入、整 Feature 终验」的多 PR 交付模型。

### 1.3 对象关系、并发边界与终验生命周期缺少统一定义

现有 ADR 分别定义了 Goal 绑定、Gate1、Todo 受管执行、审查治理解耦与合入补偿，但尚未统一裁决：

1. 多 PR / 多 worktree 模式下，如何严格贯彻 `1 Feature : 1 Goal` 而不引发 registry 分裂或 `01~05` 文件抢写？
2. Story 是否必须存在？0 Story 时如何保证结构化需求与 AC 门禁不降级？
3. 退役 `todo sync` 机械注入后，如何守住 [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 的双层写范围防越界与隔离三元组？
4. 多 PR 模式下 Gate1 评论挂在何处？Stacked / Parallel PR 的 `change-quality` 收据如何锚定？
5. 单 PR `merge` 与 Feature 最终关闭如何通过明确 L0 命令边界解耦，并防止改名绕过 `Delivery Slice` 冲突检查？

本 ADR 统一给出完整裁决（标记为目标态契约，在 `Accepted` 后按 M1–M5 落地）。

---

## 2. 核心决策

### 决策 1：确立统一对象模型

| 对象 | 所属层 | 定义 | 权威来源 |
|---|---|---|---|
| Feature | Workflow | 一次可以独立授权、执行、验收和关闭的研发交付对象 | Feature Capsule / Contract |
| Goal | LoopX | Feature 在 LoopX 中唯一的执行与验收控制边界 | LoopX |
| Requirement | Workflow | 对 Feature 需要解决的问题、行为、技术约束或结果的结构化需求 | PRD / Feature Contract |
| Story | Workflow | Feature 内部用于需求澄清、价值表达、需求切片和验收追溯的需求建模单元 | Feature Contract |
| AC | Workflow / LoopX 映射 | 对需求或整体交付结果的可观察、可验证标准 | Feature Contract；映射后的 Goal Acceptance 由 LoopX 管理 |
| Todo | LoopX | Goal 内可规划、调度、认领、执行、验证、交接或替代的工作单元 | LoopX |
| PR | GitHub | 一个可独立审查、验证和合入的代码交付单元 | GitHub |
| Evidence | 多权威来源 | 证明需求、任务、代码变更和交付结果满足约束的证据 | LoopX Receipt / GitHub / CI / Git |

各对象的核心职责：

- **Feature** 解决「一次交付是什么」。
- **Goal** 解决「这次交付如何被持续执行和验收」。
- **Requirement / Story** 解决「为什么做、要满足什么需求」。
- **AC** 解决「如何判断需求和交付结果满足预期」。
- **Todo** 解决「Goal 当前还需要完成哪些工作」。
- **PR** 解决「哪些代码变更已经提交、审查和合入」。
- **Evidence** 解决「如何证明上述结果真实成立」。

**Workflow 不得将 Story、Todo、PR 混为同一种任务对象。**

### 决策 2：Feature 与 Goal 必须保持严格 1:1 绑定，且身份解析与分支解耦

采用：

`1 Feature : 1 Goal`

Feature 是 Workflow 的研发交付对象，Goal 是其在 LoopX 中的唯一执行实例：

1. 一个 Feature 有且只有一个稳定的 `goal_id`；一个 Goal 只能绑定一个 Feature。
2. Feature 创建后必须创建或复用同一 LoopX Goal，并将 `feature` 与 `goal_id` 写入 `04-contract.md`；关键操作前必须读回 LoopX canonical registry 校验绑定一致。
3. Goal 创建、绑定和配置必须使用 LoopX 原生接口（`bootstrap` / `configure-goal` / `sync-global`）。
4. Story、Todo、PR 或 linked worktree 数量的增减均不得导致 Feature 更换或分裂 Goal；Goal ID 在生命周期内不可静默替换。
5. 不允许多个 Feature 共用同一个 Goal（不支持 Program-level Goal : N Features）；`00-INDEX.md` 只展示绑定关系，不作身份权威。
6. **身份解析优先级与分支解耦**：彻底淘汰仅凭 `^feature/(.+)` 硬编码推断 `feature` 与 `goal_id` 的唯一依赖。所有 L0/L1 命令统一按以下优先级解析 `(feature, goal_id)`：
   - ① 显式 CLI 参数（`--feature` / `--goal-id`）；
   - ② PR body 中的机器标记 `<!-- loopx-meta: {...} -->`；
   - ③ 当前分支名匹配 `feature/<feature>` 或 `feature/<feature>/<slice>`（多 PR 切片分支）；
   - ④ 无法唯一解析或互相冲突时立即 **Fail-Closed 非 0**，禁止回退猜测。
7. **多 Worktree 并发共享单一 Goal（对齐 [ADR-0027](./archive/0027-canonical-project-registry-for-linked-worktrees.md)）**：同一 Feature 的多个并行 Slice PR 可在不同 linked worktree（如 `feature/<f>/slice-a`、`feature/<f>/slice-b`）同时开发，但必须共享主 checkout canonical registry（`<main>/.loopx/registry.json`）中的**同一个 `goal_id`**；并发隔离通过 LoopX 为不同 Agent 注册独立 `agent_id` 与原生 `write_workspace` / `required_write_scopes` 实现，严禁在 worktree 本地建影子 registry。

### 决策 3：Feature 是完整交付边界，Story 是可选的需求建模单元

Feature 的粒度由独立授权和完整验收边界决定，不由代码行数、Story 数量、Todo 数量或 PR 数量决定。

Story 定义为：Feature 内部的需求建模单元，用于表达一个具有明确价值、行为或技术结果的需求切片，并承担需求澄清、范围界定、需求追溯和验收反馈职责。

- 支持三种等价建模体裁：**User Story**、**Job Story**、**Technical / Enabler Story**；不得为满足形式而把工程约束强行伪装成虚构用户故事。
- Story 数量允许为 `0..N`：存在多个独立需求切片时建议拆分 Story；边界清晰的单一技术改造或基础设施改造可采用 `0 Story + Technical Requirement`（`03-stories.md` 允许标明无 Story 切片并指向 `04-contract.md` 的 Technical Requirement）。
- **硬底线**：Story 可选绝不等于需求定义可选。即使 `Story = 0`，`04-contract.md` 仍必须具备结构化的 `Problem Statement`、`Requirements`（≥1 条）、`Scope / Non-goals`、`Allowed Write Scope`、`AC` 与 `Verification Plan`，否则 Gate1 拒绝放行。

### 决策 4：AC 分为 Feature-level AC 与 Requirement / Story-level AC

- **Feature-level AC**：描述整个 Feature 必须满足的整体交付结果，是 Feature Final Acceptance 的主依据（每个 Feature 至少 1 条）。
- **Requirement / Story-level AC**：描述某个 Requirement 或 Story 切片的可验证结果（每条 Story 与每条 Technical Requirement 均至少关联 1 条可验证 AC，且不与 Feature-level AC 矛盾）。
- 所有 AC 必须有可观察、可复跑的验证方式（Oracle），不得仅用主观形容词，也不得等同于 Todo 或单条测试用例。
- **LoopX 映射原则（不假设 LoopX 新字段）**：
  - Feature AC 的权威文本保存在冻结的 `04-contract.md`；
  - Feature 整体目标写入 LoopX Goal Objective；需要跨切换/跨 Agent 持续保留的完成条件写入 LoopX Goal Acceptance / Outcome Requirements；可独立自动检查的条件配置对应原生检查；
  - 不得假设 LoopX 原生存在 Workflow 的 `feature_ac_id` 或 `story_id` 字段；需求来源、AC ID、Contract Revision 与 Evidence 引用由 Workflow 规格与证据投影维护关联；
  - Goal Acceptance 的实际状态以 LoopX 为权威；**严禁因初始 Todo 全部完成而自动认定 Goal Acceptance 通过**。

### 决策 5：Todo 必须在 Goal 上下文中规划与产生，正式退役 `todo sync` 机械注入

Todo 是 LoopX Goal 内具有稳定身份、依赖关系、执行权限和生命周期的结构化工作单元，必须由 Agent 根据 Goal Objective、Goal Acceptance、冻结 Contract、当前 Goal frontier、已有 Todo/Evidence 与阻塞约束在 Goal 上下文中动态规划产生。

- **明确裁决（`delete-first`，取代 [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 的 Story 机械注入）**：
  - 正式 `Superseded` [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 决策 1、2、3、5、7、8 中「把 `04-contract.md` 四列 Story 执行表按 `wf-sync:<feature>:<sha12>:<story>` 机械注入为 1:1 Todo」的设计；
  - 在 M2 迁移中执行 `delete-first` **退役 `loopx-flow todo sync` 子命令与 `lib/todo-sync.js` 的 Story 执行表注入路径**，不保留半退化或模棱两可的兜底注入器；
  - 替换为只读规划检查点入口 **`loopx-flow todo plan <feature> [--goal-id <gid>] [--agent-id <aid>] [--text <input>]`**：内部校验 Gate1 契约未篡改后，调用：
    ```bash
    loopx --format json todo plan \
      --goal-id <goal-id> \
      --agent-id <registered-agent> \
      --text '<task or follow-up input>'
    ```
    并将冻结 `04-contract.md` 的 Requirements / AC / Allowed Write Scope 摘要作为只读输入呈现给 Agent（**零 Todo 写入**）；Agent 消费规划结果后，按 LoopX 原生 `plan-before-todo-write` 行为使用 `loopx todo add` 写入实际 Todo 并读回 `todo_id`。
- **完整继承保留的 [ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md) / [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 原生资产**：
  - `todo claim` / `todo done` 继续委托受管事务（`manage_execution=True`、`claim_operation_id` 五元组缓存、Q1 双分流停机恢复、已注册 Agent 分页解析）；
  - Agent 写入代码类 Todo 时必须透传隔离三元组（`task_domain=code`、取自真实 remote 的 `task_repository`、非空 `--required-write-scope`）；
  - `operation_id` 幂等键与 `loopx todo supersede` 原生审计继续使用，Todo 身份、状态、依赖、claim、lease、successor、validation 与 Evidence 均以 LoopX 为唯一权威；
  - Todo 与 Story/AC 为 `N:M` 动态映射（1 Story 可拆多 Todo、多 Story 可并 1 Todo、执行中可按 frontier 增补/supersede Todo），严禁在 Workflow 自建 Todo Planner 或任务状态机。

### 决策 6：Story 与 Todo 仅建立追溯关系，并重构双层写范围守卫

1. **追溯链条**：
   - 有 Story 时：`Requirement → Story → AC → Goal Acceptance → Todo → Test → Diff → Evidence → PR`
   - 无 Story 时：`Technical Requirement → AC → Goal Acceptance → Todo → Test → Diff → Evidence → PR`
   - 继续复用既有编号（`REQ-*` / `Story-*` / `AC-*` / Test / `todo_id` / Receipt / PR），**不新建独立 Trace Registry**。
   - 允许 Todo 在实现过程中动态服务多个 Story 或补充技术债修复，但必须能追溯到当前 Goal 下的某个 Requirement、AC 或用户明确追加的工作指令；无明确追溯来源的 Todo 在 `check` 阶段按 [ADR-0011](./archive/0011-evidence-traceability-and-quality.md) 输出 WARN（不静默放行）。
2. **双层写范围守卫重锚（填补退役 Story 执行表后的控制空缺）**：
   保留 [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 决策 6「禁止单任务增量与全分支校验复用同一把尺子」的核心原则，将权威边界从 Story 执行表迁移至 Contract + Todo 原生字段：

   | 核验点 | diff 基准 | 允许范围（新权威来源） | 失败语义 |
   |---|---|---|---|
   | `todo done` | 本次 `claim` 基线到 `done` 的单任务增量 | 该 Todo 在 LoopX 注册的 `required_write_scopes` | 越界 `FAILED`（非 0），Todo 保持未完成 |
   | `check`（单 PR） | `merge-base(base_ref, HEAD)` 到**已提交 HEAD**（干净工作区，`.loopx/` 除外） | `PR Declared Slice Scope`（且必须满足 `Slice Scope ⊆ Contract Allowed Write Scope`）∪ 合法胶囊/文档/Proof/ADR 白名单 | 越界 `FAILED`（非 0），不写收据 |

   - `04-contract.md` 冻结 **Feature 级 `Allowed Write Scope`**（glob 列表，空值在 Gate1 即 Fail-Closed），`approve contract` 同步核验/写入 LoopX `configure-goal --write-scope`；
   - 文档/证据白名单延续 [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) 边界：仅当本 PR 变更 `04-contract.md` 时放行 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`；并行 Slice PR 默认**禁止**修改 `01~04` 或共用同一个 `05-evidence.md`（见决策 7）。

### 决策 7：Feature 与 PR 采用 1:N 关系，并界定多 PR 并发载体边界

采用 `1 Feature : N PR`：PR 是 Feature 内一个可独立审查、验证与合入的代码交付单元，不是 Feature 也不是 Goal；同 Feature 的所有 PR 必须通过机器可读 `loopx-meta` 绑定同一个 `feature`、`goal_id`、`contract_sha` 与 `slice_id`，不得仅凭标题或分支名推断。

支持三种组织模式：

| 模式 | 定义 | 适用场景 |
|---|---|---|
| Sequential PR | 前一个 PR 合入后再提交后一个 PR | 需要逐步集成的交付 |
| Stacked PR | 后续 PR 基于前序 PR 的 HEAD（须满足祖先校验） | 代码依赖明确、希望分批审查 |
| Parallel PR | 多个独立切片并行开发 | 写范围隔离、依赖清晰、可独立验证 |

为解决 `1 Feature : N PR` 下的真实 Git / GitHub / LoopX 并发冲突，确立以下三条硬约束：

1. **Gate1 载体：Spec Anchor PR（兼容单 PR）**：
   - **单 PR 模式**：沿用 [ADR-0012](./archive/0012-delivery-authorization-and-recovery.md)，唯一 PR（`pr_role=full`）携带胶囊与实现并承接 `gate=1` 与 `gate=2`。
   - **多 PR 模式**：必须先存在一个 **Spec Anchor PR**（`pr_role=spec_anchor`，可为纯规格 Docs-only PR 或「规格包 + 首个切片」PR），承载 `specs/features/<f>/00~04`、Gate1 `gate=1` 评论并与冻结版本一同合入 `main`。Spec Anchor PR 合入主干后，后续 Slice PR（`pr_role=slice`）均基于含已冻结契约的 `main`（或栈父 PR）切出，**不再修改 `01~04`**，从根源消除多 PR 抢改契约文件冲突。
2. **`05-evidence.md` 防冲突落盘**：
   - 多 PR 并行开发期间，单 PR 证据以 **LoopX `change-quality` Receipt + GitHub PR Body / Review / CI** 为权威；若需在 Git 内落盘单 PR 切片证据，写入独立路径 `specs/features/<f>/evidence/pr-<n>.md`（或 `<slice_id>.md`），禁止多个并行 PR 争写同一份 `specs/features/<f>/05-evidence.md`；
   - 聚合汇总版 `specs/features/<f>/05-evidence.md` 统一在 Feature Final Acceptance（`loopx-flow close <feature>`）时生成或核验并随归档提交。
3. **Stacked / Parallel PR 及通用 Goal 的 `change-quality` 收据语义（吸收 ADR-0022，含 0004/0005）**：
   - **开关与默认态**：`merge_require_quality_receipt` 默认关闭（仅显式配置为布尔 `true` 才开启；非布尔值打印 `[WARN]` 并按关闭处理，与 `lib/workflows/merge.js::qualityReceiptGateEnabled` 及 `REQ-QUALITY-4` 一致）。
   - **适用范围与无 Goal 行为**：开启后覆盖**全部可解析 Goal 的 PR**（含 Feature 多 PR、单 PR 与普通 Issue R1/R2 修复 PR，即使没有并行切片）；无 Goal 的 PR（如纯文档 / R0）记录审计跳过，不得伪造收据。
   - **核验时点、状态与精确绑定**：必须在 LoopX readiness 通过与二次 HEAD 确认之后、执行 Squash 合入之前完成收据核验；收据必须同时满足 `status === "valid"`、`ok === true`、`goal_id` 一致、绑定当前精确 PR `headRefOid` 及可解析远程基线（`base` 已知时拒绝基线失配），任一项不满足即 Fail-Closed 非 0，提示重跑 `loopx-flow check --goal-id <gid>`。
   - **质量扫描范围与 PR 正文真实性（吸收 `ADR-0005` 并对齐 `ADR-0011` / `REQ-QUALITY-1` / `REQ-PR-BODY-1`）**：质量扫描优先使用 LoopX scope 的 `base_commit`，否则取 `git merge-base origin/main HEAD`，覆盖已提交与未提交改动（排除 `tests/` 与适配器自身）；`check` 执行四门禁，**`ingest` 仅消费 `--gate-results` 实测快照且缺失时不得写入 `passed`**；PR 逐文件说明必须来自真实 diff 或模型输出（不可得时写 `NOT_PROVIDED`），**`validation` 验证状态仅允许来自实测门禁结果或已有真实验证矩阵（严禁以模型文本替代）**。
   - **历史追溯**：[archive/0022-merge-verify-change-quality-receipt.md](./archive/0022-merge-verify-change-quality-receipt.md)、[archive/0004-check-goal-identity.md](./archive/0004-check-goal-identity.md)、[archive/0005-quality-scan-pr-body.md](./archive/0005-quality-scan-pr-body.md)。
   - **Stacked PR**：父 PR 合入前针对 `origin/main` 跑的 `check` 仅作开发预检，不得作为最终 Gate2 收据；父 PR Squash 合入且本 PR 完成 rebase 到最新目标分支后，必须基于新的精确 `headRefOid` 重跑 `check` 生成绑定目标基线的严格收据。
   - **Parallel PR**：同一 `goal_id` 上多个 worktree 并行运行 `check` 时，必须按目标 PR 的精确 `headRefOid` 与 `scope_fingerprint`（`merge-base(base_ref, headRefOid)..headRefOid`）校验收据有效性；`merge` 前若发现 LoopX Goal 最新收据被兄弟切片覆盖或 `scope_fingerprint` 不匹配当前 PR，Fail-Closed 要求本 PR 在其 worktree 重跑/核验本 PR 精确收据后放行。
4. **拆分纪律**：每个 PR 须声明交付范围、覆盖 Requirement / AC、依赖与合入顺序、独立验证与 Review 证据；增量 PR 必须显式声明剩余 gap、下一 owner 与独立可测性（[ADR-0026](0026-review-governance.md)）；严禁为降低 LOC 切碎代码，严禁通过多 PR 规避 Review / CI / Gate2 / 分支保护。

### 决策 8：每个 PR 独立 Gate2，新增 `loopx-flow close <feature>` 承载 Feature 终验与收尾

彻底分离「**规格授权（Gate1）**」「**单 PR 发布授权（Gate2）**」与「**Feature 最终验收与关闭（Final Acceptance & Closeout）**」：

1. **Gate1（Feature Contract Authorization）**：授权对象是整个 Feature Specification Package（Problem Statement / Requirements / Story / Feature & Story AC / Allowed Write Scope / Non-goals / Verification Plan / 冻结 Contract + `goal_id` 绑定）。沿用 `contract_revision`（observer pin）+ `user_gate` + 固定 evidence 串 + GitHub `gate=1` 评论（按 `authorization_mode`）。契约发生实质修订必须重跑 `approve contract`。
2. **Gate2（PR Release Authorization）**：每个 PR 独立执行 Gate2，绑定精确 `pr_id`、`headRefOid`、`contract_sha`、Review（含 `docs-static` / `review` / `review-summary`）/ CI / LoopX readiness 证据；Mode A / Mode B 规则完全遵循 [ADR-0012](./archive/0012-delivery-authorization-and-recovery.md) 与 [ADR-0019](./archive/0019-gate-signature-via-github.md)，绝不跨 PR 或跨 HEAD 继承。
3. **`merge` 减负与新增 L0 命令 `loopx-flow close <feature>`**：
   - **`loopx-flow merge <pr>`（单 PR 交付）**：完成 Gate2 校验 → LoopX readiness → 二次 HEAD 核对 → `gh pr merge --squash --delete-branch` → 更新本地 PR Program 状态投影与单 PR 证据索引；**默认不再自动执行 `goal-lifecycle stop`、`retire-global-goal`、`sync-global` 与 `specs/archive/` 迁移**（单 PR Feature 可显式传 `--close-feature` 或在 `pr_role=full` 且通过终验门禁时连带触发 `close`）。
   - **`loopx-flow close <feature> [--goal-id <gid>]`（新增 L0 终验收口命令）**：唯一负责 Feature Final Acceptance + Goal Closeout + Capsule Archive，必须同时核验以下 8 项全部成立（任一不满足即 Fail-Closed 非 0）：
     1. PR Program 快照完整（`result_completeness.complete === true` 且 `scope` 一致），所有必需 PR 已 `MERGED`（或经明确授权取消/supersede），无遗留必需未合入依赖；
     2. Feature-level AC 全部满足；
     3. 每条 Requirement / Story 的必要 AC 均有绑定精确版本（合入 commit / 收据 / CI）的验证证据；
     4. LoopX `requirements[].coverage` 在 PR Program 中全部为 `complete`；
     5. **`loopx goal-acceptance verify --goal-id <gid> --execute --format json` 通过**（将 [ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md) r1 真实字段结构契约的主战场从单 PR `merge` 迁移至 `close`，校验 `executed === true && checks_passed === true && acceptance_ready === true`）；
     6. Goal 下不存在未关闭/阻塞的必需工作项或未解决 Blocker；
     7. 汇总生成并核验完整的 `specs/features/<feature>/05-evidence.md`；
     8. 满足 LoopX 原生关闭条件。
     终验通过后，`close` 按 [ADR-0002](./archive/0002-merge-compensation.md) 幂等前向补偿顺序执行：`goal-lifecycle stop` → `retire-global-goal` → `sync-global` → 归档迁移至 `specs/archive/<feature>/`（写入 `ACTIVE_STATE.snapshot.md` 标记 `historical_snapshot: true`）→ 提交推送归档 PR/分支；任一步失败非 0 并打印已完成/未完成步骤与可重跑命令。
4. **对齐 LoopX 原生交付结算语义**：
   - Spec Anchor PR（纯规格入主干）合入 → `delivery_outcome = surface_only`；
   - 中间 Slice PR 合入 → `delivery_outcome = outcome_progress`；
   - `loopx-flow close <feature>` 终验与关闭成功 → `delivery_outcome = primary_goal_outcome`；
   - 若 Goal 存在针对特定 PR 合并门控的 `user_gate`（如 `direction:action:merge_pr_<number>`），PR 合入后可复用 LoopX 原生 `loopx issue-fix pr-gate-reconcile` 按终态元数据核销该门禁，避免已合入 PR 的门禁重复阻断后续工作。

### 决策 9：多 PR 组织与监控深度复用 LoopX `loopx-pr-program` 能力

多 PR 交付的组织、快照、需求覆盖、依赖排序、状态对账与持续监控优先复用 LoopX `loopx-pr-program` Skill（其本身由 Skill 指令 + `diff_snapshot.py` + 原生 Todo / `integration-branch` 构成，**不是**独立的 `loopx pr-program` CLI 子命令）：

1. **同一 Goal 复用原则**：Feature 的 PR Program 绑定该 Feature 唯一的 `goal_id`，不为每个 PR 新建 Goal。
2. **集中式 Todo 约束**：整个 PR Program 在 Goal 内最多使用一个 advancement Todo 管理当前多 PR 对账；用户显式要求持续监控时，使用单个 `continuous_monitor` Todo（`task_class=continuous_monitor`、`action_kind=pr_program_reconcile`、`target_key=pr-program-<feature>`），**严禁为每条 PR 单独创建 Monitor Todo**。
3. **快照契约与存储隔离（对齐 [ADR-0014](./archive/0014-temp-artifact-path-remediation-and-history-sanitization.md)）**：
   - 归一化快照严格遵循 `loopx_pr_program_snapshot_v0`；
   - 本地快照与 delta 工件必须落入已被单行 `.gitignore: .loopx/` 覆盖的 `$REPO_ROOT/.loopx/cache/pr-program/<feature>/`（禁止另建 `.local/` 目录污染仓库）；
   - **完整性硬门禁**：只有当 `result_completeness.complete === true` 且前后 `result_completeness.scope` 指纹一致时，才允许更新基线、推进监控 `result_hash` 或判定「无缺失/无 OPEN PR」；不完整快照禁止触发删除转移或用于 `close <feature>` 放行。
4. **读写与授权职责分离**：
   - `loopx-pr-program` 只负责快照、需求覆盖判断（`coverage: none / partial / complete`，禁止因相邻 PR 合入而推断 complete）、Roadmap 投影与监控报告，不负责深度 Review、Approve、Comment 或 Merge；
   - 静默监控轮询保持只读、不扣计算进度配额，也不得自动执行 `loopx integration-branch sync --execute`；
   - 使用 `integration-branch` 组合多个选定 PR 验证集成分支时，同步前必须校验每个选中本地源 ref 严格解析到快照中的 `head_sha`，不匹配按源证据漂移阻断。
   - 单 PR 深度 Review 仍由 `loopx-flow review`（LoopX `loopx-pr-review`）承担；审批与合入仍由 Gate2 承担。

### 决策 10：PR 主题冲突控制从 Capsule 级升级为防绕过的 `loopx_topic_v2`

[ADR-0026](0026-review-governance.md) 决策 3 规定同一 `capsule:<f>` 只允许一条在途 OPEN PR，与 `1 Feature : N PR` 冲突。但简单按作者自填字符串放行会带来「改一个 `slice_id` 名称即绕过冲突门禁」的漏洞。

因此将 `loopx-topic` 升级为 **`loopx_topic_v2`**：

```json
{
  "schema_version": "loopx_topic_v2",
  "key": "feature:<feature>:slice:<slice_id>",
  "feature": "<feature>",
  "goal_id": "<feature>-goal",
  "contract_sha": "<64hex>",
  "slice_id": "<delivery-slice>",
  "pr_role": "spec_anchor | slice | full",
  "covers_acs": ["AC-1"],
  "write_scopes": ["lib/foo/**"],
  "stack_parent": null,
  "roots": ["capsule:<feature>"],
  "issue": null
}
```

冲突检查规则（`pr create` / `pr update` 在写远端前执行）：

1. **同切片阻断**：同 Feature 下存在相同 `key`（即同 `slice_id`）的 OPEN PR → 退出码 `2` 阻断（除非显式 `--stack-on <pr>` 且父 PR head 为当前 HEAD 祖先，或同作者先执行 `loopx-flow pr supersede <pr>`）。
2. **契约独占锁**：任何修改 `specs/features/<f>/04-contract.md` 的 PR 在同一 Feature 下仍沿用**单在途锁**，禁止两个 OPEN PR 同时修改同一份契约。
3. **防改名绕过（AC / 写范围实质重叠检查）**：同 Feature 下即使 `slice_id` 不同，若与另一条非 `--stack-on` 祖先关系的 OPEN PR 在 `covers_acs[]` 存在交集、或 `write_scopes[]` 存在实质目录/文件交集，除非后者已标记 `supersede` 或双方均显式声明为独立验证层且由 `--stack-on` 排序，否则按切片冲突阻断（不允许靠换个 Story ID 或 Slice 名在同一个 Feature 下重复提交同切片实现）。
4. 跨 Feature 或纯共享基础设施文件重叠（如非排他公共测试工具）且无 `slice_id` / `covers_acs` 冲突时，仅作风险提示（不单独阻断）。

### 决策 11：Feature Capsule 权威、合同中途修订（`v1 → v2`）与 Issue 管线边界

1. **Feature Capsule 职责调整**：

   | 文件 | 职责 | 权威性声明 |
   |---|---|---|
   | `00-INDEX.md` | Feature 状态、Goal 绑定、PR Program 摘要、文档导航 | **只读投影**，不是执行状态或 PR 状态权威 |
   | `01-decisions.md` | 本 Feature 实现决策与 ADR 引用 | Feature 局部决策说明 |
   | `02-prd.md` | 本次交付覆盖的 `REQ-*`、问题背景、范围与价值 | 需求切片摘要，不是第二份产品 PRD |
   | `03-stories.md` | Story / Job Story / Technical Requirement 拆分（允许 0 Story） | 需求建模与追溯 |
   | `04-contract.md` | Feature 身份、Goal ID、Requirements、AC 矩阵、`Allowed Write Scope`、Scope/Non-goals、Verification Plan、冻结签名与不变量 | **Gate1 规格权威**（移除 Story Execution Table 的 Todo 生成职责） |
   | `05-evidence.md`（及可选 `evidence/pr-<n>.md`） | 多 PR 独立交付证据与 Feature 最终汇总验收证据 | **证据索引**，不是第二套执行状态 |

2. **合同中途修订（`Contract v1 → v2`）的多 PR 兼容规则**：
   - 当 Feature 已合入部分 PR（基于 `contract_sha = sha1`），后续因需求/契约演进修改 `04-contract.md` 并重新通过 Gate1 得到 `sha2` 时，**不得机械把所有基于 `sha1` 的历史已合入 PR 判废或要求无意义重交**；
   - 修订 `04-contract.md` 时必须显式标注本次变更**受影响的 `REQ / AC` 集合**：
     - 未受影响的 `REQ / AC`：其已合入 PR（绑定 `sha1` + `merge_commit` + 当时收据与 CI）继续视为有效历史证据（仅需在 `close` 终验中通过最新主干回归门禁确认未被后续改动破坏）；
     - 受影响的 `REQ / AC`：其在 PR Program 中的 `coverage` 自动降级为 `partial`（stale），必须由绑定 `sha2` 的新 PR 重新覆盖、执行 `check` / Gate2 合入并通过终验，才允许关闭 Feature。
3. **与 Issue 管线（[ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md)）的边界**：
   - 本 ADR 的 `1 Feature : N PR` 与 `loopx-pr-program` **仅适用于管线 A（Feature 交付）**；
   - 管线 B（Issue `R0 / R1 / R2`）保持单一修复分支与单一 PR 轻量闭环，不建 Feature 胶囊；若某 Issue 修复范围膨胀为需要规格包与多 PR 协同交付，必须显式转为创建 Feature 胶囊（按 Feature 管线走 Gate1），**严禁将每 Issue Goal 演变为长期 Program Goal**。

### 决策 12：Feature 生命周期与 PR 生命周期分离（修正时序与只读推导谓词）

修正生命周期时序（`Goal Bound` 必须先于或同步于 `Specified` / `Gate1 Authorized`，因为 Goal ID 在 Gate1 前已写入 `04-contract.md` 并在 Gate1 写入 `contract_revision` 与 `user_gate`）：

```text
Feature 投影阶段（只读计算，非独立状态机）：
Proposed → Goal Bound → Specified → Gate1 Authorized → Executing → Partially Delivered → Feature Acceptance → Goal Closed → Archived

单 PR 生命周期（GitHub 事实，各自独立）：
Planned → Draft → Ready for Review → Reviewed → Gate2 Authorized → Merged
```

**跨来源只读推导谓词与 [ADR-0006](./archive/0006-document-code-change-governance.md) 五态映射（Workflow 严禁持久化自建状态机）**：

| Feature 投影阶段 | 跨来源只读判定条件（Git + LoopX + GitHub） | 对应 ADR-0006 五态 |
|---|---|---|
| `Proposed` | 胶囊目录初始化或仅存在未冻结草稿，尚未在 canonical registry 注册 Goal | `Proposed` |
| `Goal Bound` | canonical registry 中存在唯一 `goal_id`，`04-contract.md` 尚未齐备 AC/Scope/Verification Plan | `Proposed` |
| `Specified` | 规格包（`01~04`）齐备且满足完整性校验，但未通过 Gate1 授权 | `Proposed` |
| `Gate1 Authorized` | `gate verify contract` 通过（SHA 锁定 + `user_gate` approve），尚无活跃执行 Todo 或代码 PR | `Accepted` |
| `Executing` | 已通过 Gate1，存在活动 Todo（`open / claimed / in_progress`）或 OPEN Slice PR，且尚无代码 Slice PR 合入 | `Accepted` / `Implemented` |
| `Partially Delivered` | 至少 1 个必需 Slice PR 已 `MERGED`（或 Spec Anchor 已合入且仍有待交付 Slice），但 PR Program 覆盖未全或 Goal 尚未满足关闭条件 | `Implemented` |
| `Feature Acceptance` | 所有必需 PR 已 `MERGED`、快照完整且 `coverage` 全为 `complete`，正在或待执行 `close <feature>`（`goal-acceptance verify --execute` 与汇总 `05-evidence.md`） | `Verified` |
| `Goal Closed` | LoopX Goal 已 `stop` / `retire` / `sync-global`，胶囊尚待或正在完成归档提交 | `Verified` |
| `Archived` | `specs/archive/<feature>/` 已落地且 `specs/features/<feature>/` 已迁出并推送主干 | `Released` |

---

## 3. 对象关系与基数约束

| 关系 | 基数 | 约束 |
|---|---:|---|
| Feature → Goal | 1:1 | 强绑定、不可静默替换；多 worktree 共享同一 Goal |
| Feature → Requirement | 1:N | 至少一条结构化需求 |
| Feature → Story | 1:0..N | Story 可选 |
| Feature → Feature-level AC | 1:N | 必须存在 |
| Story → Story-level AC | 1:N | Story 必须可验收 |
| Technical Requirement → AC | 1:N | 技术需求必须可验收 |
| Feature → Todo | 1:N | 通过 Goal 上下文与 LoopX 原生规划产生 |
| Story → Todo | N:M | 追溯关系，不是创建依赖 |
| AC → Todo | N:M | 追溯关系，不是固定映射 |
| Feature → PR | 1:N | 多 PR 交付（含 Spec Anchor + Slice PR） |
| PR → Goal | N:1 | 同 Feature 所有 PR 绑定同一个 Goal |
| Feature → Evidence | 1:N | 多来源证据聚合 |

特别约束：Todo 不作为 Feature 私有子对象；PR 不拥有 Goal 生命周期；Story 不决定 Todo 数量；AC 不等同于 Todo；Todo 完成不等同于 Goal Acceptance 通过；单 PR 合入不等同于 Feature 完成。

---

## 4. 关键不变量、字段落点与能力探针增量

### 4.1 核心不变量

1. **Feature / Goal**：1:1 强绑定；运行态只归 LoopX；Capsule 不保存第二份 Goal 运行态；多 worktree 共享主 checkout canonical registry 的同一个 `goal_id`。
2. **Requirement / Story / AC**：Story 可为 0，但不可无结构化 Requirement 与 Feature-level AC；每条 Requirement / Story 须有可观察 Oracle 的 AC，且不得用 Todo 替代需求定义。
3. **Goal / Todo / Write Scope**：Todo 必须归属 Feature 绑定的 `goal_id` 并通过 LoopX 原生规划与 CLI 管理；`todo done` 守卫单任务 `required_write_scopes`，`check` 守卫 `Slice Scope ⊆ Contract Allowed Write Scope`；不因 Todo 全部 `done` 自动认定 Goal Acceptance 通过。
4. **Feature / PR / Closeout**：每条 PR 显式绑定 `feature`、`goal_id`、`contract_sha`、`slice_id` 并独立执行 Review / CI / Gate2（绑定精确 `headRefOid`）；Stacked PR 须在合入前基于最新主干重跑精确 Receipt；单 PR `merge` 不得关闭未终验的 Feature Goal；仅 `close <feature>` 在快照完整、全 AC 覆盖、`goal-acceptance verify --execute` 通过且证据齐备后执行 Goal Closeout 与 Archive。
5. **Evidence & Snapshot**：证据绑定 `headRefOid`、`scope_fingerprint` 与适用 `contract_revision`；不完整或 scope 漂移的 PR Program 快照严禁判定需求完成或推进监控基准；旧 Receipt 不得覆盖新版本状态。

### 4.2 三层权威字段落点总表（不假设 LoopX 新字段）

| 字段 / 概念 | 权威落点 | 落点说明 |
|---|---|---|
| `goal_id`、`contract_revision`、`user_gate`、`todo_id`、`operation_id`、`required_write_scopes`、`goal_boundary`、`change-quality` Receipt、`goal-acceptance` 结果、`continuous_monitor` | **LoopX 原生** | 全部使用 LoopX 既有字段与 `--evidence` 固定串；不假设 LoopX 原生存在 `feature_ac_id` / `story_id` / `slice_id` |
| `authorization_mode`、`review.max_rounds`、`merge_goal_acceptance` | **Workflow 配置** | 存于 `loopx-workflow.config.json`（Git 跟踪） |
| `04-contract.md`（Requirements / AC 矩阵 / `Allowed Write Scope`）、`05-evidence.md` / `evidence/pr-<n>.md` | **Git 规格与证据工件** | 存于 `specs/features/<feature>/` 与 `specs/archive/<feature>/` |
| PR Program 快照与 delta | **Workflow 本地缓存** | 存于 `$REPO_ROOT/.loopx/cache/pr-program/<feature>/`（受 `.gitignore: .loopx/` 忽略，非权威状态） |
| `loopx-meta`、`loopx_topic_v2`、`docs-static`、`review`、`review-summary`、`gate=1` / `gate=2` / `adr-accepted` | **GitHub 元数据与评论标记** | 存于 GitHub PR body / formal review / issue comment，绑定精确 `headRefOid` |

### 4.3 三层能力探针增量（对齐 [ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md)）

| 能力标识 | 档位 | 探测入口（第 1 层 `--help` / 第 2 层 JSON 契约） | 影响命令与处置 |
|---|---|---|---|
| `todo.plan` | **BLOCK**（M2 起） | `loopx todo plan --help`（`--goal-id` / `--agent-id` / `--text`）+ 返回 JSON 结构校验 | 缺失/漂移即阻断 `todo plan`，输出《LoopX 升级契约差异诊断卡》 |
| `goal.acceptance` | **WARN**（`merge` 未启用时） / **BLOCK**（`close` 启用或默认终验路径） | `loopx goal-acceptance --help`（`--goal-id` / `--execute`）+ `goal-acceptance.verify` 真实字段结构契约（无顶层 `schema_version`） | `close` 要求 `executed=true && checks_passed=true && acceptance_ready=true` |
| `pr-program.snapshot` | **Workflow 内部契约** | `loopx_pr_program_snapshot_v0` Schema 校验 + `skills/loopx-pr-program/scripts/diff_snapshot.py` 存在性校验（明确不探不存在的 `loopx pr-program` 子命令） | 快照不完整或 `scope` 指纹失配时 Fail-Closed 禁止 `close` 或推进基准 |

---

## 5. 现有 ADR 的修订与替代要求

| 既有 ADR | 保留内容 | 修订 / 替代边界 |
|---|---|---|
| [ADR-0006](./archive/0006-document-code-change-governance.md) | 文档三层分级、五态模型、Docs-only 静态路径 | 补充 Spec Anchor PR 走 Docs-only 静态路径时的 Gate1 兼容性；将 9 态只读投影映射回五态模型 |
| [ADR-0008](0008-application-orchestration-layer.md) | 应用编排层定位、三类权威边界、`1 Feature : 1 Goal`、禁建第二控制面 | 明确 `1 Feature : N PR`、Feature 投影只读推导、多 worktree 共享单一 Goal |
| [ADR-0009](./archive/0009-specification-authorization.md) | Gate1 规格包审批、`contract_revision` observer pin、`user_gate` 审计记录 | 取消“每个 Story 必须在 AC 矩阵占一行”的强 Story 假设，改为「每个 Requirement / Story 须关联 AC」；Contract 必须含 `goal_id` 与 `Allowed Write Scope`；Gate1 不创建 Todo |
| [ADR-0010](0010-command-contracts-and-execution-protocol.md) | L0/L1/L2 分层、7 步协议、六结果语义、受控降级披露 | L0 命令新增 `todo plan`（M2 取代 `todo sync`）与 `close <feature>`；升级 `merge` 为单 PR 语义 |
| [ADR-0011](./archive/0011-evidence-traceability-and-quality.md) | 六状态证据、`ingest` 消费退出码、Freshness 指纹矩阵、不建 Trace Registry | 支持无 Story 时的 `Technical Requirement → AC` 追溯；多 PR 证据支持分切片/PR 索引并于 `close` 聚合 `05-evidence.md`；增加 `Contract v1 → v2` 按 AC 影响面保鲜规则 |
| [ADR-0012](./archive/0012-delivery-authorization-and-recovery.md) | Mode A/B Gate2、精确 HEAD 绑定、前向幂等补偿、禁止假审批 | 拆分单 PR `merge` 与 Feature Closeout；新增 Spec Anchor PR + Slice PR 模式；`merge` 默认不停止 Goal/归档（保留 `--close-feature` 兼容单 PR） |
| [ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md) | 受管 `todo claim/complete`、五元组缓存、Q1 双分流、三层能力探针、Canary 边界 | 新增 `todo.plan` 探针、`pr-program` 快照契约校验；`goal-acceptance verify --execute` 主战场移至 `close <feature>` |
| [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md) | 保留决策 4（隔离三元组）、决策 6（双层写范围原则）、决策 9（`todo done` 前置守卫）与 `operation_id`/`todo supersede` | **Superseded 决策 1/2/3/5/7/8**：M2 `delete-first` 退役 `todo sync` 与 Story 执行表 Todo 注入；`check` 写范围守卫重锚至 `Contract Allowed Write Scope` + `PR Declared Slice Scope` |
| [ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md) | Issue `R0 / R1 / R2` 分级、每 Issue Goal、`adr-accepted` 授权规则 | 明确不将多 PR / PR Program 引入管线 B；Issue 膨胀须显式升级为 Feature 胶囊 |
| [ADR-0026](0026-review-governance.md) | 文档静态分流、carryover、3 轮上限、`--summary`、显式 `supersede` | 主题键由 `capsule:<f>` 升级为 `loopx_topic_v2`（`feature:<f>:slice:<slice_id>` + 契约独占锁 + AC/写范围防绕过冲突检查） |
| [ADR-0027](./archive/0027-canonical-project-registry-for-linked-worktrees.md) | 主 checkout canonical project registry、linked worktree 禁止影子 registry | 明确同一 Feature 的多个并行 Slice worktree 共享主 checkout 同一 `goal_id` |

---

## 6. PRD、详细设计与 `AGENTS.md` 修订清单

### 6.1 PRD 修订（`docs/prd/loopx-workflow.md`）

在 `§7.2` 增补以下 10 条目标态需求锚点，并同步在 `REQ-FACADE-1`、`REQ-TODO-SYNC-1`、`REQ-PR-TOPIC-1`、`REQ-GOAL-1` 附注目标态演进指针：

- **`REQ-FEATURE-GOAL-BINDING-1`**：每个 Feature 必须且只能绑定一个 LoopX Goal；身份解析按显式参数 > `loopx-meta` > 分支前缀确定；多 worktree 共享 canonical registry 同一 Goal。
- **`REQ-FEATURE-REQUIREMENT-1`**：每个 Feature 至少有一条结构化 Requirement；Story 允许为 `0..N`，但 0 Story 时必须提供 Technical Requirement 与清晰验收边界。
- **`REQ-FEATURE-AC-1`**：每个 Feature 必须有 Feature-level AC 与冻结 `Allowed Write Scope`；每条 Story / Technical Requirement 必须关联可验证 Oracle 的 AC。
- **`REQ-GOAL-PLANNING-1`**：Feature 的执行 Todo 必须在绑定的 Goal 上下文中通过 LoopX 原生 `todo plan` 与 Todo CLI 产生；M2 退役 `todo sync` 机械注入，Workflow 不建独立 Planner，同时保留隔离三元组与双层写范围守卫。
- **`REQ-TODO-TRACE-1`**：Todo 与 Requirement / Story / AC 建立 `N:M` 追溯关系，不要求 1:1；Todo 身份、状态、lease、supersede 与 Evidence 以 LoopX 原生数据为准，不假设 LoopX 新增 Workflow 字段。
- **`REQ-FEATURE-MULTI-PR-1`**：支持 `1 Feature : N PR`（Sequential / Stacked / Parallel）与 Spec Anchor PR 机制；各 Slice PR 绑定同一 `feature` / `goal_id` / `contract_sha` / `slice_id`，并行 PR 不抢写 `01~04` 或同一 `05-evidence.md`，Stacked PR 须在合入前基于最新主干生成精确 Receipt。
- **`REQ-PR-GATE2-1`**：每个 PR 独立执行 Gate2，绑定精确 `headRefOid`、`contract_sha` 与 Review / CI 证据；不同 PR 与不同 HEAD 之间不可继承授权。
- **`REQ-FEATURE-FINAL-ACCEPTANCE-1`**：单 PR `merge` 默认不关闭 Goal 或归档胶囊（兼容 `--close-feature`）；Feature 仅在通过新增 L0 命令 `loopx-flow close <feature>` 的 8 项终验（含完整 PR Program 快照、全 AC 覆盖、`goal-acceptance verify --execute`、汇总 `05-evidence.md`）后才执行 Goal Closeout 与 Archive（含合同中途修订按 AC 影响面保鲜规则）。
- **`REQ-PR-PROGRAM-1`**：多 PR 组织与监控复用 LoopX `loopx-pr-program` 能力与 `loopx_pr_program_snapshot_v0`，快照存 `.loopx/cache/pr-program/<feature>/`；不为每个 PR 建 Goal 或 Monitor Todo；`result_completeness.complete !== true` 或 `scope` 漂移时禁止推进基线或关闭 Feature。
- **`REQ-PR-SLICE-CONFLICT-1`**：PR 冲突检查升级为 `loopx_topic_v2`；同切片、同改契约、或同 Feature 下无 `--stack-on` 祖先关系的 `covers_acs` / `write_scopes` 实质冲突均阻断，防止改名绕过。

### 6.2 详细设计修订（`docs/design/loopx-workflow-design.md`）

在后续 M1–M5 实施时同步重写（本 ADR 合入时先加目标态映射锚点）：

- `§3` / `§3.1`：L0 命令表与能力矩阵增补 `todo plan`（M2 替代 `todo sync`）与 `close <feature>` 五维契约；`merge` 更新为单 PR 交付；`feature` / `check` / `approve` / `pr` 更新身份解析与双层写范围口径；三层探针补 `todo.plan`、`goal.acceptance` 在 `close` 档位、`loopx_pr_program_snapshot_v0` 契约。
- `§4`：更新管线 A 阶段 4–8，明确 Spec Anchor PR、并行 Slice PR、只读规划流程与阶段 9/终验收口 `close`。
- `§6`：拆分单 PR `merge` 与 Feature `close`（前向补偿与 `goal-acceptance` 移至 `close`）。
- `§8.2`：补充多 PR 证据隔离落盘与合同修订 `v1 → v2` 新鲜度规则。
- `§9`：补充 `.loopx/cache/pr-program/<feature>/` 运行态路径与 `04-contract.md` 新 Schema 说明。
- `§10`：失败矩阵补齐切片冲突、改名绕过、不完整快照、单 PR 误关 Goal、合同修订未声明影响面等条目。

### 6.3 `AGENTS.md` 与 Skill 同步（留待 M1–M5 随代码波次更新）

为保持本次 ADR 交付走纯文档静态路径（[ADR-0026](0026-review-governance.md)），`AGENTS.md` 与 `skills/**` 不在本次文档 PR 中修改，将在对应代码波次同步更新铁律 3/4/5/6/7 与管线 A 阶段描述（特别是 `todo plan` 取代 `todo sync`、Spec Anchor PR、单 PR `merge` 与 `close` 分离）。

---

## 7. 迁移策略（M1–M5）

本 ADR `Accepted` 前不改业务实现；获批后按「先补底座、先迁守卫、再退旧路」原则分五批推进：

- **M1：对象模型与身份解析底座**
  - 更新 Feature Capsule 脚手架模板（允许 `0 Story`、新增 `Allowed Write Scope`、正式化 Technical Requirement 结构）；
  - 实现 `bin/loopx-flow` 与 `lib/paths.sh` 的 `(feature, goal_id)` 解析解耦（`--feature/--goal-id` > `loopx-meta` > `feature/<name>[/<slice>]`），支持多 linked worktree 共享主 checkout 同一 `goal_id`；
  - 更新 `approve contract` 与 `gate verify contract` 校验新规格契约并同步 `configure-goal --write-scope`。
- **M2：Goal Planning 对齐与写范围重锚（先守卫，后退役）**
  - 先把 `cmd_check` 的写范围守卫切到 `PR Declared Slice Scope ⊆ Contract Allowed Write Scope`；
  - 新增 `loopx-flow todo plan <feature>`（接入 `todo.plan` 探针）并验证 Agent 原生 `todo add` 写入；
  - 执行 `delete-first` **退役 `loopx-flow todo sync`**（同步清理不再需要的 Story 表注入逻辑，保留 `todo done` 单任务增量守卫与隔离三元组校验）。
- **M3：多 PR 交付、`loopx_topic_v2` 与 `loopx-pr-program` 投影**
  - 实现 `pr create` / `pr update` 的 `loopx_topic_v2` 冲突防绕过检查与 Spec Anchor PR 支持；
  - 接入 `loopx-pr-program` 快照生产与 `diff_snapshot.py` 对账（落 `.loopx/cache/pr-program/<feature>/`）；
  - 支持 Sequential / Stacked / Parallel PR 的 `check` 收据锚定（Stacked PR rebase 重验、Parallel PR `scope_fingerprint` 校验）与证据隔离落盘。
- **M4：`merge` 减负、`close <feature>` 终验与合同演进兼容**
  - `loopx-flow merge <pr>` 改为单 PR 收尾（保留 `--close-feature` 兼容单 PR Feature）；
  - 实现 `loopx-flow close <feature>`（8 项终验 + `goal-acceptance verify --execute` + `05-evidence.md` 汇总 + ADR-0002 前向补偿）；
  - 实现 `Contract v1 → v2` 按 AC 影响面的历史证据保鲜与 stale 降级逻辑；更新 `status --next` 9 态只读投影与 ADR-0006 五态映射。
- **M5：存量兼容与 Real-CLI Canary 全量验收**
  - 存量 Feature 保留原 `goal_id` 与历史 Todo/Receipt；旧 `04-contract.md` 里的 Story Execution Table 仅作历史追溯文本，不阻塞 `status` / `doctor` / `close`；
  - 存量单 PR Feature 继续无缝通过 `merge --close-feature` 或 `merge` + `close` 完成交付；
  - 在隔离 `$LOOPX_TMP_DIR` Registry 下跑通全量 T01–T20 验收用例。

---

## 8. 实现验收门（`Implemented → Verified` 门槛，非 `Accepted` 门槛）

以下 T01–T20 必须在对应实现波次（M1–M5）合入 `Verified` 前真实跑通；本地 `loopx` 主路径必须使用 **Real Isolated CLI Canary**（真实 `loopx` 二进制 + 临时 `--registry` 与 `--runtime-root`，主仓 `.loopx/registry.json` 与 `~/.loopx` 0 残留），外部 GitHub 交互与故障注入使用严格校验 `argv` / `stdin` 的 **Contract Fake CLI**（[ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md) §5）：

| 编号 | 场景 | 验证类型 | 预期结果 |
|---|---|---|---|
| T01 | 创建 Feature（含多 worktree 重入） | Real Isolated CLI Canary | 仅在 canonical registry 创建一个 Goal 并可从所有 worktree 读回同一 `goal_id` |
| T02 | 同一 Feature 再次初始化 | Real Isolated CLI Canary | 幂等复用原 Goal，不重复创建 |
| T03 | Feature 包含多个 Story 或多条 Slice 分支 | Real Isolated CLI Canary | 不按 Story/分支数量自动创建 Goal |
| T04 | Feature 无 Story，但有 Technical Requirement、AC 与 `Allowed Write Scope` | Real Isolated CLI Canary | `approve contract`（Gate1）可通过 |
| T05 | Feature 缺失结构化 Requirement 或空 `Allowed Write Scope` | Real Isolated CLI Canary | Gate1 Fail-Closed 拒绝 |
| T06 | 一个 Story 需要多个执行阶段 | Real Isolated CLI Canary | `todo plan` + 原生 `todo add` 可产生多个 Todo 并保留三元组 |
| T07 | 一个 Todo 覆盖多个 Story 的工作 | Real Isolated CLI Canary | 追溯成立，不要求 Story 与 Todo 1:1 |
| T08 | Todo 全部 `done`，但 `goal-acceptance` 仍有未满足项 | Real Isolated CLI Canary | `close <feature>` 非 0 拒绝关闭，继续进入 frontier / replan |
| T09 | 退役 `todo sync` 后双层写范围守卫 | Real Isolated CLI Canary | `todo done` 拦截单 Todo 越界；`check` 拦截越出 `Slice Scope ⊆ Contract Allowed Scope` 的改动 |
| T10 | 同一 Feature 创建多个不同 Delivery Slice 的 PR（含 Spec Anchor + Slice） | Contract Fake CLI + Real CLI | 依赖与写范围隔离满足时允许创建并绑定同一 `goal_id` |
| T11 | 同一 Delivery Slice 重复创建 OPEN PR，或改 `slice_id` 但 `covers_acs`/`write_scopes` 实质重叠 | Contract Fake CLI | 退出码 2 阻断并提示冲突 PR 或显式 `supersede` / `--stack-on` |
| T12 | Stacked PR 父子 HEAD 祖先关系不成立，或父 PR 合入前拿旧收据进 Gate2 | Contract Fake CLI + Real CLI | 创建或 `merge` Fail-Closed 拒绝 |
| T13 | 多 PR 中单个 PR Gate2 通过并 `merge` | Contract Fake CLI + Real CLI | 仅合入该 PR 并刷新投影，其他 PR 与 Feature Goal 保持活跃不关闭 |
| T14 | 同一 PR HEAD 发生变化 | Contract Fake CLI | 原 Gate2 授权与旧 `change-quality` Receipt 失效 |
| T15 | 多 PR 中一个 PR 失败或被关闭未替代 | Contract Fake CLI + Real CLI | 其他独立 Slice PR 可继续，`close <feature>` 拒绝关闭 Feature |
| T16 | 所有 PR 合入，但 Feature-level AC 未满足或 `coverage != complete` | Contract Fake CLI + Real CLI | `close <feature>` 非 0 拒绝关闭 Goal |
| T17 | 所有 PR 合入、AC 满足，但必要 Evidence 缺失或被合同修订 `v1 → v2` 标为 stale | Contract Fake CLI + Real CLI | `close <feature>` 拒绝关闭直到受影响 AC 补证完成 |
| T18 | Feature Final Acceptance 8 项全部通过 | Real Isolated CLI Canary + Fake GH | `close <feature>` 执行 `goal-acceptance verify --execute`、生成 `05-evidence.md`、stop/retire/sync 并归档 |
| T19 | `close <feature>` 后置补偿部分失败 | Real Isolated CLI Canary + Fake GH | 读回 PR、Goal、Archive 真实状态并前向补偿，不建立第二状态机 |
| T20 | PR Program 快照 `complete=false` 或 `scope` 指纹失配 | Contract Fake CLI | 禁止覆盖基线/推进监控 `result_hash`，禁止放行 `close <feature>` |

---

## 9. 否决

本 ADR 明确否决以下设计：

1. **保留 `todo sync` 作为“可选第二注入通道”或半退化兜底**：违反 `delete-first` 反熵增原则；退役决策必须干净彻底。
2. **Story 一一映射 Todo**：把需求建模与执行规划混为一谈。
3. **一个 Story / PR / Worktree 一个 Goal**：破坏 `1 Feature : 1 Goal` 的统一授权、写边界与验收控制面。
4. **Program-level Goal : N Features**：使多 Feature 规格授权、验收和生命周期互相耦合。
5. **PR Merge 自动关闭 Goal**：将局部代码交付误认为 Feature 整体完成。
6. **Workflow 自建 Todo Planner / Feature 持久化状态机 / 独立 Trace Registry**：与 LoopX 控制面重复。
7. **为每个 PR 创建一个 Monitor Todo 或将快照写入 `.local/`**：重复 `loopx-pr-program` 集中监控，或破坏单行 `.gitignore: .loopx/` 隔离。
8. **Story 可选等于需求可选**：允许没有结构化 Requirement 或无 `Allowed Write Scope` 的 Feature 进入 Gate1。
9. **仅用作者自填 `slice_id` 字符串判重**：允许改名绕过同切片重复 PR 冲突控制。
10. **用 Todo 完成数量代替 Goal Acceptance，或仅凭相邻 PR 合入推断需求完成**。

---

## 10. 不做什么

本 ADR 不引入：

- 新的持久化 Workflow 执行状态机或第二套 Todo 状态/ID 体系；
- 新的 Goal 类型或跨 Feature Program-level Goal；
- Workflow 自有 PR 审批系统或自动绕过 Gate2 的多 PR 合并器；
- 独立的 Trace Registry 或 Evidence 数据库；
- 多 PR 模式的管线 B（Issue 修复仍保持单修复路径）；
- 按代码行数（LOC）切分 PR 的策略；
- 在本纯文档批次修改代码、`bin/loopx-flow`、`AGENTS.md` 或 `skills/**`（代码与规则同步在 `Accepted` 后按 M1–M5 实施）。

---

## 11. 参考实现与核验基线

### 核验时的源码基线说明（2026-12-04，基于 `main@ee8fea1`）

1. **LoopX-workflow 现码与 ADR 基线**：
   - [ADR-0008](0008-application-orchestration-layer.md)、[ADR-0009](./archive/0009-specification-authorization.md)、[ADR-0010](0010-command-contracts-and-execution-protocol.md)、[ADR-0011](./archive/0011-evidence-traceability-and-quality.md)、[ADR-0012](./archive/0012-delivery-authorization-and-recovery.md)、[ADR-0015](./archive/0015-todo-managed-execution-and-capability-probe.md)（含 r1）、[ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md)、[ADR-0019](./archive/0019-gate-signature-via-github.md)、[ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md) 均为 `Accepted`；
   - [ADR-0025](./archive/0025-gate1-decisions-checkpoint-not-a-precondition.md)、[ADR-0026](0026-review-governance.md)、[ADR-0027](./archive/0027-canonical-project-registry-for-linked-worktrees.md)（PR 已落地机制与单测，`Accepted` 待签批）及 [ADR-0028](0028-async-review-execution.md)（Stage 1 已合入，Stage 2 在 PR `#137`）；
   - **`todo sync` 现状**：[bin/loopx-flow](../../bin/loopx-flow)（`cmd_todo_sync` / `todo_check_scope_guard`）与 `lib/todo-sync.js`（M2 已按本 ADR 退役删除）已于 PR `#164` / `#166` 合入 `main`，因此本 ADR 的 M2 是对既成实现的正式退役演进；
   - **`goal-acceptance` 现状**：[bin/loopx-flow](../../bin/loopx-flow)（`merge_goal_acceptance_verify`）与 [lib/capability-probe.js](../../lib/capability-probe.js)（`PAYLOAD_CONTRACTS['goal-acceptance.verify']`）已于 PR `#130` 落地 `main`，采用无 `schema_version` 的真实字段结构契约，本 ADR 将其主战场迁移至 `close <feature>`；
   - **编号避让**：`docs/adr/0029-proof-field-list-additive.md` 已在远端 `origin/fix/issue-192`（PR `#150`）占用，故本 ADR 编号 `0030`。
2. **LoopX 原生能力基线（本机 `loopx 2.3.0` / 安装技能实测）**：
   - `loopx todo plan` 为只读规划检查点，由 Agent 消费后经原生 Todo CLI 写入；
   - `loopx-pr-program` Skill（含 `references/snapshot-contract.md` 与 `scripts/diff_snapshot.py`）支持 `loopx_pr_program_snapshot_v0`、需求覆盖追踪、依赖排序、单个 grouped `continuous_monitor` 与 `integration-branch` 组合，不负责单 PR 深度 Review、Approve 或 Merge；
   - `loopx issue-fix pr-gate-reconcile` 支持按已终态 PR 元数据核销对应 `user_gate`。

> 本 ADR 是目标态架构决策，在 Owner 签批 `adr-accepted` 并按 M1–M5 实施前，不代表上述目标命令（`todo plan`、`close <feature>`、`loopx_topic_v2`）已在 `main` 生效。
