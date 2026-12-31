'use strict';
/**
 * ADR-0010 决策 4/11/12 · ADR-0015 决策 4 的 T2 / T3 负向专项测试。
 *
 * 第 1 层用 Contract Fake CLI 注入「必需 Flag / 子命令缺失」与「help 不可用（UNKNOWN）」；
 * 第 2 层注入「未知 schema_version」与新增可选字段协商；第 3 层验证兼容区间内无提示、区间外仅软提示不阻断。
 * Fake CLI 的帮助文本按 loopx 2.4.4 锚点的真实 usage 结构编写（含 `{choice1,choice2}` 形式），
 * 另有一条真实 CLI 金丝雀用例：本机存在兼容区间内 loopx 时直接对真实帮助签名跑全量 BLOCK 能力。
 */
// Direct `node --test tests/unit/capability-probe.test.js` must stay hermetic:
// all fake CLIs symlink to one warm dispatcher, so with the default fingerprint
// cache (without the runner's content-keyed cache) their stale probe results
// would collide. Disable the capability cache for this file so direct runs and
// the reviewer's material-negative command behave like the hermetic runner.
process.env.LOOPX_CAPABILITY_CACHE = 'off';

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createFakeBin } = require('./helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const MODULE = path.join(PROJECT_ROOT, 'lib/capability-probe.js');
const probe = require(MODULE);

const sandboxes = [];
after(() => {
  for (const dir of sandboxes) fs.rmSync(dir, { recursive: true, force: true });
});

const ANCHOR_HELP = {
  'bootstrap --help': [
    'usage: loopx bootstrap [-h] [--project PROJECT] --goal-id GOAL_ID [--state-file STATE_FILE]',
    '  --goal-id GOAL_ID     Stable goal id.',
    '  --state-file STATE_FILE                        Active goal state path.'
  ].join('\n'),
  'todo claim --help': [
    'usage: loopx todo claim --goal-id GOAL_ID [options]',
    'options:',
    '  --goal-id GOAL_ID     Goal id whose active state should receive the todo.',
    '  --todo-id TODO_ID     Structured todo id from status/quota.',
    '  --claim-operation-id CLAIM_OPERATION_ID',
    '  --claimed-by CLAIMED_BY',
    '  --agent-id AGENT_ID   Attribute the lifecycle actor.'
  ].join('\n'),
  'todo complete --help': [
    'usage: loopx todo [--format {markdown,json}] --goal-id GOAL_ID',
    '  --claim-operation-id CLAIM_OPERATION_ID',
    '  --decision-outcome {approve,reject,cancel}',
    '  --evidence EVIDENCE'
  ].join('\n'),
  'todo add --help': [
    'usage: loopx todo [--format {markdown,json}] --goal-id GOAL_ID',
    '  --required-write-scope REQUIRED_WRITE_SCOPES',
    '  --task-domain TASK_DOMAIN',
    '  --task-repository TASK_REPOSITORY',
    '  --validation-command VALIDATION_COMMAND',
    '  --operation-id OPERATION_ID',
    '  --task-class {advancement_task,continuous_monitor,user_gate,user_action,blocker}',
    '  --decision-scope DECISION_SCOPE',
    '  --global-gate'
  ].join('\n'),
  'todo plan --help': [
    'usage: loopx todo plan --goal-id GOAL_ID [options]',
    '  --goal-id GOAL_ID',
    '  --agent-id AGENT_ID',
    '  --text TEXT'
  ].join('\n'),
  'change-quality prepare --help': [
    'usage: loopx change-quality prepare [-h] [--format {markdown,json}] --goal-id GOAL_ID',
    '                                   [--repo-path REPO_PATH] [--base-ref BASE_REF]'
  ].join('\n'),
  'change-quality record --help': [
    'usage: loopx change-quality record [-h] --goal-id GOAL_ID [--repo-path REPO_PATH]',
    '                                  [--base-ref BASE_REF] --result-json RESULT_JSON [--execute]'
  ].join('\n'),
  'change-quality verify --help': [
    'usage: loopx change-quality verify [-h] --goal-id GOAL_ID [--repo-path REPO_PATH]',
    '                                  [--base-ref BASE_REF]'
  ].join('\n'),
  'pr-review --help': [
    'usage: loopx pr-review [-h] [--goal-id GOAL_ID] [--check-result CHECK_RESULT]',
    '                       [--check-merge-readiness NUMBER@HEAD_OID]'
  ].join('\n'),
  'goal-lifecycle --help': [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation {stop,resume}',
    '                            [--reason REASON] [--execute]'
  ].join('\n'),
  'sync-global --help': [
    'usage: loopx sync-global [-h] [--goal-id GOAL_ID] [--replace-state] [--dry-run]'
  ].join('\n'),
  'issue-fix --help': [
    'usage: loopx issue-fix [-h]',
    '                       {repository-memory-sync,workflow-plan,feasibility,caller-repo-branch,outcome,metrics} ...'
  ].join('\n'),
  'issue-fix workflow-plan --help': [
    'usage: loopx issue-fix workflow-plan [-h] --repo-path REPO_PATH --base-branch BASE_BRANCH',
    '                                     --issue-branch ISSUE_BRANCH [--goal-id GOAL_ID]',
    '                                     [--project PROJECT] [--no-write-domain-state]',
    '                                     [--format {markdown,json}]'
  ].join('\n'),
  'issue-fix caller-repo-branch --help': [
    'usage: loopx issue-fix caller-repo-branch [-h] --repo-path REPO_PATH --repo REPO',
    '                                           --issue-ref ISSUE_REF --base-branch BASE_BRANCH',
    '                                           --issue-branch ISSUE_BRANCH',
    '                                           --validation-command VALIDATION_COMMAND',
    '                                           [--execute] [--format {markdown,json}]'
  ].join('\n'),
  'integration-branch --help': [
    'usage: loopx integration-branch [-h] {configure,status,sync} ...'
  ].join('\n'),
  'goal-acceptance --help': [
    'usage: loopx goal-acceptance [-h] [--format {markdown,json}] --goal-id GOAL_ID',
    '                             [--execute] {inspect,prepare,configure,verify}'
  ].join('\n')
};

function makeFakeCli({ version = '2.3.0', help = ANCHOR_HELP } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-probe-'));
  sandboxes.push(dir);
  const bin = path.join(dir, 'loopx');
  const cases = Object.entries(help).map(([args, text]) => {
    if (text === null) return `    "${args}") exit 2 ;;`;
    const file = path.join(dir, `help-${Buffer.from(args, 'utf8').toString('hex')}.txt`);
    fs.writeFileSync(file, `${text}\n`);
    return `    "${args}") cat "${file}"; exit 0 ;;`;
  }).join('\n');
  return createFakeBin(dir, 'loopx', `args="$*"
if [[ "$args" == "--version" ]]; then echo "loopx ${version}"; exit 0; fi
if [[ "$args" == *"--help" ]]; then
  case "$args" in
${cases}
    *) echo "usage: loopx"; exit 2 ;;
  esac
fi
echo '{"schema_version":"loopx_test_unknown_v0"}'
exit 0
`);
}

function runModule(args, input) {
  const opts = { command: 'matrix', scope: 'doctor', format: 'text', consumer: '', field: '', loopxBin: '' };
  let index = 0;
  if (args.length > 0 && !args[0].startsWith('-')) { opts.command = args[0]; index = 1; }
  for (; index < args.length; index += 1) {
    const val = args[index + 1];
    if (args[index] === '--scope' && val) { opts.scope = val; index += 1; }
    else if (args[index] === '--format' && val) { opts.format = val; index += 1; }
    else if (args[index] === '--consumer' && val) { opts.consumer = val; index += 1; }
    else if (args[index] === '--field' && val) { opts.field = val; index += 1; }
    else if (args[index] === '--loopx-bin' && val) { opts.loopxBin = val; index += 1; }
    else if (args[index] === '--json') opts.format = 'json';
  }
  let stdout = '';
  let stderr = '';
  if (opts.command === 'matrix' || opts.command === 'require') {
    const result = probe.probeCapabilities({ loopxBin: opts.loopxBin || undefined, scope: opts.scope });
    if (opts.format !== 'quiet') {
      stdout += `${opts.format === 'json' ? JSON.stringify(result, null, 2) : probe.formatMatrix(result)}\n`;
    }
    if (result.blocked.length > 0) {
      stderr += `${probe.formatBlockedCards(result, `loopx-flow ${opts.scope}（能力前置探针）`)}\n`;
      return { status: opts.command === 'require' ? 1 : 0, stdout, stderr };
    }
    return { status: 0, stdout, stderr };
  }
  if (opts.command === 'assert-schema') {
    if (!opts.consumer) return { status: 2, stdout, stderr: 'assert-schema 需要 --consumer <name>\n' };
    let payload = null;
    try { payload = JSON.parse(String(input || '').trim()); } catch (_) { payload = null; }
    const verdict = probe.assertSchemaVersion(opts.consumer, payload);
    if (!verdict.ok) {
      stderr += `${probe.schemaDiagnosticCard(opts.consumer, verdict, '')}\n`;
      return { status: 1, stdout, stderr };
    }
    if (verdict.advisory) stderr += `[WARN] schema 协商: ${verdict.advisory}\n`;
    if (opts.field) {
      const value = opts.field.split('.').reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), payload);
      if (typeof value !== 'string' || !value) {
        return { status: 1, stdout, stderr: `${stderr}assert-schema: 载荷缺少可用字符串字段 ${opts.field}\n` };
      }
      return { status: 0, stdout: value, stderr };
    }
    return { status: 0, stdout: `${verdict.actual}\n`, stderr };
  }
  return { status: 2, stdout, stderr: `未知子命令: ${opts.command}\n` };
}

