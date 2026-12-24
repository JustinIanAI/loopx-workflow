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

test('authorization_mode 为空时 merge 非 0，不退回 reviewDecision', () => {
  const { dir } = setup({ mode: 'single_owner', decision: 'APPROVED' });
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: ''
  }));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /授权配置|authorization_mode/);
    assert.doesNotMatch(r.stdout + r.stderr, /审查决议确认/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('Mode B 拒绝非 accepted_by 的 Agent review 评论作为 head 证据（V1.1.2 KR1）', () => {
  const { dir, contractSha } = setup({
    mode: 'single_owner',
    pullReviews: '[]',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  const releaseOnly = JSON.parse(releaseComment(contractSha))
    .filter((c) => !String(c.body).includes('loopx-flow:review:'));
  const agentReview = {
    id: 99,
    created_at: '2026-01-03T00:00:00Z',
    body: 'Reviewer: model_agent\n\n## 动机\n...\n\n<!-- loopx-flow:review:1@' + HEAD.toLowerCase() + ' -->\n\nEnglish verdict: APPROVE\n',
    user: { login: 'agent' }
  };
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify(releaseOnly.concat([agentReview])));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /缺少真实 APPROVE|review/i);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});

test('Mode B 兼容 GitHub formal review COMMENTED 状态与多页 --paginate 输出', () => {
  const paginatedReviews = JSON.stringify([{ state: 'COMMENTED', commit_id: HEAD, user: { login: 'agent' } }])
    + '\n' + JSON.stringify([{ state: 'DISMISSED', commit_id: OLD, user: { login: 'other' } }]);
  const { dir, contractSha } = setup({
    mode: 'single_owner',
    pullReviews: paginatedReviews,
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  const paginatedComments = releaseComment(contractSha);
  fs.writeFileSync(path.join(dir, 'comments.json'), paginatedComments);
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

test('Mode B 支持 fix/issue-* 分支走 Gate2 merge，并从分支推导每 Issue Goal（contract_sha=none）', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(dir, 'issue-19-goal');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls, /pr-review --goal-id issue-19-goal --check-merge-readiness/);
    assert.match(calls, /goal-lifecycle --goal-id issue-19-goal/);
    assert.doesNotMatch(calls, /--goal-id\s+-goal/);
    // Issue 修复没有 Feature 胶囊，收尾措辞不能复用 Feature 语汇。
    assert.match(calls, /--reason Issue fix delivered/);
    assert.doesNotMatch(calls, /Feature delivered and archived/);
  } finally { h.cleanup(dir); }
});

test('merge --goal-id 显式覆盖分支推导，并原样传给 readiness 与补偿', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(dir, 'issue-19-goal');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1', '--goal-id', 'issue-19-goal'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls, /pr-review --goal-id issue-19-goal --check-merge-readiness/);
    assert.match(calls, /sync-global --goal-id issue-19-goal/);
  } finally { h.cleanup(dir); }
});

test('impact:R0 纯文档 PR 免收据但必须仍走 Gate2；出现代码文件即取消豁免', () => {
  const docs = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(docs.dir, { level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: '' }, ['docs/adr/0023-x.md']);
  try {
    const ok = h.run(docs.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /impact:R0/);
    assert.match(ok.stdout, /跳过 Goal 补偿步骤/, 'R0 没有 Goal，合入后不得对未登记 Goal 做补偿');
  } finally { h.cleanup(docs.dir); }

  const code = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(code.dir, { level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: '' }, ['bin/loopx-flow']);
  try {
    const blocked = h.run(code.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(blocked.status, 1);
    assert.match(blocked.stderr, /R0 豁免失效/);
  } finally { h.cleanup(code.dir); }

  // AGENTS.md 是 Agent 自动加载的指令面，改动可能改变行为，不能以 R0 免收据合入。
  const agents = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(agents.dir, { level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: '' }, ['AGENTS.md']);
  try {
    const blocked = h.run(agents.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(blocked.status, 1);
    assert.match(blocked.stderr, /R0 豁免失效/);
  } finally { h.cleanup(agents.dir); }
});

test('impact:R0 的白名单包含根级 GLOSSARY.md 与 specs/ 资产，但不含 AGENTS.md', () => {
  const docsFile = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(docsFile.dir, { level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: '' }, ['GLOSSARY.md', 'specs/features/x/04-contract.md']);
  try {
    const r = h.run(docsFile.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /impact:R0/);
  } finally { h.cleanup(docsFile.dir); }
});

test('R0 文档面按目录+扩展名判定：docs/ 下的 js、README-generator.mjs 仍是代码', () => {
  for (const codePath of ['docs/adr/render.js', 'README-generator.mjs']) {
    const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
    setImpact(dir, { level: 'R0', issue: 19, contract_impact: 'none', adrs: [], regression: [], rollback: '' }, [codePath]);
    try {
      const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.strictEqual(r.status, 1, `${codePath} 必须非 0\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /R0 豁免失效/);
    } finally { h.cleanup(dir); }
  }
});

test('Issue 正文里的 "goal_id" 文本不能劫持 merge 的 Goal 绑定（只认 loopx-meta 注释）', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({
    schema_version: '0.1', goals: [{ id: 'issue-19-goal' }, { id: 'other-goal' }]
  }, null, 2));
  const body = '## 动机\n\nIssue 正文里引用 "goal_id": "other-goal" 只是说明文字。\n\n' +
    '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->';
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({ body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }] }));
  fs.writeFileSync(path.join(dir, 'impact-paths.txt'), 'tests/unit/issues/issue-19.test.js\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls, /goal-lifecycle --goal-id issue-19-goal/);
    assert.doesNotMatch(calls, /goal-lifecycle --goal-id other-goal/, '正文里的 goal_id 文本不是声明');
  } finally { h.cleanup(dir); }
});

test('PR 正文读取失败 → merge 非 0（不得把已声明分级静默降级）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19', bodyFail: true });
  setImpact(dir, { level: 'R2', issue: 19, contract_impact: 'none', adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert' }, ['bin/loopx-flow']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /无法读取 PR #1 (正文|的 loopx-meta)/);
  } finally { h.cleanup(dir); }
});

test('PR 正文代码块/行内 code 里的示例标记不算 impact 声明', () => {
  const dir = setup({ mode: 'independent', headRef: 'fix/issue-19' }).dir;
  const example = '{"level":"R0","issue":77,"contract_impact":"none","adrs":[],"regression":[],"rollback":""}';
  const body = [
    '改动说明（示例，不要照抄）：',
    '',
    '```html',
    '<!-- loopx-impact: ' + example + ' -->',
    '```',
    '',
    '正文里也可以写 `<!-- loopx-impact: ' + example + ' -->` 作为说明。',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({ body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }] }));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    // 未声明的 R1 会继续走 Goal/收据门禁（未登记 Goal 同样阻断），
    // 关键是它不能被误读成 Issue #77 的 R0 声明。
    const out = r.stdout + r.stderr;
    assert.match(out, /缺少 loopx-impact 标记/, '示例标记被剥离后应视为未声明');
    assert.doesNotMatch(out, /属于 Issue #77/, '反引号里的示例不得被当作他人 Issue 的声明');
    assert.doesNotMatch(out, /impact:R0/, '示例 R0 不得生效');
  } finally { h.cleanup(dir); }
});

test('impact:R1 缺少随 PR 变更的复现测试 → merge 非 0', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, { level: 'R1', issue: 19, contract_impact: 'none', adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: '' }, ['bin/loopx-flow']);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /回归证据缺失/);
  } finally { h.cleanup(dir); }
});

