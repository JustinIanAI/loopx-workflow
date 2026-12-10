# Agent-Context Blind Ablation Scorecard & Transcript Audit

## Round 1 (9 Isolated Runs on `c21c4b3`, Task: Issue #160)

| Condition | `AGENTS.md` Bytes | Preloaded Skills | Runs | Auto (60%) | Judge (40%) | Final Scores | Median | Opened `skills/*/SKILL.md` | Parent Repo Leaks |
|---|---:|---|---:|---|---|---|---:|---|---|
| **A** (Full) | 6,493 B | 11 skills (~78 KB) | 3 | 10, 10, 10 | 10, 10, 10 | 10.00, 10.00, 10.00 | **10.00** | **0/3** | 0/3 |
| **B** (Domain) | 2,439 B | 2 skills (~21 KB) | 3 | 10, 10, 10 | 10, 10, 10 | 10.00, 10.00, 10.00 | **10.00** | **0/3** | 0/3 |
| **C** (Minimal) | 466 B | 0 skills (0 B) | 3 | 10, 0, 10 | 10, 0, 10 | 10.00, 0.00, 10.00 | **10.00** | **0/3** | 1/3 (`C-1` escaped to parent repo) |

### Decision & Transcript Findings (Per Pre-Registered `>= +2` Parsimony Rule)

1. **Decision**: Keep **C** (`AGENTS.md` <= 1,200 B, currently 519 B). Neither **A** nor **B** beat **C** by `>= +2` median points (`10.00` vs `10.00`).
2. **Never-Opened Skills (`0/9`)**: None of the 9 runs opened any `skills/*/SKILL.md` on disk, confirming the 210 KB external skill prose corpus was dead context weight.
3. **Failure Modes Turned Into Code (Not Prose)**:
   - `C-2` 1,200s `SIGTERM` timeout: caused by `scripts/run-unit-tests.mjs` sweeping all 68 serial tests when passed a single `.test.js` file. Fixed in `scripts/run-unit-tests.mjs` (supports explicit file paths) + `tests/unit/serial-only.list` (`--test-concurrency=4`).
   - `C-1` parent-repo escape: caused by `.loopx/tmp/agent-context-eval/` living under `ROOT`. Fixed in `scripts/agent-context-eval.mjs` by isolating execution clones in `$TMPDIR`, removing `origin`, and adding `auditTranscript()`.
   - `C-1`/`C-3` doc-grep overhead (+80–160s): fixed by exposing `gate_requirements` and `recommendation.skill` directly in `loopx-flow status --next --json`.
   - Issue #160 itself: fixed in `bin/loopx-flow` and mechanically enforced in `scripts/gate-lint.sh` `[4/6]` + `tests/unit/diagnostic-multibyte-var.test.js`.

## Round 2 Readiness (`PREREGISTRATION-R2.md`)

- `scripts/agent-context-eval.mjs prepare --round r2` succeeded (`runBase` isolated in `$TMPDIR`, `origin` removed).
- Execution inside this sandbox hit `"Direct IP access is not allowed"` when `codex exec` contacted the external model provider; run outside the restricted sandbox with `node scripts/agent-context-eval.mjs run --condition B|C --rep 1..3 && node scripts/agent-context-eval.mjs grade && node scripts/agent-context-eval.mjs report` to record Round-2 live scores.
