# Feature Contract & Tasks: loopx-native-adaptation

- **Contract-Status**: FROZEN & APPROVED
- **Feature Branch**: `feature/loopx-native-adaptation`
- **LoopX Goal**: `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`
- **Primary ADR**: `ADR-0036`（Accepted；[0036-native-loopx-project-state-completeness.md](../../../docs/adr/0036-native-loopx-project-state-completeness.md)）
- **Delivery Model**: Spec Anchor + 3 Slice PR（ADR-0030；[0030-feature-object-model-and-multi-pr-delivery.md](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)）
- **Gate 状态**: Gate1 已由主人批准冻结（2026-12-15），PR #225 记录绑定精确契约 SHA/head 的授权评论并转 Ready 待 Codex R1 独立审查；未运行 `approve`、未 Merge；零生产代码变更、零真实 registry 写入
- **Gate 1 授权记录**: 2026-12-15 主人经飞书 Card 2.0 决策卡片一键批准（消息 `om_x100b7d259ee5f4a0c0a452cacaf6184`；`request_id=item22_pr225_phase0_gate1_01`；`choice=approve_gate1_pr225`）冻结本契约并接受 ADR-0036，同时授权最小更新既有治理测试快照（`tests/unit/slimming-wave0-guardrails.test.js` 的 Active ADR 快照；`tests/unit/adr-status-drift.test.js` 随 ADR-0036 转 Accepted 自然通过）；PR #225 上由 `accepted_by=JustinIanAI` 按 `loopx-flow approve contract --prepare` 格式发布 gate=1 授权评论及绑定精确 head 的 `adr-accepted` 评论
- **最小目标**: 补全 `loopx-workflow` 项目级 Goal / Todo / Evidence 状态完整性，使 LoopX 管家或 Workbench 切换到项目级后能加载完整状态；不强制同步到 global registry。

## 1. 结构化 Requirement

### 1.1 既有需求锚点（docs/prd/loopx-workflow.md，Phase 0 不改动）

- `REQ-FEATURE-GOAL-BINDING-1`：1 Feature:1 Goal；绑定写入冻结 `04-contract.md` 并从 canonical registry 读回校验；身份解析优先级与无法唯一解析 Fail-Closed；Slice 1 统一 resolver。
- `REQ-GOAL-PLANNING-1`：在绑定的 Goal 上下文通过原生 `todo plan` 检查点与原生 Todo CLI 产生；不维护独立 Planner/并行 Todo 状态；保留隔离三元组与双层写范围守卫；Slice 2 显式 `todo project`。
- `REQ-TODO-TRACE-1`：Todo 与 Requirement/Story/AC `N:M` 追溯；原生数据为准；不建独立 Trace Registry。
- `REQ-NATIVE-1`：claim/done 等结果以 LoopX 输出为准，编排器不做第二套判断。
- `REQ-STATUS-NEXT-1`：`status --next` 只读、自描述 JSON，不执行操作/不写文件/不改 Goal/Todo/Lease/Gate。
- `REQ-EVIDENCE-1` / `REQ-EVIDENCE-FRESH-1`：`05-evidence.md` 16 字段、六态、Freshness 对齐 `scope_fingerprint`/`headRefOid`/`contract_revision`；Slice 3 artifact 回挂不替代 Git 证据权威。
- `REQ-CAPSULE-1` / `REQ-CAPSULE-2`：胶囊文件与职责；本胶囊命名变体由 Gate1 主人裁决。
- `REQ-SLIMMING-1` / `REQ-SHORTCUT-1`：L0 生产面单调棘轮（V1.2.2 基线 25,643L）与 `// shortcut:` 到期格式。
- `REQ-ADR-LIFECYCLE-1`：Active ADR ≤12 与双向索引；新增 ADR-0036 登记为第 12 份（Accepted）。

### 1.2 Technical Requirements（TR）

