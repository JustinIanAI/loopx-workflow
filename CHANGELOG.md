# Changelog

本文件记录 LoopX 应用编排层的对外交付。格式参考 Keep a Changelog，版本号遵循语义化版本。

## [1.2.4] - 2026-12-17

### 本次发版的主要目的

`v1.2.3` 已让 `loopx-workflow` 完整接入 LoopX 原生状态，但工具仍只能在克隆本仓后按仓库内路径使用：`package.json` 仍是私有包、没有可执行 `bin` 与 runtime-only `files` 白名单，`npm pack` 会把 `docs/`、`specs/`、`tests/`、`evals/`、`.github/` 一并打进 535 个文件的 tarball，无法作为标准 CLI 安装；外部仓库 `init` 会自动 `git add -A` 并尝试提交，失败时还可能留下暂存态；外部仓 `pre-review --l0-only` 固定误报两条只属于本仓治理的违规；`loopx` 可用性存在两套真相源，`gh` 缺失与未认证的严重级也不一致；用户文档仍写仓库相对入口、内部 ADR 链接与过期兼容基线。

`v1.2.4` 的发版目的，是把已经具备完整编排能力的 `loopx-workflow` 变成**可全局安装、经真实外部仓验证的独立 CLI 包**：让本机所有仓库与外部用户都能直接通过 `npm install -g loopx-workflow`（或 `npx`、本地 tarball）开箱运行 `loopx-flow`，在任意 git 仓库安全 `init`、`doctor` 并获得可信、零误报的 L0 准入结果，同时用永久 VerifyTree L0/L1 守卫把“可分发包 + 正确文档口径”锁成不可回退的机器门禁。

### 基于上述目的，本版做了以下改动

1. **目的：让 `loopx-flow` 成为可安装、可分发、可离线验证的标准 CLI 包** — `package.json` 移除 `private`，声明 MIT `license`、`repository`、`bin.loopx-flow` 与 runtime-only `files` 白名单（`bin`、`lib`、`scripts`、`skills`、`templates/gitignore.template`）；新增随包 `.gitignore` 模板，`prove-surface` 在安装态不再因缺根 `.gitignore` 报错；CLI 新增 `--version`/`-v` 并动态读取 `package.json.version`，`--help` 版本头不再硬编码 `v2.0`。真实 `npm pack` 产物由基线 **535 个文件 / 5.04 MB（unpacked；packed 1.52 MB）** 精简为 **107 个文件 / 约 481 KB（packed；unpacked 1.61 MB）**，仅含运行时分发白名单，零 `tests/`、`specs/`、`evals/`、`.github/`、`docs/` 与根 `.gitignore` 泄漏。
2. **目的：让外部仓库 `init` 安全、幂等、失败可回滚，不再替用户暂存或提交** — `workflow-init.sh` 与 `cmdInit` 移除自动 `git add -A` 与 `git commit`，只写受控文件并给出人工检查/提交指引；`.gitignore` 改为 marker 管理块幂等更新（保留用户内容、支持 `--no-gitignore`、跟随 symlink 原子写入，异常形态 fail-closed）；bootstrap 任一步失败时完整回滚本次创建的 `.gitignore`、hook、`specs` 与 `.loopx` 工件并保留既有配置与 HEAD/暂存区；非 TTY 首次 `init` 仍 fail-closed 零写入；轻量化外部 preflight 对缺失 `package.json`/四门禁默认 WARN，明确区分 `gh` 缺失与未认证并均按 WARN 处理，严格模式统一由 `LOOPX_PREFLIGHT_STRICT=1` 控制；不再创建空的 `bin`/`scripts`/`skills` 目录，也不创建本地 `.loopx/registry.json`。
3. **目的：让外部仓 L0 准入可信、零误报，并统一 `loopx` / `gh` 口径** — `pre-review` 只在目标仓确为本仓库源码树（含 linked worktree）时执行 `governance-invariants-lint`、`verify-tree-drift-guards` 与打包/文档守卫；外部仓对这些仅限源码树的节点显式标记 `skipped` 并写入 `skipped_l0`，保持非阻断且零误报，安装态 CLI 在源码 checkout 与 linked worktree 仍完整执行治理。新增 `resolveLoopxAvailability` 作为 adapter、能力探针、`FlowContext`、doctor 与 preflight 的唯一 `loopx` 解析口径（显式无效 `LOOPX_BIN` 一致 fail-closed，不回退 PATH；`PATH` 与活动运行时同源）；`classifyGhCli` 统一 `missing`/`unauthenticated`/`ready` 分级。
4. **目的：让外部用户与 Agent 按文档就能完成安装与首次外部仓接入** — 重写 `README.md` 与 `docs/QUICKSTART.md` 为全局 `loopx-flow` 使用面，覆盖安装/升级/卸载、先决条件（Node `>=22.22.3`、git/bash、实测兼容 LoopX `2.3.0` / `2.4.2`、`gh` 缺失与未认证区别）、外部仓安全 `init`、`doctor` 的 WARN/skipped 解释、命令面与 Gate1/Gate2 授权人边界、环境变量、Agent 指引与故障排查；文档零内部 ADR 路径链接、零仓库相对 `bin/loopx-flow`/`scripts/**` 命令、无过期 `loopx >= 2.0.0` 口径、无本地 `.loopx/registry.json` 正向默认。
5. **目的：把分发包与文档口径变成永久机器门禁，并用真实 tarball + 外部仓 E2E 锁住** — VerifyTree 新增 L0 节点 `package-metadata-guard`（包元数据、`bin` shebang/755、`npm pack` 白名单与泄漏拒绝）与 `user-docs-onboarding-guard`（README/QUICKSTART 必需章节、全局命令、兼容基线与禁词），以及 L1-Quick 节点 `packaging-and-onboarding`；两 L0 守卫接入 `npm run lint`、源码树 `pre-review` 与 `npm run verify`（lint 保持 12/12 后叠加两守卫与 L0 棘轮）；新增真实 `/tmp` 隔离 tarball E2E，覆盖真实 `npm pack` → 隔离本地/全局 prefix 安装与 `npx` → fresh 外部 git 仓（轻量 Node、Python-only、rich 四门禁）的 `init`/`doctor`/`pre-review` 旅程，以及源码 checkout 与 linked worktree 治理范围、失败回滚和零污染断言。

