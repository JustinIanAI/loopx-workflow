const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { todoIdFor, operationId } = require('../../lib/todo-sync.js');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-todo-sync-plan-'));
const repo = path.join(sandbox, 'repo');
const bin = path.join(sandbox, 'bin');
const callsLog = path.join(sandbox, 'calls');
const registry = path.join(sandbox, 'registry.json');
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
fs.writeFileSync(registry, JSON.stringify({ schema_version: '0.1', goals: [] }));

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
if [[ "$cmd" == "todo" ]]; then
  if [[ "$sub" == "list" ]]; then
    printf '{"todos":[{"todo_id":"todo_gate","role":"user","done":true,"task_class":"user_gate","decision_outcome":"approve","decision_scope":{"scope_key":"%s"},"evidence":"authorization_mode=single_owner;contract_sha=%s;spec_commit=abc;feature=demo;principal=JustinIanAI;risk_acceptance=JustinIanAI@2026-11-12T09:43:44Z"}],"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"}}\\n' "\${TODO_SYNC_GATE_SHA}" "\${TODO_SYNC_GATE_SHA}"
    exit 0
  fi
  case "$sub" in
    claim|complete|add|supersede)
      for a in "\${args[@]}"; do
        if [[ "$a" == "--help" || "$a" == "-h" ]]; then
          printf 'usage: loopx todo %s --goal-id --todo-id --agent-id --claimed-by --claim-operation-id --required-write-scope --task-domain --task-repository --validation-command --operation-id --task-class --decision-scope --decision-outcome --global-gate\\n' "$sub"
          exit 0
        fi
      done
      exists="false"
      op=""
      prev=""
      for a in "\${args[@]}"; do
        [[ "$prev" == "--operation-id" ]] && op="$a"
        prev="$a"
      done
      if [[ -n "\${TODO_SYNC_EXISTING_OPS:-}" && ",\${TODO_SYNC_EXISTING_OPS}," == *",\${op},"* ]]; then exists="true"; fi
      line=""
      for a in "\${args[@]}"; do line+="$a|"; done
      printf '%s\\n' "$line" >> "$TODO_SYNC_CALLS"
      if [[ "$sub" == "supersede" ]]; then
        printf '{"ok":true}\\n'
      else
        printf '{"ok":true,"already_exists":%s,"todo_id":"todo_placeholder","schema_version":"loopx_coordination_todo_create_result_v0"}\\n' "$exists"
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

function writeFeature({ rows, stories = ['Story-1', 'Story-2', 'Story-3'] }) {
  const table = ['| Story ID | Required Write Scope | Depends On | Validation Command |', '|---|---|---|---|']
    .concat(rows.map((r) => `| ${r.id} | ${r.scopes === undefined ? '`lib/a.js`' : r.scopes} | ${r.deps === undefined ? '—' : r.deps} | ${r.cmd === undefined ? '`npm run lint`' : r.cmd} |`))
    .join('\n') + '\n';
  const matrix = ['## AC 矩阵', '', '| AC | Story |', '|---|---|']
    .concat(stories.map((s, i) => `| AC-${i + 1} | ${s} |`)).join('\n');
  fs.writeFileSync(path.join(featureDir, '04-contract.md'),
    `# Contract\n\n- **Contract-Status**: FROZEN & APPROVED\n\n${matrix}\n\n## Story 执行表\n\n${table}`);
  fs.writeFileSync(path.join(featureDir, '03-stories.md'),
    '# Stories\n\n' + stories.map((s) => `## ${s}\n\nAcceptance Criteria: AC-${stories.indexOf(s) + 1}\n`).join('\n'));
  const digest = sha256(path.join(featureDir, '04-contract.md'));
  fs.writeFileSync(registry, JSON.stringify({
    schema_version: '0.1',
    goals: [{ id: 'demo-goal', control_plane: { progress_review: { contract_revision: digest } } }]
  }));
  return digest.slice(0, 12);
}

