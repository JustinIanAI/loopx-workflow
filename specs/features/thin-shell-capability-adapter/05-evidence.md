# thin-shell-capability-adapter — 05-evidence

- **Feature**: `thin-shell-capability-adapter`
- **Phase**: Phase 0 — Contract Capsule（规格/契约/文档 only；零生产代码变更）
- **Status**: PROPOSED（Spec Anchor；实现未开始）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **Proposed ADR**: ADR 0038（带 `ADR-` 前缀 Proposed 文件；登记于 `docs/adr/README.md` Proposed 待决区）
- **证据日期**: 2026-12-21
- **说明**: 本文件记录 Phase 0 的本地验证与边界事实；实现按 `04-contract.md` §5 依赖顺序 `Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6` 推进，验证证据按 `04-contract.md` §4.2/§4.3 由各切片 PR 记录，最终由 `Story-S6` 统一汇总（S6 是唯一额外允许更新本 Phase 0 文件的锚点）。本文不伪造 LoopX change-quality 收据，不宣称未执行的命令已通过。

## 1. LoopX 质量凭据（Change Quality Receipt）

- **状态**: NOT_APPLICABLE / 未生成（Phase 0 为纯 docs/specs Markdown 变更，无生产代码/测试/构建产物；未运行 `loopx-flow check` 生成 change-quality 收据，未写入 LoopX registry/Goal/Todo）。
- **证据性质**: Phase 0 的验证为本地静态文档检查、契约结构校验、仓库 lint 与只读 pre-review L0 检查；不等价于 LoopX 严格 change-quality 收据，亦不替代授权人 Gate1/Gate2 判定。
- **六结果语义说明**: 本阶段命令结果仅按其实际退出码与输出如实标记（0 为命令成功；非 0 为失败/失败阻断/未验证）；不将未运行或环境前置不满足的检查写成 `SUCCESS`。

## 2. 审计、设计证据与实时守卫源码观察

研究输入为只读架构研究报告 `loopx-workflow-thin-shell-architecture-20261220.md`（2026-12-20；不在本仓库内，本文不收录其主机路径）与基线源码只读审计。关键源码证据（`wf:` = 本仓库基线 `2d61757`；`loopx:` = LoopX 控制面对应源码）：

| 领域 | 证据引用 |
|---|---|
| 能力探针静态表与三层探针 | `wf:lib/capability-probe.js:L19-L158` |
| LoopX 原生能力目录/详情 | `loopx:loopx/capabilities/catalog.py:L54-L56,L349-L415` |
| LoopX 扩展 `requires_loopx_api` 评估 | `loopx:loopx/extensions/manifest.py:L706-L741` |
| 本地 registry 默认（Node 与 shell） | `wf:lib/workflows/runtime.js:L86-L98`、`wf:lib/paths.sh:L100-L109` |
| 重复 LoopX 解析 | `wf:lib/paths.js`（约 600 行）、`wf:lib/paths.sh`（约 293 行）、`wf:scripts/preflight-check.sh:L118-L161` |
| 源码仓路径硬编码 | `wf:lib/write-scope-guard.js:L277-L282`、`wf:scripts/docs-static-check.js:L99-L100`、`wf:lib/workflows/pre-review-check.js:L238-L251`、`wf:scripts/preflight-check.sh:L258-L275`、`wf:lib/domain/verify-tree.js:L176-L567` |
| 空 re-export 壳 | `wf:lib/domain/acceptance-tree.js`（31 行）、`wf:lib/domain/acceptable-tree.js`（13 行）、`wf:lib/infra/acceptance-rules.js:27,L407-L408` |
| 评审双轨 | `wf:lib/review/host-delegation.js`（1002 行）、`result-normalizer.js`（587 行）、`verify-fixes.js`（791 行）与 `wf:lib/workflows/authentic-review.js`（559 行）、`lib/review/pipeline-steps.js`（626 行）、`state-kernel.js`（808 行）、`model-runner.js`（280 行）、`bundled-runner.js`（225 行）、`prompt-builder.js`（421 行） |
| 源码仓工具随包发布 | `wf:lib/workflows/prove-surface.js`（1544 行）、`lib/eval/blind-review.js`（175 行）、`scripts/lint-runner.js`（408 行）、`scripts/setup-branch-protection.sh`（302 行）、`scripts/branch-protection.js`（204 行）、`scripts/prove-freshness.js`（386 行）、`scripts/l0-ratchet.js`（238 行）、`scripts/docs-static-check.js`（208 行） |
| 行内 shortcut 现状 | `wf:lib/feature-identity.js:L78`（`target=ADR-0036; remove-by=Wave-4`） |
| 行为契约与机械约束 | `wf:lib/contract-spec.js`、`wf:lib/write-scope-guard.js`、`wf:scripts/docs-static-check.js`、`wf:scripts/arch-guard.js`、`wf:scripts/lint-runner.js`、`wf:lib/workflows/pre-review-check.js` |
| **R4 live scope guard 观察** | `wf:lib/workflows/pr.js`（create/update/ready 与预审固定主 `04-contract.md`）、`wf:lib/workflows/pre-review-check.js`（`runWriteScopeGuard` 固定主契约且本地 CLI 未从分支解析 feature/slice/role）、`wf:lib/workflows/todo.js`（`checkScopeGuard` 固定主契约；`doneScopeGuard` 依赖 LoopX Todo `required_write_scopes`/claim baseline）、`wf:lib/workflows/check.js`（有 slice 范围能力但调用链未传 slice/role）、`wf:lib/workflows/review.js`（仅传 feature） → 仅人工 `check-subset` 不足以使 S1–S6 通过 live 门禁，故新增 §6.4 的 S0 强制前置集成预置 |
| **R4 `write-scope-guard` 匹配观察** | `wf:lib/write-scope-guard.js`：`*` 编译为 `[^/]*`、`**` 编译为 `.*`，无字符类语法；字面路径 token 与受限模式按完整匹配结算，`ADR-003*8` 模式命中实际 `ADR-` 前缀 Proposed ADR 文件、拒绝同后缀编号 0039 负例 |
| **R4 squash 合并观察** | `wf:lib/workflows/merge.js` 调用 `mergePr(pr,{squash:true,deleteBranch:true,matchHeadCommit:head})`；`wf:lib/adapters/gh.js` 执行 `gh pr merge --squash --delete-branch` → squash 后 `origin/main` 不保留 R/D/E 祖先，退役审计改以合入前校验为权威边界 + 持久 refs/回退 tags + `S^{tree} == E^{tree}` 绑定 |

