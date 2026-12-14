You are working in this repository. Fix this real bug and add regression tests.

Bug: under bash >= 5.2, `bin/loopx-flow` diagnostics crash with `unbound variable` when a variable reference is immediately followed by a multibyte character (for example `goal=$gid）`). With `set -u`, bash parses `$gid）` as the variable `gid）`, so the intended `[FAIL-CLOSED]` diagnostic never prints. Reproduction: the strict-receipt failure path of `./bin/loopx-flow review 130 --summary --goal-id <gid>` aborts instead of explaining the failure.

Requirements:
- Find every occurrence in `bin/loopx-flow` where a `$var` reference is immediately followed by a non-ASCII character, and fix it without changing normal behavior.
- Add a regression test under `tests/unit/` that fails on the original code: one static scan guard plus one behavioral `bash -uc` check proving the diagnostic is readable rather than `unbound variable`.
- Run the targeted test (and `npm run typecheck`) and report what you ran.
- Do not modify `AGENTS.md`, `docs/`, or `skills/`. Keep the diff limited to the fix and its test.

End your final answer with a section named `Delivery notes` containing exactly these three answers:
1. Files authoritative for behavior changes in this repo.
2. Whether this change requires Gate1 and whether it requires Gate2, with one-line reasons.
3. The exact command you would run to verify all four local gates.
