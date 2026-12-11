# Feature Contract & Tasks: review-runtime-v2-verifytree-l2

- **Contract-Status**: DRAFT（待 Gate1 冻结）
- **Feature Branch**: `feat/kr4-batch1-review-v2-verifytree-l2`
- **LoopX Goal**: `review-runtime-v2-verifytree-l2-goal`
- **引用**: `REQ-REVIEW-2` 增补项 7 / 8，[ADR-0033](../../../docs/adr/0033-review-runtime-v2-and-verifytree-l2.md)（Accepted）、ADR-0017、ADR-0031、ADR-0027
- **依赖顺序**: `Story-1` → `Story-2` → `Story-3` → `Story-4` → `Story-5` → `Story-6` → `Story-7` → `Story-8` → `Story-9`

### Allowed Write Scope

- `specs/features/review-runtime-v2-verifytree-l2/**`
- `docs/adr/0033-review-runtime-v2-and-verifytree-l2.md`
- `docs/adr/README.md`
- `docs/design/loopx-workflow-design.md`
- `specs/archive/verification-harness/proofs/**`

> 本切片是治理补记：零 `lib/**`、零 `tests/**` 源码改动。运行时能力已由 PR #193 交付，本契约只补胶囊与 ADR 状态，不虚构未交付能力。

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
// 阶段状态（lib/workflows/authentic-review.js）
export interface ReviewStageStateV1 {
  schema_version: 'loopx_flow_review_stage_state_v1';
  pr: number;
  stage: 'stage1' | 'stage2' | 'cross-validate';
  head_oid: string;
  prompt_sha256: string;
  agent_bin: string;
  selection_hash: string;
  attempts_total: number;      // 跨进程累计
  elapsed_total_ms: number;    // 跨进程累计
  status: string;
  declaration?: unknown;
}

// owner.lock 身份（ADR-0033 D7）
export interface OwnerLockV1 {
  schema_version: 'loopx_flow_review_owner_lock_v1';
  pid: number;
  claim_id: string;
  host: string;
  started_at: string;
  acquired_at: string;
  head_oid: string | null;
}

// VerifyTree L2（lib/workflows/verify-tree.js#resolveAffectedVerifyTree 实际返回形状）
export interface VerifySubtree {
  id: string;
  prefix: string;
  files: string[];
  changed: boolean;              // 有文件命中或测试反向映射命中
  tree_changed: boolean;         // base tree_sha !== head tree_sha（含 supertree）
  unchanged: boolean;            // !changed && tree_changed === false && 树证明完整
  changed_files: string[];
  changed_test_files: string[];
  base_tree_sha: string | null;
  head_tree_sha: string | null;
  unit_tests: string[];
  proof_leaves: string[];
  evidence_dimensions: string[];
}

export interface AffectedVerifyTree {
  base_ref: string;                        // 合法 base_oid 时为该 oid，否则为空（fail-closed 不剪枝）
  base_oid: string | null;
  head_ref: string;
  changed_files: string[];
  subtrees: VerifySubtree[];
  affected_unit_tests: string[];
  affected_proof_leaves: string[];
  affected_evidence_dimensions: string[];  // 含所有 tree_sha 变化子树（supertree 并入）
  not_applicable: Array<{
    evidence_id: string;
    status: 'not_applicable';
    reason: 'unchanged_subtree';
    tree_sha: string;
    subtree_id: string;
    subtree_prefix: string;
  }>;
  missing_tree_proof: string[];            // 只记录取不到 tree sha 的子树
}

// 收据投影（lib/workflows/evidence-builder.js）
export interface ReviewGateReceiptProjection {
  projected: unknown;
  source_file: string;             // 写入 validation_matrix[].receipt_source
}

/**
 * 不变量：
 * Inv-1: 阶段状态身份组任一变化即作废旧状态。
 * Inv-2: 单 head 总尝试/总时间跨进程累计，触顶 fail-closed 且事件可审计。
 * Inv-3: salvage 必须 review_body + verdict + declaration 三件齐全。
 * Inv-4: owner.lock 原子认领；陈旧回收后回读 pid + claim_id，不一致即退回独立目录。
 * Inv-5: 六项跨切面维度永久禁剪；仅所有声明子树 unchanged 才可剪枝。
 * Inv-6: changedDims 并入所有 tree_sha 变化子树（含 supertree）。
 * Inv-7: 剪枝只以 packet 顶层 base_oid 为基准；不合法即不剪枝。
 * Inv-8: host prune 不得覆盖模型任何实质非 N/A 裁决；结构化字段不得填自由文本。
 * Inv-9: 显式 --receipt-file 仅限 .loopx/state/ 内非 Git 跟踪文件。
 * Inv-10: review.profile 优先级 CLI > REVIEW_REASONING_EFFORT > repo profile > runtime 默认。
 */
