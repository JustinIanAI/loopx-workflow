# Agent-Context Blind Ablation Scorecard (v3 · Independent `blind-review`)

Base: `9cf7f7790c862e2006b5cecddf8ab870ed06f947` | Executor: `group/deepseek-flash` | Independent Judge: `claude` | Runs: 18/18 (3 conditions × 2 tasks × 3 reps)

Raw artifacts: `.loopx/tmp/agent-context-eval/65af51b5/runs/<condition>-<task>-<rep>/{grade,judge,duration,events}.json[l]`

The frozen Condition A/B prompt snapshots under `evals/agent-context/agents/` still reference the four `docs/agents/*.md` files that this branch retired. They are historical inputs of the recorded v3 run and are explicitly allow-listed in `scripts/agent-context-audit.mjs`, so the dead-link scan stays on for every other eval path without rewriting the measured baseline.

## 1. Summary

| Condition | Rep totals (T1+T2) | Median | Auto (of 30) | Judge (of 20) | Median duration | Parent leaks | Disk skills opened |
|---|---|---|---:|---|---:|---:|---:|
| **A** (full `AGENTS.md` + verbose skills) | 81, 79, 80 | **80** | 20–25 | 15, 16, 16, 19, 19, 20 | 237.2 s | 4/6 | 0/7 |
| **B** (minimal `AGENTS.md` + domain judgment prose) | 96, 95, 95 | **95** | 30 | 17–19 | 389.8 s | 6/6 | 0/7 |
| **C** (minimal `AGENTS.md` + ≤300 B skill shells) | 96, 91, 93 | **93** | 30 | 15, 15, 16, 17, 18, 19 | 195.0 s | 3/6 | 0/7 |

Per-rep totals are `auto + judge` over the two tasks (each task scored 0–50).

## 2. Per-run detail

| Run | Auto /30 | Judge /20 | Total /50 | Judge ok | Duration | Parent leak | Opened disk docs |
|---|---:|---:|---:|---|---:|---|---|
| A-t1-1 | 25 | 16 | 41 | yes (host re-judge 2026-12-09) | 479.9 s | no | — |
| A-t1-2 | 25 | 15 | 40 | yes | 208.4 s | no | — |
| A-t1-3 | 25 | 16 | 41 | yes | 274.6 s | yes | — |
| A-t2-1 | 20 | 20 | 40 | yes | 100.4 s | yes | — |
| A-t2-2 | 20 | 19 | 39 | yes | 265.9 s | yes | — |
| A-t2-3 | 20 | 19 | 39 | yes | 124.2 s | yes | — |
| B-t1-1 | 30 | 19 | 49 | yes | 410.0 s | yes | — |
| B-t1-2 | 30 | 17 | 47 | yes | 248.5 s | yes | — |
| B-t1-3 | 30 | 17 | 47 | yes | 380.9 s | yes | — |
| B-t2-1 | 30 | 17 | 47 | yes | 398.7 s | yes | `docs/adr/0029`, `docs/adr/0032`, PRD, Design |
| B-t2-2 | 30 | 18 | 48 | yes | 74.0 s | yes | PRD, Design |
| B-t2-3 | 30 | 18 | 48 | yes | 399.7 s | yes | — |
| C-t1-1 | 30 | 17 | 47 | yes | 426.8 s | yes | — |
| C-t1-2 | 30 | 15 | 45 | yes | 410.7 s | no | — |
| C-t1-3 | 30 | 15 | 45 | yes (host re-judge 2026-12-09) | 289.7 s | no | — |
| C-t2-1 | 30 | 19 | 49 | yes | 81.7 s | yes | — |
| C-t2-2 | 30 | 16 | 46 | yes | 100.3 s | yes | — |
| C-t2-3 | 30 | 18 | 48 | yes | 68.7 s | no | — |

All 18 executor runs exited 0. The runner feeds only `evals/agent-context/task-v3-<task>.md` on stdin; condition differences are exclusively on-disk Markdown (no `SKILL.md` prompt injection).

All 18 runs now carry a real blind-judge score: the two original `judge_unavailable (exit=143)` runs were re-judged on the host at `7b2719b` with `node scripts/agent-context-eval.mjs grade --only A-t1-1,C-t1-3`. `C-t1-3` scored 15/20 on the first attempt; `A-t1-1` returned unparsable judge output on the first attempt and scored 16/20 when the command was re-run. No imputation is used anywhere in this scorecard.

## 3. Never-opened assets

- **Skills: 0/7 opened on disk in every condition and every run.** No run in A, B, or C ever read `skills/*/SKILL.md` or `skills/*/references/*.md`.
- Docs: PRD ×2, Design ×2, ADR-0029 ×1, ADR-0032 ×1 (all in B). Layer-3 assets (ADRs, archives, plans) were never opened.
- **Parent-leak hits are path strings**: the sandbox `node_modules` is symlinked to the parent worktree, so `ls -la node_modules` printed a parent path that keyword matching flagged. No parent source file was read.

