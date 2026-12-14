'use strict';
/**
 * Feature: acceptable-tree-l0-l1 — `review` 本地 HEAD 与被审 headRefOid 强绑定
 * （P2 Round 3，Codex #issuecomment-7615668599）。
 *
 * 预审闸门读取的是**本地工作树**与 `base...HEAD` 分支 diff。若本地 checkout 停在
 * 另一个提交上，diff 可能为空（`changedFiles=[]`），李代桃僵地给出 `ok: true`。
 * 因此 `cmdReview` 必须在调用 `runPreReviewCheck` 之前比对
 * `git rev-parse HEAD` 与远端 PR `headRefOid`，不一致立即 fail-closed；
 * 该守卫不可被 `--allow-unverified-gates` 豁免。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');

const review = require('../../lib/workflows/review');
const preReview = require('../../lib/workflows/pre-review-check');

const LOCAL = 'a'.repeat(40);
const REMOTE = 'b'.repeat(40);

function makeCtx(localHead) {
  return {
    projectRoot: '/tmp/does-not-matter',
    env: {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'JustinIanAI/loopx-workflow' }),
      getPrSnapshot: () => ({
        ok: true,
        pr: {
          headRefOid: REMOTE,
          isDraft: false,
          body: '',
          files: [],
          comments: [],
          baseRefName: 'main',
        },
      }),
      // fetchRemoteGateEvidence swallows its own errors; this only proves the
      // guard fired *before* any remote gate fetch when the heads mismatch.
      tryExec: () => ({ ok: false, status: 1, stdout: '', stderr: 'not expected' }),
    },
    git: (args) => (args[0] === 'rev-parse' && args[1] === 'HEAD'
      ? { status: 0, stdout: `${localHead}\n`, stderr: '' }
      : { status: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` }),
    featureFromBranch: () => 'acceptable-tree-l0-l1',
    out: () => {},
    errt: () => {},
    runNodeModule: () => { throw new Error('不得在 HEAD 不一致时启动模型审查'); },
  };
}

function withPreReviewStub(stub, fn) {
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = stub;
  return Promise.resolve()
    .then(fn)
    .finally(() => { preReview.runPreReviewCheck = original; });
}

describe('cmdReview：本地 HEAD 必须等于 PR headRefOid（P2 Round 3）', () => {
  test('HEAD 不一致 → fail-closed，且绝不调用 preReview / 模型审查', async () => {
    let calls = 0;
    await withPreReviewStub(() => { calls += 1; return { ok: true, violations: [] }; }, async () => {
      const ctx = makeCtx(LOCAL);
      await assert.rejects(
        () => review.cmdReview(ctx, ['194']),
        (err) => {
          assert.match(String(err && err.message), /HEAD 不一致/);
          assert.match(String(err && err.message), new RegExp(LOCAL));
          assert.match(String(err && err.message), new RegExp(REMOTE));
          return true;
        },
      );
      assert.strictEqual(calls, 0, '错位工作树绝不得进入 preReview');
    });
  });

  test('HEAD 一致 → 正常进入 preReview（守卫不误伤正确提交）', async () => {
    let calls = 0;
    await withPreReviewStub(() => {
      calls += 1;
      return { ok: false, violations: ['stubbed-violation'] };
    }, async () => {
      const ctx = makeCtx(REMOTE);
      await assert.rejects(
        () => review.cmdReview(ctx, ['194']),
        /预审准入未通过/,
      );
      assert.strictEqual(calls, 1, 'HEAD 一致时必须实际执行 preReview');
    });
  });

  test('无法解析本地 HEAD → fail-closed，不得当作通过', async () => {
    let calls = 0;
    await withPreReviewStub(() => { calls += 1; return { ok: true, violations: [] }; }, async () => {
      const ctx = makeCtx(REMOTE);
      ctx.git = () => ({ status: 1, stdout: '', stderr: 'not a git repo' });
      await assert.rejects(
        () => review.cmdReview(ctx, ['194']),
        /无法解析本地 HEAD/,
      );
      assert.strictEqual(calls, 0);
    });
  });

  test('--allow-unverified-gates 不得豁免 HEAD 错位', async () => {
    let calls = 0;
    await withPreReviewStub(() => { calls += 1; return { ok: true, violations: [] }; }, async () => {
      const ctx = makeCtx(LOCAL);
      await assert.rejects(
        () => review.cmdReview(ctx, ['194', '--allow-unverified-gates']),
        /HEAD 不一致/,
      );
      assert.strictEqual(calls, 0);
    });
  });
});
