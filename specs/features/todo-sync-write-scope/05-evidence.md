# Quality & Verification Evidence: todo-sync-write-scope

## 1. LoopX 质量凭据 (Change Quality Receipt)
- **Status**: `PASSING (Strict Mode Verified)`
- **Review Engine**: `Default Semantic Review`
- **Diff SHA256 (scan scope)**: `517ffce66ed5d993c9c8aea2cedc7561c0fdeeb0953db921ce1a39f21890b60d`
- **Receipt Chain**: `Fail-Closed (prepare -> record -> verify, gate re-verified in check [3/3])`
- **LoopX Scope Fingerprint**: see the LoopX change-quality receipt

## 2. 代码审查结论 (Code Review Insights)
- **Reviewer**: `Default Semantic Review`
- **Blocker 缺陷数**: `0`
- **Warnings / Advisory**: `0`
- **反熵增治理**: 执行 `delete-first`，彻底消除旧逻辑与废弃变量，零幽灵代码。

## 3. 本地四大硬门禁实测 (4-Slot Fresh Evidence)
- **Gate Results Source**: `loopx_flow_gate_results_v0`
- **Gate Results Schema**: `loopx_flow_gate_results_v0`
- **Gate Verdict**: `passed`

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | 覆盖核心类型与接口定义 | `npm run typecheck` | exact_scope | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 语法与格式校验 | `npm run lint` | exact_scope | real | 无 |
| `build` | `npm run build` | `0` | passed | 产物构建与 CLI 入口健康度 | `npm run build` | exact_scope | real | 无 |
| `test` | `npm run test` | `0` | passed | 单测套件与独立断言 | `npm run test` | exact_scope | real | 依赖本地环境 |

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