function withHelp(overrides) {
  return { ...ANCHOR_HELP, ...overrides };
}

test('doctor matrix: anchor-shaped help passes every Required Capability Set row', () => {
  const bin = makeFakeCli();
  const result = probe.probeCapabilities({ loopxBin: bin, scope: 'doctor' });
  assert.strictEqual(result.schema_version, 'loopx_flow_capability_matrix_v0');
  assert.deepStrictEqual(result.blocked, []);
  assert.ok(result.entries.length >= 10, 'matrix must cover the full Required Capability Set');
  for (const entry of result.entries) assert.strictEqual(entry.status, 'PASS', `${entry.id}: ${entry.detail}`);
});

test('T2: missing required flag fails closed with the upgrade diagnostic card', () => {
  const bin = makeFakeCli({
    help: withHelp({ 'todo claim --help': ANCHOR_HELP['todo claim --help'].replace('  --claimed-by CLAIMED_BY\n', '') })
  });
  const r = runModule(['require', '--scope', 'todo', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /LoopX 升级契约差异诊断卡/);
  assert.match(r.stderr, /触发命令/);
  assert.match(r.stderr, /期望/);
  assert.match(r.stderr, /影响范围/);
  assert.match(r.stderr, /适配定位/);
  assert.match(r.stdout, /BLOCK/);
  assert.match(r.stdout, /--claimed-by/);
});

test('T2: issue-fix.feasibility missing blocks issue but is only WARN for the doctor matrix', () => {
  const bin = makeFakeCli({
    help: withHelp({ 'issue-fix --help': 'usage: loopx issue-fix [-h] {workflow-plan,outcome} ...' })
  });
  const required = runModule(['require', '--scope', 'issue', '--loopx-bin', bin]);
  assert.strictEqual(required.status, 1);
  assert.match(required.stderr, /feasibility/);

  const doctor = runModule(['matrix', '--scope', 'doctor', '--loopx-bin', bin]);
  assert.strictEqual(doctor.status, 0, 'doctor is a diagnostic view and must not block');
  const issueRow = doctor.stdout.split('\n').find((line) => line.startsWith('issue-fix.feasibility'));
  assert.ok(issueRow, 'matrix must include issue-fix.feasibility');
  assert.match(issueRow, /WARN/);
});

test('T2: integration-branch missing subcommand blocks integrate', () => {
  const bin = makeFakeCli({
    help: withHelp({ 'integration-branch --help': 'usage: loopx integration-branch [-h] {configure,status} ...' })
  });
  const r = runModule(['require', '--scope', 'integrate', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /sync/);
  assert.match(r.stderr, /升级契约差异诊断卡/);
});

test('todo.user_gate probes --decision-outcome on todo complete and blocks when missing', () => {
  const bin = makeFakeCli({
    help: withHelp({ 'todo complete --help': ANCHOR_HELP['todo complete --help'].replace('  --decision-outcome {approve,reject,cancel}\n', '') })
  });
  const r = runModule(['require', '--scope', 'todo', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /todo\.user_gate/);
  assert.match(r.stderr, /--decision-outcome/);
});

test('T2: help probe unavailable is UNKNOWN and blocks BLOCK capabilities', () => {
  const bin = makeFakeCli({ help: withHelp({ 'todo complete --help': null }) });
  const r = runModule(['require', '--scope', 'todo', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /UNKNOWN/);
  assert.match(r.stderr, /升级契约差异诊断卡/);
});

test('goal.lifecycle accepts the real {stop,resume} choice form and rejects a missing stop', () => {
  const full = probe.probeCapabilities({ loopxBin: makeFakeCli(), scope: 'merge' });
  assert.ok(!full.blocked.some((entry) => entry.id === 'goal.lifecycle'), JSON.stringify(full.blocked));

  const withoutStop = makeFakeCli({
    help: withHelp({
      'goal-lifecycle --help': 'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation {resume}'
    })
  });
  const r = runModule(['require', '--scope', 'merge', '--loopx-bin', withoutStop]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /--operation 缺少取值 stop/);
});

test('T5 layer 3: compatible range accepts every 2.x minor; out-of-range drift is a soft advisory and never blocks', () => {
  for (const verified of ['2.3.0', '2.3.9', '2.4.0', '2.4.2', '2.4.4', '2.5.0', '2.9.9']) {
    const okBin = makeFakeCli({ version: verified });
    const okMatrix = runModule(['matrix', '--scope', 'doctor', '--loopx-bin', okBin]);
    assert.strictEqual(okMatrix.status, 0);
    assert.doesNotMatch(okMatrix.stdout, /版本软提示:/, `in-range ${verified} should not emit version advisory`);
  }

  for (const unverified of ['2.2.9', '3.0.0']) {
    const unverifiedBin = makeFakeCli({ version: unverified });
    const unverifiedMatrix = runModule(['matrix', '--scope', 'doctor', '--loopx-bin', unverifiedBin]);
    assert.strictEqual(unverifiedMatrix.status, 0);
    assert.match(unverifiedMatrix.stdout, new RegExp(`版本软提示: loopx ${unverified.replace(/\./g, '\\.')}`));
    assert.match(unverifiedMatrix.stdout, /不阻断/);
  }

  const bin = makeFakeCli({ version: '3.1.0' });
  const r = runModule(['require', '--scope', 'todo', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 0);
});

test('T3 negotiation: additive optional fields emit advisory and never block; missing core fields still fail closed', () => {
  const passed = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/goal-acceptance/verify-executed-passed.json'), 'utf8'));
  const okWithExtra = probe.validatePayload('goal-acceptance.verify', { ...passed, optional_future_field: true });
  assert.strictEqual(okWithExtra.ok, true);
  assert.strictEqual(okWithExtra.code, 'schema_additive');
  assert.match(okWithExtra.advisory, /optional_future_field/);
  const cli = runModule(['assert-schema', '--consumer', 'goal-acceptance.verify'], JSON.stringify({ ...passed, optional_future_field: true }));
  assert.strictEqual(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /schema 协商: 新增可选字段: optional_future_field/);

  const feas = probe.validatePayload('issue-fix.feasibility', { decision: { route: 'fix_pr', reason_codes: ['bounded_scope'] } });
  assert.strictEqual(feas.ok, true);
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { decision: { route: 'fix_pr' }, additive_meta: 1 }).code, 'schema_additive');
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { decision: {} }).code, 'contract_unrecognized');

  const readiness = probe.validatePayload('pr-review.merge-readiness', { ready: true, blocking_reasons: [] });
  assert.strictEqual(readiness.ok, true);
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: false, blocking_reasons: ['draft_pull_request'], additive_meta: 1 }).code, 'schema_additive');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { schema_version: 'x' }).code, 'contract_unrecognized');
});

