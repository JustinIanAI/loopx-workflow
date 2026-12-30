# Feature Capsule: review-prefilter-tool-layer

> **特性描述**：Wave 3（Goal 5 · 方案 B）—— 在 `loopx-workflow` 内以零外部依赖、纯 JSON 契约的独立工具层 `lib/prefilter/` 落地 Layer 1 审查预筛能力（`<=80KB` 分片、超限有序续片与 `oversized_unit` fail-closed、JS/TS 1-hop 扩圈、`reuse-candidates.md` 查重、Precision-over-Recall 三级分级），并永久保留外部扩展 `loopx-ext-review-prefilter` 的 A1 优先覆写权。

- **Feature Name**: `review-prefilter-tool-layer`
- **Branch**: `feature/review-prefilter-tool-layer`
- **LoopX Goal**: `review-prefilter-tool-layer-goal`
- **Phase**: Phase 0–5 — Spec Anchor + Implementation（Gate1 待授权人签批）
- **Current Status**: APPROVED (Stage 5 TDD Ready)
- **Contract Status**: FROZEN & APPROVED
- **基线提交**: `origin/main` @ `7b21086`（Goal 1–4 均已合入并归档）
- **关联 ADR（修订既有 Active ADR，严守 Active ≤ 12）**:
  - [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Wave 3 · Goal 5 方案 B Proposed Amendment）
  - 参考基线：[ADR-0008](../../../docs/adr/0008-application-orchestration-layer.md)、[ADR-0026](../../../docs/adr/0026-review-governance.md)、[ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)
- **产品需求**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)（`REQ-REVIEW-9`，联动 `REQ-REVIEW-7`、`REQ-SLIMMING-1`）
- **详细设计**: [docs/design/loopx-workflow-design.md](../../../docs/design/loopx-workflow-design.md) §8.8

## 过程文档索引

1. [01-decisions.md](01-decisions.md) — 阶段 1：架构决策备忘录（方案 B 取舍与未来无痛拆仓边界）
2. [02-prd.md](02-prd.md) — 阶段 2：精益 PRD 与承重假设证伪矩阵
3. [03-stories.md](03-stories.md) — 阶段 3：Story 拆解（`Story-S1`）
4. [04-contract.md](04-contract.md) — 阶段 4：TypeScript 契约、AC 矩阵、写范围、五维验证计划与任务图
5. [05-evidence.md](05-evidence.md) — 阶段 5/6：本地门禁、反例实测与棘轮账本证据
