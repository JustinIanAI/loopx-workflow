# ADR-0036：项目级 LoopX 状态完整性（Goal 身份统一、原生 Todo/Gate 幂等投影与 Evidence artifact 回挂）

- **状态**：Accepted
- **日期**：2026-12-15
- **关联**：
  - [ADR-0001](0001-product-source-of-truth.md)（产品正文与增量决策）
  - [ADR-0008](0008-application-orchestration-layer.md)（应用编排层定位与权威边界）
  - [ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令契约与执行协议）
  - [ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md)（历史 `todo sync` 与双层写范围，已被 ADR-0030 退役替代）
  - [ADR-0027](./archive/0027-canonical-project-registry-for-linked-worktrees.md)（linked worktree canonical registry）
  - [ADR-0030](0030-feature-object-model-and-multi-pr-delivery.md)（Feature 对象模型与多 PR 交付）
  - [ADR-0035](0035-slimming-guardrails-and-retirement.md)（精简护栏、ADR 生命周期与退役边界）
- **需求锚点**：`REQ-FEATURE-GOAL-BINDING-1`、`REQ-GOAL-PLANNING-1`、`REQ-TODO-TRACE-1`、`REQ-NATIVE-1`、`REQ-STATUS-NEXT-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-CAPSULE-1`、`REQ-CAPSULE-2`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1`、`REQ-ADR-LIFECYCLE-1`
- **关联设计**：[详细设计](../design/loopx-workflow-design.md)
- **关联胶囊**：`specs/features/loopx-native-adaptation/`（Phase 0 Spec Anchor，Gate1 已由主人于 2026-12-15 批准冻结）

## 背景

LoopX 是 Goal、Todo、Lease、Gate、Receipt、Change Quality、Goal Acceptance 等执行控制事实的唯一权威；`loopx-workflow` 只做跨权威的绑定、校验与投影（[ADR-0008](0008-application-orchestration-layer.md)、[ADR-0030](0030-feature-object-model-and-multi-pr-delivery.md)）。但在项目级 registry 上，workflow 执行链路与原生 LoopX 状态之间存在三处结构性断层：

1. **Goal 身份被硬编码为 `${feature}-goal`**：全仓 `lib/`、`bin/`、`scripts/` 共 14 个文件、33 处拼接 `${feature}-goal`；`lib/feature-identity.js` 的 `featureFromGoalId()` 只识别 `-goal` 后缀，`parseBranchIdentity()` 直接把 `feature/<name>` 推导为 `<name>-goal`。实际项目级 Goal 使用原生 UUID 形式 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`，导致 `loopx-flow status --next loopx-native-adaptation`、Gate1 契约锁校验、`check`/`pr`/`merge` 等命令只能查询不存在的 `loopx-native-adaptation-goal`，无法读回真实 Goal 的状态、`display_name`、`state_file`、`authority_sources`、`coordination` 与任务图。
2. **Todo 与 user_gate 没有完整投影到项目级 registry**：真实项目级 registry 中的 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 只有 1 条 agent todo（`推进目标：...`），没有 workflow 任务 Todo，也没有 Gate1/Gate2 的 `user_gate` 待办或授权结果；`ACTIVE_GOAL_STATE.md` 仅见单条目标推进项。ADR-0030 决策 5 退役了 `todo sync` 机械注入并保留 `todo plan` 只读检查点；LoopX 2.4.2 已提供 `todo plan-batch`、`todo add/update/complete/supersede` 与 `todo project-markdown` 等原生写入能力，但 workflow 尚未把它们接成显式、幂等的投影路径，导致 LoopX 管家或 Workbench 切换到项目级后看不到完整任务与门禁。
3. **Evidence 类产物只留在 Git/GitHub 与本地缓存**：PRD、Design、Contract、`05-evidence.md`、PR 与 review 摘要没有以 LoopX 原生 artifact/authority source 形式挂入项目级 registry。LoopX 2.4.2 的 `register-authority-source` / `update-authority-source` 可将项目材料写入 `goals[].authority_registry.project_materials`（`source_ref` 仅保存哈希/脱敏结果，不存原文，并支持 `--no-global-sync`），但 workflow 尚未使用。同时上游存在已知边界：Workbench v24 尚未消费 registry 层的 `goal_source_links`、没有 change-quality 专用 UI，`status.py` 当前未填充 `goal_channel_projection.artifacts`；这些属于 loopx/Workbench 上游边界，本仓不通过私改 schema 绕过。

2026-12-15 在真实项目级 registry 的只读观察表明：目标 Goal 的 `display_name` 为“loopx-workflow 与原生 loopx 执行链路断层需要修复，能让loopx-workflow尽可能完整的用上loopx的功能，让loopx也能看到l”，状态 `active`、`role=primary`、`state_file=.loopx/goals/goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5/ACTIVE_GOAL_STATE.md`、`authority_sources=[]`、`coordination.write_scope=[]`、`storage_target=provider sqlite/hard_lease`、`registered_agents=["antigravity"]`。这正说明最小目标不是把项目级 Goal 丢到 global 级，而是补全项目级 Goal、Todo、Evidence 等状态数据的完整性，让 LoopX 管家或 Workbench 切换到 `loopx-workflow` 项目级后能正常加载完整状态，而不是只看到一个 Goal 名称。

## 决策

### D1 统一 Goal/Feature 身份 Resolver，delete-first 消除 `${feature}-goal` 硬编码

1. **唯一 Resolver**：由 `lib/feature-identity.js` 作为唯一身份解析入口；任何命令、review 治理或 closeout 不再自行拼接 Goal ID。解析输入至少包含 `cliFeature`、`cliGoalId`、`cliSlice`、分支名、PR `loopx-meta`、当前 Feature 的冻结 `04-contract.md` 的 `LoopX Goal` 绑定以及 canonical 项目 registry 读回结果。
2. **解析优先级（冻结契约绑定为 Feature 主绑定）**：
   - ① 显式 `--feature` / `--goal-id`；
   - ② 冻结 `04-contract.md` 的 `LoopX Goal` 与 PR `loopx-meta`（若两者同时存在且不一致，Fail-Closed，报 `GOAL_BINDING_CONFLICT`）；
   - ③ 分支前缀 `feature/<name>[/<slice>]`；仅用于确定 Feature，不再据此推导 Goal；
   - ④ 无法唯一解析时 Fail-Closed。
3. **原生任意 Goal ID 支持**：接受 `goal-<uuid>`、`<feature>-goal` 或任何合规 Goal ID；`featureFromGoalId()` 仅作为显式 ID 时的辅助映射，不再要求 `-goal` 后缀。`1 Feature : 1 Goal` 绑定必须能从 canonical 项目 registry 读回验证；缺失、歧义或与契约不一致时写路径 Fail-Closed。
4. **完整 Goal 元数据投影**：Resolver 返回 `goal_id` 与从 canonical registry 读回的完整元数据（`id`、`display_name`、`status`、`role`、`repo`、`state_file`、`authority_sources`、`coordination`、`storage_target`、`registered_agents` 等），`status --next` 与相关只读命令投影这些字段，使项目级可见的是完整 Goal 而不只是名称。
5. **旧胶囊只读兼容边界**：仅当不存在显式参数、冻结契约绑定与 PR meta 时，Resolver 可对历史无绑定胶囊返回 `legacy_derived=true` 的 `<feature>-goal` 只读投影；所有写路径（`approve`、`check`、`pr`、`merge`、`todo` 写操作、evidence 投影）必须拒绝 `legacy_derived`，不得为旧命名制造影子 Goal。兼容分支必须在唯一 Resolver 内实现并用 `// shortcut:` 标注到期波次，其它 14 个文件中的 33 处硬编码全部删除。
6. **禁止第二 registry**：严格遵循 [ADR-0027](./archive/0027-canonical-project-registry-for-linked-worktrees.md)，linked worktree 只解析 canonical 主 checkout 的项目 registry；不得在 worktree 或临时目录创建第二份 `.loopx/registry.json`。

### D2 原生 Todo 与 `user_gate` 幂等写投影

1. **保持 `todo plan` 只读契约不变**：ADR-0030 决策 5 不动摇；`loopx-flow todo plan` 继续是只读规划检查点，零写入。新增能力不是重建第二套 Planner 或并行 Todo 状态。
2. **新增显式投影命令**：新增 `loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`：
   - 默认 dry-run，只有显式 `--execute` 才调用 LoopX 原生 Todo 写命令；
   - 先通过统一 Resolver 拿到冻结契约绑定的 Goal ID，再调用原生 `loopx todo plan` / `todo plan-batch` 检查点；将契约任务与 `AC`/`REQ` 追溯引用规范化为原生批量提案（`loopx_planning_batch_proposal_v1`）或逐条调用原生 `todo add --operation-id`；
   - 投影时透传隔离三元组 `task_domain=code`、`task_repository`（来自真实 remote）与非空 `required_write_scopes`（来自契约声明）；若原生命令参数限制无法一次携带，则通过原生 `todo update --update-operation-id --update-expected-provider-revision` 补全，禁止直接改写 registry JSON；
   - 完成后调用原生 `loopx todo project-markdown --goal-id <resolved> --provider-revision <rev> --execute` 将 Todo 区渲染进 `ACTIVE_GOAL_STATE.md`，使 Workbench/管家读取活动状态时看到完整任务，而不是仅看到展示缓存。
3. **幂等键与漂移处理**：
   - 任务 Todo 的稳定 `operation_id` 形如 `wf-task:<feature>:<contract_sha12>:<task_key>`；Gate 项形如 `wf-gate:<feature>:gate1:<contract_sha12>` 或 `wf-gate:<feature>:gate2:<pr_number>:<head12>`；
   - 同一键重复执行以原生 `operation-id` 重放为权威（`already_exists=true` 即幂等成功），不维护本地操作账本，不自行实现第二套判重；
   - 冻结契约 SHA 漂移时不得静默覆盖旧 Todo；未完成旧 Todo 必须先经原生 `todo claim`（如需要）与显式 `--supersede <todo-id>`/`todo update` 处理，否则 Fail-Closed，不删除历史、不写轨迹副本。
4. **`user_gate` 门禁投影与授权边界**：
   - `todo project --execute` 可为未决的 Gate1/Gate2 幂等创建 `role=user`、`task_class=user_gate`、带 `decision_scope` 与 `--global-gate` 的原生 Todo，文本明确为“等待主人授权”，状态保持 open；它只表达门禁存在，不构成授权；
   - 只有授权人触发的 `loopx-flow approve contract`（Gate1）与 `loopx-flow release-approve`（Gate2）才能以原生 `todo complete --decision-outcome approve --evidence <evidence>` 或等价原生更新完成对应 `user_gate`，并复用稳定 update operation id；重复执行同结果幂等，决策冲突（已有 reject/cancel 或证据不一致）Fail-Closed；
   - Gate1/Gate2 的评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、`release-approve` 授权语义与审批真实性完全不改；worker/agent 不得自我授权或自动完成 `user_gate`。
5. **不恢复 Story 1:1 机械注入**：`todo project` 由显式调用触发，`approve contract` 不因任务投影而自动注入 Story Todo；Requirement/Story/AC 与 Todo 是 `N:M` 追溯，使用原生 Todo 文本/`target_key`/证据指针表达，不建独立 Trace Registry（`REQ-TODO-TRACE-1`）。
6. **写范围守卫保持**：`lib/write-scope-guard.js` 的双层写范围边界不变；`check` 仍按 `PR Declared Slice Scope ⊆ Contract Allowed Write Scope` 核验，`todo done` 仍按单 Todo `required_write_scopes` 核验。

### D3 Evidence 以原生 artifact/authority source 摘要回挂项目级 registry

1. **只用原生接口，不造自定义字段**：以 LoopX 2.4.2 原生 `register-authority-source` / `update-authority-source`（写入项目级 registry `goals[].authority_registry.project_materials`）作为 artifact 回挂机制；`--no-global-sync` 为默认，不强制刷新 global registry，也不把项目级状态复制到 global 作为第二权威。
2. **稳定 artifact 清单与 source-id**：为每个 Feature/切片登记 PRD、Design、Contract、`05-evidence`（含切片证据）、PR 摘要、review 摘要六个类别：
   - `wf.<feature>.prd` → `00-prd.md`（`source_kind=doc`、`role=workflow_prd`）；
   - `wf.<feature>.design` → `02-design.md`（`source_kind=doc`、`role=workflow_design`）；
   - `wf.<feature>.contract` → `04-contract.md`（`source_kind=doc`、`role=workflow_contract`，`revision=sha256`）；
   - `wf.<feature>.evidence.<scope>` → `05-evidence.md` 或 `evidence/<slice>.md`（`source_kind=doc`、`role=workflow_evidence`，`revision=gate fingerprint`）；
   - `wf.<feature>.pr.<number>` → PR URL 摘要（`source_kind=github_pr`、`role=change_request`，`revision=<head40>`）；
   - `wf.<feature>.review.<pr>.<head12>` → review verdict 摘要（`source_kind=review`、`role=review_verdict`，`owner_status`/`gate_status` 记录 verdict）。
   原生 source-id 采用 LoopX 2.4.2 合规点号编码（满足 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`）；查询兼容见 `05-evidence.md` §14.7：原生 `loopx authority-sources --goal-id <gid>` 返回 `id=wf.<feature>.*`，本仓命令 JSON 兼容输出 `logical_source_id=wf:<feature>:*`（单向确定性映射，仅按已定义字段段解析），不修改原生 registry schema。
3. **摘要而非原文、脱敏由原生负责**：`source_ref` 传入仓库相对路径或 GitHub URL，由 LoopX CLI 哈希/脱敏后仅保存受管引用与元数据；本仓不把 PRD/证据正文、私有路径或凭据写入 registry。`05-evidence.md` 仍是 Git 证据正文权威（`REQ-EVIDENCE-1`），registry 中只保存稳定 `source-id`、类别、角色、revision、freshness、owner/gate 摘要状态，Workbench 可据此定位与校验。
4. **新鲜度与更新**：定义连续性状态 `current` / `stale` / `pending` / `unavailable`（按原生 metadata 字段写入，非自定义 schema）：
   - 文件 SHA、`Head`、`contract_revision` 或 PR head 变化时，通过 `update-authority-source` 更新 `revision`/`freshness`，不得把旧 head 的 review 或过期证据保留为 `current`；
   - review 摘要按 `pr:head12` 绑定精确 head，新 head 产生新条目并把旧 head 标记为 `stale`；
   - `05-evidence` 由 `check`/`ingest` 生成后更新对应 evidence source 的 revision/freshness。
5. **触发点与降级边界**：
   - 新增显式 `loopx-flow evidence attach <feature> [--slice <id>] [--pr <number>] [--dry-run|--execute]` 用于手工补挂与幂等修复；
   - 在 `approve contract`（Gate1 完成后登记 contract/PRD/Design）、`check`（成功后登记 evidence）、`pr create/update/ready`（登记 PR 摘要）与 `review`（登记精确 head verdict 摘要）后调用同一幂等投影函数；
   - 投影失败只产生明确 WARN 与 `status --next` 漂移/陈旧告警，不改变 Gate1/Gate2/Receipt 的权威结论，不把辅助可见性失败伪装成门禁成功或失败。
6. **隔离 registry Canary**：新增隔离 `LOOPX_REGISTRY` / `LOOPX_TMP_DIR` / 临时仓库的完整性 Canary 测试，实际调用 LoopX 2.4.2 CLI（禁止仅 mock）：验证 Goal 元数据、Todo、`user_gate`、六类 authority source 均可经 `loopx status --goal-id --include-task-graph --format json`、`loopx todo list`、`loopx authority-sources --goal-id` 与 canonical registry JSON 读回；验证第二次投影幂等无重复、`--no-global-sync` 下 global/其他 registry 字节或哈希不变、临时 worktree 不产生第二份 `.loopx/registry.json`。

### D4 三片交付与 L0 单调棘轮约束

1. 按 ADR-0030 Spec Anchor + Slice PR 交付，本 ADR 只立目标态决策；实现拆为三个独立 Slice PR，各自独立 Gate2：
   - Slice 1：Goal 身份统一 Resolver + 完整 Goal 元数据读回 + 删除 14 文件 33 处 `${feature}-goal` 硬编码；
   - Slice 2：原生 Todo 与 `user_gate` 幂等写投影（`todo project`、原生 `plan-batch`/`todo add`/`project-markdown`/`complete`）；
   - Slice 3：Evidence 原生 artifact 回挂（`evidence attach` + `register-authority-source`/`update-authority-source`）与隔离 registry 完整性 Canary。
2. **L0 棘轮**：以 V1.2.2 当前生产面基线 **25,643L**（`slimming-baseline.json`，`current_wave=3`）为起点，后续每个 Slice 必须遵守逐模块单调不增（[ADR-0035](0035-slimming-guardrails-and-retirement.md) 与 `scripts/l0-ratchet.js`）；坚持 `delete-first` 删除硬编码旧路径，不得以新增并行路径绕过预算；任何必要的临时兼容必须以 `// shortcut: <reason>; target=ADR-0036; remove-by=Wave-N` 标注。
3. 本 Phase 0 Spec Anchor 仅提交胶囊与 ADR（Gate1 冻结后为 Accepted），零生产代码变更、零 registry 写入；实现 PR 必须按各自声明写范围执行，并在实现前按 `AGENTS.md` 更新本 ADR 的 PRD/设计归口。

## 否决

- **否决把项目级状态强制同步到 global registry**：最小目标是项目级 Goal/Todo/Evidence 完整可读，global 不是第二权威；强制 `sync-global` 会制造跨项目泄漏与双份状态漂移。
- **否决私改 registry schema / 新建第二 registry / 自建 artifact 账本**：不新增自定义字段、不在 worktree 建 `.loopx/registry.json`、不在本地维护并行 Todo 或 trace 账本；只用 LoopX 原生命令与原生字段。
- **否决继续以分支名推导 `${feature}-goal` 或给 Feature 名/Goal ID 建别名映射**：身份必须由显式参数、冻结契约绑定、PR meta 与 canonical registry 读回共同确定；硬编码或别名映射会掩盖断层。
- **否决让 `todo plan` 变成写命令或把 `approve` 重新耦合为 Story 机械注入**：`todo plan` 只读契约必须保留；写投影显式可选，`N:M` 追溯不回退到 1:1。
- **否决把 PRD/证据正文复制进 registry 或直接改写 `ACTIVE_GOAL_STATE.md`**：registry 仅保留原生受管摘要与脱敏引用；状态文件只能经原生 `todo`/`project-markdown` 命令维护。
- **否决在本仓修改 loopx/Workbench 上游代码来假装消费 `goal_source_links`/artifacts**：上游边界客观记录，本仓通过原生 authority source 摘要确保项目级可查询和可读回。

## 修订

- **PRD**（[loopx-workflow.md](../prd/loopx-workflow.md)）：后续实现切片按本 ADR 更新——
  - 修订 `REQ-FEATURE-GOAL-BINDING-1`：补充冻结契约 `LoopX Goal` 与 PR `loopx-meta` 一致优先于分支、支持任意原生 Goal ID、读回完整 Goal 元数据、旧胶囊只读 `legacy_derived` 写路径禁用；
  - 修订 `REQ-GOAL-PLANNING-1`：补充 `todo project` 显式幂等写投影（原生 `todo plan-batch`/`todo add`/`todo update`/`project-markdown`）、`user_gate` 待决投影与授权后完成语义、`todo plan` 只读保持；
  - 修订 `REQ-TODO-TRACE-1`：补充通过原生 Todo metadata/证据指针承载 AC/REQ `N:M` 追溯，不建 Trace Registry；
  - 修订 `REQ-EVIDENCE-1` / `REQ-EVIDENCE-FRESH-1`：补充原生 authority source artifact 摘要回挂、revision/freshness 更新与 `--no-global-sync` 默认；
  - 修订 `REQ-STATUS-NEXT-1`：补充完整 Goal 元数据、原生 Todo/user_gate 与 artifact 失效告警投影；
  - 修订 `REQ-ADR-LIFECYCLE-1` / `REQ-CAPSULE-1`：本 ADR 进入 Active 后 Active 上限仍为 ≤12（当前 12 份）；本胶囊采用任务指定的 `00-prd/01-decisions/02-design/03-tasks/04-contract/05-evidence` 命名，是否把该命名变体纳入胶囊规范由 Gate1 主人裁决。
- **设计**（[loopx-workflow-design.md](../design/loopx-workflow-design.md)）：后续实现切片更新 §3.1 命令契约（新增 `todo project`、`evidence attach`）、§9 资产结构与 Goal 标识（不再写死 `<feature>-goal`）、§9.1 五态模型投影、§10 失败矩阵（resolver 冲突/幂等/artifact 失败 WARN）与 §13 精简护栏（ADR-0036 shortcut 到期波次）。
- **退役**：不退役任何现存 Active ADR；历史 `todo sync`（[ADR-0016](./archive/0016-todo-sync-and-write-scope-boundary.md)）的退役结论保持，不因本 ADR 回流。ADR-0035 的 Active 名单在 0036 生命期内保持 ≤12；若后续归档旧 ADR，再按 [ADR-0035](0035-slimming-guardrails-and-retirement.md) D2 处理。

## 不做什么

- 不修改或重启 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 的真实状态；本 Phase 0 不写任何真实 registry，不运行 `approve`/`release-approve`，不关闭或变更 Goal 生命周期。
- 不创建新 Goal、不拆分/合并 Goal、不改变 `1 Feature : 1 Goal`。
- 不改变 Gate1/Gate2 授权主体、签名、契约锁、Receipt、Change Quality 或合并权威；不绕过 `loopx-flow merge`。
- 不改动 `loopx` CLI/Workbench v24 上游实现；`goal_source_links` 消费与 change-quality 专用 UI 缺失仅作为已知上游边界记录，本仓以原生 authority source 摘要回挂保证项目级可读回。
- 不在 Global registry 强制同步，不添加自定义 registry 字段，不把 PRD/证据正文或私有路径写入 registry。
- 不在本 ADR 的 Phase 0 阶段修改 `lib/**`、`bin/**`、`scripts/**`、`package.json`、`docs/prd/**` 或 `docs/design/**`；实现另开 Slice PR 并经 Gate 授权。
