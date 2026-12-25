# Feature Design: loopx-native-adaptation

- **Status**: APPROVED (Gate1 2026-12-15)
- **Feature**: `loopx-native-adaptation`
- **LoopX Goal**: `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`
- **关联 ADR**: [ADR-0036](../../../docs/adr/0036-native-loopx-project-state-completeness.md)（Accepted）、[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)、[ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)
- **职责边界**：本文件只描述实现设计；产品级需求与决策以 ADR-0036 及 [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md) 为准。Phase 0 不改生产代码、不改 `docs/design/loopx-workflow-design.md`。

## 1. 现状与断层（代码取证）

| 断层 | 现码事实 | 后果 |
|---|---|---|
| 硬编码 Goal 身份 | `lib/feature-identity.js`、`lib/feature-closeout.js`、`lib/review-governance.js` 与 `lib/workflows/{approve,auth-gate,check,core,issue,merge,pr,review,runtime,status,todo}.js` 共 14 文件 33 处 `${feature}-goal`；`featureFromGoalId()` 只切 `-goal` 后缀 | 无法直接使用 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 等原生 Goal ID；Gate1 锁、check、status、merge 查询不存在的派生 Goal |
| 身份来源判定不一致 | `resolveFeatureIdentity` 优先级为显式 CLI > PR `loopx-meta` > 分支；分支分支直接把 `feature/<name>` 映射为 `<name>-goal`；`contract-spec.extractGoalId` 仅被 `todo` 使用 | 冻结契约的 `LoopX Goal` 绑定未成为统一真源；PR meta 与契约冲突时不阻断 |
| Todo/gate 未落地 | `todo plan` 只读检查点保留；`todo sync` 已按 ADR-0030 决策 5 退役（退出码 2）；原生 `todo plan-batch` / `todo add` / `todo update` / `todo project-markdown` 未被 workflow 调用 | 项目级 registry 只有 1 条 agent todo，没有 workflow 任务与 Gate1/Gate2 `user_gate`；`ACTIVE_GOAL_STATE.md` 不完整 |
| Evidence 未回挂 | `05-evidence.md` 与 review cache 仅在 Git/本地缓存；原生 `register-authority-source` / `update-authority-source` 未被 workflow 使用 | `authority_sources=[]`；切换项目级后看不到 PRD/Design/Contract/Evidence/PR/review 摘要链接 |
| 上游投影缺口 | Workbench v24 未消费 `goal_source_links`、无 change-quality 专用 UI；`status.py` 未填充 `goal_channel_projection.artifacts` | 属上游边界；本仓通过原生 authority source 摘要与 `loopx authority-sources` 读回保证项目级可见，不私改上游 |

只读基线（2026-12-15）：

- 真实项目级 registry：`<loopx-home>/.loopx-2.4/loopx-workflow-dev.registry.json`（6 goals）；目标 Goal `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 为 `active`/`primary`，`display_name` 完整存在，`state_file=.loopx/goals/goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5/ACTIVE_GOAL_STATE.md`，`authority_sources=[]`、`coordination.write_scope=[]`、`registered_agents=["antigravity"]`。
- LoopX CLI：2.4.2（`<loopx-runtime-root>/bin/loopx`），原生提供 `register-authority-source`、`update-authority-source`、`authority-sources`、`todo plan/plan-batch/add/update/complete/supersede/project-markdown`、`status --goal-id --include-task-graph`。
- L0 生产面：82 modules 合计 25,643 行（`slimming-baseline.json`，`current_wave=3`）。

## 2. 目标架构

三类权威不变：Git（PRD/ADR/Contract/05-evidence 正文）、LoopX（Goal/Todo/Lease/Gate/Receipt/Change Quality/Goal Acceptance 与项目级 registry）、GitHub/CI（PR/Review/Approval/Merge）。新增的只是“统一绑定与投影”层：

```
Git capsule (04-contract LoopX Goal) ─┐
PR loopx-meta ────────────────────────┼─> lib/feature-identity.js (唯一 Resolver)
CLI --feature/--goal-id/--slice ──────┤        │  读回 canonical project registry
branch feature/<name>[/<slice>] ──────┘        ▼
                                      Goal 完整元数据 + Feature/Goal/Slice 身份
                                               │
              ┌────────────────────────────────┼────────────────────────────────┐
              ▼                                ▼                                ▼
  Slice 1 写路径/status 投影        Slice 2 todo project              Slice 3 evidence attach
  approve/check/pr/review/merge     native plan-batch/add/update/     register/update-authority-source
  status --next 完整 Goal 元数据     project-markdown/complete         (--no-global-sync 默认)
              │                                │                                │
              └────────────────────────────────┴────────────────────────────────┘
                                               ▼
                        项目级 canonical registry（不建第二 registry）