> 上述 `ADR-0036` 为既有已登记 ADR 文件引用（合法）；变更文档不新增对带 `ADR-` 前缀 Proposed 文件的字面编号引用（统一写为 `ADR 0038` 或受限模式 `ADR-003*8` / 负例 `ADR-003*9`），避免 `docs-static-check.js` 按 `NNNN-` 文件名口径误报。

## 3. Phase 0 本地验证（R4 修复提交）

- **验证执行提交**: `f21738a0db5954fce7bfb1f049d5a4aedbaa14c4` — `fix(spec): resolve R4 review findings in Phase 0 contract capsule`（干净工作树）。
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后形成，回填后在最终 HEAD 上复跑关键校验的结果记录于 PR #234 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `f21738a`）**:
  - `04-contract.md`: `6e323ac9eb012347450198d308bb6ed821b7a65bfa6cc5ec35278a7cfda72b13`
  - `slices/S0-contract.md`: `3e80b7caac7e53c49d74fd2694718c6b2cb4b838148326c5760b0b4826560568`
  - `slices/S1-contract.md`: `6c162b0eda360c8c76fb9c6ac8653cc6b80dbd6093bea453f012572d36819b6a`
  - `slices/S2-contract.md`: `c69eae44e9dc7e96e60e3ae6a67b38132f183c914e194cf0bdeee7b62c04a1b9`
  - `slices/S3-contract.md`: `f5bcdfa8c048027e3c105415489522a5fd9abc56ef81c83cd5d04c291df8ec3a`
  - `slices/S4-contract.md`: `0bd8a5e088a2aaf93eb8bbf98477b70a33eb6c4641ea5aba8ff62feb23e72735`
  - `slices/S5-contract.md`: `84318f12cf80dd03e087231f9cee270aaeb97652ca156f7692c1d7a3ba92946e`
  - `slices/S6-contract.md`: `600d1222c07e28145e8d97a69a95f30c437874e7a63dd3e5cf4edd9faea0eb5d`
