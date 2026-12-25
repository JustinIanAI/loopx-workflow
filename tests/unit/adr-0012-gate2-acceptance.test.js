'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');
const {
  FEATURE, HEAD, OLD, setup, releaseComment, registerGoal, setImpact,
  goalAcceptanceFixture, writeGoalAcceptanceConfig, installGoalAcceptanceMock,
  loopxCalls, tryGoalAcceptanceMerge,
} = require('./helpers/adr-0012-gate2-helper');

test('合入前回读 Issue 正文：PR 标记低于 Issue 声明的分级 → fail-closed', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19', issueBody: '- **Impact**: R2\n' });
  setImpact(dir, {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /低于 Issue #19 声明的 R2/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('Issue 声明的 impact 不可解析（R7 / R2x）→ 合入前 fail-closed，不能按较低标记放行', () => {
  for (const declared of ['- **Impact**: R7\n', '- **Impact**: R2x\n']) {
    const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19', issueBody: declared });
    setImpact(dir, {
      level: 'R1', issue: 19, contract_impact: 'none',
      adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
    });
    try {
      const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.strictEqual(r.status, 1, `${declared}${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /impact 分级非法/, `Issue 声明 ${declared.trim()} 必须阻断而不是静默跳过`);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '', '非法分级必须在合入前阻断');
    } finally { h.cleanup(dir); }
  }
});

test('PR 正文含两条同 Issue 的 loopx-impact → 合入前 fail-closed（不能靠追加标记绕过 ADR）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19', issueBody: '- **Impact**: R2\n' });
  const strict = {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  };
  const weak = {
    level: 'R2', issue: 19, contract_impact: 'none', contract_rationale: 'no contract change',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  };
  const body = '<!-- loopx-impact: ' + JSON.stringify(strict) + ' -->\n'
    + '<!-- loopx-impact: ' + JSON.stringify(weak) + ' -->';
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /多条针对同一 Issue 的 loopx-impact/,
      '同 issue 的重复标记必须阻断，last-wins 会让追加的弱标记跳过 ADR 授权');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('合入前读不到 Issue 正文 → fail-closed（不静默跳过核对）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19', issueBody: '' });
  setImpact(dir, {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /无法读取 Issue #19 正文/);
  } finally { h.cleanup(dir); }
});

test('impact:R0 即使 Goal 已登记也不做停机/退役（R0 没有本次交付的 Goal）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  registerGoal(dir, 'issue-19-goal');
  setImpact(dir, {
    level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: ''
  }, ['docs/README.md']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    const log = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    assert.doesNotMatch(log, /goal-lifecycle --goal-id issue-19-goal/, 'R0 不得停机已登记的 Goal');
    assert.doesNotMatch(log, /retire-global-goal --goal-id issue-19-goal/);
    assert.match(r.stdout + r.stderr, /impact:R0 不建 Goal/);
  } finally { h.cleanup(dir); }
});

test('W11b 未启用 goal-acceptance 时正常放行（默认关闭保持兼容）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  // 默认配置不含 merge_goal_acceptance.enabled；即使 verify 会失败也不得被调用。
  installGoalAcceptanceMock(dir, {
    scenario: 'if [[ "$*" == *"goal-acceptance verify"* ]]; then echo "should not be called" >&2; exit 1; fi'
  });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 0, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/, '未启用时应执行 gh pr merge');
    assert.doesNotMatch(loopxCalls(dir), /goal-acceptance verify/, '未启用时不得调用 verify');
  } finally { h.cleanup(dir); }
});

test('W11b 启用 goal-acceptance：真实成功载荷（executed/checks_passed=true）放行且调用带 --execute', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  installGoalAcceptanceMock(dir, { body: goalAcceptanceFixture('verify-executed-passed.json'), exitCode: 0 });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 0, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stdout + r.stderr, /goal-acceptance 校验通过（--execute 已执行/);
    assert.match(loopxCalls(dir), /goal-acceptance verify .*--execute/, '启用路径必须显式 --execute');
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

test('W11b 启用 goal-acceptance：真实失败载荷（checks_passed=false）以 acceptance_failed 阻断', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  installGoalAcceptanceMock(dir, { body: goalAcceptanceFixture('verify-executed-failed.json'), exitCode: 1 });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /blocking_reasons: acceptance_failed:.*checks_passed=false/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '', '阻断时不得调用 gh pr merge');
  } finally { h.cleanup(dir); }
});

test('W11b P1 回归：planned / executed:false 一律 acceptance_failed 阻断（不得 fail-open）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  // 真实 `verify` 不带 --execute 的载荷：ok=true、status=planned、executed=false。
  installGoalAcceptanceMock(dir, { body: goalAcceptanceFixture('verify-planned.json'), exitCode: 0 });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /blocking_reasons: acceptance_failed:.*executed=false.*status=planned/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '', '未执行验收时不得合入');
  } finally { h.cleanup(dir); }
});

test('W11b P2 分类：无法识别为 goal-acceptance 载荷 → contract_unrecognized', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  installGoalAcceptanceMock(dir, { body: JSON.stringify({ ok: true, unexpected: 'shape' }), exitCode: 0 });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /blocking_reasons: contract_unrecognized:/);
  } finally { h.cleanup(dir); }
});

test('W11b P2 分类：字段缺失/类型不符（如无 executed）→ schema_drift', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  // 合法 status 但缺 executed：无法证明真的执行过，属契约漂移而非验收失败。
  installGoalAcceptanceMock(dir, { body: JSON.stringify({ ok: true, status: 'applied' }), exitCode: 0 });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /blocking_reasons: schema_drift:.*executed/);
  } finally { h.cleanup(dir); }
});

test('W11b P2 分类：纯文本 CLI 故障 → cli_error', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  installGoalAcceptanceMock(dir, {
    scenario: 'if [[ "$*" == *"goal-acceptance verify"* ]]; then echo "loopx: goal not found" >&2; exit 2; fi'
  });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /blocking_reasons: cli_error:.*退出码 2/);
  } finally { h.cleanup(dir); }
});

test('W11b CLI flag --goal-acceptance 覆盖 config 关闭项（显式启用，失败即阻断）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, false);
  installGoalAcceptanceMock(dir, { body: goalAcceptanceFixture('verify-executed-failed.json'), exitCode: 1 });
  try {
    const r = tryGoalAcceptanceMerge(dir, ['merge', '1', '--goal-acceptance']);
    assert.strictEqual(r.status, 1, 'CLI --goal-acceptance 应覆盖 config 关闭并触发阻断: ' + r.stdout + '\nSTDERR:' + r.stderr);
    assert.match(loopxCalls(dir), /goal-acceptance verify .*--execute/);
  } finally { h.cleanup(dir); }
});

test('W11b CLI flag --no-goal-acceptance 覆盖 config 启用项（显式关闭，不调用 verify）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  installGoalAcceptanceMock(dir, {
    scenario: 'if [[ "$*" == *"goal-acceptance verify"* ]]; then echo "should not be called" >&2; exit 1; fi'
  });
  try {
    const r = tryGoalAcceptanceMerge(dir, ['merge', '1', '--no-goal-acceptance']);
    assert.strictEqual(r.status, 0, 'CLI --no-goal-acceptance 应覆盖 config 启用并放行: ' + r.stdout + '\nSTDERR:' + r.stderr);
    assert.doesNotMatch(loopxCalls(dir), /goal-acceptance verify/);
  } finally { h.cleanup(dir); }
});

test('W11b 审查修复：capability probe 状态非 PASS (如 WARN) 必须 fail-closed 阻断', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  const stub = require('./helpers/capability-stub');
  // 针对 goal-acceptance --help 返回缺少 --goal-id/--execute 的帮助文本，使探针判定为 WARN。
  const helpPrelude = `args="$*"
if [[ "$args" == "--version" ]]; then echo "loopx 2.3.0"; exit 0; fi
if [[ "$args" == *"goal-acceptance"* && "$args" == *"--help"* ]]; then
  echo "usage: loopx goal-acceptance {inspect,prepare,configure,verify} --format {markdown,json}"
  exit 0
fi
if [[ "$args" == *"--help" ]]; then
cat <<'LOOPX_CAPABILITY_HELP'
${stub.HELP_SIGNATURE}
LOOPX_CAPABILITY_HELP
exit 0
fi
`;
  installGoalAcceptanceMock(dir, { helpPrelude });
  try {
    const r = tryGoalAcceptanceMerge(dir);
    assert.strictEqual(r.status, 1, 'probe status WARN 必须阻断合入');
    assert.match(r.stderr, /status=WARN|capability unavailable/i);
  } finally { h.cleanup(dir); }
});

test('W11b P2 回归：goal-acceptance.verify 用真实字段契约，不再要求 schema_version', () => {
  const probe = require('../../lib/capability-probe');
  assert.strictEqual(probe.SCHEMA_WHITELIST['goal-acceptance.verify'], undefined,
    'goal-acceptance 真实载荷没有 schema_version，不得登记在 schema_version 白名单');
  assert.ok(probe.PAYLOAD_CONTRACTS['goal-acceptance.verify'], '应由真实字段契约校验');

  const passed = JSON.parse(goalAcceptanceFixture('verify-executed-passed.json'));
  const failed = JSON.parse(goalAcceptanceFixture('verify-executed-failed.json'));
  const planned = JSON.parse(goalAcceptanceFixture('verify-planned.json'));
  assert.deepStrictEqual(probe.validatePayload('goal-acceptance.verify', passed), { ok: true, code: null, advisory: '', reason: 'goal-acceptance 真实载荷契约匹配' });
  assert.strictEqual(probe.validatePayload('goal-acceptance.verify', failed).ok, true, '失败载荷仍是合法契约，由 merge 判 acceptance_failed');
  assert.strictEqual(probe.validatePayload('goal-acceptance.verify', planned).ok, true, 'planned 是合法契约，由 merge 判未执行');

  const drift = probe.validatePayload('goal-acceptance.verify', { ok: true, status: 'verified' });
  assert.strictEqual(drift.ok, false);
  assert.strictEqual(drift.code, 'schema_drift');
  const unrecognized = probe.validatePayload('goal-acceptance.verify', { ok: true, unexpected: true });
  assert.strictEqual(unrecognized.ok, false);
  assert.strictEqual(unrecognized.code, 'contract_unrecognized');
});
