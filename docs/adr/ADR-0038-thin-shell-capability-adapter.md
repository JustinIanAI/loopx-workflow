# ADR 0038：薄接入壳与能力自适应适配契约

- **状态**：Proposed
- **日期**：2026-12-21
- **关联**：
  - [ADR-0008](0008-application-orchestration-layer.md)（应用编排层定位与权威边界）
  - [ADR-0010](0010-command-contracts-and-execution-protocol.md)（命令体系与场景操作契约）
  - [ADR-0026](0026-review-governance.md)（审查治理：文档静态分流、上轮继承、单在途主题与三轮上限）
  - [ADR-0034](0034-acceptable-tree-and-thin-review-adapter.md)（VerifyTree 分层验证与薄宿主 Review 适配器）
  - [ADR-0035](0035-slimming-guardrails-and-retirement.md)（精简硬化护栏、ADR 生命周期与三条退役边界）
  - [ADR-0036](0036-native-loopx-project-state-completeness.md)（项目级 LoopX 状态完整性）
- **需求锚点**：`REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`、`REQ-ORCHESTRATE-1`、`REQ-AUTHORITY-1`、`REQ-CAPABILITY-1`、`REQ-FAILCLOSED-1`、`REQ-FAILCLOSED-2`、`REQ-PRE-1`、`REQ-PACKAGING-1`、`REQ-DOC-TIER-1`、`REQ-ADR-LIFECYCLE-1`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1`、`REQ-CONTRACT-LOCK-1`、`REQ-FEATURE-MULTI-PR-1`
- **关联设计**：[详细设计](../design/loopx-workflow-design.md) 第 14 节（Phase 0 规格锚点，未实现）
- **关联胶囊**：[thin-shell-capability-adapter](../../specs/features/thin-shell-capability-adapter/00-INDEX.md)（Phase 0 Spec Anchor）
- **命名与索引说明**：本文件按 Phase 0 任务指定的带 `ADR-` 前缀文件名落盘。仓库机械校验只识别 `NNNN-短横线标题.md` 顶层文件，且 Active 热读索引当前 12/12 份已满；因此本 ADR 以 Proposed 状态单列于 `docs/adr/README.md` 的 Proposed 待决区，不计入 Active。Gate1 接受时须由授权人裁决 Active 名额与 `NNNN-` 迁移；Accepted 之前不进入实现，Phase 0 不移动既有 ADR、不修改测试或检查器。

## 背景

`loopx-workflow` 在 `1.2.4`（`origin/main` = `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`）已经具备薄入口、标准 npm 分发包、安全 `init`、外部仓 scoped L0、统一 `loopx`/`gh` 可用性、三层能力探针、单 LoopX adapter、arch-guard 边界、包装与 30 个 VerifyTree 节点等基础。但只读源码实证表明，距离“薄接入壳 + 能力自适应适配”仍有四类结构性重耦合，且它们互相牵连，不能用零散补丁各自为政：

1. **本地 registry 默认值与路径/解析双份实现**：`lib/workflows/runtime.js` 在未显式指定时默认 `<projectRoot>/.loopx/registry.json`，`lib/paths.sh` 保持同一默认；`scripts/preflight-check.sh` 另有一套 `resolve_loopx_bin`。这与全局/项目级 registry 真相源方向不一致，也让 Node/Shell 两侧可能分叉。
2. **仓库自身治理规则硬编码在生产模块**：`lib/write-scope-guard.js` 把 `docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 的写范围白名单写死在通用逻辑里；`scripts/docs-static-check.js` 硬编码 workflow PRD/ADR 路径；`lib/domain/verify-tree.js` 的 30 个节点绑定 workflow 源码路径；`scripts/preflight-check.sh` 硬编码 7 个 workflow 核心技能。外部仓遇到的是“专属节点大面积 skipped”，而不是一组有意义的通用本地 L0/L1。
3. **仅源码仓需要的工具与治理代码同目录随运行时发布**：`lib/workflows/prove-surface.js`（1544 行）、`lib/eval/blind-review.js`、`scripts/lint-runner.js`、`scripts/prove-freshness.js`、`scripts/branch-protection.js` 等与运行时共用 `lib/`/`scripts/` 目录；同时必须保留 v1.2.4 D6 的承诺——在源码 checkout 中通过已安装 CLI 仍执行完整治理检查。
4. **评审与历史壳并存、大模块缺少能力级退役契约**：宿主委派（`lib/review/host-delegation.js`、`result-normalizer.js`、`verify-fixes.js`）与同步回退（`authentic-review.js`、`pipeline-steps.js`、`state-kernel.js`、`model-runner.js`、`bundled-runner.js` 等）双轨并存；`lib/domain/acceptance-tree.js` 与 `lib/domain/acceptable-tree.js` 是仅作兼容的空 re-export 壳；当前只有行内 `// shortcut:`，缺少“目标原生能力/协议 + 能力开关 + 对等测试 + 机器可判退役条件”的模块级退役机制。

与此同时，LoopX 原生侧已提供可消费的机器信号：`loopx capability list/show --format json`（`loopx_capability_catalog_v0` / `loopx_capability_detail_v0`）、能力状态与 provider readiness、`implemented_protocols`，以及扩展清单的 `requires_loopx_api` 整数协商。但这些目录不覆盖每个 CLI flag 与输出字段的完整契约，因此发现层可以目录优先，执行契约层仍必须由现有三层探针确认；目录不能替代探针，也不能被当成第二套能力注册表。

本决策同时锁定三个 Owner 架构选择：**A1（能力真相源：目录优先 + 既有三层探针确认，fail-closed）**、**B1（Polyfill 载体：包内 `lib/polyfills/<id>/` 清单模块 + 对等测试 + 机器可判 `retire_when`，delete-first 无损退役）**、**C1（仓库级治理：通用治理引擎 + 仓库 pack，外部仓走通用 pack，源码仓 pack 保留全部严格守卫）**。三者不得被后续实现切片推翻或弱化。

## 决策

### D0 Phase 0 边界与交付纪律

