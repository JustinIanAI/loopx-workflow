# thin-shell-capability-adapter — 02-prd

- **Feature**: `thin-shell-capability-adapter`
- **Status**: PROPOSED（Phase 0 Spec Anchor；未实现）
- **Phase**: Phase 0 — Contract Capsule（规格/契约/文档）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **锁定 Owner 决策**: A1（能力真相源）+ B1（Polyfill 载体与无损退役）+ C1（仓库级治理归属与通用引擎/仓库 pack）
- **Proposed ADR**: ADR 0038（`docs/adr/` 下带 `ADR-` 前缀的 Proposed 文件，登记于 `docs/adr/README.md` Proposed 待决区；Gate1 待授权人裁决）
- **产品要求归档**: 本文为 Feature 级产品需求；权威需求 ID 已锚定在 [主 PRD](../../../docs/prd/loopx-workflow.md)（新增 4 条 Proposed 条目）与 [Design](../../../docs/design/loopx-workflow-design.md) 第 14 节，本文不重复定义新的 PRD ID。

## 1. 背景与问题陈述

LoopX Workflow 是 LoopX 控制面上的应用编排层与仓库治理薄壳，价值在强制交付协议与跨权威胶水，而非重实现原生能力。基线 1.2.4 已完成薄入口（15 行）、零运行时依赖、`init`、外部仓 L0 作用域、统一 `loopx`/`gh` 可用性、单一 LoopX adapter 与打包 tarball/Safe init/离线作用域的重大推进。但只读研究与源码审计仍识别出四类结构性耦合，直接影响外部仓离线价值、能力演进与维护成本。

### 1.1 C1 — 本地 registry 默认冲突

- `wf:lib/workflows/runtime.js:L86-L98` 与 `wf:lib/paths.sh:L100-L109` 默认把 registry 指向 `<root>/.loopx/registry.json`，与外部仓零侵入及全局/项目级 registry 真相源冲突，且容易诱导在 linked worktree 内创建本地 registry（违反 ADR-0008 的 canonical binding 规则）。
- 显式 `LOOPX_REGISTRY` 优先的既有语义及 linked worktree 绑定主 checkout canonical registry 的行为必须保留；显式无效路径须 fail-closed。

### 1.2 C2 — 重复的路径与 LoopX 解析

- `wf:lib/paths.js`（约 600 行）与 `wf:lib/paths.sh`（约 293 行）各自实现路径/版本/兼容性逻辑；`wf:scripts/preflight-check.sh:L118-L161` 又维护第三份 `resolve_loopx_bin`。
- 三份实现存在漂移风险，且 `paths.sh` 难以独立测试；应统一为 Node 单一真相源，shell 仅做薄包装调用。

### 1.3 C3 — 源码仓规则硬编码进通用路径

- `wf:lib/write-scope-guard.js:L277-L282` 硬编码 workflow PRD/Design 白名单；`wf:scripts/docs-static-check.js:L99-L100` 硬编码 workflow PRD/ADR 约束；`wf:lib/domain/verify-tree.js:L176-L567` 的 30 个节点直接绑定 `lib/...`、`scripts/lint-runner.js`、`specs/features`、`docs/adr`；`wf:scripts/preflight-check.sh:L258-L275` 硬编码 7 个核心技能；`wf:lib/workflows/pre-review-check.js:L238-L251` 按存在 `scripts/arch-guard.js` 判定运行源码仓规则。
- 结果是外部仓难以获得有意义的通用本地门禁，节点大量不适用（skipped）易被误读为通过；同时源码仓规则被耦合进每个外部仓路径。

### 1.4 C4–C10 — 重复/双轨、兼容壳、源码仓工具外泄与巨型模块

- **C4 评审双轨**：宿主委派轻量协议（`wf:lib/review/host-delegation.js` 1002 行、`result-normalizer.js` 587 行、`verify-fixes.js` 791 行）与同步回退路径（`wf:lib/workflows/authentic-review.js` 559 行、`lib/review/pipeline-steps.js` 626 行、`state-kernel.js` 808 行、`model-runner.js` 280 行、`bundled-runner.js` 225 行、`prompt-builder.js` 421 行等）长期并存，双轨安全面与回归成本高。
- **C5 空 re-export 壳**：`wf:lib/domain/acceptance-tree.js`（31 行）与 `acceptable-tree.js`（13 行）仅为历史导入别名；`lib/infra/acceptance-rules.js`、VerifyTree 节点与测试仍引用。
- **C6 源码仓工具随运行时发布**：`prove-surface.js`（1544 行）、`blind-review.js`（175 行）、`lint-runner.js`（408 行）、`setup-branch-protection.sh`（302 行）、`branch-protection.js`（204 行）、`prove-freshness.js`（386 行）、`l0-ratchet.js`（238 行）、`docs-static-check.js`（208 行）等与外部仓运行时混放于 npm `files`（`bin`/`lib`/`scripts`/`skills`/`templates/gitignore.template`），但 v1.2.4 D6 要求源码 checkout 在安装态下仍执行完整治理。
- **C7 能力探测静态表**：`wf:lib/capability-probe.js` 维护 14 项硬编码能力与三层探针，`ANCHOR 2.4.2`、兼容 `2.3.0/2.4.2`；未消费原生 `capability list/show` 目录（`loopx:loopx/capabilities/catalog.py:L54-L56,L349-L415`）与扩展 `requires_loopx_api` 兼容评估（`loopx:loopx/extensions/manifest.py:L706-L741`）。
- **C8 与原生重叠的检查**：delete-first 退役、change-quality 结果校验、PR review 检查等随后端原生能力演进出现重叠，但缺少机器可判的交接与退役条件。
- **C9 巨型模块与边界**：`auth-gate.js` 1353、`evidence-builder.js` 1695、`review-governance.js` 1022、`quality-ingest.js` 982、`merge.js` 920、`capability-probe.js` 845、`pre-review-check.js` 816、`verify-tree.js` 731、`gh.js` 705、`todo-project.js` 607 行；需按语义拆分，不以行数裁剪为目标，且受 `lib/polyfills/` 与 pack 归属约束。
- **C10 治理/离线面混用**：external repo 的通用 L0/L1 能力、源码仓专属检查、pack 规则与 polyfill 载体尚无统一归属；`feature-identity.js:L78` 还有行内 `// shortcut:` 示例（`target=ADR-0036; remove-by=Wave-4`），说明需要能力级 manifest/`retire_when` 而非仅靠行内注释。

## 2. 目标与非目标

### 2.1 目标

