# Changelog

本文件记录 LoopX 应用编排层的对外交付。格式参考 Keep a Changelog，版本号遵循语义化版本。

## [1.2.0] - 2026-12-14

V1.2.0 是紧接 `v1.1.2`（`7a22723c0082ddc0d20db6a5c3704ece4330b3e6`）的「纯管线 R」正式版：一条主线把「30 秒可读证据」与「精准复审闭环」做成可机检的确定性链路——PR 正文固定六问 + `Real-vs-Mock` 验证矩阵、`05-evidence.md` 16 字段/六态证据、`--verify-fixes` 独立验证周期、精确 HEAD CI 就绪强门禁与 Mode A formal review 生产接线。基线为 `origin/main@bc3a1746c91795c159df7655d1ab402a3c7900a1`（PR #209 合并提交）。本发版 PR（`release/v1.2.0-prep`）严格 5 文件、零新 ADR、零依赖树变更；Gate2 签批、Tag 与 GitHub Release 由 Owner 执行。

### 新增 · Wave 1A（PR #210，合并提交 `5c70447d7d737aab0cae38448e3680e22c96cc00`，精确 HEAD `00694a48309d11c91874f4f51d4de08f2a0d2776`，14 文件 `+2925 / −39`，Gate2 `#7676193442`）

- **#133 独立验证周期 `--verify-fixes`（ADR-0026 V1.2 Amendment）**：新增 `lib/review/verify-fixes.js` 确定性状态机——仅在常规对抗审查用满 `review.max_rounds` 且当前精确 HEAD 存在严格 `change-quality` 收据时启动；最多 2 个验证周期（同 HEAD 幂等 upsert，只接受 REST 数字评论 ID，GraphQL `IC_...` Node ID 会 404）；`manifest_hash` 取自验证轮之前历史未闭环 P0–P2 的稳定键集合，防删除/重排复用；逐条 `fixed` / `reproducible` / `obsolete` 分级证据核销，`declined` 仅人类 `accepted_by` 可给；新 P0/P1 立即 `NOT_VERIFIED`；`review-verify` 标记经 `review-summary` 终局消费，`auth-gate.reviewVerifyApproval` 对内嵌 JSON 做 pr/head/verdict/manifest 交叉校验并对分级证据做终局侧同等校验。
- **#176 CI 就绪强门禁与凭证语义（B1/B2/B3）**：`review` / `authentic-review` 启动前核验精确 HEAD `commits/<sha>/check-runs`，真实空 / `pending` / `in_progress` / `queued` 一律 fail-closed，同名重跑按最新去重（绿转红仍阻断，`--allow-pending-ci` 仅诊断降级、失败永不豁免）；`prompt-builder` 固定注入凭证绑定语义表与可复现只读命令清单；薄宿主 Reviewer 型号声明服从 `LOOPX_REVIEW_MODEL` / `LOOPX_REVIEW_PROVIDER`，缺失时宿主补齐并做 P3 归一化去重。

### 新增 · Wave 1B（PR #209，合并提交 `bc3a1746c91795c159df7655d1ab402a3c7900a1`，精确 HEAD `6b10b7529927b7fbc54c7afd5fb1eabeab87b457`，19 文件 `+2228 / −77`，Gate2 `#7681908359`）

