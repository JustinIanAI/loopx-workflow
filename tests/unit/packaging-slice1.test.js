'use strict';
/**
 * packaging-onboarding-e2e Slice 1 focused matrix:
 * D1 package/version, D2 safe init + lightweight preflight, D3 scoped external L0,
 * D4 unified loopx availability + gh severity, D5 template-backed prove surface,
 * and status/merge empty-goal-id boundaries.
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { createFakeBin } = require('./helpers/fake-adapters');
const h = require('./helpers/m0-sandbox');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const { runInitScaffold } = require('../../lib/workflows/init-scaffold');
const { runPreflight: runPreflightNode } = require('../../lib/workflows/preflight');
const paths = require('../../lib/paths');
const probe = require('../../lib/capability-probe');
const { FlowContext } = require('../../lib/workflows/runtime');
const { createLoopxAdapter } = require('../../lib/adapters/loopx');
const preReview = require('../../lib/workflows/pre-review-check');
const merge = require('../../lib/workflows/merge');
const proveSurface = require('../../lib/workflows/prove-surface');
const pkg = require('../../package.json');

const temps = [];
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function mkTmp(prefix = 'slice1-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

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
  'git', 'node', 'npm', 'bash', 'sh', 'env', 'which', 'sed', 'grep', 'cat', 'awk',
  'mktemp', 'rm', 'cp', 'mv', 'chmod', 'mkdir', 'rmdir', 'ln', 'dirname', 'basename',
  'cut', 'tr', 'sort', 'ls', 'find', 'head', 'tail', 'wc', 'uname', 'date', 'printf',
];
let sharedToolDir = null;
function hostToolDir() {
  if (sharedToolDir) return sharedToolDir;
  const dir = mkTmp('slice1-tools-');
  for (const name of HOST_TOOLS) {
    const target = findHostTool(name);
    if (!target) continue;
    const link = path.join(dir, name);
    if (fs.existsSync(link)) continue;
    try { fs.symlinkSync(target, link); } catch (_) {}
  }
  sharedToolDir = dir;
  return dir;
}

function cleanEnv(overrides = {}) {
  const env = {
    ...process.env,
    PATH: hostToolDir(),
    HOME: mkTmp('slice1-home-'),
    LOOPX_REGISTRY: '',
    LOOPX_TMP_DIR: mkTmp('slice1-ltmp-'),
  };
  for (const key of [
    'LOOPX_BIN', 'CONDA_PREFIX', 'CONDA_EXE', 'VIRTUAL_ENV', 'MAMBA_ROOT_PREFIX',
    'LOOPX_PREFLIGHT_STRICT', 'LOOPX_CAPABILITY_CACHE', 'LOOPX_CAPABILITY_CACHE_BY_CONTENT',
  ]) delete env[key];
  return { ...env, ...overrides };
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
}

function makeRepo(prefix = 'slice1-repo-') {
  const dir = mkTmp(prefix);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'slice1@example.test']);
  git(dir, ['config', 'user.name', 'slice1']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  return dir;
}

function commitAll(repo, message = 'init') {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', message]);
}

function runCli(repo, args, env = cleanEnv()) {
  return spawnSync(process.execPath, [LOOPX_FLOW, ...args], {
    cwd: repo,
    env,
    encoding: 'utf8',
    input: '',
    timeout: 60000,
  });
}

function runInitScript(repo, args = [], env = cleanEnv()) {
  const stdout = [];
  const stderr = [];
  let status = 0;
  try {
    runInitScaffold({
      projectRoot: repo,
      workflowRoot: PROJECT_ROOT,
      env,
      out: (s) => stdout.push(s),
      errt: (s) => stderr.push(`${s}\n`),
    }, {
      noGitignore: args.includes('--no-gitignore'),
      linkGlobalSkills: args.includes('--link-global-skills'),
    });
  } catch (err) {
    status = (err && typeof err.exitCode === 'number') ? err.exitCode : 1;
    stderr.push(`${err && err.message ? err.message : String(err)}\n`);
  }
  return { status, stdout: stdout.join(''), stderr: stderr.join('') };
}

function writeConfig(repo) {
  const file = path.join(repo, 'loopx-workflow.config.json');
  fs.writeFileSync(file, JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'independent',
  }, null, 2) + '\n');
  return file;
}

function snapshotTree(root) {
  const out = {};
  function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) { out[rel + '/'] = 'dir'; walk(full); }
      else if (entry.isFile()) { out[rel] = fs.readFileSync(full, 'utf8'); }
    }
  }
  walk(root);
  return out;
}

describe('D1 package metadata and version command', () => {
  test('package.json is publishable, keeps 1.2.4, and declares bin/files/templates', () => {
    assert.strictEqual(pkg.private, undefined);
    assert.strictEqual(pkg.version, '1.2.4');
    assert.strictEqual(pkg.license, 'MIT');
    assert.match(pkg.repository.url, /loopx-workflow\.git$/);
    assert.deepStrictEqual(pkg.bin, { 'loopx-flow': 'bin/loopx-flow' });
    for (const entry of ['bin', 'lib', 'scripts', 'skills', 'templates/gitignore.template']) {
      assert.ok(pkg.files.includes(entry), `files must include ${entry}`);
    }
    assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'templates/gitignore.template')));
  });

  test('npm pack --dry-run ships runtime whitelist and excludes docs/specs/tests', () => {
    const r = spawnSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      timeout: 60000,
      env: cleanEnv(),
    });
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const info = JSON.parse(r.stdout)[0];
    const files = info.files.map((f) => f.path);
    for (const expected of [
      'package.json', 'bin/loopx-flow', 'lib/workflows/pipeline.js',
      'lib/workflows/init-scaffold.js', 'lib/workflows/preflight.js',
      'lib/workflows/branch-protection.js', 'lib/workflows/ocr.js',
      'templates/gitignore.template', 'skills/workflow-conductor/SKILL.md',
    ]) assert.ok(files.includes(expected), `tarball must include ${expected}`);
    assert.ok(!files.includes('.gitignore'), 'source-tree .gitignore must not be packed');
    for (const file of files) {
      const allowed = file === 'package.json' || file === 'README.md' || file === 'LICENSE'
        || /^(bin|lib|scripts|skills|templates)\//.test(file);
      assert.ok(allowed, `unexpected packed path: ${file}`);
    }
  });

  test('--version/-v emit package version only; help header is dynamic', () => {
    for (const flag of ['--version', '-v']) {
      const r = spawnSync(process.execPath, [LOOPX_FLOW, flag], {
        cwd: PROJECT_ROOT, encoding: 'utf8', env: cleanEnv(),
      });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(r.stdout, `${pkg.version}\n`);
      assert.strictEqual(r.stderr, '');
    }
    const help = spawnSync(process.execPath, [LOOPX_FLOW, '--help'], {
      cwd: PROJECT_ROOT, encoding: 'utf8', env: cleanEnv(),
    });
    assert.strictEqual(help.status, 0, help.stderr);
    assert.match(help.stdout, new RegExp(`loopx-flow v${pkg.version.replace(/\./g, '\\.')}`));
    assert.doesNotMatch(help.stdout, /v2\.0/);
    assert.match(help.stdout, /--version/);
  });
});

describe('D1/D5 gitignore template and managed block', () => {
  test('applyGitignoreBlock preserves user content and is idempotent/updates stale block', () => {
    const dir = mkTmp('slice1-ignore-');
    const target = path.join(dir, '.gitignore');
    fs.writeFileSync(target, 'node_modules/\n# keep me\n');
    const template = paths.readGitignoreTemplate();
    assert.match(template, /\/\.loopx\//);
    const first = paths.applyGitignoreBlock(target, template);
    assert.strictEqual(first.status, 'updated');
    let body = fs.readFileSync(target, 'utf8');
    assert.match(body, /node_modules\//);
    assert.match(body, /# keep me/);
    assert.strictEqual((body.match(/# >>> loopx-workflow >>>/g) || []).length, 1);

    const second = paths.applyGitignoreBlock(target, template);
    assert.strictEqual(second.status, 'unchanged');
    assert.strictEqual(second.changed, false);
    assert.strictEqual(fs.readFileSync(target, 'utf8'), body);

    body = body.replace('*.swp', '*.stale');
    fs.writeFileSync(target, body);
    const stale = paths.applyGitignoreBlock(target, template);
    assert.strictEqual(stale.status, 'updated');
    const updated = fs.readFileSync(target, 'utf8');
    assert.match(updated, /node_modules\//);
    assert.match(updated, /# keep me/);
    assert.match(updated, /\*\.swp/);
    assert.doesNotMatch(updated, /\*\.stale/);
    assert.strictEqual((updated.match(/# >>> loopx-workflow >>>/g) || []).length, 1);
  });

  test('applyGitignoreBlock fails closed on malformed markers and unsafe templates', () => {
    const dir = mkTmp('slice1-ignore-bad-');
    const target = path.join(dir, '.gitignore');
    fs.writeFileSync(target, '# >>> loopx-workflow >>>\n/.loopx/\n');
    assert.throws(() => paths.applyGitignoreBlock(target, paths.readGitignoreTemplate()), /FAIL-CLOSED.*malformed/);
    assert.throws(() => paths.applyGitignoreBlock(path.join(dir, 'other'), 'node_modules/\n'), /FAIL-CLOSED.*\/\.loopx\//);
  });

  test('readGitignoreTemplate prefers template, falls back with WARN, else fails closed', () => {
    const root = mkTmp('slice1-template-');
    const templateRoot = mkTmp('slice1-template-ok-');
    fs.mkdirSync(path.join(templateRoot, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(templateRoot, 'templates/gitignore.template'), '# custom\n/.loopx/\n');
    assert.strictEqual(proveSurface.readGitignoreTemplate({ workflowRoot: templateRoot }), '# custom\n/.loopx/\n');

    fs.writeFileSync(path.join(root, '.gitignore'), '/.loopx/\nnode_modules/\n');
    const warnings = [];
    const fallback = proveSurface.readGitignoreTemplate({ workflowRoot: root, warn: (m) => warnings.push(m) });
    assert.match(fallback, /node_modules\//);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /\[WARN\].*templates\/gitignore\.template.*falling back/i);

    const empty = mkTmp('slice1-template-missing-');
    assert.throws(
      () => proveSurface.readGitignoreTemplate({ workflowRoot: empty, warn: () => {} }),
      /FAIL-CLOSED.*gitignore template missing/,
    );
  });
});

describe('D2 safe workflow-init.sh', () => {
  test('writes controlled files only, preserves user .gitignore, never stages/commits, is idempotent', () => {
    const repo = makeRepo();
    const ignore = path.join(repo, '.gitignore');
    fs.writeFileSync(ignore, 'node_modules/\n# user note\n');
    commitAll(repo, 'initial');
    const headBefore = git(repo, ['rev-parse', 'HEAD']);

    const r1 = runInitScript(repo);
    assert.strictEqual(r1.status, 0, `${r1.stdout}${r1.stderr}`);
    const out1 = `${r1.stdout}${r1.stderr}`;
    assert.match(out1, /LoopX AI-Native 研发流水线初始化就绪/);
    assert.match(out1, /未自动暂存或提交任何文件/);
    assert.match(out1, /loopx-flow doctor/);
    assert.match(out1, /loopx-flow status --next <feature>/);
    assert.doesNotMatch(out1, /\.\/scripts\/preflight-check\.sh/);
    const branchIdx = out1.indexOf('git checkout -b feature/<name>');
    assert.ok(branchIdx >= 0, 'guidance must create a feature branch before committing');
    assert.ok(out1.indexOf('git add', branchIdx) > branchIdx, 'git add guidance must follow feature branch checkout');

    const ignoreAfter = fs.readFileSync(ignore, 'utf8');
    assert.match(ignoreAfter, /node_modules\//);
    assert.match(ignoreAfter, /# user note/);
    assert.match(ignoreAfter, /# >>> loopx-workflow >>>/);
    assert.match(ignoreAfter, /\/\.loopx\//);
    assert.strictEqual((ignoreAfter.match(/# >>> loopx-workflow >>>/g) || []).length, 1);
    assert.ok(fs.existsSync(path.join(repo, 'specs/features')));
    assert.ok(fs.existsSync(path.join(repo, 'specs/archive')));
    for (const name of ['bin', 'scripts', 'skills']) {
      assert.strictEqual(fs.existsSync(path.join(repo, name)), false, `${name} must not be created`);
    }
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/tmp')), false);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
    const hook = path.join(repo, '.git/hooks/pre-commit');
    assert.ok(fs.existsSync(hook));
    assert.ok(fs.statSync(hook).mode & 0o111);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD']), headBefore);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only']), '');

    const r2 = runInitScript(repo);
    assert.strictEqual(r2.status, 0, `${r2.stdout}${r2.stderr}`);
    assert.match(`${r2.stdout}${r2.stderr}`, /管理块已就绪（unchanged）/);
    assert.strictEqual(fs.readFileSync(ignore, 'utf8'), ignoreAfter);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD']), headBefore);
  });

  test('--no-gitignore skips managed block and never claims gitignore coverage', () => {
    const repo = makeRepo();
    const ignore = path.join(repo, '.gitignore');
    fs.writeFileSync(ignore, 'node_modules/\n');
    commitAll(repo, 'initial');
    const before = fs.readFileSync(ignore, 'utf8');
    const r = runInitScript(repo, ['--no-gitignore']);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /跳过 \.gitignore 管理块（--no-gitignore）/);
    assert.match(out, /\.loopx\/ 运行态可能出现在 git status/);
    assert.doesNotMatch(out, /管理块已就绪/);
    assert.strictEqual(fs.readFileSync(ignore, 'utf8'), before);
    assert.ok(fs.existsSync(path.join(repo, '.git/hooks/pre-commit')));
  });

  test('mid-script failure rolls back .gitignore and newly created directories', () => {
    const repo = makeRepo();
    const ignore = path.join(repo, '.gitignore');
    const originalIgnore = 'node_modules/\n# keep on rollback\n';
    fs.writeFileSync(ignore, originalIgnore);
    commitAll(repo, 'initial');
    const hooks = path.join(repo, '.git/hooks');
    fs.rmSync(hooks, { recursive: true, force: true });
    fs.writeFileSync(hooks, 'blocker\n');

    const r = runInitScript(repo);
    assert.notStrictEqual(r.status, 0, 'hook install failure must fail closed');
    assert.strictEqual(fs.readFileSync(ignore, 'utf8'), originalIgnore);
    for (const rel of ['specs', 'specs/features', 'specs/archive']) {
      assert.strictEqual(fs.existsSync(path.join(repo, rel)), false, `${rel} must be rolled back`);
    }
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx')), false);
  });
});

describe('D2 loopx-flow init (cmdInit)', () => {
  test('first non-TTY init fails closed with zero writes', () => {
    const repo = makeRepo();
    commitAll(repo, 'initial');
    const before = snapshotTree(repo);
    const headBefore = git(repo, ['rev-parse', 'HEAD']);
    const r = runCli(repo, ['init']);
    assert.notStrictEqual(r.status, 0);
    assert.match(`${r.stdout}${r.stderr}`, /首次 init 必须在 TTY 下确认 authorization_mode/);
    assert.deepStrictEqual(snapshotTree(repo), before);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD']), headBefore);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only']), '');
  });

  test('config-present init initializes safely without loopx and reports real gitignore state', () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
    writeConfig(repo);
    commitAll(repo, 'initial');
    const headBefore = git(repo, ['rev-parse', 'HEAD']);

    const r = runCli(repo, ['init']);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /管理块已就绪（updated）/);
    assert.match(out, /项目本地临时沙箱已就绪: \.loopx\/tmp \(已 gitignore/);
    assert.match(out, /未检测到 loopx，命令将使用本地降级\/只读模式/);
    assert.match(out, /1\. 审核变更: git status/);
    assert.match(out, /人工提交受控文件/);
    const statusIdx = out.indexOf('1. 审核变更: git status');
    const initBranchIdx = out.indexOf('git checkout -b feature/<name>', statusIdx);
    assert.ok(initBranchIdx > statusIdx, 'init guidance must checkout a feature branch before add/commit');
    assert.ok(out.indexOf('git add', initBranchIdx) > initBranchIdx, 'init guidance must add files only after feature branch checkout');
    assert.match(out, /loopx-flow doctor/);
    assert.match(out, /loopx-flow status --next <feature>/);
    assert.doesNotMatch(out, /\.\/scripts\/preflight-check\.sh/);
    assert.match(out, /未自动暂存或提交任何文件/);
    assert.ok(fs.statSync(path.join(repo, '.loopx/tmp')).isDirectory());
    assert.match(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /\/\.loopx\//);
    assert.ok(fs.existsSync(path.join(repo, '.git/hooks/pre-commit')));
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD']), headBefore);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only']), '');
    assert.doesNotMatch(git(repo, ['status', '--porcelain']), /\.loopx\//);
  });

  test('init --no-gitignore leaves .gitignore untouched and creates no .loopx/tmp', () => {
    const repo = makeRepo();
    const ignore = path.join(repo, '.gitignore');
    const original = 'node_modules/\n';
    fs.writeFileSync(ignore, original);
    writeConfig(repo);
    commitAll(repo, 'initial');

    const r = runCli(repo, ['init', '--no-gitignore']);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /跳过 \.gitignore 管理块（--no-gitignore）/);
    assert.match(out, /已按 --no-gitignore 跳过 \.gitignore 管理块；未创建 \.loopx\/tmp/);
    assert.doesNotMatch(out, /项目本地临时沙箱已就绪/);
    assert.doesNotMatch(out, /已 gitignore/);
    assert.strictEqual(fs.readFileSync(ignore, 'utf8'), original);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/tmp')), false);
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx')), false);
    assert.ok(fs.existsSync(path.join(repo, '.git/hooks/pre-commit')));
  });

  test('workflow-init failure propagates full diagnostics and rolls back partial writes', () => {
    const repo = makeRepo();
    const ignore = path.join(repo, '.gitignore');
    const original = 'node_modules/\n# keep\n';
    fs.writeFileSync(ignore, original);
    const cfg = writeConfig(repo);
    const cfgBefore = fs.readFileSync(cfg, 'utf8');
    commitAll(repo, 'initial');
    const headBefore = git(repo, ['rev-parse', 'HEAD']);
    const hooks = path.join(repo, '.git/hooks');
    fs.rmSync(hooks, { recursive: true, force: true });
    fs.writeFileSync(hooks, 'blocker\n');

    const r = runCli(repo, ['init']);
    assert.notStrictEqual(r.status, 0);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /init 初始化失败/);
    assert.match(out, /修复指令: 按上方输出修复后重试 loopx-flow init/);
    assert.strictEqual((out.match(/init 初始化失败/g) || []).length, 1, 'init failure stderr must not be printed twice');
    assert.strictEqual(fs.readFileSync(ignore, 'utf8'), original);
    assert.strictEqual(fs.readFileSync(cfg, 'utf8'), cfgBefore);
    for (const rel of ['specs', 'specs/features', 'specs/archive', '.loopx']) {
      assert.strictEqual(fs.existsSync(path.join(repo, rel)), false, `${rel} must not remain`);
    }
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD']), headBefore);
    assert.strictEqual(git(repo, ['diff', '--cached', '--name-only']), '');
  });

  test('bootstrap failure fails closed, rolls back .loopx/tmp, and never claims completion', () => {
    const repo = makeRepo();
    const ignore = path.join(repo, '.gitignore');
    const originalIgnore = 'node_modules/\n# keep on bootstrap rollback\n';
    fs.writeFileSync(ignore, originalIgnore);
    writeConfig(repo);
    commitAll(repo, 'initial');
    const fakeDir = mkTmp('slice1-fake-loopx-');
    const fixture = path.join(fakeDir, 'doctor.json');
    fs.writeFileSync(fixture, JSON.stringify({
      ok: true,
      checks: [
        { id: 'installed_required_skills', required: false, ok: true, applicable: true, detail: 'loopx-project' },
        { id: 'installed_required_skill_routes', required: false, ok: true, applicable: true, detail: 'ok' },
      ],
      skills: { 'loopx-project': { exists: true, required_phrases: true, route_conflict: false } },
      install_freshness: { status: 'fresh', requires_upgrade: false },
      skill_delivery: { status: 'ready' },
    }));
    createFakeBin(fakeDir, 'loopx', `if [[ "\${1:-}" == "doctor" ]]; then cat "${fixture}"; exit 0; fi
if [[ "\${1:-}" == "bootstrap" ]]; then echo "BOOTSTRAP_BROKEN" >&2; exit 7; fi
exit 0
`);
    const env = cleanEnv({ PATH: `${fakeDir}:${hostToolDir()}` });
    const r = runCli(repo, ['init'], env);
    assert.notStrictEqual(r.status, 0);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /LoopX 本地项目状态初始化失败 \(exit=7\)/);
    assert.match(out, /BOOTSTRAP_BROKEN/);
    assert.doesNotMatch(out, /初始化完成！/);
    assert.strictEqual(fs.readFileSync(ignore, 'utf8'), originalIgnore);
    assert.ok(fs.existsSync(path.join(repo, 'loopx-workflow.config.json')), 'preexisting config must remain');
    assert.strictEqual(fs.existsSync(path.join(repo, '.git/hooks/pre-commit')), false);
    for (const rel of ['specs', 'specs/features', 'specs/archive', '.loopx']) {
      assert.strictEqual(fs.existsSync(path.join(repo, rel)), false, `${rel} must be rolled back`);
    }
  });
});

describe('D2 lightweight preflight and gh severity', () => {
  function makePreflightRepo(files = {}) {
    const repo = makeRepo('slice1-preflight-');
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    commitAll(repo, 'initial');
    return repo;
  }

  function runPreflight(repo, args = [], env = cleanEnv()) {
    return runPreflightNode({
      projectRoot: repo,
      env,
      autoFix: args.includes('--fix'),
      strict: args.includes('--strict'),
    });
  }

  test('Python-only repo: missing package.json is WARN, --fix creates only required dirs', () => {
    const repo = makePreflightRepo();
    const r = runPreflight(repo, ['--fix']);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /外部仓轻量/);
    assert.match(out, /缺失 package\.json；缺少四门禁，loopx-flow check 的本地门禁收据不可用，但不阻断 init\/pre-review L0/);
    assert.doesNotMatch(out, /\[FAIL-CLOSED\]/);
    assert.ok(fs.existsSync(path.join(repo, 'specs/features')));
    assert.ok(fs.existsSync(path.join(repo, 'specs/archive')));
    for (const name of ['bin', 'scripts', 'skills']) {
      assert.strictEqual(fs.existsSync(path.join(repo, name)), false, `${name} must not be created`);
    }
    assert.strictEqual(fs.existsSync(path.join(repo, '.loopx/registry.json')), false);
  });

  test('lightweight Node repo: missing four gates is WARN in default mode', () => {
    const repo = makePreflightRepo({
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { start: 'node index.js' } }, null, 2) + '\n',
    });
    const r = runPreflight(repo);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /缺失门禁 scripts: typecheck lint build test/);
    assert.match(out, /缺少四门禁，loopx-flow check 的本地门禁收据不可用，但不阻断 init\/pre-review L0/);
    assert.doesNotMatch(out, /\[FAIL-CLOSED\]/);
  });

  test('strict mode (--strict and LOOPX_PREFLIGHT_STRICT=1) fails closed on missing gates', () => {
    const repo = makePreflightRepo();
    for (const [args, extra] of [[['--strict'], {}], [[], { LOOPX_PREFLIGHT_STRICT: '1' }]]) {
      const r = runPreflight(repo, args, cleanEnv(extra));
      assert.notStrictEqual(r.status, 0, 'strict mode must fail closed');
      const out = `${r.stdout}${r.stderr}`;
      assert.match(out, /缺失 package\.json/);
      assert.match(out, /前置环境体检失败/);
      assert.match(out, /loopx-flow init \/ loopx-flow doctor/);
      assert.doesNotMatch(out, /bash scripts\/preflight-check\.sh --fix/);
    }
  });

  test('gh missing vs unauthenticated are both WARN with distinct guidance', () => {
    const repo = makePreflightRepo();

    const missing = runPreflight(repo);
    const missingOut = `${missing.stdout}${missing.stderr}`;
    assert.strictEqual(missing.status, 0, missingOut);
    assert.match(missingOut, /未安装 gh；本地 init\/doctor\/feature\/pre-review L0 仍可用/);
    assert.match(missingOut, /pr\/review\/merge\/issue\/release-approve 需要安装 gh/);

    const ghDir = mkTmp('slice1-gh-unauth-');
    createFakeBin(ghDir, 'gh', 'exit 1\n');
    const unauth = runPreflight(repo, [], cleanEnv({ PATH: `${ghDir}:${hostToolDir()}` }));
    const unauthOut = `${unauth.stdout}${unauth.stderr}`;
    assert.strictEqual(unauth.status, 0, unauthOut);
    assert.match(unauthOut, /gh CLI 已安装但未认证；请运行 gh auth login/);

    const ghReadyDir = mkTmp('slice1-gh-ready-');
    createFakeBin(ghReadyDir, 'gh', 'exit 0\n');
    const ready = runPreflight(repo, [], cleanEnv({ PATH: `${ghReadyDir}:${hostToolDir()}` }));
    assert.strictEqual(ready.status, 0, `${ready.stdout}${ready.stderr}`);
    assert.match(`${ready.stdout}${ready.stderr}`, /已登录 GitHub/);
  });
});

describe('D3 scoped external-repo L0', () => {
  test('external repo pre-review --l0-only --json passes with explicit governance/drift skips', () => {
    const repo = makeRepo('slice1-ext-l0-');
    fs.writeFileSync(path.join(repo, 'index.js'), "'use strict';\nmodule.exports = 1;\n");
    commitAll(repo, 'initial');

    const r = runCli(repo, ['pre-review', '--l0-only', '--json', '--base', 'main']);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const result = JSON.parse(r.stdout);
    assert.strictEqual(result.ok, true, JSON.stringify(result.violations));
    assert.strictEqual(result.status, 'passed');
    const skipped = result.skipped_l0.map((item) => item.id).sort();
    assert.deepStrictEqual(skipped, [
      'arch-layer-boundary',
      'governance-invariants-lint',
      'package-metadata-guard',
      'user-docs-onboarding-guard',
      'verify-tree-drift-guards',
    ]);
    for (const item of result.skipped_l0) {
      assert.strictEqual(item.status, 'skipped');
      assert.match(item.reason, /^external-target-repo:/);
    }
    assert.strictEqual(result.l0['arch-layer-boundary'].skipped, true);
    assert.strictEqual(result.l0['arch-layer-boundary'].status, 'skipped');
    assert.deepStrictEqual(result.l0['arch-layer-boundary'].violations, []);
    assert.strictEqual(result.l0['governance-invariants-lint'].skipped, true);
    assert.strictEqual(result.l0['governance-invariants-lint'].status, 'skipped');
    assert.deepStrictEqual(result.l0['governance-invariants-lint'].violations, []);
    assert.strictEqual(result.l0['verify-tree-drift-guards'].skipped, true);
    assert.strictEqual(result.l0['package-metadata-guard'].skipped, true);
    assert.strictEqual(result.l0['user-docs-onboarding-guard'].skipped, true);
    assert.ok(!result.violations.some((v) => /arch-layer-boundary|governance-invariants-lint|verify-tree-drift-guards|package-metadata-guard|user-docs-onboarding-guard/.test(v)));
    assert.ok(result.lines.some((line) => /L0 arch-layer-boundary: skipped/.test(line)));
    assert.ok(result.lines.some((line) => /L0 governance-invariants-lint: skipped/.test(line)));
    assert.ok(result.lines.some((line) => /L0 package-metadata-guard: skipped/.test(line)));
    assert.ok(result.lines.some((line) => /L0 user-docs-onboarding-guard: skipped/.test(line)));
    assert.ok(!result.lines.some((line) => /\[✓\] L0 arch-layer-boundary/.test(line)));
    assert.ok(!result.lines.some((line) => /\[✓\] L0 package-metadata-guard/.test(line)));
    assert.ok(!result.lines.some((line) => /\[✓\] L0 user-docs-onboarding-guard/.test(line)));
  });

  test('external repo skipped governance does not mask syntax-and-hygiene failures', () => {
    const repo = makeRepo('slice1-ext-broken-');
    commitAll(repo, 'initial');
    git(repo, ['checkout', '-q', '-b', 'feature/broken']);
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'lib/broken.js'), 'function broken( {\n');
    commitAll(repo, 'broken');

    const r = runCli(repo, ['pre-review', '--l0-only', '--json', '--base', 'main']);
    assert.notStrictEqual(r.status, 0);
    const result = JSON.parse(r.stdout);
    assert.strictEqual(result.ok, false);
    assert.ok(result.violations.some((v) => /^syntax-and-hygiene:/.test(v)), JSON.stringify(result.violations));
    assert.ok(result.skipped_l0.some((item) => item.id === 'governance-invariants-lint'));
    assert.ok(!result.violations.some((v) => /governance-invariants-lint/.test(v)));
  });

  test('source-tree detection is true only for loopx-workflow governance surface', () => {
    const external = makeRepo('slice1-ext-detect-');
    commitAll(external, 'initial');
    assert.strictEqual(preReview.isWorkflowSourceTree(PROJECT_ROOT), true);
    assert.strictEqual(preReview.isWorkflowSourceTree(external), false);
    const sourceChecks = preReview.runL0Checks(PROJECT_ROOT, { changedFiles: [] });
    assert.notStrictEqual(sourceChecks['governance-invariants-lint'].skipped, true);
    assert.notStrictEqual(sourceChecks['verify-tree-drift-guards'].skipped, true);
  });
});

describe('D4 unified loopx availability and gh classification', () => {
  function cleanProcessEnv(overrides) {
    const saved = {};
    const keys = [
      'PATH', 'HOME', 'LOOPX_BIN', 'CONDA_PREFIX', 'CONDA_EXE', 'VIRTUAL_ENV', 'MAMBA_ROOT_PREFIX',
      'LOOPX_CAPABILITY_CACHE', 'LOOPX_CAPABILITY_CACHE_BY_CONTENT',
    ];
    for (const key of keys) saved[key] = process.env[key];
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, overrides);
    return () => {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    };
  }

  function fakeLoopxBody() {
    return 'if [[ "${1:-}" == "--version" ]]; then echo "loopx 2.3.0"; exit 0; fi\necho "usage: loopx"; exit 0\n';
  }

  test('availability matrix stays consistent across resolver, adapter, FlowContext and capability-probe', () => {
    const repo = makeRepo('slice1-avail-');
    commitAll(repo, 'initial');
    const fakeDir = mkTmp('slice1-avail-path-');
    const pathBin = createFakeBin(fakeDir, 'loopx', fakeLoopxBody());
    const condaPrefix = mkTmp('slice1-avail-conda-');
    fs.mkdirSync(path.join(condaPrefix, 'bin'), { recursive: true });
    const condaBin = createFakeBin(path.join(condaPrefix, 'bin'), 'loopx', fakeLoopxBody());

    const baseEnv = (extra = {}) => {
      const env = {
        ...process.env,
        PATH: hostToolDir(),
        HOME: mkTmp('slice1-avail-home-'),
        LOOPX_CAPABILITY_CACHE: 'off',
      };
      for (const key of ['LOOPX_BIN', 'CONDA_PREFIX', 'CONDA_EXE', 'VIRTUAL_ENV', 'MAMBA_ROOT_PREFIX']) delete env[key];
      return { ...env, ...extra };
    };

    const scenarios = [
      { name: 'PATH', env: baseEnv({ PATH: `${fakeDir}:${hostToolDir()}` }), expected: true, source: 'PATH' },
      { name: 'CONDA_PREFIX only', env: baseEnv({ CONDA_PREFIX: condaPrefix }), expected: true, source: 'CONDA_PREFIX' },
      { name: 'none', env: baseEnv(), expected: false },
      { name: 'valid LOOPX_BIN', env: baseEnv({ LOOPX_BIN: pathBin }), expected: true, source: 'LOOPX_BIN' },
      {
        name: 'invalid LOOPX_BIN fail-closed',
        env: baseEnv({
          LOOPX_BIN: path.join(fakeDir, 'missing-loopx'),
          PATH: `${fakeDir}:${hostToolDir()}`,
          CONDA_PREFIX: condaPrefix,
        }),
        expected: false,
        source: 'EXPLICIT',
      },
    ];

    for (const scenario of scenarios) {
      const resolved = paths.resolveLoopxAvailability(scenario.env);
      assert.strictEqual(resolved.available, scenario.expected, `${scenario.name}: resolver`);
      if (scenario.source) assert.strictEqual(resolved.source, scenario.source, `${scenario.name}: source`);
      const adapter = createLoopxAdapter({ cwd: repo, env: scenario.env });
      assert.strictEqual(adapter.available, scenario.expected, `${scenario.name}: adapter`);
      const ctx = new FlowContext({ cwd: repo, env: scenario.env, isTTY: false });
      assert.strictEqual(ctx.loopx.available, scenario.expected, `${scenario.name}: FlowContext`);
      if (scenario.expected) {
        assert.strictEqual(ctx.loopx.bin, resolved.bin, `${scenario.name}: bin parity`);
      } else {
        assert.strictEqual(ctx.loopx.bin, 'loopx', `${scenario.name}: unavailable adapter bin`);
        assert.match(ctx.loopx.availability.error, /fail-closed/i);
      }

      const restore = cleanProcessEnv({
        PATH: scenario.env.PATH,
        HOME: scenario.env.HOME,
        ...(scenario.env.LOOPX_BIN ? { LOOPX_BIN: scenario.env.LOOPX_BIN } : {}),
        ...(scenario.env.CONDA_PREFIX ? { CONDA_PREFIX: scenario.env.CONDA_PREFIX } : {}),
        LOOPX_CAPABILITY_CACHE: 'off',
      });
      try {
        const version = probe.readLoopxVersion(undefined);
        assert.strictEqual(version.ok, scenario.expected, `${scenario.name}: probe.readLoopxVersion`);
        const matrix = probe.probeCapabilities({ scope: 'doctor' });
        assert.strictEqual(Boolean(matrix.loopx_version), scenario.expected, `${scenario.name}: probe matrix`);
        if (scenario.expected) assert.strictEqual(matrix.loopx_version, '2.3.0');
      } finally {
        restore();
      }
    }
  });

  test('explicit adapter bin is validated without PATH fallback', () => {
    const repo = makeRepo('slice1-avail-explicit-');
    commitAll(repo, 'initial');
    const fakeDir = mkTmp('slice1-avail-explicit-bin-');
    const bin = createFakeBin(fakeDir, 'loopx', fakeLoopxBody());
    const envNoLoopx = { ...process.env, PATH: hostToolDir() };
    for (const key of ['LOOPX_BIN', 'CONDA_PREFIX', 'CONDA_EXE', 'VIRTUAL_ENV', 'MAMBA_ROOT_PREFIX']) delete envNoLoopx[key];

    const ok = createLoopxAdapter({ cwd: repo, env: envNoLoopx, bin });
    assert.strictEqual(ok.available, true);
    assert.strictEqual(ok.availability.source, 'EXPLICIT');
    assert.strictEqual(ok.bin, bin);

    const bad = createLoopxAdapter({ cwd: repo, env: { ...envNoLoopx, PATH: `${fakeDir}:${hostToolDir()}` }, bin: path.join(fakeDir, 'nope') });
    assert.strictEqual(bad.available, false);
    assert.strictEqual(bad.availability.source, 'EXPLICIT');
    assert.match(bad.availability.error, /Refusing to fall back.*fail-closed/);
  });

  test('classifyGhCli distinguishes missing, unauthenticated and ready', () => {
    const envMissing = { ...process.env, PATH: hostToolDir() };
    const missing = paths.classifyGhCli(envMissing, { authStatus: 1 });
    assert.strictEqual(missing.status, 'missing');
    assert.strictEqual(missing.available, false);
    assert.match(missing.detail, /本地 init\/doctor\/feature\/pre-review L0 仍可用/);

    const ghDir = mkTmp('slice1-gh-class-');
    const fakeGh = createFakeBin(ghDir, 'gh', 'exit 0\n');
    const envWithGh = { ...process.env, PATH: `${ghDir}:${hostToolDir()}` };
    const ready = paths.classifyGhCli(envWithGh, { authStatus: 0 });
    assert.strictEqual(ready.status, 'ready');
    assert.strictEqual(ready.authenticated, true);
    assert.strictEqual(ready.bin, fakeGh);

    const unauth = paths.classifyGhCli(envWithGh, { authStatus: 1 });
    assert.strictEqual(unauth.status, 'unauthenticated');
    assert.strictEqual(unauth.available, true);
    assert.strictEqual(unauth.authenticated, false);
    assert.match(unauth.detail, /gh auth login/);
  });
});

describe('D4 status/merge empty goal-id boundary', () => {
  test('status --next omits --goal-id when the feature has no registered goal', () => {
    const dir = h.makeSandbox('slice1-status-');
    try {
      h.write(dir, 'specs/features/demo/04-contract.md', '# Contract: demo\n\n- **Contract-Status**: DRAFT (Pending Approval)\n');
      h.write(dir, 'specs/features/demo/01-decisions.md', '# Decisions\n\n- **Status**: APPROVED\n');
      h.mockLoopx(dir, [
        'if [[ "$*" == *"--include-task-graph"* ]]; then echo \'{}\'; exit 0; fi',
        'if [[ "$*" == *"change-quality verify"* ]]; then echo \'{}\'; exit 0; fi',
        'exit 0',
      ].join('\n'));
      h.mockGh(dir, 'exit 0');
      h.run(dir, ['status', '--next', 'demo', '--format', 'json']);
      const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
      assert.match(calls, /status --include-task-graph/);
      assert.match(calls, /change-quality verify --repo-path/);
      assert.doesNotMatch(calls, /--goal-id/);
    } finally {
      h.cleanup(dir);
    }
  });

  test('buildChangeQualityVerifyArgs includes --goal-id only when a goal is present', () => {
    const without = merge.buildChangeQualityVerifyArgs('', '/repo');
    assert.deepStrictEqual(without, ['change-quality', 'verify', '--repo-path', '/repo', '--format', 'json']);
    assert.ok(!without.includes('--goal-id'));
    const withGoal = merge.buildChangeQualityVerifyArgs('demo-goal', '/repo', 'main');
    assert.deepStrictEqual(withGoal, [
      'change-quality', 'verify', '--goal-id', 'demo-goal', '--repo-path', '/repo', '--base-ref', 'main', '--format', 'json',
    ]);
  });
});


describe('Round 1 P1/P2/P3 closure', () => {
  const copyRuntime = require('./helpers/copy-workflow-runtime').copyWorkflowRuntime;
  const { runL0Pipeline } = require('../../lib/workflows/pipeline');

  function makeSourceCheckoutFixture(prefix = 'slice1-src-tree-') {
    const repo = makeRepo(prefix);
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({
      name: 'loopx-workflow', version: '1.2.4',
    }, null, 2) + '\n');
    fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'bin/loopx-flow'), '#!/usr/bin/env node\n');
    fs.chmodSync(path.join(repo, 'bin/loopx-flow'), 0o755);
    fs.mkdirSync(path.join(repo, 'lib/workflows'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'lib/workflows/auth-gate.js'), "'use strict';\nmodule.exports = {};\n");
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'scripts/lint-runner.js'), "'use strict';\n");
    commitAll(repo, 'source fixture');
    return repo;
  }

  function makeInstalledRuntime() {
    const installed = mkTmp('slice1-installed-');
    copyRuntime(PROJECT_ROOT, installed, {
      extraFiles: [
        'templates/gitignore.template',
      ],
    });
    return installed;
  }

  test('P1-1 installed runtime detects source checkout and linked worktree, external still skips', () => {
    const installed = makeInstalledRuntime();
    const installedPre = require(path.join(installed, 'lib/workflows/pre-review-check.js'));
    const src = makeSourceCheckoutFixture();
    const wtParent = mkTmp('slice1-wt-parent-');
    const wt = path.join(wtParent, 'linked');
    git(src, ['worktree', 'add', '-q', '-b', 'round1-worktree', wt]);
    const external = makeRepo('slice1-ext-still-');
    commitAll(external, 'initial');

    assert.strictEqual(installedPre.isWorkflowSourceTree(src), true);
    assert.strictEqual(installedPre.isWorkflowSourceTree(wt), true);
    assert.strictEqual(installedPre.isWorkflowSourceTree(external), false);
    for (const target of [src, wt]) {
      const l0 = installedPre.runL0Checks(target, { changedFiles: [] });
      assert.notStrictEqual(l0['governance-invariants-lint'].skipped, true, `governance must run for ${target}`);
      assert.notStrictEqual(l0['verify-tree-drift-guards'].skipped, true, `drift guard must run for ${target}`);
    }
    const extL0 = installedPre.runL0Checks(external, { changedFiles: [] });
    assert.strictEqual(extL0['governance-invariants-lint'].skipped, true);
    assert.strictEqual(extL0['verify-tree-drift-guards'].skipped, true);
  });

  test('P1-1 installed runtime doctor applies strict source preflight in a source checkout', () => {
    const installed = makeInstalledRuntime();
    const src = makeSourceCheckoutFixture('slice1-src-doctor-');
    const r = spawnSync(process.execPath, [path.join(installed, 'bin/loopx-flow'), 'doctor'], {
      cwd: src,
      env: cleanEnv(),
      encoding: 'utf8',
      input: '',
      timeout: 60000,
    });
    const out = `${r.stdout}${r.stderr}`;
    assert.notStrictEqual(r.status, 0, out);
    assert.match(out, /Preflight 前置体检失败/);
    assert.match(out, /缺失门禁 scripts/);
    assert.doesNotMatch(out, /Preflight 前置体检通过/);
  });

  test('P2-1 init guidance checks out a feature branch before add/commit', () => {
    const repo = makeRepo('slice1-guidance-');
    writeConfig(repo);
    commitAll(repo, 'initial');
    const r = runCli(repo, ['init']);
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = `${r.stdout}${r.stderr}`;
    const idx = out.indexOf('git checkout -b feature/<name>');
    assert.ok(idx >= 0, out);
    assert.ok(out.indexOf('git add', idx) > idx, out);
  });

  test('P2-3 workflow-init installs hook at git rev-parse --git-path hooks/pre-commit for worktree and custom hooksPath', () => {
    const repo = makeRepo('slice1-hook-main-');
    commitAll(repo, 'initial');
    const wtParent = mkTmp('slice1-hook-wt-');
    const wt = path.join(wtParent, 'linked');
    git(repo, ['worktree', 'add', '-q', '-b', 'hook-worktree', wt]);
    const r1 = runInitScript(wt);
    assert.strictEqual(r1.status, 0, `${r1.stdout}${r1.stderr}`);
    const gitPathRaw = git(wt, ['rev-parse', '--git-path', 'hooks/pre-commit']);
    const gitPath = path.isAbsolute(gitPathRaw) ? gitPathRaw : path.resolve(wt, gitPathRaw);
    assert.ok(fs.existsSync(gitPath), `hook must exist at git hooks path: ${gitPath}`);
    assert.ok(fs.statSync(gitPath).mode & 0o111, 'installed hook must be executable');

    const customRepo = makeRepo('slice1-hook-custom-');
    git(customRepo, ['config', 'core.hooksPath', '.githooks']);
    commitAll(customRepo, 'initial');
    const r2 = runInitScript(customRepo);
    assert.strictEqual(r2.status, 0, `${r2.stdout}${r2.stderr}`);
    const customHook = path.join(customRepo, '.githooks/pre-commit');
    assert.ok(fs.existsSync(customHook), 'hook must honor custom core.hooksPath');
    assert.ok(fs.statSync(customHook).mode & 0o111);
  });

  test('P2-4 issue and merge probes pass unified ctx.loopx availability without PATH fallback', () => {
    const issueSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/issue.js'), 'utf8');
    const mergeSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/merge.js'), 'utf8');
    const issueCall = issueSrc.match(/probeCapabilitiesAsync\(\{[^}]*\}\)/s);
    const mergeCall = mergeSrc.match(/probeCapabilitiesAsync\(\{[^}]*\}\)/s);
    assert.ok(issueCall, 'issue probe call must exist');
    assert.ok(mergeCall, 'merge probe call must exist');
    assert.match(issueCall[0], /loopxAvailable:\s*ctx\.loopx\.available/);
    assert.match(mergeCall[0], /loopxAvailable:\s*ctx\.loopx\.available/);
    assert.match(issueCall[0], /loopxBin:\s*ctx\.loopx\.available\s*\?\s*ctx\.loopx\.bin\s*:\s*''/);
    assert.match(mergeCall[0], /loopxBin:\s*ctx\.loopx\.available\s*\?\s*ctx\.loopx\.bin\s*:\s*''/);
  });

  test('P3-1 applyGitignoreBlock preserves symlink target and fails closed on dangling symlink', () => {
    const dir = mkTmp('slice1-symlink-ignore-');
    const realTarget = path.join(dir, 'shared-gitignore');
    const link = path.join(dir, '.gitignore');
    fs.writeFileSync(realTarget, 'node_modules/\n# shared\n');
    fs.symlinkSync('shared-gitignore', link);
    const res = paths.applyGitignoreBlock(link, paths.readGitignoreTemplate());
    assert.strictEqual(res.changed, true);
    assert.strictEqual(fs.lstatSync(link).isSymbolicLink(), true, '.gitignore symlink must remain a symlink');
    const targetBody = fs.readFileSync(realTarget, 'utf8');
    assert.match(targetBody, /node_modules\//);
    assert.match(targetBody, /\/\.loopx\//);

    const danglingDir = mkTmp('slice1-dangling-ignore-');
    const dangling = path.join(danglingDir, '.gitignore');
    fs.symlinkSync('missing-shared-gitignore', dangling);
    assert.throws(
      () => paths.applyGitignoreBlock(dangling, paths.readGitignoreTemplate()),
      /FAIL-CLOSED.*symlink/i,
    );
    assert.strictEqual(fs.existsSync(path.join(danglingDir, 'missing-shared-gitignore')), false);
  });

  test('P3-1b applyGitignoreBlock and loopx-flow init fail closed when .gitignore symlink escapes repository root', () => {
    const workDir = mkTmp('slice1-symlink-escape-');
    const canary = path.join(workDir, 'canary.txt');
    fs.writeFileSync(canary, 'CANARY_ORIGINAL\n');

    // Direct applyGitignoreBlock escape via ../canary.txt
    const directRepo = path.join(workDir, 'direct-repo');
    fs.mkdirSync(directRepo, { recursive: true });
    const directLink = path.join(directRepo, '.gitignore');
    fs.symlinkSync('../canary.txt', directLink);
    assert.throws(
      () => paths.applyGitignoreBlock(directLink, paths.readGitignoreTemplate()),
      /FAIL-CLOSED.*outside repository root/i,
    );
    assert.strictEqual(fs.readFileSync(canary, 'utf8'), 'CANARY_ORIGINAL\n');
    assert.strictEqual(paths.gitignoreCoversLoopx(directLink), false);

    // Sibling prefix-collision path (e.g., <workDir>/repo-evil/canary.txt when root is <workDir>/repo)
    const siblingRepo = path.join(workDir, 'repo');
    const siblingEvil = path.join(workDir, 'repo-evil');
    fs.mkdirSync(siblingRepo, { recursive: true });
    fs.mkdirSync(siblingEvil, { recursive: true });
    const evilCanary = path.join(siblingEvil, 'canary.txt');
    fs.writeFileSync(evilCanary, 'EVIL_SIBLING_ORIGINAL\n');
    const siblingLink = path.join(siblingRepo, '.gitignore');
    fs.symlinkSync(evilCanary, siblingLink);
    assert.throws(
      () => paths.applyGitignoreBlock(siblingLink, paths.readGitignoreTemplate()),
      /FAIL-CLOSED.*outside repository root/i,
    );
    assert.strictEqual(fs.readFileSync(evilCanary, 'utf8'), 'EVIL_SIBLING_ORIGINAL\n');

    // End-to-end `loopx-flow init` with .gitignore -> ../canary.txt
    const cliWork = mkTmp('slice1-cli-escape-');
    const cliCanary = path.join(cliWork, 'canary.txt');
    fs.writeFileSync(cliCanary, 'CANARY_ORIGINAL\n');
    const cliRepo = path.join(cliWork, 'repo');
    fs.mkdirSync(cliRepo, { recursive: true });
    git(cliRepo, ['init', '-q', '-b', 'main']);
    git(cliRepo, ['config', 'user.email', 'slice1@example.test']);
    git(cliRepo, ['config', 'user.name', 'slice1']);
    fs.writeFileSync(path.join(cliRepo, 'README.md'), '# fixture\n');
    writeConfig(cliRepo);
    fs.symlinkSync('../canary.txt', path.join(cliRepo, '.gitignore'));
    commitAll(cliRepo, 'initial');

    const r = runCli(cliRepo, ['init']);
    assert.notStrictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /FAIL-CLOSED/);
    assert.strictEqual(fs.readFileSync(cliCanary, 'utf8'), 'CANARY_ORIGINAL\n');
    assert.strictEqual(fs.lstatSync(path.join(cliRepo, '.gitignore')).isSymbolicLink(), true);
    assert.strictEqual(fs.readlinkSync(path.join(cliRepo, '.gitignore')), '../canary.txt');
    for (const rel of ['specs', '.loopx']) {
      assert.strictEqual(fs.existsSync(path.join(cliRepo, rel)), false, `${rel} must not remain after fail-closed init`);
    }

    // Linked Git worktree: intra-worktree symlink allowed, external symlink rejected
    const wtMain = makeRepo('slice1-wt-symlink-main-');
    writeConfig(wtMain);
    commitAll(wtMain, 'initial');
    const wtParent = mkTmp('slice1-wt-symlink-parent-');
    const wtCanary = path.join(wtParent, 'canary.txt');
    fs.writeFileSync(wtCanary, 'WT_CANARY_ORIGINAL\n');
    const wtOk = path.join(wtParent, 'wt-ok');
    git(wtMain, ['worktree', 'add', '-q', '-b', 'wt-ok-branch', wtOk]);
    const wtInternalTarget = path.join(wtOk, 'shared.gitignore');
    fs.writeFileSync(wtInternalTarget, 'dist/\n');
    fs.symlinkSync('shared.gitignore', path.join(wtOk, '.gitignore'));
    const rOk = runCli(wtOk, ['init']);
    assert.strictEqual(rOk.status, 0, `${rOk.stdout}${rOk.stderr}`);
    assert.match(fs.readFileSync(wtInternalTarget, 'utf8'), /\/\.loopx\//);

    const wtBad = path.join(wtParent, 'wt-bad');
    git(wtMain, ['worktree', 'add', '-q', '-b', 'wt-bad-branch', wtBad]);
    fs.symlinkSync('../canary.txt', path.join(wtBad, '.gitignore'));
    const rBad = runCli(wtBad, ['init']);
    assert.notStrictEqual(rBad.status, 0, `${rBad.stdout}${rBad.stderr}`);
    assert.match(`${rBad.stdout}${rBad.stderr}`, /FAIL-CLOSED/);
    assert.strictEqual(fs.readFileSync(wtCanary, 'utf8'), 'WT_CANARY_ORIGINAL\n');
  });

  test('P3-2 invalid env LOOPX_BIN is EXPLICIT and init fails closed with zero writes', () => {
    const repo = makeRepo('slice1-invalid-env-bin-');
    writeConfig(repo);
    commitAll(repo, 'initial');
    const before = snapshotTree(repo);
    const headBefore = git(repo, ['rev-parse', 'HEAD']);
    const fakeDir = mkTmp('slice1-invalid-bin-');
    const missing = path.join(fakeDir, 'missing-loopx');
    const env = cleanEnv({ LOOPX_BIN: missing, PATH: `${fakeDir}:${hostToolDir()}` });
    const resolved = paths.resolveLoopxAvailability(env);
    assert.strictEqual(resolved.available, false);
    assert.strictEqual(resolved.source, 'EXPLICIT');
    assert.match(resolved.error, /LOOPX_BIN/);
    const r = runCli(repo, ['init'], env);
    assert.notStrictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /LOOPX_BIN/);
    assert.deepStrictEqual(snapshotTree(repo), before);
    assert.strictEqual(git(repo, ['rev-parse', 'HEAD']), headBefore);
  });

  test('P3-3 preflight resolves loopx from LOOPX_BIN and CONDA_PREFIX and rejects invalid LOOPX_BIN', () => {
    const repo = makeRepo('slice1-preflight-resolve-');
    commitAll(repo, 'initial');
    const ready = {
      ok: true,
      checks: [
        { id: 'installed_required_skills', required: false, ok: true, applicable: true, detail: 'loopx-project' },
        { id: 'installed_required_skill_routes', required: false, ok: true, applicable: true, detail: 'ok' },
      ],
      skills: { 'loopx-project': { exists: true, required_phrases: true, route_conflict: false } },
      install_freshness: { status: 'fresh', requires_upgrade: false },
      skill_delivery: { status: 'ready' },
    };
    const fixture = path.join(mkTmp('slice1-preflight-fixture-'), 'doctor.json');
    fs.writeFileSync(fixture, JSON.stringify(ready));
    const body = `if [[ "\${1:-}" == "doctor" ]]; then cat "${fixture}"; exit 0; fi
exit 27
`;
    const envBinDir = mkTmp('slice1-preflight-bin-');
    const envBin = createFakeBin(envBinDir, 'loopx', body);
    const condaPrefix = mkTmp('slice1-preflight-conda-');
    fs.mkdirSync(path.join(condaPrefix, 'bin'), { recursive: true });
    const condaBin = createFakeBin(path.join(condaPrefix, 'bin'), 'loopx', body);

    const runPreflightLocal = (env) => runPreflightNode({ projectRoot: repo, env });

    // LOOPX_BIN wins even when not on PATH
    const rBin = runPreflightLocal(cleanEnv({ PATH: hostToolDir(), LOOPX_BIN: envBin }));
    const outBin = `${rBin.stdout}${rBin.stderr}`;
    assert.strictEqual(rBin.status, 0, outBin);
    assert.match(outBin, /推荐工具 loopx: .*INSTALLED/);
    assert.ok(outBin.includes(envBin), outBin);
    assert.match(outBin, /skills\/routes\/新鲜度: .*PASS/);

    // Active CONDA_PREFIX supplies loopx when PATH does not
    const rConda = runPreflightLocal(cleanEnv({ PATH: hostToolDir(), CONDA_PREFIX: condaPrefix }));
    const outConda = `${rConda.stdout}${rConda.stderr}`;
    assert.strictEqual(rConda.status, 0, outConda);
    assert.match(outConda, /推荐工具 loopx: .*INSTALLED/);
    assert.ok(outConda.includes(condaBin), outConda);
    assert.match(outConda, /skills\/routes\/新鲜度: .*PASS/);

    // Invalid LOOPX_BIN fails closed and does not fall back to CONDA_PREFIX
    const missingBin = path.join(envBinDir, 'missing-loopx');
    const rInvalid = runPreflightLocal(cleanEnv({ PATH: hostToolDir(), CONDA_PREFIX: condaPrefix, LOOPX_BIN: missingBin }));
    const outInvalid = `${rInvalid.stdout}${rInvalid.stderr}`;
    assert.match(outInvalid, /推荐工具 loopx: .*NOT FOUND/);
    assert.match(outInvalid, /LOOPX_BIN/);
    assert.doesNotMatch(outInvalid, /skills\/routes\/新鲜度: .*PASS/);
  });
});
