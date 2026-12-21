# thin-shell-capability-adapter — 05-evidence

- **Feature**: `thin-shell-capability-adapter`
- **Phase**: Phase 0 — Contract Capsule（规格/契约/文档 only；零生产代码变更）
- **Status**: PROPOSED（Spec Anchor；实现未开始）
- **基线**: `origin/main` @ `2d617573480abbb7d7b5e28d9b0f3d29802a3e8c`（1.2.4）
- **Proposed ADR**: ADR 0038（带 `ADR-` 前缀 Proposed 文件；登记于 `docs/adr/README.md` Proposed 待决区）
- **证据日期**: 2026-12-21
- **说明**: 本文件记录 Phase 0 的本地验证与边界事实；实现切片 S1–S6 的验证证据按 `04-contract.md` §4.2/§4.3 由各切片 PR 记录，最终由 `Story-S6` 统一汇总。本文不伪造 LoopX change-quality 收据，不宣称未执行的命令已通过。

## 1. LoopX 质量凭据（Change Quality Receipt）

- **状态**: NOT_APPLICABLE / 未生成（Phase 0 为纯 docs/specs Markdown 变更，无生产代码/测试/构建产物；未运行 `loopx-flow check` 生成 change-quality 收据，未写入 LoopX registry/Goal/Todo）。
- **证据性质**: Phase 0 的验证为本地静态文档检查、契约结构校验、仓库 lint 与只读 pre-review L0 检查；不等价于 LoopX 严格 change-quality 收据，亦不替代授权人 Gate1/Gate2 判定。
- **六结果语义说明**: 本阶段命令结果仅按其实际退出码与输出如实标记（0 为命令成功；非 0 为失败/阻断/未验证）；不将未运行或环境前置不满足的检查写成 `SUCCESS`。

## 2. 审计与设计证据来源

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

> 上述 `ADR-0036` 为既有 Active ADR 文件引用（合法）；本文不新增对非 Active 前缀文件名的字面引用。

## 3. Phase 0 本地验证

- **验证执行提交**: `2dfce3c6ecf46a899926fe3048f9734e15630c01`（R1 评审缺陷修复后的文档提交；干净工作树）
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后复跑关键校验的结果记录于 PR 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `2dfce3c`）**: `cec0cd2668be57c0489c52c8e2f5a2e39a22f6721808b657a63af962d303134b`
- **工作树状态（验证时）**: `git status --porcelain` 无输出（clean）

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `./bin/loopx-flow doctor`（只读，编辑前后） | 0 | 前置环境体检与 doctor 完成（1 项环境告警）；四门禁配置完整、核心技能在位、GitHub CLI 已登录、GitHub API 预算高于 50% 基线；能力探针 13 项 PASS，`todo.user_gate` 为 BLOCK（环境 LoopX `loopx todo add --help` 缺 `--claim-operation-id`/`--decision-outcome`）；版本软提示 `loopx 2.4.4 ≠ 已验证锚点 2.4.2`；change-quality 资格 WARN（分支派生 goal `thin-shell-capability-adapter-goal` 未注册或控制面异常，未建立/绑定任何 Goal/Todo）；VerifyTree 30 nodes；`authorization_mode=single_owner` 合法 |
| 2 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；scope 为 10 个 docs/specs Markdown；checks：`adr_metadata` pass（detail `2 个 ADR` 统计的是变更路径中 `docs/adr/` 下的 2 个文件：新增 Proposed ADR 文件与 `docs/adr/README.md`；既有 ADR-0036 未变更、不在此计数内）、`cross_refs` pass（所有相对链接与编号引用可解析）、`markdown` pass（围栏/注释/表格合规）；`errors:[]` |
| 3 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`goal_id:""`、`story_ids` 识别 `Story-S1`..`Story-S6`、`zero_story:false`、`allowed_write_scopes_declared:true`、`allowed_write_scopes` 为 156 项去重 token 并集（Phase 0 4 + S1 12 + S2 11 + S3 46 + S4 29 + S5 27 + S6 27 = 156）、`errors:[]` |
| 4 | `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/04-contract.md` | 0 | 输出 156 行/项去重 token，与顶部 7 行 `Allowed Write Scope` 并集逐 token 一致（覆盖 Phase 0 四文档与 S1–S6 全部范围；含 `specs/features/thin-shell-capability-adapter/**`、`docs/adr/**`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 及六切片实现/测试/回执路径） |
| 5 | `npm run lint` | 0 | 12/12 检查 PASS（shell/JS AST/可执行位/工件卫生/跟踪面与凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard`、`L0-ratchet` PASS；输出含共享工作区已合入本地分支清理 WARN（非本 PR 阻断）；详细注记见 §3.1 |
| 6 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 7 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js` | 0 | TAP：tests 95、pass 95、fail 0、cancelled 0、skipped 0、todo 0；suites 21；duration ≈ 21.4s（duration_ms 21447.7） |
| 8 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 9 | `npm run build` | 0 | `gate-build.sh`：Build verification passed（产物权限与 CLI 入口健康度确认） |
| 10 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`；L0 9 个检查项全部 `ok:true` 且 `violations:[]`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard）；`affected:[]`、`skipped_l0:[]`；VerifyTree 协议完整（30 节点） |
| 11 | `git diff --name-only origin/main...HEAD` | 0 | 仅 10 个 docs/specs Markdown：ADR Proposed 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、`specs/features/thin-shell-capability-adapter/{00-INDEX,01-decisions,02-prd,03-stories,04-contract,05-evidence}.md` |
| 12 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 13 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` | 0 | `cec0cd2668be57c0489c52c8e2f5a2e39a22f6721808b657a63af962d303134b` |
| 14 | `node lib/write-scope-guard.js check-subset --contract specs/features/thin-shell-capability-adapter/04-contract.md --slice-scopes <Phase 0 与 S1–S6 各行 token>` | 0 | Phase 0（4 tokens）与 S1（12）、S2（11）、S3（46）、S4（29）、S5（27）、S6（27）共 7 个正例全部 exit 0、`ok:true`、`violations:[]` |
| 15 | `node lib/write-scope-guard.js check-subset --contract specs/features/thin-shell-capability-adapter/04-contract.md --slice-scopes lib/not-in-scope.js` | 1 | 负例按预期 exit 1、`ok:false`（越界路径列入 violations） |
| 16 | `git diff --check` | 0 | 无尾随空白/EOF 额外空行告警（含 `docs/design/loopx-workflow-design.md` 末尾空行修复后的全部改动文件） |

