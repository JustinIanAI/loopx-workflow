# ADR-0026：审查治理——文档静态分流、上轮继承、单在途主题与三轮上限

- **状态**：Accepted
- **治理注记**：已于 v1.0.0 实现并验证，随 V1.1.0 Owner 统一签批转正（2026-12-12）。
- **日期**：2026-11-29
- **关联**：[ADR-0006](./archive/0006-document-code-change-governance.md)、[ADR-0013](0013-align-review-architecture-with-loopx-philosophy.md)、[ADR-0017](./archive/0017-review-pipeline-reliability.md)、[ADR-0023](./archive/0023-issue-impact-levels-and-fix-delivery.md)、`REQ-DOCS-DELIVERY-1`、`REQ-REVIEW-1`、`REQ-REVIEW-2`

## 背景

2026-11-27 至 11-29 的文档型 PR 暴露了审查管线的四个结构性问题：

1. **文档 PR 被按代码标准审**：ADR-0006 与 `REQ-DOCS-DELIVERY-1` 已规定纯 Markdown PR 豁免 L2 模型审查，但 `loopx-flow review` 没有实现分流。PR #116（5 个 `specs/**/*.md` 文件）产生 6 份模型报告，PR #107（2 个文档文件）产生 1 份，均要求代码证据。
2. **复审失忆**：文档/跨胶囊 PR 没有 `review-carryover.json`，每轮从零审。PR #116 的 6 轮里后 3 轮只围绕同一句兜底 ADR 反复改写；PR #112 的 8 轮里多次重审已确认的表述。
3. **并行线空转**：PR #112 与 #115 改同一批 `AGENTS.md`/ADR/PRD/design 文件，同时开放；#115 合入后 #112 的 8 轮报告与“目标态”标注全部失效，PR 仍处于冲突状态。
4. **无终止条件**：PR #109 已有 12 份报告、#115 有 28 份；每轮 P3 也要求新提交，报告数量约等于提交数（0.7–0.9/commit）。

PR #129 曾试图用一行 `AGENTS.md` 规则解决第 4 点，但它在自述中明确“不改代码、不在 CLI 硬性计数”，并把 `AGENTS.md` 判为 R0 纯文档。这会让规范先于实现生效，是 #112 模式的重复；本 ADR 取代 #129 的方案。

## 决策

### 决策 1：文档静态分流（收窄 ADR-0006 的适用面）

- `docs/**/*.md` 与 `specs/**/*.md` 的 PR 不调用 `authentic-review.js`，只执行静态三项：ADR 元数据、交叉引用、Markdown 语法。
- `AGENTS.md`、`README.md`、`skills/**/*.md`、`.github/**` **不属于**文档静态路径，仍走完整模型审查。它们是常驻指令/模板面，改一行即改变 Agent 行为。
- 静态报告发布 `<!-- loopx-flow:docs-static:<pr>@<head> -->` 标记；`merge` 接受该标记作为文档 PR 的审查证据，但要求当前文件集仍全部在 `docs/**` 或 `specs/**` 内。
- 改动 ADR 状态为 `Accepted` 时，静态检查要求 PR 上存在绑定当前 head 的 `adr-accepted: <path>` 授权评论；作者自写 `Accepted` 不构成授权。
- 静态检查只扫描本次变更的文件及其直接引用，不因历史遗留文档失败而阻断。

### 决策 2：上轮 findings 自动继承

- 每份 review 报告尾部写入隐藏标记 `loopx-review-findings`（schema `loopx_review_findings_v1`），结构化保存 P0–P2 findings 与本轮 carryover 裁决。
- 下一轮启动时，若未显式传 `--carryover-file`，从上一条不同 head 的报告标记中恢复 P0–P2；本地缓存只作加速。
- 轮次 ≥2 但取不到上轮 findings 时 fail-closed，禁止“失忆重审”。
- P3 不进入 carryover；P3-only 时 verdict 为 `APPROVE`，P3 只写入“非阻塞建议（仅记录一次）”。

### 决策 3：同一主题只允许一条在途 PR

- 用真实文件集计算主题键：同一 `capsule:<f>` → `capsule:<f>`；否则同一 ADR → `adr:<n>`；否则同一 Issue → `issue:<n>`；否则产品根组合 → `roots:<agents/prd/design/guide>`。
- 与任一 OPEN PR 主题键相同，或同一 Issue → `pr create` 非 0，并列出冲突 PR 与共享文件根。纯代码文件重叠（`cli`/`skill`）只作提示，不单独阻断——否则 #109（adr:0025）与 #112（adr:0023）会互相误伤。
- 例外只有两个：`--stack-on <pr>`（要求父 PR head 是当前 HEAD 的祖先）与 `pr supersede <pr>`（仅同作者，发布 `loopx-superseded-by` 评论并关闭）。
- PR body 写入 `loopx-topic` 标记，供后续审计与 `pr update` 复用。

