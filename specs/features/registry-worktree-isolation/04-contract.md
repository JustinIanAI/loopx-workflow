# Feature Contract & Tasks: registry-worktree-isolation

- **Contract-Status**: FROZEN & APPROVED
- **Feature Branch**: feature/registry-worktree-isolation
- **LoopX Goal**: registry-worktree-isolation-goal
- **ADR**: `docs/adr/0027-canonical-project-registry-for-linked-worktrees.md`
- **REQ**: `REQ-CONTRACT-LOCK-1`, `REQ-ENV-1`, `REQ-ENV-3`

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
export interface RegistryResolution {
  repoRoot: string;                 // 当前 checkout
  canonicalProjectRoot: string;     // linked worktree 为主 checkout；否则为自身
  registryPath: string;             // 最终传给 LoopX 的 --registry
  explicit: boolean;                // --registry / LOOPX_REGISTRY 是否显式
  linkedWorktree: boolean;
}

export interface GoalCreationBinding {
  projectRoot: string;              // bootstrap --project
  stateFile: string;                // 相对 projectRoot 的 state 路径
  registryPath: string;             // bootstrap --registry
}

export interface RegistryInvariants {
  explicitRegistryWins: true;
  linkedWorktreeUsesCanonicalProjectRegistry: true;
  missingCanonicalRegistryFailsClosed: true;
  independentCloneKeepsNativeFallback: true;
  goalCreationBindsCanonicalProjectRoot: true;
  worktreeMustNotOwnProjectRegistry: true;
  testsMustNotMutateRealRegistryOrConfig: true;
}
```

**不变量**

1. `--registry` / `LOOPX_REGISTRY` 永远优先。
2. linked worktree 默认 registry 是 `<main>/.loopx/registry.json`，不是 worktree 本地文件。
3. canonical registry 缺失时 fail-closed；不静默回落到 worktree 影子或全局。
4. 独立 clone 的 canonical 根是自身，继续 ADR-0024 的本地缺失回落。
5. `feature` / `issue` / `init` 的 Goal 创建使用 `GOAL_PROJECT_ROOT`，state 写入主 checkout。
6. 测试不得写、删、移动真实项目 registry；需要“无 config”断言的旧测试可临时移开真实 config，但必须在 `finally` 恢复；真实 registry 只能做 hash 不变断言。

## 2. AC 矩阵

| Story | AC | 验收条件 | 验证 |
|---|---|---|---|
| Story-1 | AC-1.1 | linked worktree 自动使用主 registry | `tests/unit/issues/issue-8.test.js` 第 7 组 |
| Story-1 | AC-1.2 | canonical 缺失 fail-closed 且零 LoopX 调用 | 同上 |
| Story-1 | AC-1.3 | 显式 registry 优先 | 同上 |
| Story-2 | AC-2.1 | `feature` bootstrap `--project` 指向主 checkout | `tests/unit/worktree-registry-isolation.test.js` |
| Story-2 | AC-2.2 | bootstrap `--registry` 指向主 registry | 同上 |
| Story-2 | AC-2.3 | worktree 无 `.loopx/registry.json` | 同上 |
| Story-3 | AC-3.1 | registry 测试只用临时 `LOOPX_REGISTRY` | `fail-closed-hardening.test.js` / `guard.test.js` |
| Story-3 | AC-3.2 | 旧 config 断言临时移开真实文件并在 finally 恢复 | `repo-isolation.js` + `pipeline-pr.test.js` |
| Story-3 | AC-3.3 | 真实 registry hash 不变 | `todo-managed-execution.test.js` |
| Story-4 | AC-4.1 | `doctor` 报告 worktree registry 影子 | `bin/loopx-flow` 控制面检查 |
| Story-4 | AC-4.2 | 独立 clone 保持回落 | `registry-default-resolution.test.js` |
| Story-4 | AC-4.3 | 显式 registry 缺失 fail-closed | `registry-default-resolution.test.js` D |

## 3. Scope

- `lib/paths.sh`：canonical 项目根、worktree 默认 registry、缺失阻断。
- `bin/loopx-flow`：`GOAL_PROJECT_ROOT`、`init`/`feature`/`issue` bootstrap 绑定、doctor 影子检测；不提供生产配置路径重定向。
- `tests/unit/`：registry/config 隔离与 worktree 回归。
- `docs/adr/0027-*.md` 与 PRD/设计文档回写。

## 4. Verification Plan

```bash
npm run typecheck
npm run lint
npm run build
npm run test
bin/loopx-flow doctor
```

附加验证：

- 在 linked worktree 执行 `bin/loopx-flow doctor`，确认不要求 worktree 本地 registry；
- 在临时 main + worktree fixture 执行 `loopx-flow feature`，确认 `--project` / `--registry` 均指向 main；
- 真实项目 registry 存在时，`npm test` 仍 587/587 通过。

## 5. 依赖顺序

1. Story-1：registry 解析与 fail-closed；
2. Story-2：Goal 创建绑定；
3. Story-3：测试隔离；
4. Story-4：doctor 与独立 clone 回归。
