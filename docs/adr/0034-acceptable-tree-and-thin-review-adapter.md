# ADR-0034：AcceptableTree 分层验证与薄宿主 Review 适配器

- **状态**：Accepted
- **日期**：2026-12-11
- **关联**：ADR-0011（证据新鲜度）、ADR-0017（原生 pr-review 能力消费）、ADR-0026（复审治理）、ADR-0031（门禁收据投影）

## 背景

`loopx-flow` 的交付验证同时存在两套平行路径：一套是把机器生成的 `specs/**/proofs/cli-surface-proof.{json,md}` 提交进 Git 并在审查时读取 `HEAD` 内静态 JSON 的 VerifyTree L1；另一套是尝试用 `loopx pr-review` 的跨切面证据字段承担 L2。结果是：

- 每次刷新 Proof 都要新增提交，`HEAD` 漂移使同源缓存击穿，全仓 30%–50% 的提交是纯 Proof 刷写；
- 大仓四门禁每轮重复空跑 400s+，`hermetic-repo.js` 在大 diff 下因 stdin 管道死锁挂起 601s；
- 并发单测在共享真实工作树上交叉读写，约 1/3 概率出现 `callerRepoUnchanged=false` 竞态 Flake；
- `doctor` 冷启动固定税 12–15s，多 Agent 36 进程争抢系统调用。

## 决策

### D1 — AcceptableTree 统一分层验证模型

废除 VerifyTree L1（入库 Proof JSON）与 L2（剪枝原生字段）的双轨分裂，统一为 `lib/domain/acceptable-tree.js` 声明并求值的 `L0` / `L1-Quick` / `L1-Premerge` 三层确定性快退树（L2 模型审查仍由既有 `authentic-review.js` 承担，其准入由本树的聚合门禁把关）：

- 每个节点严格隔离 `checker`（校验脚本与参数，含自身 sha256）、`input_refs`（受检源码/配置/契约路径）、`output_refs`（运行时回执路径）。三者两两**严禁路径交集**，构造期即抛协议错误，从结构上杜绝“校验器改自己”“回执反向污染输入”的自证循环。
- 六态只读投影：`unverified | recorded | current | stale | failed | unavailable`。`checker + input_refs` 内容指纹未变时投影为 `current`（`0ms` 免跑），指纹漂移为 `stale`。
- 仅对 `stale` 节点自底向上执行：L0 静态结构化预检（`<0.5s`）→ L1-Quick 变更面聚焦单测（`<10s`）/ L1-Premerge 风险切片与收据核验（`<45s`）→ L2 模型审查。任一层失败一次性聚合全报并快退。

### D2 — 回执迁回运行时与 CI 实时验证

- `git rm` 删除受 Git 跟踪的 `specs/archive/verification-harness/proofs/cli-surface-proof.{json,md}`；本地回执只写 `.loopx/state/`（Git 忽略）。
- 保留 GitHub Actions Job 名 `Proof Freshness`（满足 `main` 分支保护 Required Status Contexts），内部改为在隔离 venv 安装锚定 `loopx==2.4.2` 后运行 `node scripts/prove-freshness.js --verify-live --output-dir "$RUNNER_TEMP/cli-surface-proof"`，对叶节点做严格裁决。
- `.gitignore` 增加 `specs/**/proofs/cli-surface-proof.*` 防回流守卫。

### D3 — `loopx-flow review` 回归薄宿主适配器 + 双模执行（Wave 1B 已落地）

引入 `--prepare` / `--submit` 一等宿主委派协议（`lib/review/host-delegation.js`）：两者均**零 LLM 子进程**。本地确定性装配（去噪、diff 索引、工作包物化、归一化、预检）目标 `<2s`；但**端到端**耗时取决于外部依赖，`--prepare` 需拉取 GitHub diff 与 LoopX 原生 packet，`--submit` 还需发布并 Readback，实测通常在 **5–30s** 区间，不承诺端到端 `<2s`。`--submit` 完成无损归一化、本地预检、原生 `check-result`、HEAD 零漂移、幂等 Upsert 发布与 Readback 二次校验。大 diff 由 `lib/review/bundled-runner.js` 按 AcceptableTree 表面拆 2–4 包并发（`Promise.all`），内置 `REVIEW_IDLE_TIMEOUT_MS=180000` 空闲看门狗与覆盖 `APPROVE` / `REQUEST_CHANGES` 的 `CHECK_RESULT_REJECTED` 低推理档（`low`）单轮微修回环。`lib/review/result-normalizer.js` 承担 `result_check` 无损类型归一化（数组→字符串、空容器清理、`verified` 缺 detail 降级），并在调用原生校验前给出精确的本地预检 key。`authentic-review.js` 收敛为 `<=600` 行薄编排器（当前 553 行），保留为无人值守/同步兜底执行路径；状态机/锁/收据/提示词/正文/缓存/模型子进程/分包并发/归一化全部下沉 `lib/review/*`，禁止第二套实现。