### 兼容性、基线与发版边界

- **兼容性**：既有本地命令面、Gate1/Gate2、防伪造 Approve、严格收据、写范围守卫与 fail-closed 语义保持不变；行为变化集中在外部分发与外部仓接入：`init` 不再自动 `git add`/`commit`（改为明确人工指引，非 TTY 首次仍零写入 fail-closed）、外部仓 `pre-review` 对源码树专属节点显式 `skipped`、`loopx` 可用性统一到单一解析入口、`gh` 缺失与未认证均为 WARN。`npm install -g loopx-workflow` / `npx` / 本地 tarball 成为正式支持的分发方式。
- **VerifyTree 与 L0 诚实基线**：VerifyTree 共 **30 节点**（L0 **10** / L1-Quick **16** / L1-Premerge **4**），新增上述 2 个 L0 守卫与 1 个 L1-Quick 节点；`slimming-baseline.json` 当前为 **27,661L / 85 个生产模块**（历史参考基线 `32,457L`；新增 `scripts/package-metadata-guard.js`、`scripts/user-docs-onboarding-guard.js` 两个守卫模块已按实测同步），`[L0-ratchet] 精简棘轮 PASS`，无 `eslint-disable max-len`、无压行，既有安全断言零弱化。
- **发版准备边界**：本次发版准备 PR 严格只含 `packaging-onboarding-e2e` 胶囊纯 `git mv` 归档（`specs/features/` 仅余 `.gitkeep`，归档后 `04-contract.md` SHA256 不变）、版本号 `1.2.3 → 1.2.4`、版本断言同步、目的驱动 `CHANGELOG.md` 与本 Release Notes；零 `lib/**`、`bin/**`、`scripts/**`、`docs/adr/**` 生产代码或 ADR 改动，零依赖树变更，未打 Tag、未创建 GitHub Release、未执行 `npm publish`、未在真实宿主 `npm install -g`、未修改真实/Workbench registry、未自批 Gate 2、未合并 PR。完整 PR #230–#232 证据链、真实外部仓验证与发版准备实测见 `docs/releases/v1.2.4.md`。

## [1.2.3] - 2026-12-16

### 本次发版的主要目的

