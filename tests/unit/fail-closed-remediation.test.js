'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { createFakeBin, runFlow: runFlowScript } = require('./helpers/fake-adapters');

const sandbox = createHermeticRepo({ prefix: 'fc-remediation-', config: 'none' });
const PROJECT_ROOT = sandbox.root;
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const INGEST = path.join(PROJECT_ROOT, 'skills/code-review/scripts/ingest-to-loopx-quality.js');
const MOCK_BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-mock-bin-fc-'));
process.on('exit', () => { try { fs.rmSync(MOCK_BIN, { recursive: true, force: true }); } catch (_) {} });

function resetMock() {
  fs.rmSync(MOCK_BIN, { recursive: true, force: true });
  fs.mkdirSync(MOCK_BIN, { recursive: true });
}

function writeScript(name, content) {
  return createFakeBin(MOCK_BIN, name, content);
}

function runFlow(args, envExtra = {}, cwd = PROJECT_ROOT) {
  return runFlowScript(LOOPX_FLOW, args, {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...sandbox.env, PATH: `${MOCK_BIN}:${process.env.PATH}`, ...envExtra },
  });
}

test.after(() => sandbox.cleanup());

function makeCapsule(feature) {
  const dir = path.join(PROJECT_ROOT, 'specs/features', feature);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '04-contract.md'), '# Contract\n\n- **Contract-Status**: DRAFT (Pending Approval)\n');
  fs.writeFileSync(path.join(dir, '01-decisions.md'), '# Decisions\n\n- **Status**: PROPOSED\n');
  fs.writeFileSync(path.join(dir, '00-INDEX.md'), '# Index\n\n- **Current Status**: `Proposed`\n- **Contract Status**: `DRAFT`\n');
  return dir;
}

function cleanupCapsule(feature) {
  fs.rmSync(path.join(PROJECT_ROOT, 'specs/features', feature), { recursive: true, force: true }); // loopx-allow: legacy-real-root-cleanup
  fs.rmSync(MOCK_BIN, { recursive: true, force: true });
}

test('1. feature does not pre-create ACTIVE_STATE.md before bootstrap (#17)', () => {
  // 工作区可能是多 worktree 共享仓库；固定分支名会被其它 worktree 占用，导致 checkout 失败。
  const feature = `fc-boot-test-${process.pid}`;
  const originalBranch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();
  resetMock();
  writeScript('loopx', `#!/usr/bin/env bash
${require('./helpers/capability-stub').HELP_PRELUDE}
args="$*"
if [[ "$args" == *"bootstrap"* ]]; then
  state=""; prev=""
  for a in "$@"; do
    if [[ "$prev" == "--state-file" ]]; then state="$a"; fi
    prev="$a"
  done
  if [[ -n "$state" && -f "$state" ]]; then
    echo "canonical_authority_required: state_file existed before bootstrap" >&2
    exit 1
  fi
  if [[ -n "$state" ]]; then mkdir -p "$(dirname "$state")"; echo "# state" > "$state"; fi
  exit 0
fi
if [[ "$args" == *"sync-global"* ]]; then exit 0; fi
exit 0
`);
  let boundGoalId = '';
  try {
    const r = runFlow(['feature', feature]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const contractAfter = fs.readFileSync(path.join(PROJECT_ROOT, 'specs/features', feature, '04-contract.md'), 'utf8');
    const gm = contractAfter.match(/\*\*LoopX Goal\*\*:\s*`?([A-Za-z0-9._-]+)`?/);
    assert.ok(gm && /^goal-[0-9a-f-]{36}$/.test(gm[1]), 'feature must bind native goal-<uuid>');
    boundGoalId = gm[1];
    assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, '.loopx/goals', boundGoalId, 'ACTIVE_GOAL_STATE.md')), true);
    assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, 'specs/features', feature, 'ACTIVE_STATE.md')), false);
  } finally {
    try { execSync(`git checkout ${originalBranch}`, { cwd: PROJECT_ROOT, stdio: 'ignore' }); } catch (_) {}
    try { execSync(`git branch -D feature/${feature}`, { cwd: PROJECT_ROOT, stdio: 'ignore' }); } catch (_) {}
    if (boundGoalId) fs.rmSync(path.join(PROJECT_ROOT, '.loopx/goals', boundGoalId), { recursive: true, force: true }); // loopx-allow: legacy-real-root-cleanup
    cleanupCapsule(feature);
  }
});

