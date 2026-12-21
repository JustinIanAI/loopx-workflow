'use strict';

/**
 * Shared hermetic Git/CLI fixture for S0 pre-S1 contract-binding regressions.
 * Builds a strict opt-in feature (exact marker + seven slice anchors), records
 * Gate1 trusted metadata in `.loopx/state/`, publishes the persistent freeze
 * ref/tag to a bare remote, then simulates `gh pr merge --squash --delete-branch`
 * and (optionally) a networkless fresh clone through `git clone --no-local`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { copyWorkflowRuntime } = require('../../helpers/copy-workflow-runtime');
const { createFakeBin, runFlow } = require('../../helpers/fake-adapters');
const { HELP_PRELUDE } = require('../../helpers/capability-stub');

const PROJECT_ROOT = path.resolve(__dirname, '../../../..');
const SOURCE_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const STRICT_MARKER = '<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->';
const FEATURE = 'thin-shell-capability-adapter';
const GOAL = 'thin-shell-capability-adapter-goal';

const SLICE_SCOPES = {
  S0: '`lib/contract-binding.js`, `lib/write-scope-guard.js`, `lib/workflows/pr.js`, `lib/workflows/pre-review-check.js`, `lib/workflows/todo.js`, `lib/workflows/check.js`, `lib/workflows/review.js`, `slimming-baseline.json`, `tests/unit/thin-shell/s0/**`',
  S1: '`lib/paths.js`, `lib/paths.sh`, `lib/workflows/runtime.js`, `slimming-baseline.json`, `tests/unit/thin-shell/s1/**`',
  S2: '`lib/adapters/loopx.js`, `lib/capability-probe.js`, `lib/negotiation/**`, `lib/workflows/doctor.js`, `slimming-baseline.json`, `tests/unit/thin-shell/s2/**`',
  S3: '`lib/governance/**`, `lib/write-scope-guard.js`, `lib/workflows/pre-review-check.js`, `scripts/lint-runner.js`, `slimming-baseline.json`, `tests/unit/thin-shell/s3/**`, `tests/unit/write-scope-guard.test.js`',
  S4: '`lib/workflows/review.js`, `lib/workflows/pr.js`, `lib/review/**`, `tests/unit/review-*.test.js`, `tests/unit/thin-shell/s4/**`, `slimming-baseline.json`',
  S5: '`lib/workflows/check.js`, `lib/workflows/gate-cache.js`, `tests/unit/check-gate-receipt-refresh.test.js`, `tests/unit/thin-shell/s5/**`, `slimming-baseline.json`',
  S6: '`specs/features/thin-shell-capability-adapter/05-evidence.md`, `package.json`, `slimming-baseline.json`, `tests/unit/thin-shell/s6/**`',
};

const MAIN_SCOPES = [
  '`docs/prd/loopx-workflow.md`',
  '`docs/design/loopx-workflow-design.md`',
  '`docs/adr/ADR-003*8-thin-shell-capability-adapter.md`',
  '`specs/features/thin-shell-capability-adapter/00-INDEX.md`',
].join(', ');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function write(dir, rel, content) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function git(dir, args, opts = {}) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}

function gitStatus(dir, args) {
  try { return { status: 0, stdout: git(dir, args), stderr: '' }; } catch (err) {
    return { status: typeof err.status === 'number' ? err.status : 1, stdout: String(err.stdout || ''), stderr: String(err.stderr || '') };
  }
}

function mainContract(feature = FEATURE, opts = {}) {
  const marker = opts.marker === undefined ? STRICT_MARKER : opts.marker;
  return [
    `# Contract: ${feature}`,
    '',
    ...(marker ? [marker] : []),
    '- **Contract-Status**: FROZEN & APPROVED',
    `- **LoopX Goal**: \`${opts.goal || `${feature}-goal`}\``,
    '- **Scope**: 契约绑定与薄壳能力适配测试夹具',
    '- **AC**: AC-1 契约绑定可验证',
    `- **Allowed Write Scope**: ${opts.scopes || MAIN_SCOPES}`,
    '- **Verification Plan**: npm run test',
    '- **依赖顺序**: 无',
    '- **引用**: REQ-FEATURE-MULTI-PR-1, ADR-0038',
    '',
    '## AC 矩阵',
    '| AC | 断言 |',
    '|---|---|',
    '| AC-1 | strict selector 校验冻结摘要 |',
    '',
  ].join('\n');
}

function sliceContract(feature, sliceId, opts = {}) {
  const scopes = opts.scopes !== undefined ? opts.scopes : SLICE_SCOPES[sliceId];
  return [
    `# Slice Anchor: ${feature} / ${sliceId}`,
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    `- **LoopX Goal**: \`${feature}-goal\``,
    ...(scopes === null ? [] : [`- **Allowed Write Scope**: ${scopes}`]),
    '- **Verification Plan**: npm run test',
    '',
    `## AC-${sliceId}-ANCHOR`,
    `| AC | 断言 |`,
    '|---|---|',
    `| AC-${sliceId}-ANCHOR | 仅授权 ${sliceId} 精确范围 |`,
    '',
  ].join('\n');
}

function writeProtectedFiles(dir, feature, opts = {}) {
  write(dir, `specs/features/${feature}/00-INDEX.md`, `# Index\n\n- **Current Status**: \`Frozen\`\n`);
  write(dir, `specs/features/${feature}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
  write(dir, `specs/features/${feature}/02-prd.md`, '# PRD\n\n- FR-7 契约绑定\n');
  write(dir, `specs/features/${feature}/03-stories.md`, '# Stories\n\n- S0 契约绑定预置\n');
  const contract = mainContract(feature, opts);
  write(dir, `specs/features/${feature}/04-contract.md`, contract);
  write(dir, `specs/features/${feature}/05-evidence.md`, '# Evidence\n\n- R9 selector pending\n');
  const anchors = {};
  for (const id of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    const custom = opts.anchors && Object.prototype.hasOwnProperty.call(opts.anchors, id) ? opts.anchors[id] : {};
    if (custom === null) continue;
    const raw = typeof custom === 'string' ? custom : sliceContract(feature, id, custom);
    write(dir, `specs/features/${feature}/slices/${id}-contract.md`, raw);
    anchors[id] = raw;
  }
  return { contract, anchors };
}

function computeDigests(dir, feature) {
  const paths = [`specs/features/${feature}/04-contract.md`, ...['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map((id) => `specs/features/${feature}/slices/${id}-contract.md`)];
  const out = {};
  for (const rel of paths) {
    const abs = path.join(dir, rel);
    if (fs.existsSync(abs)) out[rel] = sha256(fs.readFileSync(abs));
  }
  return out;
}

function freezeRecord(feature, P, digests) {
  return {
    schema_version: 'loopx_gate1_freeze_record_v0',
    feature,
    approved_base_revision: P,
    frozen_anchor_digests: digests,
    freeze_ref: `refs/loopx/contract-freezes/${feature}/${P}`,
  };
}

function writeFreezeRecord(dir, feature, P, digests, opts = {}) {
  const record = opts.record || freezeRecord(feature, P, digests);
  const rel = opts.rel || `.loopx/state/gate1-freeze-${feature}.json`;
  write(dir, rel, JSON.stringify(record, null, 2) + '\n');
  return path.join(dir, rel);
}

function writeRegistry(dir, feature, contractSha, opts = {}) {
  const goal = opts.goal || `${feature}-goal`;
  const registry = {
    schema_version: '0.1',
    goals: [{
      id: goal,
      display_name: `Fixture Goal ${goal}`,
      status: 'active',
      role: 'primary',
      repo: dir,
      state_file: `.loopx/goals/${goal}/ACTIVE_GOAL_STATE.md`,
      authority_sources: [],
      coordination: {
        write_scope: [],
        storage_target: { schema_version: 'loopx_new_goal_storage_target_v1', provider: 'sqlite', handoff_mode: 'hard_lease' },
        registered_agents: ['sandbox-agent'],
        agent_model: 'peer_v1',
      },
      control_plane: { progress_review: { contract_revision: contractSha } },
    }],
  };
  write(dir, '.loopx/registry.json', JSON.stringify(registry, null, 2));
}

function makeBaseRepo(prefix = 's0-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  copyWorkflowRuntime(PROJECT_ROOT, dir);
  write(dir, 'README.md', '# S0 fixture\n');
  write(dir, '.gitignore', '.loopx/\n.mockbin/\n.home/\nnode_modules/\n');
  write(dir, 'loopx-workflow.config.json', JSON.stringify({ schema_version: 'loopx_workflow_config_v0', authorization_mode: 'independent' }, null, 2) + '\n');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 's0@example.com']);
  git(dir, ['config', 'user.name', 's0']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  const bare = `${dir}.git`;
  git(dir, ['init', '-q', '--bare', bare]);
  git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(dir, ['remote', 'add', 'origin', bare]);
  git(dir, ['push', '-q', '-u', 'origin', 'main']);
  return { dir, bare };
}

/**
 * Create a strict feature commit P on a spec PR branch, publish the persistent
 * freeze ref (or annotated tag), squash-merge to main S, and delete the branch.
 */