1. **能力真相源统一（A1）**：原生能力发现优先读 LoopX `capability list/show --format json` 目录，执行前仍以既有三层探针验证签名/payload 契约；原生存在且就绪则永远使用原生；原生存在但不兼容则 fail-closed 阻断，绝不允许 polyfill 静默覆盖；原生缺失/协议未声明且 polyfill 开启时才选择 polyfill；目标能力未确认（manifest 唯一形态 `capability_id: null` + `protocols: []` + `must_be_declared: true`）独立按未确认目标行裁决——按 §7.2 唯一有效开关（显式 `true`/`enabled` 或 `false`/`disabled` 覆盖始终优先于 `enabled_by_default`/`switch.default`；无覆盖取 `switch.default` 且 `enabled_by_default === (switch.default === "enabled")`；缺字段/不一致/非法 fail-closed）为开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需能力 `blocked`/可选 `WARN`，永不判 `native`、禁止原生委派且 `retire_when` 恒 false；旧版 LoopX（如 2.3.0）自动回退现有探针；不新增第二能力注册表或私有协议版本。
2. **Polyfill 有声明、可对等验证、可机器退役（B1）**：delete-first 清除评审同步回退双轨、空 re-export 壳（`acceptance-tree.js`/`acceptable-tree.js`）、重复 LoopX/路径解析及与原生重叠检查；剩余核心外部仓能力收敛到包内 `lib/polyfills/<id>/` manifest 模块，具备对等测试（golden fixtures 归一化零差异）、能力开关、可观测 `resolution` 与机器可求值 `retire_when`；退役 PR 在合入前校验 B→R→D→E 严格祖先链与白名单 delete-first 删除 diff（`git diff R..D --name-status` 仅期望删除集合 `D` 及 R 树既有白名单伴随清理 `M`，不得新增兼容 shim/第二实现/新文件），并推送持久不可变 attempt-scoped `refs/loopx/retirements/<id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>` 固定为该 attempt E 全 40-hex OID；或回退 tags；旧 attempt refs 永不移动/删除/复用，修订 attempt 使用新 E OID namespace 且旧 refs 可恢复；selected attempt 仅记外部 audit evidence/PR）；因合入是 squash+delete-branch，合入后以可达 squash commit `S`、`S^{tree} == E^{tree}` 与树内回执绑定审计，`wf_polyfill_post_merge_audit_v0` 记录 selected `attempt_id`=E 且等于 `pr_head_commit` 与 `original_refs` 映射，不在 squash 后的 main 重放 R/D/E 祖先，新 clone 按 selected attempt 拉取持久 refs 并核对 audit 后复核，不可恢复时明确 `post_merge_reproducible: false`/`audit_scope: "pre_merge_only"`。
3. **仓库治理归属清晰化（C1）**：拆分通用治理引擎与仓库 pack，移除外部仓路径中的源码仓硬编码规则；外部仓零配置获得有意义的通用离线 L0/L1 结果（不适用节点明确披露理由，不伪造 PASS）；源码 checkout 安装态仍保留 v1.2.4 D6 完整严格治理；pack 加载 fail-closed 且不执行未声明任意代码。
4. **registry/路径单一实现**：移除本地 `<root>/.loopx/registry.json` 默认回退，统一显式 `LOOPX_REGISTRY` 优先、LoopX 运行时/全局解析与 linked worktree 主 checkout canonical 绑定；`paths.sh` 与 `preflight-check.sh` 不再各自解析/持有默认。
5. **离线价值面与安全底线保持**：无 LoopX/无 gh 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status` 与本地 todo 投影可用；不建第二状态权威；不放松 Gate1/Gate2/单批准权威/写范围/隐藏路径与测试卫生。
6. **多 PR 实时范围绑定（S0 强制前置）**：在 Phase 0 与 Gate1 之后、S1 之前由独立非 Story 预置 S0（独立分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`）接入单一选择器 `lib/contract-binding.js`，让 `pr`/`pre-review`/`todo`/`check`/`review` 的 live scope guard 按分支/PR/CLI 身份选择 `slices/<Sn>-contract.md` 或主 `04-contract.md`（不依赖人工 `check-subset`、不 union、不回退）；主契约保持 Phase 0 身份并拒绝实现路径，跨片拒绝。

### 2.2 非目标

- 不修改 LoopX 上游仓库或要求其排期；不把“上游未来提供统一消费契约”作为当前前提。
- 不构建第二套能力注册表、协商服务或私有协议版本体系；不伪造 LoopX 尚未声明的协议名称。
- 不将核心离线能力迁至独立 npm 包/外部扩展（否决 B3）；不整体委托 L2/L3 在线挂载 pack（否决 C2）；不接受仅靠 `// shortcut:` 管理能力生命周期（否决 B2）。
- 不静默降级、不在原生失败后改用 polyfill 重试、不让 polyfill 写原生权威数据（Gate、change-quality 严格收据、Goal 验收、registry）。
- 不自我授权/自我审查/自动合入；不发明未来版本号、发布日期或时间线；不删弱已有安全与治理测试。
- Phase 0 不修改任何生产代码、测试、包元数据、检查器、slimming 基线或 `.github/`。

## 3. 需求映射

