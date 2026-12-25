#!/usr/bin/env node
'use strict';
/**
 * prove-freshness.js — live cli-surface Proof freshness gate (ADR-0034 D2,
 * ADR-0035 D3.1).
 *
 * Only the live path is legal: `--verify-live` runs the cli-surface oracle
 * against the current HEAD into a runtime directory, validates every leaf
 * verdict and the same-HEAD binding, and asserts that no Proof artifact is
 * tracked by Git. The legacy mode that re-read a committed `cli-surface-proof`
 * from HEAD was retired in Wave 2: invoking without `--verify-live` fails closed
 * with exit code 2 and prints the repair command.
 *
 * Exit codes (fail-closed contract):
 *   0  FRESH-LIVE    live Proof passed, bound to HEAD, every leaf certifiable
 *   1  STALE / DIRTY the oracle refused a dirty workspace (nothing is certified)
 *   2  INDETERMINATE / FAIL-CLOSED
 *                    missing `--verify-live`, unknown argument, missing/
 *                    unreadable live Proof, non-certifiable leaf verdict
 *                    (`overall_status` not `passed`, `failed`/`unavailable`
 *                    leaf, ungrounded `not_applicable`, missing `steps[]`),
 *                    `bound_head` !== HEAD, or a tracked Proof artifact
 *
 * Runtime output never enters the Git worktree: without `--output-dir` the
 * artifacts land in `$LOOPX_TMP_DIR/cli-surface-proof` (project-local runtime
 * dir `.loopx/tmp` by default). The oracle itself writes into an isolated
 * scratch directory outside its disposable sandbox, and the artifacts are copied
 * to the destination after the run proves they survived cleanup.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveRepoRoot, resolveTmpDir } = require('../lib/paths');
const { DEFAULT_FEATURE } = require('../lib/workflows/prove-surface');

const HELP_TEXT = [
  'Usage: node scripts/prove-freshness.js --verify-live [--feature <name>] [--output-dir <dir>] [-h|--help]',
  '',
  '`--verify-live` is the only supported mode (ADR-0034 D2 / ADR-0035 D3.1): it runs',
  'the cli-surface oracle against the current HEAD, validates every leaf verdict and',
  'the same-HEAD binding, and asserts that no cli-surface-proof artifact is tracked.',
  'It never reads a committed Proof: the legacy committed-Proof mode is retired and',
  'calling this script without `--verify-live` exits 2 with a repair instruction.',
  '',
  'Repair: run `npm run prove:freshness` (equivalent to --verify-live), or call',
  '`node scripts/prove-freshness.js --verify-live [--feature <name>] [--output-dir <dir>]`.',
  '',
  'Without --output-dir the live Proof is written to $LOOPX_TMP_DIR/cli-surface-proof',
  '(Git-ignored runtime directory, never inside tracked source).',
  '',
  'Exit codes:',
  '  0  fresh-live     live Proof passed and is bound to the current HEAD',
  '  1  stale/dirty    the oracle refused a dirty workspace',
  '  2  indeterminate  fail-closed: missing --verify-live, invalid/bound-mismatched Proof,',
  '                    non-certifiable leaf verdict, or a tracked Proof artifact',
].join('\n');

const LEGACY_RETIRED_TEXT = [
  '[FAIL-CLOSED] legacy committed-Proof freshness mode is retired (ADR-0035 D3.1): --verify-live is required.',
  'Repair: npm run prove:freshness',
  'Or:     node scripts/prove-freshness.js --verify-live [--feature <name>] [--output-dir <dir>]',
].join('\n');

const EXIT_FRESH = 0;
const EXIT_STALE = 1;
const EXIT_INDETERMINATE = 2;

const FEATURE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROOF_JSON_NAME = 'cli-surface-proof.json';
const PROOF_MD_NAME = 'cli-surface-proof.md';
const PROOF_ARTIFACT_FILES = [PROOF_JSON_NAME, PROOF_MD_NAME];
const LOOPX_DIR = '.loopx';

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

const PROOF_LEAF_STATUSES = new Set([
  'passed',
  'failed',
  'verified_unreachable',
  'unavailable',
  'not_applicable',
]);

function validateProofLeafVerdict(proof) {
  // A Proof that omits `steps`/`overall_status` is indistinguishable from a
  // healthy one unless absence itself is rejected. Absence and unknown leaf
  // statuses fail closed.
  const steps = Array.isArray(proof.steps) ? proof.steps : null;
  if (!steps || steps.length === 0) {
    return {
      ok: false,
      error: 'VerifyTree leaf status=invalid: Proof has no steps[] leaves; a Proof without leaf evidence cannot be certified [FRESH].',
    };
  }
  const unknownSteps = steps
    .filter((s) => !s || typeof s.status !== 'string' || !PROOF_LEAF_STATUSES.has(s.status.trim()))
    .map((s) => (s && (s.id || s.name)) || '(unnamed)');
  if (unknownSteps.length > 0) {
    return {
      ok: false,
      error: `VerifyTree leaf status=invalid: Proof has step(s) without a recognized status [${unknownSteps.join(', ')}]; expected one of ${[...PROOF_LEAF_STATUSES].join('/')}.`,
    };
  }
  const failedSteps = steps
    .filter((s) => s.status.trim() === 'failed')
    .map((s) => s.id || s.name || '(unnamed)');
  if (failedSteps.length > 0) {
    return {
      ok: false,
      error: `VerifyTree leaf status=failed: Proof has failing step(s) [${failedSteps.join(', ')}] and cannot be certified [FRESH].`,
    };
  }
  const unavailableSteps = steps
    .filter((s) => s.status.trim() === 'verified_unreachable' || s.status.trim() === 'unavailable')
    .map((s) => s.id || s.name || '(unnamed)');
  if (unavailableSteps.length > 0) {
    return {
      ok: false,
      error: `VerifyTree leaf status=unavailable: Proof has unreachable/unavailable step(s) [${unavailableSteps.join(', ')}] and cannot be certified [FRESH].`,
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
  const st = typeof proof.overall_status === 'string' ? proof.overall_status.trim() : '';
  if (st === 'failed') {
    return {
      ok: false,
      error: 'VerifyTree leaf status=failed: Proof overall_status is "failed" and cannot be certified [FRESH].',
    };
  }
  if (st === 'partial') {
    return {
      ok: false,
      error: 'VerifyTree leaf status=unavailable: Proof overall_status is "partial" (incomplete evidence) and cannot be certified [FRESH].',
    };
  }
  if (st !== 'passed') {
    return {
      ok: false,
      error: `VerifyTree leaf status=invalid: Proof overall_status=${JSON.stringify(proof.overall_status)} (expected "passed").`,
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

/** @param {string} root */
function resolveDefaultOutputDir(root) {
  return path.join(resolveTmpDir(root), 'cli-surface-proof');
}

