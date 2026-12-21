# thin-shell-capability-adapter — 01-decisions

- **Feature**: `thin-shell-capability-adapter`
- **Status**: PROPOSED（Phase 0 Spec Anchor；Gate1 待授权人审批，冻结前不进入实现）
- **Phase**: Phase 0 — Contract Capsule（规格/契约/文档）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **锁定 Owner 决策**: A1 + B1 + C1（不可推翻或弱化；见 D1–D3）
- **Proposed ADR**: ADR 0038（`docs/adr/` 下带 `ADR-` 前缀的 Proposed 文件，登记于 `docs/adr/README.md` Proposed 待决区；Gate1 授权人裁决接受与命名迁移）
- **关联产品契约**: [PRD](../../../docs/prd/loopx-workflow.md) 的 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`；[Design](../../../docs/design/loopx-workflow-design.md) 第 14 节
- **决策依据**: 只读研究文档 `loopx-workflow-thin-shell-architecture-20261220.md`（2026-12-20）§0–§4 与基线源码实证；引用约定 `wf:<path>:Lx-Ly` / `loopx:<path>:Lx-Ly`

## D0 Phase 0 Spec Anchor 边界

- **Status**: LOCKED
- 本 PR 仅交付 `specs/features/thin-shell-capability-adapter/{00-INDEX,01-decisions,02-prd,03-stories,04-contract,05-evidence}.md`、`specs/features/thin-shell-capability-adapter/slices/S0-contract.md`…`S6-contract.md` 七个独立锚点（S0 非 Story 预置 + S1–S6 切片）、带 `ADR-` 前缀的 Proposed ADR 文件、`docs/adr/README.md` Proposed 登记，以及 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md` 第 14 节 Proposed 锚点；总计 17 个 docs/specs Markdown 文件。
- **零生产面变更**：不修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`slimming-baseline.json`、`skills/`、`templates/`、`.github/` 或任何其它项目；不移动既有 ADR；不修改检查器或测试。
- 不运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或未授权 `merge`；不向 `main` 直接推送；不自我审查/自我批准；不合并 PR。仅允许在隔离临时目录与只读前提下生成 `--prepare` 模板（若执行，结果如实记录；无论如何不写 contract/registry）。
- 不触碰 `~/.loopx/registry.global.json` 或 live `.runtime/`；不在本 worktree 创建第二份 `.loopx/registry.json`（ADR-0027 规则，并入 ADR-0008）。
- 不发明未来版本号、发布日期或排期；实现切片只用 `S0` 预置与 `S1`–`S6` 标识。所有未实测结果不写成 PASS，不伪造 LoopX change-quality 收据或 Gate 通过结论。
- 实现切片必须通过独立 PR、独立 Gate2 与 `loopx-flow merge` 合入；Phase 0 不创建 LoopX Goal、不写 registry；Gate1 授权记录由授权人决定。

## D1 [A1] 能力真相源与协商方式

- **Status**: LOCKED（Owner 选择 A1；不得退回 A2 或以 polyfill 静默覆盖原生）
- **上下文/源码实证**：
  - 当前 `lib/capability-probe.js` 为 workflow 侧硬编码 14 项能力表 + 三层探针（`--help` 签名、`schema_version` 白名单/payload 契约、`--version` 软提示），`ANCHOR 2.4.2`、兼容 `2.3.0/2.4.2`，未消费 LoopX 原生能力目录（`wf:lib/capability-probe.js:L19-L158`）。
  - LoopX 原生已提供 `capability list/show/inspect` 与目录/详情包 `loopx_capability_catalog_v0` / `loopx_capability_detail_v0`，含能力状态、provider readiness 与 `implemented_protocols`（`loopx:loopx/capabilities/catalog.py:L54-L56,L349-L415`）；扩展清单已有 `requires_loopx_api` 整数兼容评估（`loopx:loopx/extensions/manifest.py:L706-L741`）。
  - 目录不包含每个 CLI flag/输出字段的完整契约；执行前仍需签名与 payload 探针，因此目录只能作发现/状态层，不能替代执行契约层。
- **决策（决策规程）**：
  1. **发现层（可选、廉价）**：LoopX 可用且支持 `capability list/show --format json` 时，经唯一 adapter `lib/adapters/loopx.js` 读取并校验目录/详情 schema，取得能力存在性、status、provider `ready`、`implemented_protocols` 与 entry command。读取失败或旧版无命令不得误判为“无能力”。
  2. **执行契约层（权威）**：沿用现有三层探针语义；签名不匹配、命中白名单外 `schema_version` 或 payload 契约失败一律 fail-closed。缓存键须包含 `loopx` 真实二进制路径/版本、目录摘要、协议 schema 集合与探针版本，任一变化失效重算。
  3. **裁决表**：