- **TR-1** 统一 Goal/Feature Resolver：`lib/feature-identity.js` 为唯一入口；优先级为显式 `--feature`/`--goal-id` > 冻结契约 `LoopX Goal` 与 PR `loopx-meta`（须一致） > 分支前缀 `feature/<name>[/<slice>]`；支持 `goal-<uuid>` 与任意合规 Goal ID；冲突/歧义/缺失 Fail-Closed。
- **TR-2** 完整 Goal 元数据：从 canonical 项目 registry 读回 `1 Feature:1 Goal` 校验，返回 id/display_name/status/role/repo/state_file/authority_sources/coordination/storage_target/registered_agents，并在 `status --next` 只读投影；禁止第二份 `.loopx/registry.json`（ADR-0027）。
- **TR-3** Delete-first 去硬编码：删除 `lib/feature-identity.js`、`lib/feature-closeout.js`、`lib/review-governance.js` 与 `lib/workflows/{approve,auth-gate,check,core,issue,merge,pr,review,runtime,status,todo}.js` 共 14 文件 33 处 `${feature}-goal`；仅 resolver 内允许带 `// shortcut:` 的历史只读兼容，写路径拒绝 `legacy_derived`。
- **TR-4** 原生 Todo 幂等写投影：新增 `loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`；默认 dry-run，只有 `--execute` 写；保持 `todo plan` 只读；经原生 `plan-batch`/`todo add --operation-id`/`todo update`/`project-markdown` 投影；隔离三元组 `task_domain=code`/`task_repository`/`required_write_scopes` 缺一 Fail-Closed；契约漂移需显式 supersede/update；不建本地账本与 Trace Registry。
- **TR-5** `user_gate` 幂等投影：待决 Gate1/Gate2 可显式投影为原生 `role=user`、`task_class=user_gate`、带 `decision_scope`/`--global-gate` 的 open Todo；仅授权 `approve contract`/`release-approve` 可 `--decision-outcome approve --evidence` 完成；重复同结果幂等，冲突 Fail-Closed；不自动授权、不改 Gate1/Gate2 授权/签名/锁语义。
- **TR-6** Evidence 原生 artifact 回挂：经原生 `register-authority-source`/`update-authority-source`（默认 `--no-global-sync`）将 PRD/Design/Contract/05-evidence/PR/review 六类摘要挂入项目级 `authority_registry.project_materials`；稳定原生 source-id 为 `wf.<feature>.<kind>[...]`（满足 LoopX 2.4.2 校验 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`；点号原生 ID 规范及查询兼容见 `05-evidence.md` §14.7）；`source_ref` 交由 LoopX 哈希脱敏；不复制正文/敏感路径；revision/freshness 随文件 SHA/head/contract_revision 更新，旧 head 标 `stale`。
- **TR-7** 隔离 Registry 完整性 Canary：临时仓库 + 隔离 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR` + 真实 LoopX 2.4.2 CLI 验证 Goal/Todo/user_gate/六类 artifact 可读回、二次投影幂等、无第二 `.loopx/registry.json`、global/other registry 与真实项目 registry 哈希/mtime 不变。
- **TR-8** L0 棘轮与边界：后续每个 Slice PR 遵守逐模块单调不增与总行数不高于切片前基线（25,643L 起点）；优先 delete-first；不强制 global sync；不改 Workbench/loopx 上游代码；不修改真实 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 状态；不直推 `main`。

## 2. AC 矩阵

