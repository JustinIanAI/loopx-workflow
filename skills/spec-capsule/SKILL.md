---
name: spec-capsule
description: "Author self-contained feature capsule specs (01-decisions, 02-prd, 03-stories, 04-contract) before Gate1 freeze. Use when clarifying requirements, stress-testing assumptions, slicing stories, or locking AC/write-scope contracts."
---

# Spec Capsule (01–04 Pre-Gate1 Judgment)

1. **Eliminate Ambiguity (`01-decisions.md`)**: Resolve open design questions from first principles before writing code. Link relevant `docs/adr/NNNN-*.md` records; never silently override an Accepted ADR.
2. **Product Boundary (`02-prd.md`)**: Reference existing `REQ-*` IDs in `docs/prd/loopx-workflow.md` (`ADR-0001`). Do not duplicate full product PRDs inside feature capsules; stress-test load-bearing assumptions with falsification criteria and cheapest tests.
3. **Traceable Slicing (`03-stories.md` → `04-contract.md`)**: Map every Requirement/Story to observable AC rows, explicit `Allowed Write Scope`, verification commands, and `loopx-flow todo plan <feature>`.
4. **Gate1 Freeze**: Stop and hand off to human `loopx-flow approve contract <feature>` (`REQ-CHECKPOINT-1`).