| 场景 | 原生目录/探针事实 | 裁决 | 开关与修复 |
|---|---|---|---|
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true`，或 `default_enabled: false/未知` 且有显式启用证据），`provider_state.ready: true`，协议探针通过 | 兼容 | `native`（永远优先；含 `status_floor: experimental` + 能力 status `experimental` + 显式启用 + ready + 探针通过；即使 polyfill 开关开启） | 不启用 polyfill；任何 polyfill 不得接管 |
| 目录可用，能力已声明，已启用，`provider_state.ready: true`，status 有效且 rank ≥ `status_floor`，但协议/签名/payload 不兼容、失败或未知 | 不兼容/未知 | `blocked`（fail-closed） | 禁止 polyfill 接管；不自动重试 polyfill；输出缺失协议与升级/修复命令 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，`provider_state.ready: true`，但 `default_enabled: false/未知` 且无显式启用证据 | 未启用/无显式启用证据 | `blocked`（fail-closed；不得判 `native`，也不得当作能力缺失走 polyfill） | 提示显式启用或配置修复；polyfill 开关不得接管 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true` 或显式启用证据），但 `provider_state.ready: false/缺失/未知` | provider 未就绪 | `blocked`（fail-closed；不得判定为能力缺失、不得走 polyfill、不自动重试） | 输出 provider 就绪修复/等待诊断；polyfill 开关不得接管 |
| 目录可用，能力已声明，已启用且 `provider_state.ready: true`，但 status 有效且 rank < `status_floor` | 低于显式 floor | `blocked`（不得判 `native`；不得被 polyfill 覆盖） | 提示升级原生或合规调整显式 floor；不得当缺失 |
| 目录可用，能力已声明，但 status 缺失/未知/枚举外，无法确认 rank | 状态未知/枚举外 | `blocked`（fail-closed） | 不得推断为缺失或低于门槛；输出未知状态诊断 |
| manifest 的 `status_floor` 缺失或不在枚举内 | 不适用 | manifest 校验失败并 fail-closed，不进入 native/polyfill 裁决 | 拒绝加载；不得默认 ready |
| 目标能力未确认：manifest 使用 `04-contract.md` §7.2 唯一未确认形态（`target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`；非目录明确缺失/未声明，也不是已声明原生能力或探针事实） | 未确认目标 | polyfill 的 `switch` 生效为开启（`enabled_by_default: true` 且未被显式禁用，或 manifest 开关 `default: enabled`）且本地自检通过 → `polyfill`，`resolution` 必须披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、本地自检失败或未知）必需能力 `blocked`、可选能力 `WARN` | 永不判 `native`，不得复用“目录明确缺失/未声明”行或猜测/查询目录；披露目标未确认与不退役修复说明；开关开启仅影响本行是否允许本包 polyfill，不改变原生优先 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用，`provider_state.ready: true`，目录/探针明确目标协议 `not_declared`（非执行错误/未知） | 目标协议未声明 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅明确未声明才按 `switch` 裁决；必需能力关闭开关不得静默降级 |
| 目录可用，能力明确不存在/未声明 | 缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅在明确缺失时按 `switch` 裁决 |
| 目录不可用（旧版 2.3.0 无目录、读取失败、未知目录 schema）且旧三层探针确认原生存在且兼容 | 探针兼容 | `native`（即使 polyfill 开关开启；不得因缺目录判缺失） | 不启用 polyfill；不因目录缺失新增阻断 |
| 目录不可用且旧三层探针确认原生存在但不兼容 | 探针不兼容 | `blocked`（fail-closed） | 禁止 polyfill 接管覆盖 |
| 目录不可用且旧三层探针明确报告目标能力/协议缺失（未声明/`not_declared`，非错误/未知） | 仅明确缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 按开关裁决；必需能力关闭开关阻断 |
| 目录不可用且旧三层探针执行失败、结果未知或无法判定 | 未知 | `blocked`（fail-closed） | 禁止推断为缺失，禁止 polyfill 接管 |

  本表 14 行与 `04-contract.md` §7.0 权威 A1 裁决表逐行等价；`status_floor` 唯一允许枚举与顺序见 `04-contract.md` §7.2：`experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，manifest 缺失/枚举外 fail-closed。`status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性为独立维度：`status_floor: experimental` + 显式启用 + `provider_state.ready: true` + 探针通过必须判 `native`；能力已声明 + `provider_state.ready: false/未知` 必须判 `blocked`（不得当缺失/polyfill）；`default_enabled: false/未知` 且无显式启用证据必须判 `blocked`（不得判 native/缺失）。只有明确缺失/目标协议 `not_declared`，或“目标能力未确认”行且 `switch` 生效开启并通过本地自检时才按开关进入 polyfill；`capability_id: null` 的未确认目标必须独立走该行（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需能力 `blocked`、可选能力 `WARN`；永不判 `native`、不得当作目录明确缺失或已声明原生能力，禁止原生委派且 `retire_when` 恒 false）。
  4. **旧版兼容**：LoopX `2.3.0` 等无目录命令的版本**先运行现有三层探针**：探针兼容且原生存在 → `native`（即使 polyfill 开启）；原生存在但不兼容 → `blocked`（禁止 polyfill 接管）；只有探针明确确认能力/协议缺失（非执行错误、未知或无法判定）才按开关裁决；探针失败/未知一律 `blocked` fail-closed。不得因目录缺失新增阻断、不得弱化既有 BLOCK/WARN 分级与测试。
  5. **无拆分权威/无静默降级**：绝不在原生执行失败后自动改用 polyfill 重试；只有原生完全没有声明该契约时 polyfill 才可接管；原生负责的写入、Gate、change-quality 严格收据与 Goal 验收只由原生写。
  6. **可观测性**：`doctor`、`status --next --format json`、`pre-review --json` 输出机器可读 `resolution`/能力解析清单与 `retire_when` 求值状态；缓存命中仅省探测时间，不改变裁决。
  7. **版本体系**：不新增 workflow 私有协议版本；只消费/校验原生 `requires_loopx_api`、各协议 `schema_version` 与目录 schema；目录缺口反馈上游按既有机制演进，或作为本地探针显式待补契约，不建第二注册表。