test('adapter boundary: noisy feasibility/readiness JSON is parsed and negotiated in lib/adapters/loopx.js', () => {
  const { createLoopxAdapter } = require('../../lib/adapters/loopx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-adapter-'));
  sandboxes.push(dir);
  const bin = path.join(dir, 'loopx');
  fs.writeFileSync(bin, '#!/bin/bash\nprintf \'[WARN] noisy prefix {not-json} {"decision":{"route":"fix_pr","reason_codes":["bounded_scope"]},"schema_additive_field":true}\\n\'\n', { mode: 0o755 });
  const adapter = createLoopxAdapter({ cwd: PROJECT_ROOT, bin });
  const r = adapter.readJson('issue-fix.feasibility', []);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.payload.decision.route, 'fix_pr');
  assert.match(r.advisory, /schema_additive_field/);
});

test('T3: unknown schema_version fails closed with the diagnostic card', () => {
  const payload = JSON.stringify({ ok: true, schema_version: 'loopx_coordination_todo_claim_result_v9' });
  const bad = runModule(['assert-schema', '--consumer', 'todo.claim'], payload);
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /升级契约差异诊断卡/);
  assert.match(bad.stderr, /不在白名单/);

  const missing = runModule(['assert-schema', '--consumer', 'todo.claim'], JSON.stringify({ ok: true }));
  assert.strictEqual(missing.status, 1);
  assert.match(missing.stderr, /actual|missing/);

  const good = runModule(['assert-schema', '--consumer', 'todo.claim'], JSON.stringify({
    ok: true,
    schema_version: 'loopx_coordination_todo_claim_result_v0'
  }));
  assert.strictEqual(good.status, 0);
  assert.strictEqual(good.stdout.trim(), 'loopx_coordination_todo_claim_result_v0');

  const unknownConsumer = runModule(['assert-schema', '--consumer', 'not.registered'], payload);
  assert.strictEqual(unknownConsumer.status, 1);
  assert.match(unknownConsumer.stderr, /未登记/);
});