/** @param {string} root @param {string} target */
function isInsideDir(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * ADR-0034 D2 / ADR-0035 D3.1 `--verify-live`: run the cli-surface oracle against
 * the current HEAD, then certify the emitted Proof. Nothing is committed; the
 * artifact lives only in a runtime directory and is asserted untracked.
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

  const explicitOutput = typeof outputDir === 'string' && outputDir.trim() !== '';
  const outDir = path.resolve(explicitOutput ? outputDir : resolveDefaultOutputDir(root));
  if (!explicitOutput && isInsideDir(root, outDir)) {
    const rel = path.relative(root, outDir).split(path.sep).join('/');
    if (rel !== LOOPX_DIR && !rel.startsWith(`${LOOPX_DIR}/`)) {
      return fail(
        `default live Proof output ${rel} would enter the Git worktree; set LOOPX_TMP_DIR outside the repository or pass --output-dir <dir>.`,
      );
    }
  }

  // The oracle refuses an --output-dir inside its disposable sandbox root
  // (LOOPX_TMP_DIR). For the default destination (`$LOOPX_TMP_DIR/cli-surface-proof`)
  // it writes into an isolated scratch directory outside the repository and we
  // copy the two artifacts to the destination once the run proved they survived.
  let oracleOutDir = outDir;
  let stagingDir = '';
  if (!explicitOutput) {
    const scratchBase = process.env.RUNNER_TEMP || path.join(os.homedir(), '.cache', 'loopx-workflow');
    fs.mkdirSync(scratchBase, { recursive: true });
    stagingDir = fs.mkdtempSync(path.join(scratchBase, 'cli-surface-proof-'));
    oracleOutDir = stagingDir;
  }

  const script = process.env.LOOPX_PROVE_CLI_SURFACE
    || path.join(root, 'skills', 'verification-harness', 'scripts', 'prove-cli-surface.js');
  if (!fs.existsSync(script)) {
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
    return fail(`cli-surface oracle not found at ${script}; cannot verify live.`);
  }

  let run;
  try {
    run = spawnSync(process.execPath, [script, '--feature', feature, '--output-dir', oracleOutDir], {
      cwd: root,
      stdio: ['ignore', 'inherit', 'pipe'],
      timeout: 30 * 60 * 1000,
      env: { ...process.env, LOOPX_USAGE_PING: '0' },
    });
    const oracleStderr = run.stderr ? run.stderr.toString('utf8') : '';
    if (oracleStderr) process.stderr.write(oracleStderr);
    if (run.error) return fail(`cli-surface oracle failed to spawn: ${run.error.message}`);
    if (run.status !== 0) {
      if (/source workspace is dirty|\[DIRTY\]/i.test(oracleStderr)) {
        process.stdout.write(
          '[DIRTY] live Proof cannot certify a dirty workspace: commit or clean the changes, then re-run npm run prove:freshness.\n',
        );
        return EXIT_STALE;
      }
      return fail(`cli-surface oracle exited ${run.status === null ? `by signal ${run.signal}` : run.status}; live Proof is not certifiable.`);
    }
    if (stagingDir) {
      fs.mkdirSync(outDir, { recursive: true });
      for (const name of PROOF_ARTIFACT_FILES) {
        const source = path.join(stagingDir, name);
        if (fs.existsSync(source)) fs.copyFileSync(source, path.join(outDir, name));
      }
    }
  } finally {
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  const proofPath = path.join(outDir, PROOF_JSON_NAME);
  let proof;
  try {
    proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  } catch (err) {
    return fail(`live Proof is not readable JSON at ${proofPath}: ${err.message}`);
  }
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    return fail(`live Proof at ${proofPath} is not a JSON object.`);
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
  if (!parsed.verifyLive) {
    process.stderr.write(`${LEGACY_RETIRED_TEXT}\n`);
    process.exit(EXIT_INDETERMINATE);
  }

  let root;
  try {
    root = resolveRepoRoot(process.cwd(), { strict: true });
  } catch (err) {
    process.stderr.write(`[FAIL-CLOSED] ${err.message}\n`);
    process.exit(EXIT_INDETERMINATE);
  }

  process.exit(verifyLive(root, parsed.feature, parsed.outputDir || undefined));
}

if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  resolveDefaultOutputDir,
  verifyLive,
  trackedProofArtifacts,
  validateProofLeafVerdict,
  EXIT_FRESH,
  EXIT_STALE,
  EXIT_INDETERMINATE,
};
