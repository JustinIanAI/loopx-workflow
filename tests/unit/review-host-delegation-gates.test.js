'use strict';
/**
 * P1-2 / P3-2（Codex Round 3，`#issuecomment-7624407707`）：宿主委派（`--prepare` /
 * `--submit`）必须与模型审查共用 ADR-0026 的 3 轮硬上限；宿主 `fetchDiff` 必须
 * 沿用 standalone 路径的 120s 超时，消除 30s `GhClient` 偶发 ETIMEDOUT。
 *
 * 用例全部通过注入 ctx / 预审桩驱动 `cmdReview`，零真实 gh / loopx / 模型调用。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const review = require('../../lib/workflows/review');
const preReview = require('../../lib/workflows/pre-review-check');

const PR = 196;
const HEAD = 'd'.repeat(40);
const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const H3 = 'c'.repeat(40);

function reviewMarker(head) {
  return `<!-- loopx-flow:review:${PR}@${head} -->`;
}

function reviewComment(head) {
  return `Reviewer: model_agent\n\nEnglish verdict: REQUEST_CHANGES\n\n${reviewMarker(head)}`;
}

function packet() {
  return {
    pull_requests: [{
      number: PR,
      head_oid: HEAD,
      review_action_kind: 'fresh_audit',
      evidence_commands: [],
    }],
  };
}

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-gates-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    single_owner_risk_acceptance: { accepted_by: 'owner' },
  }));
  execFileSync('git', ['add', 'loopx-workflow.config.json'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore' });
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * @param {{dir:string, comments?:string[], tryExec?:Function}} opts
 */
function makeCtx({ dir, comments = [], tryExec } = {}) {
  const ghCalls = [];
  const outs = [];
  const errts = [];
  const ctx = {
    projectRoot: dir,
    workflowRoot: path.resolve(__dirname, '../..'),
    env: {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      getPrSnapshot: () => ({
        ok: true,
        pr: {
          headRefOid: HEAD,
          isDraft: false,
          body: '',
          files: [],
          comments: comments.map((body) => ({ body, author: { login: 'owner' } })),
          baseRefName: 'main',
        },
      }),
      tryExec: (args, opts) => {
        ghCalls.push({ args, opts });
        if (tryExec) return tryExec(args, opts);
        if (args[0] === 'pr' && args[1] === 'diff') {
          return { ok: true, status: 0, stdout: 'diff --git a/x b/x\n+x\n', stderr: '' };
        }
        return { ok: false, status: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
      },
    },
    git: () => ({ status: 0, stdout: `${HEAD}\n`, stderr: '' }),
    featureFromBranch: () => 'thin-review-adapter',
    loopxRun: () => ({ status: 0, stdout: JSON.stringify(packet()), stderr: '' }),
    out: (msg) => outs.push(msg),
    errt: (msg) => errts.push(msg),
    runNodeModule: () => { throw new Error('宿主委派不得启动模型审查'); },
  };
  return { ctx, ghCalls, outs, errts };
}

function withPreReviewOk(stub, fn) {
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = stub || (() => ({ ok: true, violations: [] }));
  return Promise.resolve().then(fn).finally(() => { preReview.runPreReviewCheck = original; });
}

describe('P1-2：宿主委派通道严格执行 ADR-0026 复审轮次上限', () => {
  const cappedComments = [H1, H2, H3].map(reviewComment);

  test('--prepare：3 个不同 head 的历史 marker → fail-closed（退出码 2），不拉取 diff / 不物化工作包', async () => {
    const s = sandbox();
    try {
      const { ctx, ghCalls } = makeCtx({ dir: s.dir, comments: cappedComments });
      await assert.rejects(
        () => review.cmdReview(ctx, [String(PR), '--prepare']),
        (err) => {
          assert.strictEqual(err.exitCode, 2, '轮次上限必须退出码 2');
          assert.match(String(err.message), /已达到 3 轮复审上限/);
          assert.match(String(err.message), /--summary/);
          return true;
        },
      );
      assert.strictEqual(ghCalls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'diff').length, 0,
        '熔断后不得再拉取 PR diff');
    } finally {
      s.cleanup();
    }
  });

  test('--submit：历史 3 轮 + 当前新 head → fail-closed（退出码 2），不读草稿', async () => {
    const s = sandbox();
    try {
      const { ctx } = makeCtx({ dir: s.dir, comments: cappedComments });
      await assert.rejects(
        () => review.cmdReview(ctx, [String(PR), '--submit', path.join(s.dir, 'missing-draft.json')]),
        (err) => {
          assert.strictEqual(err.exitCode, 2);
          assert.match(String(err.message), /已达到 3 轮复审上限/);
          return true;
        },
      );
    } finally {
      s.cleanup();
    }
  });

  test('--prepare：当前精确 head 已在计数集合内 → 允许同 head 幂等准备', async () => {
    const s = sandbox();
    try {
      // 当前 head 已有 marker：即使不同 head 轮次已达上限，同 head 幂等操作仍放行。
      const { ctx, outs } = makeCtx({ dir: s.dir, comments: [H1, H2, HEAD].map(reviewComment) });
      await withPreReviewOk(null, async () => {
        const code = await review.cmdReview(ctx, [String(PR), '--prepare', '--goal-id', 'thin-review-adapter-goal']);
        assert.strictEqual(code, 0);
      });
      assert.ok(outs.some((m) => /只读评审工作包已物化/.test(m)), '同 head 必须放行到 prepare');
    } finally {
      s.cleanup();
    }
  });
});

describe('P3-2：宿主 fetchDiff 显式 120s 超时', () => {
  test('--prepare 的 gh pr diff 调用携带 timeout=120000（与 standalone 一致）', async () => {
    const s = sandbox();
    try {
      const diff = 'diff --git a/lib/review/a.js b/lib/review/a.js\n+y\n';
      const { ctx, ghCalls } = makeCtx({
        dir: s.dir,
        tryExec: (args) => (args[0] === 'pr' && args[1] === 'diff'
          ? { ok: true, status: 0, stdout: diff, stderr: '' }
          : { ok: false, status: 1, stdout: '', stderr: 'unexpected' }),
      });
      await withPreReviewOk(null, async () => {
        const code = await review.cmdReview(ctx, [String(PR), '--prepare', '--goal-id', 'thin-review-adapter-goal']);
        assert.strictEqual(code, 0);
      });
      const diffCall = ghCalls.find((c) => c.args[0] === 'pr' && c.args[1] === 'diff');
      assert.ok(diffCall, '必须调用 gh pr diff');
      assert.strictEqual(diffCall.opts && diffCall.opts.timeout, 120000,
        'fetchDiff 必须显式传 timeout: 120000');
    } finally {
      s.cleanup();
    }
  });
});
