# 薄壳演进、审查体系分层与 L2 交付闭环路线图（Wave 0～Wave 3）

- **状态**：Phase A Documentation Alignment（路线图对齐基线；不含生产代码、`slimming-baseline.json` 或未授权 ADR/PRD 变更）
- **日期**：2026-12-24
- **文档分级**：L3 实施计划与路线图留档（依据 [ADR-0001](../adr/0001-product-source-of-truth.md) 与 [ADR-0006](../adr/archive/0006-document-code-change-governance.md)，本文件不替代 `docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 与 `docs/adr/` 产品正文）
- **仓库基线**：`origin/main@a86ff10`（PR `#244`、`#240`、`#243`、`#237`、`#213`、`#236` 已合入；Wave 0.5 L0 守卫硬化见在途 PR `#245`）
- **授权模式**：`single_owner`（见 [loopx-workflow.config.json](../../loopx-workflow.config.json)）
- **上游锚点**：`loopx 2.4.4`（配合在途 PR `#239` `fix/issue-238`（`MERGEABLE`）落地 `2.x` 兼容区间与 schema 协商）
- **精简基线锚点**：`main@a86ff10` 实测生产面 **`30,027` 代码行 / `89` 模块**（含 PR `#243` 新增 `lib/domain/status-checks.js` 与 PR `#244` 新增 `lib/infra/ci-scaffold.js`；原 `4a6fd07` 审计口径为 `29,853` 行 / `87` 模块）
- **关联 ADR**：[ADR-0008](../adr/0008-application-orchestration-layer.md)、[ADR-0013](../adr/0013-align-review-architecture-with-loopx-philosophy.md)、[ADR-0021](../adr/archive/0021-gate2-rebind-patch-id.md)、[ADR-0022](../adr/archive/0022-merge-verify-change-quality-receipt.md)、[ADR-0026](../adr/0026-review-governance.md)、[ADR-0034](../adr/0034-acceptable-tree-and-thin-review-adapter.md)、[ADR-0035](../adr/0035-slimming-guardrails-and-retirement.md)、[ADR-0036](../adr/0036-native-loopx-project-state-completeness.md)，以及 Proposed 序列 `ADR 0037`～`ADR 0040`

---

## 一、已核实基线（Verified Baseline）

本路线图以以下经实测核验的主干与上游状态为起点，拒绝基于过时假设或未合入草稿做二次设计：

| 维度 | 核实事实 | 说明与约束 |
|---|---|---|
| **主干提交基线** | `origin/main` = `4a6fd07` | PR `#237`（`loopx 2.4.4` 锚点升级与 `rev28` 证据契约适配）已合入于 PR `#213`（`5ee7ae6`，`fast-fix` 与 `feature` 重入同口径）和 PR `#236`（`66121f3`，README 首页重构与用户指南拆分）之上。 |
| **LoopX 兼容锚点** | `loopx 2.4.4` + `2.x` 兼容区间与 schema 协商 | 由在途 PR `#239`（分支 `fix/issue-238`，状态 `MERGEABLE`）承接 `2.x` 兼容区间与 schema 协商能力，并已占用 `ADR 0040` 编号。 |
| **生产代码体量基线** | `30,027` 生产代码行 / `89` 模块（`a86ff10`） | 以 `l0-ratchet.js` 实测为准（较 `4a6fd07` 的 `29,853` 行 / `87` 模块新增 `#243` `status-checks.js` 与 `#244` `ci-scaffold.js`；仍含 3 个 >1,000 行巨石模块：`evidence-builder.js`、`prove-surface.js`、`auth-gate.js`）。 |
| **Phase A 硬边界** | 仅交付本路线图文档 | 零生产代码改动、零 `slimming-baseline.json` 漂移、零未授权 ADR/PRD/Design 修改。 |

---

## 二、核心架构（三层分离 + 外部双层扩展）

整体审查与 L2 交付体系坚持「原生能力直接复用 + 外部扩展承接重计算 + 编排壳三处薄切口」的三层分离原则：

