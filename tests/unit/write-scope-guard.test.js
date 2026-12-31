'use strict';
/**
 * ADR-0030 M2 双层写范围守卫单元测试（迁移自原 todo-sync-scope-guard.test.js 并扩展 T09）：
 *   1. `matchScopes` / `checkSliceSubset` / `extractContractWriteScopes` / `buildCheckVerdict` 纯函数契约
 *   2. `todo done` 单任务增量守卫（越界阻断、范围内放行、缺失 required_write_scopes / baseline_head fail-closed）
 *   3. `check` 全分支写范围守卫：`PR Declared Slice Scope ⊆ Contract Allowed Write Scope`、越出 Slice/Contract 阻断、
 *      未改契约禁止改 PRD/Design、兼容历史 Story 执行表老胶囊
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createFakeBin, runFlow } = require('./helpers/fake-adapters');
const {
  normalizePath,
  scopeToRegExp,
  isScopeCoveredBy,
  matchScopes,
  checkSliceSubset,
  extractContractWriteScopes,
  buildCheckVerdict
} = require('../../lib/write-scope-guard.js');
const { scopesOverlap } = require('../../lib/review-governance.js');
const { fixtureGoalRecord } = require('./helpers/m0-sandbox');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-write-scope-guard-'));
const repo = path.join(sandbox, 'repo');
const bin = path.join(sandbox, 'bin');
const callsLog = path.join(sandbox, 'calls');
const registry = path.join(sandbox, 'registry.json');
const tmpDir = path.join(sandbox, 'tmp');
const featureDir = path.join(repo, 'specs/features/demo');
const legacyFeatureDir = path.join(repo, 'specs/features/legacy-demo');
const config = path.join(repo, 'loopx-workflow.config.json');

fs.mkdirSync(featureDir, { recursive: true });
fs.mkdirSync(legacyFeatureDir, { recursive: true });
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
fs.writeFileSync(registry, JSON.stringify({
  schema_version: '0.1',
  goals: [
    { ...fixtureGoalRecord(repo, 'demo-goal', 'x'), control_plane: { progress_review: { contract_revision: 'x' } } },
    { ...fixtureGoalRecord(repo, 'legacy-demo-goal', 'y'), control_plane: { progress_review: { contract_revision: 'y' } } }
  ]
}));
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
  printf 'usage: loopx change-quality {prepare,record,verify} --goal-id --base-ref --result-json --execute\\n'
  exit 0
fi
if [[ "$cmd" == "task-lease" ]]; then printf '{"ok":true,"schema_version":"task_lease_v0","active":true,"lease":{"status":"active","owner":"loopx-flow-agent","idempotency_key":"k","version":1}}\\n'; exit 0; fi
if [[ "$cmd" == "todo" ]]; then
  if [[ "$sub" == "list" ]]; then
    if [[ -n "\${SCOPE_LIST_FILE:-}" ]]; then cat "\${SCOPE_LIST_FILE}"; exit 0; fi
    printf '{"ok":true,"goal_id":"demo-goal","todos":[{"todo_id":"todo_scope","role":"agent","done":false,"claimed_by":"loopx-flow-agent","status":"open","text":"[P1] implement demo","required_write_scopes":["bin/x"]}],"todo":{"todo_id":"todo_scope","role":"agent","done":false,"claimed_by":"loopx-flow-agent","status":"open","text":"[P1] implement demo","required_write_scopes":["bin/x"]},"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"}}\\n'
    exit 0
  fi
  case "$sub" in
    claim|complete|add|plan|supersede)
      for a in "\${args[@]}"; do
        if [[ "$a" == "--help" || "$a" == "-h" ]]; then
          printf 'usage: loopx todo %s --goal-id --todo-id --agent-id --claimed-by --claim-operation-id --required-write-scope --task-domain --task-repository --validation-command --operation-id --task-class --decision-scope --decision-outcome --global-gate --reason --successor-todo-id --text\\n' "$sub"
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
createFakeBin(bin, 'loopx', FAKE.replace(/^#!\/usr\/bin\/env bash\n/, ''));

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
  return runFlow(flow, ['--registry', registry, ...args], {
    cwd: repo,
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

test('matchScopes 支持精确路径、* 与 ** glob（含 **/ 零层匹配）', () => {
  assert.deepEqual(
    matchScopes(['bin/x', 'skills/a/b.md', 'lib/a.js', 'lib/sub/b.js'], ['bin/x', 'skills/**', 'lib/**/*.js']),
    { ok: true, violations: [] }
  );
  assert.deepEqual(matchScopes(['docs/leak.md'], ['bin/x']), { ok: false, violations: ['docs/leak.md'] });
});

