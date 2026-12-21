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
| 行内 shortcut 现状 | `wf:lib/domain/feature-identity.js:L78`（`target=ADR-0036; remove-by=Wave-4`） |
| 行为契约与机械约束 | `wf:lib/contract-spec.js`、`wf:lib/write-scope-guard.js`、`wf:scripts/docs-static-check.js`、`wf:scripts/arch-guard.js`、`wf:scripts/lint-runner.js`、`wf:lib/workflows/pre-review-check.js` |

> 上述 `ADR-0036` 出现在既有源码引用文本中（对应 Active 既有 ADR 文件，引用合法）；本文不新增对非 Active 前缀文件名的字面引用。

## 3. Phase 0 本地验证

- **验证执行提交**: 待回填（初始文档提交后执行，见 §8 最终回填说明）
- **工作树状态**: 待验证
- **契约 SHA256**: 待回填

| # | 命令 | 退出码 | 关键输出/结论 |
|---|---|---|---|
| 1 | `./bin/loopx-flow doctor`（只读，编辑前后环境检查） | 待验证 | 待回填 |
| 2 | `node scripts/docs-static-check.js --base origin/main --head HEAD --json` | 待验证 | 待回填 |
| 3 | `node lib/contract-spec.js verify --contract specs/features/thin-shell-capability-adapter/04-contract.md --stories specs/features/thin-shell-capability-adapter/03-stories.md --json` | 待验证 | 待回填 |
| 4 | `node lib/contract-spec.js write-scopes --contract specs/features/thin-shell-capability-adapter/04-contract.md` | 待验证 | 待回填 |
| 5 | `npm run lint` | 待验证 | 待回填 |
| 6 | `node scripts/arch-guard.js` | 待验证 | 待回填 |
| 7 | 相关单测（docs-static-check / adr-status-drift / governance-invariants-lint / pre-review-check / write-scope-guard / adr-0030-m1-contract-gate1 / slimming-wave0-guardrails） | 待验证 | 待回填 |
| 8 | `npm run typecheck` | 待验证 | 待回填 |
| 9 | `npm run build` | 待验证 | 待回填 |
| 10 | `./bin/loopx-flow pre-review --l0-only --json` | 待验证 | 待回填 |
| 11 | `git diff --name-only origin/main...HEAD` | 待验证 | 待回填 |
| 12 | `git status --porcelain` | 待验证 | 待回填 |
| 13 | `shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md` | 待验证 | 待回填 |

### 3.1 说明与解释

- 待回填实际观察输出、环境差异、非阻断项与命令限制。
- `docs-static-check.js` 对纯文档 diff 才返回 0/1；若 diff 含非 docs/specs 文件会返回 3 并拒绝（本 Phase 0 预期为纯文档 diff）。
- `npm run lint` 含主机绝对路径卫生/边界泄露/ADR 双向索引/治理不变量/VerifyTree 漂移/包元数据/L0 棘轮等检查；结果按实际输出回填。

## 4. Phase 0 边界与零污染证据

- 改动文件（待回填 `git diff --name-only origin/main...HEAD`）：预期仅 10 个 docs/specs Markdown：`docs/adr/` 下带 `ADR-` 前缀的 Proposed 文件、`docs/adr/README.md`、`docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`、`specs/features/thin-shell-capability-adapter/{00-INDEX,01-decisions,02-prd,03-stories,04-contract,05-evidence}.md`。
- 零生产面变更：未修改 `package.json`、`bin/`、`lib/`、`scripts/`、`tests/`、`skills/`、`templates/`、`slimming-baseline.json`、`.github/`。
- 零主机路径：changed files 无用户主目录绝对路径前缀。
- 零 registry/运行态污染：未读取或写入 `~/.loopx/registry.global.json`，未触碰 live `.runtime/`，未在 worktree 创建 `.loopx/registry.json`；所有命令仅只读或本地文档检查。
- 零越权授权/合并：未运行实际 `approve contract`、`release-approve`、`loopx-flow merge`；未推送 `main`；未自我审查/批准。
- 零版本号/日期编造：未声称未来版本号、发布日期或排期；ADR 日期为实际记录日期；契约中的未来切片仅用 `S1`–`S6` 标识。
- 既有文档表格语法修复说明：`docs/design/loopx-workflow-design.md` 的 `todo project` 表格行在基线已存在多出单元格（6 数据列 vs 4 列表头），因本 PR 修改该文件会被 `docs-static-check` 全文件表格列数检查阻断；本 PR 仅将该行多余单元格分隔符改为 `<br>` 归并到第 4 列，保持文字内容与顺序不变，无行为/语义变更（属允许写范围内的纯文档语法修复）。

## 5. Gate 1 只读 `--prepare` 与契约 SHA

- **实际 `approve contract`**: 未执行（禁止自授权；Gate1 仅授权人可触发）。
- **只读 `--prepare`**: 待回填（若执行，仅在隔离 `LOOPX_TMP_DIR` 下运行并如实记录；若未执行或环境不具备，记录原因；绝不写入批准标记/registry/契约）。
- **契约 SHA256**: 待回填（`shasum -a 256 specs/features/thin-shell-capability-adapter/04-contract.md`；冻结后由 Gate1 记录最终哈希）。
- **Gate2 / 合并**: 未运行 `release-approve`；未运行 `loopx-flow merge`；未创建或合并 PR 之外的任何状态写入。

## 6. 切片级验证计划指针

- 实现切片 S1–S6 的通用验证、专项验证矩阵与互斥写范围见 `04-contract.md` §4.2、§4.3、§6；AC 见 §2（`AC-S1-*`..`AC-S6-*`、`AC-X-*`）；切片故事愿景见 `03-stories.md`。
- 每片证据须在实际实现 PR 中按真实命令输出记录；最终由 `Story-S6` 汇总入本文件，并验证 D6 源码 checkout 完整治理、真实 `npm pack` 外部仓离线旅程、delete-first 引用图审计与 P1–P10 `retire_when` 求值状态。

## 7. 环境事实与限制

- 编辑前只读 `./bin/loopx-flow doctor`（预检）退出码 0；环境 LoopX 版本为 2.4.4（与 Design/ADR 基线锚点 2.4.2 不同），`todo.user_gate` 检查因环境 LoopX `loopx todo add --help` 缺少 `--claim-operation-id`/`--decision-outcome` 而报 BLOCK，但 doctor 整体退出码仍为 0。该事实属于运行环境差异，不影响 Phase 0 纯文档规格交付，不构成 Phase 0 阻断；实现切片在真实环境运行时须以能力协商/fail-closed 结果为准并如实披露。
- 本 worktree 为 linked worktree；无第二份 `.loopx/registry.json`；所有 registry 相关测试如后续切片执行须用临时目录/隔离环境，绝不写真实/global registry。
- `docs-static-check.js` 读取 `git show HEAD:<file>`，因此必须先在提交后的 HEAD 上运行；证据回填会产生仅 `05-evidence.md` 的后续提交，最终验证在回填后的 HEAD 上复跑并在此如实记录提交关系。

## 8. 最终回填记录

- 待回填：初始提交 SHA、最终证据提交 SHA、最终 HEAD 复验命令结果、PR 编号/URL（PR 创建后记录于 PR 正文/协调报告；如需可在此补记编号但不得伪造 URL）。
