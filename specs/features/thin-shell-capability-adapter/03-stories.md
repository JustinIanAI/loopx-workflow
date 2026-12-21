# thin-shell-capability-adapter — 03-stories

- **Feature**: `thin-shell-capability-adapter`
- **Status**: PROPOSED（Phase 0 Spec Anchor；以下均为未来实现切片，尚未实现）
- **Phase**: Phase 0 — Contract Capsule；未来实现拆分为 `S1`–`S6` 六个可独立授权、互斥写范围的 PR
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **Proposed ADR**: ADR 0038；产品需求见 [02-prd.md](./02-prd.md) 与主 PRD 新增 `REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`
- **权威契约**: 本文件描述切片愿景与可验收结果；每个切片的精确写范围、AC 映射、验证计划与依赖以 [04-contract.md](./04-contract.md) 为准。切片规划写范围仅作沟通摘要，不替代 contract。冻结的 `00`–`04` 不得由实现切片修改。
- **说明**: 以下条目命名为 `Story-S1` 至 `Story-S6` 以区别于 Phase 0 本身；每条的 Acceptance Criteria（AC）与 `04-contract.md` §2 AC 矩阵逐项对应。

## 切片总览

| 切片 | 目标一句话 | 主要需求 | 删除优先目标 | Polyfill | 依赖 |
|---|---|---|---|---|---|
| Story-S1 | 统一 registry/路径解析，消除本地默认 registry 与重复 shell 解析 | `REQ-GOVERNANCE-PACK-1`、`REQ-ENV-1`..`3`、`REQ-PACKAGING-1` | `runtime.js`/`paths.sh` 本地默认；`preflight-check.sh` 重复 `resolve_loopx_bin` | 无（基础设施） | Phase 0 + Gate1 |
| Story-S2 | A1 能力协商核心：目录发现 + 三层探针 + 裁决表 + 可观测 `resolution` | `REQ-CAPABILITY-NEGOTIATION-1`、`REQ-CAPABILITY-1`、`REQ-FAILCLOSED-1` | 静态能力表作为唯一真相源；失败后回退重试 | 无（协商核心；manifest 加载与 `retire_when` 求值基础） | S1 |
| Story-S3 | 通用治理引擎 + 仓库 pack + 本地治理 polyfill P1/P2/P5/P6 + 空壳删除 + preflight pack 化 | `REQ-GOVERNANCE-PACK-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-THIN-SHELL-1`、`REQ-DOC-TIER-1` | `acceptance-tree.js`、`acceptable-tree.js` 及引用；硬编码源码仓规则/核心技能清单 | P1、P2、P5、P6 | S2 |
| Story-S4 | 删除评审同步回退双轨，收敛单一宿主委派薄壳 + P7/P3/P4 | `REQ-POLYFILL-CARRIER-1`、`REQ-REVIEW-1`..`REQ-REVIEW-6`、`REQ-PR-TOPIC-1`、`REQ-PR-BODY-1` | `authentic-review.js` 同步模型路径及专属模块、`skills/code-review/scripts/authentic-review.js` 旧路径 | P7、P3、P4 | S3 |
| Story-S5 | 证据/四门禁缓存/Feature 生命周期收口 + P8/P9/P10 + 原生委托与语义拆分 | `REQ-POLYFILL-CARRIER-1`、`REQ-QUALITY-1`..`4`、`REQ-EVIDENCE-1`、`REQ-EVIDENCE-FRESH-1`、`REQ-FEATURE-MULTI-PR-1` | 与原生重叠的自造严格质量判定；缓存绕过 | P8、P9、P10 | S4 |
| Story-S6 | 源码仓工具迁入 pack `tools/`、包面审计、最终棘轮写回与证据汇总 | `REQ-GOVERNANCE-PACK-1`、`REQ-PACKAGING-1`、`REQ-SLIMMING-1`、`REQ-THIN-SHELL-1` | 源码工具与外部仓运行时混放路径；旧发布清单 | 收口全部 P1–P10 的 manifest/退役核验 | S5 |

## Story-S1 — registry 与路径解析统一

