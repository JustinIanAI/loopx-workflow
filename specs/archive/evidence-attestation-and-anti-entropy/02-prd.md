# Lean PRD: evidence-attestation-and-anti-entropy

- **LoopX Goal**: `evidence-attestation-and-anti-entropy-goal`
- **产品需求锚点**: `REQ-EVIDENCE-2`（新增）、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-SLIMMING-1`
- **关联 ADR**: [ADR-0034](../../../docs/adr/0034-acceptable-tree-and-thin-review-adapter.md)（Goal 3 Amendment）

## 1. 背景与现状查证

1. **外部 L2/L3 验证树回执缺乏只读消费与防泄漏门禁**：当前 `doctor.js`、`feature-closeout.js`（`close`）与 `approve.js`（`release-approve`）仅检查本地 `VerifyTree` 与 `loopx goal-acceptance`，尚未消费外部只读回执 `held_out_verify_tree_attestation_v0` / `private_verify_tree_mount_v0`，也未验证四类身份隔离与路径泄漏防护。
2. **证据归因与反熵治理存在静态口号与防伪缺口**：`lib/workflows/quality-ingest.js` 第 606 行硬编码 `- **反熵增治理**: 执行 delete-first，彻底消除旧逻辑与废弃变量，零幽灵代码。`，第 683 行硬编码 `sev === 'high' || sev === 'medium'`，且缺乏 `Oracle Kind`（`proven|tested|trusted|na`）防伪校验。
3. **孤儿模块 / 仅测试引用与通用 `/no-prose` 守卫缺位**：`lib/infra/acceptance-rules.js` 的 `checkVerifyTreeOrphanCoverage` 只检查模块是否映射到单测，未检查生产模块是否被真实生产代码引用（无法检出仅被 `tests/**` 引用的死代码）；`scripts/agent-context-audit.mjs` 强耦合源码仓，外部仓 `generic` pack 尚无 `/no-prose` L0 节点。

## 2. 目标与可观测结果

1. **S1**：落地 `lib/domain/attestation.js` + `lib/infra/attestation-consumer.js`，支持四身份隔离校验、路径泄漏阻断、只读挂载约束、脱敏场景导出，并在 `doctor`、`close`、`release-approve` 提供可选门禁。
2. **S2**：`quality-ingest.js` 落地 `Oracle Kind` 防伪（无回执 `proven` 必拒）、`ocr_block_severity` 配置化（默认 `high+medium`）与真实机械反熵投影（清除硬编码口号）。
3. **S3**：`VerifyTree` L0 检出孤儿模块与仅测试引用模块；通用 Pack 与源码仓 Pack 均接入 `/no-prose` L0 节点且每条报错必含替代写法。

## 3. 承重假设证伪矩阵

| 假设 | 证伪测试（反例） | 预期结果 |
|---|---|---|
| 外部回执不能被错仓/错提交复用 | 喂入 `business_repo_sha` 不匹配或 `business_repo` 错仓的回执 | fail-closed 拒绝并返回精确错误码 |
| 私有路径与凭据不会经回执/导出泄漏 | 喂入含 `<host-home>/loopx-verify-trees/secret` 或宿主机绝对路径的回执 | 校验阶段 fail-closed 拒绝；脱敏导出剥离私有路径与敏感字段 |
| `proven` 不可在无实证回执时伪造 | 传入 `claimed_oracle_kind: 'proven'` 但无有效 verified receipt | `ORACLE_KIND_UNPROVEN` fail-closed 拒绝 |
| 仅被单测引用的死生产模块可被 L0 检出 | 沙箱中新增 `lib/domain/dead.js` 且仅在 `tests/unit/dead.test.js` require | `checkProductionModuleReferences` 报错指出仅测试引用 |
| `/no-prose` 违规报错必须指导修复 | 沙箱中构造死链 / 超预算 `AGENTS.md` / 机械重复 prose | 每条 violation 必含 `替代写法:` 与非空 `suggestion` |
