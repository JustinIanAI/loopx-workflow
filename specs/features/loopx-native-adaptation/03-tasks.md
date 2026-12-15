# Feature Tasks: loopx-native-adaptation

- **Feature**: `loopx-native-adaptation`
- **LoopX Goal**: `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`
- **状态**: Phase 0 Spec Anchor（Gate1 已由主人批准冻结，PR 转 Ready 待 Codex R1；不实现 Slice 代码）
- **关联契约**: [04-contract.md](04-contract.md)

## Phase 0：Spec Anchor（Gate1 已冻结，PR Ready 待 R1）

- [x] T0-1 收集真实项目级 Goal/ACTIVE_GOAL_STATE 与硬编码取证事实：`goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 元数据、只 1 条 agent todo、无 user_gate、`authority_sources=[]`；14 文件 33 处 `${feature}-goal` 硬编码；L0 基线 25,643L。
- [x] T0-2 起草 [ADR-0036](../../../docs/adr/0036-native-loopx-project-state-completeness.md)（Gate1 后 Accepted）并登记 `docs/adr/README.md`（Active 12/12）。
- [x] T0-3 编写六件套 `00-prd.md` / `01-decisions.md` / `02-design.md` / `03-tasks.md` / `04-contract.md` / `05-evidence.md`（本任务指定命名）。
- [x] T0-4 在 `feature/loopx-native-adaptation` 分支（兼容 loopx-flow Gate1/status）提交并推送，同时推送任务指定别名分支 `feat/loopx-native-adaptation-spec`，创建指向 `main` 的 PR（Gate1 批准后转 Ready for Review）。
- [x] T0-5 运行 `npm run typecheck`、`npm run lint`、`npm run build`、`npm run test` 与 `docs-static-check`，记录实际结果于 [05-evidence.md](05-evidence.md)。
- [x] T0-6 Gate1 人工审阅与冻结：2026-12-15 主人经飞书 Card 2.0 一键批准（`om_x100b7d259ee5f4a0c0a452cacaf6184`、`approve_gate1_pr225`），授权最小更新既有治理测试快照并由 `accepted_by=JustinIanAI` 在 PR #225 记录 Gate1/`adr-accepted` 授权评论；本 Worker 不运行 `approve`、不自行 merge，bootstrap 路径见 01-decisions D7/D9。

## Slice 1：Goal 身份统一 Resolver（Gate1 后独立 PR）

写边界：`lib/feature-identity.js`、上述 14 个硬编码文件的替换点、`lib/workflows/status*.js`、相关测试与 `docs/prd/loopx-workflow.md` / `docs/design/loopx-workflow-design.md` 对应修订；不触碰 Slice 2/3 的 Todo 写投影与 artifact 回挂代码。

- [ ] S1-1 扩展 `lib/feature-identity.js`：统一 resolver API、优先级、显式/契约/PR meta 冲突 Fail-Closed、任意原生 Goal ID、完整 Goal 元数据读回、`legacy_derived` 只读限制与写路径拒绝。
- [ ] S1-2 读回与校验：通过 canonical registry（ADR-0027，不建第二 registry）校验 1 Feature:1 Goal 并投影完整元数据（id/display_name/status/role/repo/state_file/authority_sources/coordination/storage_target/registered_agents）。
- [ ] S1-3 delete-first 替换 14 文件 33 处 `${feature}-goal` 硬编码并移除分支名推导 Goal 逻辑；`status --next`/`doctor` 投影真实 Goal 与完整元数据；Gate1/check/pr/review/merge/todo 使用统一 resolver。
- [ ] S1-4 测试：`--goal-id goal-<uuid>`、真实项目级 Goal 只读回归、契约/PR meta 冲突、legacy 只读/写拒绝、多 Goal 歧义、元数据缺失 Fail-Closed；16 个左右定点单测 + 静态硬编码清零断言。
- [ ] S1-5 L0/门禁：`npm run verify` 全绿；`scripts/l0-ratchet.js` 逐模块不增（目标净删除）；实现前先更新 PRD `REQ-FEATURE-GOAL-BINDING-1` / `REQ-STATUS-NEXT-1` 与设计相关章节。
- [ ] S1-6 独立 Gate2 审阅、`loopx-flow merge` 合入；记录证据至 `05-evidence.md`/切片证据。

退出条件：AC-2、AC-3、AC-4 通过；无第二 registry；`todo plan` 等既有行为零退化；Gate1/Gate2 安全断言零弱化。

## Slice 2：原生 Todo 与 `user_gate` 幂等写投影（Slice 1 合入后独立 PR）

写边界：`lib/workflows/todo.js`、相关 `lib/workflows/approve.js`/`release-approve`/`auth-gate.js` 的 resolver 接入与 gate 完成调用、`lib/contract-spec.js`（只读解析扩展如需）、新增最小投影模块、对应测试、`docs/prd/loopx-workflow.md`（`REQ-GOAL-PLANNING-1` / `REQ-TODO-TRACE-1`）与设计 §3.1/§10 修订；不改 Evidence artifact/authority-source 逻辑。

- [ ] S2-1 设计并实现 `loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`：默认 dry-run，仅 `--execute` 写；读取原生 `todo plan`/`todo plan-batch` schema 与实际 CLI 参数探针（2.4.2）。
- [ ] S2-2 原生任务投影：`todo plan-batch` 或 `todo add --operation-id` + `todo update` 幂等写入；隔离三元组 `task_domain=code`/`task_repository`/`required_write_scopes` 缺一 Fail-Closed；调用 `todo project-markdown --execute` 原生渲染 `ACTIVE_GOAL_STATE.md`；禁止直接编辑 registry/state 文件。
- [ ] S2-3 幂等与漂移：稳定 operation-id（`wf-task:...`）、重放无重复、契约 SHA/revision 漂移需显式 `--supersede`/`todo update` 否则 Fail-Closed；保留完成历史；不建本地账本。
- [ ] S2-4 `user_gate` 投影：待决 Gate1/Gate2 原生 `role=user` + `task_class=user_gate` + `decision_scope` + `--global-gate`；仅授权 `approve contract`/`release-approve` 完成（`--decision-outcome approve --evidence`）；重复同结果幂等；决策冲突 Fail-Closed；不改 Gate1/Gate2 授权与评论签名语义。
- [ ] S2-5 测试：dry-run 零写入、`--execute` 投影、重复调用幂等、契约漂移、缺 scope/remote 拒绝、`user_gate` 待决与授权后完成、`todo plan` 只读保持不变、既有 Gate1/Gate2 黄金测试全绿；隔离 registry Real-CLI Canary（真实 loopx 2.4.2，不 mock）。
- [ ] S2-6 L0/门禁：`npm run verify` 全绿；L0 逐模块不增；更新 PRD/设计后再落实现；独立 Gate2 合入并记录切片证据。

退出条件：AC-5、AC-6、AC-7 通过；`todo plan` 仍零写入；N:M 追溯不建 Trace Registry；无第二 registry/并行 Todo 账本。

## Slice 3：Evidence 原生 artifact 回挂 + 隔离完整性 Canary（Slice 2 合入后独立 PR）

写边界：新增最小 `evidence attach` 工作流/投影模块（或复用既有 evidence 模块）、`lib/workflows/{approve,check,pr,review}.js` 的投影调用点、测试与 canary、`docs/prd/loopx-workflow.md`（`REQ-EVIDENCE-1` / `REQ-EVIDENCE-FRESH-1`）与设计相关章节；不改 Slice 1 resolver 优先级与 Slice 2 Todo 写语义，不改 Workbench/loopx 上游代码。

- [ ] S3-1 实现稳定 artifact 目录（PRD/Design/Contract/05-evidence/PR/review 六类）与 source-id/revision/freshness 计算；`source_ref` 只传路径/URL 由 LoopX 脱敏；不打印敏感原文。
- [ ] S3-2 实现 `loopx-flow evidence attach <feature> [--slice <id>] [--pr <number>] [--dry-run|--execute]`，统一调用 `register-authority-source`/`update-authority-source`（始终 `--no-global-sync`）并用 `authority-sources --goal-id` 读回；默认 dry-run，`--execute` 写入；幂等跳过未变化条目。
- [ ] S3-3 接入触发点：`approve contract`（PRD/Design/Contract）、`check`（05-evidence）、`pr create/update/ready`（PR 摘要）、`review`（精确 head verdict 摘要）；投影失败 WARN 不改变 Gate/Receipt 结论；`status --next` 投影缺失/stale 告警。
- [ ] S3-4 隔离 registry 完整性 Canary：真实 CLI 创建隔离 Goal，跑 todo project + evidence attach，断言 `loopx status --goal-id --include-task-graph`、`loopx todo list`、`loopx authority-sources` 与 canonical registry JSON 读回 Goal 完整元数据、Todo、user_gate、六类 artifact；第二次投影幂等；global/other registry 哈希不变；临时 worktree 无第二 `.loopx/registry.json`；真实项目 registry/`goal-d6ce7145...` 哈希/mtime 不变。
- [ ] S3-5 L0/门禁：`npm run verify` 全绿；L0 逐模块不增；更新 PRD/设计；独立 Gate2 合入并记录切片证据。

退出条件：AC-8、AC-9、AC-10、AC-11、AC-12 通过；不修改上游字段/schema；不强制 global sync。

## 依赖顺序

`Phase 0（T0-1..T0-6）` → `Slice 1（S1-1..S1-6）` → `Slice 2（S2-1..S2-6）` → `Slice 3（S3-1..S3-5）`。

- 任何后序切片在前序未通过独立 Gate2 并合入前不得启动或预写实现。
- 每个切片写范围必须在 [04-contract.md](04-contract.md) §6 声明内；超出范围需另开 Spec 修订并重新过 Gate1（ADR-0030 决策 7）。
- 跨切片共享文件（`lib/feature-identity.js`、`lib/contract-spec.js`、`lib/workflows/status.js`）按上述归属顺序修改，后序切片不得回改前序语义。