- **#44（承接 superseded 旧 PR #181）PR 六问 + `Real-vs-Mock` 全链路闭环**：`lib/pr/body-generator.js` 零 I/O 纯渲染六问与含 `Real-vs-Mock` 列的验证矩阵，`evidence-builder.js` / `pr.js` 提供真实输入；L0 `pre-review-check.js` 的 `checkSixQuestionContract` 在整篇去代码块正文定位 `### 验证矩阵`，同时兼容生成器「矩阵在六问前」与模板「矩阵在六问内」两种顺序，形成生成器 ↔ L0 离线机检闭环；静态伪造「已通过」、缺矩阵段落或缺 `Real-vs-Mock` 列均 fail-closed。
- **`05-evidence.md` 16 字段 / 六态结构化证据**：`quality-ingest.js` 输出 16 字段证据表与六态状态，5 触发源 Freshness 矩阵（stale 行 Freshness 同步标 stale）、`REQ-TRACE-3` WARN、运行态 `evidence_refs` 过滤；docs-only 判定对齐 ADR-0026，package-lock 漂移只比对门禁 head 之后的依赖 blob。
- **Mode A Formal Review 生产接线**：`review.js → host-delegation.js` 端到端走 `POST pulls/<pr>/reviews`，以精确 `commit_id === head` 绑定并做严格远端 GET readback + `reviewMarker` 校验（远端正文截断或缺 marker 一律 fail-closed），自批 APPROVE 零 POST 拒退；`resolveActors` 由生产 `ctx.gh` 实现；删除无调用方的 `defaultSubmitDeps` 死代码；Mode B 默认路径与 Wave 1A `--verify-fixes` 零回归。
- **`respond.js` 精确 head fail-closed**：缺精确 head 对应评审产物时拒绝回退旧 artifact。
- **`AcceptanceTree` 新增 `review-evidence` L1-Quick 节点**，纳入离线机检。

### 工程过程与反事实实证（如实记录）

- PR #210 与 PR #209 均经历 **3 轮 Codex 独立对抗性审查**，每轮均拦截了高危缺陷：例如 GraphQL `IC_...` Node ID 直接传入 REST `PATCH` 导致 404、`review.js` Mode A formal review 未真正接线、生成器与 L0 矩阵段落顺序冲突、formal readback 回落本地草稿等。两 PR 最终均在精确 HEAD 上以**纯 `exact_review`**（0 条 `review-summary`、0 灰区）合入。
- Wave 1B rebase 到 `5c70447d` 后，为同步补齐 P1-1 `review.js` 接线改变了 diff，因而**正当触发全新精确 HEAD 独立复审**（旧 APPROVE 不自动继承）；`v1.1.2` 的 `patch_id_rebind` 机制未受影响，仍由 `tests/unit/approve-authenticity-hardening.test.js` 全绿守护。

### 已知边界（未验证项，不粉饰）

- 真实 GitHub **双账号 Mode A `APPROVE`** 与分支保护切换到 `independent` 模式的端到端实测，留待后续切离 `single_owner` 时验证；本版 Mode A 路径由离线/替身单测与 GET readback 逻辑守护。

### 版本

- `package.json` 与 `package-lock.json` 由 `1.1.2` 升为 `1.2.0`，共 3 处版本字段（`package.json` 1 处 + `package-lock.json` 顶层与 `packages[""]` 2 处），依赖解析不变。
- `tests/unit/fail-closed-hardening.test.js` 的 ADR-005 版本断言同步至 `1.2.0`（严格先红后绿：先改断言得 expected `1.2.0` / actual `1.1.2` 红灯，再升版变绿）。
- 本发版 PR 仅含版本、CHANGELOG、Release Notes 与版本断言，**不含任何新 ADR 变更**，零 tracked `cli-surface-proof.*`。

### 历史收口（附证据，PR 正文不使用 `Closes #`）

- 旧 PR `#181`（`review-evidence-closure` 规格包，Gate1 pending）由 PR `#209` 规范重落地取代，作为 superseded 记录。
- Issue `#133`、`#176` 由 PR `#210` 的精确 HEAD 独立 APPROVE 与 Gate2 `#7676193442` 实证闭环；Issue `#44` 由 PR `#209` 的精确 HEAD 独立 APPROVE 与 Gate2 `#7681908359` 实证闭环。收口动作由 Owner 执行。

## [1.1.2] - 2026-12-13

V1.1.2 是紧接 `v1.1.1`（`ef6363cb0ebdfa94e7e88452c1d37bb48e38fee0`）的管线 G 安全补丁版：一次性封死 Mode B 审批链上 5 处可让未审查 HEAD 合入主干的 Approve 绕过，并把「审批真实性」从散落的字符串判断收敛到 `auth-gate.js` 单一裁决权威，同时落入 L0 → L1-Quick → L1-Premerge 分层验证树。本版不含任何 ADR 变更。