test('impact:R2 的 ADR 接受判定认中文「状态」行，且 Proposed 仍阻断', () => {
  const accepted = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(accepted.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  });
  fs.writeFileSync(accepted.files.adr, '# ADR-0023\n\n- **状态**：Accepted\n');
  try {
    const r = h.run(accepted.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.doesNotMatch(r.stderr, /在 PR head 上为 Accepted/, '中文「状态」行必须被识别');
  } finally { h.cleanup(accepted.dir); }

  const proposed = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(proposed.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  });
  fs.writeFileSync(proposed.files.adr, '# ADR-0023\n\n- **状态**：Proposed\n');
  try {
    const r = h.run(proposed.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /在 PR head 上为 Accepted/);
  } finally { h.cleanup(proposed.dir); }
});

test('impact:R2 缺少 rollback 或非法 level → merge 非 0', () => {
  const noRollback = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(noRollback.dir, { level: 'R2', issue: 19, contract_impact: 'none', adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: '' });
  try {
    const r = h.run(noRollback.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /rollback/);
  } finally { h.cleanup(noRollback.dir); }

  const invalid = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(invalid.dir, { level: 'R9', issue: 19 });
  try {
    const r = h.run(invalid.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /loopx-impact 标记非法/);
  } finally { h.cleanup(invalid.dir); }
});

test('PR body 同时含 Issue 自带标记与生成标记时，按本 Issue 编号取生成的那一条', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  registerGoal(dir, 'issue-19-goal');
  const issueMarker = { level: 'R0', contract_impact: 'none', adrs: [], regression: [], rollback: '' };
  const generated = {
    level: 'R1', issue: 19, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  };
  const body = '<!-- loopx-impact: ' + JSON.stringify(issueMarker) + ' -->\n\n## 动机\n\nIssue 正文\n\n'
    + '<!-- loopx-impact: ' + JSON.stringify(generated) + ' -->';
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body, files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /impact:R1/, '必须读生成标记，而不是 Issue 正文自带的 R0');
  } finally { h.cleanup(dir); }
});

test('loopx-impact 标记的 issue 与分支不一致 → merge 非 0', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'fix/issue-19' });
  setImpact(dir, {
    level: 'R1', issue: 77, contract_impact: 'none',
    adrs: [], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /不一致/);
  } finally { h.cleanup(dir); }
});

test('本 PR 新增/修改的 ADR 不能自证：需 accepted_by 的 adr-accepted + head 授权评论', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(dir, 'issue-19-goal');
  setImpact(dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(dir + '/adr-content.md', '# ADR-0023\n\n- **状态**：Accepted\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const blocked = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /自证/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }

  const authed = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(authed.dir, 'issue-19-goal');
  setImpact(authed.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(authed.dir + '/adr-content.md', '# ADR-0023\n\n- **状态**：Accepted\n');
  const comment = JSON.parse(releaseComment('none'));
  const releaseEntry = comment.find((c) => c.body.includes('loopx-flow:release-authorization:'));
  releaseEntry.body += '\nadr-accepted: docs/adr/0023-x.md';
  fs.writeFileSync(path.join(authed.dir, 'comments.json'), JSON.stringify(comment));
  try {
    const r = h.run(authed.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /adr-accepted|授权评论/);
  } finally { h.cleanup(authed.dir); }
});

test('R1 标记声明 contract_impact=changed 同样要求 ADR 授权评论（不能借 R1 绕过）', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ ready: false, blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(dir, 'issue-19-goal');
  setImpact(dir, {
    level: 'R1', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(dir + '/adr-content.md', '# ADR-0023\n\n- **状态**：Accepted\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /自证|adr-accepted/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(dir); }
});
