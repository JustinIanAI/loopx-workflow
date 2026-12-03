# Architecture Decisions: todo-sync-write-scope

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-03 16:49:36)
- **Feature**: `todo-sync-write-scope`
- **产品决策正文**：[ADR-0016](../../../docs/adr/0016-todo-sync-and-write-scope-boundary.md)（Accepted）。本文件只记录**本胶囊的实现取舍**，不复制第二份产品需求。

## 1. 实现边界

本胶囊交付 W10（GitHub #48）：`loopx-flow todo sync`、`cmd_feature` 契约模板升级、`todo done` 单任务增量守卫、`check` 全 Feature 写范围核验，以及与已交付 ADR 对齐的指令面文本。

## 2. 关键实现取舍

### D1 · 解析与排序放在 `lib/todo-sync.js`，不塞进 bash

- Story 执行表解析、依赖拓扑排序、`operation_id` 构造、Todo 文本编解码均为纯函数，放进 `lib/todo-sync.js`，由 `bin/loopx-flow` 通过 `node` 调用；与 `lib/review-governance.js` 的既有模式一致。
- 理由：bash 处理 Markdown 表格与图算法易错且难测；纯函数可被 `node --test` 直接覆盖。

### D2 · 幂等只依赖 LoopX，不建本地索引

- `operation_id = wf-sync:<feature>:<sha12>:<story>`；写入走 `loopx todo add --operation-id`，返回 `already_exists=true` 即跳过。
- `--dry-run` 逐 Story 调用 `loopx todo add --dry-run --operation-id`，由 LoopX 返回 `already_exists` 决定「将注入 / 将跳过」；不另写判重逻辑，也不落任何写入。
- 若 operation_id 已被既有 Todo 占用但意图不同（LoopX `coordination_operation_identity_mismatch`），同样按「已存在」处理：跳过并 WARN，不改写既有 Todo。自举创建 Todo 时不得复用 canonical operation_id（或必须使用完全相同的文本/参数），否则该槽位会被自举条目永久占用。
- 明确否决：本地 `operation_id` 索引文件（会与 LoopX 权威分叉）。

### D3 · 归属凭据用 Todo 文本前缀

- 注入文本固定为 `[wf-sync:<feature>] <story> — <short title>`；`--supersede` 与漂移检测只认该前缀。
- 理由：`todo list` 不投影 `operation_id`，文本前缀是唯一可跨进程核验的归属凭据，且对人工排查友好。

### D4 · 依赖方向与注入顺序

- `Story-A Depends On Story-B` ⇒ 注入 Story-B 时传 `--unblocks-todo-id <Story-A 的 todo_id>`（LoopX 语义：本 Todo 解锁目标 Todo）。
- 先拓扑排序，再逐个 `todo add`；缺依赖、环依赖、自依赖一律非 0，零部分写入以外的重复写入（已注入项靠幂等跳过）。
- LoopX 的 `--unblocks-todo-id` 只接受单个值：被多个 Story 依赖时只绑定拓扑序第一个被解锁方，其余边仅由注入/认领顺序保证，并在 stderr 显式 WARN 披露（不静默丢失）。

### D5 · 写范围守卫位置

- `todo done`：在调用 `loopx todo complete` **之前**核验 `claim` 基线 → 当前 HEAD 的单任务增量；越界非 0，Todo 保持未完成，不触碰租约结论（ADR-0016 决策 9）。
- `check`：在解析远程基线（`resolve_change_quality_base_ref`）之后、四大门禁之前执行；范围 = 已同步 Story scope 并集 ∪ `specs/features/<feature>/**`；基线为 `merge-base(base, HEAD)` → 已提交 HEAD；脏树仍按既有规则 fail-closed。
- **已修订的契约缺口**：`check` 允许范围补齐两类非实现面生成物——① `specs/archive/**/proofs/**`（任意 Feature 的 Proof Freshness 生成物，通用不写死）；② 契约引用的 `docs/adr/NNNN-*.md`；产品 PRD/Design 只在**本 PR 变更了 `04-contract.md`**时放行，避免普通代码 PR 借规格面绕过写范围核验。
- **确定性 todo_id 必须与 LoopX 返回值一致**：注入后校验 `todo add` 返回的 `todo_id` 等于 `todo_<sha256(operation_id)[:24]>`；不一致即非 0（否则 `--unblocks-todo-id` 会指向错误目标）。返回值缺失时 WARN 披露（无法校验）。
- **claim 基线不被自动补领覆盖**：`write_todo_claim_cache` 在重写缓存时保留既有 `baseline_head`；`todo done` 发现 agent Todo 无缓存时 fail-closed 并指引先 claim，避免「补领后基线=HEAD → 空 diff 放行」。
- **历史胶囊不误杀**：`check` 仅在契约包含四列执行表时启用写范围核验；无表胶囊 WARN 跳过，不按空集合把全部改动判越界。
- **agent Todo 的 scope 缺失必须 fail-closed**：`todo done` 守卫按 `role=agent` 判定；取不到非空 `required_write_scopes` 时非 0 并指引用 `todo sync` 注入或补齐 scope，不再 WARN 放行（评审 F1）。`user_gate` 等非 agent 角色无写范围语义，跳过守卫。

