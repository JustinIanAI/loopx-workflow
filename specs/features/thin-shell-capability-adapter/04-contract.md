# thin-shell-capability-adapter — 04-contract

- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结；冻结前不得按此开始实现）
- **Feature**: `thin-shell-capability-adapter`
- **Feature Branch**: `feature/thin-shell-capability-adapter/phase0-contract-capsule`（Phase 0）；S0 预置与实现切片 S1–S6 各自从 `origin/main` 干净基线开独立分支并独立提 PR（S0：`feature/thin-shell-capability-adapter/S0`；切片：`feature/thin-shell-capability-adapter/Sn`）
- **LoopX Goal**: 未绑定（Phase 0 为 docs-only Spec Anchor；不伪造 Goal/Todo ID；是否建立、绑定或豁免由授权人按现有交付流程决定）
- **Primary ADR**: ADR 0038（Proposed；登记于 [ADR 索引](../../../docs/adr/README.md) Proposed 待决区；Gate1 后由授权人决定接受与命名迁移）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **交付模型**: Phase 0 单 PR（Spec Anchor，0 生产代码）+ 1 个强制前置预置 PR（`S0` Pre-S1 Contract-Binding Integration，非 Story）+ 6 个实现切片（`S1`–`S6`；写范围按单契约文件逐片绑定，显式共享文件与有序写权见 §6.2），每片独立 PR / 独立 Gate2 / 经 `loopx-flow merge` 合入
- **产品与设计锚点**: [PRD](../../../docs/prd/loopx-workflow.md) 新增 Proposed 条目 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`；[Design](../../../docs/design/loopx-workflow-design.md) 第 14 节
- **Gate 状态**: Owner 决策 A1 + B1 + C1 已锁定；Gate1 尚未授权、未运行实际 `approve contract`；worker 未自审、未运行 Gate2 `release-approve`、未合并 PR
- **Allowed Write Scope**: `specs/features/thin-shell-capability-adapter/00-INDEX.md`, `specs/features/thin-shell-capability-adapter/01-decisions.md`, `specs/features/thin-shell-capability-adapter/02-prd.md`, `specs/features/thin-shell-capability-adapter/03-stories.md`, `specs/features/thin-shell-capability-adapter/04-contract.md`, `specs/features/thin-shell-capability-adapter/05-evidence.md`, `specs/features/thin-shell-capability-adapter/slices/S0-contract.md`, `specs/features/thin-shell-capability-adapter/slices/S1-contract.md`, `specs/features/thin-shell-capability-adapter/slices/S2-contract.md`, `specs/features/thin-shell-capability-adapter/slices/S3-contract.md`, `specs/features/thin-shell-capability-adapter/slices/S4-contract.md`, `specs/features/thin-shell-capability-adapter/slices/S5-contract.md`, `specs/features/thin-shell-capability-adapter/slices/S6-contract.md`, `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`, `docs/adr/README.md`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`（Phase 0 本 PR 机器范围：17 个文档范围 token = 16 个精确路径 + 1 个受限 ADR 文件名模式 token；无目录级/`**` 宽通配；只读单文件绑定，不取并集；规范 `ADR-NNNN` 命名内只匹配 Proposed `ADR-003*8-thin-shell-capability-adapter.md`，不匹配 `ADR-003*9-*`）

> **机器范围按契约文件逐切片绑定（不取并集）**：`contract-spec write-scopes`、`write-scope-guard check-subset` 与 `pr --write-scope` 均只读取**单个** `--contract` 文件列出的 `Allowed Write Scope`。本 `04-contract.md` 只声明 Phase 0 本 PR 的上述 17 个文档范围 token（16 个精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；无 `specs/features/thin-shell-capability-adapter/**`、`docs/adr/**` 等目录级/`**` 宽通配，**不覆盖**未来切片文件、`retirement-receipts/**` 或任何实现路径；唯一由生命周期明确约定的时间分隔复用是 `05-evidence.md`：Phase 0 初始创建 vs S6 最终汇总）。ADR token 是受限模式而非无通配字面路径：`*` 位于 `003` 与尾位 `8` 之间，不构成连续 `ADR-` 加四位数字的字面编号（避免 `docs-static-check.js` 将 Proposed `ADR-` 前缀文件误报为“引用了不存在的 NNNN ADR”），且在同后缀、规范 `ADR-NNNN` 命名内唯一命中 `ADR-003*8-thin-shell-capability-adapter.md`；对 `ADR-003*9-*` 等同后缀及编号 0030–0037 的同前缀负例必须 exit 1。它不保证对任意非规范文件名（如多余数字/字符）全域单文件独占，文档不得作此声称；若未来要消除该受限模式，须走 Spec 修订并由检查器支持 `ADR-` 前缀精确引用。**实时守卫接线**：主契约仅绑定 Phase 0；S0 预置（§6.4）冻结并落地 `lib/contract-binding.js` 与 `pr.js`/`pre-review-check.js`/`todo.js`/`check.js`/`review.js` 的唯一 scope contract 选择，使 S1–S6 的 live `pr create --write-scope`、`pre-review --l0-only`、`todo`/`check` 自动读取对应 `slices/Sn-contract.md`，不依赖人工 `check-subset`；主契约永远只接受 Phase 0 文档范围而拒绝实现路径；切片锚点下 live 守卫必须启用严格模式（S0 在 `lib/write-scope-guard.js` 增加严格参数/入口，使 `buildCheckVerdict` 禁用全部隐式放行：不得自动加入 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由 `ADR-NNNN` token 派生的 ADR 放行或由 `04-contract.md` 变化触发的 PRD/Design 放行），仅接受所选锚点显式 token，越界（含 `04-contract.md`、`05-evidence.md`、PRD、Design、其它切片锚点/文件）一律 exit 1。七个独立锚点 `specs/features/thin-shell-capability-adapter/slices/S0-contract.md` 与 `S1-contract.md`…`S6-contract.md` 各只含该行精确 token；切片 PR 必须用自身锚点执行 `check-subset` 并在 PR 正文声明自身范围，不得用主契约合并各行或跨切片混用（任何 `Si ∪ Sj`（`i ≠ j`）或“Phase 0 文档 + 任一实现路径”的声明必须 exit 1）；显式共享 token（`slimming-baseline.json`、S0 与 S3/S4/S5 的接线文件、`05-evidence.md`）的归属与有序写权以 §6.2 共享表为准，除表列项外不存在其它重叠。

## 1. 结构化 Requirement

### 1.1 产品需求（权威定义在主 PRD）

- `REQ-THIN-SHELL-1`：六条不变量与薄壳永久职责；核心能力优先委托原生。
- `REQ-CAPABILITY-NEGOTIATION-1`：A1 目录发现 + 三层探针执行契约；裁决表；原生不兼容阻断且禁止 polyfill 覆盖；旧版回退；不重试；`resolution` 可观测；缓存指纹；不新增能力注册表/私有版本号。
- `REQ-POLYFILL-CARRIER-1`：B1 `lib/polyfills/<id>/` manifest + 对等测试 + `retire_when`；delete-first 目标；无损退役；不建第二注册表。
- `REQ-GOVERNANCE-PACK-1`：C1 通用治理引擎 + 仓库 pack；外部仓通用离线 L0/L1；源码 checkout 保留 v1.2.4 D6；pack 信任边界；统一 registry 解析；原生委托。

### 1.2 既有产品需求锚点（保持不弱化）

- 能力/权威/失败语义：`REQ-CAPABILITY-1`、`REQ-AUTHORITY-1`、`REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`。
- 打包/初始化/命令协议：`REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-INIT-2`、`REQ-PRE-1`、`REQ-AVAIL-1`、`REQ-L0-PROTOCOL-1`、`REQ-STATUS-NEXT-1`、`REQ-ENV-1`、`REQ-ENV-2`、`REQ-ENV-3`。
- 评审/PR/证据/质量：`REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-REVIEW-3`、`REQ-REVIEW-4`、`REQ-REVIEW-5`、`REQ-REVIEW-6`、`REQ-REVIEW-VERDICT-1`、`REQ-PR-TOPIC-1`、`REQ-PR-BODY-1`、`REQ-QUALITY-1`、`REQ-QUALITY-2`、`REQ-QUALITY-3`、`REQ-QUALITY-4`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`。
- 文档/ADR/精简/多 PR：`REQ-DOC-TIER-1`、`REQ-ADR-REF-1`、`REQ-ADR-LIFECYCLE-1`、`REQ-DOCS-DELIVERY-1`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1`、`REQ-FEATURE-MULTI-PR-1`、`REQ-FEATURE-REQUIREMENT-1`、`REQ-FEATURE-AC-1`、`REQ-CONTRACT-LOCK-1`、`REQ-LEASE-1`、`REQ-TODO-SYNC-1`、`REQ-GOAL-1`、`REQ-NATIVE-1`。

### 1.3 技术需求（本契约补充）

- `TR-REGISTRY-1`：Node 单一 registry/路径解析真相源；无 `<repo>/.loopx/registry.json` 默认；显式 `LOOPX_REGISTRY` 优先；无法解析 fail-closed；linked worktree 主 checkout canonical 绑定；不创建第二份 registry。
- `TR-CAPABILITY-RESOLUTION-1`：目录发现（经唯一 `lib/adapters/loopx.js`）与三层探针执行契约组合裁决；输出机器可读 `resolution`；缓存键含二进制路径/版本、目录摘要、协议 schema 集合、探针版本。
- `TR-POLYFILL-1`：`wf_polyfill_manifest_v0` + `wf_polyfill_retire_when_v0` 机器契约；同一能力单一生效实现；golden 对等归一化零差异；退役 delete-first。
- `TR-PACK-1`：通用治理引擎 + 仓库 pack 边界与 fail-closed 加载；外部仓通用离线 L0/L1 且 `not_applicable` 有理由、不伪造 PASS；源码 checkout 安装态保留 D6。
- `TR-SEMANTIC-SPLIT-1`：巨型模块仅按职责语义拆分，不按行数裁剪行为，不弱化任何安全/治理断言。

## 2. AC 矩阵

