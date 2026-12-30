# Feature Capsule: evidence-attestation-and-anti-entropy

> **特性描述**：Wave 2 · Track C（Goal 3）—— L2/L3 外部回执只读消费（四身份隔离、零侵入 `loopx-verify-trees`、脱敏场景导出与可选门禁）、`quality-ingest.js` 本地 `Oracle Kind` 防伪 + `ocr_block_severity` 配置化 + 真实机械反熵投影、以及 `VerifyTree` L0 孤儿/仅测试引用守卫与通用 Pack `/no-prose` L0 节点。

- **Feature Name**: `evidence-attestation-and-anti-entropy`
- **Branch**: `feature/evidence-attestation-and-anti-entropy`
- **LoopX Goal**: `evidence-attestation-and-anti-entropy-goal`
- **Phase**: Phase 0–5 — Spec Anchor + S1–S3 Implementation（Gate1 待授权人签批）
- **Current Status**: APPROVED (Stage 5 TDD Ready)
- **Contract Status**: FROZEN & APPROVED
- **基线提交**: `main` @ `6d51aee`（Goal 1 `S1`–`S6` 与 Goal 2 `S1`–`S4` 已合入）
- **关联 ADR（修订既有 Active ADR，严守 Active ≤ 12）**:
  - [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Wave 2 · Goal 3 Proposed Amendment）
  - 参考基线：[ADR-0008](../../../docs/adr/0008-application-orchestration-layer.md)、[ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)、[ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)
- **产品需求**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)（`REQ-EVIDENCE-2`，联动 `REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-SLIMMING-1`）
- **详细设计**: [docs/design/loopx-workflow-design.md](../../../docs/design/loopx-workflow-design.md) §8.6
- **路线图来源**: [docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md](../../../docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md)

## 过程文档索引

1. [01-decisions.md](01-decisions.md) — 阶段 1：架构决策备忘录（D1–D4 实现取舍与显式否决边界）
2. [02-prd.md](02-prd.md) — 阶段 2：精益 PRD、代码查证与承重假设证伪矩阵
3. [03-stories.md](03-stories.md) — 阶段 3：3 切片 Story 拆解（`Story-S1` ～ `Story-S3`）
4. [04-contract.md](04-contract.md) — 阶段 4：TypeScript 契约、AC 矩阵、正交写范围、五维验证计划与任务图
5. [05-evidence.md](05-evidence.md) — 阶段 5/6：本地门禁、反例实测与棘轮账本证据

## 多 PR 切片编排总览（共享单一 Goal：`evidence-attestation-and-anti-entropy-goal`）

| 切片 | 核心交付 | 依赖 |
|---|---|---|
| **Phase 0** | Spec 胶囊 `00–05` + `ADR-0034` Goal 3 修订 + PRD `REQ-EVIDENCE-2` + Design §8.6 | `main` @ `6d51aee` |
| **S1** | L2/L3 外部回执只读消费者（`held_out_verify_tree_attestation_v0` / `private_verify_tree_mount_v0`，四身份隔离，零侵入 `loopx-verify-trees`）+ `doctor`/`close`/`release-approve` 可选门禁 + 脱敏场景数据源导出 | Phase 0 |
| **S2** | `quality-ingest.js` 新增本地 `Oracle Kind`（`proven / tested / trusted / na` 防伪）+ `ocr_block_severity` 配置化（默认 `high+medium`）+ 移除硬编码反熵口号改为真实机检投影 | `S1` |
| **S3** | `VerifyTree` L0 孤儿模块 / 仅测试引用守卫 + 通用 Pack `/no-prose` L0 节点（抽象 `agent-context-audit`，报错必含替代写法） | `S2` |