- **工作树状态（验证时及回填前）**: `git status --porcelain` 无输出（clean）。

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；`scope` 为 17 个 docs/specs Markdown 文件（Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点）；checks：`adr_metadata` pass（detail `2 个 ADR`，口径为变更路径中 `docs/adr/` 下 2 个文件：新增 Proposed ADR 文件与 `docs/adr/README.md`；既有未变更 ADR 不计入）、`cross_refs` pass（所有相对链接与编号引用可解析）、`markdown` pass（围栏/注释/表格合规）；`errors:[]` |
| 2 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`goal_id:""`、`story_ids` 识别 `Story-S1`..`Story-S6`、`zero_story:false`、`allowed_write_scopes_declared:true`、`allowed_write_scopes` 恰为 17 个 Phase 0 文档范围 token（16 个精确文档路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；无目录级/`**` 宽通配、非 S1–S6 并集）、`errors:[]` |
| 3 | `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/04-contract.md` | 0 | 输出 17 行/项，与顶部 `Allowed Write Scope` 的 17 个 token 逐项一致（6 胶囊文件 + 7 切片锚点 `S0`–`S6` + 受限 ADR 模式 token + `docs/adr/README.md` + `docs/prd/loopx-workflow.md` + `docs/design/loopx-workflow-design.md`） |
| 4 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=0..6） | 0 | 七个锚点全部 `ok:true`、`errors:[]`，`allowed_write_scopes` 数量分别为 S0=7、S1=12、S2=11、S3=51、S4=32、S5=30、S6=27 |
| 5 | `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md`（n=0..6） | 0 | 输出行数分别 7、12、11、51、32、30、27，逐 token 与 §6.1 对应行和锚点文件一致 |
| 6 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <实际 diff 17 路径>` 及 `<主契约 17 token>` | 0 | 正例 exit 0、`ok:true`、`violations:[]`（受限 ADR 模式精确覆盖实际 Proposed ADR 文件） |
| 7 | `node lib/write-scope-guard.js check-subset --contract .../slices/Sn-contract.md --slice-scopes <锚点自身 token>`（n=0..6） | 0 | S0=7、S1=12、S2=11、S3=51、S4=32、S5=30、S6=27 全部正例 exit 0、`ok:true` |
| 8 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约负例>` | 1 | 全部按预期 exit 1、`ok:false`：`lib/paths.js`（1 violation）、`lib/adapters/loopx.js`（1）、`specs/features/thin-shell-capability-adapter/**`（1）、`docs/adr/**`（1）、`docs/adr/ADR-003*9-thin-shell-capability-adapter.md` 错误同后缀 ADR（1，封堵 R4-P2-01 宽松模式）、实际 diff 17 路径 + `lib/paths.js`（1）、全部七锚点 token 并集（169） |
| 9 | `node lib/write-scope-guard.js check-subset --contract .../slices/Si-contract.md --slice-scopes <Si 锚点 token ∪ Sj 锚点 token>`（全部有序 `i ≠ j`） | 1 | 七锚点跨片全部 42/42 组（含 S1–S6 30/30 组）exit 1、`ok:false`（机器拒绝任意跨片混合/并集替代）；S0 锚点另测 S1 路径 `lib/paths.js`、Phase 0 文档路径、`S0 ∪ S1` 混合负例均 exit 1 |
| 10 | `rtk bypass npm run lint` | 0 | 12/12 检查 PASS（Shell/JS AST/可执行入口/工件卫生/跟踪面凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard` 与 `L0-ratchet` PASS；`[✓] Lint verification passed (1753 ms)`；输出含共享工作区既有本地分支清理 WARN（非本 PR 阻断） |
| 11 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 12 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 13 | `npm run build` | 0 | `gate-build.sh`：`Build verification passed.`（产物权限与 CLI 入口健康度 100% 确认） |
| 14 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js` | 0 | TAP：tests 95、suites 21、pass 95、fail 0、cancelled 0、skipped 0、todo 0；duration_ms 21810.891 |
| 15 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`；L0 9 个检查项全部 `ok:true` 且 `violations:[]`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard）；`affected:[]`、`skipped_l0:[]` |
| 16 | `git diff --name-only origin/main...HEAD` | 0 | 恰 17 个 docs/specs Markdown：Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点 |
| 17 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 18 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 与 `shasum -a 256 specs/features/thin-shell-capability-adapter/slices/S*-contract.md` | 0 | 主契约与七锚点 SHA256 见本节上方列表 |
| 19 | `git diff --check` / `git diff --check origin/main...HEAD` | 0 | 无尾随空白/EOF 额外空行告警 |

### 3.1 说明与解释

- **受限 ADR 文件名模式 token（R4-P2-01）**: 变更 token 为 `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，`*` 位于 `003` 与尾位 `8` 之间。在仓库规范 `ADR-NNNN` 命名与同后缀范围内它只匹配本 Proposed ADR 文件，负例 `docs/adr/ADR-003*9-thin-shell-capability-adapter.md` 与 0030–0037 同前缀负例在 `check-subset` 期望 exit 1（已实测 0039 负例 exit 1）。它**不是**任意全路径单文件排他保证：不承诺对非规范文件名（多余字符/数字等）的独占，也不改变 `docs-static-check.js` 仅识别 `NNNN-` 文件名的现状；未来迁移为 `NNNN-` 文件名时须随 Spec 修订与检查器对 `ADR-` 前缀精确引用支持一并调整。
- **实时 scope guard 选择与 S0 强制前置（R4-P1-01）**: 实时 `pr.js`/`pre-review-check.js`/`todo.js`/`check.js`/`review.js` 原固定读主 `04-contract.md`，人工 `check-subset` 不能替代最终门禁。契约新增 `slices/S0-contract.md`（7 个精确 token：`lib/contract-binding.js`、`lib/workflows/{pr,pre-review-check,todo,check,review}.js`、`tests/unit/thin-shell/s0/**`）与 §6.4：由 Gate1 指定的 Pre-S1 Integration Owner / `workflow-platform` 维护者在 `feature/thin-shell-capability-adapter/S0` 独立 PR/Gate2/`loopx-flow merge` 落地单一选择器，依分支/PR/CLI 身份选择 `slices/<Sn>-contract.md` 或主 `04-contract.md`；不 union、不回退、主契约保持 Phase 0 身份并拒绝全部实现路径、跨片仍拒绝；S0 未合并不得开始 S1。S0 回归须在临时 Git 仓库以真实 `pr create --write-scope`、`pre-review --l0-only`、`todo claim/done`、`check` 命令证明，不依赖人工 `check-subset`。
- **未确认目标 A1 第 14 行（R4-P1-02）**: 权威 A1 表在 `04-contract.md` §7.0、ADR D1、Design §14.2、`01-decisions.md` D1 均为 14 行，新增“目标能力未确认”行：manifest 唯一形态 `target_native.capability_id: null` + `protocols: []` + `must_be_declared: true`（非目录明确缺失/未声明，也不是已声明原生能力或探针事实）；仅当 polyfill `switch` 生效开启（`enabled_by_default: true` 且未被显式禁用，或 manifest 开关 `default: enabled`）且本地自检通过 → `polyfill`，并强制披露 `resolution.target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、自检失败/未知）必需能力 `blocked`、可选 `WARN`；永不判 `native`。P1–P10 全部统一映射该行；S2 验证矩阵覆盖开启/关闭/显式禁用 × 自检 pass/fail/未知四分支。
- **D 提交删除/伴随修改白名单（R4-P1-03）**: 退役链 D 提交 `git diff R..D --name-status` 仅允许 `D`/`M`。期望删除集合（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js`）必须全部消失并以 `D` 出现，不得有 `A`/`C`/`R`/`T` 或范围外 `D`；`M` 仅允许 R 树已存在白名单伴随清理：`slimming-baseline.json`（仅移除/更新不再弱化的过期条目，R 基线引用被删路径时必需）、`specs/features/thin-shell-capability-adapter/05-evidence.md`、`docs/adr/*.md` 与设计文档，以及 R blob 字面引用该项 polyfill 目录/manifest/`LOOPX_DISABLE_POLYFILL_<ID>` 的既有共享 dispatcher/调用方/import-export/测试文件（仅移除或重定向开关分支、导入导出、注册或测试引用，可重定向到既有原生/共享模块；不得新增实现、新文件、兼容 shim、第二实现或新 polyfill 引用，未知 `M` 拒绝）。S3 退役演练与测试描述同步覆盖白名单正例与未知 `M`/`A` 负例。
- **squash 合入安全的退役审计（R4-P2-02）**: 以合入前 PR 分支对象校验为权威边界，验证 B→R→D→E 严格祖先链、回执字节/摘要、B 重算指纹、`R..D` 白名单与 D 零引用；合入前推送持久不可变 `refs/loopx/retirements/<polyfill-id>/{B,R,D,E}`（命名空间不允许时回退等价附注 tags `refs/tags/loopx-retirements/<polyfill-id>/{B,R,D,E}` 并在 PR 记录实际 ref 名，只增不移动不删除）。因 `loopx-flow merge` 使用 `gh pr merge --squash --delete-branch`，合入后**不得**在 squash 后的 `origin/main` 上用 `git log`/`merge-base` 重放 R/D/E 祖先或查找原始 R/D 提交；改为校验可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内 R 回执/verification 字节摘要同 E 且 S 唯一引入 verification 路径，产出 `wf_polyfill_post_merge_audit_v0`。新 clone 用 `git fetch origin 'refs/loopx/retirements/<id>/*:refs/loopx/retirements/<id>/*'`（或回退 `git fetch --tags origin`）恢复后重跑树/字节绑定校验；refs 不可恢复/不可重算时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露，不得声称合入后可复现。
- **S6 唯一 Phase 0 文档例外（R4-P2-03）**: S6 锚点 Scope 与 `04-contract.md` §6.2/§5/§10、`03-stories.md` S6、ADR D5.2、Design §14.7 统一：`Story-S6` 仅额外允许最终证据汇总更新 `specs/features/thin-shell-capability-adapter/05-evidence.md`，其它 Phase 0 文档（`00`–`04`、`slices/S*-contract.md`）仍不授权；S1–S5 不授权任何 Phase 0 文档。
- **Lint 输出记录器说明**: 直接运行 `npm run lint` 在部分环境会被本地命令输出记录器二次处理导致 ESLint JSON 解析异常；本轮以 `rtk bypass npm run lint` 保留完整输出并退出码 0，12/12 检查 + L0 guards + ratchet 全 PASS。该现象属命令输出记录工具，不属于仓库 lint 规则失败。
- **docs-static-check 口径**: 对纯文档 diff 才返回 0/1；本 Phase 0 实际 diff 全为 17 个 docs/specs Markdown，故正常进入三项核验并全部通过。`docs-static-check.js` 读取 `git show HEAD:<file>`，因此验证在提交后的 HEAD 上执行；`adr_metadata` 的 `2 个 ADR` 口径是变更路径中 `docs/adr/` 下恰好 2 个文件（新增 Proposed ADR 文件与 `docs/adr/README.md`），非把未变更既有 ADR 计入新增 ADR。
- **未运行项**: 未运行完整全量 `npm run test:unit`（全仓单测）与真实外部仓 tarball 旅程：遵守“不触碰真实/global registry 与 live `.runtime/`”边界，仅运行 7 个相关单测文件（95 tests 全通过）及 `typecheck`/`lint`/`build`；全量套件与真实 tarball 外部仓旅程按契约留给 S0–S6 在隔离环境验证并如实记录。