### D4 — 可靠性不变量继承（`#193@ef2316b`）

固化并保留 `#193@ef2316b` 已验证有效的可靠性内核：

- POSIX 单胜者防竞态：`tmp` 文件 + `linkSync` 原子发布 + `owner.lock.reclaim.lock` 独占回收，单一赢家取得阶段目录所有权（不使用 R2 的 `claim_id` 抢占版本）；
- 双轨防伪造：`isGitTrackedPath` 用 `git ls-files --error-unmatch` 校验**路径在 Git 索引内（只证明被跟踪，不校验内容语义）**，配合收据格式/HEAD/门禁一致性校验，防止伪造回执绕过证据核验；
- 跨进程总尝试/总时间上限（`REVIEW_MAX_TOTAL_ATTEMPTS` / `REVIEW_MAX_TOTAL_MS`）与剩余预算裁剪、按阶段完整可核验件 Salvage 及正文披露、跨 worktree 收据发现优先级（本地 scoped 优先）。

## 否决

- 不改名保留 Proof JSON：只要入库就会持续制造刷 Proof 提交与 HEAD 漂移，改名不解决根因。
- 保留两套并行验证树：双轨会产生互相矛盾的绿色，且维护两套证据拼装代码。
- 用模型当 Linter：确定性结构化字段失败应在 L0/L1 秒级快退，绝不消耗 L2 模型时间。

## 修订

- PRD：更新 `REQ-EVIDENCE-FRESH-1`（Proof 不入库，回执落运行时/CI 临时目录），补充 `REQ-REVIEW-1/2` 的前置准入语义。
- 设计：更新 §3（命令与需求）、§8（审查/证据新鲜度）、§10（失败矩阵）。
- 退役：`specs/archive/verification-harness/04-contract.md` 增补 ADR-0034 演进批注；入库 Proof JSON 产物作废。

## 不做什么

- 不改变 LoopX 上游 `pr-review` 协议与 `review_template` 五段结构。
- 不把 `--prepare` / `--submit` 做成模型入口：两者只做确定性准备、归一化与原生核验，评审结论必须来自宿主会话本身。
- 不引入 TTL 或账本式证据过期（沿用 ADR-0011 的内容指纹语义）。

## 修订（V1.2.1 Amendment — 2026-12-14）

本修订只收敛命名与边界，不改变 D1–D4 的机制与已交付行为；文件名 `0034-acceptable-tree-and-thin-review-adapter.md` 作为历史链接保留。