`v1.2.2` 给仓库止血瘦身之后，`loopx-workflow` 与原生 LoopX 执行链路之间仍横着一道断层：项目级 Goal 使用原生 UUID 形式（如 `goal-d6ce7145-e3d8-4a68-8443-cc6f7fa923d5`），而 workflow 多处仍按 `${feature}-goal` 拼接 Goal 身份，导致 `status --next`、Gate1 契约锁、`check`、`pr`、`merge` 等入口查不到真实 Goal；项目 registry 里的 Goal 也缺少 workflow 任务 Todo、待决 Gate 门禁，以及 PRD / 设计 / 契约 / 证据 / PR / 审查等权威来源（`authority_sources`）。结果是 LoopX 管家或 LoopX Workbench 切到 `loopx-workflow` 项目级后只能看到一个 Goal 名称，看不到完整的工作流状态。

`v1.2.3` 是 V1.2 的后续小版本：不新造并行状态、不引入新的本地账本，而是把 workflow 已有的 Goal / Todo / Gate / Evidence 完整投影进 LoopX 原生状态，让 `loopx-workflow` 完整用上 LoopX 能力，也让 LoopX 能看见其 loop / goal / todo；并用真实 LoopX 2.4.2 隔离 Canary 证明整条链路可用。

### 基于上述目的，本版做了以下改动

1. **目的：让任何入口都能凭原生 Goal ID 找到同一个 Feature，不再依赖 `${feature}-goal` 假设** — 以 `lib/feature-identity.js` 作为唯一 Goal/Feature Resolver：综合显式 `--goal-id` / `--feature` / `--slice`、分支名、PR `loopx-meta`、当前与归档胶囊 `04-contract.md` 的 `LoopX Goal` 绑定、canonical 项目 registry 读回结果进行统一解析并在冲突/缺失时 fail-closed；`status`、`status --next`、`check`、`pr`、`review`、`merge`、`approve contract`、`todo plan`、`feature-closeout` 与 runtime registry 回退全部收敛到同一套解析规则，支持任意原生 Goal ID（含 `goal-<uuid>`），不再去查询不存在的派生 Goal。（PR #226，Slice 1）
2. **目的：LoopX 任务列表能看到 workflow 的任务与待决门禁** — 新增 `loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`：默认 dry-run 零写入，仅 `--execute` 写入；经原生 `todo plan-batch --dry-run` 预检、`todo add --operation-id` 与 `todo project-markdown --execute` 将契约任务幂等投影为 agent Todo（`wf-task:<feature>:<sha12>:<task_key>` 归属标记），将待决 Gate1/Gate2 以原生 `role=user`、`task_class=user_gate`、`--decision-scope`、`--global-gate` 投影；契约 SHA 或任务键漂移时旧 Todo 必须显式 `--supersede`（先 `todo claim` 再 `todo supersede`，保留历史），否则非 0 零写入；`approve contract` 与 `release-approve` 在授权后以原生 `todo complete --decision-outcome approve --evidence ...` 幂等闭环对应 Gate user_gate，重复一致结果幂等、reject/cancel 或 evidence 不一致 fail-closed，既有 Gate1 锁哈希、评论签名与 Gate2 head 绑定安全断言未弱化。（PR #227，Slice 2）
3. **目的：让 PRD / 设计 / 契约 / 证据 / PR / 审查成为 LoopX 原生可读、可追溯且脱敏的权威来源** — 新增 `loopx-flow evidence attach <feature> [--execute] [--goal-id <gid>] [--pr <n>] [--slice <id>] [--dry-run]`：默认 dry-run 零写入，仅 `--execute` 经原生 `register-authority-source` / `update-authority-source` / `authority-sources` 投影六类 artifact（`prd` / `design` / `contract` / `evidence.<scope>` / `pr.<n>` / `review.<pr>.<head12>`），原生 source-id 统一使用 LoopX 2.4.2 合规点号 `wf.<feature>.<kind>`，本仓 JSON 同时输出单向确定性兼容字段 `logical_source_id=wf:<feature>:*`；`source_ref` 交给原生持久化为 `opaque_ref` + SHA256 并脱敏，命令不输出原始引用或正文，发现既有未脱敏来源立即 fail-closed；PRD / Design / Contract 按内容 SHA256、`05-evidence.md` 按 `${receiptHead}:${文件 SHA256}` 判定新鲜度，旧 PR / review 在解析出当前 PR 上下文时降级 `stale`、无 PR 上下文不误伤；`approve` / `check` / `pr` / `review` 接入非阻断投影钩子（失败仅 WARN），`status --next` 只读收集缺失/stale 告警并入 `drift_alarms`。真实 LoopX 2.4.2 隔离 Canary 实证：原生 CLI 拒绝含冒号 source-id，六类点号来源经 `authority-sources` 与 canonical registry `authority_registry.project_materials` 一致读回。（PR #228，Slice 3）
4. **目的：用真实 LoopX 2.4.2 而不是 mock 证明整条链路可用** — 在隔离临时仓库与隔离 `LOOPX_REGISTRY` / `LOOPX_RUNTIME_ROOT` / `LOOPX_TMP_DIR` / `HOME` 中运行真实 `loopx` 2.4.2 CLI Canary：真实 `bootstrap`、`configure-goal`、`approve contract`、`todo project --execute`、`evidence attach --execute`、`status --goal-id --include-task-graph`、`todo list` 与 `authority-sources` 全链路读回任务、user_gate 与六类来源，二次执行幂等，沙箱仅单一 registry，且真实项目/全局 registry 前后 SHA256 / mtime / size 不变。