1. Phase 0 仅交付 17 个 docs/specs Markdown 文件：6 文件契约胶囊 `specs/features/thin-shell-capability-adapter/{00-INDEX,01-decisions,02-prd,03-stories,04-contract,05-evidence}.md`、七个独立切片锚点 `specs/features/thin-shell-capability-adapter/slices/{S0,S1,S2,S3,S4,S5,S6}-contract.md`、本 Proposed ADR、`docs/adr/README.md` Proposed 登记，以及 `docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 中明确标记为 Proposed / 尚未实现的架构契约条目。
2. Phase 0 不修改任何生产代码、测试、`package.json`、`bin/`、`lib/`、`scripts/`、`slimming-baseline.json` 或其它项目；不创建第二份 `.loopx/registry.json`；不触碰真实/global registry 或 `.runtime/`。
3. 不自我批准：不运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或未经授权的 `merge`；不向 `main` 直接推送。每个实现切片必须是独立 PR、独立 Gate2，并由 `loopx-flow merge` 合入。
4. 不发明任何未来版本号、发布日期或排期；预置与实现切片只用 `S0`、`S1`–`S6` 与依赖顺序标识。回归验证使用现有版本的真实 `npm pack` 产物。

### D1 [A1] 能力真相源：目录优先 + 三层探针确认

1. **发现层（可选、廉价）**：当 LoopX 可用且支持 `capability list/show --format json` 时，由唯一 adapter `lib/adapters/loopx.js` 读取并对目录/详情 schema（`loopx_capability_catalog_v0` / `loopx_capability_detail_v0`）做白名单校验，获取能力存在性、status、provider `ready`、`implemented_protocols` 与 entry command。目录仅用于发现与状态；读取失败或旧版无该命令不得被误判为“无能力”，而是交给下一层。
2. **执行契约层（权威）**：保留并迁移现有三层探针 `lib/capability-probe.js` 语义：① 子命令 `--help` 必填 Flag/子命令签名探针；② JSON 载荷 `schema_version` 白名单与 payload 契约（含未在白名单内的可选 `goal-acceptance` 结构校验）；③ `--version` 软提示（仅告警，不阻断）。缓存键必须包含真实 `loopx` 二进制路径/版本、目录摘要、协议 schema 版本集合与探针实现版本；任何一项变化即失效重算。
3. **裁决表（fail-closed，无静默降级；与 `04-contract.md` §7.0 14 行逐行等价）**：

| 场景 | 原生目录/探针事实 | 裁决 | 开关与修复 |
|---|---|---|---|
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true`，或 `default_enabled: false/未知` 且有显式启用证据），`provider_state.ready: true`，协议探针通过 | 兼容 | `native`（永远优先；含 `status_floor: experimental` + 能力 status `experimental` + 显式启用 + ready + 探针通过；即使 polyfill 开关开启） | 不启用 polyfill；任何 polyfill 不得接管 |
| 目录可用，能力已声明，已启用，`provider_state.ready: true`，status 有效且 rank ≥ `status_floor`，但协议/签名/payload 不兼容、失败或未知 | 不兼容/未知 | `blocked`（fail-closed） | 禁止 polyfill 接管；不自动重试 polyfill；输出缺失协议与升级/修复命令 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，`provider_state.ready: true`，但 `default_enabled: false/未知` 且无显式启用证据 | 未启用/无显式启用证据 | `blocked`（fail-closed；不得判 `native`，也不得当作能力缺失走 polyfill） | 提示显式启用或配置修复；polyfill 开关不得接管 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用（`default_enabled: true` 或显式启用证据），但 `provider_state.ready: false/缺失/未知` | provider 未就绪 | `blocked`（fail-closed；不得判定为能力缺失、不得走 polyfill、不自动重试） | 输出 provider 就绪修复/等待诊断；polyfill 开关不得接管 |
| 目录可用，能力已声明，已启用且 `provider_state.ready: true`，但 status 有效且 rank < `status_floor` | 低于显式 floor | `blocked`（不得判 `native`；不得被 polyfill 覆盖） | 提示升级原生或合规调整显式 floor；不得当缺失 |
| 目录可用，能力已声明，但 status 缺失/未知/枚举外，无法确认 rank | 状态未知/枚举外 | `blocked`（fail-closed） | 不得推断为缺失或低于门槛；输出未知状态诊断 |
| manifest 的 `status_floor` 缺失或不在枚举内 | 不适用 | manifest 校验失败并 fail-closed，不进入 native/polyfill 裁决 | 拒绝加载；不得默认 ready |
| 目标能力未确认：manifest 使用 `04-contract.md` §7.2 唯一未确认形态（`target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`；非目录明确缺失/未声明，也不是已声明原生能力或探针事实） | 未确认目标 | polyfill 的有效开关为开启（§7.2 统一规则：显式 `true`/`enabled` 或 `false`/`disabled` 覆盖始终优先于默认值；无显式覆盖时 `switch.default: enabled` 且 `enabled_by_default: true`）且本地自检通过 → `polyfill`，`resolution` 必须披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、本地自检失败或未知）必需能力 `blocked`、可选能力 `WARN` | 永不判 `native`，不得复用“目录明确缺失/未声明”行或猜测/查询目录；披露目标未确认与不退役修复说明；开关开启仅影响本行是否允许本包 polyfill，不改变原生优先 |
| 目录可用，能力已声明，status 有效且 rank ≥ `status_floor`，已启用，`provider_state.ready: true`，目录/探针明确目标协议 `not_declared`（非执行错误/未知） | 目标协议未声明 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅明确未声明才按 `switch` 裁决；必需能力关闭开关不得静默降级 |
| 目录可用，能力明确不存在/未声明 | 缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 仅在明确缺失时按 `switch` 裁决 |
| 目录不可用（旧版 2.3.0 无目录、读取失败、未知目录 schema）且旧三层探针确认原生存在且兼容 | 探针兼容 | `native`（即使 polyfill 开关开启；不得因缺目录判缺失） | 不启用 polyfill；不因目录缺失新增阻断 |
| 目录不可用且旧三层探针确认原生存在但不兼容 | 探针不兼容 | `blocked`（fail-closed） | 禁止 polyfill 接管覆盖 |
| 目录不可用且旧三层探针明确报告目标能力/协议缺失（未声明/`not_declared`，非错误/未知） | 仅明确缺失 | polyfill 开启且自检通过 → `polyfill`；否则必需 `blocked`、可选 `WARN` | 按开关裁决；必需能力关闭开关阻断 |
| 目录不可用且旧三层探针执行失败、结果未知或无法判定 | 未知 | `blocked`（fail-closed） | 禁止推断为缺失，禁止 polyfill 接管 |