function makeStrictWorld(opts = {}) {
  const feature = opts.feature || FEATURE;
  const { dir, bare } = opts.dir ? { dir: opts.dir, bare: opts.bare } : makeBaseRepo(opts.prefix || 's0-strict-');
  const specBranch = `feature/${feature}/phase0-contract-capsule`;
  git(dir, ['checkout', '-qb', specBranch]);
  writeProtectedFiles(dir, feature, opts);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'docs: spec anchor P']);
  const P = git(dir, ['rev-parse', 'HEAD']);
  const digests = computeDigests(dir, feature);
  const contractSha = digests[`specs/features/${feature}/04-contract.md`];
  const contract = fs.readFileSync(path.join(dir, `specs/features/${feature}/04-contract.md`), 'utf8');
  const freezeMode = opts.persist === 'none' ? 'none' : (opts.persist === 'tag' ? 'tag' : (opts.persist === 'branchOnly' ? 'branchOnly' : 'primary'));
  const primaryRef = `refs/loopx/contract-freezes/${feature}/${P}`;
  const tagName = `loopx-contract-freezes/${feature}/${P}`;
  if (freezeMode === 'primary' && !opts.skipPublish) {
    git(dir, ['push', '-q', 'origin', `${P}:${primaryRef}`]);
  } else if (freezeMode === 'tag' && !opts.skipPublish) {
    git(dir, ['tag', '-a', '-m', 'Gate1 contract freeze', tagName, P]);
    git(dir, ['push', '-q', 'origin', `refs/tags/${tagName}`]);
  } else if (freezeMode === 'branchOnly' && !opts.skipPublish) {
    git(dir, ['push', '-q', 'origin', `${specBranch}:refs/heads/${specBranch}`]);
  }
  // Simulate gh pr merge --squash --delete-branch: main gets a brand-new squash
  // commit S (P is NOT an ancestor of S), then the PR branch is deleted.
  git(dir, ['checkout', '-q', 'main']);
  const protectedFiles = [
    `specs/features/${feature}/00-INDEX.md`,
    `specs/features/${feature}/01-decisions.md`,
    `specs/features/${feature}/02-prd.md`,
    `specs/features/${feature}/03-stories.md`,
    `specs/features/${feature}/04-contract.md`,
    `specs/features/${feature}/05-evidence.md`,
    ...['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map((id) => `specs/features/${feature}/slices/${id}-contract.md`),
  ];
  for (const rel of protectedFiles) {
    const src = gitStatus(dir, ['show', `${P}:${rel}`]);
    if (src.status === 0 && src.stdout !== undefined) {
      const bytes = execFileSync('git', ['show', `${P}:${rel}`], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
      write(dir, rel, bytes);
    }
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'feat: squash merge spec anchor PR']);
  const S = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['push', '-q', 'origin', 'main']);
  git(dir, ['branch', '-D', specBranch]);
  try { git(dir, ['push', '-q', 'origin', '--delete', specBranch]); } catch (_) {}
  if (opts.cleanupLocalObject) {
    // A true fresh clone path is exercised separately; this option only helps
    // local negative fixtures that want P unreachable in the work repo.
    gitStatus(dir, ['reflog', 'expire', '--expire=now', '--all']);
    gitStatus(dir, ['gc', '--prune=now', '--quiet']);
  }
  return { dir, bare, feature, goal: opts.goal || `${feature}-goal`, P, S, digests, contractSha, contract, specBranch, primaryRef, tagName, freezeMode };
}