### 兼容性、基线与发版边界

- **兼容性**：新增 `todo project` 与 `evidence attach` 均为加法命令面，默认 dry-run 不写入；既有 `status`、`check`、`pr`、`review`、`merge`、`approve`、`release-approve` 的安全语义（Gate1/Gate2、防伪造 Approve、精确 HEAD 绑定、写范围守卫、fail-closed）保持不变；`todo project` / `evidence attach` 的 `--execute --dry-run`、未知参数与非法 `--pr` 均退出 2 且零写入。
- **L0 诚实基线**：Slice 1 生产代码净降（基线保持 `25,643L`）；Slice 2 审查整改后显式调整至 `25,970L`（+327L）；Slice 2 Round 2 至 `25,972L`；Slice 3 原生投影、脱敏读回、新鲜度更新与四个非阻断钩子使总生产代码行达 **`26,682L`**（较 Slice 2 后 +710L / +2.73%，较 V1.2.2 基线 +1,039L / +4.05%），未新增生产模块（83 个）、未使用 `eslint-disable max-len`、未压行；`slimming-baseline.json` 已按逐模块实测同步，`[L0-ratchet] 精简棘轮 PASS`。该总行数对冻结 AC-11 的 `25,643L` 起点上限构成显式偏离，提请 Gate 2 审查/批准。
- **发版准备边界**：本次发版准备 PR 严格只含 `loopx-native-adaptation` 胶囊归档（`specs/features/` → `specs/archive/`，`specs/features/` 仅余 `.gitkeep`）、版本号 `1.2.2 → 1.2.3`、CHANGELOG、Release Notes 以及版本断言同步；零 `lib/**`、`bin/**`、`scripts/**` 生产代码改动，零依赖树变更，未打 Tag、未创建 GitHub Release。完整 PR #225–#228 证据链、Gate1 契约修订授权与真实 E2E 实测见 `docs/releases/v1.2.3.md`。

## [1.2.2] - 2026-12-15

### 本次发版的主要目的

随着前几个版本治理规则与校验能力快速沉淀，仓库积累了大量历史 ADR、过渡期脚本与冗余审查路径：它们既抬高日常维护与 AI 上下文成本，又容易产生文档/代码漂移，甚至把已经废止的旧路径继续当成现行入口。`v1.2.2` 围绕「**止血、瘦身、提效**」做三件事：用不可逆的 L0 确定性护栏锁住规模与退役边界，防止清理成果反弹；系统性退役三条历史过渡轨并归档已吸收 ADR；在不削弱任何一条安全门禁（`Never Cut`）的前提下，让仓库更轻、更快、更干净。

### 基于上述目的，本版做了以下改动