### 安全修复（PR #207，合并提交 `c72ef661c3523b534eed256b7a4a0ea3cecd22b0`，16 文件 `+1480 / −66`）

- **取消 Round 1 单轮无条件放行**：`resolveReviewGate` 不再因 `rounds < 2` 就直接放行任意 HEAD；任何轮次都要求当前 HEAD 上存在 `accepted_by` 发布的真实 APPROVE。
- **`review-summary` 从无条件短路转为受控终局凭证**：summary 不再一出现即放行，必须正文合格、遗留 P0–P2 为 0，且当前 HEAD 另有线上真实 APPROVE（或未来 V1.2 #133 的 `review-verify`）；保留向后兼容的 `verified_summary` 路径。
- **`prLatestVerdict` 按时间序取最新并交叉核验 `findings_json`**：同一 HEAD 存在多条评论时不再取最早一条；评论正文 verdict 与 `loopx-review-findings` JSON 冲突、或存在未闭环 P0–P2 时一律 fail-closed。
- **`emitSummary` 以线上评论为权威源**：`--reports-file` 只能补充线上已存在的 HEAD，禁止注入线上不存在的 HEAD 或把 `REQUEST_CHANGES` 篡改为 `APPROVE`。
- **`resolveReviewGate` 打通 ADR-0021 `patch_id` 纯 rebase 复审继承**：`gate2_rebind=patch_id` 且 `verifyGate2Rebind` 验真通过时，可复用历史已审 HEAD 的真实 APPROVE；暗改内容、契约漂移或纪元漂移仍 fail-closed。

### 分层验证（ADR-0034）

- **L0（`npm run lint` 11/11 PASS）**：`scripts/arch-guard.js` 新增单一裁决权威守卫；`lib/infra/acceptance-rules.js` 与 `scripts/lint-runner.js` 新增禁短路反模式静态扫描与治理面 `drift_guard`；`lib/domain/acceptance-tree.js` 新增 L0 节点 `governance-invariants-lint`（`--governance-invariants`），`[10/11] 治理不变量` 与 `[11/11] 审批真实性结构化接口接线` 均纳入门禁。
- **L1-Quick**：`tests/unit/approve-authenticity-hardening.test.js`（22 用例）与 `tests/unit/governance-invariants-lint.test.js`（14 用例）共 **36 条反事实红→绿单测**挂到 `gate-and-auth` / `review-governance` 节点，纯离线、不触网。
- **L1-Premerge**：新增 `approval-authenticity-premerge` 节点与只读 `inspectApprovalAuthenticity`，`merge` / `close` 通过同一函数消费审批真实性结论，输出 `VERIFIED_EXACT_APPROVE` / `VERIFIED_SUMMARY` / `VERIFIED_PATCH_ID_REBIND` / `INVALID_OR_UNVERIFIED` 四态。

### 反向实证（实测，非估算）

- PR `#207` 在精确 HEAD `6507162dc736d940730ebaf55c90b5c7067e8d8c` 上经独立审查（`#issuecomment-7669351142`，正文 `English verdict: APPROVE`，findings JSON verdict=APPROVE）与 Owner Gate2（`#issuecomment-7669432524`，head 精确绑定）合入。
- Gate2 签署时（`2026-12-13T09:04:10Z`）PR 上尚无任何 `review-summary`，放行依据为 `exact_review`；`2026-12-13T09:07:45Z` 由 review 流程补发的终局汇总（`#issuecomment-7669482189`）按路径优先级仅作后备凭证，合入时间 `09:08:36Z`。
- 本工作区以只读 `inspectApprovalAuthenticity(ctx, 207, '6507162d…')` 实跑，返回 `status=VERIFIED_EXACT_APPROVE`、`review.source=exact_review`、`gate2.source=exact`（原始输出见 `docs/releases/v1.1.2.md`）。

### 版本