test('T3: 第 2 层覆盖 todo.list / agent-directory / task-lease.inspect 真实读取点（review #73 P1）', () => {
  const cases = [
    ['todo.list', { projection_envelope: { schema_version: 'loopx_projection_envelope_v0' } }, 'loopx_projection_envelope_v0'],
    ['agent-directory', { schema_version: 'peer_agent_directory_v0' }, 'peer_agent_directory_v0'],
    ['task-lease.inspect', { schema_version: 'task_lease_v0' }, 'task_lease_v0'],
  ];
  for (const [consumer, payload, expected] of cases) {
    const ok = runModule(['assert-schema', '--consumer', consumer], JSON.stringify({ ok: true, ...payload }));
    assert.strictEqual(ok.status, 0, `${consumer}: ${ok.stderr}`);
    assert.strictEqual(ok.stdout.trim(), expected);
  }
  // `todo list` 的 schema 只在 projection_envelope 内；顶层出现同名字段不得算通过。
  const misplaced = runModule(['assert-schema', '--consumer', 'todo.list'],
    JSON.stringify({ ok: true, schema_version: 'loopx_projection_envelope_v0' }));
  assert.strictEqual(misplaced.status, 1);
  assert.match(misplaced.stderr, /missing/);
  for (const [consumer, drift] of [
    ['todo.list', { projection_envelope: { schema_version: 'loopx_projection_envelope_v9' } }],
    ['agent-directory', { schema_version: 'peer_agent_directory_v9' }],
    ['task-lease.inspect', { schema_version: 'task_lease_v9' }],
  ]) {
    const bad = runModule(['assert-schema', '--consumer', consumer], JSON.stringify({ ok: true, ...drift }));
    assert.strictEqual(bad.status, 1, `${consumer} 未知版本必须阻断`);
    assert.match(bad.stderr, /不在白名单/);
  }
});

