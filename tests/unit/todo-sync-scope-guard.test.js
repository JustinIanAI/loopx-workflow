const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { matchScopes } = require('../../lib/todo-sync.js');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-todo-scope-'));
const repo = path.join(sandbox, 'repo');
const bin = path.join(sandbox, 'bin');
const callsLog = path.join(sandbox, 'calls');
const registry = path.join(sandbox, 'registry.json');
const tmpDir = path.join(sandbox, 'tmp');
const featureDir = path.join(repo, 'specs/features/demo');
const config = path.join(repo, 'loopx-workflow.config.json');

fs.mkdirSync(featureDir, { recursive: true });
fs.mkdirSync(bin);
fs.mkdirSync(tmpDir, { recursive: true });
function git(args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
git(['config', 'user.email', 'test@example.com']);
git(['config', 'user.name', 'test']);
git(['remote', 'add', 'origin', 'git@github.com:acme/demo.git']);

fs.writeFileSync(config, JSON.stringify({
  schema_version: 'loopx_workflow_config_v0',
  authorization_mode: 'single_owner',
  single_owner_risk_acceptance: { accepted_by: 'JustinIanAI', accepted_at: '2026-11-12T09:43:44Z' }
}));
fs.writeFileSync(registry, JSON.stringify({ schema_version: '0.1', goals: [{ id: 'demo-goal', control_plane: { progress_review: { contract_revision: 'x' } } }] }));
fs.writeFileSync(path.join(repo, '.gitignore'), '.loopx/\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'fixture']);

const FAKE = `#!/usr/bin/env bash
args=("$@")
cmd=""; sub=""; i=0
while (( i < \${#args[@]} )); do
  case "\${args[i]}" in
    --registry|--format|--runtime-root) i=\$((i+2)) ;;
    *) cmd="\${args[i]}"; sub="\${args[i+1]:-}"; break ;;
  esac
done
if [[ "$cmd" == "--version" ]]; then printf 'loopx 2.3.0\\n'; exit 0; fi
if [[ "$cmd" == "agent-directory" ]]; then printf '{"ok":true,"schema_version":"peer_agent_directory_v0","agents":[{"agent_id":"loopx-flow-agent"}],"registered_agent_count":1}\\n'; exit 0; fi
if [[ "$cmd" == "change-quality" ]]; then
  printf 'usage: loopx change-quality {prepare,record,verify} --goal-id --base-ref --result-json --execute\n'
  exit 0
fi
if [[ "$cmd" == "task-lease" ]]; then printf '{"ok":true,"schema_version":"task_lease_v0","active":true,"lease":{"status":"active","owner":"loopx-flow-agent","idempotency_key":"k","version":1}}\\n'; exit 0; fi
if [[ "$cmd" == "todo" ]]; then
  if [[ "$sub" == "list" ]]; then
    if [[ -n "\${SCOPE_LIST_FILE:-}" ]]; then cat "\${SCOPE_LIST_FILE}"; exit 0; fi
    printf '{"ok":true,"goal_id":"demo-goal","todos":[{"todo_id":"todo_scope","role":"agent","done":false,"claimed_by":"loopx-flow-agent","status":"open","text":"[P1] [wf-sync:demo] Story-1","required_write_scopes":["bin/x"]}],"todo":{"todo_id":"todo_scope","role":"agent","done":false,"claimed_by":"loopx-flow-agent","status":"open","text":"[P1] [wf-sync:demo] Story-1","required_write_scopes":["bin/x"]},"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"}}\\n'
    exit 0
  fi
  case "$sub" in
    claim|complete|add|supersede)
      for a in "\${args[@]}"; do
        if [[ "$a" == "--help" || "$a" == "-h" ]]; then
          printf 'usage: loopx todo %s --goal-id --todo-id --agent-id --claimed-by --claim-operation-id --required-write-scope --task-domain --task-repository --validation-command --operation-id --task-class --decision-scope --decision-outcome --global-gate --reason --successor-todo-id\\n' "$sub"
          exit 0
        fi
      done
      line=""
      for a in "\${args[@]}"; do line+="$a|"; done
      printf '%s\\n' "$line" >> "$SCOPE_CALLS"
      if [[ "$sub" == "complete" ]]; then
        printf '{"ok":true,"completed":true,"status":"done","todo_id":"todo_scope","schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0","terminal_decision":{"outcome":"apply","schema_version":"x"}}\\n'
      elif [[ "$sub" == "claim" ]]; then
        printf '{"ok":true,"claim_operation_id":"op","handoff_mode":"hard_lease","schema_version":"loopx_coordination_todo_claim_result_v0"}\\n'
      else
        printf '{"ok":true,"already_exists":false,"schema_version":"loopx_coordination_todo_create_result_v0"}\\n'
      fi
      exit 0
      ;;
  esac
fi
printf 'unexpected fake loopx: %s\\n' "$*" >&2
exit 1
`;
fs.writeFileSync(path.join(bin, 'loopx'), FAKE, { mode: 0o755 });

after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

function writeCache(baseline) {
  const dir = path.join(tmpDir, 'claims');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'demo-goal--todo_scope.json'), JSON.stringify({
    schema_version: 'loopx_flow_claim_cache_v0',
    claim_operation_id: 'op',
    goal_id: 'demo-goal',
    todo_id: 'todo_scope',
    agent_id: 'loopx-flow-agent',
    registry_path: registry,
    handoff_mode: 'hard_lease',
    baseline_head: baseline,
    created_at: new Date().toISOString()
  }));
}