### D6 · 漂移与 supersede

- 合同 `<sha12>` 变化后，旧 `[wf-sync:<feature>]` Todo 中凡非 `done` 者列出 `tid` 并阻断；仅显式 `--supersede <tid>` 放行。
- LoopX 2.3.0 实测约束：supersede 的 successor 必须已存在；而新 Todo 的同文本 `todo add` 在旧 Todo 仍 active 时会以 `todo_semantic_duplicate_conflict` 拒绝。因此实现为**先 supersede 再注入**，successor 写入 `--reason "wf-sync-drift successor=<新 tid>"`。
- supersede 需要租约栅栏：未持租的旧 Todo 先经受管 `todo claim`，再从 `task-lease inspect` 取 `idempotency_key`/`version` 传给原生命令；不写本地审计文件。

### D7 · 模板与指令面同批交付

- `cmd_feature` 生成的 `04-contract.md` 增加「Story 执行表」与五维 Verification Plan；旧胶囊缺表时 `todo sync` fail-closed（不静默补表）。
- 同批更新 `AGENTS.md` 阶段 5/铁律 4、相关 `skills/**` 文本，并修正 `docs/adr/0028-async-review-execution.md` 第 6 行「0016 保留 Reserved」的过期说明。

## 3. 否决方案

- 把注入耦合进 `approve contract`：授权命令不得成为写入方（ADR-0016 决策 1）。
- 自造文件锁 / Glob 冲突检测：与 LoopX `write_workspace` 重复。
- 用全分支 diff 判 `todo done`：多 Story 并行互相误杀。
- 用单任务增量判 `check`：跨 Story 越界不可见。
- 自动 supersede 在途 Todo：破坏证据链。

## 4. 风险与缓解

| 风险 | 缓解 |
|---|---|
| LoopX `--operation-id` 幂等语义升级 | 能力探针 + `schema_version` 白名单 fail-closed；失败测试覆盖 `already_exists` |
| 写范围 glob 判定与 Git 路径语义差异 | 统一用仓库相对 POSIX 路径；用例覆盖 `**`、目录前缀与重命名 |
| `check` 守卫误杀既有胶囊 | 并集显式包含 `specs/features/<feature>/**`；先跑守卫再跑四门禁，失败信息列出越界路径 |
| 模板升级破坏历史夹具 | `gate1_spec_complete` 保持兼容旧形态；新模板形态单独用例 |

## 真实 CLI 集成记录（开发机 loopx 2.3.0，2026-12-03）

> 本节记录本轮交付期间对本仓库 Goal `todo-sync-write-scope-goal` 的真实 LoopX 调用与观察（非隔离 Goal，写入的是项目自身 Goal，因此不声称“主 registry 零残留”；隔离金丝雀由 `prove-cli-surface` 在干净 worktree 完成）。

| 步骤 | 实际命令 | 观察结果 |
|---|---|---|
| 投影字段 | `loopx --format json todo list --goal-id todo-sync-write-scope-goal` | agent Todo 均含非空 `required_write_scopes`（如 Story-1: `bin/loopx-flow`,`lib/todo-sync.js`,`tests/unit/todo-sync-command.test.js`），并被 `tests/unit/todo-sync-scope-guard.test.js` 的真实 CLI canary 断言 |
| 幂等注入 | `loopx-flow todo sync todo-sync-write-scope`（首次） | `injected=4 skipped=1`（Story-1 由自举 Todo 占用，`coordination_operation_identity_mismatch` 按跳过并 WARN） |
| 重跑幂等 | 同上（第二次） | `injected=0 skipped=5`，全部 `already_exists` |
| 漂移迁移 | `loopx-flow todo sync todo-sync-write-scope --supersede <tid>...` | 4 个旧 SHA Todo 经原生 `todo supersede` 终止；因 LoopX 要求 successor 已存在且同文本 add 冲突，顺序为「先 supersede 再注入」，successor 记录在 `reason="wf-sync-drift successor=<tid>"` |
| supersede 栅栏 | `loopx todo supersede --task-lease-idempotency-key … --task-lease-expected-version …` | 未持租时先受管 `todo claim`；成功后 `task-lease inspect` 显示 lease `released` |
| Proof 隔离 | 干净 worktree 中 `prove-cli-surface.js` | `isolation.main_repo_registry_present=false`，`bound_head` 与评审 head 对齐 |
