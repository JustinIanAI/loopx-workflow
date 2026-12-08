# Agent-Facing Text Inventory & 3-Bucket Audit

Generated on `main@6ae93c6` + `codex/agent-context-audit` baseline. Total active agent-facing Markdown: **40 files, 230,396 bytes** (plus `skills/verification-harness/LICENSE` 1,073 bytes & `skills/systematic-debugging/condition-based-waiting-example.ts` 3,477 bytes).

## Summary by Bucket

1. **Bucket 1 — Duplicates code/types/upstream/external templates (Delete directly)**:
   - `skills/verification-harness/upstream/pstack-r0/**` (6 MD files, **20,468 B**) + `skills/verification-harness/LICENSE` (1,073 B): third-party upstream snapshot already superseded by `prove-cli-surface.js` & `prove-freshness.js` VerifyTree L1.
   - `skills/systematic-debugging/{root-cause-claim-contract,advanced-debugging-governance,root-cause-tracing,defense-in-depth,condition-based-waiting,feedback-loop-construction}.md` + `condition-based-waiting-example.ts` (**42,585 B**): Aegis-era external sub-files containing non-existent references and `TDD Mode: off` contradiction.
   - `skills/create-prd/SKILL.md`, `skills/user-stories/SKILL.md`, `skills/prioritize-features/SKILL.md`, `skills/strategy-red-team/SKILL.md`, `skills/design-grill/SKILL.md` (**19,422 B**): generic PM templates (Figma/e-commerce/RICE/Kano) unaligned with `specs/features/<feature>/01~04`.
   - `skills/test-driven-development/testing-anti-patterns.md` (**8,251 B**): TypeScript/Jest mock prose unaligned with `node:test` + `createHermeticRepo()`.
2. **Bucket 2 — Mechanically enforceable (Sink to code/typecheck/lint/CLI self-description/tests, then delete prose)**:
   - Temp artifact & worktree isolation rules (`docs/agents/temp-artifacts.md` 833 B, `skills/tdd-anti-entropy`): enforced by `scripts/gate-lint.sh` `[4/6]` & `[5/6]`, `tests/unit/issues/issue-8.test.js`, `hermetic.assertRealProjectUnchanged`.
   - Gate1/Gate2 stage admission & command routing (`AGENTS.md` / `skills/README.md` / `docs/agents/issue-tracker.md` 5,135 B / `docs/agents/triage-labels.md` 1,057 B): enforced by `bin/loopx-flow status --next --json`, `lib/domain/conductor.js`, `scripts/agent-context-audit.mjs --check`, `scripts/arch-guard.js`, and `scripts/gate-lint.sh`.
   - LoopX 2.4.2 `Reviewer:` 4-key contract, `Reviewed head:`, `VerifyTree L1`, login case-insensitivity, code-fence stripping, orphan-branch `cmd_merge` blocking, `$var` multibyte check: enforced by `lib/domain/*`, `lib/pr/body-generator.js`, `scripts/prove-freshness.js`, `tests/unit/invariants-property.test.js`.
3. **Bucket 3 — Irreducible judgment (Candidate minimal native skills, gated by blind A/B/C ablation)**:
   - Minimal root router `AGENTS.md` (<= 600 B).
   - `workflow-conductor` (`#45`), `spec-capsule`, `tdd-anti-entropy`, `systematic-debugging`, `verification-harness`, `code-review`, `open-code-review` (total candidate prose <= 35 KB; only retained if ablation proves `>= +2` median score over smaller text set).

## Complete File Inventory (40 Active Agent-Facing Markdown Files)

