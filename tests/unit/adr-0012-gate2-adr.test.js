'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');
const mergeMod = require('../../lib/workflows/merge');
function registerGoals(dir, gids) {
  fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({
    schema_version: '0.1', goals: gids.map((gid) => h.fixtureGoalRecord(dir, gid, '0'.repeat(64)))
  }, null, 2));
}

const {
  FEATURE, HEAD, OLD, setup, releaseComment, registerGoal, setImpact,
  goalAcceptanceFixture, writeGoalAcceptanceConfig, installGoalAcceptanceMock,
  loopxCalls, tryGoalAcceptanceMerge,
} = require('./helpers/adr-0012-gate2-helper');

test('R0 声明 contract_impact=changed → INVALID（R0 是无行为影响的断言）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R0', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: [], rollback: ''
  }, ['docs/adr/0023-x.md']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /标记非法/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('Goal 门与 impact 校验共用同一标记解析：尾部追加无 issue 的 R0 不能绕过 Goal 与收据', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  const generated = {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  };
  const body = '<!-- loopx-impact: ' + JSON.stringify(generated) + ' -->\n\n<!-- loopx-impact: {"level":"R0"} -->';
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /未登记/, 'R1 PR 缺 Goal 必须 fail-closed');
    assert.doesNotMatch(r.stdout, /跳过 Goal 补偿步骤/, '不能被尾部伪造的 R0 标记降级为免 Goal');
  } finally { h.cleanup(dir); }
});

test('issue_goal_registered 认 CODEX_HOME 下的全局 registry 但必须 repo 匹配本项目', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  h.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-19-goal', repo: dir }] }));
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1', CODEX_HOME: path.join(dir, 'codexhome') });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }

  const foreign = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  h.write(foreign.dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-19-goal', repo: '/nonexistent/other-checkout' }] }));
  fs.writeFileSync(path.join(foreign.dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(foreign.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1', CODEX_HOME: path.join(foreign.dir, 'codexhome') });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /未登记/);
    assert.strictEqual(fs.readFileSync(path.join(foreign.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(foreign.dir); }
});

test('fix/issue-* 无显式 --goal-id 忽略单一自定义 PR meta，仍以分支 issue-N-goal 为权威', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoals(dir, ['issue-19-goal', 'custom-issue-goal']);
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), '<!-- loopx-meta: {"goal_id":"custom-issue-goal"} -->\n' +
    '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    assert.match(calls, /--goal-id issue-19-goal/, '必须以分支 issue-19-goal 为权威');
    assert.doesNotMatch(calls, /--goal-id custom-issue-goal/, 'PR meta 自定义 Goal 不得覆盖分支权威');

    const d2 = setup({
      mode: 'single_owner',
      headRef: 'fix/issue-19',
      readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
    }).dir;
    registerGoals(d2, ['issue-19-goal', 'custom-issue-goal']);
    fs.writeFileSync(path.join(d2, 'pr-body.txt'), '<!-- loopx-meta: {"goal_id":"custom-issue-goal"} -->\n' +
      '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->');
    fs.writeFileSync(path.join(d2, 'comments.json'), releaseComment('none'));
    try {
      const explicit = h.run(d2, ['merge', '1', '--goal-id', 'custom-issue-goal'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.strictEqual(explicit.status, 0, explicit.stdout + explicit.stderr);
      const calls2 = fs.readFileSync(path.join(d2, 'loopx-calls.log'), 'utf8');
      assert.match(calls2, /pr-review --goal-id custom-issue-goal/);
      assert.doesNotMatch(calls2, /--goal-id issue-19-goal/);
    } finally { h.cleanup(d2); }
  } finally { h.cleanup(dir); }
});

test('已 MERGED 的 Issue PR 也不能用自定义 loopx-meta 劫持补偿目标', () => {
  const { dir } = setup({ mode: 'single_owner', state: 'MERGED', headRef: 'fix/issue-19' });
  registerGoals(dir, ['issue-19-goal', 'goal-other']);
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), '<!-- loopx-meta: {"goal_id":"goal-other"} -->\n' +
    '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->');
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    assert.doesNotMatch(calls, /--goal-id goal-other/, '不得以 PR meta 自定义 Goal 作为补偿目标');
    assert.match(calls, /goal-lifecycle stop --goal-id issue-19-goal|retire-global-goal --goal-id issue-19-goal/, '补偿目标必须是分支权威 issue-19-goal');
  } finally { h.cleanup(dir); }
});

test('非 fix/issue-* 分支带 loopx-impact 标记时同样执行 impact 校验（改分支名不能绕过）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'chore/issue-19-cleanup' });
  setImpact(dir, {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['bin/loopx-flow']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /回归证据缺失/);
  } finally { h.cleanup(dir); }
});

