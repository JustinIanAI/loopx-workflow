# PRD：LoopX Workflow

- **状态**：目标基线（ADR-0008~[ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md) 已 Accepted；按 M0~M5 实现）
- **详细设计**：[docs/design/loopx-workflow-design.md](../design/loopx-workflow-design.md)
- **增量决策**：[docs/adr/](../adr/README.md)
- **决策者**：严君（架构师）。编码由 Agent 推进，签字只发生在两个断点。
- **实现状态**：本版已纳入 ADR-0008~ADR-0015 的产品约束与契约修订（均已 Accepted）；现有代码与目标的差异由 M0~M5 跟踪。

本文是产品需求的唯一正文。`specs/features/<feature>/02-prd.md` 只记录该胶囊覆盖哪些 `REQ-*` 或哪份 ADR，不再各写一份产品规格。

---

## 1. 摘要

LoopX Workflow 是面向研发场景的**应用编排层**。它把需求澄清、规格授权、实现、验证与交付收编为 Conductor/Agent 调用的场景命令；Git 管版本化规格与决策，LoopX 管 Agent 执行控制，GitHub/CI 管代码交付与审批事实，编排层只做跨来源绑定、校验与投影，不另做一套控制面。人只在 Gate1 规格授权与 Gate2 发布授权两处签字。

现在做这件事，是因为产品行为已经散在一份 70 行架构 spec 和 9 份 feature 精简 PRD 里。后续变更如果继续各写一份 PRD，就没有一份可以修订的产品正文。

## 2. 干系人

| 人 | 角色 | 在本文里负责什么 |
|---|---|---|
| 严君 | 决策者 | 断点 1 执行 `approve contract`；断点 2 在 GitHub 点击 Approve |
| 编码 Agent | 执行者 | 只通过 `loopx-flow` 推进；新产品行为先对上 `REQ-*` 或 ADR |
| 仓库维护者 | 审查者 | 看 PR 上的原生五段式报告和真实 findings，不接受模板化的通过 |

## 3. 背景

LoopX 提供 `change-quality`、`pr-review`、`task-lease`、`integration-branch`、`issue-fix`、`goal-lifecycle` 等控制面能力。直接拼这些命令，Agent 会跳过人类断点，或在审查失败时仍写出“已通过”。

`loopx-flow` 把这些能力收成场景命令，并把一次交付的过程资产放进 `specs/features/<feature>/`。合入后整包移到 `specs/archive/`。

截至本文，仓库里同时存在：

- 一份只描述管线、不描述用户与成功标准的架构 spec（已退役，内容在详细设计）
- 9 个仍留在 `specs/features/` 的胶囊，各自一份精简 PRD

这些胶囊是交付证据，不是第二份产品定义。

## 4. 目标

让一次产品变更能回答三件事：做给谁、成功时世界变成什么样、这次改动对应哪条已有需求或哪份 ADR。

和策略的关系：LoopX 继续做控制面；本仓库负责研发场景编排、证据落点与跨权威来源投影，不拥有并行的权威执行状态。

可核对结果：

1. 任意一条必须能力都能在本文找到 `REQ-*`。胶囊、ADR、设计文档只引用这些编号，不另起一条平行需求。
2. 承重命令在本文写明的失败条件下以非 0 退出。条件写在 `REQ-FAILCLOSED-*`、`REQ-CHECKPOINT-*`、`REQ-CONTRACT-LOCK-1`、`REQ-REVIEW-1`、`REQ-REVIEW-2`、`REQ-REVIEW-3`、`REQ-REVIEW-4`、`REQ-REVIEW-5`、`REQ-REVIEW-6`、`REQ-PR-TOPIC-1`。
3. 改变产品行为的变更，在冻结契约之前已经有一份 ADR，并且 PRD（行为变化时还有详细设计）已经改完。

## 5. 用户分段

第一版只服务三段，按要完成的事划分。

**决策者。** 要放行或拒绝一次交付，但不想在终端里拼 `loopx` 子命令，也不想读散落的 feature PRD 才知道产品现在承诺什么。

**编码 Agent。** 要在长程任务里连续做分支、契约、实现、门禁、PR。强指令下它会跳过审批、手写审查通过、或在 `main` 上直接提交。

**维护者。** 要在 GitHub PR 上判断这次 diff 是否真被审查过，以及 Approve 之后 HEAD 有没有被换掉。

约束：本地执行，依赖本机的 `git`、`node`、`npm`、`gh`、`loopx`。不引入企业 IM 审批。阿里 OCR 只在调用方显式加上 `--with-ocr` 时运行。

## 6. 价值主张

### 决策者

- **谁**：要为仓库签字的架构师。
- **为什么**：要确认契约没被偷改、PR 没在未批准时合入。障碍是规则写在多份 feature 文档和脚本里，签字时对不齐。
- **以前**：读 `AGENTS.md`、架构 spec 和某个 `02-prd.md`，再对命令实际行为。
- **怎么做**：以本文为产品正文，以详细设计为命令和失败矩阵。签字动作仍是 `loopx-flow approve contract` 和 GitHub Approve。
- **之后**：一次变更对应 `REQ-*` 或 ADR。胶囊只说明它实现了哪几条。
- **替代**：继续让每个 feature 自带一份产品 PRD。那样会回到本文要收口的状态。

一句话：决策者签的是同一份产品正文上的增量，而不是第九份互不引用的特性说明。

### 编码 Agent

- **谁**：在本仓库执行 feature 或 issue 的 Agent。
- **为什么**：要完成从分支到合入的路径。障碍是底层命令多，失败可以被 `|| true` 或假报告吞掉。
- **以前**：手拼 `loopx`，或在审查不可用时仍发布通过结论。
- **怎么做**：只走 `bin/loopx-flow`。租约、路由、收据、预集成、合入锁由 LoopX 裁决；编排器传递结果，不改写。
- **之后**：缺控制面、未批准、契约指纹不一致、审查不可用时，命令停住并给出修复指令。
- **替代**：把 LoopX 再包一层自有状态机。那是第二套控制面，本产品不做。

一句话：Agent 用场景命令推进，失败就停，不另造一套通过。

### 维护者

- **谁**：在 GitHub 上看 PR 的人。
- **为什么**：要看到动机、改动、风险和真实审查结论。障碍是静态拼出来的“已通过”。
- **以前**：PR 正文临场手写，审查报告可以不依赖模型输出。
- **怎么做**：`loopx-flow pr` 从胶囊和真实 diff 组装四段正文和验证矩阵；`loopx-flow review` 只在 LoopX 原生 `review_template` 可用且审查结果核验通过时发布五段报告。
- **之后**：模板缺失、审查者不可用、输出不可解析时，结果是 `NOT_VERIFIED` 且进程非 0，不发布自造报告。
- **替代**：固定五段空话。维护者无法从中判断 diff。

一句话：维护者看到的报告要么来自原生模板加真实审查，要么明确未核验。

## 7. 方案

### 7.1 主路径

**管线 A，做特性。**

1. `loopx-flow doctor` / `init`：环境与仓库骨架；`init` 确认 `authorization_mode`（`independent`/`single_owner`）与风险接受。
2. `loopx-flow feature <name>`：切到 `feature/<name>`，建 `specs/features/<name>/` 与 Goal。
3. 阶段 1–4 产出规格包（决策、需求切片、故事、契约 + AC/Scope/Verification Plan）。若行为不在本文，先写 ADR 并回写本文。
4. 断点 1：`loopx-flow approve contract <name>`（Specification Authorization；按配置 TTY 或第二账号评论；锁契约 SHA 并写授权记录）。
5. `todo claim` / 实现 / `loopx-flow check`。
6. `loopx-flow integrate` 预演，`loopx-flow pr ready`，`loopx-flow review <pr>` 发 formal review；Draft PR 可在阶段 4 创建。
7. 断点 2：Mode A 非作者 GitHub Approve；Mode B `release-approve`；之后 `loopx-flow merge <pr>`。

**管线 B，处理 Issue。**

`loopx-flow issue <id>` 读取 Issue，调用 `loopx issue-fix feasibility`，读取 `decision.route`，只接受 `fix_pr`、`comment_only`、`triage_only`。`fix_pr` 复用管线 A 的 Goal/Todo/Evidence/Gate2；Fast Path 不绕过 Gate2，Issue 分支与 PR 仅经 `loopx-flow issue <id> --execute` + `loopx-flow pr create --issue <id>` 创建，禁止直推 `main`。

### 7.2 需求

#### 应用编排层与命令契约

- **REQ-ORCHESTRATE-1** LoopX-workflow 是研发场景的**应用编排层**：编排 = 决定与驱动下一步/上下文/校验；Goal/Todo/Lease/Gate/Receipt 的权威与状态完全复用 LoopX，编排器不得另建状态权威、第二正文或第二质量引擎。
- **REQ-AUTHORITY-1** 事实由三类权威来源裁决：Git（PRD/Design/ADR/Contract/Spec-Commit 等规格与决策）、LoopX（Goal/Todo/Lease/Receipt/Change Quality 等执行控制）、GitHub/CI（PR/Review/Approval/CI/Merge 等交付与审批）。Workflow 只做跨来源绑定、校验与投影，不裁决。
- **REQ-CONDUCTOR-1** Conductor 是编排建议层：以 Skill + Agent 指令 + 少量确定性脚本实现；依据读回状态计算下一步、路由领域 Skill、校验产物、在 Gate 停；**非 Gate 步骤可连续执行，Gate1/Gate2 必须显式人工触发**；Conductor 不拥有 Goal/Todo/Lease/Gate 权威。
- **REQ-FACADE-1** 场景操作通过 `bin/loopx-flow`。命令面以 `usage()` 为准，分三层：L0 场景操作 `feature` / `approve contract` / `todo`（含只读 `todo plan` 与受管 `todo claim/done`，见 [ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md)）/ `integrate` / `check` / `issue` / `gate verify` / `pr` / `review` / `respond` / `merge` / `close` / `archive` / `release-approve`；L1 只读诊断 `doctor` / `status` / `status --next` / `context`；L2 `init`。
- **REQ-FACADE-2** `loopx-flow` 缺少所需能力时可**受控降级**到 `loopx`：必须披露绕过原因、记录实际调用与结果，且不得绕过 Goal/Gate/Receipt/Review/Merge 权威约束。交付说明写明实际命令与能力缺口；同一变更补场景命令或写 ADR。
- **REQ-CMD-CONTRACT-1** 每条 L0 命令在详细设计 §3 命令表中必须有：原生能力映射 / Workflow 增强约束 / 前置与后置条件 / 失败与恢复策略 / 证据契约；不以调用 LoopX 命令数量判断封装价值。
- **REQ-CAPABILITY-1** 不 Pin LoopX 精确版本号（上游契约锚定 `loopx-project/loopx@f4c5d6d7` / 本机实测 `loopx 2.3.0`，见 [ADR-0010](../adr/0010-command-contracts-and-execution-protocol.md) 与 [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md)），按 **Required Capability Set** 与**三层能力探针**校验兼容性：① **子命令 `--help` 必填 Flag 签名探针**（按 `todo claim --help`、`todo add/complete --help`、`change-quality prepare|record|verify --help`、`pr-review --help`、`integration-branch --help`、`issue-fix --help` 等实际帮助入口探测）；② **JSON 载荷 `schema_version` 白名单 Fail-Closed 探针**（覆盖 `loopx_coordination_todo_*_v0`、`task_graph_projection_v0`、`agent_lane_next_action_projection_v0`、`change_quality_*_v2`、`pull_request_review_execution_contract_v2` / `pull_request_review_result_v1`；启用时的可选 `goal-acceptance` **不在此白名单内**，按其真实字段结构契约校验——`loopx 2.3.0` 的 `--execute` 载荷无顶层 `schema_version`，结构失配同样 Fail-Closed）；③ **版本号软提示**（仅当版本变化但签名与 `schema_version` 均兼容时输出 WARN，不阻断）。能力分 BLOCK/WARN 两档：关键能力（`goal.bootstrap`、`todo.lease`〔受管 `todo claim/complete` 执行能力〕、`todo.user_gate`、`change-quality.strict-receipt`、`pr-review.merge-readiness`、`pr-review.check-result`、`goal.lifecycle`、`issue-fix.feasibility`、`integration-branch`）缺失/探测为 `UNKNOWN` 或遇到白名单外 `schema_version` → 相关命令 BLOCK/非 0 并输出《LoopX 升级契约差异诊断卡》；**`gh` 对 `pr/review/merge/issue/release-approve` 同样 BLOCK**；非关键能力（`goal.acceptance` 未启用时、`change-quality.safe-fix`、OCR/open-code-review、Lark/goal-channel）缺失或 `UNKNOWN` → WARN + 披露降级。`issue-fix.feasibility` / `integration-branch` 只让 `issue` / `integrate` 非 0，`doctor` 查其他命令时只 WARN 并统一输出「能力→探测信号→PASS/WARN/BLOCK」矩阵。本地 `loopx` 主路径验证须通过隔离 `$LOOPX_TMP_DIR` Registry 的 Real-CLI Canary 执行，确保主仓库 `.loopx/registry.json` 0 残留。
- **REQ-PACKAGING-1** `loopx-workflow` 作为标准 npm 分发包交付：`package.json` 声明 `bin`（`loopx-flow`）、`license`、`repository` 与 runtime-only `files` 白名单（`bin`/`lib`/`scripts`/`skills`/`templates/gitignore.template`）；安装态 `loopx-flow --version` 与 `-v` 输出对齐 `package.json.version` 且不触发能力探针/registry gate，`--help` 版本头由同一版本动态生成。分发包不包含 `tests/`、`specs/`、`evals/`、`.github/`、`docs/` 与仓库开发用根 `.gitignore`。
- **REQ-INIT-1** 外部仓 `loopx-flow init` 只写入受控文件（受控目录骨架、pre-commit hook、`.gitignore` 管理块、已确认的授权配置），绝不自动 `git add`/`git commit`/推送；失败时完整透传子步骤 stdout/stderr、非 0 退出且不留部分写入；首次非 TTY 授权模式确认继续 fail-closed 零写入。`.gitignore` 模板由随包 `templates/gitignore.template` 单一提供，`workflow-init.sh` 幂等写入带稳定标记的管理块（保留用户内容，支持 `--no-gitignore`），`prove-surface` 同样从模板读取并在模板缺失且无源码树回退时明确报错。
- **REQ-INIT-2** preflight 对 `git`/`node >= 22.22.3`/`npm` 缺失为 ERROR，对 `gh` 二进制缺失与未认证区分并降级 WARN，对 `loopx` 缺失为 WARN；外部仓缺失 `package.json`/四门禁与仓库专用目录默认 WARN（不阻断 `init`/`pre-review` L0），`--strict` 或 `LOOPX_PREFLIGHT_STRICT=1`（源码仓自身验证/CI 自动采用）保持 fail-closed ERROR；不创建空 `bin`/`scripts`/`skills` 目录，提示统一使用全局 `loopx-flow` 命令。
- **REQ-PRE-1** `pre-review` L0 按目标仓 scoped：`governance-invariants-lint` 与 `verify-tree-drift-guards` 仅在 `loopx-workflow` 源码仓（真实路径等于 `WORKFLOW_ROOT` 或显式 scoped 且治理面存在）执行；外部仓返回 `ok: true, skipped: true` 并显式披露不适用原因，绝不把 skipped 伪造为治理 PASS，源码仓治理严格性不弱化。
- **REQ-AVAIL-1** `loopx` 可用性与可执行路径由 `lib/paths.js` 单一解析入口裁决（显式 `LOOPX_BIN`/`--loopx-bin` 无效 fail-closed；否则 `PATH`；否则活动运行时候选 `CONDA_PREFIX`/`CONDA_EXE`/`VIRTUAL_ENV`/`MAMBA_ROOT_PREFIX`），capability-probe、`FlowContext`、adapter 与 `doctor` 复用同一结果；`gh` 缺失/未认证在 preflight/doctor 为 WARN 并给出修复提示，能力矩阵对需要的 GitHub 命令仍为 BLOCK；兼容基线统一表述为实测 `loopx 2.3.0 / 2.4.2`。
- **REQ-L0-PROTOCOL-1** 所有 L0 命令遵守 `Resolve Context → Validate Preconditions → Execute → Validate Postconditions → Persist Evidence → Commit Checkpoint → Return Result`；结果语义为 SUCCESS/FAILED/BLOCKED/PARTIAL/NEEDS_HUMAN/NOT_VERIFIED，其中**只有 SUCCESS 对应退出码 0**，其余一律非 0；PARTIAL 必须先读回真实状态再补偿。Checkpoint 是本次操作的持久化产物，不是独立日志。
- **REQ-STATUS-NEXT-1** `status --next` 只读：返回当前阶段、已完成、待办、阻塞、推荐命令与理由；`--format json` 自描述输出 `recommendation.skill`、`gate_requirements` 与 `drift_alarms[]`（覆盖 200h+ 租约过期与跨权威体 `HEAD` 漂移，见 [ADR-0032](../adr/archive/0032-empirical-context-governance-and-skill-topology.md)）；并从 canonical 项目 registry 只读投影绑定 Goal 的完整元数据（`display_name`/`status`/`role`/`repo`/`state_file`/`authority_sources`/`coordination`/`storage_target`/`registered_agents`），读回失败显式 `not_verified`（不得把缺失当空）；不执行操作、不写文件、不改 Goal/Todo/Lease/Gate；不得把建议当已授权动作。

