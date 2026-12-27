# sync-command — 修订审阅包

- 当前 PR：[#135](https://github.com/JustinIanAI/loopx-workflow/pull/135)，目标 `main`，源 `feature/sync-command`。
- 本轮修复基线：以 PR 最新 head 与 ingest 生成的 `05-evidence.md` 为准，不在本文件写死历史 head；历史验证不代表新提交通过。
- 本轮：按主干 v1.2.0 Node 编排器迁移 sync，保持 AC-1～AC-8 语义，清理旧草稿措辞；不改变其他命令的授权与生命周期。
- Goal：`sync-command-goal`；范围仍为 GitHub #6 第 4 项。
- **Contract Status**: FROZEN & APPROVED
- Gate1：以 04-contract.md 的 Contract-Status、01-decisions.md 的 Status 及对应契约锁/user_gate 为准；历史授权不替代对新 contract_sha/spec_commit 的签署，正文不另行维护审批状态副本。
- 按用户要求：修复验证后正常提交推送、验证 CI、发布新 prepare；不代签、不自动批准、不合并。
- registry：遵循 REQ-CONTRACT-LOCK-1 / ADR-0027 的 canonical 主 checkout 规则，sync 不设独立路径例外。

## 审阅顺序

1. [实现取舍与旧授权历史](01-decisions.md)
2. [需求切片](02-prd.md)
3. [故事](03-stories.md)
4. [新修订契约与 AC/T4/T7/T8](04-contract.md)
5. [当前本地证据与验证边界](05-evidence.md)

## 后续授权

允许提交推送后，先核对新 PR head、clean worktree 和可读取既有 Goal 的 registry，再执行 `bin/loopx-flow approve contract sync-command --prepare`。准备材料提供新 SHA/提交模板，Owner 本人核验并发布新的 gate=1 授权、执行正式 approve 与 gate verify。不要删除旧评论、预先手写 APPROVED 或复用旧模板。准备材料发布后不再新增提交；不复用旧 spec_commit。

2026-11-26 的开工基线、账号不匹配及初次测试仅作历史，见 implementation-validation.md；不是本轮结果。