| AC | Slice | 关联 TR / REQ | 可核验断言 |
|---|---|---|---|
| AC-1 | Phase 0（本 Spec Anchor PR） | TR-8 / `REQ-EVIDENCE-1` | Ready PR 指向 `main`：改动仅限 `specs/features/loopx-native-adaptation/**`、`docs/adr/**`（含 README 索引）与 Gate1 授权的最小治理测试快照 `tests/unit/slimming-wave0-guardrails.test.js`；无 `lib/**`、`bin/**`、`scripts/**`、`package.json` 改动；四门禁 exit 0；纯文档子集 docs-static-check 3 项 PASS（混合测试 diff 按脚本设计返回 3）；真实 LoopX registry 哈希/mtime 不变；PR 不自行 Merge |
| AC-2 | Slice 1 | TR-1、TR-2 / `REQ-FEATURE-GOAL-BINDING-1`、`REQ-STATUS-NEXT-1` | Resolver 接受显式 `--goal-id goal-<uuid>`（含真实 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`）；显式/契约/PR meta 冲突、缺失、多 Goal 歧义均 Fail-Closed 非 0；`status --next` 只读投影完整 Goal 元数据（display_name/status/state_file/authority_sources/coordination/registered_agents 等） |
| AC-3 | Slice 1 | TR-3 / `REQ-FEATURE-GOAL-BINDING-1` | `lib/`、`bin/`、`scripts/` 中 `${feature}-goal` 硬编码从 14 文件 33 处清零（仅 resolver 唯一 legacy 只读兼容分支带 `// shortcut:`）；写路径使用 legacy 派生时返回 `GOAL_LEGACY_WRITE_FORBIDDEN`；`1 Feature:1 Goal` 读回校验生效；全仓无第二 `.loopx/registry.json` |
| AC-4 | Slice 1 | TR-1、TR-2、TR-8 / `REQ-FEATURE-GOAL-BINDING-1` | 定点测试覆盖优先级/冲突/旧胶囊只读/写拒绝/完整元数据/歧义；真实项目级 registry 只读回归通过；`npm run verify` 全绿且 L0 逐模块不增（目标净删除）；既有 Gate1/Gate2 安全断言零弱化 |
| AC-5 | Slice 2 | TR-4 / `REQ-GOAL-PLANNING-1`、`REQ-TODO-TRACE-1` | `loopx-flow todo plan` 仍零写入；`todo project` 默认 dry-run 零写入，仅 `--execute` 写；使用原生 `todo plan-batch`/`todo add --operation-id`/`todo update`/`project-markdown`；隔离三元组缺一非 0；二次执行幂等无重复；契约 SHA/revision 漂移未显式 `--supersede` 非 0 且不覆盖历史；无本地 Todo 账本 |
| AC-6 | Slice 2 | TR-5 / `REQ-GOAL-PLANNING-1`、`REQ-NATIVE-1` | 待决 Gate1/Gate2 以原生 `role=user`、`task_class=user_gate`、`decision_scope`、`--global-gate` open Todo 呈现；仅授权人触发的 `approve contract`/`release-approve` 以 `--decision-outcome approve --evidence` 完成；重复同结果幂等，冲突（reject/cancel/证据不一致）Fail-Closed；worker 无法自动授权；Gate1 锁/评论签名/Gate2 rebind 不弱化 |
| AC-7 | Slice 2 | TR-4、TR-7 / `REQ-NATIVE-1`、`REQ-STATUS-NEXT-1` | 隔离 registry 真实 CLI 测试中 `loopx status --goal-id --include-task-graph`、`loopx todo list` 与 `ACTIVE_GOAL_STATE.md` 可见完整任务与 user_gate；临时 worktree 无第二 `.loopx/registry.json`；`todo plan` 只读断言与既有写范围守卫测试通过 |
| AC-8 | Slice 3 | TR-6 / `REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1` | `evidence attach` 默认 dry-run、仅 `--execute` 写入；六类 artifact（PRD/Design/Contract/05-evidence/PR/review）以稳定原生 source-id `wf.<feature>.<kind>`（满足 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`）写入原生 authority_registry.project_materials；默认 `--no-global-sync`；`source_ref` 经 LoopX 哈希脱敏、无原文/凭据落盘；`loopx authority-sources` 可按点号原生 ID 读回 role/revision/freshness/gate 摘要 |
| AC-9 | Slice 3 | TR-6 / `REQ-EVIDENCE-FRESH-1`、`REQ-STATUS-NEXT-1` | 文件 SHA/head/contract_revision 变化时经 `update-authority-source` 更新 revision/freshness；旧 head review/PR 不保留 `current`；`05-evidence` 仍为 Git 证据权威；投影失败仅 WARN 与 status 告警，不伪造 Gate/Receipt 结论 |
| AC-10 | Slice 3 | TR-7 / `REQ-EVIDENCE-1`、`REQ-NATIVE-1` | 隔离 registry 完整性 Canary 使用真实 LoopX 2.4.2 CLI（非 mock）：Goal 完整元数据、Todo、user_gate、六类 artifact 均可从原生读回命令与 canonical registry JSON 验证；二次投影幂等；global/other registry 哈希与真实项目 registry/`goal-d6ce7145...` 状态不变 |
| AC-11 | Slice 1–3 | TR-8 / `REQ-SLIMMING-1`、`REQ-SHORTCUT-1` | 每个 Slice PR 独立 Gate2 合入；`npm run verify` 全绿；L0 逐模块与总行数不高于切片前基线（25,643L 起点）；临时兼容均带合法 `// shortcut:`；涉及 PRD/设计修订先于实现且不修改冻结契约改绑 Goal |
| AC-12 | 全阶段 | TR-8 / `REQ-AUTHORITY-1`、`REQ-ORCHESTRATE-1` | 不强制 global sync；不新增自定义 registry schema 或第二 registry；不修改 Workbench/loopx 上游代码；不创建/拆分/关闭 Goal；不改变 Gate1/Gate2 授权与 `loopx-flow merge` 权威；不直推 `main`；上游边界（Workbench v24 未消费 `goal_source_links`、无 change-quality 专用 UI、`status.py` artifacts 未填充）在文档中客观记录 |

