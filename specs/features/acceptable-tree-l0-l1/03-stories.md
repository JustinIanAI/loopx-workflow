# Stories: acceptable-tree-l0-l1

- Story-1: 退役 Git 入库 Proof，CI `Proof Freshness` 实时校验
  - 作为交付者，我希望机器生成的 Proof JSON 不再入库，避免 HEAD 漂移与缓存击穿，同时保持 `main` 分支保护的 `Proof Freshness` 状态检查零中断。
  - 验收（Acceptance Criteria）：AC-1（零 tracked Proof + `.gitignore` 防回流）、AC-2（ADR-0034 Accepted 且索引双向一致）、AC-3（Job 名不变 + `--verify-live`）。
- Story-2: 测试沙箱与控制面 `<1.5s` 底座
  - 作为开发者，我希望大 diff 沙箱不死锁、并发单测 0 Flake、`doctor` 热命中 `<1.5s`，从而把时间花在真实缺陷上。
  - 验收（Acceptance Criteria）：AC-4（`>1MB` diff 走 patch 文件）、AC-5（连续 5 轮 0 Flake）、AC-6（tier/`--from-git-diff` 与全局槽位）、AC-7（doctor 热命中 `<1.5s`）。
- Story-3: AcceptableTree L0/L1 聚合快退门禁
  - 作为审查者，我希望 L0 静态结构化字段与 L1 双源门禁凭据在 `<2s` 内一次性聚合失败，绝不为无收据的空跑启动模型审查。
  - 验收（Acceptance Criteria）：AC-8（三角色两两不相交 + 六态投影）、AC-9（`pre-review-check` 双源凭据与放行开关）、AC-10（`check` 并行门禁与源摘要缓存）。

## AC 关联总览

| Story | 关联 AC |
|---|---|
| Story-1 | AC-1, AC-2, AC-3 |
| Story-2 | AC-4, AC-5, AC-6, AC-7 |
| Story-3 | AC-8, AC-9, AC-10 |