- **目标**：消除本地 `<repo>/.loopx/registry.json` 默认回退与多份 LoopX 解析/路径实现，建立单一 Node 解析真相源；保持显式 `LOOPX_REGISTRY` 优先、linked worktree 主 checkout canonical registry 绑定与不可解析 fail-closed。
- **可观测结果**：
  - `runtime.js` 不再默认指向仓内 `.loopx/registry.json`；外部仓未设 `LOOPX_REGISTRY` 时按 LoopX 运行时/全局解析，解析结果由 `loopx --version`/`status` 等只读能力证实；显式值无效立即 fail-closed 并给出修复命令；本地残留 registry 仅诊断提示（不自动创建、不自动删除）。
  - `lib/paths.sh` 收缩为调用 `node` 解析入口的最小薄壳（无独立默认 registry/路径判断分支）；`scripts/preflight-check.sh` 删除自带的 `resolve_loopx_bin`，复用同一 Node 解析器；`scripts/workflow-init.sh` 与 `scripts/git-hooks/pre-commit` 的 source 行为保持。
  - 在本 worktree/外部仓模拟场景中永不创建第二份 `.loopx/registry.json`；linked worktree 通过 `git-common-dir` 绑定主 checkout canonical registry 的行为有测试覆盖。
- **规划写范围（摘要，精确以 `04-contract.md` §6 为准）**：`lib/paths.js`、`lib/paths.sh`、`lib/workflows/runtime.js`、`scripts/workflow-init.sh`、`scripts/git-hooks/pre-commit`、关联既有测试以及新增 `tests/unit/thin-shell/s1/**`。
- **删除优先目标**：`runtime.js` 与 `paths.sh` 的仓内 `.loopx/registry.json` 默认分支；`preflight-check.sh` 的重复 `resolve_loopx_bin`；任何 shell 侧重复版本/兼容判断。
- **Polyfill 映射**：无（永久薄壳基础设施，不引入开关）。
- **对等/验证**：更新并跑通 `registry-default-resolution`、`worktree-registry-isolation`、`gate-child-env`、`diagnostic-multibyte-var`、`issues/issue-11` 与 packaging slice 1 相关测试；新增决策矩阵测试覆盖显式优先、全局/运行时解析、无效值 fail-closed、本地残留诊断、worktree canonical 绑定、不创建本地文件；clean tree 跑 `loopx-flow doctor`（改代码前）与 `npm run verify`；真实 `npm pack` 外部仓旅程不写入 `<repo>/.loopx/registry.json`，且不触碰真实/global registry。
- **Acceptance Criteria**：对应 `04-contract.md` 的 `AC-S1-1`、`AC-S1-2`、`AC-S1-3`。

## Story-S2 — A1 能力协商核心与可观测解析

- **目标**：实现 D1/A1：先读取 LoopX 原生 `capability list/show --format json` 目录（经唯一 `lib/adapters/loopx.js` 并校验 schema），再以现有三层探针确认签名与 payload 契约；按裁决表选择 native/polyfill/blocked/warn，输出机器可读 `resolution` 与缓存指纹；旧版 LoopX（如 2.3.0）自然回退现有探针；不新增版本体系。
- **可观测结果**：
  - 能力解析模块输出能力 ID、目录状态、探针结果、最终 `impl`、`reason`、polyfill 标识与 `retire_when` 求值状态；决策顺序严格按 `04-contract.md` §7 与 D1 裁决表。
  - 原生存在且就绪、探针通过 → 即使 polyfill 开关打开也选 `native`；原生存在但协议/schema/签名不兼容 → `blocked` 且明确禁止 polyfill 接管；原生缺失/协议未声明且 polyfill 已启用且自检通过 → `polyfill` 并附 `resolution: {impl, target_native, retire_when, reason}`；否则必需能力 `blocked`、可选能力 WARN；experimental/默认关闭能力按 `status_floor` 视同不可用，除非显式启用并满足门槛。
  - 目录读取失败/旧版无 `capability` 命令/未知 schema 不误判为“无能力”，自然回退既有三层探针并保持既有 BLOCK/WARN 分级；原生执行失败后绝不自动 fallback 重试 polyfill。
  - `doctor`、`status --next --format json`、`pre-review --json`（消费方接入在 S3 完成前先保持向后兼容字段）输出 `resolution`/能力解析清单与修复指引；缓存键含 LoopX 真实二进制路径/版本、目录摘要、协议 schema 集合与探针版本，任一变化失效；缓存命中不改变裁决。
  - 提供 manifest 校验与 `retire_when` 机器求值基础函数（供 S3–S5 的 P1–P10 使用）：`wf_polyfill_manifest_v0`/`wf_polyfill_retire_when_v0` schema 校验、`must_be_declared` 约束、`all` 条件求值，原生未声明协议时条件必须为 false；不引入除原生 capability/protocol 外的新版本号。