本表 14 行是权威 A1 裁决表；`status_floor` 的唯一允许值与顺序见 `04-contract.md` §7.2（`experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，manifest 缺失/枚举外 fail-closed）。`status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性为相互独立维度：`status_floor: experimental` + 显式启用 + `provider_state.ready: true` + 探针通过必须判 `native`；能力已声明 + `provider_state.ready: false/未知` 必须判 `blocked`（不得当缺失/走 polyfill）；已声明 + `default_enabled: false/未知` 且无显式启用证据必须判 `blocked`（不得判 native/缺失）。只有“能力明确不存在/未声明”、目标协议明确 `not_declared`，或“目标能力未确认”行且 有效开关开启（显式覆盖始终优先于默认值）并通过本地自检时才允许按开关进入 polyfill；`capability_id: null` 的未确认目标必须独立走该行（有效开关开启（显式覆盖始终优先于默认值）且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需能力 `blocked`、可选能力 `WARN`；永不判 `native`、不得当作目录明确缺失或已声明原生能力，禁止原生委派且 `retire_when` 恒 false）。禁止以“experimental/默认关闭/枚举外”一句概括阻断，禁止把 provider 未就绪归类为缺失。

4. **旧版兼容**：LoopX `2.3.0` 等无 `capability list/show` 的版本**先运行现有三层探针**：探针确认原生存在且兼容 → `native`（即使 polyfill 开启）；原生存在但不兼容 → `blocked`（禁止 polyfill 覆盖）；只有探针明确确认能力/协议缺失（`absent`/`not_declared`，非执行错误、未知或无法判定）才按 polyfill 开关裁决为 `polyfill` 或 `blocked`/WARN；探针失败/未知一律 `blocked` fail-closed。不得因目录命令缺失新增阻断，不得弱化既有 BLOCK/WARN 分级与行为。
5. **无拆分权威**：绝不在原生执行失败后自动改用 polyfill 重试；只有原生完全没有声明该契约时 polyfill 才可接管。原生负责的写入、Gate、change-quality 严格收据与 Goal 验收永远只由原生写。
6. **可观测性**：`loopx-flow doctor`、`status --next --format json`、`pre-review --json` 输出机器可读的能力解析清单（`native` / `polyfill` / `blocked` / `warn` + 原因 + 目标原生契约 + `retire_when` 求值状态）。缓存命中只省探测时间，不改变裁决语义。
7. **不另造版本体系**：只消费/校验原生 `requires_loopx_api`、各协议 `schema_version` 与目录 schema；不新增 workflow 私有协议版本号。目录字段缺口只能反馈给上游按既有协议机制演进，或在本地探针中显式声明为待补契约。

### D2 [B1] Polyfill 载体、delete-first 退役与无损对等

1. **Delete-first 清理目标**：在新实现切片中，先清理已有价值被替代的旧轨，不保留兼容壳或第二实现：
   - 删除遗留同步评审回退双轨（`lib/workflows/authentic-review.js` 的同步模型审查路径，以及仅被该路径使用的 `lib/review/pipeline-steps.js`、`state-kernel.js`、`model-runner.js`、`bundled-runner.js`、`prompt-builder.js` 等；逐项用引用图确认为死代码后在同一 PR 删除，共享支撑模块保留并登记到 P7 的 `owned_paths`）。PR 正文生成能力迁移到既有 `lib/pr/body-generator.js`/`lib/review/pr-body.js` 路径，不保留空壳。
   - 删除已弃用的空 re-export 壳 `lib/domain/acceptance-tree.js`、`lib/domain/acceptable-tree.js`，同步清理 `lib/infra/acceptance-rules.js` 的回退 require、`lib/domain/verify-tree.js` 节点 `input_refs`/`unit_tests` 引用与对应测试；术语统一为 LoopX Goal 级 `AcceptanceTree` 与仓库级 `VerifyTree`。
   - 删除重复的 LoopX 解析/ registry 默认实现：`lib/paths.sh` 改为调用 Node 单一实现的最小薄包装，`scripts/preflight-check.sh` 不再自己维护第三份 `resolve_loopx_bin`；`runtime.js` 与 `paths.sh` 统一走单一 registry 解析入口，外部仓不再默认 `<root>/.loopx/registry.json`。
   - 对与原生重叠的检查（change-quality 结果校验、pr-review check-result/merge-readiness、delete-first 退役 diff 校验等）优先委托原生；在原生尚未声明等价契约时，只能由下述带清单的 polyfill 承接，并在原生可用后按退役协议删除。
