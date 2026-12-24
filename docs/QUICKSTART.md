# LoopX AI-Native 研发工作流快速上手指南 (Quick Start)

本指南帮助你在外部仓库中通过 **全局 `loopx-flow` 命令** 快速接入 LoopX AI-Native 研发流水线。产品定位见 [README.md](../README.md)，完整命令参考、配置说明、环境变量与故障排查见 [使用手册](user-guide.md)。

---

## 1. 环境先决条件 (Prerequisites)

- **Node.js / npm**：Node `>= 22.22.3`（运行 `loopx-flow` 与内置校验脚本）；若调用 LoopX 2.4.4 / Effect runtime，LoopX 自身要求 Node `>= 24.21.0`
- **Git**：可用 `git` 命令
- **Bash**：Linux/macOS 默认可用
- **LoopX CLI（可选）**：实测兼容版本 `2.3.0` / `2.4.4`。未安装时 `init`、`pre-review --l0-only` 与本地状态读取不依赖 LoopX；需要 LoopX 能力探针的命令会明确提示并阻断，不会静默降级。可用 `LOOPX_BIN` 指向可执行文件（无效路径 fail-closed，不回退 `PATH`）。
- **GitHub CLI `gh`（可选）**：缺失与已安装但未认证（`gh auth login`）都会在体检中按 **WARN** 提示；修复前需要 GitHub 交互的命令（如 `pr` / `review` / `respond` / `merge` / `issue` / `release-approve`）与 `approve contract`（`--prepare` 除外）不可用；`close` 复用 `merge` 能力域，入口能力探针即要求已安装 `gh`（缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断）；`gh` 可用时，未传 `--snapshot` 且无缓存基线会先自动读回单 PR 权威证据生成快照，直接归档推送被分支保护/pre-commit 拦截时会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed；首次未配置时选择 `single_owner` 的 `init`，以及缺少完整 `single_owner_risk_acceptance` 时切换到 `single_owner` 的 `config set authorization-mode` 也会被拒绝（均需读取 `accepted_by`）；缺少 `gh` 时 `status --next` 的 PR 权威降级为 `not_verified`。`pre-review --l0-only`、`doctor` 与 `independent`/已预置配置的 `init` 不受影响。
- **审查执行器（可选，同步 `review` 完整模型审查用）**：同步 `loopx-flow review <pr>` 的完整模型审查路径默认调用本机 `codex`（需已安装并登录可用），也可用 `--agent-bin claude` 或 `REVIEW_AGENT_BIN` 指定 `codex` / `claude`；执行器不可用会返回 `NOT_VERIFIED` 并非零退出。符合纯文档路径条件的 PR 默认走静态三项检查（`--full-review` 强制完整模型审查），`review --prepare` / `--submit` 薄宿主协议也不启动本机模型子进程，均不需要该执行器。

---

## 2. 安装全局 CLI

```bash
npm install -g loopx-workflow
loopx-flow --version
loopx-flow --help
```

无需全局安装时可临时运行：

```bash
npx --yes --package loopx-workflow loopx-flow --help
```

若提示 `loopx-flow: command not found`，把 `npm prefix -g` 输出下的 `bin/` 目录加入 `PATH`；权限不足（`EACCES`）时改用用户可写的 npm 全局前缀，不要使用 `sudo` 写系统目录。升级用 `npm install -g loopx-workflow@latest`，卸载用 `npm uninstall -g loopx-workflow`。

---

## 3. 外部仓库快速开始

```bash
cd /path/to/your-existing-repo

# 1) 初始化：仅写受控文件，不自动 git add / git commit
loopx-flow init

# 2) 人工审核变更
git status

# 3) 按提示切分支后人工提交
git checkout -b feature/<name>
git add <files>
git commit -m "chore: initialize loopx workflow"

# 4) 就绪度体检
loopx-flow doctor

# 5) 开启特性胶囊（需要 LoopX CLI 与能力探针通过）
loopx-flow feature <name>

# 6) 只读下一步投影（JSON）
loopx-flow status --next <name> --format json

# 7) 外部仓库本地 L0 预审（JSON，不依赖 loopx）
loopx-flow pre-review --l0-only --json
```

### `init` 行为与安全边界