- **规划写范围（摘要，精确以 `04-contract.md` §6 为准）**：`lib/adapters/loopx.js`、`lib/capability-probe.js`、`lib/negotiation/**`（含 manifest/`retire_when` 校验与求值）、`lib/workflows/doctor.js`、`lib/workflows/status-next.js`、`lib/workflows/pipeline.js`、关联既有测试与新增 `tests/unit/thin-shell/s2/**`。
- **删除优先目标**：静态 14 项表作为唯一能力真相源的路径；原生失败后的隐式回退/重试分支；散落的版本硬编码判断。
- **Polyfill 映射**：无具体 polyfill；提供 P1–P10 所需 manifest/`retire_when` 契约与求值器（实现仍归 S3–S5）。
- **对等/验证**：决策矩阵测试覆盖 native/polyfill/blocked/warn/experimental、目录不可用与旧版 2.3.0 回退、原生不兼容阻断、不重试、开关打开仍原生优先、缓存键与失效；更新 `capability-probe`、`capability-gate-dispatch`、`env-governance`、`status-next-archive` 等既有测试；`doctor`/`status --next --format json` 输出契约测试；clean tree `npm run verify`；不写真实/global registry。
- **Acceptance Criteria**：对应 `04-contract.md` 的 `AC-S2-1`、`AC-S2-2`、`AC-S2-3`。

## Story-S3 — 通用治理引擎、仓库 pack、本地治理 polyfill 与空壳删除

- **目标**：实现 C1 与 D2 本地部分：拆分通用治理引擎与仓库 pack，移除通用路径中的源码仓硬编码规则/核心技能清单；外部仓零配置获得有意义的通用离线 L0/L1 且不伪造 PASS；源码 checkout 安装态保留 v1.2.4 D6 完整严格治理；delete-first 删除空 re-export 壳与硬编码；落地 P1/P2/P5/P6；`preflight-check.sh` 核心技能清单 pack 化。
- **可观测结果**：
  - 引擎：`lib/governance/**` 提供树执行、节点/扫描器接口、结果摘要、provenance 与规则加载；pack：`lib/packs/schema.js`（含 fail-closed 校验）、`lib/packs/index.js`（显式/自动默认选择，`isLoopxWorkflowSourceTree` 仅选默认 pack）、`lib/packs/generic/**`、`lib/packs/loopx-workflow/**`（manifest/rules/nodes/checks）；通用引擎不引用 `docs/prd/loopx-workflow.md` 等固定源码仓路径。
  - 外部仓：零配置使用通用 pack 运行通用适用的本地 L0/L1（如语法/卫生、结构化/写范围、通用文档引用等）；不适用节点标注 `not_applicable` 及理由，绝不伪造 PASS；`pre-review --l0-only --json` 区分通用与 pack 专属结果并包含 `resolution`（来自 S2）。
  - 源码仓：`loopx-workflow` 源码 checkout 通过已安装 CLI 仍执行完整严格治理（ADR 索引/引用/状态漂移、治理不变量、VerifyTree 对齐/孤儿、包元数据、用户文档、L0 棘轮、单批准权威与既有安全测试），D6 不倒退；`write-scope-guard.js`、`docs-static-check.js`、`verify-tree.js`、`pre-review-check.js` 中源码仓专属规则迁入 `lib/packs/loopx-workflow`；`docs-static-check.js`/`lint-runner.js` 等自身仍满足既有检查语义。
  - 空壳删除：`lib/domain/acceptance-tree.js`、`lib/domain/acceptable-tree.js` 删除，`lib/infra/acceptance-rules.js` 的回退 require、`lib/domain/verify-tree.js` 节点 `input_refs`/`unit_tests` 与对应测试引用全部清理，无死引用。
  - Polyfill：`lib/polyfills/verify-tree/`（P1：仓库本地三层 VerifyTree 引擎 + 通用 L0/L1 节点，目标原生 capability/protocol 缺失时 `must_be_declared: true`）、`lib/polyfills/write-scope/`（P2：写范围切片子集守卫；保留仓库 pack 规则判定与 fail-closed）、`lib/polyfills/workflow-docs-spec/`（P5：工作流文档规范检查归仓库 pack，仅在原生等价通用文档引用协议声明后才可退役）、`lib/polyfills/repo-guards/`（P6：仓库级架构/棘轮/shortcut/包元数据/单批准守卫；优先委托原生 `anti-entropy` 覆盖的 delete-first/退役校验，原生 experimental/默认关闭或探针未过时走声明式 polyfill 或阻断诊断）；每个具备 manifest、对等 golden fixtures、机器可求值 `retire_when`、开关与可观测 `resolution`。
  - Preflight：`scripts/preflight-check.sh` 从仓库 pack 读取核心技能清单，不再硬编码 7 个技能，不再自带 `resolve_loopx_bin`。
  - Pack 信任边界：加载 fail-closed；仅显式启用且受控声明、解析在仓内的规则/脚本可执行；不静默执行目标仓任意未声明代码；不绕过 Gate/审批/写范围/安全断言。
  - `scripts/arch-guard.js` 更新边界守护（新 pack/polyfill 目录不破坏既有分层；`lib/domain`/`lib/pr` 纯模块约束；workflows 不直接 spawn/exit；唯一批准权威不变）。
