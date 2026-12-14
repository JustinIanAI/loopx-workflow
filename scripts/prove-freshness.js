#!/usr/bin/env node
'use strict';
/**
 * prove-freshness.js — SCOPE-WIDE layered freshness gate for the committed
 * verification Proof (ADR-0011 decision 5 / TRE-174 D3, durable binding per
 * TRE-185).
 *
 * `prove-cli-surface.js` projects a Proof from a source tree and records
 * `scope_fingerprint` (content-addressed source-scope projection) plus a
 * `scope_manifest` — the `{ path, mode, blob }` of every source-scope path. It
 * also records `bound_head` / `bound_tree` for human audit. This command answers
 * one question at delivery time and on scheduled `main` sweeps:
 *
 *   does the committed Proof still describe the CURRENT HEAD source tree?
 *
 * Both sides are recomputed with the production scope definition — the recorded
 * `scope_fingerprint` field alone is never trusted, and `source_head` is never
 * consulted:
 *
 *   recorded  = SHA256(empty-tree .. T_manifest)   where T_manifest is rebuilt
 *                                                  from proof.scope_manifest
 *   current   = SHA256(empty-tree .. HEAD)         restricted to scope
 *
 * The recorded side deliberately does NOT need `bound_head`/`bound_tree` to be
 * resolvable: `loopx-flow merge` squash-merges, so those objects are absent from
 * `main` and from any clone that only fetches reachable objects. The manifest is
 * content-addressed data inside the Proof, so it survives the squash. When
 * `bound_head` IS resolvable (PR time) it is cross-checked against the manifest
 * and a mismatch is fail-closed.
 *
 * `bound_head` / `bound_tree` are AUDIT-ONLY. `bound_head` is part of the Proof
 * schema and its absence is fail-closed (it would remove every PR-time
 * cross-check); `bound_tree` MAY be absent and its absence alone never reddens a
 * verdict — the authority for the recorded scope is `scope_manifest`. This matches
 * the `test 7` criterion and the skill docs (PR #147 复审 P3-2, option b).
 *
 * Both sides of the comparison are COMMITTED data: the Proof JSON and the
 * `04-contract.md` bytes are read from `HEAD` (`git cat-file blob HEAD:<path>`),
 * never from the working tree. A Proof or contract that exists only in the
 * working tree, or has uncommitted edits, can therefore never produce a local
 * `[FRESH]` — the verdict would describe something other than what is delivered.
 * A Proof/contract absent or unreadable in `HEAD` is fail-closed (exit 2).
 *
 * Exit codes (fail-closed contract):
 *   0  FRESH       two independently recomputed fingerprints are identical
 *   1  STALE       they differ ("[STALE]" + both heads + regeneration hint), or
 *                  the recorded scope content drifted so far that the blobs it
 *                  names are gone locally (never reported fresh). Also returned
 *                  for "[DIRTY]": the working tree carries uncommitted changes in
 *                  the source scope, the Proof artifacts, or `04-contract.md`, so
 *                  a local green would certify a tree that is not what gets
 *                  delivered (commit or re-run Prove first).
 *   2  INDETERMINATE / FAIL-CLOSED
 *                  no Proof in `HEAD`, an unreadable Proof, unusable/tampered
 *                  `scope_manifest`, a manifest that disagrees with a resolvable
 *                  `bound_head`, a `contract_revision` that does not match the
 *                  `04-contract.md` in `HEAD`, a recorded `scope_fingerprint` that
 *                  does not match its own manifest, an incomplete repository, or
 *                  a VerifyTree leaf verdict that is not certifiable
 *                  (`overall_status` not `passed`, `failed`/`unavailable` leaf,
 *                  ungrounded `not_applicable`, missing `steps[]`/leaf status).
 *                  Never reported fresh.
 *
 * The two gates this command complements (D2, `tests/unit/verification-harness.test.js`):
 *   - test 7 = self-consistency of the committed Proof against its own
 *     `scope_manifest` (no false red on unrelated source commits that land after
 *     the Proof was generated);
 *   - `contract_revision` remains a HARD red criterion in test 7.
 * Freshness across `main` drift is enforced HERE: as a required status check on
 * pull requests (`.github/workflows/proof-freshness.yml`) and by the scheduled
 * sweep on `main`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { resolveRepoRoot } = require('../lib/paths');
const {
  DEFAULT_FEATURE,
  capsuleRelCandidates,
  proofScopeRels,
  resolveRecordedScope,
  scopeFingerprintFromManifest,
  scopeManifestFromRev,
  scopeManifestEquals,
  sourceScopeFingerprint,
  sourceScopePaths,
} = require('../lib/workflows/prove-surface');

const HELP_TEXT = [
  'Usage: node scripts/prove-freshness.js [--feature <name>] [--verify-live --output-dir <dir>] [-h|--help]',
  '',
  'Legacy mode reads the Proof committed in HEAD of <name> (default verification-harness)',
  'and compares its scope_manifest projection with the current HEAD tree.',
  '',
  'ADR-0034: machine-generated Proofs are no longer committed. `--verify-live` runs the',
  'cli-surface oracle against the current HEAD into a runtime/CI temp directory, validates',
  'that every leaf verdict is certifiable and overall_status=passed, and asserts that no',
  'cli-surface-proof artifact is tracked by Git.',
  '',
  'Exit codes:',
  '  0  fresh / live-verified',
  '  1  stale/dirty    the source scope drifted, or uncommitted edits exist',
  '  2  indeterminate  missing/malformed committed Proof, non-certifiable leaf verdict, or a tracked Proof artifact',
].join('\n');

const EXIT_FRESH = 0;
const EXIT_STALE = 1;
const EXIT_INDETERMINATE = 2;

const FEATURE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HEX_DIGEST_RE = /^[0-9a-f]{40,64}$/;
const SCOPE_FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const PROOF_JSON_NAME = 'cli-surface-proof.json';
const DIRTY_PATH_LIMIT = 10;

function parseArgs(argv) {
  let feature = DEFAULT_FEATURE;
  let help = false;
  let verifyLive = false;
  let outputDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--verify-live') {
      verifyLive = true;
    } else if (arg === '--output-dir' || arg.startsWith('--output-dir=')) {
      const value = arg === '--output-dir' ? argv[++i] : arg.slice('--output-dir='.length);
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error(`[FAIL-CLOSED] --output-dir requires a directory path (got ${value === undefined ? 'nothing' : JSON.stringify(value)})`);
      }
      outputDir = value.trim();
    } else if (arg === '--feature') {
      const value = argv[i + 1];
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error(`[FAIL-CLOSED] --feature requires a feature name (got ${value === undefined ? 'nothing' : JSON.stringify(value)})`);
      }
      feature = value.trim();
      i += 1;
    } else if (arg.startsWith('--feature=')) {
      const value = arg.slice('--feature='.length);
      if (value.trim() === '' || value.startsWith('-')) {
        throw new Error(`[FAIL-CLOSED] --feature requires a feature name (got ${JSON.stringify(value)})`);
      }
      feature = value.trim();
    } else {
      throw new Error(`[FAIL-CLOSED] Unknown argument: ${arg}`);
    }
  }
  if (!FEATURE_NAME_RE.test(feature)) {
    throw new Error(`[FAIL-CLOSED] --feature must be a single capsule directory name (got ${JSON.stringify(feature)})`);
  }
  return { feature, help, verifyLive, outputDir };
}

function gitText(root, args) {
  return spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000 });
}

function fail(message) {
  process.stderr.write(`[FAIL-CLOSED] ${message}\n`);
  return EXIT_INDETERMINATE;
}

// The Proof lives beside the capsule: specs/features/<f>/proofs while the feature
// is in flight, specs/archive/<f>/proofs after `loopx-flow merge` moved it. The
// committed (HEAD) copies are authoritative — the working tree is never consulted
// for the freshness verdict.
function proofRelCandidates(feature) {
  return capsuleRelCandidates(feature).map((rel) => `${rel}/proofs/${PROOF_JSON_NAME}`);
}

function contractRelCandidates(feature) {
  return capsuleRelCandidates(feature).map((rel) => `${rel}/04-contract.md`);
}

function resolveHeadRel(root, rels) {
  for (const rel of rels) {
    const res = gitText(root, ['cat-file', '-e', `HEAD:${rel}`]);
    if (res.status === 0) return rel;
  }
  return null;
}

function readHeadBlob(root, rel) {
  const res = spawnSync('git', ['-C', root, 'cat-file', 'blob', `HEAD:${rel}`], { timeout: 30000 });
  if (res.status !== 0) {
    const detail = res.stderr ? res.stderr.toString('utf8').trim() : '';
    return { ok: false, error: detail || `git cat-file blob HEAD:${rel} failed` };
  }
  return { ok: true, buffer: res.stdout };
}

// Kept as a thin absolute-path helper for call sites that only need the tree
// location to print a hint; the verdict itself never reads it.
function resolveProofDir(root, feature) {
  return capsuleRelCandidates(feature)
    .map((rel) => path.join(root, rel, 'proofs'))
    .find((dir) => fs.existsSync(dir)) || null;
}

function describeExpectedProofPath(feature) {
  return proofRelCandidates(feature).join(' or ');
}

// P3-4 / Stage B round 2 R-1f7c25d-F1: a clean committed tree is the only input
// a local FRESH may describe. Checked in two passes so the source scope keeps its
// fingerprint-aligned pathspec while the Proof directory and the contract — both
// EXCLUDED from the fingerprint — are inspected explicitly. Uncommitted edits
// there are the exact false-green the HEAD-bound verdict must refuse. Porcelain
// is restricted to pathspecs, so gitignored runtime artifacts under `.loopx/tmp`
// never count.
function porcelainPaths(root, pathspecs) {
  const res = gitText(root, ['status', '--porcelain', '--untracked-files=all', '--', ...pathspecs]);
  if (res.status !== 0) {
    return { ok: false, error: `unable to inspect the working tree (git status failed): ${(res.stderr || '').trim()}` };
  }
  return { ok: true, paths: res.stdout.split('\n').map((line) => line.trimEnd()).filter(Boolean) };
}

function scopeDirtyPaths(root, proofsRels, contractRels) {
  const source = porcelainPaths(root, sourceScopePaths(proofsRels));
  if (!source.ok) return source;
  const artifacts = porcelainPaths(root, [...proofsRels, ...contractRels]);
  if (!artifacts.ok) return artifacts;
  const seen = new Set();
  const paths = [];
  for (const entry of [...source.paths, ...artifacts.paths]) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    paths.push(entry);
  }
  return { ok: true, paths };
}

function dirtyPathKind(entry, proofsRels, contractRels) {
  // `git status --porcelain` lines look like `XY <path>` or, for renames,
  // `XY <old> -> <new>`.
  const body = entry.length > 3 ? entry.slice(3) : '';
  const unquoted = body.replace(/^"|"$/g, '');
  const target = unquoted.includes(' -> ') ? unquoted.split(' -> ').pop() : unquoted;
  const rel = target.replace(/^"|"$/g, '');
  if (contractRels.includes(rel)) return 'contract';
  if (proofsRels.some((proofRel) => rel === proofRel || rel.startsWith(`${proofRel}/`))) return 'proof';
  return 'source';
}

function printDirty(context) {
  const shown = context.paths.slice(0, DIRTY_PATH_LIMIT);
  const lines = [
    `[DIRTY] working tree has ${context.paths.length} uncommitted change(s) that the committed Proof does not describe:`,
    ...shown.map((entry) => {
      const kind = dirtyPathKind(entry, context.proofsRels, context.contractRels);
      const label = kind === 'proof' ? 'Proof artifact' : kind === 'contract' ? 'contract' : 'source scope';
      return `  [${label}] ${entry}`;
    }),
  ];
  if (context.paths.length > shown.length) lines.push(`  ... and ${context.paths.length - shown.length} more`);
  const proofDir = context.proofDir;
  const outputHint = proofDir ? path.relative(context.root, proofDir).split(path.sep).join('/') : '<capsule>/proofs';
  lines.push(
    '  Freshness is judged against HEAD, so uncommitted source/Proof/contract edits are not evidence.',
    '  Commit or discard these changes first; a green from an uncommitted tree would not describe what is delivered.',
    '  If they belong in the delivered tree, commit them and re-run Prove:',
    `    node skills/verification-harness/scripts/prove-cli-surface.js${context.feature === DEFAULT_FEATURE ? '' : ` --feature ${context.feature}`} --output-dir ${outputHint}`
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printStale(context) {
  const proofDir = context.proofDir;
  const outputHint = proofDir ? path.relative(context.root, proofDir).split(path.sep).join('/') : '<capsule>/proofs';
  const lines = [
    `[STALE] Proof is stale: bound_head=${context.recordedHead || '(unresolvable)'} current_head=${context.currentHead}`,
    `  recorded scope_fingerprint=${context.recordedFingerprint || '(not recomputable)'}`,
    `  current  scope_fingerprint=${context.currentFingerprint || '(not recomputable)'}`,
  ];
  if (context.note) lines.push(`  note: ${context.note}`);
  lines.push(
    '  Regenerate and commit the Proof in the same round:',
    `    node skills/verification-harness/scripts/prove-cli-surface.js${context.feature === DEFAULT_FEATURE ? '' : ` --feature ${context.feature}`} --output-dir ${outputHint}`,
    '    git add ' + outputHint,
    '    git commit -m "chore(verification-harness): refresh Proof after source-scope change"'
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}

function evaluate(root, feature) {
  const proofCandidates = proofRelCandidates(feature);
  const proofRel = resolveHeadRel(root, proofCandidates);
  if (!proofRel) {
    return { exitCode: fail(`committed Proof not found in HEAD for feature ${feature}: expected ${describeExpectedProofPath(feature)}. Freshness is judged against HEAD, so an uncommitted Proof is not evidence. Run node skills/verification-harness/scripts/prove-cli-surface.js --output-dir <capsule>/proofs and commit the artifacts.`) };
  }

  const proofBlob = readHeadBlob(root, proofRel);
  if (!proofBlob.ok) {
    return { exitCode: fail(`committed Proof in HEAD is not readable (${proofRel}): ${proofBlob.error}`) };
  }
  let proof;
  try {
    proof = JSON.parse(proofBlob.buffer.toString('utf8'));
  } catch (err) {
    return { exitCode: fail(`committed Proof is not readable JSON (${proofRel}): ${err.message}`) };
  }
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    return { exitCode: fail(`committed Proof is not a JSON object: ${proofRel}`) };
  }

  const recordedFingerprint = proof.scope_fingerprint;
  if (typeof recordedFingerprint !== 'string' || !SCOPE_FINGERPRINT_RE.test(recordedFingerprint)) {
    return { exitCode: fail(`committed Proof has no usable scope_fingerprint (${proofRel}); the Proof cannot be judged fresh.`) };
  }
  const recordedHead = typeof proof.bound_head === 'string' && HEX_DIGEST_RE.test(proof.bound_head) ? proof.bound_head : null;

  const currentHeadRes = gitText(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (currentHeadRes.status !== 0 || !currentHeadRes.stdout.trim()) {
    return { exitCode: fail(`unable to resolve the current HEAD commit in ${root}.`) };
  }
  const currentHead = currentHeadRes.stdout.trim();
  const proofsRels = proofScopeRels(feature);
  const contractRels = contractRelCandidates(feature);
  const proofDir = resolveProofDir(root, feature);

  // Recorded side #1: the manifest must be well-formed and, when `bound_head`
  // happens to be resolvable (PR time), must describe exactly that commit.
  const recorded = resolveRecordedScope(root, proof, proofsRels);
  if (!recorded.ok) {
    return { exitCode: fail(recorded.error) };
  }

  // Binding self-consistency #2: the Proof also binds the contract bytes. That
  // `contract_revision` is test 7's HARD red criterion; here it is a fail-closed
  // consistency check against the contract IN HEAD, so a Proof whose contract
  // binding does not match the committed repository is never reported fresh (it
  // must be regenerated in the round that changes the contract).
  const contractRel = resolveHeadRel(root, contractRels);
  if (!contractRel) {
    return { exitCode: fail(`no 04-contract.md found in HEAD for feature ${feature} (looked in ${contractRels.join(' and ')}); the committed Proof cannot be judged fresh.`) };
  }
  const contractBlob = readHeadBlob(root, contractRel);
  if (!contractBlob.ok) {
    return { exitCode: fail(`04-contract.md in HEAD is not readable (${contractRel}): ${contractBlob.error}`) };
  }
  const currentContractRevision = crypto.createHash('sha256').update(contractBlob.buffer).digest('hex');
  const recordedContractRevision = typeof proof.contract_revision === 'string' && proof.contract_revision.trim() !== ''
    ? proof.contract_revision
    : '(missing)';
  if (recordedContractRevision !== currentContractRevision) {
    return { exitCode: fail(`committed Proof contract_revision ${recordedContractRevision} does not match the ${contractRel} in HEAD (${currentContractRevision}); regenerate and commit the Proof in the same round as the contract change.`) };
  }

  // Recorded side #2: rebuild the scope-only tree from the manifest and
  // re-fingerprint it with the same empty-tree baseline and pathspec.
  const recordedScope = scopeFingerprintFromManifest(root, proofsRels, recorded.manifest);
  if (!recordedScope.ok) {
    if (recordedScope.reason === 'missing-objects') {
      // The blobs the manifest names are absent locally. That is either genuine
      // drift (the recorded scope content no longer exists anywhere in this
      // clone) or an incomplete repository. Distinguish by comparing the
      // manifest with the CURRENT scope tree: a manifest that differs from HEAD
      // proves the scope really moved, so report STALE instead of hiding a
      // drift behind "indeterminate". Neither branch may report fresh.
      const headManifest = scopeManifestFromRev(root, proofsRels, currentHead);
      if (headManifest && !scopeManifestEquals(headManifest, recorded.manifest)) {
        printStale({
          root,
          feature,
          proofDir,
          recordedHead,
          recordedFingerprint,
          currentHead,
          currentFingerprint: null,
          note: `the recorded scope content is no longer present locally: ${recordedScope.error}`,
        });
        return { exitCode: EXIT_STALE };
      }
      return { exitCode: fail(recordedScope.error) };
    }
    return { exitCode: fail(recordedScope.error) };
  }
  if (recordedScope.fingerprint !== recordedFingerprint) {
    return { exitCode: fail(`committed Proof scope_fingerprint does not match its own scope_manifest (rebuilt tree ${recordedScope.tree}); the Proof is corrupted or was edited. Regenerate and commit it.`) };
  }

  // P3-4 / Stage B round 2 R-1f7c25d-F1: the recorded Proof is internally sound;
  // now decide whether a local FRESH would be honest. Uncommitted edits in the
  // source scope, in the Proof artifacts, or in `04-contract.md` mean the tree the
  // developer is about to deliver is not the tree HEAD describes, so report
  // [DIRTY] (exit 1) instead of a false green. CI is unaffected: its checkout is
  // clean, so only a genuinely stale Proof can fail there.
  const dirty = scopeDirtyPaths(root, proofsRels, contractRels);
  if (!dirty.ok) {
    return { exitCode: fail(dirty.error) };
  }
  if (dirty.paths.length > 0) {
    printDirty({ root, feature, proofDir, paths: dirty.paths, proofsRels, contractRels });
    return { exitCode: EXIT_STALE };
  }

  // Current side: the same projection of HEAD.
  const currentFingerprint = sourceScopeFingerprint(root, proofsRels, 'HEAD');
  if (!currentFingerprint) {
    return { exitCode: fail('unable to recompute the current HEAD source-scope fingerprint.') };
  }

  // VerifyTree L1 read-only leaf-evidence verdict check (LoopX remains sole state
  // control plane; this gate only inspects committed Proof JSON in HEAD):
  // A Proof whose hashes match HEAD must still fail closed when any required
  // leaf failed, is unavailable (`verified_unreachable` / `partial`), or marks
  // `not_applicable` without an explicit condition/reason.
  const leafVerdict = validateProofLeafVerdict(proof);
  if (!leafVerdict.ok) {
    return { exitCode: fail(leafVerdict.error) };
  }

  if (currentFingerprint === recordedFingerprint) {
    const headLabel = recorded.resolvedHead
      ? `bound_head=${recordedHead} (resolved)`
      : `bound_head=${recordedHead} (unresolvable in this clone: recorded scope rebuilt from scope_manifest)`;
    process.stdout.write(`[FRESH] Proof is fresh: ${headLabel} current_head=${currentHead} scope_fingerprint=${recordedFingerprint}\n`);
    return { exitCode: EXIT_FRESH };
  }

  printStale({
    root,
    feature,
    proofDir,
    recordedHead,
    recordedFingerprint,
    currentHead,
    currentFingerprint,
    note: null,
  });
  return { exitCode: EXIT_STALE };
}

const PROOF_LEAF_STATUSES = new Set([
  'passed',
  'failed',
  'verified_unreachable',
  'unavailable',
  'not_applicable',
]);

function validateProofLeafVerdict(proof) {
  // A Proof that omits `steps`/`overall_status` is indistinguishable from a
  // healthy one unless absence itself is rejected: the Proof directory is not
  // part of `scope_fingerprint`, so deleting those fields used to keep
  // `[FRESH]` (review P1). Absence and unknown leaf statuses fail closed.
  const steps = Array.isArray(proof.steps) ? proof.steps : null;
  if (!steps || steps.length === 0) {
    return {
      ok: false,
      error: 'VerifyTree leaf status=invalid: legacy Proof artifact has no steps[] leaves; a Proof without leaf evidence cannot be certified [FRESH].',
    };
  }
  {
    const unknownSteps = steps
      .filter((s) => !s || typeof s.status !== 'string' || !PROOF_LEAF_STATUSES.has(s.status.trim()))
      .map((s) => (s && (s.id || s.name)) || '(unnamed)');
    if (unknownSteps.length > 0) {
      return {
        ok: false,
        error: `VerifyTree leaf status=invalid: committed Proof has step(s) without a recognized status [${unknownSteps.join(', ')}]; expected one of ${[...PROOF_LEAF_STATUSES].join('/')}.`,
      };
    }
    const failedSteps = steps
      .filter((s) => s.status.trim() === 'failed')
      .map((s) => s.id || s.name || '(unnamed)');
    if (failedSteps.length > 0) {
      return {
        ok: false,
        error: `VerifyTree leaf status=failed: legacy Proof artifact has failing step(s) [${failedSteps.join(', ')}] and cannot be certified [FRESH].`,
      };
    }
    const unavailableSteps = steps
      .filter((s) => s.status.trim() === 'verified_unreachable' || s.status.trim() === 'unavailable')
      .map((s) => s.id || s.name || '(unnamed)');
    if (unavailableSteps.length > 0) {
      return {
        ok: false,
        error: `VerifyTree leaf status=unavailable: legacy Proof artifact has unreachable/unavailable step(s) [${unavailableSteps.join(', ')}] and cannot be certified [FRESH].`,
      };
    }
    const ungroundedNA = steps
      .filter((s) => s.status.trim() === 'not_applicable' && !(typeof s.reason === 'string' && s.reason.trim()) && !(typeof s.condition === 'string' && s.condition.trim()))
      .map((s) => s.id || s.name || '(unnamed)');
    if (ungroundedNA.length > 0) {
      return {
        ok: false,
        error: `VerifyTree leaf status=not_applicable without explicit reason/condition: [${ungroundedNA.join(', ')}].`,
      };
    }
  }
  const st = typeof proof.overall_status === 'string' ? proof.overall_status.trim() : '';
  if (st === 'failed') {
    return {
      ok: false,
      error: 'VerifyTree leaf status=failed: legacy Proof artifact overall_status is "failed" and cannot be certified [FRESH].',
    };
  }
  if (st === 'partial') {
    return {
      ok: false,
      error: 'VerifyTree leaf status=unavailable: legacy Proof artifact overall_status is "partial" (incomplete evidence) and cannot be certified [FRESH].',
    };
  }
  if (st !== 'passed') {
    return {
      ok: false,
      error: `VerifyTree leaf status=invalid: committed Proof overall_status=${JSON.stringify(proof.overall_status)} (expected "passed").`,
    };
  }
  return { ok: true };
}

/**
 * Machine-generated Proof artifacts must never be tracked by Git (ADR-0034 D2).
 * @param {string} root
 * @returns {{ ok: boolean, tracked: string[] }}
 */
