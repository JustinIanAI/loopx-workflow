'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { runRatchet, measureTree } = require('../../scripts/l0-ratchet');
const { resolveRatchetBaseRef } = require('../../scripts/lint-runner');
const { runArchGuard } = require('../../scripts/arch-guard');
const verifyTree = require('../../lib/domain/verify-tree');

const ROOT = path.resolve(__dirname, '../..');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-l0-guards-'));
  execFileSync('git', ['-C', dir, 'init', '-b', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'a.js'), 'function alpha() { return 1; }\nmodule.exports = { alpha };\n');
  const m = measureTree(dir);
  fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
    schema_version: 1,
    current_wave: 0,
    scope: ['lib/**'],
    modules: m,
  }, null, 2) + '\n');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'base'], { stdio: 'ignore' });
  return dir;
}

test('l0-ratchet --base-ref rejects silently raising an existing module baseline', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, 'lib', 'a.js'), 'function alpha() { return 1; }\nfunction beta() { return 2; }\nmodule.exports = { alpha, beta };\n');
    const m = measureTree(dir);
    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1,
      current_wave: 0,
      scope: ['lib/**'],
      modules: m,
    }, null, 2) + '\n');
    const res = runRatchet(dir, { baseRef: 'main' });
    assert.equal(res.ok, false);
    assert.match(res.violations.join('\n'), /禁止无依据抬高阈值/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('l0-ratchet --base-ref allows new module with zero slack and rejects padded slack', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, 'lib', 'new-mod.js'), 'function fresh() { return 42; }\nmodule.exports = { fresh };\n');
    const exact = measureTree(dir);
    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1,
      current_wave: 0,
      scope: ['lib/**'],
      modules: exact,
    }, null, 2) + '\n');
    const okRes = runRatchet(dir, { baseRef: 'main' });
    assert.equal(okRes.ok, true, okRes.violations.join('\n'));

    const padded = structuredClone(exact);
    padded['lib/new-mod.js'].lines += 5;
    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1,
      current_wave: 0,
      scope: ['lib/**'],
      modules: padded,
    }, null, 2) + '\n');
    const badRes = runRatchet(dir, { baseRef: 'main' });
    assert.equal(badRes.ok, false);
    assert.match(badRes.violations.join('\n'), /必须零余量精确登记/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('arch-guard passes dynamically across all lib/workflows and lib/review modules', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'arch-guard.js')], { encoding: 'utf8' });
  assert.match(out, /0 boundary violations/);
});

test('l0-ratchet --base-ref fails closed when baseRef is missing or candidate baseline is deleted', () => {
  const dir = makeTempRepo();
  try {
    const missingRef = runRatchet(dir, { baseRef: 'nonexistent-ref' });
    assert.equal(missingRef.ok, false);
    assert.match(missingRef.violations.join('\n'), /不可用、解析失败或缺少有效 modules 映射/);

    fs.unlinkSync(path.join(dir, 'slimming-baseline.json'));
    execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'commit', '-m', 'delete baseline'], { stdio: 'ignore' });
    const deletedRes = runRatchet(dir, { baseRef: 'HEAD~1' });
    assert.equal(deletedRes.ok, false);
    assert.match(deletedRes.violations.join('\n'), /缺失（基线文件已被删除）/);

    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({ schema_version: 1 }, null, 2) + '\n');
    execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'commit', '-m', 'baseline without modules'], { stdio: 'ignore' });
    const noModsRes = runRatchet(dir, { baseRef: 'HEAD' });
    assert.equal(noModsRes.ok, false);
    assert.match(noModsRes.violations.join('\n'), /缺少有效 modules 映射/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lint-runner resolveRatchetBaseRef handles CLI, env, PR CI, and empty fail-closed', () => {
  assert.deepEqual(
    resolveRatchetBaseRef(['--base-ref', 'origin/main'], { LOOPX_RATCHET_BASE_REF: 'HEAD', GITHUB_BASE_REF: 'dev' }),
    { baseRef: 'origin/main', error: '' },
  );
  assert.deepEqual(resolveRatchetBaseRef(['--base-ref=HEAD'], {}), { baseRef: 'HEAD', error: '' });
  assert.deepEqual(resolveRatchetBaseRef([], { LOOPX_RATCHET_BASE_REF: 'origin/release' }), { baseRef: 'origin/release', error: '' });
  assert.deepEqual(
    resolveRatchetBaseRef([], { GITHUB_BASE_REF: 'main', GITHUB_EVENT_NAME: 'pull_request' }),
    { baseRef: 'origin/main', error: '' },
  );
  assert.deepEqual(
    resolveRatchetBaseRef([], { GITHUB_BASE_REF: 'main', GITHUB_EVENT_NAME: 'push' }),
    { baseRef: '', error: '' },
  );
  assert.deepEqual(resolveRatchetBaseRef([], {}), { baseRef: '', error: '' });

  const missingVal = resolveRatchetBaseRef(['--base-ref'], {});
  assert.equal(missingVal.baseRef, '');
  assert.match(missingVal.error, /fail-closed/);

  const emptyVal = resolveRatchetBaseRef(['--base-ref='], {});
  assert.equal(emptyVal.baseRef, '');
  assert.match(emptyVal.error, /fail-closed/);
});