```

## 3. Slice 1 设计：统一 Goal 身份 Resolver

### 3.1 模块与接口

在 `lib/feature-identity.js` 内统一提供（不新增平行身份模块）：

```js
resolveFeatureIdentity(input) -> {
  ok, code?, message?,
  feature, goal_id, slice_id, source, kind,
  legacy_derived,          // 仅供历史只读兼容
  goal?,                  // 从 canonical registry 读回的完整元数据
  binding?,               // { contract_goal_id, pr_goal_id, consistent }
  conflicts?              // 冲突明细列表
}
```

输入至少包含：`cliFeature`、`cliGoalId`、`cliSlice`、`branch`、`prMeta`、`contractText`（或由调用方传入 `contractGoalId`）、`registryPath`/`registryReader`（只读 canonical 项目 registry）、`mode`（`read`/`write`）。

### 3.2 解析优先级与冲突规则

| 顺序 | 来源 | 规则 |
|---|---|---|
| 1 | 显式 `--goal-id` / `--feature` | 最高优先；校验安全字符与合规 Goal ID；显式 `--goal-id` 不要求 `-goal` 后缀 |
| 2 | 冻结 `04-contract.md` 的 `LoopX Goal` 与 PR `loopx-meta` | 两者都存在时必须一致，否则 Fail-Closed `GOAL_BINDING_CONFLICT`；Feature 由契约/PR meta 对应确定；用于确认读回目标 |
| 3 | 分支 `feature/<name>[/<slice>]` / `fix/issue-<id>` | 只确定 Feature/Slice（Issue 保留既有 `issue-<id>-goal` 语义）；Goal 必须由 1/2 或契约绑定获得，不得由分支名推导 |
| 4 | 历史胶囊只读兼容 | 无显式、无契约绑定、无 PR meta 且胶囊为历史形态时，可返回 `legacy_derived=true` 的 `<feature>-goal` 只读投影；写路径（`mode=write`）返回 `GOAL_LEGACY_WRITE_FORBIDDEN` |

统一 resolver 内部仅此一处保留 `<feature>-goal` 构造（legacy 只读兼容），其它 14 个文件的 33 处硬编码删除；兼容分支标记 `// shortcut: legacy read-only fallback; target=ADR-0036; remove-by=Wave-4` 并由 L0 检查。

### 3.3 Registry 读回与完整元数据

- 通过既有 canonical registry 解析链（`ctx.requireRegistry()` / ADR-0027）读取项目级 registry；严禁在 worktree 创建 `.loopx/registry.json`，严禁回退写 global registry 代替项目级。
- 在 `goals[]` 按 `goal_id` 精确查找；缺失 → `GOAL_NOT_FOUND`；同一 Feature 绑定多个 Goal（`binding` 检查）→ `GOAL_AMBIGUOUS`；缺关键字段（`id`、`display_name`、`status`、`repo`/`state_file` 至少其一）→ `GOAL_METADATA_INCOMPLETE`。
- Resolver 返回完整 `goal` 对象，至少包含：`id`、`display_name`、`status`、`role`、`repo`、`state_file`、`authority_sources`（数量与摘要）、`coordination`（含 `write_scope`）、`storage_target`、`registered_agents`。`status --next` 的 `segments.identity` / authorities 投影这些字段；只读、不写文件、不改 Goal 状态（`REQ-STATUS-NEXT-1`）。