- **废止 `AcceptableTree` 术语**：`AcceptableTree` 是 Q5 阶段的历史造词，自 V1.2.1 起在活跃代码、文档、skills 与错误文案中一律废止；仅允许出现在归档（`specs/archive/**`）、发布说明（`docs/releases/**`）、`CHANGELOG.md`、历史 ADR 与本 ADR 的修订记录中。
- **仓库级验证树统一命名 `VerifyTree`**：权威实现为 `lib/domain/verify-tree.js`（`VERIFY_TREE_NODES` / `buildVerifyTree` / `observeVerifyTree` / `VerifyTreeProtocolError` / `testsForChangedFiles`），保持零 I/O 纯领域模块；`lib/domain/acceptance-tree.js` 与 `lib/domain/acceptable-tree.js` 降级为 `@deprecated` 薄兼容重导出壳，保留全部历史别名（`ACCEPTANCE_TREE_NODES`、`ACCEPTABLE_TREE_NODES`、`AcceptanceTreeProtocolError`、`AcceptableTreeProtocolError` 等）且与权威导出同一对象。
- **边界澄清（Boundary vs Goal 级 AcceptanceTree）**：`VerifyTree` 指 loopx-workflow 自有的仓库级三层静态/单测验证树（L0 / L1-Quick / L1-Premerge，三角色路径隔离 + 内容指纹 + 六态只读投影）；`AcceptanceTree` 仅指 LoopX 原生 Goal 级动态验收树（`loopx goal-acceptance`）。二者在 `merge.js` / `capability-probe.js` / `doctor.js` 中独立披露，不得互相代表或合并状态。
- **退役入库 Proof 的措辞修正（supersedes ADR-0011 决策 5 的 2026-12-08 增补与 ADR-0032 中的 committed Proof 表述）**：Git 入库的 `specs/archive/verification-harness/proofs/cli-surface-proof.{json,md}` 已按 D2 退役，仅保留 CI/runtime `--verify-live` 只读叶节点裁决；`skills/**` 与活跃错误文案不得再称其为“入库 Proof”或要求读取该路径。
- **运行时收据平滑迁移**：新回执写 `.loopx/state/verify-tree/<node>.json`（`schema_version: loopx_verify_tree_receipt_v1`）与 `verify_tree_source_digest`；读取端双读并回退 legacy `.loopx/state/acceptable-tree/` 与 `acceptable_tree_source_digest`，写入端镜像 legacy 字段一个版本周期，零破坏升级。
- **L0 机械守卫**：`lib/infra/acceptance-rules.js` 新增术语回流、退役 Proof 读取、ADR-NNNN 引用完整性与 VerifyTree 反孤儿覆盖四类确定性守卫，由 `scripts/lint-runner.js --verify-tree-guards` 与 pre-review L0 节点 `verify-tree-drift-guards` 共同执行。

## 修订（Wave 2 · Goal 2 Proposed — 薄编排三切口、可信本地 Diff 与 Base 可信配置面 — 2026-12-29）

> **状态注记**：本修订为 Goal 2（`review-thin-orchestration-and-coverage-goal`）规格锚点（尚未实现，随 Goal 2 `S1`–`S4` 落地；不新立 ADR 编号以严守 Active ADR `≤12` 护栏，待 Gate1 随 `adr-accepted` 签批生效）。

在保留 D1–D4 与 V1.2.1 `VerifyTree` 边界的基础上，进一步收紧 `review` 薄宿主适配器为「三处薄切口 + 可观测墙钟基线 + A1 外部扩展调用」：

1. **分阶段墙钟打点与请求去重（Goal 2 S1）**：
   - 在 `--prepare` / `--submit` 全链路记录结构化分阶段墙钟耗时（`pre_review_ms` / `snapshot_ms` / `diff_ms` / `packet_ms` / `prefilter_ms` / `check_result_ms` / `publish_ms` / `readback_ms`），落入运行目录 `timings.json` 并在 5–10 真实 PR 上建立可复现基线。
   - 单次命令生命周期内仅对同一有效期内的只读等价查询（`--prepare` / 预检阶段的 `gh pr view` 快照与 check-runs）实施请求级去重缓存；**`--submit` 发布前的远端 HEAD 零漂移复核必须始终绕过缓存重新读取远端 HEAD**，严禁复用初始快照。仅当本地仓库为非浅克隆（`git rev-parse --is-shallow-repository === 'false'`）、对象库同时存在精确 `baseOid` 与 `headRefOid`、可解析共同祖先（`git merge-base` 成功）且本地三点 `git diff` 成功返回时走本地 `git diff`（`diff_source === 'local_git'`）；任何浅克隆、缺对象、无法解析共同祖先或本地 diff 失败场景一律 fail-closed 透明回退 `gh pr diff`（`diff_source === 'gh_pr_diff'`），杜绝浅历史截断导致误算较早共同祖先而漏审文件。
   - 引入 base-trusted `.loopx/pr-review-profile.json` 读取面（仅从可信 base ref 如 `origin/<baseRef>` 读取，绝不从不受信任的 PR Head 读取策略配置）；同步将 `.gitignore` 与 `templates/gitignore.template` 调整为三行规则（`!/.loopx/` + `/.loopx/*` + `!/.loopx/pr-review-profile.json`），先显式放行根目录遍历（兼容管理块外既有 `.loopx/` / `/.loopx/` 的旧项目升级），再忽略其下全部运行态子项并仅放行配置文件，并同步适配 `lib/paths.js`（`applyGitignoreBlock` / `gitignoreCoversLoopx` 兼容旧规则与新受限例外）、`scripts/git-hooks/pre-commit` 与 `lib/packs/loopx-workflow/tools/lint-runner.js` 的路径拦截白名单（仅豁免 `.loopx/pr-review-profile.json` 路径，保留内容凭据扫描与其他 `.loopx/*` 运行态阻断）。
