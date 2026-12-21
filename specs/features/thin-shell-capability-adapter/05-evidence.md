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

> 上述 `ADR-0036` 为既有已登记 ADR 文件引用（合法）；本文不新增对带 `ADR-` 前缀 Proposed 文件的字面编号引用，统一书写为 `ADR 0038` 或受限单文件窄 token。

## 3. Phase 0 本地验证

- **验证执行提交（R3 P2 修复后、证据回填前）**: `d13a4f3de26c6eb13be774349e5c3950d807e53f` — `fix(spec): resolve R3 anchor AC and scope wording`（干净工作树）。
- **证据回填关系**: 本文件最终回填仅修改 `specs/features/thin-shell-capability-adapter/05-evidence.md`；最终 HEAD 在回填提交后形成，回填后在最终 HEAD 上复跑关键校验的结果记录于 PR 正文与协调报告（见 §8）。
- **契约 SHA256（验证提交 `d13a4f3`）**: `a62e345552e5de29599c52cd610ce3e757a7381803f2e79d471274ea17be8608`（`04-contract.md`，未变更）。
- **切片锚点 SHA256（验证提交 `d13a4f3`）**:
  - `S1-contract.md`: `27f706ad8f5c765672acb0abae5c5608f29b39255ab6ac8a79b15078da434718`
  - `S2-contract.md`: `7250304cf4795af708ee5124979f942f59339a82ff57c607b5485b5b14af5a22`
  - `S3-contract.md`: `e61ff9e8af7c73c54f010235d767892152cc57b7e56d0f44a60f2b80d9016edc`
  - `S4-contract.md`: `2ec5c1048df0bf5b52df4d37ae2bd024b91c763c4eebef23c23447871caaff16`
  - `S5-contract.md`: `6922fe839582356e670551b3268d188cf9ee05ee7dbdc57cec32a6075d2c15dc`
  - `S6-contract.md`: `eefdd10d8ee6c38c5d481a18c357b296c75e5739d6659284d45e15d92c5f5869`