| File | Bytes | Lines | Normative Lines | Load Mode | Bucket | Disposition |
|---|---:|---:|---:|---|---|---|
| `skills/verification-harness/SKILL.md` | 17,498 | 218 | 19 | on-demand | Bucket 2+3 | Slim to <= 5 KB judgment; sink rules to `prove-freshness.js` |
| `skills/code-review/SKILL.md` | 17,275 | 283 | 18 | on-demand | Bucket 1+2+3 | Remove `/pm-ai-shipping` & schema prose; slim to <= 5 KB |
| `skills/systematic-debugging/root-cause-claim-contract.md` | 14,371 | 304 | 17 | on-demand | Bucket 1 | Delete (Aegis external artifact) |
| `skills/verification-harness/references/loopx-adaptation.md` | 12,516 | 111 | 11 | on-demand | Bucket 2 | Sink invariants to tests/VerifyTree; delete redundant prose |
| `skills/anti-entropy-governance/SKILL.md` | 12,412 | 364 | 4 | on-demand | Bucket 1+3 | Merge minimal delete-first judgment into `tdd-anti-entropy`; retire |
| `skills/systematic-debugging/SKILL.md` | 11,267 | 203 | 9 | on-demand | Bucket 1+3 | Rewrite in-place <= 3 KB; fix `TDD Mode: off` contradiction |
| `skills/verification-harness/features/cli-surface.md` | 10,348 | 43 | 10 | on-demand | Bucket 2 | Keep/compact machine-consumed feature map referenced by Proof |
| `skills/test-driven-development/SKILL.md` | 9,867 | 372 | 5 | on-demand | Bucket 1+3 | Replace Jest prose with `tdd-anti-entropy` <= 4 KB; retire |
| `skills/code-review/references/correctness-taxonomy.md` | 8,765 | 145 | 8 | on-demand | Bucket 3 | Compact or fold high-signal boundary checklist; test in ablation |
| `skills/systematic-debugging/advanced-debugging-governance.md` | 8,438 | 199 | 3 | on-demand | Bucket 1 | Delete (Aegis external artifact) |
| `skills/test-driven-development/testing-anti-patterns.md` | 8,251 | 300 | 3 | on-demand | Bucket 1 | Delete (Jest/TS mock prose) |
| `README.md` | 8,044 | 136 | 0 | on-demand | Bucket 2+3 | Human/repo entry guide (keep concise, zero drift via audit) |
| `skills/create-prd/SKILL.md` | 7,143 | 98 | 4 | on-demand | Bucket 1 | Merge capsule rules into `spec-capsule`; retire |
| `skills/verification-harness/upstream/pstack-r0/create-verification-skill/SKILL.md` | 6,533 | 45 | 6 | on-demand | Bucket 1 | Delete upstream snapshot |
| `skills/systematic-debugging/root-cause-tracing.md` | 6,160 | 180 | 0 | on-demand | Bucket 1 | Delete (Aegis external artifact) |
| `docs/QUICKSTART.md` | 5,293 | 110 | 1 | on-demand | Bucket 2+3 | Human quickstart (keep concise, zero drift via audit) |
| `docs/agents/issue-tracker.md` | 5,135 | 51 | 0 | on-demand | Bucket 2 | Slim to minimal `gh` / `loopx-flow issue` pointer |
| `skills/README.md` | 5,129 | 60 | 0 | on-demand | Bucket 2 | Slim to canonical skill index checked by `agent-context-audit.mjs` |
| `skills/verification-harness/upstream/pstack-r0/maintain-verification-skill/SKILL.md` | 4,922 | 40 | 2 | on-demand | Bucket 1 | Delete upstream snapshot |
| `skills/strategy-red-team/SKILL.md` | 4,378 | 73 | 1 | on-demand | Bucket 1+3 | Fold steelman/kill-criteria into `spec-capsule`; retire |
| `skills/code-review/references/security-review.md` | 4,278 | 69 | 1 | on-demand | Bucket 1+3 | Fold into `code-review` or delete if unreferenced in ablation |
| `skills/systematic-debugging/defense-in-depth.md` | 4,144 | 131 | 1 | on-demand | Bucket 1 | Delete (Aegis external artifact) |
| `.github/PULL_REQUEST_TEMPLATE.md` | 3,883 | 61 | 0 | on-demand | Bucket 2 | Host PR template |
| `skills/systematic-debugging/condition-based-waiting.md` | 3,516 | 116 | 1 | on-demand | Bucket 1 | Delete (Aegis external artifact) |
| `skills/verification-harness/upstream/pstack-r0/create-verification-skill/references/feature-map-example/search.md` | 3,478 | 46 | 0 | never | Bucket 1 | Delete upstream example |
| `skills/code-review/references/performance-review.md` | 3,074 | 56 | 0 | on-demand | Bucket 1 | Delete or fold into `code-review` |
| `skills/user-stories/SKILL.md` | 2,989 | 75 | 0 | on-demand | Bucket 1 | Fold into `spec-capsule`; retire |
| `skills/verification-harness/upstream/pstack-r0/create-verification-skill/references/feature-map-example/create-note.md` | 2,926 | 40 | 0 | never | Bucket 1 | Delete upstream example |
| `skills/verification-harness/upstream/pstack-r0/create-verification-skill/references/feature-map-example/README.md` | 2,601 | 48 | 1 | never | Bucket 1 | Delete upstream example |
| `skills/prioritize-features/SKILL.md` | 2,506 | 53 | 1 | on-demand | Bucket 1 | Retire (Kano/RICE unaligned) |
| `skills/systematic-debugging/feedback-loop-construction.md` | 2,479 | 50 | 1 | on-demand | Bucket 1 | Delete (Aegis external artifact) |
| `skills/design-grill/SKILL.md` | 2,405 | 37 | 1 | on-demand | Bucket 1+3 | Fold design-grill judgment into `spec-capsule`; retire |
| `skills/verification-harness/features/README.md` | 1,992 | 21 | 2 | on-demand | Bucket 2 | Compact index |
| `skills/open-code-review/SKILL.md` | 1,529 | 34 | 0 | on-demand | Bucket 3 | Keep minimal (~1.2 KB) |
| `.github/ISSUE_TEMPLATE/bug_report.md` | 1,097 | 39 | 0 | on-demand | Bucket 2 | Host issue template |
| `docs/agents/triage-labels.md` | 1,057 | 16 | 0 | on-demand | Bucket 2 | Compact label table |
| `docs/agents/temp-artifacts.md` | 833 | 10 | 0 | on-demand | Bucket 2 | Already slimmed to 10 lines; sink remaining checks |
| `skills/verification-harness/upstream/pstack-r0/principle-prove-it-works/SKILL.md` | 768 | 12 | 1 | on-demand | Bucket 1 | Delete upstream snapshot |
| `.github/ISSUE_TEMPLATE/feature_request.md` | 577 | 22 | 0 | on-demand | Bucket 2 | Host issue template |
| `AGENTS.md` | 519 | 12 | 0 | auto | Bucket 3 | Auto-loaded root router (already validated by Round-1 ablation) |
