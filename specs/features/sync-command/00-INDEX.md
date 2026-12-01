# TRE-143 / sync-command — 修订审阅包

- 当前 PR：[#135](https://github.com/JustinIanAI/loopx-workflow/pull/135)，目标 `main`，源 `feature/sync-command`。
- 本地基线：PR head `7ae9c193161515fd926bd982fc3962c76991df00`；本轮为其上的未提交修改，不能当作新的 PR head 或已发布证据。
- 本轮：仅 cmd_sync 修复 skipped 误报，补环境/真实同步测试，整理测试夹具和重试诊断，更新规格。共享 helper、#134 路径链、其他命令业务逻辑不变。
- Goal：`sync-command-goal`；范围仍为 GitHub #6 第 4 项。
- 历史 Gate1：Owner 评论绑定 c221adc / d80a1e…76fb6；7ae9c19 记录正式审批。历史记录保留；新契约 DRAFT，待重新授权。
- 按用户要求：不提交推送、不发 PR 评论、不代签、不合并；仅交付本地差异和验证记录。

## 审阅顺序

1. [实现取舍与旧授权历史](01-decisions.md)
2. [需求切片](02-prd.md)
3. [故事](03-stories.md)
4. [新修订契约与 AC/T4/T7/T8](04-contract.md)
5. [当前本地证据与验证边界](05-evidence.md)

## 后续授权

允许提交推送后，先核对新 PR head、clean worktree 和可读取既有 Goal 的 registry，再执行 `bin/loopx-flow approve contract sync-command --prepare`。Agent 提供新 SHA/提交模板，Owner 本人核验并发布新的 gate=1 授权、执行正式 approve 与 gate verify。不要删除旧评论、预先手写 APPROVED 或复用旧模板。当前禁止提交，不能生成可发布的新 spec_commit。

2026-11-26 的开工基线、账号不匹配及初次测试仅作历史，见 implementation-validation.md；不是本轮结果。