test('T3: goal-acceptance.verify 按真实 2.3.0 载荷字段识别，不要求 schema_version', () => {
  const fixtures = path.join(__dirname, '../fixtures/goal-acceptance');
  const passed = JSON.parse(fs.readFileSync(path.join(fixtures, 'verify-executed-passed.json'), 'utf8'));
  const failed = JSON.parse(fs.readFileSync(path.join(fixtures, 'verify-executed-failed.json'), 'utf8'));
  const planned = JSON.parse(fs.readFileSync(path.join(fixtures, 'verify-planned.json'), 'utf8'));

  for (const [label, payload] of [['passed', passed], ['failed', failed], ['planned', planned]]) {
    assert.strictEqual(payload.schema_version, undefined, `真实载荷 ${label} 不含 schema_version`);
    const verdict = runModule(['assert-schema', '--consumer', 'goal-acceptance.verify'], JSON.stringify(payload));
    assert.strictEqual(verdict.status, 0, `${label}: ${verdict.stderr}`);
    assert.strictEqual(verdict.stdout.trim(), 'goal_acceptance_verify_payload_v0');
  }

  // P2 反例：缺 executed 的载荷必须因真实字段缺失被识别为 schema_drift，而不是 schema_version 缺失。
  const drift = probe.assertSchemaVersion('goal-acceptance.verify', { ok: true, status: 'applied' });
  assert.strictEqual(drift.ok, false);
  assert.strictEqual(drift.code, 'schema_drift');
  assert.match(drift.reason, /executed/);

  // 未知 status 同属契约漂移（上游枚举变了，编排层不得按成功解析）。
  const unknownStatus = probe.assertSchemaVersion('goal-acceptance.verify', { ok: true, status: 'verified' });
  assert.strictEqual(unknownStatus.ok, false);
  assert.strictEqual(unknownStatus.code, 'schema_drift');

  const unrecognized = probe.assertSchemaVersion('goal-acceptance.verify', { ok: true, unexpected: true });
  assert.strictEqual(unrecognized.ok, false);
  assert.strictEqual(unrecognized.code, 'contract_unrecognized');
});

