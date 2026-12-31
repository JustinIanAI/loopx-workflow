// @ts-check
'use strict';

/**
 * VerifyTree — deterministic, zero-external-write repository verification engine (ADR-0034 D1).
 *
 * V1.2.1 KR1 rename: this module is the authoritative repo-level verification tree.
 * `VerifyTree` is the `loopx-workflow`-owned, repository-level three-layer
 * static/unit verification tree (`L0` / `L1-Quick` / `L1-Premerge`). It is NOT the
 * LoopX-native Goal-level dynamic acceptance tree (`loopx goal-acceptance`), which
 * is disclosed separately by `merge.js` / `capability-probe.js` / `doctor.js` and
 * remains called `AcceptanceTree`.
 *
 * Pure module: it never imports `fs`/`child_process` (enforced by `scripts/arch-guard.js`).
 * Every byte it needs is read through an injected `io.readDigest(ref)` callback, so the
 * engine stays a pure function of `(nodes, digests, receipts)`.
 *
 * Three roles are structurally isolated per node:
 *   - `checker`     : the validation script(s) and their args (changes invalidate the node)
 *   - `input_refs`  : the source/config/contract paths being validated
 *   - `output_refs` : runtime receipts (never in Git, never part of the input digest)
 *
 * The constructor hard-rejects any pairwise path overlap between the three roles: a
 * checker that is also an input (or a receipt that is also an input) would let a node
 * certify itself. That is a protocol error, not a warning.
 */

const crypto = require('node:crypto');

const LAYERS = Object.freeze({
  L0: 'L0',
  L1_QUICK: 'L1-Quick',
  L1_PREMERGE: 'L1-Premerge',
});

const STATES = Object.freeze({
  UNVERIFIED: 'unverified',
  RECORDED: 'recorded',
  CURRENT: 'current',
  STALE: 'stale',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
});

class VerifyTreeProtocolError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'VerifyTreeProtocolError';
  }
}

/** @param {string} raw */
function normalizeRef(raw) {
  let ref = String(raw == null ? '' : raw).trim().replace(/\\/g, '/');
  if (!ref) return '';
  while (ref.startsWith('./')) ref = ref.slice(2);
  ref = ref.replace(/^\/+/, '').replace(/\/+$/, '');
  // A glob only constrains its literal directory prefix. `lib/**` -> `lib`,
  // `lib/**/*.js` -> `lib`, `scripts/*.sh` -> `scripts`.
  const globAt = ref.search(/[*?[\]{}]/);
  if (globAt >= 0) ref = ref.slice(0, globAt);
  ref = ref.replace(/\/+$/, '');
  return ref;
}

/**
 * True when two refs cover at least one common path. A bare prefix (`lib`) is a
 * directory, so it overlaps `lib/domain/x.js` but not `library/x.js`.
 * @param {string} a
 * @param {string} b
 */
