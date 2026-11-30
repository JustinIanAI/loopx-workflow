# Architecture Decisions: registry-worktree-isolation

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-11-30 15:51:19)
- **Feature**: registry-worktree-isolation
- **ADR**: [ADR-0027](../../docs/adr/0027-canonical-project-registry-for-linked-worktrees.md)
- **Requirements**: `REQ-CONTRACT-LOCK-1`, `REQ-ENV-1`, `REQ-ENV-3`

## 1. 实现路线

采用 [ADR-0027](../../docs/adr/0027-canonical-project-registry-for-linked-worktrees.md) 的 canonical 项目 registry 模型：

- linked worktree 通过 `git rev-parse --git-common-dir` 找到主 checkout；
- 默认 registry 解析为 `<main>/.loopx/registry.json`；
- `--registry` / `LOOPX_REGISTRY` 仍优先；
- 独立 clone 的 canonical 根是自身，保持 ADR-0024 的本地缺失回落；
- `feature` / `issue` / `init` 的 Goal 创建绑定 `GOAL_PROJECT_ROOT`（主 checkout）；
- worktree 本地 registry 视为影子文件，由 `doctor` 报告，不再作为默认来源。

## 2. 否决方案

- **每个 worktree 一份项目 registry**：Goal 的 `source_registry` / `repo` / `state_file` 会随 worktree 删除而失效，并制造多份 Goal 源。
- **linked worktree 自动回指全局 registry**：绕过 canonical 项目 registry，且 `bootstrap --project <worktree>` 仍会把 Goal route 写坏。
- **迁移旧 Goal**：旧 `source_registry` 大量缺失，canonical authority 与 route collision 成本超出本切片目标。

## 3. 测试取舍

- registry 写入测试使用 `LOOPX_REGISTRY` 临时文件；
- 不提供生产可设置的配置路径重定向；需要“无 config”断言的旧测试临时移开真实配置，并在 `finally` 恢复；registry 不再移动；
- 真实 registry 的断言从“必须不存在”改为“内容 hash 不变”；
- 固定受宿主 locale 影响的测试环境，避免 bash warning 被当作 JSON 响应。

## 4. 边界

- 不迁移、不删除旧全局 Goal；
- 不改变 Gate1/Gate2 授权模型；
- 不允许同一 Goal 在多个 worktree 并行写入。