function run(args, extraEnv = {}) {
  fs.rmSync(callsLog, { force: true });
  return spawnSync(flow, ['--registry', registry, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOOPX_TMP_DIR: tmpDir, SCOPE_CALLS: callsLog, ...extraEnv }
  });
}

function completeCalls() {
  if (!fs.existsSync(callsLog)) return [];
  return fs.readFileSync(callsLog, 'utf8').split('\n').filter(Boolean)
    .map((line) => line.split('|').slice(0, -1))
    .filter((a) => { const i = a.indexOf('todo'); return i >= 0 && a[i + 1] === 'complete'; });
}

function commit(file, body) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), body);
  git(['add', file]);
  git(['commit', '-q', '-m', `add ${file}`]);
  return git(['rev-parse', 'HEAD']);
}

test('matchScopes 支持精确路径与 ** glob', () => {
  assert.deepEqual(matchScopes(['bin/x', 'skills/a/b.md'], ['bin/x', 'skills/**']), { ok: true, violations: [] });
  assert.deepEqual(matchScopes(['docs/leak.md'], ['bin/x']), { ok: false, violations: ['docs/leak.md'] });
});

test('todo done 越出单任务写范围时非 0 且不调用 todo complete', () => {
  const base = commit('bin/x', 'v1');
  writeCache(base);
  commit('docs/leak.md', 'oops');
  const r = run(['todo', 'done', 'todo_scope', '--goal-id', 'demo-goal', '--agent-id', 'loopx-flow-agent', '--claim-operation-id', 'op']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /越出|越界/);
  assert.deepEqual(completeCalls(), []);
});

