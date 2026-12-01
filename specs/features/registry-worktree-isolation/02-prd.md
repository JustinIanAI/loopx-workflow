# Lean PRD: registry-worktree-isolation

## 1. 目标与用户旅程

受影响的是在同一仓库中并行使用多个 worktree 的 Agent / Maintainer，以及需要反复运行 `npm test` 的交付者。

**before**：在 linked worktree 执行 `loopx-flow feature` / `init` 会生成 worktree 本地 `.loopx/registry.json`；后续 `loopx-flow` 优先读取该影子文件，导致主 checkout 的项目 Goal 不可见。操作者只能把 registry 文件 `mv` 到 `.loopx/tmp/`。测试还会写、删或重命名真实 registry/config，文件存在时测试失败。

**after**：linked worktree 默认使用主 checkout 的 `<main>/.loopx/registry.json`；Goal 创建绑定主 checkout；worktree 不再生成项目 registry。registry 缺失时 fail-closed，并给出主 checkout 修复指令。测试写入使用临时 registry；需要“无 config”断言的旧测试临时移开真实 config 并在 `finally` 恢复；真实 registry 内容只做 hash 不变断言。

## 2. REQ 映射

- `REQ-CONTRACT-LOCK-1`：registry 求值顺序新增 linked worktree canonical 解析。
- `REQ-ENV-1`：目标 runtime / registry 路由收敛到 LoopX 的 canonical 项目根。
- `REQ-ENV-3`：测试不污染真实控制面，不把运行态文件当 fixture。
- `ADR-0027`：linked worktree 绑定 canonical 项目 registry。

## 3. 范围

**In scope**

- `lib/paths.sh` canonical 项目根与 registry 解析；
- `bin/loopx-flow` 的 `init` / `feature` / `issue` Goal 创建绑定；
- `doctor` 影子 registry 检测；
- 测试 registry/config 隔离；
- ADR / PRD / 设计文档回写。

**Out of scope**

- 迁移旧全局 Goal；
- 删除 `~/.loopx/registry.global.json`；
- 改变 Gate1/Gate2 授权动作；
- 同一 Goal 的多 worktree 并发写入协议。

## 4. 承重假设

- 主 checkout 的 `git-common-dir` 对 linked worktree 可稳定解析；
- 项目 registry 的主 checkout 路径在 worktree 生命周期内稳定；
- 旧 Goal 可以继续通过显式 `--registry ~/.loopx/registry.global.json` 访问，不需要自动迁移；
- 独立 clone 的现有全局回落不能被本次修改改变。

## 5. 可观察验收

- linked worktree 执行 `todo list` / `feature` 时，日志中的 `--registry` 指向主 checkout；
- worktree 不出现 `.loopx/registry.json`；
- canonical registry 缺失时命令非 0 且不调用 LoopX；
- 真实项目 registry/config 存在时 `npm test` 全绿且内容 hash 不变。
