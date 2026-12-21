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
- **证据性质**: Phase 0 的验证为本地静态文档检查、契约结构校验、写范围集合/子集核验、仓库 lint 与只读 pre-review L0 检查；不等价于 LoopX 严格 change-quality 收据，亦不替代授权人 Gate1/Gate2 判定。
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
| **R5 隐式 allowlist 源码观察** | `wf:lib/write-scope-guard.js:L261-L283`：`buildCheckVerdict` 无条件 `allowSet.add('specs/features/<feature>/**')`、`allowSet.add('specs/archive/**/proofs/**')`，按契约文本 `ADR-NNNN` token 追加命中的 ADR 文件，并在 changedPaths 含 `04-contract.md` 时追加 PRD/Design；因此 §6.4 要求 S0 增加严格模式参数/入口并禁用全部隐式放行 |
| **R5 基线棘轮源码观察** | `wf:scripts/l0-ratchet.js:L186-L211`：新增生产模块未登记基线会报 `新增生产模块未登记基线`，且 `shouldUpdate = opts.update && !violations.length && !skipped` 使 `--update` 在存在该违规时不自动登记；`wf:scripts/lint-runner.js:L326-L331` 在 lint 中运行 `runRatchet`；因此 S0–S5 必须拥有 `slimming-baseline.json` 有限写权并手工登记自身新模块，S6 最终审计/校正写回 |
| **R4 `write-scope-guard` 匹配观察** | `wf:lib/write-scope-guard.js`：`*` 编译为 `[^/]*`、`**` 编译为 `.*`，无字符类语法；字面路径 token 与受限模式按完整匹配结算，`ADR-003*8` 模式命中实际 `ADR-` 前缀 Proposed ADR 文件、拒绝同后缀编号 0039 负例 |
| **R4 squash 合并观察** | `wf:lib/workflows/merge.js` 调用 `mergePr(pr,{squash:true,deleteBranch:true,matchHeadCommit:head})`；`wf:lib/adapters/gh.js` 执行 `gh pr merge --squash --delete-branch` → squash 后 `origin/main` 不保留 R/D/E 祖先，退役审计改以合入前校验为权威边界 + 持久 refs/回退 tags + `S^{tree} == E^{tree}` 绑定 |

> 上述 `ADR-0036` 为既有已登记 ADR 文件引用（合法）；变更文档不新增对带 `ADR-` 前缀 Proposed 文件的字面编号引用（统一写为 `ADR 0038` 或受限模式 `ADR-003*8` / 负例 `ADR-003*9`），避免 `docs-static-check.js` 按 `NNNN-` 文件名口径误报。

## 3. Phase 0 本地验证（R5 修复提交）

- **验证执行提交**: `c2ff65fd675a0b514b6fd8bf653db7876352c708` — `fix(spec): align validation matrix token counts`（干净工作树）；R5 内容修复由 `4c5ecb58e6cc1ac9a1c0b224d182f30db7ad7fdd`、表格归位修复 `bfa65371d84f0fd9f998539217d3dac6cf894a21` 与本次计数对齐提交连续组成。
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后形成，回填后在最终 HEAD 上复跑关键校验的结果记录于 PR #234 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `c2ff65f`）**:
  - `04-contract.md`: `12cca77724fe760e7c3ec3dd19c6c2d2ae0420cd791a647746d547dd2db19908`
  - `slices/S0-contract.md`: `b4551a5c60a8c25aa4b4fc2ac9545544cf8454217e2e414af179c5c53961100d`
  - `slices/S1-contract.md`: `e804c58f86914f045563e554aa4d3254c2ea3732d5a46d7fad7b613fb1a72baa`
  - `slices/S2-contract.md`: `5d058c13aefeaf17cd3a596f3e39a20f12ae68a31793488f78a430995b913e2a`
  - `slices/S3-contract.md`: `3a83fbe61dbb7ac7975aadb0a27c8e0801fcfabfb30368aa6c97d9344c863e91`
  - `slices/S4-contract.md`: `6fcfc216e4e6bc0e3042fc9e064f6c6cdb28a8159041dfee8f8e781656190d14`
  - `slices/S5-contract.md`: `64403fb8b04885291c0e9e06720d311e4c095ab26b4650d58b6e8a221524b4c2`
  - `slices/S6-contract.md`: `7184481b4ef22c68d7eed6556c518411a0ac31d207dd72112fc0134ccdad9f41`