| 产品要求 ID | 来源 | 要点 | 主要实现切片 |
|---|---|---|---|
| `REQ-THIN-SHELL-1` | 主 PRD 新增 Proposed | 六条不变量与永久薄壳职责；薄壳保留 CLI/退出码、跨权威投影、人类断点与授权策略、PR/Feature 生命周期、确定性下一步、诊断与修复指引、接入隔离与 pack 选择、Escalation；核心能力优先委托原生 | 全切片（S1–S6） |
| `REQ-CAPABILITY-NEGOTIATION-1` | 主 PRD 新增 Proposed | A1 目录发现 + 三层探针执行契约；裁决表；原生不兼容阻断且禁止 polyfill 覆盖；2.3.0 回退；无失败重试回退；`resolution` 可观测；缓存键含二进制/目录/协议/探针指纹；无新版本号 | S2（核心与输出）、S3（pre-review 消费） |
| `REQ-POLYFILL-CARRIER-1` | 主 PRD 新增 Proposed | B1 `lib/polyfills/<id>/` manifest + 实现 + 对等测试 + `retire_when`；delete-first 目标清单；无损退役协议（同 golden、无双重写、同 PR 删除整目录/开关/测试）；不建第二注册表；`must_be_declared`；P1–P10 归属 | S3/S4/S5，S6 收口 |
| `REQ-GOVERNANCE-PACK-1` | 主 PRD 新增 Proposed | C1 通用引擎 + 仓库 pack；外部仓通用离线 L0/L1 且不伪造 PASS；源码 checkout 安装态保留 D6；pack 信任边界；统一 registry 解析与去重；逐项委托原生 | S1（registry）、S3（引擎/pack/删壳）、S6（工具迁 pack/包面/最终证据） |
| `REQ-CAPABILITY-1` | 既有 PRD | 能力探测与 BLOCK/WARN 分级、可选能力与必需能力区分 | S2 延续并保持兼容 |
| `REQ-AUTHORITY-1` | 既有 PRD | 三权威与单一状态权威；LoopX 为写入/收据/验收权威 | 全切片；P8/P9 只读或本地缓存 |
| `REQ-PACKAGING-1` / `REQ-INIT-1` / `REQ-INIT-2` | 既有 PRD | 单 npm 包、离线 init、外部仓隔离、真实 tarball 旅程 | S1、S3、S6 回归 |
| `REQ-PRE-1` / `REQ-AVAIL-1` / `REQ-L0-PROTOCOL-1` | 既有 PRD | pre-review L0 JSON、统一 loopx/gh 可用性、L0 协议 | S1、S3 |
| `REQ-FAILCLOSED-1` / `REQ-FAILCLOSED-2` | 既有 PRD | 不可判定/不兼容时阻断而非猜测 | S1–S6 |
| `REQ-ENV-1` / `REQ-ENV-2` / `REQ-ENV-3` | 既有 PRD | 环境卫生与子进程环境治理 | S1、S2、S5（gate-cache 指纹） |
| `REQ-REVIEW-1`..`REQ-REVIEW-6` / `REQ-REVIEW-VERDICT-1` | 既有 PRD | 评审协议、宿主委派、结论归一化 | S4（去双轨）、P7 |
| `REQ-REVIEW-*` 下 PR 主题与证据要求（`REQ-PR-TOPIC-1`、`REQ-PR-BODY-1`） | 既有 PRD | 主题冲突检测、PR 正文六问/切片声明 | S4（P3）、S5（P9） |
| `REQ-QUALITY-1`..`REQ-QUALITY-4` / `REQ-EVIDENCE-1` / `REQ-EVIDENCE-FRESH-1` | 既有 PRD | change-quality 原生权威、证据组装与新鲜度 | S5（委托原生 + P9）、P8 |
| `REQ-ADR-REF-1` / `REQ-DOC-TIER-1` / `REQ-ADR-LIFECYCLE-1` | 既有 PRD | ADR 引用完整性、文档分层、生活周期 | Phase 0 本身；S3/S6 保持 |
| `REQ-SLIMMING-1` / `REQ-SHORTCUT-1` | 既有 PRD | L0 棘轮与临时分支追踪 | S6 最终基线审计与自身模块行写回；全切片 delete-first |
| `REQ-FEATURE-MULTI-PR-1` / `REQ-FEATURE-REQUIREMENT-1` / `REQ-FEATURE-AC-1` | 既有 PRD | Feature 多 PR 生命周期、需求/AC 追溯；实时 scope guard 按分支/PR/CLI 身份选择切片锚点或主契约 | `04-contract.md`（§6.4）、S0 强制前置、S1–S6 |

## 4. 功能需求

### FR-1 能力解析与裁决（A1）

