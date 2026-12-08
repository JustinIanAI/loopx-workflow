---
name: code-review
description: "Review changes for actionable cross-boundary defects. Anchor on invariants across caller/callee boundaries, refute false positives before reporting, and emit LoopX 2.4.2 compliant review packets."
---

# Code Review

1. **Cross-Boundary Refutation**: Focus on correctness, authorization invariants, fail-closed paths, and state-machine transitions across module/CLI boundaries. Verify every candidate defect against actual code paths before reporting.
2. **LoopX 2.4.2 Contract (`REQ-REVIEW-1/2`)**:
   - Use LoopX `pr-review` 5-section template (`动机`, `改动思路`, `具体改动` with `### 关键代码讲解`, `对主干的风险`, `我的整体评价`).
   - `Reviewer:` line must contain only `model`, `provider`, `source`, and optional `reasoning_effort`; publish `Reviewed head: <oid>` on its own line.
   - Same-head `gate-results` receipts are projected without re-running the test suite (`ADR-0031`).
3. **Carryover & Rounds (`REQ-REVIEW-3/4`)**: Adjudicate prior P0–P2 findings explicitly (`fixed`/`declined`/`deferred`); after `max_rounds`, close via `loopx-flow review <pr> --summary --goal-id <gid>`.
