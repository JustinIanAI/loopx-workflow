# ADR-0027：linked worktree 绑定 canonical 项目 registry

- **状态**：Accepted（解析机制、`doctor` 影子检测与 linked worktree 绑定回归单测均已落地；本状态随 v1.0.0 发版 PR 提请 Owner 在 Gate2 以 `adr-accepted:` 正式签批。范围对应 Issue #148 AC-1/AC-2；AC-3「ADR 已合入但状态仍非 Accepted」的漂移告警检查尚未实现，留待 V1.1+ 在 Issue #148 继续跟进，本 PR 以 `Refs #148` 引用而不关闭该 Issue）
- **日期**：2026-11-30
- **关联**：[ADR-0007](0007-environment-governance.md)（D1 worktree 隔离）、[ADR-0024](0024-resolve-runtime-registry-from-loopx.md)（本地缺失时向 LoopX 解析运行时 registry）、`REQ-CONTRACT-LOCK-1`

## 背景

ADR-0007 D1 要求附属 worktree 缺 `.loopx/registry.json` 时 fail-closed；ADR-0024 只在**非附属 worktree**的本地缺失场景追加 LoopX 自报 registry 的 fallback。两者都没有定义 linked worktree 的 canonical 项目 registry。

实际结果是：

- `loopx-flow feature` / `loopx-flow init` 在 worktree 里执行 `loopx bootstrap`；
- `bootstrap` 是 LoopX 的 registry-optional 命令，不会自动回落全局，而是写当前 worktree 的 `.loopx/registry.json`；
- `loopx-flow` 又优先读取该本地文件，导致 worktree 的影子 registry 覆盖主 checkout 的项目 registry；
- 操作者只能把 registry 文件 `mv` 到 `.loopx/tmp/` 来强制改用另一份 registry，形成不可审计的临时状态。

同时，测试直接写、删、重命名真实项目根下的 `.loopx/registry.json` 与 `loopx-workflow.config.json`，把“文件移动”变成了跑测试的前置动作。

## 决策

1. **一个逻辑项目只有一份项目 registry**：`<main>/.loopx/registry.json`。linked worktree 不拥有项目 registry。
2. **linked worktree 解析 canonical 项目根**：通过 `git rev-parse --git-common-dir` 找到主 checkout；默认 registry 解析为 `<main>/.loopx/registry.json`。显式 `--registry` / `LOOPX_REGISTRY` 仍优先。
3. **独立 clone 保持原行为**：不是 linked worktree 时 canonical 项目根是自身，沿用 ADR-0024 的本地缺失 → LoopX 自报 fallback。
4. **Goal 创建绑定 canonical 项目根**：`feature` / `issue` / `init` 的 `loopx bootstrap --project` 使用主 checkout；worktree 只承载代码与胶囊，不写项目 Goal route。
5. **canonical registry 缺失时 fail-closed**：linked worktree 不回落本地影子文件；需在主 checkout bootstrap 或显式指定 registry。创建新 Goal 时，`bootstrap --registry <main>/.loopx/registry.json` 可在主 checkout 创建该文件。
6. **禁止用 `mv` 管理 registry**：`doctor` 检测 worktree 本地 registry 影子并提示删除；旧 Goal 不做自动迁移。
7. **测试隔离**：写 registry 的测试使用 `LOOPX_REGISTRY` 临时文件；不提供任何生产可设置的环境变量来选择授权配置路径（防止缺失路径旁路 Gate2）。需要“无配置”断言的旧测试仍临时移开真实配置，但必须在 `finally` 恢复；registry 不再移动，真实文件断言“未被修改”而不是“必须不存在”。
8. **旧 Goal 可见性诊断**：项目 registry 可能是运行时 registry 的子集；`doctor` 对 `common_runtime_root/registry.global.json` 中属于本仓库、但不在项目 registry 的 Goal 给出 WARN 与 `--registry` 修复指引，不自动迁移。

## Registry 解析矩阵

`loopx-flow` 只负责把上下文映射到 LoopX 的 `--registry`，不重写 LoopX registry 内容。

| 场景 | 解析结果 | 是否允许 bootstrap 创建 | 只读命令 | 写 Goal 命令 |
|---|---|---|---|---|
| main，项目 registry 存在 | `<main>/.loopx/registry.json` | 否 | 正常 | 正常 |
| main，项目 registry 缺失 | 同上 | 仅 `feature` / `init` / `issue --init-goal` | 正常 | 可创建 |
| linked worktree，主 registry 存在 | 主 checkout 项目 registry | 否 | 正常 | 正常 |
| linked worktree，主 registry 缺失 | 主 checkout 项目 registry | 仅 Goal 创建命令 | 正常 | 可创建 |
| linked worktree，主 checkout 不可解析 | 无 | 禁止 | `doctor/status/help` 可运行 | fail-closed |
| independent clone，本地存在 | 本地 `.loopx/registry.json` | 否 | 正常 | 正常 |
| independent clone，本地缺失 | LoopX 自报运行时 registry | 否 | 正常 | fail-closed |
| 显式 `--registry` 存在 | 显式路径 | 否 | 正常 | 正常 |
| 显式 `--registry` 不存在 | 无 | **禁止创建** | 非 0 | 非 0 |
| 测试 / canary | `LOOPX_REGISTRY` 临时文件 | 仅沙箱 | 不碰项目根 | 不碰项目根 |

## 否决

- **每个 worktree 一份项目 registry**：把同一逻辑项目拆成 N 个 Goal 源，route 随 worktree 删除而丢失。
- **linked worktree 自动回指后再 `bootstrap --project <worktree>`**：registry 指向主 checkout，但 Goal 的 `repo` / `state_file` 仍绑定 worktree，route 更隐蔽地损坏。
- **全量迁移旧 Goal**：旧 `source_registry` 大量缺失，canonical authority / route collision 成本与本次隔离目标不成比例。
- **用 `mv` 隐藏影子文件**：不改变解析顺序，也不改变 Goal route，只是把问题移入 `.loopx/tmp/`。
- **测试继续重命名真实 `loopx-workflow.config.json`**：测试中断会留下删除 + `.test-bak` 的脏工作区，直接阻断 `loopx-flow check`。

## 影响

- `lib/paths.sh`：新增 canonical 项目根解析；linked worktree 默认 registry 指向主 checkout；缺失时 fail-closed。
- `bin/loopx-flow`：`init` / `feature` / `issue` 的 Goal bootstrap 绑定主 checkout；`doctor` 检测 worktree registry 影子；不提供生产可设置的配置路径重定向。
- `tests/unit`：registry/config 写入与重命名改为临时 fixture；新增 linked worktree `feature` 绑定回归。
- `docs/prd/loopx-workflow.md`、`docs/design/loopx-workflow-design.md`：registry 求值顺序回写。

## 不做什么

- 不迁移旧的全局 Goal，不删除 `~/.loopx/registry.global.json`。
- 不改变 Gate1/Gate2 授权模型。
- 不禁止显式 `--registry` / `LOOPX_REGISTRY`；显式路径仍优先。
- 不允许同一 Goal 在多个 worktree 并行写入；该约束由操作流程与 LoopX 租约承担，不在本 ADR 引入新的租约层。