### 3.4 替换点与失败矩阵

| 调用点 | 替换契约 | 失败语义 |
|---|---|---|
| `approve`（Gate1 锁、`configure-goal`、`user_gate`、`sync-global` 目标） | 用 resolver `goal_id` 写/查 `contract_revision` 锁与 `user_gate` evidence | 无绑定/冲突/元数据不全 Fail-Closed，不写任何半成品 |
| `auth-gate`（`verifyContractStage`、`gate1PublicationPreflight`） | 锁定 SHA 对应 resolver Goal | 目标 Goal 不存在 → `GOAL_NOT_FOUND`，不是默认派生 Goal |
| `check` / `pr` / `review` / `merge` / `issue` / `core` / `runtime` | 使用 resolver 的 Goal ID 与完整元数据 | 不静默降级；issue 路径保留 `issue-<id>-goal` 显式规则 |
| `todo`（plan/claim/done/project） | Goal ID 来自 resolver | `todo plan` 仍只读；写路径拒绝 legacy_derived |
| `status --next` / `doctor` / `feature-closeout` / `review-governance` | 投影完整 Goal 元数据与真实 Todo 图 | 读失败显式 `not_verified`，不得把缺失当空 |

### 3.5 测试与验收锚点

- 单元测试覆盖：`--goal-id goal-<uuid>`、显式与契约一致/冲突、PR meta 与契约冲突、旧胶囊只读兼容、写路径拒绝 legacy、完整元数据投影、1 Feature:1 Goal 多 Goal 歧义。
- 真实项目级 registry 只读回归（不改 registry）：解析 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5` 并核对 `display_name`、`state_file`、`authority_sources`、`coordination`、`registered_agents`。
- 静态断言：`lib/`、`bin/`、`scripts/` 中 `${feature}-goal` 硬编码清零（除 resolver 唯一 legacy 兼容处）；L0 棘轮逐模块不增。

## 4. Slice 2 设计：原生 Todo 与 `user_gate` 幂等写投影

### 4.1 命令契约

`loopx-flow todo plan <feature> [--agent-id <id>] [--text <text>]` 保持现有只读行为不变（零写入，返回 `loopx_planning_batch_proposal` 前置信息/规划摘要与原生 `todo plan` 输出）。

新增：

`loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...] [--dry-run]`

- 默认 `--dry-run`（不写 registry/state），仅 `--execute` 执行写入；`--execute` 与 `--dry-run` 互斥，同时给出退出 2。
- 前置：统一 resolver 解析 Goal；`04-contract.md` 已 Gate1 冻结且 `Contract-Status: FROZEN & APPROVED`；契约 SHA 与 Goal 锁定 `contract_revision` 一致；未冻结/锁不匹配 Fail-Closed。
- `--plan <file>`：可选，接受原生 `todo plan-batch` 的 `loopx_planning_batch_proposal_v1` 形状输入（`expected_provider_revision` / `outcome` / `todos`）或由 `loopx-flow todo plan` 产出的规划映射；缺省时由已冻结契约的 AC/Task 区生成确定性任务清单再交原生校验（不写本地计划文件）。

### 4.2 原生投影步骤

1. **读取 native checkpoint**：调用 `loopx --format json status --goal-id <gid> --include-task-graph` 与原生 `todo plan` / `goal-acceptance inspect`，取得 `expected_provider_revision`、当前任务图与规划摘要；只读步骤不写文件。
2. **生成批量提案**：按契约任务与 AC 引用生成 `loopx_planning_batch_proposal_v1`（每条 `text` 唯一、带 `action_kind`，可带 `target_key`/`priority`）；批次 `operation_id` 稳定为 `wf-batch:<feature>:<contract_sha12>`；不产生第二条规划存储。
3. **执行原生写入（仅 `--execute`）**：
   - 首次投影：调用 `loopx todo plan-batch --goal-id <gid> --document <tmp-json> --agent-id <agent> --execute`（如 CLI 要求）；若原生 batch 不支持隔离三元组，则使用逐条 `loopx todo add --role agent --goal-id <gid> --operation-id wf-task:<feature>:<sha12>:<task_key> --text <text> --action-kind <kind> --task-domain code --task-repository <remote> --required-write-scope <scope>`（每项 scope 来自契约非空声明，三元组缺一 Fail-Closed），必要时以 `loopx todo update --update-operation-id wf-update:... --update-expected-provider-revision <rev>` 补全；所有原生调用先加 `--dry-run` 预检（如支持），再 `--execute`/实际写入。
   - 幂等重放：同一 contract_sha12 与 task_key 再次执行时，原生 `--operation-id` 判重返回 `already_exists=true` 视为成功，不重复添加、不重写已完成项。
   - 漂移：contract SHA 或 `expected_provider_revision` 变化时，检测旧 open/claimed Todo 与当前键的差异；未显式 `--supersede <todo-id>` 则 Fail-Closed 并给出原生命令修复指引（先遵循原生 claim/supersede 要求，`--reason "wf-project-drift successor=<new_todo_id>"`），不删除历史。
4. **活动状态投影**：全部任务与 gate 写入成功后，调用 `loopx todo project-markdown --goal-id <gid> --provider-revision <rev> --execute`，由 LoopX 原生渲染 `ACTIVE_GOAL_STATE.md` 的 Todo 区；本仓不手写该文件。
5. **读回验证**：执行 `loopx status --goal-id <gid> --include-task-graph --format json` 与 `loopx todo list --goal-id <gid> --format json`，确认投影数量/状态与预期一致；不一致 Fail-Closed 报告差异。

### 4.3 `user_gate` 待决投影与授权完成

| 阶段 | 原生操作 | 幂等/授权约束 |
|---|---|---|
| 待决 Gate1 投影 | `todo add --role user --goal-id <gid> --task-class user_gate --global-gate --decision-scope "other:goal:<contractSha>" --text "Gate1 specification authorization: <feature>" --agent-id <registered> --operation-id wf-gate:<feature>:gate1:<sha12>` | 仅 `todo project --execute` 显式触发；不构成授权；同键重放不重复 |
| Gate1 授权完成 | 既有 `loopx-flow approve contract <feature>` 流程：统一 resolver 取 Goal；校验冻结契约 SHA、Gate1 评论签名后 `todo complete --role user --goal-id <gid> --todo-id <tid> --decision-outcome approve --evidence <evidence>`（或 `todo update` 等价原生路径，带稳定 update operation id） | 仅授权人触发；worker 不得调用；evidence 字段与现在一致（authorization_mode/contract_sha/spec_commit/feature/principal[/risk_acceptance]）；重复授权同结果幂等 |
| 待决 Gate2 投影 | 原生 `todo add --role user --task-class user_gate --global-gate --decision-scope "other:goal:<contractSha>:gate2:<pr>:<head12>" --text "Gate2 release authorization: <feature> PR #<n>"`，由同一投影模块执行 | 仅显式 `todo project --execute`；不改变 release-approve 授权语义 |
| Gate2 授权完成 | 既有 `loopx-flow release-approve`：在既有校验后完成对应 user_gate（`--decision-outcome approve --evidence`） | 仅授权人触发；不改授权真实性、Gate2 rebind 与评论签名 |

- `decision_scope` 必须与 `lib/workflows/approve.js` 的 `gate1VerifyAuthorization` 及 Gate2 现有查询完全兼容；Slice 2 必须先补黄金测试锁定现有格式再接入，禁止静默修改 evidence/decision_scope 导致旧授权失效。
- 若 Gate Todo 已被 reject/cancel 或 evidence 摘要不一致，Fail-Closed；不得把用户拒绝覆盖为 approve。

### 4.4 失败矩阵（Slice 2）

| 条件 | 退出码/结果 | 是否写入 |
|---|---|---|
| 未传 `--execute` 或传 `--dry-run` | 0 / 计划 JSON | 否 |
| 同时传 `--dry-run --execute` | 2 | 否 |
| resolver 失败 / 契约未冻结 / 锁 SHA 不一致 | 非 0 Fail-Closed | 否 |
| `--plan` 不符合 `loopx_planning_batch_proposal_v1` | 非 0，字段错误明细 | 否 |
| 契约漂移且未显式 `--supersede` | 非 0，输出待 supersede 的 todo-id 列表 | 否 |
| 缺少隔离三元组任一项 | 非 0，披露缺失字段 | 否 |
| `todo plan-batch`/`todo add`/`project-markdown` 原生失败 | 透传原生非 0 与 stderr，不改门禁结论 | 取决于原生原子性；重入靠 `operation_id` |
| 重复同结果投影 | 0，原生 `already_exists`/幂等读回 | 否（无新增） |

## 5. Slice 3 设计：Evidence 原生 artifact 回挂

### 5.1 命令与模块

新增 `loopx-flow evidence attach <feature> [--slice <id>] [--pr <number>] [--dry-run|--execute] [--goal-id <gid>]`，默认 dry-run；由统一 resolver 取 Goal 并调用原生 CLI。复用单一投影模块（建议 `lib/native-artifact-links.js` 或在既有 evidence 模块内实现，最终以 L0 预算和模块职责在 Slice 3 PR 确认；不新增第二套 registry 写层）。触发点：`approve contract`（Gate1 完成后）、`check`（成功写入 05-evidence 后）、`pr create/update/ready`（PR 摘要）、`review`（精确 head verdict 摘要）；辅助投影失败只输出 WARN 并写入 status 告警，不改 Gate/Receipt。

### 5.2 Artifact 目录与原生调用

| source-id | source_ref（传给原生 CLI 后哈希脱敏） | source-kind | role | revision | freshness 规则 |
|---|---|---|---|---|---|
| `wf.<feature>.prd` | `specs/features/<feature>/00-prd.md`（或归档路径） | `doc` | `workflow_prd` | 文件 blob SHA | 文件 SHA 变化 → update；找不到 → `stale`/`unavailable` |
| `wf.<feature>.design` | `specs/features/<feature>/02-design.md` | `doc` | `workflow_design` | 文件 blob SHA | 同上 |
| `wf.<feature>.contract` | `specs/features/<feature>/04-contract.md` | `doc` | `workflow_contract` | 完整 SHA256（与 Gate1 锁一致） | SHA 变化且未重签 → `stale` |
| `wf.<feature>.evidence.<scope>` | `05-evidence.md` 或 `evidence/<slice>.md` | `doc` | `workflow_evidence` | gate-results scope fingerprint / Head | 新 `check` 写入后 update 为 `current` |
| `wf.<feature>.pr.<number>` | PR URL | `github_pr` | `change_request` | `<head40>` | 新 push/close 后更新 head/status；旧 head → `stale` |
| `wf.<feature>.review.<pr>.<head12>` | review artifact / PR 评论定位摘要 | `review` | `review_verdict` | `<head12>` + verdict | 精确 head verdict；新 head 使旧条目 `stale` |

> 原生 source-id 采用 LoopX 2.4.2 合规点号编码（满足 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`）；原生查询 `loopx authority-sources --goal-id <gid>` 返回 `id=wf.<feature>.*`，本仓命令 JSON 兼容输出 `logical_source_id=wf:<feature>:*`（单向确定性映射：原生点号 → 逻辑冒号，仅按已定义字段段解析），查询兼容规则见 `05-evidence.md` §14.7。

