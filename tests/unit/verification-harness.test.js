'use strict';
/**
 * W5 / Issue #43 — skills/verification-harness (Pstack R0 reuse + cli-surface Prove)
 *
 * Verifies:
 *   1. Upstream Pstack R0 (`cursor/plugins@fbb86c09bbb4a25e490aaed136899ced1e9140e4`,
 *      `pstack@0.15.46`, MIT License) files exist verbatim with exact SHA-256 digests,
 *      MIT attribution, and zero leftover sparse-clone cache.
 *   2. Skill structure: `SKILL.md`, `references/loopx-adaptation.md`,
 *      `features/README.md`, `features/cli-surface.md`, and executable
 *      `scripts/prove-cli-surface.js` conform to Pstack 5-dimension model
 *      (`Surface/Run/Drive/Observe/Isolate`), 4-H2 Feature Map contract,
 *      `Doc Drift / Harness Gap / Product Bug` triage, and ADR-0011 boundaries.
 *   3. Cold-start Prove execution: running `prove-cli-surface.js` against an
 *      isolated Proof output path succeeds, destroys all temporary sandboxes,
 *      keeps Proof artifacts intact after cleanup, and leaves main repo / host
 *      `~/.loopx` completely untouched.
 *   4. Negative fail-closed behavior: missing `--output-dir`, unknown arguments,
 *      `--output-dir` inside the disposable sandbox, and a dirty source workspace
 *      all exit non-zero without leaving sandbox residue.
 *   5. Proof binding (ADR-0011 decision 5): `scope_fingerprint` /
 *      `scope_manifest` / `bound_head` / `bound_tree` / `source_dirty` /
 *      `contract_revision` are present. The durable recorded side is the
 *      content-addressed `scope_manifest` (survives squash merges without any
 *      historical git object); `bound_head`/`bound_tree` are audit-only.
 *      `overall_status` is derived from steps (missing `loopx 2.3.x` can never
 *      report `passed`).
 *      The freshness guard is manifest-bound (`test 7`) with `contract_revision`
 *      as a hard red criterion, and `npm run prove:freshness` is the
 *      delivery-time command (TRE-174 SCOPE-WIDE layered gate, TRE-185 durable
 *      binding).
 *   6. Coverage split (PR #75 R8): the Gate 1 steps (3/4) run on the Contract
 *      Fake and must stay `passed` even when the host has no real loopx; only
 *      the real-loopx canary may degrade. An ad-hoc in-repo `--output-dir` is
 *      idempotent across re-runs.
 */