function trackedProofArtifacts(root) {
  const res = gitText(root, ['ls-files', '--', '*cli-surface-proof.json', '*cli-surface-proof.md']);
  if (res.status !== 0) return { ok: false, tracked: [] };
  const tracked = res.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  return { ok: tracked.length === 0, tracked };
}

/**
 * ADR-0034 D2 `--verify-live`: run the cli-surface oracle against the current HEAD
 * into a runtime/CI temp directory, then certify the *emitted* Proof. Nothing is
 * committed; the artifact lives only for the duration of the gate.
 *
 * @param {string} root
 * @param {string} feature
 * @param {string} [outputDir]
 * @returns {number} exit code
 */
function verifyLive(root, feature, outputDir) {
  const pre = trackedProofArtifacts(root);
  if (!pre.ok) {
    return fail(
      `Proof artifacts must not be tracked by Git (ADR-0034 D2): ${pre.tracked.join(', ')}. `
      + 'Remove them with `git rm --cached` and keep the runtime receipt under .loopx/state/verify-tree/.',
    );
  }
  // Runtime/CI scratch lives outside the repository AND outside LOOPX_TMP_DIR
  // (the Prove sandbox root). $RUNNER_TEMP in CI, ~/.cache locally.
  const scratchBase = process.env.RUNNER_TEMP || path.join(os.homedir(), '.cache', 'loopx-workflow');
  const outDir = path.resolve(outputDir || path.join(scratchBase, 'cli-surface-proof'));
  const script = process.env.LOOPX_PROVE_CLI_SURFACE
    || path.join(root, 'skills', 'verification-harness', 'scripts', 'prove-cli-surface.js');
  if (!fs.existsSync(script)) {
    return fail(`cli-surface oracle not found at ${script}; cannot verify live.`);
  }
  const run = spawnSync(process.execPath, [script, '--feature', feature, '--output-dir', outDir], {
    cwd: root,
    stdio: 'inherit',
    timeout: 30 * 60 * 1000,
    env: { ...process.env, LOOPX_USAGE_PING: '0' },
  });
  if (run.error) return fail(`cli-surface oracle failed to spawn: ${run.error.message}`);
  if (run.status !== 0) {
    return fail(`cli-surface oracle exited ${run.status === null ? `by signal ${run.signal}` : run.status}; live Proof is not certifiable.`);
  }
  const proofPath = path.join(outDir, PROOF_JSON_NAME);
  let proof;
  try {
    proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  } catch (err) {
    return fail(`live Proof is not readable JSON at ${proofPath}: ${err.message}`);
  }
  const leafVerdict = validateProofLeafVerdict(proof);
  if (!leafVerdict.ok) return fail(leafVerdict.error);
  // P2-7: the Proof must certify *this* HEAD. A live Proof for an older commit
  // (or a hand-written `bound_head`) must never pass the freshness gate.
  const headRes = gitText(root, ['rev-parse', 'HEAD']);
  const currentHead = headRes.status === 0 ? headRes.stdout.trim() : '';
  if (!currentHead) {
    return fail('cannot resolve the current git HEAD; live Proof freshness is unverifiable.');
  }
  const proofHead = String(proof.bound_head || '').trim().toLowerCase();
  if (proofHead !== currentHead.toLowerCase()) {
    return fail(
      `live Proof bound_head=${JSON.stringify(String(proof.bound_head || ''))} does not match current HEAD ${currentHead}.`,
    );
  }
  if (proof.overall_status !== 'passed') {
    return fail(`live Proof overall_status=${JSON.stringify(proof.overall_status)} (expected "passed").`);
  }
  const post = trackedProofArtifacts(root);
  if (!post.ok) {
    return fail(`live Prove wrote a tracked artifact: ${post.tracked.join(', ')}.`);
  }
  process.stdout.write(
    `[FRESH-LIVE] live cli-surface Proof passed: feature=${feature} head=${String(proof.bound_head || '').slice(0, 12)} `
    + `steps=${proof.steps.length} output=${path.relative(root, proofPath).split(path.sep).join('/')}\n`,
  );
  return EXIT_FRESH;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n${HELP_TEXT}\n`);
    process.exit(EXIT_INDETERMINATE);
  }
  if (parsed.help) {
    process.stdout.write(`${HELP_TEXT}\n`);
    process.exit(EXIT_FRESH);
  }

  let root;
  try {
    root = resolveRepoRoot(process.cwd(), { strict: true });
  } catch (err) {
    process.stderr.write(`[FAIL-CLOSED] ${err.message}\n`);
    process.exit(EXIT_INDETERMINATE);
  }

  if (parsed.verifyLive) {
    process.exit(verifyLive(root, parsed.feature, parsed.outputDir));
  }

  const result = evaluate(root, parsed.feature);
  process.exit(result.exitCode);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  proofRelCandidates,
  contractRelCandidates,
  resolveProofDir,
  evaluate,
  verifyLive,
  trackedProofArtifacts,
  validateProofLeafVerdict,
  EXIT_FRESH,
  EXIT_STALE,
  EXIT_INDETERMINATE,
};