test('2. approve without loopx exits 1 and leaves contract unchanged', () => {
  const feature = 'fc-approve-noloopx';
  makeCapsule(feature);
  const contract = path.join(PROJECT_ROOT, 'specs/features', feature, '04-contract.md');
  const before = fs.readFileSync(contract, 'utf8');
  const onlyNode = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-node-'));
  try {
    fs.symlinkSync(process.execPath, path.join(onlyNode, 'node'));
    const tmpRegistry = path.join(onlyNode, 'registry.json');
    fs.writeFileSync(tmpRegistry, JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
    const r = spawnSync(LOOPX_FLOW, ['approve', 'contract', feature], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${onlyNode}:/usr/bin:/bin:/usr/sbin:/sbin`, LOOPX_REGISTRY: tmpRegistry,
        LOOPX_BIN: '', CONDA_PREFIX: '', CONDA_EXE: '', VIRTUAL_ENV: '', MAMBA_ROOT_PREFIX: '' },
    });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /未检测到 loopx/);
    assert.strictEqual(fs.readFileSync(contract, 'utf8'), before);
  } finally {
    fs.rmSync(onlyNode, { recursive: true, force: true });
    cleanupCapsule(feature);
  }
});

test('3. approve configure-goal failure rolls back approval marker', () => {
  const feature = 'fc-approve-fail';
  const dir = h.makeSandbox('fc-approve-fail-');
  try {
    const { contractPath } = h.writeCapsule(dir, feature);
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, feature);
    h.ghGate1Mock(dir, { feature, sha: h.lockedShaFile(contractPath) });
    h.mockLoopx(dir, 'if [[ "$*" == *"configure-goal"* ]]; then echo "configure boom" >&2; exit 1; fi\nexit 0');
    const before = fs.readFileSync(contractPath, 'utf8');
    const r = h.run(dir, ['approve', 'contract', feature]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.strictEqual(fs.readFileSync(contractPath, 'utf8'), before);
    assert.doesNotMatch(fs.readFileSync(contractPath, 'utf8'), /FROZEN & APPROVED/);
  } finally { h.cleanup(dir); }
});

test('4. ingest without feature or goal exits 1', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-ingest-'));
  try {
    const r = spawnSync(process.execPath, [INGEST], { cwd: tmp, encoding: 'utf8', env: { ...process.env } });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /无法解析 feature|no feature|BLOCKED/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('5. check without feature/goal exits 1 before gates', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-check-'));
  try {
    execSync('git init -q && git config user.email t@example.com && git config user.name test', { cwd: tmp });
    fs.writeFileSync(path.join(tmp, 'README.md'), 'init\n');
    execSync('git add README.md && git commit -qm init', { cwd: tmp });
    fs.mkdirSync(path.join(tmp, '.loopx'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.loopx/registry.json'), JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
    resetMock();
    writeScript('loopx', '#!/usr/bin/env bash\n' + require('./helpers/capability-stub').HELP_PRELUDE + 'exit 0\n');
    const r = runFlow(['check'], {}, tmp);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /无法解析 Goal 身份|--goal-id/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); cleanupCapsule('unused'); }
});

test('6. sync-global failure after successful lock keeps the locked approval', () => {
  const feature = 'fc-approve-syncfail';
  const dir = h.makeSandbox('fc-approve-sync-');
  try {
    const { contractPath } = h.writeCapsule(dir, feature);
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, feature);
    h.ghGate1Mock(dir, { feature, sha: h.lockedShaFile(contractPath) });
    h.mockLoopx(dir, `args="$*"
if [[ "$args" == *"configure-goal"* ]]; then exit 0; fi
if [[ "$args" == *"register-agent"* ]]; then exit 0; fi
if [[ "$args" == *"todo add"* ]]; then echo '{"schema_version":"loopx_coordination_todo_create_result_v0","todo_id":"todo_syncfail"}'; exit 0; fi
if [[ "$args" == *"todo complete"* ]]; then echo '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'; exit 0; fi
if [[ "$args" == *"sync-global"* ]]; then echo "sync boom" >&2; exit 1; fi
exit 0`);
    const r = h.run(dir, ['approve', 'contract', feature]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /契约已锁定成功/);
    assert.match(fs.readFileSync(contractPath, 'utf8'), /FROZEN & APPROVED/);
  } finally { h.cleanup(dir); }
});

test('7. approve passes --registry to configure-goal', () => {
  const feature = 'fc-approve-registry';
  const dir = h.makeSandbox('fc-approve-registry-');
  try {
    const { contractPath } = h.writeCapsule(dir, feature);
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, feature);
    h.ghGate1Mock(dir, { feature, sha: h.lockedShaFile(contractPath) });
    h.mockLoopx(dir, `args="$*"
if [[ "$args" == *"todo add"* ]]; then echo '{"schema_version":"loopx_coordination_todo_create_result_v0","todo_id":"todo_reg"}'; exit 0; fi
if [[ "$args" == *"todo complete"* ]]; then echo '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'; exit 0; fi
if [[ "$args" == *"sync-global"* ]]; then exit 0; fi
exit 0`);
    const r = h.run(dir, ['approve', 'contract', feature]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const log = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(log, /--registry .*configure-goal/);
  } finally { h.cleanup(dir); }
});

test('8. approve feature name cannot inject shell through cleanup trap', () => {
  // issue #8：注入 canary 隔离在 os.tmpdir()+mkdtemp，禁止共享 /tmp 固定文件名。
  const pwnDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-pwn-'));
  const payload = path.join(pwnDir, 'pwned');
  const feature = `fc-trap'inject; touch ${payload}; '`;
  const dir = h.makeSandbox('fc-trap-');
  try {
    const { contractPath } = h.writeCapsule(dir, feature);
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, feature);
    h.ghGate1Mock(dir, { feature, sha: h.lockedShaFile(contractPath) });
    h.mockLoopx(dir, `if [[ "$*" == *"todo add"* ]]; then echo '{"schema_version":"loopx_coordination_todo_create_result_v0","todo_id":"todo_trap"}'; exit 0; fi
if [[ "$*" == *"todo complete"* ]]; then echo '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'; exit 0; fi
if [[ "$*" == *"sync-global"* ]]; then exit 0; fi
exit 0`);
    const r = h.run(dir, ['approve', 'contract', feature]);
    assert.notStrictEqual(r.status, 0, '非法 feature 名必须 fail-closed');
    assert.match(r.stderr, /INVALID_FEATURE_NAME|非法特性名|FAIL-CLOSED/);
    assert.strictEqual(fs.existsSync(payload), false, 'trap must not execute injected shell');
  } finally {
    h.cleanup(dir);
    fs.rmSync(pwnDir, { recursive: true, force: true });
  }
});
