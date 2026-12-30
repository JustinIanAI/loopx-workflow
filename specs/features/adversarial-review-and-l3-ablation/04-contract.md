# Feature Contract & Tasks: adversarial-review-and-l3-ablation

- **Contract-Status**: DRAFT (Pending Gate1)
- **Feature Branch**: `feature/adversarial-review-and-l3-ablation`
- **LoopX Goal**: `adversarial-review-and-l3-ablation-goal`
- **Spec Anchors**: `REQ-REVIEW-8`, `REQ-REVIEW-2`, `REQ-REVIEW-7`, `REQ-SLIMMING-1`, `ADR-0013`, `ADR-0026`, `ADR-0030`, `ADR-0034`, `ADR-0035`

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
export interface SandboxV2Result {
  ok: boolean;
  code?: 'SANDBOX_INVALID_HEAD_OID' | 'SANDBOX_FETCH_FAILED' | 'FETCH_HEAD_MISMATCH' | 'SANDBOX_WORKTREE_FAILED';
  error?: string;
  repoDir: string;
  headOid: string;
  fetched: boolean;
  readOnly: true;
  cleanup: () => void;
}

export interface AdversaryFinding {
  id: string;
  severity: 'P0' | 'P1' | 'P2';
  file: string;
  line: number | null;
  claim_attacked: string;
  counterexample_input: string;
  expected_vs_actual: string;
  evidence_ref: string;
}

export interface SlowLaneShard {
  shard_id: string;
  kind: 'diff_slice' | 'cross_slice' | 'adversary';
  files: string[];
  bytes: number;
}

export interface AblationPruningReport {
  schema_version: 'loopx_ablation_pruning_v0';
  baseline_condition: string;
  candidate_condition: string;
  reps: number;
  baseline_mean_score: number;
  candidate_mean_score: number;
  delta_score: number;
  byte_reduction_pct: number;
  regressions: number;
  verdict: 'prune_safe' | 'keep_required' | 'insufficient_evidence';
  reason: string;
}

export interface OcrRetirementGate {
  retire_ready: boolean;
  route: 'external_extension' | 'legacy_run_ocr_sh';
  reason: string;
}
```

### 核心不变量（Fail-Closed Invariants）

1. **精确 `headRefOid` 与 `FETCH_HEAD` 硬校验**：非法 40-hex SHA、fetch 失败或 `FETCH_HEAD !== headRefOid` 一律 fail-closed，绝不落盘错位代码树。
2. **独立只读 `adversary`**：`adversary` 恒为 `read_only: true`、`can_approve: false`，不得访问作者批准草稿或修改工作树。
3. **第五段机械投影零伪造**：`### 证据核验清单（LoopX 契约投影）` 100% 源自 `approval_blockers`，绝不手写虚构通过项。
4. **`slow_lane` 并发归约 Fail-Closed**：任一分片执行失败或归约后 `approval_gap > 0` 一律阻断，禁止静默丢弃分片结果。
5. **L3 消融保守裁剪**：仅当 `reps >= 2`、`regressions === 0` 且 `delta_score >= -1.0` 时才允许 `prune_safe`，否则一律保留。
6. **`run-ocr.sh` 对等前置**：外部扩展未绑定或未提供 `parity_verified: true` 与 `zero_regression: true` 回执时，`retire_ready` 恒为 `false`。

## 2. AC 矩阵

| AC | Story | 可核验断言（Observable Oracle） |
|---|---|---|
| `AC-S1-1` | `Story-S1` | `materializeHeadRepo` 本地命中零拉取物化 `runDir/repo/` 并精确匹配 `headRefOid`；`cleanup()` 无残留；非法 SHA 或 `FETCH_HEAD` 失配返回 fail-closed 错误码；`buildArtifactIndex` 生成合法 `meta/artifact-index.json`。 |
| `AC-S1-2` | `Story-S1` | `lib/review/adversary.js` 构建独立只读反例提示词（`read_only: true`、`can_approve: false`），校验并解析 `adversary_counterexamples_v0` 结构化反例并去重合并至 `findings[]`，非法负载 fail-closed 拒绝。 |
| `AC-S1-3` | `Story-S1` | `capVerdictInBody` 在 `approvalBlockers` 非空时机械投影 `### 证据核验清单（LoopX 契约投影）` 至 `## 我的整体评价` 之前，完整列出所有 blocker 明细且兼容既有 `authentic-review-evidence.test.js`。 |
| `AC-S2-1` | `Story-S2` | `planSlowLaneShards` 按 `<=80KB` 切分并附加 `cross_slice` 与 `adversary` 分片；`runSlowLaneMapReduce` 有界并发执行并确定性去重归约，单分片异常或 `approval_gap > 0` fail-closed 阻断；`prepareReview` 在 `slow_lane` 时产出 `slow-lane-plan.json`。 |
| `AC-S2-2` | `Story-S2` | `evaluateAblationReport` 对 `reps >= 2`、`regressions === 0`、`delta_score >= -1.0` 判 `prune_safe`，对样本不足/回归/掉分超限判 `insufficient_evidence` 或 `keep_required`，并接入 `scripts/agent-context-eval.mjs`。 |
| `AC-S2-3` | `Story-S2` | `evaluateOcrRetirementGate` 在外部扩展未绑定或未通过 `parity_verified` + `zero_regression` 时返回 `retire_ready: false`（`legacy_run_ocr_sh`），完全对等后返回 `retire_ready: true`（`external_extension`）；全量 `npm run verify` 与 `l0-ratchet` 全绿。 |

