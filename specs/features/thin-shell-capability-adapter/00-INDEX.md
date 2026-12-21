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
| `03-stories.md` | 实现切片故事 | `Story-S1`–`Story-S6`：目标、边界、delete-first 目标、polyfill 映射、对等/验证要求、AC 关联 |
| `04-contract.md` | 可审计冻结契约 | 结构化 Requirement、AC 矩阵、Scope、Phase 0 写范围、互斥 Slice 写范围、Verification Plan、Dependency Order、`retire_when` 机器契约、delete-first 目标、硬约束 |
| `05-evidence.md` | Phase 0 证据 | 输入/源码实证、本地验证命令与结果、边界与零污染证据、只读 Gate1 `--prepare`/契约 SHA（如执行）、Slice 证据计划指针 |

## 锁定 Owner 决策速览

| 决策 | 锁定内容 | 决策记录 |
|---|---|---|
| A1 | 能力真相源：原生目录优先（`loopx capability list/show --format json`）+ 现有三层探针确认 flag 与 payload 契约；fail-closed；旧版 LoopX 2.3.0 **先运行现有三层探针**（兼容→`native` 即使 polyfill 开启、不兼容→`blocked`、仅明确缺失才按开关裁决、探针失败/未知→`blocked`）；原生存在但不兼容时阻断，绝不允许 polyfill 静默覆盖 | `01-decisions.md` D1；ADR 0038 D1；PRD `REQ-CAPABILITY-NEGOTIATION-1` |
| B1 | Polyfill 载体与退役：`04-contract.md` §7.2 是唯一 `wf_polyfill_manifest_v0` schema（`status_floor` 枚举 `experimental` < `compatibility-facade` < `active-preview`）；delete-first 清理遗留同步评审回退双轨、空 re-export 壳、重复 LoopX/registry 解析与重叠检查；剩余外部仓核心缺口收进包内 `lib/polyfills/<id>/` manifest 模块 + 对等测试 + 机器可判 `retire_when` + 删除前不可变基线回执；P1/P2 退役保留通用引擎/pack 的无 LoopX 离线 L0/L1 与 fail-closed 写范围守卫；不新增第二套能力注册表 | `01-decisions.md` D2；ADR 0038 D2；PRD `REQ-POLYFILL-CARRIER-1` |
| C1 | 仓库级治理归属：通用治理引擎 + 仓库 pack（`lib/packs/loopx-workflow/` 与外部仓通用 pack）；移除外部路径上的源码仓硬编码；外部仓获得有意义的通用离线 L0/L1；保留 v1.2.4 D6 源码检出安装态治理；统一 registry 解析消除本地 `.loopx/registry.json` 默认冲突 | `01-decisions.md` D3；ADR 0038 D3；PRD `REQ-GOVERNANCE-PACK-1` |

## Phase 0 边界速览

1. 本 PR 只改 `specs/features/thin-shell-capability-adapter/**`、`docs/adr/**`（新增带 `ADR-` 前缀 Proposed ADR 文件与 README Proposed 登记）、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`；零 `package.json` / `bin/` / `lib/` / `scripts/` / `tests/` / `slimming-baseline.json` 改动。
2. 不触碰 `~/.loopx/registry.global.json` 或任何 live `.runtime/`；不在本 worktree 创建 `.loopx/registry.json`；不创建/切换 LoopX Goal、不写 registry。
3. 不运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或未授权 `merge`；不向 `main` 直接推送；不自我审查/自我批准；不合并 PR。
4. 不发明任何未来版本号、发布日期或排期；仅用 `S1`–`S6` 标识实现切片及依赖顺序。
5. 本地验证结果（命令、退出码、边界、SHA256）以 `05-evidence.md` 为准；未执行或失败项诚实标注，不伪造收据或 PASS。
6. 不修改/移动既有 ADR、不修改检查器或测试来让 ADR Active ≤12 计数变绿；Proposed 编号登记与命名由 Gate1 授权人裁决。

## 术语

| 术语 | 含义 |
|---|---|
| 原生能力目录 | LoopX `capability list/show --format json` 的目录/详情包（`loopx_capability_catalog_v0` / `loopx_capability_detail_v0`），用于发现与状态，不替代执行契约探针 |
| 三层探针 | 现有 `lib/capability-probe.js` 的 `--help` 签名、`schema_version` 白名单/payload 契约、`--version` 软提示 |
| `resolution` | 协商结果机器字段：`impl`（`native`/`polyfill`/`blocked`/`warn`）、`target_native`、`retire_when`、原因与缓存/指纹信息 |
| Polyfill | 位于 `lib/polyfills/<id>/` 的包内清单模块：声明目标原生能力/协议外键、开关、实现、`owned_paths`、对等测试、回放夹具与机器可判 `retire_when` |
| 仓库 pack | 声明仓库级节点/扫描器/文档契约/写范围白名单/核心技能/工具入口的治理包；通用引擎按 pack 执行，外部仓默认使用通用 pack |
| 无损退役 | 以原生协议 schema 与归一化 verdict/receipt/错误码/退出码/副作用为对等基准；删除前在不可变基线提交 R 提交 `wf_polyfill_retirement_receipt_v0` 回执，退役提交 D 校验 R 祖先/回执摘要/diff 完整 delete-first 与 D 零引用，不在 D HEAD 重算已删套件；P1/P2 还须无 LoopX 安装态旅程证明通用引擎/pack 离线面保留 |
| D6 承诺 | v1.2.4 的永久保证：在 `loopx-workflow` 源码 checkout 中，通过已安装的全局 `loopx-flow` 运行仍执行完整严格治理检查 |

## 阅读顺序

`00-INDEX.md` → `01-decisions.md` → `02-prd.md` → `03-stories.md` → `04-contract.md` → `05-evidence.md`；产品级需求与设计以 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md` 第 14 节为准。