2. **三处薄切口与原生参数透传（Goal 2 S3）**：
   - **切口 1 · `review --prepare`**：执行确定性 `fast-fail` 并汇总生成 `static-pass-summary.md`（仅告知模型哪些静态项已通过、避免重复 lint，绝不抵扣 `U − V` 语义覆盖）。
   - **切口 2 · 原生参数透传 + A1 扩展调用**：透传 `loopx-core` 原生 `--risk-lane`、`--reviewer-model-family` 与 `suggested_reasoning_effort`；通过 A1 能力协商（`lib/negotiation/resolver.js`）检测外部扩展 `loopx-ext-review-prefilter`（`loopx capability bind/invoke`）——已绑定扩展故障时 fail-closed `BLOCK`，未绑定/未安装时明确披露降级状态并保持原生 `--prepare` 可用。
   - **切口 3 · `review --submit` 锚点漂移预检**：在调用原生 `check-result` 与发布前执行确定性 `anchor_gone` 锚点漂移预检与 `U − V` 批准缺口校验（`approval_gap > 0` 拒绝 `APPROVE`），复用 `loopx-core` 五段式模板与 trailing HTML markers。
3. **不做什么（显式否决边界 R1–R3）**：
   - 严禁在 `loopx-workflow` 内自建 6-Stage 重型审查框架或模型调度器（R1）；严禁硬编码私有仓库名、Lark 通知或固定模型 ID（R2）；严禁在 `docs_or_comment_only` 中豁免代码注释、`README.md`、`AGENTS.md`、`skills/**`、`.github/**`（R3）。

## 修订（Wave 2 · Goal 3 Proposed — 外部回执只读消费、Oracle Kind 防伪、VerifyTree 反孤儿增强与 `/no-prose` 通用 L0 节点 — 2026-12-30）

> **状态注记**：本修订为 Goal 3（`evidence-attestation-and-anti-entropy-goal`）规格锚点，随 Goal 3 `S1`–`S3` 落地；不新立 ADR 编号以严守 Active ADR `≤12` 护栏，待 Gate1/Owner `adr-accepted` 签批生效。

在保留 D1–D4、V1.2.1 `VerifyTree` 边界与 Goal 2 审查薄编排的基础上，补齐 L2/L3 外部回执只读消费、证据防伪与反熵机械守卫：

1. **L2/L3 外部回执只读消费者与四身份隔离（Goal 3 S1）**：
   - 新增纯领域校验器 `lib/domain/attestation.js`（零 I/O）与只读加载器 `lib/infra/attestation-consumer.js`，消费 `held_out_verify_tree_attestation_v0` 与 `private_verify_tree_mount_v0`。
   - 强制分离四类身份：`business_repo_sha`（含 `business_repo` 绑定）、`core_version`、`verify_tree_version`、`issuer`；任一身份缺失/失配、错仓/错提交、非 `read_only` 挂载或回执中存在宿主机绝对路径 / 私有 `loopx-verify-trees` 内部路径与凭据泄漏时一律 fail-closed 拒绝。
   - **零侵入铁律**：`loopx-workflow` 永不写入、修改或直接耦合 `loopx-verify-trees` 仓库；仅通过只读协议读取回执并导出脱敏场景数据源（`exportRedactedScenarios`）。
   - 在 `doctor`、`close`（`lib/feature-closeout.js`）与 `release-approve`（`lib/workflows/approve.js`）接入可选门禁：未配置时零副作用兼容；显式配置或 `required: true` 时校验失败一律 fail-closed 阻断。
