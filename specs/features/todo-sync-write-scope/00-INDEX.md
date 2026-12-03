# Feature Capsule: todo-sync-write-scope

> **特性描述**：按 ADR-0016 实现独立 `loopx-flow todo sync`、Story 执行表模板升级与双层写范围核验（W10 / GitHub #48）
- **Feature Name**: `todo-sync-write-scope`
- **Branch**: `feature/todo-sync-write-scope`
- **LoopX Goal**: `todo-sync-write-scope-goal`
- **Current Status**: `IN_PROGRESS (Stage 1~4)` 
- **Contract Status**: `DRAFT (Pending Approval)`
- **Spec Anchors**: [ADR-0016](../../adr/0016-todo-sync-and-write-scope-boundary.md)（Accepted，`main@e216a03`）、`REQ-TODO-SYNC-1`、`REQ-FACADE-1`、`REQ-NATIVE-1`、`REQ-LEASE-1`、`REQ-CMD-CONTRACT-1`、`REQ-CHECK-IDENTITY-1`、`REQ-FAILCLOSED-1`

## 过程文档索引
1. [01-decisions.md](01-decisions.md) - 阶段 1：本胶囊实现取舍（产品决策见 ADR-0016）
2. [02-prd.md](02-prd.md) - 阶段 2：REQ 切片与承重假设
3. [03-stories.md](03-stories.md) - 阶段 3：故事拆分与独立可验证结果
4. [04-contract.md](04-contract.md) - 阶段 4：TypeScript 契约、AC 矩阵、Story 执行表
5. [05-evidence.md](05-evidence.md) - 阶段 5/6：门禁实测与质量收据（由 ingest 生成）

## 故事总览

| Story | 业务结果 | 依赖 | AC |
|---|---|---|---|
| `Story-1` | `todo sync` 命令骨架 + Gate1 冻结前置 + 能力门 | — | AC-1 |
| `Story-2` | 四列执行表解析、拓扑注入与 `operation_id` 幂等 | Story-1 | AC-2 |
| `Story-3` | 合同漂移检测与原生 `todo supersede` 审计 | Story-2 | AC-3 |
| `Story-4` | `todo done` 单任务增量守卫与 `check` 并集核验 | Story-2 | AC-4 |
| `Story-5` | `04-contract.md` 模板升级、AGENTS/Skills 与过期 ADR 说明同步 | Story-4 | AC-5 |

## Gate1 就绪清单（人工审批前）

- [x] `04-contract.md` 含冻结签名、Invariants、AC 矩阵、Scope、Verification Plan、依赖顺序
- [x] 每个 Story id 在 AC 矩阵各占一行
- [x] 契约引用至少一条 `REQ-*` 与 `ADR-*`
- [x] Story 执行表为 ADR-0016 固定四列，scope 非空
- [ ] 规格包提交并推送，Draft PR 可读（阶段 4 发布前置）
- [ ] Owner 在当前 head 发布 `gate=1` 评论（`loopx-flow approve contract todo-sync-write-scope --prepare`）

## 不做什么（本胶囊边界）

- 不改 `todo claim/done` 的租约语义（ADR-0015）。
- 不引入第二套操作账本、文件锁或 Glob 冲突检测器。
- 不做跨仓库写范围、跨 Feature 并集或第三方任务系统同步。
