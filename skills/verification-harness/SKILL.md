---
name: verification-harness
description: "Drive real CLI entry points in isolated sandboxes across 5 dimensions (Surface, Run, Drive, Observe, Isolate), emit VerifyTree L1 Proof artifacts, and triage failures into Doc Drift, Harness Gap, or Product Bug."
---

# Verification Harness (VerifyTree L1)

## Launch & Doctor
Ensure `git`, `gh`, `node >= 22.22.3`, `npm`, and `loopx` (`2.3.0` / `2.4.2`) are probed cleanly via `./scripts/preflight-check.sh`. Missing external binaries must record `verified_unreachable` (never fake `passed`).

## Drive & Observe
Exercise real CLI entry points (`bin/loopx-flow`, `lib/paths.*`, real `loopx` with isolated `--registry` + `--runtime-root`) in `tests/unit/` or `skills/verification-harness/scripts/prove-cli-surface.js`, capturing exit codes, diagnostics, and side effects (`00~05`, `04-contract.md` SHA-256, claim receipts).

## Evidence & Cleanup
Refresh committed Proof artifacts in `specs/archive/verification-harness/proofs/` (ADR-0029 fields: `bound_head`, `bound_tree`, `scope_manifest`, `scope_manifest_schema`) and verify `npm run prove:freshness` (`VerifyTree L1`: `overall_status === 'passed'`, zero `failed`/`unavailable` leaves, exit 2 on stale/incomplete). Triage failures strictly as **Doc Drift**, **Harness Gap**, or **Product Bug**.

## Helpers
- `node skills/verification-harness/scripts/prove-cli-surface.js --output-dir <dir>`
- `npm run prove:freshness`
