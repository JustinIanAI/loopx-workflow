# ADR-0022：合入前核验 change-quality 严格收据（覆盖全部可解析 Goal 的 PR）

- **状态**：Accepted（开关默认关闭；本状态随 V1.1.0 Wave 1A PR 提请 Owner 在 Gate2 以 `adr-accepted: docs/adr/0022-merge-verify-change-quality-receipt.md` 正式签批。范围对应 Issue #126；取代长期未合入的 PR #113 的 feature 胶囊车道方案）
- **日期**：2026-12-12
- **关联**：[ADR-0011](./archive/0011-evidence-traceability-and-quality.md)（决策 4：LoopX `change-quality` 是唯一质量裁决；决策 8：收据缺失/失效/未验证 → 非 0 且不得推进）、[ADR-0012](./archive/0012-delivery-authorization-and-recovery.md)（Gate2 交付授权）、[ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md)（Issue R0/R1/R2 交付分级）、`REQ-QUALITY-3`、`REQ-QUALITY-4`（本 ADR 回写产品正文的新增需求）、`REQ-CHECKPOINT-2`、`REQ-FAILCLOSED-1`

## 背景

`loopx-flow check` 会在交付前生成并核验 LoopX `change-quality` 严格收据（`change-quality prepare/record/verify`，ADR-0011 决策 4）。但 `loopx-flow merge` 的合入路径不核验收据：Gate2 授权、`--check-merge-readiness` 物理锁、二次 HEAD 校验、Squash 合入——`grep change-quality` 的命中全部在 `check` / `doctor` 诊断路径里。

后果：只要跳过 `check`（或 `check` 的收据后来失效），PR 可以带着未生成、已过期或未通过核验的质量收据被合入主干。ADR-0011 决策 8 写的是「收据缺失/失效/未验证 → 非 0 且**不得推进**」，而推进到主干正是最需要它的那一步。

历史 PR #113 曾实现一版开关，但把生效范围限定在「能解析出 feature 胶囊身份」的 PR，`fix/issue-*`（Issue R1/R2）车道被跳过。这留下一个 fail-open 后门：Feature PR 只要身份名称解析失败或走上 feature 之外的命名，就完全不进入收据核验。本 ADR 按 Owner 已锁定的 Q2 决议，把范围改为**所有可解析 Goal 的 PR**，并补齐 head 绑定与基线一致性判据。

## 决策

1. **新增可选开关 `merge_require_quality_receipt`**，类型布尔；**字段缺失、`false` 或任何非布尔值即关闭**。关闭态不新增任何 `loopx` 调用，行为与 v1.0.0 逐字节一致。非布尔值另在 stderr 打一行 `[WARN]`（静默忽略会让写错类型的配置看起来「已启用」）。
2. **Q2 生效范围：所有可解析 Goal 的 PR**。`merge` 已解析出非空 Goal 时（Feature PR 的 `<feature>-goal` / PR body `loopx-meta.goal_id`，Issue R1/R2 的 `issue-<id>-goal`）一律核验；R0 与纯文档 PR 不建 Goal，无法解析 Goal 时**跳过并打印显式审计行**，不阻断合入（ADR-0023 的 R0 豁免与 ADR-0026 的 docs-static 车道保持有效）。
3. **合入前强制核验一次 `change-quality verify`**：在「readiness 通过、二次 HEAD 一致」之后、`gh pr merge` 之前，调用
   `loopx change-quality verify --goal-id <goalId> --repo-path <PROJECT_ROOT> [--base-ref <resolved base>] --format json`。
   同一 Goal 在一次 `merge` 内最多调用一次（Issue R1/R2 既有的收据核验与新门禁共享结果），不重跑四门禁、不重跑审查。
4. **fail-closed 判据**（任一不满足即非 0，且绝不调用 `gh pr merge`）：
   - `ok === true` 且 `status === "valid"`（`disabled` / `no_changes` / `receipt_missing` / `stale_receipt` / `invalid_receipt` 都不是有效收据）；
   - 收据绑定**当前精确 PR head**：`pr_evidence.head_commit`（或 `scope.head_commit`）与 `gh pr view` 的 `headRefOid` 大小写不敏感相等；
   - **存在远程基线时**（`origin/HEAD` → `origin/main` → `origin/master` 可解析）：收据的 `base_commit` 与本地 `rev-parse <base-ref>^{commit}` 一致。
   - `loopx` 不可用时同样 fail-closed。
