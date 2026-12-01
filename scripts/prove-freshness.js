#!/usr/bin/env node
'use strict';
/**
 * prove-freshness.js — SCOPE-WIDE layered freshness gate for the committed
 * verification Proof (ADR-0011 decision 5 / TRE-174 D3).
 *
 * `prove-cli-surface.js` projects a Proof from a source tree and records
 * `scope_fingerprint` (content-addressed source-scope projection) plus
 * `bound_head` (the exact commit of that projection) and `bound_tree` (its root
 * tree object). This command answers one question at delivery time and on
 * scheduled `main` sweeps:
 *
 *   does the committed Proof still describe the CURRENT HEAD source tree?
 *
 * Both sides are recomputed with the production scope definition — the recorded
 * `scope_fingerprint` field alone is never trusted, and `source_head` is never
 * consulted:
 *
 *   recorded  = SHA256(empty-tree .. proof.bound_head)  restricted to scope
 *   current   = SHA256(empty-tree .. HEAD)              restricted to scope
 *
 * Exit codes (fail-closed contract):
 *   0  FRESH       two independently recomputed fingerprints are identical
 *   1  STALE       they differ ("[STALE]" + both heads + regeneration hint)
 *   2  INDETERMINATE / FAIL-CLOSED
 *                  no Proof, missing/invalid `bound_head`, unresolvable binding
 *                  (neither `bound_head` nor `bound_tree` present locally, e.g. a
 *                  shallow clone), unreadable Proof, or a Proof whose recorded
 *                  `scope_fingerprint` does not match its own recorded tree
 *                  (tampered/corrupted). Never reported fresh.
 *
 * Squash-merge note: `loopx-flow merge` squash-merges, so the PR commits vanish
 * from `main` while the squash commit keeps the PR head TREE byte-identically.
 * `bound_tree` therefore keeps the recorded projection resolvable on `main`; a
 * commit-only binding would redden every post-merge run.
 *
 * The two gates this command complements (D2, `tests/unit/verification-harness.test.js`):
 *   - test 7 = tree-bound self-consistency of the committed Proof (no false red
 *     on unrelated source commits that land after the Proof was generated);
 *   - `contract_revision` remains a HARD red criterion in test 7.
 * Freshness across `main` drift is enforced HERE: as a required status check on
 * pull requests (`.github/workflows/proof-freshness.yml`) and by the scheduled
 * sweep on `main`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveRepoRoot } = require('../lib/paths');
const {
  DEFAULT_FEATURE,
  capsuleRelCandidates,
  proofScopeRels,
  resolveProofBindingTree,
  sourceScopeFingerprint,
} = require('../skills/verification-harness/scripts/prove-cli-surface');

const HELP_TEXT = [
  'Usage: node scripts/prove-freshness.js [--feature <name>] [-h|--help]',
  '',
  'Reads the committed Proof of <name> (default verification-harness), recomputes',
  'the source-scope fingerprint of its recorded `bound_head` tree and of the',
  'current HEAD tree, and compares them.',
  '',
  'Exit codes:',
  '  0  fresh          the committed Proof still describes HEAD',
  '  1  stale          the source scope drifted; regenerate and commit the Proof',
  '  2  indeterminate  missing/invalid/unresolvable Proof binding (fail-closed)',
].join('\n');

const EXIT_FRESH = 0;
const EXIT_STALE = 1;
const EXIT_INDETERMINATE = 2;

const FEATURE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HEX_DIGEST_RE = /^[0-9a-f]{40,64}$/;
const SCOPE_FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const PROOF_JSON_NAME = 'cli-surface-proof.json';

function parseArgs(argv) {
  let feature = DEFAULT_FEATURE;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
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
  return { feature, help };
}

function gitText(root, args) {
  return spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000 });
}

function fail(message) {
  process.stderr.write(`[FAIL-CLOSED] ${message}\n`);
  return EXIT_INDETERMINATE;
}

// The Proof lives beside the capsule: specs/features/<f>/proofs while the feature
// is in flight, specs/archive/<f>/proofs after `loopx-flow merge` moved it.
function resolveProofPath(root, feature) {
  const candidates = capsuleRelCandidates(feature).map((rel) => path.join(root, rel, 'proofs', PROOF_JSON_NAME));
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function resolveProofDir(root, feature) {
  return capsuleRelCandidates(feature)
    .map((rel) => path.join(root, rel, 'proofs'))
    .find((dir) => fs.existsSync(dir)) || null;
}

function describeExpectedProofPath(feature) {
  return capsuleRelCandidates(feature)
    .map((rel) => `${rel}/proofs/${PROOF_JSON_NAME}`)
    .join(' or ');
}

function evaluate(root, feature) {
  const proofPath = resolveProofPath(root, feature);
  if (!proofPath) {
    return { exitCode: fail(`committed Proof not found for feature ${feature}: expected ${describeExpectedProofPath(feature)}. Run node skills/verification-harness/scripts/prove-cli-surface.js --output-dir <capsule>/proofs and commit the artifacts.`) };
  }

  let proof;
  try {
    proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  } catch (err) {
    return { exitCode: fail(`committed Proof is not readable JSON (${path.relative(root, proofPath)}): ${err.message}`) };
  }
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    return { exitCode: fail(`committed Proof is not a JSON object: ${path.relative(root, proofPath)}`) };
  }

  const recordedHead = proof.bound_head;
  if (typeof recordedHead !== 'string' || !HEX_DIGEST_RE.test(recordedHead)) {
    return { exitCode: fail(`committed Proof has no usable bound_head (${path.relative(root, proofPath)}); the Proof cannot be judged fresh. Regenerate it with the current prove-cli-surface.js.`) };
  }
  // The recorded projection is preferred as `bound_head`, but a squash merge
  // discards PR commits while keeping their tree; `bound_tree` is the durable,
  // content-addressed fallback. Neither resolving = fail closed.
  const binding = resolveProofBindingTree(root, proof);
  if (!binding) {
    return { exitCode: fail(`committed Proof binding is not resolvable: bound_head ${recordedHead} and bound_tree ${JSON.stringify(proof.bound_tree)} are absent from this repository (shallow clone or corrupted Proof); refusing to report freshness. Fetch the full history (actions/checkout fetch-depth: 0) and retry.`) };
  }

  const recordedFingerprint = proof.scope_fingerprint;
  if (typeof recordedFingerprint !== 'string' || !SCOPE_FINGERPRINT_RE.test(recordedFingerprint)) {
    return { exitCode: fail(`committed Proof has no usable scope_fingerprint (${path.relative(root, proofPath)}); the Proof cannot be judged fresh.`) };
  }

  const proofsRels = proofScopeRels(feature);

  // Side A: the recorded tree. A Proof whose recorded fingerprint does not match
  // its own bound tree was tampered with or produced by a different scope
  // definition — never a "stale" verdict, always fail-closed.
  const boundFingerprint = sourceScopeFingerprint(root, proofsRels, binding.treeish);
  if (!boundFingerprint) {
    return { exitCode: fail(`unable to recompute the source-scope fingerprint of the recorded binding (${binding.kind}:${binding.treeish}).`) };
  }
  if (boundFingerprint !== recordedFingerprint) {
    return { exitCode: fail(`committed Proof scope_fingerprint does not match its own bound tree (${binding.treeish}); the Proof is corrupted or was edited. Regenerate and commit it.`) };
  }

  // Side B: the current tree.
  const currentHead = gitText(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (currentHead.status !== 0 || !currentHead.stdout.trim()) {
    return { exitCode: fail(`unable to resolve the current HEAD commit in ${root}.`) };
  }
  const currentSha = currentHead.stdout.trim();
  const currentFingerprint = sourceScopeFingerprint(root, proofsRels, 'HEAD');
  if (!currentFingerprint) {
    return { exitCode: fail('unable to recompute the current HEAD source-scope fingerprint.') };
  }

  if (currentFingerprint === recordedFingerprint) {
    process.stdout.write(`[FRESH] Proof is fresh: bound_head=${recordedHead} (${binding.kind}) current_head=${currentSha} scope_fingerprint=${recordedFingerprint}\n`);
    return { exitCode: EXIT_FRESH };
  }

  const proofDir = resolveProofDir(root, feature);
  const outputHint = proofDir ? path.relative(root, proofDir).split(path.sep).join('/') : '<capsule>/proofs';
  process.stdout.write([
    `[STALE] Proof is stale: bound_head=${recordedHead} (${binding.kind}:${binding.treeish}) current_head=${currentSha}`,
    `  recorded scope_fingerprint=${recordedFingerprint}`,
    `  current  scope_fingerprint=${currentFingerprint}`,
    '  Regenerate and commit the Proof in the same round:',
    `    node skills/verification-harness/scripts/prove-cli-surface.js${feature === DEFAULT_FEATURE ? '' : ` --feature ${feature}`} --output-dir ${outputHint}`,
    '    git add ' + outputHint,
    '    git commit -m "chore(verification-harness): refresh Proof after source-scope change"',
  ].join('\n') + '\n');
  return { exitCode: EXIT_STALE };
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

  const result = evaluate(root, parsed.feature);
  process.exit(result.exitCode);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  resolveProofPath,
  evaluate,
  EXIT_FRESH,
  EXIT_STALE,
  EXIT_INDETERMINATE,
};
