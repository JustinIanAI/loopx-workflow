'use strict';
/**
 * ADR-0012 Gate2 正式命令验收（merge / release-approve）。
 * 在临时 git 仓库运行真实 bin/loopx-flow；gh/loopx/分支保护脚本全部替身。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');

const FEATURE = 'gate2';
const HEAD = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const RISK = { accepted_by: 'owner', accepted_at: '2026-11-12T00:00:00Z' };

function setup(opts = {}) {
  const dir = h.makeSandbox('adr12-');
  const mode = opts.mode || 'independent';
  const capsule = h.writeCapsule(dir, FEATURE);
  const contractSha = capsule.contractSha;
  h.writeConfig(dir, mode, mode === 'single_owner' ? RISK : undefined);
  fs.writeFileSync(path.join(dir, 'scripts/setup-branch-protection.sh'), '#!/usr/bin/env bash\nexit $(cat "$(dirname "$0")/../bp-exit" 2>/dev/null || echo 0)\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bp-exit'), String(opts.bpExit || 0));

  const head = opts.head || HEAD;
  const headRef = opts.headRef || ('feature/' + FEATURE);
  const draft = opts.draft === true ? 'true' : 'false';
  const decision = opts.decision || 'APPROVED';
  const state = opts.state || 'OPEN';
  const reviews = opts.reviews || JSON.stringify(['pr-author', decision, draft, [{ author: { login: 'reviewer' }, commit: { oid: head }, state: 'APPROVED' }]]);
  const comments = opts.comments || '[]';
  const pullReviews = opts.pullReviews || JSON.stringify([{ state: 'COMMENT', commit_id: head }]);
  const readiness = opts.readiness || JSON.stringify({ ready: true, blocking_reasons: [] });
  const login = opts.login || 'owner';

  const files = { reviews: path.join(dir, 'reviews.json'), comments: path.join(dir, 'comments.json'), pullReviews: path.join(dir, 'pull-reviews.json'), readiness: path.join(dir, 'readiness.json'), mergeLog: path.join(dir, 'gh-merge.log'), impact: path.join(dir, 'impact.json'), body: path.join(dir, 'pr-body.txt'), paths: path.join(dir, 'impact-paths.txt') };
  fs.writeFileSync(files.paths, 'tests/unit/issues/issue-19.test.js\n');
  fs.writeFileSync(files.reviews, reviews);
  fs.writeFileSync(files.comments, comments);
  fs.writeFileSync(files.pullReviews, pullReviews);
  fs.writeFileSync(files.readiness, readiness);
  fs.writeFileSync(files.mergeLog, '');
  files.receipt = path.join(dir, 'receipt.json');
  fs.writeFileSync(files.receipt, JSON.stringify({ schema_version: 'change_quality_receipt_verification_v2', ok: opts.receiptOk === false ? false : true }));
  fs.writeFileSync(files.body, 'no marker');
  // merge 会回读 Issue 正文核对分级；默认正文不含 Impact 声明，具体用例可覆盖。
  files.issueBody = path.join(dir, 'issue-body.txt');
  fs.writeFileSync(files.issueBody, opts.issueBody === undefined ? 'Issue body' : opts.issueBody);
  // gh api contents 的原始文本（impact:R2 且 contract_impact=changed 时核验 ADR 状态）
  files.adr = path.join(dir, 'adr-content.md');
  fs.writeFileSync(files.adr, '');
  fs.writeFileSync(files.impact, JSON.stringify({
    body: '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->',
    files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));

  // fix/issue-* 分支的正文由 pr create --issue 生成，缺标记现在直接 fail-closed；
  // 默认给一份 R1 标记，具体用例可用 setImpact 覆盖。
  if (/^fix\/issue-[0-9]+/.test(headRef)) {
    const issueNo = Number(headRef.match(/^fix\/issue-([0-9]+)/)[1]);
    const defaultRegression = 'tests/unit/issues/issue-' + issueNo + '.test.js';
    const defaultBody = '<!-- loopx-impact: ' + JSON.stringify({
      level: 'R1', issue: issueNo, contract_impact: 'none', adrs: [], regression: [defaultRegression], rollback: 'revert'
    }) + ' -->';
    fs.writeFileSync(files.body, defaultBody);
    fs.writeFileSync(files.impact, JSON.stringify({ body: defaultBody, files: [{ path: defaultRegression }] }));
  }

  const gh = [
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "issue" && "$2" == "view" ]]; then cat "' + files.issueBody + '"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "' + login + '"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
    '  args="$*"',
    '  if [[ "$args" == *"reviews,author,reviewDecision,isDraft"* ]]; then cat "' + files.reviews + '"; exit 0; fi',
    '  if [[ "$args" == *"state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName"* ]]; then echo "' + state + '%%' + decision + '%' + head + '%' + headRef + '%main"; exit 0; fi',
    '  if [[ "$args" == *"body,files"* ]]; then cat "' + files.impact + '"; exit 0; fi',
    '  if [[ "$args" == *"--json body"* ]]; then ' + (opts.bodyFail ? 'exit 1' : 'cat "' + files.body + '"; exit 0') + '; fi',
    '  if [[ "$args" == *"--json files"* ]]; then ' + (opts.filesFail ? 'exit 1' : 'cat "' + files.paths + '"; exit 0') + '; fi',
    '  if [[ "$args" == *"headRefOid,headRefName,isDraft"* ]]; then echo "' + head + '%' + headRef + '%' + draft + '"; exit 0; fi',
    '  if [[ "$args" == *"isDraft"* ]]; then echo "' + draft + '"; exit 0; fi',
    '  if [[ "$args" == *"headRefOid"* ]]; then echo "' + head + '"; exit 0; fi',
    '  exit 0',
    'fi',
    'if [[ "$1" == "pr" && "$2" == "merge" ]]; then echo "merged $*" >> "' + files.mergeLog + '"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/pulls/"* && "$2" == *"/files"* ]]; then ' + (opts.filesFail ? 'exit 1' : 'cat "' + files.paths + '"; exit 0') + '; fi',
    'if [[ "$1" == "api" && "$2" == *"/contents/"* ]]; then cat "' + files.adr + '"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/issues/"* && "$2" == *"/comments"* ]]; then cat "' + files.comments + '"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/pulls/"* && "$2" == *"/reviews"* ]]; then cat "' + files.pullReviews + '"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "comment" ]]; then echo "commented" >> "' + files.mergeLog + '.comment"; exit 0; fi',
    'exit 0'
  ].join('\n');
  h.mockGh(dir, gh);

  const loopx = [
    'if [[ "$*" == *"check-merge-readiness"* ]]; then cat "' + files.readiness + '"; exit 0; fi',
    // R1/R2 合入前会重新核验 change-quality 严格收据；失败场景用 opts.receiptOk=false。
    'if [[ "$*" == *"change-quality verify"* ]]; then cat "' + files.receipt + '"; exit 0; fi',
    'exit 0'
  ].join('\n');
  h.mockLoopx(dir, loopx);

  return { dir, contractSha, files };
}

function releaseComment(contractSha, opts = {}) {
  const head = opts.head || HEAD;
  const body = '<!-- loopx-flow:release-authorization:1@' + head + ' -->\n' +
    'gate=2;mode=single_owner;head=' + head + ';contract_sha=' + contractSha + ';principal=owner;approved_at=2026-11-12T00:00:00Z;risk_acceptance=owner@2026-11-12T00:00:00Z';
  return JSON.stringify([{ body, user: { login: 'owner' } }]);
}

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
  const { dir, contractSha } = setup({ mode: 'single_owner', readiness: JSON.stringify({ blocking_reasons: ['status_checks_failed'] }) });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /Mode B readiness/);
  } finally { h.cleanup(dir); }
});

test('T8b Mode B readiness 命中 repository_merge_state_blocked → merge 非 0（不再忽略）', () => {
  const { dir, contractSha } = setup({ mode: 'single_owner', readiness: JSON.stringify({ blocking_reasons: ['repository_merge_state_blocked'] }) });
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] }),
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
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

test('Mode B 接受 Agent review issue comment（当前发布通道）作为 head 证据', () => {
  const { dir, contractSha } = setup({
    mode: 'single_owner',
    pullReviews: '[]',
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  const release = JSON.parse(releaseComment(contractSha));
  const agentReview = {
    body: 'Reviewer: model_agent\n\n## 动机\n...\n\n<!-- loopx-flow:review:1@' + HEAD.toLowerCase() + ' -->',
    user: { login: 'agent' }
  };
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify(release.concat([agentReview])));
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

test('Mode B 兼容 GitHub formal review COMMENTED 状态与多页 --paginate 输出', () => {
  const paginatedReviews = JSON.stringify([{ state: 'COMMENTED', commit_id: HEAD, user: { login: 'agent' } }])
    + '\n' + JSON.stringify([{ state: 'DISMISSED', commit_id: OLD, user: { login: 'other' } }]);
  const { dir, contractSha } = setup({
    mode: 'single_owner',
    pullReviews: paginatedReviews,
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  const paginatedComments = releaseComment(contractSha) + '\n' + JSON.stringify([]);
  fs.writeFileSync(path.join(dir, 'comments.json'), paginatedComments);
  try {
    const r = h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

function registerGoal(dir, gid) {
  fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({
    schema_version: '0.1', goals: [{ id: gid }]
  }, null, 2));
}

test('Mode B 支持 fix/issue-* 分支走 Gate2 merge，并从分支推导每 Issue Goal（contract_sha=none）', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1', '--goal-id', 'issue-19-goal'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls, /pr-review --goal-id issue-19-goal --check-merge-readiness/);
    assert.match(calls, /sync-global --goal-id issue-19-goal/);
  } finally { h.cleanup(dir); }
});

function setImpact(dir, marker, files = ['tests/unit/issues/issue-19.test.js']) {
  const body = marker ? `<!-- loopx-impact: ${JSON.stringify(marker)} -->` : 'no marker';
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body,
    files: files.map((file) => ({ path: file }))
  }));
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  // merge 现在用 `gh pr view --json files --jq` 取变更文件；替身必须回同样的集合。
  fs.writeFileSync(path.join(dir, 'impact-paths.txt'), files.join('\n') + '\n');
}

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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(authed.dir, 'issue-19-goal');
  setImpact(authed.dir, {
    level: 'R2', issue: 19, contract_impact: 'changed',
    adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert'
  }, ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md']);
  fs.writeFileSync(authed.dir + '/adr-content.md', '# ADR-0023\n\n- **状态**：Accepted\n');
  const comment = JSON.parse(releaseComment('none'));
  comment[0].body += '\nadr-accepted: docs/adr/0023-x.md';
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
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

test('issue_goal_registered 认 CODEX_HOME 下的全局 registry（与 doctor 同源）', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  h.write(dir, 'codexhome/loopx/registry.global.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-19-goal' }] }));
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1', CODEX_HOME: path.join(dir, 'codexhome') });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

test('fix/issue-* 的 Goal 优先取 PR body loopx-meta，分支默认值不得覆盖', () => {
  const { dir } = setup({
    mode: 'single_owner',
    headRef: 'fix/issue-19',
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  registerGoal(dir, 'custom-issue-goal');
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), '<!-- loopx-meta: {"goal_id":"custom-issue-goal"} -->\n' +
    '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->');
  fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment('none'));
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
    assert.match(calls, /pr-review --goal-id custom-issue-goal/);
    assert.doesNotMatch(calls, /--goal-id issue-19-goal/);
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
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
    readiness: JSON.stringify({ blocking_reasons: ['current_head_conclusion_not_approval'] })
  });
  fs.writeFileSync(path.join(mismatch.dir, 'comments.json'), releaseComment(mismatch.contractSha));
  try {
    const r = h.run(mismatch.dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /操作者身份校验失败/);
    assert.strictEqual(fs.readFileSync(path.join(mismatch.dir, 'gh-merge.log'), 'utf8'), '');
  } finally { h.cleanup(mismatch.dir); }

  // P2-1 source invariant: single_owner approve & release-approve enforce explicit read -r prompt
  const flowSrc = fs.readFileSync(path.join(h.PROJECT_ROOT, 'bin/loopx-flow'), 'utf8');
  assert.match(flowSrc, /签署 Gate1 契约授权[\s\S]*read -r confirm_reply/);
  assert.match(flowSrc, /签发 Gate2 发布授权[\s\S]*read -r confirm_reply/);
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

// ---------------------------------------------------------------------------
// W11b · cmd_merge 可选 goal-acceptance 校验（ADR-0012 决策 8 / ADR-0015 决策 4.3）
// 四场景：未启用 / 启用通过 / 启用失败阻断 / 未知 schema_version 或 CLI 异常
// ---------------------------------------------------------------------------
// 对外可见不可变接口：loopx-workflow.config.json 的 merge_goal_acceptance.enabled 配置项
// 与 loopx-flow merge --goal-acceptance / --no-goal-acceptance CLI flag。
// 缺少 binary-like 依赖（loopx 同构 gopass 二进制）的测试不得进入默认单测集，必须 mock。

function writeGoalAcceptanceConfig(dir, enabled) {
  const cfgPath = path.join(dir, 'loopx-workflow.config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (_) { cfg = { schema_version: 'loopx_workflow_config_v0' }; }
  cfg.schema_version = 'loopx_workflow_config_v0';
  cfg.merge_goal_acceptance = { enabled: !!enabled };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
}

function buildGoalAcceptanceMocks(opts = {}) {
  const { acceptStatus = 0, acceptBody = JSON.stringify({ schema_version: 'goal_acceptance_verification_result_v0', ok: true, verified: true }), capabilityStatus } = opts;
  // Returns pieces to splice into mockGh / mockLoopx
  return { acceptStatus, acceptBody, capabilityStatus };
}

test('W11b 未启用 goal-acceptance 时正常放行（默认关闭保持兼容）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  // 默认配置不含 merge_goal_acceptance.enabled
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    // 合法场景应走到 gh pr merge（此夹具期望成功）
    assert.strictEqual(r.status, 0, r.stdout + '\nSTDERR:\n' + r.stderr);
    const mergeLog = fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8');
    assert.match(mergeLog, /merged/, '未启用时应执行 gh pr merge');
  } finally { h.cleanup(dir); }
});

test('W11b 启用 goal-acceptance 且校验通过时放行', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  // Mock loopx goal-acceptance verify 成功
  // 需要覆盖沙箱中 .mockbin/loopx 的 goal-acceptance 分支
  const mockbinLoopx = path.join(dir, '.mockbin/loopx');
  const prev = fs.readFileSync(mockbinLoopx, 'utf8');
  // 从 HELP_PRELUDE 分支后新增 goal-acceptance verify 的 JSON 成功返回
  const acceptBody = JSON.stringify({ schema_version: 'goal_acceptance_verification_result_v0', ok: true, verified: true });
  const patched = prev.replace(
    `# ---- boundary ----`,
    `# ---- boundary ----
if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${acceptBody}'; exit 0; fi`
  );
  // 若没有边界标记，回退到直接拼接（保留原有 block 顺序，业务分支放在前面）
  let finalScript;
  if (patched === prev) {
    finalScript = prev + `
# goal-acceptance verify success stub (W11b)
if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${acceptBody}'; exit 0; fi
`;
  } else {
    finalScript = patched;
  }
  // 更可靠：重写 mock，使得 goal-acceptance verify 在通用匹配前命中
  // 读取 capability-stub 的 HELP_PRELUDE + 业务分支组合的正确顺序：
  // 我们直接用一个最小但通过 capability 探测的 shell 脚本：W11b 的启用场景先过 capability，再执行 verify
  const capabilityFile = path.join(dir, '.mockbin/loopx');
  // 使用 helpers/capability-stub 的完整帮助预热
  const stub = require('./helpers/capability-stub');
  const goalAcceptanceLogic = `if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${acceptBody}'; exit 0; fi
`;
  // 在 HELP_PRELUDE 之前插入 goal-acceptance 分支，保证校验逻辑优先于通配 help
  const original = fs.readFileSync(capabilityFile, 'utf8');
  // 重构：保留原始但在 args 判断后的第一行插入我们的分支
  // 简化：写入完整 mock：先匹配 goal-acceptance verify / pr-review readiness / gh 相关，再落到 help
  const readinessBody = fs.readFileSync(path.join(dir, 'readiness.json'), 'utf8');
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
${goalAcceptanceLogic}
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(capabilityFile, fullMock, { mode: 0o755 });

  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + '\nSTDERR:\n' + r.stderr + '\nCalls:\n' + (fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : ''));
    assert.match(r.stdout + r.stderr, /goal-acceptance.*通过|goal-acceptance.*校验通过/);
  } finally { h.cleanup(dir); }
});

test('W11b 启用 goal-acceptance 且校验失败时 fail-closed 阻断合入', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  const failBody = JSON.stringify({ schema_version: 'goal_acceptance_verification_result_v0', ok: false, error: 'acceptance check failed: smoke failed' });
  const stub = require('./helpers/capability-stub');
  const goalAcceptanceLogic = `if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${failBody}'; exit 0; fi
`;
  const capFile = path.join(dir, '.mockbin/loopx');
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
${goalAcceptanceLogic}
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(capFile, fullMock, { mode: 0o755 });

  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /goal-acceptance|blocking_reasons/, '失败时应输出 blocking_reasons');
    const mergeLog = fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8');
    assert.strictEqual(mergeLog, '', '阻断时不得调用 gh pr merge');
  } finally { h.cleanup(dir); }
});

test('W11b 启用 goal-acceptance 但遇未知 schema_version 或 CLI 异常时 fail-closed', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  const stub = require('./helpers/capability-stub');
  // 场景 A：未知 schema_version（白名单外）
  const unknownSchemaBody = JSON.stringify({ schema_version: 'goal_acceptance_verification_result_UNKNOWN', ok: true, verified: true });
  const goalAcceptanceUnknown = `if [[ "$*" == *"goal-acceptance verify"* && "$GOAL_ACCEPTANCE_SCENARIO" == "unknown_schema" ]]; then echo '${unknownSchemaBody}'; exit 0; fi
if [[ "$*" == *"goal-acceptance verify"* && "$GOAL_ACCEPTANCE_SCENARIO" == "cli_error" ]]; then echo "CLI error: goal not found" >&2; exit 1; fi
`;
  const capFile = path.join(dir, '.mockbin/loopx');
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
${goalAcceptanceUnknown}
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(capFile, fullMock, { mode: 0o755 });

  // A: 未知 schema → 阻断
  try {
    const r = h.run(dir, ['merge', '1'], { GOAL_ACCEPTANCE_SCENARIO: 'unknown_schema', LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + '\nSTDERR:\n' + r.stderr);
    assert.match(r.stderr, /schema_version|FAIL-CLOSED|blocking_reasons/i);
  } finally {
    // B: CLI 异常 → 阻断 （同一沙箱复用，需重写 scenario）
    const r2 = h.run(dir, ['merge', '1'], { GOAL_ACCEPTANCE_SCENARIO: 'cli_error', LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    try {
      assert.strictEqual(r2.status, 1, r2.stdout + '\nSTDERR:\n' + r2.stderr);
      assert.match(r2.stderr, /goal-acceptance|FAIL-CLOSED|CLI 异常/);
      const mergeLog = fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8');
      assert.strictEqual(mergeLog, '', '异常时不得合入');
    } finally { h.cleanup(dir); }
  }
});

test('W11b CLI flag --goal-acceptance 覆盖 config 关闭项（显式启用）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, false);
  const stub = require('./helpers/capability-stub');
  const failBody = JSON.stringify({ schema_version: 'goal_acceptance_verification_result_v0', ok: false, error: 'flag override check should block' });
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${failBody}'; exit 0; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), fullMock, { mode: 0o755 });
  try {
    // 即使 config 关闭，--goal-acceptance 显式启用应仍走校验并在失败时阻断
    const r = h.run(dir, ['merge', '1', '--goal-acceptance'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, 'CLI --goal-acceptance 应覆盖 config 关闭并触发阻断: ' + r.stdout + '\nSTDERR:' + r.stderr);
  } finally { h.cleanup(dir); }
});

test('W11b CLI flag --no-goal-acceptance 覆盖 config 启用项（显式关闭）', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  // 若被关闭，不应调用 goal-acceptance verify，正常放行
  const stub = require('./helpers/capability-stub');
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
# 即使有 goal-acceptance verify 的 stub，若关闭则不应命中
if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '{"schema_version":"goal_acceptance_verification_result_v0","ok":false,"error":"should not be called"}'; exit 0; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), fullMock, { mode: 0o755 });
  try {
    const r = h.run(dir, ['merge', '1', '--no-goal-acceptance'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, 'CLI --no-goal-acceptance 应覆盖 config 启用并放行: ' + r.stdout + '\nSTDERR:' + r.stderr);
  } finally { h.cleanup(dir); }
});

test('W11b 审查修复：acceptance_assessed=false 即使无 gaps 也必须 fail-closed 阻断', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  const stub = require('./helpers/capability-stub');
  // acceptance_assessed: false, acceptance_gaps: []
  const payload = JSON.stringify({
    schema_version: 'goal_acceptance_verification_result_v0',
    acceptance_assessed: false,
    acceptance_gaps: []
  });
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${payload}'; exit 0; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), fullMock, { mode: 0o755 });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, 'acceptance_assessed=false 必须阻断合入');
    assert.match(r.stderr, /acceptance_assessed=false/i);
  } finally { h.cleanup(dir); }
});

test('W11b 审查修复：未知 verdict (如 pending) 必须 fail-closed 阻断', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  const stub = require('./helpers/capability-stub');
  const payload = JSON.stringify({
    schema_version: 'goal_acceptance_verification_result_v0',
    verdict: 'pending'
  });
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
if [[ "$*" == *"goal-acceptance verify"* ]]; then echo '${payload}'; exit 0; fi
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${stub.HELP_PRELUDE}
exit 0
`;
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), fullMock, { mode: 0o755 });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, '未知 verdict 必须阻断合入');
    assert.match(r.stderr, /non-passing verdict/i);
  } finally { h.cleanup(dir); }
});

test('W11b 审查修复：capability probe 状态非 PASS (如 WARN) 必须 fail-closed 阻断', () => {
  const { dir } = setup({ mode: 'independent', headRef: 'feature/gate2' });
  writeGoalAcceptanceConfig(dir, true);
  const stub = require('./helpers/capability-stub');
  // 针对 goal-acceptance --help 返回缺少 --goal-id 的帮助文本，使得 goal.acceptance 探针判定为 WARN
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
  const fullMock = `#!/usr/bin/env bash
set -u
echo "$*" >> "${path.join(dir, 'loopx-calls.log')}"
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "${path.join(dir, 'readiness.json')}"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "${path.join(dir, 'receipt.json')}"; exit 0; fi
${helpPrelude}
exit 0
`;
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), fullMock, { mode: 0o755 });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, 'probe status WARN 必须阻断合入');
    assert.match(r.stderr, /status=WARN|capability unavailable/i);
  } finally { h.cleanup(dir); }
});

test('W11b 审查修复：observation_projection 不再属于 verify 白名单', () => {
  const { SCHEMA_WHITELIST } = require('../../lib/capability-probe');
  assert.ok(SCHEMA_WHITELIST['goal-acceptance.verify'], 'verify probe 应配置白名单');
  assert.deepStrictEqual(
    SCHEMA_WHITELIST['goal-acceptance.verify'].allowed,
    ['goal_acceptance_verification_result_v0', 'goal_acceptance_verify_result_v0'],
    '白名单不得包含 observation_projection'
  );
});