test('extractSignature keeps long flags and brace choices apart', () => {
  const signature = probe.extractSignature(ANCHOR_HELP['goal-lifecycle --help']);
  assert.ok(signature.flags.has('--goal-id'));
  assert.ok(signature.flags.has('--operation'));
  assert.ok(signature.words.has('stop'));
  assert.ok(signature.words.has('resume'));
  assert.ok(!signature.words.has('--operation'), 'flags must not leak into the word set');
  // P2：选择集必须绑定到同一 usage 段落内它前面的 Flag，而不是整段帮助的全局词表。
  assert.deepStrictEqual([...signature.choices.get('--operation')].sort(), ['resume', 'stop']);
});

test('P2 回归：同一行归错 Flag 的 choices 不得冒充目标 Flag 的取值（false pass）', () => {
  // 旧实现把 `{stop,resume}` 塞进全局词表，`signatureHas` 不绑定 Flag，
  // 于是 `--operation` 的取值校验只要「全文出现过 stop」就通过。
  const help = [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation OPERATION',
    '                            --reason {stop,resume}'
  ].join('\n');
  assert.ok(probe.extractSignature(help).words.has('stop'), '前置：旧实现据以误判的全局词确实存在');
  assert.deepStrictEqual([...probe.extractSignature(help).choices.get('--operation') || []], [], 'choices 不得从 --reason 借用');

  const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': help }) });
  const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1, '归错 Flag 的 choices 必须让 merge 阻断');
  assert.match(r.stderr, /--operation 缺少取值 stop/);
  assert.match(r.stderr, /--operation 缺少取值 resume/);
  assert.match(r.stderr, /LoopX 升级契约差异诊断卡/);
});

test('P2 回归：帮助里出现选择词但 Flag 完全缺失时不得放行（false pass）', () => {
  // 更极端的旧实现误判：`--operation` 根本不在帮助里，但正文出现过 stop/resume。
  const help = [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID',
    '  --reason {stop,resume}   Accepted reason tags (not an operation).'
  ].join('\n');
  const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': help }) });
  const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /缺少 Flag --operation/);
});