- 解析器必须对每个被请求能力输出机器可读结果，至少包含：能力 ID、请求协议/来源、原生目录状态（可用/不可用/版本不支持）、探针结果（签名、schema、payload）、最终 `impl`（`native`/`polyfill`/`blocked`/`warn`）、`reason`、polyfill 标识与 `retire_when` 求值结果（如适用）。
- 决策顺序严格遵循 `04-contract.md` §7.0 14 行权威 A1 裁决表与 `01-decisions.md` D1（逐行等价），显式区分 `status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性：目录可用时原生已声明且 status 有效且 rank ≥ 显式 `status_floor`（含 manifest floor=`experimental` + status=`experimental`）、已启用（`default_enabled: true` 或 `default_enabled: false/未知` + 显式启用证据）、`provider_state.ready: true` 且探针通过 → 永远原生（即使 polyfill 开启）；已声明但 `provider_state.ready: false/缺失/未知` → `blocked`（不是缺失、不走 polyfill、不重试）；已声明但 `default_enabled: false/未知` 且无显式启用证据 → `blocked`（不是 native/缺失/polyfill）；已声明但协议/签名/payload 不兼容或失败/未知、status 有效且 rank < floor、status 缺失/未知/枚举外 → `blocked`（不自动重试、polyfill 不得覆盖）；manifest `status_floor` 缺失/枚举外 → manifest 校验失败 fail-closed。目标能力未确认时（manifest 唯一未确认形态 `target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`；非目录明确缺失/未声明，也不是已声明原生能力或探针事实）独立走未确认目标行：polyfill 的唯一有效开关为开启（§7.2 统一规则：显式 operator override `true`/`enabled`→开启、`false`/`disabled`→关闭，显式覆盖始终优先于 `enabled_by_default` 与 `switch.default`，default enabled + 显式禁用必关，default disabled + 显式启用必开；无显式覆盖严格取 `switch.default` 且 `enabled_by_default === (switch.default === "enabled")`，缺字段/不一致/非法显式值 fail-closed 绝不默认开启；该有效开关适用于缺失/未声明、协议 `not_declared` 与未确认目标三类 absence 行）且本地自检通过 → `polyfill`，`resolution` 必须披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、本地自检失败或未知）必需能力 `blocked`、可选能力 `WARN`；永不判 `native`，不得复用目录明确缺失/未声明行或猜测/查询目录。仅明确能力不存在/未声明或目标协议明确 `not_declared`（非执行错误/未知），或目标能力未确认行且按 §7.2 唯一有效开关为开启（显式覆盖始终优先于默认值）并通过本地自检 → `polyfill`，否则必需能力 `blocked`、可选能力 WARN。禁止把 `experimental`、默认关闭或 provider 未就绪合并成一概阻断；`status_floor: experimental` + 显式启用 + ready + 探针通过必须判 `native`。
- 目录读取失败、旧版 LoopX 无 `capability` 命令、目录 schema 未知均不得被当作“能力不存在”：旧版必须**先运行现有三层探针**——探针确认原生存在且兼容 → `native`（即使 polyfill 开启）；原生存在但不兼容 → `blocked`（禁止 polyfill 覆盖）；只有探针明确确认能力/协议缺失（`absent`/`not_declared`，非执行错误、未知或无法判定）才按开关裁决为 `polyfill` 或必需 `blocked`/可选 WARN；探针失败/未知一律 `blocked` fail-closed。回归测试覆盖 `2.3.0` 无目录、探针兼容、探针不兼容与 polyfill 开/关四组合，不因目录缺失新增阻断或弱化既有 BLOCK/WARN 分级。
- 不得在原生执行失败后自动 fallback 到 polyfill 重试；不得让 polyfill 执行本应由原生拥有的写入（Gate、change-quality 严格收据、Goal 验收、registry）。
- `doctor`、`status --next --format json`、`pre-review --json` 必须展示解析结果与降级/阻断原因及修复命令；缓存命中不得改变裁决，缓存键包含 LoopX 二进制路径/版本、目录摘要、已声明协议 schema 集合与探针版本。

### FR-2 Polyfill 载体与退役（B1）

- 每个 polyfill 位于 `lib/polyfills/<id>/`，至少包含 manifest（`wf_polyfill_manifest_v0`）、实现入口、对等测试路径声明、`retire_when` 定义；总表 P1–P10 与目标原生 capability/protocol 外键见 `04-contract.md` §7。
- `04-contract.md` §7.2 是 `wf_polyfill_manifest_v0` 唯一机器 schema：manifest 必须同形声明 `schema_version`、`id`、`target_native`（`capability_id`、`protocols[{id,schema_version}]`、`status_floor`、`must_be_declared`）、`enabled_by_default`、`switch{kind,name,default}`、`impl{entry,owned_paths}`、`parity_suite`、`replay_fixtures[]`、`retire_when`；不得使用顶层 `owned_paths`、字符串 `impl`、`{env,config}` 开关或裸字符串 `protocols`；`enabled_by_default` 必须为布尔值且严格等于 `(switch.default === "enabled")`，缺字段/类型错误/枚举外/不一致 fail-closed 且绝不默认开启（唯一有效开关定义见 §7.2）。`target_native.capability_id` 只有两种合法形态：目标能力已确认时必须为目录/探针可验证的非空字符串（禁止空串/占位/猜测/伪造）；目标能力整体未确认时唯一合法形态为 JSON `null` 且同时 `protocols: []`、`must_be_declared: true`，裁决独立走 §7.0 未确认目标行（按 §7.2 唯一有效开关：显式 override 始终优先于 `enabled_by_default`/`switch.default`，default enabled + 显式禁用必关、default disabled + 显式启用必开，无覆盖按 `switch.default`，不一致/非法 fail-closed；有效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false）；validator fixture 必须接受唯一 null 形态并拒绝伪造 ID/空串/null 配非空协议/缺 flag。`status_floor` 仅允许 `experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，缺失/枚举外 fail-closed；目标能力已确认但协议尚未在原生声明时必须 `must_be_declared: true`、`protocols` 非空对象数组且仅 `schema_version` 可用空字符串占位，不得虚构协议名或 schema；S2 用同一 canonical fixture 驱动 manifest 校验、`retire_when` 求值与跨文档示例一致性检查，并用唯一未确认 null fixture 及负例验证 fail-closed。
- manifest 仅做外键映射与本包实现声明，不得复制 capability 状态/readiness 形成第二真相源。
- 对等测试须以同一组 golden fixtures 比较 native 与 polyfill 的归一化 verdict/receipt/错误码/退出码与双方显式声明的副作用；不双写；影子比对只读。
- `retire_when` 机器可判（`wf_polyfill_retire_when_v0`，`all` 条件：`native_capability`、`native_protocol`、`parity_suite`、`replay_fixtures`、`resolver_ci`）；`native_capability` 按 §7.0 要求状态有效且达 `status_floor`（含 floor=experimental+status=experimental）、provider ready、已启用/显式启用证据成立且 capability 已确认，`capability_id: null`/未确认恒 false；`native_protocol` 要求协议/命令已明确声明且探针通过，未声明或能力未确认恒 false；声称原生已声明但实际未声明时条件必须为 false；不得用日期/口头判断。`parity_suite`/`replay_fixtures` 不在删除后的 HEAD 重算，必须消费既有不可变测试基线提交 **B**（R 的严格祖先，含实现/manifest/fixtures/对等套件）对应的 `wf_polyfill_retirement_receipt_v0` 回执（提交于 R，`baseline_revision`=B、manifest/fixtures/protocol 指纹、原生状态/探针、归一化对等/回放结果、`retire_ready`；不含 R/D/E 自身哈希、不预填未来 D 结果），回执必须能以 B 树重算一致，R 身份由 E 的 `receipt_commit`/`receipt_digest` 外部绑定；回执缺失、摘要不符、指纹漂移、自哈希占位或陈旧必须拒绝并要求在删除前刷新基线。
- 退役 PR 必须按 §7.5 B→R→D→E 可构造回执链闭环（先对等、后删除、再无 LoopX 验证）：测试基线 **B** 是已存在且不可变的祖先提交（含实现/manifest/fixtures/对等套件）；回执提交 **R** 只新增引用 B 的 `wf_polyfill_retirement_receipt_v0`（不含自身哈希）；删除提交 **D** 是 R 严格后代，`git diff R..D --name-status` 仅允许期望删除集合的 `D`（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js` 必须全部消失）与 R 树已存在且同时属于执行该退役的所属切片（S3/S4/S5）锚点 `Allowed Write Scope` 的白名单伴随清理 `M`（`slimming-baseline.json` 在 D 提交仅删除自有已删除/修改模块的过期行或下调对应缩小行、不新增/不上调、不改其它切片行且 R 基线引用被删路径时必需，以及该锚点内 R blob 直接字面引用该 polyfill 目录/manifest/开关名或静态 `import/export from`/字面动态 `import()`/`require()/require.resolve()` 说明符（相对说明符按 caller 目录 POSIX 规范化且不逃出 repo root，按 R 树 exact/扩展名/目录 `index.js` 解析命中该 polyfill 预期删除集/manifest/polyfill 目录；非字面或解析到删除集外不算）的既有共享 dispatcher/调用方/import-export/测试文件，仅移除或重定向到既有原生/共享模块；不得修改 `05-evidence.md`、`docs/adr/*.md`、设计文档或任何锚点外路径；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`，若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1），不得出现 `A`/`C`/`R`/`T`、范围外 `D` 或新增实现/新文件/兼容 shim/第二实现/新 polyfill 引用，未知/锚点外/白名单外 `M` 拒绝，并保留回执；验证提交 **E** 是 D 严格后代，只新增 `wf_polyfill_deletion_verification_v0` 回执，绑定实际 B/R/D 提交、R 回执字节摘要、D tree/diff 摘要、`delete_first_verified`、D 零引用与离线验证结果。退役 PR 在**合入前**以 PR 分支对象为权威校验 B→R→D→E 严格祖先与摘要/字节绑定、B 重算指纹、`R..D` name-status 白名单、D 上零活引用并由所属 S3/S4/S5 切片按 `04-contract.md` §4.2 更新自身锚点内 `slimming-baseline.json` 行（S6 不执行 D 删除，仅最终基线审计、自身模块行写回与汇总证据），合入前推送持久不可变 attempt-scoped `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>` 固定为该 attempt 的 E 全 40-hex OID；命名空间不允许时回退附注 tags `refs/tags/loopx-retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 并在 PR/audit 记录实际 ref 名，每个 attempt refs 只增不移动/删除/复用；修订 retirement PR 的新 E OID 使用新 namespace，旧 attempt refs 保持原 OID 可恢复；E 回执不自写 E hash/attempt-id，selected attempt 仅记外部 PR/audit）。因 `loopx-flow merge` 为 `gh pr merge --squash --delete-branch`，合入后不得在 squash 后的 `origin/main` 上用 `git log`/`merge-base` 重放 R/D/E 祖先或查找原始 R/D 提交，只校验可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内回执/verification 字节摘要匹配 E 且 S 唯一引入 verification 路径，产出 `wf_polyfill_post_merge_audit_v0`（selected `attempt_id`=E 全 40-hex OID 且等于 `pr_head_commit`、`original_refs` selected attempt 映射、可选只读 `prior_attempt_refs`）；新 clone 按 selected `<attempt-id>` 执行 `git fetch origin 'refs/loopx/retirements/<polyfill-id>/<attempt-id>/*:refs/loopx/retirements/<polyfill-id>/<attempt-id>/*'`（或 `git fetch --tags origin`）恢复 selected 并核对 audit 后按树/字节绑定重跑规则（旧 attempt 可独立恢复但不得替代 selected），恢复失败时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露；合入前验证是权威边界；不得留兼容 shim 或第二实现，不在 D HEAD 重算已删套件，拒绝自哈希占位/回执缺失/摘要不符/指纹漂移/陈旧/E 缺失。
- P1/P2 离线价值永久保留（适用于所有退役规则与退役路径）：通用引擎/仓库 pack 必须永久保留无 LoopX 的本地离线 L0/L1 与 fail-closed 写范围守卫；P1/P2 的 R 回执必须 `offline_value_check.required: true`，D 上真实执行安装态无 LoopX 外部仓旅程，其结果只由 E 验证回执记录 `no_loopx_installed_package_journey: "pass"` 并附真实 command/exit_code/observed 证明通用引擎/pack 仍提供离线 L0/L1 与写范围守卫；R 不得预填未来 D 结果，E 缺失/旅程失败/未执行/未知即禁止退役，不得删给原生、弱化为 WARN 或仅在线。
- delete-first 立即清理目标（与所属切片同 PR）：评审同步回退路径及其专属模块；`acceptance-tree.js`/`acceptable-tree.js` 及引用；`paths.sh` 本地默认 registry 与 `preflight-check.sh` 重复 `resolve_loopx_bin`；与原生重叠且已有等价协议的检查（按 S3–S5 逐项）。

### FR-3 通用治理引擎、仓库 pack 与外部仓离线面（C1）

- 通用引擎提供树执行、节点/扫描器接口、结果摘要与规则加载；仓库 pack 声明节点、扫描器、文档/写范围规则、核心技能与工具入口；`isLoopxWorkflowSourceTree` 仅作默认 pack 选择器。
- 源码仓专属路径/技能/规则从 `lib/write-scope-guard.js`、`scripts/docs-static-check.js`、`lib/domain/verify-tree.js`、`scripts/preflight-check.sh`、`lib/workflows/pre-review-check.js` 等通用路径迁入仓库 pack；通用引擎与外部仓默认路径不得硬编码 `docs/prd/loopx-workflow.md` 等源码仓路径。
- 外部仓库零配置使用通用 pack 提供适用的本地 L0/L1，provenance 可读；不适用的源码仓检查明确标记 `not_applicable` 并说明原因，不能以 skipped 冒充 PASS；`init --target`/`doctor --target`/`pre-review --l0-only` 输出须区分通用与 pack 专属结果。
- v1.2.4 D6 不得回退：`loopx-workflow` 源码 checkout 通过已安装 CLI 仍执行完整严格治理（ADR 索引/引用/状态漂移、治理不变量、VerifyTree 对齐/孤儿、包元数据、用户文档、L0 棘轮、单批准权威、既有安全测试等）；源码仓专属工具迁入 pack `tools/` 后仍可从源码 checkout 解析并运行。
- Pack 加载 fail-closed：只接受显式启用且已提交/受控声明的规则与仓内脚本；不得静默执行任意外部代码；pack 不得绕过 Gate、审批、写范围或安全断言。
- registry 解析单一实现：显式 `LOOPX_REGISTRY` 优先；其次遵循 LoopX 运行时/全局 registry 解析；不再默认 `<repo>/.loopx/registry.json`；显式路径无效或无法解析 fail-closed；linked worktree 绑定主 checkout canonical registry 的既有行为不变；绝不在 worktree 内创建第二份 `.loopx/registry.json`。
- `lib/paths.sh` 收缩为调用 Node 解析器的薄包装；`scripts/preflight-check.sh` 删除重复 `resolve_loopx_bin` 并复用同一解析器；核心技能清单由仓库 pack 提供。
- 对原生能力的逐项委托：change-quality 唯一权威为原生；`anti-entropy` 等原生能力按 §7.0 全部条件满足消费门槛（已声明、状态有效且达显式 floor、已启用/显式启用证据成立、`provider_state.ready: true`、探针通过；`experimental` 仅在 floor=experimental 且上述条件全满足时为 native）时优先委托，否则默认关闭无显式启用/未就绪/不兼容为 blocked，明确走声明式 polyfill 或阻断诊断，不伪造原生结论。

### FR-4 评审/PR 双轨清理与薄宿主委派（S4）

- 删除遗留同步评审回退路径及仅由其使用的模块，保留并强化单一宿主委派主路径（`host-delegation`/`result-normalizer`/`verify-fixes` 的薄包装定位）；不新增第二调度器。
- PR 正文生成从遗留 `authentic-review` 入口移出并复用既有 PR body 生成路径；`skills/code-review/scripts/authentic-review.js` 删除或收敛为薄委托，不保留旧直连同步审查。
- P7（宿主评审委派包装）、P3（PR 主题冲突/重复主题，目标 `loopx_topic_v2` 如原生未声明则 `must_be_declared: true`）、P4（启动前语义查重只读建议、非阻断）纳入 manifest/对等测试/`retire_when`；P4 永不阻断启动或写状态。
- 保持评审结论归一化、verify-fixes、fast-path 保护、Mode A 正式评审切换、delivery review merge lock 等既有契约与测试语义不回退。

### FR-5 证据、四门禁缓存与 Feature 生命周期（S5）

- P8（本地四门禁收据桥接与 gate-cache）：缓存键包含能力协商指纹与原生版本/协议版本；不得用缓存伪造严格 change-quality 收据或跳过失效重算。
- P9（证据组装器）：覆盖六问、验证矩阵、authority sources 与 `05-evidence` 结构，保持既有 `REQ-EVIDENCE-1`/`REQ-EVIDENCE-FRESH-1` 语义；读取/引用原生 quality 结果而非自造。
- P10（Feature 多 PR 生命周期/归档/closeout 判定）：保持既有 lifecycle 5-state、终验/归档/closeout 语义；原生提供等价能力时按 `retire_when` 无损退役。
- 允许按职责语义拆分 `auth-gate`、`evidence-builder`、`review-governance`、`quality-ingest`、`merge`、`capability-probe`、`pre-review-check`、`verify-tree` 等巨型模块（以现有边界与测试为证），但禁止以行数阈值裁剪行为或削弱安全/治理断言。
- 逐项委托原生 change-quality、pr-review、goal-acceptance、goal.lifecycle：只有原生 capability 按 §7.0 全部条件满足宣告门槛（status 有效且达显式 floor、已启用/显式启用证据、`provider_state.ready: true`、探针通过，含 floor=experimental + 显式启用 + ready + 探针通过）时启用；默认关闭无显式启用或 provider 未就绪为 blocked（不得视为缺失/polyfill）；否则继续由声明式 polyfill/薄壳承接并保持可观察 `resolution`。

### FR-6 源码仓工具归位与包面（S6）

- 将源码仓专属工具迁入源码仓 pack 的 `tools/`（唯一机器归属见 `04-contract.md` §6.1/§6.3）：`lint-runner`、`docs-static-check`、`l0-ratchet` 由 S3 迁移；`prove-surface`、`blind-review`、`branch-protection`、`setup-branch-protection.sh`、`prove-freshness` 由 S6 迁移。旧路径由所属切片保留无业务逻辑的薄委托入口并删除重复实现；调用方、CI、测试与旧路径 owner 逐项列于 §6.3（含 `auth-gate`/`merge`、Proof CI、`agent-context-eval`、packaging/verification-harness 测试），不得断引用或留第二实现。保留源码 checkout 安装态下完整治理的 D6 路径，并从外部仓默认执行面移出。
- 真实 `npm pack` 旅程验证：外部仓初始化/升级/离线 L0/L1/doctor/只读 status 正常；源码 checkout 安装态仍运行完整严格治理；tarball 无遥测、无泄露、无未声明运行时依赖。
- `slimming-baseline.json` 由 S0–S6 各切片按 `04-contract.md` §4.2 有界写权仅处理本片 `Allowed Write Scope` 内实际新增/修改/删除生产模块的精确行：新增模块手工登记实测 `lines`/`top_level`/`functions`；合同所需实现实际改动自身既有模块（含 S0 的 `lib/write-scope-guard.js` 与 5 个接线模块、S6 的 `lib/workflows/core.js` 及迁移旧工具）时按实测值精确调整并在 PR 记录依据与前后值（不设余量）；删除/缩小则删除过期行或下调对应指标；禁止修改本片锚点外/他片专属模块行、本片未实际改动的无关行或无依据抬高既有阈值；S6 除登记/调整自身新 pack 工具与旧工具行外负责最终审计全部 S0–S5 行（异常阻断并要求所属切片修复，不越权代改）并在 `05-evidence.md` 汇总全部切片的验证证据（P1–P10 的 D 删除与伴随清理由所属 S3/S4/S5 执行且 baseline 行仅删除/下调、不新增/不上调，S6 不执行 D 删除）；不自动执行版本发布/号段变更。

### FR-7 多 PR 实时切片范围绑定（S0 强制前置）

- 授权人在 Gate1 冻结记录指定 Pre-S1 Integration Owner / `workflow-platform` 维护者负责独立非 Story 预置 S0：分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`，S0 未合并不得开始 S1；S0 锚点 `slices/S0-contract.md` 授权 9 个精确 token（`lib/contract-binding.js`、`lib/write-scope-guard.js`、`pr.js`/`pre-review-check.js`/`todo.js`/`check.js`/`review.js`、`slimming-baseline.json` 按 `04-contract.md` §4.2 有界写权与 S0 回归测试）；S0 必须在 `lib/write-scope-guard.js` 增加严格模式开关/入口，仅主 `04-contract.md` 顶部逐字节精确 marker `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->` 的显式 opt-in Feature 切片锚点下禁用 `buildCheckVerdict` 全部隐式 allowlist（`specs/features/<feature>/**`、`specs/archive/**/proofs/**`、ADR auto-allow、`04-contract.md` 触发的 PRD/Design 放行），仅接受所选冻结锚点显式 token并接入按受保护路径内容/摘要（非 ancestry）的冻结锚点不可变锁（实现 PR 修改 `00`–`04` 或任意 `slices/*-contract.md` 含自己锚点即使 `contract_sha` 未变均 `SLICE_ANCHOR_MODIFIED` 非零）；未声明 marker 的 legacy Feature 保留主契约行为与既有不可变检查；S0 回归须含 ADR 0030 `billing` `slice-b` 成功及自改锚点/缺失 base/持久 freeze ref/tag 缺失或指向非该提交/对象不可用/摘要不符负例，并强制包含 Gate1 冻结→`gh pr merge --squash --delete-branch`→经 upload-pack 远端传输 fresh clone `main` 的 fresh-clone post-squash 正负回归（持久 freeze ref/tag 自动 fetch+核验 OID/摘要后 live 命令通过、不报 `SLICE_ANCHOR_UNVERIFIED`；含 annotated tag fallback）。
- 单一选择器 `lib/contract-binding.js` 的 `resolveScopeContract({repoRoot, feature, branch, cliSlice, cliRole, prMeta, approvedBaseRevision, frozenAnchorDigests})` 只选择 scope guard contract，返回 `{contractPath, sliceId, prRole, source, strictScope, approvedBaseRevision, anchorDigest}` 或 fail-closed：`source` 为 `legacy_main`/`frozen_main`/`frozen_anchor`。显式 opt-in 唯一边界为主 `04-contract.md` 顶部逐字节精确独立 marker `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->`（只从可信基线提交主契约字节判定，绝不从目录/分支/锚点/PR meta/工作树推断或自我 opt-in）；仅 opt-in strict 模式限制合法切片 ID 精确 `S0`–`S6`（case-sensitive）、分支 `feature/<feature>[/S0..S6]`，从可信 Gate1 `approved_base_revision`（Gate1 冻结时由授权人/CI 发布至持久不可变 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>` 或等价 annotated tag fallback；fresh clone 按确定 ref 从 `origin` 自动 fetch 并核验 ref/peel OID 精确等于该提交，squash+`--delete-branch` 后仍可解析且不要求其为 `main` 祖先，冻结记录合并后不改写）的不可变 Git tree 读取主契约与锚点并逐路径校验 SHA256 等于 `frozenAnchorDigests`（缺失/非 40-hex/持久 freeze ref/tag 缺失或指向非该提交/fetch 失败/对象不可用/marker/摘要不符 `SLICE_ANCHOR_UNVERIFIED` fail-closed；`approvedBaseRevision`/摘要仅来自 Gate1 记录/gate metadata，禁止 PR 分支/工作树/PR meta/body/CLI/env）；strict 切片锚点缺失/非法 `SLICE_CONTRACT_MISSING`/`SLICE_CONTRACT_INVALID` 永不回退主契约；strict 实现 PR 按受保护路径内容/摘要（非 ancestry/merge-base）修改冻结主契约/任意锚点含自己/`00`–`04` 即使 `contract_sha` 未变均 `SLICE_ANCHOR_MODIFIED` 非零，仅授权 Spec 修订重过 Gate1 发布新持久 freeze ref 且保留旧 ref 可修改。未声明 marker 的 legacy Feature（含 ADR 0030 `billing` 的 `slice-a`/`slice-b`）不限制切片 ID 为 `S0`–`S6`、不要求独立锚点，`pr_role: "slice"` 选主 `04-contract.md`（`strictScope: false`）并保留 `pr.js` 既有 `0[1-4]` 不可变检查。CLI `--slice`/PR meta `slice_id`/分支第三段、`--role`/PR meta `pr_role` 多信号不一致 `SLICE_IDENTITY_CONFLICT` fail-closed；无角色且有合法切片信号隐含 `slice`，无角色无切片（含 Phase 0 分支）为 `spec_anchor`/`full` 选主契约；strict 显式 `slice` 缺合法切片 `SLICE_CONTRACT_UNRESOLVED`，`spec_anchor` 带 `S0`–`S6` 冲突，`full` 仅无切片，未知角色 fail-closed；legacy 保留既有角色/冲突行为且不因无独立锚点失败。
- live 调用链统一接线：`pr create/update/ready` 与 `--write-scope`、`pre-review --l0-only --json`、`review` PR 预审、`todo claim/done` scope guard 与 `check` 均从分支/PR/CLI 解析：仅显式 opt-in Feature 采用冻结切片锚点文本与严格模式（禁用隐式 allowlist；切片分支改动 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/其它锚点或任何锚点外路径 exit 1，合法自身锚点路径 exit 0；实现 PR 自改冻结锚点/其它锚点/`00`–`04` 即使 `contract_sha` 未变 `SLICE_ANCHOR_MODIFIED` exit 1；缺失/非法 `approved_base_revision`、持久 freeze ref/tag 缺失/指向非该提交/对象不可用或摘要不符 `SLICE_ANCHOR_UNVERIFIED` fail-closed；S0 回归须含 Gate1 冻结→`gh pr merge --squash --delete-branch`→经 upload-pack fresh clone 正负证明），legacy Feature 走主契约兼容并保留 ADR 0030 `billing`/`slice-b` 端到端成功（`tests/unit/adr-0030-m3-multi-pr-topic.test.js`），`contract_sha` 仍取主 `04-contract.md`；`todo claim/done` 以 LoopX Todo `required_write_scopes`/claim baseline 为权威；主契约保持 Phase 0 身份只允许 17 个文档 token 并拒绝所有实现路径，切片跨片仍拒绝；回归必须用临时 Git 仓真实 `pr create --write-scope`、`pre-review --l0-only`、`todo`/`check` 命令证明，不以人工 `check-subset` 替代。
- 范围 token：主契约 17 个 Phase 0 文档 token（16 精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；按规范 `ADR-NNNN` 命名与同后缀只命中 Proposed ADR 0038、拒绝 `ADR-003*9-...`，是受限匹配而非任意全路径单文件排他），七个锚点 `S0`–`S6`（token 数 9/13/12/52/33/31/27）；S0–S5 不修改 Phase 0 文档（`slimming-baseline.json` 由各片按 §4.2 有界写权仅处理自身锚点内实际新增/修改/删除模块行，不属 Phase 0 文档），S6 唯一额外允许最终证据汇总更新 `05-evidence.md`；除 `04-contract.md` §6.2 共享表列出的全切片 baseline、S0-S3/S4/S5 接线文件与主契约-S6 `05-evidence.md` 有序写权外无共享 token，切片 PR 不修改 Design/PRD/ADR/冻结 `00`–`04` 或任意 `slices/*-contract.md` 锚点（实现 PR 自改锚点亦 `SLICE_ANCHOR_MODIFIED` 非零）。


## 5. 非功能要求与不变量

1. **单一原生执行边界**：只有 `lib/adapters/loopx.js` 执行 `loopx`、`lib/adapters/gh.js` 执行 `gh`；workflows 不直接 spawn、不自行退出进程；由 `scripts/arch-guard.js` 与新增 pack/polyfill 规则守护。
2. **不建第二状态权威**：Goal/Todo/Lease/Gate/质量收据/验收在 LoopX；本地仅可丢弃运行态并受 `.gitignore` 管理块覆盖。
3. **fail-closed**：无法判定、原生不兼容、policy 缺失、pack 不可信、registry 无法解析均阻断。
4. **离线可用**：无 LoopX 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status`、本地 todo 投影可用；P1/P2 退役不得删除通用引擎/pack 的离线 L0/L1 与 fail-closed 写范围守卫，无 LoopX 的安装态外部仓旅程为 P1/P2 退役前置条件。
5. **安全与测试卫生**：不削弱路径卫生、隐藏路径/边界泄漏、测试 cwd、批准真实性、写范围守卫与单批准权威；不引入 telemetry 或网络依赖。
6. **可观测与确定性**：JSON 输出稳定、字段机器可读；相同输入与能力状态得到确定性解析结果；不伪造 version/date/hour 数值。

## 6. 成功度量（可观测验收）

| 度量 | Phase 0（本 PR） | 实现后（S1–S6） |
|---|---|---|
| 文档与契约完整性 | ADR 0038 Proposed、README 登记、PRD/Design Proposed 条目、6 个 capsule 文件与 7 个锚点（`S0`–`S6`）通过 `docs-static-check`/`contract-spec`/`pre-review --l0-only` | 各切片契约/证据与最终 `05-evidence.md` 更新（仅 S6 额外允许），冻结 00–04 未被切片修改 |
| 生产面零变更（Phase 0） | `git diff --name-only origin/main..HEAD` 仅 docs/specs Markdown | — |
| 源码仓默认回退消除 | 契约与决策锁定统一解析 | `runtime.js`/`paths.sh` 无 `<root>/.loopx/registry.json` 默认回退（显式报错/全局解析）；worktree canonical 行为测试通过 |
| 能力裁决覆盖 | 14 行 D1 决策表（含未确认目标行）与 `resolution` 契约冻结 | 14 行全维度决策矩阵（含 `switch.default` enabled/disabled × 显式 override true/enabled/false/disabled/unset 的显式覆盖优先断言、default enabled + 显式禁用 + pass 为 blocked/WARN、default disabled + 显式启用 + pass 为 polyfill、manifest `enabled_by_default`/`switch.default` 不一致 fail-closed）/未确认 `capability_id: null` 复用同一有效开关矩阵/旧版 2.3.0 回退/不兼容阻断/不重试/缓存过期测试全绿；`doctor`/`status-next`/`pre-review --json` 输出 `resolution` |
| Polyfill 声明与退役 | P1–P10 表与唯一 manifest schema 冻结 | 每个落地 polyfill 有 manifest/对等 golden/`retire_when` resolver；退役演练按合入前不可变基线回执 → 白名单 delete-first 删除 diff 校验 → 零引用/无 LoopX 旅程通过，且持久 refs + squash 树等价审计与新 clone 复核通过（不可复现时诚实披露），P1/P2 离线面保留 |
| 外部仓离线价值 | 契约明确通用 L0/L1 与 `not_applicable` 披露 | 真实 tarball 外部仓离线旅程：通用 L0/L1 有结果、不适用项标明理由、不伪造 PASS |
| D6 保持 | 契约锁定 D6 不可回退 | 源码 checkout 安装态完整治理测试全部通过（ADR/治理不变量/VerifyTree/包元数据/文档/L0 棘轮/单批准/安全） |
| delete-first | 目标清单冻结 | 空壳、同步评审双轨、重复解析、重叠检查在所属 PR 内删除且无死引用；`slimming-baseline.json` 由 S0–S6 各按 §4.2 有界写权处理自身锚点内实际新增/修改/删除生产模块的精确行；S6 登记/调整自身新 pack 工具与旧工具行并最终审计全部 S0–S5 行、不越权代改 |
| 包面 | 零变更 | tarball 文件清单符合外部仓运行时预期，源码仓工具由 pack `tools/` 提供且 D6 可解析 |

## 7. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 上游原生目录/协议未声明时被误读为可用 | 静默假通过 | `must_be_declared: true`、探针执行层权威、原生不存在时 `retire_when` 必为 false、阻断诊断 |
| 旧版 LoopX 2.3.0 无目录命令 | 回归阻断/误判缺失 | 必须先运行既有三层探针：兼容→原生优先且开关开启亦同、不兼容→`blocked`、仅明确缺失才按开关裁决、探针失败/未知 `blocked`；覆盖兼容/不兼容×开/关四组合与原 BLOCK/WARN 测试 |
| 外部仓 pack 加载执行任意脚本 | 供应链/安全风险 | 仅显式启用且受控声明，fail-closed，不执行未声明代码，pack 不得绕过 Gate/写范围等断言 |
| 迁移源码仓规则导致 D6 回退 | 治理弱化 | S3/S6 显式 D6 回归套件与真实 tarball 旅程双跑，PRD/Design 锁定 |
| 删除双轨时误删共享评审支撑 | 行为回归 | 先引用图审计，共享模块登记 P7 `owned_paths`，对等 golden + 既有评审测试全绿，语义不弱化 |
| registry 解析改动触发 worktree/全局误写 | 状态污染 | 仅用临时目录/测试 registry 验证；绝不触碰真实/global registry；保留显式 `LOOPX_REGISTRY`、canonical binding 与 fail-closed 测试 |
| 大模块拆分以行数为目标 | 行为/边界回归 | 语义拆分、ADR-0008 边界守卫、单批准权威与 arch-guard 测试守护 |
| live scope guard 固定主契约 | 实现切片被拒或跨片放行 | S0 强制前置接入 `lib/contract-binding.js` 选择器（显式 opt-in marker 严格模式 + 未 opt-in legacy 主契约兼容，从可信 `approved_base_revision` 的持久 freeze ref/tag 按需 fetch+核验 OID 并解析、校验 `frozenAnchorDigests`）与 `lib/write-scope-guard.js` 严格模式（禁用 `buildCheckVerdict` 全部隐式 allowlist），真实命令回归覆盖 strict/legacy 正例（含 ADR 0030 `billing`/`slice-b`）、主契约/跨片/冲突负例、04/05/PRD/Design/ADR/其它锚点负例及实现 PR 自改冻结锚点 `SLICE_ANCHOR_MODIFIED`/缺失或非法 base 或持久 freeze ref/tag 缺失/指向非该提交/对象不可达/摘要不符 fail-closed，且含 Gate1 冻结→`gh pr merge --squash --delete-branch`→经 upload-pack fresh clone `main` 的 S0 正负回归（自动 fetch+核验后 live 通过；未持久化/摘要篡改 fail-closed），不依赖人工 `check-subset` |
| squash 合并使原始退役提交不可从 main 回溯 | 退役审计不可复现或误判 | 合入前校验为权威边界，持久 attempt-scoped `refs/loopx/retirements/<id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>`=selected E 全 40-hex OID，旧 attempt refs 保留可恢复，audit 记 selected `attempt_id`/`original_refs`）/回退 tags + `S^{tree} == E^{tree}` 校验，新 clone 按 selected attempt 拉取复核，不可恢复时明确 `post_merge_reproducible: false`/`pre_merge_only` |

## 8. 追溯矩阵

| 决策 | 主 PRD 条目 | 本文件 | Stories / Contract |
|---|---|---|---|
| D0 Phase 0 边界 | `REQ-DOC-TIER-1`、`REQ-ADR-REF-1` | §2.2、§6 | `03-stories.md` Story-S1..S6 前置；`04-contract.md` AC-P0-* 与写范围 |
| D1 A1 能力真相源 | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-CAPABILITY-1`、`REQ-FAILCLOSED-1` | §1.4 C7、§4 FR-1 | Story-S2；AC-S2-1..3；Contract §7 |
| D2 B1 Polyfill 载体与退役 | `REQ-POLYFILL-CARRIER-1`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1` | §1.4 C4–C6/C8/C10、§4 FR-2/4/5 | Story-S3/S4/S5；AC-S3..S5；Contract §7/§8 |
| D3 C1 仓库治理归属 | `REQ-GOVERNANCE-PACK-1`、`REQ-PACKAGING-1`、`REQ-INIT-1`/`2`、`REQ-PRE-1`、`REQ-L0-PROTOCOL-1`、`REQ-ENV-1`..`3` | §1.1–1.3、§4 FR-3/6 | Story-S1/S3/S6；AC-S1/S3/S6 |
| D4 六条不变量与永久职责 | `REQ-THIN-SHELL-1`、`REQ-AUTHORITY-1`、`REQ-FAILCLOSED-2` | §5 | 全切片；AC-X-1；Contract §9 |
| D5 切片与验收纪律 | `REQ-FEATURE-MULTI-PR-1`、`REQ-FEATURE-REQUIREMENT-1`、`REQ-FEATURE-AC-1`、`REQ-QUALITY-1`..`4`、`REQ-EVIDENCE-1`/`REQ-EVIDENCE-FRESH-1` | §6、§7、§4 FR-7 | `03-stories.md`；`04-contract.md` §5/§6/§6.4；AC-X-1 |
