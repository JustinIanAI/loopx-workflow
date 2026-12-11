---
name: code-review
description: "Run LoopX authentic PR review via --prepare, in-session review, and --submit."
---

# code-review

LoopX 评审使用薄宿主委派协议（ADR-0034 / REQ-REVIEW-6）：主机做确定性准备与核验，结论由当前会话模型产出，不嵌套启动阻塞审查。

1. `loopx-flow review <pr> --prepare` — 预审准入 + 原生 packet + 只读工作包 `.loopx/tmp/review-pr<pr>-<head10>/`（packet、diff、diff-index、evidence、gate-projection、prior-findings）。`review_action_kind=null` 时秒退；被阻断时按违规明细修复。
2. 在当前会话内按 `review_template` 写五段正文（动机/改动思路/具体改动/对主干的风险/我的整体评价），满足字数下限；首行 `Reviewer: model_agent · model=<m> · provider=<p> · source=self_reported`，并写 `Reviewed head: <oid>` 与 `English verdict: APPROVE|REQUEST_CHANGES`。产出 `draft-result.json`。不要在工作包内再跑 `review <pr>`。
3. `loopx-flow review <pr> --submit <draft.json>` — 无损归一化 → 本地预检 → 原生 `check-result` → HEAD 零漂移 → 幂等发布 → Readback 二次校验。失败保留工作包，按 `missing_or_invalid_keys`/`errors` 修复后重提；`--dry-run` 只校验，`--json` 输出结构化结果。

边界：`--prepare`/`--submit` 与 `--async`/`--status`/`--resume`/`--summary` 互斥；`--dry-run` 只能与 `--submit` 一起使用（与 `--prepare` 组合 fail-closed）；`--receipt-file` 仅采信 `.loopx/state/` 内未被 git 跟踪的收据；`--allow-unverified-gates` 不豁免 stale/failed。

## 禁止嵌套模型子进程

在**已处于 Agent 会话内**时，严禁再嵌套启动 `codex` / `claude` 子进程执行评审：
- 不要调用 `authentic-review.js` / `loopx-flow review <pr>`（同步兜底会 fork 模型）；
- 不要使用 `--async` / `--resume`（detached worker 同样是嵌套子进程）；
- 结论必须由**当前会话模型**按 `review_template` 直接产出，再用 `--submit` 交给主机做确定性核验与发布。

`--prepare` / `--submit` 本身零 LLM 子进程，是本规程唯一允许的执行路径。