#### 人类断点

- **REQ-CHECKPOINT-1** 进入实现前，决策者运行 `loopx-flow approve contract <feature>`。命令必须：要求本机 `loopx`；读取 `loopx-workflow.config.json` 的 `authorization_mode`，按模式核验审批主体：**`single_owner`** 默认核验 PR 上由 `accepted_by` 本人发表的 `gate=1` 评论（`REQ-GATE-SIGNATURE-1`；`--prepare` 打印模板），并需 `single_owner_risk_acceptance`，其 `accepted_by` 即 approver；`--interactive` 保留 TTY 确认 + `accepted_by == 当前 gh api user login`；**`independent`** 按 `REQ-GATE1-AUTH-1` 核验 Draft PR 上第二 GitHub 账号的 `gate=1` 评论，approver 是该评论的作者，必须不同于当前执行者 login，**不使用 `accepted_by`**；通过规格完整性检查（`01-decisions` 存在、含有效正文且未被否决——状态载体、白名单与否决优先规则以 `lib/domain/decisions.js` 为唯一实现，由 `approve contract` 在授权通过后回写 `APPROVED` 落款，不作为前置，见 [ADR-0025](../adr/archive/0025-gate1-decisions-checkpoint-not-a-precondition.md)；`04-contract` 含 AC/Scope/Verification Plan/依赖顺序、每个 story id 在 04-contract 的 AC 矩阵中有一行、引用 ≥1 条 REQ/ADR）；对带 `Contract-Status: FROZEN & APPROVED` 标记的最终内容计算 SHA256 → `loopx configure-goal --progress-review-contract-revision`；写一条 `user_gate` 审计记录（`decision-scope=other:goal:<sha>`、`decision-outcome=approve`、固定 evidence 串）后，才原子写入批准标记。任一步失败非 0，且契约不得留下批准标记。控制面记下该文件 SHA256（`progress_review.contract_revision`）。
- **REQ-CHECKPOINT-2** `loopx-flow merge` 的审批校验分模式：Mode A（`independent`）要求 `gh` 的 formal review 为 `APPROVED`、`review.commit_id == headRefOid`、author ≠ PR author；Mode B（`single_owner`）要求当前 head 经 `auth-gate.resolveReviewGate` 结构化裁决为 `exact_review`（作者 `accepted_by`、最新 `<!-- loopx-flow:review:<pr>@<head> -->` 评论为 `English verdict: APPROVE` 且 findings JSON 无未闭环 P0–P2）、`verified_summary`（受控终局 summary：正文「可进入 Gate2」+「遗留 P0–P2：0」+ 当前 head 线上真实 APPROVE 或 #133 `review-verify`）或 `patch_id_rebind`（ADR-0021 纯 rebase 继承）之一，且 `release-authorization` 评论（由 `accepted_by` 发表；`release-approve --prepare` 生成模板，`--interactive` 可代写）的 `head`、`contract_sha` 与当前 PR 一致；Round 1 无真实 APPROVE、仅普通 COMMENTED review、summary 无条件短路一律 fail-closed。可选配置 `gate2_rebind="patch_id"` 时，当前 head 无精确授权评论可按 ADR-0021 复用历史授权：仅当 `signedHead` 是当前 HEAD 祖先、`signedHead..HEAD` 第一父链无新增非合并提交、每个 merge commit 的非第一父节点都是目标 base 祖先、且两侧相对目标分支基线的 post-image 内容指纹（精确 blob OID）与 `git patch-id --verbatim` 逐字节一致时才允许；rebase/force-push/任何代码或空白改动/新非合并提交/第三方分支混入/contract_sha 或授权纪元漂移一律 fail-closed（rebind 只复用 Gate2 人类授权，不豁免 CI、review、readiness 与 ADR-0022 收据门禁）。不满足非 0，且不调用 `gh pr merge`。
- **REQ-CHECKPOINT-3** 批准之后，`merge` 用当时读到的 `headRefOid` 调用 `loopx pr-review --check-merge-readiness <pr>@<oid>`：Mode A 以 JSON `ready` 字段为准（`ready != true` 非 0）；Mode B 解析 `blocking_reasons` 做三档判定（允许列表 → 非 0；忽略列表 → 跳过；两者都不在/缺失/解析失败 → 非 0），不看退出码与 `ok`。核验后再读 HEAD；两次不一致非 0，不合入。
- **REQ-GATE1-AUTH-1** Gate1 的授权记录 = LoopX `user_gate` + wrapper 固定 evidence 串；`decision-scope=other:goal:<当前 contract_sha>`、`decision_outcome=approve`。evidence 必含该模式必填键：`authorization_mode`、`contract_sha`、`spec_commit`、`feature`、`principal`；`single_owner` 另含 `risk_acceptance=<accepted_by>@<accepted_at>`，`independent` **不含** `risk_acceptance`（「缺键」只指该模式的必填键，不要求 `independent` 出现该键）。配置存在 `authorization_mode_epoch` 时，evidence 还必须绑定同一授权纪元（ADR-0020）；未写入纪元时保持原行为。**Gate 评论只在 `approve` / `release-approve` 时用 `gh api` 读一次**：`single_owner` 要求评论作者 == `accepted_by`，`independent` 要求作者 login != 执行者；缺评论、作者不符、或 `contract_sha` / `spec_commit` 不是当前值 → 非 0；通过后把 `principal=<approver login>` 写入 evidence。**`gate verify contract` 只解析 registry 与 evidence、不再访问 GitHub**：缺该模式必填键、`decision_outcome` 非 approve、`decision-scope` 非 `other:goal:<当前 SHA>`、`authorization_mode` 与仓库配置不一致 → 非 0；`single_owner` 还要求 `principal == accepted_by` 且 `risk_acceptance == <accepted_by>@<accepted_at>`，`independent` 要求 `principal` 等于 `approve` 时核验的评论作者（该核验不重复执行）。
- **REQ-GATE-SIGNATURE-1** Gate1/Gate2 的人类授权默认通过 GitHub 评论签名：`approve contract` / `release-approve` 先以 `gh api` 读评论，作者、标记 SHA、head 与 mode 任一项不匹配即非 0 且不写授权；`--prepare` 只打印模板（零写入）；`--interactive` 显式回退 TTY。该路径为**账号级**证明（不证明自然人），强分离仍由 `independent` 承担；`--yes` 继续拒绝。
- **REQ-AUTH-MODE-1** `authorization_mode ∈ {independent, single_owner}` 由 `init` 确认写入 `loopx-workflow.config.json`（不静默默认）、`doctor` 校验；`single_owner` 必须记录风险接受；`independent` 不得宣称自然人分离，只证明两个 GitHub login 不同。Gate1 的 doctor 不校验 CI/分支保护。
- **REQ-AUTH-MODE-SWITCH-1** 运行期切换授权模式只能用 `loopx-flow config set authorization-mode <single_owner|independent>`：未知子命令/键/模式 exit 2；必须显式风险确认（TTY 逐字输入模式名，非 TTY 必须 `--confirm <mode>` 或 stdin 同值），缺确认 fail-closed 零写入；原子写入 `loopx-workflow.config.json` 并保留其他合法键；每次成功切换都轮换 `authorization_mode_epoch`，使切换前签署的 Gate1/Gate2 授权立即失效，切回原模式也不复活（ADR-0020）。
- **REQ-GATE2-REBIND-1** `gate2_rebind` 默认关闭（未配置/`false`/`null`/`"off"`，行为与精确 head 完全一致），唯一合法开启值为 `"patch_id"`，其他值 fail-closed；开启后仅按 ADR-0021 双条件（祖先 + 零新非合并提交 + 非第一父节点均为目标 base 祖先 + post-image 内容指纹/verbatim patch-id 逐字节一致）复用历史 Gate2 授权，任何代码或空白改动、rebase/force-push、contract_sha 或授权纪元漂移均要求重新签批。
- **REQ-GATE2-MODE-1** Gate2 复用同一 `authorization_mode`：Mode A 用 GitHub 非作者 formal review；Mode B 用 `release-approve`（默认校验 `accepted_by` 的 GitHub `gate=2` 评论；`--prepare` 打印模板；`--interactive` 走 TTY 并写评论；`--yes` 非 0；评论路径不要求执行者等于 `accepted_by`，`--interactive` 与 `merge` 仍要求）。Mode C（GitHub App）只是执行器，不作第三种配置。Gate1 批准不得继承为 Gate2；Mode B `separation_of_duties` 恒 false。
- **REQ-PR-LIFECYCLE-1** 阶段 4 `pr create --draft` 展示规格包（缺代码证据写 `NOT_PROVIDED`）→ Gate1 → 同一 PR 实现/验证 → `pr ready`（不代表合并授权）→ Gate2 → `merge`；Gate1 不用 PR Approve，`review`/`merge` 拒绝 Draft。**Gate1 发布前置（Fail-Closed）**：`approve contract` 必须核验——① 规格包三件套（`01-decisions.md`/`03-stories.md`/`04-contract.md`）已被 Git 跟踪；② `specs/features/<feature>/**` 无未提交/未跟踪文件（脏检查不得再用 `--untracked-files=no` 整体放行未跟踪规格包）；③ 当前分支已推送且 `HEAD == origin/<branch>`（本地领先或落后均禁止签署）；④ 存在可读且 `OPEN` 的 PR（Draft 或 Ready 均可，`headRefOid == HEAD`）。任一项不满足非 0 且不写批准标记。阶段 4 `pr create --draft` 失败必须打印 `presentation=pending` 并写入持久标记（`.loopx/presentation/<feature>.json`），Gate1 读到该标记直接阻断；本条取代 ADR-0009 决策 10 中「失败仅 WARN、Gate1 不依赖 GitHub」的旧语义。
- **REQ-CI-PROTECTION-1** Gate2 需要 CI workflow 与分支保护/ruleset：Mode A 用完整保护规则并禁止管理员绕过；Mode B 只要求「必须走 PR」+「Require status checks（CI 不可管理员绕过）」，不要求 approving review；`doctor` 对 Gate1 只 WARN，`merge` 缺失时非 0。
- **REQ-RECOVERY-1** 恢复用 `status --next` 只读诊断 + `feature` 幂等重入 + `merge` 可观测状态前向补偿；跨系统副作用先读回真实状态再重试；不建 checkpoint journal/第二状态机。