## 4. Phase 0 边界与零污染证据

- **改动文件清单（验证提交，17 个纯 docs/specs Markdown）**:
  1. `docs/adr/` 下新增的带 `ADR-` 前缀 Proposed ADR 文件（Thin Shell Capability Adapter，ADR 0038；主契约以受限模式 token 覆盖，兼容现行 Active 索引 12/12 配额与 `docs-static-check.js` 校验口径）
  2. `docs/adr/README.md`（Proposed 待决区新增 0038 行，编码 `%2D` 链接，并更新说明段落）
  3. `docs/design/loopx-workflow-design.md`（追加第 14 节 Proposed 架构契约及 §14.2/§14.3/§14.4/§14.6/§14.7 同步；另保留基线已有 `todo project` 表格行纯文档语法修复）
  4. `docs/prd/loopx-workflow.md`（新增 4 条 Proposed 产品要求并同步 `REQ-THIN-SHELL-1`/`REQ-CAPABILITY-NEGOTIATION-1`/`REQ-POLYFILL-CARRIER-1` 的 R4 语义）
  5. `specs/features/thin-shell-capability-adapter/00-INDEX.md`
  6. `specs/features/thin-shell-capability-adapter/01-decisions.md`
  7. `specs/features/thin-shell-capability-adapter/02-prd.md`
  8. `specs/features/thin-shell-capability-adapter/03-stories.md`
  9. `specs/features/thin-shell-capability-adapter/04-contract.md`
  10. `specs/features/thin-shell-capability-adapter/05-evidence.md`
  11. `specs/features/thin-shell-capability-adapter/slices/S0-contract.md`（新增 Pre-S1 契约绑定集成预置锚点：7 token）
  12. `specs/features/thin-shell-capability-adapter/slices/S1-contract.md`（12 token）
  13. `specs/features/thin-shell-capability-adapter/slices/S2-contract.md`（11 token）
  14. `specs/features/thin-shell-capability-adapter/slices/S3-contract.md`（51 token，含 `tests/unit/baseline-hygiene-guards.test.js` 与 P1/P2/P5/P6 回执路径）
  15. `specs/features/thin-shell-capability-adapter/slices/S4-contract.md`（32 token，含 P7/P3/P4 回执路径）
  16. `specs/features/thin-shell-capability-adapter/slices/S5-contract.md`（30 token，含 P8/P9/P10 回执路径）
  17. `specs/features/thin-shell-capability-adapter/slices/S6-contract.md`（27 token）