test('checkSliceSubset 严格校验 Slice Scope ⊆ Contract Allowed Write Scope', () => {
  assert.deepEqual(checkSliceSubset(['lib/foo.js', 'lib/sub/**'], ['lib/**', 'bin/loopx-flow']), { ok: true, violations: [] });
  assert.deepEqual(checkSliceSubset(['lib/a.js'], ['lib/*.js']), { ok: true, violations: [] });
  assert.deepEqual(checkSliceSubset(['docs/leak.md'], ['lib/**']), { ok: false, violations: ['docs/leak.md'] });
  assert.deepEqual(checkSliceSubset(['**'], ['lib/**']), { ok: false, violations: ['**'] });
  assert.deepEqual(checkSliceSubset(['lib/**'], ['lib/sub/**']), { ok: false, violations: ['lib/**'] });
});

test('extractContractWriteScopes 优先读取 Allowed Write Scope，兼容历史 Story 执行表', () => {
  const modern = extractContractWriteScopes('# Contract\n- **Allowed Write Scope**: `lib/**`, `bin/loopx-flow`\n');
  assert.equal(modern.ok, true);
  assert.equal(modern.source, 'contract_allowed_write_scope');
  assert.deepEqual(modern.scopes, ['lib/**', 'bin/loopx-flow']);

  const emptyModern = extractContractWriteScopes('# Contract\n- **Allowed Write Scope**: <待填写>\n');
  assert.equal(emptyModern.ok, false);

  const legacy = extractContractWriteScopes([
    '# Contract',
    '| Story ID | Required Write Scope | Depends On | Validation Command |',
    '|---|---|---|---|',
    '| Story-1 | `bin/x`, `lib/y.js` | — | `npm test` |'
  ].join('\n'));
  assert.equal(legacy.ok, true);
  assert.equal(legacy.source, 'legacy_story_table');
  assert.deepEqual(legacy.scopes, ['bin/x', 'lib/y.js']);

  const none = extractContractWriteScopes('# Ancient Contract\n- **Scope**: legacy\n');
  assert.equal(none.ok, true);
  assert.equal(none.has_constraint, false);
});

