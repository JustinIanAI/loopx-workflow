# LoopX AI-Native 研发工作流快速上手指南 (Quick Start v2.0)

本文档帮助开发者与团队在 5 分钟内快速将本地项目或新特性接入 LoopX AI-Native 研发流水线。

---

## 一、环境先决条件 (Prerequisites)

开始前，请确保本地具备以下工具：
- **Git** (`git >= 2.30`)
- **Node.js & npm** (`node >= 22.22.3`)
- **GitHub CLI** (`gh` 且已通过 `gh auth login` 认证)
- **LoopX CLI** (`loopx >= 2.0.0`)
- *(阿里 OCR CLI 为选配项，使用时由技能内部自主检测与安装，无需手动预装)*

---

## 二、场景 A：存量已有项目接入 LoopX (1 分钟)

如果你有一个现有的代码仓库（如 TypeScript、Node、Python 等），希望引入本工作流进行场景化管线管理：

```bash
# 1. 切换到你的项目根目录
cd /path/to/your-existing-repo

# 2. 运行 loopx-flow 初始化脚手架
/path/to/loopx-workflow/bin/loopx-flow init

# 3. 执行环境哨兵体检
/path/to/loopx-workflow/bin/loopx-flow doctor
```

`loopx-flow init` 会自动完成：
- 注入规范的 Feature 资产包结构（`specs/features`、`specs/archive` 等）。
- 校验 `package.json` 中的四大硬门禁（Typecheck, Lint, Build, Test）。
- 挂载 Git pre-commit 主干防直推物理钩子。
- 在本地初始化 LoopX 状态仓库（`.loopx/registry.json`）。
- 本机已有 `loopx` 时，核验 required skills、routes 与安装新鲜度；缺失或过期则初始化失败并打印修复指令。

---

## 三、场景 B：端到端开发一个新特性 (Feature 8 阶段场景化管线)

### 第 1 步：开启特性管线
```bash
bin/loopx-flow feature order-checkout
```
此命令会自动：
1. 创建并检出分支 `feature/order-checkout`。
2. 在 LoopX 中注册 Goal：`order-checkout-goal`。
3. 初始化完整的自包含资产包：`specs/features/order-checkout/`（包含 `00-INDEX.md` 到 `05-evidence.md`）。
4. 生成 `00-INDEX.md` ~ `05-evidence.md` 的占位模板；阶段 1–4 的决策、PRD、故事与契约正文由 Agent/人填写，命令不会自动生成。

### 第 2 步：审阅并执行断点 1 审批
打开 `specs/features/order-checkout/00-INDEX.md`，一站式审阅决策权衡、PRD承重假设与 TypeScript 契约：
```bash
# 核验无误后执行断点 1 审批放行 (锁定契约 SHA256 物理防篡改指纹)
bin/loopx-flow approve contract order-checkout
```

### 第 3 步：TDD 循环实现与质量门禁自检
1. 系统自动领用 LoopX 排他租约（`task-lease`），进行红绿单测开发。
2. 随时执行质量一体化自检（自动运行四大硬门禁、代码审查并写入 LoopX change-quality 严格收据）：
   ```bash
   # 默认语义契约审查与门禁
   bin/loopx-flow check
   
   # 若为高危并发/持久化场景，选配唤起阿里 OCR 深度审计
   bin/loopx-flow check --with-ocr
   ```
   > `check` 只在干净工作区上执行（收据绑定已提交 `HEAD`），并且每次运行都会写回 `05-evidence.md` 与 `.loopx/state/gate-results-*.json`。因此「先 `check` → 再改 → 再 `check`」的循环必须先提交（或 `git stash`）上一次的改动，否则第二次会以 `[-] [FAIL-CLOSED] 工作区不干净` 阻断。

### 第 4 步：发起 PR 与交付审查
```bash
# 提交并推送到远端分支
git push -u origin feature/order-checkout

# 创建 PR
gh pr create --fill

# 触发 LoopX 原生五段式交付审查报告顶置（复用 pr-review review_template）
bin/loopx-flow review <PR_NUMBER>
```

> **PR 可读性合同（V1.2）**：`loopx-flow pr` 生成的正文固定携带 [PR 六问](../.github/PULL_REQUEST_TEMPLATE.md)（改什么与为什么 / 改动思路与边界 / 怎么验证与可复跑命令 / Real-vs-Mock 覆盖与未测面 / 对主干风险与回滚 / 人类需决策项）与带 `Real-vs-Mock` 列的验证矩阵。缺输入一律写 `NOT_PROVIDED`，禁止静态填写结果；L0 预审 `pr-structured-consistency` 会离线机检这两块结构（历史无六问正文保持兼容）。
>
> **证据合同**：`05-evidence.md` 额外输出 16 字段结构化证据表（含 `Oracle`、`Scope`、`Real-vs-Mock`、`Freshness` 与六态 `unverified/recorded/current/stale/failed/unavailable`）、Freshness 失效矩阵（`scope_fingerprint` / `headRefOid` / `contract_revision` / docs-only / package lock），以及 `REQ-TRACE-3` 未追踪需求 WARN。运行态临时 `evidence_refs`（`.loopx/`、tmp 等）在写收据前会被过滤。

### 第 5 步：GitHub PR 页面审核与断点 2 原子合并
1. 人类审批员在 GitHub PR 页面对照 [8 项事实核验表](guides/reviewer-inspection-guide.md) 核查无误后，点击 **Approve**。
2. 执行一键物理防偷跑核验、原子 Squash 合并与资产包归档：
   ```bash
   bin/loopx-flow merge <PR_NUMBER>
   ```
   该命令会自动将 `specs/features/order-checkout` 迁移至 `specs/archive/order-checkout`，并核销清算 LoopX Goal。

---

## 四、场景 C：Issue 修复管线 (impact 分级)

接收到 GitHub Issue 后，执行：
```bash
bin/loopx-flow issue <ISSUE_ID>                       # dry-run：feasibility + workflow-plan
bin/loopx-flow issue <ISSUE_ID> --init-goal           # 首次创建 issue-<id>-goal
bin/loopx-flow issue <ISSUE_ID> --goal-id issue-<id>-goal --execute
```

> 默认 dry-run：只调用 LoopX 做分诊与计划，不建分支、不写 domain state。`--execute` 才建/领 `fix/issue-<id>`；修复仍由 Agent 执行。

- **R0 Isolated**：纯文档、Typo、错误日志、模板、无行为影响的隔离配置。纯文档 0 Goal、不跑 `check`，但仍走 Gate2；出现任何代码文件即回到 R1。
- **R1 Behavioral**：有行为变化但未触及 Gate/授权/状态机/持久化/并发/公共契约。复现测试先 FAIL，修复后四门禁 → `loopx-flow check --goal-id issue-<id>-goal` → PR → Gate2。
- **R2 Critical**：Gate/授权/状态机/持久化/并发/公共契约。留在 Issue 管线，不强制 Feature 胶囊；需要回归证据、回滚说明与 readiness；只有改产品契约才要求 Accepted ADR。
- 代码修复测试放在 `tests/unit/issues/issue-<id>.test.js`；Issue 路径不写 `05-evidence.md`，证据 = Issue + PR + LoopX Receipt + CI。