- `package.json` 与 `package-lock.json` 由 `1.1.1` 升为 `1.1.2`，共 3 处版本字段（`package.json` 1 处 + `package-lock.json` 顶层与 `packages[""]` 2 处），依赖解析不变。
- `tests/unit/fail-closed-hardening.test.js` 的 ADR-005 版本断言同步至 `1.1.2`（先红后绿：改 `package.json` 后 0 pass / 1 fail，改断言后 1 pass / 0 fail）。
- 本次发版 PR（`release/v1.1.2-prep`）仅含版本、CHANGELOG、Release Notes 与版本断言，**不含任何新 ADR 变更**，零 tracked `cli-surface-proof.*`；Gate2 签批、Tag 与 GitHub Release 由 Owner 执行，本 PR 不自批、不合并、不打 Tag、不发 Release。

### 后续版本边界

- **V1.2**：#133 `review-verify` 结构化 findings 交叉校验落地后，补齐 summary 之外的独立复审凭证。
- **V1.3+**：待 LoopX 底座成熟后再对齐重型双树。

## [1.1.1] - 2026-12-13

V1.1.1 是紧接 `v1.1.0`（`bd2396a4e0490c11398eb29b7298bf924edd96ce`）的收尾补丁版：打通 `loopx-flow close` 对单 PR 已合入 Feature 的自动归档链路，修复 `cmdArchive` 的幂等重入与 feature 名校验，并把 `specs/features/` 下 13 个历史滞留胶囊（76 个文件）字节无损归档。本版不含任何 ADR 变更。

### 修复

- **`close` 单 PR Feature 自动归档（PR #205，合并提交 `83ab323a0b11aad7af378363f4dacf741648f10c`）**：根治单 PR Feature 合入后 `loopx-flow close <feature>` 被 `[MISSING_PR_PROGRAM_SNAPSHOT]` 永久阻断的断层。`lib/adapters/gh.js` 新增 `listAllPulls()`，以 `gh api --paginate --slurp` 全量分页读取 PR（防 `--limit` 截断误判）并新增 `getCommitCheckRuns()` 读回真实 check-runs；`lib/pr-program.js` 新增归属判定（`feature/<feature>`、`feature/<feature>/<slice>` 分支或 `loopx-meta.feature`）、权威 `contract_sha` 提取与单 PR `loopx_pr_program_snapshot_v0` 构造；`lib/workflows/merge.js` 的 `cmdClose` 在无 `--snapshot` 且无 PR Program baseline 时自动读回。仅当归属 PR 有且仅有一个、已 `MERGED`、无多 slice 信号、契约绑定与当前 `04-contract.md` 一致、真实 checks 全通过且审查证据精确绑定当前 head 时才放行；多 PR / 未合入 / 契约漂移 / 缺证据一律 fail-closed，胶囊不动。
- **`cmdArchive` 四态幂等重入（PR #205，`lib/workflows/core.js`）**：仅归档区存在 → 幂等 exit 0；活跃与归档同时存在 → fail-closed 非 0，拒绝嵌套覆盖；仅活跃目录存在 → 正常归档；两侧皆缺失 → fail-closed 非 0，不再以 exit 0 掩盖错误输入。`merge` 的归档分支同步收紧为同样的双边共存 fail-closed。
- **feature 名路径穿越白名单（PR #205）**：`close` / `archive` 统一校验收紧为单一安全路径段，`../`、`/`、`\`、`.`、`..` 与空值退出码 2。

### 安全硬化（PR #205，3 轮 Codex 对抗性复审）

