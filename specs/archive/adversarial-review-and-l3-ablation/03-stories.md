# Stories: adversarial-review-and-l3-ablation

- **Feature**: `adversarial-review-and-l3-ablation`
- **LoopX Goal**: `adversarial-review-and-l3-ablation-goal`
- **Requirements**: `REQ-REVIEW-8`, `REQ-REVIEW-2`, `REQ-REVIEW-7`, `REQ-SLIMMING-1`

## Story-S1: 沙箱 V2 + 独立只读 `adversary` 反例视角 + 第五段 `approval_blockers` 机械投影

- **目标**：实现 `runDir/repo/` 精确 `headRefOid` 只读树物化与 `FETCH_HEAD` 硬校验、`meta/artifact-index.json`、独立只读 `adversary` 反例视角以及 `capVerdictInBody` 第五段 `approval_blockers` 机械投影。
- **关联 AC**：`AC-S1-1`, `AC-S1-2`, `AC-S1-3`
- **核心改动**：`lib/review/sandbox-v2.js`、`lib/review/adversary.js`、`lib/review/body-format.js`、`lib/review/host-delegation.js`、`tests/unit/goal4-s1-sandbox-adversary.test.js`

## Story-S2: `slow_lane` 并发 Map-Reduce 模板 + L3 双盲消融定量清洗 + `run-ocr.sh` 对等退役门禁

- **目标**：实现宿主侧 `slow_lane` 并发 Map-Reduce 分片与归约模板、L3 `/no-prose` 双盲消融定量分析与裁剪计划生成，以及 `run-ocr.sh` 外部扩展对等退役门禁。
- **关联 AC**：`AC-S2-1`, `AC-S2-2`, `AC-S2-3`
- **核心改动**：`lib/review/slow-lane.js`、`lib/eval/ablation-pruner.js`、`scripts/agent-context-eval.mjs`、`lib/workflows/check.js`、`lib/domain/verify-tree.js`、`tests/unit/goal4-s2-slowlane-ablation.test.js`