function refsOverlap(a, b) {
  const na = normalizeRef(a);
  const nb = normalizeRef(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  return na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

/** @param {any} role */
function refsOfRole(role) {
  if (Array.isArray(role)) return role.filter((r) => typeof r === 'string');
  if (typeof role === 'string') return [role];
  if (role && Array.isArray(role.paths)) return role.paths.filter((r) => typeof r === 'string');
  return [];
}

/**
 * Pure glob matcher for optional test patterns (no filesystem access). `*`
 * matches within one path segment, `?` matches one non-slash character.
 * @param {string} pattern
 * @param {string} file
 * @returns {boolean}
 */
function globMatches(pattern, file) {
  const norm = String(pattern || '').replace(/\\/g, '/');
  const target = String(file || '').replace(/\\/g, '/');
  let re = '^';
  for (const ch of norm) {
    if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${re}$`).test(target);
}

/**
 * Validate a node shape and the pairwise isolation invariant.
 * @param {any} node
 * @returns {any} the same node (for chaining)
 */
function validateNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new VerifyTreeProtocolError('node must be an object');
  }
  const id = String(node.id || '');
  if (!id) throw new VerifyTreeProtocolError('node.id is required');
  if (!node.checker) throw new VerifyTreeProtocolError(`node ${id}: checker is required`);
  const checkerRefs = refsOfRole(node.checker);
  const inputRefs = refsOfRole(node.input_refs);
  const outputRefs = refsOfRole(node.output_refs);
  if (checkerRefs.length === 0) throw new VerifyTreeProtocolError(`node ${id}: checker has no paths`);
  if (inputRefs.length === 0) throw new VerifyTreeProtocolError(`node ${id}: input_refs must be non-empty`);
  if (outputRefs.length === 0) throw new VerifyTreeProtocolError(`node ${id}: output_refs must be non-empty`);

  const pairs = [
    ['checker', checkerRefs, 'input_refs', inputRefs],
    ['checker', checkerRefs, 'output_refs', outputRefs],
    ['input_refs', inputRefs, 'output_refs', outputRefs],
  ];
  for (const [leftName, left, rightName, right] of pairs) {
    for (const l of left) {
      for (const r of right) {
        if (refsOverlap(l, r)) {
          throw new VerifyTreeProtocolError(
            `node ${id}: path intersection between ${leftName} (${l}) and ${rightName} (${r}); ` +
            'checker, input_refs and output_refs must be pairwise disjoint',
          );
        }
      }
    }
  }
  return node;
}

/**
 * Validate a whole tree and freeze it. Throws on the first protocol violation.
 * @param {any[]} nodes
 */
function buildVerifyTree(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new VerifyTreeProtocolError('VERIFY_TREE_NODES must be a non-empty array');
  }
  const seen = new Set();
  for (const node of nodes) {
    validateNode(node);
    if (seen.has(node.id)) throw new VerifyTreeProtocolError(`duplicate node id: ${node.id}`);
    seen.add(node.id);
  }
  return Object.freeze(nodes.map((n) => Object.freeze({ ...n })));
}

// Runtime receipts live under .loopx/state/verify-tree/ (gitignored, ADR-0034 D2).
// The legacy `.loopx/state/acceptable-tree/` directory is still *read* as a
// compatibility fallback (see gate-cache.js); only new writes use this path.
// A template literal keeps the path declarative without looking like a CWD-relative write.
/** @param {string} name */
function receipt(name) {
  return `.loopx/state/verify-tree/${name}.json`;
}

// The repository's declarative verification tree. `input_refs` intentionally never
// include the node's own `checker` path (the constructor would reject it).
// `unit_tests` powers the reverse mapping used by `test:quick --from-git-diff`.
const VERIFY_TREE_NODES = [
  // ---------------- L0: deterministic static structure ----------------
  {
    id: 'syntax-and-hygiene',
    layer: LAYERS.L0,
    title: 'JS/Shell syntax, temp-artifact hygiene, tracked boundary',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js'], args: ['--syntax-only'] },
    input_refs: ['bin', 'lib', 'skills', 'tests'],
    output_refs: [receipt('syntax')],
  },
  {
    id: 'arch-layer-boundary',
    layer: LAYERS.L0,
    title: 'Pure domain modules and unidirectional dependencies',
    checker: { id: 'arch-guard', paths: ['scripts/arch-guard.js'], args: [] },
    input_refs: ['lib/domain', 'lib/pr', 'lib/workflows'],
    output_refs: [receipt('arch')],
  },
  {
    id: 'adr-and-context-index',
    layer: LAYERS.L0,
    title: 'ADR files and docs/adr/README.md are bidirectionally indexed',
    checker: { id: 'adr-index', paths: ['scripts/lint-runner.js'], args: ['--adr-index-only'] },
    input_refs: ['docs/adr'],
    output_refs: [receipt('adr')],
  },
  {
    id: 'write-scope-guard',
    layer: LAYERS.L0,
    title: 'Frozen capsule Allowed Write Scope is enforced',
    checker: { id: 'write-scope-guard', paths: ['lib/write-scope-guard.js'], args: [] },
    input_refs: ['specs/features'],
    output_refs: [receipt('write-scope')],
  },
  {
    id: 'pr-structured-consistency',
    layer: LAYERS.L0,
    title: 'PR structured markers and file table are self-consistent',
    checker: { id: 'pre-review-check', paths: ['lib/workflows/pre-review-check.js'], args: [] },
    input_refs: ['lib/workflows/pr.js', 'lib/review-governance.js'],
    output_refs: [receipt('pr-structured')],
  },
  {
    // V1.1.2 KR1: approval authenticity invariants are deterministic text scans,
    // so they are enforced at L0 (<1s, no network) rather than a bespoke script.
    id: 'governance-invariants-lint',
    layer: LAYERS.L0,
    title: 'Single approval authority, banned short-circuits and governance drift guard',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: ['--governance-invariants'] },
    input_refs: [
      'lib/workflows/auth-gate.js',
      'lib/workflows/merge.js',
      'lib/workflows/approve.js',
      'lib/review-governance.js',
      'lib/feature-closeout.js',
      'lib/domain/verify-tree.js',
      'lib/infra/acceptance-rules.js',
    ],
    output_refs: [receipt('governance-invariants')],
  },
  {
    // V1.2.1 KR1: terminology / retired-Proof / ADR-reference / orphan-coverage
    // drift guards are deterministic text + in-memory scans, so they are L0.
    id: 'verify-tree-drift-guards',
    layer: LAYERS.L0,
    title: 'VerifyTree drift guards: retired term, retired committed Proof, ADR refs, orphan coverage',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: ['--verify-tree-guards'] },
    input_refs: [
      'lib/domain/verify-tree.js',
      'lib/infra/acceptance-rules.js',
    ],
    output_refs: [receipt('verify-tree-drift-guards')],
    unit_tests: [
      'tests/unit/verify-tree-alignment-v121.test.js',
      'tests/unit/governance-invariants-lint.test.js',
    ],
  },

  {
    id: 'package-metadata-guard',
    layer: LAYERS.L0,
    title: 'Publishable package metadata, executable CLI entry and npm pack runtime whitelist',
    checker: { id: 'package-metadata-guard', paths: ['scripts/package-metadata-guard.js'], args: [] },
    input_refs: ['package.json', 'bin/loopx-flow', 'templates/gitignore.template', 'templates/ci.yml.template'],
    output_refs: [receipt('package-metadata')],
    unit_tests: ['tests/unit/packaging-slice2-guards.test.js'],
  },
  {
    id: 'user-docs-onboarding-guard',
    layer: LAYERS.L0,
    title: 'README/QUICKSTART onboarding docs: global command, compatibility baseline and registry truth source',
    checker: { id: 'user-docs-onboarding-guard', paths: ['scripts/user-docs-onboarding-guard.js'], args: [] },
    input_refs: ['README.md', 'docs/QUICKSTART.md'],
    output_refs: [receipt('user-docs-onboarding')],
    unit_tests: ['tests/unit/packaging-slice2-guards.test.js'],
  },

  {
    // V1.2.2 Wave 0（ADR-0035 D1）：代码行/函数节点棘轮、shortcut 到期与 worktree 泄漏守卫。
    id: 'slimming-ratchet',
    layer: LAYERS.L0,
    title: 'Slimming baseline monotonic ratchet, shortcut expiry and worktree leak guard',
    checker: { id: 'l0-ratchet', paths: ['scripts/l0-ratchet.js', 'lib/packs/loopx-workflow/tools/l0-ratchet.js'], args: ['--base-ref', 'origin/main'] },
    input_refs: ['bin/loopx-flow', 'lib/workflows', 'lib/review', 'lib/domain', 'lib/adapters', 'lib/infra', 'lib/prefilter', 'slimming-baseline.json'],
    output_refs: [receipt('slimming-ratchet')],
  },

  // ---------------- L1-Quick: changed-surface unit tests ----------------
  {
    id: 'cli-entry',
    layer: LAYERS.L1_QUICK,
    title: 'CLI entry and L0 dispatch',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['bin'],
    output_refs: [receipt('cli-entry')],
    unit_tests: ['tests/unit/l0-pipeline.test.js', 'tests/unit/workflow.test.js'],
  },
  {
    id: 'packaging-and-onboarding',
    layer: LAYERS.L1_QUICK,
    title: 'Packaged install, safe onboarding and external-repo E2E',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'package.json',
      'bin/loopx-flow',
      'templates/gitignore.template', 'templates/ci.yml.template', 'lib/infra/ci-scaffold.js',
      'lib/workflows/init-scaffold.js', 'lib/workflows/preflight.js',
      'lib/workflows/branch-protection.js', 'lib/workflows/ocr.js',
      'lib/workflows/pipeline.js',
      'lib/workflows/core.js',
      'lib/workflows/runtime.js',
      'lib/workflows/pre-review-check.js',
      'lib/workflows/prove-surface.js',
      'lib/paths.js',
      'README.md',
      'docs/QUICKSTART.md',
    ],
    output_refs: [receipt('packaging-and-onboarding')],
    unit_tests: [
      'tests/unit/packaging-install-e2e.test.js',
      'tests/unit/packaging-slice1.test.js',
      'tests/unit/packaging-slice2-guards.test.js', 'tests/unit/issues/issue-242.test.js',
    ],
  },
  {
    id: 'review-adapter',
    layer: LAYERS.L1_QUICK,
    title: 'Review orchestration and thin host delegation',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'lib/workflows/review.js', 'lib/workflows/respond.js',
      'lib/workflows/authentic-review.js', 'lib/review', 'lib/adapters/gh.js',
    ],
    output_refs: [receipt('review-adapter')],
    unit_tests: [
      'tests/unit/review-sandbox-file-input.test.js',
      'tests/unit/delivery-review-merge-lock.test.js',
      'tests/unit/review-result-normalizer.test.js',
      'tests/unit/review-host-delegation.test.js',
      'tests/unit/review-bundled-runner.test.js',
      'tests/unit/review-salvage-disclosure.test.js',
      'tests/unit/review-pipeline-stage-state.test.js', 'tests/unit/review-async-retirement.test.js',
      'tests/unit/mode-a-formal-review-switch.test.js',
    ],
  },
  {
    id: 'review-governance',
    layer: LAYERS.L1_QUICK,
    title: 'Review governance, rounds and topic conflict',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/review-governance.js'],
    output_refs: [receipt('review-governance')],
    unit_tests: ['tests/unit/adr-0030-m3-multi-pr-topic.test.js', 'tests/unit/governance-invariants-lint.test.js'],
  },
  {
    // V1.2 Wave 1B：30 秒可读证据（PR 六问 / Real-vs-Mock / 16 字段）与
    // respond 精确 head fail-closed 的 changed-surface 单测归属。
    id: 'review-evidence',
    layer: LAYERS.L1_QUICK,
    title: 'PR six questions, Real-vs-Mock matrix, 16-field evidence and exact-head respond',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'lib/pr/body-generator.js',
      'lib/workflows/evidence-builder.js', 'lib/workflows/evidence-attach.js',
      'lib/workflows/quality-ingest.js',
      'lib/workflows/respond.js',
    ],
    output_refs: [receipt('review-evidence')],
    unit_tests: [
      'tests/unit/pr-six-questions-evidence.test.js',
      'tests/unit/evidence-16-fields-ingest.test.js',
      'tests/unit/respond-report.test.js',
    ],
  },
  {
    id: 'gate-and-auth',
    layer: LAYERS.L1_QUICK,
    title: 'Gate1/Gate2 authorization and contract locking',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/workflows/approve.js', 'lib/workflows/auth-gate.js', 'lib/contract-spec.js', 'lib/domain/status-checks.js'],
    output_refs: [receipt('gate-and-auth')],
    unit_tests: [
      'tests/unit/adr-0009-gate1-auth.test.js',
      'tests/unit/adr-0012-gate2.test.js',
      'tests/unit/gate1-decisions-checkpoint.test.js',
      'tests/unit/approve-authenticity-hardening.test.js', 'tests/unit/issues/issue-241.test.js',
    ],
  },
  {
    id: 'check-and-receipt',
    layer: LAYERS.L1_QUICK,
    title: 'Four gates, cache receipt and quality gate',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/workflows/check.js', 'lib/workflows/gate-cache.js', 'lib/workflows/quality-ingest.js'],
    output_refs: [receipt('check-and-receipt')],
    unit_tests: ['tests/unit/gate-cache.test.js', 'tests/unit/gates-hardening.test.js', 'tests/unit/ingest-gate-results.test.js'],
  },
  {
    id: 'todo-and-lease',
    layer: LAYERS.L1_QUICK,
    title: 'Todo claim/done and lease recovery',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/workflows/todo.js', 'lib/workflows/todo-helpers.js', 'lib/workflows/todo-project.js'],
    output_refs: [receipt('todo-and-lease')],
    unit_tests: ['tests/unit/todo-managed-execution.test.js'],
  },
  {
    id: 'feature-and-closeout',
    layer: LAYERS.L1_QUICK,
    title: 'Feature identity, pipeline dispatch and closeout',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/feature-identity.js', 'lib/workflows/pipeline.js', 'lib/workflows/core.js', 'lib/feature-closeout.js'],
    output_refs: [receipt('feature-and-closeout')],
    unit_tests: ['tests/unit/feature-identity.test.js', 'tests/unit/adr-0030-m4-close-merge-status.test.js'],
  },
  {
    id: 'issue-pipeline',
    layer: LAYERS.L1_QUICK,
    title: 'Issue feasibility and fix delivery',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/workflows/issue.js'],
    output_refs: [receipt('issue-pipeline')],
    unit_tests: ['tests/unit/issue-pipeline.test.js', 'tests/unit/issue-check-inference.test.js'],
  },
  {
    id: 'doctor-and-probe',
    layer: LAYERS.L1_QUICK,
    title: 'Doctor control plane and capability probe',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/workflows/doctor.js', 'lib/capability-probe.js'],
    output_refs: [receipt('doctor-and-probe')],
    unit_tests: ['tests/unit/capability-probe.test.js', 'tests/unit/env-governance.test.js', 'tests/unit/change-quality-baseline.test.js'],
  },
  {
    id: 'acceptance-tree-core',
    layer: LAYERS.L1_QUICK,
    title: 'VerifyTree engine and pre-review gate',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'lib/domain/verify-tree.js',
      'lib/workflows/pre-review-check.js', 'lib/infra/acceptance-rules.js',
    ],
    output_refs: [receipt('acceptance-tree-core')],
    unit_tests: [
      'tests/unit/acceptance-tree.test.js',
      'tests/unit/pre-review-check.test.js',
      'tests/unit/governance-invariants-lint.test.js',
      'tests/unit/verify-tree-alignment-v121.test.js',
    ],
  },
  {
    // V1.2.1 KR1: aux workflow modules that previously had zero owned unit tests.
    id: 'workflow-aux',
    layer: LAYERS.L1_QUICK,
    title: 'Auxiliary workflows: status, runtime, pr evidence surface and prove-surface scope',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'lib/workflows/status.js', 'lib/workflows/status-next.js', 'lib/workflows/runtime.js',
      'lib/workflows/pr.js', 'lib/workflows/prove-surface.js', 'lib/workflows/sync.js',
    ],
    output_refs: [receipt('workflow-aux')],
    unit_tests: [
      'tests/unit/status-next-readonly.test.js',
      'tests/unit/adr-0030-m4-close-merge-status.test.js',
      'tests/unit/review-ci-and-bindings-176.test.js',
      'tests/unit/param-contract.test.js',
      'tests/unit/verification-harness-freshness.test.js', 'tests/unit/sync-command.test.js', 'tests/unit/sync-command-environments.test.js',
    ],
  },
  {
    // V1.2.1 KR1: pure domain helpers that previously had zero owned unit tests.
    id: 'domain-aux',
    layer: LAYERS.L1_QUICK,
    title: 'Pure domain helpers: conductor, decisions, impact policy, markers, skill readiness',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'lib/domain/conductor.js', 'lib/domain/decisions.js', 'lib/domain/impact-policy.js',
      'lib/domain/markers.js', 'lib/domain/marker-primitives.js', 'lib/domain/skill-readiness.js', 'lib/domain/write-scope.js',
    ],
    output_refs: [receipt('domain-aux')],
    unit_tests: [
      'tests/unit/conductor-recovery-200h.test.js',
      'tests/unit/invariants-property.test.js',
      'tests/unit/verify-tree-alignment-v121.test.js',
      'tests/unit/security-marker-consolidation.test.js',
    ],
  },
  {
    // V1.2.1 KR1: infra JSON helpers and the LoopX adapter that previously had zero tests.
    id: 'infra-and-adapters',
    layer: LAYERS.L1_QUICK,
    title: 'Infra JSON helpers and the LoopX CLI adapter',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: ['lib/infra/json.js', 'lib/infra/io-opts.js', 'lib/adapters/loopx.js'],
    output_refs: [receipt('infra-and-adapters')],
    unit_tests: ['tests/unit/verify-tree-alignment-v121.test.js'],
  },
  {
    // Blind-spot node for the merge/Gate2 path: `lib/workflows/merge.js` had zero
    // owned unit tests, so a merge regression could ship without selected tests.
    id: 'merge-and-gate2',
    layer: LAYERS.L1_QUICK,
    title: 'Merge execution, Gate2 authorization and compensation',
    checker: { id: 'lint-runner', paths: ['scripts/lint-runner.js', 'lib/packs/loopx-workflow/tools/lint-runner.js'], args: [] },
    input_refs: [
      'lib/workflows/merge.js', 'lib/workflows/auth-gate.js',
      'lib/workflows/gate1-contract.js', 'lib/workflows/pr-impact-markers.js',
      'lib/workflows/approve.js', 'lib/infra/trusted-config.js',
    ],
    output_refs: [receipt('merge-and-gate2')],
    unit_tests: [
      'tests/unit/adr-0012-gate2.test.js', 'tests/unit/trusted-base-config.test.js',
      'tests/unit/adr-0012-gate2-acceptance.test.js',
      'tests/unit/adr-0012-gate2-adr.test.js',
      'tests/unit/adr-0012-gate2-impact.test.js',
      'tests/unit/merge-compensation.test.js',
      'tests/unit/delivery-review-merge-lock.test.js',
      'tests/unit/approve-authenticity-hardening.test.js',
    ],
    // Future ADR governance tests extend this node by pattern. Selection is
    // existence-filtered, so patterns never make `node --test` open a missing file.
    optional_unit_test_globs: [
      'tests/unit/adr-0020-*.test.js',
      'tests/unit/adr-0021-*.test.js',
      'tests/unit/adr-0022-*.test.js',
    ],
  },

  // ---------------- L1-Premerge: whole-repo risk slice ----------------
  {
    id: 'typecheck-all',
    layer: LAYERS.L1_PREMERGE,
    title: 'Whole-repo typecheck',
    checker: { id: 'tsc', paths: ['package.json', 'tsconfig.json'], args: ['--noEmit'] },
    input_refs: ['lib', 'bin', 'scripts', 'tests'],
    output_refs: [receipt('typecheck')],
  },
  {
    id: 'cli-surface-oracle',
    layer: LAYERS.L1_PREMERGE,
    title: 'Cold-start CLI surface oracle (runtime receipt)',
    checker: { id: 'prove-cli-surface', paths: ['skills/verification-harness/scripts/prove-cli-surface.js'], args: [] },
    input_refs: ['bin', 'lib', 'skills/verification-harness/features'],
    output_refs: [receipt('cli-surface')],
  },
  {
    id: 'change-quality-strict-receipt',
    layer: LAYERS.L1_PREMERGE,
    title: 'LoopX change-quality strict receipt',
    checker: { id: 'change-quality', paths: ['lib/workflows/quality-ingest.js'], args: [] },
    input_refs: ['lib/workflows/check.js'],
    output_refs: [receipt('change-quality')],
  },
  {
    // V1.1.2 KR1: remote approval truth is consumed by merge/close through
    // auth-gate's inspectApprovalAuthenticity; the tree node pins the wiring and
    // runs the deterministic authenticity invariants before a remote readback.
    id: 'approval-authenticity-premerge',
    layer: LAYERS.L1_PREMERGE,
    title: 'Approval authenticity: exact review, verified summary and patch-id rebind',
    checker: { id: 'approval-authenticity', paths: ['scripts/lint-runner.js'], args: ['--approval-authenticity'] },
    input_refs: [
      'lib/workflows/auth-gate.js',
      'lib/workflows/merge.js',
      'lib/review-governance.js',
      'lib/workflows/review.js',
    ],
    output_refs: [receipt('approval-authenticity')],
  },
  {
    id: 'attestation-consumer',
    layer: LAYERS.L1_QUICK,
    title: 'External L2/L3 attestation read-only consumer, four-identity & leak guards',
    checker: { id: 'node-test', paths: ['scripts/run-unit-tests.mjs'], args: ['--node', 'attestation-consumer'] },
    input_refs: [
      'lib/domain/attestation.js',
      'lib/infra/attestation-consumer.js',
    ],
    output_refs: [receipt('attestation-consumer')],
    unit_tests: ['tests/unit/attestation-consumer.test.js'],
  },
  {
    id: 'no-prose-context-audit',
    layer: LAYERS.L0,
    title: 'Generic /no-prose L0 context audit (dead links, budgets, mechanical duplication)',
    checker: { id: 'no-prose-audit', paths: ['scripts/agent-context-audit.mjs'], args: ['--check'] },
    input_refs: [
      'AGENTS.md',
      'lib/infra/no-prose-audit.js',
    ],
    output_refs: [receipt('no-prose-context-audit')],
    unit_tests: ['tests/unit/anti-entropy-guards-goal3.test.js'],
  },
  {
    id: 'goal4-adversarial-review',
    layer: LAYERS.L1_QUICK,
    title: 'Sandbox V2, independent adversary lens, slow_lane Map-Reduce, and L3 ablation pruner',
    checker: { id: 'node-test', paths: ['scripts/run-unit-tests.mjs'], args: ['--node', 'goal4-adversarial-review'] },
    input_refs: [
      'lib/review/sandbox-v2.js',
      'lib/review/adversary.js',
      'lib/review/slow-lane.js',
      'lib/eval/ablation-pruner.js',
    ],
    output_refs: [receipt('goal4-adversarial-review')],
    unit_tests: [
      'tests/unit/goal4-s1-sandbox-adversary.test.js',
      'tests/unit/goal4-s2-slowlane-ablation.test.js',
    ],
  },
  {
    id: 'review-prefilter-tool-layer',
    layer: LAYERS.L1_QUICK,
    title: 'Zero-dependency Layer 1 review prefilter (sharding, ordered continuation, 1-hop, reuse candidates)',
    checker: { id: 'node-test', paths: ['scripts/run-unit-tests.mjs'], args: ['--node', 'review-prefilter-tool-layer'] },
    input_refs: [
      'lib/prefilter/sharder.js',
      'lib/prefilter/context-expander.js',
      'lib/prefilter/index.js',
    ],
    output_refs: [receipt('review-prefilter-tool-layer')],
    unit_tests: ['tests/unit/goal5-review-prefilter.test.js'],
  },
];

const TREE = buildVerifyTree(VERIFY_TREE_NODES);

/** @param {string} id */
function getNode(id) {
  return TREE.find((node) => node.id === id) || null;
}

/**
 * Canonical form of a checker's non-path identity: `id` + normalized `args`.
 * Changing a validation flag (e.g. `--noEmit` -> `--strict`) must invalidate the
 * old receipt, so these values are part of the digest and not just metadata.
 * @param {any} checker
 * @returns {string}
 */
function checkerSignature(checker) {
  const id = checker && typeof checker === 'object' ? String(checker.id || '') : '';
  const rawArgs = checker && typeof checker === 'object' && Array.isArray(checker.args) ? checker.args : [];
  const args = rawArgs.map((a) => String(a));
  return JSON.stringify([id, args]);
}

/**
 * Compute the deterministic input digest of `checker (script paths + id + args) + input_refs`.
 * `output_refs` are explicitly excluded so refreshing a receipt never changes it.
 * Returns `null` when any required digest is unavailable.
 *
 * @param {any} node
 * @param {{ readDigest: (ref: string) => string | null }} io
 * @returns {string | null}
 */
function computeNodeInputDigest(node, io) {
  if (!io || typeof io.readDigest !== 'function') {
    throw new Error('computeNodeInputDigest requires io.readDigest(ref)');
  }
  const entries = [['<checker>', checkerSignature(node.checker)]];
  const refs = [...refsOfRole(node.checker), ...refsOfRole(node.input_refs)];
  for (const ref of refs) {
    const value = io.readDigest(ref);
    if (value == null) return null;
    entries.push([ref, String(value)]);
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

/** @param {any} node */
function isNodeAvailable(node, io) {
  const refs = [...refsOfRole(node.checker), ...refsOfRole(node.input_refs)];
  return refs.every((ref) => io.readDigest(ref) != null);
}

/**
 * Read-only six-state projection for every node.
 *
 * @param {{
 *   nodes?: any[],
 *   io: { readDigest: (ref: string) => string | null },
 *   receipts?: Record<string, { source_digest?: string, status?: string }>,
 * }} input
 */
function observeVerifyTree(input) {
  const nodes = input.nodes || TREE, receipts = input.receipts || {}, observed = [], cache = new Map();
  const plan = { l0: [], l1QuickTests: [], l1Premerge: [], affectedSurfaces: [] };
  const rawRead = input.io && typeof input.io.readDigest === 'function' ? input.io.readDigest.bind(input.io) : null;
  const cachedIo = {
    /** @param {string} ref */
    readDigest(ref) {
      if (!rawRead) throw new Error('computeNodeInputDigest requires io.readDigest(ref)');
      if (cache.has(ref)) { const e = cache.get(ref); if (!e.ok) throw e.err; return e.val; }
      try { const val = rawRead(ref); cache.set(ref, { ok: true, val }); return val; }
      catch (err) { cache.set(ref, { ok: false, err }); throw err; }
    },
  };
  for (const node of nodes) {
    let digest = null;
    try { digest = computeNodeInputDigest(node, cachedIo); } catch (_) { digest = null; }
    let state;
    const receipt = receipts[node.id];
    if (digest == null) state = STATES.UNAVAILABLE;
    else if (!receipt) state = STATES.UNVERIFIED;
    else if (String(receipt.source_digest || '') !== digest) state = STATES.STALE;
    else if (receipt.status === 'failed') state = STATES.FAILED;
    else if (receipt.status === 'recorded') state = STATES.RECORDED;
    else if (receipt.status === 'passed') state = STATES.CURRENT;
    else state = STATES.UNVERIFIED;

    observed.push({ id: node.id, layer: node.layer, state, digest, required: node.layer !== LAYERS.L0 ? false : true });

    if (state === STATES.CURRENT || state === STATES.RECORDED) continue;
    if (state === STATES.FAILED || state === STATES.UNAVAILABLE) continue; // blocked, not runnable
    plan.affectedSurfaces.push(node.id);
    if (node.layer === LAYERS.L0) plan.l0.push(node.id);
    else if (node.layer === LAYERS.L1_QUICK) {
      for (const test of node.unit_tests || []) if (!plan.l1QuickTests.includes(test)) plan.l1QuickTests.push(test);
    } else if (node.layer === LAYERS.L1_PREMERGE) plan.l1Premerge.push(node.id);
  }
  plan.l1QuickTests.sort();
  return { nodes: observed, plan };
}

/** True when the observed tree has a blocker (failed/unavailable leaf). */
function isBlocked(observation) {
  return observation.nodes.some((n) => n.state === STATES.FAILED || n.state === STATES.UNAVAILABLE);
}

/**
 * Reverse-map changed files to owner subtrees and their unit tests.
 * A changed test file belongs to the node that declares it in `unit_tests`
 * (reverse mapping), so editing a test selects its owner surface.
 *
 * @param {string[]} changedFiles
 * @param {readonly any[]} [nodes]
 * @returns {{ tests: string[], surfaces: string[], byNode: Record<string, string[]> }}
 */
function testsForChangedFiles(changedFiles, nodes = TREE) {
  const changed = (changedFiles || []).map((f) => String(f).replace(/\\/g, '/'));
  const tests = new Set();
  const surfaces = new Set();
  const byNode = {};
  for (const node of nodes) {
    const ownedTests = Array.isArray(node.unit_tests) ? node.unit_tests : [];
    const optionalTests = Array.isArray(node.optional_unit_test_globs) ? node.optional_unit_test_globs : [];
    const inputRefs = refsOfRole(node.input_refs);
    const hitInput = changed.some((f) => inputRefs.some((ref) => refsOverlap(ref, f)));
    const hitTest = changed.some((f) => ownedTests.some((t) => normalizeRef(t) === normalizeRef(f))
      || optionalTests.some((pattern) => globMatches(pattern, f)));
    if (!hitInput && !hitTest) continue;
    surfaces.add(node.id);
    const selected = ownedTests.filter(Boolean);
    byNode[node.id] = selected;
    for (const t of selected) tests.add(t);
  }
  return {
    tests: [...tests].sort(),
    surfaces: [...surfaces].sort(),
    byNode,
  };
}

module.exports = {
  LAYERS,
  STATES,
  VerifyTreeProtocolError,
  normalizeRef,
  refsOverlap,
  globMatches,
  validateNode,
  buildVerifyTree,
  VERIFY_TREE_NODES,
  TREE,
  getNode,
  computeNodeInputDigest,
  observeVerifyTree,
  isBlocked,
  testsForChangedFiles,
  refsOfRole,
};
