# ADR-0029：Proof 字段清单为增量开放——新增证据字段不触发契约重签

- **状态**：Accepted
- **日期**：2026-12-02
- **接受**：JustinIanAI，2026-12-04（Gate2 授权评论待绑定最终 head）
- **关联**：[ADR-0011](0011-evidence-traceability-and-quality.md)、[ADR-0009](0009-specification-authorization.md)、`REQ-EVIDENCE-FRESH-1`、PR #147 复审 P3-3

## 背景

`specs/archive/verification-harness/04-contract.md §1` 的 `VerificationHarnessProofV1`
接口是 W5 首批交付时冻结的 v1 字段基线。此后为支持 squash 合入后仍可复算的
证据绑定，在 Proof 中新增了 `bound_head`、`bound_tree`、`scope_manifest`、
`scope_manifest_schema` 四个字段（`scope_fingerprint` 与 `contract_revision` 的语义
未变）。

契约字节保持冻结（SHA-256 `9058f942…b6fdfc`，`Contract-Status: FROZEN & APPROVED`），
于是出现一个表述缺口：契约 §1 的字段清单没有列出这四个字段，复审可能据此认为
「Proof 违反契约」。把契约字段清单视为**穷举 schema** 会带来两种坏结果：

1. 每个纯增量的证据字段都要走 `approve contract` 重签 + 同轮重跑 Prove，而归档胶囊
   的 Gate1 通道本身尚待补齐（归档胶囊 Gate1 通道缺口），极易触发主干永久红的死锁；
2. 或者反过来，把契约当成「可以随手改的文档」，削弱 Gate1 的冻结意义。

两种结果都不可接受，因此需要一条明确的解释规则，而不是改契约字节。

## 决策

**决策 1：`04-contract.md §1` 的字段清单是 v1 基线，不是穷举 schema。**

- 契约冻结的是 `scope_fingerprint` / `contract_revision` 的**定义、取值语义与判定
  分工**（§5，ADR-0011 决策 5），以及 Proof 必须携带的核心字段。
- 为承载同一语义而**纯增量**新增的证据元数据字段（当前为 `bound_head`、
  `bound_tree`、`scope_manifest`、`scope_manifest_schema`）不需要改契约字节，也不
  需要重签 Gate1。
- 「纯增量」的判据：不改变既有字段的含义、不改变任何判定阈值或失败条件、不引入新的
  权威状态源。满足三条即可，字段由 `skills/verification-harness/**`（非冻结工件）
  记录并说明。

**决策 2：新鲜度权威只有三个，新增字段不得改变它。**

- 记录侧的权威是 `scope_manifest`（可脱离历史对象重建的 scope preimage）；
- 当前侧的权威是当前 `HEAD` 的 scope 投影；
- 契约绑定仍是 `contract_revision`（HARD red）。
- `bound_head` 仅用于 PR 期交叉校验；`bound_tree` 为 audit-only，**允许缺失**。
  任何新增字段都不得被表述为新的 freshness 权威。

**决策 3：字段说明与追溯入口落在非冻结工件。**

- `skills/verification-harness/SKILL.md` 与
  `skills/verification-harness/references/loopx-adaptation.md` 维护字段参考表，
  逐字段标注角色与权威性，并链接本 ADR。
- 若未来某个增量字段改变了判定语义（而非仅增加元数据），它就不再属于本 ADR 的
  豁免范围，必须改契约并走 Gate1 重签。

## 否决

- **为新字段改冻结契约字节并重签 Gate1**：字段是纯增量，重签只会制造轮次成本，且
  在归档胶囊 Gate1 通道补齐前会形成死锁（归档胶囊 Gate1 通道缺口）。
- **把契约字段清单当作穷举 schema**：任何证据元数据增量都被判违约，结论与
  ADR-0011 决策 5 的实际演进冲突。
- **在契约之外的第三处再写一份「权威字段清单」**：产生第二事实源。字段参考表只做
  说明与链接，不重新定义判定。

## 修订

- PRD：不新增 `REQ-*`；本决策服务于 `REQ-EVIDENCE-FRESH-1` 的落地表述。
- 设计：不改设计；`04-contract.md` 字节零改动。
- 退役：无。此前若有读者把 §1 当作穷举 schema，以本 ADR 为准。

## 不做什么

- 不改变 `scope_fingerprint` 的 pathspec、空树基线或取值。
- 不改变 `test 7`（自洽阻断 + `contract_revision` hard red）与
  `prove:freshness`（交付期强制 + 定时巡检）的判据分工。
- 不为归档胶囊新增第二条 Gate1 授权通道；那属于归档胶囊 Gate1 通道补齐的范围。