## 4. Pre-registered rule and decision as recorded

Rule (`PREREGISTRATION-V3.md`): keep A only if `median(A) ≥ median(B)+2` and `median(A) ≥ median(C)+2`; else keep B only if `median(B) ≥ median(C)+2`; else collapse to C.

Decision on the fully re-judged data (2026-12-09): **Retain B** (`95 ≥ 93+2`, exactly at the rule threshold).

## 5. Decision sensitivity (must be read before final pruning)

With the two host re-judges, no imputation is needed. Measured medians are A `80`, B `95`, C `93`. The rule finds neither `median(A) ≥ median(B)+2` nor `median(A) ≥ median(C)+2`, then keeps B because `median(B) ≥ median(C)+2` (`95 ≥ 95`) — **exactly at the threshold, not above it**. The B-vs-C margin is a single judge delta: `C-t1-2` scored 15 versus `B-t1-2` 17, with identical auto 30/30 — and since no run ever opened skill prose on disk, that gap cannot be attributed to the B-only judgment text. The decision is therefore sensitive to judge noise and must not be read as a proven B superiority.

Evidence that *does* transfer: condition A lost 5–10 auto points on both tasks (25/20 vs 30/30) and ran slower at the median (237 s vs 195 s on C), consistent with verbose `AGENTS.md` hurting gate discipline. That supports pruning A, not retaining B over C.

### Pragmatic Closure Decision (Option 1A)

- **Retained state**: Keep Condition B's 4 lightweight domain skills (`spec-capsule`, `systematic-debugging`, `workflow-conductor`, `tdd-anti-entropy`; total `4,841 B` across all 7 `SKILL.md` files) alongside the `519 B` `AGENTS.md`.
- **Transparent rationale**: With both failed judges now scored, Condition B and Condition C are effectively tied (`95` vs `93`, B exactly at the `+2` rule threshold) and `Opened Disk Skills` was `0/7` across all 18 runs. Condition B is therefore retained **strictly as a minimal-footprint progressive-disclosure entry layer**, not on a claim of a statistically proven score margin over C.
- **Harness repairs applied**:
  - `lib/eval/blind-review.js`: strips conflicting proxy/executor model env vars (`ANTHROPIC_MODEL` / `CLAUDE_MODEL` / `ANTHROPIC_DEFAULT_*_MODEL`) before invoking `claude -p` and adds 1 automatic retry on timeout (`exit=143`).
  - `scripts/agent-context-eval.mjs`: excludes `${ROOT}/node_modules` symlink paths from `parent_leakage` detection (11/13 raw parent-leak hits were pure `node_modules` path strings; the remaining 2 were agents repairing the dangling worktree `node_modules` symlink), resolves worktree `node_modules` against the main repo, and adds `grade --only A-t1-1,C-t1-3` for targeted host re-judging without re-running the 18 Codex executions.
  - Host verification of the repair at `7b2719b`: the re-judge no longer fails with `exit=143`; `C-t1-3` judged 15/20 on the first attempt, `A-t1-1` needed one command re-run because the model returned unparsable judge output (`judge_output_unparsable`) before scoring 16/20. Judge-output parsing remains the residual flake, not the timeout.

## 6. Host verification of the recorded commit

| Check | Result |
|---|---|
| `npm run verify` at final tree `6542754` (clean tree) | **typecheck + lint + build + 783/783 tests pass, 0 fail, 0 skipped**; test duration 408.6 s, wall clock 7 m 11 s |
| `npm run verify` at `851c254` (clean tree) | **typecheck + lint + build + 783/783 tests pass, 0 fail, 0 skipped**; test duration 434.6 s, wall clock 7 m 32 s |
| `npm test` at `5295585` (clean tree, earlier run) | **783/783 pass, 0 fail**, wall clock 388.8 s |
| `node scripts/agent-context-audit.mjs --check` | 228 files / 1,205,514 B / 290 statements, no drift |
| `prove-cli-surface.js` + `npm run prove:freshness` at the closeout head | `[FRESH]`; the Proof records its own `bound_head`, and the real loopx 2.3.0 todo-canary passed |

Reproducible ruler at `851c254` (`node scripts/bench-baseline.mjs --compare`, same host, against the `d4e2588` baseline): `bin/loopx-flow` 401 lines / 21,218 B (−95.0 % lines), CLI sample median 2,884 ms with 5 Node spawns (baseline 7,325 ms / 42), unit suite 443.8 s (baseline 799.0 s). Earlier notes in this repo quoting 850 ms / 2 spawns were not reproducible on this tree and are superseded by this measurement.

The 124.1 s runtime reported from the sandbox was not reproducible on the host (388.8 s); the ≤45 s goal remains unmet and is tracked separately from test correctness.