```mermaid
flowchart TB
  subgraph L1["1. loopx-core 原生能力层（零 RFC 直接复用）"]
    C1["--risk-lane / --reviewer-model-family"]
    C2["base-trusted .loopx/pr-review-profile.json"]
    C3["review_action_kind & REQUEST_CHANGES 早退"]
    C4["private_verify_tree_mount_v0"]
    C5["lark-reviewer-notification"]
  end

  subgraph L2["2. 外部 loopx extension（loopx-ext-review-prefilter）"]
    E1["Layer 1: 确定性 <10s read_only 预筛与分片打包器\n<=80KB 分片 / U-V 覆盖集 / anchor_gone / reuse-candidates.md / Precision-over-Recall 三级严重度"]
    E2["Layer 2: 可选深度语义与对抗式扫描"]
    E1 ==> E2
  end

  subgraph L3["3. loopx-workflow 薄编排壳（仅 3 处薄切口）"]
    W1["切口 1 · review --prepare\nfast-fail + static-pass-summary.md"]
    W2["切口 2 · 原生参数透传 + A1 扩展调用\nloopx capability bind/invoke"]
    W3["切口 3 · review --submit / quality-ingest.js\nOracle Kind / ocr_block_severity / VerifyTree 守卫 / 5 段模板 100% 复用"]
    W1 ==> W2 ==> W3
  end

  L3 ==>|"原生 CLI / 能力契约"| L1
  L3 ==>|"loopx capability bind/invoke (A1)"| L2
```

### 2.1 `loopx-core` 原生能力直接复用（零 RFC）

以下能力已由 `loopx-core` 原生提供，`loopx-workflow` 不得重造、不得包装第二套语义、无需发起上游 RFC：

1. **风险通道与模型家族路由**：原生 `--risk-lane` 与 `--reviewer-model-family` 参数直接透传。
2. **Base 可信配置面**：直接消费 base-trusted `.loopx/pr-review-profile.json`，避免从不受信任的 PR Head 读取策略配置。
3. **动作语义与早退契约**：原生 `review_action_kind` 与 `REQUEST_CHANGES` 早退机制（明确 `unverified` 不阻断 `REQUEST_CHANGES` 提交，确保高价值阻断意见能第一时间返回）。
4. **私有验证树挂载协议**：原生 `private_verify_tree_mount_v0`（只读挂载契约，零侵入私有验证树仓）。
5. **审查通知通道**：原生 `lark-reviewer-notification` 能力，由原生控制面/配置按需触发。

### 2.2 外部 `loopx extension`（`loopx-ext-review-prefilter`，经 `loopx capability bind/invoke` 调用）

将高复杂度预筛、分片打包与可选深度扫描全部留在外部 `loopx extension`（`loopx-ext-review-prefilter`），由 `loopx-workflow` 通过 A1 能力协商与 `loopx capability bind/invoke` 统一调度，保持编排壳轻量：

- **Layer 1（确定性 `<10s` `read_only` 预筛/打包器）**：
  - **受控分片打包**：输出 `<=80KB` 分片；对超大文件优先按 hunk / symbol 边界切分，禁止静默截断或丢失上下文。对于不可再按语义边界切分的单个超限 hunk/symbol（例如 100KB 单一字面量），采用**确定性有序续片协议（ordered continuation shards）**切分为每片严格 `<=80KB` 的无损续片并携带可重组元数据（`unit_id` / `part_index` / `part_total` / `byte_range`），确保完整重组且不破坏 `U - V` 精确覆盖；若策略禁止对特定不可拆单元（如生成物/大常量）续片，则显式返回 fail-closed 的 `oversized_unit` 阻断结论，严禁静默跳过或截断。
  - **覆盖集计算**：计算 `U - V` 未覆盖集合——**`U` 为当前完整变更全集，`V` 严格限定为上一轮已完成语义审查且本轮相关文件 / 1-hop 依赖 / base / 策略均未漂移的有效已审复用单元**（静态检查通过只产出 `static-pass-summary.md` 防止模型重复做 lint/格式扫描，**绝不得抵扣语义审查覆盖 `V`**）；`本轮必做 = (U - V) ∪ 上轮未审且仍适用项 ∪ delta 与 1-hop 失效项 ∪ 未关闭 findings ∪ 跨片整体检查`，`批准缺口 > 0` 严禁 `APPROVE`（闭合反例 Q01）。
  - **漂移检测**：执行 `anchor_gone` 锚点漂移检测，识别上轮审查引用的符号/行锚点已失效的情况。
  - **复用候选注入**：产出 `reuse-candidates.md` 喂给 `repository_reuse` 维度，防止重复造轮子与平行实现。
  - **Precision-over-Recall 三级严重度**：严格采用精度优先于召回的三级严重度分级，抑制低信噪比噪声。