test('Issue #84：折行 help 的 choices 归属同一 usage 段落（不再要求同一行）', () => {
  // argparse 在 80 列终端把 `--operation` 与 `{stop,resume}` 折到两行；
  // 旧实现按“同一行”归属，choices 为空 → merge 误阻断。
  const folded = [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation',
    '                            {stop,resume} [--reason REASON] [--execute]'
  ].join('\n');
  const signature = probe.extractSignature(folded);
  assert.ok(signature.flags.has('--operation'), '前置：折行后 --operation 仍在签名里');
  assert.deepStrictEqual([...signature.choices.get('--operation') || []].sort(), ['resume', 'stop']);
  assert.strictEqual(signature.choices.get('--reason'), undefined, 'choices 不得外溢到后置的 --reason');

  const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': folded }) });
  const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 0, `折行 choices 必须让 merge 放行：${r.stderr}`);
  assert.strictEqual(r.stderr, '');
});

test('Issue #84：跨空行不归属，不得退化为全文词表匹配（false pass 防线）', () => {
  const help = [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation OPERATION',
    '',
    'positional arguments:',
    '  {stop,resume}   Accepted operation tags, documented in another paragraph.'
  ].join('\n');
  const signature = probe.extractSignature(help);
  assert.ok(signature.words.has('stop'), '前置：选择词仍进入 words，供无主选择集使用');
  assert.strictEqual(signature.choices.get('--operation'), undefined, '空行之后的 choices 不得回溯归属');

  const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': help }) });
  const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1, '跨空行的 choices 必须让 merge 继续阻断');
  assert.match(r.stderr, /--operation 缺少取值 stop/);
  assert.match(r.stderr, /--operation 缺少取值 resume/);
});

test('Issue #84：同段落多个 Flag 仍按就近归属（折行后各归其主）', () => {
  // `--operation` 与 `--reason` 同段落，`{stop,resume}` 折行在 `--reason` 之后：
  // 归属最近的 `--reason`，`--operation` 不得借用。
  const help = [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID',
    '                            --operation OPERATION',
    '                            --reason',
    '                            {stop,resume} [--execute]'
  ].join('\n');
  const signature = probe.extractSignature(help);
  assert.deepStrictEqual([...signature.choices.get('--reason') || []].sort(), ['resume', 'stop']);
  assert.strictEqual(signature.choices.get('--operation'), undefined, '就近归属不得把 choices 推给更早的 --operation');
});

test('Issue #84：异常输入不抛错且不产生越界归属', () => {
  for (const text of ['', null, undefined, '   ', '\n\n\n', '{stop,resume}', 'usage: x {a,b', 'usage: x {}']) {
    const signature = probe.extractSignature(text);
    assert.ok(signature.choices instanceof Map, `输入 ${JSON.stringify(text)} 必须返回签名结构`);
  }
  // 仅空白行分段：段落起点在 choices 之前且段内没有 Flag → 无主，不得回溯到更早段落。
  const orphan = probe.extractSignature('usage: x --operation OPERATION\n   \n{stop,resume}');
  assert.strictEqual(orphan.choices.get('--operation'), undefined);
  assert.strictEqual(orphan.choices.size, 0);
});

test('Issue #84 / P2：CRLF / CR-only 折行 help 的 choices 仍归属同一 usage 段落', () => {
  // P2 回归：段落起点必须换行无关。折到下一行时 CRLF（\r\n）与纯 CR（\r）
  // 都不得把 choices 判成无主，否则窄终端折行会重新误阻断 merge。
  for (const [label, eol] of Object.entries({ 'CRLF 折行': '\r\n', 'CR-only 折行': '\r' })) {
    const folded = [
      'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation',
      '                            {stop,resume} [--reason REASON] [--execute]'
    ].join(eol);
    const signature = probe.extractSignature(folded);
    assert.deepStrictEqual(
      [...signature.choices.get('--operation') || []].sort(),
      ['resume', 'stop'],
      `${label}：同段折行不得丢失 choices 归属`
    );

    const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': folded }) });
    const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
    assert.strictEqual(r.status, 0, `${label}：折行 choices 必须让 merge 放行：${r.stderr}`);
    assert.strictEqual(r.stderr, '');
  }
});

