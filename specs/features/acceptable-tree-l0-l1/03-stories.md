# Stories: acceptable-tree-l0-l1

- Story-1: 退役 Git 入库 Proof，CI `Proof Freshness` 实时校验
  - 作为交付者，我希望机器生成的 Proof JSON 不再入库，避免 HEAD 漂移与缓存击穿，同时保持 `main` 分支保护的 `Proof Freshness` 状态检查零中断。
- Story-2: 测试沙箱与控制面 `<1.5s` 底座
  - 作为开发者，我希望大 diff 沙箱不死锁、并发单测 0 Flake、`doctor` 热命中 `<1.5s`，从而把时间花在真实缺陷上。
- Story-3: AcceptableTree L0/L1 聚合快退门禁
  - 作为审查者，我希望 L0 静态结构化字段与 L1 双源门禁凭据在 `<2s` 内一次性聚合失败，绝不为无收据的空跑启动模型审查。