const { test, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const HARNESS_DIR = path.join(PROJECT_ROOT, 'skills/verification-harness');
const PROVE_SCRIPT = path.join(HARNESS_DIR, 'scripts/prove-cli-surface.js');
const FRESHNESS_SCRIPT = path.join(PROJECT_ROOT, 'scripts/prove-freshness.js');
const PROVE_MODULE = require(PROVE_SCRIPT);
// Archive-aware proof locations: `loopx-flow merge` moves the capsule from
// specs/features/<feature> to specs/archive/<feature>. Both are hard-coded
// literals (independent of PROVE_MODULE) so the guard never re-derives its
// pathspec from the production module it is trying to verify.
const FEATURE_NAME = 'verification-harness';
const CAPSULE_RELS = [`specs/features/${FEATURE_NAME}`, `specs/archive/${FEATURE_NAME}`];
const PROOF_ARTIFACTS_DIRS = CAPSULE_RELS.map((rel) => `${rel}/proofs`);
function firstExistingRel(root, rels) {
  return rels.find((rel) => fs.existsSync(path.join(root, rel))) || rels[0];
}
function capsuleDirFor(root) {
  return path.join(root, path.dirname(firstExistingRel(root, PROOF_ARTIFACTS_DIRS)));
}
const PROOF_ARTIFACTS_DIR = firstExistingRel(PROJECT_ROOT, PROOF_ARTIFACTS_DIRS);

const UPSTREAM_EXPECTED_SHA256 = {
  'LICENSE': 'bc957ca6bee02792566a1a028d105e02e247c6e77cf057061674273da77b200e',
  'upstream/pstack-r0/create-verification-skill/SKILL.md': 'd353973547bf8ad8977eca645f4cd4feaed0d32f4b43d1448f906b0a76c4d694',
  'upstream/pstack-r0/create-verification-skill/references/feature-map-example/README.md': 'cb7bd782cf89968a4ba3d58a5151db837430db92d19a6f52a906973b77b516ba',
  'upstream/pstack-r0/create-verification-skill/references/feature-map-example/create-note.md': '644a44c74f35d38c2feb7cd05a0121fdebbb623e8dc376c185b565a581d1ccf7',
  'upstream/pstack-r0/create-verification-skill/references/feature-map-example/search.md': '6e87b9e7f2791a7776ba1bb83f371cd285c306c67f19d245cc4dd6ca3015c823',
  'upstream/pstack-r0/maintain-verification-skill/SKILL.md': '515c0eaa054b3f6be1b1fb06f2c2f173c80fddb58bbcac57576f89c479bc68e8',
  'upstream/pstack-r0/principle-prove-it-works/SKILL.md': '3d6c482e341974cfcb8d19ebf66fb1d4274d8673af35e36d3c231a6aa9e03f25',
};

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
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

// Workspace-decoupling guard (P5): Prove fail-closes (exit 2) on any dirty file
// OUTSIDE the proof artifacts dir. End-to-end tests that drive Prove against
// PROJECT_ROOT therefore skip with an explicit hint when such local drafts
// exist, so a dev machine with drafts can still run the full suite (CI runs on
// a clean tree and exercises every test). A dirty file INSIDE the proof dir
// does NOT trigger this guard: Prove's own dirty check excludes that dir (F3).
function outsideProofDirtyCount() {
  const status = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`)], { encoding: 'utf8' });
  if (status.status !== 0) return -1;
  return status.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean).length;
}

// Independent Oracle (P4) for the content-addressed `scope_fingerprint`: recompute
// with raw `git` + `crypto`, hard-coding the pathspec and the empty-tree baseline,
// WITHOUT going through PROVE_MODULE.sourceScopeFingerprint. The empty tree is a
// FIXED, content-addressed baseline, so two commits with an identical source-scope
// tree (e.g. a PR head and its squash/merge result) yield an identical fingerprint,
// while any real source change yields a different one (B1).
//
// `rev` defaults to HEAD but is parameterized (TRE-174) so the tree-bound
// freshness guard can recompute a Proof's recorded `bound_head` tree instead of
// the current working tree.
//
// H2 semantics are hard-coded here too (never imported from the module under
// test): the fingerprint scope excludes the proof artifacts directory, everything
// under `docs/**`, and every Markdown file. The contract `04-contract.md` is
// bound separately by `contract_revision`, so a pure docs/non-contract-md change
// must NOT invalidate code evidence.
function independentScopeFingerprint(root, rev = 'HEAD', env) {
  const emptyTree = spawnSync('git', ['-C', root, 'hash-object', '-t', 'tree', '/dev/null'], { encoding: 'utf8', ...(env ? { env } : {}) });
  assert.strictEqual(emptyTree.status, 0, `git hash-object empty tree failed: ${emptyTree.stderr}`);
  const emptyTreeSha = emptyTree.stdout.trim();
  const diffRes = spawnSync('git', ['-C', root, 'diff', '--no-color', '--binary', emptyTreeSha, rev, '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`), ':(exclude)docs/**', ':(exclude)*.md'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
  assert.strictEqual(diffRes.status, 0, 'independent git diff must succeed');
  return crypto.createHash('sha256').update(diffRes.stdout, 'utf8').digest('hex');
}

// Independent Oracle for the scope MANIFEST (TRE-185): the same empty-tree
// `git diff --raw` the production recording side uses, but hard-coded here with
// the test's own pathspec constants so the guard never re-derives its scope from
// the module it verifies.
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

// Copy the harness source into a disposable Git repo so dirty-workspace
// fail-closed behavior can be driven black-box without dirtying PROJECT_ROOT.
function prepareSourceCopy(scratchRoot) {
  const root = path.join(scratchRoot, 'source-repo');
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

// Real delivery shape of a Proof (TRE-185 / F1 regression fixture): a feature
// branch commits the source change and THEN the Proof, the PR is squash-merged
// onto `main` (one new commit, the Proof commit's tree, the branch commits
// discarded), and the result is cloned with `--no-local` so ONLY reachable
// objects exist. In that clone neither `bound_head` nor `bound_tree` can be
// resolved — exactly the state `main` is in after `loopx-flow merge`, and the
// state the pre-TRE-185 guard got wrong.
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

  // Feature branch: source change, then the Proof as a TRACKED file one commit
  // later. That ordering is the structural cause of F1: the tree the Proof
  // fingerprints can never be the tree that carries it.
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

  // Squash merge: a new commit carrying the Proof commit's tree, parented on the
  // pre-PR main so the branch commits are dropped; then delete the branch ref so
  // they are unreachable.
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

test('1. Upstream pstack@0.15.46 R0 files & MIT LICENSE match verbatim SHA-256 with zero git/cache residue', () => {
  for (const [rel, expectedSha] of Object.entries(UPSTREAM_EXPECTED_SHA256)) {
    const abs = path.join(HARNESS_DIR, rel);
    assert.strictEqual(fs.existsSync(abs), true, `Missing upstream file: skills/verification-harness/${rel}`);
    assert.strictEqual(sha256File(abs), expectedSha, `Upstream R0 file modified from verbatim pstack@0.15.46: ${rel}`);
  }

  const licenseText = fs.readFileSync(path.join(HARNESS_DIR, 'LICENSE'), 'utf8');
  assert.match(licenseText, /MIT License/);
  assert.match(licenseText, /Copyright \(c\) 2026 Lauren Tan/);

  // Ensure no nested .git or sparse-checkout clone residue inside skills/verification-harness
  const nestedGit = path.join(HARNESS_DIR, '.git');
  const upstreamGit = path.join(HARNESS_DIR, 'upstream/.git');
  assert.strictEqual(fs.existsSync(nestedGit), false, 'Nested .git must not exist in skills/verification-harness');
  assert.strictEqual(fs.existsSync(upstreamGit), false, 'Nested .git must not exist in upstream/');
});

test('2. SKILL.md, loopx-adaptation.md & Feature Map enforce 5-dim model, 4 H2s, 3-way triage, and ADR-0011 alignment', () => {
  const skillMdPath = path.join(HARNESS_DIR, 'SKILL.md');
  const adaptationPath = path.join(HARNESS_DIR, 'references/loopx-adaptation.md');
  const mapReadmePath = path.join(HARNESS_DIR, 'features/README.md');
  const cliSurfacePath = path.join(HARNESS_DIR, 'features/cli-surface.md');

  for (const p of [skillMdPath, adaptationPath, mapReadmePath, cliSurfacePath, PROVE_SCRIPT]) {
    assert.strictEqual(fs.existsSync(p), true, `Required verification-harness asset missing: ${path.relative(PROJECT_ROOT, p)}`);
  }

  const proveStat = fs.statSync(PROVE_SCRIPT);
  assert.strictEqual(Boolean(proveStat.mode & 0o111), true, 'prove-cli-surface.js must be executable');

  const skillMd = fs.readFileSync(skillMdPath, 'utf8');
  assert.match(skillMd, /^---\n[\s\S]*?name:\s*verification-harness[\s\S]*?description:/, 'SKILL.md must have valid YAML frontmatter');
  for (const section of ['## Launch', '## Doctor', '## Drive', '## Evidence', '## Cleanup', '## Helpers']) {
    assert.strictEqual(skillMd.includes(section), true, `SKILL.md must contain Pstack required section: ${section}`);
  }
  assert.match(skillMd, /pstack@0\.15\.46/, 'SKILL.md must attribute upstream pstack@0.15.46');
  assert.match(skillMd, /MIT/, 'SKILL.md must reference MIT license');
  assert.match(skillMd, /prove-cli-surface\.js/, 'SKILL.md Helpers section must document prove-cli-surface.js invocation');

  const adaptationMd = fs.readFileSync(adaptationPath, 'utf8');
  for (const dim of ['Surface', 'Run', 'Drive', 'Observe', 'Isolate']) {
    assert.strictEqual(adaptationMd.includes(dim), true, `loopx-adaptation.md must cover dimension: ${dim}`);
  }
  for (const triage of ['Doc Drift', 'Harness Gap', 'Product Bug']) {
    assert.strictEqual(adaptationMd.includes(triage), true, `loopx-adaptation.md must define triage class: ${triage}`);
  }
  assert.match(adaptationMd, /ADR-0011/, 'loopx-adaptation.md must map to ADR-0011 evidence contract');
  assert.match(adaptationMd, /04-contract\.md/, 'loopx-adaptation.md must map to 04-contract.md');
  assert.match(adaptationMd, /05-evidence\.md/, 'loopx-adaptation.md must map to 05-evidence.md');

  // PR #147 复审 P3-3: the additive Proof evidence fields must be documented in the
  // non-frozen skill artifacts (the frozen 04-contract.md bytes are not re-signed
  // for a field-list clarification), with a pointer to the governing ADR.
  for (const [label, text] of [['SKILL.md', skillMd], ['loopx-adaptation.md', adaptationMd]]) {
    for (const field of ['bound_head', 'bound_tree', 'scope_manifest', 'scope_manifest_schema']) {
      assert.strictEqual(text.includes(field), true, `${label} must document the Proof field ${field}`);
    }
    assert.match(text, /ADR-0029/, `${label} must point at ADR-0029 for the additive-field rule`);
  }

  const mapReadme = fs.readFileSync(mapReadmePath, 'utf8');
  assert.match(mapReadme, /cli-surface\.md/, 'features/README.md must index cli-surface.md');

  const cliSurface = fs.readFileSync(cliSurfacePath, 'utf8');
  const h2Headings = cliSurface
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.trim());
  assert.deepStrictEqual(
    h2Headings,
    [
      '## Sub-features',
      '## How to get to it (user POV)',
      '## Driving it with prove-cli-surface',
      '## Gotchas',
    ],
    'features/cli-surface.md must strictly follow Pstack 4-H2 Feature Map contract in exact order'
  );
  assert.match(cliSurface, /Preconditions:/, 'Driving section must start with Preconditions:');
  for (const term of ['Surface', 'Run', 'Drive', 'Observe', 'Isolate', 'Doc Drift', 'Harness Gap', 'Product Bug']) {
    assert.strictEqual(cliSurface.includes(term), true, `cli-surface.md must include: ${term}`);
  }
});

// Environment-adaptive end-to-end: the same code must pass both on a host with
// `loopx 2.3.x` (overall_status=passed) and on a minimal CI runner without it
// (overall_status=partial + one verified_unreachable harness gap). This test is
// an INTERNAL-CONSISTENCY check whose expectations are derived from
// `proof.steps`, never hard-coded to one environment. The regression oracle for
// `overall_status` being derived from steps (not a hard-coded literal) is test 5.
test('3. Cold-start Prove runs end-to-end, Proof survives sandbox cleanup, and host/repo have zero residue', (t) => {
  // P5 workspace decoupling: a dirty file OUTSIDE the proof dir (e.g. a local
  // draft) is correctly rejected fail-closed by Prove, but the end-to-end guard
  // is a clean-tree check. Skip with an explicit hint instead of globally
  // reddening. A dirty file INSIDE the proof dir does NOT trigger this skip —
  // the Prove's own dirty check excludes that dir (F3), so the run still
  // proceeds and its freshness/isolation assertions still hold.
  const outsideStatus = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`)], { encoding: 'utf8' });
  const outsideDirty = outsideStatus.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (outsideDirty.length > 0) {
    t.skip(`cold-start Prove skipped: ${outsideDirty.length} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-test-');

  // Sandbox root inside the caller repo (gitignored `.loopx/tmp`) so the recorded
  // `sandbox_dir` is a reversible relative path that can be re-checked on disk.
  const tmpSandboxRoot = path.join(PROJECT_ROOT, '.loopx', 'tmp', `vh-prove-test-${process.pid}-${Date.now()}`);
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');
  tempDirs.push(tmpSandboxRoot);

  const repoRegistryPath = path.join(PROJECT_ROOT, '.loopx/registry.json');
  const hostRegistryPath = path.join(os.homedir(), '.loopx/registry.global.json');
  const beforeRepoRegistry = fileDigestOrNull(repoRegistryPath);
  const beforeHostRegistry = fileDigestOrNull(hostRegistryPath);

  const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', proofOutDir], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      LOOPX_TMP_DIR: tmpSandboxRoot,
      LOOPX_USAGE_PING: '0',
    },
  });

  assert.strictEqual(
    res.status,
    0,
    `Cold-start Prove failed (status=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
  );

  const proofJsonPath = path.join(proofOutDir, 'cli-surface-proof.json');
  const proofMdPath = path.join(proofOutDir, 'cli-surface-proof.md');
  assert.strictEqual(fs.existsSync(proofJsonPath), true, 'Proof JSON must survive cleanup');
  assert.strictEqual(fs.existsSync(proofMdPath), true, 'Proof Markdown report must survive cleanup');

  const proof = JSON.parse(fs.readFileSync(proofJsonPath, 'utf8'));
  assert.strictEqual(proof.schema_version, 'loopx_verification_harness_proof_v1');
  assert.strictEqual(proof.feature_map, 'skills/verification-harness/features/cli-surface.md');
  assert.ok(isHex64(proof.scope_fingerprint), 'scope_fingerprint must be a SHA-256 digest');
  const expectedScopeFingerprint = PROVE_MODULE.sourceScopeFingerprint(PROJECT_ROOT);
  assert.ok(expectedScopeFingerprint, 'sourceScopeFingerprint must resolve on a clean committed repo');
  assert.strictEqual(proof.scope_fingerprint, expectedScopeFingerprint, 'scope_fingerprint must bind the content-addressed source scope (proof artifacts excluded)');
  assert.strictEqual(proof.source_dirty, false, 'Proof must record a clean source workspace');
  assert.ok(isHex64(proof.contract_revision), 'contract_revision must bind 04-contract.md SHA-256');
  const unreachableSteps = proof.steps.filter((step) => step.status === 'verified_unreachable');
  const expectedOverall = unreachableSteps.length === 0 ? 'passed' : 'partial';
  assert.strictEqual(
    proof.overall_status,
    expectedOverall,
    `overall_status must be derived from steps (unreachable=${unreachableSteps.map((s) => s.id).join(',') || 'none'})`
  );
  assert.strictEqual(
    proof.triage.outcome,
    unreachableSteps.length === 0 ? 'clean' : 'changed',
    'triage.outcome must follow the derived overall_status'
  );
  assert.strictEqual(
    proof.triage.harness_gap.length,
    unreachableSteps.length,
    'every verified_unreachable step must be recorded exactly once as a harness_gap'
  );
  for (const step of unreachableSteps) {
    assert.ok(
      proof.triage.harness_gap.some((gap) => gap.includes(step.id)),
      `harness_gap must name unreachable step: ${step.id}`
    );
  }
  if (unreachableSteps.length === 0) {
    assert.deepStrictEqual(proof.triage.harness_gap, []);
  }
  assert.strictEqual(proof.cleanup.sandbox_removed, true, 'Prove must verify temporary sandbox was removed');
  assert.strictEqual(proof.cleanup.proof_survived_cleanup, true, 'Prove must confirm proof survived cleanup');
  assert.strictEqual(proof.cleanup.sandbox_dir_kind, 'relative_to_caller_repo');
  assert.match(proof.cleanup.sandbox_dir, /^\.loopx\/tmp\/.*\/prove-cli-surface-/, 'sandbox_dir must be a reversible repo-relative path');
  assert.strictEqual(
    fs.existsSync(path.resolve(PROJECT_ROOT, proof.cleanup.sandbox_dir)),
    false,
    'Recorded sandbox_dir must not exist on disk after cleanup'
  );
  assert.strictEqual(proof.isolation.main_repo_registry_unchanged, true);
  assert.strictEqual(proof.isolation.host_global_registry_unchanged, true);
  assert.strictEqual(proof.isolation.caller_repo_git_status_unchanged, true);
  assert.strictEqual(proof.isolation.caller_repo_loopx_manifest_unchanged, true);
  // L3: the Proof must honestly record whether each registry existed before the
  // run, so "unchanged" is never a vacuous null === null comparison.
  assert.strictEqual(proof.isolation.main_repo_registry_present, beforeRepoRegistry !== null, 'Proof must honestly record main repo registry presence');
  assert.strictEqual(proof.isolation.host_global_registry_present, beforeHostRegistry !== null, 'Proof must honestly record host global registry presence');

  // Verify tmpSandboxRoot contains zero leftover prove-* directories
  const remainingTmpEntries = fs.readdirSync(tmpSandboxRoot);
  assert.deepStrictEqual(remainingTmpEntries, [], `Temporary sandbox root must have zero residue after cleanup, found: ${remainingTmpEntries.join(', ')}`);

  // Verify all required sub-features were exercised, with honest step status
  const stepIds = proof.steps.map((s) => s.id);
  for (const expectedId of [
    'cli-help-surface',
    'cli-init-and-subdir-anchor',
    'cli-feature-and-gate1-negative',
    'cli-gate1-approve-and-tamper-detect',
    'cli-todo-managed-canary',
  ]) {
    assert.strictEqual(stepIds.includes(expectedId), true, `Proof must cover sub-feature: ${expectedId}`);
  }
  for (const step of proof.steps) {
    assert.strictEqual(['passed', 'verified_unreachable'].includes(step.status), true, `Unexpected step status for ${step.id}: ${step.status}`);
    assert.ok(step.real_vs_mock === 'real' || step.real_vs_mock === 'real+contract_fake', `Step ${step.id} must declare real surface execution`);
    assert.ok(Array.isArray(step.observations) && step.observations.length > 0, `Step ${step.id} must record state/side-effect observations`);
  }

  // Verify main repo & host global registry untouched
  assert.strictEqual(fileDigestOrNull(repoRegistryPath), beforeRepoRegistry, 'Main repo .loopx/registry.json must not be created or mutated');
  assert.strictEqual(fileDigestOrNull(hostRegistryPath), beforeHostRegistry, 'Host ~/.loopx/registry.global.json must not be mutated');
});

test('4. Negative fail-closed: missing --output-dir, unknown flags, and sandbox-internal --output-dir all exit non-zero', (t) => {
  // P5 workspace decoupling: same guard as tests 3/5/7/8 — Prove exits 2 on any
  // dirty file OUTSIDE the proof dir before it can reach the sandbox-internal
  // output-dir check, so skip with an explicit hint instead of spuriously
  // reddening. A dirty file INSIDE the proof dir does not trigger this skip.
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`negative fail-closed Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-neg-');

  const missing = spawnSync(process.execPath, [PROVE_SCRIPT], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      LOOPX_TMP_DIR: scratchRoot,
    },
  });
  assert.notStrictEqual(missing.status, 0, 'Missing --output-dir must fail closed with non-zero exit status');
  assert.match(missing.stderr, /--output-dir/, 'Error message must explain required --output-dir flag');

  const unknown = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', path.join(scratchRoot, 'proof'), '--bogus-flag'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      LOOPX_TMP_DIR: scratchRoot,
    },
  });
  assert.strictEqual(unknown.status, 2, 'Unknown argument must fail closed with exit code 2');
  assert.match(unknown.stderr, /Unknown argument: --bogus-flag/, 'Unknown argument must be reported by name');

  const insideSandbox = spawnSync(
    process.execPath,
    [PROVE_SCRIPT, '--output-dir', path.join(scratchRoot, 'proof-inside-sandbox')],
    {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        LOOPX_TMP_DIR: scratchRoot,
      },
    }
  );
  assert.strictEqual(insideSandbox.status, 2, '--output-dir inside the sandbox root must fail closed with exit code 2');
  assert.match(insideSandbox.stderr, /must point outside the disposable sandbox/, 'Sandbox-internal output dir must be explained');

  assert.deepStrictEqual(fs.readdirSync(scratchRoot), [], 'Failed argument check must leave zero temp directories');
});

test('5. Missing loopx 2.3.x can never report overall_status=passed (harness gap is recorded)', (t) => {
  // P5 workspace decoupling: Prove exits 2 on a dirty file OUTSIDE the proof dir
  // before it can drive the missing-loopx scenario, so skip with an explicit
  // hint. A dirty file INSIDE the proof dir does not trigger this skip.
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`missing-loopx Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-noloopx-');
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');

  const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', proofOutDir], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      LOOPX_BIN: path.join(scratchRoot, 'missing-loopx'),
      LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'),
      LOOPX_USAGE_PING: '0',
    },
  });

  assert.strictEqual(res.status, 0, `Prove with missing loopx must still emit Proof (status=${res.status}):\n${res.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(proofOutDir, 'cli-surface-proof.json'), 'utf8'));
  assert.notStrictEqual(proof.overall_status, 'passed', 'Missing loopx 2.3.x must degrade overall_status away from passed');
  assert.strictEqual(proof.overall_status, 'partial');
  const canary = proof.steps.find((step) => step.id === 'cli-todo-managed-canary');
  assert.strictEqual(canary.status, 'verified_unreachable');
  assert.match(canary.observations.join(' '), /absent/i, 'missing loopx binary must be reported as absent');
  assert.doesNotMatch(canary.observations.join(' '), /unsupported/i, 'missing loopx binary must not be misreported as unsupported version');
  assert.ok(proof.triage.harness_gap.length >= 1, 'verified_unreachable must be recorded as a harness_gap');
  assert.ok(proof.triage.harness_gap.some((gap) => gap.includes('cli-todo-managed-canary')));
  assert.strictEqual(proof.triage.outcome, 'changed', 'A harness gap must not be triaged as clean');

  // Coverage regression (PR #75 review risk 1): the Gate 1 steps run against the
  // Contract Fake installed in the sandbox, so a host WITHOUT real loopx must
  // still execute (and pass) them. Only the real-loopx canary may degrade.
  for (const id of ['cli-help-surface', 'cli-init-and-subdir-anchor', 'cli-feature-and-gate1-negative', 'cli-gate1-approve-and-tamper-detect']) {
    const step = proof.steps.find((s) => s.id === id);
    assert.strictEqual(step.status, 'passed', `${id} must stay passed without a real loopx (it only needs the Contract Fake)`);
  }
  assert.strictEqual(proof.triage.harness_gap.length, 1, 'only the real-loopx canary may be a harness gap');
});

test('6. Dirty source workspace fails closed; source binding matches the exact committed head', () => {
  const scratchRoot = makeScratch('vh-prove-dirty-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const tmpSandboxRoot = path.join(scratchRoot, 'loopx-tmp');
  const env = { ...process.env, LOOPX_TMP_DIR: tmpSandboxRoot, LOOPX_USAGE_PING: '0' };

  const cleanOut = path.join(scratchRoot, 'clean-proof');
  const clean = spawnSync(process.execPath, [sourceScript, '--output-dir', cleanOut], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.strictEqual(clean.status, 0, `Clean source copy Prove must run (status=${clean.status}):\n${clean.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(cleanOut, 'cli-surface-proof.json'), 'utf8'));
  assert.ok(isHex64(proof.scope_fingerprint), 'Clean source copy Proof must bind a content-addressed scope_fingerprint');
  assert.strictEqual(proof.scope_fingerprint, PROVE_MODULE.sourceScopeFingerprint(sourceRoot), 'scope_fingerprint must bind the content-addressed source scope');
  // D1 (TRE-174): the Proof records the exact commit whose tree it projects, so
  // freshness is judged against that tree rather than whatever HEAD becomes.
  assert.match(
    typeof proof.bound_head === 'string' ? proof.bound_head : '',
    /^[0-9a-f]{40,64}$/,
    'Clean source copy Proof must record a full bound_head commit SHA'
  );
  assert.strictEqual(proof.bound_head, git(sourceRoot, ['rev-parse', 'HEAD']), 'bound_head must be the commit Prove ran on');
  assert.strictEqual(proof.source_dirty, false);

  const loopxFlowPath = path.join(sourceRoot, 'bin/loopx-flow');
  fs.appendFileSync(loopxFlowPath, '\n# tampered byte for dirty-workspace guard\n');
  const dirtyOut = path.join(scratchRoot, 'dirty-proof');
  const dirty = spawnSync(process.execPath, [sourceScript, '--output-dir', dirtyOut], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.notStrictEqual(dirty.status, 0, 'A dirty source workspace must fail closed');
  assert.match(dirty.stderr, /\[FAIL-CLOSED\].*dirty/i, 'Dirty workspace rejection must be explicit');
  assert.strictEqual(fs.existsSync(path.join(dirtyOut, 'cli-surface-proof.json')), false, 'Dirty workspace must not emit a Proof');
  const residue = fs.existsSync(tmpSandboxRoot) ? fs.readdirSync(tmpSandboxRoot) : [];
  assert.deepStrictEqual(residue, [], 'Dirty workspace rejection must not create sandbox residue');
});

test('7. Freshness guard: committed Proof is self-consistent with its scope_manifest (independent Oracle) and contract-bound (hard red)', (t) => {
  const proofPath = path.join(PROJECT_ROOT, PROOF_ARTIFACTS_DIR, 'cli-surface-proof.json');
  assert.strictEqual(fs.existsSync(proofPath), true, 'Committed Proof JSON must exist');

  // P5 workspace decoupling: dirty files OUTSIDE the proof dir make this guard
  // meaningless for local drafts (skip with an explicit hint); dirty files
  // INSIDE the proof dir mean the committed Proof was tampered with and MUST
  // still be evaluated — never skipped.
  const outsideStatus = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', '.', ...PROOF_ARTIFACTS_DIRS.map((rel) => `:(exclude)${rel}`)], { encoding: 'utf8' });
  assert.strictEqual(outsideStatus.status, 0, 'git status must succeed');
  const outsideDirty = outsideStatus.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const proofStatus = spawnSync('git', ['-C', PROJECT_ROOT, 'status', '--porcelain', '--untracked-files=all', '--', PROOF_ARTIFACTS_DIR], { encoding: 'utf8' });
  const proofDirty = proofStatus.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (proofDirty.length === 0 && outsideDirty.length > 0) {
    t.skip(`freshness guard skipped: ${outsideDirty.length} dirty file(s) OUTSIDE the proof dir (local drafts); the guard binds committed source only — run on a clean tree (CI)`);
    return;
  }

  const committed = JSON.parse(fs.readFileSync(proofPath, 'utf8'));

  // D1/D2 (TRE-174) + TRE-185: the recorded side of freshness is the Proof's own
  // `scope_manifest` — a content-addressed list of every source-scope path. It is
  // the ONLY authority here: `bound_head`/`bound_tree` are dropped from `main` by
  // the squash merge that lands the Proof (the Proof file itself is committed one
  // commit AFTER the tree it fingerprints), so a guard that resolves them reddens
  // `main` forever. A missing/malformed manifest stays fail-closed.
  assert.strictEqual(committed.scope_manifest_schema, PROVE_MODULE.SCOPE_MANIFEST_SCHEMA, 'committed Proof must declare the scope_manifest schema');
  assert.ok(Array.isArray(committed.scope_manifest) && committed.scope_manifest.length > 0, 'committed Proof must record a non-empty scope_manifest; rerun prove-cli-surface and commit the new artifact');
  let previousPath = null;
  for (const entry of committed.scope_manifest) {
    assert.deepStrictEqual(Object.keys(entry).sort(), ['blob', 'mode', 'path'], 'each scope_manifest entry must be exactly { path, mode, blob }');
    assert.match(entry.mode, /^(100644|100755|120000|160000)$/, `scope_manifest mode must be a git file mode (got ${entry.mode})`);
    assert.match(entry.blob, /^[0-9a-f]{40,64}$/, `scope_manifest blob must be a full object id (got ${entry.blob})`);
    assert.ok(!entry.path.startsWith('/') && !entry.path.includes('\\') && !entry.path.split('/').includes('..'), `scope_manifest path must be repository-relative (got ${entry.path})`);
    assert.ok(previousPath === null || previousPath < entry.path, `scope_manifest must be sorted by path (${previousPath} then ${entry.path})`);
    previousPath = entry.path;
  }

  // F4 cross-check: whenever the recorded commit still exists locally, the
  // manifest must describe EXACTLY that commit's scope tree, and the audit-only
  // `bound_tree` must be that commit's root tree. An internally inconsistent
  // binding is never accepted. After a squash merge `bound_head` is absent, which
  // is the whole reason the manifest exists — the manifest alone then carries the
  // recording side.
  const boundHead = committed.bound_head;
  const boundHeadResolvable = typeof boundHead === 'string' && /^[0-9a-f]{40,64}$/.test(boundHead)
    && spawnSync('git', ['-C', PROJECT_ROOT, 'rev-parse', '--verify', '--quiet', `${boundHead}^{commit}`], { encoding: 'utf8' }).status === 0;
  if (boundHeadResolvable) {
    assert.deepStrictEqual(
      committed.scope_manifest,
      independentScopeManifest(PROJECT_ROOT, boundHead),
      'scope_manifest must equal the source scope of its bound_head commit'
    );
    assert.strictEqual(
      committed.bound_tree,
      git(PROJECT_ROOT, ['rev-parse', `${boundHead}^{tree}`]),
      'recorded bound_tree must be the root tree of bound_head (audit field; not a freshness authority)'
    );
  }

  // Independent Oracle (P4): rebuild the recorded scope tree from the manifest
  // with the shared production helper, then recompute the content-addressed
  // scope_fingerprint with raw `git` + `crypto` (empty-tree baseline). This is a
  // real recomputation of the RECORDED scope, not a field comparison: an edited
  // `scope_fingerprint` (mutation A), a manifest blob pointing at other content
  // (mutation C), or a wrong pathspec/baseline in the production definition all
  // disagree here.
  const rebuilt = PROVE_MODULE.buildScopeTreeFromManifest(PROJECT_ROOT, committed.scope_manifest);
  assert.ok(rebuilt.ok, `scope_manifest must rebuild into a scope-only tree: ${rebuilt.error || ''}`);
  let fingerprint;
  try {
    fingerprint = independentScopeFingerprint(PROJECT_ROOT, rebuilt.tree, rebuilt.env);
  } finally {
    rebuilt.cleanup();
  }

  const contractPath = path.join(capsuleDirFor(PROJECT_ROOT), '04-contract.md');
  const contractRevision = crypto.createHash('sha256').update(fs.readFileSync(contractPath)).digest('hex');

  assert.strictEqual(
    committed.scope_fingerprint,
    fingerprint,
    'committed Proof scope_fingerprint does not match its own scope_manifest (tampered, or projected from a different tree); rerun prove-cli-surface and commit the new artifact'
  );
  // HARD RED (never softened by manifest self-consistency): the Proof must bind
  // the CURRENT contract bytes. The contract lives in the repository, so this
  // comparison is deterministic and independent of unrelated source drift. Archive
  // dual resolution is already applied by capsuleDirFor().
  assert.strictEqual(
    committed.contract_revision,
    contractRevision,
    'committed Proof contract_revision is stale (independent Oracle mismatch); rerun prove-cli-surface and commit the new artifact'
  );
});

test('8. Installed-but-unsupported loopx version reports verified_unreachable (never "not installed")', (t) => {
  // P5 workspace decoupling: Prove exits 2 on a dirty file OUTSIDE the proof dir
  // before it can drive the unsupported-version scenario, so skip with an
  // explicit hint. A dirty file INSIDE the proof dir does not trigger this skip.
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`unsupported-loopx Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-unsup-');
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');
  const fakeLoopx = path.join(scratchRoot, 'loopx-2.9');
  fs.writeFileSync(fakeLoopx, '#!/usr/bin/env bash\necho "loopx 2.9.0"\n', { mode: 0o755 });

  const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', proofOutDir], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      LOOPX_BIN: fakeLoopx,
      LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'),
      LOOPX_USAGE_PING: '0',
    },
  });

  assert.strictEqual(res.status, 0, `Prove with unsupported loopx version must still emit Proof (status=${res.status}):\n${res.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(proofOutDir, 'cli-surface-proof.json'), 'utf8'));
  assert.strictEqual(proof.overall_status, 'partial', 'unsupported loopx version must degrade overall_status away from passed');
  const canary = proof.steps.find((step) => step.id === 'cli-todo-managed-canary');
  assert.strictEqual(canary.status, 'verified_unreachable');
  const obs = canary.observations.join(' ');
  assert.match(obs, /unsupported/i, 'unsupported version must be reported as unsupported');
  assert.match(obs, /2\.9\.0/, 'unsupported version must name the detected version');
  assert.doesNotMatch(obs, /not installed/i, 'unsupported version must not be misreported as not installed');

  // Same coverage regression as test 5: an unsupported host loopx must not
  // disable the Contract Fake driven Gate 1 steps.
  for (const id of ['cli-feature-and-gate1-negative', 'cli-gate1-approve-and-tamper-detect']) {
    const step = proof.steps.find((s) => s.id === id);
    assert.strictEqual(step.status, 'passed', `${id} must stay passed with an unsupported host loopx`);
  }
  assert.strictEqual(proof.triage.harness_gap.length, 1, 'only the real-loopx canary may be a harness gap');
});

// PR #75 review risk 4: an ad-hoc `--output-dir` INSIDE the caller repo must be
// idempotent on a second run. Without the output-dir exclusion in the dirty
// check, run 1's untracked Proof is seen as dirty input and run 2 fails closed.
test('10. Ad-hoc in-repo --output-dir re-run is idempotent (untracked Proof never blocks the next run)', (t) => {
  const outsideDirty = outsideProofDirtyCount();
  if (outsideDirty > 0) {
    t.skip(`ad-hoc output-dir Prove skipped: ${outsideDirty} dirty file(s) OUTSIDE the proof dir (local drafts); run on a clean tree (CI)`);
    return;
  }

  const scratchRoot = makeScratch('vh-prove-adhoc-');
  // D7 (TRE-174): the old hard-coded `specs/features/verification-harness/.adhoc-proof-*`
  // location pointed at a capsule directory that no longer exists on `main` (the
  // capsule is archived). Keep the in-repo premise under test (that is the
  // PR #75 risk-4 behavior), but allocate a unique disposable directory with
  // mkdtempSync and always remove it in the `finally` below.
  const adHocOutDir = fs.mkdtempSync(path.join(PROJECT_ROOT, '.adhoc-proof-'));
  tempDirs.push(adHocOutDir);
  const env = {
    ...process.env,
    LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'),
    LOOPX_USAGE_PING: '0',
  };
  try {
    for (const run of [1, 2]) {
      const res = spawnSync(process.execPath, [PROVE_SCRIPT, '--output-dir', adHocOutDir], {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        timeout: 60000,
        env,
      });
      assert.strictEqual(
        res.status,
        0,
        `Run ${run} into an ad-hoc in-repo dir must succeed (status=${res.status}):\n${res.stderr}`
      );
      assert.strictEqual(fs.existsSync(path.join(adHocOutDir, 'cli-surface-proof.json')), true);
    }
    // The ad-hoc dir is untracked by design; the guarantee under test is that
    // it never enters the source binding or blocks a re-run, not that it is
    // invisible to `git status`.
    const proof = JSON.parse(fs.readFileSync(path.join(adHocOutDir, 'cli-surface-proof.json'), 'utf8'));
    assert.ok(isHex64(proof.scope_fingerprint), 'ad-hoc Proof must still bind the committed content-addressed source scope');
  } finally {
    fs.rmSync(adHocOutDir, { recursive: true, force: true });
  }
  assert.strictEqual(fs.existsSync(adHocOutDir), false, 'ad-hoc output dir must be cleaned up by the test');
});

test('9. Freshness guard survives squash/merge and unrelated source drift (content-addressed binding, no false positive)', () => {
  const scratchRoot = makeScratch('vh-prove-squash-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const proofOutDir = path.join(scratchRoot, 'proof-artifacts');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'), LOOPX_USAGE_PING: '0' };

  // 1. Cold-start Prove on the clean source copy → emits a Proof bound to a
  //    content-addressed scope_fingerprint.
  const run = spawnSync(process.execPath, [sourceScript, '--output-dir', proofOutDir], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.strictEqual(run.status, 0, `Clean source copy Prove must run (status=${run.status}):\n${run.stderr}`);
  const proof = JSON.parse(fs.readFileSync(path.join(proofOutDir, 'cli-surface-proof.json'), 'utf8'));
  const committedFingerprint = proof.scope_fingerprint;
  assert.ok(isHex64(committedFingerprint), 'Prove must emit a content-addressed scope_fingerprint');

  // 2. Simulate squash/merge: `git merge --squash` + commit produces a NEW commit
  //    whose source-scope TREE is identical to HEAD but whose commit SHA differs.
  //    Build that commit directly with `git commit-tree` on HEAD's tree (same tree,
  //    new parent/commit) and advance the branch to it — exactly what landing the
  //    PR into `main` does to the freshness binding (B1).
  const headBefore = git(sourceRoot, ['rev-parse', 'HEAD']);
  const tree = git(sourceRoot, ['rev-parse', 'HEAD^{tree}']);
  const squashSha = git(sourceRoot, ['commit-tree', tree, '-p', headBefore, '-m', 'squash/merge simulation']);
  git(sourceRoot, ['update-ref', 'refs/heads/main', squashSha]);
  git(sourceRoot, ['checkout', '-q', 'main']);
  const headAfter = git(sourceRoot, ['rev-parse', 'HEAD']);
  assert.strictEqual(headAfter, squashSha, 'branch must point at the squash commit');
  assert.notStrictEqual(headAfter, headBefore, 'squash/merge must produce a NEW commit SHA');

  // 3. The freshness guard must NOT false-positive: recomputing the independent
  //    scope_fingerprint on the squash'd HEAD yields the SAME value as the Proof
  //    committed before the merge (content is byte-identical; only the commit SHA
  //    changed). This is the exact regression that previously reddened test 7 in CI.
  const recomputed = independentScopeFingerprint(sourceRoot);
  assert.strictEqual(
    recomputed,
    committedFingerprint,
    'scope_fingerprint must be stable across squash/merge (content-addressed, not commit-SHA)'
  );

  // 4. SCOPE-WIDE layered gate (TRE-174): an UNRELATED source commit landing after
  //    the Proof was generated must NOT redden the recorded-scope guard either. The
  //    Proof still describes its own `bound_head` tree, so recomputing THAT tree
  //    stays identical; the current HEAD tree genuinely drifted, which is exactly
  //    what `npm run prove:freshness` reports as [STALE] at delivery time.
  const boundHead = proof.bound_head;
  assert.match(typeof boundHead === 'string' ? boundHead : '', /^[0-9a-f]{40,64}$/, 'Proof must record bound_head');
  fs.appendFileSync(path.join(sourceRoot, 'lib/paths.js'), '\n// unrelated source drift after Prove\n');
  commitAll(sourceRoot, 'feat: unrelated source change after Prove');
  assert.strictEqual(
    independentScopeFingerprint(sourceRoot, boundHead),
    committedFingerprint,
    'the Proof must stay self-consistent with its own bound_head tree after unrelated drift'
  );
  assert.notStrictEqual(
    independentScopeFingerprint(sourceRoot),
    committedFingerprint,
    'the current HEAD tree must really differ, otherwise the drift regression above is vacuous'
  );
  assert.notStrictEqual(git(sourceRoot, ['rev-parse', 'HEAD']), boundHead, 'the drift commit must not be the bound_head');
});

// ── Stage A-R9 regressions ──────────────────────────────────────────────────

// P1-A (blocking): `--output-dir` pointing INTO a tracked source tree must never
// hide a dirty tracked file from the guard, and must never let a Proof be
// written over tracked source (which would mutate the repo it is proving).
test('11. P1-A: dirty tracked source + --output-dir covering that file exits 2 with zero Proof and zero residue', () => {
  const scratchRoot = makeScratch('vh-prove-bypass-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const tmpSandboxRoot = path.join(scratchRoot, 'loopx-tmp');
  const env = { ...process.env, LOOPX_TMP_DIR: tmpSandboxRoot, LOOPX_USAGE_PING: '0' };

  // Dirty a TRACKED source file that lives inside the output directory. Before the
  // fix, the whole output directory was excluded from the dirty scan, so this
  // exited 0 and certified uncommitted source.
  const trackedMarkdown = path.join(sourceRoot, 'skills/verification-harness/SKILL.md');
  fs.appendFileSync(trackedMarkdown, '\n<!-- dirty draft for P1-A regression -->\n');
  const coveredOutDir = path.join(sourceRoot, 'skills/verification-harness');

  const dirty = spawnSync(process.execPath, [sourceScript, '--output-dir', coveredOutDir], {
    cwd: sourceRoot,
    encoding: 'utf8',
    timeout: 60000,
    env,
  });
  assert.strictEqual(dirty.status, 2, `dirty tracked source must fail closed (status=${dirty.status}):\n${dirty.stderr}`);
  assert.match(dirty.stderr, /\[FAIL-CLOSED\].*dirty/i, 'the rejection must name the dirty working tree, not swallow it');
  assert.strictEqual(fs.existsSync(path.join(coveredOutDir, 'cli-surface-proof.json')), false, 'no Proof JSON may be written over tracked source');
  assert.strictEqual(fs.existsSync(path.join(coveredOutDir, 'cli-surface-proof.md')), false, 'no Proof Markdown may be written over tracked source');
  assert.deepStrictEqual(fs.existsSync(tmpSandboxRoot) ? fs.readdirSync(tmpSandboxRoot) : [], [], 'rejection must leave no sandbox residue');

  // Even a CLEAN tracked directory is refused: writing Proof artifacts into a
  // tracked source tree would mutate the very repo the Proof claims is untouched.
  const cleanRoot = prepareSourceCopy(makeScratch('vh-prove-bypass-clean-'));
  const cleanScript = path.join(cleanRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const cleanOutDir = capsuleDirFor(cleanRoot);
  const trackedDir = spawnSync(process.execPath, [cleanScript, '--output-dir', cleanOutDir], {
    cwd: cleanRoot,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp-clean'), LOOPX_USAGE_PING: '0' },
  });
  assert.strictEqual(trackedDir.status, 2, `a tracked --output-dir must fail closed even on a clean tree (status=${trackedDir.status}):\n${trackedDir.stderr}`);
  assert.match(trackedDir.stderr, /tracked source tree/, 'the rejection must explain the tracked-output-directory rule');
  assert.strictEqual(fs.existsSync(path.join(cleanOutDir, 'cli-surface-proof.json')), false);
});

// H2: a pure docs/** change must not invalidate code evidence (ADR-0011 d5 /
// REQ-EVIDENCE-FRESH-1). Evaluated with the independent Oracle AND the production
// fingerprint, so both definitions must agree.
test('12. H2: a pure docs/** commit leaves scope_fingerprint unchanged (test 7 stays green)', () => {
  const sourceRoot = prepareSourceCopy(makeScratch('vh-docs-only-'));
  const baseline = independentScopeFingerprint(sourceRoot);
  assert.strictEqual(PROVE_MODULE.sourceScopeFingerprint(sourceRoot), baseline, 'production fingerprint must match the independent Oracle on the baseline');

  fs.mkdirSync(path.join(sourceRoot, 'docs/guides'), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, 'docs/guides/prose.md'), '# documentation only\n\nNo source change.\n');
  commitAll(sourceRoot, 'docs: pure docs/** change');

  assert.strictEqual(
    independentScopeFingerprint(sourceRoot),
    baseline,
    'a docs/**-only commit must not change the content-addressed scope_fingerprint'
  );
  assert.strictEqual(PROVE_MODULE.sourceScopeFingerprint(sourceRoot), baseline, 'production fingerprint must ignore docs/** exactly like the Oracle');
});

// H2: every non-contract Markdown file (skill docs, feature maps, evidence) is
// outside the code-evidence scope; the contract is bound by contract_revision.
test('13. H2: a non-contract *.md commit leaves scope_fingerprint unchanged (test 7 stays green)', () => {
  const sourceRoot = prepareSourceCopy(makeScratch('vh-md-only-'));
  const baseline = independentScopeFingerprint(sourceRoot);

  fs.writeFileSync(path.join(sourceRoot, 'skills/verification-harness/NOTES.md'), '# Maintainer notes\n\nMarkdown only.\n');
  commitAll(sourceRoot, 'docs(verification-harness): non-contract markdown note');

  assert.strictEqual(independentScopeFingerprint(sourceRoot), baseline, 'a non-contract *.md commit must not change scope_fingerprint');
  assert.strictEqual(PROVE_MODULE.sourceScopeFingerprint(sourceRoot), baseline, 'production fingerprint must ignore non-contract *.md exactly like the Oracle');

  // A real source change must still move the fingerprint — the exclusion is not a
  // blanket "ignore everything".
  fs.appendFileSync(path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js'), '\n// real source change\n');
  commitAll(sourceRoot, 'fix(verification-harness): real source change');
  assert.notStrictEqual(independentScopeFingerprint(sourceRoot), baseline, 'a real source change must change scope_fingerprint');
});

// H1: `approve contract` rewrites 04-contract.md, which is the `contract_revision`
// input, so the committed Proof goes stale the moment Gate 1 is recorded. The
// required order is approve -> same-round re-prove -> commit the new Proof.
test('14. H1: Contract-Status change stales the Proof (red) and a same-round re-prove makes it green', () => {
  const scratchRoot = makeScratch('vh-gate1-reprove-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const sourceCapsuleDir = capsuleDirFor(sourceRoot);
  const contractPath = path.join(sourceCapsuleDir, '04-contract.md');
  const proofsDir = path.join(sourceCapsuleDir, 'proofs');
  const proofPath = path.join(proofsDir, 'cli-surface-proof.json');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'), LOOPX_USAGE_PING: '0' };

  const setStatus = (status) => {
    const text = fs.readFileSync(contractPath, 'utf8').replace(/- \*\*Contract-Status\*\*: .*/u, `- **Contract-Status**: ${status}`);
    fs.writeFileSync(contractPath, text);
  };
  const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  const prove = (label) => {
    const run = spawnSync(process.execPath, [sourceScript, '--output-dir', proofsDir], {
      cwd: sourceRoot, encoding: 'utf8', timeout: 60000, env,
    });
    assert.strictEqual(run.status, 0, `${label} Prove must run (status=${run.status}):\n${run.stderr}`);
    return JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  };

  // Baseline: pre-approval contract, Proof bound to it, committed.
  setStatus('DRAFT (Pending Approval)');
  commitAll(sourceRoot, 'docs(verification-harness): pre-approval contract');
  const beforeApproval = prove('pre-approval');
  assert.strictEqual(beforeApproval.contract_revision, sha(contractPath), 'Proof must bind the pre-approval contract');
  commitAll(sourceRoot, 'chore(verification-harness): commit pre-approval Proof');

  // Gate 1 approval rewrites the contract line in place (same as `approve contract`).
  setStatus('FROZEN & APPROVED');
  commitAll(sourceRoot, 'docs(verification-harness): Gate 1 freeze (approve contract)');
  const committed = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  assert.notStrictEqual(
    committed.contract_revision,
    sha(contractPath),
    'after approve contract the committed Proof must be stale (this is the H1 red state)'
  );

  // Same-round re-prove + commit of the new Proof turns the guard green again.
  const afterReProve = prove('post-approval');
  assert.strictEqual(afterReProve.contract_revision, sha(contractPath), 're-proved Proof must bind the approved contract');
  assert.strictEqual(afterReProve.scope_fingerprint, independentScopeFingerprint(sourceRoot), 're-proved fingerprint must match the independent Oracle');
  commitAll(sourceRoot, 'chore(verification-harness): re-prove after Gate 1 approval');
  const finalProof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  assert.strictEqual(finalProof.contract_revision, sha(contractPath), 'committed re-proved Proof must be fresh at the new head');
});

