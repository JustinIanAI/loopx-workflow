# Architecture Decisions: evidence-attestation-and-anti-entropy

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-30 03:07:10)
- **Associated ADR**: [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Wave 2 · Goal 3 Proposed Amendment；不新立 ADR 编号以严守 Active ADR `≤12`）

## D1 — 纯领域外部回执校验与零侵入 `loopx-verify-trees`

- **决定**：在 `lib/domain/attestation.js`（零 I/O）实现 `held_out_verify_tree_attestation_v0` 与 `private_verify_tree_mount_v0` 的结构/四身份/路径泄漏校验及脱敏场景导出；在 `lib/infra/attestation-consumer.js` 实现只读加载与可选门禁求值。
- **取舍**：强制分离 `business_repo_sha`（含 `business_repo`）、`core_version`、`verify_tree_version`、`issuer` 四类身份；任何错仓、错提交、非 `read_only` 挂载、宿主机路径或 `loopx-verify-trees` 内部路径/凭据泄漏一律 fail-closed 拒绝。未配置时不阻断既有外部仓或开源仓流程。

## D2 — `Oracle Kind` 防伪与 16 字段合同向后兼容

- **决定**：保留 `EVIDENCE_FIELDS` 16 字段结构化合同（避免破坏既有 `tests/unit/evidence-16-fields-ingest.test.js` 与下游解析器），在 `quality-ingest.js` 新增 `ORACLE_KINDS = ['proven', 'tested', 'trusted', 'na']` 与 `classifyOracleKind()` 独立投影；无有效实证回执自称 `proven` 一律 `ORACLE_KIND_UNPROVEN` fail-closed 拒绝。
- **取舍**：`ocr_block_severity` 支持 `--ocr-block-severity` 与 `loopx-workflow.config.json` `review.ocr_block_severity`，默认 `high+medium` 保持 100% 向后兼容；删除 `quality-ingest.js` 中静态硬编码反熵口号，改为真实 diff/棘轮/守卫统计的机械投影。

## D3 — 生产模块引用图守卫（孤儿模块 + 仅测试引用）

- **决定**：在 `lib/infra/acceptance-rules.js` 新增 `checkProductionModuleReferences(root)`，解析 `bin/**`、`lib/**`、`scripts/**`、`skills/**` 与 `tests/**` 的静态 `require()`/`import` 图，并与动态 Pack/Polyfill 清单对账：既无生产调用方又无清单登记的 `lib/**` 模块报孤儿模块；**仅被 `tests/**` 引用而无任何生产调用方**的模块报仅测试引用伪覆盖。
- **取舍**：显式豁免 `@deprecated` 兼容壳与 `@entrypoint` 独立 CLI 入口，避免误杀合法过渡壳与独立脚本。

## D4 — 通用 Pack `/no-prose` L0 节点（报错必含替代写法）

- **决定**：抽离 `scripts/agent-context-audit.mjs` 的仓库无关检查核心至 `lib/infra/no-prose-audit.js`，检测死链、预算超限与重复机械规则，并强制每条违规附带结构化 `suggestion` 与格式化 `替代写法: ...`；接入 `lib/packs/generic/index.js`（`generic-no-prose`）与 `lib/packs/loopx-workflow/rules.js` + `lib/domain/verify-tree.js`（`no-prose-context-audit`）。

## 显式否决边界

- **不写入 `loopx-verify-trees`**：永不修改、创建或同步私有验证树仓库任何文件。
- **不新立 ADR 编号**：严守 Active ADR `≤12`，通过修订 `ADR-0034` 锚定。
- **不触碰 Goal 2 写域**：不修改 `lib/review/**`、`lib/workflows/review.js`、`lib/workflows/authentic-review.js`。
