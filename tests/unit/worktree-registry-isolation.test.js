'use strict';
/**
 * 方案 A 回归：linked worktree 的 Goal 创建必须绑定主 checkout 的
 * 项目 registry，不能在 worktree 内生成第二份 registry。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const HELP_PRELUDE = require('./helpers/capability-stub').HELP_PRELUDE;

function makeRepo(root) {
  fs.mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'wt@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'WT'], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), '# main\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
}

test('feature 在 linked worktree 中绑定主 checkout 项目 registry，且不生成 worktree registry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-wt-reg-'));
  const mainRepo = path.join(root, 'main');
  const wtRepo = path.join(root, 'linked-wt');
  const mockBin = path.join(root, 'mock-bin');
  const calls = path.join(root, 'calls.log');
  try {
    makeRepo(mainRepo);
    fs.mkdirSync(path.join(mainRepo, '.loopx'), { recursive: true });
    const mainReg = path.join(mainRepo, '.loopx', 'registry.json');
    fs.writeFileSync(mainReg, JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature/wt-reg', wtRepo], { cwd: mainRepo });

    fs.mkdirSync(mockBin, { recursive: true });
    fs.writeFileSync(path.join(mockBin, 'loopx'), `#!/usr/bin/env bash
set -u
${HELP_PRELUDE}
printf '%s\\n' "$*" >> ${JSON.stringify(calls)}
exit 0
`, { mode: 0o755 });

    const env = {
      ...process.env,
      PATH: `${mockBin}:${process.env.PATH || ''}`,
      LOOPX_REGISTRY: '',
      HOME: path.join(root, 'home'),
    };
    const result = spawnSync(LOOPX_FLOW, ['feature', 'wt-reg'], { cwd: wtRepo, env, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, result.stdout + result.stderr);

    const log = fs.readFileSync(calls, 'utf8');
    assert.ok(log.includes(`--registry ${fs.realpathSync(mainReg)}`), 'bootstrap 必须使用主 checkout 的项目 registry');
    assert.ok(log.includes(`--project ${fs.realpathSync(mainRepo)}`), 'bootstrap 必须绑定主 checkout，而不是 worktree');
    assert.strictEqual(fs.existsSync(path.join(wtRepo, '.loopx', 'registry.json')), false,
      'worktree 不得生成第二份 registry');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
