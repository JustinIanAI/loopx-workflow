'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
const BIN = path.join(ROOT, 'bin/loopx-flow');

function setupExternalRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-242-repo-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  fs.writeFileSync(
    path.join(dir, 'loopx-workflow.config.json'),
    JSON.stringify({
      schema_version: 'loopx_workflow_config_v0',
      authorization_mode: 'independent',
    }, null, 2) + '\n',
  );
  spawnSync('git', ['add', 'loopx-workflow.config.json'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function runInit(cwd, args = [], extraEnv = {}) {
  return spawnSync(process.execPath, [BIN, 'init', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: cwd,
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/opt/homebrew/bin`,
      LOOPX_BIN: '',
      CONDA_PREFIX: '',
      CONDA_EXE: '',
      VIRTUAL_ENV: '',
      MAMBA_ROOT_PREFIX: '',
      ...extraEnv,
    },
  });
}

test('issue-242: default loopx-flow init does not create .github/workflows/', () => {
  const dir = setupExternalRepo();
  try {
    const r = runInit(dir, []);
    assert.equal(r.status, 0, `init failed: ${r.stdout}\n${r.stderr}`);
    assert.equal(fs.existsSync(path.join(dir, '.github', 'workflows')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue-242: loopx-flow init --with-ci generates .github/workflows/ci.yml without auto-staging or committing', () => {
  const dir = setupExternalRepo();
  try {
    const r = runInit(dir, ['--with-ci']);
    assert.equal(r.status, 0, `init --with-ci failed: ${r.stdout}\n${r.stderr}`);
    const wfPath = path.join(dir, '.github', 'workflows', 'ci.yml');
    assert.equal(fs.existsSync(wfPath), true, 'expected .github/workflows/ci.yml to be created');
    const content = fs.readFileSync(wfPath, 'utf8');
    assert.match(content, /Four Gates/);
    assert.ok(!/--if-present/.test(content), 'template must not pass vacuously with --if-present');
    assert.match(content, /exit 1/, 'template must fail closed when no package.json / quality gates exist');
    assert.match(r.stdout, /分支保护|required_status_checks/, 'init --with-ci must include branch protection guidance');

    // Must not auto-stage or auto-commit.
    const staged = spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' });
    assert.equal(staged.stdout.trim(), '', 'init --with-ci must not stage files');
    const log = spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' });
    assert.equal(log.stdout.trim(), '1', 'init --with-ci must not create a commit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue-242: loopx-flow init --with-ci refuses to overwrite existing workflow files', () => {
  const dir = setupExternalRepo();
  try {
    const wfDir = path.join(dir, '.github', 'workflows');
    fs.mkdirSync(wfDir, { recursive: true });
    const existing = path.join(wfDir, 'existing.yml');
    fs.writeFileSync(existing, 'name: Existing CI\n');

    const r = runInit(dir, ['--with-ci']);
    assert.notEqual(r.status, 0, 'expected fail-closed when workflow already exists');
    assert.match(`${r.stdout}\n${r.stderr}`, /existing\.yml|已存在/);
    assert.equal(fs.readFileSync(existing, 'utf8'), 'name: Existing CI\n');
    assert.equal(fs.existsSync(path.join(wfDir, 'ci.yml')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue-242: init --with-ci rolls back generated workflow when a later step (loopx bootstrap) fails', () => {
  const dir = setupExternalRepo();
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-242-bin-'));
  try {
    const fakeLoopx = path.join(fakeBinDir, 'loopx');
    fs.writeFileSync(fakeLoopx, [
      '#!/usr/bin/env bash',
      'if [[ "$1" == "doctor" ]]; then',
      '  echo \'{"ok":true,"checks":[{"name":"installed_required_skills","status":"pass","applicable":false},{"name":"installed_required_skill_routes","status":"pass","applicable":false},{"name":"install_freshness","status":"pass","applicable":false}]}\'',
      '  exit 0',
      'fi',
      'echo "bootstrap boom" >&2',
      'exit 1',
    ].join('\n'), { mode: 0o755 });

    const r = runInit(dir, ['--with-ci'], { LOOPX_BIN: fakeLoopx });
    assert.notEqual(r.status, 0, 'expected init to fail when bootstrap fails');
    assert.equal(fs.existsSync(path.join(dir, '.github', 'workflows', 'ci.yml')), false, 'ci.yml must be rolled back');
    assert.equal(fs.existsSync(path.join(dir, '.github')), false, 'newly created empty .github dir must be rolled back');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
  }
});

test('issue-242: package.json files whitelist includes templates/ci.yml.template and file exists', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('templates/ci.yml.template'));
  assert.equal(fs.existsSync(path.join(ROOT, 'templates/ci.yml.template')), true);
});

test('issue-242: scaffoldCiWorkflow fails closed when .github/workflows is unreadable or not a directory, and rolls back created dirs on copy error', () => {
  const { scaffoldCiWorkflow } = require(path.join(ROOT, 'lib/infra/ci-scaffold'));
  const dir1 = setupExternalRepo();
  const dir2 = setupExternalRepo();
  const badTplRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-242-badtpl-'));
  try {
    // Case 1: .github/workflows is a file (not a directory) -> fail-closed
    fs.mkdirSync(path.join(dir1, '.github'), { recursive: true });
    fs.writeFileSync(path.join(dir1, '.github', 'workflows'), 'not-a-dir\n');
    const r1 = scaffoldCiWorkflow({ projectRoot: dir1, workflowRoot: ROOT });
    assert.equal(r1.ok, false);
    assert.match(String(r1.error || ''), /不是目录|无法/);

    // Case 2: copyFileSync throws (template path is a directory) -> rolls back created .github dirs
    fs.mkdirSync(path.join(badTplRoot, 'templates', 'ci.yml.template'), { recursive: true });
    const r2 = scaffoldCiWorkflow({ projectRoot: dir2, workflowRoot: badTplRoot });
    assert.equal(r2.ok, false);
    assert.equal(fs.existsSync(path.join(dir2, '.github')), false, 'newly created .github must be rolled back on copy failure');
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
    fs.rmSync(badTplRoot, { recursive: true, force: true });
  }
});
