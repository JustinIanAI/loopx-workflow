---
name: systematic-debugging
description: "Root-cause debugging for Pipeline B issues and gate failures: isolate reproduction in tests/unit/issues/issue-<id>.test.js (fail first), classify R0/R1/R2 impact, and verify all four gates."
---

# Systematic Debugging (Pipeline B)

1. **Root Cause Before Patch**: Reproduce the failure from real logs/inputs before proposing edits. Never add blind retries or swallow non-zero exits.
2. **Failing-First Repro**: Write a failing regression test under `tests/unit/issues/issue-<id>.test.js` (or `tests/unit/`), verify it fails on unpatched code, then apply the minimal structural fix.
3. **Impact Classification (`REQ-ISSUE-PIPELINE-1`)**:
   - `R0`: pure docs/non-behavioral config only (any code file escalates to `R1`).
   - `R1`: per-issue Goal + repro test + `loopx-flow check --goal-id` receipt + Gate2.
   - `R2`: touches Gate/auth/state-machine/persistence/concurrency/contract — requires regression + rollback evidence (and Accepted ADR if contract changes).
4. **Verify**: Run `npm run verify` before `loopx-flow pr create --issue`.