- **规划写范围（摘要，精确以 `04-contract.md` §6 为准）**：`lib/governance/**`、`lib/packs/{schema.js,index.js,generic/**,loopx-workflow/{manifest.js,rules.js,nodes.js,checks/**}}`、`lib/polyfills/{verify-tree,write-scope,workflow-docs-spec,repo-guards}/**`、`lib/domain/verify-tree.js`、删除 `lib/domain/acceptance-tree.js` 与 `lib/domain/acceptable-tree.js`、`lib/write-scope-guard.js`、`lib/infra/acceptance-rules.js`、`lib/workflows/pre-review-check.js`、`scripts/{lint-runner.js,arch-guard.js,docs-static-check.js,l0-ratchet.js,package-metadata-guard.js,user-docs-onboarding-guard.js,preflight-check.sh}`、关联既有测试与新增 `tests/unit/thin-shell/s3/**`、`tests/unit/polyfills/{verify-tree,write-scope,workflow-docs-spec,repo-guards}-*.test.js`。
- **删除优先目标**：空 re-export 壳及引用；通用路径硬编码源码仓规则/技能清单；pack 外的临时旁路规则（行内 `// shortcut:` 仅保留真正内部临时分支并按 `REQ-SHORTCUT-1` 管理）。
- **Polyfill 映射**：P1 → `lib/polyfills/verify-tree/`；P2 → `lib/polyfills/write-scope/`；P5 → `lib/polyfills/workflow-docs-spec/`；P6 → `lib/polyfills/repo-guards/`；目标原生 capability/protocol 未声明一律 `must_be_declared: true`，`retire_when` 由 S2 求值器判定且未声明时为 false。
- **对等/验证**：通用引擎/pack 选择/信任边界 fail-closed 测试；外部仓零配置通用 L0/L1 与 `not_applicable` 披露测试；D6 全量回归（治理不变量、ADR 状态漂移、VerifyTree 对齐/孤儿、包元数据、用户文档、L0 棘轮、单批准权威、安全测试）；空壳删除后引用图/测试无死引用；P1/P2/P5/P6 对等 golden 归一化 native/polyfill 零差异（不双写）与 `retire_when` false/true 分支测试；`preflight-check` pack 技能测试；clean tree `npm run verify`。
- **Acceptance Criteria**：对应 `04-contract.md` 的 `AC-S3-1`、`AC-S3-2`、`AC-S3-3`。