### 3.1 说明与解释

- **Lint 输出记录器异常说明**: 首次直接在此执行环境中运行 `npm run lint` 时，命令输出记录器对结果做了二次处理并报 `ESLint output (JSON parse failed: EOF while parsing a value at line 1 column 0)`、命令返回 1；随后及本轮验证均以 `rtk bypass npm run lint` 绕过输出压缩运行，`lint-runner` 完整输出 12/12 检查 + L0 guards + ratchet 全 PASS 且退出码 0。该现象归因于命令输出记录工具，不属于仓库 lint 规则失败；记录在此以保持证据透明。
- `docs-static-check.js` 对纯文档 diff 才返回 0/1；本 Phase 0 实际 diff 全为 10 个 docs/specs Markdown，故正常进入三项核验并全部通过。`docs-static-check.js` 读取 `git show HEAD:<file>`，因此验证在提交后的 HEAD 上执行。其 `adr_metadata` detail `2 个 ADR` 的口径是变更路径中 `docs/adr/` 下恰好 2 个文件（新增的带 `ADR-` 前缀 Proposed ADR 文件与 `docs/adr/README.md`），并非把未变更的 ADR-0036 计入新增 ADR。
- `pre-review --l0-only --json` 输出在干净树上返回 `status:"passed"` 且 `violations:[]`；虽然摘要行文本为“L0 5 项 + 受影响 L1 节点 0 个”，JSON `l0` 对象实际列出 9 个检查项且全部 `ok:true`。
- 环境事实（非 Phase 0 阻断）：doctor 的 `todo.user_gate` BLOCK 与 LoopX 2.4.4 版本差异来自本机环境，而非 Phase 0 文档变更；无需在 Phase 0 修改环境或伪造通过。未运行写入型 `loopx-flow check`/change-quality 收据。
- 未运行完整全量 `npm run test:unit`（全仓单测）/`npm run verify`：为严格遵守“不触碰真实/global registry 与 live `.runtime/`”边界，仅运行与 Phase 0 文档/契约/守卫直接相关的 7 个单测文件（95 tests 全通过）及 `typecheck`/`lint`/`build`；全量套件与外部仓真实 tarball 旅程按契约留给实现切片在隔离环境验证并如实记录。已将 `npm run verify` 组成的四个硬门禁中 `typecheck`/`lint`/`build` 全部实测通过，单测采用相关子集而非全量。

## 4. Phase 0 边界与零污染证据