- **Round 1（head `1984c4cf6a10`，F1–F5）**：全量分页防 100 条截断；`contract_sha` 只采信 PR 权威绑定并与当前契约比对，守住 Contract v1→v2 保鲜；`checks` / `review` 改为真实 check-runs 与 review 读回；archive 双边皆缺失 fail-closed；feature 名白名单。
- **Round 2（head `4c676bd5b7db`，F6/F7/P3）**：Gate2 校验完全收口到 `auth-gate.js` 的 `releaseAuthorizationOk`（身份 == `accepted_by`、marker 精确到 PR 与 head、`gate/mode/head/contract_sha/principal/risk_acceptance/authorization_mode_epoch` 全匹配、先剥离 fenced code block），`close` 不再解析任何评论文本作为契约绑定；审查证据复用 `merge` 同口径谓词（Mode B `reviewGateOk` + 有效 Gate2；Mode A `modeAReviewOk` 要求非作者、`commit_id === head`、最终 `reviewDecision === APPROVED`）；胶囊文件数按实测由 78 更正为 76。
- **Round 3（head `a568c29c3b6b`）**：独立对抗性复审 APPROVE，零阻塞项；仅留两条非阻塞 P3 硬化建议（自动读回校验 PR base 是否为默认主干、PR 写域清单补全）。

### 归档

- 13 个历史滞留胶囊（`acceptable-tree-l0-l1`、`authentic-review-pipeline`、`change-quality-failclosed`、`cli-flow`、`core-gates-hardening`、`delivery-review-merge-lock`、`fail-closed-hardening`、`hard-guard`、`loopx-ecosystem-alignment`、`native-dispatch-deep-integration`、`review-pipeline-remediation`、`review-pipeline-throttle`、`thin-review-adapter`）共 **76 个文件 100% `git mv` 纯 rename** 至 `specs/archive/`，历史文件（含 `04-contract.md`）字节不变；归档后 `specs/features/` 仅余 `.gitkeep`（0 滞留胶囊）。
- 新增 `tests/unit/close-archive-idempotency.test.js`（26 用例），覆盖单 PR 自动归档、OPEN / 零归属 / 多 PR fail-closed、archive 四态矩阵、归属与快照纯函数校验；`tests/unit/workflow.test.js` 同步更新。

### 版本

- `package.json` 与 `package-lock.json` 由 `1.1.0` 升为 `1.1.1`，共 3 处版本字段（`package.json` 1 处 + `package-lock.json` 顶层与 `packages[""]` 2 处），依赖解析不变；`tests/unit/fail-closed-hardening.test.js` 的 ADR-005 版本断言同步至 `1.1.1`（先红后绿：改 `package.json` 后 4 pass / 1 fail，改断言后 5 pass / 0 fail）。
- 本次发版 PR（`release/v1.1.1-prep`）仅含版本、CHANGELOG、Release Notes 与版本断言，**不含任何新 ADR 变更**，零 tracked `cli-surface-proof.*`；Gate2 签批、Tag 与 GitHub Release 由 Owner 执行，本 PR 不自批、不合并、不打 Tag、不发 Release。

### 后续版本边界

- **V1.2**：30 秒可读证据与精准复审闭环。
- **V1.3+**：待 LoopX 底座成熟后再对齐重型双树。

## [1.1.0] - 2026-12-13

V1.1.0 的唯一主线是「治理与顺滑合入」：把 `v1.0.0` 遗留的 Gate2 fail-open、命名漂移与 ADR 状态漂移一次性收口。全部改动以默认关闭（byte-identical off）为前提，开启后 fail-closed 覆盖所有可解析 Goal 的 PR；本版不新增任何未在 `docs/adr` 落档的治理规则。

### 治理

