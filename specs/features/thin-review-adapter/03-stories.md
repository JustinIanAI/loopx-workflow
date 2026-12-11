# Stories: thin-review-adapter

## Story-1（result-normalizer）

作为交付审查执行者，我希望在送交原生 `--check-result` 前对模型草稿做确定性无损归一化，
以便 `non_goals: ["a","b"]` 这类类型小错不再让整轮审查作废。

## Story-2（host-delegation）

作为宿主 Agent，我希望用 `loopx-flow review <pr> --prepare` 一次拿到 packet、diff、
diff-index、证据与门禁投影，再在会话内直审并用 `--submit` 提交，以便零嵌套模型进程完成审查。

## Story-3（bundled-runner + standalone）

作为纯命令行用户，我希望大 PR 按 AcceptableTree 表面分包并发扫描，并在无输出时被
空闲看门狗终止，而不是傻等满预算。

## Story-4（reliability kernels）

作为维护者，我希望 `#193@ef2316b` 的四项可靠性内核被完整移植并回归测试锁定，
以便并发续跑、跨进程预算、Salvage 与收据校验不回退。

## Story-5（surface + docs）

作为架构维护者，我希望 `lib/review/*` 归属 `review-adapter` AcceptableTree 表面，
设计文档与 PRD 同步新标志，以便 L1 反向映射与文档一致。