2. **Polyfill 单元形态**：每个 polyfill 位于包内 `lib/polyfills/<id>/`，至少包含 `manifest.js`、实现入口（`manifest.impl.entry` 指向的本包模块）以及可被解析器读取的 `retire_when`；对等测试放 `tests/unit/polyfills/<id>-*.test.js`。`04-contract.md` §7.2 是 `wf_polyfill_manifest_v0` 的唯一机器规范；本文件的示例必须与该节完全同形（`protocols` 为 `{id, schema_version}` 对象数组，`switch` 为 `{kind, name, default}`，`impl` 为 `{entry, owned_paths}`，`replay_fixtures` 为数组）。`status_floor` 的允许枚举与门槛顺序为 `experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，枚举外状态一律按未达门槛 fail-closed。manifest 最小字段与示例：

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

字段约束：`target_native.capability_id` 只有两种合法形态：目标能力已确认时必须为目录/探针可验证的非空字符串（禁止空串、占位/猜测/伪造 ID）；目标能力整体未确认时唯一合法形态为 JSON `null` 且同时 `protocols: []`、`must_be_declared: true`，裁决严格走 §7.0“目标能力未确认”行（有效开关开启（显式覆盖始终优先于默认值）且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false；validator 必须接受唯一 null 形态并拒绝空串/占位/null 配非空 protocols/缺 must_be_declared）。能力已确认时 `protocols` 非空对象数组，未声明目标协议仅允许 `must_be_declared: true` 且 `schema_version` 空字符串占位；能力未确认时 `protocols` 必须为 `[]`。`switch.kind` 仅允许 `env` 或 `config`，`switch.name` 非空且唯一，`switch.default` 仅允许 `enabled` 或 `disabled`，`enabled_by_default` 必须为布尔值且严格等于 `(switch.default === "enabled")`，缺字段、类型错误、枚举外或不一致时 validator fail-closed 拒绝加载（绝不默认开启）。**唯一有效开关状态（effective switch）**：声明通道中针对 `switch.name` 的显式 operator override 值 `true`/`enabled` 归一为开启、`false`/`disabled` 归一为关闭，显式 override 始终优先于 `enabled_by_default` 与 `switch.default`（例如 default enabled + 显式 `false`/`disabled` 必为关闭，default disabled + 显式 `true`/`enabled` 必为开启），禁止以任一默认字段的析取绕过显式禁用；无显式 override 时严格取 `switch.default`，不得仅凭 `enabled_by_default: true` 推断开启；显式值非法/无法解析 fail-closed 绝不默认开启。该有效开关适用于 ①原生明确缺失/未声明目标协议 ②已声明目标协议明确 `not_declared` ③未确认目标（`capability_id: null`、`protocols: []`、`must_be_declared: true`）三类 absence 行，只决定这些行中 polyfill 是否可接管，不改变原生优先、不覆盖原生不兼容/provider 未就绪/未启用 `blocked`、不关闭必需能力的 fail-closed（关闭时必需 `blocked`、可选 `WARN`）、不关闭离线安全断言；`impl.owned_paths` 是退役时随目录一并 delete-first 的仓内路径数组。

3. **不新增第二套能力注册表**：manifest 只把本包实现映射到原生 capability/protocol 外键（或显式标记原生尚未声明的目标协议），不定义新的领域能力目录；能力 ID、status 与 readiness 以 LoopX 原生目录与探针为唯一真相源。`// shortcut:` 继续管理 polyfill 内部行内临时分支（`REQ-SHORTCUT-1`），不替代模块级 manifest 与 `retire_when`。
4. **`retire_when` 机器可判**：采用结构化条件（`wf_polyfill_retire_when_v0`），条件类型限定为：① 原生能力按 §7.0 满足声明门槛（status 有效且达显式 `status_floor`，含 floor=experimental+status=experimental、`provider_state.ready: true`、已启用/显式启用证据成立，且 `capability_id` 非 null/已确认；未确认能力恒 false）；② 所需原生协议/命令已明确声明且签名+payload 探针通过；③ 对等测试 `parity_suite` 全绿；④ 真实/代表性 replay fixtures 无回归；⑤ `loopx-flow doctor --format json`（或等价 CI resolver）求值 `retire_ready === true`。③④必须消费既有不可变测试基线提交 **B**（为 R 的严格祖先，包含实现/manifest/fixtures）对应的 `wf_polyfill_retirement_receipt_v0`（提交于 R，`baseline_revision` = B，不得写 R/D/E 自身哈希，不得预填未来 D 结果）；回执以 B 树重算 digest/指纹并固化归一化对等/回放结果，R 自身提交身份由 E 验证回执 `receipt_commit`/`receipt_digest` 外部绑定。⑤的 resolver 由非循环条件与新鲜回执有效性合取得出，输入指纹变化须在删除前重取基线回执。原生未声明目标协议或能力未确认时条件必须为 false；禁止到期日期或人工口头判断；具体 schema 与校验规则见 `04-contract.md` §7.3/§7.5/§8.2。
5. **无损退役协议（B→R→D→E 回执链 + 离线底线）**：
   - **对等基准是原生协议而非内部函数**：同一组 golden fixtures 分别跑 native 与 polyfill，比较归一化后的 verdict / receipt / 错误码 / 退出码 / 只读或显式写入副作用；差异必须为零，或登记书面豁免并在退役前消解。
   - **影子比对不双写**：原生可用但尚未切换时，可在 doctor/测试中对同一输入只读跑两路并报告差异；权威执行始终只选一路，绝不双写。
   - **先对等、后删除、再无 LoopX 验证（可构造、非自指）**：测试基线 **B** 是已存在且不可变的祖先提交（含 polyfill 实现/manifest/对等套件/fixtures）。回执提交 **R** 只新增 `specs/features/<feature>/retirement-receipts/<polyfill-id>.json`（`wf_polyfill_retirement_receipt_v0`），其 `baseline_revision` = B（不是 R 自身），记录可由 B 重算的 manifest/fixtures/protocol 指纹、原生状态/协议探针、归一化对等/回放结果与 `retire_ready`；R 文件不含自身提交哈希、不预填未来 D 结果；R 身份由 PR/提交记录、持久 ref 与 E 的 `receipt_commit`/`receipt_digest` 外部绑定。删除提交 **D** 是 R 的严格后代，只做完整 delete-first 删除并保留 R 回执；`git diff R..D --name-status` 仅允许：① 期望删除集合（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js`）全部消失且以 `D` 出现，不得出现 `A`/`C`/`R`/`T` 或范围外 `D`；② 在 R 树已存在、限于白名单的 `M` 伴随清理，且每个 `M` 路径必须同时属于执行该退役的所属切片（S3/S4/S5）锚点 `Allowed Write Scope`：`slimming-baseline.json`（D 提交仅删除指向自有已删除/修改路径的过期行或下调对应缩小行，不新增/不上调；不得修改其它切片行，R 基线引用被删路径时必需），以及该所属切片锚点内、R blob 直接字面引用 `lib/polyfills/<id>/`/manifest/`LOOPX_DISABLE_POLYFILL_<ID>` 或静态 `import/export from`/字面动态 `import()`/`require()`/`require.resolve()` 说明符（相对说明符按 caller 目录 POSIX 规范化且不逃出 repo root，按 R 树 exact/扩展名/目录 `index.js` 解析命中该 polyfill 预期删除集/manifest/polyfill 目录；非字面或解析到删除集外不算）的既有共享 dispatcher/调用方/import-export/测试文件（仅移除或重定向开关分支/导入导出/注册/测试引用，可重定向到既有原生或共享模块；不得新增实现、新文件、兼容 shim、第二实现或新的 polyfill 引用；不得修改 `05-evidence.md`、`docs/adr/*.md`、`docs/design/loopx-workflow-design.md` 或任何锚点外路径；未知、锚点外或白名单外 `M` 拒绝；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`，若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1）。不得保留兼容 shim 或第二实现；P1/P2 仅删除重复 adapter/节点。删除后验证提交 **E** 是 D 的严格后代，只新增 `retirement-receipts/<polyfill-id>.verification.json`（`wf_polyfill_deletion_verification_v0`，绑定实际 B/R/D 提交、R 回执摘要、D tree/diff 摘要、零引用与 `delete_first_verified: true`、以及 P1/P2 的 D 上无 LoopX 旅程实跑结果）。退役 PR 在合入前以 PR 分支对象为权威校验 B→R→D→E 严格祖先链（B→R→D→E 各不同）、R/D 回执字节与摘要、B 重算指纹、R..D name-status 白名单删除范围与 D 上零引用；合入前必须将每个 attempt 的 B/R/D/E 写入持久不可变 attempt-scoped refs `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>` 固定为该 attempt 的 E commit 全 40-hex OID；命名空间不允许时回退等价附注 tags `refs/tags/loopx-retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 并在 PR/audit 记录实际 ref 名；每个 attempt refs 一经创建不可移动/删除/复用，修订 retirement PR 的新 E OID 必须使用新 `<attempt-id>` namespace 且旧 attempt refs 保持原 OID 可恢复；E 回执不得自写 E hash/attempt-id，selected attempt 仅记于外部 PR/audit）。因 `loopx-flow merge` 使用 `gh pr merge --squash --delete-branch`，**不得**在 squash 后的 `origin/main` 上要求/用 `git log`/`merge-base` 重放 R/D/E 祖先或查找原始 R/D 提交；合入后以 squash commit `S` 必须可由 `origin/main` 到达、`S^{tree} == E^{tree}`、S 树内 R 回执/verification 字节与摘要同 E、且 S 唯一引入 verification 路径为绑定，产出 `wf_polyfill_post_merge_audit_v0`（`squash_commit`、`pr_head_commit`=E、`attempt_id` 为 selected 且必须等于 `pr_head_commit`/E OID、`original_refs` 为 selected attempt refs 映射、可选只读 `prior_attempt_refs`、`squash_tree_digest`、`receipt_digest`、`deletion_tree_digest`、`deletion_diff_digest`、`post_merge_reproducible`、`audit_scope`、`command`、`exit_code`）。新 clone 须按 selected `<attempt-id>` 执行 `git fetch origin 'refs/loopx/retirements/<polyfill-id>/<attempt-id>/*:refs/loopx/retirements/<polyfill-id>/<attempt-id>/*'`（或回退 `git fetch --tags origin`）恢复 selected B/R/D/E 并校验 audit `attempt_id`/`original_refs` 后按树/字节绑定重跑校验（旧 attempt refs 可独立恢复但不得替代 selected）；恢复 refs 缺失/不可重算时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露，不得声称合入后可复现。合入前验证为权威边界；回执缺失、摘要不符、指纹漂移、自哈希占位或 E 缺失均拒绝，须在删除前刷新基线回执。
   - **P1/P2 离线价值保留（所有退役规则统一）**：通用治理引擎与仓库 pack 永久保留无 LoopX 的本地离线 L0/L1 执行与规则；P2 的本地写范围守卫在离线时仍 fail-closed（不得弱化为 WARN 或仅在线）。P1/P2 退役要求 R 回执 `offline_value_check.required: true`，并在 D 提交树真实执行安装态无 LoopX 外部仓旅程，其结果只由 E 验证回执记录 `no_loopx_installed_package_journey: "pass"`（附真实 command/exit_code/observed）证明通用引擎/pack 仍提供离线 L0/L1 与写范围守卫；R 不得填写未来 D 的 pass；D 后旅程失败/未执行/未知或 E 缺失即使原生能力可用也禁止退役，不得把离线路径留给原生。该要求贯穿 §7、§8、§9 与所有 P1/P2 退役路径。
   - **退役动作 delete-first**：在删除提交 D 内删除整个 `lib/polyfills/<id>/` 目录、manifest 中 `impl.owned_paths`、开关/配置分支、专属测试与文档条目（保留不可变基线回执 R 与 D-bound 验证回执 E 审计记录），并按上述白名单仅做所属切片锚点内 `slimming-baseline.json`/必要伴随清理（不改 Phase 0 文档/ADR/Design）；不留兼容 shim、不保留第二实现、不靠到期注释掩盖未对等。
   - **可观测性**：退役前后 `doctor` / `status --next --format json` / `pre-review --json` 必须明确显示该能力当前实现、`baseline_revision`（B）与退役条件求值结果。
6. **Polyfill 目录映射初始清单（P1–P10）**：具体目标原生协议与 `retire_when` 以 `04-contract.md` 的机器可判契约为准；目标原生协议若当前不存在，manifest 必须标 `must_be_declared: true` 并在真实目录/探针中确认，禁止伪造“已存在协议”；目标能力未确认时 P1–P10 均唯一使用 `capability_id: null` + `protocols: []` + `must_be_declared: true` 并走 §7.0 未确认目标行（有效开关开启（显式覆盖始终优先于默认值）且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不 `native`、禁止原生委派、`retire_when` 恒 false）。P1 仓库本地三层 VerifyTree 引擎 + 通用 L0/L1 节点；P2 Write-scope 切片子集守卫；P3 PR 主题冲突/重复主题检测（`loopx_topic_v2`）；P4 启动前语义查重只读建议（非阻断）；P5 工作流文档规范检查（归仓库 pack，仅当上游声明通用文档引用协议后可退役）；P6 仓库级架构/棘轮/shortcut/包元数据/单批准权威守卫（通用引擎 + 仓库 pack；delete-first 子集优先委托原生 `anti-entropy`）；P7 薄宿主评审委托包装（`--prepare`/`--submit`、归一化、verify-fixes）；P8 本地四门禁收据桥接与 gate-cache（缓存键含能力协商指纹与原生版本/协议版本）；P9 证据组装器（六问、验证矩阵、sources、05-evidence）；P10 Feature 多 PR 生命周期/归档/closeout 判定。

### D3 [C1] 仓库级治理归属：通用治理引擎 + 仓库 pack

1. **拆分引擎与 pack**：通用治理引擎负责树执行、节点/扫描器接口、摘要、收据、结果呈现与规则加载；仓库 pack（至少 `lib/packs/loopx-workflow/` 与外部仓默认通用 pack）声明节点目录、扫描器、文档契约、仓库专属写范围白名单、核心技能清单与工具入口。`isLoopxWorkflowSourceTree` 仅作为默认 pack 选择器，不再决定“整块规则是否跳过”。
2. **移除通用路径中的源码仓硬编码**：`lib/write-scope-guard.js` 不再硬编码 workflow PRD/Design 白名单；`scripts/docs-static-check.js` 不再硬编码 workflow PRD/ADR 路径；`lib/domain/verify-tree.js` 的节点目录迁入仓库 pack；`scripts/preflight-check.sh` 的核心技能清单由 pack 声明；通用引擎不得引用 `docs/prd/loopx-workflow.md` 等固定路径。
3. **外部仓有价值的通用离线面**：外部仓零配置使用通用 pack，实际执行通用的语法/卫生、结构化/写范围/文档引用等 applicable L0/L1，而不是把 workflow 专属节点标成 `skipped` 充当结果；不适用节点必须显式披露原因且不得伪造 PASS。`init`、`doctor`（无 LoopX 时降级诊断）、`pre-review --l0-only`、只读 `status`、本地 todo 投影的离线可用性保持不变。
4. **源码仓 pack 完整保留 v1.2.4 D6**：`loopx-workflow` 源码 checkout（含通过已安装的全局 `loopx-flow` 运行）仍执行全部严格治理检查（ADR 索引/引用完整性、治理不变量、VerifyTree 漂移/孤儿覆盖、包元数据、用户文档守卫、L0 棘轮、单批准权威、既有安全测试等），不得因为 pack 拆分或包裁剪而降低；`prove-surface`、`blind-review`、分支保护与 freshness 工具迁入源码仓 pack 工具目录后，仍须能由源码 checkout 的已安装 CLI 解析到，且不在外部仓默认执行路径中。迁移归属固定：`lint-runner`、`docs-static-check`、`l0-ratchet` 由 S3 迁入；`prove-surface`、`blind-review`、`branch-protection`、`setup-branch-protection.sh`、`prove-freshness` 由 S6 迁入；旧路径由所属切片保留无业务逻辑的薄委托入口并删除重复实现，调用方、CI、测试与旧路径 owner 逐项列于 `04-contract.md` §6.3（含 `auth-gate`/`merge`、Proof CI、`agent-context-eval`、packaging 与 verification-harness 测试），不得出现断引用或第二实现。
5. **Pack 信任边界**：pack 加载 fail-closed；只允许显式启用/已提交且在仓内解析的规则与脚本路径，不静默执行目标仓任意未声明代码；pack manifest 版本与必填字段校验失败即阻断并给出诊断。不得让仓库 pack 演变为绕过 Gate/审批/安全红线的通道。
6. **统一 registry 与路径解析**：Node 侧单一解析入口（`lib/paths.js` + `runtime.js` 使用）遵循 `LOOPX_REGISTRY` 显式 > 现有 LoopX 运行时/全局默认解析，外部仓不再默认 `<root>/.loopx/registry.json`；显式路径无效与无法解析一律 fail-closed；linked worktree 绑定主 checkout canonical registry 的既有行为（ADR-0027，并入 ADR-0008）保持不变；本地残留 registry 仍由诊断显式报告，不新建第二份。`lib/paths.sh` 收缩为调用 Node 的最小薄包装，`scripts/preflight-check.sh` 的 `resolve_loopx_bin` 删除并复用同一 Node 解析器。`LOOPX_REGISTRY`/`LOOPX_BIN` 的既有安全语义不得放宽。
7. **逐项委托原生**：`change-quality` 为交付质量收据唯一所有者；`anti-entropy` 覆盖的 delete-first 退役 diff 校验只在原生 capability 按 §7.0 全部条件满足消费门槛（status 有效且达显式 floor，含 floor=experimental+status=experimental、已启用/显式启用证据、`provider_state.ready: true`、探针通过）时委托；默认关闭无显式启用或 provider 未就绪为 `blocked`，不视为缺失，未满足时明确走已声明 polyfill 或给出阻断诊断，绝不伪造原生结论。

### D4 不变量与永久薄壳职责

实现必须持续满足六条不变量：

1. **单一原生执行边界**：只有 `lib/adapters/loopx.js` 执行 `loopx`、只有 `lib/adapters/gh.js` 执行 `gh`；workflows 不直接 spawn、不自行 `process.exit()`；由 `scripts/arch-guard.js` 与新增 pack/polyfill 规则持续守护。
2. **不建第二状态权威**：Goal/Todo/Lease/Gate/质量收据/验收执行的权威仍在 LoopX；本地仅允许可丢弃运行态（`.loopx/tmp`、`.loopx/cache`、`.loopx/state/...`）并受 `.gitignore` 管理块覆盖。
3. **fail-closed，绝不静默降级**：无原生且无启用 polyfill → 阻断并给修复命令；原生存在但不兼容 → 阻断且不允许 polyfill 覆盖；可选能力缺失才 WARN。
4. **Polyfill 先声明、后可退役**：同一能力同一时刻只允许一个生效实现；manifest 声明目标原生契约、开关、对等测试与 `retire_when`；退役走 delete-first。
5. **保留离线价值面**：无 LoopX/无 gh 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status` 与本地 todo 投影可用；不得以“需要原生”为由删除这些入口。
6. **不新增第二套能力注册表**：能力 ID 以原生目录为准；polyfill manifest 只做外键映射与本包实现声明。

以下属于永久薄壳职责，不因原生能力增长而迁移为 polyfill：CLI 兼容与退出码/帮助契约、跨权威只读绑定与投影、人类断点与授权策略（Mode A/B、Gate1/Gate2、epoch/rebind、批准真实性）、PR/Feature 胶囊与交付生命周期语义、确定性下一步与技能路由、人与 Agent 的产品表面、接入/隔离与 pack 选择、Escalation 与 WARN/BLOCK 策略。

### D5 交付切片与验收要求

1. 实现拆为单契约文件逐片绑定、显式共享 token 有序写权的 6 个业务切片（`S1`–`S6`）与 1 个非 Story 强制前置集成预置 `S0`（Pre-S1 Contract-Binding Integration）：`S0` 在 Phase 0 合并且 Gate1 冻结后、S1 开始前以独立分支/PR/Gate2/`loopx-flow merge` 在自身 `lib/contract-binding.js`/`lib/write-scope-guard.js` token 内落地选择器（仅主契约顶部逐字节精确声明 `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->` 的显式 opt-in Feature 启用严格锚点模式，从可信 Gate1 `approved_base_revision` 不可变 tree 读取并校验 `frozenAnchorDigests`（该 40-hex 提交在 Gate1 冻结时由授权人/CI 发布至持久不可变 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>` 或等价 annotated tag fallback；fresh clone 按确定 ref 从 `origin` 自动 fetch 并核验 OID，`loopx-flow merge` squash+`--delete-branch` 后仍可解析且不要求其为 `main` 祖先，持久 ref 缺失/指向非该提交/对象不可用或摘要不符均 `SLICE_ANCHOR_UNVERIFIED` fail-closed；冻结记录合并后不改写）；未声明 marker 的 legacy Feature 含 ADR 0030 `billing` 的 `slice-a`/`slice-b` 保留主契约行为、不限制切片 ID 为 `S0`–`S6` 且不要求独立锚点；实现 PR 按受保护路径内容/摘要（非 ancestry/merge-base）修改冻结主契约/任意锚点含自己切片锚点/`00`–`04` 即使 `contract_sha` 未变均 `SLICE_ANCHOR_MODIFIED` 非零）、切片锚点严格模式（禁用 `buildCheckVerdict` 全部隐式 allowlist 放行）并把 `lib/workflows/pr.js`、`pre-review-check.js`、`todo.js`、`check.js`、`review.js` 的实时 scope guard 接到所选 `slices/<Sn>-contract.md` 或主 `04-contract.md`（不 union、不回退、主契约 Phase 0 身份不变，S0 锚点 `slices/S0-contract.md` 授权 9 个精确 token）；若未合并不得开始 S1。`S1` registry/路径解析统一与 `paths.sh` 收敛；`S2` 能力协商核心（A1）与可观测输出；`S3` 通用治理引擎 + 仓库 pack + 本地治理 Polyfill P1/P2/P5/P6 + 废弃壳删除 + preflight pack 化；`S4` 评审/PR 双轨 delete-first + P7/P3/P4；`S5` 证据与交付生命周期 P8/P9/P10 + 原生委托；`S6` 源码仓工具迁入 pack、包面、最终基线审计与自身模块行写回及证据汇总（不执行 D 删除）。每个切片的精确 token、共享表、有序写权、AC 与依赖顺序以 `04-contract.md`（含 §6.2 共享表、§6.4 实时选择与严格模式规则）为准；S0–S6 对 `slimming-baseline.json` 均仅按 `04-contract.md` §4.2 有界写权处理本片锚点内实际新增/修改/删除生产模块的精确行（新增手工登记实测指标；合同所需实现实际改动自身既有模块时按实测精确调整并在 PR 记录依据与前后值、不设余量；删除/缩小则删除/下调；禁止越界改他片行或无依据抬高无关既有阈值）；S6 除登记/调整自身新增 pack 工具与旧工具/核心模块行外，还最终审计全部 S0–S5 行且不越权代改；P1–P10 的 D 退役与伴随清理仅由所属 S3/S4/S5 锚点内执行（D 的 baseline 行只删除/下调、不新增/不上调）。
2. 每个切片（含 `S0`）必须独立走 PR、独立 Gate2 与 `loopx-flow merge`；`S0`–`S5` 不得修改冻结的 `00`–`04`、任意 `slices/*-contract.md` 锚点与 `05-evidence.md`（opt-in 实现 PR 修改自身/其它冻结锚点或新增/删除/改名一律 `SLICE_ANCHOR_MODIFIED` 非零，即使 `contract_sha` 未变，仅单独授权并重新通过 Gate1 更新冻结记录并发布新持久 freeze ref/tag 的 Spec 修订 PR 可修改（旧 ref 保持原 OID））（`slimming-baseline.json` 由各切片按 `04-contract.md` §4.2 有界写权仅处理自身锚点内实际新增/修改/删除生产模块的精确行，不属 Phase 0 文档）；`S6` 仅额外允许最终证据汇总更新 `05-evidence.md`，其它 Phase 0 文档（含 `00`–`04`、ADR/Design/PRD）仍不授权（`REQ-FEATURE-MULTI-PR-1`）；若发现冻结契约需变更，另开 Spec 修订 PR 并重新过 Gate1。主契约的 ADR 范围 token 为受限文件名模式 `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（按仓库规范 `ADR-NNNN` 命名与同后缀只命中本 ADR，不命中 `ADR-003*9-...`；它是受限匹配而非任意全路径单文件排他，未来迁移为 `NNNN-` 文件名时须随 Spec 修订与检查器精确引用支持一并调整）。
3. 每个切片的验收证据必须覆盖：决策矩阵/对等/回退的自动化测试、`loopx-flow doctor`、clean tree 的 `npm run verify`、真实 `npm pack` 外部仓旅程回归（保留 v1.2.4 D6 承诺）、真实/隔离 registry 零污染、既有安全与治理测试零删除/零弱化；S0 还须覆盖显式 opt-in 冻结摘要校验、持久 freeze ref/tag 发布与按需 fetch/核验、缺失或非法 `approved_base_revision` 或持久 ref/tag 缺失/指向非该提交/对象不可达/摘要不符 fail-closed、自改冻结锚点 `SLICE_ANCHOR_MODIFIED` 负例（按内容/摘要而非 squash 后 ancestry），以及强制 fresh-clone post-squash 回归（模拟 Gate1 冻结→`gh pr merge --squash --delete-branch`→经 upload-pack 远端传输 fresh clone `main`，先确认无批准提交对象，再证明 selector/live `pr create --write-scope`/`pre-review --l0-only --json`/`todo claim/done`/`check` 按确定 ref 取回并校验后通过；含 annotated tag fallback 与未持久化/摘要篡改负例）及 ADR 0030 `billing`/`slice-b` legacy 端到端正例（`tests/unit/adr-0030-m3-multi-pr-topic.test.js`）。
4. 本 ADR 的接受、命名迁移与 Active 名额由授权人类决定；Phase 0 只提交 Proposed。任何切片在 ADR 未被授权接受前不得进入实现。

## 否决

- **否决 A2（按 LoopX 版本硬编码功能表）**：扩展能力由 provider 动态提供，与核心版本无固定对应；补丁/回移/自定义二进制会误判，且与 `REQ-CAPABILITY-1` 的能力探针方向冲突。
- **否决 A3（立即要求上游新增统一消费契约）**：可作为长期方向，但依赖跨仓协调且当前上游目录/协议 + 现有探针足以支撑 A1；不在本决策中假设上游排期或另造本地版本体系。
- **否决只读原生目录而不做执行契约探针**：目录不含 flag/字段级契约，签名或 payload 失配时会造成“发现可用但执行失败”或静默降级。
- **否决在原生执行失败后自动重试 polyfill**：会形成双重语义、不可归因收据与第二权威。
- **否决 B2（仅扩展现有 `// shortcut:` 注解）**：无法表达能力级开关、对等测试与机器可判退役条件，也无法在 doctor/status 中呈现 native/polyfill 裁决；`// shortcut:` 保留为内部辅助。
- **否决 B3（独立 npm 包或 LoopX 扩展承载核心 polyfill）**：核心离线 L0/pre-review/init/宿主包装必须在无 LoopX 时可跑且兼容 Node >=22.22.3；拆包会引入安装摩擦、双重生命周期与第二权威风险。
- **否决只按到期日期删除 polyfill**：退役必须证明原生对等（协议 + 探针 + 对等测试 + 回放），否则会出现“到期强删”或“永不到期”。
- **否决 C2（仓库级治理整体委托原生 L2/L3 mounted pack）**：原生挂载 pack 依赖在线 LoopX、机器私有配置且仅 advisory/L2/L3 定位，会破坏外部仓离线 L0/L1 与可提交复现的团队规则。
- **否决 C3（维持现状、源仓检测后 skipped）**：外部仓仍得不到有意义的通用门禁，且硬编码、双轨与无退役条件问题持续；即使选择 C3 也须先修 registry 与协商，但 Owner 已选择 C1。
- **否决 pack 静默执行目标仓任意脚本、或通过 pack 放宽 Gate/审批/安全断言**：pack 只声明规则与受控仓内工具，不成为绕过安全边界的旁路。
- **否决在 Phase 0 修改生产代码/测试/检查器或移动既有 ADR 来让机械检查变绿**：Phase 0 价值是可审阅的契约锚点；命名/Active 冲突透明登记并交由 Gate1 授权人裁决。

## 修订

- **PRD**：本 Phase 0 已在 `docs/prd/loopx-workflow.md` 新增并明确标记为 Proposed/尚未实现的 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`；既有 `REQ-CAPABILITY-1`、`REQ-PRE-1`、`REQ-PACKAGING-1`、`REQ-CONTRACT-LOCK-1`、`REQ-SLIMMING-1`、`REQ-SHORTCUT-1` 等继续适用。实现切片不得在未修订 PRD/Design 的情况下改变失败条件或行为。
- **设计**：本 Phase 0 已在 `docs/design/loopx-workflow-design.md` 新增第 14 节描述目标分层、A1 决策表、B1 manifest/`retire_when` 与无损退役、C1 引擎+pack 与 registry 解析契约。后续切片落地时若需修订第 2 节运行结构、第 3 节命令/能力矩阵、第 8 节审查路径或第 13 节精简护栏中与旧实现冲突的句子（例如旧同步评审路径描述），须另开 Spec 修订 PR 并重过 Gate1 同步 PRD/Design/ADR（实现切片 PR 不在各锚点外直接修改 Design/ADR）；实现前不得删除旧描述冒充已实现，也不得让文档停留在与代码矛盾的状态。
- **退役**：列出 D2 的 delete-first 目标与 P1–P10 的 `retire_when` 契约；P1–P10 退役 PR 必须由所属 S3/S4/S5 切片在其本锚点内删除整个 polyfill 目录、`owned_paths`、开关/分支与专属测试，按 R..D 白名单仅做所属锚点内必要伴随清理并更新自身 `slimming-baseline.json` 行（S6 不执行 D 删除，仅最终基线审计、自身模块行写回与汇总证据）；退役验证与 squash 合并后的审计以 PR 合入前校验 + 持久 attempt-scoped `refs/loopx/retirements/<id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>`=selected E 全 40-hex OID，旧 attempt refs 保留可恢复；audit evidence 记 selected `attempt_id`/`original_refs`）或回退 tags + `S^{tree} == E^{tree}` 绑定为准（见 `04-contract.md` §7.5），不得在 squash 后的 main 上要求 R/D/E 为祖先。历史 ADR 与历史证据不回改。
- **ADR 命名迁移**：Gate1 接受本 ADR 时，由授权人决定是否迁移为 `NNNN-短横线标题.md` 并处理 Active ≤12 名额；迁移前保持 Proposed 单列，不在实现 PR 中扩大 Active 上限或修改检查器。

## 不做什么

- 不修改 LoopX 上游（loopx / Workbench）的 CLI、schema、registry 或扩展清单；不要求上游为本次架构立即改版。
- 不建立第二份 `.loopx/registry.json`、第二套 capability 注册表、第二状态权威、第二评审调度器或第二套版本号体系。
- 不改变 Gate1/Gate2 授权主体、评论签名、`contract_revision` 锁、`gate1VerifyAuthorization`、change-quality 严格收据与 `loopx-flow merge` 的权威语义；不提供任何自我批准、绕过 Gate 或静默降级的快捷方式。
- 不删除、弱化或重写既有安全/治理测试与断言来换取绿灯；不通过修改 `lib/infra/acceptance-rules.js` 放宽 ADR/治理规则。
- 不发明未来版本号、发布日期或排期；不执行 `npm publish`、不创建 release tag、不修改 `package.json.version`。
- 不触碰真实/global registry 或 live `.runtime/`；不触碰其它仓库；不在外部仓默认执行源码仓专属检查。
- 不在本 Feature 中重写与薄壳边界无关的产品语义（如 Gate 策略、人工审批流程或 LoopX 控制面逻辑）。
