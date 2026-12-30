# Architecture Decisions: review-prefilter-tool-layer

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-30 07:45:26)
- **Associated ADR**: [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Wave 3 · Goal 5 方案 B Proposed Amendment；严守 Active ADR `≤12`）

## D1 — 方案 B：零依赖内聚工具层 `lib/prefilter/` + 纯 JSON 契约

- **决定**：在尚无独立对外开源运营计划前，不额外维护第二个 GitHub 仓库，将 Layer 1 确定性审查预筛实现为 `lib/prefilter/`（零外部 npm 依赖、纯 JSON 入参/出参、不依赖 `lib/workflows/`），保持未来一键拆分为外部 `loopx extension` 仓的干净边界。

## D2 — 有序续片协议与 `oversized_unit` Fail-Closed（闭合 Q05）

- **决定**：`lib/prefilter/sharder.js` 默认按 `<=80KB` 切分；面对单个不可拆超限单元（如 100KB 字面量），默认切分为每片严格 `<=80KB` 的有序续片（含 `unit_id`、`part_index`、`part_total`、`byte_range`、`sha256`）并可无损重组；策略禁止续片时显式 fail-closed 返回 `oversized_unit`，严禁静默截断或跳过。

## D3 — A1 外部扩展永久优先

- **决定**：`lib/review/host-delegation.js` 仍优先执行 `invokePrefilterExtension`：已绑定外部扩展 `loopx-ext-review-prefilter` 时由外部扩展接管（故障仍 fail-closed `BLOCK`）；仅当外部扩展未绑定（`degraded_unbound`）时自动启用本地 `lib/prefilter/` 工具层，且不修改 `written.files` 黄金契约键。
