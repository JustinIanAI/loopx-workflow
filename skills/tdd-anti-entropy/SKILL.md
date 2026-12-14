---
name: tdd-anti-entropy
description: "Test-driven implementation with node:test, createHermeticRepo(), and delete-first anti-entropy cleanup under todo claim leases. Use when implementing features, refactoring, or retiring obsolete code."
---

# TDD & Anti-Entropy Execution

1. **Lease First**: Claim the assigned Todo via `loopx-flow todo claim` before editing code (`REQ-LEASE-1`).
2. **Red → Green → Refactor**: Write a failing `node:test` case first. Isolate any branch/config/registry/Goal mutation with `createHermeticRepo()` (`tests/unit/helpers/hermetic-repo.js`); write temp files only under `.loopx/tmp/` (`LOOPX_TMP_DIR`).
3. **Delete-First Anti-Entropy**: When replacing logic or fixing structural bugs, delete obsolete paths instead of layering fallback shims. Extract shared pure helpers into `lib/domain/*` (zero I/O) and `lib/infra/*`.
4. **Hard Gates**: Run `npm run verify` (`typecheck`, `lint`, `build`, `test`) before `loopx-flow check`.