调用模板（只读预检/写入均通过原生 CLI，不直接改 JSON）：

```text
loopx register-authority-source --goal-id <gid> --source-id <source-id> \
  --source-ref <path-or-url> --source-kind <kind> --role <role> \
  --freshness <current|stale|pending|unavailable> \
  --owner-status <verdict-or-status> --gate-status <gate-summary> \
  --boundary private_redacted --revision <revision> --topic <topic?> \
  --no-global-sync [--dry-run]

loopx update-authority-source --goal-id <gid> --source-id <source-id> \
  --freshness <state> --owner-status <...> --gate-status <...> \
  --revision <revision> --no-global-sync [--dry-run]

loopx authority-sources --goal-id <gid> --query <source-id>
```

- 首次登记用 `register-authority-source`（`--dry-run` 预检后真实执行）；元数据更新用 `update-authority-source`，省略字段保持原值。默认始终传 `--no-global-sync`；不自动调用 `sync-global`。
- `source_ref` 原值由 LoopX 哈希/脱敏，不写入 registry；本仓不在日志/stdout 打印原始敏感路径；`source-kind`/`role` 用公开安全字符串；不传正文、不传凭据。
- `topic` 可选；避免对上游 `goal_source_links` 未消费字段做本地伪造，仅使用原生 authority source 字段。

