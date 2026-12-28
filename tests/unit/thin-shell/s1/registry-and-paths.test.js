'use strict';
/**
 * Story-S1 (thin-shell-capability-adapter / TR-REGISTRY-1):
 * Decision matrix for single-source registry/path resolution in lib/paths.js,
 * thin-shell delegation in lib/paths.sh, and FlowContext in lib/workflows/runtime.js.
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../../../..');
const PATHS_JS = path.join(PROJECT_ROOT, 'scripts/paths-cli.js');
const PATHS_SH = path.join(PROJECT_ROOT, 'lib/paths.sh');
const paths = require('../../../../lib/paths');
const { FlowContext } = require('../../../../lib/workflows/runtime');
const { createFakeBin } = require('../../helpers/fake-adapters');

const temps = [];
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function mkTmp(prefix = 's1-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function makeRepo(root) {
  fs.mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 's1@example.test'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'S1'], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), '# s1\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return fs.realpathSync(root);
}

describe('S1 TR-REGISTRY-1: resolveRegistryState decision matrix', () => {
  test('ordinary repo without local registry does NOT default to <repo>/.loopx/registry.json', () => {
    const repo = makeRepo(path.join(mkTmp(), 'ordinary'));
    const st = paths.resolveRegistryState({ projectRoot: repo, isGitRepo: true });
    assert.strictEqual(st.registryPath, '');
    assert.strictEqual(st.registrySource, 'unset');
    assert.strictEqual(st.registryExplicit, false);
    assert.strictEqual(st.exists, false);
    assert.deepStrictEqual(st.registryArgs, []);
    assert.deepStrictEqual(st.bootstrapArgs, []);

    const ctx = new FlowContext({ cwd: repo, env: { ...process.env, LOOPX_REGISTRY: '' } });
    assert.strictEqual(ctx.registryPath, '');
    assert.strictEqual(ctx.registrySource, 'unset');
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx', 'registry.json')), false);
  });

  test('explicit override wins when valid or missing (no default fallback)', () => {
    const repo = makeRepo(path.join(mkTmp(), 'explicit'));
    const valid = path.join(mkTmp(), 'custom.json');
    fs.writeFileSync(valid, JSON.stringify({ schema_version: '0.1', goals: [] }));
    const stValid = paths.resolveRegistryState({ projectRoot: repo, isGitRepo: true, explicitRegistry: valid });
    assert.strictEqual(stValid.registryPath, path.resolve(valid));
    assert.strictEqual(stValid.registrySource, 'explicit');
    assert.strictEqual(stValid.registryExplicit, true);
    assert.strictEqual(stValid.exists, true);
    assert.deepStrictEqual(stValid.registryArgs, ['--registry', path.resolve(valid)]);

    const missing = path.join(mkTmp(), 'missing.json');
    const stMiss = paths.resolveRegistryState({ projectRoot: repo, isGitRepo: true, explicitRegistry: missing });
    assert.strictEqual(stMiss.registryPath, path.resolve(missing));
    assert.strictEqual(stMiss.registrySource, 'explicit');
    assert.strictEqual(stMiss.exists, false);
    assert.deepStrictEqual(stMiss.registryArgs, []);
  });

  test('ordinary repo with legacy local registry binds it without probing LoopX', () => {
    const repo = makeRepo(path.join(mkTmp(), 'legacy'));
    const localReg = path.join(repo, '.loopx', 'registry.json');
    fs.mkdirSync(path.dirname(localReg), { recursive: true });
    fs.writeFileSync(localReg, JSON.stringify({ schema_version: '0.1', goals: [] }));

    let probed = false;
    const ctx = new FlowContext({ cwd: repo, env: { ...process.env, LOOPX_REGISTRY: '' } });
    ctx.loopx.run = () => { probed = true; return { status: 0, stdout: '', stderr: '' }; };
    assert.strictEqual(ctx.registrySource, 'legacy_local');
    assert.strictEqual(ctx.registryPath, localReg);
    ctx.requireRegistry();
    assert.strictEqual(probed, false);
  });

  test('linked worktree binds canonical main checkout registry (present and missing)', () => {
    const base = mkTmp('s1-wt-');
    const mainRepo = makeRepo(path.join(base, 'main'));
    const wtRepo = path.join(base, 'wt');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt-s1', wtRepo], { cwd: mainRepo });
    const wtReal = fs.realpathSync(wtRepo);

    const stMiss = paths.resolveRegistryState({ projectRoot: wtReal, isGitRepo: true });
    assert.strictEqual(stMiss.registrySource, 'canonical_worktree_missing');
    assert.strictEqual(stMiss.registryPath, path.join(mainRepo, '.loopx', 'registry.json'));
    assert.deepStrictEqual(stMiss.registryArgs, []);
    assert.deepStrictEqual(stMiss.bootstrapArgs, ['--registry', path.join(mainRepo, '.loopx', 'registry.json')]);

    const mainReg = path.join(mainRepo, '.loopx', 'registry.json');
    fs.mkdirSync(path.dirname(mainReg), { recursive: true });
    fs.writeFileSync(mainReg, JSON.stringify({ schema_version: '0.1', goals: [] }));
    const stOk = paths.resolveRegistryState({ projectRoot: wtReal, isGitRepo: true });
    assert.strictEqual(stOk.registrySource, 'canonical_worktree');
    assert.strictEqual(stOk.exists, true);
    assert.deepStrictEqual(stOk.registryArgs, ['--registry', mainReg]);
    assert.strictEqual(fs.existsSync(path.join(wtReal, '.loopx', 'registry.json')), false);
  });
});

describe('S1 TR-REGISTRY-1: resolveLoopxDefaultRegistry & fail-closed FlowContext', () => {
  test('valid envelope with existing registry succeeds even when exit status is 1', () => {
    const runtimeReg = path.join(mkTmp(), 'registry.global.json');
    fs.writeFileSync(runtimeReg, JSON.stringify({ schema_version: '0.1', goals: [] }));
    const res = paths.resolveLoopxDefaultRegistry({
      runLoopx: () => ({
        status: 1,
        stdout: JSON.stringify({
          ok: false,
          registry: runtimeReg,
          projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
        }),
      }),
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.path, runtimeReg);

    // Trailing warning/log after a valid JSON object must still parse via extractFirstJsonObject
    const resNoise = paths.resolveLoopxDefaultRegistry({
      runLoopx: () => ({
        status: 1,
        stdout: `warning: preamble\n${JSON.stringify({
          ok: false,
          registry: runtimeReg,
          projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
        })}\nwarning: trailing log\n`,
      }),
    });
    assert.strictEqual(resNoise.ok, true);
    assert.strictEqual(resNoise.path, runtimeReg);
  });

  test('missing envelope or unknown schema fails closed without guessing global path', () => {
    const runtimeReg = path.join(mkTmp(), 'registry.global.json');
    fs.writeFileSync(runtimeReg, JSON.stringify({ schema_version: '0.1', goals: [] }));
    const r1 = paths.resolveLoopxDefaultRegistry({
      runLoopx: () => ({ status: 0, stdout: JSON.stringify({ registry: runtimeReg }) }),
    });
    assert.strictEqual(r1.ok, false);
    assert.strictEqual(r1.reason, 'schema_invalid');
    assert.match(r1.diagnostic, /schema_version/);

    const r2 = paths.resolveLoopxDefaultRegistry({
      runLoopx: () => ({
        status: 0,
        stdout: JSON.stringify({
          registry: runtimeReg,
          projection_envelope: { schema_version: 'unknown_v99' },
        }),
      }),
    });
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.reason, 'schema_invalid');
  });

  test('FlowContext.requireRegistry resolves runtime registry when local absent and never creates local file', () => {
    const repo = makeRepo(path.join(mkTmp(), 'ext'));
    const runtimeReg = path.join(mkTmp(), 'registry.global.json');
    fs.writeFileSync(runtimeReg, JSON.stringify({ schema_version: '0.1', goals: [] }));
    const stderr = [];
    const ctx = new FlowContext({
      cwd: repo,
      env: { ...process.env, LOOPX_REGISTRY: '' },
      stderr: (s) => stderr.push(s),
    });
    ctx.loopx.run = () => ({
      status: 0,
      stdout: JSON.stringify({
        registry: runtimeReg,
        projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      }),
    });
    ctx.requireRegistry();
    assert.strictEqual(ctx.registryPath, runtimeReg);
    assert.strictEqual(ctx.registrySource, 'loopx_runtime');
    assert.deepStrictEqual(ctx.registryArgs, ['--registry', runtimeReg]);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx', 'registry.json')), false);
    assert.match(stderr.join(''), /改用 LoopX 运行时 registry/);
  });

  test('FlowContext.requireRegistry fails closed on explicit missing path without probing', () => {
    const repo = makeRepo(path.join(mkTmp(), 'exp-miss'));
    const missing = path.join(mkTmp(), 'nope.json');
    let probed = false;
    const ctx = new FlowContext({ cwd: repo, registryOverride: missing, env: { ...process.env, LOOPX_REGISTRY: '' } });
    ctx.loopx.run = () => { probed = true; return { status: 0, stdout: '' }; };
    assert.throws(() => ctx.requireRegistry(), /显式指定的 LoopX registry 不存在/);
    assert.strictEqual(probed, false);
  });
});

describe('S1 lib/paths.js CLI exports & lib/paths.sh thin-shell delegation', () => {
  test('--resolve-loopx returns executable path and JSON payload; fails closed when invalid', () => {
    const binDir = mkTmp('s1-bin-');
    const fakeLoopx = createFakeBin(binDir, 'loopx', 'exit 0\n');
    const okPlain = spawnSync(process.execPath, [PATHS_JS, '--resolve-loopx'], {
      env: { ...process.env, PATH: `${binDir}:/usr/bin:/bin`, LOOPX_BIN: '' },
      encoding: 'utf8',
    });
    assert.strictEqual(okPlain.status, 0, okPlain.stderr);
    assert.strictEqual(okPlain.stdout, fakeLoopx);

    const okJson = spawnSync(process.execPath, [PATHS_JS, '--resolve-loopx', '--json'], {
      env: { ...process.env, PATH: `${binDir}:/usr/bin:/bin`, LOOPX_BIN: '' },
      encoding: 'utf8',
    });
    assert.strictEqual(okJson.status, 0, okJson.stderr);
    const parsed = JSON.parse(okJson.stdout);
    assert.strictEqual(parsed.available, true);
    assert.strictEqual(parsed.bin, fakeLoopx);

    const bad = spawnSync(process.execPath, [PATHS_JS, '--resolve-loopx', '--explicit', path.join(binDir, 'missing-loopx')], {
      env: { ...process.env, PATH: `${binDir}:/usr/bin:/bin` },
      encoding: 'utf8',
    });
    assert.strictEqual(bad.status, 1);
    assert.match(bad.stderr, /fail-closed/i);
  });

  test('lib/paths.sh delegates worktree & registry checks to lib/paths.js and leaves LOOPX_REGISTRY_PATH empty when absent', () => {
    const base = mkTmp('s1-sh-');
    const mainRepo = makeRepo(path.join(base, 'main'));
    const wtRepo = path.join(base, 'wt');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt-sh', wtRepo], { cwd: mainRepo });
    const wtReal = fs.realpathSync(wtRepo);

    const script = [
      'set -euo pipefail',
      `source ${JSON.stringify(PATHS_SH)}`,
      'wf_init_paths',
      'printf "REG=%s\\n" "$LOOPX_REGISTRY_PATH"',
      'printf "CANON=%s\\n" "$WF_CANONICAL_PROJECT_ROOT"',
      'if wf_is_linked_worktree "$REPO_ROOT"; then echo "LINKED=1"; else echo "LINKED=0"; fi',
    ].join('\n');

    const rMain = spawnSync('bash', ['-c', script], {
      cwd: mainRepo,
      env: { ...process.env, LOOPX_REGISTRY: '' },
      encoding: 'utf8',
    });
    assert.strictEqual(rMain.status, 0, rMain.stderr);
    assert.match(rMain.stdout, /^REG=$/m);
    assert.match(rMain.stdout, /^LINKED=0$/m);

    const rWt = spawnSync('bash', ['-c', script], {
      cwd: wtReal,
      env: { ...process.env, LOOPX_REGISTRY: '' },
      encoding: 'utf8',
    });
    assert.strictEqual(rWt.status, 0, rWt.stderr);
    assert.match(rWt.stdout, new RegExp(`^CANON=${mainRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.match(rWt.stdout, /^LINKED=1$/m);

    const shSource = fs.readFileSync(PATHS_SH, 'utf8');
    assert.ok(shSource.includes('--is-linked-worktree'));
    assert.ok(shSource.includes('--main-checkout-root'));
    assert.strictEqual(shSource.includes('--canonical-project-root'), true);
    assert.strictEqual(shSource.includes('--loopx-default-registry'), true);
    assert.strictEqual(shSource.includes('--resolve-registry-state'), true);
    assert.strictEqual(shSource.includes('worktree list --porcelain'), false, 'paths.sh must not duplicate git worktree parsing');
    assert.strictEqual(shSource.includes('assert-schema --consumer status'), false, 'paths.sh must not duplicate status schema parsing');

    // Explicit missing registry in a linked worktree must NOT populate REGISTRY_BOOTSTRAP_ARGS
    const missingExplicit = path.join(base, 'dir with space', 'missing.json');
    const scriptExp = [
      'set -euo pipefail',
      `source ${JSON.stringify(PATHS_SH)}`,
      `wf_init_paths ${JSON.stringify(missingExplicit)}`,
      'printf "EXPLICIT=%s\\n" "$LOOPX_REGISTRY_EXPLICIT"',
      'printf "REG_ARGS=%s\\n" "${#REGISTRY_ARGS[@]}"',
      'printf "BOOT_ARGS=%s\\n" "${#REGISTRY_BOOTSTRAP_ARGS[@]}"',
    ].join('\n');
    const rExp = spawnSync('bash', ['-c', scriptExp], {
      cwd: wtReal,
      env: { ...process.env, LOOPX_REGISTRY: '' },
      encoding: 'utf8',
    });
    assert.strictEqual(rExp.status, 0, rExp.stderr);
    assert.match(rExp.stdout, /^EXPLICIT=1$/m);
    assert.match(rExp.stdout, /^REG_ARGS=0$/m);
    assert.match(rExp.stdout, /^BOOT_ARGS=0$/m);
  });
});