| AC | Story / 切片 | 关联 Requirement | 可观测验收标准 |
|---|---|---|---|
| AC-P0-1 | Phase 0（前置；Story-S1..S6 均依赖） | `REQ-THIN-SHELL-1`、`REQ-DOC-TIER-1`、`REQ-ADR-REF-1` | `origin/main...HEAD` 仅含 `docs/**` 与 `specs/**` Markdown（1 个 Proposed ADR + ADR README 登记 + PRD/Design 更新 + 6 个 capsule 文件 + 7 个 `slices/S0..S6-contract.md` 锚点，共 17 文件）；`package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/` 零变更；无主机绝对路径、无编造版本号/日期、未触碰真实/global registry 或 live `.runtime/`、未运行实际 `approve contract`/`release-approve`/未授权 `merge` |
| AC-P0-2 | Phase 0（前置） | `REQ-DOC-TIER-1`、`REQ-ADR-REF-1`、`REQ-CONTRACT-LOCK-1`、`REQ-FAILCLOSED-1` | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` 通过（`docs_only: true`，ADR 元数据 `Proposed` + 合法日期、README 登记、相对链接/ADR 编号/REQ 引用/Markdown 围栏注释表格全过）；`contract-spec verify --contract 04-contract.md --stories 03-stories.md` 通过（识别 `Story-S1`..`Story-S6` 均列于本矩阵、结构化 Requirement 存在、`allowed_write_scopes_declared: true` 且 `allowed_write_scopes` 恰为 Phase 0 上述 17 个显式文档 token、非并集、无实现/回执通配）；`slices/S0-contract.md` 与 `S1-contract.md`..`S6-contract.md` 各自 `contract-spec verify` 通过；`contract-spec write-scopes` 主契约输出 17 token、每个锚点输出与 §6.1 对应行逐 token 一致（S0 9、S1 13、S2 12、S3 52、S4 33、S5 31、S6 27）；契约 §6.4 明确 S0 为切片锚点落地严格模式（禁用隐式 allowlist）且 S0 锚点含 `lib/write-scope-guard.js`，Phase 0 不修改生产代码、不把当前 `check-branch` 行为声称为严格模式已实现；`write-scope-guard check-subset` 对主契约 Phase 0 17 token（含受限 ADR 模式仅命中 0038、`ADR-003*9` 同后缀负例 exit 1）与每个锚点自身范围正例退出 0，对主契约叠加任一实现路径及对每个锚点叠加任意其它切片范围（全部有序跨片组合 `Si ∪ Sj`，`i ≠ j`）负例退出 1、未列入范围负例退出 1；ADR 文件未占用 Active 12/12 命名配额；PRD 4 条新增 Proposed 条目与 Design 第 14 节明确标记未实现 |
| AC-P0-3 | Phase 0（前置） | `REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-SLIMMING-1` | 干净工作树 exact HEAD 上 `git diff --check` 退出 0、`npm run lint` 与 `./bin/loopx-flow pre-review --l0-only --json` 通过；相关文档/契约/守卫单测通过；`05-evidence.md` 记录真实命令、退出码、观察输出、HEAD、契约 SHA 与边界 diff；不伪造 LoopX change-quality 收据；环境 doctor 事实（含 `todo.user_gate` BLOCK 与 LoopX 版本差异）如实披露；PR 正文 `PR Declared Slice Scope` 声明 Phase 0 主契约的 17 个文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他））（与主契约逐 token 一致且等于实际 diff，不含实现或回执路径，不冒称已实现 S1–S6 范围） |
| AC-S1-1 | `Story-S1` — registry 解析统一 | `REQ-GOVERNANCE-PACK-1`、`REQ-FAILCLOSED-1`、`REQ-AUTHORITY-1`、`TR-REGISTRY-1` | `runtime.js` 与 `lib/paths.sh` 不再默认 `<repo>/.loopx/registry.json`；显式 `LOOPX_REGISTRY` 优先、无效/无法解析 fail-closed 并给修复命令；遵守 LoopX 运行时/全局解析且不创建本地 registry；本地残留只诊断不自动写/删；决策矩阵测试证明不触碰真实/global registry；真实外部仓旅程不产生 `<repo>/.loopx/registry.json` |
| AC-S1-2 | `Story-S1` — 路径解析收敛 | `REQ-GOVERNANCE-PACK-1`、`REQ-ENV-1`、`REQ-ENV-2`、`REQ-ENV-3`、`REQ-PACKAGING-1`、`TR-REGISTRY-1` | linked worktree 通过 `git-common-dir` 绑定主 checkout canonical registry 的既有行为保持且有测试；`lib/paths.sh` 收缩为调用 Node 解析器的最小薄壳且无第二套默认/兼容判断；S1 导出可复用 Node 解析器供 S3 复用，且 S1 不修改 `scripts/preflight-check.sh`（该文件唯一归 S3，删除 `resolve_loopx_bin`/复用断言由 AC-S3-2 承接）；`workflow-init.sh` 与 git hook source 行为保持；既有 registry/worktree/env/shell/packaging 测试全绿 |
| AC-S1-3 | `Story-S1` — delete-first 与验证 | `REQ-SLIMMING-1`、`REQ-PACKAGING-1`、`REQ-THIN-SHELL-1` | 旧本地默认分支与 shell 重复解析/版本判断在同 PR 删除且无死引用（`preflight-check.sh` 的 `resolve_loopx_bin` 删除归 S3 的 AC-S3-2）；新增 `tests/unit/thin-shell/s1/**` 决策矩阵/离线/fail-closed 测试；改代码前 clean tree `loopx-flow doctor`、提交前 clean tree `npm run verify` 通过；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行（不抬高既有阈值）；未修改冻结 `00`–`04` 或扩大写范围 |
| AC-S2-1 | `Story-S2` — 目录发现 + 探针 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-CAPABILITY-1`、`REQ-AUTHORITY-1`、`TR-CAPABILITY-RESOLUTION-1` | 仅经 `lib/adapters/loopx.js` 读取并校验 `capability list/show --format json` 目录/详情 schema；既有三层探针（签名、schema 白名单、payload 契约/版本软提示）仍为执行契约权威；严格实现 §7.0 14 行权威 A1 表与 §7.2 `status_floor` 枚举：显式区分 `status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性；目录可用时已声明能力在 status 达 floor（含 manifest floor=experimental 且 capability status=experimental 的组合）、已启用（`default_enabled: true` 或 `default_enabled: false/未知` + 显式启用证据）、`provider_state.ready: true`、探针通过 → `native`（即使 polyfill 开关开启）；已声明但 `provider_state.ready: false/缺失/未知` → `blocked`（不得当缺失/polyfill/不重试）；已声明但 `default_enabled: false/未知` 且无显式启用证据 → `blocked`（不得当 native/缺失/polyfill）；协议/签名/payload 不兼容、status 低于 floor、status 枚举外/未知 → `blocked`（不自动重试）；manifest `status_floor` 缺失/枚举外 → manifest fail-closed；目标能力未确认的 `capability_id: null`+`protocols: []`+`must_be_declared: true` 按 §7.0 未确认目标行独立裁决：`switch` 生效开启且本地自检通过 → `polyfill` 并披露 target 未确认/禁原生委派/`retire_when` false，否则必需 `blocked`/可选 `WARN`，不得误判为目录明确缺失或 `native`；仅明确缺失或目标协议明确未声明才按 polyfill 开关与自检裁决；旧版 2.3.0 无目录必须先跑旧探针四组合（兼容→`native` 含开关开启、不兼容→`blocked` 禁止 polyfill、仅明确缺失按开关、探针失败/未知→`blocked`）；未知目录 schema 不判为缺失；不因目录缺失新增阻断或弱化既有 BLOCK/WARN 分级 |
| AC-S2-2 | `Story-S2` — fail-closed 与 polyfill 契约 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`、`TR-POLYFILL-1` | 原生存在但协议/签名/payload 不兼容、provider 未就绪或默认关闭且无显式启用证据 → `blocked` 且任何 polyfill 开关均不得接管；原生执行失败不自动回退重试 polyfill；原生明确缺失/未声明目标协议且 polyfill 开启且自检通过 → `polyfill` 并输出 `{impl,target_native,reason,retire_when}`；否则必需 `blocked`/可选 WARN；按 §7.2 唯一 `wf_polyfill_manifest_v0` 实现校验（`protocols[{id,schema_version}]`、`switch{kind,name,default}`、`impl{entry,owned_paths}`、`replay_fixtures[]`、`status_floor` 枚举 `experimental` < `compatibility-facade` < `active-preview`，枚举外 fail-closed；`target_native.capability_id` 确认能力时必须是目录/探针可验证的非空字符串，能力未确认时唯一合法形态为 JSON `null` 且同时 `protocols: []`、`must_be_declared: true`，禁止空串/猜测/占位字符串，未确认能力禁止原生委派且 `retire_when` 恒 false；validator fixture 接受唯一 null 形态并拒绝伪造 ID/空串/null 配非空 protocols 或缺 `must_be_declared`；未确认目标解析覆盖默认开关开启+本地自检通过→`polyfill` 披露未确认、关闭开关/自检失败/未知→必需 `blocked`/可选 `WARN`，且永不误判目录明确缺失/native）；§7.3 `retire_when` 求值基础、`must_be_declared` 生效、原生未声明协议时条件必为 false；同一 fixture 驱动跨文档示例一致性测试（`04-contract.md`/ADR/Design/01/02/03 同形）；不新增私有能力版本体系 |
| AC-S2-3 | `Story-S2` — 可观测与回归 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-STATUS-NEXT-1`、`REQ-PRE-1`、`REQ-ENV-1`、`TR-CAPABILITY-RESOLUTION-1` | `doctor`、`status --next --format json`、`pre-review --json`（消费方最迟 S3 接入）输出 `resolution`/能力解析清单、理由与修复命令；缓存键含 LoopX 真实二进制路径/版本、目录摘要、协议 schema 集合、探针版本，任一变化失效且命中不改变裁决；既有 capability/probe/gate-dispatch/env/status tests 与新增 `tests/unit/thin-shell/s2/**` 全绿；clean tree `npm run verify` 通过；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行（不抬高既有阈值）；未修改冻结 `00`–`04` 与 `05-evidence.md` |
| AC-S3-1 | `Story-S3` — 通用引擎 + 仓 pack | `REQ-GOVERNANCE-PACK-1`、`REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`TR-PACK-1` | `lib/governance/**` 通用引擎与 `lib/packs`（schema/index/generic/loopx-workflow）落地；`isLoopxWorkflowSourceTree` 仅作默认 pack 选择器；通用引擎与外部仓默认路径无 `docs/prd/loopx-workflow.md` 等源码仓硬编码规则/技能清单；pack 加载 fail-closed、仅执行显式启用且受控声明/仓内规则、不静默执行未声明任意代码、不绕过 Gate/审批/写范围/安全断言；`arch-guard` 边界与单批准权威更新守护 |
| AC-S3-2 | `Story-S3` — 外部离线面 + D6 + 空壳删除 | `REQ-GOVERNANCE-PACK-1`、`REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-INIT-2`、`REQ-PRE-1`、`REQ-L0-PROTOCOL-1`、`REQ-SKILL-READY-1` | 外部仓零配置获得有意义的通用离线 L0/L1（含 provenance），不适用节点标 `not_applicable` 及理由且绝不伪造 PASS；`loopx-workflow` 源码 checkout 安装态仍执行 v1.2.4 D6 完整严格治理（ADR 索引/引用/状态漂移、治理不变量、VerifyTree 对齐/孤儿、包元数据、用户文档、L0 棘轮、单批准权威及安全测试）；`preflight-check.sh` 删除自带 `resolve_loopx_bin` 并复用 S1 导出 Node 解析器，核心技能清单由 pack 提供；`acceptance-tree.js`/`acceptable-tree.js` 及全部引用/节点/兼容 require/测试引用 delete-first 删除且无死引用 |
| AC-S3-3 | `Story-S3` — P1/P2/P5/P6 与原生委托 | `REQ-POLYFILL-CARRIER-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-PR-TOPIC-1`、`REQ-QUALITY-1`、`REQ-THIN-SHELL-1`、`TR-POLYFILL-1` | `lib/polyfills/verify-tree/**`、`lib/polyfills/write-scope/**`、`lib/polyfills/workflow-docs-spec/**`、`lib/polyfills/repo-guards/**` 各自具备唯一 schema manifest、实现、对等 golden 测试、开关、`retire_when` 与 `resolution`；目标原生 capability 未确认时必须用 `capability_id: null`、`protocols: []`、`must_be_declared: true` 且条件 false，禁止原生委派；对等测试 native/polyfill 归一化 verdict/receipt/错误码/退出码/声明副作用零差异且不双写；`repo-guards` 仅在原生 `anti-entropy-governance` 等能力按 §7.0 满足声明门槛（含显式 floor 达门槛、已启用、provider ready、探针通过）时委托 delete-first/退役子集，否则显式声明 polyfill 或阻断，不伪造原生结论；`retire_when` true/false 分支与“先对等、后删除、再无 LoopX 运行”真实退役演练测试通过：以既有不可变测试基线 B（含实现/fixtures 的祖先提交）为基准，回执提交 R 写入引用 B 的 §7.5 回执（不含自身哈希），删除提交 D 校验 B 祖先关系、R 保留字节/摘要、`manifest_digest`/`fixtures_digest`/`protocol_fingerprint` 对 B 重算匹配与 `git diff R..D` 完整 delete-first（目标目录/`impl.owned_paths`/专属测试/回放夹具必须为预期 `D`；允许显式白名单 `M` 且每个 `M` 路径必须同时属于 Story-S3 锚点 `Allowed Write Scope`：仅 `slimming-baseline.json`（仅按 §4.2 清理/下调自有已删除或修改模块行，不抬高既有阈值）与 R 树字面引用该 polyfill 的既有 dispatcher/caller/import/export/test cleanup（仅删除/改指该 polyfill 引用，不得新增实现/文件/shim/第二实现）；不允许在 D 修改 `05-evidence.md`、`docs/adr/*.md`、`docs/design/loopx-workflow-design.md` 或任何 S3 锚点外路径；拒绝任何新增 `A`/未知或锚点外 `M`/白名单外变更；白名单 `M` 与未知文件负例均由临时仓回归覆盖），后续验证提交 E 写入 `wf_polyfill_deletion_verification_v0` 绑定 R/D 提交与 D tree/diff 摘要，证明 D 零活引用且不在 D HEAD 重算已删套件；P1/P2 回执 `offline_value_check.required: true` 且 E 验证回执记录在 D tree/commit 上实跑的无 LoopX 安装态旅程 `no_loopx_installed_package_journey: "pass"`（通用引擎/pack 仍提供离线 L0/L1 与 fail-closed 写范围守卫），否则禁止退役 |
| AC-S3-4 | `Story-S3` — 回归与验证 | `REQ-QUALITY-1`、`REQ-SLIMMING-1`、`REQ-FAILCLOSED-1` | 既有治理/ADR/VerifyTree/pre-review/写范围/docs-static/packaging-slice2 等测试更新后全绿；新增 `tests/unit/thin-shell/s3/**` 与 `tests/unit/polyfills/{verify-tree,write-scope,workflow-docs-spec,repo-guards}-*.test.js`；`tests/unit/baseline-hygiene-guards.test.js` 的 `makeSandbox` 同步更新为复制规范 `lib/packs/loopx-workflow/tools/lint-runner.js` 实现及必要依赖（或受控链接真实 pack 实现，禁止复制第二实现），旧薄委托在 sandbox 内可执行且全部负向 mutation 断言仍失败；`node scripts/run-unit-tests.mjs tests/unit/baseline-hygiene-guards.test.js` 全绿；clean tree `npm run verify` 通过；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行（新增模块手动登记、删除/下调自有行、不抬高既有阈值）；严格模式负例与 S3 分支仅可改自身锚点内路径的回归通过（S3 分支改 `04-contract.md`/`05-evidence.md`/PRD/Design/其它锚点 exit 1）；未削弱既有安全/治理断言，未修改冻结 `00`–`04`/`05-evidence.md` |
| AC-S4-1 | `Story-S4` — 双轨 delete-first | `REQ-POLYFILL-CARRIER-1`、`REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-REVIEW-3`、`REQ-REVIEW-4`、`TR-SEMANTIC-SPLIT-1` | 引用图审计留档；`authentic-review.js` 遗留同步模型审查路径及专属 `pipeline-steps/state-kernel/model-runner/bundled-runner/prompt-builder` 等模块（以引用图复核）同 PR 删除且无死引用/空壳 shim/第二调度器；共享支撑仅保留并登记于 P7 `owned_paths`；PR 正文生成迁至既有 `lib/pr/body-generator.js`/`lib/review/pr-body.js` 且六问/矩阵/切片声明输出不回退；`skills/code-review/scripts/authentic-review.js` 删除或改为薄委托 |
| AC-S4-2 | `Story-S4` — 单一宿主委派 | `REQ-REVIEW-5`、`REQ-REVIEW-6`、`REQ-REVIEW-VERDICT-1`、`REQ-FAILCLOSED-1`、`REQ-AUTHORITY-1` | `review`/`respond`/`pr` 仅保留单一宿主委派路径，无同步回退分支或原生失败后重试；宿主能力不可用时按 S2 裁决 fail-closed，仅可选能力才显式 WARN；结果归一化、verify-fixes、fast-path 保护、Mode A 正式评审切换、delivery review merge lock、单批准权威、PR 主题冲突与正文生成既有语义测试全绿回退 |
| AC-S4-3 | `Story-S4` — P7/P3/P4 与验证 | `REQ-POLYFILL-CARRIER-1`、`REQ-PR-TOPIC-1`、`REQ-PR-BODY-1`、`REQ-THIN-SHELL-1`、`TR-POLYFILL-1` | `lib/polyfills/{host-review,topic-conflict,prestart-dedupe}/` 具备 manifest/对等 golden/开关/`retire_when`/`resolution`；目标原生 capability 未确认时唯一形态为 `capability_id: null`、`protocols: []`、`must_be_declared: true` 且禁止原生委派/条件 false；目标原生协议（含 `loopx_topic_v2` 若原生未声明）未声明时 `must_be_declared: true` 且不伪造协议名；P4 只读、非阻断、不写任何状态；对等零差异不双写；既有评审/PR/respond 测试与新增 `tests/unit/thin-shell/s4/**`、`tests/unit/polyfills/{host-review,topic-conflict,prestart-dedupe}-*.test.js` 全绿；P7/P3/P4 的 D 退役删除与伴随清理仅由 S4 在本切片锚点内执行（白名单 `M` 仅锚点内 baseline 与引用清理，禁止 `05-evidence.md`/ADR/Design/锚点外路径）；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行（不抬高既有阈值）；clean tree `npm run verify`；未修改冻结 `00`–`04`/`05-evidence.md` |
| AC-S5-1 | `Story-S5` — P8/P9/P10 | `REQ-POLYFILL-CARRIER-1`、`REQ-QUALITY-1`、`REQ-QUALITY-2`、`REQ-QUALITY-3`、`REQ-QUALITY-4`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-FEATURE-MULTI-PR-1`、`TR-POLYFILL-1` | `lib/polyfills/{four-gate-bridge,evidence-builder,feature-lifecycle}/` 具备 manifest/对等 golden/开关/`retire_when`/`resolution`；P8 gate-cache 键包含 S2 协商指纹与原生版本/协议版本、失效重算，不伪造/替代原生严格 change-quality 收据；P9 覆盖六问/验证矩阵/authority sources/`05-evidence` 结构并引用原生 quality 结果；P10 保持 lifecycle 5-state、多 PR 终验/归档/closeout 判定；未声明协议时条件 false |
| AC-S5-2 | `Story-S5` — 原生委托 + 语义拆分 + 验证 | `REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-QUALITY-1`、`REQ-QUALITY-4`、`REQ-SLIMMING-1`、`TR-SEMANTIC-SPLIT-1` | change-quality/pr-review/goal-acceptance/goal.lifecycle 仅在原生 capability/protocol 按 §7.0 全部条件满足（已声明、status 有效且达显式 floor（含 floor=experimental+status=experimental）、已启用/显式启用证据成立、provider_state.ready=true、探针通过）时委托，否则走声明式 polyfill/薄壳并在 `resolution` 披露（默认关闭无显式启用或 provider 未就绪一律 blocked，不视为缺失）；决策矩阵测试覆盖完整 §7.0 14 行交叉组合含 experimental + 显式启用 + ready + 探针通过 = native、declared + provider 未就绪 = blocked 与未确认目标 null 四分支（开关开/关 × 自检通过/失败 × 必需/可选）；`check/gate-cache/quality-ingest/evidence-builder/feature-closeout/pr-program/merge/auth-gate` 按语义拆分保持 ADR 边界、单批准权威、arch-guard 与既有语义（`auth-gate.js`/`merge.js` 保留旧分支保护脚本调用兼容性，由 AC-S6-2 验证）；既有证据/gate/program/closeout/merge/auth-gate 测试与新增 `tests/unit/thin-shell/s5/**`、polyfill 测试全绿；P8/P9/P10 的 D 退役删除与伴随清理仅由 S5 在本切片锚点内执行（白名单 `M` 仅锚点内 baseline 与引用清理，禁止 `05-evidence.md`/ADR/Design/锚点外路径）；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行（不抬高既有阈值）；clean tree `npm run verify`；未修改冻结 `00`–`04`/`05-evidence.md` |
| AC-S6-1 | `Story-S6` — 源码工具归位 + 包面 + D6 | `REQ-GOVERNANCE-PACK-1`、`REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-THIN-SHELL-1`、`REQ-SLIMMING-1` | 工具迁移归属唯一且完整：S3 已迁入 `lib/packs/loopx-workflow/tools/lint-runner.js`、`docs-static-check.js`、`l0-ratchet.js`；S6 迁入 `lib/packs/loopx-workflow/tools/prove-surface.js`、`prove-freshness.js`、`blind-review.js`、`branch-protection.js`、`setup-branch-protection.sh`；所有旧路径（`scripts/lint-runner.js`、`scripts/docs-static-check.js`、`scripts/l0-ratchet.js`、`scripts/setup-branch-protection.sh`、`scripts/branch-protection.js`、`scripts/prove-freshness.js`、`lib/workflows/prove-surface.js`、`lib/eval/blind-review.js`）仅保留无业务逻辑的薄委托入口（调用同一 pack 实现，无第二实现），所属切片 owner 与调用方/CI/测试逐项列于 §6.3 且全部兼容；`package.json` `files`/元数据符合单 npm 包、零运行时依赖、无遥测/隐藏泄露、`bin/loopx-flow` 兼容；源码 checkout 通过已安装 CLI 保持 D6 完整严格治理；外部仓默认路径不运行源码仓专属工具；`slimming-baseline.json` 由 S0–S5 按 §4.2 有限更新自身锚点内模块行（不抬高既有阈值），S6 最终审计/校正写回并保证最终 delete-first/语义拆分基线只降不升且不弱化守卫；不执行版本号变更/发布/合入 |
| AC-S6-2 | `Story-S6` — 真实 tarball 旅程与回归 | `REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-INIT-2`、`REQ-PRE-1`、`REQ-STATUS-NEXT-1`、`REQ-QUALITY-1` | 真实 `npm pack` 外部仓离线旅程：init/升级/通用 L0/L1/doctor/只读 status 正常、不产生 `.loopx/registry.json`、不执行源码仓专属工具；源码 checkout 安装态完整严格治理旅程全绿；tarball 文件清单/边界/隐藏文件审计通过；§6.3 全部旧路径/调用方/CI/测试兼容回归（含 `auth-gate`/`merge` 分支保护检查、`doctor` 脚本哈希、`.github/workflows/proof-freshness.yml` Proof CI、`skills/verification-harness/scripts/prove-cli-surface.js`、`scripts/agent-context-eval.mjs`、packaging/verification-harness 测试与 `git diff --check`）全绿；packaging-install-e2e、workflow、copy-workflow-runtime、slimming 守卫等既有测试与新增 `tests/unit/thin-shell/s6/**` 全绿；clean tree `npm run verify` 通过 |
| AC-S6-3 | `Story-S6` — 最终证据汇总与收口 | `REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-FEATURE-MULTI-PR-1`、`REQ-DOC-TIER-1` | `05-evidence.md` 汇总 Phase 0 与 S1–S6 实测命令/退出码/HEAD、D6 证明、delete-first 引用图审计、P1–P10 最终 manifest/对等/`retire_when` 求值与 §7.5 B→R→D→E 回执链（B 既有测试基线、R 不含自身哈希、D 删除 diff、E 验证回执绑定 R/D/tree/摘要与 P1–P2 无 LoopX 离线旅程 pass；squash 合并后通过持久 `refs/loopx/retirements/<id>/{B,R,D,E}` 恢复原始提交并用 `squash^{tree} == E^{tree}` 绑定、fresh clone 可核验，禁止在 squash 后主线 `git log`/祖先回放 R/D/E）状态、S3 `baseline-hygiene-guards` sandbox 回归、真实 tarball 旅程、六结果语义与未解决/人工介入项；诚实区分 PASS/未验证/不适用，无伪造收据/版本/日期；S6 不删除 `lib/polyfills/**`、不执行 D 删除、不越权编辑未分配切片文件；实际 polyfill D 退役删除与伴随清理仅由所属 S3/S4/S5 切片按 §8.2 在各自锚点内执行；校验冻结 `00`–`04` 未被实现切片修改；未触碰真实/global registry |
| AC-X-1 | 跨切片（`Story-S1`..`Story-S6` 共同） | `REQ-FEATURE-MULTI-PR-1`、`REQ-FEATURE-REQUIREMENT-1`、`REQ-FEATURE-AC-1`、`REQ-THIN-SHELL-1` | 每片从干净 `origin/main` 开独立 PR、独立 Gate2 审批并经 `loopx-flow merge` 合入；主契约只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他））；S0 预置（§6.4）必须在 S1 前合并并冻结实时 scope 选择器与 7 个独立锚点 `slices/S0-contract.md`、`S1`–`S6`；六片各绑定自身锚点 token（机器按单契约文件校验，拒绝跨片混合；S0–S5 对 `slimming-baseline.json` 仅有 §4.2 有限写权且不得抬高既有阈值，S6 负责最终审计/写回；`05-evidence.md` 由 Phase 0 初始创建、仅 S6 最终汇总，S1–S5 不写任何 Phase 0 文档；显式共享写范围与有序写权以 §6.2 表为准）；PR 声明切片范围必须等于其锚点声明范围；冻结 `00`–`04` 不由实现切片修改；delete-first 在同 PR 完成；不新增第二能力注册表或第二状态权威；离线价值面保留 |
| AC-X-2 | 跨切片（`Story-S1`..`Story-S6` 共同） | `REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`REQ-FAILCLOSED-2`、`REQ-GOVERNANCE-PACK-1` | 仅 `lib/adapters/loopx.js` 执行 `loopx`、仅 `lib/adapters/gh.js` 执行 `gh`；workflows 不直接 spawn、不自行 `process.exit()`；pack/polyfill 新目录满足 `arch-guard` 分层与单批准权威；无第二状态权威，本地仅可丢弃运行态受 `.gitignore` 管理块覆盖；不绕过 Gate1/Gate2/批准真实性/写范围守卫；pack 不静默执行未声明代码 |
| AC-X-3 | 跨切片（`Story-S1`..`Story-S6` 共同） | `REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-FAILCLOSED-1` | 不删除/弱化既有安全与治理测试；每片 clean tree `loopx-flow doctor`（改代码前）与 `npm run verify` 通过；真实 tarball/外部仓离线/D6 回归按所属切片验证；原生不兼容/未就绪/未启用阻断且 polyfill 不可覆盖；无损退役按 §7.5 B→R→D→E 回执链“删除前既有基线 B 回执（R）→删除 diff 校验（D，预期删除集 + 显式白名单伴随 `M`，拒绝新增/未知文件）→D-bound 验证与零引用/无 LoopX 旅程（E）→squash 后 `squash^{tree} == E^{tree}` + 持久 refs fresh-clone 核验”执行并永久保留 P1/P2 离线面；无静默降级；六结果语义与证据如实报告，阻塞与未验证项显式披露 |

## 3. Scope

### 3.1 范围内（Phase 0 当前 PR）

- 新增 Proposed ADR 0038 文件（带 `ADR-` 前缀的命名兼容现行 ADR 索引上限）与 `docs/adr/README.md` Proposed 待决区登记。
- 更新 `docs/prd/loopx-workflow.md`：新增 4 条 Proposed 产品要求（`REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`），明确尚未实现。
- 更新 `docs/design/loopx-workflow-design.md`：追加第 14 节薄接入壳与能力自适应架构契约，明确 Phase 0 仅规格。
- 新增 `specs/features/thin-shell-capability-adapter/` 下 6 个文档：`00-INDEX.md`、`01-decisions.md`、`02-prd.md`、`03-stories.md`、`04-contract.md`、`05-evidence.md`。
- 只读研究与本地验证证据记录。

### 3.2 范围外（当前 PR 禁止）

- 任何生产代码、测试、包元数据、脚本、检查器、slimming 基线、`.github/`、`bin/`、`lib/`、`skills/`、`templates/` 修改。
- 移动/重命名既有 ADR、改变 Active ADR 数量配额、修改 `lib/infra/acceptance-rules.js` 或测试断言。
- 实际 Gate1 `approve contract`、Gate2 `release-approve`、`loopx-flow merge`、向 `main` 直接推送或合并 PR。
- 触碰 `~/.loopx/registry.global.json`、live `.runtime/`、或在 worktree 创建第二份 `.loopx/registry.json`。
- 发明未来版本号、发布日期、排期或伪造 LoopX Goal/Todo/quality 收据。

### 3.3 未来实现切片范围摘要

未来实现切片仅在 Gate1 冻结后按 §5 依赖逐片授权；§6 给出单契约文件写范围 glob、显式共享 token 有序写权与 delete-first 目标，AC 矩阵给出验收标准。

## 4. Verification Plan

### 4.1 Phase 0（当前 PR；纯文档）

1. 编辑前/后 baseline：`./bin/loopx-flow doctor`（只读；记录环境版本与已知 `todo.user_gate` BLOCK 事实，不视作 Phase 0 阻断）。
2. 提交后干净工作树（`git status --porcelain` 为空）运行并用 `--json` 保存关键输出：
   - `node scripts/docs-static-check.js --base origin/main --head HEAD --json`：期望 exit 0、`ok: true`、`docs_only: true`，`adr_metadata`/`cross_refs`/`markdown` 均 pass。
   - `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json`：期望 exit 0、`ok: true`、`story_ids` 为 `Story-S1`..`Story-S6`、`allowed_write_scopes_declared: true` 且 `allowed_write_scopes` 恰为 Phase 0 的 17 个文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他）；无目录级/`**` 宽通配、非 S1–S6 并集）。逐锚点 `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=0..6）期望 exit 0。
   - `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/04-contract.md`：期望 exit 0 且输出与主契约 17 个 Phase 0 显式 token 逐 token 一致；逐锚点 `write-scopes --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md` 输出与 §6.1 对应行逐 token 一致（S0 7 / S1 12 / S2 11 / S3 51 / S4 32 / S5 30 / S6 27 token，无跨片混合）。
   - `node lib/write-scope-guard.js check-subset --contract <single-contract> --slice-scopes '<scope>'`：主契约只对 Phase 0 17 token 正例期望 exit 0、对受限 ADR 模式负例 `docs/adr/ADR-003*9-thin-shell-capability-adapter.md` exit 1、对主契约 Phase 0 token 叠加任一实现路径（如 `lib/paths.js`）负例期望 exit 1；每个 `slices/Sn-contract.md`（n=0..6）只对其自身范围正例期望 exit 0，对全部有序跨片组合 `Si ∪ Sj`（`i ≠ j`，含 S1–S6 30/30）及任意未列入路径负例期望 exit 1；不得用一个并集命令代替逐锚点校验。
   - 切片 token 共享核对：解析主契约与七个锚点 `Allowed Write Scope`，计算全部 21 组无序切片对 `Si ∩ Sj`（S0–S6）及主契约与锚点交集，结果必须与 §6.2 共享表逐项一致（`slimming-baseline.json` 在全部 21/21 对共享；S0∩S3=`lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`；S0∩S4=`lib/workflows/pr.js`+`lib/workflows/review.js`；S0∩S5=`lib/workflows/check.js`；主契约仅与 S6 共享 `05-evidence.md`）；对任意有序 `Si ∪ Sj`（42/42）声明负例仍必须 exit 1，共享 token 不授权跨片合并声明。
   - `git diff --check origin/main...HEAD`：期望 exit 0（无尾随空白或 EOF 额外空行）。
   - `npm run lint`：期望 exit 0（含 shell/JS 语法、可执行位、主机路径卫生、边界/密钥泄露、agent-context audit、`arch-guard`、ADR 双向索引、测试 cwd、治理不变量、批准真实性、VerifyTree 漂移、包元数据、用户文档、L0 棘轮）。
   - `node scripts/arch-guard.js`：期望 exit 0。
   - 相关单测（以实际文件存在为准，通过项目单测运行器执行）：`docs-static-check.test.js`、`adr-status-drift.test.js`、`governance-invariants-lint.test.js`、`pre-review-check.test.js`、`write-scope-guard.test.js`、`adr-0030-m1-contract-gate1.test.js`、`slimming-wave0-guardrails.test.js`。
   - `npm run typecheck` / `npm run build`（若纯文档不改变代码仍用于确认基线健康，如实记录）。
   - `./bin/loopx-flow pre-review --l0-only --json`：期望 exit 0 或按 L0 协议无阻断（如实记录命令输出；不伪造 Pass）。
3. 边界检查：`git diff --name-only origin/main...HEAD` 仅 17 个 docs/specs Markdown（1 ADR + README + PRD + Design + 6 capsule + 7 slice anchors（S0–S6））；`git status --porcelain` 为空；主契约 17 token 为精确路径（无 `specs/features/thin-shell-capability-adapter/**` 通配，不覆盖实现/回执/后续切片文件）；检查改动文件无主机绝对路径（用户主目录绝对路径前缀）命中；PR 正文 `PR Declared Slice Scope` 声明主契约 17 token（与实际 diff 一致，不冒称已实现 S1–S6 范围）且与 §3.1 一致。
4. 证据与冻结：`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 记录契约 SHA；不执行写入型 `approve contract`/`release-approve`/`merge`；只读 `--prepare` 若执行须隔离临时目录并在 `05-evidence.md` 记录实际结果，否则如实记录未执行及原因。

### 4.2 实现切片通用验证（S1–S6）

- 改代码前在干净 worktree 运行 `./bin/loopx-flow doctor`；提交前在干净树运行 `npm run verify`（含 `lint`/`typecheck`/`build`/单测/E2E 或等价项目脚本按 `package.json` 实际定义）；所有测试使用临时目录/隔离 `LOOPX_TMP_DIR`/测试 registry，绝不触碰真实/global registry。
- 每片新增测试位于 §6 分配的专属目录/文件；新增实现文件不跨片混用；显式共享文件仅按 §6.2 有序写权由对应切片在其 PR 内修改；行为变更先同步 PRD/Design（本 Phase 0 已将契约标记 Proposed，若需改变语义则另开 Spec 修订 PR 重过 Gate1，切片 PR 不修改冻结 `00`–`04`/ADR/Design）。
- 每个改动 `lib/**`/`scripts/**`/`bin/loopx-flow` 的切片（S0–S5）必须在自身 PR 按有限写权处理 `slimming-baseline.json`：`scripts/l0-ratchet.js` 会对未登记的新生产模块报“新增生产模块未登记基线”，并在存在该违规时拒绝 `--update`，故新增生产模块须由所属切片手动补登记自身模块行（按实际模块路径/`lines`/`top_level`/`functions` 指标），删除/重构时只删除或下调自己的过期/缩小行；不得提高任何既有行阈值、不得改动其它切片模块行、不得弱化守卫/豁免，不得借机修改 ratchet 规则或基线版本/wave 语义；如运行 `--update` 必须审阅 diff 仅含自身锚点内合法模块行变动。每次编辑后运行 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify` 证明 L0 棘轮通过；S6 最后合并后做最终审计/校正写回。
- 切片锚点范围校验必须经 S0 落地的严格模式（禁用隐式 allowlist）；切片回归须覆盖自身锚点正例与锚点外负例（`04-contract.md`、`05-evidence.md`、PRD、Design、ADR、其它切片锚点/文件均 exit 1；合法自身路径 exit 0）。
- 对外/离线行为变更须跑真实 `npm pack` 外部仓旅程与源码 checkout 安装态 D6 回归（S1/S3/S6 至少覆盖各自改动的路径，S6 做全量旅程）。
- 验收证据写入 PR 正文与切片测试输出；最终由 S6 汇总至 `05-evidence.md`；六结果语义如实报告（`SUCCESS`/`FAILED`/`BLOCKED`/`PARTIAL`/`NEEDS_HUMAN`/`NOT_VERIFIED` 仅按实际命令与门禁事实分类）。

### 4.3 各切片专项验证矩阵

| 切片 | 专项验证 |
|---|---|
| `S0`（Pre-S1 集成预置，非 Story） | 真实临时仓库回归 `pr create --write-scope lib/paths.js`（S1 分支接受；主契约/`spec_anchor`/`full` 拒绝实现路径；S1 分支传 `lib/adapters/loopx.js` 拒绝）、`pre-review --l0-only --json`（S1 分支读取 S1 锚点，跨片/主分支实现路径拒绝）、`todo claim/done` 与 `check` 经共享 selector 选择 S1 锚点且不被主契约误拒；分支/PR meta/explicit flags 身份冲突与缺失锚点 fail-closed；主契约与切片不 union；无人工 `check-subset` 替代；严格模式负例（S3 分支修改 `04-contract.md`、`05-evidence.md`、PRD、Design、ADR、`slices/S6-contract.md` 均 exit 1；S3 合法路径 exit 0；禁用 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、ADR 自动推导放行与含 `04-contract.md` 触发的 PRD/Design 放行）；`slimming-baseline.json` 仅显式登记/删除/收紧本片自有模块并运行 `node scripts/l0-ratchet.js` 验证；clean `npm run verify` |
| `Story-S1` | registry 决策矩阵（显式优先、运行时/全局解析、无效 fail-closed、本地残留诊断、worktree canonical）；`paths.sh` 薄包装与 S1 导出可复用 Node 解析器（S1 不修改 `preflight-check.sh`，其删除 `resolve_loopx_bin`/复用验证归 S3）；不创建本地 `.loopx/registry.json`；shell/env/packaging slice1 回归；`slimming-baseline.json` 仅显式登记/删除/收紧本片自有模块（新增生产模块未登记时 `scripts/l0-ratchet.js` 报错，`--update` 不能自动登记，须按 §4.2 手工登记），运行 `node scripts/l0-ratchet.js` 验证，不得提高既有阈值或改写他片行；clean tree `npm run verify` |
| `Story-S2` | §7.0 14 行权威 A1 全维度交叉矩阵（`experimental`/`compatibility-facade`/`active-preview`/status 枚举外 × `default_enabled` true/false × 显式启用证据 true/false × `provider_state.ready` true/false × 探针 pass/fail，断言 `experimental` floor + 显式启用 + ready + pass = `native`、declared + provider false = `blocked`、default-off 无显式启用 = `blocked`；未确认目标 `capability_id: null`+`protocols: []`+`must_be_declared: true` 四分支：默认开关开启+本地自检通过→`polyfill` 并披露 `target_native_unconfirmed: true`/禁原生委派/`retire_when` false，开关关闭→必需 `blocked`/可选 `WARN`，自检失败或未知→必需 `blocked`/可选 `WARN`，且永不误判为目录明确缺失或 `native`）；native 永远优先、原生不兼容 `blocked` 且不可被 polyfill 覆盖、缺失+开关开/关、可选 WARN、manifest `status_floor` 缺失/枚举外 fail-closed、旧版 2.3.0 无目录 × 探针兼容/不兼容 × polyfill 开/关四组合、未知 schema/探针失败不判缺失 fail-closed、原生失败不重试；`resolution` JSON 契约；缓存指纹与失效；§7.2 唯一 manifest schema（含 `protocols[{id,schema_version}]`/`switch{kind,name,default}`/`impl{entry,owned_paths}`、`capability_id` 确认非空字符串 vs 唯一未确认 `null` + 空 `protocols` + `must_be_declared:true` 形态、validator 接受唯一 null 并拒绝伪造 ID/空串/null 配非空协议/缺 flag）；`retire_when` 求值基础（未确认/null 能力与未声明协议恒 false）；跨文档 manifest fixture 一致性；`slimming-baseline.json` 仅显式登记/删除/收紧本片自有模块并运行 `node scripts/l0-ratchet.js` 验证，不得提高既有阈值或改写他片行；clean `npm run verify` |
| `Story-S3` | 通用引擎/pack 选择/信任边界 fail-closed；外部仓零配置通用 L0/L1 + `not_applicable` 不伪造 PASS；D6 完整严格治理回归；空壳删除引用图检查；P1/P2/P5/P6 对等 golden 零差异不双写与 `retire_when` false/true；`tests/unit/baseline-hygiene-guards.test.js` `makeSandbox` 复制规范 pack lint-runner 实现及必要依赖（或受控链接，无第二实现），`node scripts/run-unit-tests.mjs tests/unit/baseline-hygiene-guards.test.js` 通过且负向 mutation 断言仍失败；严格模式回归保留 S0 §6.4 selector 接线，S3 分支修改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/其它切片锚点均 exit 1、S3 合法自身 token 路径 exit 0；§7.5 B→R→D→E 临时 Git 仓库退役演练（B 既有测试基线 → R 回执引用 B 不含自身哈希 → D 删除提交校验祖先/字节/摘要/diff 完整 delete-first：目标目录/`impl.owned_paths`/专属测试/回放夹具全部预期 `D`，测试通过修改 baseline 与保留 dispatcher 分支为白名单 `M`、未知新增 `A`/未知 `M`/未删除 `owned_paths`/新增第二实现或 compat shim 负例拒绝；白名单 `M` 仅限本锚点内路径及 `slimming-baseline.json` 本片自有模块行，修改 `05-evidence.md`/ADR/Design/锚点外路径负例 exit 1；E 验证提交写入 `wf_polyfill_deletion_verification_v0` 绑定 B/R/D/tree/diff 摘要且 D 零引用；另构造 squash merge 后 fresh clone：push/fetch `refs/loopx/retirements/<id>/{B,R,D,E}`，在主线定位 squash commit S 并校验 `S^{tree} == E^{tree}` 与回执字节，绝不要求 squash 后主线 `git log`/`merge-base` 回放 R/D/E；断言无自哈希/伪造流程；P1/P2 E 回执 `no_loopx_installed_package_journey: "pass"` 实跑于 D tree/commit，通用引擎/pack 仍提供离线 L0/L1 与 fail-closed 写范围守卫）；`anti-entropy` 委托门槛矩阵；preflight 删除自带 `resolve_loopx_bin` 并复用 S1 解析器；`slimming-baseline.json` 仅显式登记/删除/收紧本片自有模块并运行 `node scripts/l0-ratchet.js` 验证，不得提高既有阈值或改写他片行；clean `npm run verify` |
| `Story-S4` | 引用图审计与无死引用；PR 正文生成迁移输出回归；单一宿主委派（无同步回退/重试，缺失宿主能力 fail-closed/仅可选 WARN）；既有评审/verify-fixes/fast-path/Mode A/merge lock/正文/主题测试；P7/P3/P4 对等与 P4 只读不阻断/不写状态；`loopx_topic_v2` 未声明 `must_be_declared`；严格模式回归保留 S0 §6.4 selector 接线，S4 分支修改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/其它切片锚点均 exit 1、S4 合法自身 token 路径 exit 0；D 白名单 `M` 仅限本锚点内路径及 `slimming-baseline.json` 本片自有模块行，禁改 `05-evidence.md`/ADR/Design/锚点外路径；`slimming-baseline.json` 仅显式登记/删除/收紧本片自有模块并运行 `node scripts/l0-ratchet.js` 验证，不得提高既有阈值或改写他片行；clean `npm run verify` |
| `Story-S5` | P8 缓存键含协商指纹/原生版本/协议版本与失效；P9 六问/矩阵/authority sources/引用原生 quality；P10 lifecycle 5-state/多 PR/closeout；change-quality/pr-review/goal-acceptance/goal.lifecycle 原生委托门槛矩阵；语义拆分后 ADR 边界/单批准/arch-guard 与既有证据/gate/merge/program 测试；严格模式回归保留 S0 §6.4 selector 接线，S5 分支修改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/其它切片锚点均 exit 1、S5 合法自身 token 路径 exit 0；D 白名单 `M` 仅限本锚点内路径及 `slimming-baseline.json` 本片自有模块行，禁改 `05-evidence.md`/ADR/Design/锚点外路径；`slimming-baseline.json` 仅显式登记/删除/收紧本片自有模块并运行 `node scripts/l0-ratchet.js` 验证，不得提高既有阈值或改写他片行；clean `npm run verify` |
| `Story-S6` | 源码工具 pack `tools/` 归位（S3 的 lint-runner/docs-static-check/l0-ratchet + S6 其余）与旧路径薄委托单实现校验；§6.3 全部调用方/CI/测试兼容回归（`auth-gate`/`merge`/`doctor`/`core`、Proof freshness CI、prove-cli-surface/agent-context-eval、packaging/verification-harness helpers，含 S3 owner 的 `baseline-hygiene-guards.test.js` sandbox 兼容）通过；真实 `npm pack` 外部仓离线旅程（无本地 registry、无源码专属工具执行）；tarball 清单/隐藏/遥测审计；最终基线审计/校正写回（仅校正 S0–S5 已合法登记/收紧行，验证无新增未登记模块、无阈值上调、无他片行篡改，运行 `node scripts/l0-ratchet.js`）；最终 `05-evidence.md` 汇总含 B→R→D→E 回执链与 P1/P2 D-bound 离线验证；仅做最终核验/汇总，不执行 D 删除、不删除 `lib/polyfills/**`；clean `npm run verify` |

## 5. 依赖顺序 (Dependency Order)

1. **Phase 0（本 PR）**：规格、Proposed ADR 0038、PRD/Design 锚点、契约/故事/证据；Gate1 仅由授权人触发冻结。
2. **Gate1 授权冻结、ADR 裁决与机器范围确认**：授权人决定接受 ADR 0038 及其命名迁移（例如是否迁入现行 Active 命名与释放配额），并指定 S0 的 Pre-S1 Integration Owner（记录于冻结记录）。冻结对象为 `04-contract.md` 的 Phase 0 的 17 个文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他））与七个独立锚点 `slices/S0-contract.md`、`slices/S1-contract.md`…`S6-contract.md`（每锚点仅含对应 §6.1 行精确 token，不取并集）；由授权人/CI 按单契约文件逐锚点运行 `write-scope-guard check-subset` 正例（自身范围 exit 0）与负例（任意跨片 `Si ∪ Sj`、主契约叠加实现路径、`ADR-003*9-*` 同后缀均 exit 1），记录各锚点声明范围、冻结主契约与各锚点 SHA256；任何新增路径只能另开 Spec 修订 PR 重过 Gate1，不得依赖人工解读 §6 表格、并集或静默扩围。未获上述冻结前不开始任何实现。
3. **`S0` Pre-S1 Contract-Binding Integration（强制前置预置，非 Story）**：按 §6.4 冻结并由 Gate1 指定 owner 独立 PR 落地实时 scope contract 选择与调用链接线（`lib/contract-binding.js`、`pr.js`、`pre-review-check.js`、`todo.js`、`check.js`、`review.js` + `tests/unit/thin-shell/s0/**`）；分支 `feature/thin-shell-capability-adapter/S0`，独立 Gate2 与 `loopx-flow merge`；合并并验证 live 回归前不得开始 S1。
4. **`Story-S1`**：依赖 S0 的实时契约选择与 Phase 0 + Gate1 冻结；registry/路径解析统一；独立 PR、Gate2、`loopx-flow merge`。
5. **`Story-S2`**：依赖 S1 的单一路径/registry 基础与协商核心；独立 PR、Gate2、merge。
6. **`Story-S3`**：依赖 S2 的 manifest/`retire_when` 加载与 `resolution` 基础；通用引擎/pack/本地治理 polyfill/空壳删除；独立 PR、Gate2、merge。
7. **`Story-S4`**：依赖 S3 的 pack/polyfill 载体与协商输出；删除评审双轨并落地 P7/P3/P4；独立 PR、Gate2、merge。
8. **`Story-S5`**：依赖 S4 的评审/PR 收敛与协商 SO；落地 P8/P9/P10 与原生委托/语义拆分；独立 PR、Gate2、merge。
9. **`Story-S6`**：依赖 S5 完成所有运行时、polyfill 与测试变更；源码工具归位（与 S3 的 lint-runner/docs-static-check/l0-ratchet 分工按 §6.3）、§6.3 调用方/CI/测试兼容矩阵、包面/最终棘轮审计/写回/最终证据（P1–P10 的 D 删除与伴随清理已由所属 S3–S5 按各锚点执行，S6 仅核验汇总）；独立 PR、Gate2、merge。
10. **Feature 终验/归档**：按仓库既有 Feature 多 PR 生命周期（ADR-0030）完成最终验收与归档；`05-evidence.md` 为最终汇总真相源。

依赖约束：后片不得在其 PR 中夹带前片未合并工作；S0 必须在 S1 前合并，S1–S6 不得在 S0 合并前以人工 `check-subset` 替代 live 契约选择；前片若改变冻结契约须另开 Spec 修订 PR 并重新 Gate1。实现分支从不直接推送 `main`，合入只走 `loopx-flow merge`。

## 6. 切片边界与共享写范围（单契约文件绑定）

> **单契约文件机器绑定与显式共享写范围**：主契约 `04-contract.md` 顶部只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他））；预置 `S0` 与实现切片 `S1`–`S6` 各有独立锚点 `slices/S0-contract.md` 与 `slices/S1-contract.md` … `S6-contract.md`，每个锚点文件内只有一条 `Allowed Write Scope` 且只含该行 §6.1 的精确 token。`write-scope-guard check-subset` 与 `pr --write-scope` 每次只读取一个 `--contract` 文件，故切片 PR 必须用自身锚点执行检查并在 `PR Declared Slice Scope` 声明自身范围；禁止把多行合并为一个并集、禁止用主契约替代切片锚点、禁止跨切片混用（机器负例对任意有序 `Si ∪ Sj`（42/42）与“Phase 0 + 任一实现路径”必须 exit 1）。§6.1 各行的精确 token（S0 9、S1 13、S2 12、S3 52、S4 33、S5 31、S6 27）必须与对应锚点文件及 `04-contract.md` 顶部 Phase 0 列表（仅 Phase 0 17 项）保持一致；任何未列入某切片锚点的路径须先通过 Spec 修订 PR 并重过 Gate1，不得在实现切片中静默扩围。主契约无 `specs/features/thin-shell-capability-adapter/**` 通配，不覆盖 `retirement-receipts/**`、未来切片文件或任何实现路径。**严格模式**：切片锚点必须启用严格范围校验（S0 在 `lib/write-scope-guard.js` 增加严格参数/入口，使 `buildCheckVerdict` 在切片锚点下禁用全部隐式放行：不得自动加入 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由 `ADR-NNNN` token 派生的 ADR 放行或由 changedPaths 含 `04-contract.md` 触发的 PRD/Design 放行）；只接受所选锚点显式 token，切片分支改动 `04-contract.md`、`05-evidence.md`、PRD、Design、ADR、其它切片锚点或任何锚点外路径一律 exit 1。**共享事实**：七个锚点与主契约的 token 集合并非两两不相交；唯一允许的显式共享/生命周期重叠与有序写权以 §6.2 共享表为准（全部切片共享 `slimming-baseline.json`；S0 与 S3/S4/S5 共享接线文件；主契约与 S6 共享 `05-evidence.md`），除表列项外不得存在其它 token 交集，共享 token 不授权跨片合并声明或修改表外文件。

### 6.1 切片写范围与 delete-first 映射

| 切片 | 写范围 glob（及删除/迁移目标） | 依赖 | Delete-first 目标 | Polyfill |
|---|---|---|---|---|
| `S0`（Pre-S1 集成预置，非 Story） | `lib/contract-binding.js`, `lib/write-scope-guard.js`, `lib/workflows/pr.js`, `lib/workflows/pre-review-check.js`, `lib/workflows/todo.js`, `lib/workflows/check.js`, `lib/workflows/review.js`, `slimming-baseline.json`, `tests/unit/thin-shell/s0/**` | Phase 0 + Gate1 + 指定 Pre-S1 Integration Owner | 无业务删除；仅新增实时 scope contract 选择器与严格 scope 校验入口并接入 live 调用链，拒绝主契约 union、人工替代、第二套映射或绕过 selector；不得实现 S1–S6 业务语义；`slimming-baseline.json` 仅按 §4.2 有限登记/下调自身锚点内模块行 | 无 |
| `Story-S1` | `lib/paths.js`, `lib/paths.sh`, `lib/workflows/runtime.js`, `scripts/workflow-init.sh`, `scripts/git-hooks/pre-commit`, `slimming-baseline.json`, `tests/unit/registry-default-resolution.test.js`, `tests/unit/worktree-registry-isolation.test.js`, `tests/unit/gate-child-env.test.js`, `tests/unit/diagnostic-multibyte-var.test.js`, `tests/unit/issues/issue-11.test.js`, `tests/unit/packaging-slice1.test.js`, `tests/unit/thin-shell/s1/**` | Phase 0 + Gate1 + S0 | 删除 `runtime.js`/`paths.sh` 仓内 `.loopx/registry.json` 默认分支与 shell 重复版本/兼容判断；仅导出可复用 Node 解析器供 S3 复用，S1 不修改 `scripts/preflight-check.sh`（其 `resolve_loopx_bin` 删除/复用归 S3 的 AC-S3-2）；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行 | 无 |
| `Story-S2` | `lib/adapters/loopx.js`, `lib/capability-probe.js`, `lib/negotiation/**`, `lib/workflows/doctor.js`, `lib/workflows/status-next.js`, `lib/workflows/pipeline.js`, `slimming-baseline.json`, `tests/unit/capability-probe.test.js`, `tests/unit/capability-gate-dispatch.test.js`, `tests/unit/env-governance.test.js`, `tests/unit/status-next-archive.test.js`, `tests/unit/thin-shell/s2/**` | S1 | 删除“静态 14 项表为唯一真相源”路径、原生失败后隐式回退/重试分支、散落版本硬编码判断；目录不可用/旧版 2.3.0 保留“先跑既有三层探针”再按 AC-S2-1/§7.0 四组合裁决，不因缺目录新增阻断或改判兼容原生为 polyfill；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行 | 无具体实现；提供 P1–P10 的 manifest/`retire_when` 校验与求值基础 |
| `Story-S3` | `lib/governance/**`, `lib/packs/schema.js`, `lib/packs/index.js`, `lib/packs/generic/**`, `lib/packs/loopx-workflow/manifest.js`, `lib/packs/loopx-workflow/rules.js`, `lib/packs/loopx-workflow/nodes.js`, `lib/packs/loopx-workflow/checks/**`, `lib/packs/loopx-workflow/tools/lint-runner.js`, `lib/packs/loopx-workflow/tools/docs-static-check.js`, `lib/packs/loopx-workflow/tools/l0-ratchet.js`, `lib/polyfills/verify-tree/**`, `lib/polyfills/write-scope/**`, `lib/polyfills/workflow-docs-spec/**`, `lib/polyfills/repo-guards/**`, `lib/domain/verify-tree.js`, `lib/domain/acceptance-tree.js`, `lib/domain/acceptable-tree.js`, `lib/write-scope-guard.js`, `lib/infra/acceptance-rules.js`, `lib/workflows/pre-review-check.js`, `scripts/lint-runner.js`, `scripts/arch-guard.js`, `scripts/docs-static-check.js`, `scripts/l0-ratchet.js`, `scripts/package-metadata-guard.js`, `scripts/user-docs-onboarding-guard.js`, `scripts/preflight-check.sh`, `tests/unit/acceptance-tree.test.js`, `tests/unit/acceptable-tree.test.js`, `tests/unit/verify-tree-alignment-v121.test.js`, `tests/unit/pre-review-check.test.js`, `tests/unit/governance-invariants-lint.test.js`, `tests/unit/write-scope-guard.test.js`, `tests/unit/docs-static-check.test.js`, `tests/unit/adr-status-drift.test.js`, `tests/unit/packaging-slice2-guards.test.js`, `tests/unit/thin-shell/s3/**`, `tests/unit/polyfills/verify-tree-*.test.js`, `tests/unit/polyfills/write-scope-*.test.js`, `tests/unit/polyfills/workflow-docs-spec-*.test.js`, `tests/unit/polyfills/repo-guards-*.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/verify-tree.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/write-scope.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/workflow-docs-spec.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/repo-guards.json`, `tests/unit/baseline-hygiene-guards.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/verify-tree.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/write-scope.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/workflow-docs-spec.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/repo-guards.verification.json`, `slimming-baseline.json` | S2 | 删除空 re-export 壳及 `acceptance-rules.js`/VerifyTree 节点/测试引用；删除通用路径中源码仓硬编码规则与 `preflight-check.sh` 7 核心技能硬编码；迁移规则入仓库 pack；`preflight-check.sh` 删除重复 `resolve_loopx_bin` 并复用 S1 Node 解析器；P1/P2 退役仅删重复适配层，永久保留通用引擎/仓库 pack 的离线 L0/L1 与 fail-closed 写范围守卫；`tests/unit/baseline-hygiene-guards.test.js` 的 `makeSandbox` 复制规范 `lib/packs/loopx-workflow/tools/lint-runner.js` 实现及必要依赖或受控链接真实 pack 实现（不复制第二实现），保留全部负向 mutation 断言；S3 在演进 `write-scope-guard.js`/`pre-review-check.js` 时必须保留 S0 §6.4 selector 接线与严格模式；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行；P1/P2/P5/P6 的 B→R→D→E 退役删除与伴随清理仅由 S3 在本锚点内执行 | P1 `lib/polyfills/verify-tree/`；P2 `lib/polyfills/write-scope/`；P5 `lib/polyfills/workflow-docs-spec/`；P6 `lib/polyfills/repo-guards/` |
| `Story-S4` | `lib/workflows/review.js`, `lib/workflows/respond.js`, `lib/workflows/pr.js`, `lib/workflows/authentic-review.js`, `lib/review/**`, `lib/review-governance.js`, `skills/code-review/scripts/authentic-review.js`, `lib/polyfills/host-review/**`, `lib/polyfills/topic-conflict/**`, `lib/polyfills/prestart-dedupe/**`, `tests/unit/authentic-review-*.test.js`, `tests/unit/review-*.test.js`, `tests/unit/fastpath-protection.test.js`, `tests/unit/mode-a-formal-review-switch.test.js`, `tests/unit/delivery-review-merge-lock.test.js`, `tests/unit/verify-fixes-*.test.js`, `tests/unit/pipeline-pr.test.js`, `tests/unit/issue-pr-body.test.js`, `tests/unit/review-governance*.test.js`, `tests/unit/adr-0030-m3-multi-pr-topic.test.js`, `tests/unit/pr-body-generator.test.js`, `tests/unit/respond-report.test.js`, `tests/unit/thin-shell/s4/**`, `tests/unit/polyfills/host-review-*.test.js`, `tests/unit/polyfills/topic-conflict-*.test.js`, `tests/unit/polyfills/prestart-dedupe-*.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/host-review.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/topic-conflict.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/prestart-dedupe.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/host-review.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/topic-conflict.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/prestart-dedupe.verification.json`, `slimming-baseline.json` | S3 | 删除 `authentic-review.js` 同步模型审查路径及专属 `pipeline-steps.js`/`state-kernel.js`/`model-runner.js`/`bundled-runner.js`/`prompt-builder.js` 等模块（引用图复核）；删除旧直连同步审查 CLI 壳；PR 正文生成迁往 `lib/pr/body-generator.js`/`lib/review/pr-body.js`；删除任何同步回退/第二调度器；S4 演进 `review.js`/`pr.js` 时必须保留 S0 §6.4 selector 接线与严格模式；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行；P7/P3/P4 的 B→R→D→E 退役删除与伴随清理仅由 S4 在本锚点内执行 | P7 `lib/polyfills/host-review/`；P3 `lib/polyfills/topic-conflict/`；P4 `lib/polyfills/prestart-dedupe/` |
| `Story-S5` | `lib/polyfills/four-gate-bridge/**`, `lib/polyfills/evidence-builder/**`, `lib/polyfills/feature-lifecycle/**`, `lib/workflows/check.js`, `lib/workflows/gate-cache.js`, `lib/workflows/quality-ingest.js`, `lib/workflows/evidence-builder.js`, `lib/feature-closeout.js`, `lib/pr-program.js`, `lib/workflows/merge.js`, `lib/workflows/auth-gate.js`, `tests/unit/gate-cache.test.js`, `tests/unit/check-gate-receipt-refresh.test.js`, `tests/unit/evidence-16-fields-ingest.test.js`, `tests/unit/evidence-attach.test.js`, `tests/unit/evidence-canary.test.js`, `tests/unit/pr-program.test.js`, `tests/unit/pr-six-questions-evidence.test.js`, `tests/unit/close-archive-idempotency.test.js`, `tests/unit/adr-0030-m4-close-merge-status.test.js`, `tests/unit/thin-shell/s5/**`, `tests/unit/polyfills/four-gate-bridge-*.test.js`, `tests/unit/polyfills/evidence-builder-*.test.js`, `tests/unit/polyfills/feature-lifecycle-*.test.js`, `specs/features/thin-shell-capability-adapter/retirement-receipts/four-gate-bridge.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/evidence-builder.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/feature-lifecycle.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/four-gate-bridge.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/evidence-builder.verification.json`, `specs/features/thin-shell-capability-adapter/retirement-receipts/feature-lifecycle.verification.json`, `slimming-baseline.json` | S4 | 删除与原生重叠的自造严格质量判定/重复收据逻辑；删除不含协商/原生指纹的旧缓存键路径；合并重复六问/证据拼装分支入 P9；删除无语义冗余包装；`auth-gate.js`/`merge.js` 保留旧分支保护脚本调用兼容性；S5 演进 `check.js` 时必须保留 S0 §6.4 selector 接线与严格模式；`slimming-baseline.json` 仅按 §4.2 有限更新自身锚点内模块行；P8/P9/P10 的 B→R→D→E 退役删除与伴随清理仅由 S5 在本锚点内执行 | P8 `lib/polyfills/four-gate-bridge/`；P9 `lib/polyfills/evidence-builder/`；P10 `lib/polyfills/feature-lifecycle/` |
| `Story-S6` | `lib/packs/loopx-workflow/tools/prove-surface.js`, `lib/packs/loopx-workflow/tools/prove-freshness.js`, `lib/packs/loopx-workflow/tools/blind-review.js`, `lib/packs/loopx-workflow/tools/branch-protection.js`, `lib/packs/loopx-workflow/tools/setup-branch-protection.sh`, `lib/workflows/prove-surface.js`, `lib/eval/blind-review.js`, `lib/workflows/core.js`, `scripts/setup-branch-protection.sh`, `scripts/branch-protection.js`, `scripts/prove-freshness.js`, `.github/workflows/proof-freshness.yml`, `skills/verification-harness/scripts/prove-cli-surface.js`, `scripts/agent-context-eval.mjs`, `package.json`, `slimming-baseline.json`, `specs/features/thin-shell-capability-adapter/05-evidence.md`, `tests/unit/packaging-install-e2e.test.js`, `tests/unit/workflow.test.js`, `tests/unit/copy-workflow-runtime.test.js`, `tests/unit/slimming-wave0-guardrails.test.js`, `tests/unit/helpers/verification-harness-helper.js`, `tests/unit/verification-harness-freshness.test.js`, `tests/unit/verification-harness.test.js`, `tests/unit/helpers/adr-0012-gate2-helper.js`, `tests/unit/adr-0012-gate2.test.js`, `tests/unit/thin-shell/s6/**` | S5 | 先将 S6 工具迁入 `lib/packs/loopx-workflow/tools/`（S3 的 lint-runner/docs-static-check/l0-ratchet 已迁）；旧路径 `lib/workflows/prove-surface.js`、`lib/eval/blind-review.js`、`scripts/setup-branch-protection.sh`、`scripts/branch-protection.js`、`scripts/prove-freshness.js` 仅保留无业务逻辑的薄委托入口（调用同一 pack 实现，无第二实现）；删除过期 slimming/发布清单残留；S6 仅做最终基线审计/校正写回与 P1–P10 两阶段回执/证据核验汇总，不执行 D 删除、不删除 `lib/polyfills/**`、不越权编辑未分配切片文件或 Phase 0 文档（仅 `05-evidence.md`） | 收口 P1–P10 核验；不新增 |

### 6.2 共享写范围、有序写权与归属澄清

- **逐切片锚点即机器范围**：`specs/features/thin-shell-capability-adapter/slices/S0-contract.md`…`S6-contract.md` 各自只含一条 `Allowed Write Scope` 与 §6.1 对应行完全一致；主契约 `04-contract.md` 只含 Phase 0 的 17 个文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他））；S0 预置另有 `slices/S0-contract.md`，S1–S6 各有自身锚点。任何切片 PR 只使用自己的锚点运行 `write-scope-guard check-subset`/`contract-spec verify`，主契约不承担 S1–S6 并集角色；**token 集合并非两两互斥**，所有允许的共享与有序写权逐项列于下表，未列出的交集视为 Spec/锚点漂移，必须停止并另开 Spec 修订 PR 重过 Gate1：

| 共享写范围 token | 涉及切片 | 交集事实 | 有序写权与约束 |
|---|---|---|---|
| `slimming-baseline.json` | `S0`–`S6`（全部 7 片） | 全部 21/21 个无序切片对（42/42 有序）共享 | S0–S5 仅在自身 PR 按 §4.2 有限更新自身锚点内模块行（登记自身新增、删除/下调自有行、不抬高既有阈值、不改其它切片行）；S6 最后合并做最终审计/校正写回；后片必须保留前片合法行，不得借共享写权改动他人模块 |
| `lib/write-scope-guard.js`、`lib/workflows/pre-review-check.js` | `S0`、`S3` | `S0∩S3` 两个 token | S0 先合并实现 §6.4 selector 接线与严格 scope 入口（禁用隐式 allowlist）；S3 后合并演进 guard/pre-review 时必须完整保留 selector 接线、严格模式与回归语义，不得回退或删除 |
| `lib/workflows/pr.js`、`lib/workflows/review.js` | `S0`、`S4` | `S0∩S4` 两个 token | S0 先合并接线；S4 后合并演进 review/pr 时必须保留 selector 接线与严格范围校验，不得回退或删除 |
| `lib/workflows/check.js` | `S0`、`S5` | `S0∩S5` 一个 token | S0 先合并接线；S5 后合并演进 check 时必须保留 selector 接线与严格范围校验，不得回退或删除 |
| `specs/features/thin-shell-capability-adapter/05-evidence.md` | 主契约 Phase 0、`S6`（`S1`–`S5` 不包含） | 主契约∩S6 一个 token；主契约与 S0–S5 锚点无交集 | Phase 0 初始创建；S1–S5 不写任何 Phase 0 文档；仅 S6 最终汇总更新；属唯一主契约-锚点生命周期时间分隔复用 |
| 其它切片对 | `S0`–`S6` 其余组合 | 除 `slimming-baseline.json` 外无交集（即除上表所列 S0 接线/+S3、+S4、+S5 与 05-evidence 外无额外共享） | 无共享写权；任何实际 token 交集超出本表即漂移，不得以共享为由并集声明或跨片修改 |
- `scripts/preflight-check.sh` 整文件归 `Story-S3`（含删除 `resolve_loopx_bin`、复用 S1 导出 Node 解析器、改读 pack 核心技能）；`Story-S1` 只改 `lib/paths.js`/`lib/paths.sh`/`runtime.js`/`scripts/workflow-init.sh`/`scripts/git-hooks/pre-commit` 及 S1 测试，不修改 `preflight-check.sh`。
- `lib/workflows/auth-gate.js` 与 `lib/workflows/merge.js` 归 `Story-S5`；`lib/workflows/doctor.js` 归 `Story-S2`；`lib/workflows/core.js` 归 `Story-S6`。它们对 S3 pack/新增治理模块的引用仅由所属切片在自己的 PR 内更新，跨片需求通过已导出接口与独立 PR 顺序解决。
- 工具迁移归属统一：`lint-runner`、`docs-static-check`、`l0-ratchet` 的规范实现由 S3 迁入 `lib/packs/loopx-workflow/tools/`，旧 `scripts/<tool>.js` 由 S3 保留为无业务逻辑的薄委托；`prove-surface`、`prove-freshness`、`blind-review`、`branch-protection`、`setup-branch-protection.sh` 由 S6 迁移。`tests/unit/baseline-hygiene-guards.test.js` 归 S3，S3 必须同步更新 `makeSandbox` 复制规范 pack 实现及必要依赖（或受控链接真实 pack 实现），不得复制第二实现、不得削弱负向 mutation 断言。
- 除 §6.2 共享表明确列出的 token 外：`package.json` 唯一归 `Story-S6`；`slimming-baseline.json` 由 S0–S5 按 §4.2 有限写权更新自身锚点内模块行、`Story-S6` 最终审计/校正写回；`05-evidence.md` 由 Phase 0 初始创建、仅 `Story-S6` 最终汇总，S0–S5 不写任何 Phase 0 文档，S6 也不修改冻结 `00`–`04`/PRD/Design/ADR；`package.json` 若 S1–S5 测试需要新增脚本，优先复用现有脚本/测试运行器，必要时向协调者说明并按 Spec 审批范围处理（当前锚点未授权 `package.json`）。
- 共享测试支撑/既有测试文件若被多个切片引用，由首个实际修改其断言的切片拥有并在 PR 声明；其他切片不得编辑同一文件，必要时新建专属测试文件并存。S4 与 S5 的既有测试清单以引用图审计结果为准，冲突时以 §6.1 单切片归属为准；§6.2 表列共享 token 按表中有序写权处理，不得据“多片引用”自行扩围。
- 新增目录 `tests/unit/thin-shell/sN/**` 与 `tests/unit/polyfills/<id>-*.test.js` 各归对应切片，不共享 token；退役回执 `specs/features/thin-shell-capability-adapter/retirement-receipts/<polyfill-id>.json`（B→R 基线回执，R 提交）与 `<polyfill-id>.verification.json`（D-bound 验证回执，E 提交）以其所属 polyfill 切片 token 为唯一合法归属（S3 四组、S4 三组、S5 三组），主契约不覆盖该目录；任何其它切片或 Phase 0 不得代写。
### 6.4 S0 Pre-S1 契约绑定集成（实时 guard 选择，强制前置）

> **问题与边界**：仅有人工 `check-subset` 不足以让实现切片通过 live 守卫；当前 `lib/workflows/pr.js`（`createPr` line ~148 `--write-scope` 与 `cmdPr` 预审）、`lib/workflows/pre-review-check.js`（`runWriteScopeGuard` line ~282 固定 `04-contract.md`，且本地 CLI 未从分支解析 feature/slice）、`lib/workflows/todo.js`（`checkScopeGuard` line ~340 固定主契约）及 `lib/workflows/check.js` 调用链都读取主 `04-contract.md`，会拒绝 S1–S6 实现路径。S0 只做“选择哪一个 scope contract”的集成与接线，不改主契约 Phase 0 身份、不 union 范围、不实现 S1–S6 业务语义。当前 `lib/write-scope-guard.js` 的 `buildCheckVerdict` 会无条件追加 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由 `ADR-NNNN` token 派生的 ADR auto-allow，以及 changedPaths 含 `04-contract.md` 时的 PRD/Design 放行；S0 必须在自身 `lib/write-scope-guard.js` token 内增加严格参数/入口，使切片锚点下禁用全部隐式放行（主契约 Phase 0 显式 token 行为不变），并以临时仓库负例证明切片分支改 `04-contract.md`/`05-evidence.md`/PRD/Design/`slices/S6-contract.md` 均 exit 1。

1. **Owner 与独立交付**：S0 由授权人在 Gate1 冻结记录中指定的 **Pre-S1 Integration Owner / `workflow-platform` 维护者**负责；从 `origin/main` 开 `feature/thin-shell-capability-adapter/S0`，独立 PR、独立 Gate2、由 `loopx-flow merge` 合入；不得由 S1–S6 实现 worker 顺带提交或自批。合并前不得开始 S1。S0 分支的前置是 Phase 0 已合并且 S0 锚点 `slices/S0-contract.md` 已冻结；S0 自己的 PR 在提交选择器代码后，live 命令读取本分支代码并按 `S0` 分支/锚点验证（若某步仍由未含 S0 的旧二进制执行，不得作为最终门禁证据），不得以人工 `check-subset` 替代 live `pr create --write-scope`/`pre-review --l0-only`/`todo`/`check` 回归。
2. **唯一选择器**：新增 `lib/contract-binding.js`，导出 `resolveScopeContract({repoRoot, feature, branch, cliSlice, cliRole, prMeta})` 返回 `{contractPath, sliceId, prRole, source}` 或 fail-closed `{ok:false, code, message}`。选择器只决定 **scope guard contract**；主 `specs/features/<feature>/04-contract.md` 仍是冻结 feature contract，继续提供 `contract_sha`、Goal/feature 身份、spec-anchor 不可变锁、PR meta/topic/review-governance/merge/closeout 语义，绝不把主契约与切片范围取并集。
3. **角色/切片解析与失败关闭**：
   - 合法切片 ID 精确限定为 `S0`、`S1`…`S6`（case-sensitive；`spec` 仅代表 spec-anchor 占位，不是切片锚点）；分支格式为 `feature/<feature>`、`feature/<feature>/S0`…`S6` 或 `feature/<feature>/phase0-contract-capsule` 等非切片命名。分支第三段若不精确等于 `S0`–`S6`，不得被猜测为切片。
   - 显式/PR meta/分支信号：`--slice`/PR meta `slice_id`/分支第三段为切片信号；`--role`/PR meta `pr_role` 为角色信号；同一维度多个信号存在且不一致一律 `SLICE_IDENTITY_CONFLICT` fail-closed；feature 在分支/CLI/PR meta 间不一致同样 fail-closed。
   - 角色取显式或 meta 值；未给角色且解析到 `S0`–`S6` 时隐含 `pr_role: "slice"`；未给角色且无切片信号（含 Phase 0/`phase0-contract-capsule` 分支）按 `spec_anchor`/`full` 使用主契约。显式 `pr_role: "slice"` 必须有合法 `S0`–`S6`，缺失/非法即 `SLICE_CONTRACT_UNRESOLVED`；显式 `pr_role: "spec_anchor"` 仅允许无切片或 `spec`，带 `S0`–`S6` 即冲突；`pr_role: "full"` 仅用于无切片整 Feature PR，与 `S0`–`S6` 同时出现 fail-closed；未知角色 fail-closed。`spec_anchor` 与 `full` 一律选主 `04-contract.md`。
   - 路径选择：`pr_role: "slice"` 选 `specs/features/<feature>/slices/<sliceId>-contract.md`；`spec_anchor`/`full`/无切片选 `specs/features/<feature>/04-contract.md`。选中切片锚点必须存在、`extractAllowedWriteScopes` 成功且非空，否则 `SLICE_CONTRACT_MISSING`/`SLICE_CONTRACT_INVALID` fail-closed，**永不回退主契约**。主契约永远只允许 Phase 0 文档 token，拒绝所有实现路径；切片锚点拒绝任意跨片范围。
4. **live 调用链接线（全部使用同一选择器，不各自复制规则）**：
   - `lib/workflows/pr.js`：`create`/`update`/`ready` 及其预审从 `ParseFlags` 的 `--slice`/`--role`、分支与 PR meta 解析选择器；`--write-scope` 调用 `buildCheckVerdict` 时传入选中锚点文本（而非固定主 `04-contract.md`）并在切片锚点下启用严格模式（禁用全部隐式 allowlist），主契约/`spec_anchor`/`full` 下实现路径被拒且切片分支改动 Phase 0 文档/PRD/Design/ADR/其它锚点被拒；`contract_sha` 仍取主 `04-contract.md` 不漂移。
   - `lib/workflows/pre-review-check.js`：`runPreReviewCheck`/`runL0Checks`/`runWriteScopeGuard` 接受 `feature`/`sliceId`/`prRole`（或由当前分支/PR head 分支与 meta 解析），`pre-review --l0-only` 本地路径必须从当前分支解析 feature/slice/role（可用 `--slice`/`--role` 显式补充），把选中锚点文本与严格模式传给 `buildCheckVerdict` 并检查 changed paths（切片锚点下禁用隐式 allowlist）；非切片分支用主契约并拒绝实现路径，切片分支跨片/锚点外变更拒绝。
   - `lib/workflows/review.js`：PR 预审使用 PR head 的分支/meta 的 slice/role 解析结果调用同一 pre-review 选择，切片锚点启用严格模式，禁止 review 路径回退固定主契约或绕过严格模式。
   - `lib/workflows/todo.js` 与 `lib/workflows/check.js`：`todo.js` 的 `checkScopeGuard` 接受/解析 sliceId 与 prRole 并从选中锚点取范围；`check.js` 将 CLI/branch 的 slice/role（及既有 `--write-scope`/`LOOPX_SLICE_WRITE_SCOPES` 子集）传入并启用切片严格模式，主契约仅用于身份/Gate 阶段校验，不作为 scope fallback。`todo claim`/`todo done` 继续以 LoopX Todo 的 `required_write_scopes` 与 claim baseline 为权威（`doneScopeGuard` 不读 `04-contract.md`）；S0 回归必须真实覆盖 S1 分支 `todo claim`/`todo done` 路径与 `check` scope guard 选中 S1 锚点、跨片拒绝、无主契约误拒。
5. **冻结回归矩阵（`tests/unit/thin-shell/s0/**`，临时 Git 仓库 + 真实 CLI/命令入口）**：正例：S1 分支 `pr create --write-scope lib/paths.js` 接受且证据证明使用 S1 锚点；S1 分支 `pre-review --l0-only --json` 对 `lib/paths.js`/S1 测试变更通过；`todo claim`/`todo done` 与 `check` 通过。负例：主契约/`spec_anchor`/`full` 下 `--write-scope lib/paths.js` 与 `pre-review` 均拒绝实现路径；S1 分支传跨片 `lib/adapters/loopx.js` 或 `lib/polyfills/...` 被拒；S4/S5 分支各自选自身锚点而非主契约；缺失/非法锚点、角色/切片/feature 冲突、未知角色 fail-closed；所有命令确认无人工 `check-subset` 参与。严格模式负例：S3 分支仅改合法 S3 路径 exit 0；S3 分支分别修改 `04-contract.md`、`05-evidence.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`、`docs/adr/ADR-003*8-thin-shell-capability-adapter.md` 或 `slices/S6-contract.md` 均 exit 1（验证 `buildCheckVerdict` 未追加 `specs/features/**`、`specs/archive/**/proofs/**`、ADR auto-allow 或 PRD/Design 放行）；另断言 `contract_sha` 仍等于主 `04-contract.md` SHA，且主契约 token 集合不含任何实现路径。

### 6.3 源码工具迁移调用方/CI/测试/旧路径 owner 矩阵

| 工具 | 规范实现与旧路径薄委托 owner | 全量调用方/CI/测试盘点（路径消费者） | 兼容与验证要求 |
|---|---|---|---|
| `lint-runner` | 规范 `lib/packs/loopx-workflow/tools/lint-runner.js`（S3）；旧 `scripts/lint-runner.js` 薄委托（S3） | `lib/domain/verify-tree.js` 调用（S3 可更新）、`lib/paths.js:249` 路径常量（S1 不改语义）、`scripts/gate-lint.sh:5`、`scripts/preflight-check.sh:39`（S3 可更新）、`scripts/run-unit-tests.mjs:294` 注释；测试 `tests/unit/baseline-hygiene-guards.test.js`（S3 owner：同步更新 `makeSandbox` 复制规范 pack 实现及必要依赖或受控链接真实 pack 实现，保留全部负向 mutation 断言）、`gate-cache.test.js`、`governance-invariants-lint.test.js`、`issues/issue-139.test.js`、`issues/issue-8.test.js`、`packaging-install-e2e.test.js`、`packaging-slice1.test.js`（S1 兼容）、`packaging-slice2-guards.test.js`（S3）、`run-unit-tests-quick.test.js`；`slimming-baseline.json:379`（S6） | 旧路径 CLI/require 保持同接口；规范路径为唯一业务逻辑；`baseline-hygiene-guards.test.js` sandbox 仅复制旧入口/必要环境时仍执行唯一 pack 实现且负向 mutation 仍失败；所有消费测试继续通过；S3 迁移提交更新相关断言/引用并证明无双实现 |
| `docs-static-check` | 规范 `lib/packs/loopx-workflow/tools/docs-static-check.js`（S3）；旧 `scripts/docs-static-check.js` 薄委托（S3） | `lib/workflows/review.js:309`（S4 保留兼容调用）、`lib/workflows/approve.js:351,382`（既有提示/引用，不改）；测试 `docs-static-check.test.js`（S3）、`review-governance-cli.test.js`（S4 兼容）、`slimming-wave0-guardrails.test.js`（S6）；`slimming-baseline.json:359`（S6） | 旧路径行为/D6 文档检查结果不变；S3 迁移不改变 PRD/Design/ADR/REQ/表/围栏/链接校验语义；S4/S6 消费者回归全绿 |
| `l0-ratchet` | 规范 `lib/packs/loopx-workflow/tools/l0-ratchet.js`（S3）；旧 `scripts/l0-ratchet.js` 薄委托（S3） | `lib/domain/verify-tree.js:278`（S3）、旧路径修复消息（通过薄委托保持同文案）；测试 `fastpath-protection.test.js:16`（S4 兼容）、`review-async-retirement.test.js:118`（既有，不改）；`slimming-baseline.json:374`（S6） | 旧路径修复命令/退出码保持；棘轮只由 S6 最终写回基线；S3 迁移测试与既有测试全绿 |
| `prove-surface` | 规范 `lib/packs/loopx-workflow/tools/prove-surface.js`（S6）；旧 `lib/workflows/prove-surface.js` 薄委托（S6）；`skills/verification-harness/scripts/prove-cli-surface.js:5-6` 依赖面（S6 范围） | `lib/domain/verify-tree.js:309,457`（S3 兼容调用）、`scripts/prove-freshness.js` 旧入口/薄委托（S6）、`skills/verification-harness/scripts/prove-cli-surface.js`（S6）；测试 `packaging-slice1.test.js:27`（S1 兼容）、`packaging-slice2-guards.test.js:317`（S3）、`helpers/verification-harness-helper.js:13`（S6）、`verification-harness-freshness.test.js:71`（S6）、`verification-harness.test.js`（S6）；`slimming-baseline.json:279`（S6） | `require`/CLI 契约与 Proof 输出字段保持；S6 更新自身调用方并验证所有旧消费者；`verify-tree` 对齐测试不退化 |
| `blind-review` | 规范 `lib/packs/loopx-workflow/tools/blind-review.js`（S6）；旧 `lib/eval/blind-review.js` 薄委托（S6） | `scripts/agent-context-eval.mjs:17`（S6 范围，可更新为规范路径）；`slimming-baseline.json:79`（S6） | 旧 require 接口保持；S6 范围脚本回归通过且无第二实现 |
| `branch-protection` | 规范 `lib/packs/loopx-workflow/tools/branch-protection.js`（S6）；旧 `scripts/branch-protection.js` 薄委托（S6）；规范 `lib/packs/loopx-workflow/tools/setup-branch-protection.sh`（S6） | `scripts/setup-branch-protection.sh`（旧入口，S6 薄委托/兼容）、调用方经 setup 脚本间接触发；`slimming-baseline.json:354`（S6） | 分支保护设置/检查语义与错误输出保持；S6 迁移后旧脚本仍可直接执行 |
| `setup-branch-protection.sh` | 规范 `lib/packs/loopx-workflow/tools/setup-branch-protection.sh`（S6）；旧 `scripts/setup-branch-protection.sh` 薄委托（S6） | `lib/workflows/auth-gate.js:808-810`（S5 保留旧路径调用兼容，不改断言）、`lib/workflows/merge.js:488-490`（S5 保留兼容）、`lib/workflows/doctor.js:187,238,584`（S2 脚本哈希/存在性/检查调用，不改路径语义）、`lib/workflows/core.js:301`（S6 范围，修复命令文案可更新）、`.github/workflows/ci.yml:17` 注释（不改）；测试 `fastpath-protection.test.js:18,246`（S4 兼容）、`helpers/adr-0012-gate2-helper.js:18`（S6）、`adr-0012-gate2.test.js:68`（S6）、`packaging-slice1.test.js:825`（S1 兼容）；`slimming-baseline.json:414`（S6） | 旧路径 SHA/存在性检查与脚本行为保持（S2 doctor 不得误报漂移，必要时 S6 与协调者核对固定哈希更新但不得弱化检查）；S5 `auth-gate`/`merge`、S4 fastpath、S1 packaging 与 S6 gate2 测试全部通过 |
| `prove-freshness` | 规范 `lib/packs/loopx-workflow/tools/prove-freshness.js`（S6，内部调用规范 `prove-surface`）；旧 `scripts/prove-freshness.js` 薄委托（S6） | `.github/workflows/proof-freshness.yml:73-74`（S6 CI，可更新/薄委托调用）、`package.json:30`（S6 脚本入口，兼容可保留）、`lib/workflows/prove-surface.js` 旧路径关联（S6）；测试 `helpers/verification-harness-helper.js:13`（S6）、`verification-harness-freshness.test.js:71`（S6）、`verify-tree-alignment-v121.test.js:203,207`（S3 保留兼容）、`lib/infra/acceptance-rules.js:449`（S3 既有文案/引用）、`lib/review/prompt-builder.js:175,187`（S4 文档文案）；`slimming-baseline.json:394`（S6） | Proof freshness CI 与 `package.json` 入口保持可用；S6 迁移测试覆盖旧→规范委托与无重复实现；S3/S4 既有文案/引用回归不退化；`git diff --check` 退出 0 |

> 矩阵中“兼容/不改”表示该行消费者不在 S3/S6 迁移 PR 中改路径，旧路径必须保持可调用且断言不变；任何需要改路径的消费者只能由其所属切片在自身 PR 中更新（如 S3 更新 `verify-tree.js`、更新 `baseline-hygiene-guards.test.js` sandbox、S6 更新自身 helpers/CI）。迁移 PR 必须新增 `tests/unit/thin-shell/s3/**` 或 `tests/unit/thin-shell/s6/**` 契约测试断言旧路径仅转发至唯一规范实现、无第二份业务逻辑，并运行上表全部相关测试（S3 另运行 `node scripts/run-unit-tests.mjs tests/unit/baseline-hygiene-guards.test.js`）。工具 owner 统一按本矩阵：lint-runner/docs-static-check/l0-ratchet = S3，其余 = S6。

## 7. Polyfill manifest 与 `retire_when` 机器契约

### 7.0 A1 能力协商裁决表（权威）

> 本表 14 行是能力协商裁决的权威定义（ADR 0038、Design §14.2、01-decisions D1、02-prd FR-1、03-stories S2、PRD `REQ-CAPABILITY-NEGOTIATION-1` 与契约示例必须与此等价且同形）。`status_floor` 枚举只有 `experimental`（rank 0）< `compatibility-facade`（rank 1）< `active-preview`（rank 2）；manifest 缺失/枚举外 fail-closed。验证矩阵必须交叉覆盖 `experimental`/`compatibility-facade`/`active-preview`/枚举外 × `default_enabled` true/false × 显式启用证据 true/false × `provider_state.ready` true/false × 探针 pass/fail。

| 场景 | 原生目录/探针事实 | 裁决 | 开关与修复 |
|---|---|---|---|
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true`，或 `default_enabled: false/未知` 且有显式启用证据），`provider_state.ready: true`，协议探针通过 | 兼容 | `native`（永远优先；含 `status_floor: experimental` + 能力 status `experimental` + 显式启用 + ready + 探针通过；即使 polyfill 开关开启） | 不启用 polyfill；任何 polyfill 不得接管 |
| 目录可用，能力已声明，已启用，`provider_state.ready: true`，status 有效且 rank ≥ `status_floor`，但协议/签名/payload 不兼容、失败或未知 | 不兼容/未知 | `blocked`（fail-closed） | 禁止 polyfill 接管；不自动重试 polyfill；输出缺失协议与升级/修复命令 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，`provider_state.ready: true`，但 `default_enabled: false/未知` 且无显式启用证据 | 未启用/无显式启用证据 | `blocked`（fail-closed；不得判 `native`，也不得当作能力缺失走 polyfill） | 提示显式启用或配置修复；polyfill 开关不得接管 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true` 或显式启用证据），但 `provider_state.ready: false/缺失/未知` | provider 未就绪 | `blocked`（fail-closed；不得判定为能力缺失、不得走 polyfill、不自动重试） | 输出 provider 就绪修复/等待诊断；polyfill 开关不得接管 |
| 目录可用，能力已声明，已启用且 `provider_state.ready: true`，但 status 有效且 rank < `status_floor` | 低于显式 floor | `blocked`（不得判 `native`；不得被 polyfill 覆盖） | 提示升级原生或合规调整显式 floor；不得当缺失 |
| 目录可用，能力已声明，但 status 缺失/未知/枚举外，无法确认 rank | 状态未知/枚举外 | `blocked`（fail-closed） | 不得推断为缺失或低于门槛；输出未知状态诊断 |
| manifest 的 `status_floor` 缺失或不在枚举内 | 不适用 | manifest 校验失败并 fail-closed，不进入 native/polyfill 裁决 | 拒绝加载；不得默认 ready |
| 目标能力未确认：manifest 使用 §7.2 唯一未确认形态（`target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`；非目录明确缺失/未声明，也不是已声明原生能力或探针事实） | 未确认目标 | polyfill 的 `switch` 生效为开启（`enabled_by_default: true` 且未被显式禁用，或 manifest 开关 `default: enabled`）且本地自检通过 → `polyfill`，`resolution` 必须披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、本地自检失败或未知）必需能力 `blocked`、可选能力 `WARN` | 永不判 `native`，不得复用“目录明确缺失/未声明”行或猜测/查询目录；披露目标未确认与不退役修复说明；开关开启仅影响本行是否允许本包 polyfill，不改变原生优先 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用，`provider_state.ready: true`，目录/探针明确目标协议 `not_declared`（非执行错误/未知） | 目标协议未声明 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅明确未声明才按 `switch` 裁决；必需能力关闭开关不得静默降级 |
| 目录可用，能力明确不存在/未声明 | 缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅在明确缺失时按 `switch` 裁决 |
| 目录不可用（旧版 2.3.0 无目录、读取失败、未知目录 schema）且旧三层探针确认原生存在且兼容 | 探针兼容 | `native`（即使 polyfill 开关开启；不得因缺目录判缺失） | 不启用 polyfill；不因目录缺失新增阻断 |
| 目录不可用且旧三层探针确认原生存在但不兼容 | 探针不兼容 | `blocked`（fail-closed） | 禁止 polyfill 接管覆盖 |
| 目录不可用且旧三层探针明确报告目标能力/协议缺失（未声明/`not_declared`，非错误/未知） | 仅明确缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 按开关裁决；必需能力关闭开关阻断 |
| 目录不可用且旧三层探针执行失败、结果未知或无法判定 | 未知 | `blocked`（fail-closed） | 禁止推断为缺失，禁止 polyfill 接管 |

**判定维度与不变式**：`status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性是相互独立的维度，禁止把 `experimental`、默认关闭或 provider 未就绪合并为“未达门槛”或以一句“枚举内/外”一票阻断。尤其：`status_floor: experimental` + 显式启用 + `provider_state.ready: true` + 探针通过必须判 `native`；能力已声明 + `provider_state.ready: false/缺失/未知` 必须判 `blocked`（不是 missing、不得走 polyfill、不重试）；能力已声明 + `default_enabled: false/未知` 且无显式启用证据必须判 `blocked`（不是 native/missing/polyfill）。只有“能力明确不存在/未声明”、目标协议明确 `not_declared`，或“目标能力未确认”行且 `switch` 生效开启并通过本地自检时才允许按 switch 进入 polyfill；所有 `blocked` 行均不得被 polyfill 覆盖或自动重试。`must_be_declared: true` 时原生未声明对应能力/协议一律不得视为可委托或可退役，`retire_when` 相关条件恒 `false`；`capability_id: null`（§7.2 唯一未确认形态）必须独立走本表“目标能力未确认”行：`switch` 生效开启且本地自检通过才可判 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需能力 `blocked`、可选能力 `WARN`；不得判 `native`、不得当作目录明确缺失或已声明能力，禁止原生委派且 `retire_when` 恒 false。显式启用证据来自可验证的调用/配置记录（非默认值推断）。目录不可用（旧版 2.3.0 等）先运行既有三层探针并按下方四行；未知目录 schema/探针失败/结果未知不判缺失。静态能力表不是独立真相源；缓存失效键包含解析器版本/协商指纹与目录或探针结果摘要。

### 7.1 通用规则

1. 每个 polyfill 必须位于 `lib/polyfills/<id>/`，含 `manifest.js`（导出符合 §7.2 `wf_polyfill_manifest_v0` 的对象）、实现入口、对等测试套件与可求值 `retire_when`。专属测试位于 `tests/unit/polyfills/<id>-*.test.js`；不得以第二实现或兼容壳替代同一能力。
2. 同一能力同一时刻仅允许一个生效实现；原生永远优先（native 不兼容/provider 未就绪/未启用 → `blocked`，不得静默降级）；polyfill 绝不覆盖已声明且就绪/启用的原生实现，只在明确缺失/未声明或 §7.0 未确认目标行且 switch+自检通过时接管（未确认时披露 `target_native_unconfirmed: true`）。裁决必须严格遵循 §7.0 14 行。
3. manifest 只做目标原生 capability/protocol 外键映射与本包实现声明，不复制 capability 状态/readiness，不构成第二注册表；manifest 校验严格要求 §7.2 字段形状，`status_floor` 枚举外值/缺失 fail-closed。
4. `target_native.capability_id` 只有两种合法形态：① 目标能力已确认时，必须是 LoopX 原生能力目录或探针可验证的非空 capability ID 字符串（禁止空串、占位或猜测值）；② 目标能力整体尚未确认时，必须是 JSON `null`，并同时满足 `protocols: []` 与 `must_be_declared: true`，此形态按 §7.0“目标能力未确认”行裁决（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 target 未确认；否则必需 `blocked`/可选 `WARN`；不得当作目录明确缺失/native），禁止原生委派且 `retire_when` 恒 false。`protocols` 在能力已确认时必须是非空对象数组，每项恰含 `id` 与 `schema_version`，仅当 `must_be_declared: true` 且协议尚未声明时允许 `schema_version` 空串占位；禁止伪造已声明协议或以顶层 `owned_paths`/实现名冒充原生 ID。
5. `retire_when` 必须机器可判（禁止日期、口头判断、无条件 true）；由协商 resolver 在 `doctor`/CI 求值并输出结果。`retire_ready === true` 仅允许发起退役 SOP，实际删除必须经过 §7.5 **B→R→D→E** 回执链：B 是已存在的不可变测试基线祖先；R 是只添加引用 B 的 `wf_polyfill_retirement_receipt_v0` 回执、**不含自身提交哈希**的回执提交；D 是完整 delete-first 删除提交；E 是记录 D 上实际删除后验证与 P1/P2 无 LoopX 旅程的 `wf_polyfill_deletion_verification_v0` 验证提交。禁止把承载回执的提交自身哈希写入回执或预填未来 D 结果。
6. 无损退役对等基准：同一组 golden fixtures 下归一化比较 verdict、receipt、错误码、退出码与双方显式声明的副作用；零差异或书面豁免；影子比对只读；不得双写；权威执行只选一路。对等/回放证据由 §7.5 回执提交 R 固化，且必须以既有不可变测试基线 B 树重算一致；过期/缺失/指纹漂移即视为 false。P1/P2 的通用治理引擎/仓库 pack 离线 L0/L1 与 fail-closed 写范围守卫永久保留，不得因退役删除、降级 WARN 或改为仅在线；其 D 上无 LoopX 安装态旅程结果只在 E 验证回执中记录，并由 E 证明 `no_loopx_installed_package_journey: "pass"`。

### 7.2 `wf_polyfill_manifest_v0` 结构

> 本小节是唯一权威机器 schema；ADR 0038、Design §14.3、01-decisions D2.2、02-prd FR-2 与 03-stories 的示例/字段约束必须与本结构同形并由同一 fixture 校验。canonical fixture 使用已确认能力的非空 `capability_id`（下面占位符代表真实目录/探针可验证字符串）；能力未确认时只允许下述唯一 `null` 形态，任何其它占位/空串/伪造 ID 均 fail-closed。

```json
{
  "schema_version": "wf_polyfill_manifest_v0",
  "id": "<polyfill-id>",
  "target_native": {
    "capability_id": "<native-capability-id-from-catalog>",
    "protocols": [
      {"id": "<native-protocol-id-from-catalog-or-probe>", "schema_version": "<native-protocol-schema-version-or-empty-when-must-be-declared>"}
    ],
    "status_floor": "active-preview",
    "must_be_declared": true
  },
  "enabled_by_default": true,
  "switch": {
    "kind": "env",
    "name": "LOOPX_DISABLE_POLYFILL_<ID>",
    "default": "enabled"
  },
  "impl": {
    "entry": "lib/polyfills/<id>/index.js",
    "owned_paths": ["lib/polyfills/<id>/**"]
  },
  "parity_suite": "tests/unit/polyfills/<id>-parity.test.js",
  "replay_fixtures": ["tests/fixtures/polyfills/<id>/"],
  "retire_when": {
    "schema_version": "wf_polyfill_retire_when_v0",
    "all": []
  }
}
```

未确认能力的唯一合法 `target_native` 形态（其余字段同 canonical 结构；`must_be_declared` 必须为 `true`，`protocols` 必须为空数组，`capability_id` 必须为 JSON `null`）：

```json
{
  "capability_id": null,
  "protocols": [],
  "status_floor": "active-preview",
  "must_be_declared": true
}
```

字段约束：

- `schema_version` 固定为 `wf_polyfill_manifest_v0`；`id` 匹配 `<polyfill-id>` 且与目录/`impl.entry` 一致。
- `target_native.capability_id`：目标能力已确认时必须为目录/探针可验证的非空字符串；目标能力整体未确认时只允许 JSON `null` 且同时要求 `protocols: []`、`must_be_declared: true`；该形态必须由 resolver 路由至 §7.0“目标能力未确认”行（switch 生效开启且本地自检通过 → `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native` 或目录明确缺失），禁止原生委派、`retire_when` 恒 false。validator 必须接受这一唯一 null 形态，并拒绝空字符串、占位/猜测字符串、伪造 ID、`null` 配非空 `protocols`、`null` 配 `must_be_declared: false/缺失` 或字段缺失/类型错误。
- `target_native.protocols`：能力已确认时为非空对象数组，每项恰含 `id` 与 `schema_version`（原生协议 schema 标识）；`schema_version` 仅当 `must_be_declared: true` 且协议尚未声明时允许空字符串占位，其余情况必须明确声明；`id` 必须是原生目录/探针声明协议或 `must_be_declared: true` 下的待声明显式目标，不得伪造已声明协议；能力未确认时 `protocols` 必须为 `[]`。不得以顶层 `owned_paths`、实现名或临时计划名冒充原生 capability/protocol 已声明。
- `target_native.status_floor` 必须属于 `experimental`(0) / `compatibility-facade`(1) / `active-preview`(2)；枚举外值、缺失或类型错误拒绝加载为 fail-closed，不得默认 `ready`。
- `target_native.must_be_declared` 为布尔值；为 `true` 时原生未声明对应能力/协议不得视为可委托、可切换或可退役，`retire_when` 相关条件恒 false；`capability_id: null` 时必须为 `true`。
- `switch.kind` 仅允许 `env` 或 `config`；`switch.default` 仅允许 `enabled` 或 `disabled`；`switch.name` 非空且唯一标识开关；开关只影响原生明确缺失/目标协议未声明时 polyfill 是否可接管，不改变原生优先、不关闭必需能力 fail-closed。
- `impl.entry` 指向唯一实现入口；`impl.owned_paths` 列出该 polyfill 全部自有路径，用于 delete-first 删除清单。
- `parity_suite` 与 `replay_fixtures` 非空且与 `retire_when` 的对应条件一致；`retire_when.all` 按 §7.3 求值，空数组为 false。
- 同一份 canonical fixture（含已确认非空 `capability_id`、`status_floor: "active-preview"`、对象 `protocols`、`switch`、`impl`、`replay_fixtures` 数组）必须驱动跨文档示例一致性测试，任何文档示例偏离即失败；另设唯一未确认 fixture（`capability_id: null`、`protocols: []`、`must_be_declared: true`）必须被 validator 接受，其 resolver 回归必须覆盖默认开关开启+本地自检通过→`polyfill` 披露 `target_native_unconfirmed: true`、开关关闭/自检失败/未知→必需 `blocked`/可选 `WARN` 且永不误判为目录明确缺失或 `native`，其 `retire_when` 求值为 false；伪造 ID/空串/null 配非空协议/缺 `must_be_declared` 的负例必须 fail-closed。

### 7.3 `wf_polyfill_retire_when_v0` 条件语义

```json
{
  "schema_version": "wf_polyfill_retire_when_v0",
  "all": [
    {
      "type": "native_capability",
      "capability_id": "<native-capability-id-from-catalog>",
      "status_floor": "active-preview",
      "provider_ready": true,
      "declared": true
    },
    {
      "type": "native_protocol",
      "capability_id": "<native-capability-id-from-catalog>",
      "protocol": "<native-protocol-id>",
      "declared": true,
      "probe_pass": true
    },
    {
      "type": "parity_suite",
      "suite": "tests/unit/polyfills/<id>-parity.test.js",
      "status": "pass"
    },
    {
      "type": "replay_fixtures",
      "fixtures": ["tests/fixtures/polyfills/<id>/"],
      "regressions": 0
    },
    {
      "type": "resolver_ci",
      "resolver": "negotiation",
      "command": "doctor --format json",
      "field": "retire_ready",
      "equals": true
    }
  ]
}
```

求值规则：

- `all` 为逻辑与，空 `all` 视为 `false`（fail-closed）。
- `native_capability`：若 manifest `capability_id` 为 `null`/未确认或 `declared !== true` 直接为 `false`；要求原生目录可读、能力存在、状态枚举在 §7.0 内且 rank ≥ `status_floor`（含 floor=`experimental` + status=`experimental`）、`provider_state.ready === true`、且能力已启用（`default_enabled: true` 或有显式启用证据）；旧版无目录/读取失败/状态缺失或枚举外/默认关闭无显式启用/provider 未就绪均为 `false`。
- `native_protocol`：capability_id 为 `null`/未确认时恒 `false`；要求协议由原生明确声明（`declared === true`；若 `must_be_declared` 为 true 则必须经目录/探针证实）且 `probe_pass === true`；未声明/探针失败或未知一律 `false`。
- `parity_suite`/`replay_fixtures`：必须由 §7.5 的 `wf_polyfill_retirement_receipt_v0` 回执（提交于 R 中）证明，且回执 `baseline_revision` 必须是已存在、不可变、为 R 严格祖先的测试基线提交 **B**（B 树包含 polyfill 实现/manifest/fixtures/对等套件/回放夹具；B ≠ R）。回执的 `manifest_digest`、`fixtures_digest`、`protocol_fingerprint` 与对等/回放结果必须能从 B 树重算/复现一致；R 文件不含自身哈希，提交身份由 D-bound 验证回执 E 的 `receipt_commit`/`receipt_digest` 外部绑定。回执缺失、过期、摘要/指纹漂移、自指占位或无法由 B 重算均为 `false`。
- `resolver_ci`：由当前 resolver 输出中的 `retire_ready` 断言校验；不得自证循环（其值为其余条件与新鲜 B→R 回执的合取），任何输入/协议指纹变化导致缓存失效重算。
- 所有条件为真才输出 `retire_ready: true`；否则输出 false 与未满足条件列表；不得以日期或人工口头结论替代。

### 7.4 P1–P10 映射与退役目标

> 目标原生 capability 未确认时，manifest 必须使用 §7.2 唯一未确认形态 `target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`，不得写空字符串或猜测/占位 ID；该形态禁止原生委派且 `retire_when` 所有 native 条件为 false。下表中 P1–P10 的“未确认/`must_be_declared`”均指此唯一形态；一旦目录/探针确认能力 ID，必须写入非空可验证字符串。目标能力已确认但协议未声明时，`capability_id` 为非空确认字符串、`protocols` 非空且按 §7.2 约束标记待声明协议。所有退役均遵循 §7.5 B→R→D→E 回执链；P1/P2 的 D 上无 LoopX 安装态旅程结果只在 E 验证回执记录，通用引擎/仓库 pack 离线面永久保留。**未确认目标解析映射（P1–P10 通用）**：任何 P1–P10 manifest 若使用 `capability_id: null`+`protocols: []`+`must_be_declared: true`，必须按 §7.0“目标能力未确认”行裁决：`switch` 生效开启且本地自检通过 → `polyfill` 并披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；开关关闭或自检失败/未知 → 必需能力 `blocked`、可选能力 `WARN`；永不得误判为目录明确缺失或 `native`。P1/P2 默认开启的本地离线守卫在自检通过时可在 `polyfill` 下运行；P4 默认关闭仅显式启用才可 `polyfill`；P3/P5–P10 按各自默认/开关。

| ID | Polyfill ID / 载体 | 能力摘要 | 目标原生 capability/protocol（实现时以原生目录与探针为准，禁止伪造） | 所属切片 | 默认/开关 | Delete-first 退役目标 |
|---|---|---|---|---|---|---|
| P1 | `verify-tree` — `lib/polyfills/verify-tree/` | 仓库本地三层 VerifyTree 引擎 + 通用 L0/L1 节点（含外部仓通用树执行） | 实现时从原生目录确认精确 capability/protocol；当前未确认必须用 §7.2 唯一形态 `capability_id: null`、`protocols: []`、`must_be_declared: true`，未声明前 `retire_when` 恒 false | S3 | 默认开启；显式 env 开关可禁 | 仅删除重复适配层/节点副本（按 §7.5 B→R→D→E 回执链）；通用引擎与仓库 pack 永久保留离线 L0/L1 与 fail-closed 写范围守卫，禁止因原生托管而删除离线能力，禁止降级为 WARN/在线-only；D 树/提交上实跑无 LoopX 安装态外部仓旅程并将 `no_loopx_installed_package_journey: "pass"` 记录于 E 验证回执，否则禁止退役 |
| P2 | `write-scope` — `lib/polyfills/write-scope/` | 写范围切片子集守卫（fail-closed、仓库 pack 规则判定） | 原生若声明通用写范围/守卫协议；当前未确认必须用 §7.2 唯一形态 `capability_id: null`、`protocols: []`、`must_be_declared: true`，未声明前 `retire_when` 恒 false | S3 | 默认开启（安全守卫；可显式禁用仅用于隔离测试） | 仅原生声明等价协议、按 §7.0 达门槛、探针/对等通过且满足 §7.5 B→R→D→E 回执链后删除独立适配副本；通用引擎/仓库 pack 永久保留 fail-closed 写范围校验，不降级为 WARN/在线-only，不删除离线能力；E 验证回执必须记录 D tree/commit 无 LoopX 安装态旅程 `pass`，否则禁止退役 |
| P3 | `topic-conflict` — `lib/polyfills/topic-conflict/` | PR 主题冲突/重复主题检测 | 目标原生协议 `loopx_topic_v2`（若原生目录未声明则 `must_be_declared: true`，协议串仅在探针证实后作为已声明目标）；能力 ID 以目录为准 | S4 | 默认开启；显式开关 | 原生声明 `loopx_topic_v2` 等价语义且探针/对等通过后，按 §7.5 B→R→D→E 回执链 delete-first 删除整目录/owned_paths/开关/测试，冲突判定完全由原生/PR 薄壳返回 |
| P4 | `prestart-dedupe` — `lib/polyfills/prestart-dedupe/` | 启动前语义查重只读建议（advisory、非阻断、不写状态） | 原生若声明只读查重/规划建议协议；未确认 → `must_be_declared: true` | S4 | 默认关闭或仅显式启用（只读建议）；不得阻断启动 | 原生提供等价只读建议且对等通过后按 §7.5 B→R→D→E 回执链 delete-first 删除；不得演变为阻断门 |
| P5 | `workflow-docs-spec` — `lib/polyfills/workflow-docs-spec/` | 工作流文档规范检查（归仓库 pack，非通用引擎硬编码） | 仅在原生声明通用文档引用/规范检查协议后具退役可能；否则 `must_be_declared: true` 且保留为仓库 pack 规则载体 | S3 | 仓库 pack 启用时生效；显式开关 | 若原生提供等价通用文档引用协议且仓库规则可委托，按 §7.5 B→R→D→E 回执链 delete-first 删除 polyfill 目录，规则留 pack 或原生；否则显式保留并披露 |
| P6 | `repo-guards` — `lib/polyfills/repo-guards/` | 仓库级架构/棘轮/shortcut/包元数据/单批准守卫（通用引擎 + 仓库 pack 调用） | 删除优先子集目标为原生 `anti-entropy-governance`（须按 §7.0 满足声明门槛：status 有效且达显式 `status_floor`、已启用/显式启用证据成立、`provider_state.ready: true`、协议探针通过；`experimental` 仅在 floor=experimental 且其余条件全部满足时才可委托，默认关闭无显式启用或 provider 未就绪为 blocked）；其余子规则目标待原生目录确认并各自 `must_be_declared` | S3 | 默认按 pack 启用；子规则可显式开关（不得关闭安全/单批准断言） | 原生 `anti-entropy` 声明等价覆盖且满足 §7.0 门槛、对等/回放绿及 §7.5 B→R→D→E 回执链时，按子规则 delete-first 委托并删除对应本地实现；否则保留声明式 polyfill 或阻断诊断，不伪造原生覆盖；fail-closed 写范围与安全守卫永不由原生缺失弱化 |
| P7 | `host-review` — `lib/polyfills/host-review/` | 薄宿主评审委托包装（`--prepare`/`--submit` 委派、结果归一化、verify-fixes） | 目标原生 `pull-request-review`（能力 ID 以目录为准）及对应声明协议；协议未确认 → `must_be_declared: true`；共享评审支撑登记于 `owned_paths` | S4 | 默认开启（主路径）；显式开关仅隔离测试 | 原生评审能力声明等价协议并达门槛、探针/对等/回放通过后，按 §7.5 B→R→D→E 回执链 delete-first 删除包装及专属 owned_paths（共享支撑视契约保留或迁移）；不留第二调度器 |
| P8 | `four-gate-bridge` — `lib/polyfills/four-gate-bridge/` | 本地四门禁收据桥接与 gate-cache（缓存键含协商指纹 + 原生版本/协议版本） | 目标原生 `change-quality-qualification` 等严格质量收据能力（ID 以目录为准）；严格收据协议未声明 → `must_be_declared: true` | S5 | 默认开启；显式开关可禁缓存/桥接（不伪造收据） | 原生开放等价本地门禁收据/缓存协议且达门槛、对等与失效测试通过后按 §7.5 B→R→D→E 回执链 delete-first 删除；原生严格 change-quality 收据始终唯一权威 |
| P9 | `evidence-builder` — `lib/polyfills/evidence-builder/` | 证据组装器（六问、验证矩阵、authority sources、`05-evidence`） | 目标原生若有通用证据投影协议；未确认 → `must_be_declared: true`；必须引用原生 quality 结果 | S5 | 默认开启（组装本地/PR 证据）；显式开关 | 原生声明等价通用证据组装/投影协议且达门槛、对等通过后按 §7.5 B→R→D→E 回执链 delete-first 删除；否则保留薄组装并披露 |
| P10 | `feature-lifecycle` — `lib/polyfills/feature-lifecycle/` | Feature 多 PR 生命周期/归档/closeout 判定（保持 lifecycle 5-state 语义） | 目标原生 `goal-acceptance` / `goal.lifecycle` 等能力（ID/协议以原生目录为准）；未声明相关协议 → `must_be_declared: true` | S5 | 默认开启；显式开关 | 原生提供等价生命周期/归档/closeout 协议并达门槛、探针/对等/回放通过后按 §7.5 B→R→D→E 回执链 delete-first 删除本地判定实现；不替代原生 Goal 验收权威 |

> **P1–P10 未确认形态映射**：`capability_id: null`、`protocols: []`、`must_be_declared: true` 的 manifest 覆盖 P1–P10 全部行；resolver 只能走 §7.0 未确认目标行（switch 生效开启 + 本地自检通过 → `polyfill` 并披露 `target_native_unconfirmed: true`、禁原生委派/`retire_when` false；否则必需 `blocked`/可选 `WARN`），不得走“目录明确缺失”行、不得误判 `native`，也不得因 null 豁免默认开关/自检/必需分级。

### 7.5 `wf_polyfill_retirement_receipt_v0`、D-bound 验证回执与 B→R→D→E 退役证据

> **禁止自指回执与 squash 安全边界**：任何把承载回执的提交自身 40 位哈希写入本提交文件的做法都会改变提交树/哈希而不可构造。测试基线 **B** 是已存在且不可变的祖先提交（含 polyfill 实现、manifest、对等套件与 fixtures），回执提交 **R** 只引用既有 B；R 自身哈希不写入 R 文件，而由 D-bound 验证回执 E 的 `receipt_commit`/`receipt_digest` 与合并前提交链、持久 refs 外部绑定。删除提交 **D** 之后的验证提交 **E** 记录 D 上实际执行的删除后验证与 P1/P2 无 LoopX 旅程结果；R 不得预填未来 D 的结果，R 与 D 的回执字节必须一致（所以二者只含指向 B 的基线事实）。`loopx-flow merge` 使用 `gh pr merge --squash --delete-branch`（`lib/workflows/merge.js` 传 `squash:true, deleteBranch:true`），**squash 后 main 上不存在 R/D/E 原始提交祖先**；因此 B→R→D→E 的祖先链与 diff 校验必须在合并前（PR 分支对象上）完成并作为权威门禁，随后以“持久 refs + squash 树等价”定义可 fresh-clone 复核的合并后证明，绝不要求从 squash 后的 `main` 用 `git log`/`git merge-base` 回放原始 R/D/E。

```json
{
  "schema_version": "wf_polyfill_retirement_receipt_v0",
  "polyfill_id": "<polyfill-id>",
  "baseline_revision": "<40-hex-commit-B-existing-immutable-ancestor>",
  "manifest_digest": "sha256:<hex-from-B>",
  "fixtures_digest": "sha256:<hex-from-B>",
  "protocol_fingerprint": "<resolver-fingerprint-at-B>",
  "native": {
    "capability_id": "<native-capability-id>",
    "capability_status": "active-preview",
    "status_floor": "active-preview",
    "default_enabled": true,
    "explicit_enabled": false,
    "provider_ready": true,
    "protocols": [{"id": "<native-protocol-id>", "schema_version": "<native-protocol-schema-version>", "declared": true, "probe_pass": true}],
    "catalog_digest": "sha256:<hex>"
  },
  "parity": {"suite": "tests/unit/polyfills/<id>-parity.test.js", "status": "pass", "normalized_diff": 0, "no_double_write": true, "evaluated_at_revision": "<40-hex-commit-B>"},
  "replay": {"fixtures": ["tests/fixtures/polyfills/<id>/"], "regressions": 0},
  "offline_value_check": {"required": false, "verification_receipt_schema": "wf_polyfill_deletion_verification_v0"},
  "retire_ready": true
}
```

D-bound 验证回执 `specs/features/thin-shell-capability-adapter/retirement-receipts/<polyfill-id>.verification.json`（在 E 提交）：

```json
{
  "schema_version": "wf_polyfill_deletion_verification_v0",
  "polyfill_id": "<polyfill-id>",
  "baseline_revision": "<40-hex-commit-B>",
  "receipt_commit": "<40-hex-commit-R>",
  "receipt_digest": "sha256:<R-receipt-bytes-digest>",
  "deletion_commit": "<40-hex-commit-D>",
  "deletion_tree_digest": "sha256:<D-tree-digest>",
  "deletion_diff_digest": "sha256:<canonical-git-diff-R..D-digest>",
  "delete_first_verified": true,
  "post_deletion_zero_reference": {"status": "pass", "command": "<zero-ref-scan-command>", "exit_code": 0},
  "offline_value_check": {
    "required": true,
    "no_loopx_installed_package_journey": "pass",
    "command": "<install-tarball-no-loopx-journey-command>",
    "exit_code": 0,
    "observed": "<offline L0/L1 + fail-closed write-scope guard observations>"
  },
  "retire_ready": true
}
```

非 P1/P2 的 `offline_value_check` 在 E 回执中为 `{"required": false, "no_loopx_installed_package_journey": "not_required"}`；P1/P2 必须 `required: true` 且 `no_loopx_installed_package_journey: "pass"` 并附真实 command/exit_code/observed。

B→R→D→E 退役流程与校验规则：

1. **B 既有不可变测试基线**：B 是 R 的严格祖先且已存在于共享历史（包含 polyfill 实现、manifest、对等套件、fixtures 与回放夹具）；回执 `baseline_revision` 必须是 B 的 40 位十六进制提交号，不得为 R、D 或 E 自身。`manifest_digest`、`fixtures_digest`、`protocol_fingerprint`、`parity`/`replay` 结果必须可由 B 树重算/复现一致；B 之后实现/夹具/协议指纹漂移即旧回执失效，禁止复用过期摘要。
2. **回执提交 R（不含自身哈希）**：R 只添加 `specs/features/thin-shell-capability-adapter/retirement-receipts/<polyfill-id>.json` 回执，不得删除实现或改变 B 的受测树/夹具；R 文件不记录自身提交哈希，R 提交身份通过 E 的 `receipt_commit`/`receipt_digest` 以及合并前 PR 分支对象与持久 refs 外部绑定。**合并前**验证器在 PR 分支上必须验证 `git merge-base --is-ancestor B R` 与 R 为 E 祖先链成员、`git show R:<receipt-path>` 字节摘要等于 `receipt_digest`，并拒绝自哈希占位/伪造字段；不得以 squash 后 main 的 `git log --diff-filter=A` 查找 R 作为绑定证据。
3. **删除提交 D（delete-first + 显式白名单伴随修改）**：D 是 R 的严格后代；不在 D HEAD 重算已删套件。以 R 树定义**预期删除集** `expected_delete_set`：`lib/polyfills/<id>/` 下所有已跟踪文件、匹配 manifest `impl.owned_paths` 的全部已跟踪文件、`parity_suite`、`replay_fixtures` 各目录下全部文件、`tests/unit/polyfills/<id>-*.test.js`。验证器解析 `git diff R..D --name-status`：
   - 每个条目只允许状态 `D` 或 `M`；任何 `A`/`C`/`R`/`T` 或其它状态一律拒绝。`expected_delete_set` 中每个仍在 R 树的路径必须在 D 树消失且以 `D` 出现；`D` 状态路径必须属于 `expected_delete_set`，不得删除集外文件或改动 R 回执字节。
   - `M` 仅允许以下显式白名单，每个 `M` 路径必须同时属于执行该退役的所属切片锚点（S3/S4/S5）`Allowed Write Scope`，且必须存在于 R 树：① `slimming-baseline.json`（仅移除/更新指向已删除自有路径的过期条目，不得弱化任何守卫/基线阈值、不得抬高既有阈值或修改其它切片行；若 R baseline 仍引用删除路径则 D 必须更新）；② 实际引用该 polyfill 的既有共享 dispatcher/caller/import/export/test cleanup 文件——该文件必须已列于所属 S3/S4/S5 切片锚点，其 R 树 blob 必须包含对 `lib/polyfills/<id>/`、manifest 路径或 `LOOPX_DISABLE_POLYFILL_<ID>` 开关的字面引用，且 D 的修改只能删除/改指该 polyfill 的开关、分支、import/export、注册或测试引用（允许将导入改指既有原生/共享模块），不得新增任何实现代码、新文件、兼容 shim、第二实现或新的 polyfill 引用；不允许在 D 修改 `05-evidence.md`、`docs/adr/*.md`、`docs/design/loopx-workflow-design.md` 或任何锚点外路径（退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`；若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1）；未知、锚点外或白名单外 `M` 一律拒绝。
   - 独占删除完成后，D 树不得存在 `lib/polyfills/<id>/`、`impl.owned_paths`、专属测试/回放夹具；不得保留兼容 shim、空 re-export 或第二实现；保留 R 回执文件且字节不变。P1/P2 仅删除重复适配层/节点副本，永久保留通用引擎/仓库 pack 的离线 L0/L1 与 fail-closed 写范围守卫。`deletion_diff_digest` 为规范 `git diff --binary --full-index R..D` 的 SHA256；验证器同时校验 name-status 白名单与摘要。
4. **验证提交 E 与合并前权威校验**：E 是 D 的严格后代，只新增 `<polyfill-id>.verification.json` 且不修改 D 的受测树/回执；**合并前**验证器必须验证 `git merge-base --is-ancestor B R`、`R D`、`D E` 且四者互不相等（B≠R、R≠D、D≠E 且无环）；逐字节校验 R、D、E 树中回执存在且相同、摘要等于 E `receipt_digest`；从 B 树重算 `manifest_digest`/`fixtures_digest` 并校验 `protocol_fingerprint` 与当前一致；校验 `deletion_commit` 的 D tree digest、`deletion_diff_digest`、`delete_first_verified` 与 D HEAD 零引用扫描全部通过；所有 hash 字段以实际 Git 对象/树/字节校验，不信任文件内自报值而不验证。以上合并前校验是退役 PR 的权威门禁（在 PR 分支对象上执行，四提交均可经 `git rev-parse` 到达）。
5. **P1/P2 离线价值保留（所有退役规则统一）**：`retire_when`、§7.4 P1/P2、§8、§9、AC 与验收矩阵均要求 P1/P2：R 回执 `offline_value_check.required: true`；E 验证回执必须包含在 D 提交树的安装态 tarball 上真实执行的“先对等、后删除、再无 LoopX 运行”旅程结果 `no_loopx_installed_package_journey: "pass"`（真实 command/exit_code/observed），证明通用引擎/仓库 pack 仍提供离线 L0/L1 与 fail-closed 写范围守卫；禁止只委派原生、禁止降级 WARN 或仅在线、禁止删除/迁移通用引擎或仓库 pack 的离线能力。R 不得填写未来 D 的 pass 结果；若 D 后旅程失败/未执行/未知或 E 缺失，禁止合并退役 PR 且不得声称退役完成。
6. **Durable refs + squash 后 fresh-clone 证明（不要求主线祖先回放）**：合并前必须把原始四提交持久保存到远端不受 `--delete-branch` 影响的不可变命名空间：`git push origin <oid>:refs/loopx/retirements/<polyfill-id>/B|R|D|E`（若仓库策略禁用该命名空间，则以同语义 annotated tag `refs/tags/loopx-retirements/<polyfill-id>/B|R|D|E` 等价保存并在 PR 记录实际 ref 名称；refs 一经创建不得移动/删除，恢复/取证前须核对与 E 验证回执的 OID 一致）。`loopx-flow merge` 经 `--squash --delete-branch` 合入后，squash commit **S**（`mergedPr.merge_commit_sha`/`main` 上新增验证回执文件的单一提交）与 E 的绑定规则为：`S` 可达自 `origin/main`、`S^{tree} == E^{tree}`、`S` 树内 `<id>.json` 与 `<id>.verification.json` 字节/摘要与 E 完全一致，且 `S` 对 `<verification-path>` 的引入记录唯一；这些事实写入机器可读 `wf_polyfill_post_merge_audit_v0`（字段：`schema_version`、`polyfill_id`、`squash_commit`、`pr_head_commit`=E、`original_refs` 映射、`squash_tree_digest`、`receipt_digest`、`deletion_tree_digest`、`deletion_diff_digest`、`post_merge_reproducible`、`audit_scope`、`command`、`exit_code`）。fresh clone 取证步骤：`git clone <repo> && cd <repo>`，若 refs 未随默认 fetch 到达执行 `git fetch origin 'refs/loopx/retirements/<polyfill-id>/*:refs/loopx/retirements/<polyfill-id>/*'`（tag 等价时 `git fetch --tags origin`），随后从 `origin/main` 定位 S 并校验上述 tree/字节绑定，再在恢复的 `B/R/D/E`（固定 OID/refs）上重跑规则 2–4 的祖先/字节/摘要/白名单/零引用校验。**禁止**在 squash 后的 `main` 上要求 `R`/`D`/`E` 为祖先或以主线 `git log --diff-filter=A` 查找原始 R/D 作为成功条件；若持久 refs 缺失、不可恢复或 fresh clone 无法重算，验证器必须输出 `post_merge_reproducible: false` 且 `audit_scope: "pre_merge_only"` 的明确合并前审计边界，不得宣称已完成 squash 后可复现审计，并在证据/PR 中如实披露。
7. **授权与回归测试**：退役 PR 须过独立 Gate2 并经 `loopx-flow merge`；涉及 PRD/Design 语义变化先完成 Spec 修订 PR 与 Gate1。任何绕过 B→R→D→E 回执链、伪造自哈希、在 D HEAD 重算已删套件、在 R 预填 D 结果、遗漏白名单外新增/未知文件、修改 R 回执字节或以 squash 主线祖先回放冒充校验的做法均拒绝；S3 回归测试必须在临时 Git 仓库构造 B（实现+fixtures）→R（引用 B 回执）→D（删除 diff，正例同时修改 S3 锚点内 baseline 与被保留 dispatcher 分支为白名单 `M`，并含 Design/ADR/05-evidence/锚点外 `M` 拒绝负例）→E（D 结果验证回执）验证合并前祖先/摘要/字节绑定/白名单 `M` 正例与未知 `A`/未知 `M`/未删除预期路径/第二实现负例失败，并模拟 squash merge 后 fresh clone（push/fetch durable refs、`S^{tree} == E^{tree}`、恢复四提交重验；缺失 refs 时断言输出 `pre_merge_only` 边界而不虚报 post-merge 成功）。

## 8. Delete-first 退役目标与对等判据

### 8.1 立即 delete-first 清单（按切片同 PR 完成）

| 目标 | 所属切片 | 删除内容与引用清理 | 防误删/防回归 |
|---|---|---|---|
| 评审同步回退双轨 | S4 | `authentic-review.js` 同步模型审查路径及专属 `pipeline-steps`/`state-kernel`/`model-runner`/`bundled-runner`/`prompt-builder` 等；旧直连同步 CLI 壳；同步回退分支/第二调度器 | 引用图审计；共享模块登记 P7 `owned_paths`；PR 正文生成迁移回归；既有评审/verify-fixes/fast-path/Mode A/merge lock 测试全绿 |
| 空 re-export 壳 | S3 | `lib/domain/acceptance-tree.js`、`lib/domain/acceptable-tree.js`；`lib/infra/acceptance-rules.js` 回退 require；`lib/domain/verify-tree.js` 节点 `input_refs`/`unit_tests`；对应测试引用 | 删除后 `grep`/引用图检查无死引用；术语统一 Goal 级 AcceptanceTree 与仓库级 VerifyTree；治理/ADR/VerifyTree 测试更新通过 |
| 本地 registry 默认与重复解析 | S1（runtime/paths.sh）+ S3（preflight） | `runtime.js`/`paths.sh` `<repo>/.loopx/registry.json` 默认分支；`preflight-check.sh` 自带 `resolve_loopx_bin`；shell 侧重复版本/兼容判断 | 保留显式 `LOOPX_REGISTRY` 优先、运行时/全局解析、worktree canonical 绑定与 fail-closed；`paths.sh` 薄包装测试；`preflight-check.sh` 由 S3 复用 S1 Node 解析器并改读 pack 技能 |
| 通用路径源码仓硬编码规则/技能 | S3 | `write-scope-guard.js` 源码白名单、`docs-static-check.js` 源码 PRD 路径、`verify-tree.js` 源码节点绑定、`pre-review-check.js` 按脚本存在判源码仓、`preflight-check.sh` 7 技能清单的全部通用硬编码，迁入仓库 pack | 外部仓通用 L0/L1 结果与 `not_applicable` 披露测试；D6 源码 checkout 安装态完整严格治理回归；pack 信任边界 fail-closed |
| 源码仓工具迁 pack `tools/` 与旧路径薄委托 | S3（lint-runner/docs-static-check/l0-ratchet）+ S6（prove-surface/prove-freshness/blind-review/branch-protection/setup-branch-protection.sh） | 规范实现仅保留一份于 `lib/packs/loopx-workflow/tools/`；旧路径保留无业务逻辑薄委托（S3：`scripts/lint-runner.js`、`scripts/docs-static-check.js`、`scripts/l0-ratchet.js`；S6：`lib/workflows/prove-surface.js`、`lib/eval/blind-review.js`、`scripts/setup-branch-protection.sh`、`scripts/branch-protection.js`、`scripts/prove-freshness.js`），删除重复实现/过期迁移壳 | 按 §6.3 调用方/CI/测试/旧路径 owner 矩阵逐项核验：旧路径 CLI/require 保持、无第二实现、S5 `auth-gate`/`merge` 与 S2 `doctor` 兼容、Proof CI 与 verification-harness/packaging 测试全绿；新增 `tests/unit/thin-shell/s3/**`、`tests/unit/thin-shell/s6/**` 契约测试 |
| 与原生重叠的自造严格检查/缓存/重复拼装 | S5 | 重叠质量判定/重复收据；不含协商/原生指纹的旧缓存键；重复六问/证据拼装 | 原生委托门槛矩阵；P8 缓存键与失效测试；P9 六问/矩阵/authority sources/引用原生 quality 回归；不伪造严格收据 |

### 8.2 无损退役判据（任一 polyfill 退役 PR 必须满足）

1. **既有基线 B 与删除前回执提交 R（非自指）**：B 是已存在、不可变、为 R 严格祖先的测试基线提交，包含 polyfill 实现/manifest/对等套件/fixtures；回执提交 R 只新增符合 §7.5 的 `wf_polyfill_retirement_receipt_v0`，其中 `baseline_revision` 为 B（不是 R/D/E 自身），`manifest_digest`/`fixtures_digest`/`protocol_fingerprint` 可由 B 树重算一致；`parity`/`replay` 证据固化于 R 回执并以 B 为基准；`retire_when` 非循环求值全部条件为 true；R 内不写自身哈希、不预填 D 结果。`capability_id: null`/未确认能力/协议未声明/回执缺失过期或指纹不匹配时禁止退役；不得以 D HEAD 重算已删套件或未来 D 结果伪造替代。
2. **删除提交 D 与 D-bound 验证提交 E（合并前权威 + 白名单伴随更新）**：D 是 R 严格后代，**合并前**验证器以实际 Git 对象校验 B 为 R 祖先、R 为 D 祖先、D 为 E 祖先且 `B ≠ R ≠ D ≠ E`；D 完整 delete-first 删除预期删除集（`lib/polyfills/<id>/`、`impl.owned_paths` 匹配文件、`parity_suite`、`replay_fixtures` 目录、`tests/unit/polyfills/<id>-*.test.js`）并保留 R 回执；`git diff R..D --name-status` 每个条目只允许预期 `D` 或显式白名单 `M`（仅所属 S3/S4/S5 执行切片锚点内的 `slimming-baseline.json` 与 R 树实际引用该 polyfill 的既有 dispatcher/caller/import/export/test cleanup，且仅清理自有引用、不得新增实现/文件/shim；禁止 `05-evidence.md`、`docs/adr/*.md`、Design 或锚点外路径），拒绝任何 `A`/`C`/`R`/`T`、未知/锚点外 `M`、预期删除路径缺失或删除集外 `D`；`deletion_diff_digest` 为规范 `git diff --binary --full-index R..D` SHA256 并由验证器重算；R 与 D 中回执字节相同且摘要等于 E `receipt_digest`；E 是 D 严格后代并只新增 `<id>.verification.json`（`wf_polyfill_deletion_verification_v0`），绑定实际 `baseline_revision`/`receipt_commit`/`deletion_commit`、D tree digest、diff digest、零引用扫描与 `delete_first_verified: true`；合并前拒绝自哈希/伪造摘要，不以 squash 后 main `git log --diff-filter=A` 查找 R 作为绑定证据。
3. **对等零差异**：同一组 golden fixtures 上 native 与 polyfill 归一化 verdict/receipt/错误码/退出码/声明副作用零差异（或书面豁免记录于 PR），无双写；对等证据固化于指向 B 的 R 回执。
4. **安全治理与 D6 回归**：相关既有安全/治理/评审/证据/生命周期测试与 D6 回归全绿，且不通过删除/放宽断言获得通过；既有安全断言与单批准权威不弱化。
5. **P1/P2 离线价值永久保留**：P1/P2 的 R 回执 `offline_value_check.required: true`、D 后真实执行“先对等、后删除、再无 LoopX 运行”回归演练——在 D 提交树打包安装态 tarball，在不安 LoopX 的外部环境验证通用引擎/仓库 pack 仍提供离线 L0/L1 与 fail-closed 写范围守卫（不得降级 WARN 或仅在线）；结果仅在 E 验证回执记录 `no_loopx_installed_package_journey: "pass"` + 真实 command/exit_code/observed，R 不预填 D 结果；E 缺失/旅程失败/未执行/未知均拒绝退役。该约束同时适用于 §7、§8、§9、AC 与 P1–P10 所有退役路径，不限于某一阶段。
6. **同 PR 完整清理与 squash 后可复现审计**：退役 PR 由所属 S3/S4/S5 切片按 §7.5 删除预期删除集并仅允许所属锚点内白名单伴随 `M`（`slimming-baseline.json` 与必要 dispatcher/caller/import/export/test cleanup；不允许 `05-evidence.md`、ADR/Design 或锚点外路径；S6 不执行 D 删除，仅最终核验/汇总），不留兼容 shim 或第二实现；保留 R 回执与 E 验证回执以审计。合并前必须把 B/R/D/E 保存到持久 refs（或等价 annotated tags）；`loopx-flow merge` 使用 `--squash --delete-branch`，故合并后 fresh clone 以 `squash^{tree} == E^{tree}` 与回执字节绑定 squash commit S，并从持久 refs 恢复四提交重验，绝不要求 R/D/E 为 squash 后 main 的祖先；缺失/不可恢复 refs 时输出 `post_merge_reproducible: false` 与 `audit_scope: "pre_merge_only"` 的明确合并前边界，不虚报 post-merge 审计成功。
7. **授权、fresh-clone 回归与诚实证据**：变更经独立 Gate2 授权并经 `loopx-flow merge` 合入；若涉及 PRD/Design 语义变化，先完成 Spec 修订 PR 与 Gate1；跨切片回归演练与证据写入退役 PR 正文/R/E 回执/切片测试输出（最终由 S6 汇总至 `05-evidence.md`；所属切片不直接改 `05-evidence.md`），诚实区分 PASS/未验证/不适用；退役 PR 必须包含合并前 B→R→D→E 校验与临时仓 squash+delete-branch 后 fresh clone 证明（恢复 refs 重验或明确 `pre_merge_only` 边界），不得在 E 缺失时声称 `retire_ready` 闭环。

## 9. 硬约束（不可协商）

1. **单一原生执行边界**：仅 `lib/adapters/loopx.js` 调 `loopx`、仅 `lib/adapters/gh.js` 调 `gh`；workflows 不直接 spawn、不自行 `process.exit()`；`scripts/arch-guard.js` 与 pack/polyfill 规则守护。
2. **单一状态权威**：Goal/Todo/Lease/Gate/质量收据/验收在 LoopX；本地仅可丢弃运行态（`.loopx/tmp`、`.loopx/cache`、`.loopx/state/...`）受 `.gitignore` 管理块覆盖；不建第二权威/第二能力注册表/第二评审调度器。
3. **fail-closed，绝不静默降级**：原生存在但不兼容 → 阻断且 polyfill 不得接管；无可用的必需实现 → 阻断并给修复命令；可选缺失才 WARN；pack 不信任/无法解析 → 阻断。
4. **Polyfill 声明与退役纪律**：唯一 §7.2 manifest/开关/对等 golden/机器 `retire_when`/可观测 `resolution` 齐全；`capability_id: null` 未确认目标按 §7.0 未确认目标行裁决（switch 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`，永不得误判 `native`/目录缺失）；同一能力单一生效实现；退役按 §7.5 B→R→D→E 回执链“合并前权威校验：既有不可变测试基线 B → 回执提交 R（引用 B，不含自身哈希）→ 删除提交 D（delete-first 预期删除集 + 仅所属切片锚点内显式白名单伴随 `M`）→ D-bound 验证提交 E（绑定 R/D/tree/diff 与 D 零引用/P1/P2 无 LoopX 结果）→ 持久 refs + squash 树等价 fresh-clone 证明”闭环，禁止自哈希、R 预填 D 结果或从 squash 后主线回放 R/D/E；`must_be_declared: true`/`capability_id: null` 能力未确认/协议未声明时 `retire_when` 恒 false，禁止原生委派与伪造。
5. **离线价值面**：无 LoopX/无 gh 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status` 与本地 todo 投影可用；P1/P2 通用治理引擎/仓库 pack 的离线 L0/L1 与 fail-closed 写范围守卫永久保留；P1/P2 退役 R 回执必须 `offline_value_check.required: true`，D 后须在 D 提交树真实运行无 LoopX 安装态外部仓旅程并由 E 验证回执记录 `no_loopx_installed_package_journey: "pass"`（真实 command/exit/observed），禁止只委派原生或降级 WARN/在线-only，否则禁止退役。
6. **安全与治理不弱化**：保留路径卫生、隐藏路径/边界/密钥泄露、测试 cwd、批准真实性、单批准权威、写范围守卫、ADR/治理不变量、VerifyTree 漂移、包元数据、用户文档、L0 棘轮、D6 完整严格治理；不删除/放宽既有安全测试；pack 不得绕过 Gate/审批/写范围/安全断言或静默执行未声明代码。
7. **registry 隔离**：不触碰 `~/.loopx/registry.global.json` 或 live `.runtime/`；不在 worktree 创建第二份 `.loopx/registry.json`；仅测试临时目录/隔离 `LOOPX_TMP_DIR`。
8. **授权与流程**：Gate1/Gate2 仅授权人触发；合入只走 `loopx-flow merge`；实现切片独立 PR/独立 Gate2；冻结 `00`–`04` 不由切片修改，语义变更先走 Spec 修订 PR 与 Gate1；不自我审批/不伪造通过。
9. **诚实证据与版本**：不发明未来版本号、日期、排期、Goal/Todo ID 或 change-quality 收据；不把未执行/未验证写成 PASS；六结果语义按实际命令与门禁事实分类。
10. **文档与结构**：行为变更先改 PRD/Design 并立 ADR（本 Phase 0 已提供 Proposed 锚点，接受与命名迁移由 Gate1 授权人裁决）；巨型模块仅语义拆分，不按行数裁剪行为；保留 Phase 0 文档结构可追溯性。
11. **机器范围单契约绑定、严格模式与显式共享写权**：主契约只声明 Phase 0 的 17 个文档范围 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他）；无 `specs/features/thin-shell-capability-adapter/**` 通配、不覆盖回执/实现）；S0 必须在 S1 前合并并冻结实时 scope contract 选择器（§6.4），live `pr create --write-scope`/`pre-review --l0-only`/`todo`/`check` 按 `feature`+`slice_id`+`pr_role` 自动读取对应 `slices/S0..S6-contract.md` 或主 `04-contract.md`，切片锚点下必须启用严格模式禁用全部隐式放行，主契约拒绝实现路径且永不 union；每个切片必须使用自己的锚点并经 `write-scope-guard check-subset` 按单契约文件校验，禁止人工替代、并集替代或跨片混合；仅 §6.2 共享表列出的显式共享 token 允许按有序写权跨片先后修改（仍禁 union 声明）；发现越界或表外交集须先 Spec 修订 PR 重过 Gate1。

## 10. 任务清单（执行入口）

- [ ] Phase 0：提交 ADR Proposed、README 登记、PRD/Design 锚点、6 个 capsule 文件与 7 个 `slices/S*-contract.md` 独立机器锚点（S0–S6，共 17 文档）；干净树运行 §4.1 全部命令（含主契约+锚点正例与跨片负例矩阵）并回填 `05-evidence.md`；推送分支、开 Ready（非 Draft）PR、报告 PR 编号/URL/HEAD OID/验证证据；不自审、不 Gate1/Gate2/merge。
- [ ] Gate1（授权人）：评审 ADR 0038 与契约，决定接受/命名迁移/Goal 绑定（如适用）并授权冻结；确认主契约 17 个 Phase 0 文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（仅规范 `ADR-NNNN` 同后缀匹配、拒绝 `ADR-003*9-...`；受限模式非任意全路径单文件排他））与七个 `slices/S0-contract.md`…`S6-contract.md` 锚点各自精确 token 一致（无并集），记录各锚点 `check-subset` 正例/跨片负例冻结结果与主契约+各锚点 SHA256。
- [ ] `S0` Pre-S1 Contract-Binding Integration（非 Story）：由 Gate1 指定 owner 按 §6.4 独立 PR 在自身 `lib/contract-binding.js`/`lib/write-scope-guard.js` token 内落地 selector、严格模式（禁用隐式 allowlist）与 `pr.js`/`pre-review-check.js`/`todo.js`/`check.js`/`review.js` 实时接线及真实 `pr create --write-scope`/`pre-review --l0-only`/`todo claim/done`/`check` 正负回归（含 S3 改 04/05/PRD/Design/其它锚点 exit 1）；`slimming-baseline.json` 按 §4.2 有限更新自身模块行；测试与 clean verify；独立 PR/Gate2/merge；合并前不得开始 S1。
- [ ] `Story-S1`：依赖 S0；按 §6.1 自身锚点实现 registry/路径解析统一；delete-first 重复默认；`slimming-baseline.json` 按 §4.2 有限更新自身模块行；更新/新增测试；干净树 doctor + verify；独立 PR/Gate2/merge。
- [ ] `Story-S2`：按 §6.1 自身锚点实现 A1 协商核心与 §7.0 14 行全维度矩阵、`resolution` 可观测与缓存指纹、§7.2 manifest/§7.3 `retire_when` 求值基础（含 `capability_id: null` 唯一未确认形态 validator fixture）；`slimming-baseline.json` 按 §4.2 有限更新自身模块行；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S3`：按 §6 自身锚点实现通用引擎 + 仓库 pack + 外部仓离线 L0/L1 + D6 保持 + 空壳 delete-first + P1/P2/P5/P6 + preflight pack 化；同步更新 `tests/unit/baseline-hygiene-guards.test.js` `makeSandbox` 复制规范 pack 实现并保留负向 mutation 断言；完成 §7.5 B→R→D→E 合并前校验（白名单 `M` 仅 S3 锚点内 + 锚点外/未知文件负例）与 squash+delete-branch fresh-clone 持久 refs 恢复/边界测试及 P1/P2 D-bound 离线验证回执测试；`slimming-baseline.json` 按 §4.2 有限更新自身模块行；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S4`：按 §6.1 自身锚点删除评审同步双轨 + PR 正文迁移 + 单一宿主委派 + P7/P3/P4 + 所属 D 退役/伴随清理（仅 S4 锚点内）；`slimming-baseline.json` 按 §4.2 有限更新自身模块行；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S5`：按 §6.1 自身锚点实现 P8/P9/P10 + 原生委托 + 语义拆分 + 所属 D 退役/伴随清理（仅 S5 锚点内）；`slimming-baseline.json` 按 §4.2 有限更新自身模块行；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S6`：按 §6 自身锚点/§6.3 完成工具迁 pack `tools/`（S3 三个工具除外）+ 旧路径薄委托与调用方/CI/测试矩阵（含 `baseline-hygiene-guards.test.js` sandbox 兼容）+ 包面/真实 tarball + 最终 slimming 基线审计/校正写回 + 最终 `05-evidence.md` 汇总（B→R→D→E 回执链与 P1/P2 D-bound 离线结果；S6 不执行 D 删除）；全量验证；独立 PR/Gate2/merge。
- [ ] Feature 终验/归档：按既有 Feature 多 PR 生命周期完成最终验收与归档；所有切片契约/证据与 D6/delete-first/retire_when 审计齐全。