### 5.3 新鲜度与读回投影

- 每次 `evidence attach` 从当前实际 head、文件 SHA、contract SHA、PR head、review verdict 计算期望 revision/freshness；与 `loopx authority-sources --goal-id` 读回值比对：相等则跳过（幂等），不等则 `update-authority-source`；原生写入失败 → WARN 且指标待重试，不伪造成功。
- 旧 review/old PR head 条目通过 `update-authority-source --freshness stale --revision <old>` 标记，不保留 `current`；`05-evidence` 的 Freshness 仍按 `REQ-EVIDENCE-FRESH-1` 对齐 `scope_fingerprint`/`headRefOid`/`contract_revision`，不建 TTL/账本。
- `status --next` 可读取（只读）项目级 registry 与 `loopx authority-sources`，投影 artifact 缺失/stale 告警；不把 registry artifact 作为门禁替代权威。

### 5.4 隔离 registry 完整性 Canary（真实 CLI）

测试使用临时目录，不触碰真实 checkout/registry：

1. 创建隔离环境：`temp home/registry`、`LOOPX_TMP_DIR=<tmp>`、`LOOPX_REGISTRY=<tmp>/project-registry.json`（按实际 LoopX 2.4.2 环境变量与 `--registry` 解析链设置；若 CLI 仅通过 `--registry` 指定则封装上下文传参，避免污染全局）、临时 git 仓库与临时 worktree；记录 global/other registry 文件哈希。
2. 用真实 LoopX CLI 在隔离 registry 创建 Goal（原生命令，如 `loopx bootstrap --goal-id goal-<uuid>`，按 2.4.2 实际 CLI 为准）并设 `display_name`、`state_file`、`registered_agents` 等必要元数据；不修改真实项目级 registry。
3. 在临时仓库准备 PRD/Design/Contract/05-evidence/PR/review 摘要 fixture，运行真实 `todo project --execute` 与 `evidence attach --execute`（经过 CLI 入口，禁止 mock LoopX）。
4. 断言：
   - `loopx status --goal-id <gid> --include-task-graph --format json` 返回完整 Goal 元数据（id/display_name/status/repo/state_file/authority_sources/coordination），含预期 agent Todos 与 user_gate；
   - `loopx todo list --goal-id <gid> --format json` 与 `ACTIVE_GOAL_STATE.md` 均含完整任务与门禁（由 `project-markdown` 渲染）；
   - `loopx authority-sources --goal-id <gid>` 与 canonical registry JSON 的 `authority_registry.project_materials` 含六类 source-id/role/revision/freshness，且 raw `source_ref` 原文未出现（哈希/脱敏）；
   - 第二次执行 `todo project --execute` 与 `evidence attach --execute` 无重复 Todo/source，revision/freshness 按预期更新；
   - 临时 worktree 内不存在第二份 `.loopx/registry.json`；global/other registry 哈希与初始一致（未受 `--no-global-sync` 之外影响）；
   - 全程不触碰真实 `<loopx-home>/.loopx-2.4/loopx-workflow-dev.registry.json` 与 `goal-d6ce7145...` 状态（以哈希/mtime 前后比对断言）。

