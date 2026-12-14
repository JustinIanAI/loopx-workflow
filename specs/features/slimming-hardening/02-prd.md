# Lean PRD: slimming-hardening

本胶囊不另写产品 PRD。唯一正文是 [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)；本文件只声明覆盖范围。

## 覆盖的需求

| 需求 | 关系 | 覆盖切片 |
|---|---|---|
| `REQ-SLIMMING-1` | 新增；预算、棘轮、分阶段目标与 Slice 验收 | Wave 0 / Wave 1 / Wave 2 / Wave 3 / 中期 Gate |
| `REQ-ADR-LIFECYCLE-1` | 新增；`Absorbed`、archive、Active ≤12、检查器升级 | Wave 0 |
| `REQ-SHORTCUT-1` | 新增；`// shortcut:` 格式与 L0 阻断 | Wave 0 |
| `REQ-EVIDENCE-FRESH-1` | 修订；`prove:freshness` 只保留 `--verify-live` | Wave 2 |
| `REQ-ISSUE-PIPELINE-1` | 修订；`fast-fix-push.sh` 退役并由受控命令替代 | Wave 1 |
| `REQ-REVIEW-5` | 修订；`--async` 轨退役目标与零退化要求 | Wave 3-C3 |

## 决策来源

- [ADR-0035](../../../docs/adr/0035-slimming-guardrails-and-retirement.md)（Proposed）：护栏、ADR 生命周期、三条退役边界、Never Cut 与硬目标。
- [ADR-0030](../../../docs/adr/0030-feature-object-model-and-multi-pr-delivery.md)（Accepted）：单 Feature 多 PR 与 Spec Anchor/Slice 边界。

## 不覆盖

- 不新增外部产品功能。
- 不改变 Gate1/Gate2 授权主体、签名方式与 Receipt 语义。
- 不在本 Spec Anchor 阶段实现任何代码，也不移动 ADR 文件。
