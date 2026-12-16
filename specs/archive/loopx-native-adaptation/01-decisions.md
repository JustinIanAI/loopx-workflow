# Architecture Decisions: loopx-native-adaptation

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-15 11:18:00)
- **Feature**: loopx-native-adaptation
- **Product decisions**: 见 [ADR-0036](../../../docs/adr/0036-native-loopx-project-state-completeness.md)（Accepted）；本文件只记录该胶囊“怎么实现”与切片边界。
- **Delivery model**: 见 [ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)（Spec Anchor + Slice PR）。
- **Capsule shape**: 按任务指定使用 `00-prd.md` / `01-decisions.md` / `02-design.md` / `03-tasks.md` / `04-contract.md` / `05-evidence.md` 六件套；不创建 `00-INDEX.md` 与 `03-stories.md`，走 0 Story 契约（`Technical Requirement` + Feature-level AC + 非空 `Allowed Write Scope`）。

## D1 Phase 0 边界与 Gate1 冻结

- 本 PR 写入范围限定为 `specs/features/loopx-native-adaptation/**` 与 `docs/adr/**`（含 `docs/adr/README.md` 索引登记）；Gate1 批准时主人额外授权最小更新既有治理测试快照 `tests/unit/slimming-wave0-guardrails.test.js`（Active ADR 11→12，注明 PR #225 授权新增 ADR-0036）；所有实现留待独立 Slice PR。
- 严禁修改 `lib/**`、`bin/**`、`scripts/**`、`package.json`，严禁写入任何真实 LoopX registry（含 `<loopx-home>/.loopx-2.4/loopx-workflow-dev.registry.json`、`~/.loopx/registry.global.json` 等），严禁在 worktree 创建第二份 `.loopx/registry.json`（ADR-0027）。
- 严禁运行 `approve`、`release-approve`、`merge`，不更改 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 的状态；主人批准 Gate1 后，本 PR 由 Worker 按授权同步文档状态并在 PR #225 记录 Gate1/`adr-accepted` 授权评论、转 Ready 待 Codex R1 独立审查，仍不得自行合并、启动 Slice 1、发送飞书消息或直推 `main`。
- 由于 Phase 0 写范围不允许改 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`，产品文档与设计文档的精确修订列入 ADR-0036“修订”节，由 Slice 1 起在契约允许的写范围内落地；本 PR 不冒充已完成修订。

## D2 Goal 身份统一 Resolver（Slice 1 实现）

- **唯一入口**：以 `lib/feature-identity.js` 为唯一 resolver；新增统一的 `resolveGoalBinding()` / 扩展 `resolveFeatureIdentity()`，输入包含显式 `--feature`/`--goal-id`/`--slice`、分支名、PR `loopx-meta`、当前/归档胶囊的 `04-contract.md` 中 `LoopX Goal` 绑定、canonical 项目 registry 读回结果。
- **优先级**：① 显式 `--goal-id` / `--feature` > ② 冻结契约 `LoopX Goal` 与 PR `loopx-meta`（二者同时存在必须一致，否则 Fail-Closed `GOAL_BINDING_CONFLICT`） > ③ 分支 `feature/<name>[/<slice>]`（只确定 Feature，不推导 Goal） > ④ 无法唯一解析 Fail-Closed。
- **任意 Goal ID**：支持 `goal-<uuid>`（含 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`）与 `<feature>-goal`；`featureFromGoalId()` 作为显式 ID 下的辅助映射，不要求 `-goal` 后缀。
- **完整元数据**：从 canonical registry 读回并校验 `1 Feature : 1 Goal`；返回 `goal` 对象（`id`、`display_name`、`status`、`role`、`repo`、`state_file`、`authority_sources`、`coordination`、`storage_target`、`registered_agents` 等）与 `source`/`conflicts`。`status --next` 的 identity 投影含完整 Goal 元数据。
- **delete-first 清单**：删除以下 14 个文件中共 33 处 `${feature}-goal` 硬编码，全部改走 resolver：
  - `lib/feature-identity.js`（36, 52, 121, 132）
  - `lib/feature-closeout.js`（377, 421）
  - `lib/review-governance.js`（139, 186, 846）
  - `lib/workflows/approve.js`（38, 208）
  - `lib/workflows/auth-gate.js`（330）
  - `lib/workflows/check.js`（72）
  - `lib/workflows/core.js`（258, 342, 355）
  - `lib/workflows/issue.js`（129, 132, 178）
  - `lib/workflows/merge.js`（398, 407, 856）
  - `lib/workflows/pr.js`（162, 240, 351, 352, 354, 408）
  - `lib/workflows/review.js`（857）
  - `lib/workflows/runtime.js`（191）
  - `lib/workflows/status.js`（53）
  - `lib/workflows/todo.js`（143）