1. **止血护栏前置落锁，防回归反弹** — 新增单调代码棘轮（`l0-ratchet`）：以基线提交 `2211723` 的 `32,457L` 为锚点，逐模块统计去空行/纯注释后的生产代码行与 AST 节点，任何模块上升即 L0 失败，只允许随重构单调下降并写回基线；新增 `// shortcut:` 机械格式与到期阻断（缺少 `target=ADR-NNNN` / `remove-by=Wave-N` 或到期未删即失败）；新增 worktree / 已合入分支清理守卫（严格模式阻断，`doctor` 仅告警）；测试快照改为 `git archive HEAD` 解包，脏工作树与并发运行不再影响确定性。
2. **ADR 生命周期治理，把“已吸收”变成可归档终态** — 引入 `Absorbed` 终态与 `docs/adr/archive/` 归档区，检查器同时校验 Active 与 Archive 双向索引、引用完整性与 `Superseded` 状态；批量归档 20 份已吸收 ADR，并将异步审查 ADR-0028 归档为 `Superseded by ADR-0035`，Active ADR 由 **34 份精简至 11 份（−67.6%）**，归档 23 份（20 `Absorbed` + 3 `Superseded`）。
3. **三条历史过渡轨彻底退役，并配防回流守卫** — 退役 `scripts/fast-fix-push.sh`，Issue 修复统一走 `loopx-flow issue --execute` + `loopx-flow pr create --issue`；退役 `prove:freshness` 旧离线入库 Proof 分支，统一以 `--verify-live` 对当前 HEAD 实时验真，旧调用 fail-closed 退出 2 并给出修复命令；退役 `review --async/--status/--resume` 及 `review-job.js`、`job-handle.js` 与 `.loopx/jobs/`，旧参数 fail-closed 退出 2 并引导至 `--prepare/--submit` 薄宿主或同步 `review`；L0 棘轮对已删除路径回流直接阻断。
4. **同步审查链路去重与契约锁死** — 先为原生 `loopx pr-review` 与同步 `review` 补齐契约黄金测试和差分测试，再实质收敛 12+ 个审查生产模块（审查编排、管线步骤、宿主委派与结果归一化等），五段式报告、精确 HEAD 绑定、失败退出码与防伪造 Approve 行为零漂移；审查后台作业相关死代码与测试夹具随之清零。

### 兼容性、边界与中期 Gate 诚实结论

- **兼容性**：CLI 破坏性变更仅限于已宣布退役的三条旧路径（`scripts/fast-fix-push.sh`、`prove:freshness` 无 `--verify-live` 调用、`review --async/--status/--resume`），全部返回明确退出码 2 并附带迁移指引；其余命令面、审查报告格式、Gate1/Gate2、防伪造 Approve、严格收据与写范围守卫保持兼容，依赖树零变更。
- **中期 Gate 诚实结论**：生产代码由基线 `32,457L` 净降至 L0 口径 `25,643L`（累计 **−21.0%**，bench 物理口径 `27,824L → 27,264L`）。剩余 Top-15 生产模块中 11 个（72%）属于 `Never Cut` 的安全、授权与协议核心，继续压缩会削弱安全边界；因此按 `ADR-0035` 与契约 AC-13 的约定**诚实停在中期 Gate**，不以牺牲安全换取行数指标，不启动 Wave 4–6。
- **发版准备边界**：本次发版准备 PR 严格只含版本号（`1.2.1 → 1.2.2`）、版本断言、CHANGELOG、Release Notes 与 `slimming-hardening` 胶囊归档，零运行时代码改动、零 ADR 改动、零依赖树变更，未打 Tag、未创建 Release；完整 7 个已合入 PR 的精确提交、审查 / Gate2 凭证与 6 项真实 E2E 实测见 `docs/releases/v1.2.2.md`。

## [1.2.1] - 2026-12-14

### 本次发版的主要目的

这是一次 `v1.2.*` 的精准修补版（**不是 `v1.3` 大版本，不引入新能力面**），只解决一类长期债务：**验证树的命名与边界已经说不清了**。

- **三名混用造成语义倒挂**：仓库自己的三层静态/单测验证树曾先后被叫作 `AcceptableTree` 与 `AcceptanceTree`，而 LoopX 上游的 Goal 级动态验收树同样叫 `AcceptanceTree`。同一个词既指“我们仓库里的 L0/L1 验证树”，又指“上游的 Goal 验收能力”，读者与自动化都难以判断在说哪一层，甚至出现“仓库树反过来代表上游能力”的倒挂。
- **退役入库 Proof 文案自相矛盾**：`specs/archive/verification-harness/proofs/cli-surface-proof.*` 早已按 ADR-0034 D2 退役（改为 CI/runtime `--verify-live` 只读裁决），但 Skills 与报错文案仍在要求“读取入库 Proof”，把已退役的路径当成权威来源。
- **底座边界混淆**：仓库级 VerifyTree 与 LoopX base / Goal 级 AcceptanceTree 的状态长期混在同一段输出里，一方的状态可能掩盖另一方。

