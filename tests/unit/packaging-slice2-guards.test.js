'use strict';
/**
 * packaging-onboarding-e2e Slice 2 focused matrix:
 * permanent L0 guards (package-metadata-guard + user-docs-onboarding-guard),
 * VerifyTree node registration/isolation and pre-review L0 integration.
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const tree = require('../../lib/domain/verify-tree');
const preReview = require('../../lib/workflows/pre-review-check');
const packageGuard = require('../../scripts/package-metadata-guard');
const docsGuard = require('../../scripts/user-docs-onboarding-guard');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const temps = [];

after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFile(root, rel, content, mode) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  if (mode !== undefined) fs.chmodSync(full, mode);
}

function makePackageFixture() {
  const root = mkTmp('slice2-pkg-guard-');
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  writeFile(root, 'package.json', JSON.stringify(pkg, null, 2) + '\n');
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(PROJECT_ROOT, 'bin/loopx-flow'), path.join(root, 'bin/loopx-flow'));
  fs.chmodSync(path.join(root, 'bin/loopx-flow'), 0o755);
  writeFile(root, 'lib/workflows/pipeline.js', "'use strict';\nmodule.exports = {};\n");
  for (const rel of [
    'scripts/workflow-init.sh',
    'scripts/preflight-check.sh',
    'scripts/git-hooks/pre-commit',
    'templates/gitignore.template',
    'README.md',
    'LICENSE',
  ]) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(PROJECT_ROOT, rel), target);
  }
  writeFile(root, 'skills/demo/SKILL.md', '# demo skill\n');
  return root;
}

function makeDocsFixture() {
  const root = mkTmp('slice2-docs-guard-');
  writeFile(root, 'README.md', fs.readFileSync(path.join(PROJECT_ROOT, 'README.md'), 'utf8'));
  writeFile(root, 'docs/QUICKSTART.md', fs.readFileSync(path.join(PROJECT_ROOT, 'docs/QUICKSTART.md'), 'utf8'));
  return root;
}

describe('package-metadata-guard', () => {
  test('real repository passes and CLI exits 0', () => {
    const result = packageGuard.runPackageMetadataGuard(PROJECT_ROOT);
    assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
    assert.deepStrictEqual(result.violations, []);
    const cli = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'scripts/package-metadata-guard.js'), '--root', PROJECT_ROOT], {
      encoding: 'utf8', timeout: 60000,
    });
    assert.strictEqual(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /package-metadata-guard PASS/);
  });

  test('minimal runtime fixture passes', () => {
    const root = makePackageFixture();
    const result = packageGuard.runPackageMetadataGuard(root);
    assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
  });

  test('private:true is rejected with actionable diagnostics', () => {
    const root = makePackageFixture();
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.private = true;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    const result = packageGuard.runPackageMetadataGuard(root);
    assert.strictEqual(result.ok, false);
    assert.ok(result.violations.some((v) => /private/.test(v)), JSON.stringify(result.violations));
  });

  test('missing bin mapping / wrong engine / missing license+repository are rejected', () => {
    const root = makePackageFixture();
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.bin = {};
    pkg.engines = { node: '>=20.0.0' };
    delete pkg.license;
    delete pkg.repository;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    const result = packageGuard.runPackageMetadataGuard(root);
    assert.strictEqual(result.ok, false);
    const text = result.violations.join('\n');
    assert.match(text, /bin/);
    assert.match(text, /engines\.node/);
    assert.match(text, /license/);
    assert.match(text, /repository/);
  });

  test('files whitelist leaks and tarball neighbor leakage are rejected', () => {
    const root = makePackageFixture();
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.files.push('tests', 'docs', 'specs');
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    writeFile(root, 'tests/secret.test.js', 'secret\n');
    writeFile(root, 'specs/feature/04-contract.md', 'secret\n');
    const result = packageGuard.runPackageMetadataGuard(root);
    assert.strictEqual(result.ok, false);
    const text = result.violations.join('\n');
    assert.match(text, /files/);
    assert.match(text, /泄漏/);
    assert.match(text, /tests\/secret\.test\.js/);
    assert.match(text, /specs\/feature\/04-contract\.md/);
  });

  test('missing gitignore template is rejected', () => {
    const root = makePackageFixture();
    fs.rmSync(path.join(root, 'templates/gitignore.template'));
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.files = pkg.files.filter((entry) => entry !== 'templates/gitignore.template');
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    const result = packageGuard.runPackageMetadataGuard(root);
    assert.strictEqual(result.ok, false);
    const text = result.violations.join('\n');
    assert.match(text, /templates\/gitignore\.template/);
  });

  test('non-executable bin and wrong shebang are rejected', () => {
    const root = makePackageFixture();
    const binPath = path.join(root, 'bin/loopx-flow');
    fs.chmodSync(binPath, 0o644);
    const result = packageGuard.runPackageMetadataGuard(root);
    assert.strictEqual(result.ok, false);
    assert.ok(result.violations.some((v) => /755/.test(v)), JSON.stringify(result.violations));

    const root2 = makePackageFixture();
    const bin2 = path.join(root2, 'bin/loopx-flow');
    fs.writeFileSync(bin2, '#!/bin/sh\n' + fs.readFileSync(bin2, 'utf8').split('\n').slice(1).join('\n'));
    fs.chmodSync(bin2, 0o755);
    const result2 = packageGuard.runPackageMetadataGuard(root2);
    assert.strictEqual(result2.ok, false);
    assert.ok(result2.violations.some((v) => /shebang/.test(v)), JSON.stringify(result2.violations));
  });
});

describe('user-docs-onboarding-guard', () => {
  test('real README/QUICKSTART pass and CLI exits 0', () => {
    const result = docsGuard.runUserDocsOnboardingGuard(PROJECT_ROOT);
    assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
    const cli = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'scripts/user-docs-onboarding-guard.js'), '--root', PROJECT_ROOT], {
      encoding: 'utf8', timeout: 60000,
    });
    assert.strictEqual(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /user-docs-onboarding-guard PASS/);
    const readme = fs.readFileSync(path.join(PROJECT_ROOT, 'README.md'), 'utf8');
    assert.doesNotMatch(readme, /docs\/adr/);
    assert.ok(!readme.includes('bin/' + 'loopx-flow'));
    assert.doesNotMatch(readme, /loopx\s*>=\s*2\.0\.0/);
  });

  test('README repo-relative entry, ADR link and stale >=2.0.0 are rejected', () => {
    for (const injected of [
      '运行 ./bin/' + 'loopx-flow init',
      '参见 [决策](docs/adr/README.md)',
      '兼容要求: loopx >= 2.0.0',
    ]) {
      const root = makeDocsFixture();
      const readmePath = path.join(root, 'README.md');
      fs.appendFileSync(readmePath, `\n${injected}\n`);
      const result = docsGuard.runUserDocsOnboardingGuard(root);
      assert.strictEqual(result.ok, false, `injection must fail: ${injected}`);
      assert.ok(result.violations.length >= 1);
    }
  });

  test('README missing required onboarding section is rejected', () => {
    const root = makeDocsFixture();
    const readmePath = path.join(root, 'README.md');
    const lines = fs.readFileSync(readmePath, 'utf8').split('\n');
    const filtered = lines.filter((line) => !/^#{1,6}\s+.*(?:troubleshooting|故障排查)/i.test(line));
    fs.writeFileSync(readmePath, filtered.join('\n'));
    const result = docsGuard.runUserDocsOnboardingGuard(root);
    assert.strictEqual(result.ok, false);
    assert.ok(result.violations.some((v) => /Troubleshooting|故障排查/.test(v)), JSON.stringify(result.violations));
  });

  test('QUICKSTART stale local-registry default, repo-relative entry and stale 2.0.0 are rejected', () => {
    for (const injected of [
      '运行 init 会在本地初始化 `.loopx/registry.json`。',
      '执行 `./bin/' + 'loopx-flow init`。',
      '需要 loopx >= 2.0.0。',
    ]) {
      const root = makeDocsFixture();
      const quickPath = path.join(root, 'docs/QUICKSTART.md');
      fs.appendFileSync(quickPath, `\n${injected}\n`);
      const result = docsGuard.runUserDocsOnboardingGuard(root);
      assert.strictEqual(result.ok, false, `injection must fail: ${injected}`);
      assert.ok(result.violations.length >= 1, JSON.stringify(result.violations));
    }
  });

  test('negated local-registry statement in QUICKSTART is accepted', () => {
    const root = makeDocsFixture();
    const quickPath = path.join(root, 'docs/QUICKSTART.md');
    fs.appendFileSync(quickPath, '\n本工具不会在外部仓创建本地 `.loopx/registry.json`。\n');
    const result = docsGuard.runUserDocsOnboardingGuard(root);
    assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
  });
});

describe('VerifyTree registration and pre-review L0 wiring', () => {
  test('two L0 guard nodes and L1-Quick packaging-and-onboarding are registered and isolated', () => {
    const pkgNode = tree.getNode('package-metadata-guard');
    const docsNode = tree.getNode('user-docs-onboarding-guard');
    const l1Node = tree.getNode('packaging-and-onboarding');
    assert.ok(pkgNode && docsNode && l1Node);
    assert.strictEqual(pkgNode.layer, tree.LAYERS.L0);
    assert.strictEqual(docsNode.layer, tree.LAYERS.L0);
    assert.strictEqual(l1Node.layer, tree.LAYERS.L1_QUICK);
    assert.deepStrictEqual(pkgNode.checker.paths, ['scripts/package-metadata-guard.js']);
    assert.deepStrictEqual(docsNode.checker.paths, ['scripts/user-docs-onboarding-guard.js']);
    assert.strictEqual(l1Node.checker.id, 'lint-runner');
    assert.deepStrictEqual(l1Node.checker.paths, ['scripts/lint-runner.js']);
    for (const ref of ['package.json', 'bin/loopx-flow', 'templates/gitignore.template']) {
      assert.ok(pkgNode.input_refs.includes(ref), `missing input_ref ${ref}`);
    }
    for (const ref of ['README.md', 'docs/QUICKSTART.md']) {
      assert.ok(docsNode.input_refs.includes(ref), `missing input_ref ${ref}`);
    }
    for (const ref of [
      'package.json', 'bin/loopx-flow', 'templates/gitignore.template',
      'scripts/workflow-init.sh', 'scripts/preflight-check.sh',
      'lib/workflows/pipeline.js', 'lib/workflows/core.js', 'lib/workflows/runtime.js',
      'lib/workflows/pre-review-check.js', 'lib/workflows/prove-surface.js',
      'lib/paths.js', 'README.md', 'docs/QUICKSTART.md',
    ]) {
      assert.ok(l1Node.input_refs.includes(ref), `L1 node missing input_ref ${ref}`);
    }
    assert.ok(l1Node.unit_tests.includes('tests/unit/packaging-install-e2e.test.js'));
    assert.ok(l1Node.unit_tests.includes('tests/unit/packaging-slice1.test.js'));
    for (const node of [pkgNode, docsNode, l1Node]) {
      assert.doesNotThrow(() => tree.validateNode(node));
      for (const testFile of node.unit_tests || []) {
        assert.ok(fs.existsSync(path.join(PROJECT_ROOT, testFile)), `unit_tests file must exist: ${testFile}`);
      }
    }
    assert.ok(tree.testsForChangedFiles(['README.md']).surfaces.includes('packaging-and-onboarding'));
    assert.ok(tree.testsForChangedFiles(['tests/unit/packaging-install-e2e.test.js']).surfaces.includes('packaging-and-onboarding'));
  });

  test('source repo pre-review L0 executes both guards; external repo reports non-skipped clean verdicts', () => {
    const source = preReview.runL0Checks(PROJECT_ROOT, { changedFiles: [] });
    for (const id of ['package-metadata-guard', 'user-docs-onboarding-guard']) {
      assert.ok(source[id], `missing source L0 verdict ${id}`);
      assert.strictEqual(source[id].skipped === true, false, `${id} must not skip in source repo`);
      assert.strictEqual(source[id].ok, true, `${id}: ${JSON.stringify(source[id].violations)}`);
    }
    const externalDir = mkTmp('slice2-external-');
    writeFile(externalDir, 'README.md', '# external\n');
    const external = preReview.runL0Checks(externalDir, { changedFiles: [] });
    for (const id of ['package-metadata-guard', 'user-docs-onboarding-guard']) {
      assert.strictEqual(external[id].ok, true);
      assert.strictEqual(external[id].skipped === true, false);
    }
  });

  test('injected guard failure is surfaced by evaluatePreReview as blocking violations', () => {
    const result = preReview.evaluatePreReview({
      root: PROJECT_ROOT,
      changedFiles: [],
      l0: {
        'syntax-and-hygiene': { ok: true, violations: [] },
        'arch-layer-boundary': { ok: true, violations: [] },
        'adr-and-context-index': { ok: true, violations: [] },
        'write-scope-guard': { ok: true, violations: [] },
        'pr-structured-consistency': { ok: true, violations: [] },
        'package-metadata-guard': { ok: false, violations: ['private=true'] },
        'user-docs-onboarding-guard': { ok: false, violations: ['README missing section'] },
      },
      enforceL1: false,
    });
    assert.strictEqual(result.ok, false);
    assert.ok(result.violations.some((v) => /^package-metadata-guard: private=true/.test(v)), JSON.stringify(result.violations));
    assert.ok(result.violations.some((v) => /^user-docs-onboarding-guard: README missing section/.test(v)), JSON.stringify(result.violations));
  });
});