#### 执行胶囊

- **REQ-CAPSULE-1** 进行中的特性资产在 `specs/features/<feature>/`，文件为 `00-INDEX.md`、`01-decisions.md`、`02-prd.md`、`03-stories.md`、`04-contract.md`、`05-evidence.md`。`merge` 在 Goal 停机成功后把该目录整包移到 `specs/archive/<feature>/`。手动 `archive <feature>` 幂等：仅归档区存在时输出“已归档”并 exit 0；`specs/features/<feature>/` 与 `specs/archive/<feature>/` 同时存在时 fail-closed 非 0，拒绝嵌套覆盖；两侧都不存在时同样 fail-closed 非 0，不得以 exit 0 掩盖错误输入。`<feature>` 必须是单一安全路径段（禁止 `../`、`/`、`\`、`.`、`..`），非法输入退出码 2。
- **REQ-CAPSULE-2** `01-decisions.md` 只记录本胶囊的实现取舍，并指向相关 ADR。`02-prd.md` 只列出本胶囊实现的 `REQ-*` 或 ADR 编号、本切片的验收与承重假设。产品级的谁、为什么、范围、非目标写在本文。

#### 需求追溯与变更治理

- **REQ-TRACE-1** 新的产品行为必须满足已有 `REQ-*`，或先合并一份 ADR，由该 ADR 修订本文；若命令、失败条件或不变量变了，同时修订详细设计。然后才冻结契约、写代码。
- **REQ-TRACE-2** `approve` / `gate verify contract` 检查「契约是否引用至少一条 REQ/ADR」这一规格完整性；完整追溯由 `REQ-TRACE-3` 承担。该检查是 `REQ-TRACE-1` 的后续变更（ADR-0009/ADR-0011）。
- **REQ-TRACE-3** 完整追溯沿用既有编号：产品需求 `REQ-*`、`03-stories.md` 的 Story、`04-contract.md` 的 AC 行；链为 REQ→Story→AC→Contract→Todo→Test→Diff→Evidence→PR。Gate1 前用契约 AC 矩阵阻断；实现期 Todo 无 Story、Test 无 AC 为 WARN；Receipt 指纹与当前 scope 不一致为阻断。`ingest` 在 `05-evidence.md` 输出 `REQ-TRACE-3` WARN：`02-prd.md` 引用的 REQ 若在 `03-stories.md` 与 `04-contract.md` 均未追踪，只记录 WARN、不阻断写收据。不建 trace registry，不新增本地编号体系。
- **REQ-ADR-REF-1** `loopx-impact.adrs` 同时接受完整路径（`docs/adr/<NNNN>-<slug>.md`）与四位短 ID（`NNNN`）。短 ID 必须在「本地 `docs/adr` ∪ PR diff」中唯一匹配才解析为 canonical 路径；0 匹配或歧义匹配一律非 0 并列出候选/修复方式，不得按未解析字符串读取 ADR（ADR-0022 附带硬化，消灭 PR #200 的短 ID 404）。`merge` 内部以结构化计划（`adrs`/`changed`/`declared`/`declaredInDiff`）传递 ADR 核验上下文，不再使用 `ADR_CHECK<all>|<changed>|<declaredNotInDiff>` 拼接字符串。
- **REQ-DOC-TIER-1** 文档分为 L1 决策 (ADR)、L2 契约 (PRD、Feature Contract)、L3 说明 (README、QUICKSTART、GUIDES) 三层。改动产品行为或失败条件必须立 ADR 并经人类批准；L3 说明性文档仅做常规维护与静态链接检查，禁止为其单独立 ADR（ADR-0006）。**ADR 准入矩阵**：仅改变权威所有者/默认行为/非纯增量状态或 Schema/不可逆迁移/多能力共享契约才立 ADR；普通 Feature/Bug/测试/文档不立，引用既有 REQ/ADR。
- **REQ-LIFECYCLE-5STATE-1** 交付生命周期统一使用五态模型：`Proposed` ➔ `Accepted` ➔ `Implemented` ➔ `Verified` ➔ `Released`。ADR/PRD 获批仅代表 `Accepted`，不代表代码 `Implemented` 或已交付；代码必须通过真实路径测试与质量收据融合才可标记 `Verified`；主干 Squash 合入且归档后才进入 `Released`。禁止未落地直接标 `DELIVERED`（ADR-0006）。
- **REQ-DOCS-DELIVERY-1** 只有 `docs/**/*.md` 与 `specs/**/*.md` 的纯 Markdown PR 豁免 L2 模型审查（ADR-0026 收窄 ADR-0006 的适用面）：不要求 `### 关键代码讲解`，不阻塞于缺失的 CI 状态，不生成代码质量收据。门禁改为静态三项核验（ADR 元数据完整、PRD/Design 引用无死链、Markdown 语法合规），通过后发布 `<!-- loopx-flow:docs-static:<pr>@<head> -->`；`merge` 接受该标记但要求当前文件集仍全部在 `docs/**` 或 `specs/**`。`AGENTS.md`、`README.md`、`skills/**/*.md`、`.github/**` 是行为指令/模板面，不属于纯文档路径。改动 ADR 状态为 Accepted 时，必须有绑定当前 head 的 `adr-accepted: <path>` 授权评论（配置存在授权纪元时还须绑定同一 `authorization_mode_epoch`）。

#### 失败即停

- **REQ-FAILCLOSED-1** 下列情况非 0 退出：`approve contract` 没有 `loopx`，或契约锁定失败；`doctor` 没有 `loopx`；`check` 已经解析出 feature 或 `--goal-id`，但本机没有 `loopx`，或 `loopx change-quality verify` 的 `ok` 不是 `true`，或没有可解析的 Goal 身份；`merge` 没有 `loopx`，或合入锁失败，或 `goal-lifecycle stop` 失败，或 `retire-global-goal`/`sync-global`/archive 失败；`issue` 没有 `loopx` 或 `gh`，可行性命令失败，路由为空或不是三个合法值；`integrate` 与 `todo` 没有 `loopx`，或对应 LoopX 命令失败；`todo claim` 无法确定唯一已注册 Agent 时不调用 `task-lease acquire`（`REQ-LEASE-1`）；`feature`/`approve` 的关键 `sync-global` 重试后仍失败；`approve` 配置/规格完整性/授权记录失败；`gate verify contract` 授权记录缺失/被取代/evidence 缺键或模式不一致；`merge` 模式授权或 readiness 三档判定失败；`check` 四门禁结果缺失或四门禁标 `not_applicable`；`issue` 缺 `issue-fix.feasibility` 或直推 `main`；`loopx-workflow.config.json` 存在但无法解析或 `authorization_mode` 非法时，`merge` 非 0，不得退回 GitHub `reviewDecision`；`review` 达到 `review.max_rounds` 上限且未使用 `--summary`（退出码 2）；`--summary` 存在未闭环 P0–P2 或没有结构化 findings；`pr create` 检测到同主题在途 PR（退出码 2）或 `--stack-on` 非祖先；`merge` 任意轮次当前 head 无真实 APPROVE（`exact_review`/`verified_summary`/`patch_id_rebind` 均未命中）；`docs-static` 静态三项失败或 `--docs` 用于非纯文档 PR；本机已有 `loopx` 时，preflight / init / doctor 的技能就绪判定未通过（`REQ-SKILL-READY-1`）。
- **REQ-CHECK-IDENTITY-1** `check` 必须能从 `feature/<name>` 分支或显式参数解析 feature，或接受显式 `--goal-id`。两者都无时非 0，禁止跳过收据核验后打印成功。有 feature 胶囊且存在 `04-contract.md`（或归档副本）时，先运行 `gate verify contract`；无胶囊的 docs/治理交付可用 `--goal-id` 跳过契约门禁，但仍必须通过收据核验。
- **REQ-FAILCLOSED-2** `feature` 无法创建或切换 `feature/<name>` 时非 0 退出，不在当前分支创建胶囊。
- **REQ-CONTRACT-LOCK-1** `gate verify contract <feature>` 重算 `04-contract.md` 的 SHA256，并与生效 registry 里该 Goal 的 `contract_revision` 比较。registry 的求值顺序是四级（ADR-0024 / ADR-0027）：① 显式 `--registry`/`LOOPX_REGISTRY`（路径不存在即非 0，不再回退）；② linked worktree 使用 canonical 主 checkout 的项目 registry（`<main>/.loopx/registry.json`）；canonical 文件缺失时直接 fail-closed，不回落到 worktree 本地影子；③ 主 checkout 的本地 `.loopx/registry.json`；④ 非 linked worktree 本地缺失时向 LoopX 索取它自报的运行时 registry（`loopx --format json status` 的 `registry` 字段，且载荷 `projection_envelope.schema_version` 必须在白名单内、路径必须真实存在）。四级都取不到、缺 Goal、缺指纹、指纹不一致，均非 0 退出；探询到载荷但 schema 不在白名单时按 fail-closed 处理并输出诊断，不得按旧契约成功解析。
- **REQ-MAIN-1** `loopx-flow init` 把 `scripts/git-hooks/pre-commit` 装到本仓库 `.git/hooks/pre-commit`。钩子拒绝当前分支为 `main` 或 `master` 的提交。未执行 `init` 的克隆没有这支钩子。init 调用的 preflight 在本机已有 `loopx` 时还要按 `REQ-SKILL-READY-1` 核验技能，未通过则不得打印初始化就绪。
- **REQ-SKILL-READY-1** 本机存在 `loopx` 时，`scripts/preflight-check.sh`（因而 `workflow-init.sh`、`loopx-flow init` 与 `loopx-flow doctor` 的前置体检）必须执行 `loopx doctor --format json`，并核验 `installed_required_skills`、`installed_required_skill_routes` 与 `install_freshness`。技能检查在 LoopX 中是 `required: false`，doctor 退出码 0 不能当成技能就绪。任一必需 skill 缺失、路由短语过期或冲突、新鲜度为 `stale` / `repair_recommended` / `missing`、`requires_upgrade` 为真、`skill_delivery.status` 为 `repair_recommended`，或 doctor 非 0 / 输出无法解析时，体检非 0，并打印可执行修复指令。两项检查均为 `applicable: false` 时表示宿主自管技能，不因此阻断。本机没有 `loopx` 时仍只告警（ADR-0003，关联 GitHub issue #11）。

#### 门禁与收据