- **零生产面变更**: 未修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/`；无测试文件变更；无新依赖；未修改 `docs-static-check.js`/`contract-spec.js`/`write-scope-guard.js`/`pr.js`/`pre-review-check.js`/`todo.js` 等任何生产代码或检查器。
- **零主机路径**: 改动文件无用户主目录绝对路径前缀（静态扫描与 docs-static/markdown 检查通过）。
- **零 registry/运行态污染**: 未写入/未变更 `~/.loopx/registry.global.json`，未触碰 live `.runtime/`，未在 linked worktree 创建第二份 `.loopx/registry.json`；R4 未运行任何写 registry 命令或写入型 LoopX 命令。
- **零越权授权/合并**: 未运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或 `loopx-flow merge`；未向 `main` 直接推送；未自我审查、未自批授权码、未合并 PR；仅提交分支、推送分支并维护 Ready 非 Draft PR 供授权人评审。
- **零版本号/日期编造**: 未声称未来版本号、发布日期或排期；ADR 日期为实际记录日期 2026-12-21；未来实现仅用 `S0` 预置与 `S1`–`S6` 切片标识；未伪造 LoopX Goal/Todo ID 或 change-quality 收据。
- **既有文档表格语法修复说明**: `docs/design/loopx-workflow-design.md` 的 `todo project` 表格行在基线即存在 6 个数据单元格而表头仅 4 列；因 `docs-static-check.js` 检查变更文件的全部表格，该行多余单元格分隔符以 `<br>` 归并到第 4 列（仅保留一个 4 数据列单元格），文字内容与先后顺序不变、无行为或语义变更；属允许写范围内的最小文档语法修复。

## 5. Gate 1 只读 `--prepare` 与契约 SHA

- **实际 `approve contract`**: 未执行（禁止自授权；Gate1 仅授权人可触发）。
- **只读 `--prepare`**: 未执行。原因：Phase 0 不创建/绑定 LoopX Goal 或 Feature 状态，且本任务严格禁止触碰真实/global registry 与 live `.runtime/`；`approve contract --prepare` 涉及读取/关联运行态 registry 上下文，为避免任何潜在状态读取/写入风险，由授权人在正式 Gate1 时（必要时在隔离 `LOOPX_TMP_DIR` 下）执行。本文件不伪造其输出。
- **契约 SHA256（验证提交 `f21738a`）**: `6e323ac9eb012347450198d308bb6ed821b7a65bfa6cc5ec35278a7cfda72b13`（`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md`）。
- **锚点 SHA256（验证提交 `f21738a`）**: 见 §3 上方列表（S0–S6）。
- **内容冻结提示**: 本证据回填仅修改 `05-evidence.md`，不改 `04-contract.md` 或七个切片锚点内容；`04-contract.md` 与各锚点 SHA256 在回填提交后复算保持一致（Gate1 记录以冻结时重算为准，遵循 `REQ-CONTRACT-LOCK-1`）。
- **Gate2 / 合并**: 未运行 `release-approve`；未运行 `loopx-flow merge`；未创建或合并 PR 之外的任何状态写入；PR #234 以 Ready（非 Draft）形式交由授权人评审与 Gate1 决策。

## 6. 切片级验证计划指针

- 实现按主契约 §5 顺序 `Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6` 推进；S0 是强制前置、非 Story 的 Pre-S1 Contract-Binding Integration 预置（7 个精确 token、独立分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`、未合并不得开始 S1）。通用验证、专项矩阵与互斥写范围见 `04-contract.md` §4.2、§4.3、§6、§6.3、§6.4（源码工具迁移调用方/CI/测试/旧路径 owner 矩阵与实时 scope 选择）；AC 见 §2（`AC-P0-*`、`AC-S0-ANCHOR`、`AC-S1-*`..`AC-S6-*`、`AC-X-*`）；切片故事愿景见 `03-stories.md`；每片机器范围以各自 `slices/Sn-contract.md` 独立锚点为准（单契约文件绑定，拒绝跨片并集/混合）。
- 每片证据须在实际实现 PR 中按真实命令输出记录；S0 客户回归须以临时 Git 仓库真实 `pr create --write-scope`、`pre-review --l0-only`、`todo claim/done`、`check` 命令覆盖自身锚点、主契约拒绝实现路径、跨片拒绝与冲突 fail-closed，不得以人工 `check-subset` 替代。最终由 `Story-S6` 汇总入本文件，并验证 D6 源码 checkout 完整治理、真实 `npm pack` 外部仓离线旅程、delete-first 引用图审计、P1–P10 `retire_when` 求值状态、未确认目标 `capability_id: null` 四分支、B→R→D→E 回执链（含 D 白名单删除 diff、未知 `M`/`A` 负例与 P1/P2 的 D 上无 LoopX 安装态旅程验证回执）以及持久 refs/回退 tags + squash 树等价审计与新 clone 复跑（不可恢复时披露 `post_merge_reproducible: false`/`pre_merge_only`）。
- 各切片（含 S0）不得修改冻结的 `00`–`04`；S1–S5 不授权任何 Phase 0 文档；S6 仅额外允许最终证据汇总更新 `05-evidence.md`，并拥有 `slimming-baseline.json` 的最终更新。

