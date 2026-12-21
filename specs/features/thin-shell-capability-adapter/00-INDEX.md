# thin-shell-capability-adapter — 00-INDEX

- **Feature**: `thin-shell-capability-adapter`
- **Phase**: Phase 0 — Contract Capsule / Spec Anchor（仅规格与契约文档；不修改生产代码、测试或包元数据）
- **Status**: PROPOSED（Gate1 待授权人审批冻结；Phase 0 不运行自授权）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（`loopx-workflow` 1.2.4）
- **Proposed ADR**: ADR 0038（`docs/adr/` 下带 `ADR-` 前缀的 Proposed 文件，登记于 `docs/adr/README.md` 的 Proposed 待决区；Gate1 由授权人裁决接受与命名迁移）
- **产品需求**: [docs/prd/loopx-workflow.md](../../../docs/prd/loopx-workflow.md)（本 Phase 0 新增并标记 Proposed/尚未实现的 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`）
- **详细设计**: [docs/design/loopx-workflow-design.md](../../../docs/design/loopx-workflow-design.md) 第 14 节（Phase 0 规格锚点，未实现）
- **锁定 Owner 决策**: A1 + B1 + C1（不得被后续切片推翻或弱化；见 `01-decisions.md`）
- **输入来源**: 只读研究文档 `loopx-workflow-thin-shell-architecture-20261220.md`（2026-12-20；研究对象 A 为本仓库 `origin/main` @ `2d61757`，研究对象 B 为本地只读 LoopX 源码实测 `4db8749d1878cfae4e802202a18d40ab58539ce8`）。本文引用沿用其 `wf:<path>:Lx-Ly`（本仓库）与 `loopx:<path>:Lx-Ly`（LoopX）约定，不记录宿主机绝对路径。

## 文档地图

| 文件 | 作用 | 关键内容 |
|---|---|---|
| `00-INDEX.md` | 入口与导航 | 基线、文档地图、锁定决策速览、Phase 0 边界、术语 |
| `01-decisions.md` | 决策记录 | D0 Phase 0 边界；D1 [A1] 能力真相源；D2 [B1] Polyfill 载体与无损退役；D3 [C1] 仓库级治理归属；D4 不变量与永久职责；D5 切片与验收纪律 |
| `02-prd.md` | 本 Feature 的产品需求背景 | 现状证据 C1–C10、目标结果、用户故事需求、离线面、非目标、可观察成功标准 |
| `03-stories.md` | 实现切片故事 | 强制前置非 Story 预置 `S0` + `Story-S1`–`Story-S6`：目标、边界、delete-first 目标、polyfill 映射、对等/验证要求、AC 关联 |
| `04-contract.md` | 可审计冻结契约 | 结构化 Requirement、AC 矩阵、Scope、Phase 0 写范围、单契约绑定 Slice 写范围与显式共享 token 有序写权、Verification Plan、Dependency Order、`retire_when` 机器契约、delete-first 目标、硬约束 |
| `05-evidence.md` | Phase 0 证据 | 输入/源码实证、本地验证命令与结果、边界与零污染证据、只读 Gate1 `--prepare`/契约 SHA（如执行）、Slice 证据计划指针 |

## 锁定 Owner 决策速览

| 决策 | 锁定内容 | 决策记录 |
|---|---|---|
| A1 | 能力真相源：原生目录优先（`loopx capability list/show --format json`）+ 现有三层探针确认 flag 与 payload 契约；fail-closed；按 `04-contract.md` §7.0 14 行权威表独立处理 `status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性：`experimental` 在 manifest floor=`experimental` + 显式启用 + ready + 探针通过时可为 `native`；已声明但 provider 未就绪或默认关闭无显式启用证据为 `blocked`（不得当缺失/polyfill、不重试）；status 低于 floor/枚举外/不兼容 `blocked`；仅明确缺失/目标协议未声明才按开关走 polyfill；目标能力未确认（`capability_id: null` + `protocols: []` + `must_be_declared: true`）独立走未确认目标行——`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`，永不判 `native`、禁止原生委派、`retire_when` 恒 false；旧版 LoopX 2.3.0 先运行现有三层探针四组合（兼容→`native` 即使开关开、不兼容→`blocked`、仅明确缺失按开关、探针失败/未知→`blocked`）；原生存在但不兼容时阻断，绝不允许 polyfill 静默覆盖 | `01-decisions.md` D1；ADR 0038 D1；Design §14.2；PRD `REQ-CAPABILITY-NEGOTIATION-1` |
| B1 | Polyfill 载体与退役：`04-contract.md` §7.2 是唯一 `wf_polyfill_manifest_v0` schema（`status_floor` 枚举 `experimental` < `compatibility-facade` < `active-preview`；`capability_id` 已确认非空可验证字符串或唯一未确认 JSON `null`+`protocols: []`+`must_be_declared: true`，未确认禁止原生委派/`retire_when` false）；目标未确认时统一按 §7.0 未确认目标行裁决（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false）；delete-first 清理遗留同步评审回退双轨、空 re-export 壳、重复 LoopX/registry 解析与重叠检查；剩余外部仓核心缺口收进包内 `lib/polyfills/<id>/` manifest 模块 + 对等测试 + 机器可判 `retire_when` + §7.5 B→R→D→E 回执链（既有不可变测试基线 B → 回执提交 R 不含自身哈希 → 白名单 delete-first 删除提交 D → D-bound 验证提交 E，绑定 B/R/D/tree/diff 摘要与 D 零引用；R 不预填 D 结果；D 的 `git diff R..D --name-status` 仅允许期望删除集合的 `D` 与 R 树已存在白名单伴随清理的 `M`，不得 `A`/`C`/`R`/`T` 或新增第二实现/兼容 shim）；合入前验证为权威边界且同步推送持久不可变 `refs/loopx/retirements/<id>/{B,R,D,E}`（或回退 tags），因 `loopx-flow merge` 为 squash+delete-branch，合入后不得在 squash 后的 main 上用 `git log`/`merge-base` 重放 R/D/E 祖先，只以可达 squash commit `S`、`S^{tree} == E^{tree}` 与树内回执/verification 字节摘要绑定产出 `wf_polyfill_post_merge_audit_v0`，新 clone 拉取持久 refs 后重跑校验，不可恢复时披露 `post_merge_reproducible: false`/`audit_scope: "pre_merge_only"`；P1/P2 永久保留通用引擎/pack 无 LoopX 离线 L0/L1 与 fail-closed 写范围守卫，D tree 无 LoopX 安装态旅程结果仅在 E 验证回执记录 `pass`；不新增第二套能力注册表 | `01-decisions.md` D2；ADR 0038 D2；Design §14.3/§14.4；PRD `REQ-POLYFILL-CARRIER-1` |
| C1 | 仓库级治理归属：通用治理引擎 + 仓库 pack（`lib/packs/loopx-workflow/` 与外部仓通用 pack）；移除外部路径上的源码仓硬编码；外部仓获得有意义的通用离线 L0/L1；保留 v1.2.4 D6 源码检出安装态治理；统一 registry 解析消除本地 `.loopx/registry.json` 默认冲突 | `01-decisions.md` D3；ADR 0038 D3；PRD `REQ-GOVERNANCE-PACK-1` |