## 6. 上游边界（记录，不修补）

| 边界 | 事实 | 本仓策略 |
|---|---|---|
| Global registry | 项目级 registry 已能承载 Goal/Todo/Gate/Evidence 摘要；global summary 不是第二权威 | 不强制 `sync-global`；artifact/todo 投影默认 `--no-global-sync` |
| Workbench v24 `goal_source_links` | registry 层存在并由部分上游 discovery 消费；Workbench v24 尚未消费 | 不私改上游；以原生 authority-source 摘要提供可读回来源；在 PR/文档标注上游缺口 |
| Change-quality 专用 UI | Workbench v24 无专用 UI | 保持 LoopX 原生 change-quality 与收据为权威；Evidence 摘要提供 revision/gate 状态 |
| `status.py` artifacts 字段 | `goal_channel_projection.artifacts` 存在但当前未填充 | 不依赖该字段；使用 `authority_registry.project_materials` 与 `loopx authority-sources` 读回 |
| Gate1 bootstrap | 现码 `approve`/`verifyContractStage` 仍查 `${feature}-goal`，与本 Feature 真实 Goal 不一致 | Gate1 已由主人批准冻结契约并接受 ADR-0036；原生 `approve` 锁与 `user_gate` 仍受现码限制，bootstrap 路径由 Slice 1/主人按 01-decisions D7/D9 合法补齐，不在 Phase 0 写真实 registry |