### 决策 4：三轮上限与终局汇总

- 同一 PR 的模型复审最多 3 轮；轮次按 `loopx-flow:review:<pr>@<head>` 标记去重计数。第 4 次 `review` 一律退出码 2。
- 第 3 轮修复后的唯一出口是 `loopx-flow review <pr> --summary`：生成终局账本，不产生新 finding。
- 账本必须逐条列出：历次问题、处置（`fixed` / `declined` + 理由 / `deferred` + owner）、类型（缺陷 / 文档口径 / 测试缺口 / 风格）、等级（P0–P3）、对 `main` 的影响与风险。
- findings 表必须包含 `类型` 列；模型未给出类型时写 `未标注`，不得由工具猜测。
- 末轮 verdict 在账本闭环后只作历史结论展示：正文不得同时出现「本轮要求修改」与「可进入 Gate2」；账本裁决条目必须在「处置」列显式标注。
- summary 有未闭环 P0–P2 时退出码 1，不发布；成功时发布 `<!-- loopx-flow:review-summary:<pr>@<head> -->`，正文含 `结论: 可进入 Gate2`。
- 复审 ≥2 轮时，`merge` 要求当前 head 存在 APPROVE 报告或 summary 标记；否则 fail-closed。
- 历史 PR（标记协议之前）允许一次 `--summary --legacy`：只做账本整理，prompt 禁止新增 finding，且必须覆盖每一轮 head。
- **信任根**：`docs-static` / `review` / `review-summary` 标记只信任 **PR 作者或 `accepted_by`** 发布的评论；代码 PR 的 summary 必须通过 `loopx change-quality verify --goal-id` 的严格收据，`--evidence` 只作补充。第 3 轮模型复审后的修复裁决通道是 `--ledger`：必须与 `--reports-file` 一起使用，覆盖 GitHub 上全部 review head；`fixed` 与 `declined` 都必须带 evidence，否则条目仍算未闭环。非账本的模型 marker 沿用既有口径：`fixed` 自评可关闭，`declined` 必须带理由。

## 否决

- **只写 `AGENTS.md`、不改代码**（#129 方案）：规范先行、实现缺席，重复 #112 的失败模式。
- **把 `AGENTS.md`/`skills/**` 也纳入文档静态路径**：它们改变 Agent 行为，静态检查无法证明其语义正确。
- **本地文件记录轮次**：多机/多 Agent 会漂移；GitHub 标记是唯一跨机器权威。
- **允许人工触发第 4 轮**：留下后门，等于没有上限。
- **自动关闭同主题 PR**：关闭他人 PR 是授权动作；只提供同作者 `supersede`。
- **把 P3 也纳入阻塞**：P3 是噪声源，重复提交不产生新证据。

## 影响与迁移

- `bin/loopx-flow review`：新增 `--docs`（默认自动判定）与 `--full-review`（强制模型审查）、`--summary`、轮次上限。
- `bin/loopx-flow pr create`：新增 `--stack-on <pr>` 与 `pr supersede <pr>`；PR body 新增 `loopx-topic`。
- `bin/loopx-flow merge`：接受 `docs-static`/`review-summary` 标记；复审 ≥2 轮时要求 APPROVE 或 summary。
- `authentic-review.js`：新增 findings 标记、自动 carryover、P3 非阻塞、第 4 轮硬拒绝。
- `loopx-workflow.config.json`：新增 `review.max_rounds`（默认 3，范围 1–5，`doctor` 校验）。
- 存量 PR：#129 内容并入本 PR 后关闭；#112 建议以 #115 为 superseded 关闭；#109 用 `--summary --legacy` 收口。

## 回写

- PRD：修订 `REQ-DOCS-DELIVERY-1`；新增 `REQ-REVIEW-3`、`REQ-REVIEW-4`、`REQ-PR-TOPIC-1`。
- 设计：§8.1 改为文件集判定与静态标记；§8 新增轮次/carryover/P3 条款；§6 合入增加 summary 门禁；§7/§3.1 命令表同步。
- AGENTS.md：铁律 5/6/7 写入文档分流、3 轮上限、carryover 与单在途主题。

## 不做什么

- 不修改 LoopX 原生 `pr-review` 的 verdict policy 或服务端规则。
- 不改变 Gate1/Gate2 的授权主体与 `authorization_mode`。
- 不做语义级“文档是否说谎”的自动判定；由 summary 账本与人工 Gate2 承担。