- **Layer 2（可选深度语义/对抗式扫描）**：
  - 仅在风险通道或策略要求时按需触发，执行跨文件语义一致性与对抗式边界条件扫描，不拖慢默认 `<10s` 快速预筛路径。

### 2.3 `loopx-workflow` 薄编排层（仅保留 3 处薄切口）

`loopx-workflow` 严格收敛为薄编排壳，围绕审查生命周期只保留 3 处薄切口：

1. **切口 1 · `review --prepare`**：
   - 执行确定性 `fast-fail`（基础门禁/边界/格式预检未过即刻停机）并汇总生成 `static-pass-summary.md`，避免把低级错误送入模型审查。
2. **切口 2 · 原生参数透传 + A1 扩展调用**：
   - 透传 `loopx-core` 原生 flag（`--risk-lane`、`--reviewer-model-family` 等），并按 `ADR 0038` A1 能力协商（目录优先 + 三层探针，fail-closed）决定调用外部扩展 `loopx-ext-review-prefilter`（`loopx capability bind/invoke`）。
3. **切口 3 · `review --submit` / `quality-ingest.js`**：
   - 引入 `Oracle Kind` 标注证据来源类型；
   - 支持可配置 `ocr_block_severity`，默认值为 `high+medium`；
   - 补齐 `VerifyTree` 孤儿模块 / 仅测试变更（orphan-module / test-only）守卫；
   - 移除硬编码的反熵口号（anti-entropy slogans），改为结构化规则输出；
   - **100% 复用 `loopx-core` 五段式审查模板与尾部 HTML 标记（trailing HTML markers）**，不在 workflow 内维护第二套评论格式解析器。

---

## 三、明确否决清单（Explicit Rejection List）

以下方向经评审明确否决，后续 Wave 0～Wave 3 任何切片均不得重新引入：

| 编号 | 否决项 | 否决原因与替代落点 |
|---|---|---|
| **R1** | 在 `loopx-workflow` 内建设 6-Stage 重型审查框架或自研模型调度器 | 违背薄编排壳定位（[ADR-0008](../adr/0008-application-orchestration-layer.md) / `ADR 0038`），会加剧代码膨胀与双轨维护；重型预筛/扫描归外部扩展 `loopx-ext-review-prefilter`，模型与路由归 `loopx-core`。 |
| **R2** | 在生产代码中硬编码私有仓库名、Lark 通知逻辑或固定模型 ID | 破坏通用可分发包边界（`ADR 0037` / `ADR 0038 C1`）；私有信息走 base-trusted 配置与 `private_verify_tree_mount_v0`，通知走原生 `lark-reviewer-notification`，模型选择走 `--reviewer-model-family`。 |
| **R3** | 在 `docs_or_comment_only` 分流中跳过代码注释或 `README.md` / `AGENTS.md` / `skills/**` / `.github/**` | 代码注释可能影响解析/契约注解，`README.md`、`AGENTS.md`、`skills/**` 与 `.github/**` 直接影响 Agent 行为、用户接入与 CI 门禁安全，均不得走纯文档豁免通道。 |
| **R4** | 新立 `ADR 0040` 或突破 Active ADR `<=12` 上限 | `ADR 0040` 已被在途 PR `#239` 占用；须严格执行 Active ADR `<=12`（[ADR-0035](../adr/0035-slimming-guardrails-and-retirement.md)）：归档 [ADR-0021](../adr/archive/0021-gate2-rebind-patch-id.md) / [ADR-0022](../adr/archive/0022-merge-verify-change-quality-receipt.md)，整合 `0037`–`0040`，并在 Wave 2 / Wave 3 修订 [ADR-0013](../adr/0013-align-review-architecture-with-loopx-philosophy.md) / [ADR-0026](../adr/0026-review-governance.md) / [ADR-0034](../adr/0034-acceptable-tree-and-thin-review-adapter.md)。 |

