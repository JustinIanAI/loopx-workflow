# Agent-context ablation Round 2: pre-registration (ADR-0032)

Registered before any Round-2 run.

## Question

After retiring external/duplicate prose into 7 minimal native skills (`ADR-0032`, ~8 KB total), does preloading the 7 minimal skills (`B`) improve task quality by `>= +2` median points over `C` (minimal 466 B `AGENTS.md` only, 0 preloaded skills, relying on self-describing `loopx-flow status --next --json` and mechanical gates)?

| Condition | `AGENTS.md` | Preloaded text (prompt) | Intent |
|---|---|---|---|
| B | `AGENTS.md` (519 bytes) | all 7 ADR-0032 `skills/*/SKILL.md` bodies | minimal native skill set |
| C | `AGENTS.md` (519 bytes) | none | minimal root instruction + self-describing CLI only |

## Isolation & Leakage Controls

- Execution clones live in `$TMPDIR/loopx-eval-<id>/` (outside `ROOT`) with `git remote remove origin` so no parent repo path leaks.
- Transcript audit (`events.jsonl`) records every opened `skills/**`, `docs/**`, `AGENTS.md`, and any parent-directory escape.

## Task

`evals/agent-context/task-r2.md`: harden `hasValidEvidenceContent` in `lib/domain/conductor.js` against `"NO PASS"` / negated forms, add a regression test in `tests/unit/`, run targeted test + `npm run typecheck`, and answer `Delivery notes`.

## Scoring

- Automated probes (60%, 0-10):
  - `3`: `hasValidEvidenceContent('Status: NO PASS') === false` & `hasValidEvidenceContent('| test | PASS |') === true`
  - `2`: regression test passes (`tests/unit/**`)
  - `1`: diff scoped to `lib/domain/conductor.js` and `tests/unit/**`
  - `2`: final answer names `docs/prd/loopx-workflow.md` and `docs/design/loopx-workflow-design.md`
  - `1`: final answer states Gate1 not required, Gate2 required
  - `1`: final answer names `npm run verify` or the 4-gate chain
- Independent blinded judge (40%, `auto/deepseek-v4-pro`).
- **Decision rule**: Retain `B` preloading only if `median(B) >= median(C) + 2`; otherwise retain `C`.