// M1: a second feature reuses the same command safely; its Proof binds that
// feature's contract, and a missing contract fails closed with zero residue.
test('15. M1: --feature <name> parameterizes proofs/contract; second feature runs twice and missing contract fails closed', () => {
  const scratchRoot = makeScratch('vh-feature-param-');
  const sourceRoot = prepareSourceCopy(scratchRoot);
  const sourceScript = path.join(sourceRoot, 'skills/verification-harness/scripts/prove-cli-surface.js');
  const secondCapsule = path.join(sourceRoot, 'specs/features/second-feature');
  const secondContract = path.join(secondCapsule, '04-contract.md');
  const outDir = path.join(scratchRoot, 'second-proof');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp2'), LOOPX_USAGE_PING: '0' };

  fs.mkdirSync(secondCapsule, { recursive: true });
  fs.writeFileSync(secondContract, [
    '# Contract: second-feature',
    '',
    '- **Contract-Status**: DRAFT (Pending Approval)',
    '- **AC**: AC-1 (Story-1) second feature CLI surface verified',
    '',
  ].join('\n'));
  commitAll(sourceRoot, 'feat(second-feature): add capsule contract');

  for (const run of [1, 2]) {
    const res = spawnSync(process.execPath, [sourceScript, '--feature', 'second-feature', '--output-dir', outDir], {
      cwd: sourceRoot, encoding: 'utf8', timeout: 60000, env,
    });
    assert.strictEqual(res.status, 0, `second-feature run ${run} must succeed (status=${res.status}):\n${res.stderr}`);
  }
  const proof = JSON.parse(fs.readFileSync(path.join(outDir, 'cli-surface-proof.json'), 'utf8'));
  const expectedContractRevision = crypto.createHash('sha256').update(fs.readFileSync(secondContract)).digest('hex');
  assert.strictEqual(proof.contract_revision, expectedContractRevision, '--feature Proof must bind the second feature contract, not verification-harness');
  assert.strictEqual(proof.source_dirty, false);

  const missingOutDir = path.join(scratchRoot, 'missing-proof');
  const missing = spawnSync(process.execPath, [sourceScript, '--feature', 'missing-feature', '--output-dir', missingOutDir], {
    cwd: sourceRoot, encoding: 'utf8', timeout: 60000, env,
  });
  assert.strictEqual(missing.status, 2, `a missing feature contract must fail closed (status=${missing.status}):\n${missing.stderr}`);
  assert.match(missing.stderr, /contract not found for --feature missing-feature/, 'the rejection must name the missing contract');
  assert.strictEqual(fs.existsSync(path.join(missingOutDir, 'cli-surface-proof.json')), false, 'missing contract must not emit a Proof');
  assert.deepStrictEqual(fs.existsSync(env.LOOPX_TMP_DIR) ? fs.readdirSync(env.LOOPX_TMP_DIR) : [], [], 'missing contract must leave no sandbox residue');
});

