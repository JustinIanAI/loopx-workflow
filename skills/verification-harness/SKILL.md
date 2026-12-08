---
name: verification-harness
description: "Drive and maintain real product surfaces (CLI, scripts, quality adapters) for loopx-workflow and downstream repos using Pstack's 5-dimension verification model (Surface / Run / Drive / Observe / Isolate), 4-H2 Feature Maps, and cold-start Proof artifacts, aligned with ADR-0011 Real-vs-Mock & Freshness contracts."
---

# Verification Harness (LoopX-Workflow Real-Surface Verification & Maintenance)

> **Upstream Provenance & License**: Adapted from [`pstack@0.15.46`](https://github.com/cursor/plugins/tree/fbb86c09bbb4a25e490aaed136899ced1e9140e4/pstack) (`create-verification-skill`, `maintain-verification-skill`, `principle-prove-it-works`), MIT License, Copyright (c) 2026 Lauren Tan. Verbatim R0 upstream files are preserved in [`upstream/pstack-r0/`](upstream/pstack-r0/) alongside [`LICENSE`](LICENSE). See [`references/loopx-adaptation.md`](references/loopx-adaptation.md) for the exact LoopX-Workflow adaptation and [`ADR-0011`](../../docs/adr/0011-evidence-traceability-and-quality.md) alignment.

Unit tests that call internal helpers or over-mocked stubs can stay 100% green while real CLI entry points break on `argv` splitting, `CWD` drift, `ARG_MAX` limits, or `/tmp` artifact leaks. This skill enforces **real-surface verification** across **Design (Stage 4)**, **Execution (Stage 5~6)**, and **Maintenance (Stage 5~7)** without creating a parallel authority ledger or bypassing Gate 1 / Gate 2 human checkpoints.

## Launch

`loopx-workflow` is a short-lived CLI orchestrator (`bin/loopx-flow`, `scripts/*.sh`, and `skills/code-review/scripts/*.js`) rather than a long-running daemon. There is no persistent server to keep alive:

1. **Install / verify dependencies once** at the repository root:
   ```bash
   npm ci
   ./scripts/preflight-check.sh
   ```
2. **Per-drive disposable workspace**: Start each verification drive inside an isolated temporary directory allocated via `lib/paths.js#createRunDir('prove-cli-surface')` (which anchors under `LOOPX_TMP_DIR` or `<REPO_ROOT>/.loopx/tmp/`).
3. **Isolated control-plane state**: Initialize a disposable Git worktree/repo with explicit `HOME`, `LOOPX_TMP_DIR`, `LOOPX_REGISTRY`, and (when driving real `loopx`) `--runtime-root` inside the sandbox directory. Ready means `git rev-parse --is-inside-work-tree` returns `true` and `bin/loopx-flow --help` exits `0`.

## Doctor

Before driving any mapped feature — and immediately after any unexpected failure — run the read-only health check:

```bash
LC_ALL=en_US.UTF-8 ./scripts/preflight-check.sh
```

What Doctor confirms before a drive is trusted:
- `git`, `gh`, `node` (`>= 22.22.3`), and `npm` are reachable on `PATH`.
- Four Gate scripts (`typecheck`, `lint`, `build`, `test`) and `bin/loopx-flow` are executable and syntactically intact.
- When `loopx` (`2.3.x` / `2.4.x`) is installed locally, required skills, routes, and TypeScript control-plane runtime report ready. If `loopx` is absent (for example on minimal CI runners), real-`loopx` canary steps record `verified_unreachable` with the exact missing binary prerequisite rather than faking `passed`; the Proof's `overall_status` then degrades to `partial` and the step is listed under `triage.harness_gap`. **`partial` is diagnostic only: `scripts/prove-freshness.js` rejects it (exit 2), so an environment without `loopx` cannot produce a fresh delivery Proof — re-running Prove there does not turn it green.**

## Drive

Drive the **actual user-facing CLI entry points** as child processes (`spawnSync` / subshell) rather than importing private internal functions:

- **Primary CLI surface**: `bin/loopx-flow <subcommand> [flags]` invoked both from repository root and from nested subdirectories (`subdir/nested`) to verify dual-root path anchoring (`WORKFLOW_ROOT` vs `REPO_ROOT`).
- **Bootstrap & Sentinel scripts**: `scripts/preflight-check.sh`, `scripts/workflow-init.sh`, `scripts/gate-lint.sh`.
- **Boundary isolation rule**:
  - Local `bin/loopx-flow` and `lib/paths.*` **always run for real** (`Real-vs-Mock = real` or `real+contract_fake`).
  - Local `loopx` runs **for real** against an isolated `--registry` + `--runtime-root` whenever `loopx 2.3.x/2.4.x` is installed (`Real-vs-Mock = real`).
  - External network boundaries (`gh` GitHub API) or negative missing-capability fault injections use **Contract Fake CLIs** placed ahead on `PATH` that strictly record and validate exact `argv` arrays and `stdin` payloads (`Real-vs-Mock = real+contract_fake`).

Consult [`features/README.md`](features/README.md) and [`features/cli-surface.md`](features/cli-surface.md) for exact user-POV journeys and sub-feature recipes.

## Evidence

Every Prove run must capture observable action + resulting state + side-effect verification — never exit code `0` alone:

1. **Where Proof artifacts live**:
   - Feature Capsule delivery Proof: `specs/features/<feature>/proofs/cli-surface-proof.json` and `specs/features/<feature>/proofs/cli-surface-proof.md` (committed as auditable slice evidence, referenced from `05-evidence.md`).
   - Ad-hoc / unit-test verification Proof: caller-supplied `--output-dir <dir>` outside the disposable drive sandbox so Proof survives teardown.
2. **Required observations per step**:
   - Process exit status, `stdout` / `stderr` diagnostic cards (especially `[FAIL-CLOSED]` reasons on negative invariants).
   - File-system and Git side effects (`00-INDEX.md` ~ `05-evidence.md` creation, `04-contract.md` SHA-256 lock vs tamper rejection, `.loopx/tmp/claims/<gid>--<tid>.json` 5-tuple receipt creation & atomic removal).
   - Cross-process `argv` audit logs when crossing external CLI boundaries.
3. **ADR-0011 & VerifyTree L1 alignment (read-only projection; LoopX remains sole state control plane)**:
   - Proof artifacts feed `05-evidence.md` (`Oracle`, `Real-vs-Mock`, `Status`) and `change-quality` receipts; they **never** replace `loopx change-quality` judgment, **never** create a parallel control-plane state machine, and **never** auto-approve Gate 1 or Gate 2.
   - **Four-layer VerifyTree L1 mapping**: `Outcome` (`02-prd.md` / `04-contract.md`) → `Constraint` (AC matrix / Fail-Closed invariants / Write Scope) → `Insight & Counterexample` (`tests/unit/` regressions & `features/*.md`) → `Versioned Evidence` (`cli-surface-proof.json` + `05-evidence.md` + `change-quality` Receipt).
   - **Same-generation & leaf-verdict aggregation**: `scripts/prove-freshness.js` certifies `[FRESH]` only when `scope_fingerprint` and `contract_revision` match `HEAD` **and** `overall_status === 'passed'` with zero `failed` or `unavailable` (`verified_unreachable`) leaves; `not_applicable` leaves must carry an explicit `reason` / `condition`. Any `failed` or `unavailable` leaf fails closed (exit 2) with explicit status distinction.

## Cleanup

Teardown removes every temporary Git repo, mock binary directory, isolated `LOOPX_REGISTRY`, and isolated `--runtime-root` created during the run:

- All scratch state is allocated via `lib/paths.js#createRunDir('prove-cli-surface')` under `LOOPX_TMP_DIR` (never hardcoded `/tmp/<fixed>` or bare `os.tmpdir()`).
- Cleanup executes unconditionally in `try ... finally` (and `SIGINT` / `SIGTERM` hooks from `lib/paths.js`), even when an assertion fails mid-drive.
- Never kill processes by executable name; only clean up handles owned by the current run.
- **Post-cleanup survival & zero-residue check**: After removing the sandbox directory, explicitly verify:
  1. `sandbox_removed === true` (`!fs.existsSync(sandboxDir)`),
  2. `proof_survived_cleanup === true` (`fs.existsSync(proofJsonPath) && fs.existsSync(proofMdPath)`),
  3. Main checkout `.loopx/registry.json` and host `~/.loopx/registry.global.json` digests are byte-for-byte unchanged.

## Helpers

Executable cold-start Prove runner shipped with this skill:

```bash
# Run cold-start CLI surface Prove and write durable Proof JSON + Markdown report:
LC_ALL=en_US.UTF-8 node skills/verification-harness/scripts/prove-cli-surface.js \
  --output-dir specs/features/<feature>/proofs

# Reuse the same Prover for another Feature capsule (M1):
#   --feature <name>  -> Proof dir specs/features/<name>/proofs
#                        contract    specs/features/<name>/04-contract.md
# A feature whose contract does not exist fails closed (exit 2, no Proof).
LC_ALL=en_US.UTF-8 node skills/verification-harness/scripts/prove-cli-surface.js \
  --feature <feature-name> --output-dir specs/features/<feature-name>/proofs

# Inspect options:
node skills/verification-harness/scripts/prove-cli-surface.js --help
```

`--output-dir` must be either the Feature's own `proofs/` directory or a path
outside the repository. Pointing it into a tracked source tree is refused
(`[FAIL-CLOSED]`, exit 2) — writing artifacts over tracked source would mutate
the workspace the Proof claims is untouched — and a dirty tracked file is never
hidden by the output directory (the dirty scan excludes only the two Proof
artifact file names).

## Maintenance Loop (`Doc Drift` / `Harness Gap` / `Product Bug`)

Whenever `bin/loopx-flow` commands/flags change (Trigger 1), cross-process CLI invocations change (Trigger 2), or an Issue is fixed via Pipeline B (Trigger 3), run a maintenance pass modeled on [`upstream/pstack-r0/maintain-verification-skill/SKILL.md`](upstream/pstack-r0/maintain-verification-skill/SKILL.md):

1. Compare `features/cli-surface.md` against current source (`bin/loopx-flow`, `scripts/*.sh`, `lib/*.js`) and execute a live cold-start pass via `prove-cli-surface.js`.
2. Classify every discrepancy into exactly one of three buckets (see [`references/loopx-adaptation.md`](references/loopx-adaptation.md)):
   - **`Doc Drift`**: Feature map or skill text describes outdated flags, outputs, or preconditions while product behavior is intentional ➔ update `features/*.md` or `SKILL.md` within `skills/verification-harness/` and re-prove.
   - **`Harness Gap`**: Product behavior works, but `prove-cli-surface.js` or Contract Fake CLI cannot drive/observe it ➔ update the harness script within `skills/verification-harness/scripts/` and re-prove live.
   - **`Product Bug`**: Real CLI violates its frozen contract or Fail-Closed invariant ➔ **do not paper over it in docs or harness**; record the reproducible failure and route through Pipeline A/B with a failing unit test first.

### Gate 1 ordering: approve → re-prove → commit Proof → push/merge (H1)

`scope_fingerprint` covers non-Markdown source only, but `contract_revision` is
the SHA-256 of `specs/features/<feature>/04-contract.md`, and `approve contract`
rewrites that file's `Contract-Status` line to `FROZEN & APPROVED`. The approval
action therefore invalidates the committed Proof by construction. After any Gate
1 approval — and also whenever the base branch advances in a way that changes
the source scope — run this order **in the same round**:

1. `loopx-flow approve contract <feature>` (human-triggered Gate 1 only);
2. re-run `prove-cli-surface.js` for that feature;
3. commit the regenerated `cli-surface-proof.{json,md}`;
4. only then push / hand off for Gate 2 and merge.

Skipping step 2 leaves a Proof that no longer binds the approved contract, which
is exactly what the freshness guard (test 7) rejects. Do **not** "fix" this by
excluding `Contract-Status` from `contract_revision`; that would weaken the Gate
1 binding and is an ADR-level decision, not a maintenance tweak.

### Freshness: two layers — manifest self-consistency + delivery-time command

Freshness is split across two gates so that ordinary source commits landing on
`main` do not fabricate a red CI run while a genuinely stale Proof still blocks
delivery:

1. **`test 7` = manifest self-consistency (blocking, always green on `main`
   after a Proof refresh).** The committed Proof carries `scope_manifest`: one
   `{ path, mode, blob }` entry per source-scope path, derived from the same
   empty-tree baseline and pathspec as `scope_fingerprint`. `test 7` rebuilds a
   scope-only tree from that manifest and recomputes the fingerprint with the
   independent Oracle (raw `git` + `crypto`), comparing it byte-for-byte with the
   recorded `scope_fingerprint`; it does **not** compare against the current
   working tree. This recording side needs **no historical git object**, which is
   what makes it survive delivery: `loopx-flow merge` **squash-merges**, so the
   PR's commits — and the tree of the commit the Proof was generated on, which
   necessarily predates the commit that carries the Proof file itself — are
   dropped from `main` and absent from any clone that fetches reachable objects
   only. `bound_head` and `bound_tree` are still recorded for human audit and are
   **not** freshness authorities; when `bound_head` happens to be resolvable
   (PR time) it is cross-checked against the manifest and a mismatch fails
   closed. Consequences:
   - an unrelated non-Markdown source commit landing after the Proof was generated
     no longer reddens the shared suite (the previous scope-wide false positive);
   - editing `scope_fingerprint`, swapping/removing manifest entries, or leaving
     the manifest missing/malformed still fails closed;
   - **`contract_revision` remains a HARD red criterion**: it must equal the
     SHA-256 of the `04-contract.md` **in `HEAD`** (archive dual resolution), and
     is never replaced or softened by manifest self-consistency.
2. **`npm run prove:freshness` = delivery-time enforcement + scheduled drift
   patrol.** It reads the Proof and `04-contract.md` **from `HEAD`** (never from
   the working tree), rebuilds the recorded scope from `scope_manifest`,
   fingerprints it, fingerprints current `HEAD`, and exits `0` fresh / `1` `[STALE]`
   (printing both heads and the regeneration command) / `1` `[DIRTY]` when the
   working tree has uncommitted changes in the source scope, in the Proof
   artifacts, or in `04-contract.md` (commit first, then re-run Prove — a local
   green must describe the delivered tree; the `[DIRTY]` report names whether each
   hit is a source, Proof, or contract path) / `2` indeterminate (no Proof in
   `HEAD`, an unreadable Proof, missing/malformed `scope_manifest`, manifest
   disagreeing with a resolvable `bound_head`, a `contract_revision` that does not
   match the `04-contract.md` in `HEAD`, or a recorded fingerprint that does not
   match its own manifest). Because the verdict is HEAD-bound, a regenerated Proof
   or an edited contract that is only in the working tree can never produce a
   false `[FRESH]`.
   It runs as the `Proof Freshness` job in
   `.github/workflows/proof-freshness.yml` on every `pull_request`, on `push` to
   `main`, on a schedule, and on demand. Making that job a required status check
   on `main` is a repository setting (Owner action), not something a workflow
   file can express.

#### Proof field reference (contract §1 list plus additive evidence fields)

`04-contract.md §1` lists the v1 field set; it is **not** an exhaustive schema.
The durable freshness binding added by the PR #147 scope_manifest binding records additive fields that do not
change any contract byte and therefore do not require re-signing the frozen
contract (rule: [ADR-0029](../../docs/adr/0029-proof-field-list-additive.md)):

| Field | Role |
|---|---|
| `scope_fingerprint` | Content-addressed SHA-256 of the non-Markdown source scope (definition unchanged, contract §5). |
| `scope_manifest` / `scope_manifest_schema` | `{ path, mode, blob }` per scope path — the recorded scope's lossless preimage, rebuildable without any historical git object (squash-merge durable). **Authority** for the recorded side. |
| `contract_revision` | SHA-256 of the current `04-contract.md`; HARD red in `test 7` and fail-closed here. |
| `bound_head` | Commit Prove ran on; required by the Proof schema, used for PR-time cross-check, never the freshness authority. |
| `bound_tree` | Root tree of `bound_head`; **audit-only — MAY be absent**, and its absence alone never reddens `test 7` or `prove:freshness`. |

**Maintenance tax (refresh responsibility).** Any change to non-Markdown source —
`bin/**`, `lib/**`, `scripts/**`, `skills/**` code, tests' fixtures under the
scope — requires re-running `prove-cli-surface.js` for the affected feature and
committing the regenerated `cli-surface-proof.{json,md}` **in the same PR**, then
running `npm run prove:freshness` locally on that commit. Freshness is judged
against `HEAD`, so the regeneration commit must land **before** the local green: a
Proof or contract edit left uncommitted is reported as `[DIRTY]`, not `[FRESH]`.
A PR that leaves the committed Proof behind will show `Proof Freshness` red (once
the context is required) or be caught by the `push: main` sweep.

**Contract compatibility.** Nothing above changes a contract byte. `04-contract.md
§5` describes the *definition and tree properties* of `scope_fingerprint` — "空树
是固定内容寻址基线…任何真实源码（非 Markdown）改动都会改变 fingerprint" and that
the contract is bound separately by `contract_revision`. That remains true: the
fingerprint still moves on any real source change, and this page only fixes *which
tree* the freshness checks project. `test 7 = manifest 自洽阻断` and
`prove:freshness = 交付期强制检查 + 主干定时巡检`, with `contract_revision` hard
red, are therefore consistent with §5 as written; do not edit the contract to
restate them.