---

## 四、治理与反熵调整（源自 Loop `dtlz3OTSt7o` 审计）

结合 Loop `dtlz3OTSt7o` 审计发现的真实守卫缺口与结构债务，在正式推进业务切片前先完成以下治理与反熵纠偏：

### 4.1 Wave 0 · L0 守卫硬化（前置必做）

在 Wave 1 开工前，必须先修补两处 L0 守卫盲区（当前基线：`29,853` 生产代码行 / `87` 模块）：

1. **修复 `scripts/l0-ratchet.js` 基线比对逻辑**：显式区分**可信基准上限**（来自 base git ref 如 `origin/main` 或冻结上限 frozen cap）与**候选基线条目**（工作树 `slimming-baseline.json`），防止同一 PR 顺手抬高工作树基线绕过棘轮，同时确保 Wave 1 合法拆分与授权独立新增不被自阻断：
   - **既有模块拆分**（如拆分 `lib/workflows/evidence-builder.js`）：拆出的子模块路径须位于已授权切片写权内、在候选 `slimming-baseline.json` 按实测值精确登记（不留余量），且同时满足拆分父子预算守恒（`parent' + sum(children) <= parent_base`）与全仓净总量不回胖时放行；
   - **独立新增模块**（无对应 `parent_base`，如 `ADR 0038` 授权 S2 新增 `lib/negotiation/**`、S3 新增 `lib/governance/**`）：不套用父子预算公式；仅当路径位于已授权切片 `Allowed Write Scope` 内、在候选 `slimming-baseline.json` 按实测值精确登记（不留余量）、在 PR 中显式记录契约依据，且满足净总量约束（全仓净总量不回胖或符合经 Spec/ADR 显式授权的新增预算口径并受最终审计）时放行；
   - **删除 / 缩小模块**：允许从候选基线移除或按实测值下调；
   - **既有修改模块**：依据 `ADR 0038` 仅允许对本切片写权内实际改动的既有模块按实测值做有依据的受控调整（不设余量、记录依据）；
   - **拒绝无依据抬高或越界登记**：对未修改模块擅自提高阈值、越界修改他片基线、未获写权新增模块或无依据抬高上限的 PR 一律 fail-closed 拒绝。
2. **补全 `scripts/arch-guard.js` 覆盖白名单**：将当前硬编码的部分文件清单扩展为动态覆盖全部 `lib/workflows/*` 与 `lib/review/*`，消除新增/拆分模块脱离架构边界守护的盲区。

### 4.2 Wave 1（`S1` / `S3`）· 去子进程化与巨石模块拆分

> **实施前置条件（写权对齐与 Gate1 授权）**：`S0`（`7709ccb`）已启用严格模式 `lib/write-scope-guard.js`，而既有 `specs/features/thin-shell-capability-adapter/slices/S1-contract.md` 与 `S3-contract.md` 的 `Allowed Write Scope` 尚未覆盖 `lib/workflows/{evidence-builder,prove-surface,auth-gate,review,pr,merge,check,status,core}.js`。因此在执行 `S1`/`S3` 去子进程化与 >1,000 行巨石拆分前，**必须先按 `ADR 0038` 独立修订对应切片 Spec 契约（将上述路径及新增拆分模块路径纳入 `Allowed Write Scope`）并重新通过 Gate1 授权**（或将各项重构明确分派至已拥有匹配写权的切片）。