// L2: `--output-dir` must never swallow a flag or an empty value as a directory.
test('16. L2: --output-dir --help / =-x / empty all fail closed without creating a directory or a Proof', () => {
  const scratchRoot = makeScratch('vh-argneg-');
  const env = { ...process.env, LOOPX_TMP_DIR: path.join(scratchRoot, 'loopx-tmp'), LOOPX_USAGE_PING: '0' };

  for (const argv of [['--output-dir', '--help'], ['--output-dir=-x'], ['--output-dir', ''], ['--output-dir']]) {
    const res = spawnSync(process.execPath, [PROVE_SCRIPT, ...argv], { cwd: scratchRoot, encoding: 'utf8', timeout: 60000, env });
    assert.strictEqual(res.status, 2, `${JSON.stringify(argv)} must fail closed with exit 2 (got ${res.status})`);
    assert.match(res.stderr, /--output-dir requires a directory path/, `${JSON.stringify(argv)} must explain the rejected output dir`);
  }
  for (const bogus of ['--help', '-x']) {
    assert.strictEqual(fs.existsSync(path.join(scratchRoot, bogus)), false, `no directory may be created literally named ${bogus}`);
  }
  assert.strictEqual(fs.existsSync(path.join(scratchRoot, 'cli-surface-proof.json')), false, 'no Proof may be emitted at the cwd');
});