test('非 fix/issue-* 分支的 R1 标记但缺 loopx-meta → 合入前必须绑定 Goal（不得整段跳过）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'chore/issue-19-cleanup' });
  setImpact(dir, {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /R1\/R2 交付必须绑定 Goal/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('set -u 下无参调用 status --next / release-approve 不会报 unbound variable', () => {
  const root = path.resolve(__dirname, '../..');
  const r1 = h.run(root, ['status', '--next']);
  assert.doesNotMatch(r1.stderr, /unbound variable/i);
  const r2 = h.run(root, ['release-approve']);
  assert.strictEqual(r2.status, 1);
  assert.doesNotMatch(r2.stderr, /unbound variable/i);
  assert.match(r2.stderr, /请指定 PR 编号/);
});

test('P0-B：gh pr merge 携带 --match-head-commit，single_owner 校验操作者与 read -r 交互确认', () => {
  const { dir, contractSha } = setup({
    mode: 'single_owner',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const mergeLog = fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8');
    assert.match(mergeLog, new RegExp(`--match-head-commit ${HEAD}`));
  } finally { h.cleanup(dir); }

  // Operator login != accepted_by must fail closed in single_owner merge
  const mismatch = setup({
    mode: 'single_owner',
    login: 'someone-else',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  fs.writeFileSync(path.join(mismatch.dir, 'comments.json'), releaseComment(mismatch.contractSha));
  try {
    const r = h.run(mismatch.dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /操作者身份校验失败/);
    assert.strictEqual(fs.readFileSync(path.join(mismatch.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(mismatch.dir); }

  // P2-1 source invariant: single_owner approve & release-approve enforce an explicit prompt
  const flowSrc = fs.readFileSync(path.join(h.PROJECT_ROOT, 'lib/workflows/approve.js'), 'utf8');
  assert.match(flowSrc, /rl\.question[\s\S]*签署 Gate1 契约授权/);
  assert.match(flowSrc, /rl\.question[\s\S]*签发 Gate2 发布授权/);
});

test('impact 的 regression[] 必须是测试文件：实现文件或文档不算复现证据 → fail-closed', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['bin/loopx-flow'], rollback: 'revert'
  }, ['bin/loopx-flow']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /不是测试文件/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('非 fix/* 分支但 Goal 是 issue-<id>-goal，且正文无 impact 标记 → fail-closed', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'chore/issue-19-body' });
  registerGoals(dir, ['issue-19-goal']);
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), '<!-- loopx-meta: {"goal_id":"issue-19-goal"} -->');
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body: '<!-- loopx-meta: {"goal_id":"issue-19-goal"} -->',
    files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /缺少 loopx-impact 标记/, '换个分支名也不能绕过 impact 校验');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('impact:R2 + contract_impact=none 缺 contract_rationale → fail-closed；带说明则改在 Goal 门失败', () => {
  const noReason = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(noReason.dir, {
    level: 'R2', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  });
  try {
    const r = h.run(noReason.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /为何不改契约/);
    assert.strictEqual(fs.readFileSync(path.join(noReason.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(noReason.dir); }

  const reasoned = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(reasoned.dir, {
    level: 'R2', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert',
    contract_rationale: '只改内部编排，公开契约与持久化 schema 未变'
  });
  try {
    const r = h.run(reasoned.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /为何不改契约/, '带说明后不再因契约说明阻断');
    assert.match(r.stderr, /未登记/, '转而由 Goal 门 fail-closed');
  } finally { h.cleanup(reasoned.dir); }
});

test('independent 模式同样要求 Owner 的 adr-accepted 评论：非作者 Approve 不覆盖 ADR 接受', () => {
  const blocked = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(blocked.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(path.join(blocked.dir, 'adr-content.md'), '# ADR-0023\n\n- **状态**：Accepted\n');
  try {
    const r = h.run(blocked.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /自证/, 'adrs[] 在 PR diff 中就必须核验 Owner 授权评论');
    assert.strictEqual(fs.readFileSync(path.join(blocked.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(blocked.dir); }

  const authed = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(authed.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(path.join(authed.dir, 'adr-content.md'), '# ADR-0023\n\n- **状态**：Accepted\n');
  fs.writeFileSync(path.join(authed.dir, 'comments.json'), JSON.stringify([
    { body: 'adr-accepted: docs/adr/0023-x.md\nhead=' + HEAD, user: { login: 'reviewer' } }
  ]));
  try {
    const r = h.run(authed.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /自证/, '有 Owner 授权评论后不应再被自证防护阻断');
    assert.match(r.stderr, /未登记/, '改为在 Goal 门 fail-closed');
  } finally { h.cleanup(authed.dir); }
});

test('independent 模式下 release-approve --prepare 仍打印 adr-accepted 授权模板', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  try {
    const r = h.run(dir, ['release-approve', '1', '--prepare']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /adr-accepted: docs\/adr\/0023-x\.md/);
    assert.match(r.stdout, new RegExp('head=' + HEAD));
    assert.doesNotMatch(r.stdout, /gate=2;/, 'independent 模式不得产出 gate=2 评论');
    assert.match(r.stdout, /reviewer/, '模板应指名绑定 head 的非作者 approver');
  } finally { h.cleanup(dir); }
});

test('ADR 核验覆盖 PR diff 中新增/修改的 ADR：漏报 adrs[] 不能绕过授权评论', () => {
  const blocked = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  // 标记只声明一份已 Accepted 且不在 diff 的 ADR，diff 里另新增一份自写 Accepted 的 ADR。
  setImpact(blocked.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0001-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0099-y.md']);
  fs.writeFileSync(path.join(blocked.dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  try {
    const r = h.run(blocked.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /自证|没有绑定当前 head/, 'diff 中的 ADR 必须要求外部授权评论');
    assert.strictEqual(fs.readFileSync(path.join(blocked.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(blocked.dir); }

  const authed = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(authed.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0001-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0099-y.md']);
  fs.writeFileSync(path.join(authed.dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  fs.writeFileSync(path.join(authed.dir, 'comments.json'), JSON.stringify([
    { body: 'adr-accepted: docs/adr/0099-y.md\nhead=' + HEAD, user: { login: 'reviewer' } }
  ]));
  try {
    const r = h.run(authed.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /自证|没有绑定当前 head/);
    assert.match(r.stderr, /未登记/, '改为在 Goal 门 fail-closed');
  } finally { h.cleanup(authed.dir); }
});

test('ADR 状态只认状态行：正文里出现「Status 不能是 Accepted」不算 Accepted', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(path.join(dir, 'adr-content.md'),
    '# ADR-0023\n\n- **状态**：Proposed\n\nStatus 不能是 Accepted，需 Owner 授权后才能改。\n');
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /在 PR head 上为 Accepted/);
  } finally { h.cleanup(dir); }
});

test('非 feature/issue 分支上正文声明的 Goal 不被静默停机/退役', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'chore/telemetry' });
  registerGoals(dir, ['program-x-goal']);
  fs.writeFileSync(path.join(dir, 'pr-body.txt'),
    '<!-- loopx-meta: {"goal_id":"program-x-goal"} -->\n<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->');
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body: '<!-- loopx-meta: {"goal_id":"program-x-goal"} -->\n<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->',
    files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  try {
    h.run(dir, ['merge', '1', '--goal-id', 'program-x-goal'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    const log = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    assert.match(log, /goal-lifecycle --goal-id program-x-goal/, '显式 --goal-id 仍是操作者断言，必须收尾');
  } finally { h.cleanup(dir); }

  const derived = setup({ mode: 'independent', headRef: 'chore/telemetry' });
  registerGoals(derived.dir, ['unrelated-goal']);
  // 没有 loopx-impact 标记：不是 Issue 交付，正文里的 Goal 也不属于 Feature 管线。
  fs.writeFileSync(path.join(derived.dir, 'pr-body.txt'), '<!-- loopx-meta: {"goal_id":"unrelated-goal"} -->');
  fs.writeFileSync(path.join(derived.dir, 'impact.json'), JSON.stringify({
    body: '<!-- loopx-meta: {"goal_id":"unrelated-goal"} -->',
    files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  try {
    const r = h.run(derived.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    const log = fs.existsSync(path.join(derived.dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(derived.dir, 'loopx-calls.log'), 'utf8') : '';
    assert.doesNotMatch(log, /goal-lifecycle --goal-id unrelated-goal/, '正文里的无关 Goal 不得被静默停机');
    assert.doesNotMatch(log, /retire-global-goal --goal-id unrelated-goal/);
    assert.match(r.stdout + r.stderr, /不属于本次交付/);
  } finally { h.cleanup(derived.dir); }
});

test('impact:R2 + changed 但声明的 ADR 不在 diff：需 contract_rationale 说明，否则阻断', () => {
  const noReason = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(noReason.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0001-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js']);
  fs.writeFileSync(path.join(noReason.dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  try {
    const r = h.run(noReason.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /没有一份随本 PR 变更/);
  } finally { h.cleanup(noReason.dir); }

  const reasoned = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(reasoned.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0001-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert',
    contract_rationale: '既有 ADR-0001 已覆盖本次契约，无需修订'
  }, ['tests/unit/issues/issue-19.test.js']);
  fs.writeFileSync(path.join(reasoned.dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  fs.writeFileSync(path.join(reasoned.dir, 'comments.json'), JSON.stringify([
    { body: 'adr-accepted: docs/adr/0001-x.md\nhead=' + HEAD, user: { login: 'reviewer' } }
  ]));
  try {
    const r = h.run(reasoned.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /没有一份随本 PR 变更/);
    assert.match(r.stderr, /未登记|未被本 PR 变更/, '改为在 Goal 门或其他检查 fail-closed');
  } finally { h.cleanup(reasoned.dir); }
});

test('feature 分支上未声明 issue 的 loopx-impact 标记不套用 Issue 交付义务', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner', headRef: 'feature/' + FEATURE });
  registerGoal(dir, FEATURE + '-goal');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), '<!-- loopx-impact: {"level":"R1"} -->');
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body: '<!-- loopx-impact: {"level":"R1"} -->',
    files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /缺少 loopx-impact 标记|回归证据缺失/,
      'Feature PR 引用示例标记不应被当成 Issue 交付');
    assert.match(r.stdout + r.stderr, /按 Feature PR 处理/);
  } finally { h.cleanup(dir); }
});

test('ADR 短 ID 从 PR diff 唯一解析为 canonical 路径并继续授权核验', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['0099'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0099-y.md']);
  fs.writeFileSync(path.join(dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([
    { body: 'adr-accepted: docs/adr/0099-y.md\nhead=' + HEAD, user: { login: 'reviewer' } }
  ]));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /ADR 引用无法解析|短 ID/, '唯一匹配的短 ID 必须解析为 canonical 路径');
    assert.doesNotMatch(r.stderr, /自证|没有绑定当前 head/);
    assert.match(r.stderr, /未登记/, 'ADR 通过后改为在 Goal 门 fail-closed');
  } finally { h.cleanup(dir); }
});

test('ADR 短 ID 零匹配：fail-closed 且零 gh pr merge 调用', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['0022'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js']);
  fs.writeFileSync(path.join(dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /ADR 引用无法解析|无匹配/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('ADR 短 ID 歧义匹配：fail-closed 且列出候选', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['0099'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0099-a.md', 'docs/adr/0099-b.md']);
  fs.writeFileSync(path.join(dir, 'adr-content.md'), '# ADR\n\n- **状态**：Accepted\n');
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /歧义/);
    assert.match(r.stderr, /0099-a\.md/);
    assert.match(r.stderr, /0099-b\.md/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('结构化 ADR_CHECK：短 ID 唯一解析 canonical；0 匹配与歧义均 fail-closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-resolve-'));
  fs.mkdirSync(path.join(root, 'docs/adr'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/adr/0022-merge-verify-change-quality-receipt.md'), '# ADR-0022\n');
  fs.writeFileSync(path.join(root, 'docs/adr/0027-canonical-registry.md'), '# ADR-0027\n');
  const ctx = { projectRoot: root };
  try {
    assert.deepStrictEqual(
      mergeMod.resolveAdrRef(ctx, '0022', []),
      { ok: true, path: 'docs/adr/0022-merge-verify-change-quality-receipt.md' },
    );
    assert.deepStrictEqual(
      mergeMod.resolveAdrRef(ctx, 'docs/adr/0027-canonical-registry.md', []),
      { ok: true, path: 'docs/adr/0027-canonical-registry.md' },
    );
    const zero = mergeMod.resolveAdrRef(ctx, '0099', []);
    assert.strictEqual(zero.ok, false);
    assert.match(zero.error, /无匹配/);
    fs.writeFileSync(path.join(root, 'docs/adr/0099-a.md'), '# a\n');
    fs.writeFileSync(path.join(root, 'docs/adr/0099-b.md'), '# b\n');
    const ambiguous = mergeMod.resolveAdrRef(ctx, '0099', []);
    assert.strictEqual(ambiguous.ok, false);
    assert.match(ambiguous.error, /歧义/);
    // diff 中的 ADR 也参与候选，本地没有时仍能唯一解析。
    fs.rmSync(path.join(root, 'docs/adr/0099-a.md'));
    fs.rmSync(path.join(root, 'docs/adr/0099-b.md'));
    assert.deepStrictEqual(
      mergeMod.resolveAdrRef(ctx, '0099', ['docs/adr/0099-diff.md']),
      { ok: true, path: 'docs/adr/0099-diff.md' },
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('结构化 ADR_CHECK：builder 返回 canonical 计划而不是拼接字符串', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-plan-'));
  fs.mkdirSync(path.join(root, 'docs/adr'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/adr/0022-merge-verify-change-quality-receipt.md'), '# ADR-0022\n');
  try {
    const plan = mergeMod.buildAdrCheckPlan({ projectRoot: root }, { adrs: ['0022'] }, ['tests/unit/x.test.js']);
    assert.strictEqual(plan.ok, true);
    assert.deepStrictEqual(plan.adrs, ['docs/adr/0022-merge-verify-change-quality-receipt.md']);
    assert.deepStrictEqual(plan.declared, ['docs/adr/0022-merge-verify-change-quality-receipt.md']);
    assert.strictEqual(plan.declaredInDiff, false);
    assert.strictEqual(plan.changed.size, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('merge --goal-id 仅含空白按未提供处理，R0 不得停机 Goal 或执行收尾', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  registerGoal(dir, 'issue-19-goal');
  setImpact(dir, { level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: '' }, ['docs/README.md']);
  try {
    const r = h.run(dir, ['merge', '1', '--goal-id', '   '], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    const calls = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
    assert.doesNotMatch(calls, /goal-lifecycle stop --goal-id issue-19-goal/, '空白 --goal-id 不得冒充显式 Goal 跳过 R0 保护');
    assert.doesNotMatch(calls, /retire-global-goal --goal-id issue-19-goal/);
    assert.doesNotMatch(calls, /sync-global --goal-id issue-19-goal/);
    assert.match(r.stdout + r.stderr, /impact:R0 不建 Goal/);
  } finally { h.cleanup(dir); }
});

test('R14：带标准 loopx-meta.goal_id 的 Issue PR 可经全局 registry 登记合入，异仓库 repo 仍拒绝', () => {
  const body = '<!-- loopx-meta: {"goal_id":"issue-19-goal"} -->\n<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->';
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  try {
    h.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-19-goal', repo: dir }] }));
    registerGoals(dir, ['goal-unrelated']);
    fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
    fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
      body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
    }));
    fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1', CODEX_HOME: path.join(dir, 'codexhome') });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }

  const foreign = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  try {
    h.write(foreign.dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-19-goal', repo: '/nonexistent/other-checkout' }] }));
    registerGoals(foreign.dir, ['goal-unrelated']);
    fs.writeFileSync(path.join(foreign.dir, 'pr-body.txt'), body);
    fs.writeFileSync(path.join(foreign.dir, 'impact.json'), JSON.stringify({
      body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
    }));
    fs.writeFileSync(path.join(foreign.dir, 'comments.json'), releaseComment('none'));
    const r = h.run(foreign.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1', CODEX_HOME: path.join(foreign.dir, 'codexhome') });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /未登记/);
    assert.strictEqual(fs.readFileSync(path.join(foreign.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(foreign.dir); }
});

test('R14：仅全局登记的 Issue PR 补偿重跑保留隐式 Goal 解析，仅操作者显式 --goal-id 才固化重跑参数', () => {
  const body = '<!-- loopx-meta: {"goal_id":"issue-19-goal"} -->\n<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->';
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  try {
    h.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-19-goal', repo: dir }] }));
    registerGoals(dir, ['goal-unrelated']);
    fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
    fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
      body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
    }));
    fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
    h.write(dir, 'fail-sync', '1');
    h.mockLoopx(dir, `if [[ -f "$_d/../fail-sync" && "$*" == *"sync-global"* ]]; then exit 1; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "$_d/../readiness.json"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "$_d/../receipt.json"; exit 0; fi
exit 0`);
    const env = { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1', CODEX_HOME: path.join(dir, 'codexhome') };
    const r1 = h.run(dir, ['merge', '1'], env);
    assert.strictEqual(r1.status, 1, r1.stdout + r1.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/, '首次 merge 应已合入并进入补偿');
    assert.match(r1.stderr, /未闭环/);
    const retry = (r1.stdout + r1.stderr).match(/修复后重跑:\s*(loopx-flow merge[^\n]+)/);
    assert.ok(retry, r1.stdout + r1.stderr);
    assert.match(retry[1].trim(), /^loopx-flow merge 1$/);
    assert.doesNotMatch(retry[1], /--goal-id/, '隐式全局登记 Issue Goal 不得被固化为显式参数');

    fs.rmSync(path.join(dir, 'fail-sync'));
    fs.rmSync(path.join(dir, 'loopx-calls.log'), { force: true });
    const ghVarsPath = path.join(dir, 'gh-vars.sh');
    fs.writeFileSync(ghVarsPath, fs.readFileSync(ghVarsPath, 'utf8').replace(/^GH_STATE=.*$/m, 'GH_STATE="MERGED"'));
    const r2 = h.run(dir, ['merge', '1'], env);
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(loopxCalls(dir), /sync-global --goal-id issue-19-goal/, '重跑证据必须来自第二次执行而非首次失败的日志');
    assert.doesNotMatch(r2.stderr, /GOAL_NOT_FOUND/);
  } finally { h.cleanup(dir); }
});

test('R14：merge 重跑保留操作者显式 Feature 参数，继续隐式解析 Goal 并完成补偿', () => {
  const { dir, contractSha } = setup({
    mode: 'single_owner',
    headRef: 'chore/manual-delivery',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  try {
    fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
    h.write(dir, 'fail-sync', '1');
    h.mockLoopx(dir, `if [[ -f "$_d/../fail-sync" && "$*" == *"sync-global"* ]]; then exit 1; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "$_d/../readiness.json"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "$_d/../receipt.json"; exit 0; fi
exit 0`);
    const env = { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' };
    const r1 = h.run(dir, ['merge', '1', FEATURE], env);
    assert.strictEqual(r1.status, 1, r1.stdout + r1.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
    assert.match(r1.stderr, /未闭环/);
    const retry = (r1.stdout + r1.stderr).match(/修复后重跑:\s*(loopx-flow merge[^\n]+)/);
    assert.ok(retry, r1.stdout + r1.stderr);
    assert.match(retry[1].trim(), new RegExp(`^loopx-flow merge 1 ${FEATURE}$`), '显式 Feature 必须保留，隐式 Goal 不得固化为 --goal-id');
    assert.doesNotMatch(retry[1], /--goal-id/);

    fs.rmSync(path.join(dir, 'fail-sync'));
    fs.rmSync(path.join(dir, 'loopx-calls.log'), { force: true });
    const ghVarsPath = path.join(dir, 'gh-vars.sh');
    fs.writeFileSync(ghVarsPath, fs.readFileSync(ghVarsPath, 'utf8').replace(/^GH_STATE=.*$/m, 'GH_STATE="MERGED"'));
    const r2 = h.run(dir, ['merge', '1', FEATURE], env);
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(loopxCalls(dir), /sync-global --goal-id gate2-goal/);
    assert.match(r2.stdout + r2.stderr, /交付全流程闭环完成/);
  } finally { h.cleanup(dir); }
});
