# Stories: review-prefilter-tool-layer

- **Feature**: `review-prefilter-tool-layer`
- **LoopX Goal**: `review-prefilter-tool-layer-goal`
- **Requirements**: `REQ-REVIEW-9`, `REQ-REVIEW-7`, `REQ-SLIMMING-1`

## Story-S1: 零依赖 Layer 1 审查预筛工具层（`lib/prefilter/`）与 A1 降级接入

- **目标**：实现 `lib/prefilter/{sharder,context-expander,index}.js`（`<=80KB` 分片、有序续片与 `oversized_unit` fail-closed、JS/TS 1-hop 扩圈、`reuse-candidates.md`、Precision-over-Recall 三级分级），在外部扩展未绑定时接入 `prepareReview` 并保持 A1 外部扩展优先权与黄金契约零破坏。
- **关联 AC**：`AC-S1-1`, `AC-S1-2`, `AC-S1-3`, `AC-S1-4`
- **核心改动**：`lib/prefilter/sharder.js`、`lib/prefilter/context-expander.js`、`lib/prefilter/index.js`、`lib/review/host-delegation.js`、`lib/domain/verify-tree.js`、`tests/unit/goal5-review-prefilter.test.js`
