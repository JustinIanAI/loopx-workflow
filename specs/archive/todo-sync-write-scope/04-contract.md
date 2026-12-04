# Feature Contract & Tasks: todo-sync-write-scope

- **Contract-Status**: FROZEN & APPROVED
- **Feature Branch**: `feature/todo-sync-write-scope`
- **LoopX Goal**: `todo-sync-write-scope-goal`
- **Spec Anchors**: [ADR-0016](../../../docs/adr/0016-todo-sync-and-write-scope-boundary.md)（Accepted，`main@e216a03`）、`REQ-TODO-SYNC-1`、`REQ-FACADE-1`、`REQ-NATIVE-1`、`REQ-LEASE-1`、`REQ-CMD-CONTRACT-1`、`REQ-CHECK-IDENTITY-1`、`REQ-FAILCLOSED-1`

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
/** 已冻结签名：实现不得增删字段语义；新增字段须先修订 ADR-0016 与 REQ-TODO-SYNC-1。 */
export type StoryId = string & { readonly __brand: 'StoryId' };
export type OperationId = string & { readonly __brand: 'OperationId' };

export interface StoryExecutionRow {
  storyId: StoryId;                 // 必须同时存在于 03-stories.md 与 AC 矩阵
  writeScopes: string[];            // 非空、仓库相对 POSIX glob
  dependsOn: StoryId[];             // 空数组 = 无依赖
  validationCommand: string | null; // 无 shell 的单条 argv 安全命令
}

export interface TodoSyncOptions {
  feature: string;
  goalId: string;                   // 默认 `${feature}-goal`
  dryRun: boolean;
  supersede: string[];              // 显式 supersede 的 LoopX todo_id
}

export interface TodoSyncPlan {
  feature: string;
  contractSha12: string;            // 04-contract.md SHA256 前 12 位小写十六进制
  order: StoryId[];                 // 依赖拓扑序
  rows: StoryExecutionRow[];
  operationIdByStory: Record<StoryId, OperationId>;
}

export interface TodoSyncResult {
  mode: 'dry-run' | 'apply';
  injected: StoryId[];
  skipped: StoryId[];               // already_exists 幂等跳过
  superseded: string[];
}

export interface ScopeViolation {
  path: string;                     // 越界文件（仓库相对）
  allowedScopes: string[];          // 命中的允许范围（为空表示无任何匹配）
}

export interface ScopeGuardResult {
  ok: boolean;
  violations: ScopeViolation[];
}

