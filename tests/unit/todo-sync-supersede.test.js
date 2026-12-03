const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { todoIdFor, operationId } = require('../../lib/todo-sync.js');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-todo-sync-supersede-'));
const repo = path.join(sandbox, 'repo');
const bin = path.join(sandbox, 'bin');
const callsLog = path.join(sandbox, 'calls');
const registry = path.join(sandbox, 'registry.json');
const listFile = path.join(sandbox, 'list.json');
const featureDir = path.join(repo, 'specs/features/demo');
const config = path.join(repo, 'loopx-workflow.config.json');

fs.mkdirSync(featureDir, { recursive: true });
fs.mkdirSync(bin);
assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'config', 'user.name', 'test']).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:acme/demo.git']).status, 0);

fs.writeFileSync(config, JSON.stringify({
  schema_version: 'loopx_workflow_config_v0',
  authorization_mode: 'single_owner',
  single_owner_risk_acceptance: { accepted_by: 'JustinIanAI', accepted_at: '2026-11-12T09:43:44Z' }
}));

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
if [[ "$cmd" == "task-lease" ]]; then
  printf '{"ok":true,"schema_version":"task_lease_v0","active":true,"lease":{"idempotency_key":"lease-key","version":1,"owner":"loopx-flow-agent"}}\n'
  exit 0
fi
if [[ "$cmd" == "todo" ]]; then
  if [[ "$sub" == "list" ]]; then
    cat "\${TODO_SYNC_LIST_FILE}"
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
      printf '%s\\n' "$line" >> "$TODO_SYNC_CALLS"
      if [[ "$sub" == "supersede" ]]; then
        if [[ "\${TODO_SYNC_SUPERSEDE_EXIT:-0}" != "0" ]]; then
          printf 'supersede refused\\n' >&2
          exit "\${TODO_SYNC_SUPERSEDE_EXIT}"
        fi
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

function writeFeature() {
  const table = [
    '| Story ID | Required Write Scope | Depends On | Validation Command |',
    '|---|---|---|---|',
    '| Story-1 | `lib/a.js` | — | `npm run lint` |',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(featureDir, '04-contract.md'),
    `# Contract\n\n- **Contract-Status**: FROZEN & APPROVED\n\n## AC 矩阵\n\n| AC | Story |\n|---|---|\n| AC-1 | Story-1 |\n\n## Story 执行表\n\n${table}`);
  fs.writeFileSync(path.join(featureDir, '03-stories.md'), '# Stories\n\n## Story-1\n\nAcceptance Criteria: AC-1\n');
  const digest = sha256(path.join(featureDir, '04-contract.md'));
  fs.writeFileSync(registry, JSON.stringify({
    schema_version: '0.1',
    goals: [{ id: 'demo-goal', control_plane: { progress_review: { contract_revision: digest } } }]
  }));
  return digest;
}

function writeList(existing) {
  const digest = sha256(path.join(featureDir, '04-contract.md'));
  fs.writeFileSync(listFile, JSON.stringify({
    todos: [
      {
        todo_id: 'todo_gate', role: 'user', done: true, task_class: 'user_gate',
        decision_outcome: 'approve', decision_scope: { scope_key: digest },
        evidence: `authorization_mode=single_owner;contract_sha=${digest};spec_commit=abc;feature=demo;principal=JustinIanAI;risk_acceptance=JustinIanAI@2026-11-12T09:43:44Z`
      },
      ...existing
    ],
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }
  }));
}

function run(args, env = {}) {
  fs.rmSync(callsLog, { force: true });
  return spawnSync(flow, ['--registry', registry, 'todo', 'sync', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LOOPX_TMP_DIR: path.join(sandbox, 'tmp'),
      TODO_SYNC_CALLS: callsLog,
      TODO_SYNC_LIST_FILE: listFile,
      TODO_SYNC_SUPERSEDE_EXIT: '0',
      ...env
    }
  });
}

