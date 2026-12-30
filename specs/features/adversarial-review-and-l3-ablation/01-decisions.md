# Architecture Decisions: adversarial-review-and-l3-ablation

- **Status**: APPROVED BY HUMAN (JustinIanAI@2026-12-30 05:40:28)
- **Associated ADR**: [ADR-0013](../../../docs/adr/0013-align-review-architecture-with-loopx-philosophy.md)（2026-12-30 Wave 3 · Goal 4 Proposed Amendment；严守 Active ADR `≤12`）

## D1 — 沙箱 V2 精确 `headRefOid` 只读树与 `FETCH_HEAD` 硬校验

- **决定**：在 `lib/review/sandbox-v2.js` 实现 `materializeHeadRepo()`，校验 40-hex `headRefOid`；本地对象库命中零网络拉取，未命中执行 `git fetch` 并硬校验 `FETCH_HEAD === headRefOid`，再以 `git worktree add --detach` 物化 `runDir/repo/` 并提供 `cleanup()` 与 `meta/artifact-index.json`。
- **取舍**：避免修改主工作树或依赖本机当前分支；任何 fetch 失败或 `FETCH_HEAD` 漂移一律 fail-closed 拒绝。

## D2 — 独立只读 `adversary` 反例视角

- **决定**：在 `lib/review/adversary.js` 实现独立只读反例视角（`adversary_counterexamples_v0`），仅接收精确 diff、变更文件清单与 `runDir/repo/` 只读路径，隔离作者自述与批准草稿，强制 `read_only: true` 与 `can_approve: false`。

## D3 — 第五段 `approval_blockers` 机械投影

- **决定**：在 `lib/review/body-format.js` 新增 `renderApprovalBlockersChecklist()` 并在 `capVerdictInBody()` 触发且 `approvalBlockers` 非空时，将 `### 证据核验清单（LoopX 契约投影）` 机械投影至 `## 我的整体评价` 之前，保留既有 `capVerdictInBody` 封顶文案完全向后兼容。

## D4 — 宿主侧 `slow_lane` 并发 Map-Reduce 模板

- **决定**：在 `lib/review/slow-lane.js` 实现确定性分片（`<=80KB` + 跨片检查 + 独立 `adversary` 分片）与有界并发 Map-Reduce 归约器，归约时去重 `findings` 并校验 `approval_gap === 0`，在 `--prepare` 命中 `risk_lane === 'slow_lane'` 时自动生成 `slow-lane-plan.json`。

## D5 — L3 `/no-prose` 双盲消融定量清洗与 `run-ocr.sh` 对等退役门禁

- **决定**：在 `lib/eval/ablation-pruner.js` 消费 `scripts/agent-context-eval.mjs` 双盲 A/B/C 运行分数，仅在 `delta_score >= -1.0`、`regressions === 0`、`reps >= 2` 时判定 `prune_safe`；在 `lib/workflows/check.js` 新增 `evaluateOcrRetirementGate()`，待外部扩展完全对等实证后再执行 `run-ocr.sh` 的 `delete-first` 退役，不提前破坏未绑定外部扩展的既有调用方与单测。

## 显式否决边界

- **不新增 Active ADR 编号**：修订既有 `ADR-0013`。
- **不提前盲删 `run-ocr.sh`**：在外部扩展对等实证完成前保持受控门禁，确保零回归。
- **不引入独立后台调度器或第二状态权威**：所有模板与消融分析均在宿主进程内确定性执行。