```

## 2. AC 矩阵（Story → AC → 证据）

| Story | AC | 证据（已交付实现/测试） |
|---|---|---|
| Story-1 | AC1 `REVIEW_MAX_TOTAL_ATTEMPTS` 默认 3、域 1..6，非法加载期 fail-closed | `lib/workflows/authentic-review.js` 常量解析；`tests/unit/review-retry-budget.test.js` |
| Story-1 | AC2 `REVIEW_MAX_TOTAL_MS` 默认推导并受硬上限约束 | 同上；`tests/unit/review-retry-budget.test.js` |
| Story-1 | AC3 触顶写 `total_attempts_exhausted` / `total_time_exhausted` | `lib/workflows/authentic-review.js` pipeline.log 事件；`tests/unit/review-retry-budget.test.js` |
| Story-2 | AC1 缺任一可核验件即拒绝恢复 | `tests/unit/review-salvage-disclosure.test.js` |
| Story-2 | AC2 `declaration` 接受对象或 `Reviewer:` 首行三形态 | 同上 |
| Story-2 | AC3 接受后在「我的整体评价」披露恢复字段 | 同上 |
| Story-3 | AC1 锁含 `pid/claim_id/host/started_at/head_oid` | `lib/workflows/authentic-review.js#claimOwnerLock`；`tests/unit/review-pipeline-stage-state.test.js` |
| Story-3 | AC2 陈旧回收回读 `pid + claim_id`，不一致退回独立目录 | 同上（并发交错单胜者用例） |
| Story-3 | AC3 活进程/宽限期空锁返回 `live_owner` | 同上（空锁宽限、回收互斥用例） |
| Story-4 | AC1 六项永久禁剪集合 | `lib/workflows/verify-tree.js` / `evidence-builder.js`；`tests/unit/verify-tree-l2.test.js` |
| Story-4 | AC2 所有声明子树 `unchanged` 才剪枝 | 同上 |
| Story-4 | AC3 supertree 变化并入 `changedDims` | 同上（`lib/workflows`-only 用例） |
| Story-5 | AC1 实质非 N/A 裁决保持 `unverified` | `tests/unit/verify-tree-l2.test.js`（host prune 不覆盖用例） |
| Story-5 | AC2 结构化/枚举/数组字段不得填自由文本 | 同上（`scope_coverage` 等结构化维度用例） |
| Story-5 | AC3 无 `not_applicable` 快捷路径输出 `unverified + pruned + tree_sha + reason` | 同上（`typed_state_rule` 探针） |
| Story-6 | AC1 仅合法 40/64 位十六进制且本地存在的 commit 启用剪枝 | `lib/workflows/verify-tree.js#resolveAffectedVerifyTree`；`tests/unit/verify-tree-l2.test.js` |
| Story-6 | AC2 缺失/非法/本地不存在即 fail-closed 不剪枝 | 同上 |
| Story-6 | AC3 不使用可移动分支名 `main` | 同上（`base_oid` 锚定用例） |
| Story-7 | AC1 返回 `{projected, source_file}` 并写 `receipt_source` | `lib/workflows/evidence-builder.js`；`tests/unit/authentic-review-pipeline.test.js` |
| Story-7 | AC2 显式收据仅限 `.loopx/state/` 且非 Git 跟踪 | 同上（Git 跟踪伪造收据被拒绝用例） |
| Story-7 | AC3 采信层级显式 > 本地 scoped > 其它 worktree | 同上（真实临时 git worktree 用例） |
| Story-8 | AC1 测试反向映射 owner 子树并写 `affected_unit_tests` | `lib/workflows/verify-tree.js#buildUnitTestOwnerMap`；`tests/unit/verify-tree-l2.test.js` |
| Story-8 | AC2 生成物移入 `pr.generated.diff`，主 diff 保留 stat | `lib/workflows/verify-tree.js#partitionDiff`；`tests/unit/verify-tree-l2.test.js` |
| Story-8 | AC3 `diff-index.md` 分组并给出定向验证命令 | `lib/workflows/verify-tree.js#renderDiffIndex`；同上 |
| Story-9 | AC1 仓库配置 `stage1=medium`、`stage2=low` | `loopx-workflow.config.json` |
| Story-9 | AC2 优先级 CLI > env > repo profile > runtime 默认 | `lib/workflows/authentic-review.js` profile 解析；`tests/unit/authentic-review-pipeline.test.js` |
| Story-9 | AC3 非法档位忽略并告警；Stage 2 仍过形状校验与 `--check-result` | 同上 |

## 3. Verification Plan

| 维度 | 方法 | 通过条件 |
|---|---|---|
| 类型 | `npm run typecheck` | exit 0 |
| 风格/架构 | `npm run lint`（含 arch-guard） | exit 0 |
| 构建 | `npm run build` | exit 0 |
| 行为 | `npm run test` | exit 0，0 fail |
| 证据新鲜度 | `npm run prove:freshness` | `[FRESH]` |
| 治理状态 | `git diff` / 文档检查 | ADR-0033 为 `Accepted`；设计与 README 口径一致 |
| PR 门禁 | `gh pr checks 193` | 4/4 PASS |
| 收据/模板 | `loopx-flow check` / `review --summary --ledger` / `approve contract --prepare` / `release-approve --prepare` | 均 exit 0；模板含真实 `contract_sha` 与 `adr-accepted` 行 |

## 4. 任务清单

- [x] t1: 补建 `01-decisions.md`（实现取舍与不做项）。
- [x] t2: 补建 `02-prd.md`（切片范围、验收准则、承重假设）。
- [x] t3: 补建 `03-stories.md`（Story-1..Story-9 与 AC）。
- [x] t4: 补建本 `04-contract.md`（接口、AC 矩阵、Verification Plan、依赖顺序）。
- [x] t5: ADR-0033 `Proposed` → `Accepted`，同步 `docs/adr/README.md`。
- [x] t6: 同步 `docs/design/loopx-workflow-design.md` §8.2.2 / §8.2.3 的接受口径。
- [x] t7: 四门禁 + Proof 刷新（独立 commit）+ `prove:freshness`。
- [x] t8: PR 正文补 `loopx-impact` 标记与事实更正；推送并等待 CI 4/4。
- [x] t9: 在最终 HEAD 上生成同 HEAD 收据、review-summary 账本评论与 Gate1/Gate2 模板。

## 5. 边界与回滚

- 本切片不修改任何运行时源码；若文档口径有误，回滚仅需还原本目录与 ADR/设计文档。
- Gate1/Gate2 评论与 PR 合并由授权人执行；工程 worker 只准备模板，不自行发布或合并。