本版因此在**零破坏兼容**前提下完成三件事：把仓库级验证树权威正名为 `VerifyTree` 并保留全部旧名过渡；把运行时回执平滑迁移到 `.loopx/state/verify-tree/` 且严防陈旧 legacy 回执伪命中；把 4 类确定性防漂移守卫沉入 L0 Lint、把 13 处此前无单测的核心模块补进 VerifyTree L1-Quick。目标是为未来对接 LoopX 上游双树底座清零术语债与覆盖债，而不是现在就造一套重型双树运行时引擎。

### 基于上述目的，本版做了以下改动

1. **目的：让“仓库验证树”只有一个权威名字，同时不破坏任何既有导入** — 新增零 I/O 纯领域模块 `lib/domain/verify-tree.js`（`VERIFY_TREE_NODES` / `buildVerifyTree` / `observeVerifyTree` / `VerifyTreeProtocolError` / `testsForChangedFiles`）作为唯一权威实现；`lib/domain/acceptance-tree.js` 与 `lib/domain/acceptable-tree.js` 降级为 `@deprecated` 薄重导出壳，保留 `ACCEPTANCE_TREE_NODES`、`ACCEPTABLE_TREE_NODES` 等全部历史别名且与权威导出指向同一对象；ADR-0034 追加 V1.2.1 修订正式废止 `AcceptableTree` 术语（仅归档、发布说明、CHANGELOG、历史 ADR 与兼容壳豁免），PRD / 设计文档 / Skills / 报错文案同步改为 `VerifyTree`。（PR #212）
2. **目的：回执目录改名时既不丢历史回执，也不让陈旧 legacy 回执伪命中** — 新回执写入 `.loopx/state/verify-tree/<node>.json`（`schema_version: loopx_verify_tree_receipt_v1`）并携带 `verify_tree_source_digest`；读取端采用**目录级权威**（新目录一旦存在就只读新目录，节点缺失/失败/损坏绝不回退 legacy）与**字段级单向优先**（`verify_tree_source_digest` 键存在即唯一校验，只有键缺失的旧回执才回退 `acceptable_tree_source_digest`）；写入端镜像 legacy 字段一个版本周期。Round 1 对抗审查拦截了初版双读的陈旧 legacy 伪命中缺口，修复提交新增反事实回归用例逐条锁死该行为。（PR #212）
3. **目的：让读者与自动化一眼分清“仓库级 VerifyTree”和“LoopX Goal 级 AcceptanceTree”** — `doctor` 新增「验证面分栏」，以两个独立标签分别披露仓库级 VerifyTree（声明的静态/单测验证树节点数）与 LoopX base 2.4.2 + Goal 级 AcceptanceTree（`loopx goal-acceptance` 探针），二者不再合并状态或互相代表；`capability-probe` 锚点同步为 2.4.2（兼容 2.3.0 / 2.4.2），`merge` / `pre-review` 的读取口径一并收敛到同一套命名。
4. **目的：把“术语回流 / 读退役 Proof / ADR 引用悬空 / 模块无测试”变成机器可拦的确定性失败** — `lib/infra/acceptance-rules.js` 新增 4 类 L0 守卫（`AcceptableTree` 术语回流、读取已退役入库 Proof、`ADR-NNNN` 引用完整性、VerifyTree 反孤儿覆盖），由 `scripts/lint-runner.js --verify-tree-guards` 与 L0 节点 `verify-tree-drift-guards` 执行；VerifyTree 由 22 个节点扩为 26 个（L0 7 / L1-Quick 15 / L1-Premerge 4），新增 `workflow-aux`、`domain-aux`、`infra-and-adapters` 三个 L1-Quick 面，为 13 处此前零单测的核心模块补上覆盖映射与真实行为用例。

### 兼容性与已知边界

