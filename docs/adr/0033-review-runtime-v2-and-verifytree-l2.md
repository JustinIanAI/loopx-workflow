# ADR-0033：审查运行时 V2（跨进程预算、salvage 判据）与 VerifyTree L2 剪枝不变量

- **状态**：Accepted
- **日期**：2026-12-11
- **接受记录**：Owner 于 2026-12-11 在 Item #3（e89）拍板接受（方案 1：补建 Feature 胶囊 + ADR-0033 `Accepted`，并授权 Gate1 + Gate2 合入）。
- **关联**：[ADR-0017](0017-review-pipeline-reliability.md)（审查管线可靠性，D2/D3 的语义在此落地）、[ADR-0013](0013-align-review-architecture-with-loopx-philosophy.md)（两阶段解耦与证据封顶）、[ADR-0027](0027-canonical-project-registry-for-linked-worktrees.md)（跨 worktree 收据发现）、[ADR-0031](0031-review-evidence-projection.md)（四门禁投影）、PR [#193](https://github.com/JustinIanAI/loopx-workflow/pull/193)

## 背景

PR #193 引入 Review Runtime V2（阶段状态、跨进程续跑、VerifyTree L2 未变子树剪枝、Diff 降噪索引、仓库级 `review.profile`）。独立对抗性审查在精确 head `00a10c54` 上发现两类 P1 与六类 P2：

1. **误剪跨切面必填维度**：剪枝只要求「某个未变子树声明了该维度」，不要求所有声明者未变，也不把 tree_sha 已变化的 supertree（如 `core-lib`）计入受影响维度。一次 `lib/workflows`-only 变更会把 `authority_semantics`、`semantic_alignment`、`default_off_isolation`、`domain_neutrality` 剪成 `not_applicable`。
2. **主机剪枝覆盖模型实质裁决**：模型已给出 `verdict=misleading` 等实质结论、仅因字段不全被判 `unverified` 时，host prune 仍会把它改写成 `verified + not_applicable`，抹掉证据图里的 violation。
3. 跨进程总尝试/总时间无上限（3×N 预算放大）；salvage 判据用 `findings` 而非契约要求的 `declaration`；剪枝基准使用可移动分支名 `main` 而非 packet 的 `base_oid`；收据来源未进入证据链且全局冲突会吞掉有效 scoped 收据；测试文件变化不映射回 owner 子树；`review.profile` 默认档位改变未披露。

本 ADR 把这些运行语义与不变量写成可验收契约，并明确默认行为变化。

## 决策

### D1：VerifyTree L2 剪枝不变量

- **永久禁剪维度**：`authority_semantics`、`semantic_alignment`、`default_off_isolation`、`domain_neutrality`、`behavior_change_disclosure`、`guidance_vs_obligation` 属 LoopX 跨切面必填证据，**任何情况下**不得由主机剪枝。子树「未变」只证明路径层面没有文件命中，不能证明这些跨切面性质不受本次变更影响。
- **可剪枝维度的充分条件**：除白名单限制外，必须**所有**声明该证据维度的子树均为 `unchanged`（base tree sha === head tree sha，且没有文件/测试命中）。
- **changedDims 完整性**：所有 `tree_sha` 发生变化的子树（包括 `lib/` 这类 supertree）必须并入受影响维度集合；supertree 变化即使没有文件直接命中该子树，也视为受影响。
- **缺证明语义收窄**：`missing_tree_proof` 只记录「取不到 base/head tree sha」的子树；已变化但无文件命中的 supertree 不再被误报为缺证明。
- 只有至少命中一个已知子树时才允许剪枝；全部未命中（例如仅 README）保守不剪。

### D2：主机剪枝不得覆盖模型实质裁决

- 仅当模型行缺失，或模型原始 `verdict`/`status` 为空或为 `not_applicable`（含 `n/a`/`na`/`none`）时，才允许 host prune。
- 模型一旦给出任何实质非 N/A 裁决（`violated`、`misleading`、`unintended_drift`、`blocking`、`unverified` 等），即使缺少 required fields，也必须保持 `unverified`（fail-closed），不得写成 `verified + not_applicable`。
- 该规则在 `evidence-builder.js` 与 `verify-tree.js` 共用同一份白名单与禁剪集合，避免两处漂移。

### D3：单 head 跨进程总尝试与总时间预算

- `REVIEW_MAX_TOTAL_ATTEMPTS`：默认 **3**，合法域 `1..6`，非法值在模块加载期 fail-closed；判定口径为 `carriedAttempts + attempt`。
- `REVIEW_MAX_TOTAL_MS`：默认 `REVIEW_TIMEOUT_MS × REVIEW_MAX_TOTAL_ATTEMPTS`，硬上限 `REVIEW_TIMEOUT_MS_MAX × REVIEW_MAX_TOTAL_ATTEMPTS`；跨进程累计耗时写入阶段状态 `elapsed_total_ms`，触顶即 fail-closed。
- 触顶不静默：`pipeline.log` 写 `event=total_attempts_exhausted` / `event=total_time_exhausted`，含 carried 值与上限。
- 单次 `REVIEW_TIMEOUT_MS` / `REVIEW_RETRY_BUDGET_MS` 的既有语义不变；本决策只补齐跨进程累计上限。

### D4：salvage 判据对齐 ADR-0017 D3

- stage1 / cross-validate 的 salvage 必须同时具备 `review_body`、`verdict`、`declaration` 三件；缺任一即拒绝恢复。
- `declaration` 接受三种等价形态：`parsed.declaration` 对象、`parsed.reviewer` 声明对象、或 `review_body` 首行 `Reviewer: model_agent … source=<declaration_source>`。
- stage2 仍只接受非空 `evidence` 对象。
- 被接受的 salvage 必须继续在「我的整体评价」机械披露恢复字段清单。

### D5：VerifyTree 剪枝基准锚定不可变 `base_oid`

- `loopx pr-review` packet 的 PR 顶层 `base_oid` 是唯一剪枝基准；`review_plan.target.base_ref`（可移动分支名）不得作为剪枝基准。
- 使用前以 `git cat-file -e <oid>^{commit}` 校验本地对象存在；缺失、非法或本地不存在时 **fail-closed 不剪枝**，仍可解析命中子树用于 Diff 导引。
- `verify-tree.resolveAffectedVerifyTree` 接受 `baseOid`：合法 40/64 位十六进制才启用，否则 base 置空并禁用剪枝。

### D6：收据来源入证据链与 scoped 优先

- `readReviewGateReceipt` 返回 `{ projected, source_file }`；来源文件写入 `validation_matrix` 每行的 `receipt_source` 证据字段。
- 采信层级：**显式 `--receipt-file` > 本地 scoped 收据 > 其它已登记 worktree 收据**。同一层级内签名冲突才 fail-closed；无关 worktree 的残缺收据不得毒化本地 scoped 收据。
- 显式 `--receipt-file` 必须位于仓库或 `git worktree list` 已登记路径内的 `.loopx/state/` 目录，越界或非 `.loopx/state/` 路径忽略并告警。
- 显式 `--receipt-file` 必须是**未被 Git 跟踪**的文件：以 `git ls-files --error-unmatch` 拒绝 index 中任何已跟踪文件，防止作者提交伪造收据 JSON 绕过门禁；被拒绝的伪造收据不得投影为 `PASSED`。
- 所有采信仍要求 `head` 与被审 `headRefOid` 完全一致（ADR-0031 不变）。

### D7：运行卫生

- `--receipt-file` 缺值或后接 flag 一律 fail-closed，与 `review.js` 契约一致。
- `owner.lock` 写入 `{pid, claim_id, host, started_at, head_oid}`（保留既有 `acquired_at`），使并发目录可审计。
- `claim_id` 为每次认领生成的唯一标识（结合 `pid` 与随机数）。陈旧锁经 `tmp + rename` 替换后必须**回读校验** `pid === process.pid && claim_id === 本次 claim_id`；不一致说明双进程同时替换了陈旧锁，输者立即退回 `allocateIsolatedStateDir`，不得共享同一目录覆写 attempt 输出（TOCTOU 防护）。
- `REVIEW_STATE_STALE_MS` 与基于 mtime 的陈旧回收仍为 ADR-0017 D4 的后续项，本 ADR 不改变普通运行的清理所有权。

### D8：测试文件反向映射 owner 子树

- 声明的 `unit_tests` 反向映射到 owner 子树；修改任一声明测试文件即把 owner 子树标记为 `changed`，并写入 `changed_test_files` 与 `affected_unit_tests`。
- `tests/**` 仍归属 `tests` 子树；反向映射是叠加而非替代，因此测试弱化类改动同时拥有 owner 维度的审查面。

### D9：`review.profile` 默认档位的透明披露

- `loopx-workflow.config.json` 设置 `stage1_reasoning_effort=medium`、`stage2_reasoning_effort=low`；CLI `--reasoning-effort` > `REVIEW_REASONING_EFFORT` > 仓库 profile > runtime 默认。
- 该配置使本仓此后所有 `loopx-flow review` 在未显式覆盖时使用 medium/low，不是「旧调用路径行为不变」。PR 正文必须如实披露这一默认行为变化；非法档位值忽略并告警，不阻断审查。
- **取舍依据**：Stage 1 承担对抗性缺陷发现，`medium` 在单次 600s 预算与审查深度之间取平衡；Stage 2 只做轻量结构化字段抽取，`low` 足够。
- **安全兜底**：Stage 2 输出不构成裁决，必须通过主机 `buildEvidenceGraph` 的形状校验与原生 `loopx pr-review --check-result` 的 fail-closed 硬门禁（`ok === true` 才允许发布）。因此低档位不会放行残缺或伪造证据，也不会降低四门禁、`check-result` 或 Gate2 的强度。

### D10：主机剪枝的结构化字段形状安全

- 主机确定性剪枝禁止把同一段自由文本塞进结构化/枚举/数组字段，例如 `scope_coverage.decision`、`cases[]`、`compatibility_assessment.decision`、`architecture_assessment.mechanisms`。
- 若维度契约（含其子契约）支持 `not_applicable` 枚举，则只填合法的 `decision`/`verdict: 'not_applicable'` + `reason` + `pruned: true` + `tree_sha`，并按子契约必填字段补全标量；子契约没有 `not_applicable` 快捷路径、或必填字段含复杂嵌套数组时，输出 `{ status: 'unverified', pruned: true, tree_sha, reason }`（宁缺毋假），不伪造合法形状。
- 顶层契约未声明 `not_applicable` 枚举时，整行不得宣称 `not_applicable`，同样 fail-closed 为 `unverified`。

## 否决

- **否决只修 P1-1 的单点白名单**：不把 supertree 纳入 `changedDims` 仍会在 `lib/workflows`-only 变更时漏掉 `core-lib` 维度。
- **否决用模型行是否存在作为唯一剪枝条件**：模型给出字段不全的实质裁决时仍会被覆盖，必须显式检查原始 verdict/status。
- **否决把跨进程重试预算继续留给调用方自觉**：3×N 放大不可审计，且与 ADR-0017 D2 冲突。
- **否决 salvage 继续接受 `findings` 替代 `declaration`**：与 ADR-0017 D3 的三件齐全判据不一致，无法按验收项核对。
- **否决以 `base_ref`/`origin/main` 作为剪枝基准**：分支可移动，tree_sha 证明无法锚定到被审 PR 的不可变祖先。
- **否决在全局收据池上做签名一致性判断**：任一无关 worktree 的残缺收据都会让有效 scoped 收据不可用。

## 修订

- **PRD**：`REQ-REVIEW-2` 的增补项 7（Review Runtime V2 与 VerifyTree L2 剪枝不变量）与增补项 8（收据真实性与 `review.profile` 档位治理）按本 ADR 落地；不新增编号。
- **设计**：更新 §8.2.2（跨进程预算、salvage 与 `owner.lock` claim_id 改为已实现语义），新增 §8.2.3「Review Runtime V2 与 VerifyTree L2」；两节均标注 ADR-0033 已由 Owner 于 2026-12-11 接受。
- **ADR-0017**：D2/D3 的语义由本 ADR 落地；D4 的陈旧判定仍为后续项，ADR-0017 状态暂保持 Proposed。
- **退役**：无。

## 不做什么

- 不改变五段式版式、`--check-result` 硬门禁与发布条件。
- 不实现 `REVIEW_STATE_STALE_MS` 的 mtime 回收与 `--clean-stale-state`。
- 不改变四门禁定义、`npm run verify` 或 Gate1/Gate2 授权边界。
- 不接管原生 review 队列与批量审查能力。
