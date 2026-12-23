# LoopX AI-Native Coding Workflow

**面向 Coding 场景的应用编排层**：把 Agent 的长程研发（需求澄清 → 规格授权 → 实现 → 验证 → 审查 → 合入）收成一套可审计、可失败闭合的工作流。统一入口是全局命令 `loopx-flow`。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![LoopX: 2.3.0 / 2.4.4](https://img.shields.io/badge/LoopX-2.3.0%20%2F%202.4.4-green.svg)](https://github.com/loopx-project)
[![Node: >=22.22.3](https://img.shields.io/badge/Node-%3E%3D22.22.3-brightgreen.svg)](package.json)

> **快速开始**：[docs/QUICKSTART.md](docs/QUICKSTART.md) · **完整使用手册**：[docs/user-guide.md](docs/user-guide.md) · **产品需求**：[docs/prd/loopx-workflow.md](docs/prd/loopx-workflow.md) · **详细设计**：[docs/design/loopx-workflow-design.md](docs/design/loopx-workflow-design.md)

## 30 秒读懂

- **是什么**：`loopx-workflow` 是 [LoopX](https://github.com/loopx-project/loopx) 之上的应用编排层。`loopx-flow` 把 LoopX 控制面、Git 中的版本化规格、GitHub/CI 的交付事实绑定成场景命令；编排层只做跨来源绑定、校验与投影，不另造控制面、状态机或第二套质量引擎。
- **解决什么问题**：长程 Coding Agent 在强指令下容易跳过审批、自造“已通过”、在 `main` 上直接提交，或让契约在批准后被偷改；人又很难从散落的脚本和 PR 评论里判断一次交付是否真被审查过。本工具把关键约束前移为硬门禁。
- **谁在用**：决策者只需在 **Gate1 规格授权**与 **Gate2 发布授权**两处签字；编码 Agent 通过 `loopx-flow` 推进非 Gate 阶段；维护者在 GitHub 上看到来自原生模板与真实审查的五段式报告和可追溯证据。

## 解决的具体研发场景与痛点

| 研发场景 | 常见痛点 | 本仓的机制 |
| --- | --- | --- |
| Agent 连续执行多步研发任务 | 跳过人类审批、直接提交或绕过审查 | Gate1/Gate2 显式人工断点；`merge` 是唯一合入通道；Agent 不得自批 |
| 规格与实现脱节 | 契约在批准后被悄悄修改，审查对象与合入对象不一致 | 契约胶囊 + Gate1 锁定 `04-contract.md` SHA256；Gate2 绑定精确 HEAD 并二次复核 |
| “已通过”不可信 | 审查命令失败仍写通过，或用手写模板冒充原生审查 | 仅 SUCCESS 退出 0；原生 `pr-review` 的 `check-result` 不通过不发布；缺证据即 `NOT_VERIFIED` |
| 大仓验证慢、证据陈旧 | 机器 Proof 入库导致频繁刷写提交；改一处要重跑全部检查 | VerifyTree 内容指纹分层快退；回执落运行时/CI；证据新鲜度绑定 exact HEAD 与契约修订 |
| 复审轮次失忆 | 上一轮发现的问题下一轮消失，或无限循环 | 上轮发现 carryover 逐条裁决；默认最多 3 轮；终局 `review --summary` 统一账本 |
| 外部仓库接入风险 | 初始化脚本自动暂存/提交、误报只属于本仓的治理违规 | `init` 在目标仓内只写受控文件且失败可回滚（LoopX bootstrap 的外部控制面状态除外）；外部仓 scoped L0 显式跳过并披露 |

## 核心设计理念

### 1. 三类权威，薄编排层

事实只由三类权威裁决：**Git** 管产品需求、设计与契约等版本化规格；**LoopX** 管 Goal、Todo、Lease、Gate、Receipt 等执行控制；**GitHub/CI** 管 PR、Review、Approval、CI、Merge 等交付与审批事实。`loopx-flow` 不拥有并行权威，也不改写 LoopX 的结论，只把分散在多处的状态绑成可校验的视图与场景命令。

### 2. 契约胶囊：一次交付的全部过程资产

每个特性在 `specs/features/<feature>/` 生成一个胶囊：`00-INDEX.md`（总览）、`01-decisions.md`（实现取舍）、`02-prd.md`（覆盖的需求/决策引用）、`03-stories.md`（可独立验证的故事）、`04-contract.md`（签名/不变量、AC 矩阵、Scope、Verification Plan）、`05-evidence.md`（门禁与收据证据）。Gate1 批准后契约被物理锁定；单 PR 交付在合入成功后停机并整包移入 `specs/archive/<feature>/`，多 PR 交付各切片合入后保持 Goal 活跃，直到 `close <feature>` 完成终验并归档。

### 3. 人类 Gate 门禁与双授权模式

人只在两个断点签字，且都不可由 Agent 代签：

- **Gate1 · 规格授权**：先用 `loopx-flow pr create <feature> --draft` 创建 Draft PR，再由 `loopx-flow approve contract <name>` 核验可读 OPEN 且 head 与本地一致的 PR（`independent` 模式要求 Draft）与规格包完整性，锁定契约 SHA256，并写入 LoopX `user_gate` 授权记录。批准后再改契约会因指纹不一致失败，直到再次授权。
- **Gate2 · 发布授权**：Mode A（`independent`）要求非作者的 GitHub formal review `APPROVED` 且绑定当前 head；Mode B（`single_owner`）要求 `accepted_by` 的 `gate=2` 授权评论与当前 head/契约一致。随后 `loopx-flow merge <pr>` 复核合入就绪度与两次 HEAD，才执行 Squash 合入。单 PR 交付由 `merge` 完成 Goal 停机与归档；多 PR 切片合入后 Goal 保持活跃，全部切片合入后由 `close <feature>` 终验并归档。

`loopx-workflow.config.json` 选择授权模式；运行期切换必须显式确认并轮换授权纪元，旧签批立即失效。非 TTY 首次 `init` 在未配置授权模式时 fail-closed 且零写入。

### 4. 事前不变量与分层验证

- **VerifyTree（仓库级验证树）**：`L0` 静态治理（秒级）→ `L1-Quick` 变更面聚焦单测 → `L1-Premerge` 风险切片与收据核验。每个节点的校验器、输入、运行时回执三者路径两两不相交，输入指纹排除回执，避免“自己证明自己”；六态只读投影（`current` / `recorded` / `stale` / `failed` / `unavailable` / `unverified`）中 `current` 内容未变可免跑、`stale` 必须重跑；L1 准入要求本地收据（绑定精确目标 HEAD，或 `verify_tree_source_digest` 匹配当前源摘要）与远端 CI 在精确 HEAD 上 `Four Gates` + `Proof Freshness` 双绿二者之一；`failed`/`stale` 永不豁免，缺失、`unavailable` 或 `unverified` 在无放行凭据时阻断，`--allow-unverified-gates` 仅显式放行这类未验证项并输出告警。
- **AcceptanceTree（Goal 级动态验收）**：由 LoopX 原生 `goal-acceptance` 承担，与仓库级 VerifyTree 分别披露、互不替代。
- **证据契约**：`05-evidence.md` 只消费真实命令结果；结构化证据合同的 16 个字段中，Status 与 VerifyTree 同源，只取六态 `unverified` / `recorded` / `current` / `stale` / `failed` / `unavailable`；四门禁实测表使用 `passed` / `failed` / `not_run`，缺结果不得伪造 `passed`；严格收据与当前 diff 指纹不一致即阻断。

### 5. 独立对抗审查与复审治理

`loopx-flow review` 消费 LoopX 原生 `pr-review` 评审包与五段式模板，审查对象锁定精确 HEAD。主路径采用薄宿主委派：`--prepare` 做确定性预审、物化只读工作包，`--submit` 做无损归一化、本地预检、原生 `check-result`、HEAD 零漂移校验、按授权模式发布与回读（Mode B 评论路径幂等 Upsert；Mode A 发布绑定精确 `commit_id` 的 formal review 并读回校验）；这两个薄宿主协议本身不启动模型子进程；同步 `review <pr>` 在完整模型审查路径调用本机审查 CLI（默认 `codex`，可经 `--agent-bin` 或 `REVIEW_AGENT_BIN` 指定 `codex` / `claude`，需已安装且已认证可用，执行器不可用即 `NOT_VERIFIED`）；符合纯文档路径条件的 PR 默认走静态三项检查（`--full-review` 强制完整模型审查），不需要本机执行器。只有原生校验 `ok === true` 才发布报告，审查者缺失、输出截断或不可解析一律 `NOT_VERIFIED` 且非 0 退出，不发布自造结论。复审要求逐条裁决上轮 P0–P2，默认 3 轮后通过 `review --summary` 收敛账本；只有 `docs/**/*.md` 与 `specs/**/*.md` 的纯文档 PR 走静态三项检查，`README.md`、`AGENTS.md`、`skills/**`、`.github/**` 仍走完整审查。

### 6. 可追溯交付链与 fail-closed 协议

需求 `REQ-*` → Story → 契约 AC → Todo → Test → Diff → Evidence → PR 形成一条可核对链路。所有场景命令遵循统一的 7 步执行协议与六结果语义（`SUCCESS` / `FAILED` / `BLOCKED` / `PARTIAL` / `NEEDS_HUMAN` / `NOT_VERIFIED`），只有 `SUCCESS` 返回退出码 0；需要控制面的 L0 场景命令在缺少控制面、未批准、契约指纹不一致、审查不可用时会显式阻断并给出修复指令，不静默降级（`pre-review --l0-only` 与无需 GitHub 的本地状态读取保留为离线可用能力；`init` 在 `independent` 或已预置配置时无需 `gh`，首次 TTY 选择 `single_owner` 需 `gh` 读取 `accepted_by`；缺少 `gh` 时 `status --next` 的 PR 权威降级为 `not_verified`）。

### 7. 轻薄能力接入壳

`loopx-flow` 是包在原生能力外的薄壳：通过三层能力探针（子命令必填 flag 签名 → JSON `schema_version` 白名单与载荷结构 → 版本软提示）确认本机 LoopX 能力，关键能力缺失或载荷不兼容时 BLOCK 并输出升级诊断，非关键能力默认缺失时 WARN 并披露降级（一旦被显式启用，如 `merge_goal_acceptance.enabled=true`，对应能力探针未通过则转为阻断）。标准 npm 分发包只含运行时分发白名单（`bin` / `lib` / `scripts` / `skills` / `.gitignore` 模板，以及包元数据、根 `README.md` 与 `LICENSE`）；`tests/`、`specs/` 与 `docs/` 不进入安装包。向“目录优先 + 能力协商 + polyfill 载体 + 按仓治理包”的更薄能力接入壳收薄目前处于 **Proposed 规格阶段，尚未实现**。

## 全景工作流

```mermaid
flowchart LR
  A[0. init / doctor] --> B[1-3. 规格胶囊<br/>decisions / prd / stories]
  B --> C[4. 契约 04-contract]
  C --> P["阶段 4：pr create --draft"]
  P --> G1{{"Gate1 人类规格授权<br/>approve contract"}}
  G1 --> D[5. 实现<br/>todo plan / claim + TDD]
  D --> E[6. 本地门禁<br/>check + VerifyTree + 严格收据]
  E --> F[7. 转 Ready 与审查<br/>integrate / pr ready PR号 / review]
  F --> G2{{"Gate2 人类发布授权<br/>GitHub Approve / release-approve"}}
  G2 --> H["8. 合入与收口<br/>merge；多 PR 由 close 终验归档"]
```

Issue 修复走独立轻量管线：`loopx-flow issue <id>` 调用原生可行性路由，只接受 `fix_pr` / `comment_only` / `triage_only`；按 R0/R1/R2 影响级别处理，Fast Path 也不绕过 Gate2，禁止直推 `main`。

## 安装 / Install

```bash
# 全局安装（推荐）
npm install -g loopx-workflow

# 验证版本与帮助
loopx-flow --version
loopx-flow --help
```

不想全局安装时可用 `npx --yes --package loopx-workflow loopx-flow --help`；本地 tarball、升级、卸载与权限处理见[使用手册·安装与升级](docs/user-guide.md#1-安装与升级)。

## 先决条件 / Prerequisites

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| Node.js & npm | Node `>= 22.22.3` | 运行 `loopx-flow` 与内置校验脚本；调用 LoopX 2.4.4（Effect runtime）需 Node `>= 24.21.0` |
| Git | 可用 `git` 命令 | `init` / `feature` / 预审依赖仓库与分支信息 |
| Bash | Linux/macOS 默认可用 | 初始化与前置体检脚本 |
| LoopX CLI（可选） | 实测兼容 `2.3.0` / `2.4.4` | 未安装时 `init`、`pre-review --l0-only` 与本地状态读取仍可用；依赖控制面的命令明确阻断，不伪造成功 |
| GitHub CLI `gh`（可选） | 需要 `gh auth login` | 缺失与未认证均按 WARN 提示；需要 GitHub 交互的命令不可用（如 `pr` / `review` / `respond` / `merge` / `issue` / `release-approve`），并使 `approve contract`（`--prepare` 除外）因发布前置 fail-closed；`close` 复用 `merge` 能力域，入口能力探针即要求已安装 `gh`（缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断）；`gh` 可用时，未传 `--snapshot` 且无缓存基线会先自动读回单 PR 权威证据生成快照，直接归档推送被分支保护/pre-commit 拦截时会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed；首次未配置时选择 `single_owner` 的 `init`、缺少完整 `single_owner_risk_acceptance` 时切换为 `single_owner` 的 `config set authorization-mode` 需要读取 `accepted_by`；缺 `gh` 时 `status --next` 的 GitHub PR 权威降级为 `not_verified` |
| 审查执行器（可选，同步 `review` 完整模型审查用） | 本机 `codex` 或 `claude` CLI（默认 `codex`） | 同步 `loopx-flow review <pr>` 在完整模型审查路径调用本机审查 CLI，需已安装并完成登录/可用；可用 `--agent-bin claude` 或 `REVIEW_AGENT_BIN` 指定。符合纯文档路径条件的 PR 默认走静态三项检查（`--full-review` 除外），`review --prepare` / `--submit` 薄宿主协议也不启动本机模型子进程，均不需要该执行器 |

LoopX 不在 `PATH` 时用 `LOOPX_BIN` 指定路径；无效显式路径 fail-closed，不回退 `PATH`。

## 快速开始 / Quickstart

```bash
cd /path/to/your-repo

# 1. 初始化工作流骨架（只写受控文件，不会自动 git add / commit）
loopx-flow init

# 2. 审核并人工提交受控文件
git status
git checkout -b feature/<name>
git add <files>
git commit -m "chore: initialize loopx workflow"

# 3. 就绪度体检（WARN 不代表阻断）
loopx-flow doctor

# 4. 开启特性胶囊（需要可用 LoopX 能力）
loopx-flow feature <name>

# 5. 只读查看下一步建议
loopx-flow status --next <name> --format json

# 6. 外部仓本地 L0 预审（不依赖 loopx，输出 JSON）
loopx-flow pre-review --l0-only --json
```

`init` 在目标仓内仅写入受控内容：首次 TTY 确认的 `loopx-workflow.config.json`（已有配置则保留）、`specs/features/`、`specs/archive/`、`.gitignore` 托管块、pre-commit hook 与 `.loopx/tmp`；**不会**自动 `git add` 或 `git commit`。若本机有可用的 LoopX CLI，`init` 随后还会调用 `loopx bootstrap --project` 初始化/合并 LoopX 项目状态与全局 registry 路由；失败时只能回滚本次在目标仓内写入的受控产物，不会回滚 LoopX 控制面/全局 registry 已产生的状态。`init` 首次运行需要在 TTY 中确认 `authorization_mode`；非 TTY 且未预置合法配置时 fail-closed 零写入。完整步骤、安全边界与外部仓说明见[使用手册·外部仓库快速开始](docs/user-guide.md#3-外部仓库快速开始)或[docs/QUICKSTART.md](docs/QUICKSTART.md)。

## 命令概览 / Commands

| 命令 | 作用 |
| --- | --- |
| `loopx-flow init [--no-gitignore]` | 初始化工作流骨架、托管 `.gitignore` 与防直推 hook（不自动提交） |
| `loopx-flow doctor` | 环境、门禁与 LoopX/GitHub 就绪度体检 |
| `loopx-flow feature <name>` | 创建 `feature/<name>`、规格胶囊与 Goal |
| `loopx-flow status --next [<name>] [--format json]` | 只读状态投影与下一步建议 |
| `loopx-flow pre-review [--l0-only] [--json]` | L0 静态检查与 L1 双源门禁预审 |
| `loopx-flow check [--with-ocr]` | 本地四门禁与严格质量收据 |
| `loopx-flow approve contract <name>` | **Gate1**：仅授权人锁契约 SHA256（需先有 OPEN 且 HEAD 一致的 PR；`independent` 要求 Draft） |
| `loopx-flow review <pr>` / `loopx-flow respond <pr>` | 原生五段式审查与复审闭环 |
| `loopx-flow release-approve <pr>` / `loopx-flow merge <pr>` | **Gate2**：仅授权人授权并 Squash 合入；单 PR 完成停机归档 |
| `loopx-flow close <feature>` | 多 PR 交付终验、聚合证据并归档 |
| `loopx-flow issue <id>` / `loopx-flow integrate` | Issue 修复路由与本地预集成 |

> **授权边界**：Gate1 与 Gate2 只能由授权人触发。Agent 或自动化流程不得自行执行 `approve`、`release-approve`、`merge`，也不得伪造授权签名或修改 registry 状态。
>
> 完整命令面、参数与行为以 `loopx-flow --help` 和[使用手册·命令参考](docs/user-guide.md#4-命令参考)为准。

## 环境变量 / Environment Variables

| 变量 | 作用 |
| --- | --- |
| `LOOPX_BIN` | 显式指定 `loopx` 可执行文件路径；无效路径 fail-closed，不回退 `PATH` |
| `LOOPX_REGISTRY` | 显式指定 registry 文件路径（优先级低于全局 `--registry <path>`、高于项目默认路径；路径不存在即 fail-closed）；不会因此创建本地默认 `.loopx/registry.json` |
| `LOOPX_TMP_DIR` | 覆盖运行工件临时目录（默认目标仓 `.loopx/tmp`） |
| `LOOPX_PREFLIGHT_STRICT` | 设为 `1`（即 `LOOPX_PREFLIGHT_STRICT=1`）时外部仓缺四门禁/缺 `package.json` 也按错误 fail-closed |
| `LOOPX_AGENT_ID` | 受管 Todo 租约与审批记录使用的 Agent 标识；Goal 有多个已注册 Agent 时必须唯一设置，否则 fail-closed；`approve`/`release-approve` 未设置时默认为 `loopx-flow-agent` |
| `LOOPX_CAPABILITY_CACHE` | 设为 `off` 关闭能力探针缓存，或指定缓存文件位置 |

完整变量表、内部/高级覆盖变量与 registry 解析顺序说明见[使用手册·环境变量参考](docs/user-guide.md#7-环境变量参考)。

## Agent 指南 / Agent Guide

1. **只使用全局 `loopx-flow`**，不要在外部仓寻找或调用仓库相对的脚本入口。
2. **只读状态优先**：用 `loopx-flow status --next <feature> --format json` 读取下一步；`not_verified` 表示证据不足，不得当作成功。
3. **不越权审批与合入**：绝不自行运行 `approve`、`release-approve`、`merge`，也不篡改审批评论、签名、registry 或运行态状态。
4. **证据只写真实结果**：保留真实退出码、失败诊断与跳过项；未运行的门禁写明未运行，不得伪造通过。
5. **尊重工作区与非 TTY 边界**：未经请求不暂存/提交/推送；临时验证使用隔离目录与隔离的 `HOME`/registry/缓存；CI 或 Agent 会话中先准备 `loopx-workflow.config.json` 再运行 `init`。

完整 Agent 操作守则见[使用手册·Agent 使用指南](docs/user-guide.md#6-agent-使用指南)。

## 故障排查 / Troubleshooting

| 现象 | 处理 |
| --- | --- |
| `loopx-flow: command not found` | 把 `npm prefix -g` 下的 `bin/` 加入 `PATH`，或临时使用 `npx --yes --package loopx-workflow loopx-flow ...` |
| 提示未检测到 `loopx` / 能力探针 fail-closed | 安装实测兼容版本 `2.3.0` / `2.4.4`；若使用 `LOOPX_BIN`，确认指向可执行文件。无 `loopx` 时 `init`、`pre-review --l0-only` 仍可用 |
| 体检提示 `gh` 缺失或未认证 | 缺失需安装 GitHub CLI，未认证需 `gh auth login`；修复前 GitHub 相关命令（含 `respond`）不可用，`approve contract`（非 `--prepare`）fail-closed；`close` 复用 `merge` 能力域，入口能力探针即要求已安装 `gh`（缺少 `gh` 时即使传 `--snapshot` 也在进入处理函数前阻断）；`gh` 可用时，未传 `--snapshot` 且无缓存基线会先自动读回单 PR 权威证据生成快照，直接归档推送被分支保护/pre-commit 拦截时会自动改走归档分支并复用/创建归档 PR，仅当自动读回或归档 PR 闭环失败时才 fail-closed；首次 `single_owner` `init` 与缺完整风险记录时切到 `single_owner` 的 `config set authorization-mode` 被拒绝；`status --next` 的 PR 权威降级为 `not_verified`；`pre-review --l0-only` 与 `independent`/已预置配置的 `init` 不受影响 |
| `review` 返回 `NOT_VERIFIED` / 审查执行器不可用 | 同步 `review <pr>` 的完整模型审查路径默认调用本机 `codex`；先安装并登录 `codex`，或用 `--agent-bin claude` / `REVIEW_AGENT_BIN=claude` 指定已安装且可用的 `claude`。纯文档 PR 的默认静态三项检查不需要本机执行器；也可改用不启动本机模型子进程的 `review <pr> --prepare` 与 `--submit` 薄宿主协议 |
| 外部仓 `pre-review` 显示 governance/drift `skipped` | 外部目标仓的预期行为（`external-target-repo:*`），不是源码仓治理 PASS；源码仓与 linked worktree 中会实际执行 |
| 非 TTY 运行 `loopx-flow init` 被拒绝 | 首次需在 TTY 确认授权模式，或先提交合法的 `loopx-workflow.config.json` 再初始化 |

完整排障表（`EACCES`、`.loopx/` 运行态、WARN 含义、`status --next` 降级等）见[使用手册·故障排查](docs/user-guide.md#8-故障排查)。

## 文档与许可

- [完整使用手册](docs/user-guide.md)：安装、接入、完整命令参考、配置与授权模式、Agent 指南、环境变量、故障排查
- [快速上手指南](docs/QUICKSTART.md)
- [产品需求](docs/prd/loopx-workflow.md) · [详细设计](docs/design/loopx-workflow-design.md)
- [变更日志](CHANGELOG.md) · [评审与验收手册](docs/guides/reviewer-inspection-guide.md)

本项目基于 [MIT License](LICENSE) 开源。
