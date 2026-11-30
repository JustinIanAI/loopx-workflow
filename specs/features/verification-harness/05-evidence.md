# Quality & Verification Evidence: verification-harness

## 1. LoopX 质量凭据 (Change Quality Receipt)

- **Status**: `UNBOUND (no change-quality receipt generated at this head)`
- **为什么没有 receipt_id**: `loopx-flow check` 本次在 detached worktree 上执行（精确 head `46fa597`，虽对应 `feature/verification-harness-w5` 内容，但本地未绑定 Goal 的 feature 分支），因此 `loopx change-quality record` / `verify` 未执行，本文件**不含** `receipt_id`，也不声明 Strict Mode Verified / PASSING。人类 Gate 1 审批与后续 `loopx-flow check` 必须在具备 Goal 的干净 feature 分支上重新生成收据。
- **Evidence Head (本文件生成时)**: `46fa597f75fb5345f3be911ca355a4c4a8dd0e52`
- **Base**: `31a93319b4f2776d63e4d65e2fa5c5b8a67c43e6`（= `origin/main`）
- **Diff SHA256 (scan scope)**: `a0d2474f719e218640bd9fded83818819d84d010b9d5b4250adea14c859dd76e`
  - 复算命令（裸 git，排除本证据文件自身，避免自我引用）：
    ```bash
    git diff 31a93319b4f2776d63e4d65e2fa5c5b8a67c43e6 -- . \
      ':(exclude)specs/features/verification-harness/05-evidence.md' | shasum -a 256
    ```
  - 本文件是唯一在本 head 之后追加的改动，且已被上式排除，因此在包含本文件的最终 head 上复算仍得同一值。
- **Full diff SHA256**: `7e6d38b2b03faf26a98d2ddac006cc4b7bab738088fa6ed78f5b307988192cb2`（复算命令 `git diff 31a93319b4f2776d63e4d65e2fa5c5b8a67c43e6 46fa597f75fb5345f3be911ca355a4c4a8dd0e52`，不含证据排除；本文件自身是 46fa597 之后唯一改动）
- **Proof (可复核引用)**: `specs/features/verification-harness/proofs/cli-surface-proof.json` 与 `cli-surface-proof.md`
  - `scope_fingerprint`: `6df0fb7bafcc0c3914aa2172bd7f9d23852b684e7905c1afb07dbe7f6dd4d6e6`（裸 `git` + `sha256` 复算见 §4）
  - `contract_revision`: `9058f94255a4a8d34555f1c705d1fd7ba9361e142854b0425f2aefb91cb6fdfc`（= `sha256(04-contract.md)`）
  - `overall_status`: `passed`（5/5 步 `passed`）；`source_dirty`: `false`
- **Receipt Chain**: `not_run`（本环境无 Goal；不伪造 `change_quality_receipt_v2`）

## 2. 代码审查结论 (Code Review Insights)
- **Reviewer**: `Default Semantic Review`
- **Blocker 缺陷数**: `0`
- **Warnings / Advisory**: `0`
- **反熵增治理**: 执行 `delete-first`。本轮按 `ADR-0019` 退役了 `features/cli-surface.md` 中“`single_owner` Gate 1 必须 `/dev/tty`、headless 只能走 `independent`”的过期 `Gotchas` 口径，并把 `single_owner` 在线评论授权（缺失评论 / 非 `accepted_by` 作者 / `accepted_by` 正例）纳入 `cli-gate1-approve-and-tamper-detect` 的 Prove 覆盖；未保留并行的 TTY 要求分支。

## 3. 本地四大硬门禁实测 (4-Slot Fresh Evidence)
- **Gate Results Source**: `local manual run (npm run <gate>) @ 46fa597`
- **Gate Verdict**: `passed`
- **Locale**: `LC_ALL=en_US.UTF-8`
- **用例统计**: `527 tests / 527 pass / 0 fail / 0 skipped / 0 todo`（本 PR 新增 `tests/unit/verification-harness.test.js` 11~18 共 8 条回归）

| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|
| `typecheck` | `npm run typecheck` | `0` | passed | 覆盖核心类型与接口定义 | `tsc --noEmit` | exact_scope | real | 无 |
| `lint` | `npm run lint` | `0` | passed | 语法与格式校验 | `scripts/gate-lint.sh` | exact_scope | real | 无 |
| `build` | `npm run build` | `0` | passed | 产物构建与 CLI 入口健康度 | `scripts/gate-build.sh` | exact_scope | real | 无 |
| `test` | `npm run test` | `0` | passed | 527 用例全绿（实测 6m31s） | `scripts/run-unit-tests.mjs` | exact_scope | real | 依赖本地 `loopx 2.3.0` 提供真实 canary |

## 4. 独立复算 (裸 git + sha256)

```bash
# scope_fingerprint：空树基线的内容寻址源码扫描（排除本 feature 的 proofs、docs/** 与全部 *.md）
E=$(git hash-object -t tree /dev/null)
git diff --no-color --binary "$E" HEAD -- . \
  ':(exclude)specs/features/verification-harness/proofs' \
  ':(exclude)docs/**' ':(exclude)*.md' | shasum -a 256
# => 6df0fb7bafcc0c3914aa2172bd7f9d23852b684e7905c1afb07dbe7f6dd4d6e6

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