## 7. 环境事实与限制

- R1 只读 `./bin/loopx-flow doctor` 曾记录环境 LoopX 版本 2.4.4 与 `todo.user_gate` BLOCK 等本机环境差异；R4 未重跑 doctor、未修改环境、未运行写入型 `loopx-flow check`/change-quality 收据。这些属于运行环境差异与既有基线告警，不影响 Phase 0 纯文档规格交付，不构成 Phase 0 阻断；实现切片须以能力协商/fail-closed 实际结果为准并如实披露。
- 本 worktree 为 linked worktree；无第二份 `.loopx/registry.json`；R4 未运行任何写 registry 的命令。后续切片 registry 相关测试须在临时目录/隔离 `LOOPX_TMP_DIR` 执行，绝不写真实/global registry。
- 本阶段未运行全量单测/真实 tarball E2E/实现切片专项套件（尚未存在，S0 回归测试 `tests/unit/thin-shell/s0/**` 等由实现 PR 创建）；已在 §3 如实列出实际执行的子集与结果，不将未运行项写为 PASS。
- 本阶段仅做文档与契约冻结前置工作；实现从 `S0` Pre-S1 集成预置开始需等待 Gate1 授权冻结与 ADR 0038 的接受/命名裁决。

## 8. 最终回填记录