- **改动文件清单（验证提交，10 个纯 docs/specs Markdown）**:
  1. `docs/adr/` 下新增的带 `ADR-` 前缀 Proposed ADR 文件（Thin Shell Capability Adapter；以 `ADR-` 前缀命名兼容现行 Active ADR 12/12 配额，不触发增量超限）
  2. `docs/adr/README.md`（Proposed 待决区新增 0038 行，编码 `%2D` 链接，并更新说明段落）
  3. `docs/design/loopx-workflow-design.md`（追加第 14 节 Proposed 架构契约；另修复基线已有 `todo project` 表格行多出单元格的纯文档语法问题，见下）
  4. `docs/prd/loopx-workflow.md`（新增 4 条 Proposed 产品要求：`REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`）
  5. `specs/features/thin-shell-capability-adapter/00-INDEX.md`
  6. `specs/features/thin-shell-capability-adapter/01-decisions.md`
  7. `specs/features/thin-shell-capability-adapter/02-prd.md`
  8. `specs/features/thin-shell-capability-adapter/03-stories.md`
  9. `specs/features/thin-shell-capability-adapter/04-contract.md`
  10. `specs/features/thin-shell-capability-adapter/05-evidence.md`
- **零生产面变更**: 未修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/`；无测试文件变更；无新依赖。
- **零主机路径**: 改动文件无用户主目录绝对路径前缀（静态扫描与 docs-static/markdown 检查通过）。
- **零 registry/运行态污染**: 未写入/未变更 `~/.loopx/registry.global.json`，未触碰 live `.runtime/`，未在 linked worktree 创建第二份 `.loopx/registry.json`；前置只读 `doctor` 仅对 home `.loopx` registry 做只读枚举/读取（`lib/workflows/doctor.js:431-452`），不产生写入/改动；其余命令仅只读或使用本地文档/测试隔离临时目录。
- **零越权授权/合并**: 未运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或 `loopx-flow merge`；未向 `main` 直接推送；未自我审查、未自批授权码、未合并 PR；本阶段仅提交分支、推送分支并开启 Ready 非 Draft PR 供授权人评审。
- **零版本号/日期编造**: 未声称未来版本号、发布日期或排期；ADR 日期为实际记录日期 2026-12-21；未来实现切片仅用 `S1`–`S6` 标识；未伪造 LoopX Goal/Todo ID（契约 LoopX Goal 标注未绑定并说明由授权人决定）。
- **既有文档表格语法修复说明**: `docs/design/loopx-workflow-design.md` 的 `todo project` 表格行在基线即存在 6 个数据单元格而表头仅 4 列；由于 `docs-static-check.js` 检查变更文件的全部表格，且本 PR 修改该文件，本 PR 将该行多余单元格分隔符改为 `<br>` 归并到第 4 列（仅保留一个 4 数据列单元格），文字内容与先后顺序不变、无行为或语义变更；该修改在允许写范围 `docs/design/loopx-workflow-design.md` 内，属于让纯文档 PR 通过静态检查的最小语法修复。修改后 `docs-static-check` 的 `markdown` 项通过，基线设计语义未变。

## 5. Gate 1 只读 `--prepare` 与契约 SHA

- **实际 `approve contract`**: 未执行（禁止自授权；Gate1 仅授权人可触发）。
- **只读 `--prepare`**: 未执行。原因：Phase 0 不创建/绑定 LoopX Goal 或 Feature 状态，且本任务严格禁止触碰真实/global registry 与 live `.runtime/`；`approve contract --prepare` 涉及读取/关联运行态 registry 上下文，为避免任何潜在状态读取/写入风险，由授权人在正式 Gate1 时（必要时在隔离 `LOOPX_TMP_DIR` 下）执行。本文件不伪造其输出。
- **契约 SHA256（验证提交 `2dfce3c`）**: `cec0cd2668be57c0489c52c8e2f5a2e39a22f6721808b657a63af962d303134b`（`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md`）。
- **内容冻结提示**: 本证据回填仅修改 `05-evidence.md`，不改 `04-contract.md` 内容；`04-contract.md` 的 SHA256 在回填提交后复算保持一致（Gate1 记录以冻结时重算为准，遵循 `REQ-CONTRACT-LOCK-1`）。
- **Gate2 / 合并**: 未运行 `release-approve`；未运行 `loopx-flow merge`；未创建或合并 PR 之外的任何状态写入；PR 以 Ready（非 Draft）形式交由授权人评审与 Gate1 决策。

## 6. 切片级验证计划指针

- 实现切片 S1–S6 的通用验证、专项验证矩阵与互斥写范围见 `04-contract.md` §4.2、§4.3、§6、§6.3（源码工具迁移调用方/CI/测试/旧路径 owner 矩阵）；AC 见 §2（`AC-S1-*`..`AC-S6-*`、`AC-X-*`）；切片故事愿景见 `03-stories.md`。
- 每片证据须在实际实现 PR 中按真实命令输出记录；最终由 `Story-S6` 汇总入本文件，并验证 D6 源码 checkout 完整治理、真实 `npm pack` 外部仓离线旅程、delete-first 引用图审计与 P1–P10 `retire_when` 求值状态。
- 各切片不得修改冻结的 `00`–`04`；`05-evidence.md` 与 `slimming-baseline.json` 归 `Story-S6` 最终更新。

## 7. 环境事实与限制

- 编辑前只读 `./bin/loopx-flow doctor`（含前置环境体检）退出码 0；环境 LoopX 版本为 2.4.4（与设计/ADR 基线锚点 2.4.2 不同），唯一能力 BLOCK 为 `todo.user_gate`（环境 LoopX `loopx todo add --help` 缺少 `--claim-operation-id`/`--decision-outcome`）；另有 change-quality 资格 WARN（`thin-shell-capability-adapter-goal` 未注册/控制面异常，未建立或绑定 Goal）。这些属于运行环境差异与现有基线告警，不影响 Phase 0 纯文档规格交付，不构成 Phase 0 阻断；实现切片须以能力协商/fail-closed 实际结果为准并如实披露。
- 本 worktree 为 linked worktree；无第二份 `.loopx/registry.json`；本阶段未运行任何写 registry 的命令；前置只读 `doctor` 仅对 home `.loopx` registry 做只读枚举/读取（`lib/workflows/doctor.js:431-452`），未写入/未变更。后续切片 registry 相关测试须在临时目录/隔离 `LOOPX_TMP_DIR` 执行，绝不写真实/global registry。
- 本阶段未运行全量单测/真实 tarball E2E/实现切片专项套件（尚未存在）；已在 §3 如实列出实际执行的子集与结果，不将未运行项写为 PASS。
- 本阶段仅做文档与契约冻结前置工作；实现从 `Story-S1` 开始需等待 Gate1 授权冻结与 ADR 0038 的接受/命名裁决。

## 8. 最终回填记录

- **初始内容提交**: `a35e32caeb1ad89f871535ec5150cd10d3bb6543` — `docs(spec): thin-shell-capability-adapter Phase 0 spec anchor and proposed ADR 0038`。
- **R1 评审缺陷修复提交（本轮验证对象）**: `2dfce3c6ecf46a899926fe3048f9734e15630c01` — `fix(spec): resolve R1 review defects in Phase 0 contract capsule`；修复 P1-01（顶部 7 行冻结 `Allowed Write Scope` 并集 + `check-subset` 正负例 + 切片范围与 §6.1/§6.3 对齐）、P1-02（源码工具迁移 S3/S6 归属与 §6.3 调用方/CI/测试/旧路径 owner 矩阵，含 `auth-gate` 归 S5/`core` 归 S6/`doctor` 归 S2）、P1-03（`preflight-check.sh` 删除/复用归 S3，S1 不修改并仅导出 Node 解析器）、P1-04（A1 权威表与旧版 2.3.0 无目录先跑三层探针四组合）、P1-05（`wf_polyfill_manifest_v0` 跨文档唯一 canonical schema 与 `status_floor` 枚举 `experimental` < `compatibility-facade` < `active-preview`，枚举外 fail-closed）、P1-06（§7.5 两阶段退役回执 R→D 与 P1/P2 无 LoopX 离线价值保留）、P2-01（本文证据事实修正：registry 只读口径、`docs-static` `2 个 ADR` 口径、`lib/feature-identity.js:L78` 路径）、P2-02（`docs/design/loopx-workflow-design.md` 末尾额外空行移除，`git diff --check` exit 0）。
- **证据回填提交**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随验证提交之后形成最终 HEAD。回填后在最终 HEAD 上复跑 `docs-static-check --base origin/main --head HEAD --json`、`contract-spec verify`、`./bin/loopx-flow pre-review --l0-only --json` 与 `shasum -a 256`（确认 `04-contract.md` SHA 未变），实际结果记录于 PR 正文与协调报告；由于回填不修改 `04-contract.md` 与其他契约内容，`AC-P0-2`/`AC-P0-3` 的语义结论保持一致。
- **PR 信息**: 分支 `feature/thin-shell-capability-adapter/phase0-contract-capsule` 推送后开启 Ready（非 Draft）PR 针对 `main`；PR 编号/URL、最终 40 位 HEAD_OID 与状态摘要记录于交付报告与 PR 正文。
- **未解决/人工介入项**: 需授权人评审 ADR 0038 并决定接受/命名迁移（如迁移 Active 命名需同步调整配额与引用）与 Gate1 授权；实现切片 S1–S6 尚未开始（符合 Phase 0 预期）；本机环境 `todo.user_gate` BLOCK 与 LoopX 版本差异属环境事项，由后续环境维护处理。
