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

function commitAll(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

// ADR-0035 D1：源码快照只来自 `git archive HEAD`，绝不再复制活动工作树。
// 脏工作树或并发测试因此不会污染快照；未跟踪文件也不会混入。
const SOURCE_PATHS = ['bin', 'lib', 'scripts', 'skills', 'templates', 'specs', 'package.json', '.gitignore'];

/** @param {string} [projectRoot] */
function buildSourceTemplate(projectRoot = PROJECT_ROOT) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vh-src-tpl-'));
  const paths = SOURCE_PATHS.filter((rel) => fs.existsSync(path.join(projectRoot, rel)));
  const archive = spawnSync('git', ['-C', projectRoot, 'archive', '--format=tar', 'HEAD', ...paths], {
    maxBuffer: 256 * 1024 * 1024,
  });
  assert.strictEqual(archive.status, 0, `git archive HEAD failed: ${archive.stderr}`);
  const extract = spawnSync('tar', ['-x', '-C', root], { input: archive.stdout });
  assert.strictEqual(extract.status, 0, `tar extract failed: ${extract.stderr}`);
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'prove-test@example.com']);
  git(root, ['config', 'user.name', 'prove-test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'chore: git archive HEAD baseline']);
  return root;
}

function prepareSourceCopy(scratchRoot) {
  const root = path.join(scratchRoot, 'source-repo');
  if (!cachedSourceTemplate) cachedSourceTemplate = buildSourceTemplate();
  fastCopyDir(cachedSourceTemplate, root);
  return root;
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
  capsuleDirFor,
  sha256File,
  fileDigestOrNull,
  isHex64,
  makeScratch,
  git,
  outsideProofDirtyCount,
  independentScopeFingerprint,
  commitAll,
  buildSourceTemplate,
  prepareSourceCopy,
  createFakeBin,
};