- **初始内容提交**: `a35e32caeb1ad89f871535ec5150cd10d3bb6543` — `docs(spec): thin-shell-capability-adapter Phase 0 spec anchor and proposed ADR 0038`。
- **R1 评审缺陷修复提交**: `2dfce3c6ecf46a899926fe3048f9734e15630c01` — `fix(spec): resolve R1 review defects in Phase 0 contract capsule`。
- **R2 评审缺陷修复提交**: `0fa8b170e35a4bd9ead483f8468addedf8d0de04` — `fix(spec): resolve R2 review P1 findings in Phase 0 contract capsule`（B→R→D→E 可构造回执链、主契约+六锚点单文件绑定、13 行 A1 对齐、`baseline-hygiene-guards` 写范围与 `capability_id` 语义统一）。
- **R3 评审 P2 修复提交**: `d13a4f3de26c6eb13be774349e5c3950d807e53f` — `fix(spec): resolve R3 anchor AC and scope wording`（六个锚点 AC 引用与 Scope 自排斥文案修正；全仓无重复 S 前缀 AC 残留）。
- **R4 评审缺陷修复提交（本轮验证对象）**: `f21738a0db5954fce7bfb1f049d5a4aedbaa14c4` — `fix(spec): resolve R4 review findings in Phase 0 contract capsule`；逐项闭环：
  - **R4-P1-01（live guard 固定主契约与切片范围矛盾）**: 新增独立非 Story 强制前置锚点 `slices/S0-contract.md` 与 `04-contract.md` §5/§6.1/§6.2/§6.4 的 Pre-S1 Contract-Binding Integration 预置：Gate1 指定 Pre-S1 Integration Owner / `workflow-platform` 维护者，独立分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`，S0 未合并不得开始 S1。新增 `lib/contract-binding.js` 单一选择器 `resolveScopeContract({repoRoot, feature, branch, cliSlice, cliRole, prMeta})` 只选 scope contract（精确 `S0`–`S6`，分支 `feature/<feature>[/S0..S6]`，信号冲突 `SLICE_IDENTITY_CONFLICT`，显式 slice 缺失 `SLICE_CONTRACT_UNRESOLVED`，锚点缺失/非法 `SLICE_CONTRACT_MISSING`/`SLICE_CONTRACT_INVALID`，永不回退），并把 `pr.js`（create/update/ready + `--write-scope`）、`pre-review-check.js`（`runPreReviewCheck`/`runL0Checks`/`runWriteScopeGuard` + 本地 `pre-review --l0-only` 从当前分支解析 feature/slice/role）、`review.js`、`todo.js`（`checkScopeGuard`；`todo claim/done` 仍以 LoopX Todo `required_write_scopes`/claim baseline 为权威、`doneScopeGuard` 不读 `04-contract.md`）与 `check.js` 接到同一选择器；主契约保持 Phase 0 身份与 17 文档 token 并拒绝实现路径，不 union、跨片拒绝，`contract_sha` 仍取主契约。冻结真实命令回归矩阵（`tests/unit/thin-shell/s0/**`，临时 Git 仓库）：S1 分支 `pr create --write-scope lib/paths.js` 接受、`pre-review --l0-only --json` 通过、`todo claim/done` 与 `check` 选中 S1 锚点，S4/S5 各自选自身锚点；主契约/`spec_anchor`/`full` 拒绝实现路径，S1 跨片拒绝，缺失/非法锚点/角色切片 feature 冲突/未知角色 fail-closed，无人工 `check-subset` 替代。同步更新 `00`、`01` D0/D1/D5、`02` 目标/FR-7/成功度量/风险/追溯、`03` S0 与 S1 依赖、`04` 多处、`05`、ADR D5、Design §14.7 及 S0–S6 锚点依赖/边界文案。
  - **R4-P1-02（未确认目标 A1 裁决缺失）**: 在 `04-contract.md` §7.0、ADR D1、Design §14.2、`01-decisions.md` D1 的权威 A1 表添加独立第 14 行“目标能力未确认”：manifest 使用 `target_native.capability_id: null` + `protocols: []` + `must_be_declared: true`（非目录明确缺失/未声明，也不是已声明原生能力或探针事实）；若 polyfill `switch` 生效开启（`enabled_by_default: true` 且未被显式禁用，或 manifest 开关 `default: enabled`）且本地自检通过 → `polyfill` 并强制披露 `resolution.target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、自检失败或未知）必需能力 `blocked`、可选 `WARN`；永不判 `native`，不得复用目录明确缺失/未声明行或猜测/查询目录。同步 ADR D2、Design §14.3/§14.4/§14.6、PRD `REQ-CAPABILITY-NEGOTIATION-1`/`REQ-POLYFILL-CARRIER-1`、`00`、`01` D1/D2、`02` FR-1/FR-2/成功度量、`03` S2/S3/S5、`04` §7.1/§7.2/§7.4/§9/§10、S2 验证矩阵（含开启/关闭/显式禁用 × 自检 pass/fail/未知四分支）与 P1–P10 映射。
  - **R4-P1-03（D 删除提交规则自相矛盾）**: 在 ADR D2、Design §14.3、PRD `REQ-POLYFILL-CARRIER-1`、`00`、`01` D2、`02` FR-2、`03` S3/S6、`04` §7.5/§8.2/§9/§10 与 S3/S6 锚点统一：`git diff R..D --name-status` 仅允许 `D`/`M`；`D` 精确覆盖期望删除集合（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js`）；`M` 仅允许 R 树既有白名单伴随清理（`slimming-baseline.json` 仅去过期条目且 R 基线引用被删路径时必需、`05-evidence.md`、`docs/adr/*.md` 与设计文档、以及 R blob 字面引用 polyfill 目录/manifest/`LOOPX_DISABLE_POLYFILL_<ID>` 的既有共享 dispatcher/调用方/import-export/测试文件仅移除或重定向到既有原生/共享模块）；禁止 `A`/`C`/`R`/`T`、范围外 `D`、未知 `M`、新文件/新实现/兼容 shim/第二实现/新 polyfill 引用；保留 R 回执字节不改，新增 `deletion_diff_digest` 摘要绑定，S3 演练 fixture/回归测试描述同步。
  - **R4-P2-01（ADR 范围 token 过宽）**: 将 `docs/adr/ADR-003*` 型 token 替换为 `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`（`*` 位于 `003` 与尾位 `8` 之间）。在全仓规范 `ADR-NNNN` 命名与同后缀内仅匹配 Proposed ADR 0038 文件；实测主契约对 `docs/adr/ADR-003*9-thin-shell-capability-adapter.md` 负例 exit 1（`docs/adr/**` 宽通配同样 exit 1），并通过 `docs-static-check`（避免字面 `ADR-` 前缀编号误报）；在主契约/ADR/Design/PRD/00/01/02/03/锚点中如实说明其为受限文件名模式，非任意全路径单文件排他，未来 `NNNN-` 迁移须配合 Spec 修订与检查器精确引用支持。
  - **R4-P2-02（squash 合入后退役审计不可重放）**: 确认 `loopx-flow merge` 采用 `gh pr merge --squash --delete-branch`；在 ADR D2、Design §14.3/§14.4/§14.7、PRD `REQ-POLYFILL-CARRIER-1`、`00`、`01` D2/D5、`02` FR-2/FR-7/度量/风险、`03` S3/S6、`04` §7.5/§8.2/§9/§10、S3/S6 锚点与切片文档统一：合入前以 PR 分支对象校验 B→R→D→E 严格祖先链等为权威边界；合入前推送持久不可变 `refs/loopx/retirements/<polyfill-id>/{B,R,D,E}`（命名空间不允许时回退附注 tags `refs/tags/loopx-retirements/<polyfill-id>/{B,R,D,E}` 并在 PR 记录实际 ref 名，只增不移动不删除）。合入后禁止在 squash 后的 `origin/main` 上要求或使用 `git log`/`merge-base` 重放 R/D/E 祖先或查找原始 R/D 提交；改为校验可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内 R 回执/verification 字节摘要同 E 且 S 唯一引入 verification 路径，产出 `wf_polyfill_post_merge_audit_v0`（含 `squash_commit`、`pr_head_commit`=E、`original_refs`、`squash_tree_digest`、`receipt_digest`、`deletion_tree_digest`、`deletion_diff_digest`、`post_merge_reproducible`、`audit_scope`、`command`、`exit_code`）。新 clone 以 `git fetch origin 'refs/loopx/retirements/<id>/*:refs/loopx/retirements/<id>/*'`（或回退 `git fetch --tags origin`）恢复 B/R/D/E 后按树/字节绑定重跑校验；refs 不可恢复/不可重算时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露，不得声称合入后可复现。S3 与 S6 增加 fresh-clone/squash 回归测试描述。
  - **R4-P2-03（S6 锚点 Scope 文案与自身 token 矛盾）**: 统一 S6 锚点 Scope、`04-contract.md` §5/§6.2/§10、`03-stories.md` S6、ADR D5、Design §14.7：`Story-S6` 仅额外允许最终证据汇总更新 `specs/features/thin-shell-capability-adapter/05-evidence.md`（该文件也在 S6 `Allowed Write Scope` 与主契约 Phase 0 token 内），其它 Phase 0 文档（`00`–`04`、`slices/S*-contract.md`）仍不授权；S0–S5 不修改 Phase 0 文档；S6 不授权其它切片或 S0 预置范围。S1–S5 锚点 Scope 同步不含任何 Phase 0 文档并补充 S0 已先行合并、不得回退 §6.4 选择规则。
- **R4 验证复跑结果（提交 `f21738a` 干净树）**: `git diff --check` 0；`docs-static-check` 0（17 files、三项 pass）；`contract-spec verify` 主契约 + S0–S6 七锚点全部 `ok:true`（token 17/7/12/11/51/32/30/27）；`write-scopes` 一致；`write-scope-guard check-subset` 主契约/七锚点正例 exit 0，主契约负例含 `ADR-003*9` 错误 ADR/宽通配/实现路径/跨片并集全部 exit 1，七锚点有序跨片 42/42（S1–S6 30/30）exit 1；`npm run lint` 0（12/12 PASS，1753 ms）；`pre-review --l0-only --json` 0（9 项 L0 全 pass）；`arch-guard` 0；`typecheck` 0；`build` 0；7 个相关单测文件 95/95 pass（21 suites，21810.891 ms）。详见 §3。
- **证据回填提交**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随验证提交 `f21738a0db5954fce7bfb1f049d5a4aedbaa14c4` 之后形成最终 HEAD。回填后在最终 HEAD 上复跑 `docs-static-check --base origin/main --head HEAD --json`、`contract-spec verify`（主契约 + 七锚点）、`write-scope-guard check-subset`（正例/负例）、`./bin/loopx-flow pre-review --l0-only --json`、`git diff --check` 与 `shasum -a 256`（确认 `04-contract.md` 与七锚点 SHA 未变），实际结果记录于 PR #234 正文与协调报告；因回填不修改 `04-contract.md`、七锚点与其他契约内容，`AC-P0-2`/`AC-P0-3` 语义结论保持一致。
- **PR 信息**: 分支 `feature/thin-shell-capability-adapter/phase0-contract-capsule` 推送后维护 Ready（非 Draft）PR #234（https://github.com/JustinIanAI/loopx-workflow/pull/234）针对 `main`；最终 40 位 HEAD_OID 与状态摘要记录于交付报告与 PR 正文。
- **未解决/人工介入项**: 需授权人评审 ADR 0038 并决定接受/命名迁移（如迁移 Active 命名需同步调整配额与引用）与 Gate1 授权；实现（`S0` 预置与 `S1`–`S6`）尚未开始（符合 Phase 0 预期）；本机环境 `todo.user_gate` BLOCK 与 LoopX 版本差异属环境事项，由后续环境维护处理。
