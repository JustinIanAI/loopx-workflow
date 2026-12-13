'use strict';
/**
 * Issue #176（B1/B2/B3）+ PR #207 Codex P3：CI 时序强校验、凭证绑定语义表、
 * 可复现只读命令清单、薄宿主 Reviewer 型号声明收口与 P3 归一化（先红后绿）。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');

const review = require('../../lib/workflows/review');
const promptBuilder = require('../../lib/review/prompt-builder');
const { normalizeResult } = require('../../lib/review/result-normalizer');
const { FlowFailure } = require('../../lib/workflows/runtime');

const HEAD = 'a'.repeat(40);

function run(status, conclusion, name = `check-${status}-${conclusion}`) {
  return { name, status, conclusion, head_sha: HEAD, id: 1, completed_at: '2026-12-13T00:00:00Z' };
}

describe('#176 B3：精确 HEAD 的 CI checks 必须全部 completed+success', () => {
  test('checks 为空 → fail-closed（绝不静默按通过处理）', () => {
    const ev = review.evaluateCiChecks([], HEAD);
    assert.strictEqual(ev.ok, false);
    assert.strictEqual(ev.code, 'ci_checks_empty');
  });

  test('仍有 pending / in_progress / queued → fail-closed', () => {
    for (const status of ['pending', 'in_progress', 'queued']) {
      const ev = review.evaluateCiChecks([run(status, null)], HEAD);
      assert.strictEqual(ev.ok, false, status);
      assert.strictEqual(ev.code, 'ci_checks_pending');
      assert.deepStrictEqual(ev.pending, [`check-${status}-null`]);
    }
  });

  test('非 success 结论 → ci_checks_failed（--allow-pending-ci 也不得豁免失败）', () => {
    const ev = review.evaluateCiChecks([run('completed', 'failure')], HEAD);
    assert.strictEqual(ev.ok, false);
    assert.strictEqual(ev.code, 'ci_checks_failed');
  });

  test('全部 completed+success → 通过', () => {
    const ev = review.evaluateCiChecks([run('completed', 'success', 'Four Gates'), run('completed', 'success', 'Proof Freshness')], HEAD);
    assert.strictEqual(ev.ok, true);
    assert.strictEqual(ev.code, 'ok');
  });

  test('其他 head 的 run 不计入（只核验精确 HEAD）', () => {
    const other = { ...run('completed', 'success'), head_sha: 'b'.repeat(40) };
    const ev = review.evaluateCiChecks([other], HEAD);
    assert.strictEqual(ev.ok, false);
    assert.strictEqual(ev.code, 'ci_checks_empty');
  });

  test('同 head 同名 check 重跑取最新：失败后成功 → 通过', () => {
    const oldFail = { ...run('completed', 'failure', 'Four Gates'), id: 1, completed_at: '2026-12-13T00:00:00Z' };
    const newPass = { ...run('completed', 'success', 'Four Gates'), id: 2, completed_at: '2026-12-13T01:00:00Z' };
    const ev = review.evaluateCiChecks([oldFail, newPass], HEAD);
    assert.strictEqual(ev.ok, true);
  });
});

describe('#176 B3：assertReviewCiReady 注入式断言', () => {
  function ctxWith(runs, ok = true) {
    return { gh: { getCommitCheckRuns: () => ({ ok, runs, error: ok ? undefined : 'boom' }) } };
  }

  test('空 checks → 抛 FlowFailure', () => {
    assert.throws(() => review.assertReviewCiReady(ctxWith([]), HEAD), (e) => e instanceof FlowFailure && /CI/.test(e.message));
  });

  test('pending → 默认抛；--allow-pending-ci 降级放行但保留诊断', () => {
    assert.throws(() => review.assertReviewCiReady(ctxWith([run('in_progress', null)]), HEAD), /CI/);
    const ev = review.assertReviewCiReady(ctxWith([run('in_progress', null)]), HEAD, { allowPendingCi: true });
    assert.strictEqual(ev.ok, true);
    assert.strictEqual(ev.waived, true);
  });

  test('注入式 reader 明确读回失败 → fail-closed（reader 合约）', () => {
    assert.throws(() => review.assertReviewCiReady(ctxWith([], false), HEAD), /CI|check-runs/);
  });

  test('无 check reader 的沙箱夹具 → 明确 skip（不静默按通过）', () => {
    const ev = review.assertReviewCiReady({ gh: {} }, HEAD);
    assert.strictEqual(ev.ok, true);
    assert.strictEqual(ev.skipped, 'no_check_reader');
  });

  // gh 替身通常对任意 `gh api` 回 `[]`/空输出/任意 JSON；真实 API 的
  // `--slurp` 必定返回 `[{"total_count":N,"check_runs":[...]}]`。前者显式记为
  // 未核验（WARN），后者按真实数据严格判定——绝不把替身载荷当成通过。
  function rawCtx(stdout) {
    return {
      gh: {
        getRepo: () => ({ ok: true, repo: 'o/r' }),
        tryExec: () => ({ ok: true, stdout, stderr: '' }),
      },
    };
  }

  test('gh 替身返回 [] / 空 / 非分页 JSON → 显式 skipped（未核验，不按通过）', () => {
    for (const stdout of ['', '[]', '[]\n', '"oops"', '{"check_runs":[]}', 'null']) {
      const ev = review.assertReviewCiReady(rawCtx(stdout), HEAD);
      assert.strictEqual(ev.ok, true, stdout);
      assert.strictEqual(ev.skipped, 'check_runs_unavailable', stdout);
    }
  });

  test('真实分页载荷：零 check_runs → fail-closed；全绿 → 通过；pending → 抛', () => {
    const emptyPage = JSON.stringify([{ total_count: 0, check_runs: [] }]);
    assert.throws(() => review.assertReviewCiReady(rawCtx(emptyPage), HEAD), /ci_checks_empty/);

    const green = JSON.stringify([{ total_count: 1, check_runs: [run('completed', 'success', 'Four Gates')] }]);
    assert.strictEqual(review.assertReviewCiReady(rawCtx(green), HEAD).ok, true);

    const pending = JSON.stringify([{ total_count: 1, check_runs: [run('in_progress', null, 'Proof Freshness')] }]);
    assert.throws(() => review.assertReviewCiReady(rawCtx(pending), HEAD), /ci_checks_pending/);
  });

  test('gh 端点读回失败（替身未实现该 api）→ 显式 skipped（未核验，不误杀也不按通过）', () => {
    const ctx = { gh: { getRepo: () => ({ ok: true, repo: 'o/r' }), tryExec: () => ({ ok: false, stdout: '', stderr: 'unexpected gh api' }) } };
    const ev = review.assertReviewCiReady(ctx, HEAD);
    assert.strictEqual(ev.ok, true);
    assert.strictEqual(ev.skipped, 'check_runs_unavailable');
  });

  test('F4：真实 GhClient 读取失败 → fail-closed（不再伪装成未核验）', () => {
    const { GhClient } = require('../../lib/adapters/gh');
    const gh = Object.create(GhClient.prototype);
    gh.getRepo = () => ({ ok: true, repo: 'o/r' });
    gh.tryExec = () => ({ ok: false, stdout: '', stderr: 'HTTP 500' });
    assert.throws(() => review.assertReviewCiReady({ gh }, HEAD), (e) => e instanceof FlowFailure && /check-runs|HTTP 500/.test(e.message));
  });
});

describe('#176 B3：authentic-review 独立启动的 CI 核验', () => {
  const vf = require('../../lib/review/verify-fixes');

  test('classifyPrChecksPayload：真实失败→error；替身空/非 JSON→unavailable；真实数组→checks', () => {
    assert.match(vf.classifyPrChecksPayload({ status: 1, stderr: 'no checks reported' }).error, /no checks reported/);
    for (const stdout of ['', 'Mock GH unknown command', '{"a":1}']) {
      assert.ok(vf.classifyPrChecksPayload({ status: 0, stdout }).unavailable, stdout);
    }
    assert.deepStrictEqual(
      vf.classifyPrChecksPayload({ status: 0, stdout: JSON.stringify([{ name: 'Four Gates', state: 'SUCCESS', bucket: 'pass' }]) }).checks,
      [{ name: 'Four Gates', state: 'SUCCESS', bucket: 'pass' }],
    );
  });

  test('F4：只有显式 unavailable 才记为未核验；status=0 的 [] 必须阻断', () => {
    const unavailable = vf.checkStandaloneCi({ fetchChecks: () => ({ checks: [], unavailable: 'empty_output' }) });
    assert.strictEqual(unavailable.ok, true);
    assert.strictEqual(unavailable.unavailable, true);

    let code = 0;
    vf.checkStandaloneCi({
      fetchChecks: () => ({ checks: [], error: null }),
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(code, 1, '真实空 checks 不得静默通过');
  });

  test('F4：classifyCheckRunsPayload 按精确 head_sha 过滤并区分替身/真实失败', () => {
    const green = JSON.stringify([{ total_count: 1, check_runs: [run('completed', 'success', 'Four Gates')] }]);
    assert.deepStrictEqual(
      vf.classifyCheckRunsPayload({ status: 0, stdout: green }, HEAD).checks,
      [{ name: 'Four Gates', state: 'SUCCESS', bucket: 'pass' }],
    );
    for (const stdout of ['', '[]', 'Mock GH unknown', '[{"nope":1}]']) {
      assert.ok(vf.classifyCheckRunsPayload({ status: 0, stdout }, HEAD).unavailable, stdout);
    }
    assert.match(vf.classifyCheckRunsPayload({ status: 1, stderr: 'HTTP 401' }, HEAD).error, /HTTP 401/);
  });

  test('真实空 checks（gh 非 0 退出带诊断）→ exit 非 0', () => {
    let code = 0;
    vf.checkStandaloneCi({
      fetchChecks: () => ({ checks: [], error: 'no checks reported on the branch' }),
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(code, 1);
  });

  test('pending → exit 非 0；--allow-pending-ci 才降级；failure 永不豁免', () => {
    let code = 0;
    vf.checkStandaloneCi({
      fetchChecks: () => ({ checks: [{ name: 'Four Gates', state: 'IN_PROGRESS', bucket: 'pending' }], error: null }),
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(code, 1);

    const waived = vf.checkStandaloneCi({
      fetchChecks: () => ({ checks: [{ name: 'Four Gates', state: 'IN_PROGRESS', bucket: 'pending' }], error: null }),
      allowPendingCi: true,
      log: () => {},
    });
    assert.strictEqual(waived.waived, true);

    code = 0;
    vf.checkStandaloneCi({
      fetchChecks: () => ({ checks: [{ name: 'Four Gates', state: 'FAILURE', bucket: 'fail' }], error: null }),
      allowPendingCi: true,
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(code, 1);
  });
});

describe('#176 B1+B2：凭证绑定语义表与只读命令清单固定注入提示词', () => {
  test('credentialBindingTable 覆盖 receipt/活证/标记/patch_id 四类绑定', () => {
    const table = promptBuilder.credentialBindingTable();
    assert.match(table, /change-quality receipt/);
    assert.match(table, /exact commit/);
    assert.match(table, /prove-freshness --verify-live/);
    assert.match(table, /review-summary/);
    assert.match(table, /review-verify/);
    assert.match(table, /patch_id_rebind/);
    assert.match(table, /node scripts\/prove-freshness\.js --verify-live/);
  });

  test('buildNativePrompt 注入绑定表与可复现只读命令清单', () => {
    const prompt = promptBuilder.buildNativePrompt({
      pr: 209,
      headOid: HEAD,
      branch: 'feat/v12',
      motivation: 'motivation',
      reviewTemplate: {
        sections: [{ label: '动机', minimum_prose_characters: 40, agent_instruction: 'x' }],
        output_hint: 'hint',
      },
      reviewPlan: { required_evidence_ids: [] },
      evidenceCommands: [],
      evidenceText: '',
      diff: '',
      priorFindings: [],
      evidenceContract: null,
      remoteChecks: [],
      remoteChecksError: null,
      artifactManifest: null,
    });
    assert.match(prompt, /凭证绑定语义表/);
    assert.match(prompt, /可复现只读验证命令清单/);
    assert.match(prompt, /loopx change-quality verify/);
  });
});

describe('PR #207 Codex P3：Reviewer 型号声明与 p3 归一化', () => {
  const base = () => ({
    schema_version: 'pull_request_review_result_v1',
    review_policy_revision: 7,
    target_exact_head: `209@${HEAD}`,
    verdict: 'APPROVE',
    findings: [],
    reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'wrong', declared_provider: 'wrong' },
  });

  test('宿主运行时声明变量覆盖模型自报型号', () => {
    const { result: out } = normalizeResult(base(), { env: { LOOPX_REVIEW_MODEL: 'gpt-5.1-codex', LOOPX_REVIEW_PROVIDER: 'openai' } });
    assert.strictEqual(out.reviewer.declared_model, 'gpt-5.1-codex');
    assert.strictEqual(out.reviewer.declared_provider, 'openai');
    assert.strictEqual(out.reviewer.declaration_source, 'self_reported');
  });

  test('reviewer 缺省时由宿主归一化填充（不伪造 runtime_reported）', () => {
    const input = base();
    delete input.reviewer;
    const { result: out } = normalizeResult(input, { env: { LOOPX_REVIEW_MODEL: 'm', LOOPX_REVIEW_PROVIDER: 'p' } });
    assert.deepStrictEqual(out.reviewer, {
      actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'm', declared_provider: 'p',
    });
  });

  test('p3 数组结构归一化并按 file|line|summary 去重', () => {
    const input = base();
    input.p3 = [
      { file: 'a.js', line: 1, summary: 'nit' },
      { id: 'X', severity: 'P3', file: 'a.js', line: 1, summary: 'nit' },
      { file: 'b.js', line: 2, summary: 'other' },
    ];
    const { result: out, repairs } = normalizeResult(input, { env: {} });
    assert.strictEqual(out.p3.length, 2);
    assert.ok(out.p3.every((p) => p.severity === 'P3'));
    assert.ok(repairs.some((r) => r.path === 'p3' && r.action === 'deduped_p3'));
  });
});