- **旧胶囊只读兼容**：仅 resolver 内部允许对无契约/无显式绑定的历史胶囊返回 `legacy_derived=true` 的 `<feature>-goal` 只读投影；所有写路径必须拒绝 `legacy_derived`。该分支必须是唯一一处并带 `// shortcut: legacy read-only fallback; target=ADR-0036; remove-by=Wave-4`（到期波次以实现时 ADR-0036 修订为准，不得无到期日保留）。
- **失败语义**：`GOAL_NOT_FOUND`（registry 无该 Goal）、`GOAL_AMBIGUOUS`（同 Feature 多 Goal）、`GOAL_BINDING_CONFLICT`（显式/契约/PR meta 不一致）、`GOAL_METADATA_INCOMPLETE`（缺 state_file 等必要字段）、`GOAL_LEGACY_WRITE_FORBIDDEN`（写路径使用 legacy 派生）；全部退出非 0，不静默降级。

## D3 原生 Todo 与 `user_gate` 幂等写投影（Slice 2 实现）

- **保留只读检查点**：`loopx-flow todo plan` 契约不变，仍只读、零写入，不因本功能改为写命令。
- **新增显式命令**：`loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`；默认 dry-run，仅在 `--execute` 时写 LoopX。gate 投影与该命令共用投影模块，但不改变 `todo plan` 与 `approve` 的既有授权语义。
- **原生写入路径**：先走统一 resolver 取 Goal ID；通过原生 `loopx todo plan` / `todo plan-batch`（schema `loopx_planning_batch_proposal_v1`）与 `todo add --operation-id` 投影任务；`todo plan-batch` 若不支持隔离三元组，则用原生 `todo add --operation-id --task-domain code --task-repository <remote> --required-write-scope <scope>` 逐条写入并通过 `todo update --update-operation-id --update-expected-provider-revision` 补全；最后调用 `loopx todo project-markdown --goal-id <gid> --provider-revision <rev> --execute` 渲染活动状态文件。禁止直接编辑 registry JSON 或 `ACTIVE_GOAL_STATE.md`。
- **隔离三元组与写范围**：每条任务 Todo 必须带非空 `task_domain=code`、真实 remote 的 `task_repository`、非空 `required_write_scopes`，缺一即 Fail-Closed 并披露；双层写范围守卫（`lib/write-scope-guard.js`）不改、不弱化。
- **幂等键**：任务 `wf-task:<feature>:<contract_sha12>:<task_key>`；Gate1 `wf-gate:<feature>:gate1:<contract_sha12>`；Gate2 `wf-gate:<feature>:gate2:<pr_number>:<head12>`；都在原生 `operation_id` 长度/字符集限制内。幂等以原生 `--operation-id` 重放为权威，不建本地账本。
- **漂移与 supersede**：契约 SHA 变化后，旧未完成 Todo 不得静默重建或覆盖；必须显式 `--supersede <todo-id>`（遵循原生 claim/supersede 前提与 `--reason`）或 `todo update`，否则 Fail-Closed 并给出修复指令。已 `done` 的历史保留。
- **`user_gate` 投影**：
  - 待决 Gate1/Gate2 可经 `todo project --execute` 幂等创建 `role=user`、`task_class=user_gate`、带 `decision_scope` 与 `--global-gate` 的原生 Todo；仅表达等待授权，不构成授权，不自动 `done`；
  - 仅授权人触发的 `approve contract` / `release-approve` 在既有流程中以 `todo complete --role user --decision-outcome approve --evidence <evidence>`（或等价原生更新）完成对应 `user_gate`，并复用稳定 update operation id；统一 resolver 替换 `${feature}-goal`，不修改授权真实性、契约锁与 evidence 字段；
  - 重复授权同结果幂等读回；若既有结果冲突（reject/cancel/证据不一致）Fail-Closed。