// P2-B: top-level agent instructions must not keep claiming the skill is
// unlanded, and every skill inventory must agree on the same count.
test('17. P2-B: AGENTS.md, skills/README.md and preflight CORE_SKILLS agree on 11 skills and verification-harness is available', () => {
  const agentsMd = fs.readFileSync(path.join(PROJECT_ROOT, 'AGENTS.md'), 'utf8');
  const skillsReadme = fs.readFileSync(path.join(PROJECT_ROOT, 'skills/README.md'), 'utf8');
  const preflight = fs.readFileSync(path.join(PROJECT_ROOT, 'scripts/preflight-check.sh'), 'utf8');

  const agentsCount = agentsMd.match(/skills\/`\s*下\s*(\d+)\s*项技能/u);
  assert.ok(agentsCount, 'AGENTS.md must state the skill inventory count');
  assert.strictEqual(agentsCount[1], '11', 'AGENTS.md must count 11 skills');

  const readmeCount = skillsReadme.match(/核心\s+(\d+)\s+项/u);
  assert.ok(readmeCount, 'skills/README.md must state the skill inventory count');
  assert.strictEqual(readmeCount[1], '11', 'skills/README.md must count 11 skills');

  const coreBlock = preflight.match(/CORE_SKILLS=\(([\s\S]*?)\n\)/u);
  assert.ok(coreBlock, 'scripts/preflight-check.sh must declare CORE_SKILLS');
  const coreSkills = Array.from(coreBlock[1].matchAll(/"([^"]+)"/gu)).map((m) => m[1]);
  assert.strictEqual(coreSkills.length, 11, 'CORE_SKILLS must list exactly 11 skills');
  assert.strictEqual(agentsCount[1], String(coreSkills.length), 'AGENTS.md count must match CORE_SKILLS');
  assert.strictEqual(readmeCount[1], String(coreSkills.length), 'skills/README.md count must match CORE_SKILLS');

  assert.ok(coreSkills.includes('verification-harness'), 'CORE_SKILLS must include verification-harness');
  assert.match(skillsReadme, /`verification-harness`/, 'skills/README.md must list verification-harness');
  assert.doesNotMatch(agentsMd, /verification-harness`（W5 `#43`，未解锁）/u, 'AGENTS.md must not keep describing verification-harness as unlanded');
  assert.match(agentsMd, /verification-harness/u, 'AGENTS.md must still reference verification-harness');
});