- 首次 `init` 必须在 TTY 中确认 `authorization_mode`；非 TTY 会 fail-closed 且零写入。自动化场景可预先提交 `loopx-workflow.config.json` 后再运行：`independent` 至少包含 `schema_version: "loopx_workflow_config_v0"` 与 `authorization_mode: "independent"`；`single_owner` 还必须包含完整的 `single_owner_risk_acceptance`（非空 `accepted_by` 与 `accepted_at`），否则校验失败继续阻断。
- 在目标仓内仅创建/维护受控内容：首次 TTY 确认 `authorization_mode` 时写入 `loopx-workflow.config.json`（已有配置时保留），以及 `specs/features/`、`specs/archive/`、`.gitignore` 托管块（含 `/.loopx/` 等运行态）、pre-commit hook 与 `.loopx/tmp`。若本机有可用的 LoopX CLI，`init` 完成目标仓写入后还会调用 `loopx bootstrap --project` 初始化/合并 LoopX 项目状态与全局 registry 路由。
- 不自动暂存或提交，不创建空 `bin` / `scripts` / `skills` 目录，也不在外部仓默认创建本地 `.loopx/registry.json`。
- 失败回滚边界：发生错误时会回滚本次 `init` 在目标仓内新增/改写的受控产物（新建授权配置、hook、规格目录、`.gitignore`、`.loopx/tmp` 等）；不覆盖既有配置，也不回滚 LoopX 控制面或全局 registry 已产生的状态。
- 使用 `--no-gitignore` 时跳过 `.gitignore` 托管块与 `.loopx/tmp`；此时 `.loopx/` 运行态可能出现在 `git status`，请勿提交。
- 重复执行 `init` 幂等；托管块无变化时提示 `unchanged`。

### 轻量仓库与 `gh` / `loopx` 缺失说明

- 轻量 Node 仓（有 `package.json` 但缺 `typecheck`/`lint`/`build`/`test` 四门禁）或 Python-only 仓（无 `package.json`）可正常 `init`：缺失门禁/目录在外部仓轻量模式下只显示 **WARN**，不阻断 `init` 与 `pre-review --l0-only`。`loopx-flow check` 的本地四门禁收据需补齐门禁后才可用；设置环境变量 `LOOPX_PREFLIGHT_STRICT=1` 可强制 fail-closed。
- `gh` 缺失与未认证是两类 WARN：缺失需安装 `gh`，未认证需 `gh auth login`。两者都不会阻断 `pre-review --l0-only` 或 `independent`/已预置配置的 `init`；但 `approve contract`（`--prepare` 除外）与需要 GitHub 交互的命令（含 `respond`）会失败；`close` 复用 `merge` 能力域，入口能力探针即要求已安装 `gh`（缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断）；`gh` 可用时，未传 `--snapshot` 且无缓存基线会先自动读回单 PR 权威证据生成快照，直接归档推送被分支保护/pre-commit 拦截时会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed；首次选择 `single_owner` 的 `init` 与缺完整风险记录时切到 `single_owner` 的 `config set authorization-mode` 会拒绝写入，`status --next` 的 PR 权威降级为 `not_verified`。
- 未安装 `loopx` 时 `doctor` 明确提示控制面不可用（按设计 fail-closed），不会因缺失门禁/`gh` 而崩溃；安装实测兼容的 `loopx 2.3.0` / `2.4.4` 后体检可完整通过。
- 外部仓 `pre-review --l0-only --json` 的 `governance-invariants-lint`、`verify-tree-drift-guards`、`package-metadata-guard` 与 `user-docs-onboarding-guard` 会显式输出 `skipped`（原因 `external-target-repo:*`），零违规且不阻断；源码仓及 linked worktree 中这些检查仍会实际执行并按结果给出 PASS/失败。

### registry 真相源

`loopx-flow` **不会**在外部仓默认创建本地 `.loopx/registry.json`。registry 解析顺序为：全局 CLI 参数 `--registry <path>` → `LOOPX_REGISTRY`（显式路径不存在即 fail-closed）→ 已存在的项目 `.loopx/registry.json` → 非 linked worktree 本地缺失时回退 LoopX 自报的运行时 registry（通常为全局 registry）；均不可用则 fail-closed。需要显式指定 registry 文件时用全局 `--registry <path>` 或设置 `LOOPX_REGISTRY`；运行工件目录可用 `LOOPX_TMP_DIR` 覆盖，LoopX 二进制可用 `LOOPX_BIN` 覆盖。

---

## 4. 授权与 Agent 边界

- **只使用全局 `loopx-flow`**，不要调用仓库相对入口或外部仓里不存在的脚本。
- **Gate1 与 Gate2 只能由授权人触发**：授权人使用 `loopx-flow approve contract <name>` 完成 Gate1、在 GitHub 审批后使用 `loopx-flow merge <pr>` 完成 Gate2。Agent 不得自行 `approve`、`release-approve` 或 `merge`。
- Agent 读取状态应使用只读的 `loopx-flow status --next <name> --format json`；`not_verified` 表示权威证据不足，不是成功。所有汇报必须基于真实命令结果与退出码，不得伪造门禁通过或收据。

---

## 5. 下一步

- 产品总览与设计理念：[README.md](../README.md)
- 完整命令面、配置、环境变量与故障排查：[使用手册](user-guide.md)
- 产品需求与详细设计：[docs/prd/loopx-workflow.md](prd/loopx-workflow.md)、[docs/design/loopx-workflow-design.md](design/loopx-workflow-design.md)
