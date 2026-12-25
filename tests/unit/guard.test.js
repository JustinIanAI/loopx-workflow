const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { createFakeBin, runFlow } = require('./helpers/fake-adapters');

const sandbox = createHermeticRepo({ prefix: 'guard-' });
const PROJECT_ROOT = sandbox.root;
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const HOOK_SCRIPT = path.join(PROJECT_ROOT, 'scripts/git-hooks/pre-commit');
const CONFIG_PATH = path.join(PROJECT_ROOT, 'loopx-workflow.config.json');

test.after(() => sandbox.cleanup());

test('1. Stage Signature Gate: decisions check in specs/features/<feat>/01-decisions.md', () => {
  // Test non-existent feature
  const resMissing = runFlow(LOOPX_FLOW, ['gate', 'verify', 'decisions', 'non-existent-feature-xyz']);
  assert.strictEqual(resMissing.status, 1, 'Missing decision file must fail gate check');

  // Test feature with APPROVED marker in 01-decisions.md
  const resApproved = runFlow(LOOPX_FLOW, ['gate', 'verify', 'decisions', 'hard-guard']);
  assert.strictEqual(resApproved.status, 0, 'Approved decision file must pass gate check');
});

test('2. Stage Signature Gate: contract check in specs/features/<feat>/04-contract.md', () => {
  const contractPath = fs.existsSync(path.join(PROJECT_ROOT, 'specs/features/hard-guard/04-contract.md'))
    ? path.join(PROJECT_ROOT, 'specs/features/hard-guard/04-contract.md')
    : path.join(PROJECT_ROOT, 'specs/archive/hard-guard/04-contract.md');
  const contractSha = crypto.createHash('sha256').update(fs.readFileSync(contractPath)).digest('hex');
  // 隔离：只写临时 registry（LOOPX_REGISTRY），不读取也不污染真实项目 registry。
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-registry-'));
  const regPath = path.join(tmpDir, 'registry.json');
  const reg = { goals: [{
    id: 'hard-guard-goal',
    display_name: 'Hard guard fixture',
    status: 'active',
    role: 'primary',
    repo: PROJECT_ROOT,
    state_file: path.join(tmpDir, 'ACTIVE_GOAL_STATE.md'),
    authority_sources: [],
    coordination: { write_scope: [], storage_target: { schema_version: 'loopx_new_goal_storage_target_v1', provider: 'sqlite', handoff_mode: 'hard_lease' }, registered_agents: ['test-agent'], agent_model: 'peer_v1' },
    control_plane: { progress_review: { contract_revision: contractSha } }
  }] };
  fs.mkdirSync(path.dirname(regPath), { recursive: true });
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

  // Test feature with FROZEN & APPROVED marker in 04-contract.md
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const acc = cfg.single_owner_risk_acceptance || { accepted_by: 'JustinIanAI', accepted_at: '2026-11-12T09:43:44Z' };
  const evidence = cfg.authorization_mode === 'single_owner'
    ? `authorization_mode=single_owner;contract_sha=${contractSha};spec_commit=${'b'.repeat(40)};feature=hard-guard;principal=${acc.accepted_by};risk_acceptance=${acc.accepted_by}@${acc.accepted_at}`
    : `authorization_mode=${cfg.authorization_mode};contract_sha=${contractSha};spec_commit=${'b'.repeat(40)};feature=hard-guard;principal=reviewer`;
  const mockBin = path.join(tmpDir, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  const todosFile = path.join(tmpDir, 'todos.json');
  fs.writeFileSync(todosFile, JSON.stringify({
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
    todos: [{
      task_class: 'user_gate',
      decision_outcome: 'approve',
      decision_scope: { scope_key: contractSha },
      superseded_by: null,
      evidence
    }]
  }));
  createFakeBin(mockBin, 'loopx', `if [[ "$*" == *"todo list"* ]]; then cat "${todosFile}"; exit 0; fi\nexit 0`);

  const resApproved = runFlow(LOOPX_FLOW, ['gate', 'verify', 'contract', 'hard-guard'], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}`, LOOPX_REGISTRY: regPath },
  });
  assert.strictEqual(resApproved.status, 0, `Approved contract file must pass gate check: ${resApproved.stderr}`);
});

test('3. Pre-commit hook: must reject commit if on main branch', () => {
  assert.strictEqual(fs.existsSync(HOOK_SCRIPT), true, 'Hook script must exist: scripts/git-hooks/pre-commit');

  // Execute hook pretending branch is main
  const res = spawnSync('bash', [HOOK_SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, TEST_GIT_BRANCH: 'main' }
  });
  assert.strictEqual(res.status, 1, 'Hook must reject commit on main branch');
  assert.strictEqual(
    res.stderr.includes('严禁直接向 main 分支提交代码') || res.stdout.includes('严禁直接向 main 分支提交代码'),
    true
  );
});

test('4. Merge Fail-Closed Gate: must exit 1 when PR is not approved', () => {
  const res = runFlow(LOOPX_FLOW, ['merge', '999999']);
  assert.strictEqual(res.status, 1, 'Merge must exit 1 when PR is not approved or not found');
  assert.strictEqual(res.stderr.includes('[FAIL-CLOSED]'), true, 'Must output FAIL-CLOSED error message');
});
