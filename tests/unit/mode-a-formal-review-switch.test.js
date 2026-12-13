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

const {
  FORMAL_REVIEW_EVENTS,
  FORMAL_REVIEW_STATE_BY_EVENT,
  formalEventForVerdict,
  resolveReviewMode,
  reviewMarker,
  submitFormalReview,
  publishReviewComment,
} = require('../../lib/review/host-delegation');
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
