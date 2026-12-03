const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-todo-sync-command-'));
const repo = path.join(sandbox, 'repo');
const bin = path.join(sandbox, 'bin');
const callsLog = path.join(sandbox, 'calls');
const allLog = path.join(sandbox, 'all-calls');
const registry = path.join(sandbox, 'registry.json');
const featureDir = path.join(repo, 'specs/features/demo');
const config = path.join(repo, 'loopx-workflow.config.json');

fs.mkdirSync(featureDir, { recursive: true });
fs.mkdirSync(bin);
assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'config', 'user.name', 'test']).status, 0);

fs.writeFileSync(config, JSON.stringify({
  schema_version: 'loopx_workflow_config_v0',
  authorization_mode: 'single_owner',
  single_owner_risk_acceptance: { accepted_by: 'JustinIanAI', accepted_at: '2026-11-12T09:43:44Z' }
}));
fs.writeFileSync(registry, JSON.stringify({ schema_version: '0.1', goals: [] }));

const FAKE = `#!/usr/bin/env bash
printf '%s\\0' "$@" >> "$TODO_SYNC_ALL_CALLS"
args=("$@")
cmd=""; sub=""; i=0
while (( i < \${#args[@]} )); do
  case "\${args[i]}" in
    --registry|--format|--runtime-root) i=\$((i+2)) ;;
    *) cmd="\${args[i]}"; sub="\${args[i+1]:-}"; break ;;
  esac
done
if [[ "$cmd" == "--version" ]]; then printf 'loopx 2.3.0\\n'; exit 0; fi
if [[ "$cmd" == "todo" ]]; then
  if [[ "$sub" == "list" ]]; then
    if [[ -n "\${TODO_SYNC_GATE_SHA:-}" ]]; then
      printf '{"todos":[{"todo_id":"todo_gate","role":"user","done":true,"task_class":"user_gate","decision_outcome":"approve","decision_scope":{"scope_key":"%s"},"evidence":"authorization_mode=single_owner;contract_sha=%s;spec_commit=abc;feature=demo;principal=JustinIanAI;risk_acceptance=JustinIanAI@2026-11-12T09:43:44Z"}],"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"}}\\n' "\${TODO_SYNC_GATE_SHA}" "\${TODO_SYNC_GATE_SHA}"
    else
      printf '{"todos":[],"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"}}\\n'
    fi
    exit 0
  fi
  case "$sub" in
    claim|complete|add|supersede)
      for a in "\${args[@]}"; do
        if [[ "$a" == "--help" || "$a" == "-h" ]]; then
          if [[ "\${TODO_SYNC_BREAK_PROBE:-0}" == "1" && "$sub" == "add" ]]; then
            printf 'usage: loopx todo add --goal-id GOAL_ID\\n'
            exit 0
          fi
          printf 'usage: loopx todo %s --goal-id --todo-id --agent-id --claimed-by --claim-operation-id --required-write-scope --task-domain --task-repository --validation-command --operation-id --task-class --decision-scope --decision-outcome --global-gate\\n' "$sub"
          exit 0
        fi
      done
      printf '%s\\0' "$@" >> "$TODO_SYNC_CALLS"
      if [[ "$sub" == "supersede" ]]; then
        printf '{"ok":true}\\n'
      else
        printf '{"ok":true,"already_exists":false,"todo_id":"todo_placeholder","schema_version":"loopx_coordination_todo_create_result_v0"}\\n'
      fi
      exit 0
      ;;
  esac
fi
printf 'unexpected fake loopx argv: %s\\n' "$*" >&2
exit 1
`;

fs.writeFileSync(path.join(bin, 'loopx'), FAKE, { mode: 0o755 });

after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const TABLE = `| Story ID | Required Write Scope | Depends On | Validation Command |
|---|---|---|---|
| Story-1 | \`lib/a.js\` | — | \`npm run lint\` |
`;

function writeContract({ status = 'FROZEN & APPROVED', table = TABLE } = {}) {
  const body = `# Contract\n\n- **Contract-Status**: ${status}\n\n## AC 矩阵\n\n| AC | Story |\n|---|---|\n| AC-1 | Story-1 |\n\n## Story 执行表\n\n${table}`;
  fs.writeFileSync(path.join(featureDir, '04-contract.md'), body);
  fs.writeFileSync(path.join(featureDir, '03-stories.md'), '# Stories\n\n## Story-1\n\nAcceptance Criteria: AC-1\n');
}

function writeRegistry(revision) {
  fs.writeFileSync(registry, JSON.stringify({
    schema_version: '0.1',
    goals: [{ id: 'demo-goal', control_plane: { progress_review: { contract_revision: revision } } }]
  }));
}

function run(args = [], extraEnv = {}) {
  fs.rmSync(callsLog, { force: true });
  fs.rmSync(allLog, { force: true });
  const contractPath = path.join(featureDir, '04-contract.md');
  const gateSha = fs.existsSync(contractPath) ? sha256(contractPath) : '';
  return spawnSync(flow, ['--registry', registry, 'todo', 'sync', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LOOPX_TMP_DIR: path.join(sandbox, 'tmp'),
      TODO_SYNC_CALLS: callsLog,
      TODO_SYNC_ALL_CALLS: allLog,
      TODO_SYNC_BREAK_PROBE: '0',
      TODO_SYNC_GATE_SHA: gateSha,
      ...extraEnv
    }
  });
}

function calls() {
  return fs.existsSync(callsLog) ? fs.readFileSync(callsLog, 'utf8').split('\0').slice(0, -1) : [];
}

test('usage 暴露 todo sync 子命令', () => {
  const r = spawnSync(flow, ['help'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /todo sync <feature>/);
});

test('缺少 feature 时非 0 且不触达 LoopX 写入', () => {
  const r = run([]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /feature/);
  assert.deepEqual(calls(), []);
});

test('未知参数非 0', () => {
  writeContract();
  writeRegistry(sha256(path.join(featureDir, '04-contract.md')));
  const r = run(['demo', '--bogus']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--bogus/);
  assert.deepEqual(calls(), []);
});

test('无契约文件时非 0', () => {
  fs.rmSync(path.join(featureDir, '04-contract.md'), { force: true });
  writeRegistry('deadbeef');
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /契约文件/);
  assert.deepEqual(calls(), []);
});

test('契约未冻结时非 0 指引 approve contract，且零 todo add', () => {
  writeContract({ status: 'DRAFT (Pending Approval)' });
  writeRegistry(sha256(path.join(featureDir, '04-contract.md')));
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /未冻结|approve contract/);
  assert.deepEqual(calls(), []);
});

test('控制面锁定指纹不一致时非 0，且零 todo add', () => {
  writeContract();
  writeRegistry('0'.repeat(64));
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.deepEqual(calls(), []);
});

test('todo 能力探针不通过时非 0，且零 todo add', () => {
  writeContract();
  writeRegistry(sha256(path.join(featureDir, '04-contract.md')));
  const r = run(['demo'], { TODO_SYNC_BREAK_PROBE: '1' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(calls(), []);
});

test('已冻结且指纹一致时 --dry-run 通过且只做原生判重（零写入）', () => {
  writeContract();
  writeRegistry(sha256(path.join(featureDir, '04-contract.md')));
  const r = run(['demo', '--dry-run']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /dry-run/i);
  assert.match(r.stdout, /Story-1/);
  const tokens = calls();
  assert.ok(tokens.length > 0, 'dry-run 必须向 LoopX 询问既有 Todo');
  assert.ok(tokens.includes('--dry-run'), '必须透传 todo add --dry-run');
  assert.ok(!tokens.includes('supersede'));
});
