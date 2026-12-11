# Feature PRD Slice: review-runtime-v2-verifytree-l2

- **Feature**: `review-runtime-v2-verifytree-l2`
- **Goal**: `review-runtime-v2-verifytree-l2-goal`
- **Requirements**: `REQ-REVIEW-2` 增补项 7（Review Runtime V2 与 VerifyTree L2 剪枝不变量）、增补项 8（收据真实性与 `review.profile` 档位治理）
- **ADRs**: [ADR-0033](../../../docs/adr/0033-review-runtime-v2-and-verifytree-l2.md)（Accepted）、[ADR-0017](../../../docs/adr/0017-review-pipeline-reliability.md)、[ADR-0031](../../../docs/adr/0031-review-evidence-projection.md)、[ADR-0027](../../../docs/adr/0027-canonical-project-registry-for-linked-worktrees.md)

## 1. 切片范围

把 PR #193 已交付的 Review Runtime V2 与 VerifyTree L2 能力补记为合规 Feature 胶囊，并把 ADR-0033 晋升为 `Accepted`：

1. 单 head 跨进程总尝试/总时间预算与阶段状态续跑。
2. salvage 三件齐全判据。
3. `owner.lock` 原子认领、陈旧回收与 `claim_id` 回读。
4. VerifyTree L2 永久禁剪集合、supertree `changedDims`、`base_oid` 锚定与 host prune 边界。
5. 结构化字段形状安全与测试反向映射。
6. 跨 worktree 收据发现、显式收据防伪与 `validation_matrix.receipt_source`。
7. Diff 降噪（`pr.generated.diff` / `diff-index.md`）。
8. 仓库级 `review.profile` 默认档位与优先级。

本切片是治理补记：不改任何 `lib/**` 或 `tests/**` 源码，只补 `specs/features/review-runtime-v2-verifytree-l2/**`、ADR-0033 状态、`docs/adr/README.md`、设计文档口径与 Proof 证据。

## 2. 验收准则

1. 阶段状态身份组（`pr`/`stage`/`head_oid`/`prompt_sha256`/`agent_bin`/`selection_hash`）任一变化即作废旧状态。
2. 单 head 总尝试/总时间跨进程累计，触顶 `fail-closed` 并留下可审计事件。
3. salvage 仅接受 `review_body` + `verdict` + `declaration` 三件齐全；接受后必须在「我的整体评价」披露恢复字段。
4. `owner.lock` 认领必须原子，陈旧锁回收后回读 `pid` 与 `claim_id`；不一致即退回独立目录。
5. VerifyTree 永久禁剪六项跨切面维度；仅当所有声明子树 `unchanged` 才允许剪枝；supertree 变化并入 `changedDims`。
6. host prune 不得覆盖模型任何实质非 N/A 裁决；结构化/枚举/数组字段不得填自由文本。
7. 显式 `--receipt-file` 仅限 `.loopx/state/` 内非 Git 跟踪文件；越界、非 `.loopx/state/` 或已跟踪文件一律拒绝/忽略。
8. `review.profile` 默认 medium/low 生效且优先级固定；非法档位忽略并告警。
9. 四门禁全绿，测试只增不减；ADR-0033 状态为 `Accepted`。

## 3. 承重假设

- LoopX 原生 `pr-review` 的 packet 顶层 `base_oid` 不可变，可作为剪枝基准。
- `--check-result` 的 `ok === true` 是发布前唯一硬门禁；主机剪枝与 Stage 2 输出都必须通过其形状校验。
- 设计文档 §8.2.2/§8.2.3 是运行语义的权威描述；ADR-0033 已由 Owner 接受。
- 本切片零源码改动，因此不改变任何运行时行为；证明责任由既有 PR #193 的四门禁与测试承担。
