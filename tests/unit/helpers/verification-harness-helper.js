'use strict';
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createFakeBin, fastCopyDir } = require('./fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const HARNESS_DIR = path.join(PROJECT_ROOT, 'skills/verification-harness');
const PROVE_SCRIPT = path.join(HARNESS_DIR, 'scripts/prove-cli-surface.js');
const FRESHNESS_SCRIPT = path.join(PROJECT_ROOT, 'scripts/prove-freshness.js');
const PROVE_MODULE = require(PROVE_SCRIPT);

const FEATURE_NAME = 'verification-harness';
const CAPSULE_RELS = [`specs/features/${FEATURE_NAME}`, `specs/archive/${FEATURE_NAME}`];
const PROOF_ARTIFACTS_DIRS = CAPSULE_RELS.map((rel) => `${rel}/proofs`);

function firstExistingRel(root, rels) {
  return rels.find((rel) => fs.existsSync(path.join(root, rel))) || rels[0];
}
// ADR-0034 retires the committed proofs/ directory, so resolve the capsule by
// its contract rather than by the presence of a Proof artifact.
function capsuleDirFor(root) {
  const rel = CAPSULE_RELS.find((candidate) => fs.existsSync(path.join(root, candidate, '04-contract.md')))
    || CAPSULE_RELS.find((candidate) => fs.existsSync(path.join(root, candidate)))
    || CAPSULE_RELS[0];
  return path.join(root, rel);
}
const PROOF_ARTIFACTS_DIR = `${path.relative(PROJECT_ROOT, capsuleDirFor(PROJECT_ROOT)).split(path.sep).join('/')}/proofs`;

const tempDirs = [];
function cleanupTempDirs() {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let cachedSourceTemplate = null;
process.on('exit', () => {
  if (cachedSourceTemplate) {
    try { fs.rmSync(cachedSourceTemplate, { recursive: true, force: true }); } catch (_) {}
  }
});

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function fileDigestOrNull(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return sha256File(filePath);
}

function isHex64(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function makeScratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(root, args) {
  const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function outsideProofDirtyCount() {
  const status = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`)], { encoding: 'utf8' });
  if (status.status !== 0) return -1;
  return status.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean).length;
}

function independentScopeFingerprint(root, rev = 'HEAD', env) {
  const emptyTree = spawnSync('git', ['-C', root, 'hash-object', '-t', 'tree', '/dev/null'], { encoding: 'utf8', ...(env ? { env } : {}) });
  assert.strictEqual(emptyTree.status, 0, `git hash-object empty tree failed: ${emptyTree.stderr}`);
  const emptyTreeSha = emptyTree.stdout.trim();
  const diffRes = spawnSync('git', ['-C', root, 'diff', '--no-color', '--binary', emptyTreeSha, rev, '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`), ':(exclude)docs/**', ':(exclude)*.md'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
  assert.strictEqual(diffRes.status, 0, 'independent git diff must succeed');
  return crypto.createHash('sha256').update(diffRes.stdout, 'utf8').digest('hex');
}

function independentScopeManifest(root, rev = 'HEAD') {
  const emptyTree = spawnSync('git', ['-C', root, 'hash-object', '-t', 'tree', '/dev/null'], { encoding: 'utf8' });
  assert.strictEqual(emptyTree.status, 0, `git hash-object empty tree failed: ${emptyTree.stderr}`);
  const res = spawnSync('git', ['-C', root, 'diff', '--raw', '-z', '--no-abbrev', '--no-color', emptyTree.stdout.trim(), rev, '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`), ':(exclude)docs/**', ':(exclude)*.md'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.strictEqual(res.status, 0, `independent raw diff failed: ${res.stderr}`);
  const fields = res.stdout.split('\0');
  const entries = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (!fields[i]) break;
    const meta = fields[i].slice(1).split(' ');
    entries.push({ path: fields[i + 1], mode: meta[1], blob: meta[3] });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

function commitAll(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

function buildSourceTemplate() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vh-src-tpl-'));
  for (const dir of ['bin', 'lib', 'scripts', 'skills', 'specs']) {
    fastCopyDir(path.join(PROJECT_ROOT, dir), path.join(root, dir));
  }
  for (const file of ['package.json', '.gitignore']) {
    fs.copyFileSync(path.join(PROJECT_ROOT, file), path.join(root, file));
  }
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'prove-test@example.com']);
  git(root, ['config', 'user.name', 'prove-test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'chore: source copy baseline']);
  return root;
}

function prepareSourceCopy(scratchRoot) {
  const root = path.join(scratchRoot, 'source-repo');
  if (process.platform === 'darwin') {
    if (!cachedSourceTemplate) cachedSourceTemplate = buildSourceTemplate();
    fastCopyDir(cachedSourceTemplate, root);
    return root;
  }
  fs.mkdirSync(root, { recursive: true });
  for (const dir of ['bin', 'lib', 'scripts', 'skills', 'specs']) {
    fs.cpSync(path.join(PROJECT_ROOT, dir), path.join(root, dir), { recursive: true });
  }
  for (const file of ['package.json', '.gitignore']) {
    fs.copyFileSync(path.join(PROJECT_ROOT, file), path.join(root, file));
  }
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'prove-test@example.com']);
  git(root, ['config', 'user.name', 'prove-test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'chore: source copy baseline']);
  return root;
}

function makeSquashMergedProofFixture(prefix) {
  const scratchRoot = makeScratch(prefix);
  const origin = path.join(scratchRoot, 'origin-repo');
  const proofsRel = `specs/archive/${FEATURE_NAME}/proofs`;
  const contractRel = `specs/archive/${FEATURE_NAME}/04-contract.md`;
  fs.mkdirSync(path.join(origin, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(origin, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(origin, proofsRel), { recursive: true });
  fs.writeFileSync(path.join(origin, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(origin, 'bin/run.sh'), '#!/usr/bin/env bash\necho run\n');
  fs.writeFileSync(path.join(origin, contractRel), '# Contract: fixture\n');
  git(origin, ['init', '-q', '-b', 'main']);
  git(origin, ['config', 'user.email', 'squash-fixture@example.com']);
  git(origin, ['config', 'user.name', 'squash-fixture']);
  git(origin, ['config', 'commit.gpgsign', 'false']);
  const mainBase = commitAll(origin, 'chore: main baseline');

  git(origin, ['checkout', '-q', '-b', 'feature/proof']);
  fs.writeFileSync(path.join(origin, 'lib/paths.js'), 'module.exports = 2;\n');
  const proofBase = commitAll(origin, 'feat: change source scope');
  const proofTree = git(origin, ['rev-parse', 'HEAD^{tree}']);
  const manifest = PROVE_MODULE.scopeManifestFromRev(origin, PROVE_MODULE.proofScopeRels(FEATURE_NAME), proofBase);
  assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture Proof must record a real scope manifest');
  const proof = {
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: proofBase,
    bound_tree: proofTree,
    scope_fingerprint: independentScopeFingerprint(origin, proofBase),
    scope_manifest: manifest,
    contract_revision: sha256File(path.join(origin, contractRel)),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  };
  const proofRel = `${proofsRel}/cli-surface-proof.json`;
  fs.writeFileSync(path.join(origin, proofRel), `${JSON.stringify(proof, null, 2)}\n`);
  const proofCommit = commitAll(origin, 'chore(verification-harness): refresh Proof');

  git(origin, ['checkout', '-q', 'main']);
  const squashCommit = git(origin, ['commit-tree', git(origin, ['rev-parse', `${proofCommit}^{tree}`]), '-p', mainBase, '-m', 'squash merge of feature/proof']);
  git(origin, ['reset', '--hard', '-q', squashCommit]);
  git(origin, ['branch', '-D', 'feature/proof']);

  const fresh = path.join(scratchRoot, 'fresh-clone');
  const clone = spawnSync('git', ['clone', '--no-local', '--quiet', origin, fresh], { encoding: 'utf8' });
  assert.strictEqual(clone.status, 0, `fresh clone must succeed: ${clone.stderr}`);
  git(fresh, ['config', 'user.email', 'squash-fixture@example.com']);
  git(fresh, ['config', 'user.name', 'squash-fixture']);
  git(fresh, ['config', 'commit.gpgsign', 'false']);

  return {
    scratchRoot,
    origin,
    fresh,
    mainBase,
    proofBase,
    proofTree,
    proofCommit,
    squashCommit,
    proof,
    proofRel,
    proofPath: path.join(fresh, proofRel),
  };
}

module.exports = {
  PROJECT_ROOT,
  HARNESS_DIR,
  PROVE_SCRIPT,
  FRESHNESS_SCRIPT,
  PROVE_MODULE,
  FEATURE_NAME,
  CAPSULE_RELS,
  PROOF_ARTIFACTS_DIRS,
  PROOF_ARTIFACTS_DIR,
  tempDirs,
  cleanupTempDirs,
  firstExistingRel,
  capsuleDirFor,
  sha256File,
  fileDigestOrNull,
  isHex64,
  makeScratch,
  git,
  outsideProofDirtyCount,
  independentScopeFingerprint,
  independentScopeManifest,
  commitAll,
  prepareSourceCopy,
  makeSquashMergedProofFixture,
  createFakeBin,
};