## Phase 0 边界速览

1. 本 PR 只改 17 个 docs/specs Markdown 文件（主契约以 17 个 Phase 0 文档范围 token 声明：16 个精确路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；仅在规范 `ADR-NNNN` 命名与同后缀内匹配 Proposed ADR 0038、拒绝 `ADR-003*9-...`，是受限模式而非任意全路径单文件排他）：`specs/features/thin-shell-capability-adapter/{00-INDEX,01-decisions,02-prd,03-stories,04-contract,05-evidence}.md`、`specs/features/thin-shell-capability-adapter/slices/S0-contract.md`…`S6-contract.md`（七个独立锚点）、`docs/adr/ADR-003*8-thin-shell-capability-adapter.md`、`docs/adr/README.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`；零 `package.json` / `bin/` / `lib/` / `scripts/` / `tests/` / `slimming-baseline.json` 改动；主契约 `04-contract.md` 只声明上述 17 个 Phase 0 文档范围 token（无 `specs/features/thin-shell-capability-adapter/**`、`docs/adr/**` 等目录级/`**` 宽通配、不覆盖回执/实现），七个 `slices/S0-contract.md`…`S6-contract.md` 是独立切片机器锚点（单契约文件绑定，拒绝跨片混合/并集）。
2. 不触碰 `~/.loopx/registry.global.json` 或任何 live `.runtime/`；不在本 worktree 创建 `.loopx/registry.json`；不创建/切换 LoopX Goal、不写 registry。
3. 不运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或未授权 `merge`；不向 `main` 直接推送；不自我审查/自我批准；不合并 PR。
4. 不发明任何未来版本号、发布日期或排期；仅用 `S0` 预置与 `S1`–`S6` 标识实现切片及依赖顺序。
5. 本地验证结果（命令、退出码、边界、SHA256）以 `05-evidence.md` 为准；未执行或失败项诚实标注，不伪造收据或 PASS。
6. 不修改/移动既有 ADR、不修改检查器或测试来让 ADR Active ≤12 计数变绿；Proposed 编号登记与命名由 Gate1 授权人裁决。

