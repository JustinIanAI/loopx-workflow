# 实现取舍：sync-command

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-25 11:01:45)
- 历史方案共识与 Gate1 授权保留在 PR #135；本次 Node 架构适配及契约字节更新的签署，以最终 HEAD 的新 Gate1 准备材料为准，不代签或改写历史授权。
- 追溯：REQ-FACADE-1、REQ-FACADE-2、REQ-FAILCLOSED-1、REQ-CONTRACT-LOCK-1；ADR-0024、ADR-0027、ADR-0034。

## 当前实现取舍

| 决策点 | 实现与依据 | 否决方案 |
| --- | --- | --- |
| 同步所有者 | Node 薄入口经 lib/workflows/pipeline.js 路由至 lib/workflows/sync.js 的 cmdSync；沿用 FlowContext 与原生 sync-global | 保留已退役的 Bash 编排器、复制同步算法或另建控制面 |
| 未指定 Goal | 不从 feature 分支猜测，不传 --goal-id，由原生命令同步所选源 registry | 隐式限定到当前 feature |
| 参数 | 仅无参数、一次 --goal-id 或独立 --help/-h；非法参数 exit 2 且零底层调用 | 静默吞参或混用 help 绕过校验 |
| 结果与重试 | stdout 独立校验 ok、skipped、唯一非空目标列表及请求 ID；stderr 保留；失败最多三次，skipped 不重试 | 无效载荷假成功、无限重试、回滚原生写入 |
| registry | 复用 FlowContext.requireRegistry 与 lib/paths.js；linked worktree 使用 canonical 主 checkout，缺失 fail-closed（ADR-0027） | 单独回退链、影子 registry 或 bootstrap |
| 既有流程 | 不改变 feature/approve/merge 的共享同步、授权或生命周期 | 借机重构其他命令 |
| Proof | 采用 ADR-0034 实时 Proof 校验，不跟踪归档 Proof | 提交派生 Proof 或手工修改指纹 |

## 修订历史

2026-11-30 的 skipped 边界、2026-12-01 的结果列表校验与 canonical registry 对齐已纳入 AC-1～AC-8，不再作为当前未决小节重复展示。2026-12-14 按主干 v1.2.0 Node 架构迁移；保留原同步语义，移除旧 Bash 实现，并清理与既有审批冲突的历史草稿措辞。严格 Receipt 的前提是 Owner 对对应 contract_sha/spec_commit 签署并正式落盘；审批状态仅以上方 Status、契约状态与有效锁为准，不在历史正文重复维护。