## 3. Scope

- **In scope（后续 Slice 实现阶段）**：统一 Goal/Feature 身份 resolver 与完整元数据投影；删除 `${feature}-goal` 硬编码；原生 Todo 与 `user_gate` 显式幂等写投影；Evidence 原生 authority-source artifact 摘要回挂；隔离 registry 完整性 Canary；相应 PRD 与设计修订。
- **Out of scope**：强制同步到 global registry；创建/修改/关闭真实 Goal；改变 Gate1/Gate2 授权主体与签名；修改真实 registry（Phase 0 绝对禁止）；修改 loopx/Workbench 上游；新增自定义 registry schema、第二 `.loopx/registry.json`、并行 Todo/Trace/Artifact 账本；将 PRD/证据正文复制入 registry。
- **Allowed Write Scope**: `specs/features/loopx-native-adaptation/**`, `docs/adr/**`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`, `lib/**`, `bin/loopx-flow`, `scripts/**`, `tests/**`, `slimming-baseline.json`
- **Spec Anchor PR 例外（本 Phase 0）**：本 PR 写 `specs/features/loopx-native-adaptation/**` 与 `docs/adr/**`（含 `docs/adr/README.md`），并按 Gate1 主人授权最小更新既有治理测试快照 `tests/unit/slimming-wave0-guardrails.test.js`；不改 `lib/**`、`bin/**`、`scripts/**`、`package.json`、`docs/prd/**`、`docs/design/**`、`slimming-baseline.json`，不移动现有 ADR 文件，不创建/写入真实 registry。
- **分支说明**：PR head 使用 `feature/loopx-native-adaptation`（loopx-flow Gate1 与 `status --next` 只识别 `feature/<feature>`）；同 commit 额外推送任务要求的别名分支 `feat/loopx-native-adaptation-spec`，不以其为 PR head，详见 `01-decisions.md` D6。

## 4. Verification Plan

- **四门禁**：`npm run typecheck`、`npm run lint`、`npm run build`、`npm run test` 全部 exit 0。
- **纯文档静态核验**：`node scripts/docs-static-check.js --base origin/main`（纯文档树 exit 0；含治理测试快照的混合 diff 按脚本设计返回 3，同时以纯文档子集核验 ADR 状态/日期、相对链接、ADR/REQ 引用、围栏/注释/表格列数三项 PASS）。
- **契约规格自检**：`node lib/contract-spec.js verify --contract specs/features/loopx-native-adaptation/04-contract.md --json` 返回 `ok: true` 且提取 `goal_id=goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`、非空 `allowed_write_scopes`。
- **Phase 0 边界核验**：`git diff --name-only origin/main...HEAD` 仅含胶囊、ADR 路径与授权的最小治理测试快照；真实 registry 文件哈希/mtime 前后一致；无第二 `.loopx/registry.json`；PR 转 Ready 待 Codex R1、未合并。
- **Slice 1 验证**：resolver 单测/黄金测试、硬编码 grep 清零断言、真实项目级 Goal 只读回归、`npm run verify`、L0 棘轮。
- **Slice 2 验证**：dry-run/execute/幂等/漂移/supersede/三元组/Gate user_gate 授权与冲突测试、`todo plan` 只读回归、隔离 registry Real-CLI Canary、`npm run verify`、L0 棘轮。
- **Slice 3 验证**：artifact 目录/脱敏/revision/freshness 测试、`evidence attach` 幂等测试、隔离 registry 完整性 Canary（真实 LoopX 2.4.2，非 mock）、`npm run verify`、L0 棘轮。
- **安全断言**：Gate1/Gate2 授权与评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据、`loopx-flow merge`、写范围守卫与 fail-closed 的既有测试不得删除或弱化。

## 5. 依赖顺序 (Dependency Order)

`Phase 0 Spec Anchor（本 PR）` → `Gate1 人工冻结` → `Slice 1 Resolver` → `Gate2 + merge` → `Slice 2 Todo/user_gate 投影` → `Gate2 + merge` → `Slice 3 Evidence artifact + Canary` → `Gate2 + merge`。

- 任何后序切片在前序未通过独立 Gate2 并合入前不得启动或预写实现。
- Gate1 bootstrap 风险：未改造的 `approve`/`verifyContractStage` 仍以 `${feature}-goal` 查询锁与 `user_gate`，与本契约锚定的真实项目级 Goal 不一致；主人已于 2026-12-15 批准 Gate1 冻结契约并接受 ADR-0036（PR #225 记录精确 head 授权评论），但原生 `approve` 锁/`user_gate` 仍按 `01-decisions.md` D7/D9 由后续 Slice 1/主人裁决合法补齐，不得以写真实 registry、改绑派生 Goal 或手改 APPROVED 绕过。
- 每片实现前按 AGENTS.md 完成对应 PRD/设计修订；如需变更冻结契约（如 Goal 绑定），按 ADR-0030 决策 7 另开 Spec 修订 PR 并重新过 Gate1。

## 6. 多 PR 切片边界

| 切片 | 允许修改（精确边界） | 禁止修改 |
|---|---|---|
| Phase 0 Spec Anchor（本 PR） | `specs/features/loopx-native-adaptation/**`、`docs/adr/0036-native-loopx-project-state-completeness.md`、`docs/adr/README.md`、Gate1 授权的最小治理测试快照 `tests/unit/slimming-wave0-guardrails.test.js` | 所有生产代码、其他测试、package、PRD/设计、真实 registry、其他 ADR 移动 |
| Slice 1 Resolver | `lib/feature-identity.js`；14 个硬编码文件中的替换点（`lib/feature-closeout.js`、`lib/review-governance.js`、`lib/workflows/{approve,auth-gate,check,core,issue,merge,pr,review,runtime,status,todo}.js`）；`lib/workflows/status*.js`；对应测试；`docs/prd/loopx-workflow.md`（`REQ-FEATURE-GOAL-BINDING-1`/`REQ-STATUS-NEXT-1`）；`docs/design/loopx-workflow-design.md` 对应节；`slimming-baseline.json`（如棘轮自动写回） | Slice 2 Todo 写投影、Slice 3 artifact 回挂、registry schema/真实 registry、Gate 授权语义、冻结胶囊 `01~04` 改绑 Goal |
| Slice 2 Todo/user_gate 投影 | `lib/workflows/todo.js`；`lib/contract-spec.js`（只读解析扩展）；`lib/workflows/approve.js`/`lib/workflows/release-approve`/`lib/workflows/auth-gate.js` 的 resolver 接入与 user_gate 完成调用；新增最小投影模块；对应测试与隔离 registry Canary；`docs/prd/loopx-workflow.md`（`REQ-GOAL-PLANNING-1`/`REQ-TODO-TRACE-1`）；`docs/design/loopx-workflow-design.md` §3.1/§10；`slimming-baseline.json`（如需要） | Slice 1 resolver 优先级/元数据契约、Slice 3 evidence/authority-source 逻辑、Gate1/Gate2 授权与签名改动、上游 loopx/Workbench 代码、冻结胶囊 `01~04` 改绑 Goal |
| Slice 3 Evidence/Canary | 新增最小 `evidence attach` 投影模块或既有 evidence 模块；`lib/workflows/{approve,check,pr,review}.js` 投影调用点；对应测试与隔离 registry 完整性 Canary；`docs/prd/loopx-workflow.md`（`REQ-EVIDENCE-1`/`REQ-EVIDENCE-FRESH-1`）；`docs/design/loopx-workflow-design.md` 相关节；`slimming-baseline.json`（如需要） | Slice 1 resolver 优先级、Slice 2 Todo 写语义与 user_gate 授权、强制 global sync、自定义 registry schema、私改上游、冻结胶囊 `01~04` 改绑 Goal |

- 所有切片共享底线：不得跨出本节允许边界；不得修改 `01-decisions.md` 产品决策口径（实现取舍如需变更按上述 Spec 修订流程）；不得删除或弱化安全/授权测试；不得写真实项目级或 global registry 作为测试 fixture（一律隔离目录）。

## 7. 硬约束与上游边界

- **零真实 registry 写入**：Phase 0 不写任何真实 registry；Slice 测试必须用隔离 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/临时仓库，且断言真实项目 registry 文件哈希/mtime 不变。
- **不强制 global sync**：`sync-global` 不是本项目标的一部分；Todo 写投影与 Evidence artifact 回挂默认不刷新 global registry。
- **上游边界客观记录**：Workbench v24 尚未消费 registry 层 `goal_source_links`；Workbench v24 无 change-quality 专用 UI；`status.py` 未填充 `goal_channel_projection.artifacts`。这些是 loopx/Workbench 上游边界，本仓通过原生 authority source/project materials 摘要链接与 `loopx authority-sources` 读回保证项目级可见性，不私改上游。
- **V1.2.2 L0 棘轮**：`slimming-baseline.json` 当前 82 modules / 25,643 行、`current_wave=3`；每个 Slice PR 逐模块 counts（lines/top-level/functions）不得上升，总行数不得高于切片前基线；坚持 `delete-first` 去硬编码，禁止新增并行路径绕过预算。
- **不创建第二 registry**：遵循 ADR-0027，linked worktree 只解析 canonical 主 checkout 项目 registry；`.loopx/registry.json` 不得出现在 worktree 或测试 fixture 的 tracked/工作树中（隔离 fixture 除外且必须位于临时目录）。
- **Gate 权威不变**：Gate1/Gate2 仅授权人触发，合入只走 `loopx-flow merge`；本 Phase 0 的 Gate1 批准由主人经飞书授权并记录于 PR #225 授权评论，Worker 仅按授权同步文档落款与测试快照，不运行 `approve`/`release-approve`/`merge`、不自行合并、不启动 Slice 1、不得直推 `main`。

## 8. 任务清单 (Tasks)

- [x] t0: Phase 0 六件套 + ADR-0036（Accepted）落盘、Gate1 批准冻结并转 Ready 待 Codex R1（停在 Slice 1 前）
- [ ] t1: Slice 1 Goal 身份统一 Resolver + 完整 Goal 元数据读回
- [ ] t2: Slice 1 delete-first 删除 14 文件 33 处 `${feature}-goal` 硬编码
- [ ] t3: Slice 2 原生 Todo 幂等写投影 `loopx-flow todo project`
- [ ] t4: Slice 2 `user_gate` 待决投影与授权后幂等完成
- [ ] t5: Slice 3 Evidence 原生 artifact 回挂 `loopx-flow evidence attach`
- [ ] t6: Slice 3 隔离 registry 完整性 Canary（真实 LoopX 2.4.2 CLI）
- [ ] t7: 各切片 PRD/设计修订、L0 棘轮与独立 Gate2 复核