## Amendment（V1.2 / Refs #133）：`--verify-fixes` 独立验证周期

**背景**：3 轮对抗复审上限后，唯一的出口是 `--summary` 人工账本。修复轮次与「证明修复真的生效」的验证轮次被混在一起，导致第 4 次普通 `review` 要么被硬拒、要么诱使模型把未验证的修复自评为 `fixed`。V1.2 增加独立的验证通道，把「修复」与「核销」解耦，同时保持 `review-summary` 为终局凭证。

**决策**：

1. **前置硬门槛（fail-closed）**：仅当常规对抗审查已用满 `review.max_rounds`（默认 3）且当前精确 HEAD 存在有效严格 `change-quality` 收据时，才允许 `loopx-flow review <pr> --verify-fixes --goal-id <gid>`。第 4 次普通 `review` 仍退出码 2，不得以验证通道绕过。
2. **最多 2 个验证周期**：1 个验证周期 = 1 个新 HEAD + 1 次验证；同一 HEAD 重跑做幂等 upsert，不增加周期。超过 2 个验证周期，或第 2 周期仍有 `reproducible`，停止自动验证并明确升级人工。
3. **findings manifest hash 与精确绑定**：从线上真实 `loopx-flow:review:<pr>@<head>` 评论计算「验证轮之前」历史未闭环 P0–P2 的稳定 `manifest_hash`（按稳定键 `file|line|normalized-summary` 去重排序，防删除/重排后复用旧验证）。验证产物绑定 `{pr, head, verify_cycle, manifest_hash, receipt_id}`，发布 `<!-- loopx-flow:review-verify:<pr>@<head> -->` 与 `<!-- loopx-review-verify: {...} -->`（`schema_version=loopx_review_verify_v1`）。
4. **逐条核销与分级证据硬约束**：每条已知 P0–P2 必须显式给出 `fixed`（P0/P1 必须带可复跑测试/命令 + 代码引用；P2 必须带代码引用 + 可复核断言）、`reproducible` 或 `obsolete`（带证据）。模型**严禁自行宣布 `declined`**；`declined` 只能由人类 `accepted_by` 给出。
5. **禁止压制新 P0/P1**：验证轮发现新 P0/P1 必须立即 `NOT_VERIFIED` 升级人工；新 P2 记为非阻塞 backlog，P3 只记录一次。
6. **`review-summary` 终局消费**：`review-summary` 读取绑定当前 HEAD 的在线 `review-verify` 逐条核销结果，将其投影回 findings 账本后判定 Gate2。`review-verify` 本身不直接授权合入，`review-summary` 仍是终局凭证。
7. **信任根交叉校验（PR #207 Codex P3）**：`auth-gate` 不再只看正文 `APPROVE`，必须解析并交叉校验内嵌 `loopx-review-verify` JSON（`pr`/`head`/`verdict`/`manifest_hash` 全等，无 `reproducible`，`new_p0_p1` 为空）；JSON 损坏/缺失/冲突一律 fail-closed。
8. **R2 收敛（PR #210 Codex Round 2）**：验证的轮次/周期/manifest/核销基线只信任 `accepted_by` 本人评论；同 HEAD `review-verify` upsert 只接受 REST 数字评论 ID（GraphQL `IC_...` Node ID 不得进入 PATCH），匹配前剥离围栏代码块；跨轮基线取线上全部轮次未闭环 P0–P2 ∪ 调用方 `priorFindings`（不只末轮）；`auth-gate.reviewVerifyApproval` 与发布侧共用 `evaluateVerification` 的分级证据硬约束（重复 key、`fixed` 分级证据、`obsolete`/`declined` 非空 evidence），任一不满足返回 `review_verify_evidence_invalid`。

**影响**：`lib/review/verify-fixes.js` 承载确定性状态机；`review`/`authentic-review` 接入 `--verify-fixes`；`auth-gate.reviewVerifyApproval` 强化为 JSON 交叉校验。状态保持 `Accepted`，由 Owner 在 PR Gate2 签批 `adr-accepted`。

## Amendment（Wave 2 · Goal 2 Proposed — `U − V` 语义覆盖集与 `REQUEST_CHANGES` 精简早退）

> **状态注记**：本修订为 Goal 2（`review-thin-orchestration-and-coverage-goal`）规格锚点（尚未实现，随 Goal 2 `S2`–`S4` 落地；不改变现有 Active 状态与 `≤12` 数量上限，待 Gate1 随 `adr-accepted` 签批生效）。

