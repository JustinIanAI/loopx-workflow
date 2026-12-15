'use strict';
/**
 * Feature: Mode A formal review 与 Mode B legacy upsert 的离线双轨验证
 * （REQ-GATE2-MODE-1，V1.2 Wave 1B）
 *
 * 验收点：
 *   - Mode B（single_owner）100% 向后兼容，仍走幂等 comment upsert；
 *   - Mode A（independent）必须已知调用者与 PR 作者，POST `pulls/<pr>/reviews`
 *     并精确绑定 `commit_id=head`，readback 校验 commit/state；
 *   - 同作者 APPROVE、commit 漂移、未知 actor 全部 fail-closed。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FORMAL_REVIEW_EVENTS,
  FORMAL_REVIEW_STATE_BY_EVENT,
  formalEventForVerdict,
  resolveReviewMode,
  reviewMarker,
  submitFormalReview,
  publishReviewComment,
  reviewWorkDir,
} = require('../../lib/review/host-delegation');
const review = require('../../lib/workflows/review');
const { getNode, testsForChangedFiles } = require('../../lib/domain/acceptance-tree');

const HEAD = 'b'.repeat(40);
const OTHER_HEAD = 'c'.repeat(40);

function fakeGh({
  postStatus = 0,
  readbackCommit = HEAD,
  readbackState = 'CHANGES_REQUESTED',
  readbackBody = null,
  omitBody = false,
  omitCommit = false,
  omitState = false,
} = {}) {
  const calls = [];
  let lastPostedBody = '';
  const exec = (args, opts = {}) => {
    calls.push({ args: args.slice(), input: opts.input });
    const joined = args.join(' ');
    if (args[0] === 'api' && args.includes('POST')) {
      if (postStatus !== 0) return { status: postStatus, stdout: '', stderr: 'HTTP 422 review rejected' };
      lastPostedBody = String(opts.input || '');
      return {
        status: 0,
        stdout: JSON.stringify({ id: 555, state: readbackState, commit_id: readbackCommit }),
        stderr: '',
      };
    }
    if (args[0] === 'api' && /\/pulls\/193\/reviews\/555$/.test(joined)) {
      const review = { id: 555 };
      if (!omitCommit) review.commit_id = readbackCommit;
      if (!omitState) review.state = readbackState;
      if (!omitBody) review.body = readbackBody === null ? lastPostedBody : readbackBody;
      return { status: 0, stdout: JSON.stringify(review), stderr: '' };
    }
    return { status: 1, stdout: '', stderr: `unexpected gh args: ${joined}` };
  };
  return { exec, calls };
}

test('1. 模式分流：默认 Mode B 幂等 upsert；Mode A 要求已知非作者 actor', () => {
  assert.deepStrictEqual(
    resolveReviewMode({ authorizationMode: 'single_owner', caller: 'author', prAuthor: 'author' }),
    { ok: true, mode: 'upsert', formal: false },
  );

  const independent = resolveReviewMode({ authorizationMode: 'independent', caller: 'reviewer', prAuthor: 'author' });
  assert.strictEqual(independent.ok, true);
  assert.strictEqual(independent.mode, 'formal');
  assert.strictEqual(independent.formal, true);
  assert.strictEqual(independent.selfAuthored, false);

  const selfReview = resolveReviewMode({ authorizationMode: 'independent', caller: 'AUTHOR', prAuthor: 'author' });
  assert.strictEqual(selfReview.ok, true);
  assert.strictEqual(selfReview.selfAuthored, true, '大小写不敏感识别同作者');

  for (const unknown of [
    { authorizationMode: 'independent' },
    { authorizationMode: 'independent', caller: 'reviewer' },
    { authorizationMode: 'independent', prAuthor: 'author' },
  ]) {
    const out = resolveReviewMode(unknown);
    assert.strictEqual(out.ok, false, '未知 actor 必须 fail-closed');
    assert.match(out.error, /requires a known caller login and PR author/);
  }
});

test('2. verdict → formal event / state 映射是固定契约', () => {
  assert.deepStrictEqual([...FORMAL_REVIEW_EVENTS], ['APPROVE', 'REQUEST_CHANGES', 'COMMENT']);
  assert.strictEqual(FORMAL_REVIEW_STATE_BY_EVENT.APPROVE, 'APPROVED');
  assert.strictEqual(FORMAL_REVIEW_STATE_BY_EVENT.REQUEST_CHANGES, 'CHANGES_REQUESTED');
  assert.strictEqual(FORMAL_REVIEW_STATE_BY_EVENT.COMMENT, 'COMMENTED');
  assert.strictEqual(formalEventForVerdict('APPROVE'), 'APPROVE');
  assert.strictEqual(formalEventForVerdict('approved'), 'APPROVE');
  assert.strictEqual(formalEventForVerdict('REQUEST_CHANGES'), 'REQUEST_CHANGES');
  assert.strictEqual(formalEventForVerdict('CHANGES_REQUESTED'), 'REQUEST_CHANGES');
  assert.strictEqual(formalEventForVerdict('COMMENT'), 'COMMENT');
  assert.strictEqual(formalEventForVerdict('unexpected'), 'COMMENT');
});

test('3. submitFormalReview 精确绑定 commit_id 并 readback 复核', () => {
  const { exec, calls } = fakeGh();
  const out = submitFormalReview({
    repo: 'o/r',
    pr: 193,
    headOid: HEAD,
    body: 'review body',
    event: 'REQUEST_CHANGES',
    exec,
  });
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.reviewId, 555);
  assert.strictEqual(out.mode, 'formal');
  assert.strictEqual(out.event, 'REQUEST_CHANGES');
  assert.strictEqual(out.state, 'CHANGES_REQUESTED');
  assert.strictEqual(out.commitId, HEAD);
  assert.strictEqual(out.readback, true);
  assert.strictEqual(out.body, 'review body', '必须返回远端 GET readback 的 body');

  assert.strictEqual(calls.length, 2, 'POST + readback 各一次');
  const post = calls[0];
  assert.deepStrictEqual(post.args.slice(0, 4), ['api', '-X', 'POST', 'repos/o/r/pulls/193/reviews']);
  assert.ok(post.args.includes(`commit_id=${HEAD}`), '必须传精确 commit_id');
  assert.ok(post.args.includes('event=REQUEST_CHANGES'));
  assert.ok(post.args.includes('body=@-'), '正文经 stdin 传入');
  assert.strictEqual(post.input, 'review body');
  assert.match(calls[1].args.join(' '), /repos\/o\/r\/pulls\/193\/reviews\/555$/);
});

test('4. 非法 commit_id 在调用 gh 之前就被拒绝', () => {
  const exec = () => { throw new Error('gh must not be called'); };
  for (const bad of ['', 'main', 'abc123', 'x'.repeat(41)]) {
    const out = submitFormalReview({ repo: 'o/r', pr: 193, headOid: bad, body: 'x', event: 'APPROVE', exec });
    assert.strictEqual(out.ok, false, `commit_id ${JSON.stringify(bad)} 必须被拒绝`);
    assert.match(out.error, /requires an exact commit_id/);
  }
});

test('5. readback commit 漂移按 stale 拒绝，绝不把旧审批准当成新 head', () => {
  const { exec } = fakeGh({ readbackCommit: OTHER_HEAD });
  const out = submitFormalReview({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'x', event: 'APPROVE', exec });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.stale, true);
  assert.match(out.error, /commit_id/);
});

test('6. readback state 与 event 不匹配时拒绝', () => {
  const { exec } = fakeGh({ readbackState: 'COMMENTED' });
  const out = submitFormalReview({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'x', event: 'APPROVE', exec });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /state COMMENTED != APPROVED/);
});

test('7. POST 失败时返回结构化错误，不伪造成功', () => {
  const { exec } = fakeGh({ postStatus: 1 });
  const out = submitFormalReview({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'x', event: 'COMMENT', exec });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /HTTP 422/);
});

test('8. publishReviewComment(mode=formal) 分流到 formal review API，不改 legacy upsert 路径', () => {
  const { exec, calls } = fakeGh();
  const out = publishReviewComment({
    repo: 'o/r',
    pr: 193,
    headOid: HEAD,
    body: 'review body',
    mode: 'formal',
    event: 'REQUEST_CHANGES',
    exec,
  });
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.mode, 'formal');
  assert.strictEqual(calls[0].args.slice(0, 4).join(' '), 'api -X POST repos/o/r/pulls/193/reviews');
  assert.ok(
    String(calls[0].input).includes(reviewMarker(193, HEAD)),
    'formal 发布正文必须携带 loopx-flow:review 标记',
  );
  assert.strictEqual(calls.some((c) => /issues\/193\/comments/.test(c.args.join(' '))), false, 'formal 模式不得写 issue comment');
});

test('9. GET readback 缺 body 时 fail-closed，不回退本地草稿', () => {
  const { exec } = fakeGh({ omitBody: true });
  const out = submitFormalReview({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'local draft', event: 'REQUEST_CHANGES', exec });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /readback missing body/);
});

test('10. GET readback 缺 commit_id / state 时 fail-closed，不回退 POST 响应', () => {
  const noCommit = fakeGh({ omitCommit: true });
  const outCommit = submitFormalReview({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'x', event: 'APPROVE', exec: noCommit.exec });
  assert.strictEqual(outCommit.ok, false, 'POST 有 commit_id 但 GET 缺失时也必须拒绝');
  assert.match(outCommit.error, /missing commit_id/);

  const noState = fakeGh({ omitState: true });
  const outState = submitFormalReview({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'x', event: 'APPROVE', exec: noState.exec });
  assert.strictEqual(outState.ok, false);
  assert.match(outState.error, /missing state/);
});

test('11. Mode A 单测归属 review-adapter，respond-report 归属 review-evidence（P3-1）', () => {
  const adapter = getNode('review-adapter');
  const evidence = getNode('review-evidence');
  assert.ok(adapter.unit_tests.includes('tests/unit/mode-a-formal-review-switch.test.js'));
  assert.strictEqual(evidence.unit_tests.includes('tests/unit/mode-a-formal-review-switch.test.js'), false);
  assert.ok(evidence.unit_tests.includes('tests/unit/respond-report.test.js'));
  assert.deepStrictEqual(adapter.input_refs.includes('lib/adapters/gh.js'), true);

  const selected = testsForChangedFiles(['lib/review/host-delegation.js']).tests;
  assert.ok(selected.includes('tests/unit/mode-a-formal-review-switch.test.js'), '单改 host-delegation 必须触发 Mode A 单测');
  const ghSelected = testsForChangedFiles(['lib/adapters/gh.js']).tests;
  assert.ok(ghSelected.includes('tests/unit/mode-a-formal-review-switch.test.js'), '单改 gh.js 必须触发 Mode A 单测');
});

// ---------------------------------------------------------------------------
// P1-1：生产 CLI 路径 `review.js runHostDelegation --submit` 端到端接线
// ---------------------------------------------------------------------------
function prose(n) {
  return '说明'.repeat(Math.ceil(n / 2)).slice(0, n);
}

function integrationBody(verdict) {
  return [
    'Reviewer: model_agent · model=codex · provider=openai · source=self_reported',
    '',
    `Reviewed head: ${HEAD}`,
    '## 动机',
    'operator sees a stuck job',
    'before it hangs; after it fails closed',
    'a precise error and no silent publish',
    'does not change the review template',
    prose(80),
    '## 改动思路',
    prose(160),
    '## 具体改动',
    '### 关键代码讲解',
    prose(360),
    '## 对主干的风险',
    prose(240),
    '## 我的整体评价',
    prose(120),
    `English verdict: ${verdict}`,
    '',
  ].join('\n');
}

function integrationPacket() {
  return {
    agent_response_contract: {
      review_execution_contract: {
        policy_revision: 7,
        evidence_requirements: [
          {
            evidence_id: 'problem_context',
            fields: ['affected_caller_or_operator', 'before_after_scenario', 'observable_outcome', 'non_goals'],
          },
          { evidence_id: 'change_proportionality', fields: ['architecture_assessment'] },
        ],
      },
    },
    pull_requests: [{
      number: 193,
      head_oid: HEAD,
      review_action_kind: 'fresh_audit',
      evidence_commands: [],
      motivation: 'a stuck review job',
      review_template: {
        sections: [
          { label: '动机', minimum_prose_characters: 40 },
          { label: '改动思路', minimum_prose_characters: 80 },
          { label: '具体改动', minimum_prose_characters: 180 },
          { label: '对主干的风险', minimum_prose_characters: 120 },
          { label: '我的整体评价', minimum_prose_characters: 60 },
        ],
      },
      review_plan: { required_evidence_ids: ['problem_context', 'change_proportionality'] },
    }],
  };
}

function integrationDraft(verdict) {
  return {
    schema_version: 'pull_request_review_result_v1',
    review_policy_revision: 7,
    target_exact_head: `193@${HEAD}`,
    verdict,
    evidence: {
      problem_context: {
        status: 'verified',
        affected_caller_or_operator: 'operator sees a stuck job',
        before_after_scenario: 'before it hangs; after it fails closed',
        observable_outcome: 'a precise error and no silent publish',
        non_goals: 'does not change the review template',
      },
      change_proportionality: {
        status: 'verified',
        architecture_assessment: {
          reason: 'the adapter reuses the native contract',
          current_pr_boundary: 'only the review adapter surface',
          validation_evidence: 'unit and integration tests',
        },
      },
    },
    review_body: integrationBody(verdict),
    reviewer: {
      actor_kind: 'model_agent',
      declaration_source: 'self_reported',
      declared_model: 'codex',
      declared_provider: 'openai',
    },
    findings: [],
  };
}

function integrationFixture(mode, { verdict = 'APPROVE', author = 'author' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-mode-a-e2e-'));
  const config = {
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: mode,
    ...(mode === 'single_owner'
      ? { single_owner_risk_acceptance: { accepted_by: 'owner', accepted_at: '2026-12-14T00:00:00Z' } }
      : {}),
  };
  fs.writeFileSync(path.join(root, 'loopx-workflow.config.json'), JSON.stringify(config, null, 2));
  const workDir = reviewWorkDir(root, 193, HEAD);
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(integrationPacket(), null, 2));
  const draftPath = path.join(root, 'draft.json');
  fs.writeFileSync(draftPath, JSON.stringify(integrationDraft(verdict), null, 2));
  return { root, workDir, draftPath, author, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function integrationCtx(fixture, calls, printed) {
  let postedReviewBody = '';
  let postedCommentBody = '';
  const tryExec = (args, opts = {}) => {
    calls.push({ args: args.slice(), input: opts.input });
    const joined = args.join(' ');
    if (args[0] === 'pr' && args.includes('headRefOid')) return { ok: true, stdout: JSON.stringify({ headRefOid: HEAD }) };
    if (args[0] === 'api' && joined.includes('user --jq .login')) return { ok: true, stdout: 'reviewer\n' };
    if (args[0] === 'api' && joined.includes('pulls/193/reviews') && args.includes('POST')) {
      postedReviewBody = String(opts.input || '');
      return { ok: true, stdout: JSON.stringify({ id: 555 }) };
    }
    if (args[0] === 'api' && /pulls\/193\/reviews\/555$/.test(joined)) {
      return {
        ok: true,
        stdout: JSON.stringify({ id: 555, commit_id: HEAD, state: 'APPROVED', body: postedReviewBody }),
      };
    }
    if (args[0] === 'api' && joined.includes('issues/193/comments?per_page=100')) return { ok: true, stdout: '[]' };
    if (args[0] === 'api' && joined.includes('issues/193/comments') && args.includes('POST')) {
      postedCommentBody = String(opts.input || '');
      return { ok: true, stdout: JSON.stringify({ id: 777 }) };
    }
    if (args[0] === 'api' && /issues\/comments\/777$/.test(joined)) {
      return { ok: true, stdout: JSON.stringify({ id: 777, body: postedCommentBody }) };
    }
    return { ok: false, stdout: '', stderr: `unexpected gh args: ${joined}` };
  };
  return {
    projectRoot: fixture.root,
    env: {},
    out: (line) => printed.push(String(line)),
    errt: () => {},
    featureFromBranch: () => 'v12-readable-evidence',
    loopxRun: (args) => {
      calls.push({ args: args.slice() });
      if (args[0] === 'pr-review' && args.includes('--check-result')) {
        return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: '' };
      }
      return { status: 0, stdout: JSON.stringify({}), stderr: '' };
    },
    gh: {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      getViewer: () => ({ ok: true, login: 'reviewer' }),
      tryExec,
    },
  };
}

async function runIntegration(mode, options = {}) {
  const fixture = integrationFixture(mode, options);
  const calls = [];
  const printed = [];
  try {
    const code = await review.runHostDelegation(
      integrationCtx(fixture, calls, printed),
      { pr: 193, submit: fixture.draftPath, json: true, goalId: 'v12-readable-evidence-goal' },
      { repo: 'o/r', head: HEAD, snap: { pr: { body: '', author: { login: fixture.author } } } },
    );
    const parsed = printed.length ? JSON.parse(printed.join('')) : {};
    return { code, out: parsed, calls, fixture };
  } finally {
    fixture.cleanup();
  }
}

test('P1-1 生产路径：independent + 非作者 APPROVE 真实 POST pulls/<pr>/reviews', async () => {
  const { code, out, calls } = await runIntegration('independent', { author: 'author' });
  assert.strictEqual(code, 0, JSON.stringify(out));
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.published.mode, 'formal');
  const post = calls.find((c) => c.args[0] === 'api' && c.args.includes('POST') && c.args.join(' ').includes('pulls/193/reviews'));
  assert.ok(post, '必须真实触发 POST pulls/193/reviews');
  assert.ok(post.args.includes(`commit_id=${HEAD}`));
  assert.ok(post.args.includes('event=APPROVE'));
  assert.ok(String(post.input).includes(reviewMarker(193, HEAD)), '发布正文必须携带 reviewMarker');
  const readback = calls.find((c) => /pulls\/193\/reviews\/555$/.test(c.args.join(' ')));
  assert.ok(readback, '必须 GET readback 复核 commit/state/body');
  assert.strictEqual(out.readback_check.mode, 'formal');
  assert.strictEqual(out.readback_check.commit_id, HEAD);
  assert.strictEqual(out.readback_check.state, 'APPROVED');
});

test('P1-1 生产路径：independent + 作者自批 APPROVE fail-closed 且零 POST', async () => {
  const { code, out, calls } = await runIntegration('independent', { author: 'reviewer' });
  assert.strictEqual(code, 1);
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.stage, 'authorization_mode');
  assert.strictEqual(
    calls.some((c) => c.args[0] === 'api' && c.args.includes('POST') && c.args.join(' ').includes('pulls/193/reviews')),
    false,
    '自批不得发出任何 formal review POST',
  );
});

test('P1-1 生产路径：single_owner 保持幂等 issue comment upsert', async () => {
  const { code, out, calls } = await runIntegration('single_owner');
  assert.strictEqual(code, 0, JSON.stringify(out));
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.published.mode, 'created');
  assert.strictEqual(
    calls.some((c) => c.args[0] === 'api' && c.args.includes('POST') && c.args.join(' ').includes('pulls/193/reviews')),
    false,
    'Mode B 不得写 formal review',
  );
  const comment = calls.find((c) => c.args[0] === 'api' && c.args.includes('POST') && c.args.join(' ').includes('issues/193/comments'));
  assert.ok(comment, 'Mode B 必须走 issue comment upsert');
  assert.ok(String(comment.input).includes(reviewMarker(193, HEAD)));
});
