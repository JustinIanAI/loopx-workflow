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
| **R6 基线棘轮源码观察** | `wf:scripts/l0-ratchet.js:L186-L211`：新增生产模块未登记基线报 `新增生产模块未登记基线`；既有模块任一指标 `cur > old` 报超过基线；已删除模块的过期基线行本身不违规；`shouldUpdate = opts.update && !violations.length && !skipped` 使 `--update` 在存在新增未登记或指标超限违规时 exit 1 且不自动登记；`wf:scripts/lint-runner.js:L326-L331` 在 lint 中运行 `runRatchet`。因此 S0–S6 均须按 `04-contract.md` §4.2 在自身 `Allowed Write Scope` 内登记/精确调整/删除/下调自身实际新增/修改/删除生产模块行（含 S0 既有模块增长与 S6 新 pack 工具行），S6 另做全部 S0–S5 行最终审计。临时副本探针（§3）同时证明该脚本只比较当前指标、不证明行归属/依据：篡改无关行阈值而不改代码时 exit 0，故契约另要求切片 diff 审计/回归以非零退出拒绝越界行或无依据抬升 |
| **R4 `write-scope-guard` 匹配观察** | `wf:lib/write-scope-guard.js`：`*` 编译为 `[^/]*`、`**` 编译为 `.*`，无字符类语法；字面路径 token 与受限模式按完整匹配结算，`ADR-003*8` 模式命中实际 `ADR-` 前缀 Proposed ADR 文件、拒绝同后缀编号 0039 负例 |
| **R4 squash 合并观察** | `wf:lib/workflows/merge.js` 调用 `mergePr(pr,{squash:true,deleteBranch:true,matchHeadCommit:head})`；`wf:lib/adapters/gh.js` 执行 `gh pr merge --squash --delete-branch` → squash 后 `origin/main` 不保留 R/D/E 祖先，退役审计改以合入前校验为权威边界 + 持久 refs/回退 tags + `S^{tree} == E^{tree}` 绑定 |
| **R9 Gate1 冻结与 squash 可达性观察** | `wf:lib/workflows/approve.js` 在 OPEN PR 干净 HEAD 记录 `spec_commit`（`git rev-parse HEAD`）与 `contract_sha`；`wf:lib/workflows/merge.js`/`wf:lib/adapters/gh.js` 固定 `--squash --delete-branch` → Gate1 批准提交在 squash 后 fresh clone 不可达。R9 规范修复：授权人/CI 在 Gate1 冻结时把 `approved_base_revision=P` 发布至持久不可变 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>`（或等价 annotated tag fallback）并核验远端 ref OID；冻结记录合入后不变、不改为 squash commit；strict selector 在 fresh clone 按确定 ref 自动 fetch 并校验 OID/摘要；不可变锁按受保护路径内容/摘要而非 ancestry/merge-base 比较；S0 须含强制 fresh-clone post-squash 正负回归 |

> 上述 `ADR-0036` 为既有已登记 ADR 文件引用（合法）；变更文档不新增对带 `ADR-` 前缀 Proposed 文件的字面编号引用（统一写为 `ADR 0038` 或受限模式 `ADR-003*8` / 负例 `ADR-003*9`），避免 `docs-static-check.js` 按 `NNNN-` 文件名口径误报。

## 3. Phase 0 本地验证（R9 / R8-P1-01 修复提交）

- **复审背景**: Codex Round 8 独立评审（PR #234 issue comment `7904232040`）在 HEAD `5b930155335134dded832bfad628cd88095fa46a` 确认 `heydeer[bot]` 5 条 finding 中 4 条关闭、0 P0 / 1 P1 / 0 P2；唯一阻断为 R8-P1-01：Gate1 冻结记录使用 OPEN PR 上的 `approved_base_revision`（40-hex 提交 OID），而仓库标准 `loopx-flow merge` 固定执行 `gh pr merge --squash --delete-branch`，squash 后 fresh clone 无法解析该 pre-squash 提交，strict selector 将按契约自身要求报 `SLICE_ANCHOR_UNVERIFIED` 并阻断 S0–S6 live 守卫。
- **验证执行提交**: `9773eddecac47c3d392a16375d52887f9eea4d86` — `fix(spec): make Gate1 frozen anchor binding squash-merge safe`（干净工作树）；R9 内容修复修改 14 个 docs/specs Markdown（+48/-47，不含本证据文件），只关闭 R8-P1-01，未改变 5 条 heydeer[bot] closures 或 R1–R7 不变量，零生产代码/测试/检查器/包元数据变更。
- **Squash-safe 机制（统一口径）**: Gate1 冻结时由授权人/CI 在合并前将 `approved_base_revision=P` 推送到持久不可变 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>`（策略禁用该命名空间时回退等价 annotated tag `refs/tags/loopx-contract-freezes/<feature>/<approved-base-revision>`，peel 后 commit OID 必须等于 `P`）并核验远端 ref 解析 OID 精确等于 `P` 后才完成冻结记录；每个 ref 不可移动/删除/复用，`loopx-flow merge` 的 squash 与 `--delete-branch` 只删 PR 分支、不删持久 ref，冻结记录与 `approved_base_revision` 合入后保持不变且不改为 squash commit，仅授权 Spec 修订 PR 重过 Gate1 生成新 OID/新 ref 并保留旧 ref。strict selector 只从可信 Gate1 冻结记录/gate metadata 取得 `approved_base_revision`/`frozenAnchorDigests`；fresh clone 本地无该 ref/对象时按确定 ref 从 `origin` 显式 fetch 并核验远端/advertised/peeled OID=`P`（主 ref 与 fallback tag 同时存在时二者均须解析/peel 为 `P`），仅从 `P` 的 Git tree 读取主契约 marker/主契约/七锚点 bytes 并逐路径校验 SHA256=`frozenAnchorDigests`；缺失、非 40-hex、ref/tag 缺失或指向非 `P`、fetch 失败、对象不可用、marker/摘要不符均 `SLICE_ANCHOR_UNVERIFIED` fail-closed，禁止以 PR 分支、本地偶然对象或工作树代替持久来源。实现 PR 不可变锁按受保护路径存在性与 bytes SHA256（不依赖 `git diff approvedBaseRevision...HEAD`、merge-base 或 approved commit 为 squash 后 main 祖先）拒绝修改/新增/删除/改名任何 `00`–`04` 或 `slices/*-contract.md` 并报 `SLICE_ANCHOR_MODIFIED` 非零，即使 `contract_sha` 未变。S0 AC/Scope/Verification 与主契约 §4.3/§6.4 回归矩阵新增强制 **fresh-clone post-squash S0 回归**：隔离临时 Git 仓库模拟 Gate1 冻结→`gh pr merge --squash --delete-branch` 生成 `main` squash commit `S` 并删 PR 分支→以 `git clone --no-local`/`file://` 等强制经 upload-pack 的远端传输方式（禁止本地硬链接/共享对象）fresh clone `main`，先断言无 `P` 对象，再证明 selector 按确定 ref 自动 fetch/核验 `P` 与摘要后 frozen 主契约/S0–S6 锚点可解析且 live `pr create --write-scope`/`pre-review --l0-only --json`/`todo claim/done`/`check` 通过、不报 `SLICE_ANCHOR_UNVERIFIED`；未发布持久 ref（即使 PR 分支/本地对象可达）、ref/tag 缺失或指向非 `P`/fetch 失败、对象不可达、摘要篡改/不符均 fail-closed，squash 后自改冻结锚点仍 `SLICE_ANCHOR_MODIFIED`，Spec 修订生成新 OID/新 ref 且旧 ref 原 OID 保留可恢复，含 annotated tag fallback 子用例。
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后形成，回填后在最终 HEAD 上复跑校验的实际结果记录于 PR #234 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `9773edd`）**:
  - `04-contract.md`: `88a5507032e894144ea7413514d499570dfe0c27449e8b1798099df612f22513`
  - `slices/S0-contract.md`: `59cb7080bff238e94272290c5770717524ca7b8915ebdd4e2d431134793ad1b3`
  - `slices/S1-contract.md`: `6e7d4dcb0f382f43d62e73ff4daa00fc12866b5ed2d365ecdd53f6ca8f8f45c2`
  - `slices/S2-contract.md`: `55d3464ae0714861eed8f9aa45fd0602a40f147205a36a466dc7f83c5736b8a6`
  - `slices/S3-contract.md`: `c563c50a5c40fb78645b6d4dd53edf3e8cb0967c27a22badc0be4e92da9240c7`
  - `slices/S4-contract.md`: `de797c8504ad93a0f7df9589c1ed476f63bccc1ad9930025c7aa4cbbc15a4157`
  - `slices/S5-contract.md`: `65b04d7502fc56a5b347655244085400650f2a16d529457a7fd5377bef973b9e`
  - `slices/S6-contract.md`: `2b529cce26c4e1a42286b5419a9383583e6421d15362cbbfe5fd2c75e8fc3b05`
