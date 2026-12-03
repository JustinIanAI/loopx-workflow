# Lean PRD: todo-sync-write-scope

> 本文件只列**本胶囊覆盖的需求切片**与验收边界；产品正文见 [PRD](../../../docs/prd/loopx-workflow.md) 与 [ADR-0016](../../../docs/adr/0016-todo-sync-and-write-scope-boundary.md)。

## 1. 覆盖的需求

| 需求 | 本胶囊如何满足 |
|---|---|
| `REQ-TODO-SYNC-1`（①–⑨） | 实现 `loopx-flow todo sync <feature> [--dry-run] [--supersede <tid>] [--goal-id <gid>]` 全部九条约束 |
| `REQ-FACADE-1` | `todo` 增加 `sync` 子命令，进入 `usage()` 命令面 |
| `REQ-NATIVE-1` / `REQ-LEASE-1` | Todo/租约/完成状态全部以 LoopX 输出为权威；编排层只做前置守卫 |
| `REQ-CMD-CONTRACT-1` | `todo sync` 与 `todo done` 的五维契约同步写入 design §3 / §3.1 |
| `REQ-CHECK-IDENTITY-1` | `todo sync` 与 `check` 使用同一 Goal 解析（`<feature>-goal` / `--goal-id`） |
| `REQ-FAILCLOSED-1` | 未冻结契约、缺表、缺 scope、依赖成环、未显式 supersede、CLI 失败一律非 0 |
| `REQ-CAPSULE-1` | 只读取 `specs/features/<feature>/04-contract.md` 与 `03-stories.md`，不引入新目录 |

## 2. before → after

| 场景 | Before（`main@e216a03`） | After |
|---|---|---|
| 契约 Story → Todo | 无命令，只能手敲 `loopx todo add`，重复执行产生重复 Todo | `loopx-flow todo sync` 幂等注入，`--dry-run` 可预演 |
| 合同修订 | 无漂移识别 | `<sha12>` 变化阻断在途/待办 Todo，显式 `--supersede` 走原生审计 |
| 写范围 | 无越界核验 | `todo done` 单任务增量守卫 + `check` 全 Feature 并集核验 |
| 新胶囊模板 | 无 Story 执行表 | `cmd_feature` 直接生成四列执行表与五维 Verification Plan |

## 3. 承重假设与反证（阶段 2 红队）

| 假设 | 结论 | 处置 |
|---|---|---|
| `todo list` 会投影 `operation_id`，可直接判重 | **已证伪**（LoopX 2.3.0 投影字段核对无 `operation_id`） | 改用 `todo add --operation-id` 的 `already_exists` 重放；ADR-0016 决策 2 |
| `check` 可对「已提交 + 未提交」取 diff | **已证伪**：与 `check` 脏树 fail-closed 冲突 | 基线改为已提交 HEAD；ADR-0016 决策 6 |
| `Depends On` 可原样映射 `--unblocks-todo-id` | **半真**：LoopX 语义是「本 Todo 解锁目标」，方向相反 | 决策 3 写死方向 + 拓扑序 |
| supersede 审计可写编排层文件 | **否决**：形成第二账本 | 委托原生 `todo supersede`，落 `superseded_by`/`reason` |
| 未 Gate1 冻结也可先注入 Todo | **否决**：越过断点 1 | 决策 1 增加冻结前置，未冻结非 0 |
| Todo 可在 `todo done` 上改写 LoopX 判定 | **否决**：违反 `REQ-NATIVE-1` | 决策 9：只做前置守卫 |
| Proof 生成物不需要纳入 `check` 允许范围 | **已证伪**：源码 scope 变化会强制重生 `specs/archive/verification-harness/proofs/**` | 允许范围增加该路径（ADR-0016 决策 6 修订） |

## 4. 验收边界

- 本胶囊完成后，`loopx-flow status --next` 能把「契约已批准 + 有 Todo + 有证据」下一步路由到 `review`。
- 不改变 `todo claim`/`todo done` 的租约协议；不新增外部依赖。
- `AGENTS.md` 与 `skills/**` 的同批更新属于本胶囊交付（ADR-0016「不做什么」登记的显式 gap）。

## 5. Out of scope

- 跨仓库写范围、跨 Feature 并集、第三方任务系统同步。
- 自动 supersede、自动重注入、自动修合同 SHA。
- 为历史胶囊批量补 Story 执行表（缺表一律 fail-closed，由人工按新模板补齐）。