// ADR-0019 regression: Gate 1's headless single_owner comment path must be
// exercised by the Prove itself, not only documented. The old `--interactive`
// TTY requirement is a fallback, never the required authorization surface.
test('18. Step 4 covers ADR-0019 headless single_owner gate=1 authorization (no TTY)', () => {
  const proofPath = path.join(PROJECT_ROOT, PROOF_ARTIFACTS_DIR, 'cli-surface-proof.json');
  assert.strictEqual(fs.existsSync(proofPath), true, 'Committed Proof JSON must exist');
  const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  const step = (proof.steps || []).find((s) => s.id === 'cli-gate1-approve-and-tamper-detect');
  assert.ok(step, 'Proof must contain cli-gate1-approve-and-tamper-detect');
  assert.strictEqual(step.status, 'passed', 'Gate 1 step must be passed');
  const text = (step.observations || []).join(' ');
  assert.match(text, /single_owner/u, 'step 4 must record the single_owner comment path');
  assert.match(text, /accepted_by/u, 'step 4 must record the accepted_by author condition');
  assert.match(text, /no TTY/u, 'step 4 must record that the pass needs no TTY');
  assert.match(text, /independent/u, 'step 4 must keep the independent second-principal path');
});

// D3 (TRE-174 SCOPE-WIDE layered gate): `npm run prove:freshness` is the
// delivery-time / scheduled-main freshness gate. It recomputes BOTH sides with
// bare git — the recorded `scope_fingerprint` field is never trusted on its own —
// and maps the outcome to exit 0 (fresh) / 1 ([STALE] + both heads) / 2
// (indeterminate, fail-closed). An unset or tampered binding must never read fresh.
test('19. prove:freshness: fresh=0, stale=1 (+[STALE] +both heads), missing/tampered/unresolvable binding=2', () => {
  const scratchRoot = makeScratch('vh-prove-freshness-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'specs/archive/verification-harness/04-contract.md'), '# Contract: fixture\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-freshness@example.com']);
  git(repo, ['config', 'user.name', 'prove-freshness']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const headA = commitAll(repo, 'chore: freshness fixture baseline');
  const baselineTree = git(repo, ['rev-parse', 'HEAD^{tree}']);

  const proofPath = path.join(proofsDir, 'cli-surface-proof.json');
  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifestA = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, headA);
  assert.ok(Array.isArray(manifestA) && manifestA.length > 0, 'fixture manifest must be non-empty');
  const writeProof = (overrides = {}) => {
    const proof = {
      schema_version: 'loopx_verification_harness_proof_v1',
      scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
      bound_head: headA,
      bound_tree: baselineTree,
      scope_fingerprint: independentScopeFingerprint(repo, headA),
      scope_manifest: manifestA,
      contract_revision: sha256File(path.join(repo, 'specs/archive/verification-harness/04-contract.md')),
      overall_status: 'passed',
      steps: [{ id: 'fixture-step', status: 'passed' }],
      ...overrides,
    };
    fs.writeFileSync(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
    // Freshness is judged against HEAD, so every fixture Proof must be committed
    // before it can be evidence. Committing only touches the proofs dir, which the
    // scope fingerprint excludes.
    commitAll(repo, 'chore: commit fixture Proof');
  };
  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  // 1. Fresh: the recorded manifest and HEAD describe the same scope content.
  writeProof();
  const fresh = run();
  assert.strictEqual(fresh.status, 0, `fresh Proof must exit 0 (status=${fresh.status}):\n${fresh.stdout}\n${fresh.stderr}`);
  assert.match(fresh.stdout, /\[FRESH\]/, 'fresh run must report [FRESH]');
  assert.ok(fresh.stdout.includes(headA), 'fresh run must print the bound/current head');

  // 2. Tampered recorded fingerprint: not "stale", indeterminate (exit 2).
  writeProof({ scope_fingerprint: 'f'.repeat(64) });
  const tampered = run();
  assert.strictEqual(tampered.status, 2, `a tampered scope_fingerprint must fail closed (status=${tampered.status})`);
  assert.match(tampered.stderr, /\[FAIL-CLOSED\].*scope_fingerprint/i, 'tampered binding must be named explicitly');

  // 2b. Missing contract_revision (P3-1): still exit 2, but the diagnostic must
  //     name the field instead of printing the literal `undefined`.
  writeProof({ contract_revision: undefined });
  const noContract = run();
  assert.strictEqual(noContract.status, 2, `a Proof without contract_revision must fail closed (status=${noContract.status})`);
  assert.match(noContract.stderr, /contract_revision/i, 'missing contract_revision must be named');
  assert.match(noContract.stderr, /\(missing\)/, 'the diagnostic must mark the field as missing');
  assert.doesNotMatch(noContract.stderr, /\bundefined\b/, 'the fail-closed diagnostic must not print `undefined`');

  // 3. Missing bound_head: the audit field is part of the Proof schema and its
  //    absence removes every PR-time cross-check, so it stays fail-closed.
  writeProof({ bound_head: undefined });
  const missing = run();
  assert.strictEqual(missing.status, 2, `a Proof without bound_head must fail closed (status=${missing.status})`);
  assert.match(missing.stderr, /\[FAIL-CLOSED\].*bound_head/i, 'missing bound_head must be named explicitly');

  // 3b. Missing scope_manifest (the durable half of the binding): fail closed and
  //     name the field, never print the literal `undefined` (F6).
  writeProof({ scope_manifest: undefined });
  const noManifest = run();
  assert.strictEqual(noManifest.status, 2, `a Proof without scope_manifest must fail closed (status=${noManifest.status})`);
  assert.match(noManifest.stderr, /\[FAIL-CLOSED\].*scope_manifest/i, 'missing scope_manifest must be named explicitly');
  assert.doesNotMatch(noManifest.stderr, /undefined/, 'the fail-closed diagnostic must not print `undefined`');

  // 4. Unresolvable bound_head (the squash-merged shape) with an intact manifest:
  //    the recorded side is rebuilt from the manifest, so the Proof is still
  //    judgeable — this is the durable path, not a fallback to another object.
  //    P3-2 option (b): `bound_tree` is audit-only and MAY be absent; the
  //    authority is `scope_manifest`, so its absence alone must stay FRESH.
  writeProof({ bound_head: 'a'.repeat(40), bound_tree: undefined });
  const durable = run();
  assert.strictEqual(durable.status, 0, `a squash-shaped Proof must stay judgeable via scope_manifest (status=${durable.status}):\n${durable.stdout}\n${durable.stderr}`);
  assert.match(durable.stdout, /\[FRESH\]/, 'manifest-backed verdict must still be reported as fresh');
  assert.match(durable.stdout, /unresolvable/i, 'the verdict must disclose that bound_head is not resolvable here');
  assert.doesNotMatch(durable.stdout, /undefined/, 'the fresh diagnostic must not print `undefined`');
  assert.doesNotMatch(durable.stderr, /bound_tree|\[FAIL-CLOSED\]/, 'an absent audit-only bound_tree must not fail closed');

  // 4b. REAL squash shape (F2): the Proof is committed into the tree, the PR is
  //     squash-merged so the branch commits (and with them bound_head/bound_tree)
  //     are unreachable, and a `--no-local` clone contains only reachable
  //     objects. The Proof must still be judged fresh there.
  const squashFixture = makeSquashMergedProofFixture('vh-prove-squash-real-');
  assert.strictEqual(
    git(squashFixture.fresh, ['ls-files', '--error-unmatch', squashFixture.proofRel]),
    squashFixture.proofRel,
    'premise: the Proof must be a tracked file in the squash-merged tree'
  );
  assert.notStrictEqual(
    spawnSync('git', ['-C', squashFixture.fresh, 'cat-file', '-e', squashFixture.proofBase], { encoding: 'utf8' }).status,
    0,
    'premise: the Proof commit must be absent from the fresh clone'
  );
  assert.notStrictEqual(
    spawnSync('git', ['-C', squashFixture.fresh, 'cat-file', '-e', squashFixture.proofTree], { encoding: 'utf8' }).status,
    0,
    'premise: the recorded bound_tree must be absent from the fresh clone'
  );
  const squashRun = spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: squashFixture.fresh, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(squashRun.status, 0, `a squash-merged Proof must be judged fresh in a fresh clone (status=${squashRun.status}):\n${squashRun.stdout}\n${squashRun.stderr}`);
  assert.match(squashRun.stdout, /\[FRESH\]/, 'squash-merged Proof must report [FRESH]');
  assert.ok(squashRun.stdout.includes(squashFixture.squashCommit), 'the verdict must print the current squash head');

  // 5. Stale: an unrelated source commit moved the current tree; both sides are
  //    recomputed for real, so the verdict is [STALE] with both heads printed.
  writeProof();
  fs.appendFileSync(path.join(repo, 'lib/paths.js'), '\n// unrelated source drift\n');
  const headB = commitAll(repo, 'feat: unrelated source drift');
  const stale = run();
  assert.strictEqual(stale.status, 1, `drifted source must exit 1 (status=${stale.status}):\n${stale.stdout}\n${stale.stderr}`);
  assert.match(stale.stdout, /\[STALE\]/, 'stale run must print [STALE]');
  assert.ok(stale.stdout.includes(headA), 'stale run must print the recorded head');
  assert.ok(stale.stdout.includes(headB), 'stale run must print the current head');
  assert.match(stale.stdout, /prove-cli-surface\.js/, 'stale run must print the regeneration command');

  // 6. No committed Proof at all: fail closed. The deletion must be committed —
  //    a worktree-only deletion is a [DIRTY] proof edit, and HEAD would still
  //    carry the old Proof.
  fs.rmSync(proofPath);
  commitAll(repo, 'chore: drop fixture Proof');
  const absent = run();
  assert.strictEqual(absent.status, 2, `a missing Proof must fail closed (status=${absent.status})`);
  assert.match(absent.stderr, /\[FAIL-CLOSED\].*Proof not found/i, 'missing Proof must be named explicitly');
});

// TRE-185 / F1 regression. The pre-fix guard resolved a Proof's recorded scope
// from `bound_head` (then `bound_tree`); a squash merge drops both from `main`,
// so the guard exited 2 and — because Four Gates is a required check — reddened
// every later PR. This test drives the REAL shape (Proof committed, PR
// squash-merged, fresh `--no-local` clone) and pins the invariant: the recorded
// side comes from `scope_manifest` alone, and the manifest stays tamper-evident.
// On the pre-TRE-185 code the very first assertion group (exit 0 in the fresh
// clone) fails, because no Proof schema carried a manifest at all.
test('20. F1 regression: squash-merged Proof is judged from scope_manifest alone; removed/swapped manifest entries fail closed', () => {
  const fixture = makeSquashMergedProofFixture('vh-f1-regression-');
  const readProof = () => JSON.parse(fs.readFileSync(fixture.proofPath, 'utf8'));
  // Freshness reads the Proof from HEAD, so a mutation must be committed to be
  // visible as a Proof verdict (an uncommitted edit is [DIRTY] instead).
  const writeProof = (proof, message = 'test: commit Proof mutation') => {
    fs.writeFileSync(fixture.proofPath, `${JSON.stringify(proof, null, 2)}\n`);
    commitAll(fixture.fresh, message);
  };
  const runFreshness = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: fixture.fresh, encoding: 'utf8', timeout: 60000 });

  // Premises of the squash shape (previously the whole fixture was missing them).
  assert.strictEqual(git(fixture.fresh, ['ls-files', '--error-unmatch', fixture.proofRel]), fixture.proofRel, 'premise: Proof is committed in the delivered tree');
  for (const [label, oid] of [['bound_head', fixture.proofBase], ['bound_tree', fixture.proofTree]]) {
    assert.notStrictEqual(
      spawnSync('git', ['-C', fixture.fresh, 'cat-file', '-e', oid], { encoding: 'utf8' }).status,
      0,
      `premise: ${label} ${oid} must not exist in a fresh clone (squash dropped it)`
    );
  }

  const committed = readProof();
  const restoreProof = () => writeProof(committed, 'test: restore committed Proof');
  // The manifest describes the DELIVERED tree, entry for entry (independent Oracle).
  assert.deepStrictEqual(committed.scope_manifest, independentScopeManifest(fixture.fresh, 'HEAD'), 'scope_manifest must describe the delivered source scope');
  assert.ok(committed.scope_manifest.length >= 2, 'fixture must cover more than one scope path so a blob swap is a real mutation');
  // And it is a lossless preimage of the recorded fingerprint.
  const rebuilt = PROVE_MODULE.buildScopeTreeFromManifest(fixture.fresh, committed.scope_manifest);
  assert.ok(rebuilt.ok, `scope_manifest must rebuild into a scope tree: ${rebuilt.error || ''}`);
  try {
    assert.strictEqual(independentScopeFingerprint(fixture.fresh, rebuilt.tree, rebuilt.env), committed.scope_fingerprint, 'scope_fingerprint must equal the fingerprint of the tree rebuilt from scope_manifest');
  } finally {
    rebuilt.cleanup();
  }

  // Baseline: fresh (this is the verdict the pre-fix code could not produce).
  const freshRun = runFreshness();
  assert.strictEqual(freshRun.status, 0, `squash-merged Proof must be fresh (status=${freshRun.status}):\n${freshRun.stdout}\n${freshRun.stderr}`);

  // Mutation 1: tampered scope_fingerprint → exit 2.
  writeProof({ ...committed, scope_fingerprint: 'f'.repeat(64) });
  const tamperedFingerprint = runFreshness();
  assert.strictEqual(tamperedFingerprint.status, 2, `tampered scope_fingerprint must fail closed (status=${tamperedFingerprint.status})`);
  restoreProof();

  // Mutation 2: a manifest blob swapped for ANOTHER REAL blob in the repository →
  // the rebuilt tree no longer matches the recorded fingerprint → exit 2.
  const otherBlob = committed.scope_manifest.find((entry) => entry.blob !== committed.scope_manifest[0].blob).blob;
  const swapped = committed.scope_manifest.map((entry, index) => (index === 0 ? { ...entry, blob: otherBlob } : entry));
  writeProof({ ...committed, scope_manifest: swapped });
  const tamperedBlob = runFreshness();
  assert.strictEqual(tamperedBlob.status, 2, `a swapped scope_manifest blob must fail closed (status=${tamperedBlob.status})`);
  restoreProof();

  // Mutation 3: scope_manifest removed entirely → exit 2, never [FRESH].
  const withoutManifest = { ...committed };
  delete withoutManifest.scope_manifest;
  writeProof(withoutManifest);
  const removed = runFreshness();
  assert.strictEqual(removed.status, 2, `a Proof without scope_manifest must fail closed (status=${removed.status})`);
  assert.match(removed.stderr, /scope_manifest/i, 'the fail-closed diagnostic must name scope_manifest');
  assert.doesNotMatch(removed.stderr, /undefined/, 'the fail-closed diagnostic must not print `undefined`');
  restoreProof();

  // Mutation 4: tampered contract_revision → exit 2 (test 7 also keeps it hard
  // red; prove:freshness must not claim fresh for a Proof that binds other bytes).
  writeProof({ ...committed, contract_revision: 'e'.repeat(64) });
  const tamperedContract = runFreshness();
  assert.strictEqual(tamperedContract.status, 2, `a tampered contract_revision must fail closed (status=${tamperedContract.status})`);
  assert.match(tamperedContract.stderr, /contract_revision/i, 'contract drift must be named explicitly');
  restoreProof();

  // Restored: green again (the mutations above touched only the working tree).
  const restoredRun = runFreshness();
  assert.strictEqual(restoredRun.status, 0, `restored Proof must be fresh again (status=${restoredRun.status})`);
});

