# thin-shell-capability-adapter — 04-contract

- **Contract-Status**: DRAFT（Phase 0 Spec Anchor；Gate1 待授权人审批冻结；冻结前不得按此开始实现）
- **Feature**: `thin-shell-capability-adapter`
- **Feature Branch**: `feature/thin-shell-capability-adapter/phase0-contract-capsule`（Phase 0）；实现切片 S1–S6 各自从 `origin/main` 干净基线开独立分支并独立提 PR
- **LoopX Goal**: 未绑定（Phase 0 为 docs-only Spec Anchor；不伪造 Goal/Todo ID；是否建立、绑定或豁免由授权人按现有交付流程决定）
- **Primary ADR**: ADR 0038（Proposed；登记于 [ADR 索引](../../../docs/adr/README.md) Proposed 待决区；Gate1 后由授权人决定接受与命名迁移）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **交付模型**: Phase 0 单 PR（Spec Anchor，0 生产代码）+ 6 个互斥写范围实现切片（`S1`–`S6`），每片独立 PR / 独立 Gate2 / 经 `loopx-flow merge` 合入
- **产品与设计锚点**: [PRD](../../../docs/prd/loopx-workflow.md) 新增 Proposed 条目 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`；[Design](../../../docs/design/loopx-workflow-design.md) 第 14 节
- **Gate 状态**: Owner 决策 A1 + B1 + C1 已锁定；Gate1 尚未授权、未运行实际 `approve contract`；worker 未自审、未运行 Gate2 `release-approve`、未合并 PR
- **Allowed Write Scope**: `specs/features/thin-shell-capability-adapter/**`, `docs/adr/**`, `docs/prd/loopx-workflow.md`, `docs/design/loopx-workflow-design.md`

> 本行以下的“Allowed Write Scope”声明是 Phase 0 契约冻结写范围；§6 仅规划未来切片的互斥写范围，切片实现前须经各自 PR 的契约/授权流程或本契约重申后的 Gate1 冻结，不自动放宽当前 PR 权限。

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
| AC-P0-1 | Phase 0（前置；Story-S1..S6 均依赖） | `REQ-THIN-SHELL-1`、`REQ-DOC-TIER-1`、`REQ-ADR-REF-1` | `origin/main...HEAD` 仅含 `docs/**` 与 `specs/**` Markdown（ADR Proposed 文件、ADR README 登记、PRD/Design 更新、6 个 capsule 文件）；`package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/` 零变更；无主机绝对路径、无编造版本号/日期、未触碰真实/global registry 或 live `.runtime/`、未运行实际 `approve contract`/`release-approve`/未授权 `merge` |
| AC-P0-2 | Phase 0（前置） | `REQ-DOC-TIER-1`、`REQ-ADR-REF-1`、`REQ-CONTRACT-LOCK-1`、`REQ-FAILCLOSED-1` | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` 通过（`docs_only: true`，ADR 元数据 `Proposed` + 合法日期、README 登记、相对链接/ADR 编号/REQ 引用/Markdown 围栏注释表格全过）；`contract-spec verify` 通过（识别 `Story-S1`..`Story-S6` 均列于本矩阵、结构化 Requirement 存在、Phase 0 写范围恰为非空 4 项）；ADR 文件未占用 Active 12/12 命名配额；PRD 4 条新增 Proposed 条目与 Design 第 14 节明确标记未实现 |
| AC-P0-3 | Phase 0（前置） | `REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-SLIMMING-1` | 干净工作树 exact HEAD 上 `npm run lint` 与 `./bin/loopx-flow pre-review --l0-only --json` 通过；相关文档/契约/守卫单测通过；`05-evidence.md` 记录真实命令、退出码、观察输出、HEAD、契约 SHA 与边界 diff；不伪造 LoopX change-quality 收据；环境 doctor 事实（含 `todo.user_gate` BLOCK 与 LoopX 版本差异）如实披露；PR 正文含与 §6/上述写范围一致的 `PR Declared Slice Scope` |
| AC-S1-1 | `Story-S1` — registry 解析统一 | `REQ-GOVERNANCE-PACK-1`、`REQ-FAILCLOSED-1`、`REQ-AUTHORITY-1`、`TR-REGISTRY-1` | `runtime.js` 与 `lib/paths.sh` 不再默认 `<repo>/.loopx/registry.json`；显式 `LOOPX_REGISTRY` 优先、无效/无法解析 fail-closed 并给修复命令；遵守 LoopX 运行时/全局解析且不创建本地 registry；本地残留只诊断不自动写/删；决策矩阵测试证明不触碰真实/global registry；真实外部仓旅程不产生 `<repo>/.loopx/registry.json` |
| AC-S1-2 | `Story-S1` — 路径解析收敛 | `REQ-GOVERNANCE-PACK-1`、`REQ-ENV-1`、`REQ-ENV-2`、`REQ-ENV-3`、`REQ-PACKAGING-1`、`TR-REGISTRY-1` | linked worktree 通过 `git-common-dir` 绑定主 checkout canonical registry 的既有行为保持且有测试；`lib/paths.sh` 收缩为调用 Node 解析器的最小薄壳且无第二套默认/兼容判断；`scripts/preflight-check.sh` 删除自带 `resolve_loopx_bin` 并复用同一 Node 解析器；`workflow-init.sh` 与 git hook source 行为保持；既有 registry/worktree/env/shell/packaging 测试全绿 |
| AC-S1-3 | `Story-S1` — delete-first 与验证 | `REQ-SLIMMING-1`、`REQ-PACKAGING-1`、`REQ-THIN-SHELL-1` | 旧本地默认分支与重复 `resolve_loopx_bin` 在同 PR 删除且无死引用；新增 `tests/unit/thin-shell/s1/**` 决策矩阵/离线/fail-closed 测试；改代码前 clean tree `loopx-flow doctor`、提交前 clean tree `npm run verify` 通过；未修改冻结 `00`–`04` 或扩大写范围 |
| AC-S2-1 | `Story-S2` — 目录发现 + 探针 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-CAPABILITY-1`、`REQ-AUTHORITY-1`、`TR-CAPABILITY-RESOLUTION-1` | 仅经 `lib/adapters/loopx.js` 读取并校验 `capability list/show --format json` 目录/详情 schema；既有三层探针（签名、schema 白名单、payload 契约/版本软提示）仍为执行契约权威；裁决矩阵覆盖原生存在且就绪且探针通过永远 `native`（开关开启亦同）、experimental/默认关闭按 `status_floor`、旧版 2.3.0 或无目录自然回退并保持原 BLOCK/WARN、未知目录 schema 不判为“无能力” |
| AC-S2-2 | `Story-S2` — fail-closed 与 polyfill 契约 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`、`TR-POLYFILL-1` | 原生存在但协议/签名/payload 不兼容 → `blocked` 且任何 polyfill 开关均不得接管；原生执行失败不自动回退重试 polyfill；原生缺失/协议未声明且 polyfill 开启且自检通过 → `polyfill` 并输出 `{impl,target_native,reason,retire_when}`；否则必需 `blocked`/可选 WARN；manifest 与 `retire_when` 校验/求值器实现且 `must_be_declared` 生效、原生未声明协议时条件必为 false；不新增私有能力版本体系 |
| AC-S2-3 | `Story-S2` — 可观测与回归 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-STATUS-NEXT-1`、`REQ-PRE-1`、`REQ-ENV-1`、`TR-CAPABILITY-RESOLUTION-1` | `doctor`、`status --next --format json`、`pre-review --json`（消费方最迟 S3 接入）输出 `resolution`/能力解析清单、理由与修复命令；缓存键含 LoopX 真实二进制路径/版本、目录摘要、协议 schema 集合、探针版本，任一变化失效且命中不改变裁决；既有 capability/probe/gate-dispatch/env/status tests 与新增 `tests/unit/thin-shell/s2/**` 全绿；clean tree `npm run verify` 通过；未修改冻结文件 |
| AC-S3-1 | `Story-S3` — 通用引擎 + 仓 pack | `REQ-GOVERNANCE-PACK-1`、`REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`TR-PACK-1` | `lib/governance/**` 通用引擎与 `lib/packs`（schema/index/generic/loopx-workflow）落地；`isLoopxWorkflowSourceTree` 仅作默认 pack 选择器；通用引擎与外部仓默认路径无 `docs/prd/loopx-workflow.md` 等源码仓硬编码规则/技能清单；pack 加载 fail-closed、仅执行显式启用且受控声明/仓内规则、不静默执行未声明任意代码、不绕过 Gate/审批/写范围/安全断言；`arch-guard` 边界与单批准权威更新守护 |
| AC-S3-2 | `Story-S3` — 外部离线面 + D6 + 空壳删除 | `REQ-GOVERNANCE-PACK-1`、`REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-INIT-2`、`REQ-PRE-1`、`REQ-L0-PROTOCOL-1`、`REQ-SKILL-READY-1` | 外部仓零配置获得有意义的通用离线 L0/L1（含 provenance），不适用节点标 `not_applicable` 及理由且绝不伪造 PASS；`loopx-workflow` 源码 checkout 安装态仍执行 v1.2.4 D6 完整严格治理（ADR 索引/引用/状态漂移、治理不变量、VerifyTree 对齐/孤儿、包元数据、用户文档、L0 棘轮、单批准权威及安全测试）；`preflight-check.sh` 核心技能清单由 pack 提供；`acceptance-tree.js`/`acceptable-tree.js` 及全部引用/节点/兼容 require/测试引用 delete-first 删除且无死引用 |
| AC-S3-3 | `Story-S3` — P1/P2/P5/P6 与原生委托 | `REQ-POLYFILL-CARRIER-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-PR-TOPIC-1`、`REQ-QUALITY-1`、`REQ-THIN-SHELL-1`、`TR-POLYFILL-1` | `lib/polyfills/{verify-tree,write-scope,workflow-docs-spec,repo-guards}/` 各自具备 manifest、实现、对等 golden 测试、开关、`retire_when` 与 `resolution`；目标原生 capability/protocol 未声明时 `must_be_declared: true` 且条件 false；对等测试 native/polyfill 归一化 verdict/receipt/错误码/退出码/声明副作用零差异且不双写；`repo-guards` 仅在原生 `anti-entropy-governance` 等能力已达声明门槛且探针通过时委托 delete-first/退役子集，否则显式声明 polyfill 或阻断，不伪造原生结论；`retire_when` true/false 分支与真实 delete-first 退役演练测试通过 |
| AC-S3-4 | `Story-S3` — 回归与验证 | `REQ-QUALITY-1`、`REQ-SLIMMING-1`、`REQ-FAILCLOSED-1` | 既有治理/ADR/VerifyTree/pre-review/写范围/docs-static/packaging-slice2 等测试更新后全绿；新增 `tests/unit/thin-shell/s3/**` 与 `tests/unit/polyfills/{verify-tree,write-scope,workflow-docs-spec,repo-guards}-*.test.js`；clean tree `npm run verify` 通过；未削弱既有安全/治理断言，未修改冻结 `00`–`04`/`slimming-baseline.json`/`05-evidence.md` |
| AC-S4-1 | `Story-S4` — 双轨 delete-first | `REQ-POLYFILL-CARRIER-1`、`REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-REVIEW-3`、`REQ-REVIEW-4`、`TR-SEMANTIC-SPLIT-1` | 引用图审计留档；`authentic-review.js` 遗留同步模型审查路径及专属 `pipeline-steps/state-kernel/model-runner/bundled-runner/prompt-builder` 等模块（以引用图复核）同 PR 删除且无死引用/空壳 shim/第二调度器；共享支撑仅保留并登记于 P7 `owned_paths`；PR 正文生成迁至既有 `lib/pr/body-generator.js`/`lib/review/pr-body.js` 且六问/矩阵/切片声明输出不回退；`skills/code-review/scripts/authentic-review.js` 删除或改为薄委托 |
| AC-S4-2 | `Story-S4` — 单一宿主委派 | `REQ-REVIEW-5`、`REQ-REVIEW-6`、`REQ-REVIEW-VERDICT-1`、`REQ-FAILCLOSED-1`、`REQ-AUTHORITY-1` | `review`/`respond`/`pr` 仅保留单一宿主委派路径，无同步回退分支或原生失败后重试；宿主能力不可用时按 S2 裁决 fail-closed，仅可选能力才显式 WARN；结果归一化、verify-fixes、fast-path 保护、Mode A 正式评审切换、delivery review merge lock、单批准权威、PR 主题冲突与正文生成既有语义测试全绿回退 |
| AC-S4-3 | `Story-S4` — P7/P3/P4 与验证 | `REQ-POLYFILL-CARRIER-1`、`REQ-PR-TOPIC-1`、`REQ-PR-BODY-1`、`REQ-THIN-SHELL-1`、`TR-POLYFILL-1` | `lib/polyfills/{host-review,topic-conflict,prestart-dedupe}/` 具备 manifest/对等 golden/开关/`retire_when`/`resolution`；目标原生协议（含 `loopx_topic_v2` 若原生未声明）未声明时 `must_be_declared: true` 且不伪造协议名；P4 只读、非阻断、不写任何状态；对等零差异不双写；既有评审/PR/respond 测试与新增 `tests/unit/thin-shell/s4/**`、`tests/unit/polyfills/{host-review,topic-conflict,prestart-dedupe}-*.test.js` 全绿；clean tree `npm run verify`；未修改冻结文件 |
| AC-S5-1 | `Story-S5` — P8/P9/P10 | `REQ-POLYFILL-CARRIER-1`、`REQ-QUALITY-1`、`REQ-QUALITY-2`、`REQ-QUALITY-3`、`REQ-QUALITY-4`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-FEATURE-MULTI-PR-1`、`TR-POLYFILL-1` | `lib/polyfills/{four-gate-bridge,evidence-builder,feature-lifecycle}/` 具备 manifest/对等 golden/开关/`retire_when`/`resolution`；P8 gate-cache 键包含 S2 协商指纹与原生版本/协议版本、失效重算，不伪造/替代原生严格 change-quality 收据；P9 覆盖六问/验证矩阵/authority sources/`05-evidence` 结构并引用原生 quality 结果；P10 保持 lifecycle 5-state、多 PR 终验/归档/closeout 判定；未声明协议时条件 false |
| AC-S5-2 | `Story-S5` — 原生委托 + 语义拆分 + 验证 | `REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-QUALITY-1`、`REQ-QUALITY-4`、`REQ-SLIMMING-1`、`TR-SEMANTIC-SPLIT-1` | change-quality/pr-review/goal-acceptance/goal.lifecycle 仅在原生 capability/protocol 已声明、达门槛且探针通过时委托，否则走声明式 polyfill/薄壳并在 `resolution` 披露；决策矩阵测试覆盖原生可用/不兼容/缺失/experimental；`check/gate-cache/quality-ingest/evidence-builder/feature-closeout/pr-program/merge` 按语义拆分保持 ADR 边界、单批准权威、arch-guard 与既有语义；既有证据/gate/program/closeout/merge 测试与新增 `tests/unit/thin-shell/s5/**`、polyfill 测试全绿；clean tree `npm run verify`；未修改冻结文件与 `slimming-baseline.json` |
| AC-S6-1 | `Story-S6` — 源码工具归位 + 包面 + D6 | `REQ-GOVERNANCE-PACK-1`、`REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-THIN-SHELL-1`、`REQ-SLIMMING-1` | 源码仓工具（`prove-surface`、`blind-review`、`lint-runner`、`branch-protection`、`setup-branch-protection.sh`、`prove-freshness`、`l0-ratchet`、`docs-static-check` 等）迁入 `lib/packs/loopx-workflow/tools/**` 或等价 pack 入口且旧运行时路径清理为单实现；`package.json` `files`/元数据符合单 npm 包、零运行时依赖、无遥测/隐藏泄露、`bin/loopx-flow` 兼容；源码 checkout 通过已安装 CLI 保持 D6 完整严格治理；外部仓默认路径不运行源码仓专属工具；`slimming-baseline.json` 写回最终 delete-first/语义拆分基线且不弱化守卫；不执行版本号变更/发布/合入 |
| AC-S6-2 | `Story-S6` — 真实 tarball 旅程与回归 | `REQ-PACKAGING-1`、`REQ-INIT-1`、`REQ-INIT-2`、`REQ-PRE-1`、`REQ-STATUS-NEXT-1`、`REQ-QUALITY-1` | 真实 `npm pack` 外部仓离线旅程：init/升级/通用 L0/L1/doctor/只读 status 正常、不产生 `.loopx/registry.json`、不执行源码仓专属工具；源码 checkout 安装态完整严格治理旅程全绿；tarball 文件清单/边界/隐藏文件审计通过；packaging-install-e2e、workflow、copy-workflow-runtime、slimming 守卫等既有测试与新增 `tests/unit/thin-shell/s6/**` 全绿；clean tree `npm run verify` 通过 |
| AC-S6-3 | `Story-S6` — 最终证据汇总与收口 | `REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-FEATURE-MULTI-PR-1`、`REQ-DOC-TIER-1` | `05-evidence.md` 汇总 Phase 0 与 S1–S6 实测命令/退出码/HEAD、D6 证明、delete-first 引用图审计、P1–P10 最终 manifest/对等/`retire_when` 求值与退役状态、真实 tarball 旅程、六结果语义与未解决/人工介入项；诚实区分 PASS/未验证/不适用，无伪造收据/版本/日期；校验冻结 `00`–`04` 未被实现切片修改（必要时另走 Spec 修订 PR）；未触碰真实/global registry |
| AC-X-1 | 跨切片（`Story-S1`..`Story-S6` 共同） | `REQ-FEATURE-MULTI-PR-1`、`REQ-FEATURE-REQUIREMENT-1`、`REQ-FEATURE-AC-1`、`REQ-THIN-SHELL-1` | 每片从干净 `origin/main` 开独立 PR、独立 Gate2 审批并经 `loopx-flow merge` 合入；§6 写范围互不重叠（仅 S6 拥有最终 `slimming-baseline.json`/`05-evidence.md`）；PR 声明切片范围为其分配范围子集；冻结 `00`–`04` 不由实现切片修改；delete-first 在同 PR 完成；不新增第二能力注册表或第二状态权威；离线价值面保持；无编造版本号/日期 |
| AC-X-2 | 跨切片（`Story-S1`..`Story-S6` 共同） | `REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`REQ-FAILCLOSED-2`、`REQ-GOVERNANCE-PACK-1` | 仅 `lib/adapters/loopx.js` 执行 `loopx`、仅 `lib/adapters/gh.js` 执行 `gh`；workflows 不直接 spawn、不自行 `process.exit()`；pack/polyfill 新目录满足 `arch-guard` 分层与单批准权威；无第二状态权威，本地仅可丢弃运行态受 `.gitignore` 管理块覆盖；不绕过 Gate1/Gate2/批准真实性/写范围守卫；pack 不静默执行未声明代码 |
| AC-X-3 | 跨切片（`Story-S1`..`Story-S6` 共同） | `REQ-QUALITY-1`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-FAILCLOSED-1` | 不删除/弱化既有安全与治理测试；每片 clean tree `loopx-flow doctor`（改代码前）与 `npm run verify` 通过；真实 tarball/外部仓离线/D6 回归按所属切片验证；原生不兼容阻断且 polyfill 不可覆盖；无静默降级；六结果语义与证据如实报告，阻塞与未验证项显式披露 |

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

未来实现切片仅在 Gate1 冻结后按 §5 依赖逐片授权；§6 给出互斥写范围 glob 与 delete-first 目标，AC 矩阵给出验收标准。

## 4. Verification Plan

### 4.1 Phase 0（当前 PR；纯文档）

1. 编辑前/后 baseline：`./bin/loopx-flow doctor`（只读；记录环境版本与已知 `todo.user_gate` BLOCK 事实，不视作 Phase 0 阻断）。
2. 提交后干净工作树（`git status --porcelain` 为空）运行并用 `--json` 保存关键输出：
   - `node scripts/docs-static-check.js --base origin/main --head HEAD --json`：期望 exit 0、`ok: true`、`docs_only: true`，`adr_metadata`/`cross_refs`/`markdown` 均 pass。
   - `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json`：期望 exit 0、`ok: true`、`story_ids` 为 `Story-S1`..`Story-S6`、`allowed_write_scopes` 为 4 项 Phase 0 范围且 `declared: true`。
   - `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/04-contract.md`：期望恰好输出 4 个 Phase 0 写范围。
   - `npm run lint`：期望 exit 0（含 shell/JS 语法、可执行位、主机路径卫生、边界/密钥泄露、agent-context audit、`arch-guard`、ADR 双向索引、测试 cwd、治理不变量、批准真实性、VerifyTree 漂移、包元数据、用户文档、L0 棘轮）。
   - `node scripts/arch-guard.js`：期望 exit 0。
   - 相关单测（以实际文件存在为准，通过项目单测运行器执行）：`docs-static-check.test.js`、`adr-status-drift.test.js`、`governance-invariants-lint.test.js`、`pre-review-check.test.js`、`write-scope-guard.test.js`、`adr-0030-m1-contract-gate1.test.js`、`slimming-wave0-guardrails.test.js`。
   - `npm run typecheck` / `npm run build`（若纯文档不改变代码仍用于确认基线健康，如实记录）。
   - `./bin/loopx-flow pre-review --l0-only --json`：期望 exit 0 或按 L0 协议无阻断（如实记录命令输出；不伪造 Pass）。
3. 边界检查：`git diff --name-only origin/main...HEAD` 仅 10 个 docs/specs Markdown（1 ADR + README + PRD + Design + 6 capsule）；`git status --porcelain` 为空；无 `04-contract.md` 以外文件改动；检查改动文件无主机绝对路径（用户主目录绝对路径前缀）命中；PR 正文 `PR Declared Slice Scope` 与 §3.1/顶部声明一致。
4. 证据与冻结：`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 记录契约 SHA；不执行写入型 `approve contract`/`release-approve`/`merge`；只读 `--prepare` 若执行须隔离临时目录并在 `05-evidence.md` 记录实际结果，否则如实记录未执行及原因。

### 4.2 实现切片通用验证（S1–S6）

- 改代码前在干净 worktree 运行 `./bin/loopx-flow doctor`；提交前在干净树运行 `npm run verify`（含 `lint`/`typecheck`/`build`/单测/E2E 或等价项目脚本按 `package.json` 实际定义）；所有测试使用临时目录/隔离 `LOOPX_TMP_DIR`/测试 registry，绝不触碰真实/global registry。
- 每片新增测试位于 §6 分配的专属目录/文件，避免切片间写范围重叠；行为变更先同步 PRD/Design（本 Phase 0 已将契约标记 Proposed，若需改变语义则另开 Spec 修订 PR 重过 Gate1）。
- 对外/离线行为变更须跑真实 `npm pack` 外部仓旅程与源码 checkout 安装态 D6 回归（S1/S3/S6 至少覆盖各自改动的路径，S6 做全量旅程）。
- 验收证据写入 PR 正文与切片测试输出；最终由 S6 汇总至 `05-evidence.md`；六结果语义如实报告（`SUCCESS`/`FAILED`/`BLOCKED`/`PARTIAL`/`NEEDS_HUMAN`/`NOT_VERIFIED` 仅按实际命令与门禁事实分类）。

### 4.3 各切片专项验证矩阵

| 切片 | 专项验证 |
|---|---|
| `Story-S1` | registry 决策矩阵（显式优先、运行时/全局解析、无效 fail-closed、本地残留诊断、worktree canonical）；`paths.sh` 薄包装与 `preflight-check.sh` 复用 Node 解析器；不创建本地 `.loopx/registry.json`；shell/env/packaging slice1 回归；clean tree `npm run verify` |
| `Story-S2` | A1 决策矩阵（native 永远优先、原生不兼容 `blocked` 且不可被 polyfill 覆盖、缺失+开关开/关、可选 WARN、experimental `status_floor`、旧版 2.3.0 无目录回退、未知 schema 不判缺失、原生失败不重试）；`resolution` JSON 契约；缓存指纹与失效；manifest/`retire_when` 校验与求值；clean `npm run verify` |
| `Story-S3` | 通用引擎/pack 选择/信任边界 fail-closed；外部仓零配置通用 L0/L1 + `not_applicable` 不伪造 PASS；D6 完整严格治理回归；空壳删除引用图检查；P1/P2/P5/P6 对等 golden 零差异不双写与 `retire_when` false/true；`anti-entropy` 委托门槛矩阵；preflight pack 核心技能；clean `npm run verify` |
| `Story-S4` | 引用图审计与无死引用；PR 正文生成迁移输出回归；单一宿主委派（无同步回退/重试，缺失宿主能力 fail-closed/仅可选 WARN）；既有评审/verify-fixes/fast-path/Mode A/merge lock/正文/主题测试；P7/P3/P4 对等与 P4 只读不阻断/不写状态；`loopx_topic_v2` 未声明 `must_be_declared`；clean `npm run verify` |
| `Story-S5` | P8 缓存键含协商指纹/原生版本/协议版本与失效；P9 六问/矩阵/authority sources/引用原生 quality；P10 lifecycle 5-state/多 PR/closeout；change-quality/pr-review/goal-acceptance/goal.lifecycle 原生委托门槛矩阵；语义拆分后 ADR 边界/单批准/arch-guard 与既有证据/gate/merge/program 测试；clean `npm run verify` |
| `Story-S6` | 源码工具 pack `tools/` 归位后 D6 源码 checkout 安装态完整治理；真实 `npm pack` 外部仓离线旅程（无本地 registry、无源码专属工具执行）；tarball 清单/隐藏/遥测审计；slimming 最终基线守卫；最终 `05-evidence.md` 汇总与冻结文件校验；clean `npm run verify` |

## 5. 依赖顺序 (Dependency Order)

1. **Phase 0（本 PR）**：规格、Proposed ADR 0038、PRD/Design 锚点、契约/故事/证据；Gate1 仅由授权人触发冻结。
2. **Gate1 授权冻结与 ADR 裁决**：授权人决定接受 ADR 0038 及其命名迁移（例如是否迁入现行 Active 命名与释放配额）；未获授权前不开始实现。
3. **`Story-S1`**：registry/路径解析统一（无前置实现切片；需 Phase 0 + Gate1）。独立 PR、Gate2、`loopx-flow merge`。
4. **`Story-S2`**：依赖 S1 的单一路径/registry 基础与协商核心；独立 PR、Gate2、merge。
5. **`Story-S3`**：依赖 S2 的 manifest/`retire_when` 加载与 `resolution` 基础；通用引擎/pack/本地治理 polyfill/空壳删除；独立 PR、Gate2、merge。
6. **`Story-S4`**：依赖 S3 的 pack/polyfill 载体与协商输出；删除评审双轨并落地 P7/P3/P4；独立 PR、Gate2、merge。
7. **`Story-S5`**：依赖 S4 的评审/PR 收敛与协商 SO；落地 P8/P9/P10 与原生委托/语义拆分；独立 PR、Gate2、merge。
8. **`Story-S6`**：依赖 S5 完成所有运行时、polyfill 与测试变更；工具归位/包面/最终棘轮/最终证据；独立 PR、Gate2、merge。
9. **Feature 终验/归档**：按仓库既有 Feature 多 PR 生命周期（ADR-0030）完成最终验收与归档；`05-evidence.md` 为最终汇总真相源。

依赖约束：后片不得在其 PR 中夹带前片未合并工作；前片若改变冻结契约须另开 Spec 修订 PR 并重新 Gate1。实现分支从不直接推送 `main`，合入只走 `loopx-flow merge`。

## 6. 切片边界与互斥写范围

> 以下为规划写范围，全部在 Phase 0 当前 PR 的冻结写范围之外。当前 PR 只能修改顶部声明的 Phase 0 4 项范围；实现切片 PR 必须按对应行声明 `PR Declared Slice Scope` 且不得跨行取用。实现切片不修改冻结的 `00-INDEX.md`、`01-decisions.md`、`02-prd.md`、`03-stories.md`、`04-contract.md`；仅 S6 写 `05-evidence.md` 与 `slimming-baseline.json`。

### 6.1 切片写范围与 delete-first 映射

| 切片 | 写范围 glob（及删除/迁移目标） | 依赖 | Delete-first 目标 | Polyfill |
|---|---|---|---|---|
| `Story-S1` | `lib/paths.js`, `lib/paths.sh`, `lib/workflows/runtime.js`, `scripts/workflow-init.sh`, `scripts/git-hooks/pre-commit`, `tests/unit/registry-default-resolution.test.js`, `tests/unit/worktree-registry-isolation.test.js`, `tests/unit/gate-child-env.test.js`, `tests/unit/diagnostic-multibyte-var.test.js`, `tests/unit/issues/issue-11.test.js`, `tests/unit/packaging-slice1.test.js`, `tests/unit/thin-shell/s1/**` | Phase 0 + Gate1 | 删除 `runtime.js`/`paths.sh` 仓内 `.loopx/registry.json` 默认分支；删除 `preflight-check.sh` 重复 `resolve_loopx_bin` 与 shell 重复解析/版本判断（若 preflight 相关行归 S3 需在 S1 或 S3 明确唯一归属，本契约将 `scripts/preflight-check.sh` 整文件归 S3；S1 只通过 Node 导出解析器供 S3 调用，不修改该文件） | 无 |
| `Story-S2` | `lib/adapters/loopx.js`, `lib/capability-probe.js`, `lib/negotiation/**`, `lib/workflows/doctor.js`, `lib/workflows/status-next.js`, `lib/workflows/pipeline.js`, `tests/unit/capability-probe.test.js`, `tests/unit/capability-gate-dispatch.test.js`, `tests/unit/env-governance.test.js`, `tests/unit/status-next-archive.test.js`, `tests/unit/thin-shell/s2/**` | S1 | 删除“静态 14 项表为唯一真相源”路径、原生失败后隐式回退/重试分支、散落版本硬编码判断；保留旧版 2.3.0 无目录自然回退三层探针 | 无具体实现；提供 P1–P10 的 manifest/`retire_when` 校验与求值基础 |
| `Story-S3` | `lib/governance/**`, `lib/packs/schema.js`, `lib/packs/index.js`, `lib/packs/generic/**`, `lib/packs/loopx-workflow/{manifest.js,rules.js,nodes.js,checks/**}`, `lib/polyfills/{verify-tree,write-scope,workflow-docs-spec,repo-guards}/**`, `lib/domain/verify-tree.js`, 删除 `lib/domain/acceptance-tree.js`, 删除 `lib/domain/acceptable-tree.js`, `lib/write-scope-guard.js`, `lib/infra/acceptance-rules.js`, `lib/workflows/pre-review-check.js`, `scripts/lint-runner.js`, `scripts/arch-guard.js`, `scripts/docs-static-check.js`, `scripts/l0-ratchet.js`, `scripts/package-metadata-guard.js`, `scripts/user-docs-onboarding-guard.js`, `scripts/preflight-check.sh`, `tests/unit/acceptance-tree.test.js`, `tests/unit/acceptable-tree.test.js`, `tests/unit/verify-tree-alignment-v121.test.js`, `tests/unit/pre-review-check.test.js`, `tests/unit/governance-invariants-lint.test.js`, `tests/unit/write-scope-guard.test.js`, `tests/unit/docs-static-check.test.js`, `tests/unit/adr-status-drift.test.js`, `tests/unit/packaging-slice2-guards.test.js`, `tests/unit/thin-shell/s3/**`, `tests/unit/polyfills/verify-tree-*.test.js`, `tests/unit/polyfills/write-scope-*.test.js`, `tests/unit/polyfills/workflow-docs-spec-*.test.js`, `tests/unit/polyfills/repo-guards-*.test.js` | S2 | 删除空 re-export 壳及 `acceptance-rules.js`/VerifyTree 节点/测试引用；删除通用路径中源码仓硬编码规则与 `preflight-check.sh` 7 核心技能硬编码；迁移规则入仓库 pack；`preflight-check.sh` 删除重复 `resolve_loopx_bin` | P1 `lib/polyfills/verify-tree/`；P2 `lib/polyfills/write-scope/`；P5 `lib/polyfills/workflow-docs-spec/`；P6 `lib/polyfills/repo-guards/` |
| `Story-S4` | `lib/workflows/review.js`, `lib/workflows/respond.js`, `lib/workflows/pr.js`, `lib/workflows/authentic-review.js`, `lib/review/**`（删除同步专属模块并保留宿主委派/归一化/verify-fixes/receipt-store 等共享支撑）, `lib/review-governance.js`, `skills/code-review/scripts/authentic-review.js`, `lib/polyfills/{host-review,topic-conflict,prestart-dedupe}/**`, 既有评审/PR/respond 相关测试（以引用图审计结果为准，包含 `tests/unit/authentic-review-*.test.js`、`tests/unit/review-*.test.js` 中非 `review-governance*.test.js` 的既有文件、`tests/unit/fastpath-protection.test.js`、`tests/unit/mode-a-formal-review-switch.test.js`、`tests/unit/delivery-review-merge-lock.test.js`、`tests/unit/verify-fixes-*.test.js`、`tests/unit/pipeline-pr.test.js`、`tests/unit/issue-pr-body.test.js`、`tests/unit/review-governance*.test.js`、`tests/unit/adr-0030-m3-multi-pr-topic.test.js`、`tests/unit/pr-body-generator.test.js`、`tests/unit/respond-report.test.js`）, `tests/unit/thin-shell/s4/**`, `tests/unit/polyfills/host-review-*.test.js`, `tests/unit/polyfills/topic-conflict-*.test.js`, `tests/unit/polyfills/prestart-dedupe-*.test.js` | S3 | 删除 `authentic-review.js` 同步模型审查路径及专属 `pipeline-steps.js`/`state-kernel.js`/`model-runner.js`/`bundled-runner.js`/`prompt-builder.js` 等模块（引用图复核）；删除旧直连同步审查 CLI 壳；PR 正文生成迁往 `lib/pr/body-generator.js`/`lib/review/pr-body.js`；删除任何同步回退/第二调度器 | P7 `lib/polyfills/host-review/`；P3 `lib/polyfills/topic-conflict/`；P4 `lib/polyfills/prestart-dedupe/` |
| `Story-S5` | `lib/polyfills/{four-gate-bridge,evidence-builder,feature-lifecycle}/**`, `lib/workflows/check.js`, `lib/workflows/gate-cache.js`, `lib/workflows/quality-ingest.js`, `lib/workflows/evidence-builder.js`, `lib/feature-closeout.js`, `lib/pr-program.js`, `lib/workflows/merge.js`, 既有证据/gate/program/closeout/merge 相关测试（`tests/unit/gate-cache.test.js`、`tests/unit/check-gate-receipt-refresh.test.js`、`tests/unit/evidence-16-fields-ingest.test.js`、`tests/unit/evidence-attach.test.js`、`tests/unit/evidence-canary.test.js`、`tests/unit/pr-program.test.js`、`tests/unit/pr-six-questions-evidence.test.js`、`tests/unit/close-archive-idempotency.test.js`、`tests/unit/adr-0030-m4-close-merge-status.test.js` 等以实际引用图复核为准）, `tests/unit/thin-shell/s5/**`, `tests/unit/polyfills/four-gate-bridge-*.test.js`, `tests/unit/polyfills/evidence-builder-*.test.js`, `tests/unit/polyfills/feature-lifecycle-*.test.js` | S4 | 删除与原生重叠的自造严格质量判定/重复收据逻辑；删除不含协商/原生指纹的旧缓存键路径；合并重复六问/证据拼装分支入 P9；删除无语义冗余包装 | P8 `lib/polyfills/four-gate-bridge/`；P9 `lib/polyfills/evidence-builder/`；P10 `lib/polyfills/feature-lifecycle/` |
| `Story-S6` | `lib/packs/loopx-workflow/tools/**`, `lib/workflows/prove-surface.js`（迁移后删除旧路径）, `lib/eval/blind-review.js`（迁移后删除旧路径）, `scripts/setup-branch-protection.sh`（迁移后删除旧路径）, `scripts/branch-protection.js`（迁移后删除旧路径）, `scripts/prove-freshness.js`（迁移后删除旧路径）, `package.json`, `slimming-baseline.json`, `specs/features/thin-shell-capability-adapter/05-evidence.md`, `tests/unit/packaging-install-e2e.test.js`, `tests/unit/workflow.test.js`, `tests/unit/copy-workflow-runtime.test.js`, `tests/unit/slimming-wave0-guardrails.test.js`, `tests/unit/thin-shell/s6/**` | S5 | 源码仓工具迁入 pack `tools/` 后删除旧外部仓运行时路径副本；删除无必要迁移壳；清理过期 slimming/发布清单残留；按跨切片最终核验退役满足条件的 polyfill（同 PR delete-first） | 收口 P1–P10 核验；不新增 |

### 6.2 写范围互斥与归属澄清

- `scripts/preflight-check.sh` 整文件归 `Story-S3`（含删除 `resolve_loopx_bin`、改读 pack 核心技能）；`Story-S1` 只改 `lib/paths.js`/`lib/paths.sh`/`runtime.js` 等并以导出函数供 S3 复用，不得修改 `preflight-check.sh`。
- 除 `Story-S6` 明确拥有的 `package.json`、`slimming-baseline.json`、`05-evidence.md` 外，其余切片不修改这些文件；`package.json` 若 S1–S5 测试需要新增脚本，优先复用现有脚本/测试运行器，必要时向协调者说明并作为 Spec 修订，不在本契约授权范围外顺手修改。
- 共享测试支撑/既有测试文件若被多个切片引用，由首个实际修改其断言的切片拥有并在 PR 声明；其他切片不得编辑同一文件，必要时新建专属测试文件并存。S4 与 S5 的既有测试清单以引用图审计结果为准，冲突时以“文件只属一个切片”为准并在 PR 正文说明。
- 新增目录 `tests/unit/thin-shell/sN/**` 与 `tests/unit/polyfills/<id>-*.test.js` 各归对应切片，互不重叠。

## 7. Polyfill manifest 与 `retire_when` 机器契约

### 7.1 通用规则

1. 每个 polyfill 必须位于 `lib/polyfills/<id>/`，含 `manifest.js`（导出符合 `wf_polyfill_manifest_v0` 的对象）、实现入口、对等测试套件与可求值 `retire_when`。专属测试位于 `tests/unit/polyfills/<id>-*.test.js`。
2. 同一能力同一时刻仅允许一个生效实现；原生永远优先（除非 native 不兼容 → blocked）；polyfill 绝不覆盖已声明且就绪的原生实现。
3. manifest 只做目标原生 capability/protocol 外键映射与本包实现声明，不复制 capability 状态/readiness，不构成第二注册表。
4. `target_native.capability_id` 必须来自 LoopX 原生能力目录或探针可验证契约；`protocols` 中列出的协议必须是原生已声明或明确标记 `must_be_declared: true` 的待声明目标。不得在代码/文档中把尚未存在的协议伪装为现有协议；原生未声明时 `retire_when` 必须为 false。
5. `retire_when` 必须机器可判（禁止日期、口头判断、无条件 true）；由协商 resolver 在 `doctor`/CI 求值并输出结果；`retire_ready === true` 才允许发起退役 PR；退役 PR 同 PR delete-first 删除整目录、`owned_paths`、开关/分支、专属测试与文档条目并更新 `slimming-baseline.json`，不留兼容 shim。
6. 无损退役对等基准：同一组 golden fixtures 下归一化比较 verdict、receipt、错误码、退出码与双方显式声明的副作用；零差异或书面豁免；影子比对只读；不得双写；权威执行只选一路。

### 7.2 `wf_polyfill_manifest_v0` 结构

```json
{
  "schema_version": "wf_polyfill_manifest_v0",
  "id": "<polyfill-id>",
  "target_native": {
    "capability_id": "<native-capability-id-from-catalog>",
    "protocols": ["<native-protocol-id-or-empty-when-undeclared>"],
    "status_floor": "ready",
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

### 7.3 `wf_polyfill_retire_when_v0` 条件语义

```json
{
  "schema_version": "wf_polyfill_retire_when_v0",
  "all": [
    {
      "type": "native_capability",
      "capability_id": "<native-capability-id-from-catalog>",
      "status_floor": "ready",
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
      "fixtures": "tests/fixtures/polyfills/<id>/",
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
- `native_capability`：要求原生目录可读、能力存在、状态不低于 `status_floor`、provider ready（若声明）；旧版无目录或读取失败为 `false`。
- `native_protocol`：要求该协议由原生声明（`declared === true`，且若 `must_be_declared` 为 true 则必须经目录/探针证实）且探针通过；未声明一律 `false`。
- `parity_suite`/`replay_fixtures`：取自实际测试/回放结果且绑定当前 HEAD/协议指纹，过期记录不视为通过。
- `resolver_ci`：由当前 resolver 输出中的 `retire_ready` 断言校验；不得自证循环（其值为其余条件与新鲜证据的合取），任何输入指纹变化导致缓存失效重算。
- 所有条件为真才输出 `retire_ready: true`；否则输出 false 与未满足条件列表；不得以日期或人工口头结论替代。

### 7.4 P1–P10 映射与退役目标

| ID | Polyfill ID / 载体 | 能力摘要 | 目标原生 capability/protocol（实现时以原生目录与探针为准，禁止伪造） | 所属切片 | 默认/开关 | Delete-first 退役目标 |
|---|---|---|---|---|---|---|
| P1 | `verify-tree` — `lib/polyfills/verify-tree/` | 仓库本地三层 VerifyTree 引擎 + 通用 L0/L1 节点（含外部仓通用树执行） | 实现时从原生目录确认精确 capability/protocol；当前未确认 → `must_be_declared: true`，未声明前 `retire_when` 恒 false | S3 | 默认开启；显式 env 开关可禁 | 原生等价能力声明且探针通过、对等/回放绿后，整目录 + owned_paths + 开关/测试删除；节点规则保留于通用引擎或原生 |
| P2 | `write-scope` — `lib/polyfills/write-scope/` | 写范围切片子集守卫（fail-closed、仓库 pack 规则判定） | 原生若声明通用写范围/守卫协议；未确认 → `must_be_declared: true` | S3 | 默认开启（安全守卫；可显式禁用仅用于隔离测试） | 原生声明等价协议并通过探针/对等后 delete-first 删除；不得把 fail-closed 守卫弱化为 WARN |
| P3 | `topic-conflict` — `lib/polyfills/topic-conflict/` | PR 主题冲突/重复主题检测 | 目标原生协议 `loopx_topic_v2`（若原生目录未声明则 `must_be_declared: true`，协议串仅在探针证实后作为已声明目标）；能力 ID 以目录为准 | S4 | 默认开启；显式开关 | 原生声明 `loopx_topic_v2` 等价语义且探针/对等通过后，删除整目录/owned_paths/开关/测试，冲突判定完全由原生/PR 薄壳返回 |
| P4 | `prestart-dedupe` — `lib/polyfills/prestart-dedupe/` | 启动前语义查重只读建议（advisory、非阻断、不写状态） | 原生若声明只读查重/规划建议协议；未确认 → `must_be_declared: true` | S4 | 默认关闭或仅显式启用（只读建议）；不得阻断启动 | 原生提供等价只读建议且对等通过后 delete-first 删除；不得演变为阻断门 |
| P5 | `workflow-docs-spec` — `lib/polyfills/workflow-docs-spec/` | 工作流文档规范检查（归仓库 pack，非通用引擎硬编码） | 仅在原生声明通用文档引用/规范检查协议后具退役可能；否则 `must_be_declared: true` 且保留为仓库 pack 规则载体 | S3 | 仓库 pack 启用时生效；显式开关 | 若原生提供等价通用文档引用协议且仓库规则可委托，delete-first 删除 polyfill 目录，规则留 pack 或原生；否则显式保留并披露 |
| P6 | `repo-guards` — `lib/polyfills/repo-guards/` | 仓库级架构/棘轮/shortcut/包元数据/单批准守卫（通用引擎 + 仓库 pack 调用） | 删除优先子集目标为原生 `anti-entropy-governance`（须状态达门槛且非仅 experimental 默认关闭、provider ready、协议探针通过）；其余子规则目标待原生目录确认并各自 `must_be_declared` | S3 | 默认按 pack 启用；子规则可显式开关（不得关闭安全/单批准断言） | 原生 `anti-entropy` 声明等价覆盖且满足门槛/对等/回放绿时，按子规则 delete-first 委托并删除对应本地实现；否则保留声明式 polyfill 或阻断诊断，不伪造原生覆盖 |
| P7 | `host-review` — `lib/polyfills/host-review/` | 薄宿主评审委托包装（`--prepare`/`--submit` 委派、结果归一化、verify-fixes） | 目标原生 `pull-request-review`（能力 ID 以目录为准）及对应声明协议；协议未确认 → `must_be_declared: true`；共享评审支撑登记于 `owned_paths` | S4 | 默认开启（主路径）；显式开关仅隔离测试 | 原生评审能力声明等价协议并达门槛、探针/对等/回放通过后，退役 delete-first 删除包装及专属 owned_paths（共享支撑视契约保留或迁移）；不留第二调度器 |
| P8 | `four-gate-bridge` — `lib/polyfills/four-gate-bridge/` | 本地四门禁收据桥接与 gate-cache（缓存键含协商指纹 + 原生版本/协议版本） | 目标原生 `change-quality-qualification` 等严格质量收据能力（ID 以目录为准）；严格收据协议未声明 → `must_be_declared: true` | S5 | 默认开启；显式开关可禁缓存/桥接（不伪造收据） | 原生开放等价本地门禁收据/缓存协议且达门槛、对等与失效测试通过后 delete-first 删除；原生严格 change-quality 收据始终唯一权威 |
| P9 | `evidence-builder` — `lib/polyfills/evidence-builder/` | 证据组装器（六问、验证矩阵、authority sources、`05-evidence`） | 目标原生若有通用证据投影协议；未确认 → `must_be_declared: true`；必须引用原生 quality 结果 | S5 | 默认开启（组装本地/PR 证据）；显式开关 | 原生声明等价通用证据组装/投影协议且达门槛、对等通过后 delete-first 删除；否则保留薄组装并披露 |
| P10 | `feature-lifecycle` — `lib/polyfills/feature-lifecycle/` | Feature 多 PR 生命周期/归档/closeout 判定（保持 lifecycle 5-state 语义） | 目标原生 `goal-acceptance` / `goal.lifecycle` 等能力（ID/协议以原生目录为准）；未声明相关协议 → `must_be_declared: true` | S5 | 默认开启；显式开关 | 原生提供等价生命周期/归档/closeout 协议并达门槛、探针/对等/回放通过后 delete-first 删除本地判定实现；不替代原生 Goal 验收权威 |

## 8. Delete-first 退役目标与对等判据

### 8.1 立即 delete-first 清单（按切片同 PR 完成）

| 目标 | 所属切片 | 删除内容与引用清理 | 防误删/防回归 |
|---|---|---|---|
| 评审同步回退双轨 | S4 | `authentic-review.js` 同步模型审查路径及专属 `pipeline-steps`/`state-kernel`/`model-runner`/`bundled-runner`/`prompt-builder` 等；旧直连同步 CLI 壳；同步回退分支/第二调度器 | 引用图审计；共享模块登记 P7 `owned_paths`；PR 正文生成迁移回归；既有评审/verify-fixes/fast-path/Mode A/merge lock 测试全绿 |
| 空 re-export 壳 | S3 | `lib/domain/acceptance-tree.js`、`lib/domain/acceptable-tree.js`；`lib/infra/acceptance-rules.js` 回退 require；`lib/domain/verify-tree.js` 节点 `input_refs`/`unit_tests`；对应测试引用 | 删除后 `grep`/引用图检查无死引用；术语统一 Goal 级 AcceptanceTree 与仓库级 VerifyTree；治理/ADR/VerifyTree 测试更新通过 |
| 本地 registry 默认与重复解析 | S1（+ S3 preflight） | `runtime.js`/`paths.sh` `<repo>/.loopx/registry.json` 默认分支；`preflight-check.sh` 自带 `resolve_loopx_bin`；shell 侧重复版本/兼容判断 | 保留显式 `LOOPX_REGISTRY` 优先、运行时/全局解析、worktree canonical 绑定与 fail-closed；`paths.sh` 薄包装测试；`preflight-check.sh` 由 S3 改读 pack 技能 |
| 通用路径源码仓硬编码规则/技能 | S3 | `write-scope-guard.js` 源码白名单、`docs-static-check.js` 源码 PRD 路径、`verify-tree.js` 源码节点绑定、`pre-review-check.js` 按脚本存在判源码仓、`preflight-check.sh` 7 技能清单的全部通用硬编码，迁入仓库 pack | 外部仓通用 L0/L1 结果与 `not_applicable` 披露测试；D6 源码 checkout 安装态完整严格治理回归；pack 信任边界 fail-closed |
| 与原生重叠的自造严格检查/缓存/重复拼装 | S5 | 重叠质量判定/重复收据；不含协商/原生指纹的旧缓存键；重复六问/证据拼装 | 原生委托门槛矩阵；P8 缓存键与失效测试；P9 六问/矩阵/authority sources/引用原生 quality 回归；不伪造严格收据 |

### 8.2 无损退役判据（任一 polyfill 退役 PR 必须满足）

1. `retire_when` 全部条件在当前 HEAD 求值为 true，证据指纹未过期；原生未声明目标协议时禁止退役。
2. 同组 golden fixtures 上 native 与 polyfill 归一化 verdict/receipt/错误码/退出码/声明副作用零差异（或书面豁免记录于 PR），无双重写。
3. 相关既有安全/治理/评审/证据/生命周期测试与 D6 回归全绿，且不通过删除/放宽断言获得通过。
4. 退役 PR 内 delete-first 删除整个 `lib/polyfills/<id>/`、`owned_paths`、开关/分支、专属测试与文档条目，更新 `slimming-baseline.json`（如由 S6 收口，则按跨切片退役规则处理），不留兼容 shim 或第二实现。
5. 变更经独立 Gate2 授权并经 `loopx-flow merge` 合入；若涉及 PRD/Design 语义变化，先完成 Spec 修订 PR 与 Gate1。

## 9. 硬约束（不可协商）

1. **单一原生执行边界**：仅 `lib/adapters/loopx.js` 调 `loopx`、仅 `lib/adapters/gh.js` 调 `gh`；workflows 不直接 spawn、不自行 `process.exit()`；`scripts/arch-guard.js` 与 pack/polyfill 规则守护。
2. **单一状态权威**：Goal/Todo/Lease/Gate/质量收据/验收在 LoopX；本地仅可丢弃运行态（`.loopx/tmp`、`.loopx/cache`、`.loopx/state/...`）受 `.gitignore` 管理块覆盖；不建第二权威/第二能力注册表/第二评审调度器。
3. **fail-closed，绝不静默降级**：原生存在但不兼容 → 阻断且 polyfill 不得接管；无可用的必需实现 → 阻断并给修复命令；可选缺失才 WARN；pack 不信任/无法解析 → 阻断。
4. **Polyfill 声明与退役纪律**：manifest/开关/对等 golden/机器 `retire_when`/可观测 `resolution` 齐全；同一能力单一生效实现；退役 delete-first；`must_be_declared` 未证实前条件恒 false。
5. **离线价值面**：无 LoopX/无 gh 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status` 与本地 todo 投影可用。
6. **安全与治理不弱化**：保留路径卫生、隐藏路径/边界/密钥泄露、测试 cwd、批准真实性、单批准权威、写范围守卫、ADR/治理不变量、VerifyTree 漂移、包元数据、用户文档、L0 棘轮、D6 完整严格治理；不删除/放宽既有安全测试；pack 不得绕过 Gate/审批/写范围/安全断言或静默执行未声明代码。
7. **registry 隔离**：不触碰 `~/.loopx/registry.global.json` 或 live `.runtime/`；不在 worktree 创建第二份 `.loopx/registry.json`；仅测试临时目录/隔离 `LOOPX_TMP_DIR`。
8. **授权与流程**：Gate1/Gate2 仅授权人触发；合入只走 `loopx-flow merge`；实现切片独立 PR/独立 Gate2；冻结 `00`–`04` 不由切片修改，语义变更先走 Spec 修订 PR 与 Gate1；不自我审批/不伪造通过。
9. **诚实证据与版本**：不发明未来版本号、日期、排期、Goal/Todo ID 或 change-quality 收据；不把未执行/未验证写成 PASS；六结果语义按实际命令与门禁事实分类。
10. **文档与结构**：行为变更先改 PRD/Design 并立 ADR（本 Phase 0 已提供 Proposed 锚点，接受与命名迁移由 Gate1 授权人裁决）；巨型模块仅语义拆分，不按行数裁剪行为；保留 Phase 0 文档结构可追溯性。

## 10. 任务清单（执行入口）

- [ ] Phase 0：提交 ADR Proposed、README 登记、PRD/Design 锚点与 6 个 capsule 文件；干净树运行 §4.1 全部命令并回填 `05-evidence.md`；推送分支、开 Ready（非 Draft）PR、报告 PR 编号/URL/HEAD OID/验证证据；不自审、不 Gate1/Gate2、不合并。
- [ ] Gate1（授权人）：评审 ADR 0038 与契约，决定接受/命名迁移/Goal 绑定（如适用）并授权冻结。
- [ ] `Story-S1`：按 §6 写范围实现 registry/路径解析统一；delete-first 重复默认；更新/新增测试；干净树 doctor + verify；独立 PR/Gate2/merge。
- [ ] `Story-S2`：按 §6 实现 A1 协商核心、裁决矩阵、`resolution` 可观测与缓存指纹、manifest/`retire_when` 求值基础；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S3`：按 §6 实现通用引擎 + 仓库 pack + 外部仓离线 L0/L1 + D6 保持 + 空壳 delete-first + P1/P2/P5/P6 + preflight pack 化；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S4`：按 §6 删除评审同步双轨 + PR 正文迁移 + 单一宿主委派 + P7/P3/P4；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S5`：按 §6 实现 P8/P9/P10 + 原生委托 + 语义拆分；测试与验证；独立 PR/Gate2/merge。
- [ ] `Story-S6`：按 §6 工具迁 pack `tools/` + 包面/真实 tarball + 最终 slimming 基线 + 最终 `05-evidence.md` 汇总；全量验证；独立 PR/Gate2/merge。
- [ ] Feature 终验/归档：按既有 Feature 多 PR 生命周期完成最终验收与归档；所有切片契约/证据与 D6/delete-first/retire_when 审计齐全。