- **工作树状态（验证时）**: `git status --porcelain` 无输出（clean）。

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 0 | `ok:true`、`docs_only:true`；`scope` 为 16 个 docs/specs Markdown 文件（Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S1`–`S6` 六锚点）；checks：`adr_metadata` pass（detail `2 个 ADR`，口径为变更路径中 `docs/adr/` 下 2 个文件：新增 Proposed ADR 文件与 `docs/adr/README.md`；既有未变更 ADR 不计入）、`cross_refs` pass（所有相对链接与编号引用可解析）、`markdown` pass（围栏/注释/表格合规）；`errors:[]` |
| 2 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 0 | `ok:true`、`goal_id:""`、`story_ids` 识别 `Story-S1`..`Story-S6`、`zero_story:false`、`allowed_write_scopes_declared:true`、`allowed_write_scopes` 恰为 16 个 Phase 0 文档范围 token（15 个精确文档路径 + `docs/adr/ADR-003*-thin-shell-capability-adapter.md` 单文件窄 token；无目录级/`**` 宽通配、非 S1–S6 并集）、`errors:[]` |
| 3 | `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/04-contract.md` | 0 | 输出 16 行/项，与顶部 `Allowed Write Scope` 的 16 个 token 逐项一致（6 胶囊文件 + 6 切片锚点 + Proposed ADR 单文件窄 token + `docs/adr/README.md` + `docs/prd/loopx-workflow.md` + `docs/design/loopx-workflow-design.md`） |
| 4 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md --json`（n=1..6） | 0 | 六个锚点全部 `ok:true`、`errors:[]`，`allowed_write_scopes` 数量分别为 S1=12、S2=11、S3=51、S4=32、S5=30、S6=27 |
| 5 | `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/slices/Sn-contract.md`（n=1..6） | 0 | 输出行数分别 12、11、51、32、30、27，逐 token 与 §6.1 对应行和锚点文件一致 |
| 6 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <实际 diff 16 路径>` | 0 | 正例 exit 0、`ok:true`、`violations:[]`（单文件窄 token 精确覆盖 Proposed ADR 文件） |
| 7 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <主契约 16 token>` 及 `<各锚点自身 token>` | 0 | 主契约 16 token 正例与 S1–S6 六个锚点自身正例全部 exit 0、`ok:true`、`violations:[]` |
| 8 | `node lib/write-scope-guard.js check-subset --contract .../04-contract.md --slice-scopes <负例>` | 1 | 六个主契约负例全部按预期 exit 1、`ok:false`：`specs/features/thin-shell-capability-adapter/**`（1 violation）、`docs/adr/**`（1）、`lib/paths.js`（1）、`lib/workflows/evidence-builder.js`（1）、六锚点 token 并集（162）、实际 diff 16 路径 + `lib/paths.js`（1） |
| 9 | `node lib/write-scope-guard.js check-subset --contract .../slices/Si-contract.md --slice-scopes <Si 锚点 token ∪ Sj 锚点 token>`（全部有序 `i ≠ j`） | 1 | 30/30 组跨片组合全部 exit 1、`ok:false`（机器拒绝任意跨片混合/并集替代）；各锚点自身范围互不相交 |
| 10 | `npm run lint`（经 `rtk bypass npm run lint` 运行并保留完整输出） | 0 | 12/12 检查 PASS（Shell/JS AST/可执行入口/工件卫生/跟踪面凭据/Agent 面/分层架构/ADR 双向索引/tests cwd/治理不变量/审批真实性/VerifyTree 漂移）；`package-metadata-guard`、`user-docs-onboarding-guard` 与 `L0-ratchet` PASS；`[✓] Lint verification passed`（1111 ms）；输出含共享工作区既有本地分支清理 WARN（非本 PR 阻断） |
| 11 | `node scripts/arch-guard.js` | 0 | `arch-guard: checked 9 pure domain/pr modules, 0 boundary violations` |
| 12 | `npm run typecheck` | 0 | `tsc --noEmit` 无报错 |
| 13 | `npm run build` | 0 | `gate-build.sh`：`Build verification passed.`（产物权限与 CLI 入口健康度确认） |
| 14 | `node scripts/run-unit-tests.mjs tests/unit/docs-static-check.test.js tests/unit/adr-status-drift.test.js tests/unit/governance-invariants-lint.test.js tests/unit/pre-review-check.test.js tests/unit/write-scope-guard.test.js tests/unit/adr-0030-m1-contract-gate1.test.js tests/unit/slimming-wave0-guardrails.test.js` | 0 | TAP：tests 95、suites 21、pass 95、fail 0、cancelled 0、skipped 0、todo 0；duration_ms 21833.786292 |
| 15 | `./bin/loopx-flow pre-review --l0-only --json` | 0 | `ok:true`、`status:"passed"`；L0 9 个检查项全部 `ok:true` 且 `violations:[]`（syntax-and-hygiene、arch-layer-boundary、adr-and-context-index、write-scope-guard、pr-structured-consistency、governance-invariants-lint、verify-tree-drift-guards、package-metadata-guard、user-docs-onboarding-guard）；`affected:[]`、`skipped_l0:[]` |
| 16 | `git diff --name-only origin/main...HEAD` | 0 | 仅 16 个 docs/specs Markdown：Proposed ADR 文件、`docs/adr/README.md`、`docs/design/loopx-workflow-design.md`、`docs/prd/loopx-workflow.md`、胶囊 `00`–`05` 六文件、`slices/S1`–`S6` 六锚点 |
| 17 | `git status --porcelain` | 0 | 无输出（验证时干净工作树） |
| 18 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` 与 `shasum -a 256 specs/features/thin-shell-capability-adapter/slices/S*-contract.md` | 0 | 主契约 SHA256 为 `a62e345552e5de29599c52cd610ce3e757a7381803f2e79d471274ea17be8608`；六锚点 SHA256 见本节上方列表 |
| 19 | `git diff --check` / `git diff --check origin/main...HEAD` | 0 | 无尾随空白/EOF 额外空行告警 |

### 3.1 说明与解释

- **Proposed ADR 单文件窄 token 说明**: 任务指定新增带 `ADR-` 前缀的 Proposed ADR 文件；`docs-static-check.js` 的字面 `ADR-NNNN` 交叉引用校验按 `NNNN-` 起始文件名匹配，无法识别带 `ADR-` 前缀的文件，而 Phase 0 禁止修改检查器且要求机器写范围不采用宽通配。因此主契约 `Allowed Write Scope` 对 Proposed ADR 文件使用唯一受限单文件窄 token `docs/adr/ADR-003*-thin-shell-capability-adapter.md`：它不含目录级或 `**` 通配，仅匹配该单个文件名，`write-scope-guard` 可精确覆盖实际 diff 路径且拒绝 `docs/adr/**` 宽通配；变更文档中不书写该文件的字面编号路径，避免触发 `docs-static-check.js` 误报。该窄 token 不改变机器范围绑定强度，也不引入未来实现/回执路径。
- **Lint 输出记录器异常说明**: 在 R1 验证时直接运行 `npm run lint` 曾因本地命令输出记录器二次处理报 ESLint JSON 解析异常并返回 1；R1 与本轮 R2 均以 `rtk bypass npm run lint` 绕过输出压缩运行，`lint-runner` 完整输出 12/12 检查 + L0 guards + ratchet 全 PASS 且退出码 0。该现象归因于命令输出记录工具，不属于仓库 lint 规则失败；记录在此以保持证据透明。
- `docs-static-check.js` 对纯文档 diff 才返回 0/1；本 Phase 0 实际 diff 全为 16 个 docs/specs Markdown，故正常进入三项核验并全部通过。`docs-static-check.js` 读取 `git show HEAD:<file>`，因此验证在提交后的 HEAD 上执行。其 `adr_metadata` detail `2 个 ADR` 的口径是变更路径中 `docs/adr/` 下恰好 2 个文件（新增的带 `ADR-` 前缀 Proposed ADR 文件与 `docs/adr/README.md`），并非把未变更的既有 ADR 计入新增 ADR。
- `pre-review --l0-only --json` 输出在干净树上返回 `status:"passed"` 且 `violations:[]`；JSON `l0` 对象列出 9 个检查项且全部 `ok:true`。
- 环境事实（非 Phase 0 阻断）：R1 只读 `doctor` 记录的 `todo.user_gate` BLOCK 与 LoopX 2.4.4 版本差异来自本机环境，而非 Phase 0 文档变更；本轮 R2 未重跑 doctor、未修改环境、未运行写入型 `loopx-flow check`/change-quality 收据。
- 未运行完整全量 `npm run test:unit`（全仓单测）/`npm run verify`：为严格遵守“不触碰真实/global registry 与 live `.runtime/`”边界，仅运行与 Phase 0 文档/契约/守卫直接相关的 7 个单测文件（95 tests 全通过）及 `typecheck`/`lint`/`build`；全量套件与外部仓真实 tarball 旅程按契约留给实现切片在隔离环境验证并如实记录。已将 `npm run verify` 组成的四个硬门禁中 `typecheck`/`lint`/`build` 全部实测通过，单测采用相关子集而非全量。

## 4. Phase 0 边界与零污染证据

- **改动文件清单（验证提交，16 个纯 docs/specs Markdown）**:
  1. `docs/adr/` 下新增的带 `ADR-` 前缀 Proposed ADR 文件（Thin Shell Capability Adapter，ADR 0038；主契约以单文件窄 token 覆盖，以兼容现行 Active 索引 12/12 配额与 `docs-static-check.js` 校验口径）
  2. `docs/adr/README.md`（Proposed 待决区新增 0038 行，编码 `%2D` 链接，并更新说明段落）
  3. `docs/design/loopx-workflow-design.md`（追加第 14 节 Proposed 架构契约；另修复基线已有 `todo project` 表格行多出单元格的纯文档语法问题，见下）
  4. `docs/prd/loopx-workflow.md`（新增 4 条 Proposed 产品要求：`REQ-THIN-SHELL-1`、`REQ-CAPABILITY-NEGOTIATION-1`、`REQ-POLYFILL-CARRIER-1`、`REQ-GOVERNANCE-PACK-1`）
  5. `specs/features/thin-shell-capability-adapter/00-INDEX.md`
  6. `specs/features/thin-shell-capability-adapter/01-decisions.md`
  7. `specs/features/thin-shell-capability-adapter/02-prd.md`
  8. `specs/features/thin-shell-capability-adapter/03-stories.md`
  9. `specs/features/thin-shell-capability-adapter/04-contract.md`
  10. `specs/features/thin-shell-capability-adapter/05-evidence.md`
  11. `specs/features/thin-shell-capability-adapter/slices/S1-contract.md`（独立切片机器锚点：12 token）
  12. `specs/features/thin-shell-capability-adapter/slices/S2-contract.md`（11 token）
  13. `specs/features/thin-shell-capability-adapter/slices/S3-contract.md`（51 token，含 `tests/unit/baseline-hygiene-guards.test.js` 与 P1/P2/P5/P6 验证回执路径）
  14. `specs/features/thin-shell-capability-adapter/slices/S4-contract.md`（32 token，含 P7/P3/P4 验证回执路径）
  15. `specs/features/thin-shell-capability-adapter/slices/S5-contract.md`（30 token，含 P8/P9/P10 验证回执路径）
  16. `specs/features/thin-shell-capability-adapter/slices/S6-contract.md`（27 token）
- **零生产面变更**: 未修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/`；无测试文件变更；无新依赖；未修改 `docs-static-check.js`/`contract-spec.js`/`write-scope-guard.js` 等任何检查器。
- **零主机路径**: 改动文件无用户主目录绝对路径前缀（静态扫描与 docs-static/markdown 检查通过）。
- **零 registry/运行态污染**: 未写入/未变更 `~/.loopx/registry.global.json`，未触碰 live `.runtime/`，未在 linked worktree 创建第二份 `.loopx/registry.json`；R2 未运行任何写 registry 命令（历史 R1 只读 `doctor` 仅对 home `.loopx` registry 做只读枚举/读取，不产生写入/改动；本轮未重跑）。其余命令仅只读或使用本地文档/测试隔离临时目录。
- **零越权授权/合并**: 未运行实际 `approve contract`（Gate1）、`release-approve`（Gate2）或 `loopx-flow merge`；未向 `main` 直接推送；未自我审查、未自批授权码、未合并 PR；本阶段仅提交分支、推送分支并维护 Ready 非 Draft PR 供授权人评审。
- **零版本号/日期编造**: 未声称未来版本号、发布日期或排期；ADR 日期为实际记录日期 2026-12-21；未来实现切片仅用 `S1`–`S6` 标识；未伪造 LoopX Goal/Todo ID（契约 LoopX Goal 标注未绑定并说明由授权人决定）。
- **既有文档表格语法修复说明**: `docs/design/loopx-workflow-design.md` 的 `todo project` 表格行在基线即存在 6 个数据单元格而表头仅 4 列；由于 `docs-static-check.js` 检查变更文件的全部表格，且本 PR 修改该文件，本 PR 将该行多余单元格分隔符改为 `<br>` 归并到第 4 列（仅保留一个 4 数据列单元格），文字内容与先后顺序不变、无行为或语义变更；该修改在允许写范围 `docs/design/loopx-workflow-design.md` 内，属于让纯文档 PR 通过静态检查的最小语法修复。修改后 `docs-static-check` 的 `markdown` 项通过，基线设计语义未变。

## 5. Gate 1 只读 `--prepare` 与契约 SHA

- **实际 `approve contract`**: 未执行（禁止自授权；Gate1 仅授权人可触发）。
- **只读 `--prepare`**: 未执行。原因：Phase 0 不创建/绑定 LoopX Goal 或 Feature 状态，且本任务严格禁止触碰真实/global registry 与 live `.runtime/`；`approve contract --prepare` 涉及读取/关联运行态 registry 上下文，为避免任何潜在状态读取/写入风险，由授权人在正式 Gate1 时（必要时在隔离 `LOOPX_TMP_DIR` 下）执行。本文件不伪造其输出。
- **契约 SHA256（验证提交 `d13a4f3`）**: `a62e345552e5de29599c52cd610ce3e757a7381803f2e79d471274ea17be8608`（`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md`，未变更）。
- **内容冻结提示**: 本证据回填仅修改 `05-evidence.md`，不改 `04-contract.md` 或六个切片锚点内容；`04-contract.md` 与各锚点 SHA256 在回填提交后复算保持一致（Gate1 记录以冻结时重算为准，遵循 `REQ-CONTRACT-LOCK-1`）。
- **Gate2 / 合并**: 未运行 `release-approve`；未运行 `loopx-flow merge`；未创建或合并 PR 之外的任何状态写入；PR 以 Ready（非 Draft）形式交由授权人评审与 Gate1 决策。

## 6. 切片级验证计划指针

- 实现切片 S1–S6 的通用验证、专项验证矩阵与互斥写范围见 `04-contract.md` §4.2、§4.3、§6、§6.3（源码工具迁移调用方/CI/测试/旧路径 owner 矩阵）；AC 见 §2（`AC-S1-*`..`AC-S6-*`、`AC-X-*`）；切片故事愿景见 `03-stories.md`；每片机器范围以各自 `slices/Sn-contract.md` 独立锚点为准（单契约文件绑定，拒绝跨片并集/混合）。
- 每片证据须在实际实现 PR 中按真实命令输出记录；最终由 `Story-S6` 汇总入本文件，并验证 D6 源码 checkout 完整治理、真实 `npm pack` 外部仓离线旅程、delete-first 引用图审计、P1–P10 `retire_when` 求值状态与 B→R→D→E 退役回执链（含 P1/P2 的 D 上无 LoopX 安装态旅程验证回执）。
- 各切片不得修改冻结的 `00`–`04`；`05-evidence.md` 与 `slimming-baseline.json` 归 `Story-S6` 最终更新。

## 7. 环境事实与限制

- R1 只读 `./bin/loopx-flow doctor`（含前置环境体检）退出码 0；环境 LoopX 版本为 2.4.4（与设计/ADR 基线锚点 2.4.2 不同），唯一能力 BLOCK 为 `todo.user_gate`（环境 LoopX `loopx todo add --help` 缺少 `--claim-operation-id`/`--decision-outcome`）；另有 change-quality 资格 WARN（`thin-shell-capability-adapter-goal` 未注册/控制面异常，未建立或绑定 Goal）。本轮 R2 未重跑 doctor；这些属于运行环境差异与既有基线告警，不影响 Phase 0 纯文档规格交付，不构成 Phase 0 阻断；实现切片须以能力协商/fail-closed 实际结果为准并如实披露。
- 本 worktree 为 linked worktree；无第二份 `.loopx/registry.json`；R2 未运行任何写 registry 的命令（R1 只读 `doctor` 仅对 home `.loopx` registry 做只读枚举/读取，未写入/未变更）。后续切片 registry 相关测试须在临时目录/隔离 `LOOPX_TMP_DIR` 执行，绝不写真实/global registry。
- 本阶段未运行全量单测/真实 tarball E2E/实现切片专项套件（尚未存在）；已在 §3 如实列出实际执行的子集与结果，不将未运行项写为 PASS。
- 本阶段仅做文档与契约冻结前置工作；实现从 `Story-S1` 开始需等待 Gate1 授权冻结与 ADR 0038 的接受/命名裁决。

## 8. 最终回填记录

- **初始内容提交**: `a35e32caeb1ad89f871535ec5150cd10d3bb6543` — `docs(spec): thin-shell-capability-adapter Phase 0 spec anchor and proposed ADR 0038`。
- **R1 评审缺陷修复提交**: `2dfce3c6ecf46a899926fe3048f9734e15630c01` — `fix(spec): resolve R1 review defects in Phase 0 contract capsule`（修复 R1 六 P1 + 两 P2；其 `05-evidence.md` 曾将 R1-P1-06 记为两阶段 R→D 回执修复，该口径在 R2 已被 B→R→D→E 完整链取代，旧“已修复”表述不再成立）。
- **R2 评审缺陷修复提交**: `0fa8b170e35a4bd9ead483f8468addedf8d0de04` — `fix(spec): resolve R2 review P1 findings in Phase 0 contract capsule`；逐项闭环：
  - **R2-P1-01（自指回执 + 离线价值）**: 全部退役规则统一为可构造、非自指的 B→R→D→E 回执链：B 为既有不可变测试基线提交（实现/manifest/对等套件/fixtures），R 只新增 `retirement-receipts/<polyfill-id>.json` 且 `baseline_revision` = B、不含自哈希、不预填未来 D 结果，D 为 R 严格后代且完整 delete-first 并保留 R 回执，E 为 D 严格后代且只新增 `retirement-receipts/<polyfill-id>.verification.json` 绑定实际 B/R/D 提交、R 回执摘要、D tree/diff 摘要、`delete_first_verified`、D 零引用与 D 上真实无 LoopX 安装态旅程结果；回执缺失/摘要不符/指纹漂移/自哈希占位/E 缺失/在 D HEAD 重算已删套件均拒绝；通用治理引擎与仓库 pack 永久保留离线本地 L0/L1 与 fail-closed 写范围守卫，P1/P2 R 回执 `offline_value_check.required: true`，E 验证回执记录 D 上 `no_loopx_installed_package_journey: "pass"`（附真实 command/exit_code/observed），缺 E/旅程失败即禁止退役。同步更新 ADR D2.4/D2.5、Design §14.3/§14.4、PRD `REQ-POLYFILL-CARRIER-1`、`01` D2.4/D2.5、`02` FR-2/FR-6、`03` S3/S5/S6、`04` §7.1/§7.3/§7.4/§7.5/§8.2/§9/§10 与 `00`。
  - **R2-P1-02（7 行并集跨片混合 + 宽通配）**: 删除主契约 7 行 `Allowed Write Scope` 并集；主契约只声明 16 个 Phase 0 文档范围 token（15 个精确文档路径 + Proposed ADR 单文件窄 token `docs/adr/ADR-003*-thin-shell-capability-adapter.md`，后者因任务指定 `ADR-` 前缀文件名与 `docs-static-check.js` 仅识别 `NNNN-` 文件的既有校验口径而受限使用，仅匹配单文件且无目录级/`**` 通配）；新增六个独立 `slices/S1-contract.md`…`S6-contract.md` 机器锚点，各仅含自身 §6.1 行精确 token；明确 `write-scope-guard check-subset` 按单个 `--contract` 文件绑定范围，实测主契约正例、六锚点正例与负例，以及全部 30/30 有序跨片 `Si ∪ Sj` 负例均为 exit 1；PR 声明范围须等于自身锚点范围。同步更新主契约顶部/§4.1/§5/§6/§9/§10、`00`、`01` D0/D5、`03`、六锚点及 Design §14.7。
  - **R2-P1-03（A1 真值表矛盾）**: 将 13 行权威 A1 裁决表跨 ADR D1、Design §14.2、PRD `REQ-CAPABILITY-NEGOTIATION-1`、`01` D1、`02` FR-1/FR-6、`03` S2、`04` §7.0 完全对齐；明确 `status_floor` rank（`experimental`(0) < `compatibility-facade`(1) < `active-preview`(2)，manifest 缺失/枚举外 fail-closed）、`default_enabled`/显式启用证据、`provider_state.ready`、探针兼容性相互独立；`status_floor: experimental` + 显式启用 + provider ready + 探针通过判 `native`；已声明 + provider 未就绪判 `blocked`（不得当缺失/走 polyfill/不重试）；已声明 + 默认关闭/未知且无显式启用证据判 `blocked`；仅能力明确不存在/未声明或目标协议明确 `not_declared` 才进入 polyfill 开关路径；保留 legacy 2.3.0 四探针组合；删除“experimental/默认关闭/枚举外”一句概括阻断与把 provider 未就绪归类缺失的矛盾表述。
  - **R2-P1-04（S3 `baseline-hygiene-guards` 写范围与 sandbox）**: 将 `tests/unit/baseline-hygiene-guards.test.js` 纳入 S3 §6.1 行、S3 独立锚点（51 token）、§6.3 lint-runner 行与 AC-S3-4，并要求 S3 更新该测试的 `makeSandbox` 以复制真实 pack 实现 `lib/packs/loopx-workflow/tools/lint-runner.js` 及必要依赖（或受控链接真实实现，禁止重复实现），同时保留全部负向变异断言；补齐 S3/S4/S5 的 10 个 `retirement-receipts/<polyfill-id>.verification.json` 验证回执路径到对应 §6.1 行与锚点；同步更新 `03` S3/S6、Design §14.5 与 `00`。
  - **R2-P1-05（`capability_id` 语义冲突）**: 统一 ADR、Design 与 `04-contract.md`（及 PRD、`01`、`02`、`03`、`00`）的 `capability_id` 语义：已确认能力必须为目录/探针可验证的非空字符串；未确认能力的唯一表示是 JSON `null` + `protocols: []` + `must_be_declared: true`，不得使用空串/占位/伪造 ID，`null` 时 `protocols` 必须为空且 `must_be_declared` 必须为 true，禁止原生委托且 `retire_when` 恒 false；校验器 fixture 须接受该唯一形态并拒绝空/占位/伪造 ID、`capability_id: null` 伴随非空 `protocols`、以及缺少 `must_be_declared: true` 的形态。
  - **R1 证据事实修正**: 删除旧版 `05-evidence.md` 中“R1-P1-06 已修复”与“7 行 `Allowed Write Scope` 并集 / 156 token / Phase 0 四文档”等已被 R2 方案取代的陈述；本轮证据按 16 个文档范围 token、六锚点（12/11/51/32/30/27）与真实 30/30 跨片负例矩阵重新记录。
- **R3 评审 P2 修复提交（本轮验证对象）**: `d13a4f3de26c6eb13be774349e5c3950d807e53f` — `fix(spec): resolve R3 anchor AC and scope wording`；仅修改六个切片锚点两处文案/引用：
  - **R3-P2-01（锚点 AC 引用）**: 将六个锚点中带重复 S 前缀的错误 AC 引用替换为主契约真实 AC ID 范围 `AC-S1-1..AC-S1-3`、`AC-S2-1..AC-S2-3`、`AC-S3-1..AC-S3-4`、`AC-S4-1..AC-S4-3`、`AC-S5-1..AC-S5-2`、`AC-S6-1..AC-S6-3`；全仓无重复 S 前缀 AC 引用残留，引用 ID 均存在于 `04-contract.md` AC 矩阵。
  - **R3-P2-02（S2–S6 锚点 Scope 自排斥文案）**: 将 S2–S6 锚点 Scope 段改为“本锚点也不授权其它切片（`S1`–`S6` 中除自身外的切片）或 Phase 0 文档”，各锚点仍只授权自身 `Story-Sk`，S1 保持不授权 `Story-S2`–`Story-S6`；写范围 token 集合/数量（主契约 16；S1–S6 为 12/11/51/32/30/27）未变，30/30 跨片负例仍全部 exit 1。
  - 本次 R3 复跑 `git diff --check`、`docs-static-check`（16 files 全 pass）、`contract-spec verify`（主契约 + 六锚点）、`write-scope-guard check-subset`（主契约/六锚点正例及六个负例、30/30 跨片负例）、`npm run lint`（12/12，1111 ms）、`pre-review --l0-only --json`（9 项 L0 全 pass）、`arch-guard`、`typecheck`、`build` 与 7 个单测文件（95/95 pass，duration_ms 21833.786292）全部通过；锚点 SHA256 随文案更新。
- **证据回填提交**: 仅修改本文件（`specs/features/thin-shell-capability-adapter/05-evidence.md`）；紧随验证提交 `d13a4f3de26c6eb13be774349e5c3950d807e53f` 之后形成最终 HEAD。回填后在最终 HEAD 上复跑 `docs-static-check --base origin/main --head HEAD --json`、`contract-spec verify`、`write-scope-guard check-subset`、`./bin/loopx-flow pre-review --l0-only --json`、`git diff --check` 与 `shasum -a 256`（确认 `04-contract.md` 与锚点 SHA 未变），实际结果记录于 PR 正文与协调报告；由于回填不修改 `04-contract.md`、锚点与其他契约内容，`AC-P0-2`/`AC-P0-3` 的语义结论保持一致。
- **PR 信息**: 分支 `feature/thin-shell-capability-adapter/phase0-contract-capsule` 推送后维护 Ready（非 Draft）PR 针对 `main`；PR 编号/URL（#234）、最终 40 位 HEAD_OID 与状态摘要记录于交付报告与 PR 正文。
- **未解决/人工介入项**: 需授权人评审 ADR 0038 并决定接受/命名迁移（如迁移 Active 命名需同步调整配额与引用）与 Gate1 授权；实现切片 S1–S6 尚未开始（符合 Phase 0 预期）；本机环境 `todo.user_gate` BLOCK 与 LoopX 版本差异属环境事项，由后续环境维护处理。