满足上述写权授权前置条件后，将以下性能与反熵治理项并入 Wave 1（`ADR 0038 S1–S6` 对应切片），避免带着重耦合与子进程开销进入 Wave 2：

- **消除 `ctx.runNodeModule`（22 处调用点）**：改用进程内模块化调用，消除不必要的 Node 子进程启动延迟与序列化损耗。
- **统一 `git` / `gh` 适配器**：收口分散的外部命令执行入口，确保所有 `workflows` 唯一通过 `lib/adapters/{git,gh,loopx}.js` 调用。
- **并行化 L0 与四门禁检查**：缩短本地与 CI 反馈回路。
- **去重 `VerifyTree` 摘要计算**：消除重复哈希与重复树遍历。
- **拆分 >1,000 行巨石模块**：针对 `lib/workflows/evidence-builder.js`（1,527 行）、`lib/workflows/prove-surface.js`（1,205 行）与 `lib/workflows/auth-gate.js`（1,059 行）按职责切分并同步受控更新棘轮基线。

### 4.3 硬门禁（Hard Gate）：`ADR 0038 S4` 先行退役

- **`ADR 0038 S4`（同步模型审查旧轨 `delete-first` 退役）**必须在 **Wave 2 Track B 启动前**完成。
- 退役前置条件：核实所有无人值守 CI 调用方已不再依赖同步模型审查路径后，执行 `delete-first` 清理，严禁在 Wave 2 Track B 中新旧双轨并行。

### 4.4 双账本核算（Dual-Ledger Accounting）

建立独立透明的双账本统计口径，防止「把代码搬出主仓」伪装成净精简，也不让外部扩展体量误触发主仓棘轮阻断：

- **主仓账本（`loopx-workflow`）**：以 `scripts/l0-ratchet.js` 与 `slimming-baseline.json`（`29,853` 行基线）衡量编排壳的净行数下降与模块瘦身。
- **外部扩展账本（`loopx-ext-review-prefilter`）**：由外部扩展仓独立度量与维护自身代码体量、性能预算（Layer 1 `<10s`）与回归指标，不混入 `loopx-workflow` 主仓棘轮。

---

## 五、外部边界、Wave 0～Wave 3 路线图与验证矩阵

### 5.1 零侵入 `loopx-verify-trees` 边界

- **`loopx-verify-trees` 零侵入铁律**：`loopx-workflow` 不得写入、修改或直接耦合私有验证树仓库的内部结构；仅通过只读协议消费 `held_out_verify_tree_attestation_v0` 与 `private_verify_tree_mount_v0`，确保私有验证资产的隔离性与防泄漏边界。

### 5.2 Wave 0～Wave 3 执行拓扑与里程碑

```mermaid
flowchart LR
  W0["Wave 0 · L0 守卫硬化 & 基线收口\nl0-ratchet base-ref/frozen cap\narch-guard 全覆盖 lib/workflows/* & lib/review/*\nPR #239 合入 & Active ADR <=12 整理"]
  P135["前置对齐 · PR #135 rebase & 切片写权修订\nPR #135 rebase（S2 前）\n修订 S1/S3 Spec Allowed Write Scope（含拆分新模块）并过 Gate1（或按写权分派）"]
  W1["Wave 1 · ADR 0038 S1–S6\nS1/S3（经 Gate1 写权授权后）去子进程化(22处 runNodeModule) + 巨石拆分\nS2 A1 能力协商 + 统一适配器\nS4 同步审查旧轨 delete-first 退役 (Hard Gate)"]
  W2A["Wave 2 Track A · 外部扩展\nloopx-ext-review-prefilter\nLayer 1 (<10s) + Layer 2"]
  W2B["Wave 2 Track B · 薄切口接入\nreview --prepare / flag 透传+A1 / review --submit\n修订 ADR-0013 / ADR-0026 / ADR-0034"]
  W3["Wave 3 · L2 交付闭环与历史单收口\nIssue #152 / #49 closeout\nSDLC VerifyTree × loopx goal-acceptance × /no-prose\nQ01–Q10 真实 PR 全量回放验收"]

  W0 ==> P135 ==> W1
  W1 ==> W2A
  W1 ==>|"Hard Gate: S4 退役完成"| W2B
  W2A ==> W3
  W2B ==> W3
```