- **`ADR-0022` 合入前核验 change-quality 严格收据（PR #202，合并提交 `26b29156442742fca2479c7ecb3e7c55b6787898`）**：新增 `merge_require_quality_receipt`，默认关闭时逐字节回退；开启后统一覆盖 Feature 与 Issue R1/R2 全部可解析 Goal 的 PR，要求 `ok=true`、`status=valid`、收据与 head 绑定、`base_commit` 一致，封死 `v1.0.0` 唯一的 Gate2 fail-open。同步以结构化 `ADR_CHECK` 计划替代字符串协议（短 ADR ID 对 `docs/adr` 与 PR diff 做唯一匹配，消除 404），并支持标准英文 verdict 尾注且保持 fail-closed；落地 `REQ-QUALITY-4` / `REQ-ADR-REF-1` / `REQ-REVIEW-VERDICT-1`（supersedes #113，Refs #126）。
- **`ADR-0021` Gate2 授权复用 `gate2_rebind=patch_id`（PR #203，合并提交 `4e069972fef110675e22d11e13d56a52794223a3`）**：默认关闭时逐字节回退；开启后仅当 `signedHead` 是祖先、`signedHead..HEAD` 的首父链无新增非合并提交、每个合并提交的非第一父 `p2..pn` 全为目标 base 的祖先，且 post-image blob OID 与 `git patch-id --verbatim` 双指纹一致时复用既有 Gate2 授权；rebase、force-push、改码、`contract_sha` 或纪元漂移一律 fail-closed，12 项安全对抗零 fail-open。
- **`ADR-0020` 授权模式切换与纪元失效（PR #203）**：新增 `loopx-flow config set authorization-mode <single_owner|independent>`，显式确认 + 原子写保留其余配置；轮换 `authorization_mode_epoch` 使旧的 Gate1/Gate2/`adr-accepted` 立即失效，且切回原模式不复活旧授权；无纪元存量仓库保持 100% 兼容（Refs #126、#81，supersedes #110、#99）。
- **ADR 状态收口（PR #203）**：一次性将 `0017` / `0024` / `0025` / `0026` 置为 `Accepted`，连同本轮 `0020` / `0021` / `0022`，全仓 `doctor` 达到 0 条 ADR 漂移。

### 架构

- **`AcceptableTree → AcceptanceTree` 命名对齐（PR #201，合并提交 `f791486ea2951d99a8fef7c531d75205daffea39`）**：ADR-0034 内核迁移到 `lib/domain/acceptance-tree.js`，`lib/domain/acceptable-tree.js` 保留为薄兼容重导出（含 legacy 别名），历史导入不破；运行时收据目录与 JSON 收据字段不变。
- **新增 `merge-and-gate2` L1-Quick 节点（PR #201）**：覆盖 `merge.js` / `auth-gate.js` / `approve.js`，改动这些文件自动选中其 Gate2/补偿单测；`adr-0020/0021/0022` 通过存在性过滤的 glob 扩展，消灭「改 `merge.js` 选中 0 单测」倒挂。
- **`doctor` ADR 状态漂移 WARN（PR #201，Issue #148 AC-3）**：扫描 `docs/adr/NNNN-*.md`，对已合入但状态非 `Accepted`/`Superseded` 的 ADR 输出可见 WARN，且不改变 exit 0。

### 修复

- **`verdictFromBody` 尾注识别**：接受标准英文 verdict 尾注，PR #203 Round 2 实战中无需补 `review-summary` 即通过（PR #202）。

### 版本

- `package.json` 与 `package-lock.json` 版本由 `1.0.0` 升为 `1.1.0`，仅改两处版本字段，依赖解析不变；`tests/unit/fail-closed-hardening.test.js` 的版本断言同步至 `1.1.0`。
- 本次发版 PR（`release/v1.1.0-prep`）仅含版本与文档，**不包含任何新 ADR 变更**；Gate2 签批、Tag 与 GitHub Release 由 Owner 执行，本 PR 不自批、不合并、不打 Tag、不发 Release。
- 已关闭 `v1.1.0` 治理议题：#81、#126、#148、#122。

### 后续版本边界

- **V1.1.1**（紧接本版单独立项）：打通 `close` 自动归档，并清理 13 个历史胶囊。
- **V1.2**：30 秒可读证据与精准复审闭环。
- **V1.3+**：待 LoopX 底座成熟后再对齐重型双树。

## [1.0.0] - 2026-12-12

V1.0.0 是 LoopX 应用编排层的首个正式版本：纯 Node L0 编排引擎取代全部 Shell 工作流，审查与门禁改为投影同一 HEAD 的收据，`AcceptableTree` 分层验证与薄宿主 Review 适配器落地，版本号统一为 `1.0.0`。

### 架构