**背景**：多轮复审目前仅继承上轮 P0–P2 findings（Decision 2），尚未结构化追踪「当前 PR 完整变更全集 `U`」与「上轮已完成有效语义审查且未漂移的单元集合 `V`」的差集 `U − V`。当首轮因高价值 P0/P1 早退发出 `REQUEST_CHANGES`，次轮只修补 A 处而未触碰 B 处时，若缺乏 `U − V` 覆盖集追踪与批准缺口门禁，可能漏审 B 处并误发 `APPROVE`（反例 Q01/Q06）；同时，静态 lint/格式检查通过的单元若被误计入 `V`，也会造成语义审查被静态检查架空的安全缺口。

**决策**：

1. **`U − V` 语义覆盖集严格定义（防静态抵扣）**：
   - `U` 为当前 PR 精确 HEAD 相对 base 的完整受审变更全集（排除明确剥离并披露的生成物，但绝不排除代码注释、`README.md`、`AGENTS.md`、`skills/**`、`.github/**`）。
   - `V` **严格限定**为「上一轮已完成语义审查、且本轮相关文件 / 1-hop 依赖 / base / 策略均未漂移的有效已审单元」。静态检查（L0/L1/lint/格式）通过仅产出 `static-pass-summary.md` 防止模型重复做 lint 扫描，**绝不得抵扣语义审查覆盖 `V`**。
   - 本轮必审集合定义为：`required_units = (U − V) ∪ 上轮未审且仍适用项 ∪ delta 与 1-hop 失效项 ∪ 未关闭 findings ∪ 跨片整体检查`。
   - **批准缺口硬门禁（全路径统一）**：当 `approval_gap = |required_units \ covered_this_round| > 0` 时，**所有可发布 `APPROVE` 的语义审查路径**（包括宿主委派 `review --submit` 与同步审查 `lib/workflows/authentic-review.js`）均严禁发布 `APPROVE`（fail-closed 阻断或封顶为 `REQUEST_CHANGES`），杜绝宿主早退后改走同步审查绕过门禁。
2. **`REQUEST_CHANGES` 早退与精简撰写**：
   - 遵循 `loopx-core` 原生 `review_action_kind` 与早退契约：`unverified` 非阻断性检查不阻塞高价值 `REQUEST_CHANGES` 提前反馈；但 `REQUEST_CHANGES` 报告仍必须记录本轮实际已审单元集合 `covered_units` 与未审缺口 `uncovered_units`（随尾部结构化标记持久化），供次轮精确计算 `U − V`，杜绝首轮早退导致次轮漏审。
3. **100% 复用 `loopx-core` 五段式与尾部 HTML markers**：
   - 清理 `lib/review/body-format.js` 中基于中文标题正则硬插块（如 `/(^|\n)(#+\s*动机[\s\S]*?)(?=\n#+\s*改动思路)/`）的脆弱拼装逻辑；五段式正文结构与尾部 HTML markers 完全以 `loopx-core` 原生 `review_template` 与 `check-result` 契约为唯一权威，编排层仅做确定性元数据包装与只读校验。

## 修订记录

| revision | 日期 | 原因 |
|---|---|---|
| r1 | 2026-12-02 | 补全 summary 账本投影：findings 表新增 `类型` 列（缺省 `未标注`）；末轮 verdict 在账本闭环后只作历史结论，正文不得与 Gate2 结论矛盾；明确第 3 轮后的修复裁决通道为 `--ledger`（须与 `--reports-file` 同用、覆盖全部 review head、`fixed`/`declined` 必须带 evidence）；账本裁决条目在「处置」列显式标注。决策主体与轮次上限不变。 |
| r2 | 2026-12-13 | Amendment（V1.2 / Refs #133）：新增 `--verify-fixes` 独立验证周期（最多 2 周期）、findings manifest hash 精确绑定、逐条核销分级证据、`review-summary` 终局消费，以及 review-verify JSON 交叉校验（PR #207 Codex P3）。状态保持 Accepted。 |
| r3 | 2026-12-13 | PR #210 Codex Round 2 收敛：accepted_by 信任根、REST 数字 ID upsert、跨轮全量核销基线、auth-gate 与发布侧共用证据硬约束。状态保持 Accepted。 |
| r4 | 2026-12-29 | Amendment（Wave 2 · Goal 2 Proposed）：新增 `U − V` 语义覆盖集追踪（静态检查不抵扣 `V`、`approval_gap > 0` 禁 `APPROVE`）、`REQUEST_CHANGES` 早退未审缺口持久化，以及清理 `body-format.js` 正则硬插以 100% 复用 `loopx-core` 五段式与尾部 HTML markers（待 Goal 2 S2–S4 实现与 Gate1 签批）。 |