- **理由**：同时覆盖内置与 extension 提供的能力、保留 2.3.0 兼容、与 `REQ-CAPABILITY-1` 的能力探针和 `REQ-AUTHORITY-1` 单一权威一致；避免版本硬编码误判。
- **否决**：A2 静态版本矩阵（无法覆盖 extension/provider 动态能力，易出现版本够但命令缺失或反之）；A3 立即要求上游统一消费契约（长期方向记录，不在本决策假设排期，不新建独立协商服务/版本号）；只读目录不做探针（flag/字段级失配会静默降级）。
- **实现归属**：S2（协商核心、resolver、manifest/`retire_when` 加载与求值、doctor/status-next/pipeline 接线）；S3 在 pre-review 输出中接入并消费 pack。

## D2 [B1] Polyfill 载体、delete-first 清理与无损退役

- **Status**: LOCKED（Owner 选择 B1；不得改为只靠 `// shortcut:` 或独立扩展包承载核心 polyfill）
- **上下文/源码实证**：
  - 评审双轨并存：宿主委派薄宿主协议（`wf:lib/review/host-delegation.js` 1002 行、`result-normalizer.js` 587 行、`verify-fixes.js` 791 行）与同步回退路径（`wf:lib/workflows/authentic-review.js` 559 行、`lib/review/pipeline-steps.js` 626 行、`state-kernel.js` 808 行、`model-runner.js` 280 行、`bundled-runner.js` 225 行、`prompt-builder.js` 421 行等）并存。
  - 已弃用空 re-export 壳：`wf:lib/domain/acceptance-tree.js`（31 行）与 `acceptable-tree.js`（13 行），仅保留历史导入别名；`lib/infra/acceptance-rules.js` 与 `lib/domain/verify-tree.js` 节点仍引用它们。
  - 行内 `// shortcut:` 现有实际仅 `feature-identity.js:L78`（`target=ADR-0036; remove-by=Wave-4`）等处；缺少“能力级开关 + 对等测试 + 机器可判退役条件”的模块级载体。
  - 多个模块超千行（`auth-gate.js` 1353、`evidence-builder.js` 1695、`review-governance.js` 1022、`prove-surface.js` 1544 等），其中源码仓工具/治理逻辑与运行时混放（见 D3）。