- 纯 Node L0 编排引擎落地，Shell 工作流全面退役；`bin/loopx-flow` 统一走 `lib/workflows/*`，`lib/cli.js` 退役，`lib/paths.sh`（293 行）仅保留给残余 shell 门禁（`scripts/preflight-check.sh`、`scripts/run-ocr-audit.sh`、`scripts/workflow-init.sh` 仍 `source` 它），不再新增 shell 工作流（#189）。
- `ADR-0034` 架构落地：退役 Git 入库的 `cli-surface-proof.{json,md}`，改由 CI `Proof Freshness` 现场验证；新增纯函数 `lib/domain/acceptable-tree.js` 的 `AcceptableTree` L0/L1 门禁与同 HEAD 门禁收据缓存；`check` 并行执行 typecheck/lint/build 并短路 test；`doctor` 热路径通过指纹缓存降到 1.5s 以内（#194）。
- 薄宿主 Review 适配器 `--prepare / --submit` 与双模式 L2 落地；`authentic-review.js` 由 `6558a08` 的 2984 行降到 `ceb9913`（#196 合入提交）的 553 行，状态/锁/抢救/prompt/body/cache/模型子进程/packet 下沉 `lib/review/*`，`module.exports` 保持 100% 向后兼容；补齐 submit 读回、远端 HEAD fail-closed、normalizer 与 LoopX 2.4.2 对齐等 4 项可靠性加固（#196）。

### 性能

- 单测提速与并发分桶基建：静态只读分发器与 sidecar、APFS copy-on-write 沙箱、内容指纹 sidecar、按 AcceptableTree surface 选择单测（`--tier quick --from-git-diff`）、`verification-harness` 与其余单测并行分桶（#190）。

### 修复

- `gh.js` 分支名回落快照补全 `number,url`，解除 Gate1 「没有可读的 PR」误阻断（#195）。
- `pr create` 读回既有 open PR 并幂等返回 0；`release-approve` 按 PR diff 推断 `adr-accepted:` 行，不再强制要求 `loopx-impact` marker（#191）。
- `loopx-review-findings` 解析加固：字符串感知的花括号边界扫描、重复键（含 `\uXXXX` 等价与嵌套）fail-closed、注释定界符编码与回写自校验（#192）。
- 能力探针 `choices` 归属改为「同一 usage 段落」，修复 80 列折行 help 导致的误判（Closes #84，#197）。
- `feature-closeout` 与 `status --next` 共享 `isTodoTerminal` 谓词，统一 Todo 终态口径并去除共享文档漂移（#199）。
- 测试 Hermetic 隔离收口：runner 子进程注入临时 `HOME / LOOPX_REGISTRY / LOOPX_RUNTIME_ROOT / LOOPX_TMP_DIR`，根治 `gates-hardening.test.js` 沙箱化 flake（#198）。

### 治理

- `ADR-0027`（linked worktree 绑定 canonical 项目 registry）状态置为 `Accepted`，随本版本发版 PR 提请 Owner 在 Gate2 以 `adr-accepted:` 正式签批（Refs #148：覆盖 AC-1/AC-2；AC-3「ADR 已合入但状态仍非 Accepted」的漂移告警检查尚未实现，留待 V1.1+ 在 Issue #148 继续跟进，本 PR 不关闭该 Issue）。
- 项目版本号由 `2.0.0` 统一为 `1.0.0`（`package.json` 与 `package-lock.json` 同步，依赖解析不变）。
- 本次发版准备由 PR #200 承载：版本统一、ADR-0027 状态翻转与 `CHANGELOG.md` / `docs/releases/v1.0.0.md` 的实证取证；该 PR 自身在 Round 1 审查后完成行数口径与 Issue 关闭范围校准。
- 历史胶囊 `specs/features/fail-closed-hardening/01-decisions.md` 与 `03-stories.md` 记录的是 ADR-005 时期「升级至 `2.0.0`」目标；本版按 Owner 2026-12-10 决定统一为 `1.0.0`，历史胶囊保留原文，以本 CHANGELOG 与 Release Notes 为最新版本口径（supersedes），不回写历史记录。
