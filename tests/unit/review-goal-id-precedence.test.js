'use strict';
/**
 * Round 2（Codex #issuecomment-7622767769）P2：
 * 显式 CLI `--goal-id` > PR 正文 `loopx-meta.goal_id` > 分支推导。
 * 通过 stub pre-review 让 `runHostDelegation --prepare` 走到原生 packet 拉取，
 * 断言实际传给 `loopx pr-review` 的 --goal-id。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const preReview = require('../../lib/workflows/pre-review-check');
const review = require('../../lib/workflows/review');

const HEAD = 'd'.repeat(40);
const META_BODY = '<!-- loopx-meta: {"goal_id":"thin-review-adapter-goal"} -->';

function sandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'review-goal-id-'));
}

function packetFor(pr = 196) {
  return {
    pull_requests: [{
      number: pr,
      head_oid: HEAD,
      review_action_kind: 'review',
      evidence_commands: [],
      review_template: {
        sections: [
          { label: '动机', minimum_prose_characters: 40 },
          { label: '改动思路', minimum_prose_characters: 80 },
          { label: '具体改动', minimum_prose_characters: 180 },
          { label: '对主干的风险', minimum_prose_characters: 120 },
          { label: '我的整体评价', minimum_prose_characters: 60 },
        ],
      },
      review_plan: { required_evidence_ids: [] },
    }],
  };
}

function makeCtx(root, calls, printed) {
  return {
    projectRoot: root,
    env: {},
    out: (line) => printed.push(String(line)),
    errt: () => {},
    featureFromBranch: () => 'thin-review-adapter',
    loopxRun: (args) => {
      calls.push(args.slice());
      return { status: 0, stdout: JSON.stringify(packetFor()), stderr: '' };
    },
    gh: {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      tryExec: () => ({ ok: true, stdout: '' }),
    },
  };
}

async function prepareWith(body, opts) {
  const root = sandbox();
  const calls = [];
  const printed = [];
  const original = preReview.runPreReviewCheck;
  // 只替换预审准入（本用例不验证 gate 收据），其余全部走真实实现。
  preReview.runPreReviewCheck = () => ({ ok: true, violations: [], lines: [] });
  try {
    const code = await review.runHostDelegation(
      makeCtx(root, calls, printed),
      { pr: 196, prepare: true, json: true, ...opts },
      { repo: 'o/r', head: HEAD, snap: { pr: { body } } },
    );
    const result = JSON.parse(printed.join(''));
    return { code, out: result, calls };
  } finally {
    preReview.runPreReviewCheck = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function packetGoalArgs(calls) {
  const args = calls.find((a) => a[0] === 'pr-review');
  assert.ok(args, '必须拉取原生 pr-review packet');
  const i = args.indexOf('--goal-id');
  return i >= 0 ? args[i + 1] : null;
}

test('P2：显式 --goal-id 与 PR 正文 loopx-meta 冲突时 Fail-Closed（不得静默覆盖）', async () => {
  await assert.rejects(
    () => prepareWith(META_BODY, { goalId: 'override-goal' }),
    /GOAL_BINDING_CONFLICT|Goal 绑定冲突/,
  );
});

test('P2：显式 --goal-id 与 PR 正文 loopx-meta 一致时使用显式值', async () => {
  const { out, calls } = await prepareWith(META_BODY, { goalId: 'thin-review-adapter-goal' });
  assert.strictEqual(out.status, 'prepared', JSON.stringify(out));
  assert.strictEqual(packetGoalArgs(calls), 'thin-review-adapter-goal');
});

test('P2：未传 --goal-id 时仍取 PR 正文 loopx-meta.goal_id', async () => {
  const { out, calls } = await prepareWith(META_BODY, {});
  assert.strictEqual(out.status, 'prepared', JSON.stringify(out));
  assert.strictEqual(packetGoalArgs(calls), 'thin-review-adapter-goal');
});

test('P2 / R1-F2：既无显式值也无 meta/契约时写路径 Fail-Closed，不再静默交给分支推导', async () => {
  await assert.rejects(
    () => prepareWith('no meta here', {}),
    /GOAL_LEGACY_WRITE_FORBIDDEN|review Goal 身份解析失败/,
  );
});


test('R6：本地 feature 分支审查 Issue PR 时按 PR headRefName 解析 issue-49-goal，不回落本地 Feature', async () => {
  const root = sandbox();
  const calls = [];
  const printed = [];
  let preOpts = null;
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = (c, o) => { preOpts = o; return { ok: true, violations: [], lines: [] }; };
  try {
    const ctx = makeCtx(root, calls, printed);
    ctx.featureFromBranch = () => 'billing';
    ctx.branch = () => 'feature/billing';
    const code = await review.runHostDelegation(
      ctx,
      { pr: 196, prepare: true, json: true },
      { repo: 'o/r', head: HEAD, snap: { pr: { headRefName: 'fix/issue-49', body: '' } } },
    );
    assert.strictEqual(code, 0);
    assert.strictEqual(packetGoalArgs(calls), 'issue-49-goal');
    assert.strictEqual(preOpts && preOpts.feature, '', 'Issue PR 预审 feature 必须为空，不得泄漏本地 billing');
    assert.strictEqual(preOpts && preOpts.branch, 'fix/issue-49');
    assert.strictEqual(preOpts && preOpts.goalId, 'issue-49-goal');
    const args = calls.find((a) => a[0] === 'pr-review') || [];
    assert.ok(!args.includes('--feature'), 'Issue PR 不得向 pr-review 传本地 Feature');
  } finally {
    preReview.runPreReviewCheck = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R6：detached HEAD（branch=HEAD）审查 Issue PR 仍按 PR headRefName 解析 Issue Goal', async () => {
  const root = sandbox();
  const calls = [];
  const printed = [];
  let preOpts = null;
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = (c, o) => { preOpts = o; return { ok: true, violations: [], lines: [] }; };
  try {
    const ctx = makeCtx(root, calls, printed);
    ctx.featureFromBranch = () => '';
    ctx.branch = () => 'HEAD';
    ctx.git = () => ({ status: 1, stdout: '', stderr: 'detached without ref' });
    const code = await review.runHostDelegation(
      ctx,
      { pr: 196, prepare: true, json: true },
      { repo: 'o/r', head: HEAD, snap: { pr: { headRefName: 'fast-fix/issue-49-1700000000', body: '' } } },
    );
    assert.strictEqual(code, 0);
    assert.strictEqual(packetGoalArgs(calls), 'issue-49-goal');
    assert.strictEqual(preOpts && preOpts.feature, '');
    assert.strictEqual(preOpts && preOpts.branch, 'fast-fix/issue-49-1700000000');
    assert.strictEqual(preOpts && preOpts.goalId, 'issue-49-goal');
  } finally {
    preReview.runPreReviewCheck = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R6：cmdReview 主入口在本地 feature 分支审查 Issue PR 时向模型管线传 issue-49-goal 且不带本地 Feature', async () => {
  const root = sandbox();
  const calls = [];
  const printed = [];
  let preOpts = null;
  let modelCall = null;
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = (c, o) => { preOpts = o; return { ok: true, violations: [], lines: [] }; };
  try {
    const ctx = makeCtx(root, calls, printed);
    ctx.featureFromBranch = () => 'billing';
    ctx.branch = () => 'feature/billing';
    ctx.env = {};
    ctx.gh = {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      getPrSnapshot: () => ({
        ok: true,
        pr: {
          headRefOid: HEAD, isDraft: false, headRefName: 'fix/issue-49', baseRefName: 'main',
          body: '', files: [{ path: 'lib/workflows/review.js' }], comments: [], reviews: [],
        },
      }),
      tryExec: () => ({ ok: false, status: 1, stdout: '', stderr: 'offline' }),
    };
    ctx.git = (args) => (args[0] === 'rev-parse' && args[1] === 'HEAD'
      ? { status: 0, stdout: `${HEAD}\n`, stderr: '' }
      : { status: 0, stdout: '', stderr: '' });
    ctx.runNodeModule = (file, args) => { modelCall = { file, args }; return { status: 0, stdout: '', stderr: '' }; };
    const code = await review.cmdReview(ctx, ['196']);
    assert.strictEqual(code, 0);
    assert.ok(modelCall && modelCall.file === 'lib/workflows/authentic-review.js');
    const args = modelCall.args;
    const gi = args.indexOf('--goal-id');
    assert.ok(gi >= 0 && args[gi + 1] === 'issue-49-goal', `模型管线 Goal 错误: ${args.join(' ')}`);
    assert.ok(!args.includes('--feature'), `模型管线不得携带本地 Feature: ${args.join(' ')}`);
    assert.strictEqual(preOpts && preOpts.feature, '');
    assert.strictEqual(preOpts && preOpts.branch, 'fix/issue-49');
    assert.strictEqual(preOpts && preOpts.goalId, 'issue-49-goal');
  } finally {
    preReview.runPreReviewCheck = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