test('buildCheckVerdict 在 Slice 超出 Contract Allowed Write Scope 时 fail-closed', () => {
  const contractText = '# Contract\n- **Allowed Write Scope**: `lib/**`, `bin/x`\n';
  const badSlice = buildCheckVerdict({
    feature: 'demo',
    contractText,
    repoRoot: repo,
    sliceScopes: ['docs/**'],
    changedPaths: ['docs/a.md']
  });
  assert.equal(badSlice.ok, false);
  assert.equal(badSlice.code, 'SLICE_SCOPE_EXCEEDS_CONTRACT');
  assert.deepEqual(badSlice.slice_violations, ['docs/**']);

  const narrowSliceOutOfSlice = buildCheckVerdict({
    feature: 'demo',
    contractText,
    repoRoot: repo,
    sliceScopes: ['lib/a.js'],
    changedPaths: ['lib/b.js']
  });
  assert.equal(narrowSliceOutOfSlice.ok, false);
  assert.equal(narrowSliceOutOfSlice.code, 'PATH_OUT_OF_SCOPE');
  assert.deepEqual(narrowSliceOutOfSlice.path_violations, ['lib/b.js']);

  const narrowSliceOk = buildCheckVerdict({
    feature: 'demo',
    contractText,
    repoRoot: repo,
    sliceScopes: ['lib/a.js'],
    changedPaths: ['lib/a.js']
  });
  assert.equal(narrowSliceOk.ok, true);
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

test('agent Todo 缺少 required_write_scopes 时 fail-closed 且提示 todo plan + loopx todo add', () => {
  const base = git(['rev-parse', 'HEAD']);
  writeCache(base);
  commit('bin/x', 'v4');
  const listFile = path.join(sandbox, 'empty-scope-list.json');
  fs.writeFileSync(listFile, JSON.stringify({
    ok: true,
    todos: [{ todo_id: 'todo_scope', role: 'agent', done: false, status: 'open', text: '[P1] demo', required_write_scopes: [] }],
    todo: { todo_id: 'todo_scope', role: 'agent', done: false, status: 'open', text: '[P1] demo', required_write_scopes: [] },
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }
  }));
  const r = run(['todo', 'done', 'todo_scope', '--goal-id', 'demo-goal', '--agent-id', 'loopx-flow-agent', '--claim-operation-id', 'op'], { SCOPE_LIST_FILE: listFile });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /required_write_scopes|fail-open/);
  assert.match(r.stderr, /todo plan/);
  assert.doesNotMatch(r.stderr, /todo sync/);
  assert.deepEqual(completeCalls(), []);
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

function writeModernCapsule() {
  fs.writeFileSync(path.join(featureDir, '04-contract.md'), [
    '# Contract: demo',
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '- **LoopX Goal**: `demo-goal`',
    '- **Spec Anchors**: `REQ-GOAL-PLANNING-1`',
    '- **Allowed Write Scope**: `bin/x`, `lib/demo/**`',
    '',
    '## AC 矩阵',
    '| AC | Story | 断言 |',
    '|---|---|---|',
    '| AC-1 | Story-1 | ok |',
    ''
  ].join('\n'));
  fs.writeFileSync(path.join(featureDir, '03-stories.md'), '# Stories\n\n## Story-1\n\nAcceptance Criteria: AC-1\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'modern capsule']);
}

function writeLegacyCapsule() {
  fs.writeFileSync(path.join(legacyFeatureDir, '04-contract.md'), [
    '# Contract: legacy-demo',
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '- **LoopX Goal**: `legacy-demo-goal`',
    '',
    '## Story 执行表',
    '| Story ID | Required Write Scope | Depends On | Validation Command |',
    '|---|---|---|---|',
    '| Story-1 | `bin/x` | — | `npm run lint` |',
    ''
  ].join('\n'));
  git(['add', '.']);
  git(['commit', '-q', '-m', 'legacy capsule']);
}

test('T09: check 使用 Contract Allowed Write Scope 阻断越界 PRD 改动与越界 Slice', () => {
  writeModernCapsule();
  const base = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', base]);

  // 1. 未改契约时修改 PRD 必须阻断
  commit('docs/prd/loopx-workflow.md', '# changed');
  const rPrd = run(['check', 'demo']);
  assert.notEqual(rPrd.status, 0);
  assert.match(rPrd.stderr, /越出|越界/);

  // 2. 传入超出 Contract Allowed Write Scope 的 --write-scope 必须 fail-closed
  const base2 = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', base2]);
  commit('lib/demo/ok.js', 'module.exports = 1;\n');
  const rBadSlice = run(['check', 'demo', '--write-scope', 'docs/**']);
  assert.notEqual(rBadSlice.status, 0);
  assert.match(rBadSlice.stderr, /Slice Scope 超出|Allowed Write Scope/);

  // 3. 传入合法但更窄的 --write-scope，改动越出 Slice（即便在 Contract 内）也必须阻断
  const rOutOfSlice = run(['check', 'demo', '--write-scope', 'bin/x']);
  assert.notEqual(rOutOfSlice.status, 0);
  assert.match(rOutOfSlice.stderr, /越界.*lib\/demo\/ok\.js|越出/);
});

test('向后兼容：未声明 Allowed Write Scope 的历史 Story 执行表胶囊仍受 check 守卫保护', () => {
  writeLegacyCapsule();
  const base = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', base]);
  commit('docs/legacy-leak.md', 'leak');
  const r = run(['check', 'legacy-demo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /越出|越界/);
});

test('path traversal / absolute / dot-segment inputs fail closed across normalizePath, isScopeCoveredBy, scopeToRegExp, checkSliceSubset, matchScopes, buildCheckVerdict, and scopesOverlap', () => {
  const maliciousInputs = [
    'src/../docs/**',
    'src/../docs/SCOPE_ESCAPE_MARKER.md',
    '../secret',
    '/etc/passwd',
    '\\etc\\passwd',
    'src/./../docs/**',
    'src/./a.js',
    '.',
    '..',
    './',
    'src/a\0b.js',
  ];

  for (const bad of maliciousInputs) {
    assert.equal(normalizePath(bad), '', `normalizePath must reject ${JSON.stringify(bad)}`);
    assert.equal(scopeToRegExp(bad), null, `scopeToRegExp must reject ${JSON.stringify(bad)}`);
    assert.equal(isScopeCoveredBy(bad, 'src/**'), false, `isScopeCoveredBy(${JSON.stringify(bad)}, src/**) must be false`);
    assert.equal(isScopeCoveredBy(bad, '**'), false, `isScopeCoveredBy(${JSON.stringify(bad)}, **) must be false`);
    assert.equal(scopesOverlap(bad, 'src/**'), false, `scopesOverlap(${JSON.stringify(bad)}, src/**) must be false`);
    assert.equal(scopesOverlap('src/**', bad), false, `scopesOverlap(src/**, ${JSON.stringify(bad)}) must be false`);

    const subset = checkSliceSubset([bad], ['src/**']);
    assert.equal(subset.ok, false, `checkSliceSubset must reject ${JSON.stringify(bad)}`);
    assert.deepEqual(subset.violations, [bad.trim()]);

    const matched = matchScopes([bad], ['src/**']);
    assert.equal(matched.ok, false, `matchScopes must reject ${JSON.stringify(bad)}`);
    assert.deepEqual(matched.violations, [bad.trim()]);
  }

  // Valid relative paths, repeated ./, duplicate slashes, and filenames containing '..' inside a segment remain valid
  assert.equal(normalizePath('lib/**'), 'lib/**');
  assert.equal(normalizePath('lib/**/*.js'), 'lib/**/*.js');
  assert.equal(normalizePath('./lib/a.js'), 'lib/a.js');
  assert.equal(normalizePath('././lib//a.js'), 'lib/a.js');
  assert.equal(normalizePath('bin/loopx-flow'), 'bin/loopx-flow');
  assert.equal(normalizePath('src/foo..bar.js'), 'src/foo..bar.js');
  assert.equal(normalizePath('lib/.env'), 'lib/.env');
  assert.equal(isScopeCoveredBy('src/foo..bar.js', 'src/**'), true);
  assert.deepEqual(matchScopes(['src/foo..bar.js', '././src//ok.js'], ['src/**']), { ok: true, violations: [] });
  assert.deepEqual(checkSliceSubset(['./src/foo..bar.js'], ['src/**']), { ok: true, violations: [] });

  // buildCheckVerdict must fail closed on traversal sliceScopes (even with empty changedPaths) and traversal changedPaths
  const contractText = '# Contract\n- **Allowed Write Scope**: `src/**`\n';
  for (const strictScope of [false, true]) {
    const badSlice = buildCheckVerdict({
      feature: 'demo',
      contractText,
      repoRoot: repo,
      sliceScopes: ['src/../docs/**'],
      changedPaths: [],
      strictScope,
    });
    assert.equal(badSlice.ok, false);
    assert.equal(badSlice.code, 'SLICE_SCOPE_EXCEEDS_CONTRACT');
    assert.deepEqual(badSlice.slice_violations, ['src/../docs/**']);

    const badSliceAndPath = buildCheckVerdict({
      feature: 'demo',
      contractText,
      repoRoot: repo,
      sliceScopes: ['src/../docs/**'],
      changedPaths: ['src/../docs/SCOPE_ESCAPE_MARKER.md'],
      strictScope,
    });
    assert.equal(badSliceAndPath.ok, false);
    assert.equal(badSliceAndPath.code, 'SLICE_SCOPE_EXCEEDS_CONTRACT');
    assert.deepEqual(badSliceAndPath.slice_violations, ['src/../docs/**']);

    const badPath = buildCheckVerdict({
      feature: 'demo',
      contractText,
      repoRoot: repo,
      sliceScopes: ['src/**'],
      changedPaths: ['src/../docs/SCOPE_ESCAPE_MARKER.md'],
      strictScope,
    });
    assert.equal(badPath.ok, false);
    assert.equal(badPath.code, 'PATH_OUT_OF_SCOPE');
    assert.deepEqual(badPath.path_violations, ['src/../docs/SCOPE_ESCAPE_MARKER.md']);
  }

  // CLI check must reject traversal --write-scope arguments with non-zero exit
  const rTraversal = run(['check', 'demo', '--write-scope', 'lib/demo/../docs/**']);
  assert.notEqual(rTraversal.status, 0);
  assert.match(rTraversal.stderr, /Slice Scope 超出|Allowed Write Scope/);
});