- **完全向后兼容**：既有 `require('lib/domain/acceptance-tree')` / `acceptable-tree` 导入、旧回执目录与旧摘要字段全部继续可用；升级到 `1.2.1` 无需迁移脚本，旧回执在新目录出现前仍按严格 digest 校验读取，陈旧 digest 只会投影 `stale`，不会伪命中。
- **零依赖树变更**：本次发版 PR 严格 5 个文件（`package.json`、`package-lock.json`、`tests/unit/fail-closed-hardening.test.js`、`CHANGELOG.md`、`docs/releases/v1.2.1.md`），不含任何新 ADR 或运行时代码改动；`package-lock.json` 仅改 3 处版本字段，依赖解析不变。
- **不造重型双树运行时引擎**：本版只做术语正名、边界披露、回执迁移与防漂移守卫；真正的仓库树 ↔ LoopX 上游双树协同仍等待上游演进，留待后续版本。
- 详细技术事实、对抗审查过程与 6 项真实 E2E 实测数据见 `docs/releases/v1.2.1.md`。

## [1.2.0] - 2026-12-14

### 本次发版的主要目的

把 PR 评审从「靠人翻日志猜状态、3 轮之后卡死、CI 没跑完就误审」升级为 **「30 秒看懂真实证据 + 可复核的精准复审闭环」**，并为后续从单人模式（Mode B）平滑切向多人独立审批（Mode A）打通真实的 GitHub 正式评审通道。

### 基于上述目的，本版做了以下改动

1. **目的：让审阅者在 30 秒内分清“真实执行 vs 模拟测试”，杜绝空口写「已通过」** — PR 自动生成正文与官方模板统一加入 PR 六问与带 `Real-vs-Mock` 列的验证矩阵，缺输入一律显式标 `NOT_PROVIDED`；预审 L0 新增结构化机检，对缺矩阵、缺 `Real-vs-Mock` 列或静态伪造「已通过」的 PR 直接阻断，并确保 CLI 生成正文与官方模板零误报；`05-evidence.md` 升级为 16 字段/六态结构化证据表，精准检测依赖与门禁新鲜度、自动过滤临时运行路径，并让 `respond` 在缺少精确 HEAD 时直接失败（不再误用旧评审结果）。（PR #209，闭环 #44、取代旧 PR #181）
2. **目的：解决 3 轮对抗审查用满后“只能人肉核对修复”的断点，同时守住第 4 轮熔断防线** — 新增独立修复验证通道 `loopx-flow review <pr> --verify-fixes`（ADR-0026 V1.2 Amendment）：仅在用满 3 轮常规审查且当前精确 HEAD 有严格质量收据时可用，最多 2 个验证周期、同 HEAD 幂等更新；通过历史未闭环清单哈希 `manifest_hash` 与逐条分级证据校验（P0/P1 需可复跑命令 + 代码引用，禁模型自宣 `declined`，新 P0/P1 立即 `NOT_VERIFIED`），由 `review-summary` 与 `auth-gate` 交叉验真；普通第 4 次 `review` 仍严格退出码 2 不可绕过。（PR #210，闭环 #133）
3. **目的：消除“CI 还在跑/失败就提前审查”与“凭证绑定口径误判”两类高频噪音** — 审查启动前强制校验精确 HEAD 的远端 CI 检查（同名重跑按最新去重），空/排队/失败一律阻断，`--allow-pending-ci` 永不豁免失败；审查提示词固定注入「凭证绑定语义表」与只读验证命令清单，并统一薄宿主 Reviewer 的模型声明与 P3 去重。（PR #210，闭环 #176）
4. **目的：打通多人协作模式（Mode A）的真实 GitHub 正式评审通道，为后续平滑切换做准备** — 在 `review --submit` 生产主路径接入 `POST /pulls/<pr>/reviews` 正式评审通道（绑定精确 `commit_id`、强制非作者防自批、远端 GET 读回与标记完整性校验），并补充 Mode B→A 切换预检；默认 Mode B（`single_owner`）完全兼容。（真实双账号远端切换实测留待后续切离单人模式时验证。）（PR #209）

### 收口与已知边界

- 已附实测证据关闭旧冲突 PR `#181`（`#7681985271`）与 Issue `#44`（`#7681986800`）、`#133`（`#7681988364`）、`#176`（`#7681989735`）；
- 本版无新增依赖、无破坏性变更；详细实测数据与技术细目见 `docs/releases/v1.2.0.md`。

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