## Story-S4 — 评审/PR 双轨 delete-first 与宿主委派薄壳

- **目标**：实现 D2 中评审/PR 部分：delete-first 删除遗留同步评审回退双轨与相关专属模块，保留并强化单一宿主委派主路径；PR 正文生成迁移至既有生成路径；落地 P7/P3/P4 与对等/退役契约；不新增第二评审调度器。
- **可观测结果**：
  - `lib/workflows/authentic-review.js` 的同步模型审查路径及其专属 `lib/review/pipeline-steps.js`、`state-kernel.js`、`model-runner.js`、`bundled-runner.js`、`prompt-builder.js` 等（逐项以引用图复核）在同一 PR 删除；共享支撑（如 `host-delegation.js`、`result-normalizer.js`、`verify-fixes.js`）保留并登记于 P7 `owned_paths`；无死引用、无空壳 shim。
  - PR 正文生成从 `authentic-review` 入口迁至既有 `lib/pr/body-generator.js`/`lib/review/pr-body.js` 路径，保持六问、验证矩阵、切片声明与 LoopX 准入判据输出不回退；`skills/code-review/scripts/authentic-review.js` 删除或改为薄委托，不保留直连同步模型审查。
  - 单一宿主委派路径：`review`/`respond`/`pr` 不再存在“同步回退”分支或隐式重试；宿主无能力时按 S2 协商结果 fail-closed 或显式 WARN（仅可选能力），不静默本地模型替代。
  - P7（`lib/polyfills/host-review/`：薄宿主评审委托包装，覆盖 `--prepare`/`--submit` 委派协议、结果归一化、verify-fixes；目标原生 pr-review/protocols 若未声明 `must_be_declared: true`）、P3（`lib/polyfills/topic-conflict/`：PR 主题冲突/重复主题检测，目标 `loopx_topic_v2` 如原生未声明则 `must_be_declared: true`）、P4（`lib/polyfills/prestart-dedupe/`：启动前语义查重只读建议，非阻断、不写任何状态）；每个具备 manifest/开关/对等 golden/`retire_when`/可观测 `resolution`。
  - 既有评审语义不回退：评审结论归一化、verify-fixes、fast-path 保护、Mode A 正式评审切换、delivery review merge lock、单批准权威、PR 主题冲突/六问正文、PR 升级/多 PR 切片均保持测试通过；`lib/review-governance.js` 视引用图迁移/拆分且不弱化规则。
- **规划写范围（摘要，精确以 `04-contract.md` §6 为准）**：`lib/workflows/{review.js,respond.js,pr.js,authentic-review.js}`、`lib/review/**`（删除同步专属模块后保留宿主委派、归一化、verify-fixes、receipt-store 等共享支撑）、`lib/review-governance.js`、`skills/code-review/scripts/authentic-review.js`、`lib/polyfills/{host-review,topic-conflict,prestart-dedupe}/**`、关联既有测试与新增 `tests/unit/thin-shell/s4/**`、`tests/unit/polyfills/{host-review,topic-conflict,prestart-dedupe}-*.test.js`。
- **删除优先目标**：遗留同步评审回退路径及专属模块/CLI 直连脚本；任何第二评审调度器；PR 正文对 `authentic-review` 的耦合；P4 任何阻断/写状态副作用。
- **Polyfill 映射**：P7 → `lib/polyfills/host-review/`；P3 → `lib/polyfills/topic-conflict/`；P4 → `lib/polyfills/prestart-dedupe/`；原生未声明协议时 `must_be_declared: true` 且 `retire_when` 为 false，不伪造原生协议。
- **对等/验证**：引用图审计与无死引用检查；评审测试全套回归（`authentic-review-*`、`review-*` 除共享治理外、`fastpath-protection`、`mode-a-formal-review-switch`、`delivery-review-merge-lock`、`verify-fixes`、`pipeline-pr`、`issue-pr-body`、`review-governance*`、`pr-body-generator`、`respond-report` 等既有语义）；P7/P3/P4 对等 golden 归一化零差异与不双写；P4 只读且不阻断的专门测试；新决策矩阵测试；clean tree `npm run verify`。
- **Acceptance Criteria**：对应 `04-contract.md` 的 `AC-S4-1`、`AC-S4-2`、`AC-S4-3`。