test('gate-lint.sh forwards --base-ref into lint-runner and fails closed on unreadable ref', () => {
  const res = spawnSync(path.join(ROOT, 'scripts', 'gate-lint.sh'), ['--base-ref', 'nonexistent-ref-xyz'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stdout + res.stderr, /nonexistent-ref-xyz:slimming-baseline\.json 不可用/);
});

test('arch-guard rejects lib/review importing skills/** (recursive scan)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-arch-skills-'));
  try {
    fs.mkdirSync(path.join(dir, 'lib', 'review', 'nested'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'lib', 'review', 'nested', 'bad.js'),
      "const helper = require('../../../skills/foo/bar');\nmodule.exports = { helper };\n",
    );
    const res = runArchGuard(dir);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /lib\/review\/nested\/bad\.js:.*must not import skills\/\*\*/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('arch-guard rejects unallowlisted sh/spawnSync gh/loopx calls and allowlist growth', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-arch-subproc-'));
  try {
    fs.mkdirSync(path.join(dir, 'lib', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib', 'review'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });

    const cases = [
      ['lib/review/a.js', "const r = sh('gh', ['pr', 'view']);\n"],
      ['lib/review/b.js', "const r = sh(loopxBin, ['pr-review']);\n"],
      ['lib/workflows/c.js', "const r = sh(loopxResolved.bin, ['status']);\n"],
      ['lib/workflows/d.js', "const r = spawnSync(realLoopxBin, ['--version']);\n"],
      ['lib/workflows/e.js', "const r = spawnSync(loopxBin, ['change-quality']);\n"],
    ];
    for (const [rel, body] of cases) fs.writeFileSync(path.join(dir, rel), body);

    const res = runArchGuard(dir);
    assert.equal(res.ok, false);
    const joined = res.errors.join('\n');
    for (const [rel] of cases) {
      assert.ok(joined.includes(`${rel}: workflows must use lib/adapters/{gh,loopx}.js`), `missing violation for ${rel}`);
    }

    // Pinning count allows exact count, but adding 1 more call fails.
    fs.writeFileSync(
      path.join(dir, 'scripts', 'arch-guard-allowlist.json'),
      JSON.stringify({ legacyDirectSubprocess: { 'lib/review/a.js': 1 } }),
    );
    for (const [rel] of cases.slice(1)) fs.unlinkSync(path.join(dir, rel));
    assert.equal(runArchGuard(dir).ok, true);

    fs.appendFileSync(path.join(dir, 'lib/review/a.js'), "const r2 = sh('gh', ['pr', 'diff']);\n");
    const grown = runArchGuard(dir);
    assert.equal(grown.ok, false);
    assert.match(grown.errors.join('\n'), /lib\/review\/a\.js:.*\(2 > 1\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('arch-guard rejects >150-char lines, legacy ceiling regressions, and eslint-disable max-len', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-arch-width-'));
  try {
    fs.mkdirSync(path.join(dir, 'lib', 'domain'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });

    // New module > 150 chars fails
    fs.writeFileSync(path.join(dir, 'lib', 'domain', 'wide.js'), `const s = '${'x'.repeat(145)}';\n`);
    const wideRes = runArchGuard(dir);
    assert.equal(wideRes.ok, false);
    assert.match(wideRes.errors.join('\n'), /lib\/domain\/wide\.js: 最大行宽 \d+ > 150/);

    // Pinned legacy ceiling passes at exact ceiling, fails at ceiling + 1
    const exactLen = `const s = '${'x'.repeat(145)}';`.length;
    fs.writeFileSync(
      path.join(dir, 'scripts', 'arch-guard-allowlist.json'),
      JSON.stringify({ legacyMaxLine: { 'lib/domain/wide.js': exactLen } }),
    );
    assert.equal(runArchGuard(dir).ok, true);

    fs.writeFileSync(path.join(dir, 'lib', 'domain', 'wide.js'), `const s = '${'x'.repeat(146)}';\n`);
    const regressed = runArchGuard(dir);
    assert.equal(regressed.ok, false);
    assert.match(regressed.errors.join('\n'), new RegExp(`lib/domain/wide\\.js: 最大行宽 ${exactLen + 1} > ${exactLen}`));

    // eslint-disable max-len is forbidden
    fs.writeFileSync(path.join(dir, 'lib', 'domain', 'wide.js'), '// eslint-disable max-len\nconst ok = 1;\n');
    const disabled = runArchGuard(dir);
    assert.equal(disabled.ok, false);
    assert.match(disabled.errors.join('\n'), /禁止 eslint-disable max-len/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('VerifyTree slimming-ratchet node declares base-ref args and covers lib disjointly', () => {
  const node = verifyTree.getNode('slimming-ratchet');
  assert.ok(node);
  assert.ok(node.checker.args.includes('--base-ref'));
  assert.ok(node.checker.paths.includes('scripts/l0-ratchet.js'));
  assert.ok(node.checker.paths.includes('lib/packs/loopx-workflow/tools/l0-ratchet.js'));
  assert.ok(node.input_refs.includes('lib/workflows'));
  assert.ok(node.input_refs.includes('bin/loopx-flow'));
  assert.ok(node.input_refs.includes('slimming-baseline.json'));
  assert.doesNotThrow(() => verifyTree.validateNode(node));
});

test('CI workflow preserves Four Gates name, fetch-depth: 0, and --base-ref on pull_request', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /name:\s*Four Gates/);
  const fetchMatches = ci.match(/fetch-depth:\s*0/g) || [];
  assert.ok(fetchMatches.length >= 2, 'both four-gates jobs must keep fetch-depth: 0');
  const baseRefMatches = ci.match(/npm run lint -- --base-ref "origin\/\$\{GITHUB_BASE_REF\}"/g) || [];
  assert.equal(baseRefMatches.length, 2, 'both four-gates and four-gates-node25 must pass --base-ref on pull_request');
});