export interface WriteScopeGuardInput {
  feature: string;
  rows: StoryExecutionRow[];        // 已同步 Story 的并集来源
  baselineRef: string;              // todo done: claim 基线；check: merge-base(base, HEAD)
  headRef: string;                  // 已提交 HEAD（工作区必须干净）
}
```

### Invariants

- **I1 冻结前置**：`todo sync` 仅在 `Contract-Status: FROZEN & APPROVED` 且 `sha256(04-contract.md)` 等于 Goal 锁定的 `contract_revision` 时执行；否则非 0、零写入。
- **I2 幂等键**：`operation_id = wf-sync:<feature>:<sha12>:<story>`；重复执行必须得到 `already_exists=true` 且不重复写入。
- **I3 归属前缀**：注入 Todo 文本固定以 `[wf-sync:<feature>] ` 开头；`--supersede` 与漂移检测只认该前缀。
- **I4 依赖方向**：`Story-A Depends On Story-B` ⇒ Story-B 的 Todo 携带 `--unblocks-todo-id <Story-A 的 todo_id>`；按拓扑序注入；缺依赖、自依赖、环依赖非 0。
- **I5 降级披露**：`task_domain=code`、真实 remote 派生的 `task_repository`、非空 `required_write_scopes` 三元组缺任一项必须显式披露并退化为全局互斥，不得静默按隔离放行。
- **I6 supersede 权威**：只接受带归属前缀且非 `done` 的 Todo；先 supersede 再注入（LoopX successor 必须已存在，且同文本 add 与 active 旧 Todo 冲突）；委托原生 `loopx todo supersede --reason "wf-sync-drift successor=<新 tid>"`，未持租时先受管 claim 取得租约栅栏（`--task-lease-idempotency-key`/`--task-lease-expected-version`）；审计落原生 `reason` 与终态，不写本地账本。
- **I7 done 只守不改**：`todo done` 的写范围判断发生在 `loopx todo complete` 之前；越界非 0 且 Todo 保持未完成，不得改写/补偿 LoopX 结论。
- **I8 check 基线**：`check` 只能对 `merge-base(resolve_change_quality_base_ref, HEAD)` → 已提交 HEAD 取 diff；允许范围 = Story scope 并集 ∪ `specs/features/<feature>/**` ∪ `specs/archive/**/proofs/**` ∪ 契约引用的 `docs/adr/NNNN-*.md`；仅当本 PR 变更 `04-contract.md` 时额外允许 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md`；脏树按既有规则 fail-closed。
- **I9 零写入 dry-run**：`--dry-run` 不执行 `todo add`、`todo supersede`、registry 或任何胶囊文件写入。

## 2. Story 执行表（ADR-0016 固定四列）

| Story ID | Required Write Scope | Depends On | Validation Command |
|---|---|---|---|
| `Story-1` | `bin/loopx-flow`, `lib/todo-sync.js`, `tests/unit/todo-sync-command.test.js` | — | `node --test tests/unit/todo-sync-command.test.js` |
| `Story-2` | `lib/todo-sync.js`, `tests/unit/todo-sync-plan.test.js` | `Story-1` | `node --test tests/unit/todo-sync-plan.test.js` |
| `Story-3` | `lib/todo-sync.js`, `tests/unit/todo-sync-supersede.test.js` | `Story-2` | `node --test tests/unit/todo-sync-supersede.test.js` |
| `Story-4` | `bin/loopx-flow`, `lib/todo-sync.js`, `tests/unit/todo-sync-scope-guard.test.js` | `Story-2` | `node --test tests/unit/todo-sync-scope-guard.test.js` |
| `Story-5` | `bin/loopx-flow`, `AGENTS.md`, `skills/**`, `docs/adr/0028-async-review-execution.md`, `tests/unit/todo-sync-template.test.js` | `Story-4` | `node --test tests/unit/todo-sync-template.test.js` |

> `cmd_todo_sync` 的 `usage()` 文案与 design §3.1 五维契约同批更新；`specs/features/todo-sync-write-scope/**` 由 `check` 的允许范围自动覆盖。

## 3. Scope

**In scope**

- `bin/loopx-flow`：`todo sync` 分派、`cmd_todo` 的 `done` 守卫、`cmd_check` 的并集核验、`cmd_feature` 模板升级。
- `lib/todo-sync.js`：执行表解析、拓扑排序、`operation_id`、前缀编解码、glob 匹配。
- `tests/unit/todo-sync-*.test.js`：四个故事级用例 + 模板用例（fake CLI / fake git）。
- `AGENTS.md`、`skills/**`、`docs/adr/0028-async-review-execution.md`：指令面与过期说明同步。
- `specs/features/todo-sync-write-scope/**`：本胶囊证据与回写。

**Out of scope**

- `todo claim`/`todo done` 的租约协议变更。
- 跨仓库/跨 Feature 写范围。
- 历史胶囊批量补表。

## 4. AC 矩阵

| AC | Story | 可核验断言 | 验证方式 |
|---|---|---|---|
| AC-1 | `Story-1` | 契约未冻结/未审批时 `todo sync` 非 0 且 `todo add` 零调用；冻结后进入注入流程；缺 `loopx`/`todo.lease` 能力时非 0 | `node --test tests/unit/todo-sync-command.test.js`（fake CLI 记录 argv） |
| AC-2 | `Story-2` | 四列解析逐列正确；拓扑序正确且 `--unblocks-todo-id` 指向被解锁 Story；重复执行 `already_exists` 跳过；缺依赖/环依赖非 0；`--dry-run` 零写入 | `node --test tests/unit/todo-sync-plan.test.js` |
| AC-3 | `Story-3` | `<sha12>` 变化阻断在途/待办并列出 `tid`；`--supersede` 拒绝无前缀与非 `done` 之外的越权目标；调用原生 `todo supersede`，successor 记录在原生 `reason`（`wf-sync-drift successor=<tid>`）且可查（LoopX 2.3.0 不支持在 successor 尚不存在时写 `superseded_by`） | `node --test tests/unit/todo-sync-supersede.test.js` |
| AC-4 | `Story-4` | `todo done` 单任务越界非 0 且 Todo 保持未完成；`check` 越界非 0 且在写收据前终止；`check` 脏树 fail-closed；`05-evidence.md` 回写不被误杀 | `node --test tests/unit/todo-sync-scope-guard.test.js` |
| AC-5 | `Story-5` | 新模板含逐字四列 Story 执行表；`gate1_spec_complete` 兼容新旧形态；`AGENTS.md`/`skills/**` 与 design 一致；ADR-0028 过期行已修正；四门禁全绿 | `node --test tests/unit/todo-sync-template.test.js` + `npm run typecheck && npm run lint && npm run build && npm run test` |

## 5. Verification Plan

| 层 | 内容 |
|---|---|
| 单元（纯函数） | 执行表解析、拓扑排序、`operation_id`、前缀编解码、glob 匹配与越界报告 |
| 命令（fake CLI） | fake `loopx` 记录 argv：断言冻结前置、`todo add` 参数、`already_exists` 跳过、supersede 参数、done 守卫顺序 |
| 集成（真实 LoopX Canary） | 隔离 `LOOPX_TMP_DIR` 的临时 Goal：`todo add --operation-id` 两次得到 `already_exists`，`todo supersede` 后 `superseded_by` 可读；主仓库 `.loopx/registry.json` 零残留 |
| 门禁 | `npm run typecheck && npm run lint && npm run build && npm run test` 全绿；`loopx-flow check` 收据 `ok=true`（源码 scope 变化时先重生 `specs/archive/verification-harness/proofs/**` 并纳入允许范围） |
| 文档一致性 | design §3/§3.1/§10 与 `usage()` 一致；`AGENTS.md` 阶段 5 含 `todo sync`；ADR-0028 编号说明已更新 |

## 6. 依赖顺序 (Dependency Order)

```text
Story-1 ──▶ Story-2 ──┬──▶ Story-3
                      └──▶ Story-4 ──▶ Story-5
```

- `todo claim` 以 Story 为粒度认领；Story-3 与 Story-4 在 Story-2 完成后可并行（写范围不重叠）。
- Story-5 依赖 Story-4 定稿的命令语义，避免模板先于实现固化。
