# LoopX Workflow 使用手册

本手册是 `loopx-workflow` 的完整使用与配置说明，覆盖安装、外部仓库接入、命令参考、授权模式、Agent 指南、环境变量与故障排查。产品定位与设计理念见 [README.md](../README.md)，只想尽快接入请先看 [QUICKSTART.md](QUICKSTART.md)。

- **产品需求**：[docs/prd/loopx-workflow.md](prd/loopx-workflow.md)
- **详细设计**：[docs/design/loopx-workflow-design.md](design/loopx-workflow-design.md)
- **决策记录索引**：[docs/adr/README.md](adr/README.md)
- **变更日志**：[CHANGELOG.md](../CHANGELOG.md)

## 目录

- [1. 安装与升级](#1-安装与升级)
- [2. 环境先决条件](#2-环境先决条件)
- [3. 外部仓库快速开始](#3-外部仓库快速开始)
- [4. 命令参考](#4-命令参考)
- [5. 配置与授权模式](#5-配置与授权模式)
- [6. Agent 使用指南](#6-agent-使用指南)
- [7. 环境变量参考](#7-环境变量参考)
- [8. 故障排查](#8-故障排查)
- [9. 延伸阅读](#9-延伸阅读)

---

## 1. 安装与升级

推荐全局安装标准 npm 包，安装后即可在任意仓库中使用 `loopx-flow`：

```bash
# 全局安装
npm install -g loopx-workflow

# 验证安装的 CLI 版本与帮助
loopx-flow --version
loopx-flow --help
```

不想全局安装时，可用 `npx` 临时运行同一套命令：

```bash
npx --yes --package loopx-workflow loopx-flow --help
```

从本地 tarball 安装（离线/内网分发）：

```bash
npm pack
npm install -g ./loopx-workflow-<version>.tgz
loopx-flow --version
```

升级与卸载：

```bash
npm install -g loopx-workflow@latest   # 升级
npm uninstall -g loopx-workflow        # 卸载
```

如果安装后 shell 找不到 `loopx-flow`，请确认 npm 全局可执行目录（`npm prefix -g` 下的 `bin/`）已加入 `PATH`，详见[故障排查](#8-故障排查)。

---

## 2. 环境先决条件

开始前请确认：

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| Node.js & npm | Node `>= 22.22.3` | 运行 `loopx-flow` 与内置校验脚本所需；`npm` 用于安装与分发；调用 LoopX 2.4.4（Effect runtime）需 Node `>= 24.21.0` |
| Git | 可用的 `git` 命令 | `init` / `feature` / 预审均依赖 Git 仓库与分支信息 |
| Bash | `bash`（Linux/macOS 默认可用） | 初始化与前置体检脚本使用 |
| LoopX CLI（可选） | 实测兼容版本 `2.3.0` / `2.4.4` | 未安装时 `init`、`pre-review --l0-only`、读取本地状态不依赖 LoopX；依赖控制面的命令会明确提示或 fail-closed，不会伪造成功 |
| GitHub CLI `gh`（可选） | 需要可用且已通过 `gh auth login` 认证的 `gh` | 缺失与未认证含义不同，体检按 WARN 提示。缺少可用 `gh` 时：需要 GitHub 交互的命令（如 `pr` / `review` / `respond` / `merge` / `issue` / `release-approve`）不可用；`approve contract` 除 `--prepare` 外会因无法核验远端 PR 而 fail-closed；`close` 复用 `merge` 能力域，入口能力探针即要求已安装 `gh`（缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断）；`gh` 可用时，未传 `--snapshot` 且无缓存基线会先自动读回单 PR 权威证据生成快照，直接归档推送被分支保护/pre-commit 拦截时会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed；首次未配置时选择 `single_owner` 的 `init`、缺少完整 `single_owner_risk_acceptance` 时切换到 `single_owner` 的 `config set authorization-mode` 均因需读取 `accepted_by` 而失败；`status --next` 的 GitHub PR 权威降级为 `not_verified` |
| 审查执行器（可选，同步 `review` 完整模型审查用） | 本机 `codex` 或 `claude` CLI（默认 `codex`） | 同步 `loopx-flow review <pr>` 在完整模型审查路径调用本机审查 CLI 执行真实模型审查，需已安装并完成登录/可用；可用 `--agent-bin claude` 或 `REVIEW_AGENT_BIN` 指定，执行器不可用时返回 `NOT_VERIFIED` 并非零退出。符合纯文档路径条件的 PR 默认走静态三项检查（`--full-review` 强制完整模型审查），`review --prepare` / `--submit` 薄宿主协议也不启动本机模型子进程，均不需要该执行器 |

若 LoopX 不在 `PATH` 中，可用 `LOOPX_BIN` 指定可执行文件路径；若指定的路径无效，工具会 fail-closed 拒绝回退，而不是静默使用别的二进制。

`loopx-flow` 不会在外部仓默认创建本地 `.loopx/registry.json`。registry 解析顺序为：全局 CLI 参数 `--registry <path>`（优先于环境变量）→ `LOOPX_REGISTRY`（显式路径不存在即 fail-closed）→ 已存在的项目 `.loopx/registry.json` → 非 linked worktree 且本地缺失时回退 LoopX 自报的运行时 registry（通常为全局 registry）；均不可用则 fail-closed。团队约定优先使用全局 registry；需要显式指定 registry 文件时用全局 `--registry <path>` 或设置 `LOOPX_REGISTRY`，运行工件目录可用 `LOOPX_TMP_DIR` 覆盖。

---

## 3. 外部仓库快速开始

### 3.1 标准接入流程

```bash
cd /path/to/your-repo

# 1. 初始化工作流骨架（不会自动 git add / git commit）
loopx-flow init

# 2. 审核 init 写入的受控文件
git status

# 3. 按提示先切分支，再人工审阅并提交
git checkout -b feature/<name>
git add <files>
git commit -m "chore: initialize loopx workflow"

# 4. 环境与 LoopX 就绪度体检（WARN 不代表阻断）
loopx-flow doctor

# 5. 开启特性胶囊（需要 LoopX CLI；未安装时给出明确阻断提示）
loopx-flow feature <name>

# 6. 只读查看下一步建议（JSON 机器可读）
loopx-flow status --next <name> --format json

# 7. 外部仓库本地 L0 预审（不依赖 loopx，输出 JSON）
loopx-flow pre-review --l0-only --json
```

### 3.2 `init` 的安全边界

- 首次 `init` 需要在 TTY 中确认 `authorization_mode`；非 TTY 环境会 fail-closed 且零写入。自动化/CI 可预先提交合法的 `loopx-workflow.config.json` 后再运行 `init`：`independent` 至少包含 `schema_version: "loopx_workflow_config_v0"` 与 `authorization_mode: "independent"`；`single_owner` 还必须包含完整的 `single_owner_risk_acceptance`（非空 `accepted_by` 与 `accepted_at`），否则配置校验失败并继续阻断。
- 在目标仓内仅写入受控内容：首次 TTY 确认 `authorization_mode` 时写入 `loopx-workflow.config.json`（已有配置时保留），以及 `specs/features/`、`specs/archive/`、`.gitignore` 托管块（覆盖 `/.loopx/`、`qa-acceptance/` 等运行态）、pre-commit hook 与 `.loopx/tmp`。若本机有可用的 LoopX CLI，`init` 完成目标仓写入后还会调用 `loopx bootstrap --project` 初始化/合并 LoopX 项目状态与全局 registry 路由。
- **不会**自动 `git add` 或 `git commit`，不创建空 `bin` / `scripts` / `skills` 目录，也不会在外部仓默认创建本地 `.loopx/registry.json`。
- 失败回滚边界：发生错误时会回滚本次 `init` 在目标仓内新增/改写的受控产物（新建的授权配置、pre-commit hook、规格目录、`.gitignore`、`.loopx/tmp` 等）；不覆盖既有配置，也不会回滚 LoopX 控制面或全局 registry 已产生的状态。
- 传入 `--no-gitignore` 时只跳过 `.gitignore` 托管块和 `.loopx/tmp` 创建，其余受控初始化不变；此时 `.loopx/` 运行态可能出现在 `git status`，请勿提交。
- 重复执行 `init` 是幂等安全的（托管块未变化时报告 `unchanged`）。

### 3.3 `doctor` 与 `pre-review --l0-only` 说明

- 在轻量 Node 仓（有 `package.json` 但缺 `typecheck`/`lint`/`build`/`test` 四门禁）或 Python-only 仓（无 `package.json`）中，缺失门禁/目录只作为 **WARN** 呈现，不阻断 `init` 或 `pre-review --l0-only`；`loopx-flow check` 的本地四门禁收据在补齐门禁后才可用。
- 缺少 `loopx` 时 `doctor` 会明确提示控制面不可用（按设计 fail-closed 退出）；配置好兼容的 LoopX 后即可完成全维体检。缺少 `gh` 或 `gh` 未认证只影响需要 GitHub 或远端 PR 核验的路径，例如 `pr` / `review` / `respond` / `merge` / `issue` / `release-approve`、非 `--prepare` 的 `approve contract`、`close`（入口复用 `merge` 能力域，缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断；`gh` 可用时，缺快照会先自动读回单 PR 权威证据生成快照，直接归档推送被拦截会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed）、首次选择 `single_owner` 的 `init`、缺完整风险记录时切换到 `single_owner` 的 `config set authorization-mode`，并给出对应修复指引；`status --next` 的 GitHub PR 权威会降级为 `not_verified`。`pre-review --l0-only` 与 `independent`/已预置配置的 `init` 不受影响。
- 外部仓执行 `pre-review --l0-only --json` 时，`governance-invariants-lint` 与 `verify-tree-drift-guards`（以及源码仓专属的 `package-metadata-guard`、`user-docs-onboarding-guard`）会以显式 `skipped`（原因 `external-target-repo:*`）披露，不会误报违规；源码仓以及安装态在源码仓/linked worktree 中执行时仍运行治理检查。

### 3.4 工作流阶段速览

| 阶段 | 主要产物 | 关键命令或断点 |
| --- | --- | --- |
| 0 初始化与体检 | 授权配置与受控工作流骨架 | `loopx-flow init` / `loopx-flow doctor` |
| 1 实现取舍 | `01-decisions.md`；产品级取舍先更新产品需求与决策记录 | —（`gate verify decisions` 仅作 Gate1 授权后的复核，新建胶囊此时仍为 DRAFT） |
| 2 需求切片 | `02-prd.md` 列出覆盖的需求或决策 | — |
| 3 故事拆分 | `03-stories.md` 按独立可验证的业务结果拆分 | — |
| 4 规格包与断点 1 | `04-contract.md`（签名/不变量、AC 矩阵、Scope、Verification Plan）与 `00-INDEX.md`；先创建 Draft PR | `loopx-flow pr create <feature> --draft`，再执行 **Gate1**：`loopx-flow approve contract <feature>`（授权后由命令落款 `APPROVED`，可用 `loopx-flow gate verify decisions <feature>` 复核） |
| 5 实现 | 代码、测试与 Todo 进度 | `loopx-flow todo plan`（零写入）→ `loopx-flow todo project <feature> --execute`（或原生 `loopx todo add`）→ `loopx-flow todo claim <todo-id>` |
| 6 本地门禁 | 四门禁结果、严格收据与 `05-evidence.md` | `loopx-flow check` |
| 7 预集成与 PR | 集成分支预演、PR 描述、Ready 状态与五段式审查报告 | `loopx-flow integrate` / `loopx-flow pr ready <pr>` / `loopx-flow review <pr>` |
| 8 断点 2 与收口 | 人类发布授权与 Squash 合入；单 PR 由 `merge` 完成停机归档，多 PR 切片保持 Goal 活跃直到 `close <feature>` 终验归档 | **Gate2**：GitHub Approve 或 `release-approve`，之后 `loopx-flow merge <pr>`；多 PR 最终执行 `loopx-flow close <feature>` |

---

## 4. 命令参考

所有命令均通过全局 `loopx-flow` 调用；完整参数与最新行为以 `loopx-flow --help` 及子命令帮助为准。

| 命令 | 作用 |
| --- | --- |
| `loopx-flow --version` / `-v` | 输出当前安装包版本 |
| `loopx-flow --help` | 查看完整命令面与参数 |
| `loopx-flow init [--no-gitignore]` | 初始化外部仓库工作流骨架、`.gitignore` 托管块与防直推 hook（不自动提交） |
| `loopx-flow doctor` | 前置环境、轻量/严格门禁与 LoopX/GitHub 就绪度体检 |
| `loopx-flow feature <name>` | 创建 `feature/<name>` 分支并生成 `specs/features/<name>/` 胶囊与 Goal（需要 LoopX 能力探针通过） |
| `loopx-flow status [--next] [<name>] [--format json]` | 查看状态；`status --next` 为只读多权威下一步投影，不写文件或改 Goal |
| `loopx-flow sync [--goal-id <gid>]` | 独立同步所选源 registry 的全部 Goal（或指定 Goal）至全局 registry |
| `loopx-flow pre-review [--l0-only] [--json] [--base <ref>] [--allow-unverified-gates]` | 预审准入：L0 静态检查与 L1 双源门禁；`--l0-only --json` 适合离线/外部仓自检 |
| `loopx-flow check [feature] [--with-ocr] [--goal-id <gid>] [--role <spec_anchor/slice/full>] [--slice <id>] [--write-scope <path>]` | 执行本地四门禁与质量收据（要求干净工作区与四门禁配置） |
| `loopx-flow approve contract <name> [--prepare] [--interactive]` | **Gate1 契约审批**：仅授权人执行并锁定契约 SHA256 |
| `loopx-flow gate verify decisions <feature>` / `loopx-flow gate verify contract <feature>` | 阶段流转物理熔断守卫（决策标记 / 契约指纹） |
| `loopx-flow todo list` / `todo plan` / `todo claim` / `todo done` / `todo project` | 查看、规划、受管认领/完成 Todo，以及原生 Todo/Gate 投影 |
| `loopx-flow evidence attach <feature> [--execute]` | 经原生能力回挂 PRD / 设计 / 契约 / 证据 / PR / 审查等权威来源（默认 dry-run） |
| `loopx-flow integrate [--execute] [--status]` | LoopX 集成分支本地预集成（默认 preview 不落盘） |
| `loopx-flow integrate configure --base-ref <ref> --integration-branch <ref> --source-branch <ref> [--replace] [--execute] [--plan-file <path>]` | 配置集成分支映射与来源分支（默认仅预览计划） |
| `loopx-flow pr create [feature] [--draft]` / `pr preview` / `pr update` / `pr ready <pr>` | 从胶囊与真实 diff 生成/更新 PR 描述、创建 Draft PR 与切换 Ready |
| `loopx-flow review <pr>` / `loopx-flow respond <pr>` | 执行交付审查并发布原生五段式报告 / 逐项闭环复审发现；同步 `review <pr>` 的完整模型审查路径需已安装且可用的本机 `codex` 或 `claude`（`--agent-bin` / `REVIEW_AGENT_BIN` 指定），纯文档 PR 默认静态三项检查（`--full-review` 除外）与 `--prepare` / `--submit` 薄宿主协议除外 |
| `loopx-flow release-approve <pr> [--prepare] [--interactive]` | **Gate2 / Mode B**：校验 `accepted_by` 的 GitHub `gate=2` 授权评论 |
| `loopx-flow merge <pr> [--goal-id <gid>]` | **Gate2 合入**：按授权模式复核 readiness 与精确 HEAD 后 Squash 合入；单 PR 默认完成 Goal 停机与胶囊归档，多 PR 切片保持 Goal 活跃并提示 `close` |
| `loopx-flow close <feature>` | **Feature 终验**：多 PR 交付收口，执行八项终验、聚合 `05-evidence.md` 并归档 |
| `loopx-flow archive <feature>` | 手动归档 `specs/features/<feature>/` 资产包到归档区（不校验 PR 合入或 Goal 停机状态；正式收口应使用 `merge` / `close`） |
| `loopx-flow issue <id> [--impact R0/R1/R2] [--init-goal] [--execute]` | Issue 修复管线：可行性路由与修复计划 |
| `loopx-flow capabilities [--scope s] [--format json]` | 查看 LoopX 三层能力探针结果 |
| `loopx-flow config set authorization-mode <mode>` | 切换 `single_owner` / `independent` 授权模式并轮换授权纪元 |
| `loopx-flow context <feature>` | 读取并打印当前特性的 `specs/features/<feature>/00-INDEX.md` 上下文摘要（不生成或更新任何资产；缺失时仅提示未找到并返回 0） |
| `loopx-flow gc [--days N] [--force]` | 并发安全清理过期运行工件 |

> **授权边界**：Gate1 与 Gate2 只能由授权人触发。Agent 或自动化流程不得自行执行 `approve`、`release-approve`、`merge`，也不得伪造授权签名或修改 registry 状态。

> **命令表说明**：本表为命令摘要，未逐项展开所有可选参数；完整参数与最新行为以 `loopx-flow --help`、各子命令帮助及详细设计为准。

纯文档 PR（仅改动 `docs/**/*.md` 或 `specs/**/*.md`）在审查阶段走静态三项检查；`README.md`、`AGENTS.md`、`skills/**`、`.github/**` 会改变 Agent 行为，不属于纯文档路径，仍走完整模型审查。

---

## 5. 配置与授权模式

### 5.1 配置文件

工作流配置位于仓库根目录的 `loopx-workflow.config.json`，由首次 TTY `init` 写入或由用户预先提交。主要字段：

| 字段 | 取值与说明 |
| --- | --- |
| `schema_version` | 固定为 `"loopx_workflow_config_v0"` |
| `authorization_mode` | `"single_owner"` 或 `"independent"`，决定 Gate1/Gate2 的审批主体核验方式 |
| `single_owner_risk_acceptance` | `single_owner` 模式必填，包含 `accepted_by`（GitHub login）与 `accepted_at`（ISO 时间） |
| `review.max_rounds` | 对抗审查最大轮次，默认 3（允许范围 1–5） |
| `gate2_rebind` | 可选，默认关闭；唯一合法开启值为 `"patch_id"`（仅当目标分支经 merge commit 前进且 PR 补丁内容逐字节等价时按严格条件复用历史 Gate2 授权；rebase / amend / force-push 一律拒绝） |
| `authorization_mode_epoch` | 由 `config set authorization-mode` 自动轮换的授权纪元；切换后既有 Gate1/Gate2 签批立即失效 |
| `merge_require_quality_receipt` | 可选布尔，默认关闭；仅字面量 `true` 生效：`merge` 在 Squash 前对可解析 Goal 的 PR 强制核验绑定当前精确 HEAD 的 `change-quality` 严格收据（`ok=true` 且 `status=valid`），缺失、失效或无法核验时 fail-closed 禁止合入；无法解析 Goal 的 PR 跳过并记录审计；非布尔值告警并按关闭处理 |
| `merge_goal_acceptance.enabled` | 可选布尔，默认 `false`；设为 `true` 时 `merge` 在合入前调用 LoopX `goal-acceptance` 校验，未通过或无法解析 Goal 即阻断；可用 `merge --goal-acceptance` / `--no-goal-acceptance` 显式覆盖 |

### 5.2 两种授权模式

- **`single_owner`**：由配置中的 `accepted_by` 作为唯一授权人。Gate1 默认核验其发表的 `gate=1` GitHub 评论，并要求 `single_owner_risk_acceptance`；Gate2 默认核验其发表的 `gate=2` 授权评论。该模式表示单人风险接受，不宣称职责分离。
- **`independent`**：Gate1 要求在 Draft PR 上由另一个 GitHub 账号（不同于当前执行者）发表 `gate=1` 评论；Gate2 要求非作者的 formal review `APPROVED` 且 `review.commit_id` 等于当前 `headRefOid`。该模式证明两个 GitHub 登录账号不同，不证明自然人身份分离。

Gate1 前需先通过 `loopx-flow pr create <feature> --draft` 创建 OPEN 且 head 与本地一致的 PR（`independent` 模式要求 Draft）；Gate2 前需用 `loopx-flow pr ready <pr>` 将 PR 转为 Ready。`--prepare` 只打印待粘贴的授权评论模板（零写入）。`single_owner` 模式可用 `approve contract --interactive` 走本机 TTY 确认，并由本地写入 Gate1 锁定记录与 `user_gate` 授权记录，不调用 GitHub 评论 API；`independent` 模式仍必须由另一个 GitHub 账号在 Draft PR 发表 `gate=1` 评论，`--interactive` 不能替代。`release-approve`（含 `--interactive`）也仅用于 `single_owner`：TTY 确认后回写 `release-authorization` 评论；`independent` 模式的合入授权走 GitHub Approve，`release-approve` 仅在需要时以 `--prepare` 打印 ADR 接受评论模板。Gate1 批准不得继承为 Gate2。

### 5.3 切换授权模式

```bash
loopx-flow config set authorization-mode independent
loopx-flow config set authorization-mode single_owner
```

切换必须显式确认（交互终端逐字输入模式名，或在非 TTY 环境使用 `--confirm <mode>`）；未知子命令、未知键或非法模式退出码 2，缺少确认时 fail-closed 且零写入。切换到 `single_owner` 时，若当前配置尚无完整的 `single_owner_risk_acceptance`，需要通过 `gh` 读取当前 GitHub 登录名登记 `accepted_by` 与 `accepted_at`；缺少可用 `gh` 时切换 fail-closed 且配置未写入。每次成功切换都会轮换 `authorization_mode_epoch`，切换前签署的 Gate1/Gate2 授权立即失效，切回原模式也不会复活。

---

## 6. Agent 使用指南

Agent 在本仓库或外部仓中操作时请遵守：

1. **只使用全局 `loopx-flow`**：不要在外部仓里寻找或调用仓库相对的脚本入口；所有操作都通过已安装的 `loopx-flow` 完成。
2. **只读状态优先**：读取下一步与权威投影时使用 `loopx-flow status --next <feature> --format json`。这是只读命令，不写文件、不修改 Goal/Todo/Lease；若某权威显示 `not_verified`，表示证据不足，不得当作成功。
3. **不越权审批/合并**：绝不自行运行 `approve`、`release-approve`、`merge`，也不要篡改审批评论、签名、registry 或 `.loopx` 状态来绕过授权。需要 Gate1/Gate2 时，把待审批内容与真实验证结果交给授权人。
4. **证据只写真实结果**：报告命令输出时保留真实 exit code、失败诊断与跳过项（例如外部仓 L0 的显式 `skipped`）；未运行的测试或门禁写为未运行，不得伪造通过结论。
5. **尊重工作区**：`init` 不自动提交，未经请求不要 `git add`/`git commit`/`git push`；临时验证使用隔离的临时目录与隔离的 `HOME`/`LOOPX_TMP_DIR`/`LOOPX_REGISTRY`/`npm_config_cache`，不要写真实 `~/.loopx/registry.global.json`。
6. **非 TTY 先配置**：在 CI 或 Agent 会话中运行 `init` 前，先确保仓库已有 `loopx-workflow.config.json` 授权配置；否则 `init` 会 fail-closed 零写入。

补充约定：

- 交付证据需诚实区分为真实（real）、模拟（mock）或未验证；不要用 `|| true` 吞掉门禁失败。
- 审查报告必须来自原生模板与真实审查结果；不要手写“已通过”或伪造审批标题。
- 每个非 Gate 阶段可依据 `status --next` 连续推进，但必须在 Gate1（`approve contract`）和 Gate2（PR Approve / `release-approve`）停下等待授权人。

---

## 7. 环境变量参考

下表列出面向用户的主要稳定环境变量；工具也会读取少量内部/高级覆盖变量以及标准 `TMPDIR`/`TEMP`、`CODEX_HOME`、`CONDA_*`/`VIRTUAL_ENV` 等路径发现变量（例如 `LOOPX_ALLOW_UNVERIFIED_GATES`、`LOOPX_GATE_CACHE`、`LOOPX_CAPABILITY_CACHE_BY_CONTENT`、`LOOPX_STRICT_WORKTREE_GUARD`、`LOOPX_KEEP_TMP`、`LOOPX_REVIEW_MODEL`/`LOOPX_REVIEW_PROVIDER` 等内部/适配器调优项）。这些内部/高级变量不承诺稳定接口，集成时请以本表与 `loopx-flow --help` 为准。

| 变量 | 作用 |
| --- | --- |
| `LOOPX_BIN` | 显式指定 `loopx` 可执行文件路径。路径无效时 fail-closed 且不回退 `PATH` |
| `LOOPX_REGISTRY` | 显式指定 LoopX registry 路径（优先级低于全局 `--registry <path>`、高于项目默认路径；路径不存在即 fail-closed）；不会因此创建本地默认 registry 文件 |
| `LOOPX_TMP_DIR` | 覆盖运行工件临时目录（默认在目标仓 `.loopx/tmp`；使用 `--no-gitignore` 时不会自动创建） |
| `CODEX_HOME` | 覆盖 Codex 配置/技能发现目录（默认 `~/.codex`） |
| `LOOPX_PREFLIGHT_STRICT` | 设为 `1` 时强制前置体检使用严格模式：外部仓缺四门禁/缺 `package.json` 也按错误 fail-closed |
| `LOOPX_AGENT_ID` | Todo 租约/领取与 Gate1/Gate2 审批记录使用的 Agent 标识。`approve`/`release-approve` 未设置时使用默认 `loopx-flow-agent`；`todo` 租约路径在 Goal 有多个已注册 Agent 时必须设置唯一 `LOOPX_AGENT_ID`，否则 fail-closed；`todo` 子命令可用 `--agent-id`（或兼容 `--owner`）显式覆盖该变量 |
| `LOOPX_CAPABILITY_CACHE` | 设为 `off` 关闭能力探针缓存，或设为文件路径指定缓存位置 |

`loopx-flow` 不会在外部仓默认创建本地 `.loopx/registry.json`；registry 解析顺序为全局 CLI 参数 `--registry <path>` → `LOOPX_REGISTRY` → 已存在的项目 `.loopx/registry.json` → 非 linked worktree 本地缺失时回退 LoopX 自报的运行时 registry（通常为全局 registry），显式 `--registry` / `LOOPX_REGISTRY` 路径不存在或均不可用则 fail-closed。

---

## 8. 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| `loopx-flow: command not found` | npm 全局 `bin` 目录不在 `PATH`。运行 `npm prefix -g` 找到前缀，把 `<prefix>/bin` 加入 `PATH`，或重新执行 `npm install -g loopx-workflow`；也可临时用 `npx --yes --package loopx-workflow loopx-flow ...` |
| 提示未检测到 `loopx` / 能力探针 fail-closed | 安装兼容版本 LoopX（实测 `2.3.0` / `2.4.4`）并确认 `loopx --version` 可用；若使用 `LOOPX_BIN`，确认它指向可执行文件，无效显式路径不会回退 `PATH`。无 `loopx` 时 `init`、`pre-review --l0-only` 仍可用，依赖控制面的命令会明确阻断 |
| 体检提示 `gh` 缺失或未认证 | 两者都按 WARN 处理且修复不同：缺失需安装 GitHub CLI；已安装但未认证需运行 `gh auth login`。修复前需要 GitHub 交互的命令（如 `pr` / `review` / `respond` / `merge` / `issue` / `release-approve`）不可用；`approve contract` 除 `--prepare` 外 fail-closed；`close` 复用 `merge` 能力域，入口能力探针即要求已安装 `gh`（缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断）；`gh` 可用时，未传 `--snapshot` 且无缓存基线会先自动读回单 PR 权威证据生成快照，直接归档推送被分支保护/pre-commit 拦截时会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed；首次未配置时选择 `single_owner` 的 `init` 与缺少完整风险记录时切换到 `single_owner` 的 `config set authorization-mode` 被拒绝；`status --next` 的 GitHub PR 权威降级为 `not_verified`。`pre-review --l0-only`、`doctor` 与 `independent`/已预置配置的 `init` 不受影响 |
| `review` 返回 `NOT_VERIFIED` / 审查执行器不可用 | 同步 `review <pr>` 的完整模型审查路径默认调用本机 `codex`；先安装并登录 `codex`，或用 `--agent-bin claude` / `REVIEW_AGENT_BIN=claude` 指定已安装且可用的 `claude`。纯文档 PR 的默认静态三项检查不需要本机执行器；也可改用不启动本机模型子进程的 `review <pr> --prepare` 与 `--submit` 薄宿主协议 |
| preflight / doctor 出现 WARN（缺四门禁、缺 `package.json`、缺目录等） | 外部仓默认轻量模式：缺四门禁、缺 `package.json`、缺空目录只为 WARN，不阻断 `init` 或 `pre-review --l0-only`；补齐 `typecheck`/`lint`/`build`/`test` 后 `loopx-flow check` 才可用。如需严格阻断，设置环境变量 `LOOPX_PREFLIGHT_STRICT=1` |
| `git status` 出现 `.loopx/` 运行态文件 | `.loopx/` 是本地运行态，不应提交。检查 `.gitignore` 是否包含 `loopx-flow` 托管块（覆盖 `/.loopx/`）；若使用了 `--no-gitignore`，请手工忽略或删除运行态目录，不要 `git add` |
| `EACCES` / 全局安装权限不足 | 不要用 `sudo` 改系统目录。可将 npm 全局前缀改到用户可写目录（如 `npm config set prefix ~/.npm-global` 并把 `~/.npm-global/bin` 加入 `PATH`），或临时使用 `npx` |
| 非 TTY 运行 `loopx-flow init` 被拒绝 | 首次 `init` 必须在 TTY 中确认 `authorization_mode`，非 TTY 会 fail-closed 且零写入。请在交互终端运行，或先提交合法的 `loopx-workflow.config.json`（`single_owner` 需完整 `single_owner_risk_acceptance`）再初始化 |
| `feature` / `status --next` 在无 `loopx` 时无法推进 | 工具不会静默降级：`feature` 会在能力探针处明确阻断，`status --next --format json` 会输出 `not_verified` 并给出权威查询诊断。安装并配置 `loopx`（或 `LOOPX_BIN`）后重跑 |
| registry 缺失 / 显式 registry 路径失效 | `loopx-flow` 不会默认创建本地 `.loopx/registry.json`。按全局 `--registry <path>` → `LOOPX_REGISTRY` → 已存在的项目 `.loopx/registry.json` → 非 linked worktree 本地缺失时回退 LoopX 自报的运行时 registry 顺序排查；显式 `--registry` / `LOOPX_REGISTRY` 路径不存在，或所有来源均不可用时 fail-closed 并给出修复指令（团队约定优先使用全局 registry） |
| 外部仓 `pre-review` 显示 governance/drift `skipped` | 这是外部目标仓的预期行为（原因 `external-target-repo:*`），不应当作源码仓治理 PASS；源码仓（含 linked worktree）中这些检查会实际执行。源码仓专属的 `package-metadata-guard` 与 `user-docs-onboarding-guard` 在外部仓同样显式输出 `skipped`（`external-target-repo:*`）且不阻断，不会被误报为 PASS |
| Gate1/Gate2 授权校验失败 | 确认当前 `authorization_mode` 与审批评论/审批主体一致；确认契约 SHA256、PR `headRefOid`、`contract_sha` 与授权评论一致；若刚切换过授权模式，旧签批会因授权纪元轮换失效，需重新授权 |

---

## 9. 延伸阅读

- 产品总览与设计理念：[README.md](../README.md)
- 精简快速上手：[QUICKSTART.md](QUICKSTART.md)
- 产品需求：[docs/prd/loopx-workflow.md](prd/loopx-workflow.md)
- 详细设计：[docs/design/loopx-workflow-design.md](design/loopx-workflow-design.md)
- 决策记录索引：[docs/adr/README.md](adr/README.md)
- 评审与验收手册：[docs/guides/reviewer-inspection-guide.md](guides/reviewer-inspection-guide.md)
- 变更日志：[CHANGELOG.md](../CHANGELOG.md)

## 开源许可证

本项目基于 [MIT License](../LICENSE) 开源。
