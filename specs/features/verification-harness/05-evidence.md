# Quality & Verification Evidence: verification-harness

## 1. LoopX 质量凭据 (Change Quality Receipt)

- **Status**: `UNBOUND (no change-quality receipt generated at this head)`
- **为什么没有 receipt_id**: `loopx-flow check` 在本交付环境无法解析 Goal 身份（本工作树在 `agent/loopx-dev/tre-159` 分支，既非 `feature/<name>` / `fix/issue-<id>`，也未绑定 Goal），因此 `loopx change-quality record` / `verify` 均未执行，本文件**不含** `receipt_id`，也不声明 Strict Mode Verified / PASSING。人类 Gate 1 审批与后续 `loopx-flow check` 必须在具备 Goal 的干净 feature 分支上重新生成收据。
- **Evidence Head (本文件生成时)**: `69bd8ec4a61551501b96eb1b0b9830af2a3e4fa1`
- **Base**: `31a93319b4f2776d63e4d65e2fa5c5b8a67c43e6`（= `origin/main`）
- **Diff SHA256 (scan scope)**: `da1f21f557ed5298d744dd49fd03af5aba4be689a2772cffcdbed303e605e558`
  - 复算命令（裸 git，排除本证据文件自身，避免自我引用）：
    ```bash
    git diff 31a93319b4f2776d63e4d65e2fa5c5b8a67c43e6 -- . \
      ':(exclude)specs/features/verification-harness/05-evidence.md' | shasum -a 256
    ```
  - 本文件是唯一在本 head 之后追加的改动，且已被上式排除，因此在包含本文件的最终 head 上复算仍得同一值。
- **Full diff SHA256**: `97bafd90652eae62933f6dd861bb7c3406f73db1cb616b2316f2477a390f3079`（`git diff 31a9331...`，不含证据排除）
- **Proof (可复核引用)**: `specs/features/verification-harness/proofs/cli-surface-proof.json` 与 `cli-surface-proof.md`
  - `scope_fingerprint`: `a6929a4e214a983a2ff88631a886aea739514f89dd381de8ae2e7b5dc39b187b`（裸 `git` + `sha256` 复算见 §4）
  - `contract_revision`: `9058f94255a4a8d34555f1c705d1fd7ba9361e142854b0425f2aefb91cb6fdfc`（= `sha256(04-contract.md)`）
  - `overall_status`: `passed`（5/5 步 `passed`）；`source_dirty`: `false`
- **Receipt Chain**: `not_run`（本环境无 Goal；不伪造 `change_quality_receipt_v2`）

## 2. 代码审查结论 (Code Review Insights)
- **Reviewer**: `Default Semantic Review`
- **Blocker 缺陷数**: `0`
- **Warnings / Advisory**: `0`
- **反熵增治理**: 执行 `delete-first`，本轮删除 `--output-dir` 整目录排除这一 fail-open 分支，未保留并行兜底路径。

## 3. 本地四大硬门禁实测 (4-Slot Fresh Evidence)
- **Gate Results Source**: `local manual run (npm run <gate>) @ 69bd8ec`
- **Gate Verdict**: `passed`
- **Locale**: `LC_ALL=en_US.UTF-8`
- **用例统计**: `526 tests / 526 pass / 0 fail / 0 skipped / 0 todo`（本 PR 新增 `tests/unit/verification-harness.test.js` 11~17 共 7 条回归）

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | 覆盖核心类型与接口定义 | `tsc --noEmit` | exact_scope | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 语法与格式校验 | `scripts/gate-lint.sh` | exact_scope | real | 无 |
| `build` | `npm run build` | `0` | passed | 产物构建与 CLI 入口健康度 | `scripts/gate-build.sh` | exact_scope | real | 无 |
| `test` | `npm run test` | `0` | passed | 526 用例全绿（实测 6m26s） | `scripts/run-unit-tests.mjs` | exact_scope | real | 依赖本地 `loopx 2.3.0` 提供真实 canary |

## 4. 独立复算 (裸 git + sha256)

```bash
# scope_fingerprint：空树基线的内容寻址源码扫描（排除本 feature 的 proofs、docs/** 与全部 *.md）
E=$(git hash-object -t tree /dev/null)
git diff --no-color --binary "$E" HEAD -- . \
  ':(exclude)specs/features/verification-harness/proofs' \
  ':(exclude)docs/**' ':(exclude)*.md' | shasum -a 256
# => a6929a4e214a983a2ff88631a886aea739514f89dd381de8ae2e7b5dc39b187b

# contract_revision：契约文件 SHA-256
shasum -a 256 specs/features/verification-harness/04-contract.md
# => 9058f94255a4a8d34555f1c705d1fd7ba9361e142854b0425f2aefb91cb6fdfc
```

两者与 `cli-surface-proof.json` 中的值逐字一致；`source_dirty=false`。

## 5. Gate 1 顺序规程 (H1)

`contract_revision` 绑定 `04-contract.md` 全文，而 `approve contract` 会把其中的
`Contract-Status` 改写为 `FROZEN & APPROVED`，审批动作本身即令已提交 Proof 变 stale。
因此固定顺序为：**`approve contract` → 同轮重跑 `prove-cli-surface.js` → 提交新
Proof → 再推送/合入**（详见 `skills/verification-harness/SKILL.md` "Maintenance Loop"）。
回归见 `tests/unit/verification-harness.test.js` test 14：改 `Contract-Status` 后
`contract_revision` 与已提交 Proof 不等（红），同轮重新 Prove 并提交后相等（绿）。
