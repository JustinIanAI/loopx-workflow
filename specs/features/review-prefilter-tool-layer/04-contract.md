# Feature Contract & Tasks: review-prefilter-tool-layer

- **Contract-Status**: DRAFT (Pending Gate1)
- **Feature Branch**: `feature/review-prefilter-tool-layer`
- **LoopX Goal**: `review-prefilter-tool-layer-goal`
- **Spec Anchors**: `REQ-REVIEW-9`, `REQ-REVIEW-7`, `REQ-SLIMMING-1`, `ADR-0034`, `ADR-0008`, `ADR-0026`, `ADR-0035`

## 1. 契约冻结 (TypeScript Interfaces & Invariants)

```typescript
export type PrefilterSeverity = 'high' | 'medium' | 'low';

export interface ContinuationShard {
  shard_id: string;
  kind: 'continuation';
  unit_id: string;
  file: string;
  part_index: number;
  part_total: number;
  byte_range: [number, number];
  bytes: number;
  sha256: string;
  content: string;
}

export interface LocalPrefilterResult {
  schema_version: 'loopx_review_prefilter_v1';
  mode: 'local_tool_layer';
  read_only: true;
  ok: boolean;
  status: 'ok' | 'oversized_unit' | 'error';
  error?: string;
  shards: Array<Record<string, any>>;
  continuation_units: string[];
  one_hop_neighbors: string[];
  reuse_candidates: Array<{ symbol: string, added_in: string, existing_files: string[] }>;
  reuse_candidates_md: string;
  signals: Array<{ severity: PrefilterSeverity, rule_id: string, file: string, summary: string }>;
  elapsed_ms: number;
}
```

### 核心不变量（Fail-Closed Invariants）

1. **零外部依赖与纯 JSON 边界**：`lib/prefilter/**` 仅使用 Node 内置模块，严禁依赖 `lib/workflows/**` 或写入被审仓库代码树（只读）。
2. **绝不静默截断**：超过 `maxShardBytes`（默认 80KB）的不可拆单元要么产出每片严格 `<=maxShardBytes` 且可无损重组的有序续片，要么在 `allowContinuation === false` 时显式 fail-closed 返回 `oversized_unit`。
3. **A1 外部扩展优先权不变**：`loopx-ext-review-prefilter` 已绑定时永远优先走外部扩展且故障 fail-closed `BLOCK`；未绑定时才回落本地 `lib/prefilter/`。
4. **黄金契约零破坏**：`prepareReview` 仅在顶层返回 `local_prefilter`，不改变 `written.files` 既有键集合。

## 2. AC 矩阵

| AC | Story | 可核验断言（Observable Oracle） |
|---|---|---|
| `AC-S1-1` | `Story-S1` | `shardDiff` 将普通 diff 切分为 `<=80KB` 分片；对 100KB 不可拆单字面量默认产出每片严格 `<=80KB` 的有序续片（`unit_id/part_index/part_total/byte_range/sha256`）且 `reassembleContinuationShards` 无损还原；`allowContinuation: false` 时 fail-closed 返回 `oversized_unit`。 |
| `AC-S1-2` | `Story-S1` | `expandOneHopDependencies` 零依赖解析 JS/TS 静态相对导入与反向调用方，异常时保守回退；`buildReuseCandidates` 检出仓内同名既有实现并生成 `reuse-candidates.md`；`classifyPrefilterSignals` 输出 Precision-over-Recall 三级分级（`high / medium / low`）。 |
| `AC-S1-3` | `Story-S1` | `prepareReview` 在外部扩展已绑定时保持外部扩展优先与故障 `BLOCK`；在外部扩展未绑定（`degraded_unbound`）时自动运行 `runLocalPrefilter`，顶层暴露 `local_prefilter` 且 `review-sync-contract-golden.test.js` 全绿。 |
| `AC-S1-4` | `Story-S1` | `VerifyTree` 注册 `review-prefilter-tool-layer` 节点（34 节点），`slimming-baseline.json` 精确零余量登记，`typecheck`、`lint`、`build`、专项测试与远端 CI 4/4 全绿。 |

## 3. Scope

- **In scope**：`lib/prefilter/sharder.js`、`lib/prefilter/context-expander.js`、`lib/prefilter/index.js`、`lib/review/host-delegation.js`、`lib/domain/verify-tree.js`、`slimming-baseline.json`、`tests/unit/goal5-review-prefilter.test.js`、`specs/features/review-prefilter-tool-layer/**`、`docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`
- **Out of scope**：引入第三方 npm AST 依赖（Tree-sitter 等）、修改上游 `loopx` 源码、破坏外部扩展 A1 优先权。
- **Allowed Write Scope**: `lib/prefilter/**`, `lib/review/host-delegation.js`, `lib/domain/verify-tree.js`, `slimming-baseline.json`, `tests/unit/goal5-review-prefilter.test.js`, `specs/features/review-prefilter-tool-layer/**`, `docs/adr/0034-acceptable-tree-and-thin-review-adapter.md`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`

## 4. 五维 Verification Plan

- **Surface**：`prepareReview` 顶层暴露 `local_prefilter` 且保持 `written.files` 黄金契约；`VerifyTree` 34 节点协议完整。
- **Run**：`npm run typecheck`、`npm run lint`、`npm run build`、`tests/unit/goal5-review-prefilter.test.js`、`tests/unit/review-sync-contract-golden.test.js`、`tests/unit/review-s4-q01-q10-counterexamples.test.js` 与远端 CI 4/4。
- **Drive**：在隔离临时仓库中实跑 100KB 不可拆字面量续片与无损重组、`oversized_unit` 阻断、1-hop 依赖扩圈与 `reuse-candidates.md` 生成。
- **Observe**：`05-evidence.md` 记录实测门禁与 L2 Review 结论。
- **Isolate**：全量测试在临时目录运行，零污染主工作树。

## 5. 依赖顺序 (Dependency Order)

`Phase 0` → `Story-S1`

## 6. 任务清单 (Tasks)

- [x] 【✓】t1: Phase 0 规格胶囊（`00–05`）+ `ADR-0034` Goal 5 方案 B 修订 + PRD `REQ-REVIEW-9` + Design §8.8
- [x] 【✓】t2: 实现 `lib/prefilter/{sharder,context-expander,index}.js` 与 `host-delegation.js` / `verify-tree.js` 接线
- [x] 【✓】t3: 专项测试、黄金契约与四门禁校验、PR 创建、CI 4/4 与本会话 L2 Review
