# Quality & Verification Evidence: registry-worktree-isolation

- **Status**: PRE_GATE1_BASELINE
- **Branch**: `feature/registry-worktree-isolation`
- **Code Commit**: `357f881`
- **Note**: 本文件是 Gate1 前的本地基线证据；正式 `check` 收据仍待 Gate1 批准后生成。

## Four Gates

| Gate | Result | Evidence |
|---|---|---|
| typecheck | passed | `npm run typecheck` exit 0 |
| lint | passed | `npm run lint` exit 0 |
| build | passed | `npm run build` exit 0 |
| test | passed | `npm run test` 587/587 pass, 0 fail |

## Targeted Regression

- `tests/unit/worktree-registry-isolation.test.js`：linked worktree `feature` 绑定主 checkout，worktree 无 registry。
- `tests/unit/issues/issue-8.test.js`：worktree 默认主 registry；canonical 缺失 fail-closed；显式 registry 优先。
- `tests/unit/fail-closed-hardening.test.js`：使用临时 `LOOPX_REGISTRY`。
- `tests/unit/todo-managed-execution.test.js`：真实 registry hash 不变。
- `tests/unit/helpers/repo-isolation.js` + `pipeline-pr.test.js`：不再重命名真实 config。
