---
name: code-review
description: "Run LoopX authentic PR review via --prepare, in-session review, and --submit."
---

# code-review

LoopX 评审用薄宿主委派协议（ADR-0034）：主机做确定性准备与核验，结论由当前会话模型产出。

1. `loopx-flow review <pr> --prepare`：预审准入 + 原生 packet + 只读工作包 `.loopx/tmp/review-pr<pr>-<head10>/`（packet/diff/diff-index/evidence/gate-projection/prior-findings）；`review_action_kind=null` 秒退，被阻断按违规修复。
2. 当前会话按 `review_template` 写五段（动机/改动思路/具体改动/对主干的风险/我的整体评价），满足字数下限；首行 `Reviewer: model_agent · model=<m> · provider=<p> · source=self_reported`，另写 `Reviewed head: <oid>` 与 `English verdict: APPROVE|REQUEST_CHANGES`，产出 `draft-result.json`。
3. `loopx-flow review <pr> --submit <draft.json>`：归一化 → 本地预检 → 原生 `check-result` → HEAD 零漂移 → 幂等发布 → Readback。失败保留工作包，按 `missing_or_invalid_keys`/`errors` 修复后重提；`--dry-run` 仅限 `--submit`；`--json` 输出结构化结果。

边界：`--prepare`/`--submit` 与 `--summary` 互斥；旧的 `--async`/`--status`/`--resume` 已退役并以退出码 2 拒绝（改用 `--prepare`/`--submit` 或同步 `review`）；`--receipt-file` 仅采信 `.loopx/state/` 内未被 git 跟踪的收据；`--allow-unverified-gates` 不豁免 stale/failed。

禁止嵌套模型子进程：Agent 会话内严禁启动 `codex`/`claude` 子进程评审——不调用 `authentic-review.js`/`review <pr>`；旧异步参数已退役，结论由当前会话模型直接产出，再用 `--submit` 交主机核验。