2. **本地 `Oracle Kind` 防伪、`ocr_block_severity` 配置化与真实反熵投影（Goal 3 S2）**：
   - `lib/workflows/quality-ingest.js` 新增本地 `Oracle Kind` 分类（`proven | tested | trusted | na`），其中 `proven` 必须由有效实证回执（已校验的 `change-quality` 或 `held_out_verify_tree_attestation_v0` 且绑定精确 `headOid`）佐证；无有效回执自称 `proven` 一律 fail-closed 拒绝（`ORACLE_KIND_UNPROVEN`）。保留 16 字段 `EVIDENCE_FIELDS` 向后兼容，在证据正文与结构化投影中独立披露 `Oracle Kind`。
   - 支持 `ocr_block_severity` 配置化（CLI `--ocr-block-severity` 或 `loopx-workflow.config.json` `review.ocr_block_severity`，默认 `high+medium` 保持向后兼容，非法枚举值 fail-closed 退出码 2）。
   - 移除 `quality-ingest.js` 中硬编码的反熵口号，改为由真实 diff/棘轮/守卫实测数据驱动的机械投影（缺失时显式标注 `NOT_MEASURED`，禁止静态自夸）。
3. **VerifyTree L0 孤儿模块 / 仅测试引用守卫与通用 Pack `/no-prose` L0 节点（Goal 3 S3）**：
   - 扩展 `lib/infra/acceptance-rules.js`：在原有 VerifyTree 反孤儿覆盖基础上新增生产引用图守卫（`checkProductionModuleReferences`），检出 `lib/**` 中既未被生产代码引用也未被动态注册表/入口引用的孤儿模块，以及**仅被 `tests/**` 引用而无任何生产调用方**的伪活跃模块，接入 `verify-tree-drift-guards` L0 节点。
   - 将 `scripts/agent-context-audit.mjs` 的通用核心抽离为仓库无关的 `lib/infra/no-prose-audit.js`，作为通用 Pack（`lib/packs/generic/index.js`）与源码仓 Pack（`lib/packs/loopx-workflow/rules.js`）的 `/no-prose` L0 节点（`no-prose-context-audit`）；每条违规报错**必须携带具体替代写法建议**（`suggestion` / `替代写法:`）。

## 修订（Wave 3 · Goal 5 方案 B Proposed — 零依赖 Layer 1 审查预筛工具层 `lib/prefilter/` 与外部扩展优先覆写 — 2026-12-30）

> **状态注记**：本修订为 Goal 5 方案 B（`review-prefilter-tool-layer-goal`）规格锚点；在无独立对外运营计划阶段，将确定性 Layer 1 预筛工具层内聚于 `lib/prefilter/`（零外部依赖、纯 JSON 契约、与 `lib/workflows/` 零耦合，随时可无痛抽离为独立扩展仓），同时永久保留外部扩展 `loopx-ext-review-prefilter` 的 A1 优先覆写权；不新立 ADR 编号以严守 Active ADR `≤12` 护栏。

1. **受控 `<=80KB` 分片、有序续片与 `oversized_unit` Fail-Closed（`lib/prefilter/sharder.js`）**：
   - 按文件/hunk 边界切分为 `<=80KB`（默认 `81920` 字节）的确定性分片；
   - 对不可再按语义边界拆分的超限单元（如 100KB 单字面量）默认执行**确定性有序续片协议**（携带 `unit_id`、`part_index`、`part_total`、`byte_range`、`sha256`）并支持无损重组（`reassembleContinuationShards`）；当策略禁止续片（`allowContinuation: false`）时显式 fail-closed 返回 `oversized_unit`，严禁静默跳过或截断。
2. **轻量 1-hop 扩圈、复用候选与 Precision-over-Recall 三级分级（`lib/prefilter/context-expander.js`）**：
   - 零外部依赖解析 JS/TS 相对静态导入与反向 1-hop 调用方，解析异常时保守回退（`fallback: true`）且绝不丢弃变更文件；
   - 抽取新增导出/函数符号并在仓内生产模块检索同名复用候选，生成 `reuse-candidates.md`；
   - 采用精度优先于召回（Precision-over-Recall）的三级严重度（`high | medium | low`）输出高信号预筛提示。
3. **纯 JSON 边界与 A1 外部扩展优先权（`lib/prefilter/index.js` + `lib/review/host-delegation.js`）**：
   - `runLocalPrefilter()` 仅依赖标准 JSON 入参/出参（`loopx_review_prefilter_v1`、`read_only: true`），严禁依赖 `lib/workflows/`；
   - `prepareReview` 仍优先执行 A1 `invokePrefilterExtension`：已绑定外部扩展时外部扩展拥有最高优先权（故障仍 fail-closed `BLOCK`）；仅当外部扩展未绑定（`degraded_unbound`）时自动启用本地 `lib/prefilter/` 工具层并将结果置于顶层 `local_prefilter`（不改动 `written.files` 黄金契约键）。
