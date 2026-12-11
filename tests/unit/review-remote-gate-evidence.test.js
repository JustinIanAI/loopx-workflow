'use strict';
/**
 * Feature: acceptable-tree-l0-l1 — 远端 CI 双绿证据（F2 / Codex #issuecomment-7614308492）。
 *
 * 旧实现执行 `gh pr checks <pr> --json name,state,headSha`，但 `gh pr checks`
 * 根本没有 `headSha` 字段，命令恒 exit 1，`sourceB` 永远为 null。回归要求：
 *   - 以精确 HEAD 的 `commits/<head>/check-runs` 为唯一远端来源；
 *   - `Four Gates`（含 `Four Gates (Node 25)`）与 `Proof Freshness` 均 completed/success 才放行；
 *   - HEAD 漂移、红灯、in_progress、缺失、gh 失败一律不放行（绝不假绿）。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');

const review = require('../../lib/workflows/review');

const HEAD = 'a'.repeat(40);
const REPO = 'JustinIanAI/loopx-workflow';

function run(name, head, status, conclusion) {
  return { name, head_sha: head, status, conclusion };
}

function makeCtx(checkRuns, opts = {}) {
  const calls = [];
  return {
    calls,
    gh: {
      getRepo: () => ({ ok: true, repo: opts.repo || REPO }),
      tryExec: (args) => {
        calls.push(args);
        if (opts.ghFails) return { ok: false, status: 1, stdout: '', stderr: 'gh: Not Found' };
        return {
          ok: true,
          status: 0,
          stdout: typeof checkRuns === 'string' ? checkRuns : JSON.stringify({ total_count: (checkRuns || []).length, check_runs: checkRuns || [] }),
          stderr: '',
        };
      },
    },
  };
}

describe('fetchRemoteGateEvidence：精确 HEAD check-runs', () => {
  test('双绿 → 返回 SUCCESS / SUCCESS', () => {
    const ctx = makeCtx([
      run('Four Gates', HEAD, 'completed', 'success'),
      run('Four Gates (Node 25)', HEAD, 'completed', 'success'),
      run('Proof Freshness', HEAD, 'completed', 'success'),
      run('Reviewer Contract (loopx 2.4.2)', HEAD, 'completed', 'success'),
    ]);
    const r = review.fetchRemoteGateEvidence(ctx, 194, HEAD);
    assert.deepStrictEqual(r, { head: HEAD, fourGates: 'SUCCESS', proofFreshness: 'SUCCESS' });
    assert.match(String(ctx.calls[0].join(' ')), new RegExp(`repos/${REPO}/commits/${HEAD}/check-runs`));
    assert.ok(!ctx.calls[0].includes('pr'), '不得再使用 gh pr checks 的伪 headSha 字段');
  });

  test('HEAD 漂移（check run 属于别的 SHA）→ 两门均 MISSING，不放行', () => {
    const other = 'b'.repeat(40);
    const ctx = makeCtx([
      run('Four Gates', other, 'completed', 'success'),
      run('Proof Freshness', other, 'completed', 'success'),
    ]);
    const r = review.fetchRemoteGateEvidence(ctx, 194, HEAD);
    assert.deepStrictEqual(r, { head: HEAD, fourGates: 'MISSING', proofFreshness: 'MISSING' });
  });

  test('任一 Four Gates 红灯 → FAILURE（不放过 Node 25 变体）', () => {
    const ctx = makeCtx([
      run('Four Gates', HEAD, 'completed', 'success'),
      run('Four Gates (Node 25)', HEAD, 'completed', 'failure'),
      run('Proof Freshness', HEAD, 'completed', 'success'),
    ]);
    const r = review.fetchRemoteGateEvidence(ctx, 194, HEAD);
    assert.strictEqual(r.fourGates, 'FAILURE');
    assert.strictEqual(r.proofFreshness, 'SUCCESS');
  });

  test('in_progress → PENDING，不放行', () => {
    const ctx = makeCtx([
      run('Four Gates', HEAD, 'in_progress', null),
      run('Proof Freshness', HEAD, 'completed', 'success'),
    ]);
    const r = review.fetchRemoteGateEvidence(ctx, 194, HEAD);
    assert.strictEqual(r.fourGates, 'PENDING');
  });

  test('Proof Freshness 缺失 → MISSING，不放行', () => {
    const ctx = makeCtx([run('Four Gates', HEAD, 'completed', 'success')]);
    const r = review.fetchRemoteGateEvidence(ctx, 194, HEAD);
    assert.strictEqual(r.fourGates, 'SUCCESS');
    assert.strictEqual(r.proofFreshness, 'MISSING');
  });

  test('gh 失败 → null（sourceB 不成立）', () => {
    const ctx = makeCtx([], { ghFails: true });
    assert.strictEqual(review.fetchRemoteGateEvidence(ctx, 194, HEAD), null);
  });

  test('无法解析 repo → null', () => {
    const ctx = makeCtx([], { repo: '' });
    ctx.gh.getRepo = () => ({ ok: false, repo: '' });
    assert.strictEqual(review.fetchRemoteGateEvidence(ctx, 194, HEAD), null);
  });

  test('空 head → null', () => {
    const ctx = makeCtx([]);
    assert.strictEqual(review.fetchRemoteGateEvidence(ctx, 194, ''), null);
  });

  test('非法 JSON → null', () => {
    const ctx = makeCtx('not-json');
    assert.strictEqual(review.fetchRemoteGateEvidence(ctx, 194, HEAD), null);
  });
});
