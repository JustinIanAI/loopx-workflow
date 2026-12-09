# sync-command — 修订审阅包

- 当前 PR：[#135](https://github.com/JustinIanAI/loopx-workflow/pull/135)，目标 `main`，源 `feature/sync-command`。
- 本轮修复基线：以 PR 最新 head 与 ingest 生成的 `05-evidence.md` 为准，不在本文件写死历史 head；历史验证不代表新提交通过。
- 本轮：cmd_sync 校验目标列表及请求 ID，分离 stdout/stderr，补反例与 503 测试清理，并补齐 Scope/说明。共享 helper、#134 路径链、其他命令业务逻辑不变。
- Goal：`sync-command-goal`；范围仍为 GitHub #6 第 4 项。
- Gate1：`01-decisions.md` 方案已获 Owner 批准（APPROVED BY HUMAN）；`04-contract.md` 已 `FROZEN & APPROVED` 且 `gate verify contract` 核验通过，当前契约 SHA 以 `./bin/loopx-flow gate verify contract sync-command` 输出为准，不在本文件写死。历史授权评论（绑定 c221adc / d80a1e…76fb6，7ae9c19 记录正式审批）作为早期契约的历史保留，不代表当前契约绑定。
- 按用户要求：修复验证后正常提交推送、验证 CI、发布新 prepare；不代签、不自动批准、不合并。
- 2026-12-01：AC-4 / T4 按 `REQ-CONTRACT-LOCK-1` + ADR-0027 修订——linked worktree 绑定 canonical 主 checkout registry，canonical 存在则正常同步、缺失才 fail-closed；契约实质变更需 Owner 重签 Gate1，当前 head 与 SHA 以 PR 最新准备评论为准。

## 审阅顺序

1. [实现取舍与旧授权历史](01-decisions.md)
2. [需求切片](02-prd.md)
3. [故事](03-stories.md)
4. [新修订契约与 AC/T4/T7/T8](04-contract.md)
5. [当前本地证据与验证边界](05-evidence.md)

## 后续授权

允许提交推送后，先核对新 PR head、clean worktree 和可读取既有 Goal 的 registry，再执行 `bin/loopx-flow approve contract sync-command --prepare`。Agent 提供新 SHA/提交模板，Owner 本人核验并发布新的 gate=1 授权、执行正式 approve 与 gate verify。不要删除旧评论、预先手写 APPROVED 或复用旧模板。每次提交后重新准备，不复用旧 spec_commit。

2026-11-26 的开工基线、账号不匹配及初次测试仅作历史，见 implementation-validation.md；不是本轮结果。
