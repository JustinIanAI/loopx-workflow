# 故事与顺序

## Story-1：独立重试同步

作为仓库维护者，我要从 loopx-flow 发起全部或单个 Goal 的全局同步，以便补偿同步失败而不重跑 feature/approve/merge。

Conversation：设计见 01-decisions，规格见 04-contract。单个可独立验证的交付，不按层拆 issue/PR。

Confirmation / AC（对应契约 AC-1 至 AC-8）：无参同步全部；显式 Goal 精确透传；参数错误不调用底层；缺环境与持续失败非零；重试后成功才输出成功；文档与 usage 一致；无效目标列表/缺失请求 ID 失败关闭，stderr 警告不污染 JSON，skipped 不重试。

顺序：人类确认方案 → 正式 Gate1 → todo claim → 行为测试先红 → 薄入口实现与文档 → 测试变绿及四门禁 → check/审查/后续 Gate2。

本轮用户已授权修复与提交；发布新 HEAD 准备材料后等待 Owner 重新授权，不预支 Gate1/Receipt/QA。
