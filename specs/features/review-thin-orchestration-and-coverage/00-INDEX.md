# Feature Capsule: review-thin-orchestration-and-coverage

> **特性描述**：Wave 2 · Track B（Goal 2）—— 审查薄编排三切口、可信本地 Diff、`U − V` 语义覆盖集追踪、100% 复用 `loopx-core` 五段式模板与 Q01–Q10 反例回放验收。

- **Feature Name**: `review-thin-orchestration-and-coverage`
- **Branch**: `feature/review-thin-orchestration-and-coverage`
- **LoopX Goal**: `review-thin-orchestration-and-coverage-goal`
- **Phase**: Phase 0 — Spec Anchor / Contract Capsule（仅规格、ADR 修订与契约文档；不修改生产代码、测试或 `slimming-baseline.json`）
- **Current Status**: `IN_PROGRESS (Stage 1~4 Spec Anchor Ready for Gate1)`
- **Contract Status**: `DRAFT (Pending Approval)`
- **基线提交**: `main` @ `6c48354`（Goal 1 `S4` PR `#260` 已合入，满足 Goal 2 启动前置条件）
- **关联 ADR（修订既有 Active ADR，严守 Active ≤ 12）**:
  - [ADR-0026](../../../docs/adr/0026-review-governance.md)（r4 Proposed Amendment：`U − V` 语义覆盖集、`REQUEST_CHANGES` 早退保真、清理 `body-format.js` 正则硬插）
  - [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Wave 2 Proposed Amendment：三处薄切口、墙钟打点、请求去重、可信本地 Diff、base-trusted `.loopx/pr-review-profile.json`）
  - 参考基线：[ADR-0013](../../../docs/adr/0013-align-review-architecture-with-loopx-philosophy.md)、[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)、[ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md) 与 Proposed `ADR 0038`
- **产品需求**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)（新增 Proposed `REQ-REVIEW-7`，联动 `REQ-REVIEW-1`、`REQ-REVIEW-3`、`REQ-REVIEW-6`、`REQ-DOCS-DELIVERY-1`）
- **详细设计**: [docs/design/loopx-workflow-design.md](../../../docs/design/loopx-workflow-design.md) §8.5（Goal 2 目标设计，尚未实现）
- **路线图来源**: [docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md](../../../docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md)

## 过程文档索引

1. [01-decisions.md](01-decisions.md) — 阶段 1：架构决策备忘录（D1–D5 实现取舍与显式否决边界 R1–R4）
2. [02-prd.md](02-prd.md) — 阶段 2：精益 PRD、现状代码查证与承重假设证伪矩阵
3. [03-stories.md](03-stories.md) — 阶段 3：4 切片 Story 拆解（`Story-S1` ～ `Story-S4`）
4. [04-contract.md](04-contract.md) — 阶段 4：TypeScript 契约、AC 矩阵、写范围（与 Goal 3 零冲突正交）、五维验证计划与任务图
5. [05-evidence.md](05-evidence.md) — 阶段 5/6：Phase 0 查证证据、本地门禁实测与 Gate1 `--prepare` 锚点

## 多 PR 切片编排总览（共享单一 Goal：`review-thin-orchestration-and-coverage-goal`）

| 切片 | 分支约定 | 核心交付 | 依赖 |
|---|---|---|---|
| **Phase 0（本 PR）** | `feature/review-thin-orchestration-and-coverage` | Spec 胶囊 `00–05` + `ADR-0026`/`ADR-0034` 修订 + PRD/Design 更新 + Gate1 冻结 | Goal 1 `S4`（`6c48354`）已合入 |
| **S1** | `feature/review-thin-orchestration-and-coverage/S1` | 分阶段墙钟打点（`timings.json`）+ 请求快照去重 & 可信本地 `git diff` + base-trusted `.loopx/pr-review-profile.json`（含 `.gitignore` 白名单） | Phase 0 Gate1 冻结 |
| **S2** | `feature/review-thin-orchestration-and-coverage/S2` | `U − V` 语义覆盖集追踪（静态不抵扣 `V`、`approval_gap > 0` 禁 `APPROVE`）+ `REQUEST_CHANGES` 早退保真 + 清理 `body-format.js` 正则硬插 100% 复用原生五段式与 trailing HTML markers | `S1` |
| **S3** | `feature/review-thin-orchestration-and-coverage/S3` | `review --prepare` 确定性 fast-fail + `static-pass-summary.md` + 透传 `--risk-lane`/`--reviewer-model-family`/`suggested_reasoning_effort` + A1 调用外部扩展 `loopx-ext-review-prefilter` + `--submit` 锚点漂移预检（`anchor_gone`） | `S2` |
| **S4** | `feature/review-thin-orchestration-and-coverage/S4` | Q01–Q10 自动化反例与真实 PR 配对回放验收 + `loopx-flow close review-thin-orchestration-and-coverage` 终验 | `S3` |
