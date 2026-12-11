# Implementation Decisions: review-runtime-v2-verifytree-l2

- **Status**: Proposed
- **Product decision**: [ADR-0033](../../../docs/adr/0033-review-runtime-v2-and-verifytree-l2.md)（Review Runtime V2 与 VerifyTree L2 剪枝不变量）
- **Requirements**: `REQ-REVIEW-2` 增补项 7 / 8
- **Feature**: `review-runtime-v2-verifytree-l2`
- **Goal**: `review-runtime-v2-verifytree-l2-goal`
- **Branch**: `feat/kr4-batch1-review-v2-verifytree-l2`

## 1. 实现取舍

| 决策 | 选择 | 理由 |
|---|---|---|
| 跨进程重试上限 | `REVIEW_MAX_TOTAL_ATTEMPTS`（默认 3，合法域 1..6）与 `REVIEW_MAX_TOTAL_MS` 跨进程累计，触顶 `fail-closed` 并在 `pipeline.log` 写 `total_attempts_exhausted` / `total_time_exhausted` | 消除 3×N 预算放大，补齐 ADR-0017 D2 的跨进程语义 |
| salvage 判据 | 必须同时具备 `review_body` + `verdict` + `declaration` 三件；`declaration` 接受对象或首行声明三形态 | 与 ADR-0017 D3 对齐，杜绝残缺输出被恢复 |
| `owner.lock` 并发 | 完整 JSON 先写 tmp，再 `fs.linkSync` 原子发布；`EEXIST` 后活进程/宽限期空锁返回 `live_owner`；陈旧回收经互斥锁抢占并回读 `pid + claim_id` | 消除空锁窗口与双进程共享同一状态目录覆写 attempt 输出（TOCTOU） |
| VerifyTree L2 永久禁剪 | `authority_semantics`、`semantic_alignment`、`default_off_isolation`、`domain_neutrality`、`behavior_change_disclosure`、`guidance_vs_obligation` 任何情况下不由主机剪枝 | 子树未变不能证明跨切面性质不受影响 |
| 可剪枝条件 | 白名单维度 + 所有声明该维度的子树 `unchanged` + `changedDims` 并入所有 `tree_sha` 变化的子树（含 `core-lib` 等 supertree） | 避免 `lib/workflows`-only 变更误剪跨切面维度 |
| 剪枝基准 | 只使用 packet 顶层不可变 `base_oid`，`git cat-file -e <oid>^{commit}` 校验；缺失/非法/本地不存在即不剪枝 | 分支名可移动，不能作为 tree_sha 证明锚点 |
| host prune 覆盖边界 | 仅模型行缺失或原始 verdict/status 为空/`not_applicable` 时允许；任何实质非 N/A 裁决保持 `unverified` | 主机不得抹掉模型证据图中的 violation |
| 结构化字段形状 | 禁止自由文本塞进枚举/数组字段；子契约支持 `not_applicable` 才构造合法行，否则输出 `{status:'unverified', pruned:true, tree_sha, reason}` | 宁缺毋假，避免 `check-result` 拒绝或伪造合法形状 |
| 收据来源 | `readReviewGateReceipt` 返回 `{projected, source_file}`，来源写入 `validation_matrix.receipt_source`；采信层级：显式 `--receipt-file` > 本地 scoped > 其它 linked worktree | 收据可审计，且无关 worktree 的残缺收据不毒化本地 scoped 收据 |
| 显式收据防伪 | `--receipt-file` 仅限仓库/已登记 worktree 的 `.loopx/state/` 内，且必须未被 Git 跟踪 | 作者提交伪造收据 JSON 不得投影为 `PASSED` |
| 测试反向映射 | 声明的 `unit_tests` 反向映射到 owner 子树，写入 `changed_test_files` / `affected_unit_tests` | 测试弱化类改动同时拥有 owner 维度审查面 |
| Diff 降噪 | 生成物移入 `pr.generated.diff`，主 `pr.diff` 保留精确 stat；`diff-index.md` 分组并给出定向验证命令 | 大 PR 的可读 diff 不被机器生成物污染 |
| `review.profile` 档位 | 仓库配置 `stage1=medium` / `stage2=low`，优先级 CLI > `REVIEW_REASONING_EFFORT` > 仓库 profile > runtime 默认 | Stage 1 承担对抗性发现，Stage 2 只做结构化抽取；必须在 PR 正文披露默认行为变化 |

## 2. 不做

- 不改五段式版式、`--check-result` 硬门禁与发布条件。
- 不实现 `REVIEW_STATE_STALE_MS` 的 mtime 回收与 `--clean-stale-state`（ADR-0017 D4 后续项）。
- 不改变四门禁定义、`npm run verify` 或 Gate1/Gate2 授权边界。
- 不接管原生 review 队列与批量审查能力。
- 不在本胶囊内虚构 PR #193 未交付的能力；所有 AC 均可在已合入 diff 与测试中定位。