## Story-S5 — 证据、四门禁缓存、Feature 生命周期与原生委托

- **目标**：落地 P8/P9/P10（四门禁收据桥接与 gate-cache、证据组装、Feature 多 PR 生命周期/归档/closeout），逐项委托原生 change-quality、pr-review、goal-acceptance、goal.lifecycle，并按语义拆分巨型模块；保持离线可用、单一权威与既有语义不回退。
- **可观测结果**：
  - P8 → `lib/polyfills/four-gate-bridge/`：本地四门禁收据桥接与 gate-cache；缓存键包含来自 S2 的能力协商指纹与原生版本/协议版本；原生严格 change-quality 收据唯一权威不被缓存/本地桥接伪造或替代；缓存失效重算；resolution 可观测。
  - P9 → `lib/polyfills/evidence-builder/`：证据组装器覆盖六问、验证矩阵、authority sources、`05-evidence` 结构；引用/彰显原生 quality 结果而非自造；保留 `REQ-EVIDENCE-1`/`REQ-EVIDENCE-FRESH-1` 语义。
  - P10 → `lib/polyfills/feature-lifecycle/`：Feature 多 PR 生命周期/归档/closeout 判定；保留 lifecycle 5-state、终验/归档/closeout 语义与 `REQ-FEATURE-MULTI-PR-1`。
  - 原生委托：change-quality、pr-review、goal-acceptance、goal.lifecycle 仅在原生 capability 满足宣告门槛且探针通过时委托，否则由声明式 polyfill/薄壳承接并在 `resolution` 中披露；不伪造原生结论。
  - 语义拆分：`lib/workflows/check.js`、`gate-cache.js`、`quality-ingest.js`、`evidence-builder.js`、`lib/feature-closeout.js`、`lib/pr-program.js`、`lib/workflows/merge.js` 等按职责拆分/迁移，保持 ADR-0008 边界、单批准权威、arch-guard 与全部既有语义；不以行数裁剪行为；`slimming-baseline.json` 写回由 S6 统一执行，本片不修改冻结文档。
  - 每个 P8/P9/P10 具备 manifest、开关、对等 golden、`retire_when`、可观测 `resolution`；目标原生 capability/protocol 未声明时 `must_be_declared: true` 且 `retire_when` 为 false。
- **规划写范围（摘要，精确以 `04-contract.md` §6 为准）**：`lib/polyfills/{four-gate-bridge,evidence-builder,feature-lifecycle}/**`、`lib/workflows/{check.js,gate-cache.js,quality-ingest.js,evidence-builder.js,merge.js}`、`lib/feature-closeout.js`、`lib/pr-program.js`、关联既有测试与新增 `tests/unit/thin-shell/s5/**`、`tests/unit/polyfills/{four-gate-bridge,evidence-builder,feature-lifecycle}-*.test.js`。
- **删除优先目标**：与原生重叠的自造严格质量判定/重复收据逻辑（改为委托原生或声明式 polyfill）；缓存键不含原生/协商指纹的旧缓存路径；重复的六问/证据拼装分支（并入 P9）；无独立语义的冗余包装。
- **Polyfill 映射**：P8 → `lib/polyfills/four-gate-bridge/`；P9 → `lib/polyfills/evidence-builder/`；P10 → `lib/polyfills/feature-lifecycle/`；目标原生能力已声明且满足门槛时按 `retire_when` 无损退役，未声明时 `must_be_declared: true` 且保持能力开关显式。
- **对等/验证**：P8 缓存键含协商指纹/原生版本/协议版本与失效测试；P9/P10 对等 golden 与既有证据/生命周期测试回归（`gate-cache`、`check-gate-receipt-refresh`、`evidence-16-fields-ingest`、`evidence-attach`、`evidence-canary`、`pr-program`、`pr-six-questions-evidence`、`close-archive-idempotency`、`adr-0030-m4-close-merge-status` 等）；原生委托决策矩阵（原生可用/不兼容/缺失/experimental 门槛）；`arch-guard` 边界与单批准权威；离线场景可用性；clean tree `npm run verify`。
- **Acceptance Criteria**：对应 `04-contract.md` 的 `AC-S5-1`、`AC-S5-2`。

