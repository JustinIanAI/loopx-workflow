# Feature Capsule: adversarial-review-and-l3-ablation

> **特性描述**：Wave 3（Goal 4）—— 沙箱 V2（`runDir/repo/` 精确 `headRefOid` 只读树 + `FETCH_HEAD` 硬校验）、独立只读 `adversary` 反例视角、第五段 `approval_blockers` 机械投影、宿主侧 `slow_lane` 并发 Map-Reduce 模板、L3 周期性 `/no-prose` 双盲消融定量清洗与 `run-ocr.sh` 对等退役门禁。

- **Feature Name**: `adversarial-review-and-l3-ablation`
- **Branch**: `feature/adversarial-review-and-l3-ablation`
- **LoopX Goal**: `adversarial-review-and-l3-ablation-goal`
- **Phase**: Phase 0–5 — Spec Anchor + S1–S2 Implementation（Gate1 待授权人签批）
- **Current Status**: APPROVED (Stage 5 TDD Ready)
- **Contract Status**: FROZEN & APPROVED
- **基线提交**: `origin/main` @ `79bf6f4`（Goal 1–3 已合入并归档）
- **关联 ADR（修订既有 Active ADR，严守 Active ≤ 12）**:
  - [ADR-0013](../../../docs/adr/0013-align-review-architecture-with-loopx-philosophy.md)（2026-12-30 Wave 3 · Goal 4 Proposed Amendment）
  - 参考基线：[ADR-0026](../../../docs/adr/0026-review-governance.md)、[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)、[ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)、[ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)
- **产品需求**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)（`REQ-REVIEW-8`，联动 `REQ-REVIEW-2`、`REQ-REVIEW-7`、`REQ-SLIMMING-1`）
- **详细设计**: [docs/design/loopx-workflow-design.md](../../../docs/design/loopx-workflow-design.md) §8.7
- **路线图来源**: [docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md](../../../docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md)

## 过程文档索引

1. [01-decisions.md](01-decisions.md) — 阶段 1：架构决策备忘录（D1–D5 实现取舍与显式否决边界）
2. [02-prd.md](02-prd.md) — 阶段 2：精益 PRD、现状查证与承重假设证伪矩阵
3. [03-stories.md](03-stories.md) — 阶段 3：2 切片 Story 拆解（`Story-S1` ～ `Story-S2`）
4. [04-contract.md](04-contract.md) — 阶段 4：TypeScript 契约、AC 矩阵、写范围、五维验证计划与任务图
5. [05-evidence.md](05-evidence.md) — 阶段 5/6：本地门禁、反例实测与棘轮账本证据

## 切片编排总览（共享单一 Goal：`adversarial-review-and-l3-ablation-goal`）

| 切片 | 核心交付 | 依赖 |
|---|---|---|
| **Phase 0** | Spec 胶囊 `00–05` + `ADR-0013` Goal 4 修订 + PRD `REQ-REVIEW-8` + Design §8.7 | `origin/main` @ `79bf6f4` |
| **S1** | 沙箱 V2（`runDir/repo/` 精确 `headRefOid` 只读树 + `FETCH_HEAD` 硬校验 + `meta/artifact-index.json`）+ 独立只读 `adversary` 反例视角 + 第五段 `approval_blockers` 机械投影 | Phase 0 |
| **S2** | 宿主侧 `slow_lane` 并发 Map-Reduce 模板 + L3 周期性 `/no-prose` 双盲消融定量清洗（`lib/eval/ablation-pruner.js`）+ `run-ocr.sh` 外部扩展对等退役门禁 | `S1` |
