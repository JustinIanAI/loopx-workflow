const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { createFakeBin, runFlow } = require('./helpers/fake-adapters');

const sandbox = createHermeticRepo({ prefix: 'fc-hardening-' });
const PROJECT_ROOT = sandbox.root;
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const TEST_REG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-hardening-reg-'));
const REG_PATH = path.join(TEST_REG_DIR, 'registry.json');
const CONFIG_PATH = path.join(PROJECT_ROOT, 'loopx-workflow.config.json');
let originalRegistryEnv;

function ensureRegistryFixture() {
  const contractFile = fs.existsSync(path.join(PROJECT_ROOT, 'specs/features/fail-closed-hardening/04-contract.md'))
    ? path.join(PROJECT_ROOT, 'specs/features/fail-closed-hardening/04-contract.md')
    : path.join(PROJECT_ROOT, 'specs/archive/fail-closed-hardening/04-contract.md');
  const contractSha = crypto.createHash('sha256').update(fs.readFileSync(contractFile)).digest('hex');

  fs.mkdirSync(path.dirname(REG_PATH), { recursive: true });
  const reg = { goals: [] };
  reg.goals.push({
    id: 'fail-closed-hardening-goal',
    display_name: 'Fail closed hardening fixture',
    status: 'active',
    role: 'primary',
    repo: PROJECT_ROOT,
    state_file: '.loopx/goals/fail-closed-hardening-goal/ACTIVE_GOAL_STATE.md',
    authority_sources: [],
    coordination: { write_scope: [], storage_target: { schema_version: 'loopx_new_goal_storage_target_v1', provider: 'sqlite', handoff_mode: 'hard_lease' }, registered_agents: ['test-agent'], agent_model: 'peer_v1' },
    control_plane: { progress_review: { contract_revision: contractSha } }
  });
  fs.writeFileSync(REG_PATH, JSON.stringify(reg, null, 2));
}

test.before(() => {
  originalRegistryEnv = process.env.LOOPX_REGISTRY;
  process.env.LOOPX_REGISTRY = REG_PATH;
  ensureRegistryFixture();
});

test.after(() => {
  if (originalRegistryEnv === undefined) {
    delete process.env.LOOPX_REGISTRY;
  } else {
    process.env.LOOPX_REGISTRY = originalRegistryEnv;
  }
  fs.rmSync(TEST_REG_DIR, { recursive: true, force: true });
  sandbox.cleanup();
});

function flowEnv(extra = {}) {
  return { ...sandbox.env, LOOPX_REGISTRY: REG_PATH, ...extra };
}

test('1. ADR-003: gate verify pr is retired and must be rejected', () => {
  const res = runFlow(LOOPX_FLOW, ['gate', 'verify', 'pr', 'fail-closed-hardening'], {
    cwd: PROJECT_ROOT,
    env: flowEnv(),
  });
  assert.strictEqual(res.status, 1, 'Calling retired pr gate must exit with code 1');
  assert.match(res.stderr + res.stdout, /未知守卫阶段|可选: decisions, contract/, 'Must show decisions or contract as valid stages');
});

test('2. ADR-002: Double-anchored Contract Gate: passes on matching SHA256', () => {
  const contractFile = fs.existsSync(path.join(PROJECT_ROOT, 'specs/features/fail-closed-hardening/04-contract.md'))
    ? path.join(PROJECT_ROOT, 'specs/features/fail-closed-hardening/04-contract.md')
    : path.join(PROJECT_ROOT, 'specs/archive/fail-closed-hardening/04-contract.md');
  const contractSha = crypto.createHash('sha256').update(fs.readFileSync(contractFile)).digest('hex');
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const acc = cfg.single_owner_risk_acceptance || { accepted_by: 'JustinIanAI', accepted_at: '2026-11-12T09:43:44Z' };
  const evidence = cfg.authorization_mode === 'single_owner'
    ? `authorization_mode=single_owner;contract_sha=${contractSha};spec_commit=${'b'.repeat(40)};feature=fail-closed-hardening;principal=${acc.accepted_by};risk_acceptance=${acc.accepted_by}@${acc.accepted_at}`
    : `authorization_mode=${cfg.authorization_mode};contract_sha=${contractSha};spec_commit=${'b'.repeat(40)};feature=fail-closed-hardening;principal=reviewer`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-hardening-mock-'));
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
  createFakeBin(tmpDir, 'loopx', `if [[ "$*" == *"todo list"* ]]; then cat "${todosFile}"; exit 0; fi\nexit 0`);
  try {
    const res = runFlow(LOOPX_FLOW, ['gate', 'verify', 'contract', 'fail-closed-hardening'], {
      cwd: PROJECT_ROOT,
      env: flowEnv({ PATH: `${tmpDir}:${process.env.PATH}` }),
    });
    assert.strictEqual(res.status, 0, `Matching contract SHA256 and approved marker must pass: ${res.stderr}`);
    assert.match(res.stdout, /阶段 4 契约冻结签名通过|契约双重锚定核验通过/, 'Must confirm contract gate pass');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. ADR-002: Double-anchored Contract Gate: fails closed on tampered contract SHA256', () => {
  const contractFile = fs.existsSync(path.join(PROJECT_ROOT, 'specs/features/fail-closed-hardening/04-contract.md'))
    ? path.join(PROJECT_ROOT, 'specs/features/fail-closed-hardening/04-contract.md')
    : path.join(PROJECT_ROOT, 'specs/archive/fail-closed-hardening/04-contract.md');
  const originalContent = fs.readFileSync(contractFile, 'utf8');

  try {
    fs.writeFileSync(contractFile, originalContent + "\n<!-- Tampered modification -->");

    const res = runFlow(LOOPX_FLOW, ['gate', 'verify', 'contract', 'fail-closed-hardening'], {
      cwd: PROJECT_ROOT,
      env: flowEnv(),
    });
    assert.strictEqual(res.status, 1, 'Tampered contract must fail gate check');
    assert.match(res.stderr + res.stdout, /契约已被篡改|CONTRACT_TAMPERED|指纹不一致/, 'Must alert contract tampering');
  } finally {
    fs.writeFileSync(contractFile, originalContent);
  }
});

test('4. ADR-005: package.json and environment version alignment', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.version, '1.2.2', 'package.json version must be aligned to 1.2.2');
  assert.ok(pkg.engines && pkg.engines.node, 'package.json must declare engines.node');
  assert.match(pkg.engines.node, />=22\.22\.3/, 'Node engine must require >=22.22.3');
});

test("5. ADR-002: Double-anchored Contract Gate: fails closed when contract_revision is missing in registry", () => {
  ensureRegistryFixture();
  const currentReg = fs.readFileSync(REG_PATH, "utf8");
  try {
    const reg = JSON.parse(currentReg);
    const g = reg.goals?.find(item => item.id === "fail-closed-hardening-goal" || item.goal_id === "fail-closed-hardening-goal");
    if (g && g.control_plane?.progress_review) {
      g.control_plane.progress_review.contract_revision = "";
    }
    fs.writeFileSync(REG_PATH, JSON.stringify(reg, null, 2));

    const res = runFlow(LOOPX_FLOW, ["gate", "verify", "contract", "fail-closed-hardening"], {
      cwd: PROJECT_ROOT,
      env: flowEnv(),
    });
    assert.strictEqual(res.status, 1, "Must fail gate check when contract_revision is empty in registry");
    assert.match(res.stderr + res.stdout, /MISSING_LOCKED_CONTRACT_REVISION|尚未在 LoopX 控制面锁定指纹/, "Must output missing revision error");
  } finally {
    ensureRegistryFixture();
  }
});
