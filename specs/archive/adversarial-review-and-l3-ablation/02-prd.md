# Lean PRD: adversarial-review-and-l3-ablation

- **LoopX Goal**: `adversarial-review-and-l3-ablation-goal`
- **产品需求锚点**: `REQ-REVIEW-8`（新增）、`REQ-REVIEW-2`、`REQ-REVIEW-7`、`REQ-SLIMMING-1`
- **关联 ADR**: [ADR-0013](../../../docs/adr/0013-align-review-architecture-with-loopx-philosophy.md)（Goal 4 Amendment）

## 1. 背景与现状查证

1. **沙箱 V2 未落地**：`docs/prd/loopx-workflow.md` `REQ-REVIEW-2` 已明确指出 `runDir/repo/` 精确 head 检出仍未实现；审查工作包目前仅落盘 `pr.diff` 等单文件，尚无隔离只读 `runDir/repo/` 与 `meta/artifact-index.json`。
2. **缺乏独立 `adversary` 反例视角与第五段 `approval_blockers` 核验清单**：`capVerdictInBody` 仅追加一行封顶说明，尚未将 `approval_blockers` 机械投影为 `### 证据核验清单（LoopX 契约投影）`。
3. **缺少 `slow_lane` 并发 Map-Reduce 模板、L3 双盲消融定量分析器与 `run-ocr.sh` 对等退役门禁**：`scripts/agent-context-eval.mjs` 能产出双盲运行数据但缺少定量裁剪判定；`lib/workflows/check.js` 仍直接调用 `run-ocr.sh` 缺少外部扩展对等退役门禁。

## 2. 目标与可观测结果

1. **S1**：落地 `lib/review/sandbox-v2.js`、`lib/review/adversary.js` 与 `lib/review/body-format.js` 第五段 `approval_blockers` 机械投影。
2. **S2**：落地 `lib/review/slow-lane.js`、`lib/eval/ablation-pruner.js`（接入 `scripts/agent-context-eval.mjs`）与 `lib/workflows/check.js` `evaluateOcrRetirementGate()`。

## 3. 承重假设证伪矩阵

| 假设 | 证伪测试（反例） | 预期结果 |
|---|---|---|
| 远端 `FETCH_HEAD` 被篡改或与 `headRefOid` 不一致时绝不放行 | 构造 `FETCH_HEAD !== headRefOid` 或非法 SHA 输入 | `materializeHeadRepo` 返回 `ok: false`（`FETCH_HEAD_MISMATCH` / `SANDBOX_INVALID_HEAD_OID`）且零残留 |
| `adversary` 反例视角不可自批或污染文件 | 喂入试图 `APPROVE` 或非只读标记的输入 | `read_only === true`、`can_approve === false`，非法结构 fail-closed 拒绝 |
| 封顶报告在页面透明展示所有 `approval_blockers` | 传入多条 `approval_blockers` 调用 `capVerdictInBody` | 输出包含 `### 证据核验清单（LoopX 契约投影）` 且位于 `## 我的整体评价` 之前 |
| `slow_lane` 任一分片失败或有未覆盖单元时不可静默通过 | 注入某分片异常或 `approval_gap > 0` | `runSlowLaneMapReduce` fail-closed 阻断 |
| L3 消融不得在回归或样本不足时误判可删 | 注入 `delta_score = -5` 或 `reps = 1` 或 `regressions = 1` | `evaluateAblationReport` 判 `keep_required` / `insufficient_evidence`，绝不判 `prune_safe` |
| 外部扩展未对等前不得退役 `run-ocr.sh` | 传入未绑定或 `parity_verified: false` 回执 | `evaluateOcrRetirementGate` 返回 `retire_ready: false`，保留旧轨不破坏调用方 |