test('Issue #84 / P2：CRLF / CR-only 空行都是段落边界，跨段 choices 不得回溯归属', () => {
  // P2 回归：空行判定未识别 \r 时，段落起点停在 0，后一段的 choices 会回溯
  // 归属到更早段落的 --operation（fail-open）；此处必须保持 fail-closed。
  for (const [label, eol] of Object.entries({ 'CRLF 空行': '\r\n', 'CR-only 空行': '\r' })) {
    const help = [
      'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation OPERATION',
      '',
      'positional arguments:',
      '  {stop,resume}   Accepted operation tags, documented in another paragraph.'
    ].join(eol);
    const signature = probe.extractSignature(help);
    assert.ok(signature.words.has('stop'), `${label}：前置，选择词仍进入 words`);
    assert.strictEqual(signature.choices.get('--operation'), undefined, `${label}：空行之后的 choices 不得回溯归属`);

    const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': help }) });
    const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
    assert.strictEqual(r.status, 1, `${label}：跨空行的 choices 必须让 merge 继续阻断`);
    assert.match(r.stderr, /--operation 缺少取值 stop/);
    assert.match(r.stderr, /--operation 缺少取值 resume/);
  }
});

test('Issue #84 / P2：含空白的 CRLF 空行同样视为段落边界', () => {
  // 仅含空格 / 制表符 + \r\n 的空行也必须分段，避免空白行成为 fail-open 缺口。
  const help = [
    'usage: loopx goal-lifecycle [-h] --goal-id GOAL_ID --operation OPERATION',
    '  \t ',
    'positional arguments:',
    '  {stop,resume}   Accepted operation tags.'
  ].join('\r\n');
  const signature = probe.extractSignature(help);
  assert.strictEqual(signature.choices.get('--operation'), undefined, '含空白的 CRLF 空行之后的 choices 不得回溯归属');

  const bin = makeFakeCli({ help: withHelp({ 'goal-lifecycle --help': help }) });
  const r = runModule(['require', '--scope', 'merge', '--loopx-bin', bin]);
  assert.strictEqual(r.status, 1, '含空白的 CRLF 空行必须让 merge 继续阻断');
  assert.match(r.stderr, /--operation 缺少取值 stop/);
});

test('todo.user_gate compatibility: 2.3.0 complete --help carries --decision-outcome', () => {
  const bin = makeFakeCli({ version: '2.3.0' });
  const result = probe.probeCapabilities({ loopxBin: bin, scope: 'todo' });
  assert.strictEqual(result.loopx_version, '2.3.0');
  assert.deepStrictEqual(result.blocked, []);
  assert.strictEqual(result.entries.find((entry) => entry.id === 'todo.user_gate').status, 'PASS');
});

test('real CLI canary: verified loopx CLI satisfies every BLOCK capability', { skip: (() => {
  const realBin = process.env.LOOPX_BIN || 'loopx';
  const r = spawnSync(realBin, ['--version'], { encoding: 'utf8' });
  const raw = `${r.stdout || ''}${r.stderr || ''}`;
  return r.status === 0 && /\b2\.(?:[3-9]|[1-9]\d)\.\d+\b/.test(raw) ? false : 'real compatible loopx CLI not available';
})() }, () => {
  const realBin = process.env.LOOPX_BIN || 'loopx';
  const result = probe.probeCapabilities({ loopxBin: realBin, scope: 'doctor' });
  const required = probe.CAPABILITIES.filter((capability) => capability.tier === 'BLOCK');
  assert.ok(required.length > 0);
  for (const { id } of required) {
    const entry = result.entries.find((row) => row.id === id);
    assert.ok(entry, `missing capability: ${id}`);
    assert.strictEqual(entry.status, 'PASS', `${id}: ${entry.detail}`);
  }
});
