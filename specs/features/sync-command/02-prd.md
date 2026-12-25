# 本次需求切片

产品正文仍是 `docs/prd/loopx-workflow.md`。本胶囊覆盖 REQ-FACADE-1/2、REQ-FAILCLOSED-1，复用 ADR-0003/0007；审批遵守 ADR-0009。

Before：用户只能调用原生 `loopx sync-global`。After：通过 `loopx-flow sync [--goal-id <gid>]` 完成同一同步，registry、重试与错误由既有所有者管理。

范围仅 Issue #6 第 4 项中尚未完成的独立入口。其他条目、feature/approve/merge 已关闭的失败即停、控制面重写、审批身份迁移均不在本次范围。不能关闭整个 Issue #6。

## 承重假设攻击（strategy-red-team）

| 优先级 | 假设 / Fails if | 最便宜验证与停止条件 |
| --- | --- | --- |
| 1 | 参数错仍触发同步，或 registry 路径含空格被拆开 | 真实入口 + argv 记录 mock；任一错误参数产生调用、或 argv 不一致则停止交付 |
| 2 | retry 在首次失败后错误放行 | 首次失败后成功、连续三败计数；最终非零、不得输出成功；任一不符停止 |
| 3 | 不带 Goal 被 branch 推断而改变作用域 | feature 分支和任意分支均验证无 --goal-id；不一致则停止 |
| 4 | 新命令误动审批或生命周期，或在 linked worktree 生成影子 registry / 越权 bootstrap | mock 只允许 sync-global 与 ADR-0024 的只读 status 探询，拒绝 bootstrap/审批等写命令；linked worktree 的 `--registry` 必须指向主 checkout 且不得产生 worktree 内 `.loopx/registry.json` 影子；比较胶囊与源 registry；异常写入则停止 |

已有 LoopX 2.3.0 `sync-global --help` 确认 --goal-id 可选；不构造新 schema。真实网络/锁冲突尚未在本项测试，必须区分 mock 行为覆盖与真实控制面证据。

## 本地修订切片（2026-11-30，待重新授权）

REQ-FAILCLOSED-1 / ADR-0024：默认解析仍由既有路径层负责；原生 skipped 不代表已同步，cmd_sync 明确未执行、exit 1 且不重试。无效结果不得产生成功摘要。真实同步内容与 T4 环境覆盖以新契约 AC-4/7/8 和当前本地证据为准。

## 2026-12-01 registry 口径对齐（待 Owner 重签）

REQ-CONTRACT-LOCK-1 与 ADR-0027（决策 2/5）随 PR #134 于 2026-12-01 合入 `main`，把 registry 求值固化为四级顺序：linked worktree 绑定 canonical 主 checkout 的 `<main>/.loopx/registry.json`，canonical 缺失直接 fail-closed。本切片据此修订范围措辞——`sync` 不再要求 linked worktree 无条件 exit 1，而是与 feature/approve/merge 同源：canonical 存在则正常同步且不生成 worktree 影子 registry，缺失才 exit 1。环境覆盖不减少：T4 由「必须 exit 1」改为 canonical 存在 / 缺失成对断言，承重假设 1（错参仍触发同步）与 2（retry 放行）不变。