- **不做**：不恢复 `todo sync` 的 Story 1:1 机械注入；不重新耦合 `approve` 自动注入任务 Todo；不新增 Planner 状态文件、Trace Registry 或第二份 Todo 存储。

## D4 Evidence 原生 artifact 回挂（Slice 3 实现）

- **原生接口**：统一经 `loopx register-authority-source` 与 `update-authority-source` 写项目级 registry 的 `authority_registry.project_materials`；默认 `--no-global-sync`，不自动刷新 global registry。
- **稳定 artifact 目录**：
  - `wf.<feature>.prd` → `00-prd.md`，`source_kind=doc`、`role=workflow_prd`；
  - `wf.<feature>.design` → `02-design.md`，`source_kind=doc`、`role=workflow_design`；
  - `wf.<feature>.contract` → `04-contract.md`，`source_kind=doc`、`role=workflow_contract`，`revision=sha256(contract)`；
  - `wf.<feature>.evidence.<scope>` → `05-evidence.md` / `evidence/<slice>.md`，`source_kind=doc`、`role=workflow_evidence`，`revision=gate-results fingerprint`；
  - `wf.<feature>.pr.<number>` → PR URL 摘要，`source_kind=github_pr`、`role=change_request`，`revision=<head40>`；
  - `wf.<feature>.review.<pr>.<head12>` → review verdict 摘要，`source_kind=review`、`role=review_verdict`，`owner_status=<verdict>`、`gate_status=<gate summary>`。
  - 原生 source-id 采用 LoopX 2.4.2 合规点号编码（满足 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`）；查询兼容遵循 `05-evidence.md` §14.7（原生 `loopx authority-sources --goal-id <gid>` 返回 `id=wf.<feature>.*`，本仓命令 JSON 兼容输出 `logical_source_id=wf:<feature>:*` 的单向确定性映射）。
- **摘要脱敏**：`source_ref` 只传相对路径或 PR URL 给 LoopX 原生命令做哈希/脱敏；原文本不落 registry，不存放敏感绝对路径或凭据。`05-evidence.md` 仍是 Git 证据权威，registry 不复制正文。
- **新鲜度**：`freshness` 使用 `current` / `stale` / `pending` / `unavailable`；文件 SHA/head/contract_revision 变化时通过 `update-authority-source` 更新 revision 与 freshness；review 按精确 `pr@head12` 绑定，旧 head 不保留为 `current`。
- **命令与触发**：新增 `loopx-flow evidence attach <feature> [--slice <id>] [--pr <number>] [--dry-run|--execute]`；`approve contract`、`check`、`pr create/update/ready`、`review` 完成后调用同一幂等投影函数（写前 `--dry-run` 验证，失败产生 WARN 与 status 告警，不改 Gate/Receipt 结论）。`evidence attach` 默认 dry-run，显式 `--execute` 才写。
- **Canary**：新增隔离 `LOOPX_REGISTRY`/`LOOPX_TMP_DIR`/临时 git 仓库的真实 CLI Canary，验证 Goal 元数据、Todo、`user_gate`、六类 artifact 均可经 `loopx status --goal-id --include-task-graph --format json`、`loopx todo list`、`loopx authority-sources --goal-id` 与 canonical registry JSON 读回；重复投影幂等、不创建第二份 `.loopx/registry.json`、global/other registry 哈希不变。

## D5 切片顺序、写边界与验收

- 顺序：Phase 0 Spec Anchor（本 PR，Gate1）→ Slice 1（Resolver）→ Gate2/merge → Slice 2（Todo/gate）→ Gate2/merge → Slice 3（Evidence/Canary）→ Gate2/merge。后一片不得在前一片合入前启动。
- 每片是独立 PR，独立 Gate2；禁止把 Slice 1–3 合并成一个大 PR。
- 精确写边界以 [04-contract.md](04-contract.md) §6 为准；共同底线：不得修改 `04-contract.md` 之外的冻结胶囊改绑 Goal（如需修订按 ADR-0030 决策 7 另开 Spec 修订并重过 Gate1）；不得跨片抢改同一文件导致冲突；不得降低安全断言或删除既有测试。

## D6 分支与 PR 命名

- 任务文字要求推送分支 `feat/loopx-native-adaptation-spec`；但 `loopx-flow` 的 `gate1PublicationPreflight`、`findGate1SingleOwnerComment`/`findGate1IndependentComment`、`pr create` 与 `status --next` 的 PR 查询均只识别 `feature/<feature>`（`lib/feature-identity.js#parseBranchIdentity` 不解析 `feat/`）。
- 为使本 Spec Anchor 能被 loopx-flow 正常投影并在 Gate1 找到 PR，实际 PR head 使用 `feature/loopx-native-adaptation`；同时在同一 commit 上推送任务要求的别名分支 `feat/loopx-native-adaptation-spec`（不以其为 PR head）以保留可追溯性。该偏差在最终报告与 PR 正文显式说明。

