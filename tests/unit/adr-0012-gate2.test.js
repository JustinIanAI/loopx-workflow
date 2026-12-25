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

test('T1 Mode A review commit != headRefOid → merge 非 0', () => {
  const { dir } = setup({ mode: 'independent', reviews: JSON.stringify(['pr-author', 'APPROVED', 'false', [{ author: { login: 'reviewer' }, commit: { oid: OLD }, state: 'APPROVED' }]]) });
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /Mode A|formal review/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('T2 Mode A readiness ready!=true → merge 非 0', () => {
  const { dir } = setup({ mode: 'independent', readiness: JSON.stringify({ ready: false, blocking_reasons: ['status_checks_failed'] }) });
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /readiness/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('T3 Mode B 缺 release-authorization 评论 → merge 非 0', () => {
  const { dir } = setup({ mode: 'single_owner' });
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /release-authorization/);
  } finally { h.cleanup(dir); }
});

test('T4 Gate1 评论不得继承为 Gate2 → merge 非 0', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner' });
  const gate1 = JSON.stringify([{ body: '<!-- loopx-flow:gate1-authorization:' + FEATURE + '@' + contractSha + ' -->\ngate=1;mode=independent;contract_sha=' + contractSha + ';approver=approver1', user: { login: 'approver1' } }]);
  fs.writeFileSync(path.join(dir, 'comments.json'), gate1);
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /release-authorization/);
  } finally { h.cleanup(dir); }
});

test('T5 Draft PR → merge 非 0', () => {
  const { dir } = setup({ mode: 'independent', draft: true });
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /Draft/);
  } finally { h.cleanup(dir); }
});

test('T6 分支保护失配 → merge 非 0 并给修复指令', () => {
  const { dir } = setup({ mode: 'independent', bpExit: 1 });
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /分支保护/);
    assert.match(r.stderr + r.stdout, /setup-branch-protection.sh --apply/);
  } finally { h.cleanup(dir); }
});

test('T7 Mode B 合法授权 + readiness 忽略列表 → merge 通过', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner', readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval', 'github_review_decision_not_approved'] }) });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

test('T8 Mode B readiness 命中允许列表 → merge 非 0', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner', readiness: JSON.stringify({ ready: false, blocking_reasons: ['status_checks_failed'] }) });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /Mode B readiness/);
  } finally { h.cleanup(dir); }
});

test('T8b Mode B readiness 命中 repository_merge_state_blocked → merge 非 0（不再忽略）', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner', readiness: JSON.stringify({ ready: false, blocking_reasons: ['repository_merge_state_blocked'] }) });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /repository_merge_state_blocked/);
  } finally { h.cleanup(dir); }
});

test('T9 Mode B readiness blocking_reasons 缺失 → merge 非 0', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner', readiness: JSON.stringify({ ready: true }) });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /Mode B readiness/);
  } finally { h.cleanup(dir); }
});

test('release-approve 非 TTY → 非 0', () => {
  const { dir } = setup({ mode: 'single_owner' });
  try {
    const r = h.run(dir, ['release-approve', '1']);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /TTY/);
  } finally { h.cleanup(dir); }
});

test('release-approve principal != accepted_by → 非 0', () => {
  const { dir } = setup({ mode: 'single_owner', login: 'other' });
  try {
    const r = h.run(dir, ['release-approve', '1']);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /accepted_by|principal/);
  } finally { h.cleanup(dir); }
});

test('R1 交付在合入前必须核验到该 Goal 的严格收据 → 缺失即 fail-closed', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] }),
    receiptOk: false
  });
  registerGoal(dir, 'issue-19-goal');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /未核验到 issue-19-goal 的 LoopX change-quality 严格收据/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '', '收据缺失时不得合入');
  } finally { h.cleanup(dir); }
});

test('fix/issue-* 的 PR 正文缺少 loopx-impact 标记 → fail-closed（不再默认按 R1 放行）', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(dir, 'issue-19-goal');
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), 'no marker');
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({ body: 'no marker', files: [{ path: 'tests/unit/issues/issue-19.test.js' }] }));
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /缺少 loopx-impact 标记/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('release-approve --prepare 读不到变更文件 → fail-closed（不产出缺 adr-accepted 的模板）', () => {
  const { dir } = setup({ mode: 'single_owner', filesFail: true });
  const marker = {
    level: 'R2', issue: 49, contract_impact: 'changed',
    adrs: ['docs/adr/0023-issue-impact-levels-and-fix-delivery.md'],
    regression: [], rollback: 'revert'
  };
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), '<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->');
  try {
    const r = h.run(dir, ['release-approve', '1', '--prepare']);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /无法读取 PR #1 的正文\/变更文件/);
  } finally { h.cleanup(dir); }
});

test('T8 自动化不得生成 author-owned 批准（静态断言）', () => {
  const src = fs.readFileSync(path.join(h.PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js'), 'utf8');
  assert.strictEqual(src.includes('--approve'), false, 'review 自动化不得使用 gh pr review --approve');
  assert.strictEqual(/event\s*:\s*['"]APPROVE['"]/.test(src), false, 'review 自动化不得发送 APPROVE event');
});

test('T9 已 MERGED 但缺 release-authorization → 记审计告警而非静默通过', () => {
  const { dir } = setup({ mode: 'single_owner', state: 'MERGED' });
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /审计告警/);
  } finally { h.cleanup(dir); }
});

test('配置损坏时 merge 非 0，不退回 reviewDecision，不调用 gh pr merge', () => {
  const { dir } = setup({ mode: 'single_owner', decision: 'APPROVED' });
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), '{');
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /授权配置|authorization_mode/);
    assert.doesNotMatch(r.stdout + r.stderr, /审查决议确认/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});
