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

test('P2：既无显式值也无 meta 时不注入 --goal-id（交给分支推导）', async () => {
  const { out, calls } = await prepareWith('no meta here', {});
  assert.strictEqual(out.status, 'prepared', JSON.stringify(out));
  assert.strictEqual(packetGoalArgs(calls), null);
});