- **工作树状态（验证时及回填前）**: `git status --porcelain` 无输出（clean）。

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；`scope` 为 17 个 docs/specs Markdown 文件（Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点）；checks：`adr_metadata` pass（detail `2 个 ADR`，口径为变更路径中 `docs/adr/` 下 2 个文件：新增 Proposed ADR 文件与 `docs/adr/README.md`；既有未变更 ADR 不计入）、`cross_refs` pass、`markdown` pass（含 4.3/6.1 表格列数一致）；`errors:[]` |
| 2 | `node scripts/docs-static-check.js` 修复前故障复现（提交 `4c5ecb5`） | 1 | `specs/features/thin-shell-capability-adapter/04-contract.md:124: 表格列数与表头不一致`（R5 修复期间 4.3 与 6.1 表格行错位）；提交 `bfa6537` 将 5 列 §6.1 行归位并恢复 2 列 §4.3 专项验证行后通过，上方第 1 行为最终结果 |
| 3 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`goal_id:""`、识别 `Story-S1`..`Story-S6`、`zero_story:false`、`allowed_write_scopes_declared:true`、`allowed_write_scopes` 恰为 17 个 Phase 0 文档范围 token（16 个精确文档路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；无目录级/`**` 宽通配、非 S1–S6 并集）、`errors:[]` |
| 4 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=0..6） | 0 | 七个锚点全部 `ok:true`、`errors:[]`，`allowed_write_scopes` 数量分别为 S0=9、S1=13、S2=12、S3=52、S4=33、S5=31、S6=27 |
| 5 | `node lib/contract-spec.js write-scopes --contract .../04-contract.md` 及逐锚点 `.../slices/Sn-contract.md` | 0 | 主契约输出 17 行；七锚点输出行数分别 9、13、12、52、33、31、27；主契约与七锚点均与 §6.1 对应行及锚点文件逐 token 同序一致（S0–S6 均含 `slimming-baseline.json`） |
| 6 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 17 token>` | 0 | 正例 exit 0、`ok:true`、`violations:[]`（受限 ADR 模式精确覆盖实际 Proposed ADR 文件） |
| 7 | `node lib/write-scope-guard.js check-subset --contract .../slices/Sn-contract.md --slice-scopes <锚点自身 token>`（n=0..6） | 0 | S0=9、S1=13、S2=12、S3=52、S4=33、S5=31、S6=27 全部正例 exit 0、`ok:true`、`violations:[]` |
| 8 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 token 叠加负例>` | 1 | `lib/paths.js` 叠加负例 exit 1；`docs/adr/ADR-003*9-x.md` 同后缀 ADR 负例 exit 1；均为 `ok:false` 且有 `violations` |
| 9 | `node lib/write-scope-guard.js check-subset --contract .../slices/Si-contract.md --slice-scopes <Si 锚点 token 与 Sj 锚点 token 并集>`（全部有序 `i ≠ j`） | 1 | 七锚点全部 42/42 有序跨片组合 exit 1、`ok:false`（含共享 `slimming-baseline.json` 的切片对仍拒绝并集声明；共享 token 不授权跨片合并声明） |
| 10 | 解析主契约与 S0–S6 锚点 `Allowed Write Scope` 计算集合交集与共享表核对 | 0 | 主契约 17 token；S0 9、S1 13、S2 12、S3 52、S4 33、S5 31、S6 27；全部 21/21 个无序切片对（42/42 有序）共享 `slimming-baseline.json`；额外交集仅 `S0∩S3`=`lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`、`S0∩S4`=`lib/workflows/pr.js`+`lib/workflows/review.js`、`S0∩S5`=`lib/workflows/check.js`、主契约∩S6=`05-evidence.md`；其余切片对无交集；与 §6.2 共享表逐项一致 |
| 11 | 当前 `check-branch` 隐式 allowlist 现状观察（非 S0 后门禁） | 0 | 在未实现严格模式的当前运行时，`check-branch --feature thin-shell-capability-adapter --contract .../slices/S3-contract.md` 对 changedPaths=`04-contract.md`、`05-evidence.md`、`slices/S6-contract.md` 分别 exit 0，对 `04-contract.md`+PRD+Design 组合 exit 0；证实 R5-P1-01 观察；Phase 0 不改生产代码，S0 必须按 §6.4 实现严格模式并在临时仓把上述负例转为 exit 1 |
| 12 | `npm run lint` | 0 | 12/12 检查 PASS（Shell/JS AST/可执行入口/工件卫生/跟踪面凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard` 与 `[L0-ratchet] 精简棘轮 PASS`；`[✓] Lint verification passed (667 ms)`；输出含共享工作区既有本地分支清理 WARN（非本 PR 阻断） |
| 13 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 14 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 15 | `npm run build` | 0 | `gate-build.sh`：`Build verification passed.`（产物权限与 CLI 入口健康度 100% 确认） |
| 16 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js` | 0 | TAP：tests 95、suites 21、pass 95、fail 0、cancelled 0、skipped 0、todo 0；duration_ms 17723.049792 |
| 17 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`；L0 9 个检查项全部 `ok:true` 且 `violations:[]`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard）；`affected:[]`、`skipped_l0:[]` |
| 18 | `git diff --name-only origin/main...HEAD` | 0 | 恰 17 个 docs/specs Markdown：Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点 |
| 19 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 20 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 与 `shasum -a 256 specs/features/thin-shell-capability-adapter/slices/S*-contract.md` | 0 | 主契约与七锚点 SHA256 见本节上方列表 |
| 21 | `git diff --check origin/main...HEAD` | 0 | 无尾随空白/EOF 额外空行告警 |

### 3.1 说明与解释

- **严格切片范围模式（R5-P1-01）**: 当前 `lib/write-scope-guard.js` 的 `buildCheckVerdict` 在 `L261-L283` 无条件追加 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由契约文本具体 `ADR-NNNN` token 派生的 ADR 文件，以及 changedPaths 含 `04-contract.md` 时的 PRD/Design。Phase 0 不改生产代码也未把当前 `check-branch` 行为声称为严格模式已实现；契约 §6.4 与 S0 锚点明确要求 S0 在 `lib/write-scope-guard.js` 增加严格参数/入口（`check-branch --strict-scope` 同步可用），切片锚点下禁用全部隐式 allowlist，仅接受选中锚点显式 token 与经子集校验的显式 `sliceScopes`。S0 冻结回归须在临时 Git 仓库证明：S3 分支合法自身 token 路径 exit 0；S3 分支分别修改 `04-contract.md`、`05-evidence.md`、PRD、Design、ADR、`slices/S6-contract.md` 均 exit 1；现有 `check-branch` 负例观察见 §3 表第 11 行。S0 锚点 9 个精确 token 已含 `lib/write-scope-guard.js`、`slimming-baseline.json` 与实时调用链接线文件。

- **切片有限基线写权（R5-P1-02）**: `scripts/l0-ratchet.js:L186-L211` 对未登记的新生产模块报 `新增生产模块未登记基线`，且存在违规时 `shouldUpdate` 为 false，`--update` 不能自动登记；`scripts/lint-runner.js:L326-L331` 在 lint 中执行该棘轮。因此 S0–S5 每个改动 `lib/**`/`scripts/**`/`bin/loopx-flow` 的切片锚点（以及主契约 §6.1 对应行）均已加入 `slimming-baseline.json` 有限写权 token：仅手工登记自身锚点内新增生产模块、删除/下调自身已删除/缩小模块行，不得提高任何既有阈值或改写其它切片模块行；每次编辑后在自身锚点内运行 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify`。S6 在全部切片合并后最终审计/校正写回。S0–S6 token 数因此为 9/13/12/52/33/31/27，全部含该共享 token；Phase 0 未修改 `slimming-baseline.json`/`l0-ratchet.js`。

- **D 白名单锚点内收敛与 S6 角色（R5-P1-03）**: 退役删除提交 D 的 `M` 白名单不再包含 `05-evidence.md`、`docs/adr/*.md` 或设计文档；每个 `M` 路径必须同时属于执行该退役的所属 S3/S4/S5 切片锚点 `Allowed Write Scope` 且存在于 R 树。允许的 `M` 仅为：所属锚点内 `slimming-baseline.json`（仅删除/下调指向自有已删除/修改路径的行，不抬高阈值、不改其它切片行）与所属锚点内 R blob 字面引用该 polyfill 目录/manifest/`LOOPX_DISABLE_POLYFILL_<ID>` 的既有共享 dispatcher/caller/import-export/test cleanup（仅移除或改指既有原生/共享模块，不得新增实现/文件/shim/第二实现/新引用）。未知、锚点外或白名单外 `M` 一律拒绝；修改 `04-contract.md`、`05-evidence.md`、ADR、Design 或其它锚点负例均拒绝。D 退役删除与伴随清理仅由所属 S3/S4/S5 切片在各自锚点内执行，S6 不执行 D 删除、不删除 `lib/polyfills/**`，仅最终核验/汇总；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`；若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1。ADR D2、Design §14.3、PRD、`00`、`01`、`02`、`03`、`04`、S3/S4/S5/S6 锚点与 §4.3 验证矩阵已同步。

- **显式共享写范围与有序写权（R5-P2-01）**: 删除“互斥写范围”的错误表述，改为真实共享事实与 §6.2 共享表：全部七个切片共享 `slimming-baseline.json`（21/21 无序对、42/42 有序对）；`S0∩S3` 共享 `lib/write-scope-guard.js` 与 `lib/workflows/pre-review-check.js`；`S0∩S4` 共享 `lib/workflows/pr.js` 与 `lib/workflows/review.js`；`S0∩S5` 共享 `lib/workflows/check.js`；主契约与 S6 仅共享 `05-evidence.md`（Phase 0 创建、S6 最终汇总）；其余切片对除 baseline 外无交集。S0 先合并冻结接线，S3/S4/S5 后合并演进时必须保留 selector 与严格模式；共享 token 不授权跨片并集声明（42/42 有序并集负例仍 exit 1）。`04-contract.md` §4.1/§4.2/§6.2、ADR、Design、PRD、`00`–`03` 与七锚点已一致更新。

- **17 文件枚举补齐（R5-P2-02）**: `00-INDEX.md` 与 ADR D0 均明确列出 6 个胶囊文件 `00-INDEX`..`05-evidence`、7 个独立锚点 `slices/S0-contract.md`..`slices/S6-contract.md`、Proposed ADR 文件、`docs/adr/README.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`，合计 17 个 docs/specs Markdown；`04-contract.md` §4.1 的旧锚点计数也已修正为 S0 9 / S1 13 / S2 12 / S3 52 / S4 33 / S5 31 / S6 27 与 42/42 有序跨片负例，不再残留 7/12/11/51/32/30 或 30/30 旧数字。

- **受限 ADR 文件名模式 token（R4-P2-01，沿用）**: 变更 token 为 `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，`*` 位于 `003` 与尾位 `8` 之间。在仓库规范 `ADR-NNNN` 命名与同后缀范围内只匹配本 Proposed ADR 文件，负例 `docs/adr/ADR-003*9-x.md` 在 `check-subset` 实测 exit 1。它**不是**任意全路径单文件排他保证，不承诺对非规范文件名独占，也不改变 `docs-static-check.js` 仅识别 `NNNN-` 文件名的现状；未来迁移为 `NNNN-` 文件名时须随 Spec 修订与检查器对 `ADR-` 前缀精确引用支持一并调整。

- **未确认目标 A1 第 14 行（R4-P1-02，沿用）**: 权威 A1 表在 `04-contract.md` §7.0、ADR D1、Design §14.2、`01-decisions.md` D1 均为 14 行，新增“目标能力未确认”行：manifest 唯一形态 `target_native.capability_id: null` + `protocols: []` + `must_be_declared: true`；仅当 polyfill `switch` 生效开启且本地自检通过 → `polyfill` 并披露 `resolution.target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则必需 `blocked`/可选 `WARN`，永不判 `native`。P1–P10 统一映射该行，S2 验证矩阵覆盖开启/关闭/显式禁用 × 自检 pass/fail/未知分支。

- **squash 合入安全的退役审计（R4-P2-02，沿用）**: 合入前以 PR 分支对象校验 B→R→D→E 严格祖先链、回执字节/摘要、B 重算指纹、`R..D` 白名单与 D 零引用；合入前推送持久不可变 `refs/loopx/retirements/<polyfill-id>/{B,R,D,E}`（不允许时回退附注 tags 并在 PR 记录实际 ref 名，只增不移动不删除）。squash 合入后不得在 `origin/main` 重放 R/D/E 祖先；改为校验可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内回执/verification 字节摘要同 E 且唯一引入 verification 路径，产出 `wf_polyfill_post_merge_audit_v0`；新 clone 从持久 refs/tags 恢复后重跑校验，恢复失败明确披露 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"`。

- **S6 唯一 Phase 0 文档例外（R4-P2-03，沿用）**: S6 锚点 Scope 与 `04-contract.md` §6.2/§5/§10、`03-stories.md` S6、ADR D5、Design §14.7 统一：`Story-S6` 仅额外允许最终证据汇总更新 `specs/features/thin-shell-capability-adapter/05-evidence.md`，其它 Phase 0 文档（`00`–`04`、`slices/S*-contract.md`）仍不授权；S1–S5 不授权任何 Phase 0 文档。S6 同时拥有 `slimming-baseline.json` 最终审计/校正写回权，但不执行 D 删除/不删除 `lib/polyfills/**`。

- **docs-static-check 口径**: 对纯文档 diff 才返回 0/1；本 Phase 0 实际 diff 全为 17 个 docs/specs Markdown，故正常进入三项核验并全部通过。`docs-static-check.js` 读取 `git show HEAD:<file>`，因此验证在提交后的 HEAD 上执行；`adr_metadata` 的 `2 个 ADR` 口径是变更路径中 `docs/adr/` 下恰好 2 个文件（新增 Proposed ADR 文件与 `docs/adr/README.md`），非把未变更既有 ADR 计入新增 ADR。

- **未运行项**: 未运行完整全量 `npm run test:unit`（全仓单测）与真实外部仓 tarball 旅程：遵守“不触碰真实/global registry 与 live `.runtime/`”边界，仅运行 7 个相关单测文件（95 tests 全通过）及 `typecheck`/`lint`/`build`；全量套件与真实 tarball 外部仓旅程按契约留给 S0–S6 在隔离环境验证并如实记录。严格模式的真实 `pr create --write-scope`/`pre-review`/`todo`/`check` 命令回归属 S0 实现与验证范围，Phase 0 仅记录当前运行时缺陷观察与 S0 冻结回归要求。

## 4. Phase 0 边界与零污染证据

- **改动文件清单（验证提交，17 个纯 docs/specs Markdown）**:
  1. `docs/adr/` 下新增的带 `ADR-` 前缀 Proposed ADR 文件（Thin Shell Capability Adapter，ADR 0038；主契约以受限模式 token 覆盖，兼容现行 Active 索引 12/12 配额与 `docs-static-check.js` 校验口径）
  2. `docs/adr/README.md`（Proposed 待决区新增 0038 行，编码 `%2D` 链接，并更新说明段落）
  3. `docs/design/loopx-workflow-design.md`（追加第 14 节 Proposed 架构契约及 §14.2/§14.3/§14.4/§14.6/§14.7 同步；含 R5 对严格模式、共享写范围、S3–S5 D owner、S6 最终汇总与 baseline 有限写权的更新；另保留基线已有 `todo project` 表格行纯文档语法修复）
  4. `docs/prd/loopx-workflow.md`（新增 4 条 Proposed 产品要求并同步 `REQ-THIN-SHELL-1`/`REQ-CAPABILITY-NEGOTIATION-1`/`REQ-POLYFILL-CARRIER-1` 的 R5 语义）
  5. `specs/features/thin-shell-capability-adapter/00-INDEX.md`（17 文件与 S0–S6 七锚点显式枚举、共享写范围与严格模式摘要）
  6. `specs/features/thin-shell-capability-adapter/01-decisions.md`
  7. `specs/features/thin-shell-capability-adapter/02-prd.md`
  8. `specs/features/thin-shell-capability-adapter/03-stories.md`
  9. `specs/features/thin-shell-capability-adapter/04-contract.md`
  10. `specs/features/thin-shell-capability-adapter/05-evidence.md`
  11. `specs/features/thin-shell-capability-adapter/slices/S0-contract.md`（新增 Pre-S1 契约绑定集成预置锚点：9 token，含 `lib/write-scope-guard.js`、`slimming-baseline.json` 与严格模式负例）
  12. `specs/features/thin-shell-capability-adapter/slices/S1-contract.md`（13 token，含 baseline 有限写权）
  13. `specs/features/thin-shell-capability-adapter/slices/S2-contract.md`（12 token，含 baseline 有限写权）
  14. `specs/features/thin-shell-capability-adapter/slices/S3-contract.md`（52 token，含 `tests/unit/baseline-hygiene-guards.test.js`、P1/P2/P5/P6 回执路径与 baseline 有限写权）
  15. `specs/features/thin-shell-capability-adapter/slices/S4-contract.md`（33 token，含 P7/P3/P4 回执路径与 baseline 有限写权）
  16. `specs/features/thin-shell-capability-adapter/slices/S5-contract.md`（31 token，含 P8/P9/P10 回执路径与 baseline 有限写权）
  17. `specs/features/thin-shell-capability-adapter/slices/S6-contract.md`（27 token，含 baseline 最终审计/校正写回与 `05-evidence.md` 最终汇总）
- **零生产面变更**: 未修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/`；无测试文件变更；无新依赖；未修改 `docs-static-check.js`/`contract-spec.js`/`write-scope-guard.js`/`l0-ratchet.js`/`lint-runner.js`/`pr.js`/`pre-review-check.js`/`todo.js` 等任何生产代码或检查器。
- **零主机路径**: 改动文件无用户主目录绝对路径前缀（静态扫描与 docs-static/markdown 检查通过）。
- **零 registry/运行态污染**: 未写入/未变更 `~/.loopx/registry.global.json`，未触碰 live `.runtime/`，未在 linked worktree 创建第二份 `.loopx/registry.json`；R5 未运行任何写 registry 命令或写入型 LoopX 命令。
- **零越权授权/合并**: 未运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或 `loopx-flow merge`；未向 `main` 直接推送；未自我审查、未自批授权码、未合并 PR；仅提交分支、推送分支并维护 Ready 非 Draft PR 供授权人评审。
- **零版本号/日期编造**: 未声称未来版本号、发布日期或排期；ADR 日期为实际记录日期 2026-12-21；未来实现仅用 `S0` 预置与 `S1`–`S6` 切片标识；未伪造 LoopX Goal/Todo ID 或 change-quality 收据。
- **既有文档表格语法修复说明**: `docs/design/loopx-workflow-design.md` 的 `todo project` 表格行在基线即存在 6 个数据单元格而表头仅 4 列；因 `docs-static-check.js` 检查变更文件的全部表格，该行多余单元格分隔符以 `<br>` 归并到第 4 列（仅保留一个 4 数据列单元格），文字内容与先后顺序不变、无行为或语义变更；属允许写范围内的最小文档语法修复。R5 修复期间 `04-contract.md` 的 §4.3/§6.1 表格行错位由提交 `bfa6537` 修复并通过 `docs-static-check`。

## 5. Gate 1 只读 `--prepare` 与契约 SHA

- **实际 `approve contract`**: 未执行（禁止自授权；Gate1 仅授权人可触发）。
- **只读 `--prepare`**: 未执行。原因：Phase 0 不创建/绑定 LoopX Goal 或 Feature 状态，且本任务严格禁止触碰真实/global registry 与 live `.runtime/`；`approve contract --prepare` 涉及读取/关联运行态 registry 上下文，为避免任何潜在状态读取/写入风险，由授权人在正式 Gate1 时（必要时在隔离 `LOOPX_TMP_DIR` 下）执行。本文件不伪造其输出。
- **契约 SHA256（验证提交 `c2ff65f`）**: `12cca77724fe760e7c3ec3dd19c6c2d2ae0420cd791a647746d547dd2db19908`（`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md`）。
- **锚点 SHA256（验证提交 `c2ff65f`）**: 见 §3 上方列表（S0–S6）。
- **内容冻结提示**: 本证据回填仅修改 `05-evidence.md`，不改 `04-contract.md` 或七个切片锚点内容；`04-contract.md` 与各锚点 SHA256 在回填提交后复算保持一致（Gate1 记录以冻结时重算为准，遵循 `REQ-CONTRACT-LOCK-1`）。
- **Gate2 / 合并**: 未运行 `release-approve`；未运行 `loopx-flow merge`；未创建或合并 PR 之外的任何状态写入；PR #234 以 Ready（非 Draft）形式交由授权人评审与 Gate1 决策。

## 6. 切片级验证计划指针

- 实现按主契约 §5 顺序 `Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6` 推进；S0 是强制前置、非 Story 的 Pre-S1 Contract-Binding Integration 预置（9 个精确 token：`lib/contract-binding.js`、`lib/write-scope-guard.js`、`lib/workflows/{pr,pre-review-check,todo,check,review}.js`、`slimming-baseline.json` 有限写权、`tests/unit/thin-shell/s0/**`；独立分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`、未合并不得开始 S1）。通用验证、专项矩阵与显式共享写范围/有序写权见 `04-contract.md` §4.2、§4.3、§6、§6.2、§6.3、§6.4（源码工具迁移调用方/CI/测试/旧路径 owner 矩阵与实时 scope 选择）；AC 见 §2（`AC-P0-*`、`AC-S0-ANCHOR`、`AC-S1-*`..`AC-S6-*`、`AC-X-*`）；切片故事愿景见 `03-stories.md`；每片机器范围以各自 `slices/Sn-contract.md` 独立锚点为准（单契约文件绑定，拒绝跨片并集/混合；共享 token 按 §6.2 有序写权处理）。
- 每片证据须在实际实现 PR 中按真实命令输出记录；S0 冻结回归须以临时 Git 仓库真实 `pr create --write-scope`、`pre-review --l0-only`、`todo claim/done`、`check` 命令覆盖自身锚点正例、主契约拒绝实现路径、跨片拒绝、冲突 fail-closed，以及严格模式负例（切片分支改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/其它锚点 exit 1、合法自身路径 exit 0；禁用 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、ADR auto-allow 与 PRD/Design 自动放行），不得以人工 `check-subset` 替代。S0–S5 每次代码/baseline 编辑后运行 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify`，新增生产模块手工登记自身基线行且不抬高阈值/不改他片行。最终由 `Story-S6` 汇总入本文件，并验证 D6 源码 checkout 完整治理、真实 `npm pack` 外部仓离线旅程、delete-first 引用图审计、P1–P10 `retire_when` 求值状态、未确认目标 `capability_id: null` 四分支、B→R→D→E 回执链（含所属 S3/S4/S5 锚点内 D 白名单删除 diff、未知 `M`/`A`/锚点外 `M` 负例与 P1/P2 的 D 上无 LoopX 安装态旅程验证回执）以及持久 refs/回退 tags + squash 树等价审计与新 clone 复跑（不可恢复时披露 `post_merge_reproducible: false`/`pre_merge_only`）。
- 各切片（含 S0）不得修改冻结的 `00`–`04`；S1–S5 不授权任何 Phase 0 文档；S6 仅额外允许最终证据汇总更新 `05-evidence.md`，并拥有 `slimming-baseline.json` 的最终审计/校正写回（不执行 D 删除、不删除 `lib/polyfills/**`）。

## 7. 环境事实与限制

- R1 只读 `./bin/loopx-flow doctor` 曾记录环境 LoopX 版本 2.4.4 与 `todo.user_gate` BLOCK 等本机环境差异；R5 未重跑 doctor、未修改环境、未运行写入型 `loopx-flow check`/change-quality 收据。这些属于运行环境差异与既有基线告警，不影响 Phase 0 纯文档规格交付，不构成 Phase 0 阻断；实现切片须以能力协商/fail-closed 实际结果为准并如实披露。
- 本 worktree 为 linked worktree；无第二份 `.loopx/registry.json`；R5 未运行任何写 registry 的命令。后续切片 registry 相关测试须在临时目录/隔离 `LOOPX_TMP_DIR` 执行，绝不写真实/global registry。
- 本阶段未运行全量单测/真实 tarball E2E/实现切片专项套件（尚未存在，S0 回归测试 `tests/unit/thin-shell/s0/**` 等由实现 PR 创建）；已在 §3 如实列出实际执行的子集与结果，不将未运行项写为 PASS。
- 本阶段仅做文档与契约冻结前置工作；实现从 `S0` Pre-S1 集成预置开始需等待 Gate1 授权冻结与 ADR 0038 的接受/命名裁决。

## 8. 最终回填记录

- **初始内容提交**: `a35e32caeb1ad89f871535ec5150cd10d3bb6543` — `docs(spec): thin-shell-capability-adapter Phase 0 spec anchor and proposed ADR 0038`。
- **R1 评审缺陷修复提交**: `2dfce3c6ecf46a899926fe3048f9734e15630c01` — `fix(spec): resolve R1 review defects in Phase 0 contract capsule`。
- **R2 评审缺陷修复提交**: `0fa8b170e35a4bd9ead483f8468addedf8d0de04` — `fix(spec): resolve R2 review P1 findings in Phase 0 contract capsule`（B→R→D→E 可构造回执链、主契约+六锚点单文件绑定、13 行 A1 对齐、`baseline-hygiene-guards` 写范围与 `capability_id` 语义统一）。
- **R3 评审 P2 修复提交**: `d13a4f3de26c6eb13be774349e5c3950d807e53f` — `fix(spec): resolve R3 anchor AC and scope wording`（六个锚点 AC 引用与 Scope 自排斥文案修正；全仓无重复 S 前缀 AC 残留）。
- **R4 评审缺陷修复提交**: `f21738a0db5954fce7bfb1f049d5a4aedbaa14c4` — `fix(spec): resolve R4 review findings in Phase 0 contract capsule`（沿用约束：S0 强制前置、未确认目标 A1 第 14 行、D 删除登记链初版、受限 ADR 模式、squash 后审计、S6 唯一 Phase 0 文档例外）。
- **R5 评审缺陷修复提交（本轮验证对象）**:
  - `4c5ecb58e6cc1ac9a1c0b224d182f30db7ad7fdd` — `fix(spec): resolve R5 review findings in Phase 0 contract capsule`（主体跨文档修复）。
  - `bfa65371d84f0fd9f998539217d3dac6cf894a21` — `fix(spec): repair contract 4.3 and 6.1 tables`（恢复 §4.3 专项验证表、将 5 列 §6.1 写范围行归位，修复 `docs-static-check` 表格列数失败）。
  - `c2ff65fd675a0b514b6fd8bf653db7876352c708` — `fix(spec): align validation matrix token counts`（§4.1 锚点计数改为 9/13/12/52/33/31/27 与 42/42 有序跨片负例）。
  - 逐项闭环：
    - **R5-P1-01（`buildCheckVerdict` 隐式 allowlist 破坏切片锚点边界）**: 在 `04-contract.md` 顶部机器范围说明、§2 AC-P0-2/AC-S0-ANCHOR/AC-S3-4/AC-S4-3/AC-S5-2、§4.1/§4.2/§4.3、§5、§6 引言/§6.2/§6.4、§7.5、§8.2、§9 第 11 条、§10 S0 与 ADR D5、Design §14.7、PRD `REQ-THIN-SHELL-1`、`00`/`01`/`02`/`03` 与 S0–S6 锚点统一：S0 在 `lib/write-scope-guard.js` 增加严格参数/入口（`check-branch --strict-scope`），切片锚点下禁用 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由 `ADR-NNNN` token 派生的 ADR 放行及 changedPaths 含 `04-contract.md` 触发的 PRD/Design 放行；仅接受选中锚点显式 token 与经子集校验的显式 `sliceScopes`；S0 锚点新增 `lib/write-scope-guard.js`（token 由 7 增至 9，并含 `slimming-baseline.json`），回归覆盖 S3 分支合法路径 exit 0 与改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/`slices/S6-contract.md` exit 1；Phase 0 如实记录当前 `check-branch` 观察（§3 第 11 行：04/05/S6 锚点 exit 0、04+PRD+Design exit 0），不伪称已实现。
    - **R5-P1-02（新增生产模块棘轮与切片基线缺失）**: 依据 `scripts/l0-ratchet.js` 与 `scripts/lint-runner.js` 源码事实（§2），为 S0–S5 全部改动生产代码的锚点与 §6.1 对应行加入 `slimming-baseline.json` 有限写权 token，并统一规则：仅手工登记自身锚点内新增生产模块（因 `--update` 在未登记违规下不会自动登记）、删除/下调自身已删除/缩小模块行，不得提高既有阈值或改写其它切片行；每次编辑运行 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify`；S6 最终审计/校正写回。token 数更新为 9/13/12/52/33/31/27，主契约/ADR/Design/PRD/`00`–`03`/S0–S6 锚点与 §4.1/§4.2/§4.3/§6.1/§6.2 一致。
    - **R5-P1-03（D 白名单包含未授权文件且归属冲突）**: 从 D 的 `M` 白名单移除 `05-evidence.md`、`docs/adr/*.md`、设计文档；规定每个 `M` 必须同时属于执行该退役的所属 S3/S4/S5 锚点 `Allowed Write Scope` 且存在于 R 树；仅允许所属锚点内 `slimming-baseline.json` 自有删除/修改行与锚点内 R blob 字面引用该 polyfill 的既有 dispatcher/caller/import-export/test cleanup；D 退役删除与伴随清理仅由所属 S3/S4/S5 执行（S6 不执行 D 删除/不删除 `lib/polyfills/**`，仅最终核验/汇总），退役证据保存在 R/E 回执、退役 PR 正文与测试输出并由 S6 最终汇总；Design/ADR 语义变更另开 Spec 修订 PR 重过 Gate1。同步 ADR D2/D5、Design §14.3/§14.7、PRD `REQ-POLYFILL-CARRIER-1`、`00`/`01`/`02`/`03`/`04` §7.5/§8.2/§9/§10、S3/S4/S5/S6 锚点与 §4.3 验证矩阵。
    - **R5-P2-01（虚称互斥与实际 token 交集矛盾）**: 全仓相关文档移除“互斥写范围”错误表述（仅保留“并非两两互斥”的否定说明），在 `04-contract.md` §6.2 建立真实共享表与有序写权：全部 7 片共享 `slimming-baseline.json`（21/21 无序对、42/42 有序对）；`S0∩S3` 为 `lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`；`S0∩S4` 为 `lib/workflows/pr.js`+`lib/workflows/review.js`；`S0∩S5` 为 `lib/workflows/check.js`；主契约∩S6 仅 `05-evidence.md`；其余切片对除 baseline 外无交集；§4.1/§4.2 增加交集核对与 42/42 有序并集负例，ADR/Design/PRD/`00`–`03`/锚点与 §4.3 一致；实测 42/42 有序并集负例均 exit 1（§3 第 9/10 行）。
    - **R5-P2-02（17 文件说明遗漏 S0–S6 七锚点枚举）**: `00-INDEX.md` 与 ADR D0 均显式列出 6 个胶囊文件、7 个独立锚点 `slices/S0-contract.md`..`S6-contract.md`、Proposed ADR、`docs/adr/README.md`、PRD、Design 共 17 个文件；同时修正 `04-contract.md` §4.1 的旧计数（9/13/12/52/33/31/27 与 42/42），`02-prd.md`/`03-stories.md`/ADR/Design 等摘要行同步一致。
- **R5 验证复跑结果（提交 `c2ff65f` 干净树）**: `git diff --check origin/main...HEAD` 0；`docs-static-check` 0（17 files、`docs_only:true`、adr_metadata/cross_refs/markdown 三项 pass，`errors:[]`）；`contract-spec verify --stories` 0（主契约 + 六 Story 识别 + 17 token）；`contract-spec verify` S0–S6 七锚点全部 `ok:true`；`write-scopes` 主契约 17 与七锚点 9/13/12/52/33/31/27 同序一致；`write-scope-guard check-subset` 主契约/七锚点正例 exit 0，主契约负例 exit 1，七锚点有序跨片 42/42 exit 1，集合交集与 §6.2 表逐项一致；`npm run lint` 0（12/12 PASS，667 ms）；`./bin/loopx-flow pre-review --l0-only --json` 0（`status:"passed"`、9 项 L0 全 `ok:true`、`violations:[]`）；`arch-guard` 0（9 modules、0 boundary violations）；`typecheck` 0；`build` 0；7 个相关单测文件 95/95 pass（21 suites，17723.049792 ms）。详见 §3。
- **证据回填提交**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随验证提交 `c2ff65fd675a0b514b6fd8bf653db7876352c708` 之后形成最终 HEAD。回填后在最终 HEAD 上复跑 `docs-static-check --base origin/main --head HEAD --json`、`contract-spec verify`（主契约 + 七锚点）、`write-scope-guard check-subset`（正例/负例/42 有序并集）、`./bin/loopx-flow pre-review --l0-only --json`、`git diff --check` 与 `shasum -a 256`（确认 `04-contract.md` 与七锚点 SHA 未变），实际结果记录于 PR #234 正文与协调报告；因回填不修改 `04-contract.md`、七锚点与其他契约内容，`AC-P0-2`/`AC-P0-3` 语义结论保持一致。
- **PR 信息**: 分支 `feature/thin-shell-capability-adapter/phase0-contract-capsule` 推送后维护 Ready（非 Draft）PR #234（https://github.com/JustinIanAI/loopx-workflow/pull/234）针对 `main`；最终 40 位 HEAD_OID 与状态摘要记录于交付报告与 PR 正文。
- **未解决/人工介入项**: 需授权人评审 ADR 0038 并决定接受/命名迁移（如迁移 Active 命名需同步调整配额与引用）与 Gate1 授权；实现（`S0` 预置与 `S1`–`S6`）尚未开始（符合 Phase 0 预期）；本机环境 `todo.user_gate` BLOCK 与 LoopX 版本差异属环境事项，由后续环境维护处理。