## 7. L0 棘轮与实现预算

- 基线：`slimming-baseline.json` 82 modules / 25,643 行（`current_wave=3`）。每个 Slice PR 后的生产面行数必须 ≤ 该模块基线（逐模块 lines/top-level/functions），总行数不得高于切片前基线。
- Slice 1 以删除 33 处硬编码为主，目标净删除（新增 resolver 逻辑与测试不得以新增平行模块重复实现）；Slice 2 / Slice 3 优先复用既有 `todo`/`evidence`/`feature-identity` 模块与最小测试 helper，不新增独立 registry 写层。
- 若确需临时双轨，必须写 `// shortcut: <reason>; target=ADR-0036; remove-by=Wave-N` 并由 `scripts/l0-ratchet.js` 校验；禁止无到期日保留。
- 每个 Slice 实现前先更新 PRD/设计对应章节并按需修订 ADR-0036 修订清单（ADR-0036 已于 2026-12-15 经 Gate1 接受；不得跳过 AGENTS.md 文档先行原则）。

## 8. 功能验证计划

- 四门禁：`npm run typecheck`、`npm run lint`、`npm run build`、`npm run test` 全 exit 0；纯文档 PR 运行 `node scripts/docs-static-check.js --base main`。
- 单元测试：Resolver 优先级/冲突/legacy/元数据；Todo 投影 dry-run/execute/幂等/漂移/supersede/写范围三元组；Evidence source-id/revision/freshness/脱敏断言。
- 真实 CLI Canary：Slice 2/3 各自与联合隔离 registry Canary，实际调用 loopx 2.4.2 原生命令；禁止 mock 替代。
- 回归断言：Gate1/Gate2 授权、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据、`loopx-flow merge` 与既有安全测试不删除/不弱化；`todo plan` 只读断言保持。
