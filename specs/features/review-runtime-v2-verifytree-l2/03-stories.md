# User Stories & Sizing: review-runtime-v2-verifytree-l2

- **Diff 目标**: 本切片仅补治理文档（零源码改动）；运行时能力由 PR #193 已交付并按 `Story-*` 验收
- **Feature**: `review-runtime-v2-verifytree-l2`

## Story-1: 跨进程预算有上限

**As** 维护者，**I want** 单 head 的重试尝试与耗时跨进程累计并在触顶停止，**so that** 不会出现 3×N 的预算放大。

- AC1: `REVIEW_MAX_TOTAL_ATTEMPTS` 默认 3、合法域 1..6，非法值模块加载期 `fail-closed`。
- AC2: `REVIEW_MAX_TOTAL_MS` 默认按单次超时 × 总尝试上限推导，并受硬上限约束。
- AC3: 触顶写 `total_attempts_exhausted` / `total_time_exhausted` 事件，含 carried 值与上限。

## Story-2: salvage 不再接受残缺输出

**As** 审计者，**I want** 只有三件齐全的截断输出才能恢复，**so that** 残缺或伪造结论不会进入证据链。

- AC1: 缺 `review_body`、`verdict` 或 `declaration` 任一即拒绝恢复。
- AC2: `declaration` 接受对象或 `Reviewer:` 首行三形态。
- AC3: 被接受的 salvage 在「我的整体评价」机械披露恢复字段。

## Story-3: 并发认领不共享状态目录

**As** 维护者，**I want** 两个进程不会同时认领同一状态目录，**so that** attempt 输出不被互相覆写。

- AC1: 锁内容包含 `pid`、`claim_id`、`host`、`started_at`、`head_oid`。
- AC2: 陈旧锁替换后回读 `pid` 与 `claim_id`，不一致即退回独立目录。
- AC3: 活进程或宽限期内空锁返回 `live_owner`，不误删。

## Story-4: VerifyTree L2 不误剪跨切面维度

**As** 审查者，**I want** 六项跨切面必填维度永不被主机剪枝，**so that** `lib/workflows`-only 变更仍被审查。

- AC1: 永久禁剪集合固定为 `authority_semantics`、`semantic_alignment`、`default_off_isolation`、`domain_neutrality`、`behavior_change_disclosure`、`guidance_vs_obligation`。
- AC2: 只有所有声明该维度的子树 `unchanged` 才允许剪枝。
- AC3: `changedDims` 并入所有 `tree_sha` 变化的子树（含 supertree）。

## Story-5: host prune 不覆盖模型实质裁决

**As** 审查者，**I want** 主机剪枝只填补缺失/空/N/A 行，**so that** 模型证据图中的 violation 不被抹掉。

- AC1: 模型任一实质非 N/A 裁决即使缺字段也保持 `unverified`。
- AC2: 结构化/枚举/数组字段不得填自由文本。
- AC3: 子契约无 `not_applicable` 快捷路径时输出 `{status:'unverified', pruned:true, tree_sha, reason}`。

## Story-6: 剪枝锚定不可变 base_oid

**As** 审计者，**I want** 剪枝只以 packet 顶层 `base_oid` 为基准，**so that** tree_sha 证明锚定到被审 PR 的不可变祖先。

- AC1: 仅合法 40/64 位十六进制且本地存在的 commit 才启用剪枝。
- AC2: 缺失/非法/本地不存在时 fail-closed 不剪枝。
- AC3: 不使用可移动分支名 `main` 作为基准。

## Story-7: 收据来源可审计且防伪

**As** 维护者，**I want** 收据来源写入证据链且显式收据不可伪造，**so that** 作者不能提交 JSON 绕过门禁。

- AC1: `readReviewGateReceipt` 返回 `{projected, source_file}` 并写入 `validation_matrix.receipt_source`。
- AC2: 显式 `--receipt-file` 仅限仓库/已登记 worktree 的 `.loopx/state/` 且非 Git 跟踪文件。
- AC3: 采信层级为显式 > 本地 scoped > 其它 worktree，同级签名冲突才 fail-closed。

## Story-8: 测试反向映射与 Diff 降噪

**As** 审查者，**I want** 测试改动映射回 owner 子树且生成物不污染主 diff，**so that** 测试弱化与源码变更都被审查。

- AC1: 声明 `unit_tests` 变化标记 owner 子树 `changed` 并写入 `affected_unit_tests`。
- AC2: 生成物移入 `pr.generated.diff`，主 `pr.diff` 保留 stat 摘要。
- AC3: `diff-index.md` 分组并给出定向验证命令。

## Story-9: review.profile 档位透明

**As** 决策者，**I want** 默认档位变化被披露且有优先级，**so that** 低档位不会悄悄放宽门禁。

- AC1: 仓库配置 `stage1=medium`、`stage2=low`。
- AC2: 优先级 CLI > `REVIEW_REASONING_EFFORT` > 仓库 profile > runtime 默认。
- AC3: 非法档位忽略并告警；Stage 2 输出仍过 `buildEvidenceGraph` 与 `--check-result`。
