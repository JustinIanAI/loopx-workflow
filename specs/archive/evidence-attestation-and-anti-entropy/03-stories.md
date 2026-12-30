# Stories: evidence-attestation-and-anti-entropy

- **Feature**: `evidence-attestation-and-anti-entropy`
- **LoopX Goal**: `evidence-attestation-and-anti-entropy-goal`
- **Requirements**: `REQ-EVIDENCE-2`, `REQ-EVIDENCE-1`, `REQ-EVIDENCE-FRESH-1`, `REQ-SLIMMING-1`

## Story-S1: L2/L3 外部回执只读消费者、可选门禁与脱敏场景导出

- **目标**：实现零侵入 `loopx-verify-trees` 的只读回执消费者，校验 `held_out_verify_tree_attestation_v0` 与 `private_verify_tree_mount_v0` 的四类身份与防路径泄漏边界，提供脱敏场景数据源导出，并接入 `doctor` / `close` / `release-approve` 可选门禁。
- **关联 AC**：`AC-S1-1`, `AC-S1-2`, `AC-S1-3`, `AC-S1-4`
- **核心改动**：`lib/domain/attestation.js`、`lib/infra/attestation-consumer.js`、`lib/workflows/doctor.js`、`lib/feature-closeout.js`、`lib/workflows/approve.js`、`tests/unit/attestation-consumer.test.js`

## Story-S2: `quality-ingest.js` 本地 `Oracle Kind` 防伪、`ocr_block_severity` 与真实反熵投影

- **目标**：在保留 16 字段证据合同兼容的前提下，新增本地 `Oracle Kind`（`proven|tested|trusted|na`）及无回执 `proven` 防伪阻断；实现 `ocr_block_severity` 配置化（默认 `high+medium`）；删除硬编码反熵口号改为真实机械投影。
- **关联 AC**：`AC-S2-1`, `AC-S2-2`, `AC-S2-3`
- **核心改动**：`lib/workflows/quality-ingest.js`、`tests/unit/quality-ingest-goal3.test.js`

## Story-S3: `VerifyTree` L0 孤儿/仅测试引用守卫与通用 Pack `/no-prose` L0 节点

- **目标**：在 `VerifyTree` L0 增加生产引用图守卫检出孤儿模块与仅测试引用模块；抽离 `agent-context-audit` 通用逻辑至 `lib/infra/no-prose-audit.js`，接入通用 Pack（`lib/packs/generic/index.js`）与源码仓 Pack，确保所有违规均附替代写法建议。
- **关联 AC**：`AC-S3-1`, `AC-S3-2`, `AC-S3-3`
- **核心改动**：`lib/infra/acceptance-rules.js`、`lib/infra/no-prose-audit.js`、`lib/domain/verify-tree.js`、`lib/packs/generic/index.js`、`lib/packs/loopx-workflow/rules.js`、`tests/unit/anti-entropy-guards-goal3.test.js`
