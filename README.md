# LoopX AI-Native Coding Workflow

> 面向 Coding 场景的长程自主研发工作流。用户与 Agent 统一通过全局命令 `loopx-flow` 使用本工具；控制面是 [LoopX](https://github.com/loopx-project/loopx)。产品需求见 [docs/prd/loopx-workflow.md](docs/prd/loopx-workflow.md)，设计见 [docs/design/loopx-workflow-design.md](docs/design/loopx-workflow-design.md)。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![LoopX: 2.3.0 / 2.4.2](https://img.shields.io/badge/LoopX-2.3.0%20%2F%202.4.2-green.svg)](https://github.com/loopx-project)
[![Node: >=22.22.3](https://img.shields.io/badge/Node-%3E%3D22.22.3-brightgreen.svg)](package.json)

---

## 安装 / Install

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

如果安装后 shell 找不到 `loopx-flow`，请确认 npm 全局可执行目录（`npm prefix -g` 下的 `bin/`）已加入 `PATH`，详见下方故障排查。

---

## 先决条件 / Prerequisites

开始前请确认：

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| Node.js & npm | Node `>= 22.22.3` | 运行 `loopx-flow` 与内置校验脚本所需；`npm` 用于安装与分发 |
| Git | 可用的 `git` 命令 | `init` / `feature` / 预审均依赖 Git 仓库与分支信息 |
| Bash | `bash`（Linux/macOS 默认可用） | 初始化与前置体检脚本使用 |
| LoopX CLI（可选） | 实测兼容版本 `2.3.0` / `2.4.2` | 未安装时 `init`、`pre-review --l0-only`、读取本地状态仍可用；依赖控制面的命令会明确提示或 fail-closed，不会伪造成功 |
| GitHub CLI `gh`（可选） | 需要 `gh auth login` 认证 | 缺失与已安装未认证含义不同：本地命令可用，但 `pr` / `review` / `merge` / `issue` / `release-approve` 不可用，体检中按 WARN 提示 |

若 LoopX 不在 `PATH` 中，可用 `LOOPX_BIN` 指定可执行文件路径；若指定的路径无效，工具会 fail-closed 拒绝回退，而不是静默使用别的二进制。

---

## 快速开始 / Quickstart

### 外部已有仓库接入（推荐流程）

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

`loopx-flow init` 的安全边界：

- 首次 `init` 需要在 TTY 中确认 `authorization_mode`；非 TTY 环境会 fail-closed 且零写入。自动化/CI 可预先提交 `loopx-workflow.config.json`（包含 `schema_version: "loopx_workflow_config_v0"` 与 `authorization_mode`）后再运行 `init`。
- 仅写入受控内容：首次 TTY 确认 `authorization_mode` 时写入 `loopx-workflow.config.json`（已有配置时保留），以及 `specs/features/`、`specs/archive/`、`.gitignore` 托管块（覆盖 `/.loopx/`、`qa-acceptance/` 等运行态）、pre-commit hook 与 `.loopx/tmp`。
- **不会**自动 `git add` 或 `git commit`，不创建空 `bin` / `scripts` / `skills` 目录，也不会在外部仓创建本地 `.loopx/registry.json`。
- 传入 `--no-gitignore` 时只跳过 `.gitignore` 托管块和 `.loopx/tmp` 创建，其余受控初始化不变；此时 `.loopx/` 运行态可能出现在 `git status`，请勿提交。
- 重复执行 `init` 是幂等安全的（托管块未变化时报告 `unchanged`）。

### 关于 `doctor` 与 `pre-review --l0-only` 的说明

- 在轻量 Node 仓（有 `package.json` 但缺 `typecheck`/`lint`/`build`/`test` 四门禁）或 Python-only 仓（无 `package.json`）中，缺失门禁/目录只作为 **WARN** 呈现，不阻断 `init` 或 `pre-review --l0-only`；`loopx-flow check` 的本地四门禁收据在补齐门禁后才可用。
- 缺少 `loopx` 时 `doctor` 会明确提示控制面不可用（按设计 fail-closed 退出）；配置好兼容的 LoopX 后即可完成全维体检。缺少 `gh` 或 `gh` 未认证同样只影响需要 GitHub 的命令，并给出对应修复指引。
- 外部仓执行 `pre-review --l0-only --json` 时，`governance-invariants-lint` 与 `verify-tree-drift-guards` 会以显式 `skipped`（原因 `external-target-repo:*`）披露，不会误报违规；源码仓以及安装态在源码仓/linked worktree 中执行时仍运行治理检查。

---

## 命令 / Commands

所有命令均通过全局 `loopx-flow` 调用：

| 命令 | 作用 |
| --- | --- |
| `loopx-flow --version` / `-v` | 输出当前安装包版本 |
| `loopx-flow --help` | 查看完整命令面与参数 |
| `loopx-flow init [--no-gitignore]` | 初始化外部仓库工作流骨架、`.gitignore` 托管块与防直推 hook（不自动提交） |
| `loopx-flow doctor` | 前置环境、轻量/严格门禁与 LoopX/GitHub 就绪度体检 |
| `loopx-flow feature <name>` | 创建 `feature/<name>` 分支并生成 `specs/features/<name>/` 胶囊与 Goal（需要 LoopX 能力探针通过） |
| `loopx-flow status [--next] [<name>] [--format json]` | 查看状态；`status --next` 为只读多权威下一步投影，不写文件或改 Goal |
| `loopx-flow pre-review [--l0-only] [--json] [--base <ref>]` | 预审准入：L0 静态检查与 L1 双源门禁；`--l0-only --json` 适合离线/外部仓自检 |
| `loopx-flow check [--with-ocr]` | 执行本地四门禁与质量收据（要求干净工作区与四门禁配置） |
| `loopx-flow approve contract <name>` | **Gate1 契约审批**：仅授权人执行并锁定契约 SHA256 |
| `loopx-flow pr ...` / `loopx-flow review <pr>` | 生成/更新 PR 描述与执行交付审查（需 `gh` 与 LoopX 能力） |
| `loopx-flow merge <pr>` / `loopx-flow release-approve <pr>` | **Gate2 合入/授权**：仅授权人在 GitHub 审批后通过 `loopx-flow merge` 合入；Agent 不得自行触发 |
| `loopx-flow issue <id>` / `loopx-flow integrate` | Issue 修复路由与集成分支预演（详见 `--help`） |
| `loopx-flow capabilities [--scope s] [--format json]` | 查看 LoopX 能力探针结果 |

> **授权边界**：Gate1 与 Gate2 只能由授权人触发。Agent 或自动化流程不得自行执行 `approve`、`release-approve`、`merge`，也不得伪造授权签名或修改 registry 状态。

---

## 环境变量 / Environment Variables

下表列出面向用户的主要稳定环境变量；工具也会读取少量内部/高级覆盖变量以及标准 `TMPDIR`/`TEMP`、`CODEX_HOME`、`CONDA_*`/`VIRTUAL_ENV` 等路径发现变量（例如 `LOOPX_ALLOW_UNVERIFIED_GATES`、`LOOPX_GATE_CACHE`、`LOOPX_CAPABILITY_CACHE_BY_CONTENT`、`LOOPX_STRICT_WORKTREE_GUARD`、`LOOPX_KEEP_TMP`、`LOOPX_REVIEW_MODEL`/`LOOPX_REVIEW_PROVIDER` 等内部/适配器调优项）。这些内部/高级变量不承诺稳定接口，集成时请以本表与 `loopx-flow --help` 为准。

| 变量 | 作用 |
| --- | --- |
| `LOOPX_BIN` | 显式指定 `loopx` 可执行文件路径。路径无效时 fail-closed 且不回退 `PATH` |
| `LOOPX_REGISTRY` | 显式指定 LoopX registry 路径（globally authoritative）；不会因此创建本地默认 registry 文件 |
| `LOOPX_TMP_DIR` | 覆盖运行工件临时目录（默认在目标仓 `.loopx/tmp`；使用 `--no-gitignore` 时不会自动创建） |
| `CODEX_HOME` | 覆盖 Codex 配置/技能发现目录（默认 `~/.codex`） |
| `LOOPX_PREFLIGHT_STRICT` | 设为 `1` 时强制前置体检使用严格模式：外部仓缺四门禁/缺 `package.json` 也按错误 fail-closed |
| `LOOPX_AGENT_ID` | Todo 租约/领取与 Gate1/Gate2 审批记录使用的 Agent 标识。`approve`/`release-approve` 未设置时使用默认 `loopx-flow-agent`；`todo` 租约路径在 Goal 有多个已注册 Agent 时必须设置唯一 `LOOPX_AGENT_ID`，否则 fail-closed；`todo` 子命令可用 `--agent-id`（或兼容 `--owner`）显式覆盖该变量 |
| `LOOPX_CAPABILITY_CACHE` | 设为 `off` 关闭能力探针缓存，或设为文件路径指定缓存位置 |

registry 的唯一真相源是 LoopX 全局 registry；`loopx-flow` 不会在外部仓默认创建本地 `.loopx/registry.json`。

---

## Agent 指南 / Agent Guide

Agent 在本仓库或外部仓中操作时请遵守：

1. **只使用全局 `loopx-flow`**：不要在外部仓里寻找或调用仓库相对的脚本入口；所有操作都通过已安装的 `loopx-flow` 完成。
2. **只读状态优先**：读取下一步与权威投影时使用 `loopx-flow status --next <feature> --format json`。这是只读命令，不写文件、不修改 Goal/Todo/Lease；若某权威显示 `not_verified`，表示证据不足，不得当作成功。
3. **不越权审批/合并**：绝不自行运行 `approve`、`release-approve`、`merge`，也不要篡改审批评论、签名、registry 或 `.loopx` 状态来绕过授权。需要 Gate1/Gate2 时，把待审批内容与真实验证结果交给授权人。
4. **证据只写真实结果**：报告命令输出时保留真实 exit code、失败诊断与跳过项（例如外部仓 L0 的显式 `skipped`）；未运行的测试或门禁写为未运行，不得伪造通过结论。
5. **尊重工作区**：`init` 不自动提交，未经请求不要 `git add`/`git commit`/`git push`；临时验证使用隔离的临时目录与隔离的 `HOME`/`LOOPX_TMP_DIR`/`LOOPX_REGISTRY`/`npm_config_cache`，不要写真实 `~/.loopx/registry.global.json`。
6. **非 TTY 先配置**：在 CI 或 Agent 会话中运行 `init` 前，先确保仓库已有 `loopx-workflow.config.json` 授权配置；否则 `init` 会 fail-closed 零写入。

---

## 故障排查 / Troubleshooting

| 现象 | 原因与处理 |
| --- | --- |
| `loopx-flow: command not found` | npm 全局 `bin` 目录不在 `PATH`。运行 `npm prefix -g` 找到前缀，把 `<prefix>/bin` 加入 `PATH`，或重新执行 `npm install -g loopx-workflow`；也可临时用 `npx --yes --package loopx-workflow loopx-flow ...` |
| 提示未检测到 `loopx` / 能力探针 fail-closed | 安装兼容版本 LoopX（实测 `2.3.0` / `2.4.2`）并确认 `loopx --version` 可用；若使用 `LOOPX_BIN`，确认它指向可执行文件，无效显式路径不会回退 `PATH`。无 `loopx` 时 `init`、`pre-review --l0-only` 仍可用，依赖控制面的命令会明确阻断 |
| 体检提示 `gh` 缺失或未认证 | 两者都按 WARN 处理且修复不同：缺失需安装 GitHub CLI；已安装但未认证需运行 `gh auth login`。修复前 `pr` / `review` / `merge` / `issue` / `release-approve` 不可用，本地 `init` / `doctor` / `pre-review --l0-only` 不受影响 |
| preflight / doctor 出现 WARN（缺四门禁、缺 `package.json`、缺目录等） | 外部仓默认轻量模式：缺四门禁、缺 `package.json`、缺空目录只为 WARN，不阻断 `init` 或 `pre-review --l0-only`；补齐 `typecheck`/`lint`/`build`/`test` 后 `loopx-flow check` 才可用。如需严格阻断，设置环境变量 `LOOPX_PREFLIGHT_STRICT=1` |
| `git status` 出现 `.loopx/` 运行态文件 | `.loopx/` 是本地运行态，不应提交。检查 `.gitignore` 是否包含 `loopx-flow` 托管块（覆盖 `/.loopx/`）；若使用了 `--no-gitignore`，请手工忽略或删除运行态目录，不要 `git add` |
| `EACCES` / 全局安装权限不足 | 不要用 `sudo` 改系统目录。可将 npm 全局前缀改到用户可写目录（如 `npm config set prefix ~/.npm-global` 并把 `~/.npm-global/bin` 加入 `PATH`），或临时使用 `npx` |
| 非 TTY 运行 `loopx-flow init` 被拒绝 | 首次 `init` 必须在 TTY 中确认 `authorization_mode`，非 TTY 会 fail-closed 且零写入。请在交互终端运行，或先提交合法的 `loopx-workflow.config.json` 再初始化 |
| `feature` / `status --next` 在无 `loopx` 时无法推进 | 工具不会静默降级：`feature` 会在能力探针处明确阻断，`status --next --format json` 会输出 `not_verified` 并给出权威查询诊断。安装并配置 `loopx`（或 `LOOPX_BIN`）后重跑 |
| 外部仓 `pre-review` 显示 governance/drift `skipped` | 这是外部目标仓的预期行为（原因 `external-target-repo:*`），不应当作源码仓治理 PASS；源码仓（含 linked worktree）中这些检查会实际执行。源码仓专属的 `package-metadata-guard` 与 `user-docs-onboarding-guard` 在外部仓同样显式输出 `skipped`（`external-target-repo:*`）且不阻断，不会被误报为 PASS |

---

## 更多文档

- 快速上手：[docs/QUICKSTART.md](docs/QUICKSTART.md)
- 产品需求：[docs/prd/loopx-workflow.md](docs/prd/loopx-workflow.md)
- 详细设计：[docs/design/loopx-workflow-design.md](docs/design/loopx-workflow-design.md)

## 开源许可证

本项目基于 [MIT License](LICENSE) 开源。