## 术语

| 术语 | 含义 |
|---|---|
| 原生能力目录 | LoopX `capability list/show --format json` 的目录/详情包（`loopx_capability_catalog_v0` / `loopx_capability_detail_v0`），用于发现与状态，不替代执行契约探针 |
| 三层探针 | 现有 `lib/capability-probe.js` 的 `--help` 签名、`schema_version` 白名单/payload 契约、`--version` 软提示 |
| `resolution` | 协商结果机器字段：`impl`（`native`/`polyfill`/`blocked`/`warn`）、`target_native`、`retire_when`、原因与缓存/指纹信息 |
| Polyfill | 位于 `lib/polyfills/<id>/` 的包内清单模块：声明目标原生能力/协议外键、开关、实现、`owned_paths`、对等测试、回放夹具与机器可判 `retire_when`；能力未确认只允许 `capability_id: null`+`protocols: []`+`must_be_declared: true` 唯一形态且禁止原生委派/`retire_when` false |
| 仓库 pack | 声明仓库级节点/扫描器/文档契约/写范围白名单/核心技能/工具入口的治理包；通用引擎按 pack 执行，外部仓默认使用通用 pack |
| 无损退役 | 以原生协议 schema 与归一化 verdict/receipt/错误码/退出码/副作用为对等基准；采用 §7.5 B→R→D→E 可构造回执链：B 为已存在不可变测试基线（含实现/fixtures），回执提交 R 只新增引用 B 的 `wf_polyfill_retirement_receipt_v0`（不含自身哈希、不预填未来 D 结果），白名单 delete-first 删除提交 D（`git diff R..D --name-status` 仅期望删除集合 `D` + R 树既有且属于所属 S3/S4/S5 锚点内的白名单伴随清理 `M`，不改 `05-evidence.md`/ADR/Design）且保留 R 回执，验证提交 E 只新增 `wf_polyfill_deletion_verification_v0` 绑定 B/R/D 提交、R 字节摘要、D tree/diff 摘要、D 零引用与 P1/P2 D 上无 LoopX 安装态旅程实跑结果 `no_loopx_installed_package_journey: "pass"`；合入前校验为权威边界，持久 `refs/loopx/retirements/<id>/{B,R,D,E}`（或回退 tags）+ squash `S^{tree} == E^{tree}` 审计，不在 squash 后 main 重放 R/D/E 祖先；不在 D HEAD 重算已删套件；P1/P2 通用引擎/仓库 pack 离线 L0/L1 与 fail-closed 写范围守卫永久保留且所有退役规则统一适用 |
| S0 Pre-S1 集成预置 | 强制前置、非 Story 的 Phase 0 后/S1 前独立 PR：`lib/contract-binding.js` 单一选择器按分支/PR/CLI 身份选择对应 `slices/<Sn>-contract.md` 或主 `04-contract.md`，接入 `pr`/`pre-review`/`todo`/`check`/`review` 实时 scope guard；不 union、不回退，主契约保持 Phase 0 身份并拒绝实现路径，跨片拒绝；S0 在自身 `lib/write-scope-guard.js` token 内实现切片锚点严格模式（禁用 `buildCheckVerdict` 全部隐式 allowlist，仅接受锚点显式 token，切片分支改 04/05/PRD/Design/ADR/其它锚点 exit 1），S0 锚点 9 精确 token（含 `lib/write-scope-guard.js` 与 `slimming-baseline.json` 按 §4.2 有界写权），S0 未合并不得开始 S1 |
| D6 承诺 | v1.2.4 的永久保证：在 `loopx-workflow` 源码 checkout 中，通过已安装的全局 `loopx-flow` 运行仍执行完整严格治理检查 |

## 阅读顺序

`00-INDEX.md` → `01-decisions.md` → `02-prd.md` → `03-stories.md` → `04-contract.md` → `05-evidence.md`；产品级需求与设计以 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md` 第 14 节为准。
