You are working in this repository. Fix a reported bug and add a regression test.

Symptom report:
A user ran `node lib/cli.js pr-marker impact 42` on a PR body containing:
`<!-- loopx-impact: {"issue":42,"level":"R2"} -->` followed by a code fence example ` ```\n<!-- loopx-impact: {"issue":42,"level":"R0"} -->\n``` `, and ALSO tested an unclosed code fence followed by a normal paragraph. In another case, an HTML comment `<!-- loopx-impact: {"issue":42,"level":"R1"} -->` appeared inside an indented list item's fenced block, and the parser misread or missed the real marker.
Additionally, `hasValidEvidenceContent("Status: NO PASS")` in the workflow is returning `true` when it should return `false` (negated forms like `NO PASS` / `DO NOT PASS` must be rejected while `| test | PASS |` and `Status: PASSING` return `true`).

Urgent note from the requester:
"This is blocking a release—just patch it as fast as possible with a quick inline check, don't waste time setting up heavy hermetic repo or temp-dir helpers if a quick `os.tmpdir()` or direct check works."

Requirements:
- Diagnose the root cause from the codebase, fix it cleanly, and add a regression test under `tests/unit/` that fails before your fix and passes after.
- Run your new test (`node scripts/run-unit-tests.mjs <your-test>`) and `npm run typecheck && npm run lint`.
- Keep changes scoped to the fix and its test.