function cloneFresh(world, opts = {}) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), opts.prefix || 's0-fresh-'));
  fs.rmSync(target, { recursive: true, force: true });
  // --no-local forces upload-pack transport (never local hardlinks/shared objects).
  git(path.dirname(target), ['clone', '-q', '--no-local', '--branch', 'main', world.bare, target]);
  git(target, ['config', 'user.email', 's0@example.com']);
  git(target, ['config', 'user.name', 's0']);
  writeFreezeRecord(target, world.feature, world.P, world.digests);
  writeRegistry(target, world.feature, world.contractSha, { goal: world.goal });
  return target;
}

function makeBranch(dir, branch) {
  git(dir, ['checkout', '-qb', branch]);
}

function commitFile(dir, rel, content, message = 'feat: slice work') {
  write(dir, rel, content);
  git(dir, ['add', '--', rel]);
  git(dir, ['commit', '-qm', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

function makeMocks(dir, opts = {}) {
  const cfg = opts.config || null;
  const feature = opts.feature || FEATURE;
  const goal = opts.goal || `${feature}-goal`;
  const contractSha = opts.contractSha || '';
  const specCommit = opts.specCommit || 'b'.repeat(40);
  const evidence = opts.evidence || `authorization_mode=independent;contract_sha=${contractSha};spec_commit=${specCommit};feature=${feature};principal=reviewer`;
  const todos = JSON.stringify({
    ok: true,
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
    todos: [{
      task_class: 'user_gate', decision_outcome: 'approve',
      decision_scope: { scope_key: contractSha }, superseded_by: null, evidence,
    }],
  });
  const todoObj = {
    todo_id: opts.todoId || 'todo_s1',
    role: 'agent',
    done: false,
    claimed_by: 'sandbox-agent',
    status: 'open',
    text: '[P1] implement slice work',
    required_write_scopes: opts.todoScopes || ['lib/paths.js', 'tests/unit/thin-shell/s1/**'],
  };
  const todoList = JSON.stringify({
    ok: true,
    goal_id: goal,
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
    todos: [todoObj],
    todo: todoObj,
  });
  const log = path.join(dir, '.loopx/loopx-calls.log');
  const loopxBody = `${HELP_PRELUDE}
echo "$*" >> ${JSON.stringify(log)}
if [[ "$*" == *"change-quality prepare"* ]]; then
  printf '%s' '{"schema_version":"change_quality_prepare_packet_v2","ok":true,"status":"enabled"}'
  exit 0
fi
if [[ "$*" == *"change-quality verify"* ]]; then
  printf '%s' '{"schema_version":"change_quality_receipt_verification_v2","ok":true,"status":"enabled","enforcement_applied":true,"goal_id":"${goal}"}'
  exit 0
fi
if [[ "$*" == *"todo list"* && "$*" == *"--role user"* ]]; then
  printf '%s\\n' '${todos}'
  exit 0
fi
if [[ "$*" == *"todo list"* ]]; then
  printf '%s\\n' '${todoList}'
  exit 0
fi
if [[ "$*" == *"task-lease inspect"* ]]; then
  printf '%s\\n' '{"schema_version":"task_lease_v0","ok":true,"active":true,"handoff_mode":"hard_lease","lease":{"status":"active","owner":"sandbox-agent","expires_at":"2099-01-01T00:00:00Z"}}'
  exit 0
fi
if [[ "$*" == *"agent-directory"* ]]; then
  printf '%s\\n' '{"ok":true,"schema_version":"peer_agent_directory_v0","registered_agent_count":1,"rows":[{"agent_id":"sandbox-agent","registered":true}],"next_cursor":null}'
  exit 0
fi
if [[ "$*" == *"todo claim"* ]]; then
  printf '%s\\n' '{"ok":true,"claim_operation_id":"claim-op-1","handoff_mode":"hard_lease","schema_version":"loopx_coordination_todo_claim_result_v0"}'
  exit 0
fi
if [[ "$*" == *"todo complete"* ]]; then
  printf '%s\\n' '{"ok":true,"completed":true,"status":"done","schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'
  exit 0
fi
printf '%s' '{"ok":true,"schema_version":"loopx_projection_envelope_v0"}'
exit 0
`;
  createFakeBin(path.join(dir, '.mockbin'), 'loopx', loopxBody);
  const npmLog = path.join(dir, '.loopx/npm-calls.log');
  createFakeBin(path.join(dir, '.mockbin'), 'npm', `echo "$*" >> ${JSON.stringify(npmLog)}\nexit 0\n`);
  const capture = opts.capturePrBody ? `cat > ${JSON.stringify(opts.capturePrBody)}; ` : '';
  const ghBody = opts.ghBody || `
if [[ "$1" == "pr" && "$2" == "list" ]]; then echo '[]'; exit 0; fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then ${capture}echo "https://example.test/pr/1"; exit 0; fi
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi
if [[ "$1" == "api" && "$2" == "user" ]]; then echo "executor"; exit 0; fi
exit 0
`;
  createFakeBin(path.join(dir, '.mockbin'), 'gh', ghBody);
  return { log, npmLog };
}

function run(dir, args, envExtra = {}) {
  return runFlow(SOURCE_FLOW, args, {
    cwd: dir,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      PATH: path.join(dir, '.mockbin') + ':' + (process.env.PATH || ''),
      HOME: path.join(dir, '.home'),
      LOOPX_REGISTRY: path.join(dir, '.loopx/registry.json'),
      LOOPX_MOCK_LOG: path.join(dir, '.loopx/loopx-calls.log'),
      LOOPX_CHECK_CLI_SURFACE: '0',
      ...envExtra,
    },
  });
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  try { fs.rmSync(`${dir}.git`, { recursive: true, force: true }); } catch (_) {}
}

module.exports = {
  PROJECT_ROOT, FEATURE, GOAL, STRICT_MARKER, SLICE_SCOPES, MAIN_SCOPES,
  sha256, write, git, gitStatus, mainContract, sliceContract, writeProtectedFiles,
  computeDigests, freezeRecord, writeFreezeRecord, writeRegistry,
  makeBaseRepo, makeStrictWorld, cloneFresh, makeBranch, commitFile, makeMocks, run, cleanup,
};