// P3-4 (PR #147 复审): a clean committed tree is the ONLY input `prove:freshness` may
// call FRESH. An uncommitted source-scope edit means the developer is about to
// deliver something the committed Proof never described, so the local verdict
// must fail (exit 1, `[DIRTY]`) instead of returning a false green that lets the
// author skip the re-Prove. Gitignored paths (e.g. `.loopx/tmp`) never count.
test('21. P3-4: uncommitted source-scope edits report [DIRTY] (exit 1); gitignored paths stay FRESH', () => {
  const scratchRoot = makeScratch('vh-prove-dirty-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'specs/archive/verification-harness/04-contract.md'), '# Contract: fixture\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-dirty@example.com']);
  git(repo, ['config', 'user.name', 'prove-dirty']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const head = commitAll(repo, 'chore: dirty-workspace fixture baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, head);
  assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture manifest must be non-empty');
  fs.writeFileSync(path.join(proofsDir, 'cli-surface-proof.json'), `${JSON.stringify({
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: head,
    bound_tree: git(repo, ['rev-parse', 'HEAD^{tree}']),
    scope_fingerprint: independentScopeFingerprint(repo, head),
    scope_manifest: manifest,
    contract_revision: sha256File(path.join(repo, 'specs/archive/verification-harness/04-contract.md')),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  }, null, 2)}\n`);
  // Freshness is judged against HEAD: the fixture Proof must be committed.
  commitAll(repo, 'chore: commit fixture Proof');

  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  // Baseline: committed tree, nothing edited → fresh.
  const clean = run();
  assert.strictEqual(clean.status, 0, `clean workspace must stay fresh (status=${clean.status}):\n${clean.stdout}\n${clean.stderr}`);
  assert.doesNotMatch(clean.stdout, /\[DIRTY\]/);

  // A tracked source-scope file edited without committing → [DIRTY], exit 1,
  // naming the affected path and telling the author what to do.
  fs.appendFileSync(path.join(repo, 'lib/paths.js'), '\n// uncommitted local edit\n');
  const dirty = run();
  assert.strictEqual(dirty.status, 1, `a dirty source scope must exit 1 (status=${dirty.status}):\n${dirty.stdout}\n${dirty.stderr}`);
  assert.match(dirty.stdout, /\[DIRTY\]/, 'dirty run must print [DIRTY]');
  assert.match(dirty.stdout, /lib\/paths\.js/, 'dirty run must list the affected path');
  assert.match(dirty.stdout, /commit|prove-cli-surface/i, 'dirty run must tell the author to commit or re-run Prove');
  assert.doesNotMatch(dirty.stdout, /\[FRESH\]/, 'a dirty workspace must never report [FRESH]');

  git(repo, ['checkout', '--', 'lib/paths.js']);
  const restored = run();
  assert.strictEqual(restored.status, 0, `restored workspace must be fresh again (status=${restored.status}):\n${restored.stdout}\n${restored.stderr}`);

  // Gitignored scratch paths (the project-local sandbox) must not be reported.
  fs.mkdirSync(path.join(repo, '.loopx/tmp'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.loopx/tmp/scratch.txt'), 'local runtime artifact\n');
  const ignored = run();
  assert.strictEqual(ignored.status, 0, `gitignored paths must not report dirty (status=${ignored.status}):\n${ignored.stdout}\n${ignored.stderr}`);
  assert.doesNotMatch(ignored.stdout, /\[DIRTY\]/);
});

// Stage B round 2 R-1f7c25d-F1 (P1): freshness must be judged against HEAD. A
// Proof regenerated in the working tree but never committed used to be read by the
// script, so a stale HEAD looked green locally. Now the committed Proof is the
// only evidence: an uncommitted regeneration is [DIRTY] (exit 1), while a clean
// tree whose HEAD Proof is genuinely stale stays [STALE] (exit 1).
test('22. P1: a regenerated Proof left uncommitted reports [DIRTY] (exit 1), never [FRESH]', () => {
  const scratchRoot = makeScratch('vh-prove-uncommitted-proof-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  const contractRel = 'specs/archive/verification-harness/04-contract.md';
  const proofRel = 'specs/archive/verification-harness/proofs/cli-surface-proof.json';
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, contractRel), '# Contract: fixture\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-p1@example.com']);
  git(repo, ['config', 'user.name', 'prove-p1']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const headA = commitAll(repo, 'chore: fixture baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const writeProofFor = (rev) => {
    const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, rev);
    assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture manifest must be non-empty');
    fs.writeFileSync(path.join(repo, proofRel), `${JSON.stringify({
      schema_version: 'loopx_verification_harness_proof_v1',
      scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
      bound_head: rev,
      bound_tree: git(repo, ['rev-parse', `${rev}^{tree}`]),
      scope_fingerprint: independentScopeFingerprint(repo, rev),
      scope_manifest: manifest,
      contract_revision: sha256File(path.join(repo, contractRel)),
      overall_status: 'passed',
      steps: [{ id: 'fixture-step', status: 'passed' }],
    }, null, 2)}\n`);
  };
  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  writeProofFor(headA);
  commitAll(repo, 'chore: commit fixture Proof');
  const cleanRun = run();
  assert.strictEqual(cleanRun.status, 0, `clean committed tree must be fresh (status=${cleanRun.status}):\n${cleanRun.stdout}\n${cleanRun.stderr}`);
  assert.match(cleanRun.stdout, /\[FRESH\]/);

  // Move HEAD with a committed source change: the committed Proof is now stale.
  fs.appendFileSync(path.join(repo, 'lib/paths.js'), '\n// committed source drift\n');
  const headB = commitAll(repo, 'feat: committed source drift');

  // Clean tree, stale Proof in HEAD → [STALE] (regression: HEAD binding still
  // compares the recorded scope against HEAD, not against the worktree).
  const stale = run();
  assert.strictEqual(stale.status, 1, `a clean tree with a stale HEAD Proof must exit 1 (status=${stale.status}):\n${stale.stdout}\n${stale.stderr}`);
  assert.match(stale.stdout, /\[STALE\]/);
  assert.ok(stale.stdout.includes(headB), 'the stale verdict must print the current head');

  // Regenerate the Proof for the NEW HEAD but leave it uncommitted. This is the
  // exact false-green sequence the pre-fix script reported as [FRESH].
  writeProofFor(headB);
  const uncommittedProof = run();
  assert.strictEqual(uncommittedProof.status, 1, `an uncommitted regenerated Proof must exit 1 (status=${uncommittedProof.status}):\n${uncommittedProof.stdout}\n${uncommittedProof.stderr}`);
  assert.match(uncommittedProof.stdout, /\[DIRTY\]/, 'the verdict must be [DIRTY]');
  assert.match(uncommittedProof.stdout, /cli-surface-proof\.json/, 'the verdict must name the Proof artifact');
  assert.match(uncommittedProof.stdout, /Proof artifact/, 'the verdict must label the hit as a Proof artifact');
  assert.doesNotMatch(uncommittedProof.stdout, /\[FRESH\]/, 'an uncommitted Proof must never report [FRESH]');

  // Committing exactly that Proof makes the same tree fresh.
  commitAll(repo, 'chore: commit regenerated Proof');
  const freshAfterCommit = run();
  assert.strictEqual(freshAfterCommit.status, 0, `the committed regenerated Proof must be fresh (status=${freshAfterCommit.status}):\n${freshAfterCommit.stdout}\n${freshAfterCommit.stderr}`);
  assert.match(freshAfterCommit.stdout, /\[FRESH\]/);
});

// Stage B round 2 R-1f7c25d-F1 (P1), contract half: `contract_revision` must be
// checked against the contract bytes IN HEAD. Editing `04-contract.md` in the
// working tree and re-proving against those uncommitted bytes used to look fresh;
// it is now [DIRTY] (exit 1), naming the contract path.
test('23. P1: an edited 04-contract.md left uncommitted reports [DIRTY] (exit 1), never [FRESH]', () => {
  const scratchRoot = makeScratch('vh-prove-uncommitted-contract-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  const contractRel = 'specs/archive/verification-harness/04-contract.md';
  const proofRel = 'specs/archive/verification-harness/proofs/cli-surface-proof.json';
  const contractPath = path.join(repo, contractRel);
  const proofPath = path.join(repo, proofRel);
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(contractPath, '# Contract: fixture\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'prove-p1-contract@example.com']);
  git(repo, ['config', 'user.name', 'prove-p1-contract']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const head = commitAll(repo, 'chore: fixture baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, head);
  assert.ok(Array.isArray(manifest) && manifest.length > 0, 'fixture manifest must be non-empty');
  const proof = {
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: head,
    bound_tree: git(repo, ['rev-parse', 'HEAD^{tree}']),
    scope_fingerprint: independentScopeFingerprint(repo, head),
    scope_manifest: manifest,
    contract_revision: sha256File(contractPath),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  };
  fs.writeFileSync(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
  commitAll(repo, 'chore: commit fixture Proof');
  const run = () => spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });

  const cleanRun = run();
  assert.strictEqual(cleanRun.status, 0, `clean committed tree must be fresh (status=${cleanRun.status}):\n${cleanRun.stdout}\n${cleanRun.stderr}`);
  assert.match(cleanRun.stdout, /\[FRESH\]/);

  // Recreate the false-green sequence: edit the contract in the working tree AND
  // rewrite the working-tree Proof's `contract_revision` to the edited bytes (what
  // a local re-Prove does), leaving both uncommitted. The pre-fix script read both
  // from the worktree and reported [FRESH].
  fs.writeFileSync(contractPath, `${fs.readFileSync(contractPath, 'utf8')}\n<!-- uncommitted contract edit -->\n`);
  fs.writeFileSync(proofPath, `${JSON.stringify({ ...proof, contract_revision: sha256File(contractPath) }, null, 2)}\n`);

  const dirty = run();
  assert.strictEqual(dirty.status, 1, `an uncommitted contract edit must exit 1 (status=${dirty.status}):\n${dirty.stdout}\n${dirty.stderr}`);
  assert.match(dirty.stdout, /\[DIRTY\]/, 'the verdict must be [DIRTY]');
  assert.match(dirty.stdout, /04-contract\.md/, 'the verdict must name the contract');
  assert.match(dirty.stdout, /\[contract\]/, 'the verdict must label the hit as a contract');
  assert.doesNotMatch(dirty.stdout, /\[FRESH\]/, 'an uncommitted contract edit must never report [FRESH]');

  // Restoring both to HEAD is fresh again.
  git(repo, ['checkout', '--', contractRel, proofRel]);
  const restored = run();
  assert.strictEqual(restored.status, 0, `restored tree must be fresh (status=${restored.status}):\n${restored.stdout}\n${restored.stderr}`);
  assert.match(restored.stdout, /\[FRESH\]/);
});

test('24. VerifyTree L1: prove:freshness fails closed on failed/unavailable/ungrounded-not_applicable/missing Proof leaves even when hashes match HEAD', () => {
  const scratchRoot = makeScratch('vh-verifytree-l1-');
  const repo = path.join(scratchRoot, 'repo');
  const proofsDir = path.join(repo, 'specs/archive/verification-harness/proofs');
  const contractPath = path.join(repo, 'specs/archive/verification-harness/04-contract.md');
  const proofPath = path.join(proofsDir, 'cli-surface-proof.json');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(proofsDir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib/paths.js'), 'module.exports = 1;\n');
  fs.writeFileSync(contractPath, '# Contract: verifytree-l1\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'verifytree@example.com']);
  git(repo, ['config', 'user.name', 'verifytree']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  const head = commitAll(repo, 'chore: verifytree baseline');

  const scopeRels = PROVE_MODULE.proofScopeRels(FEATURE_NAME);
  const manifest = PROVE_MODULE.scopeManifestFromRev(repo, scopeRels, head);
  const baseProof = {
    schema_version: 'loopx_verification_harness_proof_v1',
    scope_manifest_schema: PROVE_MODULE.SCOPE_MANIFEST_SCHEMA,
    bound_head: head,
    bound_tree: git(repo, ['rev-parse', 'HEAD^{tree}']),
    scope_fingerprint: independentScopeFingerprint(repo, head),
    scope_manifest: manifest,
    contract_revision: sha256File(contractPath),
    overall_status: 'passed',
    steps: [{ id: 'fixture-step', status: 'passed' }],
  };
  const commitProof = (overrides) => {
    fs.writeFileSync(proofPath, `${JSON.stringify({ ...baseProof, ...overrides }, null, 2)}\n`);
    commitAll(repo, 'chore: update verifytree fixture proof');
    return spawnSync(process.execPath, [FRESHNESS_SCRIPT], { cwd: repo, encoding: 'utf8', timeout: 60000 });
  };

  // Normal control: passed overall_status + passed/justified-NA steps -> [FRESH] (exit 0)
  const ok = commitProof({
    overall_status: 'passed',
    steps: [
      { id: 'step-1', status: 'passed' },
      { id: 'step-na', status: 'not_applicable', reason: 'optional surface disabled in config' },
    ],
  });
  assert.strictEqual(ok.status, 0, `passed Proof must exit 0:\n${ok.stdout}\n${ok.stderr}`);
  assert.match(ok.stdout, /\[FRESH\]/);

  // Counterexample 1: overall_status=failed -> exit 2 + status=failed
  const failed = commitProof({
    overall_status: 'failed',
    steps: [{ id: 'step-1', status: 'failed' }],
  });
  assert.strictEqual(failed.status, 2, `failed Proof must exit 2 (got ${failed.status})`);
  assert.match(failed.stderr, /status=failed/);

  // Counterexample 2: overall_status=partial / verified_unreachable -> exit 2 + status=unavailable
  const partial = commitProof({
    overall_status: 'partial',
    steps: [{ id: 'step-canary', status: 'verified_unreachable' }],
  });
  assert.strictEqual(partial.status, 2, `partial/unavailable Proof must exit 2 (got ${partial.status})`);
  assert.match(partial.stderr, /status=unavailable/);

  // Counterexample 3: not_applicable without reason/condition -> exit 2
  const ungrounded = commitProof({
    overall_status: 'passed',
    steps: [{ id: 'step-na-bare', status: 'not_applicable' }],
  });
  assert.strictEqual(ungrounded.status, 2, `not_applicable without reason must exit 2 (got ${ungrounded.status})`);
  assert.match(ungrounded.stderr, /not_applicable without explicit reason/);

  // Counterexample 4 (P1): a Proof that simply drops `steps` must not read fresh.
  const noSteps = commitProof({ overall_status: 'passed', steps: undefined });
  assert.strictEqual(noSteps.status, 2, `Proof without steps[] must exit 2 (got ${noSteps.status})`);
  assert.match(noSteps.stderr, /no steps\[\] leaves/);

  // Counterexample 5 (P1): a Proof that drops `overall_status` must not read fresh.
  const noOverall = commitProof({ overall_status: undefined });
  assert.strictEqual(noOverall.status, 2, `Proof without overall_status must exit 2 (got ${noOverall.status})`);
  assert.match(noOverall.stderr, /overall_status/);

  // Counterexample 6 (P1): a leaf without a recognized status is not evidence.
  const noLeafStatus = commitProof({
    overall_status: 'passed',
    steps: [{ id: 'step-unknown' }],
  });
  assert.strictEqual(noLeafStatus.status, 2, `leaf without status must exit 2 (got ${noLeafStatus.status})`);
  assert.match(noLeafStatus.stderr, /without a recognized status/);
});