- **决策**：
  1. **Delete-first 清理（须在对应切片同一 PR 完成）**：
     - 遗留同步评审回退双轨：删除 `lib/workflows/authentic-review.js` 的同步模型审查路径及仅被其使用的 `lib/review/pipeline-steps.js`、`state-kernel.js`、`model-runner.js`、`bundled-runner.js`、`prompt-builder.js` 等专属模块（逐项以引用图复核，不误删共享支撑；共享模块在 P7 manifest `owned_paths` 登记）；PR 正文生成能力迁至既有 `lib/pr/body-generator.js`/`lib/review/pr-body.js` 路径，不保留空壳；不新增第二条评审调度器。
     - 空 re-export 壳：删除 `lib/domain/acceptance-tree.js`、`lib/domain/acceptable-tree.js`，同步清理 `lib/infra/acceptance-rules.js` 回退 require、`lib/domain/verify-tree.js` 节点 `input_refs`/`unit_tests` 与对应测试；术语统一为 LoopX Goal 级 `AcceptanceTree` 与仓库级 `VerifyTree`。
     - 重复解析：删除 `lib/paths.sh` 的本地 registry 默认实现（收缩为 Node 薄包装）、`scripts/preflight-check.sh` 的第三份 `resolve_loopx_bin`（复用 Node 解析器）；`runtime.js` 与 `paths.sh` 统一走单一 registry 解析，外部仓不再默认 `<root>/.loopx/registry.json`。
     - 与原生重叠检查：change-quality 结果校验、pr-review 检查、delete-first 退役校验等优先委托原生；仅在原生未声明等价协议时由 polyfill 承接，并登记退役条件。
  2. **Polyfill 单元形态**：包内 `lib/polyfills/<id>/` 至少含 `manifest.js`、实现入口（`impl.entry`）与可求值 `retire_when`；对等测试在 `tests/unit/polyfills/<id>-*.test.js`。`wf_polyfill_manifest_v0` 唯一机器 schema 以 `04-contract.md` §7.2 为准，字段同形：`schema_version`、`id`、`target_native`（`capability_id`、`protocols[{id,schema_version}]`、`status_floor`、`must_be_declared`）、`enabled_by_default`、`switch{kind,name,default}`、`impl{entry,owned_paths}`、`parity_suite`、`replay_fixtures[]`、`retire_when`。`target_native.capability_id` 在能力已确认时必须为目录/探针可验证的非空字符串，禁止空串/占位/猜测；能力整体未确认时唯一合法形态为 JSON `null` + `protocols: []` + `must_be_declared: true`，裁决严格走 §7.0 未确认目标行（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需能力 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false，validator 接受该唯一形态并拒绝伪造/缺 flag）。`status_floor` 允许枚举与门槛顺序固定为 `experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，枚举外或缺失 fail-closed；不得出现顶层 `owned_paths`、字符串 `impl` 或 `{env,config}` 混合样例。
  3. **不新增第二能力注册表**：manifest 只做目标原生 capability/protocol 外键映射与本包实现声明；目标协议当前不存在必须标 `must_be_declared: true`，不得伪造已存在协议；能力 ID/status/readiness 以原生目录与探针为唯一真相源；未确认目标只使用 §7.2 唯一 `capability_id: null` 形态，全部按 §7.0 未确认目标行裁决（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false）。`// shortcut:` 继续管理内部行内临时分支（`REQ-SHORTCUT-1`），不替代模块级 manifest 与 `retire_when`。
  4. **`retire_when` 机器可判**：schema `wf_polyfill_retire_when_v0`，`all` 条件支持 `native_capability`（按 §7.0/§7.2 枚举达到 `status_floor`、provider ready、已启用/显式启用证据成立且 capability 已确认；`capability_id: null`/未确认恒 false）、`native_protocol`（协议/命令已声明且探针通过；未声明或能力未确认恒 false）、`parity_suite`（pass）、`replay_fixtures`（无回归）、`resolver_ci`（由非循环条件与回执有效性合取求值 `retire_ready === true`）。`parity_suite`/`replay_fixtures` 消费既有不可变测试基线提交 **B**（R 的严格祖先，含实现/manifest/fixtures）对应的 `wf_polyfill_retirement_receipt_v0`（提交于 R，`baseline_revision` = B，不得写 R/D/E 自身哈希、不得预填 D 结果）；回执以 B 树重算 digest/指纹并固化对等/回放结果，R 身份由 E 的 `receipt_commit`/`receipt_digest` 外部绑定。回执缺失/陈旧/摘要不符/自哈希占位则 false；细则见 `04-contract.md` §7.3/§7.5。
  5. **无损退役协议（B→R→D→E 回执链 + 离线底线）**：对等基准是原生协议 schema 与归一化 verdict/receipt/错误码/退出码/只读或显式写入副作用；同一组 golden fixtures 跑 native/polyfill 零差异或有书面豁免；影子比对只读不双写，权威执行只选一路。测试基线 **B** 是已存在且不可变的祖先提交（含 polyfill 实现/manifest/对等套件/fixtures）；回执提交 **R** 只新增 `specs/features/<feature>/retirement-receipts/<polyfill-id>.json`（`wf_polyfill_retirement_receipt_v0`，`baseline_revision`=B，含可重算指纹、原生状态/探针、对等/回放结果与 `retire_ready`，不含自身提交哈希、不预填 D 结果）；删除提交 **D** 是 R 严格后代，`git diff R..D --name-status` 仅允许 `D`/`M`：`D` 必须精确覆盖期望删除集合（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js`），不得有 `A`/`C`/`R`/`T` 或范围外 `D`；`M` 仅允许 R 树已存在且同时属于执行该退役的所属切片（S3/S4/S5）锚点 `Allowed Write Scope` 的白名单伴随清理——`slimming-baseline.json`（D 提交仅删除自有已删除/修改模块的过期行或下调对应缩小行、不新增/不上调、不改其它切片行，R 基线引用被删路径时必需），以及该锚点内、R blob 字面引用 `lib/polyfills/<id>/`/manifest/`LOOPX_DISABLE_POLYFILL_<ID>` 的既有共享 dispatcher/调用方/import-export/测试文件（仅移除或重定向开关分支、导入导出、注册或测试引用，可重定向到既有原生/共享模块；不得新增实现、新文件、兼容 shim、第二实现或新 polyfill 引用；不得修改 `05-evidence.md`、`docs/adr/*.md`、设计文档或任何锚点外路径；未知/锚点外/白名单外 `M` 拒绝；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`，若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1）；不得保留兼容 shim/第二实现，P1/P2 仅删除重复 adapter/节点。随后验证提交 **E** 是 D 严格后代并只新增 `retirement-receipts/<polyfill-id>.verification.json`（`wf_polyfill_deletion_verification_v0`，绑定 B/R/D 提交、R 回执摘要、D tree/diff 摘要、`delete_first_verified`、D 零引用与 P1/P2 D 上无 LoopX 旅程结果）。退役 PR 在**合入前**以 PR 分支对象为权威校验 B→R→D→E 严格祖先链与摘要/字节绑定、`R..D` name-status 白名单并由所属 S3/S4/S5 切片更新自身锚点内 `slimming-baseline.json` 行（S6 不执行 D 删除，仅最终基线审计、自身模块行写回与证据汇总），不在 D HEAD 重算已删套件；合入前将 B/R/D/E 推至持久不可变 `refs/loopx/retirements/<polyfill-id>/{B,R,D,E}`（命名空间不允许时回退附注 tags `refs/tags/loopx-retirements/<polyfill-id>/{B,R,D,E}` 并在 PR 记录实际 ref 名，只增不移动不删除）。因 `loopx-flow merge` 是 `gh pr merge --squash --delete-branch`，合入后不得在 squash 后的 `origin/main` 上用 `git log`/`merge-base` 重放 R/D/E 祖先或查找原始 R/D 提交，改为校验可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内回执/verification 字节摘要同 E 且 S 唯一引入 verification 路径并产出 `wf_polyfill_post_merge_audit_v0`；新 clone 拉取持久 refs/tags 后按树/字节绑定重跑校验，refs 不可恢复/不可重算时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露，不得声称合入后可复现。合入前验证是权威边界；拒绝自哈希/回执缺失/摘要不符/指纹漂移/陈旧。P1/P2 永久保留通用引擎/仓库 pack 的离线 L0/L1 与 fail-closed 写范围守卫；其 R 回执必须 `offline_value_check.required: true`，D 上真实执行安装态无 LoopX 外部仓旅程并由 E 验证回执记录 `no_loopx_installed_package_journey: "pass"`（真实 command/exit_code/observed）及离线 L0/L1/守卫观察，否则禁止退役，不得删给原生、弱化为 WARN 或仅在线。
  6. **P1–P10 映射**：P1 VerifyTree 本地三层引擎/通用 L0/L1 节点 → S3（退役仅删 polyfill 重复适配/节点副本；通用引擎/pack 的离线 L0/L1 永久保留，无 LoopX 安装包旅程为退役前置）；P2 write-scope 切片子集守卫 → S3（退役仅删重复适配，通用引擎/pack 的离线 fail-closed 写范围守卫永久保留且不得弱化为 WARN/仅在线，无 LoopX 旅程为退役前置）；P3 PR 主题冲突/重复主题（`loopx_topic_v2`）→ S4；P4 启动前语义查重只读建议（非阻断）→ S4；P5 工作流文档规范检查（归仓库 pack）→ S3；P6 仓库级架构/棘轮/shortcut/包元数据/单批准守卫（通用引擎 + 仓库 pack，delete-first 子集优先委托 `anti-entropy`）→ S3；P7 薄宿主评审委托包装（宿主提交/归一化/verify-fixes）→ S4；P8 本地四门禁收据桥接与 gate-cache（缓存键含协商指纹与原生版本/协议版本）→ S5；P9 证据组装器（六问/验证矩阵/sources/05-evidence）→ S5；P10 Feature 多 PR 生命周期/归档/closeout 判定 → S5。上述 P1–P10 若目标能力未确认，均唯一使用 `capability_id: null` + `protocols: []` + `must_be_declared: true` 形态并走 §7.0 未确认目标行（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不 `native`、禁止原生委派、`retire_when` 恒 false）。目标原生协议/退役条件机器契约以 `04-contract.md` §7 为唯一规范。
- **理由**：保持单一 npm 包与离线可用，能力级声明与开关可由 `doctor`/`status --next` 直接呈现；delete-first 消除双轨与兼容壳，对等测试使退役可验证。
- **否决**：B2 仅扩展 `// shortcut:`（无法表达能力开关、对等与机器退役，且到期可能强删/永不到期；保留为内部辅助）；B3 独立 npm 包/扩展（核心离线能力须无 LoopX 可跑且节点要求不同，增加安装摩擦/双重生命周期/第二权威风险）。
- **实现归属**：S4（双轨 delete-first 与 P7/P3/P4）；S3（空壳 delete-first 与 P1/P2/P5/P6）；S5（P8/P9/P10 与原生委托）；S6（最终基线审计、自身模块行写回与证据汇总）。

## D3 [C1] 仓库级治理归属、通用引擎与仓库 pack

- **Status**: LOCKED（Owner 选择 C1；不得退回 C3 或整体委托 C2）
- **上下文/源码实证**：
  - 本地 registry 默认冲突：`wf:lib/workflows/runtime.js:L86-L98` 与 `wf:lib/paths.sh:L100-L109` 默认 `<root>/.loopx/registry.json`，与全局/项目级 registry 真相源方向及外部仓零侵入承诺不一致；`scripts/preflight-check.sh:L118-L161` 另有第三份 `resolve_loopx_bin`。
  - 硬编码源码仓规则：`wf:lib/write-scope-guard.js:L277-L282` 白名单 workflow PRD/Design；`wf:scripts/docs-static-check.js:L99-L100` 硬编码 workflow PRD/ADR；`wf:lib/domain/verify-tree.js:L176-L567` 30 个节点输入绑定 `lib/...`、`scripts/lint-runner.js`、`specs/features`、`docs/adr`；`wf:scripts/preflight-check.sh:L258-L275` 硬编码 7 个核心技能；`wf:lib/workflows/pre-review-check.js:L238-L251` 对存在 `<root>/scripts/arch-guard.js` 的仓运行源码仓规则。
  - 源码仓专属代码与运行时混放并随 npm `files`（`bin`/`lib`/`scripts`/`skills`/`templates/gitignore.template`）发布：`prove-surface.js`、`blind-review.js`、`lint-runner.js`、`branch-protection.js`、`prove-freshness.js`、`setup-branch-protection.sh` 等；同时 v1.2.4 D6 要求源码 checkout 安装态仍执行完整治理。
- **决策**：
  1. **通用治理引擎 + 仓库 pack**：引擎负责树执行、节点/扫描器接口、摘要、收据、结果呈现与规则加载；仓库 pack（至少 `lib/packs/loopx-workflow/` 与外部仓默认通用 pack）声明节点目录、扫描器、文档契约、仓库专属写范围白名单、核心技能清单与工具入口。`isLoopxWorkflowSourceTree` 仅作默认 pack 选择器。
  2. **移除通用路径硬编码**：`write-scope-guard.js`、`docs-static-check.js`、`verify-tree.js`、`preflight-check.sh` 中源码仓专属路径/技能清单迁入仓库 pack；通用引擎不得引用 `docs/prd/loopx-workflow.md` 等固定路径；`pre-review-check.js` 按 pack 选择 applicable 节点/扫描器。
  3. **外部仓有意义离线面**：外部仓零配置使用通用 pack 执行通用适用的本地 L0/L1（如语法/卫生、结构化/写范围、通用文档引用等），不适用节点显式披露原因且不伪造 PASS；不再以“大面积 skipped”冒充结果。`init`、`doctor`（缺 LoopX 降级诊断）、`pre-review --l0-only`、只读 `status` 与本地 todo 投影保持离线可用。
  4. **保留 v1.2.4 D6 与迁移归属**：`loopx-workflow` 源码 checkout 通过已安装全局 CLI 仍执行完整严格治理（ADR 索引/引用、治理不变量、VerifyTree 漂移/孤儿、包元数据、用户文档、L0 棘轮、单批准权威、既有安全测试等）；源码仓专属工具迁入源码仓 pack `tools/` 后不得破坏源码检出可解析性，也不在外部仓默认执行路径中。`lint-runner`、`docs-static-check`、`l0-ratchet` 由 S3 迁入；`prove-surface`、`blind-review`、`branch-protection`、`setup-branch-protection.sh`、`prove-freshness` 由 S6 迁入；所属切片保留旧路径为无业务逻辑薄委托入口并删除重复实现，全部调用方/CI/测试/旧路径 owner 以 `04-contract.md` §6.3 矩阵为准（含 `auth-gate`/`merge`、Proof CI、`agent-context-eval` 与 packaging/verification-harness 测试）。
  5. **Pack 信任边界**：加载 fail-closed；只允许显式启用/已提交且解析在仓内的受控声明与脚本，不静默执行目标仓任意未声明代码；pack 不得成为绕过 Gate/审批/安全断言的旁路。
  6. **统一 registry/路径解析**：Node 单一实现遵循 `LOOPX_REGISTRY` 显式优先及现有 LoopX 运行时/全局默认解析；外部仓不再默认 `<root>/.loopx/registry.json`；显式路径无效或无法解析 fail-closed；linked worktree 绑定主 checkout canonical registry 的既有行为不变，不创建第二份 registry，本地残留由诊断显式报告。`lib/paths.sh` 收缩为调用 Node 的最小薄包装，`scripts/preflight-check.sh` 删除重复 `resolve_loopx_bin` 并复用同一解析器。
  7. **逐项委托原生**：change-quality 是交付质量收据唯一所有者；anti-entropy 覆盖的 delete-first 退役 diff 校验仅在原生 capability 按 §7.0 全部条件满足消费门槛时委托（status 有效且达显式 floor 含 floor=experimental+status=experimental、已启用/显式启用证据成立、provider ready、探针通过；默认关闭无显式启用或 provider 未就绪为 blocked，不视为缺失），未满足时明确走已声明 polyfill 或阻断诊断，不伪造原生结论。
- **理由**：外部仓获得真实通用本地门禁，源码仓严格性不降，pack 为 P5/P6 等规则提供明确归属与退役条件，并为源码仓工具迁出运行时默认路径提供载体。
- **否决**：C2 整体委托原生 L2/L3 挂载 pack（依赖在线 LoopX、机器私有配置、仅 advisory/L2/L3 定位，破坏外部仓离线 L0/L1 与可提交复现规则）；C3 维持现状（硬编码、双轨、无退役条件与 skipped 误报持续；即使 C3 也须先修 registry 与协商，但 Owner 已选 C1）；pack 静默执行任意仓内脚本或放宽 Gate/安全断言。
- **实现归属**：S1（registry 解析统一与 `paths.sh` 收敛）；S3（通用引擎、仓库 pack、本地治理 polyfill、preflight 去重与技能 pack 化、空壳删除）；S6（源码仓工具迁入 pack `tools/`、包面与最终整合；保留 D6）。

## D4 六条不变量与永久薄壳职责

- **Status**: LOCKED（所有切片验收必须保持）
- **六条不变量**：
  1. 单一原生执行边界：只有 `lib/adapters/loopx.js` 执行 `loopx`、只有 `lib/adapters/gh.js` 执行 `gh`；workflows 不直接 spawn、不自行 `process.exit()`；由 `scripts/arch-guard.js` 与新增 pack/polyfill 规则守护。
  2. 不建第二状态权威：Goal/Todo/Lease/Gate/质量收据/验收执行权威在 LoopX；本地只允许可丢弃运行态（`.loopx/tmp`、`.loopx/cache`、`.loopx/state/...`）并受 `.gitignore` 管理块覆盖。
  3. fail-closed，绝不静默降级：无原生且无启用 polyfill → 阻断并给修复命令；原生存在但不兼容 → 阻断且不允许 polyfill 覆盖；可选能力缺失才 WARN。
  4. Polyfill 先声明、后可退役：同一能力同一时刻只允许一个生效实现；manifest 声明目标原生契约、开关、对等测试与 `retire_when`；退役 delete-first。
  5. 保留离线价值面：无 LoopX/无 gh 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status` 与本地 todo 投影可用。
  6. 不新增第二套能力注册表：能力 ID 以原生目录为准；manifest 只做外键映射与本包实现声明。
- **永久薄壳职责（不迁移为 polyfill）**：CLI 兼容与退出码/帮助契约；跨权威只读绑定与投影；人类断点与授权策略（Mode A/B、Gate1/Gate2、epoch/rebind、批准真实性）；PR/Feature 胶囊与交付生命周期语义；确定性下一步与技能路由；人与 Agent 的产品表面、错误诊断与修复指引；接入隔离与 pack 选择；Escalation 与 WARN/BLOCK 策略。

## D5 交付切片与验收纪律

- **Status**: LOCKED
- 实现拆分非 Story 强制前置预置 `S0` 与 6 个业务切片 `S1`–`S6`，写范围按单契约文件逐片绑定、显式共享 token 有序写权且可独立授权（精确 token、共享表、AC、验证见 `04-contract.md` §2/§6）：**S0** Pre-S1 Contract-Binding Integration（`lib/contract-binding.js` 单一选择器 + `lib/write-scope-guard.js` 切片锚点严格模式（禁用 `buildCheckVerdict` 全部隐式 allowlist 放行，仅接受锚点显式 token，切片分支改 04/05/PRD/Design/ADR/其它锚点 exit 1）接入 `pr`/`pre-review`/`todo`/`check`/`review` 实时 scope guard，按分支/PR/CLI 身份选择对应 `slices/<Sn>-contract.md` 或主 `04-contract.md`，不 union、不回退，主契约维持 Phase 0 文档范围身份并拒绝实现路径、跨片拒绝，S0 锚点 9 精确 token（含 `lib/write-scope-guard.js` 与 `slimming-baseline.json` 按 §4.2 有界写权），未合并不得开始 S1）；S1 registry/路径解析统一与 `paths.sh` 收敛；S2 协商核心（A1）与可观测输出；S3 通用治理引擎 + 仓库 pack + P1/P2/P5/P6 + 空壳删除 + preflight pack 化；S4 评审/PR 双轨 delete-first + P3/P4/P7；S5 证据与交付生命周期 P8/P9/P10 + 原生委托；S6 源码仓工具迁入 pack `tools/`、包面、最终基线审计与自身模块行写回及证据汇总（不执行 D 删除/不删除 `lib/polyfills/**`）。S0–S6 对 `slimming-baseline.json` 均仅按 `04-contract.md` §4.2 有界写权处理本片锚点内实际新增/修改/删除生产模块的精确行（新增登记实测指标；合同所需实现实际改动自身既有模块时按实测精确调整并记录依据与前后值、不设余量；删除/缩小则删除/下调；禁止越界改他片行或无依据抬高无关阈值；S6 负责登记/调整自身新 pack 工具与旧工具行并最终审计全部 S0–S5 行），P1–P10 的 D 退役删除与伴随清理仅由所属 S3/S4/S5 在各自锚点内执行。
- 依赖顺序：`Phase 0 → Gate1 授权冻结 → S0 → S1 → S2 → S3 → S4 → S5 → S6 → Feature 终验/归档（按 ADR-0030 流程）`；S0 由 Gate1 冻结记录指定的 Pre-S1 Integration Owner / `workflow-platform` 维护者负责，从 `origin/main` 开 `feature/thin-shell-capability-adapter/S0`，独立 PR、独立 Gate2、`loopx-flow merge`，不得由 S1–S6 worker 顺带提交或自批。Gate1 冻结对象为主契约 `04-contract.md` 的 Phase 0 的 17 个文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；按规范 `ADR-NNNN` 命名与同后缀只命中 Proposed ADR 0038，不命中 `ADR-003*9-...`；这是受限匹配而非任意全路径单文件排他，未来迁移 `NNNN-` 文件名须随 Spec 修订与检查器精确引用支持一并调整）与七个独立锚点 `slices/S0-contract.md` 与 `slices/S1-contract.md`…`S6-contract.md`（各锚点只含 §6.1 对应行精确 token，单契约文件绑定，不取并集；S0 9、S1 13、S2 12、S3 52、S4 33、S5 31、S6 27；显式共享仅限 §6.2 表列全切片 `slimming-baseline.json`、S0 与 S3/S4/S5 接线文件及主契约-S6 `05-evidence.md` 的有序写权）；S1 前须按单契约文件逐片记录 `write-scope-guard check-subset` 正例（每锚点自身范围 exit 0）、负例（任意有序跨片 `Si ∪ Sj` 42/42、主契约叠加实现路径、`ADR-003*9-...` 非匹配 exit 1）及冻结 SHA256，且校验 21 组无序 token 交集与 §6.2 共享表一致；切片锚点 live 守卫必须启用严格模式并经临时仓负例（S3 改 04/05/PRD/Design/ADR/其它锚点 exit 1；合法 S3 路径 exit 0）验证，最终门禁以 S0 接入的 live `pr create --write-scope`/`pre-review --l0-only`/`todo`/`check` 回归为准，不得以人工 `check-subset` 替代；每片（含 S0）独立 PR、独立 Gate2、经 `loopx-flow merge` 合入，仅声明对应锚点范围，不修改冻结 `00`–`04` 或同一 `05-evidence.md`（`slimming-baseline.json` 由各片按 §4.2 有界写权仅处理自身锚点内实际新增/修改/删除生产模块的精确行，不属 Phase 0 文档；`REQ-FEATURE-MULTI-PR-1`；唯一的 Phase 0 文档例外是 S6 最终证据汇总更新 `05-evidence.md`，其它 Phase 0 文档及 Design/PRD/ADR 仍不授权）。如冻结契约或范围需变更，另开 Spec 修订 PR 并重过 Gate1。
- 实现前先完成 ADR 0038 的授权接受/命名裁决与 PRD/Design 对应条目确认；每片在 clean tree 跑 `loopx-flow doctor`（改代码前）、`npm run verify`、对等/决策矩阵测试、真实 `npm pack` 外部仓旅程回归与 D6 守卫，证据回填 `05-evidence.md`（由 S6/最终证据 PR 统一汇总；各切片证据先入 PR 正文或约定记录）。
- 禁止：删除/弱化既有安全与治理测试；修改 `lib/infra/acceptance-rules.js` 放宽 ADR/治理规则；触碰真实/global registry 或其它仓库；伪造 change-quality 收据或 Pass；发明版本号/日期；未修订 PRD/Design 就改变行为。
