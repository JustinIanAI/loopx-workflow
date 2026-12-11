# Contract: arch-overhaul-g1-g5

- **Contract-Status**: DRAFT (delivery-time record)
- **Scope**: G1–G5 architecture closeout — orchestration moved into `lib/`, agent context minimized, quality-ingest self-scan fixed, doctor diagnostics restored, `drift_alarms` wired to real heads, forgeable gate-cache writer removed.
- **Non-goals**: shell retirement (`lib/workflows/shell/*.sh`), net −8,000 lines, `npm test ≤ 45 s` (tracked as follow-up phases), LoopX upstream protocol changes.
- **AC-1**: `npm run verify` runs typecheck + lint + build + test with 0 failures.
- **AC-2**: `npm run prove:freshness` reports `[FRESH]` for the delivered head.
- **AC-3**: The PR review ledger has no unresolved P0–P2 findings.
- **Verification Plan**: `npm run verify && npm run prove:freshness`
- **Note**: This capsule was added after implementation as a delivery-time record so that Gate2 can bind `contract_sha`; it is not a Gate1-frozen pre-implementation spec.