| 波次 | 目标范围 | 关键交付与前置约束 |
|---|---|---|
| **Wave 0** | L0 守卫硬化与基线收敛 | 修复 `scripts/l0-ratchet.js`（对比 base git ref / frozen cap）；扩展 `scripts/arch-guard.js` 覆盖全部 `lib/workflows/*` 与 `lib/review/*`；合入 PR `#239`（`fix/issue-238`）；整理 Active ADR `<=12`（归档 [ADR-0021](../adr/archive/0021-gate2-rebind-patch-id.md)/[ADR-0022](../adr/archive/0022-merge-verify-change-quality-receipt.md)，整合 `0037`–`0040`）。 |
| **Wave 1** | `ADR 0038 S1–S6` 薄壳重构与反熵清债 | **前置约束**：`S2` 前完成 PR `#135` rebase；鉴于 `S0`（`7709ccb`）已启用严格 `lib/write-scope-guard.js`，执行 `S1`/`S3` 重构前须先按 `ADR 0038` 修订 `S1`/`S3` Spec `Allowed Write Scope`（覆盖 `lib/workflows/{evidence-builder,prove-surface,auth-gate,review,pr,merge,check,status,core}.js` 及拆分新增模块路径）并重过 Gate1 授权（或按写权重新分派切片）。**关键交付**：在授权切片内完成去 `ctx.runNodeModule`（22 处）、统一 `git`/`gh` 适配器、并行化 L0/四门禁、`VerifyTree` 摘要去重及 >1,000 行巨石拆分；**`S4` 核实无人值守 CI 调用方后执行同步模型审查旧轨 `delete-first` 退役（Wave 2 Track B 硬门禁）**。 |
| **Wave 2** | 审查体系三层落地（Track A + Track B） | **Track A**：落地外部扩展 `loopx-ext-review-prefilter`（Layer 1 确定性 `<10s` 分片/预筛 + Layer 2 可选深度扫描，双账本独立核算）。**Track B（S4 完成后启动）**：落地 `loopx-workflow` 3 处薄切口（`review --prepare`、原生参数透传 + A1 扩展调用、`review --submit` / `quality-ingest.js`），并同步修订 [ADR-0013](../adr/0013-align-review-architecture-with-loopx-philosophy.md) / [ADR-0026](../adr/0026-review-governance.md) / [ADR-0034](../adr/0034-acceptable-tree-and-thin-review-adapter.md)。 |
| **Wave 3** | L2 端到端闭环与历史单收口 | 完成 Issue `#152` 与 Issue `#49` 收口关闭；打通 SDLC `VerifyTree` × `loopx goal-acceptance` × `/no-prose` 闭环（含 `held_out_verify_tree_attestation_v0` / `private_verify_tree_mount_v0` 只读消费）；完成 Q01–Q10 真实 PR 矩阵回放验收。 |

### 5.3 Q01–Q10 真实 PR 验证矩阵

以仓库真实历史与在途 PR（`#236`、`#213`、`#237`、`#239`、`#186`、`#196`）作为回放基准，逐项核验关键能力与防回归红线：

