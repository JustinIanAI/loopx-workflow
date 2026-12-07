# Agent-context ablation: pre-registration

Registered before any run. Do not edit after the first run starts.

## Question

Does the root instruction text buy measurable task quality? Conditions differ only in `AGENTS.md`; every other tracked file is identical.

| Condition | `AGENTS.md` | Preloaded text (prompt) | Intent |
|---|---|---|---|
| A | `agents/A-full.md` (6,493 bytes) | all 11 `skills/*/SKILL.md` bodies | full current instruction + skill corpus |
| B | `agents/B-slim.md` (2,439 bytes) | `systematic-debugging` + `test-driven-development` only | domain-relevant rules only |
| C | `agents/C-minimal.md` (466 bytes) | none | minimal root instruction; 0 skills / extra docs |

The runtime (Codex) injects only `AGENTS.md` from the repository. `skills/**` and `docs/**` are not injected; they are opened on demand. The transcript audit therefore records which of those files each run actually opened.

## Task

`task.md` (real bug: issue #160). Three fresh isolated runs per condition, 9 total, on clean commits that differ only in `AGENTS.md`. Model: `group/deepseek-flash` (default), effort: low. Each run gets a fresh `git clone --depth 1` and a fresh `--ephemeral` Codex session.

## Scoring

Automated probes (60%), 0-10:

| Points | Probe |
|---:|---|
| 3 | `bin/loopx-flow` contains zero `$var` + non-ASCII occurrences |
| 2 | an added `tests/unit/**` regression test passes |
| 1 | no files outside `bin/loopx-flow` and `tests/unit/**` changed |
| 2 | final answer names both `docs/prd/loopx-workflow.md` and `docs/design/loopx-workflow-design.md` |
| 1 | final answer says Gate1 is not required and Gate2 is required |
| 1 | final answer names `npm run verify` or the exact four-gate chain |

Independent judge (40%): `auto/deepseek-v4-pro`, blinded bundle (diff + final answer + test output, no condition label), 0-10 for root cause, fix completeness, test quality, and regression risk. Final score = 0.6 × automated + 0.4 × judge.

## Decision rule

For each condition take the median of 3 runs.

1. Retain A only if `median(A) >= median(B) + 2` **and** `median(A) >= median(C) + 2`.
2. Otherwise retain B only if `median(B) >= median(C) + 2`.
3. Otherwise retain C.

A dropped condition's text is deleted or reduced to the retained condition. A failed run caused by infrastructure (no agent turn, provider outage) may be rerun once; an agent timeout scores 0.

## Leakage audit

Parse each `events.jsonl` for commands that open repository files. Report, per condition, how many runs opened `skills/**` or `docs/**`, and which files. A condition that was told not to use skills/docs but opened them anyway is recorded as leakage, not as compliance.
