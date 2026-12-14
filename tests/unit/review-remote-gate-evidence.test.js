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

// ---------------------------------------------------------------------------
// P2 Round 3 (Codex #issuecomment-7615668599): same-sha re-run must be judged by
// the LATEST check-run per name, so red→green recovers and green→red still blocks.
// ---------------------------------------------------------------------------
describe('checkRunState：同名 check-run 取最新一次（P2 Round 3）', () => {
  const NAME_RE = /^Four Gates/;
  const latest = (id, conclusion, at) => ({
    name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion, id, completed_at: at,
  });

  test('同 SHA 同名：旧 failure + 新 success → SUCCESS（红转绿恢复）', () => {
    const runs = [
      latest(100, 'failure', '2026-12-01T00:00:00Z'),
      latest(200, 'success', '2026-12-02T00:00:00Z'),
    ];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'SUCCESS');
  });

  test('同 SHA 同名：旧 success + 新 failure → FAILURE（绿转红仍阻断）', () => {
    const runs = [
      latest(100, 'success', '2026-12-01T00:00:00Z'),
      latest(200, 'failure', '2026-12-02T00:00:00Z'),
    ];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'FAILURE');
  });

  test('以 completed_at 判定，不依赖数组顺序（旧 failure 排在后面也恢复）', () => {
    const runs = [
      latest(200, 'success', '2026-12-02T00:00:00Z'),
      latest(100, 'failure', '2026-12-01T00:00:00Z'),
    ];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'SUCCESS');
  });

  test('id 区分最新一次：较大 id 的 in_progress 覆盖旧 success → PENDING', () => {
    const runs = [
      latest(100, 'success', '2026-12-01T00:00:00Z'),
      { name: 'Four Gates', head_sha: HEAD, status: 'in_progress', conclusion: null, id: 200, started_at: '2026-12-02T00:00:00Z' },
    ];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'PENDING');
  });

  test('无时间戳/id 时的同名冲突按 fail-closed 合并 → FAILURE', () => {
    const runs = [
      { name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'failure' },
      { name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'success' },
    ];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'FAILURE');
  });

  test('不同 name 各自取最新，任一最新为 FAILURE 仍 FAILURE', () => {
    const runs = [
      { name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'success', id: 10, completed_at: '2026-12-02T00:00:00Z' },
      { name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'failure', id: 5, completed_at: '2026-12-01T00:00:00Z' },
      { name: 'Four Gates (Node 25)', head_sha: HEAD, status: 'completed', conclusion: 'failure', id: 10, completed_at: '2026-12-02T00:00:00Z' },
    ];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'FAILURE');
  });

  test('别的 SHA 的重跑记录不参与判定 → MISSING', () => {
    const other = 'b'.repeat(40);
    const runs = [{ name: 'Four Gates', head_sha: other, status: 'completed', conclusion: 'success', id: 200 }];
    assert.strictEqual(review.checkRunState(runs, HEAD, NAME_RE), 'MISSING');
  });
});