- **工作树状态（验证时及回填前）**: `git status --porcelain` 无输出（clean）。

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；`scope` 为 17 个 docs/specs Markdown 文件；`adr_metadata` pass（detail `2 个 ADR`）、`cross_refs` pass、`markdown` pass（含表格列数一致/围栏/注释合规）；`errors:[]` |
| 2 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`allowed_write_scopes` 恰为 17 个 Phase 0 文档范围 token、`errors:[]` |
| 3 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=0..6） | 0 | 七个锚点全部 `ok:true`、`errors:[]`，`allowed_write_scopes` 数量保持 S0=9、S1=13、S2=12、S3=52、S4=33、S5=31、S6=27 |
| 4 | `node lib/contract-spec.js write-scopes --contract .../04-contract.md` 及逐锚点 `.../slices/Sn-contract.md` | 0 | 主契约 17 行；七锚点 9、13、12、52、33、31、27 行，且与各 `verify` 的 `allowed_write_scopes` 逐项同序一致 |
| 5 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 17 token>` | 0 | 正例 exit 0、`ok:true`、`violations:[]` |
| 6 | `node lib/write-scope-guard.js check-subset --contract .../slices/Sn-contract.md --slice-scopes <锚点自身 token>`（n=0..6） | 0 | 七锚点正例全部 exit 0、`ok:true` |
| 7 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 token 叠加负例>` | 1 | `lib/paths.js` 与 `docs/adr/ADR-003*9-x.md` 两个负例均 exit 1、`ok:false`、`violations` 各 1 |
| 8 | `node lib/write-scope-guard.js check-subset --contract .../slices/Si-contract.md --slice-scopes <Si 与 Sj 并集>`（全部有序 `i ≠ j`） | 1 | 全部 42/42 有序跨片组合 exit 1、`ok:false` |
| 9 | 解析主契约与 S0–S6 锚点 `Allowed Write Scope` 计算集合交集与共享表核对 | 0 | 全部 21/21 无序切片对均含 `slimming-baseline.json`；额外共享仅 `S0∩S3`=`lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`、`S0∩S4`=`lib/workflows/pr.js`+`lib/workflows/review.js`、`S0∩S5`=`lib/workflows/check.js`、主契约∩S6=`05-evidence.md`；与 §6.2 逐项一致 |
| 10 | `npm run lint` | 0 | 12/12 检查 PASS（Shell/JS AST/可执行入口/工件卫生/跟踪面凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard` 与 `[L0-ratchet] 精简棘轮 PASS`；`[✓] Lint verification passed (869 ms)`；共享工作区既有分支清理 WARN 非本 PR 阻断 |
| 11 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 12 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 13 | `npm run build` | 0 | `gate-build.sh`：`Build verification passed.`（产物权限与 CLI 入口健康度 100% 确认） |
| 14 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js tests/unit/adr-0030-m3-multi-pr-topic.test.js` | 0 | 8 个相关单测文件（含 ADR 0030 `billing`/`slice-b` legacy 多 PR 回归）：TAP tests 99、suites 21、pass 99、fail 0、cancelled 0、skipped 0、todo 0；duration_ms 24878.670916 |
| 15 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`、`affected:[]`、`violations:[]`、`skipped_l0:[]`；9 项 L0 全部 `ok:true`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard） |
| 16 | `git diff --name-only origin/main...HEAD` | 0 | 恰 17 个 docs/specs Markdown：Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点 |
| 17 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 18 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 与 `shasum -a 256 specs/features/thin-shell-capability-adapter/slices/S*-contract.md` | 0 | 主契约与七锚点 SHA256 见本节上方列表 |
| 19 | `git diff --check` 与 `git diff --check origin/main...HEAD` | 0 | 无尾随空白/EOF 额外空行告警 |
| 20 | `node scripts/l0-ratchet.js` | 0 | `[✓] 精简棘轮 PASS（逐模块只降不升 + shortcut 未到期 + 本地 Git 事实）`；R9 未修改 `slimming-baseline.json` |

### 3.1 R9 / R8-P1-01 闭环表（Codex Round 8 独立评审 comment `7904232040`）

| Finding | 位置/等级 | 原问题与复现 | R9 规范修复 | 同步文档与验证 |
|---|---|---|---|---|
| R8-P1-01 | `04-contract.md:137,188,193` 等 / P1 阻断 | Gate1 在 OPEN PR 干净 HEAD 取 `spec_commit`（pre-squash commit），`loopx-flow merge` 固定 `gh pr merge --squash --delete-branch`；squash 合入后 fresh clone 仅含 `origin/main` squash 历史，旧契约要求 selector 只从 `approvedBaseRevision` 树读取冻结主契约/锚点，因此必然 `SLICE_ANCHOR_UNVERIFIED`，阻断 S0–S6 live 守卫。 | 采用持久不可变 freeze refs/tags 绑定（与 §7.5 attempt-scoped 退役 refs 同语义）：Gate1 冻结时由授权人/CI 合并前把 `P` 推送至 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>`（或等价 annotated tag fallback，peel 后 commit=`P`）并核验远端 ref OID 才完成冻结；每个 ref 不可移动/删除/复用，squash+`--delete-branch` 后冻结记录与 `approved_base_revision` 保持不变、不改为 squash commit，仅授权 Spec 修订重过 Gate1 生成新 OID/新 ref 且旧 ref 保留。strict selector 只从可信 Gate1 冻结记录/gate metadata 取 `P`/`frozenAnchorDigests`，fresh clone 本地无 ref/对象时按确定 ref 从 `origin` 显式 fetch 并核验远端/peel OID=`P`（主 ref 与 fallback 同时存在须一致），仅从 `P` tree 读取并校验 marker/摘要；缺失/非 40-hex/ref/tag 缺失或指向非 `P`/fetch 失败/对象不可用/marker 或摘要不符均 `SLICE_ANCHOR_UNVERIFIED` fail-closed，禁止用 PR 分支/本地偶然对象/工作树代替。不可变锁按受保护路径存在性与 bytes SHA256 比较（不依赖 `git diff approvedBaseRevision...HEAD`、merge-base 或 approved commit 为 squash 后 main 祖先），拒绝实现 PR 修改/新增/删除/改名任何 `00`–`04` 或 `slices/*-contract.md` 并报 `SLICE_ANCHOR_MODIFIED` 非零（即使 `contract_sha` 未变）。S0 AC/Scope/Verification 与 §4.3/§6.4 回归矩阵强制新增 fresh-clone post-squash S0 回归（Gate1 冻结→squash+delete-branch→强制 upload-pack 远端传输 fresh clone `main`→selector 自动 fetch+核验后 live `pr create --write-scope`/`pre-review --l0-only --json`/`todo claim/done`/`check` 通过；未持久化/ref 缺失或指向非 `P`/对象不可达/摘要篡改 fail-closed；含 annotated tag fallback、squash 后自改锚点仍 `SLICE_ANCHOR_MODIFIED`、Spec 修订旧 ref 保留）。 | `04-contract.md` 顶部摘要、`AC-P0-2`、§4.2/§4.3 S0、§5 Gate1 冻结、§6 引言/§6.4 选择器/opt-in/strict/live 接线/回归矩阵、§9 第 11 条、§10 Gate1/S0 checklist；`slices/S0-contract.md` AC-S0-ANCHOR/Scope/Verification 含 fresh-clone post-squash 必测项；`slices/S1`–`S5` 锚点；ADR 0038 D2/D5；Design §14.7；根 PRD `REQ-THIN-SHELL-1`；`00-INDEX`/`01-decisions`/`02-prd`/`03-stories`。5 条 heydeer[bot] closures（ADR0030 legacy、单一有效开关、相对 import cleanup、attempt-scoped 退役 refs）与 R1–R7 不变量保持；本表下方历史 R8 闭环表保留审计。验证结果见上方 §3 表与 §8。 |

### 3.2 历史 R8 本地验证记录（已被 R9 取代；保留审计历史）

- **验证执行提交**: `8e0342059b5ba0196a81baf97a29aa5e257fa351` — `fix(spec): close all five heydeer R8 review findings`（干净工作树）；R8 内容修复修改 15 个 docs/specs Markdown（+142/-131，不含本证据文件），逐项关闭外部评审 `heydeer[bot]` 在 PR #234 Review #6434741048 的 5 条 finding。
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后形成，回填后在最终 HEAD 上复跑校验的实际结果记录于 PR #234 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `8e03420`）**:
  - `04-contract.md`: `486454ba84c3bba8e9498b526cd905e7475acbd9eac70ca6e173444f01baf704`
  - `slices/S0-contract.md`: `351d3e89a8be76a9c2cc80996b66a9ee217501fe61c9e3dd1f7c7e73edc7df74`
  - `slices/S1-contract.md`: `a0922db8ed8eaa9031445d5d139ba9b52a9f0697ee5dd580826af12f4ebd2195`
  - `slices/S2-contract.md`: `5e35897bcd44bba48d155c96fecf537404b1a6e9eb0b1827dfa7c55f165fb6cd`
  - `slices/S3-contract.md`: `81a2b235874710e592f7970ff7f5e87fef88bc5774c5dc96f2467b5327f2608a`
  - `slices/S4-contract.md`: `d8265f4fad636e75b728eb52ba840eaff833a1d6a065587f42b1592072db2bbf`
  - `slices/S5-contract.md`: `5ddd53b028be2e6904dd781e38dacc6ed12dbabd48646a6f3fc36a1a4ac46649`
  - `slices/S6-contract.md`: `2b529cce26c4e1a42286b5419a9383583e6421d15362cbbfe5fd2c75e8fc3b05`
