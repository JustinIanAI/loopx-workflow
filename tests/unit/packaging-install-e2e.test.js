'use strict';
/**
 * packaging-onboarding-e2e Slice 2 permanent E2E:
 * real `npm pack` -> isolated local/global/npx install -> fresh external git repo
 * journeys (init/doctor/pre-review/feature/status --next) with strict isolation.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createFakeLoopxBin, createFakeGhBin } = require('./helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const pkg = require('../../package.json');
const REAL_HOME = (() => {
  try { return os.userInfo().homedir || os.homedir(); } catch (_) { return os.homedir(); }
})();
const REAL_GLOBAL_REGISTRY = path.join(REAL_HOME, '.loopx', 'registry.global.json');

const temps = [];
const shared = {};

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function snapshotFile(file) {
  if (!fs.existsSync(file)) return null;
  const stat = fs.statSync(file);
  return {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  };
}

const globalRegistryBefore = snapshotFile(REAL_GLOBAL_REGISTRY);

function findHostTool(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, name);
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) { fs.accessSync(candidate, fs.constants.X_OK); return candidate; }
    } catch (_) {}
  }
  return null;
}

const HOST_TOOLS = [
  'git', 'node', 'npm', 'npx', 'bash', 'sh', 'env', 'which', 'sed', 'grep', 'cat', 'awk',
  'mktemp', 'rm', 'cp', 'mv', 'chmod', 'mkdir', 'rmdir', 'ln', 'dirname', 'basename',
  'cut', 'tr', 'sort', 'ls', 'find', 'head', 'tail', 'wc', 'uname', 'date', 'printf',
  'tar', 'gzip', 'gunzip', 'touch', 'readlink', 'xargs', 'stat', 'sleep',
];

function makeHostToolDir() {
  if (shared.toolDir) return shared.toolDir;
  const dir = mkTmp('slice2-tools-');
  for (const name of HOST_TOOLS) {
    if (name === 'loopx' || name === 'gh') continue;
    const target = findHostTool(name);
    if (!target) continue;
    const link = path.join(dir, name);
    if (fs.existsSync(link)) continue;
    try { fs.symlinkSync(target, link); } catch (_) {}
  }
  shared.toolDir = dir;
  return dir;
}

function cleanEnv(overrides = {}) {
  const base = mkTmp('slice2-env-');
  const home = path.join(base, 'home');
  const tmp = path.join(base, 'loopx-tmp');
  const npmCache = path.join(base, 'npm-cache');
  const osTmp = path.join(base, 'os-tmp');
  for (const dir of [home, tmp, npmCache, osTmp]) fs.mkdirSync(dir, { recursive: true });
  const env = {
    PATH: makeHostToolDir(),
    HOME: home,
    USERPROFILE: home,
    USER: 'slice2',
    LOGNAME: 'slice2',
    SHELL: '/bin/bash',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    TMPDIR: osTmp,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    CODEX_HOME: path.join(home, '.codex'),
    LOOPX_TMP_DIR: tmp,
    LOOPX_REGISTRY: '',
    LOOPX_CAPABILITY_CACHE: 'off',
    npm_config_cache: npmCache,
    npm_config_userconfig: path.join(base, 'empty-npmrc'),
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_offline: 'true',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
  };
  return { ...env, ...overrides };
}

function spawn(bin, args, opts = {}) {
  return spawnSync(bin, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: 'utf8',
    input: opts.input !== undefined ? opts.input : '',
    timeout: opts.timeout || 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function git(repo, args, env) {
  const r = spawn('git', ['-C', repo, ...args], { env });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return String(r.stdout || '').replace(/[\r\n]+$/, '');
}

function writeFile(root, rel, content, mode) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  if (mode !== undefined) fs.chmodSync(full, mode);
}

function writeConfig(repo) {
  writeFile(repo, 'loopx-workflow.config.json', JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'independent',
  }, null, 2) + '\n');
}

function initRepo(files, opts = {}) {
  const repo = mkTmp('slice2-repo-');
  const env = opts.env || cleanEnv();
  const init = spawn('git', ['init', '-q', '-b', 'main'], { cwd: repo, env });
  assert.strictEqual(init.status, 0, `${init.stdout}${init.stderr}`);
  git(repo, ['config', 'user.email', 'slice2@example.test'], env);
  git(repo, ['config', 'user.name', 'slice2'], env);
  for (const [rel, content] of Object.entries(files || {})) writeFile(repo, rel, content);
  if (opts.config) writeConfig(repo);
  if (opts.commit !== false) {
    git(repo, ['add', '-A'], env);
    git(repo, ['commit', '-qm', 'initial'], env);
  }
  return { repo, env, head: git(repo, ['rev-parse', 'HEAD'], env) };
}

function sourceFixtureFiles() {
  const pkgJson = {
    name: 'loopx-workflow',
    version: '1.2.4',
    license: 'MIT',
    repository: { type: 'git', url: 'https://example.test/loopx-workflow.git' },
    engines: { node: '>=22.22.3' },
    bin: { 'loopx-flow': 'bin/loopx-flow' },
    files: ['bin', 'lib', 'scripts', 'skills', 'templates/gitignore.template', 'templates/ci.yml.template'],
  };
  const readme = [
    '# LoopX',
    '',
    '## 安装 / Install',
    '使用 `loopx-flow --help`。',
    '',
    '## 先决条件 / Prerequisites',
    'Node >= 22.22.3；兼容 loopx 2.3.0 / 2.4.4。',
    '',
    '## 快速开始 / Quickstart',
    '在外部仓执行 `loopx-flow init`。',
    '',
    '## 环境变量 / Environment Variables',
    '`LOOPX_PREFLIGHT_STRICT=1` 强制严格前置体检。',
    '',
    '## Agent 指南 / Agent',
    '使用只读 `loopx-flow status --next <name> --format json`。',
    '',
    '## 故障排查 / Troubleshooting',
    '缺少 `loopx` 时参考 `loopx-flow doctor` 提示。',
    '',
  ].join('\n');
  const quick = [
    '# Quickstart',
    '',
    '使用全局 `loopx-flow`；兼容 loopx 2.3.0 / 2.4.4。',
    '',
  ].join('\n');
  return {
    'README.md': readme,
    'docs/QUICKSTART.md': quick,
    'package.json': JSON.stringify(pkgJson, null, 2) + '\n',
    'LICENSE': 'MIT\n',
    'bin/loopx-flow': '#!/usr/bin/env node\n\'use strict\';\n',
    'lib/workflows/auth-gate.js': '\'use strict\';\nfunction inspectApprovalAuthenticity() { return { ok: true }; }\nfunction resolveReviewGate() { return true; }\nmodule.exports = { inspectApprovalAuthenticity, resolveReviewGate };\n',
    'scripts/lint-runner.js': '\'use strict\';\n',
    'lib/workflows/init-scaffold.js': '\'use strict\';\nmodule.exports = {};\n',
    'lib/workflows/preflight.js': '\'use strict\';\nmodule.exports = {};\n',
    'lib/workflows/branch-protection.js': '\'use strict\';\nmodule.exports = {};\n',
    'lib/workflows/ocr.js': '\'use strict\';\nmodule.exports = {};\n',
    'scripts/git-hooks/pre-commit': '#!/usr/bin/env bash\nexit 0\n',
    'templates/gitignore.template': '/.loopx/\n',
    'templates/ci.yml.template': 'name: CI\n',
    'skills/demo/SKILL.md': '# demo skill\n',
  };
}

function initSourceFixture(overrides = {}) {
  const files = { ...sourceFixtureFiles(), ...overrides };
  const { repo, env } = initRepo(files, { config: true });
  fs.chmodSync(path.join(repo, 'bin/loopx-flow'), 0o755);
  git(repo, ['add', '-A'], env);
  git(repo, ['commit', '-qm', 'source fixture mode'], env);
  return { repo, env, head: git(repo, ['rev-parse', 'HEAD'], env) };
}

function snapshotTree(root) {
  const out = {};
  function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) { out[rel + '/'] = 'dir'; walk(full); }
      else if (entry.isFile()) out[rel] = fs.readFileSync(full).toString('base64');
    }
  }
  walk(root);
  return out;
}

function runFlow(bin, args, cwd, env, opts = {}) {
  return spawn(bin, args, { cwd, env, input: opts.input, timeout: opts.timeout || 120000 });
}

function parseJsonOutput(r) {
  try {
    return JSON.parse(r.stdout);
  } catch (err) {
    throw new Error(`expected JSON stdout but got: ${r.stdout}\nstderr: ${r.stderr}\n${err.message}`);
  }
}

function fakeDoctorFixture(file) {
  writeFile(path.dirname(file), path.basename(file), JSON.stringify({
    ok: true,
    checks: [
      { id: 'installed_required_skills', required: false, ok: true, applicable: true, detail: 'ok' },
      { id: 'installed_required_skill_routes', required: false, ok: true, applicable: true, detail: 'ok' },
    ],
    skills: { 'loopx-project': { exists: true, required_phrases: true, route_conflict: false } },
    install_freshness: { status: 'fresh', requires_upgrade: false },
    skill_delivery: { status: 'ready' },
  }, null, 2) + '\n');
}

function makeFakeToolchain(opts = {}) {
  const dir = mkTmp('slice2-fake-tools-');
  const logFile = path.join(dir, 'loopx-calls.log');
  const ghLogFile = path.join(dir, 'gh-calls.log');
  if (opts.withLoopx) {
    const doctorFile = path.join(dir, 'doctor.json');
    fakeDoctorFixture(doctorFile);
    const responses = opts.loopxResponses || {};
    createFakeLoopxBin(dir, {
      logFile,
      responses,
      extraBash: `if [[ "\${1:-}" == "doctor" ]]; then cat ${JSON.stringify(doctorFile)}; exit 0; fi\n`,
    });
  }
  if (opts.withGh) createFakeGhBin(dir, { logFile: ghLogFile, repo: 'acme/demo', user: 'slice2' });
  return { dir, logFile, ghLogFile };
}

before(() => {
  makeHostToolDir();
  const packDir = mkTmp('slice2-pack-');
  const packEnv = cleanEnv();
  const pack = spawn('npm', ['pack', '--pack-destination', packDir, '--json', '--ignore-scripts'], {
    cwd: PROJECT_ROOT, env: packEnv, timeout: 180000,
  });
  assert.strictEqual(pack.status, 0, `npm pack failed: ${pack.stdout}\n${pack.stderr}`);
  let info;
  try { info = JSON.parse(pack.stdout)[0]; } catch (err) {
    throw new Error(`npm pack --json unparsable: ${pack.stdout}\n${pack.stderr}\n${err.message}`);
  }
  const tarball = path.join(packDir, info.filename);
  assert.ok(fs.existsSync(tarball), `tarball missing: ${tarball}`);

  const localPrefix = mkTmp('slice2-local-prefix-');
  const localInstall = spawn('npm', ['install', '--prefix', localPrefix, tarball, '--ignore-scripts', '--no-audit', '--no-fund', '--offline'], {
    cwd: localPrefix, env: cleanEnv(), timeout: 180000,
  });
  assert.strictEqual(localInstall.status, 0, `local install failed: ${localInstall.stdout}\n${localInstall.stderr}`);

  const globalPrefix = mkTmp('slice2-global-prefix-');
  const globalInstall = spawn('npm', ['install', '-g', '--prefix', globalPrefix, tarball, '--ignore-scripts', '--no-audit', '--no-fund', '--offline'], {
    cwd: globalPrefix, env: cleanEnv(), timeout: 180000,
  });
  assert.strictEqual(globalInstall.status, 0, `global install failed: ${globalInstall.stdout}\n${globalInstall.stderr}`);

  shared.packInfo = info;
  shared.tarball = tarball;
  shared.localPrefix = localPrefix;
  shared.localBin = path.join(localPrefix, 'node_modules', '.bin', 'loopx-flow');
  shared.globalPrefix = globalPrefix;
  shared.globalBin = path.join(globalPrefix, 'bin', 'loopx-flow');
});

after(() => {
  const leftovers = [];
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    if (fs.existsSync(dir)) leftovers.push(dir);
  }
  assert.deepStrictEqual(leftovers, [], `temp dirs not cleaned: ${leftovers.join(', ')}`);
});

describe('packaged distribution', () => {
  test('tarball is runtime-only with no leakage; local/global/npx expose version and help', () => {
    const files = shared.packInfo.files.map((f) => String(f.path || f.name).replace(/\\/g, '/'));
    for (const required of [
      'package.json', 'README.md', 'LICENSE', 'bin/loopx-flow',
      'lib/workflows/pipeline.js', 'lib/workflows/pre-review-check.js',
      'lib/workflows/init-scaffold.js', 'lib/workflows/preflight.js',
      'lib/workflows/branch-protection.js', 'lib/workflows/ocr.js',
      'scripts/git-hooks/pre-commit', 'templates/gitignore.template',
      'skills/workflow-conductor/SKILL.md',
    ]) assert.ok(files.includes(required), `tarball missing ${required}`);
    for (const file of files) {
      assert.match(file, /^(?:package\.json|README\.md|LICENSE|bin\/|lib\/|scripts\/|skills\/|templates\/)/, `unexpected tarball path: ${file}`);
      assert.ok(!file.startsWith('tests/'), `tests leaked: ${file}`);
      assert.ok(!file.startsWith('specs/'), `specs leaked: ${file}`);
      assert.ok(!file.startsWith('evals/'), `evals leaked: ${file}`);
      assert.ok(!file.startsWith('.github/'), `.github leaked: ${file}`);
      assert.ok(!file.startsWith('docs/'), `docs leaked: ${file}`);
      assert.notStrictEqual(file, '.gitignore', 'root .gitignore leaked');
    }
    assert.strictEqual(pkg.version, '1.2.4');
    assert.strictEqual(shared.packInfo.version, pkg.version);

    const env = cleanEnv();
    assert.ok(fs.existsSync(shared.localBin), 'local .bin/loopx-flow missing');
    assert.ok(fs.statSync(shared.localBin).mode & 0o111, 'local bin must be executable');
    for (const [label, bin] of [['local', shared.localBin], ['global', shared.globalBin]]) {
      assert.ok(fs.existsSync(bin), `${label} shim missing: ${bin}`);
      assert.ok(fs.statSync(bin).mode & 0o111, `${label} shim must be executable`);
      const version = spawn(bin, ['--version'], { cwd: PROJECT_ROOT, env });
      assert.strictEqual(version.status, 0, `${label} --version: ${version.stdout}${version.stderr}`);
      assert.strictEqual(version.stdout, `${pkg.version}\n`);
      const help = spawn(bin, ['--help'], { cwd: PROJECT_ROOT, env });
      assert.strictEqual(help.status, 0, `${label} --help: ${help.stdout}${help.stderr}`);
      assert.match(help.stdout, new RegExp(`loopx-flow v${pkg.version.replace(/\./g, '\\.')}`));
      assert.doesNotMatch(help.stdout, /v2\.0/);
    }

    const npxVersion = spawn('npx', ['--yes', '--offline', '--package', shared.tarball, 'loopx-flow', '--version'], {
      cwd: PROJECT_ROOT, env, timeout: 180000,
    });
    assert.strictEqual(npxVersion.status, 0, `npx --version failed: ${npxVersion.stdout}${npxVersion.stderr}`);
    assert.strictEqual(npxVersion.stdout, `${pkg.version}\n`);
    const npxHelp = spawn('npx', ['--yes', '--offline', '--package', shared.tarball, 'loopx-flow', '--help'], {
      cwd: PROJECT_ROOT, env, timeout: 180000,
    });
    assert.strictEqual(npxHelp.status, 0, `npx --help failed: ${npxHelp.stdout}${npxHelp.stderr}`);
    assert.match(npxHelp.stdout, new RegExp(`loopx-flow v${pkg.version.replace(/\./g, '\\.')}`));
  });
});

describe('safe init in fresh external git repos', () => {
  test('non-TTY first init fails closed with zero writes', () => {
    const { repo, env, head } = initRepo({
      'README.md': '# demo\n',
      'index.js': 'console.log(1);\n',
    });
    const before = snapshotTree(repo);
    const r = runFlow(shared.globalBin, ['init'], repo, env);
    assert.notStrictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /首次 init 必须在 TTY 下确认 authorization_mode/);
    assert.deepStrictEqual(snapshotTree(repo), before);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only'], env), '');
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx')), false);
  });

  test('configured init writes controlled files only, keeps HEAD/staging clean and is idempotent', () => {
    const { repo, env, head } = initRepo({
      'README.md': '# demo\n',
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { start: 'node index.js' } }, null, 2) + '\n',
      'index.js': 'console.log(1);\n',
      '.gitignore': 'node_modules/\n# user note\n',
    }, { config: true });
    const ignorePath = path.join(repo, '.gitignore');
    const r1 = runFlow(shared.globalBin, ['init'], repo, env);
    assert.strictEqual(r1.status, 0, `${r1.stdout}${r1.stderr}`);
    const out1 = `${r1.stdout}${r1.stderr}`;
    assert.match(out1, /未自动暂存或提交任何文件/);
    assert.match(out1, /loopx-flow doctor/);
    assert.match(out1, /loopx-flow status --next <feature>/);
    assert.doesNotMatch(out1, /\.\/scripts\/preflight-check\.sh/);
    const ignoreAfter = fs.readFileSync(ignorePath, 'utf8');
    assert.match(ignoreAfter, /node_modules\//);
    assert.match(ignoreAfter, /# user note/);
    assert.match(ignoreAfter, /# >>> loopx-workflow >>>/);
    assert.match(ignoreAfter, /\/\.loopx\//);
    assert.strictEqual((ignoreAfter.match(/# >>> loopx-workflow >>>/g) || []).length, 1);
    assert.ok(fs.statSync(path.join(repo, '.loopx/tmp')).isDirectory());
    assert.ok(fs.existsSync(path.join(repo, 'specs/features')));
    assert.ok(fs.existsSync(path.join(repo, 'specs/archive')));
    for (const name of ['bin', 'scripts', 'skills']) {
      assert.strictEqual(fs.existsSync(path.join(repo, name)), false, `${name} must not be created`);
    }
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
    const hook = path.join(repo, '.git/hooks/pre-commit');
    assert.ok(fs.existsSync(hook));
    assert.ok(fs.statSync(hook).mode & 0o111);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only'], env), '');
    const status1 = git(repo, ['status', '--porcelain'], env);
    for (const line of status1.split('\n').filter(Boolean)) {
      assert.strictEqual(line, ' M .gitignore', `unexpected git status line: ${JSON.stringify(line)}`);
    }
    assert.doesNotMatch(status1, /\.loopx\//);

    const r2 = runFlow(shared.globalBin, ['init'], repo, env);
    assert.strictEqual(r2.status, 0, `${r2.stdout}${r2.stderr}`);
    assert.match(`${r2.stdout}${r2.stderr}`, /管理块已就绪（unchanged）/);
    assert.strictEqual(fs.readFileSync(ignorePath, 'utf8'), ignoreAfter);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only'], env), '');
    assert.strictEqual(git(repo, ['status', '--porcelain'], env), status1);
  });

  test('--no-gitignore leaves .gitignore untouched and creates no .loopx directory', () => {
    const { repo, env, head } = initRepo({
      'README.md': '# demo\n',
      '.gitignore': 'node_modules/\n# keep\n',
    }, { config: true });
    const ignorePath = path.join(repo, '.gitignore');
    const original = fs.readFileSync(ignorePath, 'utf8');
    const r = runFlow(shared.globalBin, ['init', '--no-gitignore'], repo, env);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /跳过 \.gitignore 管理块（--no-gitignore）/);
    assert.match(out, /已按 --no-gitignore 跳过 \.gitignore 管理块；未创建 \.loopx\/tmp/);
    assert.doesNotMatch(out, /管理块已就绪/);
    assert.strictEqual(fs.readFileSync(ignorePath, 'utf8'), original);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx')), false);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
    assert.ok(fs.existsSync(path.join(repo, '.git/hooks/pre-commit')));
    for (const name of ['bin', 'scripts', 'skills']) {
      assert.strictEqual(fs.existsSync(path.join(repo, name)), false);
    }
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only'], env), '');
  });
});

describe('external repo doctor and L0 pre-review across lightweight repositories', () => {
  const fixtures = [
    {
      name: 'lightweight Node without four gates',
      files: {
        'package.json': JSON.stringify({ name: 'light-node', version: '1.0.0', scripts: { start: 'node index.js' } }, null, 2) + '\n',
        'index.js': 'console.log(1);\n',
        'README.md': '# light node\n',
      },
      expectWarn: [/缺失门禁 scripts: typecheck lint build test/, /缺少四门禁/],
    },
    {
      name: 'Python-only without package.json',
      files: {
        'main.py': 'print("hello")\n',
        'README.md': '# python repo\n',
      },
      expectWarn: [/缺失 package\.json/, /缺少四门禁/],
    },
    {
      name: 'rich four-gate Node repo',
      files: {
        'package.json': JSON.stringify({
          name: 'rich-node', version: '1.0.0',
          scripts: { typecheck: 'node -e ""', lint: 'node -e ""', build: 'node -e ""', test: 'node -e ""' },
        }, null, 2) + '\n',
        'index.js': 'console.log(1);\n',
        'README.md': '# rich node\n',
      },
      expectWarn: [/四大硬门禁配置完整/],
    },
  ];

  for (const fixture of fixtures) {
    test(`${fixture.name}: init, doctor WARN/no-loopx fail-closed, pre-review L0 skip`, () => {
      const { repo, env, head } = initRepo(fixture.files, { config: true });
      const initRes = runFlow(shared.globalBin, ['init'], repo, env);
      assert.strictEqual(initRes.status, 0, `${initRes.stdout}${initRes.stderr}`);
      assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
      assert.ok(fs.existsSync(path.join(repo, '.git/hooks/pre-commit')));
      assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);

      const doctor = runFlow(shared.globalBin, ['doctor'], repo, env);
      assert.strictEqual(doctor.error, undefined, 'doctor must not crash');
      assert.strictEqual(doctor.status, 1, `doctor without loopx must fail closed on loopx: ${doctor.stdout}${doctor.stderr}`);
      const doctorOut = `${doctor.stdout}${doctor.stderr}`;
      assert.match(doctorOut, /\[FAIL-CLOSED\].*loopx/);
      for (const pattern of fixture.expectWarn) assert.match(doctorOut, pattern);
      assert.match(doctorOut, /未安装 gh；本地 init\/doctor\/feature\/pre-review L0 仍可用/);
      assert.doesNotMatch(doctorOut, /缺少四门禁.*\[FAIL-CLOSED\]/);

      const pre = runFlow(shared.globalBin, ['pre-review', '--l0-only', '--json', '--base', 'main'], repo, env);
      assert.strictEqual(pre.status, 0, `${pre.stdout}${pre.stderr}`);
      const result = parseJsonOutput(pre);
      assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
      assert.strictEqual(result.status, 'passed');
      assert.deepStrictEqual(
        result.skipped_l0.map((x) => x.id).sort(),
        ['arch-layer-boundary', 'governance-invariants-lint', 'package-metadata-guard', 'user-docs-onboarding-guard', 'verify-tree-drift-guards'],
      );
      for (const item of result.skipped_l0) {
        assert.strictEqual(item.status, 'skipped');
        assert.match(item.reason, /^external-target-repo:/);
      }
      for (const id of ['arch-layer-boundary', 'package-metadata-guard', 'user-docs-onboarding-guard']) {
        assert.strictEqual(result.l0[id].ok, true, `${id} must be non-blocking externally`);
        assert.strictEqual(result.l0[id].skipped, true, `${id} must be explicitly skipped externally`);
        assert.strictEqual(result.l0[id].status, 'skipped');
        assert.match(result.l0[id].reason, /^external-target-repo:/);
        assert.ok(result.lines.some((line) => line.includes(`[i] L0 ${id}: skipped (`)), `${id} skipped line missing`);
        assert.ok(!result.lines.some((line) => line.includes(`[✓] L0 ${id}`)), `${id} must not print PASS externally`);
      }
      assert.strictEqual(result.l0['governance-invariants-lint'].skipped, true);
      assert.strictEqual(result.l0['verify-tree-drift-guards'].skipped, true);
      assert.ok(!result.violations.some((v) => /governance-invariants-lint|verify-tree-drift-guards|package-metadata-guard|user-docs-onboarding-guard/.test(v)));
      assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
      const statusLines = git(repo, ['status', '--porcelain'], env).split('\n').filter(Boolean);
      assert.ok(statusLines.length >= 1, 'init must leave the controlled .gitignore visible for human review');
      for (const line of statusLines) {
        assert.match(line, /^(?: M|\?\?) \.gitignore$/, `unexpected git status line: ${JSON.stringify(line)}`);
      }
      assert.doesNotMatch(statusLines.join('\n'), /\.loopx\//);
    });
  }

  test('doctor with fake loopx and no gh exits 0 reporting WARN only', () => {
    const tools = makeFakeToolchain({ withLoopx: true });
    const { repo, env: baseEnv } = initRepo({
      'README.md': '# demo\n',
      'index.js': 'console.log(1);\n',
    }, { config: true });
    const env = { ...baseEnv, PATH: `${tools.dir}:${makeHostToolDir()}` };
    const initRes = runFlow(shared.globalBin, ['init'], repo, env);
    assert.strictEqual(initRes.status, 0, `${initRes.stdout}${initRes.stderr}`);
    const doctor = runFlow(shared.globalBin, ['doctor'], repo, env);
    assert.strictEqual(doctor.error, undefined);
    assert.strictEqual(doctor.status, 0, `${doctor.stdout}${doctor.stderr}`);
    const out = `${doctor.stdout}${doctor.stderr}`;
    assert.match(out, /未检测到 gh CLI|未安装 gh/);
    assert.doesNotMatch(out, /\[FAIL-CLOSED\] 未检测到 loopx CLI/);
    const log = fs.readFileSync(tools.logFile, 'utf8');
    assert.match(log, /doctor --format json/);
  });
});

describe('feature and status --next on missing vs fake loopx', () => {
  test('without loopx feature fails closed with clear diagnostic and no writes', () => {
    const { repo, env, head } = initRepo({
      'README.md': '# demo\n',
      'index.js': 'console.log(1);\n',
    }, { config: true });
    const before = snapshotTree(repo);
    const r = runFlow(shared.globalBin, ['feature', 'demo'], repo, env);
    assert.notStrictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /LoopX 能力探针未通过（scope=feature）/);
    assert.match(out, /loopx/i);
    assert.deepStrictEqual(snapshotTree(repo), before);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
    assert.strictEqual(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env), 'main');
    assert.strictEqual(fs.existsSync(path.join(repo, 'specs/features/demo')), false);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
  });

  test('without loopx status --next is explicitly NOT_VERIFIED', () => {
    const tools = makeFakeToolchain({ withGh: true });
    const { repo, env: baseEnv } = initRepo({
      'README.md': '# demo\n',
      'specs/features/demo/04-contract.md': '# Feature Contract & Tasks: demo\n\n- **Contract-Status**: DRAFT (Pending Approval)\n- **Feature Branch**: feature/demo\n- **LoopX Goal**: `demo-goal`\n',
    }, { config: true });
    const env = { ...baseEnv, PATH: `${tools.dir}:${makeHostToolDir()}` };
    const r = runFlow(shared.globalBin, ['status', '--next', 'demo', '--format', 'json'], repo, env);
    assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
    const json = parseJsonOutput(r);
    assert.strictEqual(json.result, 'NOT_VERIFIED');
    assert.strictEqual(json.exit_code, 1);
    assert.strictEqual(json.segments.authorities.loopx_status_task_graph.status, 'not_verified');
    assert.strictEqual(json.segments.authorities.change_quality_verify.status, 'not_verified');
    assert.match(JSON.stringify(json), /loopx-flow doctor/);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
  });

  test('with fake loopx feature and status --next use capability probe/runtime without silent fallback', () => {
    const fakeTools = makeFakeToolchain({ withLoopx: true, withGh: true });
    const { repo, env: baseEnv, head } = initRepo({
      'README.md': '# demo\n',
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0' }, null, 2) + '\n',
      'index.js': 'console.log(1);\n',
      'specs/features/demo/04-contract.md': '# Feature Contract & Tasks: demo\n\n- **Contract-Status**: DRAFT (Pending Approval)\n- **Feature Branch**: feature/demo\n- **LoopX Goal**: `demo-goal`\n',
    }, { config: true });
    const registryFile = path.join(mkTmp('slice2-registry-'), 'registry.json');
    const goalStateFile = path.join(mkTmp('slice2-goal-state-'), 'ACTIVE_GOAL_STATE.md');
    writeFile(path.dirname(goalStateFile), 'ACTIVE_GOAL_STATE.md', '---\nstatus: active\n---\n');
    writeFile(path.dirname(registryFile), 'registry.json', JSON.stringify({
      goals: [{
        id: 'demo-goal', display_name: 'Feature: demo', status: 'active', feature: 'demo',
        repo, state_file: goalStateFile,
      }],
    }, null, 2) + '\n');
    const env = {
      ...baseEnv,
      PATH: `${fakeTools.dir}:${makeHostToolDir()}`,
      LOOPX_REGISTRY: registryFile,
    };

    const statusPayload = {
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      run_history: { goals: [{ goal_id: 'demo-goal', status: 'active', lifecycle_phase: 'implementation', explore_graph: [{ todo_id: 't1', depends_on: [], blocked_by: [] }] }] },
      attention_queue: { items: [{ goal_id: 'demo-goal', goal_channel_projection: { user_todos: [], agent_todos: [{ todo_id: 't1', status: 'open', role: 'agent', task_class: 'advancement_task', owner: 'agent-1', unblocks: [] }], active_leases: [], next_action: 't1' } }] },
      todo_index: { schema_version: 'todo_index_v0', items: [] },
    };
    const cqPayload = {
      schema_version: 'change_quality_receipt_verification_v2', ok: true, status: 'enabled',
      enforcement_applied: true, base_ref: 'main', scope: { head_commit: head },
    };
    // Re-create fake loopx with schema-valid responses for status-next.
    createFakeLoopxBin(fakeTools.dir, {
      logFile: fakeTools.logFile,
      responses: { status: statusPayload, 'change-quality.verify': cqPayload },
      extraBash: '',
    });

    const beforeFeatureBranch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env);
    const feature = runFlow(shared.globalBin, ['feature', 'demo'], repo, env);
    assert.strictEqual(feature.status, 0, `${feature.stdout}${feature.stderr}`);
    assert.strictEqual(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env), beforeFeatureBranch, '已登记 active 重入不得切换/创建分支');
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), head);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only'], env), '');
    assert.deepStrictEqual(fs.readdirSync(path.join(repo, 'specs/features/demo')).sort(), ['04-contract.md'], '已登记 active 重入不得写入新胶囊文件');
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
    const statusLines = git(repo, ['status', '--porcelain', '--untracked-files=all'], env).split('\n').filter(Boolean);
    assert.deepStrictEqual(statusLines, [], `已登记 active 重入不得留下工作区副作用: ${statusLines.join(' | ')}`);
    const callsAfterFeature = fs.readFileSync(fakeTools.logFile, 'utf8');
    const featureCalls = callsAfterFeature.split('\n').map((line) => line.trim()).filter((line) => line && !line.includes('--help'));
    assert.ok(!featureCalls.some((line) => /(^|\s)bootstrap(\s|$)/.test(line)), `已登记 Goal 重入不得再次 bootstrap: ${featureCalls.join(' | ')}`);
    assert.match(callsAfterFeature, /sync-global/);

    // Rewrite feature capsule contract to bind demo-goal for the isolated registry.
    writeFile(repo, 'specs/features/demo/04-contract.md', '# Feature Contract & Tasks: demo\n\n- **Contract-Status**: DRAFT (Pending Approval)\n- **Feature Branch**: feature/demo\n- **LoopX Goal**: `demo-goal`\n');
    const status = runFlow(shared.globalBin, ['status', '--next', 'demo', '--format', 'json'], repo, env);
    assert.strictEqual(status.status, 0, `${status.stdout}${status.stderr}`);
    const json = parseJsonOutput(status);
    assert.notStrictEqual(json.result, 'NOT_VERIFIED');
    assert.strictEqual(json.exit_code, 0);
    assert.strictEqual(json.segments.authorities.loopx_status_task_graph.status, 'ok');
    assert.strictEqual(json.segments.authorities.change_quality_verify.status, 'ok');
    assert.deepStrictEqual(
      json.segments.authorities.loopx_status_task_graph.data.todos.map((t) => t.todo_id),
      ['t1'],
    );
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
  });
});

describe('installed runtime governance scope in source checkouts and worktrees', () => {
  test('installed tarball runs source-repo governance L0 in checkout and linked worktree while external skips', () => {
    const { repo, env, head: srcHead } = initSourceFixture();
    const wtParent = mkTmp('slice2-wt-parent-');
    const wt = path.join(wtParent, 'linked');
    git(repo, ['worktree', 'add', '-q', '-b', 'linked-worktree', wt], env);

    for (const target of [repo, wt]) {
      const r = runFlow(shared.globalBin, ['pre-review', '--l0-only', '--json', '--base', 'main'], target, env);
      assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
      const result = parseJsonOutput(r);
      assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
      assert.strictEqual(result.status, 'passed');
      assert.deepStrictEqual(result.skipped_l0, []);
      for (const id of ['governance-invariants-lint', 'verify-tree-drift-guards', 'package-metadata-guard', 'user-docs-onboarding-guard']) {
        assert.ok(result.l0[id], `${id} missing in source verdict`);
        assert.notStrictEqual(result.l0[id].skipped, true, `${id} must run in source checkout/worktree`);
      }
      for (const id of ['package-metadata-guard', 'user-docs-onboarding-guard']) {
        assert.strictEqual(result.l0[id].ok, true, `${id} must actually pass: ${JSON.stringify(result.l0[id].violations)}`);
        assert.deepStrictEqual(result.l0[id].violations, []);
        assert.ok(result.lines.some((line) => line.includes(`[✓] L0 ${id}`)), `${id} PASS line missing`);
      }
    }
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD'], env), srcHead);

    const external = initRepo({
      'README.md': '# external\n',
      'index.js': 'console.log(1);\n',
    }, { config: true });
    const ext = runFlow(shared.globalBin, ['pre-review', '--l0-only', '--json', '--base', 'main'], external.repo, external.env);
    assert.strictEqual(ext.status, 0, `${ext.stdout}${ext.stderr}`);
    const extResult = parseJsonOutput(ext);
    assert.strictEqual(extResult.ok, true, JSON.stringify(extResult.violations));
    assert.strictEqual(extResult.l0['governance-invariants-lint'].skipped, true);
    assert.strictEqual(extResult.l0['verify-tree-drift-guards'].skipped, true);
    for (const id of ['package-metadata-guard', 'user-docs-onboarding-guard']) {
      assert.strictEqual(extResult.l0[id].skipped, true);
      assert.strictEqual(extResult.l0[id].ok, true);
      assert.match(extResult.l0[id].reason, /^external-target-repo:/);
      assert.ok(extResult.skipped_l0.some((x) => x.id === id && x.status === 'skipped'));
      assert.ok(!extResult.lines.some((line) => line.includes(`[✓] L0 ${id}`)));
    }
  });

  test('installed runtime enforces package-metadata-guard and user-docs-onboarding-guard failures in source fixtures', () => {
    const base = sourceFixtureFiles();
    const badPkg = JSON.parse(base['package.json']);
    badPkg.private = true;
    const pkgRepo = initSourceFixture({ 'package.json': JSON.stringify(badPkg, null, 2) + '\n' });
    const r1 = runFlow(shared.globalBin, ['pre-review', '--l0-only', '--json', '--base', 'main'], pkgRepo.repo, pkgRepo.env);
    assert.notStrictEqual(r1.status, 0, `package guard failure must block: ${r1.stdout}${r1.stderr}`);
    const res1 = parseJsonOutput(r1);
    assert.strictEqual(res1.ok, false);
    assert.strictEqual(res1.l0['package-metadata-guard'].skipped === true, false);
    assert.strictEqual(res1.l0['package-metadata-guard'].ok, false);
    assert.ok(res1.l0['package-metadata-guard'].violations.some((v) => /private/.test(v)), JSON.stringify(res1.l0['package-metadata-guard'].violations));
    assert.ok(res1.violations.some((v) => /^package-metadata-guard:/.test(v)), JSON.stringify(res1.violations));

    const badReadme = `${base['README.md']}\n运行 ./bin/${'loopx-flow'} init\n`;
    const docsRepo = initSourceFixture({ 'README.md': badReadme });
    const r2 = runFlow(shared.globalBin, ['pre-review', '--l0-only', '--json', '--base', 'main'], docsRepo.repo, docsRepo.env);
    assert.notStrictEqual(r2.status, 0, `docs guard failure must block: ${r2.stdout}${r2.stderr}`);
    const res2 = parseJsonOutput(r2);
    assert.strictEqual(res2.ok, false);
    assert.strictEqual(res2.l0['user-docs-onboarding-guard'].skipped === true, false);
    assert.strictEqual(res2.l0['user-docs-onboarding-guard'].ok, false);
    assert.ok(res2.l0['user-docs-onboarding-guard'].violations.some((v) => /README\.md:\d+.*禁止仓库相对入口/.test(v)), JSON.stringify(res2.l0['user-docs-onboarding-guard'].violations));
    assert.ok(res2.violations.some((v) => /^user-docs-onboarding-guard:/.test(v)), JSON.stringify(res2.violations));
  });
});

describe('zero pollution boundaries', () => {
  test('real global registry and project/package invariants are unchanged; no local registry', () => {
    assert.deepStrictEqual(snapshotFile(REAL_GLOBAL_REGISTRY), globalRegistryBefore, 'real global registry must remain unchanged');
    assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, '.loopx/registry.json')), false, 'project local registry must not exist');
    assert.strictEqual(pkg.version, '1.2.4');
    assert.strictEqual(shared.globalPrefix.startsWith(os.tmpdir()), true);
    assert.strictEqual(shared.localPrefix.startsWith(os.tmpdir()), true);
  });
});