function sequence() {
  if (!fs.existsSync(callsLog)) return [];
  return fs.readFileSync(callsLog, 'utf8').split('\n').filter(Boolean)
    .map((line) => line.split('|').slice(0, -1))
    .map((args) => args[args.indexOf('todo') + 1]);
}

function calls(sub) {
  if (!fs.existsSync(callsLog)) return [];
  return fs.readFileSync(callsLog, 'utf8').split('\n').filter(Boolean)
    .map((line) => line.split('|').slice(0, -1))
    .filter((args) => {
      const i = args.indexOf('todo');
      return i >= 0 && args[i + 1] === sub;
    });
}

test('合同漂移未显式 supersede 时非 0，列出旧 tid 且零写入', () => {
  writeFeature();
  writeList([{ todo_id: 'todo_old', role: 'agent', done: false, text: '[P1] [wf-sync:demo] Story-1' }]);
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /todo_old/);
  assert.deepEqual(calls('add'), []);
  assert.deepEqual(calls('supersede'), []);
});

test('显式 --supersede 走原生 todo supersede 并绑定 successor', () => {
  const digest = writeFeature();
  writeList([{ todo_id: 'todo_old', role: 'agent', done: false, text: '[P1] [wf-sync:demo] Story-1' }]);
  const r = run(['demo', '--supersede', 'todo_old']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);

  const supersede = calls('supersede');
  assert.equal(supersede.length, 1);
  const args = supersede[0];
  assert.equal(args[args.indexOf('--todo-id') + 1], 'todo_old');
  assert.equal(args[args.indexOf('--agent-id') + 1], 'loopx-flow-agent');
  assert.equal(args[args.indexOf('--task-lease-idempotency-key') + 1], 'lease-key');
  assert.equal(args[args.indexOf('--task-lease-expected-version') + 1], '1');
  const expectedSuccessor = todoIdFor(operationId('demo', digest.slice(0, 12), 'Story-1'));
  assert.equal(args[args.indexOf('--reason') + 1], `wf-sync-drift successor=${expectedSuccessor}`);
  assert.equal(args.includes('--successor-todo-id'), false);
  assert.equal(calls('add').length, 1);
  const seq = sequence();
  assert.ok(seq.indexOf('supersede') < seq.indexOf('add'), `必须先 supersede 旧 Todo 再注入新 Todo：${seq.join(',')}`);
});

test('--supersede 指向非漂移 Todo 时非 0 且零写入', () => {
  writeFeature();
  writeList([{ todo_id: 'todo_old', role: 'agent', done: false, text: '[P1] [wf-sync:demo] Story-1' }]);
  const r = run(['demo', '--supersede', 'todo_unrelated']);
  assert.notEqual(r.status, 0);
  assert.deepEqual(calls('supersede'), []);
  assert.deepEqual(calls('add'), []);
});

test('已 done 的旧 Todo 保留，不触发漂移', () => {
  writeFeature();
  writeList([{ todo_id: 'todo_old', role: 'agent', done: true, text: '[P1] [wf-sync:demo] Story-1' }]);
  const r = run(['demo']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.deepEqual(calls('supersede'), []);
  assert.equal(calls('add').length, 1);
});

test('--dry-run 遇漂移只 WARN 且零写入', () => {
  writeFeature();
  writeList([{ todo_id: 'todo_old', role: 'agent', done: false, text: '[P1] [wf-sync:demo] Story-1' }]);
  const r = run(['demo', '--dry-run']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /WARN/);
  assert.deepEqual(calls('supersede'), []);
  for (const args of calls('add')) assert.ok(args.includes('--dry-run'), 'dry-run 只能以 --dry-run 询问 LoopX');
});

test('原生 supersede 失败时非 0 且不继续注入', () => {
  writeFeature();
  writeList([{ todo_id: 'todo_old', role: 'agent', done: false, text: '[P1] [wf-sync:demo] Story-1' }]);
  const r = run(['demo', '--supersede', 'todo_old'], { TODO_SYNC_SUPERSEDE_EXIT: '1' });
  assert.notEqual(r.status, 0);
  assert.equal(calls('supersede').length, 1);
  assert.deepEqual(calls('add'), []);
});