- **工作树状态（验证时及回填前）**: `git status --porcelain` 无输出（clean）。

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；`scope` 为 17 个 docs/specs Markdown 文件；`adr_metadata` pass（detail `2 个 ADR`）、`cross_refs` pass、`markdown` pass（含表格列数一致/围栏/注释合规）；`errors:[]` |
| 2 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`allowed_write_scopes` 恰为 17 个 Phase 0 文档范围 token、`errors:[]` |
| 3 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=0..6） | 0 | 七个锚点全部 `ok:true`、`errors:[]`，`allowed_write_scopes` 数量保持 S0=9、S1=13、S2=12、S3=52、S4=33、S5=31、S6=27 |
| 4 | `node lib/contract-spec.js write-scopes --contract .../04-contract.md` 及逐锚点 `.../slices/Sn-contract.md` | 0 | 主契约 17 行；七锚点 9、13、12、52、33、31、27 行，且与各 `verify` 的 `allowed_write_scopes` 逐项同序一致 |
| 5 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 17 token>` | 0 | 正例 exit 0、`ok:true`、`violations:[]` |
| 6 | `node lib/write-scope-guard.js check-subset --contract .../slices/Sn-contract.md --slice-scopes <锚点自身 token>`（n=0..6） | 0 | 七锚点正例全部 exit 0、`ok:true` |
| 7 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 token 叠加负例>` | 1 | `lib/paths.js` 与 `docs/adr/ADR-003*9-x.md` 两个负例均 exit 1、`ok:false`、`violations` 各 1 |
| 8 | `node lib/write-scope-guard.js check-subset --contract .../slices/Si-contract.md --slice-scopes <Si 与 Sj 并集>`（全部有序 `i ≠ j`） | 1 | 全部 42/42 有序跨片组合 exit 1、`ok:false` |
| 9 | 解析主契约与 S0–S6 锚点 `Allowed Write Scope` 计算集合交集与共享表核对 | 0 | 全部 21/21 无序切片对均含 `slimming-baseline.json`；额外共享仅 `S0∩S3`=`lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`、`S0∩S4`=`lib/workflows/pr.js`+`lib/workflows/review.js`、`S0∩S5`=`lib/workflows/check.js`、主契约∩S6=`05-evidence.md`；与 §6.2 逐项一致 |
| 10 | `npm run lint` | 0 | 12/12 检查 PASS（Shell/JS AST/可执行入口/工件卫生/跟踪面凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard` 与 `[L0-ratchet] 精简棘轮 PASS`；`[✓] Lint verification passed (864 ms)`；共享工作区既有分支清理 WARN 非本 PR 阻断 |
| 11 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 12 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 13 | `npm run build` | 0 | `gate-build.sh`：`Build verification passed.`（产物权限与 CLI 入口健康度 100% 确认） |
| 14 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js tests/unit/adr-0030-m3-multi-pr-topic.test.js` | 0 | 8 个相关单测文件（含 ADR 0030 `billing`/`slice-b` legacy 多 PR 回归）：TAP tests 99、suites 21、pass 99、fail 0、cancelled 0、skipped 0、todo 0；duration_ms 27367.731459 |
| 15 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`、`affected:[]`、`violations:[]`、`skipped_l0:[]`；9 项 L0 全部 `ok:true`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard） |
| 16 | `git diff --name-only origin/main...HEAD` | 0 | 恰 17 个 docs/specs Markdown：Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点 |
| 17 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 18 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 与 `shasum -a 256 specs/features/thin-shell-capability-adapter/slices/S*-contract.md` | 0 | 主契约与七锚点 SHA256 见本节上方列表 |
| 19 | `git diff --check` 与 `git diff --check origin/main...HEAD` | 0 | 无尾随空白/EOF 额外空行告警 |
| 20 | `node scripts/l0-ratchet.js` | 0 | `[✓] 精简棘轮 PASS（逐模块只降不升 + shortcut 未到期 + 本地 Git 事实）`；R8 未修改 `slimming-baseline.json` |

#### 3.2.1 历史 R8 / heydeer[bot] 5 条 finding 闭环表（Review #6434741048）

| Comment | 位置/等级 | 原 finding | R8 规范修复 | 同步文档与验证 |
|---|---|---|---|---|
| `4996885742` | `04-contract.md:191` / High Security | 切片分支可自改自身锚点扩大写范围而不改 `contract_sha`；旧不可变检查仅覆盖 feature 根 `01`–`04`，selector 不验 anchor digest/批准基线 | 仅对主契约顶部逐字节精确 marker `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->` 的显式 opt-in Feature 启用 strict 模式；selector 只从可信 Gate1 冻结记录/gate metadata 的 40-hex `approved_base_revision` 与 `frozenAnchorDigests` 校验并读取冻结 Git tree，缺失/非法基线、对象不可用、marker 或摘要不符均 `SLICE_ANCHOR_UNVERIFIED` fail-closed；`lib/workflows/pr.js` 不可变锁对 strict 实现 PR 拒绝修改/新增/删除/改名任何 `00-`–`04-*` 与任意 `slices/*-contract.md`（含自身/其它锚点）并报 `SLICE_ANCHOR_MODIFIED` 非零，即使 `contract_sha` 未变；仅另行授权并重过 Gate1、更新冻结记录的 Spec 修订 PR 例外；S0 live 调用链全部经同一 selector | `04-contract.md` §2/§4.1/§4.3/§5/§6.4/§8.2/§9/§10、ADR 0038 D2/D5、Design §14.7、PRD `REQ-THIN-SHELL-1`、`00`–`03`、S0–S6 锚点；矩阵覆盖冻结摘要篡改、自改锚点/新增删除改名与缺失非法基线负例 |
| `4996885737` | `04-contract.md:191` / High Correctness | 共享 selector 强制所有切片 ID 为 `S0`–`S6` 并要求独立 anchor，破坏既有 ADR 0030 `billing`/`slice-a`/`slice-b` 行为 | 新绑定策略仅限显式 marker opt-in Feature；legacy 无 marker Feature（含 ADR 0030 `billing`）选主契约（`source:"legacy_main"`、`strictScope:false`、`approvedBaseRevision:null`、`anchorDigest:null`），允许任意非空 slice ID、不要求独立 anchor/新基线摘要，保留现有 `prRole === "slice"` + base 已有 `04-contract.md` 时拒绝 `^specs/features/${feature}/0[1-4]-.*\.md$` 行为；opt-in Feature 缺 anchor/非法 anchor 仍 `SLICE_CONTRACT_MISSING`/`SLICE_CONTRACT_INVALID` fail-closed 永不回退 | `04-contract.md` §4.1/§4.3/§6.4、ADR/Design/PRD/`00`–`03`、S0–S6 锚点；回归明确要求并实际运行 `tests/unit/adr-0030-m3-multi-pr-topic.test.js`（含 `pr create billing --slice slice-b --role slice --covers-ac AC-2 --write-scope lib/billing-b/**` 成功），8 文件 99/99 pass |
| `4996885748` | `04-contract.md:229` / Medium Correctness | 未确认目标行用 `enabled_by_default: true 且未显式禁用，或 switch.default: enabled` 析取，显式禁用覆盖 default enabled 时仍可能为真；§7.2 适用规则排除未确认目标 | 定义 §7.2 单一有效开关：显式 operator override `true`/`enabled` 归一开启、`false`/`disabled` 归一关闭且始终优先于 `enabled_by_default`/`switch.default`；无显式 override 严格取 `switch.default`，不得仅凭 `enabled_by_default: true` 推断开启；`enabled_by_default` 必须为布尔且严格等于 `(switch.default === "enabled")`，缺失/类型错误/枚举外/不一致 validator fail-closed；统一适用于 §7.0 明确缺失、目标协议 `not_declared`、未确认目标（`capability_id:null`、`protocols:[]`、`must_be_declared:true`）三类 absence 行，不覆盖 native 优先/原生 blocked | `04-contract.md` §2 AC-S2-2、§4.3、§7.0、§7.2、§8.2、§9、§10、ADR 0038、Design §14.2/§14.3/§14.4、根 PRD、`00`–`03`、S2/S6 锚点；测试矩阵含 default enabled + 显式禁用 + pass→blocked/WARN、default disabled + 显式启用 + pass→polyfill、未确认目标同矩阵与一致性/非法 fail-closed 负例 |
| `4996885754` | `04-contract.md` §7.5 / Medium Correctness | 现有字面引用 cleanup 白名单拒绝 caller 使用 `require('../polyfills/write-scope')` 等相对路径的必要清理 | §7.5 D `M` 白名单扩展为直接字面引用及可静态解析模块说明符：静态 `import`/`export ... from`、字面动态 `import()`、CommonJS `require()`/`require.resolve()`；相对说明符按 caller 文件目录 POSIX 规范化且不得逃出 repo root，仓根相对按 repo root 规范化；解析候选在 R 树命中 exact path、追加 `.js`/`.cjs`/`.mjs`/`.json` 或目录 `index.js` 的 path，且命中该 polyfill `expected_delete_set`/manifest/polyfill 目录才有效；非字面动态说明符或解析到删除集外不算；仍仅允许移除或改指既有 native/shared 模块，禁止新增实现/文件/shim/第二实现/新 polyfill 引用，禁止 D 修改 `05-evidence.md`/ADR/Design/锚点外路径 | `04-contract.md` §2/§4.3/§7.5/§8.2/§9/§10、ADR D2、Design §14.3/§14.7、根 PRD、`00`–`03`、S3/S4/S5/S6 锚点；矩阵覆盖子目录 caller 相对路径、仓根相对、解析命中与删除集外/逃出 repo root/非字面拒绝正负例 |
| `4996885761` | `04-contract.md:441` / Medium Reliability | 固定 `refs/loopx/retirements/<polyfill-id>/` 命名在首次 B/R/D/E 发布后不能复用，修订 retirement PR 或 base update 无法满足审计协议；annotated-tag fallback 同样固定命名 | 引入 attempt-scoped 不可变命名空间 `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 与等价 tag fallback `refs/tags/loopx-retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}`，`<attempt-id>` 固定为该 attempt 的 E commit 全 40-hex 小写 OID；每个 attempt refs 一经创建不可移动/删除/复用；修订 retirement PR（新 D/E 或 base update 重建四提交且保持 `S^{tree} == E^{tree}`）必须生成新 E OID 即新 namespace，旧 attempt refs 原 OID 保持可独立恢复；E 验证回执不回写自身 E hash/attempt-id；selected attempt 只记录在外部 PR 与机器可读 `wf_polyfill_post_merge_audit_v0`（`attempt_id` selected 且=`pr_head_commit`=E OID、`original_refs` 为 selected B/R/D/E ref 映射、可选只读 `prior_attempt_refs`）；fresh clone 按 selected attempt fetch refs 恢复重验，旧 attempt 不得替代 selected；缺失/不可恢复时输出 `post_merge_reproducible:false`/`audit_scope:"pre_merge_only"` | `04-contract.md` §2/§4.3/§5/§7.5/§8.2/§9/§10、ADR D2/D5、Design §14.3/§14.7、根 PRD、`00`–`03`、S3/S4/S5/S6 锚点；矩阵覆盖修订 attempt 新 E OID/新 namespace、旧 refs 原 OID 不变可恢复、selected `attempt_id`/`original_refs` 与 `pr_head_commit` 一致、E 回执无自写 hash、缺失 refs 披露 `pre_merge_only` |

### 3.3 历史 R6 验证记录（已被 R8/R9 取代；保留审计历史）


- **验证执行提交**: `13bf5211466c7f0f134c97bac5f62b97db9f4c09` — `fix(spec): resolve R6 bounded baseline ownership finding`（干净工作树）；R6-P1-01 内容修复修改 15 个 docs/specs Markdown（+96/-96，不含本证据文件）。
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后形成，回填后在最终 HEAD 上复跑校验的实际结果记录于 PR #234 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `13bf521`）**:
  - `04-contract.md`: `db25b18fc1303d28cda2aadc4ee300d188f3f3eb3643c62858a88b36a61f9e6e`
  - `slices/S0-contract.md`: `fcdcbac16bc39e3083247c1552135e7ec6ec10a21666d230d3a9e5f4c12fccd2`
  - `slices/S1-contract.md`: `95f0a24f3b54a05ee2c0f98c53a66fc2fcf509970c90c2412de228f03ccc1932`
  - `slices/S2-contract.md`: `d4796669d14d29618ff5e54805267cb2e98c81c00bd13cad18ccb04a9eb008e5`
  - `slices/S3-contract.md`: `3dd07d1d3f550be44a0c470c88125f73d0bdd08becd3e3fc36f23b6f892c5ed2`
  - `slices/S4-contract.md`: `f64d42786f2a5a419ba4c749d2878d4c392cfdfef4f02c10d0113f25c052aa3e`
  - `slices/S5-contract.md`: `f18f85a7110f07bcf318c8638f888d007c1595c2c754ea6e47da427f28c4bd6a`
  - `slices/S6-contract.md`: `6fad2f8f634cae7599345c288574e757b1afe42fffbfab6a0382e9dff94772c1`
- **工作树状态（验证时及回填前）**: `git status --porcelain` 无输出（clean）。

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；`scope` 为 17 个 docs/specs Markdown 文件（Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点）；checks：`adr_metadata` pass（detail `2 个 ADR`，口径为变更路径中 `docs/adr/` 下 2 个文件：新增 Proposed ADR 文件与 `docs/adr/README.md`；既有未变更 ADR 不计入）、`cross_refs` pass、`markdown` pass（含 4.3/6.1 表格列数一致）；`errors:[]` |
| 2 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`goal_id:""`、识别 `Story-S1`..`Story-S6`、`zero_story:false`、`allowed_write_scopes_declared:true`、`allowed_write_scopes` 恰为 17 个 Phase 0 文档范围 token（16 个精确文档路径 + 1 个受限 ADR 文件名模式 token `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`；无目录级/`**` 宽通配、非 S1–S6 并集）、`errors:[]` |
| 3 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=0..6） | 0 | 七个锚点全部 `ok:true`、`errors:[]`，`allowed_write_scopes` 数量分别为 S0=9、S1=13、S2=12、S3=52、S4=33、S5=31、S6=27 |
| 4 | `node lib/contract-spec.js write-scopes --contract .../04-contract.md` 及逐锚点 `.../slices/Sn-contract.md` | 0 | 主契约输出 17 行；七锚点输出行数分别 9、13、12、52、33、31、27；主契约与七锚点均与 §6.1 对应行及锚点文件逐 token 同序一致（S0–S6 均含 `slimming-baseline.json`） |
| 5 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 17 token>` | 0 | 正例 exit 0、`ok:true`、`violations:[]`（受限 ADR 模式精确覆盖实际 Proposed ADR 文件） |
| 6 | `node lib/write-scope-guard.js check-subset --contract .../slices/Sn-contract.md --slice-scopes <锚点自身 token>`（n=0..6） | 0 | S0=9、S1=13、S2=12、S3=52、S4=33、S5=31、S6=27 全部正例 exit 0、`ok:true`、`violations:[]` |
| 7 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 token 叠加负例>` | 1 | `lib/paths.js` 叠加负例 exit 1；`docs/adr/ADR-003*9-x.md` 同后缀 ADR 负例 exit 1；均为 `ok:false` 且有 `violations` |
| 8 | `node lib/write-scope-guard.js check-subset --contract .../slices/Si-contract.md --slice-scopes <Si 锚点 token 与 Sj 锚点 token 并集>`（全部有序 `i ≠ j`） | 1 | 七锚点全部 42/42 有序跨片组合 exit 1、`ok:false`（含共享 `slimming-baseline.json` 的切片对仍拒绝并集声明；共享 token 不授权跨片合并声明） |
| 9 | 解析主契约与 S0–S6 锚点 `Allowed Write Scope` 计算集合交集与共享表核对 | 0 | 主契约 17 token；S0 9、S1 13、S2 12、S3 52、S4 33、S5 31、S6 27；全部 21/21 个无序切片对（42/42 有序）共享 `slimming-baseline.json`；额外交集仅 `S0∩S3`=`lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`、`S0∩S4`=`lib/workflows/pr.js`+`lib/workflows/review.js`、`S0∩S5`=`lib/workflows/check.js`、主契约∩S6=`05-evidence.md`；其余切片对无交集；与 §6.2 共享表逐项一致 |
| 10 | 当前 `check-branch` 隐式 allowlist 现状观察（非 S0 后门禁） | 0 | 在未实现严格模式的当前运行时，`node lib/write-scope-guard.js check-branch --feature thin-shell-capability-adapter --contract .../slices/S3-contract.md` 对 changedPaths=`04-contract.md`、`05-evidence.md`、`slices/S6-contract.md` 及 `04-contract.md`+PRD+Design 组合均 exit 0、`ok:true`；证实 R5-P1-01 观察在生产代码未变的 `13bf521` 上仍成立；Phase 0 不改生产代码，S0 必须按 §6.4 实现严格模式并在临时仓把上述负例转为 exit 1 |
| 11 | `npm run lint` | 0 | 12/12 检查 PASS（Shell/JS AST/可执行入口/工件卫生/跟踪面凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard` 与 `[L0-ratchet] 精简棘轮 PASS`；`[✓] Lint verification passed (633 ms)`；输出含共享工作区既有本地分支清理 WARN（非本 PR 阻断） |
| 12 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 13 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 14 | `npm run build` | 0 | `gate-build.sh`：`Build verification passed.`（产物权限与 CLI 入口健康度 100% 确认） |
| 15 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js` | 0 | TAP：tests 95、suites 21、pass 95、fail 0、cancelled 0、skipped 0、todo 0；duration_ms 17711.051084 |
| 16 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`；L0 9 个检查项全部 `ok:true` 且 `violations:[]`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard）；`affected:[]`、`skipped_l0:[]` |
| 17 | `git diff --name-only origin/main...HEAD` | 0 | 恰 17 个 docs/specs Markdown：Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S0`–`S6` 七锚点 |
| 18 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 19 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 与 `shasum -a 256 specs/features/thin-shell-capability-adapter/slices/S*-contract.md` | 0 | 主契约与七锚点 SHA256 见本节上方列表 |
| 20 | `git diff --check` 与 `git diff --check origin/main...HEAD` | 0 | 无尾随空白/EOF 额外空行告警 |
| 21 | `node scripts/l0-ratchet.js` | 0 | `[✓] 精简棘轮 PASS（逐模块只降不升 + shortcut 未到期 + 本地 Git 事实）`；Phase 0 未修改 `slimming-baseline.json` |
| 22 | 临时副本探针 P1（S0 既有模块增长）：追加 `void 0;` 到 `lib/write-scope-guard.js` 后运行 `node scripts/l0-ratchet.js --root <probe>`；再精确更新该行并复跑 | 1 → 0 | 初次 exit 1：`lib/write-scope-guard.js 代码行 372 > 基线 371（+1）`、`顶层节点 7 > 基线 6（+1）`、`精简棘轮未通过（2 项）`；原行 `{"lines":371,"top_level":6,"functions":26}` 按实测精确改为 `{"lines":372,"top_level":7,"functions":26}` 后 exit 0 PASS |
| 23 | 临时副本探针 P2（S6 新 pack 工具模块）：新建 2 行 `lib/packs/loopx-workflow/tools/prove-surface.js` 后运行 `node scripts/l0-ratchet.js --root <probe>` 与 `--update`；再手工登记实测行并复跑 | 1 / 1 → 0 | 初次 exit 1：`新增生产模块未登记基线: lib/packs/loopx-workflow/tools/prove-surface.js（运行 node scripts/l0-ratchet.js --update）`；`--update` 仍 exit 1 且该模块未自动登记（`AUTO_REGISTERED_AFTER_UPDATE false`）；手工登记 `{"lines":2,"top_level":2,"functions":0}` 后 exit 0 PASS |
| 24 | 临时副本探针 P3（无关既有行无依据抬升）：仅将 `lib/paths.js` 基线 `lines` 从 `502` 增至 `512`（代码不变）后运行 `node scripts/l0-ratchet.js --root <probe>` | 0 | `[✓] 精简棘轮 PASS`；证实当前 ratchet 只比较当前指标与基线、不能识别跨片/无关行篡改或无依据抬升，故 §4.2 明确切片 diff 审计/回归/PR 审查须以非零退出阻断越界改行与无依据阈值上调，不得仅以 ratchet exit 0 代替归属/依据审查 |

### 3.4 历史说明与解释（R5/R6 记录；现行规则以 R9/主契约 §5/§6.4/§7.2/§7.5 为准）

- **严格切片范围模式（R5-P1-01；R8 扩展为 opt-in strict + legacy 兼容 + 冻结基线校验 + 冻结锚点不可变锁）**: 当前基线 `lib/write-scope-guard.js` 的 `buildCheckVerdict` 仍无条件追加 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由契约文本具体 `ADR-NNNN` token 派生的 ADR 文件，以及 changedPaths 含 `04-contract.md` 时的 PRD/Design；Phase 0 不改生产代码，故不把当前 `check-branch` 行为声称为严格模式已实现。现行契约 §6.4 与 S0 锚点要求 S0 在 `lib/write-scope-guard.js` 增加严格参数/入口（`check-branch --strict-scope` 同步可用）：仅主契约顶部逐字节精确声明 `<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->` 的显式 opt-in Feature 在可信 Gate1 `approved_base_revision`/`frozenAnchorDigests` 校验后从冻结 Git tree 选择 `S0`–`S6` 锚点并禁用全部隐式 allowlist，仅接受选中锚点显式 token 与经子集校验的显式 `sliceScopes`；实现 PR 修改冻结 `00`–`04` 或任意 `slices/*-contract.md`（含自身锚点）报 `SLICE_ANCHOR_MODIFIED` 非零（即使 `contract_sha` 未变），缺失/非法/不可解析基线、非 40-hex、对象不可用、marker 或摘要不符报 `SLICE_ANCHOR_UNVERIFIED` fail-closed，anchor 缺失/非法报 `SLICE_CONTRACT_MISSING`/`SLICE_CONTRACT_INVALID` 永不回退；无 marker legacy Feature（含 ADR 0030 `billing` 的 `slice-a`/`slice-b`）保留主契约、任意非空切片 ID 与既有 `0[1-4]` 检查；真实临时仓回归覆盖 strict S3 合法路径 exit 0、改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/`slices/S6-contract.md`/自改锚点 exit 1、legacy ADR0030 正例与无人工 `check-subset` 替代。现有未实现严格模式的 `check-branch` 负例观察见历史 R6 表。

- **切片有界基线写权（R6-P1-01，完整关闭 R5-P1-02）**: 依据 `scripts/l0-ratchet.js:L186-L211` 的真实规则（§2 与 §3 探针 P1/P2/P3）与 `scripts/lint-runner.js:L326-L331` 在 lint 中执行棘轮的事实，统一修正此前“不得提高任何既有阈值/S0–S5 有限写权/S6 仅校正 S0–S5”造成的 S0 既有模块增长与 S6 新 pack 工具登记不可执行矛盾：S0–S6 每个切片仅可处理自身 `Allowed Write Scope` 内实际新增/修改/删除生产模块的 `slimming-baseline.json` 精确行——① 新增生产模块须手工登记实测 `lines`/`top_level`/`functions`（不设余量；因 `--update` 在未登记违规下 exit 1 且不自动登记），如 S0 新 `lib/contract-binding.js`、S3 迁入的 3 个 pack 工具、S6 迁入的 `lib/packs/loopx-workflow/tools/{prove-surface.js,prove-freshness.js,blind-review.js,branch-protection.js,setup-branch-protection.sh}`；② 合同所需实现实际改动自身既有模块时按精确实测值调整并在 PR 正文与证据列出模块、指标前后值与合同依据、不得设余量，如 S0 改造 `lib/write-scope-guard.js` 与 `lib/workflows/{pr,pre-review-check,todo,check,review}.js`、S6 改造 `lib/workflows/core.js` 及迁移旧工具/薄委托路径；共享接线文件仅由当片按 §6.2 有序写权合法修改时调整其行且不得回退 S0 严格模式；③ 删除/缩小自有模块时删除过期行或下调指标。禁止改本片锚点外/他片专属模块行或本片未实际改动的行，禁止无依据抬高无关既有阈值、弱化守卫/豁免或修改 ratchet 规则/基线版本/wave 语义。D 提交的 baseline 权限仍严格限定为删除/下调自有已删除/缩小模块行（不新增/不上调）。每次编辑后运行 `node scripts/l0-ratchet.js` 并审计 `git diff` 基线行归属；探针 P3 证明 ratchet exit 0 本身不能证明行归属/依据，故 §4.2 要求切片回归/PR 审查以非零退出阻断越界改行或无依据抬升，并最终以 clean tree `npm run verify` 证明通过。S6 除按同一规则登记/调整自身新 pack 工具行与旧工具/核心模块行外，在全部切片合并后做最终审计（核验全部 S0–S5 行属当时切片自身锚点内实际模块、有合同/实测依据且无越界行；异常阻断并要求所属切片修复，S6 不越权代改）。S0–S6 token 数保持 9/13/12/52/33/31/27，全部含共享 `slimming-baseline.json` token；Phase 0 未修改 `slimming-baseline.json`/`l0-ratchet.js`。

- **D 白名单锚点内收敛与 S6 角色（R5-P1-03；R8 扩展相对 import cleanup 解析）**: 退役删除提交 D 的 `M` 白名单不包含 `05-evidence.md`、`docs/adr/*.md` 或设计文档；每个 `M` 路径必须同时属于执行该退役的所属 S3/S4/S5 切片锚点 `Allowed Write Scope` 且存在于 R 树。允许的 `M` 仅为：所属锚点内 `slimming-baseline.json`（仅删除/下调指向自有已删除/修改路径的行，不新增/不上调阈值、不改其它切片行）与所属锚点内实际引用该 polyfill 的既有共享 dispatcher/caller/import-export/test cleanup——直接字面引用 `lib/polyfills/<id>/`、manifest 路径或 `LOOPX_DISABLE_POLYFILL_<ID>` 开关，或按 §7.5 可静态解析到预期删除集的静态 `import`/`export ... from`、字面动态 `import()`、`require()`/`require.resolve()` 说明符；相对说明符按 caller 文件目录 POSIX 规范化且不得逃出 repo root，仓根相对按 repo root 规范化，R 树解析候选命中 exact path、追加 `.js`/`.cjs`/`.mjs`/`.json` 或目录 `index.js` 且命中 `expected_delete_set`/manifest/polyfill 目录才有效，非字面或删除集外不算；仅允许移除或改指既有原生/共享模块，不得新增实现/文件/shim/第二实现/新引用。未知、锚点外或白名单外 `M` 一律拒绝；修改 `04-contract.md`、`05-evidence.md`、ADR、Design 或其它锚点负例均拒绝。D 退役删除与伴随清理仅由所属 S3/S4/S5 切片在各自锚点内执行，S6 不执行 D 删除、不删除 `lib/polyfills/**`，仅最终核验/汇总；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`；若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1。ADR D2、Design §14.3、PRD、`00`、`01`、`02`、`03`、`04`、S3/S4/S5/S6 锚点与 §4.3 验证矩阵已同步。

- **显式共享写范围与有序写权（R5-P2-01）**: 删除“互斥写范围”的错误表述，改为真实共享事实与 §6.2 共享表：全部七个切片共享 `slimming-baseline.json`（21/21 无序对、42/42 有序对）；`S0∩S3` 共享 `lib/write-scope-guard.js` 与 `lib/workflows/pre-review-check.js`；`S0∩S4` 共享 `lib/workflows/pr.js` 与 `lib/workflows/review.js`；`S0∩S5` 共享 `lib/workflows/check.js`；主契约与 S6 仅共享 `05-evidence.md`（Phase 0 创建、S6 最终汇总）；其余切片对除 baseline 外无交集。S0 先合并冻结接线，S3/S4/S5 后合并演进时必须保留 selector 与严格模式；共享 token 不授权跨片并集声明（42/42 有序并集负例仍 exit 1）。`04-contract.md` §4.1/§4.2/§6.2、ADR、Design、PRD、`00`–`03` 与七锚点已一致更新。

- **17 文件枚举补齐（R5-P2-02）**: `00-INDEX.md` 与 ADR D0 均明确列出 6 个胶囊文件 `00-INDEX`..`05-evidence`、7 个独立锚点 `slices/S0-contract.md`..`slices/S6-contract.md`、Proposed ADR 文件、`docs/adr/README.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`，合计 17 个 docs/specs Markdown；`04-contract.md` §4.1 的旧锚点计数也已修正为 S0 9 / S1 13 / S2 12 / S3 52 / S4 33 / S5 31 / S6 27 与 42/42 有序跨片负例，不再残留 7/12/11/51/32/30 或 30/30 旧数字。

- **受限 ADR 文件名模式 token（R4-P2-01，沿用）**: 变更 token 为 `docs/adr/ADR-003*8-thin-shell-capability-adapter.md`，`*` 位于 `003` 与尾位 `8` 之间。在仓库规范 `ADR-NNNN` 命名与同后缀范围内只匹配本 Proposed ADR 文件，负例 `docs/adr/ADR-003*9-x.md` 在 `check-subset` 实测 exit 1。它**不是**任意全路径单文件排他保证，不承诺对非规范文件名独占，也不改变 `docs-static-check.js` 仅识别 `NNNN-` 文件名的现状；未来迁移为 `NNNN-` 文件名时须随 Spec 修订与检查器对 `ADR-` 前缀精确引用支持一并调整。

- **未确认目标 A1 第 14 行（R4-P1-02，沿用；R8 修正有效开关语义）**: 权威 A1 表在 `04-contract.md` §7.0、ADR D1、Design §14.2、`01-decisions.md` D1 均为 14 行，新增“目标能力未确认”行：manifest 唯一形态 `target_native.capability_id: null` + `protocols: []` + `must_be_declared: true`；裁决按 §7.2 单一有效开关（显式 operator override `true`/`enabled` 或 `false`/`disabled` 始终优先于 `enabled_by_default`/`switch.default`；无显式覆盖严格取 `switch.default`；`enabled_by_default` 必须为布尔且严格等于 `(switch.default === "enabled")`，缺失/类型错误/枚举外/不一致 fail-closed），统一适用于明确缺失、目标协议 `not_declared` 与未确认目标三类 absence 行：有效开启且本地自检通过 → `polyfill` 并披露 `resolution.target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；显式禁用覆盖 default enabled、关闭、自检失败或未知 → 必需 `blocked`/可选 `WARN`，永不判 `native`；不覆盖原生优先/原生 blocked。P1–P10 统一映射该行，S2/S6 验证矩阵覆盖 `switch.default` × 显式 override × 自检 pass/fail/未知与未确认目标复用同矩阵，不写“默认开启”或析取歧义。

- **squash 合入安全的退役审计（R4-P2-02，沿用；R8 改为 attempt-scoped refs 与 selected audit）**: 合入前以 PR 分支对象校验 B→R→D→E 严格祖先链、回执字节/摘要、B 重算指纹、`R..D` 白名单与 D 零引用；合入前把 selected attempt 四提交推送至不可变 attempt-scoped `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}`（`<attempt-id>` 固定为该 attempt E commit 全 40-hex 小写 OID；不允许该命名空间时回退同语义 annotated tag `refs/tags/loopx-retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 并在 PR/audit 记录实际 ref 名；每个 attempt refs 创建后不得移动/删除/复用）。修订 retirement PR（新 D/E，或 base update 后重建四提交并保持 `S^{tree} == E^{tree}`）必须生成新 E OID/新 attempt namespace，旧 attempt refs 保持原 OID 不变且可独立恢复、不得替代 selected；E 验证回执不写自身 E hash/attempt-id；selected `<attempt-id>` 只记录于外部 PR 与 `wf_polyfill_post_merge_audit_v0`（`attempt_id` selected 且=`pr_head_commit`=E OID、`original_refs` 为 selected B/R/D/E ref 映射、可选只读 `prior_attempt_refs`）。squash 合入后不得在 `origin/main` 重放 R/D/E 祖先；校验可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内回执/verification 字节摘要同 E 且唯一引入 verification 路径；fresh clone 按 selected attempt fetch refs、核对 audit 后从 selected B/R/D/E 重验，旧 attempt 可独立恢复取证但不能替代 selected，缺失/不可恢复明确披露 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"`。

- **S6 唯一 Phase 0 文档例外（R4-P2-03，沿用）**: S6 锚点 Scope 与 `04-contract.md` §6.2/§5/§10、`03-stories.md` S6、ADR D5、Design §14.7 统一：`Story-S6` 仅额外允许最终证据汇总更新 `specs/features/thin-shell-capability-adapter/05-evidence.md`，其它 Phase 0 文档（`00`–`04`、`slices/S*-contract.md`）仍不授权；S1–S5 不授权任何 Phase 0 文档。S6 同时拥有 `slimming-baseline.json` 自身新 pack 工具/旧工具/核心模块行登记/调整/删除写回权，并对全部 S0–S5 行做最终审计（异常阻断并要求所属切片修复、不越权代改），但不执行 D 删除/不删除 `lib/polyfills/**`。

- **docs-static-check 口径**: 对纯文档 diff 才返回 0/1；本 Phase 0 实际 diff 全为 17 个 docs/specs Markdown，故正常进入三项核验并全部通过。`docs-static-check.js` 读取 `git show HEAD:<file>`，因此验证在提交后的 HEAD 上执行；`adr_metadata` 的 `2 个 ADR` 口径是变更路径中 `docs/adr/` 下恰好 2 个文件（新增 Proposed ADR 文件与 `docs/adr/README.md`），非把未变更既有 ADR 计入新增 ADR。

- **未运行项**: 未运行完整全量 `npm run test:unit`（全仓单测）与真实外部仓 tarball 旅程：遵守“不触碰真实/global registry 与 live `.runtime/`”边界，仅运行 7 个相关单测文件（95 tests 全通过）及 `typecheck`/`lint`/`build`；全量套件与真实 tarball 外部仓旅程按契约留给 S0–S6 在隔离环境验证并如实记录。严格模式的真实 `pr create --write-scope`/`pre-review`/`todo`/`check` 命令回归属 S0 实现与验证范围，Phase 0 仅记录当前运行时缺陷观察与 S0 冻结回归要求。

## 4. Phase 0 边界与零污染证据

- **改动文件清单（验证提交，17 个纯 docs/specs Markdown）**:
  1. `docs/adr/` 下新增的带 `ADR-` 前缀 Proposed ADR 文件（Thin Shell Capability Adapter，ADR 0038；主契约以受限模式 token 覆盖，兼容现行 Active 索引 12/12 配额与 `docs-static-check.js` 校验口径）
  2. `docs/adr/README.md`（Proposed 待决区新增 0038 行，编码 `%2D` 链接，并更新说明段落）
  3. `docs/design/loopx-workflow-design.md`（追加第 14 节 Proposed 架构契约及 §14.2/§14.3/§14.4/§14.6/§14.7 同步；含 R5 对严格模式、共享写范围、S3–S5 D owner、S6 最终汇总的更新，R6 对 S0–S6 有界 baseline 写权与 S6 自身行写回/最终审计的更新，以及 R8 对 opt-in/legacy scope、唯一有效开关、相对 import cleanup 与 attempt-scoped 退役 refs 的同步；另保留基线已有 `todo project` 表格行纯文档语法修复）
  4. `docs/prd/loopx-workflow.md`（新增 4 条 Proposed 产品要求并同步 `REQ-THIN-SHELL-1`/`REQ-CAPABILITY-NEGOTIATION-1`/`REQ-POLYFILL-CARRIER-1` 的 R5 语义、R6 有界 baseline 写权语义及 R8 唯一有效开关/相对 cleanup/attempt-scoped 退役审计语义）
  5. `specs/features/thin-shell-capability-adapter/00-INDEX.md`（17 文件与 S0–S6 七锚点显式枚举、共享写范围与严格模式/legacy/冻结锚点锁摘要）
  6. `specs/features/thin-shell-capability-adapter/01-decisions.md`
  7. `specs/features/thin-shell-capability-adapter/02-prd.md`
  8. `specs/features/thin-shell-capability-adapter/03-stories.md`
  9. `specs/features/thin-shell-capability-adapter/04-contract.md`
  10. `specs/features/thin-shell-capability-adapter/05-evidence.md`
  11. `specs/features/thin-shell-capability-adapter/slices/S0-contract.md`（新增 Pre-S1 契约绑定集成预置锚点：9 token，含 `lib/write-scope-guard.js`、`slimming-baseline.json` §4.2 有界写权与严格模式负例）
  12. `specs/features/thin-shell-capability-adapter/slices/S1-contract.md`（13 token，含 §4.2 有界 baseline 写权）
  13. `specs/features/thin-shell-capability-adapter/slices/S2-contract.md`（12 token，含 §4.2 有界 baseline 写权）
  14. `specs/features/thin-shell-capability-adapter/slices/S3-contract.md`（52 token，含 `tests/unit/baseline-hygiene-guards.test.js`、P1/P2/P5/P6 回执路径与 §4.2 有界 baseline 写权）
  15. `specs/features/thin-shell-capability-adapter/slices/S4-contract.md`（33 token，含 P7/P3/P4 回执路径与 §4.2 有界 baseline 写权）
  16. `specs/features/thin-shell-capability-adapter/slices/S5-contract.md`（31 token，含 P8/P9/P10 回执路径与 §4.2 有界 baseline 写权）
  17. `specs/features/thin-shell-capability-adapter/slices/S6-contract.md`（27 token，含自身 pack 工具/旧工具行写回、全部 S0–S5 行最终审计与 `05-evidence.md` 最终汇总）
- **R9 文档同步范围（仅关闭 R8-P1-01）**: 内容修复仅改 14 个 docs/specs Markdown：`04-contract.md`（顶部摘要、AC-P0-2、§4.2/§4.3 S0、§5 Gate1 冻结、§6 引言/§6.4、§9、§10）、`slices/S0-contract.md`（AC/Scope/Verification 含 fresh-clone post-squash 必测项）与 `S1`–`S5` 锚点、ADR 0038、Design §14.7、根 PRD `REQ-THIN-SHELL-1`、`00-INDEX`/`01-decisions`/`02-prd`/`03-stories`，再加本证据文件；`S6-contract.md` 原无旧机制表述，保持原 SHA256；5 条 heydeer[bot] closures 与 R1–R7 不变量不变。
- **零生产面变更**: 未修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/`；无测试文件变更；无新依赖；未修改 `docs-static-check.js`/`contract-spec.js`/`write-scope-guard.js`/`l0-ratchet.js`/`lint-runner.js`/`pr.js`/`pre-review-check.js`/`todo.js` 等任何生产代码或检查器。
- **零主机路径**: 改动文件无用户主目录绝对路径前缀（静态扫描与 docs-static/markdown 检查通过）。
- **零 registry/运行态污染**: 未写入/未变更 `~/.loopx/registry.global.json`，未触碰 live `.runtime/`，未在 linked worktree 创建第二份 `.loopx/registry.json`；R6 未运行任何写 registry 命令或写入型 LoopX 命令（R1–R5 同样未运行）；R8 同样未触碰 registry/live `.runtime/`，仅运行只读本地文档/契约/单测/pre-review 检查与分支提交推送；R9 同样未触碰 registry/live `.runtime/`，仅运行只读本地文档/契约/单测/pre-review 检查与分支提交推送。
- **零越权授权/合并**: 未运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或 `loopx-flow merge`；未向 `main` 直接推送；未自我审查、未自批授权码、未合并 PR；R8 同样未运行 Gate1/Gate2/merge/自我审查；仅提交分支、推送分支并维护 Ready 非 Draft PR 供授权人评审；R9 同样未运行 Gate1/Gate2/merge/自我审查，未向 `main` 推送，仅提交/推送分支并维护 Ready 非 Draft PR。
- **零版本号/日期编造**: 未声称未来版本号、发布日期或排期；ADR 日期为实际记录日期 2026-12-21；未来实现仅用 `S0` 预置与 `S1`–`S6` 切片标识；未伪造 LoopX Goal/Todo ID 或 change-quality 收据。
- **既有文档表格语法修复说明**: `docs/design/loopx-workflow-design.md` 的 `todo project` 表格行在基线即存在 6 个数据单元格而表头仅 4 列；因 `docs-static-check.js` 检查变更文件的全部表格，该行多余单元格分隔符以 `<br>` 归并到第 4 列（仅保留一个 4 数据列单元格），文字内容与先后顺序不变、无行为或语义变更；属允许写范围内的最小文档语法修复。R5 修复期间 `04-contract.md` 的 §4.3/§6.1 表格行错位由提交 `bfa6537` 修复并通过 `docs-static-check`。

## 5. Gate 1 只读 `--prepare` 与契约 SHA

- **实际 `approve contract`**: 未执行（禁止自授权；Gate1 仅授权人可触发）。
- **只读 `--prepare`**: 未执行。原因：Phase 0 不创建/绑定 LoopX Goal 或 Feature 状态，且本任务严格禁止触碰真实/global registry 与 live `.runtime/`；`approve contract --prepare` 涉及读取/关联运行态 registry 上下文，为避免任何潜在状态读取/写入风险，由授权人在正式 Gate1 时（必要时在隔离 `LOOPX_TMP_DIR` 下）执行。本文件不伪造其输出。
- **契约 SHA256（验证提交 `9773edd`）**: `88a5507032e894144ea7413514d499570dfe0c27449e8b1798099df612f22513`（`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md`）。
- **锚点 SHA256（验证提交 `9773edd`）**: 见 §3 上方列表（S0–S6 新摘要）。
- **内容冻结提示**: R9 证据回填仅修改 `05-evidence.md`，不改 `04-contract.md`、七个切片锚点或其它文档内容；`04-contract.md` 与各锚点 SHA256 在回填提交后复算保持一致。Gate1 时由授权人重算并冻结 `approved_base_revision` 与主契约+七锚点的 `frozenAnchorDigests`，并按 R9 契约在合并前将该 40-hex 提交推送至持久不可变 `refs/loopx/contract-freezes/<feature>/<approved-base-revision>`（或等价 annotated tag fallback）且核验远端 ref OID 后才完成冻结；`loopx-flow merge` 的 squash+`--delete-branch` 后冻结记录保持不变、不改写为 squash commit，fresh clone 按确定 ref 自动 fetch+核验后仍可读取冻结树（遵循 `REQ-CONTRACT-LOCK-1`）。
- **Gate2 / 合并**: 未运行 `release-approve`；未运行 `loopx-flow merge`；未创建或合并 PR 之外的任何状态写入；PR #234 以 Ready（非 Draft）形式交由授权人评审与 Gate1 决策。

## 6. 切片级验证计划指针

- 实现按主契约 §5 顺序 `Phase 0 → Gate1 → S0 → S1 → S2 → S3 → S4 → S5 → S6` 推进；S0 是强制前置、非 Story 的 Pre-S1 Contract-Binding Integration 预置（9 个精确 token：`lib/contract-binding.js`、`lib/write-scope-guard.js`、`lib/workflows/{pr,pre-review-check,todo,check,review}.js`、`slimming-baseline.json` §4.2 有界写权、`tests/unit/thin-shell/s0/**`；独立分支 `feature/thin-shell-capability-adapter/S0`、独立 PR/Gate2/`loopx-flow merge`、未合并不得开始 S1）。通用验证、专项矩阵与显式共享写范围/有序写权见 `04-contract.md` §4.2、§4.3、§6、§6.2、§6.3、§6.4（源码工具迁移调用方/CI/测试/旧路径 owner 矩阵与实时 scope 选择）；AC 见 §2（`AC-P0-*`、`AC-S0-ANCHOR`、`AC-S1-*`..`AC-S6-*`、`AC-X-*`）；切片故事愿景见 `03-stories.md`；每片机器范围以各自 `slices/Sn-contract.md` 独立锚点为准（单契约文件绑定，拒绝跨片并集/混合；共享 token 按 §6.2 有序写权处理）。
- 每片证据须在实际实现 PR 中按真实命令输出记录；S0 冻结回归须以临时 Git 仓库真实 `pr create --write-scope`、`pre-review --l0-only`、`todo claim/done`、`check` 命令覆盖：显式 opt-in strict Feature 从可信 Gate1 `approved_base_revision`/`frozenAnchorDigests`（Gate1 冻结时发布至持久不可变 freeze ref/tag，fresh clone 按确定 ref 自动 fetch+核验 OID；squash+`--delete-branch` 后冻结记录不变且仍可解析）读取冻结主契约/锚点并启用严格模式（自身锚点正例、主契约拒绝实现路径、跨片拒绝、冲突 fail-closed、改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/`slices/S6-contract.md`/自改锚点 exit 1、合法自身路径 exit 0，禁用 `specs/features/<feature>/**`/`specs/archive/**/proofs/**`/ADR auto-allow/PRD/Design 自动放行）；legacy 无 marker Feature（含 ADR 0030 `billing` `slice-b`）保留主契约/任意非空切片 ID/无独立锚点/既有 `0[1-4]` 行为并运行 `tests/unit/adr-0030-m3-multi-pr-topic.test.js`；缺失/非法/不可解析基线、非 40-hex、持久 freeze ref/tag 缺失/指向非该提交/fetch 失败、对象不可用、marker 或摘要不符报 `SLICE_ANCHOR_UNVERIFIED`，冻结锚点缺失/非法 `SLICE_CONTRACT_MISSING`/`SLICE_CONTRACT_INVALID` 永不回退，实现 PR 按受保护路径内容/摘要（非 ancestry）修改冻结 `00`–`04` 或任意 `slices/*-contract.md` 报 `SLICE_ANCHOR_MODIFIED` 即使 `contract_sha` 未变；不得以人工 `check-subset` 替代；强制覆盖 fresh-clone post-squash S0 回归（模拟 Gate1 冻结→`gh pr merge --squash --delete-branch`→经 upload-pack 远端传输 fresh clone `main`，先确认无批准提交对象，再证明 selector 按确定 ref 自动 fetch+核验 OID/摘要后 live 命令通过且不报 `SLICE_ANCHOR_UNVERIFIED`；未持久化/ref 缺失或指向非该提交/对象不可达/摘要篡改 fail-closed；含 annotated tag fallback，squash 后自改冻结锚点仍 `SLICE_ANCHOR_MODIFIED`，Spec 修订新 ref 且旧 ref 原 OID 保留）。S0–S6 每次代码/baseline 编辑后运行 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify`：按 §4.2 仅登记自身锚点内新增生产模块实测行、对合同所需自身既有模块修改按精确实测值调整并在 PR/证据记录依据（不设余量）、删除/下调自有过期行，禁止跨片改行或无依据抬高；切片回归/PR 审查以非零退出拒绝越界行或无依据抬升；`Story-S6` 登记/调整自身新 pack 工具与旧工具/核心模块行并最终审计全部 S0–S5 行（异常阻断、不越权代改），最终由 `Story-S6` 汇总入本文件，并验证 D6 源码 checkout 完整治理、真实 `npm pack` 外部仓离线旅程、delete-first 引用图审计、§7.2 唯一有效开关与未确认目标同矩阵、相对 import cleanup 正负例、P1–P10 `retire_when` 求值状态、B→R→D→E 回执链（含所属 S3/S4/S5 锚点内 D 白名单删除 diff、未知 `M`/`A`/锚点外 `M` 负例与 P1/P2 的 D 上无 LoopX 安装态旅程验证回执）以及 attempt-scoped 持久 refs/回退 tags + selected `attempt_id`/`original_refs`/旧 attempt 可恢复 + squash 树等价审计与新 clone 复跑（不可恢复时披露 `post_merge_reproducible: false`/`pre_merge_only`）。
- 各切片（含 S0）不得修改冻结 `00`–`04` 或任意 `slices/*-contract.md`；S1–S5 不授权任何 Phase 0 文档；S6 仅额外允许最终证据汇总更新 `05-evidence.md`，并拥有 `slimming-baseline.json` 自身新 pack 工具/旧工具/核心模块行登记/调整/删除写回与全部 S0–S5 行最终审计（异常阻断、不越权代改；不执行 D 删除、不删除 `lib/polyfills/**`）；最终汇总须记录 selected attempt `attempt_id`=`pr_head_commit`=E OID、`original_refs`、旧 attempt 只读 `prior_attempt_refs` 与 E 回执不自写自身 hash 证据。

## 7. 环境事实与限制

- R1 只读 `./bin/loopx-flow doctor` 曾记录环境 LoopX 版本 2.4.4 与 `todo.user_gate` BLOCK 等本机环境差异；R5/R6/R8/R9 未重跑 doctor、未修改环境、未运行写入型 `loopx-flow check`/change-quality 收据。这些属于运行环境差异与既有基线告警，不影响 Phase 0 纯文档规格交付，不构成 Phase 0 阻断；实现切片须以能力协商/fail-closed 实际结果为准并如实披露。
- 本 worktree 为 linked worktree；无第二份 `.loopx/registry.json`；R6/R8/R9 未运行任何写 registry 的命令。后续切片 registry 相关测试须在临时目录/隔离 `LOOPX_TMP_DIR` 执行，绝不写真实/global registry。
- 本阶段未运行全量单测/真实 tarball E2E/实现切片专项套件（尚未存在，S0 回归测试 `tests/unit/thin-shell/s0/**` 等由实现 PR 创建）；已在 §3 如实列出实际执行的子集与结果，不将未运行项写为 PASS。
- 本阶段仅做文档与契约冻结前置工作；实现从 `S0` Pre-S1 集成预置开始需等待 Gate1 授权冻结与 ADR 0038 的接受/命名裁决。

## 8. 最终回填记录

- **初始内容提交**: `a35e32caeb1ad89f871535ec5150cd10d3bb6543` — `docs(spec): thin-shell-capability-adapter Phase 0 spec anchor and proposed ADR 0038`。
- **R1 评审缺陷修复提交**: `2dfce3c6ecf46a899926fe3048f9734e15630c01` — `fix(spec): resolve R1 review defects in Phase 0 contract capsule`。
- **R2 评审缺陷修复提交**: `0fa8b170e35a4bd9ead483f8468addedf8d0de04` — `fix(spec): resolve R2 review P1 findings in Phase 0 contract capsule`（B→R→D→E 可构造回执链、主契约+六锚点单文件绑定、13 行 A1 对齐、`baseline-hygiene-guards` 写范围与 `capability_id` 语义统一）。
- **R3 评审 P2 修复提交**: `d13a4f3de26c6eb13be774349e5c3950d807e53f` — `fix(spec): resolve R3 anchor AC and scope wording`（六个锚点 AC 引用与 Scope 自排斥文案修正；全仓无重复 S 前缀 AC 残留）。
- **R4 评审缺陷修复提交**: `f21738a0db5954fce7bfb1f049d5a4aedbaa14c4` — `fix(spec): resolve R4 review findings in Phase 0 contract capsule`（沿用约束：S0 强制前置、未确认目标 A1 第 14 行、D 删除登记链初版、受限 ADR 模式、squash 后审计、S6 唯一 Phase 0 文档例外）。
- **R5 评审缺陷修复提交（历史验证对象 `8d8c909`）**:
  - `4c5ecb58e6cc1ac9a1c0b224d182f30db7ad7fdd` — `fix(spec): resolve R5 review findings in Phase 0 contract capsule`（主体跨文档修复）。
  - `bfa65371d84f0fd9f998539217d3dac6cf894a21` — `fix(spec): repair contract 4.3 and 6.1 tables`（恢复 §4.3 专项验证表、将 5 列 §6.1 写范围行归位，修复 `docs-static-check` 表格列数失败）。
  - `c2ff65fd675a0b514b6fd8bf653db7876352c708` — `fix(spec): align validation matrix token counts`（§4.1 锚点计数改为 9/13/12/52/33/31/27 与 42/42 有序跨片负例）。
  - 逐项闭环：
    - **R5-P1-01（`buildCheckVerdict` 隐式 allowlist 破坏切片锚点边界）**: 在 `04-contract.md` 顶部机器范围说明、§2 AC-P0-2/AC-S0-ANCHOR/AC-S3-4/AC-S4-3/AC-S5-2、§4.1/§4.2/§4.3、§5、§6 引言/§6.2/§6.4、§7.5、§8.2、§9 第 11 条、§10 S0 与 ADR D5、Design §14.7、PRD `REQ-THIN-SHELL-1`、`00`/`01`/`02`/`03` 与 S0–S6 锚点统一：S0 在 `lib/write-scope-guard.js` 增加严格参数/入口（`check-branch --strict-scope`），切片锚点下禁用 `specs/features/<feature>/**`、`specs/archive/**/proofs/**`、由 `ADR-NNNN` token 派生的 ADR 放行及 changedPaths 含 `04-contract.md` 触发的 PRD/Design 放行；仅接受选中锚点显式 token 与经子集校验的显式 `sliceScopes`；S0 锚点新增 `lib/write-scope-guard.js`（token 由 7 增至 9，并含 `slimming-baseline.json`），回归覆盖 S3 分支合法路径 exit 0 与改 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/`slices/S6-contract.md` exit 1；Phase 0 如实记录当前 `check-branch` 观察（§3 第 11 行：04/05/S6 锚点 exit 0、04+PRD+Design exit 0），不伪称已实现。
    - **R5-P1-02（新增生产模块棘轮与切片基线缺失；其受限规则已由 R6-P1-01 修正为 S0–S6 有界写权）**: 依据 `scripts/l0-ratchet.js` 与 `scripts/lint-runner.js` 源码事实（§2），为 S0–S5 全部改动生产代码的锚点与 §6.1 对应行加入 `slimming-baseline.json` 有限写权 token，并统一规则：仅手工登记自身锚点内新增生产模块（因 `--update` 在未登记违规下不会自动登记）、删除/下调自身已删除/缩小模块行，不得提高既有阈值或改写其它切片行；每次编辑运行 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify`；S6 最终审计/校正写回。token 数更新为 9/13/12/52/33/31/27，主契约/ADR/Design/PRD/`00`–`03`/S0–S6 锚点与 §4.1/§4.2/§4.3/§6.1/§6.2 一致。
    - **R5-P1-03（D 白名单包含未授权文件且归属冲突）**: 从 D 的 `M` 白名单移除 `05-evidence.md`、`docs/adr/*.md`、设计文档；规定每个 `M` 必须同时属于执行该退役的所属 S3/S4/S5 锚点 `Allowed Write Scope` 且存在于 R 树；仅允许所属锚点内 `slimming-baseline.json` 自有删除/修改行与锚点内 R blob 字面引用该 polyfill 的既有 dispatcher/caller/import-export/test cleanup；D 退役删除与伴随清理仅由所属 S3/S4/S5 执行（S6 不执行 D 删除/不删除 `lib/polyfills/**`，仅最终核验/汇总），退役证据保存在 R/E 回执、退役 PR 正文与测试输出并由 S6 最终汇总；Design/ADR 语义变更另开 Spec 修订 PR 重过 Gate1。同步 ADR D2/D5、Design §14.3/§14.7、PRD `REQ-POLYFILL-CARRIER-1`、`00`/`01`/`02`/`03`/`04` §7.5/§8.2/§9/§10、S3/S4/S5/S6 锚点与 §4.3 验证矩阵。
    - **R5-P2-01（虚称互斥与实际 token 交集矛盾）**: 全仓相关文档移除“互斥写范围”错误表述（仅保留“并非两两互斥”的否定说明），在 `04-contract.md` §6.2 建立真实共享表与有序写权：全部 7 片共享 `slimming-baseline.json`（21/21 无序对、42/42 有序对）；`S0∩S3` 为 `lib/write-scope-guard.js`+`lib/workflows/pre-review-check.js`；`S0∩S4` 为 `lib/workflows/pr.js`+`lib/workflows/review.js`；`S0∩S5` 为 `lib/workflows/check.js`；主契约∩S6 仅 `05-evidence.md`；其余切片对除 baseline 外无交集；§4.1/§4.2 增加交集核对与 42/42 有序并集负例，ADR/Design/PRD/`00`–`03`/锚点与 §4.3 一致；实测 42/42 有序并集负例均 exit 1（§3 第 9/10 行）。
    - **R5-P2-02（17 文件说明遗漏 S0–S6 七锚点枚举）**: `00-INDEX.md` 与 ADR D0 均显式列出 6 个胶囊文件、7 个独立锚点 `slices/S0-contract.md`..`S6-contract.md`、Proposed ADR、`docs/adr/README.md`、PRD、Design 共 17 个文件；同时修正 `04-contract.md` §4.1 的旧计数（9/13/12/52/33/31/27 与 42/42），`02-prd.md`/`03-stories.md`/ADR/Design 等摘要行同步一致。
- **R6 评审缺陷修复提交（历史验证对象）**:
  - `13bf5211466c7f0f134c97bac5f62b97db9f4c09` — `fix(spec): resolve R6 bounded baseline ownership finding`（15 个 docs/specs Markdown，+96/-96；不含本证据文件）。
  - 逐项闭环：
    - **R6-P1-01（R5-P1-02 未完全关闭：L0 基线写权无法吸收 S0 既有模块增量与 S6 自建 pack 工具模块）**: 先按真实 `scripts/l0-ratchet.js`（`L186-L211`）与 `scripts/lint-runner.js`（`L326-L331`）规则在临时副本实测 P1/P2/P3（§3 表第 22–24 行）：既有模块增长报超基线 exit 1、精确调整自身行后 exit 0 PASS；新生产模块未登记 exit 1 且 `--update` 不自动登记，手工登记实测行后 exit 0 PASS；仅篡改无关既有行阈值（不改代码）时 ratchet exit 0，故要求 diff 审计/回归非零阻断越界改行与无依据抬升。据此统一修正此前“不得提高任何既有阈值/S0–S5 有限写权/S6 仅校正 S0–S5”矛盾：S0–S6 均按 `04-contract.md` §4.2 仅处理自身 `Allowed Write Scope` 内实际新增/修改/删除生产模块的精确基线行——新增手工登记实测 `lines`/`top_level`/`functions`（如 S0 `lib/contract-binding.js`、S3 3 个 pack 工具、S6 5 个 pack 工具含 `setup-branch-protection.sh`）、合同所需自身既有模块改动按精确实测值调整并在 PR/证据记录模块、前后值与依据且不设余量（S0 `lib/write-scope-guard.js` + 5 个接线模块；S6 `lib/workflows/core.js` + 旧工具/薄委托）、删除/缩小则删除/下调自有行；禁止改锚点外/他片专属/未实际改动行、无依据抬高无关阈值、弱化守卫或修改 ratchet 规则/版本/wave 语义；共享接线文件仅由当片按 §6.2 合法修改时调整且不得回退 S0 严格模式；`Story-S6` 除登记/调整自身新 pack 工具与旧工具/核心模块行外，对全部 S0–S5 行做最终审计（异常阻断并要求所属切片修复、不越权代改），不再写“仅校正 S0–S5”；D 提交 baseline 仍仅删除/下调自有行（不新增/不上调）。同步 `04-contract.md` §2 AC-S1-3/S2-3/S3-3(D)/S3-4/S4-3/S5-2/S6-1/X-1、§4.2/§4.3/§6.1/§6.2/§6.3/§7.5/§8.2，ADR 0038 D2/D5，Design §13.1/§14.3/§14.7，根 PRD `REQ-SLIMMING-1`/`REQ-THIN-SHELL-1`/`REQ-POLYFILL-CARRIER-1`，`00-INDEX`、`01-decisions`、`02-prd`、`03-stories` 与 S0–S6 全部锚点；token 计数保持 9/13/12/52/33/31/27。
  - **R6 验证复跑结果（提交 `13bf521` 干净树）**: `git diff --check` 与 `origin/main...HEAD` 0；`docs-static-check --base origin/main --head HEAD --json` 0（17 files、`docs_only:true`、adr_metadata/cross_refs/markdown pass、`errors:[]`）；`contract-spec verify --stories` 0（主契约 + Story-S1..S6 + 17 token）；`contract-spec verify` S0–S6 七锚点全部 `ok:true`；`write-scopes` 主契约 17 与七锚点 9/13/12/52/33/31/27 同序一致；`check-subset` 主契约/七锚点正例 exit 0，主契约负例 exit 1，42/42 有序跨片并集负例 exit 1，21/21 无序对共享 `slimming-baseline.json` 且额外交集与 §6.2 一致；`npm run lint` 0（12/12 PASS，633 ms）；`pre-review --l0-only --json` 0（`status:"passed"`、9 项 L0 全 `ok:true`、`violations:[]`）；`arch-guard` 0（9 modules、0 boundary violations）；`typecheck` 0；`build` 0；7 个相关单测文件 95/95 pass（21 suites，17711.051084 ms）；`node scripts/l0-ratchet.js` 0；`git diff --name-only origin/main...HEAD` 17 files；`git status --porcelain` 空；`shasum` 新值见 §3。
- **R5 验证复跑结果（提交 `c2ff65f` 干净树）**: `git diff --check origin/main...HEAD` 0；`docs-static-check` 0（17 files、`docs_only:true`、adr_metadata/cross_refs/markdown 三项 pass，`errors:[]`）；`contract-spec verify --stories` 0（主契约 + 六 Story 识别 + 17 token）；`contract-spec verify` S0–S6 七锚点全部 `ok:true`；`write-scopes` 主契约 17 与七锚点 9/13/12/52/33/31/27 同序一致；`write-scope-guard check-subset` 主契约/七锚点正例 exit 0，主契约负例 exit 1，七锚点有序跨片 42/42 exit 1，集合交集与 §6.2 表逐项一致；`npm run lint` 0（12/12 PASS，667 ms）；`./bin/loopx-flow pre-review --l0-only --json` 0（`status:"passed"`、9 项 L0 全 `ok:true`、`violations:[]`）；`arch-guard` 0（9 modules、0 boundary violations）；`typecheck` 0；`build` 0；7 个相关单测文件 95/95 pass（21 suites，17723.049792 ms）。详见 §3。
- **R6 证据回填提交（历史）**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随 R6 内容验证提交 `13bf5211466c7f0f134c97bac5f62b97db9f4c09` 之后形成最终 HEAD。回填后在最终 HEAD 上复跑完整要求校验：`docs-static-check --base origin/main --head HEAD --json`、`contract-spec verify`（主契约 + 七锚点）、`write-scopes` 与交集核对、`write-scope-guard check-subset`（正例/负例/42 有序并集）、`npm run lint`、`./bin/loopx-flow pre-review --l0-only --json`、`npm run typecheck`、`npm run build`、`node scripts/arch-guard.js`、7 个相关单测文件、`node scripts/l0-ratchet.js`、`git diff --check` 与 `shasum -a 256`（确认 `04-contract.md` 与七锚点 SHA 未变）、`git status --porcelain`，实际结果记录于 PR #234 正文与协调报告；因回填不修改 `04-contract.md`、七锚点与其他契约内容，`AC-P0-2`/`AC-P0-3` 语义结论保持一致。

- **R8 外部评审修复提交（历史验证对象；已被 R9 取代）**:
  - `8e0342059b5ba0196a81baf97a29aa5e257fa351` — `fix(spec): close all five heydeer R8 review findings`（15 个 docs/specs Markdown，+142/-131；不含本证据文件；逐项闭环见 §3.1）。
  - **R8 验证复跑结果（提交 `8e03420` 干净树）**: `git diff --check` 与 `origin/main...HEAD` 0；`docs-static-check` 0（17 files、`docs_only:true`、adr_metadata/cross_refs/markdown pass、`errors:[]`）；`contract-spec verify --stories` 0（主契约 `ok:true`、17 token、`errors:[]`）；七锚点全部 `ok:true` 且 `write-scopes` 计数 9/13/12/52/33/31/27 与 verify 同序一致；`check-subset` 主契约/七锚点正例 exit 0，主契约 `lib/paths.js` 与 ADR 负例 exit 1，42/42 有序跨片并集 exit 1，21/21 无序对含 `slimming-baseline.json` 与 §6.2 额外共享逐项一致；`npm run lint` 0（12/12 PASS，864 ms）；`./bin/loopx-flow pre-review --l0-only --json` 0（`status:"passed"`、9 项 L0 全 `ok:true`、`violations:[]`）；`arch-guard` 0（9 modules、0 boundary violations）；`typecheck` 0；`build` 0；8 个相关单测文件 99/99 pass（21 suites，27367.731459 ms，含 `adr-0030-m3-multi-pr-topic.test.js`）；`node scripts/l0-ratchet.js` 0；`git diff --name-only origin/main...HEAD` 17 files；`git status --porcelain` 空；主契约与七锚点 SHA256 新值见 §3 上方列表。
- **R8 证据回填提交（历史）**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随 R8 内容验证提交 `8e0342059b5ba0196a81baf97a29aa5e257fa351` 之后形成最终 HEAD。回填后在最终 HEAD 上复跑要求校验（`docs-static-check`、`contract-spec verify` 主契约+七锚点、`write-scopes`/交集、`write-scope-guard check-subset` 正例/负例/42 有序并集、`npm run lint`、`pre-review --l0-only --json`、`typecheck`、`build`、`arch-guard`、8 个相关单测含 ADR0030、`l0-ratchet`、`git diff --check`、`shasum` 确认契约 SHA 未变、17 文件清单与 `git status --porcelain`），实际结果记录于 PR #234 正文与协调报告；因回填不修改 `04-contract.md`/七锚点/其它契约内容，`AC-P0-2`/`AC-P0-3` 结论保持一致。
- **R9 / R8-P1-01 修复提交（当前验证对象）**:
  - `9773eddecac47c3d392a16375d52887f9eea4d86` — `fix(spec): make Gate1 frozen anchor binding squash-merge safe`（14 个 docs/specs Markdown，+48/-47；不含本证据文件；逐项闭环见 §3.1）。
  - **R9 验证复跑结果（提交 `9773edd` 干净树）**: `git diff --check` 与 `origin/main...HEAD` 0；`docs-static-check --base origin/main --head HEAD --json` 0（`ok:true`、`docs_only:true`、17 files、adr_metadata/cross_refs/markdown pass、`errors:[]`）；`contract-spec verify --stories` 0（主契约 `ok:true`、17 token、`errors:[]`）；七锚点全部 `ok:true` 且 `write-scopes` 计数 9/13/12/52/33/31/27 与 verify 同序一致；`check-subset` 主契约/七锚点正例 exit 0，主契约 `lib/paths.js` 与 `ADR-003*9-x.md` 负例 exit 1，42/42 有序跨片并集 exit 1，21/21 无序对共享 `slimming-baseline.json` 且额外交集与 §6.2 一致；`npm run lint` 0（12/12 PASS，869 ms）；`./bin/loopx-flow pre-review --l0-only --json` 0（`ok:true`、`status:"passed"`、9 项 L0 全 `ok:true`、`violations:[]`）；`arch-guard` 0（9 modules、0 boundary violations）；`typecheck` 0；`build` 0（`Build verification passed.`）；8 个相关单测文件 99/99 pass（21 suites，24878.670916 ms，含 `tests/unit/adr-0030-m3-multi-pr-topic.test.js`）；`node scripts/l0-ratchet.js` 0 PASS；`git diff --name-only origin/main...HEAD` 17 files；`git status --porcelain` 空；主契约与七锚点 SHA256 新值见 §3 上方列表。
- **R9 证据回填提交**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随 R9 内容验证提交 `9773eddecac47c3d392a16375d52887f9eea4d86` 之后形成最终 HEAD。回填后在最终 HEAD 上复跑要求校验（`docs-static-check`、`contract-spec verify` 主契约+七锚点、`write-scopes`/交集、`write-scope-guard check-subset` 正例/负例/42 有序并集、`npm run lint`、`pre-review --l0-only --json`、`typecheck`、`build`、`arch-guard`、8 个相关单测含 ADR0030、`l0-ratchet`、`git diff --check`、`shasum` 确认契约与锚点 SHA 未变、17 文件清单与 `git status --porcelain`），实际结果记录于 PR #234 正文与协调报告；因回填不修改 `04-contract.md`/七锚点/其它契约内容，`AC-P0-2`/`AC-P0-3` 结论保持一致。
- **PR 信息**: 分支 `feature/thin-shell-capability-adapter/phase0-contract-capsule` 推送后维护 Ready（非 Draft）PR #234（https://github.com/JustinIanAI/loopx-workflow/pull/234）针对 `main`；最终 40 位 HEAD_OID 与状态摘要记录于交付报告与 PR 正文。
- **未解决/人工介入项**: 需授权人评审 ADR 0038 并决定接受/命名迁移（如迁移 Active 命名需同步调整配额与引用）与 Gate1 授权；实现（`S0` 预置与 `S1`–`S6`）尚未开始（符合 Phase 0 预期）；本机环境 `todo.user_gate` BLOCK 与 LoopX 版本差异属环境事项，由后续环境维护处理。


## 9. Wave 1 最终收尾汇总（Story-S6）

- **完成日期**: 2026-12-29
- **Feature / Goal**: `thin-shell-capability-adapter` / `thin-shell-capability-adapter-goal`（ADR 0038）
- **锁定契约摘要 (`contract_sha`)**: `ad2a6e8c8f45ae1395ed9dabdf71e43c7cf7ff4b44618e071c30e582611da821`
- **持久 Gate1 冻结 ref**: `refs/loopx/contract-freezes/thin-shell-capability-adapter/9e690a4c07f5650348976ac07b3574a7b28ad5af`

### 9.1 已合入切片总览（S0–S6）

| 切片 | PR | 合入 Commit | 核心交付 |
|---|---|---|---|
| `S0` | Pre-S1 集成预置 | 已合入 `main` | §6.4 严格锚点选择器、不可变冻结锁、fresh-clone post-squash 回归 |
| `Story-S1` | `#252` | `df4c7c3` | 单一源 `lib/paths.js`、薄壳 `lib/paths.sh`、统一 `lib/workflows/runtime.js` |
| `Story-S2` | `#253` | `49f30cd` | `lib/negotiation/`（14 行 A1 表、`wf_polyfill_manifest_v0`、唯一有效开关、§7.5 `hasFreshVerifiedReceipt`）与 `doctor.js` 摘要 |
| `Story-S3` | `#259` | `79a45e6` | `lib/governance/`、`lib/packs/{generic,loopx-workflow}`、迁移 `lint-runner`/`docs-static-check`/`l0-ratchet` 与 P1/P2/P5/P6 载体 |
| `Story-S4` | `#260` | `6c48354` | P7/P3/P4 载体（`host-review`、`topic-conflict`、`prestart-dedupe` 默认关闭只读）、迁移 `mode-a-formal-review-switch.test.js` |
| `Story-S5` | `#261` | `b751267` | P8/P9/P10 载体（`four-gate-bridge`、`evidence-builder`、`feature-lifecycle`）、`check.js` P8/P9 开关消费、`gate-cache.js` 可选 `expectedBridgeKey`、S5 静态字面测试 |
| `Story-S6` | 本 PR | 待合入 | 迁移 5 个源码工具至 `lib/packs/loopx-workflow/tools/`（保留薄委托包装）、最终 `slimming-baseline.json` 审计与本汇总 |

### 9.2 P1–P10 载体与 §7.2 唯一有效开关核验

全部 10 个载体（`verify-tree`、`write-scope`、`topic-conflict`、`prestart-dedupe`、`workflow-docs-spec`、`repo-guards`、`host-review`、`four-gate-bridge`、`evidence-builder`、`feature-lifecycle`）均保持 `wf_polyfill_manifest_v0` 唯一未确认形态：
- `target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`
- `allow_native_delegation: false`、`retire_when: false`
- 显式 operator env override 始终优先于 `switch.default` 与 `enabled_by_default`；未自检（`localSelfCheck: 'unknown'`）按 `required` 语义 fail-closed：必需载体（`required: true`）返回 `'blocked'`，可选载体（`required: false`，如 `prestart-dedupe`）返回 `'warn'`。

### 9.3 §7.5 退役回执与审计边界声明

Wave 1（`S0`–`S6`）**未执行**任何 P1–P10 的 D 退役删除（未删除 `lib/polyfills/**`，未创建退役 refs/tags），因此：
- `post_merge_reproducible: false`
- `audit_scope: "pre_merge_only"`
- 后续上游 LoopX 版本确认具体原生能力并满足 §7.5 B→R→D→E 条件后，再按 attempt-scoped `refs/loopx/retirements/<polyfill-id>/<attempt-id>/{B,R,D,E}` 执行独立退役 PR。

### 9.4 `slimming-baseline.json` 最终审计

`Story-S6` 按零余量登记新增的 5 个 `lib/packs/loopx-workflow/tools/{prove-surface.js,prove-freshness.js,blind-review.js,branch-protection.js,setup-branch-protection.sh}` 实测行，并下调对应的 5 个薄委托包装模块行；其余 S0–S5 模块行保持不变，未越界修改他片基线。

### 9.5 S6 实测验证矩阵与未解决事项（P3）

| 切片 / 项目 | 验证范围 / 命令 | 退出码 / 实测结果 | 验证基线 |
|---|---|---|---|
| `S1`–`S5`（历史已合入） | 各自 PR CI 5/5 + 官方五段式 `APPROVE` + Mode B Gate2 合入（`#252` `df4c7c3`、`#253` `49f30cd`、`#259` `79a45e6`、`#260` `6c48354`、`#261` `b751267`） | 5/5 MERGED（详细逐条证据见各 PR 与 §9.1） | 各 PR 合入提交 |
| S6 迁移工具 + 薄包装 + Bash 安全回归 + 最终汇总 | `node --test tests/unit/thin-shell/s6/pack-tools-and-baseline.test.js tests/unit/slimming-wave0-guardrails.test.js tests/unit/adr-0012-gate2.test.js tests/unit/copy-workflow-runtime.test.js` | exit 0（3/3 S6 + 9/9 slimming + 19/19 gate2/copy PASS） | `ef81028` |
| 源码仓 D6 严格治理 & 外部仓 pack 选择 & S3 包装 | `node --test tests/unit/thin-shell/s3/governance-and-packs.test.js` | exit 0（8/8 PASS，`strict_d6: true` 与 `generic` `not_applicable` 均实测） | `ef81028` |
| 真实 tarball 打包与外部仓库离线旅程 | `node --test tests/unit/packaging-install-e2e.test.js` | exit 0（14/14 PASS，含 tarball 仅含运行时、外部仓 init/doctor/L0 skip、checkout+worktree D6） | `ef81028` |
| 静态门禁 | `npm run typecheck && npm run lint && npm run build` | exit 0（12/12 + L0-ratchet PASS） | `ef81028` |
| L0 预审 | `./bin/loopx-flow pre-review --l0-only --json` | exit 0（9/9 L0 PASS） | `d883d9e` |
| 真实原生委托 | 目标原生能力未确认（`capability_id: null`、`allow_native_delegation: false`） | `not_applicable`（Wave 1 按契约禁止启用） | Wave 1 |
| 独立 D 退役 / refs 回放 | Wave 1 未执行任何 P1–P10 退役删除 | `pre_merge_only`（`post_merge_reproducible: false`） | Wave 1 |
| delete-first 引用图审计 / 跨切片 sandbox 独立复跑 | 本文件 §9.1 汇总前序 PR，S6 未单独复跑全量 S1–S5 离线沙盒 | `unverified`（由前序各 PR CI 5/5 覆盖；S6 PR CI 执行全量 `Four Gates`） | PR #263 |

> 注：本文件提交自身将产生新的 `HEAD`，该提交的远端 CI 5/5 结论以 PR #263 最终状态为准。

**跨切片遗留 P3（不在 S6 27-token 写范围内，登记后续跟进）**：
1. `lib/workflows/doctor.js:187` 缓存指纹目前仅对旧包装 `scripts/setup-branch-protection.sh` 计算哈希，后续修改 `doctor.js` 的 PR 应补充 `lib/packs/loopx-workflow/tools/{setup-branch-protection.sh,branch-protection.js}` 指纹。
2. `tests/unit/fastpath-protection.test.js:250-253` 当前仅检查包装脚本，S6 已在 `tests/unit/thin-shell/s6/pack-tools-and-baseline.test.js` 中对实际执行的 pack 脚本补齐同等 `shebang` / `set -euo pipefail` / 禁 `eval` 断言。
3. P8/P9/P10 `bridge_cache_key` 全量写入与 `merge.js` 原生委托前置裁决待上游 LoopX 确认对应原生能力后接入。