test('todo done 在范围内时放行并调用 todo complete', () => {
  const base = git(['rev-parse', 'HEAD']);
  writeCache(base);
  commit('bin/x', 'v2');
  const r = run(['todo', 'done', 'todo_scope', '--goal-id', 'demo-goal', '--agent-id', 'loopx-flow-agent', '--claim-operation-id', 'op']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(completeCalls().length, 1);
});

test('agent Todo 缺少 required_write_scopes 时 fail-closed（不得 fail-open）', () => {
  const base = git(['rev-parse', 'HEAD']);
  writeCache(base);
  commit('bin/x', 'v4');
  const listFile = path.join(sandbox, 'empty-scope-list.json');
  fs.writeFileSync(listFile, JSON.stringify({
    ok: true,
    todos: [{ todo_id: 'todo_scope', role: 'agent', done: false, status: 'open', text: '[P1] [wf-sync:demo] Story-1', required_write_scopes: [] }],
    todo: { todo_id: 'todo_scope', role: 'agent', done: false, status: 'open', text: '[P1] [wf-sync:demo] Story-1', required_write_scopes: [] },
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }
  }));
  const r = run(['todo', 'done', 'todo_scope', '--goal-id', 'demo-goal', '--agent-id', 'loopx-flow-agent', '--claim-operation-id', 'op'], { SCOPE_LIST_FILE: listFile });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /required_write_scopes|fail-open/);
  assert.deepEqual(completeCalls(), []);
});

function writeCapsule() {
  const table = [
    '| Story ID | Required Write Scope | Depends On | Validation Command |',
    '|---|---|---|---|',
    '| Story-1 | `bin/x` | — | `npm run lint` |',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(featureDir, '04-contract.md'),
    `# Contract\n\n- **Contract-Status**: FROZEN & APPROVED\n\n## AC 矩阵\n\n| AC | Story |\n|---|---|\n| AC-1 | Story-1 |\n\n## Story 执行表\n\n${table}`);
  fs.writeFileSync(path.join(featureDir, '03-stories.md'), '# Stories\n\n## Story-1\n\nAcceptance Criteria: AC-1\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'capsule']);
}

test('未变更契约时产品 PRD 改动视为越界', () => {
  writeCapsule();
  const base = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', base]);
  commit('docs/prd/loopx-workflow.md', '# changed');
  const r = run(['check', 'demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /越出/);
});

test('claim 凭证缺少 baseline_head 时 fail-closed 并给出重认领指引', () => {
  const base = git(['rev-parse', 'HEAD']);
  writeCache(null);
  commit('bin/x', 'v3');
  const r = run(['todo', 'done', 'todo_scope', '--goal-id', 'demo-goal', '--agent-id', 'loopx-flow-agent', '--claim-operation-id', 'op']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /baseline_head|todo claim/);
  assert.deepEqual(completeCalls(), []);
  fs.writeFileSync(path.join(tmpDir, 'claims', 'demo-goal--todo_scope.json'), JSON.stringify({ baseline_head: base }));
});

test('check 对越出允许范围的已提交 diff 在四门禁前 fail-closed', () => {
  const base = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', base]);
  commit('docs/leak2.md', 'leak');
  const r = run(['check', 'demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /越出/);
});


// 真实 CLI 证据（评审 F1）：确认 `loopx todo list` 确实投影 required_write_scopes。
// 本机无 loopx 或该 Goal 不存在时跳过（CI 不安装 loopx），不伪造通过。
test('真实 loopx 2.3.x todo list 投影 required_write_scopes', (t) => {
  const probe = spawnSync('loopx', ['--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('loopx CLI 不可用');
    return;
  }
  const r = spawnSync('loopx', ['--format', 'json', 'todo', 'list', '--goal-id', 'todo-sync-write-scope-goal'], { encoding: 'utf8' });
  if (r.status !== 0) {
    t.skip('todo-sync-write-scope-goal 不在本机 registry');
    return;
  }
  let payload;
  try {
    payload = JSON.parse(r.stdout);
  } catch (err) {
    assert.fail(`todo list 返回非 JSON: ${err.message}`);
  }
  const synced = (payload.todos || []).filter((todo) => /\[wf-sync:/.test(String(todo.text || '')));
  assert.ok(synced.length > 0, '应存在 wf-sync 注入的 Todo');
  const projected = synced.find((todo) => Array.isArray(todo.required_write_scopes) && todo.required_write_scopes.length > 0);
  assert.ok(projected, 'todo list 必须投影非空 required_write_scopes');
});