## D7 Gate1 Bootstrap 风险与处置

- 当前 `approve contract`/`verifyContractStage` 与 `status --next` 仍以 `${feature}-goal` 查询 Goal 锁、`user_gate` 与 Todo；真实项目级 Goal 为 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`，所以本契约在未改造代码上执行 Gate1 会因查不到 `loopx-native-adaptation-goal` 而无法通过（`status --next` 也预期显示 `NOT_VERIFIED`/blocked）。
- **不绕过**：不得为通过 Gate1 把契约改绑不存在的派生 Goal，不得手写真实 registry 的 lock/`user_gate`，不得绕过 `approve` 手改 `01-decisions.md` 为 APPROVED。
- **待主人裁决**：Gate1 审阅时决定 bootstrap 路径——例如由授权人在明确知情下以原生 LoopX 授权记录建立本 Feature 的合法锁并允许 Slice 1 resolver 作为首个实现切片合入，或授权以一次性最小 resolver 改动先合入再冻结契约；无论哪种路径都必须走既有 Gate 评论签名与 `loopx-flow merge`，本 Phase 0 仅记录风险，不执行任何绕过。

## D8 L0 棘轮与 delete-first 约束

- V1.2.2 当前 L0 生产面基线为 25,643 行（`slimming-baseline.json`，`current_wave=3`）；后续每个 Slice PR 必须满足 `scripts/l0-ratchet.js` 逐模块 lines/top-level/functions 单调不增，且总体不得高于切片前基线。
- 实现优先删除硬编码与旧路径（delete-first）；不得以新增并行路径、双轨实现或复制逻辑绕过预算；必要临时兼容必须带 `// shortcut: <reason>; target=ADR-0036; remove-by=Wave-N`。
- 每个 Slice PR 提交前运行 `npm run verify`（typecheck/lint/build/test）；纯文档 PR 另运行 `node scripts/docs-static-check.js --base main`；涉及原生调用必须跑隔离 Real-CLI Canary，禁止只跑 mock。

## D9 Gate1 冻结与 ADR-0036 接受（2026-12-15）

- 2026-12-15 主人经飞书 Card 2.0 决策卡片一键批准（消息 `om_x100b7d259ee5f4a0c0a452cacaf6184`；`request_id=item22_pr225_phase0_gate1_01`；`choice=approve_gate1_pr225`）：批准 PR #225 Gate1 冻结契约并接受 ADR-0036，同时授权最小更新既有治理测试快照（`tests/unit/slimming-wave0-guardrails.test.js` 的 Active ADR 快照 11→12，注明 PR #225 授权新增 ADR-0036；`tests/unit/adr-status-drift.test.js` 随 ADR-0036 转 Accepted 自然通过），使全量测试与 CI 转绿。
- 冻结结果：ADR-0036 状态为 `Accepted`，`docs/adr/README.md` Active 12/12 同步；`04-contract.md` 置 `FROZEN & APPROVED` 并记录本授权；`01-decisions.md` 落款 `APPROVED BY HUMAN (JustinIanAI@2026-12-15 11:18:00)`。PR #225 上由 `accepted_by=JustinIanAI` 发布绑定精确 contract SHA/spec commit 的 gate=1 授权评论与绑定精确 head 的 `adr-accepted` 评论，随后转 Ready for Review 等待 Codex R1。
- 权限边界仍不越界：本 Worker 不运行 `approve contract`（会写真实项目级 registry 且当前 `${feature}-goal` bootstrap 不匹配）、`release-approve` 或 `merge`；不启动 Slice 1；不发送飞书消息；不写真实 LoopX registry；LoopX 原生 `contract_revision` 锁与 `user_gate` 的 bootstrap 仍按 D7 由后续 Slice 1/主人裁决合法补齐，本 Phase 0 不伪造。