| 编号 | 验证维度 | 基准 PR | 预期可观测结果与判据 |
|---|---|---|---|
| **Q01** | 纯文档 / README 重构与禁止误豁免边界 | `#236` | `README.md` 与用户指南拆分触发静态与用户文档守卫，**不得**被 `docs_or_comment_only` 静默跳过。 |
| **Q02** | `fast-fix` 与 `feature` 重入同口径及 Issue `#49` 闭环 | `#213` | `fast-fix` 与 `feature` 在 `review --prepare` / `submit` 及重入状态下口径一致，支撑 Issue `#49` 收口。 |
| **Q03** | `loopx 2.4.4` 锚点与 `rev28` 证据契约兼容 | `#237` | 原生能力探针、证据字段与 5 段式模板 + trailing HTML markers 100% 对齐 `loopx-core`。 |
| **Q04** | `2.x` 兼容区间、schema 协商与 `ADR 0040` 防冲突 | `#239` | `2.x` 协商通过且 Active ADR 数量守恒 `<=12`，不产生重复 `ADR 0040`。 |
| **Q05** | 历史大变更 / 多文件分片、超限不可拆单元与 `U - V` 覆盖集 | `#186` | `loopx-ext-review-prefilter` Layer 1 在 `<10s` 内完成 `<=80KB` hunk/symbol 分片并产出精确 `U - V` 与 `reuse-candidates.md`；对单个不可拆 `>80KB` hunk/symbol（如 100KB 字面量）验证每片严格 `<=80KB` 且续片元数据（`unit_id` / `part_index` / `part_total` / `byte_range`）可无损重组、不破坏 `U - V`（或按策略 fail-closed 输出 `oversized_unit`）。 |
| **Q06** | `REQUEST_CHANGES` 早退与 `anchor_gone` 漂移检测 | `#196` | `unverified` 不阻断 `REQUEST_CHANGES` 早退；上轮失效锚点被准确标出 `anchor_gone`。 |
| **Q07** | `ocr_block_severity` 配置化与 `Oracle Kind` 归因 | `#213` / `#237` | `quality-ingest.js` 正确写入 `Oracle Kind`，默认 `high+medium` 阻断，替代硬编码反熵口号。 |
| **Q08** | `VerifyTree` 孤儿模块 / test-only 守卫与只读私有挂载 | `#186` / `#237` | 检出孤儿模块与仅测试伪覆盖；只读消费 `held_out_verify_tree_attestation_v0` / `private_verify_tree_mount_v0`，零侵入 `loopx-verify-trees`。 |
| **Q09** | L0 棘轮硬化、双账本核算与 `S4` 退役无回归 | `#237` / `#239` | 双向验证硬化后的 `scripts/l0-ratchet.js`：授权写权内的**既有模块拆分**（如拆分 `evidence-builder.js`，按实测值登记且满足 `parent' + sum(children) <= parent_base` 与净总量不回胖）与**独立新增模块**（如 S2 在 `lib/negotiation/**` 下新增无 `parent_base` 的模块，按实测值登记且满足写权、契约依据与净总量/预算约束）均**可通过**，而无依据抬高工作树 `slimming-baseline.json` 阈值或越界登记被 **fail-closed 拒绝**；`scripts/arch-guard.js` 覆盖全量 `lib/workflows/*` 与 `lib/review/*`；`S4` 退役后无死代码残留。 |
| **Q10** | SDLC `VerifyTree` × `loopx goal-acceptance` × `/no-prose` 闭环 | `#196` / `#239` | 端到端产出结构化无废话收据与 Goal 终验结论，支撑 Issue `#152` 最终 closeout。 |

---

## 六、Phase A 交付自检口径

本文件属于纯文档路线图对齐（Phase A），合入前须满足：

1. 仅新增 `docs/plans/2026-12-24-roadmap-thin-shell-review-and-l2.md`，零生产代码改动、零 `slimming-baseline.json` 改动、零未授权 ADR/PRD 编辑。
2. 本地执行以下检查并记录真实输出：
   - `./bin/loopx-flow doctor`
   - `npm run lint`
   - `node scripts/docs-static-check.js --base origin/main --head HEAD`