- **REQ-GATE-1** `check` 按顺序执行 `npm run typecheck`、`npm run lint`、`npm run build`、`npm run test`。前一个失败则不继续。
- **REQ-QUALITY-1** 默认审查由 `skills/code-review/scripts/ingest-to-loopx-quality.js` 写入 LoopX `change-quality` 收据，并回写 `05-evidence.md`。`--with-ocr` 才调用阿里 OCR；OCR 不是默认阻断项。**`ingest` 不重跑四门禁，只消费 `check` 的 typecheck/lint/build/test 退出码与实测输出；缺结果拒绝写 `passed`**。`validation.status` 只用 LoopX 的 `passed/failed/skipped`；`not_run/blocked/deferred → skipped + required:true`；`not_applicable` 只留 05-evidence。没有 feature 且没有 `--goal-id` 时非 0，不写任何胶囊。
- **REQ-QUALITY-3** `check` 与 `ingest` 按 `origin/HEAD` → `origin/main` → `origin/master` 解析仓库实际存在的远程默认基线，并作为 `--base-ref` 透传给 `change-quality` prepare/record/verify 与 OCR；三者皆不存在时非 0 并提示修复命令，禁止伪造 `origin/main`。Goal 未启用 change-quality 资格时，`check` 在四大门禁之前 fail-closed，`doctor` 输出同类诊断卡，均给出 `loopx configure-goal --goal-id <goal> --change-quality-enabled --execute`（关联 GitHub issue #13，归口 ADR-0011）。
- **REQ-QUALITY-4** `merge` 支持可选开关 `merge_require_quality_receipt`（JSON 布尔；缺失、`false` 或非布尔值即关闭，非布尔值另打印 `[WARN]`）。关闭态不新增任何 `loopx` 调用，行为与 v1.0.0 逐字节一致。开启后覆盖**所有可解析 Goal 的 PR（Feature PR + Issue R1/R2 PR）**：在 readiness 通过、二次 `headRefOid` 一致之后、`gh pr merge` 之前调用一次 `loopx change-quality verify --goal-id <goal>`（同一 Goal 一次 merge 内只调用一次，不重跑四门禁/审查），并要求 `ok === true`、`status === "valid"`、收据 `head_commit` 与当前 PR head 大小写不敏感相等；存在可解析远程基线时收据 `base_commit` 还必须与本地 `rev-parse <base-ref>^{commit}` 一致。任一条件不满足（含 `loopx` 不可用、`disabled`/`no_changes`/`missing`/`stale`/`invalid` 状态、head 失配、基线失配）一律非 0 且绝不调用 `gh pr merge`。无法解析 Goal 的 R0/纯文档 PR 跳过核验并打印显式审计行，不阻断合入（ADR-0022 Q2）。
- **REQ-EVIDENCE-1** `05-evidence.md` 由 `ingest` 生成。**ADR-0036 Slice 3 原生投影**：`loopx-flow evidence attach <feature> [--execute] [--goal-id <gid>] [--pr <n>] [--slice <id>] [--dry-run]` 将 PRD / Design / Contract / 05-evidence / PR / review 六类资料经原生 `register-authority-source` / `update-authority-source`（默认 `--no-global-sync`）登记到 Goal 的 `authority_registry.project_materials`，六类 artifact 使用稳定原生 source-id `wf.<feature>.<kind>`（满足 LoopX 2.4.2 校验 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`；原生 `loopx authority-sources --goal-id` 按点号 ID 读回，查询兼容规则见设计文档 §8.2.4），`source_ref` 只存 LoopX 哈希/脱敏引用，绝不复制正文或凭据；默认 dry-run 零写入，只有 `--execute` 落盘，`--execute --dry-run` 互斥退出 2；`05-evidence.md` 仍是 Git 证据权威，投影失败只告警不阻断/不改写 Gate、exact_review 或 change-quality 结论。结构化证据合同固定 16 字段：Evidence Ref（由既有 REQ/Story/AC/Test 拼接，不新开 `EVID-01`）/ Status / Oracle / Scope / Real-vs-Mock / Freshness / Linked Receipt / Command / Exit Code / Coverage / Residual Risk / Head / Scope Fingerprint / Contract Revision / Docs Only / Gate Verdict。结构化表的 Status 与 VerifyTree 同源，只取六态 `unverified/recorded/current/stale/failed/unavailable`；禁止任何非实测状态自动变 `current`，四门禁的 Real-vs-Mock 必须为 `real`。第 3 节的四门禁实测表保留 `passed/failed/not_run` 词表（消费 `check` 落盘的真实退出码），不得互相冒充。`05-evidence.md` 同时输出 Freshness 失效矩阵与 `REQ-TRACE-3` 未追踪需求 WARN；运行态临时 `evidence_refs`（`.loopx/`、`.codex/`、tmp 等）在写收据前必须过滤。每条证据必须有可复跑命令/独立断言作为 Oracle。
- **REQ-EVIDENCE-FRESH-1** 证据新鲜度只对齐 `scope_fingerprint` / `headRefOid` / `contract_revision`；不建 TTL/账本。原生投影的新鲜度同步遵循同一口径：文件 SHA / head / `contract_revision` 变化时通过 `update-authority-source` 更新 revision 与 freshness；旧 head 的 PR / review 来源（review 来源 ID 含 `head12`）必须标记为 `stale`，不得继续为 `current`；同一结果重复投影幂等零写入。纯 docs 变更（diff 全在 `docs/**` 与非契约 `*.md`，不含 `05-evidence.md` 自身）不使代码证据失效；`04-contract.md` 变化只走 Gate1 SHA；`package.json`/`package-lock.json` 的 blob 变化使全部 Test 行失效。证据中的 `Head` / Freshness 以四门禁实际运行时的 head（`gate-results` 记录）为准，提交证据文件本身不得让证据字节漂移。`deferred` 期限只是索引字段，到期不自动失效。**机器生成的 `cli-surface-proof.{json,md}` 不再提交进 Git**（ADR-0034 D2）：本地回执只落 `.loopx/state/verify-tree/`，CI `Proof Freshness` Job 在 `$RUNNER_TEMP` 实时生成并校验；`docs/adr/0034` 退役入库 Proof 的演进批注保留在归档契约中。VerifyTree 的 `checker + input_refs` 内容指纹未变时投影 `current`（`0ms` 免跑），漂移为 `stale`。**ADR-0035（Accepted）**：Wave 2 已退役 `prove:freshness` 的 legacy 无入库 Proof 分支，只保留 `--verify-live` 实证路径；不带 `--verify-live` 的调用（含喂入 legacy Proof 路径）fail-closed 退出 2 并打印修复指令；`npm run prove:freshness` 等价于 `--verify-live`，未给 `--output-dir` 时写入 `$LOOPX_TMP_DIR/cli-surface-proof`（运行时目录，不写入 Git 工作树）；退出码 `0` 实证通过、`1` stale/dirty、`2` indeterminate/fail-closed 语义不变。
- **REQ-ENV-1** `loopx-flow doctor` 必须前置暴露控制面路由问题：runtime root 与项目 `common_runtime_root`
  不一致、`~/.loopx` 半迁移残留、registry 中缺失 `state_file` 的 goal、运行时工件仍被 Git 跟踪。
  发现问题时给出“原因 / 影响 / 修复指令”，不因此阻断本地门禁，但必须可见。路由收敛只允许通过
  `loopx migrate-local-state` 执行，不得手改 registry。写 registry 的测试必须用 `LOOPX_REGISTRY`
  隔离到临时文件，禁止污染真实项目控制面。见 ADR-0007。
- **REQ-ENV-2** GitHub API 预算以官方上限的 50% 作为安全基线：core REST 2500 req/h、
  secondary 450 points/min、content-generating 40/min 与 250/h。`doctor` 通过
  `gh api rate_limit` 展示当前额度并在低于基线时告警；评审管线必须遵守 head-oid 幂等、
  comment upsert、合流窗口与 429/503 指数退避。见 ADR-0007。
- **REQ-ENV-3** 运行时工件（`.codex/**`、`.loopx/**/*.lock`、`.loopx/goals/**`）不得进入 Git 跟踪面；
  质量收据的 `reuse`/`simplification` 证据 refs 只能引用已提交 exact scope 文件并过滤运行时工件，
  缺陷扫描范围仍覆盖工作区 diff（`REQ-QUALITY-2`）。见 ADR-0007。

- **REQ-QUALITY-2** 质量扫描的范围是 `git merge-base origin/main HEAD` 或 LoopX scope base 到工作区的已提交+未提交 diff。高信号规则（`debugger`、硬编码密钥、关键路径 `|| true`、契约文件改动）为 blocker；不把“未声明变量”做成 diff 文本正则，交给 lint/类型检查。存在 blocker 时在 record 前非 0。
- **REQ-GATE-DECISIONS-1** `gate verify decisions <feature>` 要求 `specs/features/<feature>/01-decisions.md`（或已归档副本）存在，且带有可识别的 `APPROVED` 状态行。

#### 审查与 PR 正文

- **REQ-REVIEW-1** `review` 的报告结构只使用 LoopX `pr-review` 给出的 `review_template` 五段：动机、改动思路、具体改动、对主干的风险、我的整体评价。代码变更的「具体改动」包含 `### 关键代码讲解`。实现是 `skills/code-review/scripts/authentic-review.js`。原生模板不可用、审查者 CLI 不可用、输出不可解析、或 `check-result` 未通过时，输出 `NOT_VERIFIED` 且进程非 0，不发布自造报告。**前置准入（ADR-0034 D1，Wave 1A）**：`review` 在调用任何模型前先跑 `<2s` `lib/workflows/pre-review-check.js`，只校验 100% 确定性的机器事实：VerifyTree 三角色（`checker`/`input_refs`/`output_refs`）两两无交集、`docs/adr` 与 `docs/adr/README.md` 双向索引一致、`tests/**` 不写真实工作树、以及受影响 L1 节点的双源凭据（运行时节点回执或同 HEAD 四门禁收据）与六态新鲜度；`stale`/`failed` 永远阻断，`--allow-unverified-gates` 只豁免缺失/不可用回执。
- **REQ-REVIEW-VERDICT-1** 审查报告的 `English verdict:` 行解析接受标准说明性尾注：破折号从句（`— …` / `- …`）或括号从句（如 `(comment-only fallback)`），并识别 `APPROVE` / `REQUEST_CHANGES` / `COMMENT`。解析只认行首 verdict 词本身：`NOT APPROVE`、`APPROVE?`、`APPROVED`、`APPROVE_MAYBE`、`APPROVE: …` 以及正文其他位置出现的词一律返回空，保持 fail-closed；`REQUEST_CHANGES (not APPROVE)` 只能解析为 `REQUEST_CHANGES`（ADR-0022 附带硬化）。
- **REQ-REVIEW-2** (ADR-0013, ADR-0031) 审查执行契约对齐 LoopX 原生文件/流协议与两阶段解耦：
  1. 禁止通过 CLI argv 参数直接传递全量内存 Prompt 字符串，全面迁移为文件路径（写入项目沙箱 `.loopx/tmp/review-prompt-<pr>-<head>.md`）或 stdin 管道传递；彻底废除任何人工字符截断限制（如 240,000 字符硬截断）。
  2. 审查流程实施两阶段解耦：阶段 1 由模型产出主观对抗性评审（缺陷与五段式报告）；阶段 2 由主机装配静态事实证据（代码行分类、符号位置，以及同一 head 的 `gate-results` 投影）。审查 worker 不重跑四门禁。模型点名的已有测试文件仍由主机执行 `node --test`。
  3. 对非适用判定字段（如无开关改动的 `default_off_isolation`）提供标准化的 `not_applicable` 免除通道，给出合理解释即合法放行，杜绝伪造数据与封顶死锁。
  4. 大工件（`packet.json`、`pr.diff`、`evidence-output.md`、`remote-checks.txt`、`prior-findings.md`、阶段 2 的 `stage1-review.md`）落在 `$LOOPX_TMP_DIR/review-pr<N>-XXXXXX/`。`stdin` 只带紧凑引导与路径/体积清单；有清单时远端检查与上轮 findings 只留 1 行计数或 id 摘要。审查者只读这些文件。`codex` 使用 `--sandbox read-only` 与 `-C <runDir>`（不用可写的 `--add-dir`）；`claude -p` 只开放 `Read` 并用 `--add-dir <runDir>`。stdin 超限（`REVIEW_STDIN_BYTE_LIMIT`，默认 65536）或输出命中未出现在本次 `pr.diff` 的 `[... N bytes omitted ...]` 时 `[NOT_VERIFIED]`、非 0 退出、保留沙箱且不发布。`codex` 退出码为 0 且模型输出非空时不把 stderr 工具回显当作截断。
  5. **沙箱 V2 与精确 head 锚定（ADR-0013 2026-11-25 增补决策）**：审查输入在 `runDir/repo/` 以 `git worktree add --detach` 物化权威 `headRefOid`（本地命中零拉取，未命中 `git fetch` 且 `FETCH_HEAD === headRefOid` 硬校验，否则 Fail-Closed）。审查主路径不调用 `gates()`。四门禁按 `gate_evidence_path` 投影 scoped 收据，再投影 `.loopx/state/gate-results.json`（schema `loopx_flow_gate_results_v0`），且收据 `head` 必须与被审 `headRefOid` 大小写不敏感相等。缺失、对不上、`not_run` 或超时记 `unverified`/`NOT_RUN`，不写成 `FAILED (exit null)`，不附 `unresolved`。数字退出码失败仍是 `failed`。没有同一 head 收据时四门禁保持 `required: true`。同一 head 收据里的 `not_run`，仅当点名的 `node --test` 已通过且没有数字失败时改为 `required: false`，并写明原因。`node --test` 未完成则按错误类别 `NOT_VERIFIED` 退出且不发布。本机 `HEAD` 与 `headRefOid` 不一致时不在本地执行 `node --test`。远端 CI 失败是必填 `failed` 行，其余远端状态保持 `required: false` 的诊断行。`runDir/repo/` 精确 head 检出仍未实现。`REVIEW_STDIN_BYTE_LIMIT` 是超限即 Fail-Closed 的检测守卫，不是截断丢弃。
  6. **Stage 2 Fail-Closed 与核验清单投影**：Stage 2 超时/非 0/截断/JSON 不可解析一律 `[NOT_VERIFIED]` 非 0 退出、保留 `runDir`、不调用 `gh` 发布。封顶时把 `loopx pr-review --check-result` 的 `approval_blockers` 完整明细机械投影为第 5 段 `### 证据核验清单（LoopX 契约投影）`（数据 100% 来自 `check-result.json`/`result.json`，位于 `## 我的整体评价` 前），注入后二次过 `check-result`；补证按报错驱动分域（≤3 域 ≤2 轮）收敛。编排层只输出差异 `finding` 与实测 evidence，阻断由 LoopX `check-result` 权威执行（不裁决红线）。
- **REQ-REVIEW-3** (ADR-0026) 上轮 findings 自动继承：每份 review 报告尾部写入 `<!-- loopx-review-findings: {...} -->`（schema `loopx_review_findings_v1`），结构化保存 P0–P2 与 carryover 裁决。下一轮若未显式传 `--carryover-file`，从上一条不同 head 的报告恢复 P0–P2；轮次 ≥2 但取不到上轮 findings 时 fail-closed，禁止失忆重审。P3 不进入 carryover、不改变 verdict；P3-only 时 verdict 为 `APPROVE`，P3 只写入“非阻塞建议（仅记录一次）”。
- **REQ-REVIEW-4** (ADR-0026) 同一 PR 的模型复审最多 3 轮（`loopx-workflow.config.json` 的 `review.max_rounds`，默认 3，范围 1–5）。轮次按 `loopx-flow:review:<pr>@<head>` 标记去重计数；`docs-static` 与 `review-summary` 不计轮。第 4 次 `review` 非 0（退出码 2），唯一出口是 `loopx-flow review <pr> --summary --goal-id <gid>`。summary 必须逐条列出历次问题、处置（fixed/declined+理由/deferred+owner）、类型、等级、对 `main` 的影响与风险；findings 表的 `类型` 缺省写 `未标注`，不得猜测；账本闭环末轮 verdict 后只作历史结论，正文不得同时出现「本轮要求修改」与「可进入 Gate2」。有未闭环 P0–P2 时非 0 且不发布，成功时发布 `<!-- loopx-flow:review-summary:<pr>@<head> -->` 并写 `结论: 可进入 Gate2`。**信任根**：summary 必须通过 `loopx change-quality verify --goal-id` 的严格收据；第 3 轮后的修复裁决通道是 `--ledger`（须与 `--reports-file` 一起使用、覆盖全部 review head，`fixed` 与 `declined` 必须带 evidence）；标记评论作者必须是 PR 作者或 `accepted_by`。**合入门禁**：Mode B 对任意轮次都要求当前 head 命中 `exact_review`/`verified_summary`/`patch_id_rebind` 之一；`--reports-file` 只能补充线上已存在的 review head，禁止注入线上不存在的 head 或把 `REQUEST_CHANGES` 篡改为 `APPROVE`。
- **REQ-REVIEW-5** (ADR-0028，已归档 Superseded by ADR-0035；ADR-0035 D3.3 Wave 3-C3 退役) 旧后台审查作业面（`review --async` / `--status` / `--resume`、detached worker 与本地作业句柄）已退役：命令入口在能力探针之前 fail-closed 退出码 2，并打印迁移指引，要求改用宿主委派 `review --prepare` / `--submit`（`REQ-REVIEW-6`）或同步 `review`；旧作业句柄、worker 模块与后台轮询轨已删除，L0 精简棘轮的退役路径守卫阻断其回流。同步 `review` 的可靠性语义（阶段状态、预算、salvage、续跑）仍由 `REQ-REVIEW-2` / ADR-0017 承接；退役以原生 `loopx pr-review` 契约黄金测试与 Real-CLI Canary 证明调用契约零退化。
- **REQ-REVIEW-6** (ADR-0034 D3, Wave 1B) `review` 提供一等宿主委派协议：`--prepare` 先跑与 `REQ-REVIEW-1` 相同的确定性预审准入，再读取原生 packet；`pull_requests[].review_action_kind === null` 时零模型秒退，否则在 `.loopx/tmp/review-pr<pr>-<head10>/` 物化只读工作包（`packet.json` / `pr.diff` / `diff-index.md` / `evidence-output.md` / `gate-projection.json` / `prior-findings.json`，锁文件与构建生成物剥离并披露），并输出 `--submit` 指令。评审结论由当前宿主会话直接产出；`--submit <draft.json>` 依次执行无损归一化、本地预检、原生 `pr-review --check-result`、HEAD 零漂移校验、按 `<!-- loopx-flow:review:<pr>@<head> -->` 幂等 Upsert 发布、Readback 二次校验，成功后写 `.loopx/cache/reviews/<pr>@<head>.json`。失败一律保留工作包并返回精确 `missing_or_invalid_keys` / `errors`；`--dry-run` 只校验不发布；`--prepare` / `--submit` 与 `--summary` 互斥；旧 `--async` / `--status` / `--resume` 已在入口以退出码 2 拒绝并引导迁移，且两者均不启动模型。大 diff 由分包并发兜底（2–4 包、`REVIEW_IDLE_TIMEOUT_MS` 默认 180000ms 空闲看门狗），`CHECK_RESULT_REJECTED` 允许最多 1 轮 `low` effort 微修，仍失败则 fail-closed。
- **REQ-PR-TOPIC-1** (ADR-0026) 同一主题只允许一条在途 PR。主题键按真实文件集计算：同一 `capsule:<f>` → `capsule:<f>`；否则同一 ADR → `adr:<n>`；否则同一 Issue → `issue:<n>`；否则产品根组合 → `roots:<agents/prd/design/guide>`。与任一 OPEN PR 主题键相同，或同一 Issue 时，`pr create` 非 0（退出码 2）并列出冲突 PR 与共享文件根。纯文件重叠（如都改 `bin/loopx-flow`）只作提示，不单独阻断。例外只有 `--stack-on <pr>`（父 PR head 必须是当前 HEAD 的祖先）与 `loopx-flow pr supersede <pr> --reason "..."`（仅同作者，发布 `loopx-superseded-by` 评论并关闭）。PR body 写入 `<!-- loopx-topic: {...} -->`；多 PR 交付已随 [ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md) M3 将主题键升级至 `loopx_topic_v2`（向后兼容 `v1`，见 `REQ-PR-SLICE-CONFLICT-1`）。
- **REQ-RESPOND-1** `respond` 复用同一五段结构，实现是 `skills/code-review/scripts/respond-report.js`。发布前依次跑 typecheck、lint、build、test，任一失败则不发评论。**只接受与当前 PR `headRefOid` 精确对应的既有审查产物；精确 head 缺失时 fail-closed，不得回退旧 artifact。** 本机有 `loopx` 时 `loopx status` 失败也不发评论；没有 `loopx` 时该步记为跳过，不因此退出。
- **REQ-PR-BODY-1** `loopx-flow pr` 调用 `authentic-review.js --generate-pr-body`。正文固定四段：动机、改动思路、具体改动、对主干的风险，外加验证矩阵与 **PR 六问**：① 改什么与为什么、② 改动思路与边界、③ 怎么验证与可复跑命令、④ Real-vs-Mock 覆盖与未测面、⑤ 对主干风险与回滚、⑥ 人类需决策项。验证矩阵必须携带 `Real-vs-Mock` 列，取值只允许 `real` / `mock` / `not_applicable`；`real` 仅当真实命令实际执行（status 为 `passed`/`failed` 且命令不是 `NOT_RUN`）。六问的每个答案必须来自真实输入，缺失一律写 `NOT_PROVIDED`，禁止静态“已通过”或推断覆盖。动机、思路、风险来自胶囊；文件列表来自真实 diff；逐文件说明必须来自真实 diff hunk/符号或模型输出，无法生成时写 `NOT_PROVIDED`。矩阵优先取 `05-evidence.md` 里已有的「验证矩阵」，否则现场执行四条 `npm run` 并写入退出结果。胶囊缺段时写 `NOT_PROVIDED`。L0 预审 `pr-structured-consistency` 离线机检六问齐全、`Real-vs-Mock` 存在与矩阵列存在；不含 `## PR 六问` 的历史正文保持兼容。这四段不是 `REQ-REVIEW-1` 的审查报告，审查报告另有第五段「我的整体评价」。

#### 控制面边界

- **REQ-NATIVE-1** `todo claim` / `todo done` 的租约、`issue` 的 `route`、`integrate` 的 sync/status，以 LoopX 输出为准。编排器不在这三个结果上做第二套判断。
- **REQ-LEASE-1** `todo claim` 与 `todo done` 全面委托 LoopX 受管 Todo 执行事务（见 [ADR-0015](../adr/archive/0015-todo-managed-execution-and-capability-probe.md)，取代 [ADR-0010](../adr/0010-command-contracts-and-execution-protocol.md) 旧手工 `task-lease` 方案；除 `doctor` 诊断外，编排器严禁直接调用 `loopx task-lease acquire/release/renew` 或自行派生 SHA-256 租约幂等键）。**身份解析**：owner 必须是该 Goal 已注册的 Agent；`agent-directory` 须跟随 `next_cursor` 完整分页读取（游标重复/停滞或条数与 `registered_agent_count` 不一致即 fail-closed），`registered: false` 的诊断行不是 owner；`LOOPX_AGENT_ID` 折叠匹配注册表拼写，未指定时仅当已注册身份恰好 1 个才自动选用；无注册身份、多身份未指定或 `LOOPX_AGENT_ID` 未注册时退出码为 1，打印可执行修复指令（缺注册时为带 `--execute` 的 `loopx register-agent`，占位符 `<registered-agent-id>` 原样输出），且不调用 `loopx todo claim`。**受管认领与五元组缓存**：`todo claim` 直接调用 `loopx --format json todo claim --goal-id <gid> --todo-id <tid> --agent-id <owner> --claimed-by <owner>`（透明适配 `hard_lease` / `soft_claim`），成功后将 `claim_operation_id` 连同五元组（`goal_id` / `todo_id` / `agent_id` / `registry_path` / `handoff_mode`）缓存至 `$LOOPX_TMP_DIR/claims/<gid>--<tid>.json`（仅作跨进程凭证缓存，非第二状态源）。**受管完成与 Q1 双分流停机恢复**：`todo done` 直接调用 `loopx --format json todo complete --goal-id <gid> --todo-id <tid> --agent-id <owner> --claim-operation-id <op_id> [--evidence <ev>]` 原子完成并释放租约（成功后清理缓存），优先接受显式 `--claim-operation-id`，否则读取缓存并校验五元组完整性；若缓存缺失或五元组不匹配，仅当 LoopX 确认目标租约仍**有效且同 Owner** 时允许自动补领 receipt 后执行 `todo complete`；一旦租约**已过期（`lease_state=expired`）、已释放、已转让/异主持有或 Todo 处于 `deferred` 挂起态（`todo_not_open`）**，一律 Fail-Closed 非 0 停机并原样透出 LoopX `recovery` 指引（提示显式重跑 `loopx-flow todo claim`，`deferred` 须先 `loopx todo update --status open --clear-resume-when` 再认领），**严禁静默重新 `claim`**。LoopX 的拒绝语义为唯一权威，`idempotency_key_reuse` 不得被改写为“已被其他 Agent 持有”。
- **REQ-TODO-SYNC-1** (ADR-0016，**已由 ADR-0030 M2 一步退役并替代为 `REQ-GOAL-PLANNING-1`**) 历史命令 `loopx-flow todo sync <feature> [--dry-run] [--supersede <tid>] [--goal-id <gid>]` 曾将 `04-contract.md` 的 Story 执行表机械投影为受管 Todo，**不耦合 `approve contract`**：① Story 执行表固定四列 `Story ID` / `Required Write Scope` / `Depends On` / `Validation Command`，Story ID 须同时存在于 `03-stories.md` 与 AC 矩阵，scope 非空；② 幂等键 `operation_id = wf-sync:<feature>:<sha12>:<story>`（`<sha12>` 为当前 `04-contract.md` SHA256 前 12 位），判重以 `todo add --operation-id` 的幂等重放为权威（`already_exists=true` 即已注入；`todo list` 不投影 `operation_id`，不自行实现第二套判重），注入的 Todo 文本固定前缀 `[wf-sync:<feature>] ` 作为归属凭据，已 `done` 的 Todo 保留，不建专属索引文件；③ 注入透传 `task_domain=code`、取自真实 remote 的 `task_repository` 与非空 `required_write_scopes`，三元组缺任一项必须披露并保守退化为全局 `write_scope_conflict`，不得静默按隔离放行；④ `Depends On` 表示被依赖的 Story 解锁当前 Story（按拓扑序注入，被依赖者先注入；注入被依赖 Story 时带 `--unblocks-todo-id <当前 Story 的 todo_id>`），环依赖非 0；`Validation Command` 必须是无 shell 的单条 argv 安全命令（否则改用 `--validation-command-json`）；⑤ 合同修订导致 `<sha12>` 漂移时，进行中/待办旧 Todo 一律阻断并要求显式 `--supersede <tid>`（仅接受带 `[wf-sync:<feature>] ` 前缀且非 `done` 的 Todo）；因 LoopX successor 必须已存在且同文本 add 与 active 旧 Todo 冲突，必须先 supersede 再注入，successor 以 `--reason "wf-sync-drift successor=<新 todo_id>"` 落在原生 `reason` 字段（未持租时先受管 claim 取得租约栅栏），不删除历史、不写第二份账本；⑥ `--dry-run` 复用 `todo add --dry-run --operation-id` 判重并打印计划，零写入；⑦ 双层写范围基准禁止复用同一把尺子：`todo done` 在调用 `loopx todo complete` 之前核验单任务增量落在该 Todo 的 `required_write_scopes` 内（越界非 0 中止，不改写 LoopX 结论），`check` 核验 `merge-base(resolve_change_quality_base_ref, HEAD)` 到**已提交 HEAD**（工作区必须干净，`.loopx/` 除外）落在本 Feature 所有已同步 Story 的 `required_write_scopes` 并集 ∪ `specs/features/<feature>/**` ∪ `specs/archive/**/proofs/**` ∪ 契约引用的 `docs/adr/NNNN-*.md` 内；仅当本 PR 变更了 `04-contract.md` 时，额外允许 `docs/prd/loopx-workflow.md` 与 `docs/design/loopx-workflow-design.md` 回写；⑧ 执行前置：`04-contract.md` 必须已 Gate1 冻结（`Contract-Status: FROZEN & APPROVED` 且 SHA256 等于 Goal 锁定的 `contract_revision`），未冻结/未审批不得注入；⑨ 无 `loopx`/无胶囊/契约未冻结/缺表/缺 scope/依赖不可解析/未显式 supersede/`todo add` 失败一律非 0，重入靠 `operation_id` 幂等，不建第二套操作账本。本命令已按 [ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md) 一步 `delete-first` 退役，调用时明确退出码 2 并引导至 `todo plan` + 原生 `loopx todo add`；其双层写范围守卫语义保留并重锚至 `lib/write-scope-guard.js`（`todo done` 守卫单 Todo `required_write_scopes`，`check` 守卫 `PR Declared Slice Scope ⊆ Contract Allowed Write Scope`，并向后兼容历史 Story 执行表老胶囊）。
- **REQ-GOAL-1** 运行态 `ACTIVE_STATE.md` 归 LoopX runtime（不入 Git）；胶囊归档只允许独立命名的 `ACTIVE_STATE.snapshot.md`（`historical_snapshot: true`，不得作为当前权威恢复依据）。`merge`（单 PR Feature / Issue / `--close-feature`）与 `close <feature>`（多 PR Feature 终验）共享同一幂等前向补偿内核，均以可观测状态做幂等：已 `MERGED` 时跳过合并与 readiness，只补未完成步骤；stop/retire 的“已执行”识别为成功；stop/retire/sync/archive 任一失败非 0，并打印“已合入、未闭环”与重跑命令；只有全部步骤完成才打印完成。合入后刷新本地 base 分支并提交/推送 archive 移动，push 失败同样非 0。多 PR 单片 `merge` 与 `close <feature>` 终验已在 [ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md) M4 落地解耦（见 `REQ-FEATURE-FINAL-ACCEPTANCE-1`）。
- **REQ-ISSUE-PIPELINE-1** `issue` 的 `fix_pr` 默认 dry-run：从 LoopX `issue-fix feasibility` 读取 `decision.route` 与 `decision.reason_codes[]`，并用 `issue-fix workflow-plan` 输出计划；`--execute` 必须绑定每 Issue Goal（或 `--init-goal`），才建/领 `fix/issue-<id>`。修复按 `impact:R0/R1/R2` 分级：R0 纯文档 0 Goal、不跑 `check`；R1/R2 复用 `loopx-flow check --goal-id` Receipt 与 Gate2；R2 留在 Issue 管线，只有 `contract_impact=changed` 才要求 Accepted ADR，且被本 PR 新增/修改的 ADR 需 Owner 的 `adr-accepted: <path>` + `head=<oid>` 授权评论佐证（作者自写 Accepted 不构成授权）；`merge` 按分支 Issue 编号选取 `loopx-impact` 标记，标记 issue 与分支不一致即非 0；Issue 路径不写 `05-evidence.md`。**ADR-0035（Accepted）**：Wave 1 已退役历史 Fast-Path 脚本；Issue 分支与 PR 固定经 `loopx-flow issue <id> --execute` + `loopx-flow pr create --issue <id>` 交付，不得直推 `main`，Fast Path 不得绕过 Gate2；退役不以任何方式放宽 Gate2/Receipt。`merge` 支持 `--goal-id` 并以可观测状态做幂等：已 `MERGED` 时跳过合并与 readiness，只补未完成步骤；stop/retire 的“已执行”识别为成功；stop/retire/sync/archive 任一失败非 0，并打印“已合入、未闭环”与重跑命令；只有全部步骤完成才打印完成。合入后刷新本地 base 分支并提交/推送 archive 移动，push 失败同样非 0。

#### Feature 对象模型与多 PR 交付（[ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md) Accepted / M1–M5 已合入）

> 以下 10 条需求为 [ADR-0030](../adr/0030-feature-object-model-and-multi-pr-delivery.md)（`Accepted`）定义的 Feature 多 PR 交付契约，已在 `main` 按 M1–M5 落地（含 `todo plan`、`close <feature>`、PR Program 投影与 `loopx_topic_v2`）。

- **REQ-FEATURE-GOAL-BINDING-1** 每个 Feature 必须且只能绑定一个 LoopX Goal（`1 Feature : 1 Goal`）；绑定关系写入冻结 `04-contract.md` 的 `LoopX Goal` 并能从 LoopX canonical registry 读回校验，统一入口为 `lib/feature-identity.js` Resolver。身份解析按「显式 `--feature` / `--goal-id` > 冻结 `04-contract.md` 的 `LoopX Goal` 与 PR `loopx-meta`（两者须一致）> 分支前缀 `feature/<name>[/<slice>]`（只确定 Feature/Slice，不推导 Goal）」优先级确定；支持任意原生 Goal ID（含 `goal-<uuid>`）；显式/契约/PR meta 冲突、缺失与同 Feature 多 Goal 歧义均 Fail-Closed（`GOAL_BINDING_CONFLICT` / `GOAL_NOT_FOUND` / `GOAL_AMBIGUOUS` / `GOAL_METADATA_INCOMPLETE`）；仅 Resolver 保留历史胶囊 `legacy_derived` 只读兼容，所有写路径拒绝并返回 `GOAL_LEGACY_WRITE_FORBIDDEN`；同一 Feature 的多个并行 linked worktree 共享主 checkout canonical registry 中的同一 `goal_id`，不得创建第二份 `.loopx/registry.json`。
- **REQ-FEATURE-REQUIREMENT-1** 每个 Feature 至少具有一条结构化 Requirement。Story 允许为 `0..N`（支持 User / Job / Technical Story）；没有 Story 时必须提供 Technical Requirement 与清晰验收边界，严禁以 Story 可选取代需求定义。
- **REQ-FEATURE-AC-1** 每个 Feature 必须有 Feature-level AC 与冻结 `Allowed Write Scope`；每个 Story / Technical Requirement 必须关联至少一条可观察 Oracle 的 AC。Feature AC 是规格权威，映射进入 LoopX Goal Acceptance（不假设 LoopX 原生存在 `feature_ac_id` / `story_id` 字段）。
- **REQ-GOAL-PLANNING-1** Feature 的执行 Todo 必须在绑定的 LoopX Goal 上下文中通过原生 `todo plan` 只读检查点（M2 替代 `todo sync` 机械注入）与原生 Todo CLI 产生；Workflow 不维护独立 Planner、并行 Todo 账本或本地计划文件。新增显式 `loopx-flow todo project <feature> [--plan <file>] [--execute] [--goal-id <gid>] [--supersede <todo-id> ...]`：默认 dry-run 零写入，仅 `--execute` 写入，`--dry-run --execute` 同时出现退出 2；前置为统一 Resolver 解析 Goal、`04-contract.md` 已 Gate1 冻结且 SHA256 等于 Goal 锁定的 `contract_revision`，未冻结或锁不匹配 Fail-Closed；经原生 `status`/`todo plan` 读取检查点，按 `loopx_planning_batch_proposal_v1` 校验 `--plan`（缺省可从冻结契约 AC/Task 生成确定性任务）并调用原生 `todo plan-batch` 预检，再以逐条原生 `todo add --operation-id wf-task:<feature>:<sha12>:<task_key>`（batch 不支持隔离三元组时）写入、必要时 `todo supersede`，最后以 `todo project-markdown --execute` 由 LoopX 原生渲染 `ACTIVE_GOAL_STATE.md` 并读回 `status --include-task-graph` 与 `todo list` 校验；隔离三元组（`task_domain=code` / 取自真实 remote 的 `task_repository` / 来自契约声明的非空 `required_write_scopes`）缺任一 Fail-Closed；契约 SHA/任务键漂移的旧 open/claimed Todo 未显式 `--supersede` 一律非 0 并列出待 supersede 的 todo-id，不覆盖历史；重复投影以原生 `operation_id` 幂等重放（`already_exists`）为权威，不建第二套账本；`--plan` 仅接受 `loopx_planning_batch_proposal_v1`（缺 `schema_version` 与 summary 输入 Fail-Closed）；Gate2 user_gate 绑定 PR snapshot `headRefOid`/`headRefName` 且不得用本地 HEAD 代替；仅 `wf-task:<feature>:` 标记 Todo 纳入漂移，无关原生 Todo 不受影响；Gate1/旧 head Gate2 过期 open `user_gate` 未显式 `--supersede` 一律阻断并列出 todo-id，显式处理通过原生 cancel 保留历史，`release-approve` 同步取消旧 open Gate2 确保 closeout 不被阻塞。继续保留双层写范围守卫（`todo done` 守卫单 Todo `required_write_scopes`，`check` 守卫 `PR Declared Slice Scope ⊆ Contract Allowed Write Scope`）。
- **REQ-TODO-TRACE-1** Todo 与 Requirement / Story / AC 建立 `N:M` 追溯关系，不要求 1:1 映射；投影任务文本携带 `[AC-*]`/`[REQ-*|TR-*|Story-*]` 可见标签，并以原生 Todo `note` 中的稳定归属标记关联 `wf-task:<feature>:<sha12>:<task_key>`；Todo 的身份、状态、依赖、claim、lease、completion、supersede 与 Evidence 以 LoopX 原生数据为准，不新建独立 Trace Registry；待决 Gate1/Gate2 以原生 `role=user`、`task_class=user_gate`、`decision_scope`（Gate1 `other:goal:<contractSha>`，Gate2 `other:goal:<contractSha>:gate2:<pr>:<head12>`）与 `--global-gate` 的 open Todo 显式投影，仅授权人触发的 `approve contract`/`release-approve` 以 `--decision-outcome approve --evidence` 幂等完成，拒绝/取消/证据不一致冲突 Fail-Closed，worker 不得自动授权。
- **REQ-FEATURE-MULTI-PR-1** 一个 Feature 可由多个 PR（Sequential / Stacked / Parallel）交付。多 PR 模式由首个 Spec Anchor PR 承载 `00~04` 与 Gate1 评论入主干，后续 Slice PR 绑定同一 `feature` / `goal_id` / `contract_sha` / `slice_id` 且不抢改 `01~04` 或同一 `05-evidence.md`；Stacked PR 须在合入主干前基于最新精确 `headRefOid` 生成严格 `change-quality` 收据，Parallel PR 按精确 `scope_fingerprint` 与 `headRefOid` 校验防串用。
- **REQ-PR-GATE2-1** 每个 PR 独立执行 Gate2，授权必须绑定当前 PR 的精确 `headRefOid`、`contract_sha` 与对应 Review / CI / readiness 证据；不同 PR 与不同 HEAD 之间不得继承授权。
- **REQ-FEATURE-FINAL-ACCEPTANCE-1** 单 PR `merge` 默认只完成单 PR Gate2 合入与投影刷新（单 PR Feature 兼容 `--close-feature`），不自动关闭 Goal 或归档胶囊。Feature 只有在新增 L0 命令 `loopx-flow close <feature>` 核验全部 8 项终验条件（快照完整、必需 PR 全 `MERGED`、全 Feature/Requirement AC 满足、`coverage=complete`、`loopx goal-acceptance verify --execute` 通过、无阻塞项、汇总 `05-evidence.md`、满足 LoopX 关闭条件，含 `Contract v1 → v2` 按 AC 影响面保鲜校验）后，才执行 `goal-lifecycle stop` / `retire` / `sync-global` 与 Archive 幂等补偿。单 PR Feature 从未登记多 PR 快照时，`close` 允许以唯一已 `MERGED` 归属 PR（`feature/<feature>`、`feature/<feature>/<slice>` 分支或 `loopx-meta.feature`）的权威 GitHub 读回构造单 PR `loopx_pr_program_snapshot_v0`；读回必须使用全量分页 PR 清单（禁止 `--limit` 截断误判），快照 `contract_sha` 必须取自 PR 的权威绑定（`loopx-meta.contract_sha` 或绑定该 head 的 `release-authorization` Gate2 评论）并与当前 `04-contract.md` 一致，`checks` / `review` 必须按真实 check-runs 与 review/Gate2 证据读回；多 PR、多 slice 信号、未合入、契约漂移、CI/审批缺失或失败、零归属 PR 或读回失败一律 fail-closed，不移动胶囊。`close`/`archive` 的 `<feature>` 必须是单一安全路径段（禁止 `../`、`/`、`\`、`.`、`..`），非法输入退出码 2。
- **REQ-PR-PROGRAM-1** 多 PR 组织与监控复用 LoopX `loopx-pr-program` 能力与 `loopx_pr_program_snapshot_v0`，快照存 `.loopx/cache/pr-program/<feature>/`；不为每个 PR 建 Goal 或 Monitor Todo；仅当 `result_completeness.complete === true` 且前后 `scope` 指纹一致时允许更新基线或用于 `close` 放行。
- **REQ-PR-SLICE-CONFLICT-1** PR 冲突检查升级为 `loopx_topic_v2`；同切片（`feature:<f>:slice:<slice_id>`）、同改 `04-contract.md`、或同 Feature 下无 `--stack-on` 祖先关系的 `covers_acs` / `write_scopes` 实质冲突一律阻断，防止改名绕过；确属取代须显式同作者 `supersede`。

#### 精简硬化与 ADR 生命周期（[ADR-0035](../adr/0035-slimming-guardrails-and-retirement.md) Accepted）

- **REQ-SLIMMING-1** (ADR-0035 D1/D4，Accepted) 生产代码面（`lib/**` + `bin/loopx-flow` + `scripts/**` 的代码行与 AST 函数节点）以 `slimming-baseline.json` 做单调递减棘轮：任一模块计数高于基线即 L0 失败，降低后写回；`04-contract.md` §4.2 对实现切片自身锚点内实际新增/修改/删除模块的精确基线登记/调整（合同所需变化按实测值记录依据、不设余量）不视为弱化棘轮，但禁止改写他片行或无依据抬高无关阈值；行数只是预算，**严禁按行数硬切文件**。Wave 0 先落护栏，新增护栏代码（含测试）≤500 行；最终目标 ≤16,330 行（基线 `2211723` 为 32,457 行，约 -50%），Wave 0–3 结束 ≤23,000 行（约 -30%）作为中期 Gate 复核点，安全与墙钟速度零退化后才决定是否进入 Wave 4–6。Wave 3 的 C1/C2/C3 拆为 3 个独立 Slice PR；每个 Slice PR 必须满足 `deletions > insertions`、四门禁全绿、Real-CLI Canary、墙钟基准不退化、原生 `review` 通过、独立 Gate 2。Never Cut：外部功能、原生 `loopx` 调用契约、运行速度、安全红线与既有安全断言。
- **REQ-ADR-LIFECYCLE-1** (ADR-0035 D2，Accepted) ADR 新增终态 `Absorbed`（与 `Superseded` 并列），归档目录固定 `docs/adr/archive/`；`docs/adr/README.md` 拆为 Active 热读索引（≤12 份）与 Archive 索引。`docs-static-check.js` 接受 `Absorbed`、归档的 `Absorbed`/`Superseded` 不再要求 `adr-accepted` 评论、`ADR-NNNN` 引用完整性同时扫描顶层与 archive；`acceptance-rules.js` 的双向索引覆盖 archive；`doctor` 将 `Absorbed` 视为 settled。Active 热读固定 11 份：`0001`、`0008`、`0010`、`0013`、`0020`、`0021`、`0022`、`0026`、`0030`、`0034`、`0035`；最终归档 23 份（20 份 `Absorbed` + `0016`/`0018`/`0028` 三份 `Superseded`，`0033` 为保留空号）。Wave 0 先归档 20 份 `Absorbed` 与 `0016`/`0018`，此时 Active 为 12（含仍在现行的 `0028`，仍满足 ≤12）；Wave 3 退役 `--async` 后 `0028` 改为 `Superseded by ADR-0035` 并归档，Active 稳定为 11。
- **REQ-SHORTCUT-1** (ADR-0035 D1，Accepted) 任何临时兼容、新旧双轨或过渡实现必须写成 `// shortcut: <reason>; target=ADR-NNNN; remove-by=Wave-N`；L0 检查要求 `target` 与 `remove-by` 均存在，超过到期波次仍存在即失败，禁止以无到期日的 TODO 长期保留旧轨。

#### 薄接入壳与能力自适应适配（ADR 0038，Proposed；Phase 0 仅规格锚点，尚未实现）

> 以下 4 条需求由 [thin-shell-capability-adapter 胶囊](../../specs/features/thin-shell-capability-adapter/00-INDEX.md) 与 Proposed ADR 0038 锚定，描述目标架构契约，不构成当前已实现行为；在 ADR 0038 被授权接受并完成实现切片前，不得据此声称相关能力已落地。

- **REQ-THIN-SHELL-1** `loopx-workflow` 始终是薄接入壳：保持六条不变量——① 单一原生执行边界（只有 `lib/adapters/loopx.js` 执行 `loopx`、只有 `lib/adapters/gh.js` 执行 `gh`，由 `scripts/arch-guard.js` 持续守护）；② 不建第二状态权威（Goal/Todo/Lease/Gate/质量收据/验收执行以 LoopX 为唯一权威，本地仅允许受 `.gitignore` 管理块覆盖的可丢弃运行态）；③ fail-closed、绝不静默降级（无原生且无启用 polyfill 阻断并给修复命令；原生存在但不兼容阻断且不得被 polyfill 覆盖；可选能力缺失才 WARN）；④ Polyfill 先声明、后可退役（同一能力同一时刻只允许一个生效实现，退役走 delete-first）；⑤ 保留离线价值面（无 LoopX/无 gh 时 `init`、`doctor` 降级诊断、`pre-review --l0-only`、只读 `status` 与本地 todo 投影仍可用）；⑥ 不新增第二套能力注册表（能力 ID 以 LoopX 原生目录为准，workflow 清单只做目标原生 capability/protocol 外键与本包实现映射）。实时 scope guard 在 Feature 多 PR 生命周期中必须按分支/PR/CLI 身份选择对应 `slices/<Sn>-contract.md` 或主 `04-contract.md`（由非 Story 的强制前置 S0 预置接入 `pr`/`pre-review`/`todo`/`check`/`review` 调用链，不依赖人工 `check-subset`，不 union、不回退；切片锚点必须启用严格模式禁用全部隐式 allowlist，仅接受所选锚点显式 token，切片分支改动 `04-contract.md`/`05-evidence.md`/PRD/Design/ADR/其它锚点或任何锚点外路径一律拒绝；主契约保持 Phase 0 文档范围身份并拒绝所有实现路径，跨片仍拒绝；显式共享写范围与有序写权仅限 `04-contract.md` §6.2 表列 baseline、S0 与 S3/S4/S5 接线文件及主契约-S6 `05-evidence.md`，共享 token 不授权并集声明）。S0–S6 各切片对 `slimming-baseline.json` 仅有 `04-contract.md` §4.2 有界写权：仅处理本片 `Allowed Write Scope` 内实际新增/修改/删除生产模块的精确行（新增登记实测指标；合同所需实现实际改动自身既有模块时按实测值精确调整并在 PR 记录依据与前后值、不设余量；删除/缩小则删除/下调），禁止修改他片行、本片未实际改动的无关行或无依据抬高既有阈值，并以 `node scripts/l0-ratchet.js` 与 clean tree `npm run verify` 验证 L0 棘轮；S6 除登记/调整自身新 pack 工具与旧工具行外负责最终审计全部 S0–S5 行（异常阻断并要求所属切片修复，不越权代改）。CLI 兼容与退出码/帮助契约、跨权威只读绑定与投影、人类断点与授权策略、PR/Feature 胶囊生命周期语义、确定性下一步与技能路由、产品表面/诊断、接入隔离与 pack 选择、WARN/BLOCK 策略为永久薄壳职责，不因原生能力增长而迁移为 polyfill。
- **REQ-CAPABILITY-NEGOTIATION-1** (ADR 0038 D1，A1，Proposed) 能力真相源采用“原生目录优先 + 既有三层探针确认”：当 LoopX 支持 `capability list/show --format json` 时，经唯一 adapter 读取并校验目录/详情 schema，获取能力存在性、status、`provider_state.ready` 与 `implemented_protocols`；执行前仍以现有三层探针（`--help` 签名、JSON `schema_version` 白名单与 payload 契约、`--version` 软提示）为权威契约层。裁决 fail-closed 且与 `04-contract.md` §7.0 14 行权威表逐行同形，显式区分 `status_floor` rank、`default_enabled`/显式启用证据、`provider_state.ready` 与探针兼容性四个独立维度：目录可用时，能力已声明且 status 有效、rank ≥ 显式 `status_floor`（含 manifest floor=`experimental` 且能力 status=`experimental`）、已启用（`default_enabled: true` 或 `default_enabled: false/未知` 且有显式启用证据）、`provider_state.ready: true`、协议探针通过 → `native`（即使 polyfill 开启也永远优先）；能力已声明但 `provider_state.ready: false/缺失/未知` → `blocked`（不得判定为能力缺失、不得走 polyfill、不自动重试）；能力已声明但 `default_enabled: false/未知` 且无显式启用证据 → `blocked`（不得判 native、不得当缺失走 polyfill）；能力已声明但协议/签名/payload 不兼容或失败/未知、status 有效且 rank < 显式 floor、status 缺失/未知/枚举外 → `blocked`（fail-closed，不自动重试、polyfill 不得覆盖）；manifest `status_floor` 缺失/枚举外 → manifest 校验失败 fail-closed。目标能力未确认时（manifest 唯一未确认形态 `target_native.capability_id: null`、`protocols: []`、`must_be_declared: true`，非目录明确缺失/未声明，也不是已声明原生能力或探针事实）独立走未确认目标行：polyfill 的 `switch` 生效为开启（`enabled_by_default: true` 且未被显式禁用，或 manifest 开关 `default: enabled`）且本地自检通过 → `polyfill`，`resolution` 必须披露 `target_native_unconfirmed: true`、禁止原生委派、`retire_when` 恒 false；否则（开关关闭、本地自检失败或未知）必需能力 `blocked`、可选能力 `WARN`；永不判 `native`，不得复用目录明确缺失/未声明行或猜测/查询目录。仅当目录明确能力不存在/未声明或目标协议明确 `not_declared`（非执行错误/未知），或目标能力未确认行且 `switch` 生效开启并通过本地自检，且 polyfill 通过自身校验 → `polyfill` 并输出 `resolution: { impl, target_native, retire_when, reason }`；否则必需能力阻断、可选能力 WARN 披露。禁止将 `experimental`、默认关闭或 provider 未就绪合并为“未达门槛”而一概阻断；`status_floor: experimental` + 显式启用 + `provider_state.ready: true` + 探针通过必须判 `native`。LoopX `2.3.0` 等旧版无目录命令时必须先运行既有三层探针：探针确认原生存在且兼容 → `native`（即使 polyfill 开启）；原生存在但不兼容 → `blocked`（禁止 polyfill 静默覆盖）；只有探针明确确认能力/协议缺失（`absent`/`not_declared`，非执行错误、未知或无法判定）才按 polyfill 开关裁决为 `polyfill` 或必需 `blocked`/可选 WARN；探针失败/未知一律 `blocked` fail-closed；不得因目录缺失新增阻断；绝不在原生执行失败后自动改用 polyfill 重试。缓存键包含二进制真实路径/版本、目录摘要、协议 schema 集合与探针版本；`doctor`、`status --next --format json`、`pre-review --json` 输出机器可读解析清单与退役条件求值状态。不另造版本体系，只消费/校验原生 `requires_loopx_api`、协议 `schema_version` 与目录 schema。
- **REQ-POLYFILL-CARRIER-1** (ADR 0038 D2，B1，Proposed) 原生缺失的仓库侧/宿主侧能力以包内 `lib/polyfills/<id>/` 清单模块提供：`04-contract.md` §7.2 是 `wf_polyfill_manifest_v0` 唯一机器 schema，每个 polyfill 含 `manifest.js`（目标原生 capability/protocol 外键 `target_native{capability_id,protocols[{id,schema_version}],status_floor,must_be_declared}`、`enabled_by_default`、`switch{kind,name,default}`、`impl{entry,owned_paths}`、对等测试、回放夹具数组、`retire_when`）与实现入口；`status_floor` 仅允许 `experimental` < `compatibility-facade` < `active-preview` 枚举（缺失/枚举外 fail-closed）。`target_native.capability_id` 只有两种合法形态：目标能力已确认时为目录/探针可验证的非空字符串（禁止空串/占位/猜测/伪造），目标能力整体未确认时唯一合法形态为 JSON `null` 且同时 `protocols: []`、`must_be_declared: true`，裁决独立走 `04-contract.md` §7.0 未确认目标行（`switch` 生效开启且本地自检通过才可 `polyfill` 并披露 `target_native_unconfirmed: true`，否则必需 `blocked`/可选 `WARN`；永不判 `native`、禁止原生委派、`retire_when` 恒 false）；validator fixture 必须接受唯一 null 形态并拒绝伪造 ID/空串/null 配非空协议/缺 `must_be_declared`。对等测试 `tests/unit/polyfills/<id>-*.test.js`；`retire_when` 采用机器可判结构化条件（`native_capability` 按 §7.0 达到 `status_floor`、provider ready、已启用/显式启用证据成立且 capability 已确认，`capability_id: null`/未确认恒 false；`native_protocol` 协议/命令已声明且探针通过，未声明或能力未确认恒 false；`parity_suite` 全绿；`replay_fixtures` 无回归；`resolver_ci` 由非循环条件与回执有效性合取得出 `retire_ready === true`）。`parity_suite`/`replay_fixtures` 必须由既有不可变测试基线提交 **B**（R 的严格祖先，包含实现/manifest/fixtures/对等套件）对应的 `wf_polyfill_retirement_receipt_v0` 回执（提交于 **R**，`baseline_revision` = B，含 manifest/fixtures/protocol 指纹、原生状态/探针、归一化对等/回放结果与 `retire_ready`，不得写 R/D/E 自身哈希、不得预填未来 D 结果；R 自身提交身份由 E 验证回执 `receipt_commit`/`receipt_digest` 外部绑定）证明，并以 B 树重算一致，不在删除后的 HEAD 重跑已删除套件。无损退役协议：对等基准是原生协议 schema 与归一化 verdict/receipt/错误码/退出码/只读或显式写入副作用，差异为零或有书面豁免；影子比对不双写，权威执行只选一路；B→R→D→E 可构造回执链=既有基线 B → 只新增回执的提交 R → 完整 delete-first 的删除提交 D → 只新增 D-bound 验证回执 `wf_polyfill_deletion_verification_v0` 的验证提交 E；D 是 R 严格后代，`git diff R..D --name-status` 仅允许 `D`/`M`：`D` 必须精确覆盖期望删除集合（R 树内 `lib/polyfills/<id>/` 全部文件、匹配 `impl.owned_paths`/`parity_suite`/`replay_fixtures` 目录的文件、`tests/unit/polyfills/<id>-*.test.js`），不得有 `A`/`C`/`R`/`T` 或范围外 `D`；`M` 只允许 R 树已存在且同时属于执行该退役的所属切片（S3/S4/S5）锚点 `Allowed Write Scope` 的白名单伴随清理——`slimming-baseline.json`（D 提交仅删除自有已删除/修改模块的过期行或下调对应缩小行，不新增/不上调；不得修改其它切片行，R 基线引用被删路径时必需），以及该锚点内、R blob 字面引用该 polyfill 目录/manifest/开关名的既有共享 dispatcher/调用方/import-export/测试文件（只移除或重定向开关分支、导入导出、注册或测试引用，可重定向到既有原生/共享模块；不得新增实现、新文件、兼容 shim、第二实现或新 polyfill 引用；不得修改 `05-evidence.md`、`docs/adr/*.md`、设计文档或任何锚点外路径；未知/锚点外/白名单外 `M` 拒绝；退役证据保存在 R/E 回执、退役 PR 正文与测试输出，最终由 S6 汇总至 `05-evidence.md`，若需 Design/ADR 语义变更则另开 Spec 修订 PR 重过 Gate1）——并保留回执；E 是 D 严格后代并绑定实际 B/R/D 提交、R 回执摘要、D tree/diff 摘要、`delete_first_verified`、D 零引用与离线验证结果。退役 PR 在**合入前**以 PR 分支对象为权威校验 B→R→D→E 严格祖先链、回执字节/摘要、B 重算指纹、`R..D` name-status 白名单与 D 零引用，并由所属 S3/S4/S5 切片按 `04-contract.md` §4.2 更新自身锚点内 `slimming-baseline.json` 行（S6 不执行 D 删除，仅最终基线审计、自身模块行写回与汇总证据），不留兼容 shim 或第二实现；合入前须将 B/R/D/E 推至持久不可变 refs `refs/loopx/retirements/<polyfill-id>/{B,R,D,E}`（命名空间不允许时回退附注 tags `refs/tags/loopx-retirements/<polyfill-id>/{B,R,D,E}` 并在 PR 记录实际 ref 名，只增不移动不删除）；因 `loopx-flow merge` 采用 `gh pr merge --squash --delete-branch`，合入后不得要求或使用 `git log`/`merge-base` 在 squash 后的 `origin/main` 上重放 R/D/E 祖先或查找原始 R/D 提交，而以可达 squash commit `S`、`S^{tree} == E^{tree}`、S 树内回执/verification 字节摘要匹配 E 且 S 唯一引入 verification 路径产出 `wf_polyfill_post_merge_audit_v0`，新 clone 拉取上述 refs/tags 后重跑树/字节绑定校验；refs 不可恢复/不可重算时明确 `post_merge_reproducible: false`、`audit_scope: "pre_merge_only"` 并披露，不得声称合入后可复现。拒绝自哈希占位、回执缺失/摘要不符/指纹漂移/陈旧/E 缺失。P1/P2 退役前置包括 R 回执 `offline_value_check.required: true`，且必须在删除提交 D 的提交树上实跑无 LoopX 的安装态外部仓旅程，由 E 验证回执记录真实 command/exit_code/observed 与 `no_loopx_installed_package_journey: "pass"`，证明通用引擎/仓库 pack 仍提供离线 L0/L1 与 fail-closed 写范围守卫；R 不得预填未来 D 结果，E 缺失/旅程失败/未执行/未知即禁止退役。通用引擎/pack 永久保留该离线执行与规则，不得删给原生、弱化为 WARN 或仅在线，该约束适用于所有退役规则与 P1/P2 退役路径。初始必须 delete-first 清理：遗留同步评审回退双轨（`authentic-review` 同步模型审查路径及仅被其使用的 `pipeline-steps`/`state-kernel`/`model-runner`/`bundled-runner`/`prompt-builder` 等，PR 正文生成迁至既有 body generator 路径）、已弃用空 re-export 壳 `lib/domain/acceptance-tree.js`/`lib/domain/acceptable-tree.js` 及其引用、`lib/paths.sh` 与 `scripts/preflight-check.sh` 中重复的 LoopX 解析/registry 默认、与原生重叠且已可由原生承担的检查；`// shortcut:` 继续管理行内临时分支但不替代 manifest。Polyfill 初始映射为 P1–P10（VerifyTree 本地引擎/节点、write-scope 切片子集守卫、PR 主题冲突/重复主题、启动前语义查重只读建议、工作流文档规范检查（归仓库 pack）、仓库级架构/棘轮/shortcut/包元数据/单批准权威守卫、薄宿主评审委托包装、本地四门禁收据桥接与 gate-cache、证据组装器、Feature 多 PR 生命周期/归档/closeout 判定）；与原生重叠的 delete-first 退役校验优先委托原生 `anti-entropy` 等按 §7.0 全部条件满足消费门槛的能力，默认关闭无显式启用或 provider 未就绪为 blocked、原生未就绪时不伪造其结论。
- **REQ-GOVERNANCE-PACK-1** (ADR 0038 D3，C1，Proposed) 仓库级治理拆为“通用治理引擎 + 仓库 pack”：引擎负责树执行、节点/扫描器接口、摘要、收据、结果呈现与规则加载；仓库 pack（至少 `lib/packs/loopx-workflow/` 与外部仓默认通用 pack）声明节点目录、扫描器、文档契约、仓库专属写范围白名单、核心技能清单与工具入口；`isLoopxWorkflowSourceTree` 仅作默认 pack 选择器，不再决定整块规则是否跳过。通用引擎不得硬编码 `docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md` 或 workflow ADR 等源码仓路径；外部仓零配置使用通用 pack 执行有意义的通用 applicable 离线 L0/L1，不适用节点显式披露原因且不伪造 PASS。`loopx-workflow` 源码 checkout（含通过已安装全局 `loopx-flow` 运行）仍执行完整严格治理检查，保留 v1.2.4 D6 的已安装 CLI 源码检出治理与既有 L0/L1 承诺；源码仓专属工具（`prove-surface`、`blind-review`、分支保护、freshness 等）迁入源码仓 pack 工具目录，不在外部仓默认执行路径中且不破坏源码检出的可解析性。Pack 加载 fail-closed，只允许显式启用/已提交且解析在仓内的受控声明与脚本，不静默执行未声明代码，不成为绕过 Gate/审批/安全断言的旁路。统一 registry 与 LoopX 路径解析：Node 单一实现（`lib/paths.js`/`runtime.js`）与 Shell 薄包装共用，遵循 `LOOPX_REGISTRY` 显式优先及现有 LoopX 运行时/全局默认解析，外部仓不再默认 `<root>/.loopx/registry.json`，显式路径无效或无法解析 fail-closed；linked worktree 绑定主 checkout canonical registry 的既有行为不变且不创建第二份 registry；`scripts/preflight-check.sh` 删除第三份 `resolve_loopx_bin` 并复用同一 Node 解析器，`lib/paths.sh` 收缩为最小薄包装。

#### 明确不在本基线里的行为

下列情况是现码行为，**不是**已承诺的失败即停。要改变它们，走 ADR，并改 `REQ-FAILCLOSED-1` 或新增需求。

- `status`：没有 `loopx` 时列出 `specs/features/`；`loopx status` 失败被忽略。

`doctor`、无 feature 的 `check`、合入后的全局退役与同步已由 ADR-0002~0004 收紧，不再属于“不在基线”的行为。

### 7.3 技术边界

编排器由 `bin/loopx-flow` 薄入口与带类型的 `lib/{cli,workflows,domain,adapters,infra}/*` 分层模块组成（零 I/O 领域边界由 `scripts/arch-guard.js` 机械强制）；原生技能遵循 [ADR-0032](../adr/archive/0032-empirical-context-governance-and-skill-topology.md) 的 7 技能拓扑（`skills/README.md`）。控制面状态在本机 `.loopx/`，该目录的注册表不作为产品契约提交进 Git。四大门禁是仓库自己的 `npm` 脚本，类型检查使用 `tsc`（`checkJs: true`）。

### 7.4 假设与未决

- **假设** `REQ-TRACE-2/3` 的代码门禁落地前，Agent 会遵守 `AGENTS.md` 与 ADR-0001。若后续胶囊再次写出完整产品 PRD，这条假设失败，应优先做门禁而不是再加一份索引文档。
- **已决** `check` 的 Goal 身份、`merge` 后的全局退役与同步分别由 ADR-0004、ADR-0002 收紧；本版不再保留这两项“未决”。
- **backlog** 仍暴露的 LoopX 原生命令封装记录在 GitHub issue #15，由后续变更按 `REQ-FACADE-2` 逐步收敛。
- **历史漂移** `specs/archive/hard-guard/02-prd.md` 仍写着 `docs/decisions/` 和 `.feat/specs/`。当前路径以 `REQ-CAPSULE-1` 为准。不回改那份历史正文。

## 8. 发布范围

**这一版（本文所描述的当前基线）**

- 一份产品 PRD、一份详细设计、ADR 作为增量入口。
- 上列 `REQ-*` 与“明确不在本基线里的行为”。
- 执行胶囊继续存在，角色改为引用产品正文。

**之后**

- `REQ-TRACE-2/3` 已由 ADR-0009/ADR-0011 定义；按 M0 实现「未引用 REQ/ADR 的契约审批被拒」与追溯分级校验。
- 本版已通过 ADR-0002~0006 收紧 `doctor`、无 feature 的 `check`、`approve`、合入后的全局退役/同步、质量扫描以及文档代码双轨生命周期治理；后续行为变化仍按 `REQ-TRACE-1` 先写 ADR。
- 仍暴露的 LoopX 原生命令封装作为 backlog 跟踪（issue #15），不阻塞本版。

**不做**

- 不替换 LoopX 控制面，不在编排器里重判可行性路由。
- 不把阿里 OCR 变成默认阻断。
- 不接企业 IM 作为第三个人类断点。LoopX可以对接IM，跟进Goal执行过程。
- 不把 9 个历史胶囊合并成一个目录，也不为“写这份 PRD”再开一个 feature 胶囊。
- 不在本变更里修改 `docs/guides/loopx-workflow-architecture.html`。该文件是展示页。