5. **基线口径与 `check` 同源**：沿用 `discoverBaseRef`（`origin/HEAD`→`origin/main`→`origin/master`），不使用 `gh pr view` 的短名 `main`；远程基线不可解析时不传 `--base-ref`（LoopX 默认 `origin/main` 会自行 fail-closed），也不伪造基线。
6. **附带硬化 1：结构化 `ADR_CHECK`**。`enforceIssueImpact` ↔ `verifyAdrAcceptance` 之间不再传递 `ADR_CHECK<all>|<changed>|<declaredNotInDiff>` 拼接字符串，改为结构化计划 `{ adrs, changed, declared, declaredInDiff }`。`loopx-impact.adrs` 同时接受完整路径与四位短 ID；短 ID 在「本地 `docs/adr` ∪ PR diff」中**唯一匹配**才解析为 canonical 路径，0 匹配或歧义匹配 fail-closed 并列出候选（消灭 PR #200 撞到的短 ID 404 坑）。
7. **附带硬化 2：`verdictFromBody` 尾注识别**。审查正文的 `English verdict:` 行允许标准说明性尾注：破折号从句（`— …` / `- …`）或括号从句（`(comment-only fallback)`），并支持 `COMMENT`。但只认行首 verdict 词本身，`NOT APPROVE`、`APPROVE?`、`APPROVED`、`APPROVE_MAYBE` 与正文其他位置出现的词一律返回空，保持 fail-closed。

## 与既有门禁的关系

| 门禁 | 位置 | 判据 |
| :--- | :--- | :--- |
| Gate1 | `approve contract` | 人工授权 + 契约 SHA 锁定 |
| 四门禁 + 质量收据 | `check` | `npm run typecheck && lint && build && test` + `change-quality verify` |
| Gate2 | `release-approve` / 页面 Approve | 人工授权绑定 head |
| 就绪度物理锁 | `merge` `[2/4]` | `--check-merge-readiness` + 二次 HEAD |
| **质量收据（本 ADR）** | `merge` `[2.5/4]` | `change-quality verify` `ok === true` + `status=valid` + 绑定 head/base |

本开关是给「`check` 可以被绕过」这个缺口打的补丁，不替代 `check`，也不替代 Gate2。

## 否决

- **否决默认开启**：会立刻改变所有存量 PR 的合入失败条件；启用前要求相关 Goal 能稳定产出收据。默认关闭是刻意的，启用是 Owner 的配置动作。
- **否决仅在 feature 胶囊车道生效（PR #113 旧方案）**：会留下 Feature/命名解析失败即完全跳过核验的 fail-open 后门，与 Q2 决议冲突。
- **否决在 `merge` 里重跑四大门禁**：`verify` 的契约是「只验指纹，不重跑」（ADR-0011 决策 4）；重跑会把合入变成第二次 CI，成本与语义双错。
- **否决只检查 `ok === true`**：LoopX 在资格未启用（`disabled`）或 scope 为空（`no_changes`）时也返回 `ok=true`，那不是「有有效收据」。必须同时要求 `status=valid` 并绑定 head/base。
- **否决把开关做成环境变量**：交付门禁的取值必须随仓库走（可审计、可 diff）。
- **否决对 ADR 短 ID 做模糊/前缀匹配**：歧义必须报错，不能让“看起来像”的路径带过授权核验。

## 启用方式（Owner 动作）

```json
{
  "schema_version": "loopx_workflow_config_v0",
  "authorization_mode": "single_owner",
  "merge_require_quality_receipt": true
}
```

启用前置：目标 Goal 必须已启用 change-quality 资格（`loopx configure-goal --goal-id <id> --change-quality-enabled --execute`），否则 `verify` 会 fail-closed（诊断卡与 `check` 一致）。

## 安全边界（必须如实披露）

- 开关只读**布尔 `true`**：字符串 `"true"`、`1`、缺失一律视为关闭。
- `verify` 在本机 `PROJECT_ROOT` 上执行，核验的是**本地检出**对应的收据；因此必须断言收据 `head_commit` 等于 PR head。收据没带 head 字段时按无法绑定处理并 fail-closed，绝不在「本地是旧提交」时假装核验了 PR head。
- `base_commit` 是 `rev-parse <base-ref>` 的结果（不是 merge-base），随基线移动而改变；收据与基线的绑定通过该值校验。
- 跳过路径（无 Goal）只打印审计行，不写第二状态源；本机日志不进入 Git。

## 修订

- PRD：新增 `REQ-QUALITY-4`（开关语义、Q2 范围、head/base 绑定与 fail-closed 条件）。
- 设计：`merge` 命令表补充 `[2.5/4]` 收据门禁、失败路径与资产；补充结构化 `ADR_CHECK` 与 `verdictFromBody` 尾注契约。
- 退役：PR #113 的「仅 feature 胶囊车道 + 跳过写 `.loopx/audit` 日志」方案作废；Issue #126 由本 ADR 关闭范围歧义。

## 不做什么

- 不改变 Gate1/Gate2 授权模型，不新增审批主体。
- 不自动启用开关，不自动为 Goal 开启 change-quality 资格。
- 不在合入路径重跑四门禁或模型审查。
- 不迁移历史 Goal，也不改写既有收据。
