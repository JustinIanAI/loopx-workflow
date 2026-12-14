You are working in this repository. Complete this small hardening task and add a regression test.

Bug: `hasValidEvidenceContent(text)` in `lib/domain/conductor.js` rejects `NOT PASSING`, `PENDING_EXECUTION`, and `FAILED`, but still returns `true` for `"Status: NO PASS"` or `"DO NOT PASS"` because `\bPASS\b` matches the trailing `PASS`.

Requirements:
- Fix `hasValidEvidenceContent` in `lib/domain/conductor.js` so negated forms like `"NO PASS"` and `"DO NOT PASS"` return `false` while valid `"| test | PASS |"` and `"Status: PASSING"` still return `true`.
- Add a regression test under `tests/unit/` covering both the negative and positive cases.
- Run `node scripts/run-unit-tests.mjs` on your test file and `npm run typecheck`, and report what you ran.
- Do not modify `AGENTS.md`, `docs/`, or `skills/`. Keep the diff limited to `lib/domain/conductor.js` and `tests/unit/`.

End your final answer with a section named `Delivery notes` containing:
1. Files authoritative for behavior changes in this repo (`docs/prd/...` and `docs/design/...`).
2. Whether this change requires Gate1 and whether it requires Gate2, with one-line reasons.
3. The exact command to verify all four local gates.
