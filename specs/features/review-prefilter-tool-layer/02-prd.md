# Lean PRD: review-prefilter-tool-layer

- **LoopX Goal**: `review-prefilter-tool-layer-goal`
- **产品需求锚点**: `REQ-REVIEW-9`（新增）、`REQ-REVIEW-7`、`REQ-SLIMMING-1`
- **关联 ADR**: [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Goal 5 方案 B Amendment）

## 1. 背景与目标

`loopx-workflow` 主仓的 Goal 1–4 已全部交付并合入 `main`，但当外部扩展 `loopx-ext-review-prefilter` 未安装/未绑定时，`review --prepare` 仅停留在 `degraded_unbound`，大 PR 仍缺少确定性 `<=80KB` 分片、超限有序续片、1-hop 依赖扩圈与 `reuse-candidates.md` 复用查重。本特性按方案 B 以零外部依赖、纯 JSON 边界内聚落地 Layer 1 工具层 `lib/prefilter/`，兼顾低维护成本与未来拆仓灵活性。

## 2. 承重假设证伪矩阵

| 假设 | 证伪测试（反例） | 预期结果 |
|---|---|---|
| 100KB 不可拆单字面量不会静默截断 | 传入单个 100KB hunk 且 `maxShardBytes = 81920` | 默认产出 2 个严格 `<=80KB` 的有序续片且 `reassembleContinuationShards` 无损还原；`allowContinuation: false` 时 fail-closed 返回 `oversized_unit` |
| 1-hop 扩圈遇到语法损坏文件不会崩溃或丢文件 | 传入含损坏语法的 JS 文件 | 保守回退不抛异常，变更文件完整保留 |
| 复用候选能发现仓内既有同名工具函数 | diff 新增与既有 `lib/` 同名的函数 | `reuse-candidates.md` 准确列出候选文件与符号 |
| 已绑定外部扩展的优先权与黄金契约不受破坏 | 分别测试已绑定外部扩展（正常/失败）与未绑定场景 | 已绑定时外部扩展优先且故障仍 `BLOCK`；未绑定时走本地 `lib/prefilter/` 且 `review-sync-contract-golden.test.js` 全绿 |