function run(args, env = {}) {
  fs.rmSync(callsLog, { force: true });
  const contractPath = path.join(featureDir, '04-contract.md');
  return spawnSync(flow, ['--registry', registry, 'todo', 'sync', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LOOPX_TMP_DIR: path.join(sandbox, 'tmp'),
      TODO_SYNC_CALLS: callsLog,
      TODO_SYNC_GATE_SHA: sha256(contractPath),
      TODO_SYNC_EXISTING_OPS: '',
      ...env
    }
  });
}

function parseCalls() {
  if (!fs.existsSync(callsLog)) return [];
  return fs.readFileSync(callsLog, 'utf8').split('\n').filter(Boolean).map((line) => line.split('|').slice(0, -1));
}

function addCalls() {
  return parseCalls().filter((args) => {
    const i = args.indexOf('todo');
    return i >= 0 && args[i + 1] === 'add';
  });
}

function flagValue(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

test('注入按拓扑序执行，且被依赖 Story 绑定被解锁方的 todo_id', () => {
  const sha12 = writeFeature({ rows: [
    { id: 'Story-2', deps: '`Story-1`' },
    { id: 'Story-1' }
  ] });
  const r = run(['demo']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);

  const adds = addCalls();
  assert.equal(adds.length, 2);
  const firstText = flagValue(adds[0], '--text') || '';
  const secondText = flagValue(adds[1], '--text') || '';
  assert.match(firstText, /Story-1/, '必须先注入被依赖的 Story-1');
  assert.match(secondText, /Story-2/);

  const expectedS2 = todoIdFor(operationId('demo', sha12, 'Story-2'));
  assert.equal(flagValue(adds[0], '--unblocks-todo-id'), expectedS2);
  assert.equal(flagValue(adds[1], '--unblocks-todo-id'), null);
  assert.match(r.stdout, /injected=2/);
});

test('三元组完整时透传 task_domain / task_repository / required-write-scope', () => {
  writeFeature({ rows: [{ id: 'Story-1', scopes: '`lib/a.js`, `bin/x`' }], stories: ['Story-1'] });
  const r = run(['demo'], {});
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const [add] = addCalls();
  assert.equal(flagValue(add, '--task-domain'), 'code');
  assert.equal(flagValue(add, '--task-repository'), 'git:github.com/acme/demo');
  assert.equal(add.filter((a) => a === '--required-write-scope').length, 2);
  assert.equal(flagValue(add, '--validation-command'), 'npm run lint');
});

test('重复执行幂等：already_exists 计为 skipped 且不重复打印 injected', () => {
  const sha12 = writeFeature({ rows: [{ id: 'Story-1' }], stories: ['Story-1'] });
  const op = operationId('demo', sha12, 'Story-1');
  const r = run(['demo'], { TODO_SYNC_EXISTING_OPS: op });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /幂等跳过/);
  assert.match(r.stdout, /injected=0 skipped=1/);
});

test('环依赖非 0 且零注入', () => {
  writeFeature({ rows: [
    { id: 'Story-1', deps: '`Story-2`' },
    { id: 'Story-2', deps: '`Story-1`' }
  ], stories: ['Story-1', 'Story-2'] });
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /环依赖/);
  assert.deepEqual(addCalls(), []);
});

test('依赖指向不存在的 Story 时非 0 且零注入', () => {
  writeFeature({ rows: [{ id: 'Story-1', deps: '`Story-9`' }], stories: ['Story-1'] });
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.deepEqual(addCalls(), []);
});

test('空 Required Write Scope 非 0 且零注入', () => {
  writeFeature({ rows: [{ id: 'Story-1', scopes: '' }], stories: ['Story-1'] });
  const r = run(['demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /scope|Scope/);
  assert.deepEqual(addCalls(), []);
});

test('多个 Story 依赖同一 Story 时披露单链接退化', () => {
  writeFeature({ rows: [
    { id: 'Story-1' },
    { id: 'Story-2', deps: '`Story-1`' },
    { id: 'Story-3', deps: '`Story-1`' }
  ], stories: ['Story-1', 'Story-2', 'Story-3'] });
  const r = run(['demo']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /WARN/);
  const first = addCalls().find((args) => /Story-1/.test(flagValue(args, '--text') || ''));
  assert.ok(first);
  assert.ok(flagValue(first, '--unblocks-todo-id'));
});