## Story-S6 — 源码仓工具归位、包面审计、最终棘轮与证据汇总

- **目标**：将源码仓专属工具迁入源码仓 pack 的 `tools/`（或等价 pack 入口），保持源码 checkout 安装态 D6 完整治理与外部仓运行时干净；完成真实 `npm pack` 旅程、包面审计、最终 L0 棘轮基线写回与全 Feature `05-evidence.md` 汇总；不自动发布版本。
- **可观测结果**：
  - 源码仓工具（`prove-surface.js`、`blind-review.js`、`lint-runner.js`、`branch-protection.js`、`setup-branch-protection.sh`、`prove-freshness.js`、`l0-ratchet.js`、`docs-static-check.js` 等）迁入 `lib/packs/loopx-workflow/tools/**`（必要时保留薄兼容入口但不得形成第二实现），源码 checkout 通过已安装 CLI 仍能解析并执行完整严格治理（D6）；外部仓零配置默认路径不运行源码仓专属工具，但通用引擎/pack 与 polyfill 全部可用。
  - `package.json` 的 `files`/入口/元数据与实际运行时需要相符：单 npm 包、零运行时依赖、无遥测/网络依赖、无隐藏或泄露文件；`bin/loopx-flow` 兼容入口保持；`slimming-baseline.json` 写回最终 delete-first/语义拆分后的 L0 基线（不弱化既有 slimming/治理/安全守卫）。
  - 真实 `npm pack` 旅程回归：外部仓 init/升级/离线通用 L0/L1/doctor/只读 status 正常且不写本地 registry；源码检查检出安装态完整严格治理全绿；无残留源码仓专属工具出现在外部仓默认执行面。
  - 最终 `05-evidence.md` 汇总 Phase 0 与 S1–S6 验证证据、D6 证明、delete-first 引用图审计、各 polyfill manifest/对等/`retire_when` 求值状态、真实 tarball 旅程结果、未解决项与人工介入项；诚实区分已实测 PASS / 未验证 / 不适用，无伪造收据或版本号。
- **规划写范围（摘要，精确以 `04-contract.md` §6 为准）**：`lib/packs/loopx-workflow/tools/**`、`lib/workflows/prove-surface.js`（迁移/删除旧路径）、`lib/eval/blind-review.js`、`scripts/{setup-branch-protection.sh,branch-protection.js,prove-freshness.js}`（迁移后旧路径清理）、`package.json`、`slimming-baseline.json`、`specs/features/thin-shell-capability-adapter/05-evidence.md`、关联既有测试与新增 `tests/unit/thin-shell/s6/**`；不修改冻结的 `00`–`04`。
- **删除优先目标**：源码仓专属工具在外部仓运行时默认路径的冗余副本；不再需要的旧迁移壳；任何过期的 slimming 基线/发布清单残留。
- **Polyfill 映射**：不新增 polyfill；对 P1–P10 的 manifest/开关/`retire_when` 与 delete-first 状态做最终跨切片核验，凡原生已声明且条件满足者按无损退役协议在所属最终核验中记录或在本 PR 退役（不遗留第二实现）。
- **对等/验证**：真实 `npm pack` + 外部仓离线旅程 + 源码 checkout 安装态 D6 旅程；tarball 清单与边界/隐藏文件/遥测检查；`npm run verify`（含 lint/typecheck/build/unit/E2E）在 clean tree 通过；`docs-static-check`、`pre-review --l0-only --json`、`arch-guard`、packaging-install-e2e、workflow、copy-workflow-runtime、slimming 守卫与新增 `tests/unit/thin-shell/s6/**`；最终棘轮写回后重新跑守卫；绝不触碰真实/global registry 或自动发布/合入。
- **Acceptance Criteria**：对应 `04-contract.md` 的 `AC-S6-1`、`AC-S6-2` 与跨切片 `AC-X-1`。
