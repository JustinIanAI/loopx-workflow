# Feature PRD: loopx-native-adaptation

- **Feature**: `loopx-native-adaptation`
- **LoopX Goal**: `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`（项目级 registry，只读锚定）
- **Spec Anchor 阶段**: Phase 0（Gate1 已由主人批准冻结，PR 转 Ready 待 Codex R1；零生产代码、零真实 registry 写入；仅授权最小更新既有治理测试快照）
- **产品决策来源**: [ADR-0036](../../../docs/adr/0036-native-loopx-project-state-completeness.md)（Accepted）、[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)（Accepted）
- **产品正文**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)

## 1. 最小目标

不强行将项目级 Goal 丢到 global 级。最小目标是补全 `loopx-workflow` 项目内所产生的 Goal、Todo、Evidence 等 LoopX 所需状态数据的完整性，使 LoopX 管家或 LoopX Workbench 切换到 `loopx-workflow` 项目级后能正常加载完整的 Goal / Todo / Evidence，而不是仅看到一个 Goal 名称。

当前只读事实（2026-12-15，未改写任何 registry）：

| 事实面 | 现状 | 造成的断层 |
|---|---|---|
| 项目级 Goal | `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 为 `active` / `primary`，`display_name` 为“loopx-workflow 与原生 loopx 执行链路断层需要修复，能让loopx-workflow尽可能完整的用上loopx的功能，让loopx也能看到l” | 原生 UUID 形式的 Goal ID 不被 `${feature}-goal` 假设识别 |
| `ACTIVE_GOAL_STATE.md` | 仅有 1 条 agent todo（“推进目标：...”），无 workflow 任务 Todo，无 `user_gate` | 切换项目级后任务与门禁不完整 |
| Goal 元数据 | `authority_sources=[]`、`coordination.write_scope=[]`、`registered_agents=["antigravity"]` | PRD/Design/Contract/Evidence/PR/review 没有原生 artifact 摘要回挂 |
| Workflow 身份解析 | 14 个文件共 33 处拼接 `${feature}-goal`；`featureFromGoalId` 只认 `-goal` 后缀 | `status --next` / Gate1 / check / merge 查询不存在的派生 Goal，无法读回真实状态 |

## 2. 用户与场景

- **LoopX 管家 / Workbench 用户**：把项目切到 `loopx-workflow` 项目级后，能看到带完整显示名、状态、`state_file`、`authority_sources`、`coordination` 与任务图的 Goal，而不是只看到名称或空的 Goal 占位。
- **主人（授权人）**：在项目级任务列表中能看到待决的 Gate1/Gate2 `user_gate` 与执行任务，并在既有授权流程中完成审批；授权必须仍由主人触发，workflow 不自动批准。
- **执行 Agent / Worker**：以统一 Resolver 使用明确的 `--goal-id <任意原生 Goal ID>`（含 `goal-<uuid>`）和冻结契约绑定，不再被 `/feature` 名称与 Goal 名的隐含绑定卡住。
- **审计与复审者**：能从项目级 registry 的 LoopX 原生 authority source 摘要读回 PRD、Design、Contract、05-evidence、PR 与 review 的稳定引用、revision、freshness 与 gate 摘要状态。

## 3. 覆盖的需求与 ADR 锚点

本胶囊不另写一套产品正文，产品需求以 [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md) 为准；本 Phase 0 不改该文件，也不虚构新的 `REQ-*` 编号。Slice 实现前按 AGENTS.md 在实现切片中更新 PRD/设计并保持 ADR-0036 修订清单一致。

| 既有需求 / ADR | 关联点 | 本次覆盖 |
|---|---|---|
| `REQ-FEATURE-GOAL-BINDING-1` | 1 Feature : 1 Goal、身份解析优先级、canonical registry 读回 | Slice 1：统一 Resolver、任意 Goal ID、完整元数据读回、消除硬编码 |
| `REQ-GOAL-PLANNING-1` | 原生 `todo plan` 检查点、原生 Todo CLI、隔离三元组与双层写范围 | Slice 2：显式幂等 `todo project`，保持 `todo plan` 只读 |
| `REQ-TODO-TRACE-1` | Todo 与 Requirement/Story/AC 的 `N:M` 原生追溯 | Slice 2：原生 Todo metadata/证据指针，不建 Trace Registry |
| `REQ-NATIVE-1` | claim/done 等以 LoopX 输出为准 | Slice 2/3：所有写入经 LoopX 原生命令，不自建判断 |
| `REQ-STATUS-NEXT-1` | 只读 `status --next`、自描述 JSON、不改状态 | Slice 1/2/3：投影完整 Goal 元数据、Todo/gate 与 artifact 新鲜度告警 |
| `REQ-EVIDENCE-1` / `REQ-EVIDENCE-FRESH-1` | 05-evidence 16 字段、六态、新鲜度只对齐 scope/head/contract | Slice 3：原生 authority source 摘要回挂与 revision/freshness 更新 |
| `REQ-CAPSULE-1` / `REQ-CAPSULE-2` | 胶囊职责与文件边界 | Phase 0：任务指定的六件套命名，Gate1 由主人裁决是否纳入规范 |
| `REQ-SLIMMING-1` / `REQ-SHORTCUT-1` | L0 单调棘轮、Never Cut、shortcut 到期约束 | 全部切片：只降不升、`delete-first`、不得新增并行路径 |
| `REQ-ADR-LIFECYCLE-1` | Active ≤12、ADR 索引与生命周期 | Phase 0：新增 ADR-0036（Gate1 后 Accepted）登记 Active（12/12） |
| [ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md) | Spec Anchor + Multi-PR Slice、`todo plan` 只读、N:M、五态 | 交付模型与切片边界 |
| [ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md) | L0 棘轮（25,643L 基线）与退役边界 | 所有实现切片的预算与 `delete-first` 约束 |

## 4. 三大核心交付切片（Phase 1 起，分别独立 PR）

| 切片 | 目标 | 主要产出（实现阶段） | 非目标 |
|---|---|---|---|
| Slice 1：Goal 身份统一 Resolver | 消除 20+ 处 `${feature}-goal` 硬编码，支持 `--goal-id goal-<uuid>` 与完整 Goal 元数据 | 统一 resolver；删除 14 文件 33 处硬编码；canonical registry 读回校验；完整元数据投影到 `status --next`/写路径 | 不创建/修改 Goal，不写真实 registry |
| Slice 2：原生 Todo 与 `user_gate` 幂等写投影 | 告别 `todo plan` 仅只读的空白态，让项目级 registry 实时呈现完整任务与门禁 | `loopx-flow todo project`；原生 `todo plan-batch`/`todo add`/`update`/`project-markdown`；Gate1/Gate2 `user_gate` 待决投影与授权后完成 | 不改 `todo plan` 只读，不自动授权，不恢复 Story 1:1 注入 |
| Slice 3：Evidence 原生 artifact 回挂 + 隔离 Canary | 把 PRD/Design/Contract/05-evidence/PR/review 摘要以 LoopX 原生 artifact 挂入项目级 registry | `loopx-flow evidence attach`；`register-authority-source`/`update-authority-source`（默认 `--no-global-sync`）；隔离 registry 完整性 Canary | 不强制 global sync，不复制正文，不改 Workbench 上游 |

## 5. 上游硬边界（客观记录，不掩盖）

1. **不强制同步到 global registry**：项目级 registry 是本次完整性的目标面；global registry 不是第二权威，evidence/todo 投影默认 `--no-global-sync`。
2. **Workbench v24 未消费 `goal_source_links`**：registry 层存在该字段，部分上游 chat/workspace discovery 使用它；Workbench v24 当前尚未消费，属于 loopx/Workbench 上游边界。本仓不私改上游、不伪造字段，通过 LoopX 原生 authority source / project materials 摘要链接提高项目级可读回性。
3. **无 change-quality 专用 UI**：Workbench v24 没有 change-quality 专用 UI；本仓继续以 LoopX 原生 change-quality 与 Git/GitHub 收据为权威，Evidence 摘要回挂使项目级至少可查询到来源、revision 与 gate 状态。
4. **`goal_channel_projection.artifacts` 当前未由 status.py 填充**：这是上游投影缺口；Slice 3 通过原生 authority-source 路径登记，不依赖未填充字段，也不修改上游收集器。
5. **Gate1 bootstrap 说明**：未改造的 `approve contract`/`verifyContractStage` 仍按 `${feature}-goal` 查询锁与 `user_gate`；本契约锚定真实项目级 Goal `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`。2026-12-15 主人已通过飞书批准 Gate1 冻结契约并接受 ADR-0036，授权以 PR 授权评论记录；原生锁/`user_gate` 仍不通过写真实 registry 或改绑派生 Goal 绕过，bootstrap 路径记录在 `01-decisions.md` D7/D9 与 `03-tasks.md`。

## 6. 非目标

- 不强制把项目级 Goal/Todo/Evidence 同步到 global registry。
- 不创建、拆分、重命名或关闭任何真实 Goal（包括 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`）。
- 不修改 Gate1/Gate2 授权主体、签名、契约锁、Receipt 与 `loopx-flow merge` 合入路径。
- 不改动 `lib/**`、`bin/**`、`scripts/**`、`package.json`、`docs/prd/**` 或 `docs/design/**`（Phase 0 写范围外）。
- 不新增第二份 `.loopx/registry.json`（ADR-0027），不新增自定义 registry schema，不在本地维护并行 Todo/Trace/Artifact 账本。
- 不修改 loopx/Workbench 上游代码来补齐 `goal_source_links` 消费或 change-quality UI。

## 7. 验收

最终验收以 [04-contract.md](04-contract.md) 的 AC 矩阵为准（AC-1 至 AC-12）；本 Phase 0 的完成条件是：六件套 + ADR-0036（Accepted）落盘、PR 指向 `main` 并由主人批准 Gate1 冻结契约（记录精确 head 授权评论、仅授权最小更新治理测试快照、转 Ready 待 Codex R1、未合入）、零生产代码与零真实 registry 写入，并按检查清单交付证据。