## 3. Scope

- **In scope**：`lib/review/sandbox-v2.js`、`lib/review/adversary.js`、`lib/review/slow-lane.js`、`lib/review/body-format.js`、`lib/review/host-delegation.js`、`lib/eval/ablation-pruner.js`、`scripts/agent-context-eval.mjs`、`lib/workflows/check.js`、`lib/domain/verify-tree.js`、`slimming-baseline.json`、`tests/unit/**`、`specs/features/adversarial-review-and-l3-ablation/**`、`docs/adr/0013-align-review-architecture-with-loopx-philosophy.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`
- **Out of scope**：外部扩展仓 `loopx-ext-review-prefilter` 本体实现（Goal 5）、在未对等前物理删除 `skills/open-code-review/tools/run-ocr.sh`、修改 LoopX 上游核心代码。
- **Allowed Write Scope**: `lib/review/sandbox-v2.js`, `lib/review/adversary.js`, `lib/review/slow-lane.js`, `lib/review/body-format.js`, `lib/review/host-delegation.js`, `lib/eval/ablation-pruner.js`, `scripts/agent-context-eval.mjs`, `lib/workflows/check.js`, `lib/domain/verify-tree.js`, `slimming-baseline.json`, `tests/unit/**`, `specs/features/adversarial-review-and-l3-ablation/**`, `docs/adr/0013-align-review-architecture-with-loopx-philosophy.md`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`

## 4. 五维 Verification Plan

- **Surface**：`./bin/loopx-flow doctor` 与 `scripts/agent-context-eval.mjs` 入口健康；VerifyTree 协议完整无交集。
- **Run**：`npm run verify`（`typecheck` + `lint` + `build` + `test:unit`）+ S1/S2 专项单测与故障注入反例。
- **Drive**：在隔离临时 Git 仓库真实执行 `materializeHeadRepo`（含本地命中、`git fetch` 远端命中、`FETCH_HEAD` 失配、`cleanup()` 无残留）、`runSlowLaneMapReduce` 并发与故障注入、`evaluateAblationReport` 及 `evaluateOcrRetirementGate`。
- **Observe**：`05-evidence.md` 记录真实命令输出、`l0-ratchet.js` 实测数据与 L2 Review 结果。
- **Isolate**：全部测试在临时目录运行，零污染真实工作树与 `~/.loopx/registry.global.json`。

## 5. 依赖顺序 (Dependency Order)

`Story-S1` → `Story-S2`

## 6. 任务清单 (Tasks)

- [x] 【✓】t1: Phase 0 规格胶囊（`00–05`）+ `ADR-0013` Goal 4 修订 + PRD `REQ-REVIEW-8` + Design §8.7
- [x] 【✓】t2: `Story-S1` 沙箱 V2（`lib/review/sandbox-v2.js`）+ 独立只读 `adversary`（`lib/review/adversary.js`）+ 第五段 `approval_blockers` 机械投影（`lib/review/body-format.js`）
- [x] 【✓】t3: `Story-S2` `slow_lane` 并发 Map-Reduce（`lib/review/slow-lane.js`）+ L3 双盲消融定量清洗（`lib/eval/ablation-pruner.js`）+ `run-ocr.sh` 对等退役门禁（`lib/workflows/check.js`）
- [x] 【✓】t4: 全量 `npm run verify`、`l0-ratchet`、PR 创建、本会话 L2 Review 与 Gate1/Gate2 准备
