'use strict';
/**
 * Issue #133：`loopx-flow review <pr> --verify-fixes` 独立验证周期（先红后绿）。
 *
 * 纯离线单测，覆盖 `lib/review/verify-fixes.js` 的确定性核心：
 *   - 前置硬门槛：对抗审查必须用满 max_rounds 且存在精确 HEAD 严格收据；
 *   - 最多 2 个验证周期，同 HEAD 重跑幂等不增周期；
 *   - findings manifest hash 稳定、可复算、防删除/重排复用；
 *   - 逐条核销：fixed 分级证据、declined 仅人类、reproducible 未闭环 fail-closed；
 *   - 禁止压制新 P0/P1（立即 NOT_VERIFIED），新 P2/P3 只记录。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const vf = require('../../lib/review/verify-fixes');
const rg = require('../../lib/review-governance');
const review = require('../../lib/workflows/review');
const pipelineSteps = require('../../lib/review/pipeline-steps');
const hostDelegation = require('../../lib/review/host-delegation');

const PR = 209;
const HEAD1 = 'a'.repeat(40);
const HEAD2 = 'b'.repeat(40);
const HEAD3 = 'c'.repeat(40);

function finding(over = {}) {
  return {
    id: 'F1', severity: 'P1', file: 'lib/x.js', line: 10,
    summary: 'missing fail-closed guard', status: 'reproducible', ...over,
  };
}

function report(head, findings) {
  return { head: String(head).toLowerCase(), findings };
}

describe('#133 manifest hash：稳定、可复算、防重排/删除复用', () => {
  test('同一组未闭环 P0–P2 在重排/跨轮后哈希一致', () => {
    const a = report(HEAD1, [finding({ id: 'F2', file: 'b.js', line: 2 }), finding({ id: 'F1', file: 'a.js', line: 1 })]);
    const b = report(HEAD2, [finding({ id: 'F9', file: 'a.js', line: 1 }), finding({ id: 'F8', file: 'b.js', line: 2 })]);
    assert.strictEqual(vf.computeFindingsManifestHash([a]), vf.computeFindingsManifestHash([b]));
  });

  test('条目被删除或语义改变时哈希不同（无法复用旧验证）', () => {
    const base = report(HEAD1, [finding({ file: 'a.js' }), finding({ id: 'F2', file: 'b.js' })]);
    const deleted = report(HEAD1, [finding({ file: 'a.js' })]);
    const changed = report(HEAD1, [finding({ file: 'a.js', summary: 'different defect' }), finding({ id: 'F2', file: 'b.js' })]);
    const h = vf.computeFindingsManifestHash([base]);
    assert.notStrictEqual(h, vf.computeFindingsManifestHash([deleted]));
    assert.notStrictEqual(h, vf.computeFindingsManifestHash([changed]));
  });

  test('已闭环（fixed/obsolete/declined+evidence）不进入 manifest；P3 永不进入', () => {
    const rep = report(HEAD1, [
      finding({ id: 'A', file: 'a.js', status: 'fixed', evidence: 'tests/unit/a.test.js' }),
      finding({ id: 'B', file: 'b.js', status: 'obsolete', evidence: 'code removed' }),
      finding({ id: 'C', file: 'c.js', status: 'declined', evidence: 'accepted by owner' }),
      finding({ id: 'D', file: 'd.js', severity: 'P3' }),
    ]);
    assert.deepStrictEqual(vf.collectOpenBlockingFindings([rep]), []);
    assert.strictEqual(vf.computeFindingsManifestHash([rep]), vf.computeFindingsManifestHash([]));
  });

  test('与 review-governance 线上 findings 解析一致（end-to-end hash）', () => {
    const body = `<!-- loopx-flow:review:${PR}@${HEAD1} -->\nEnglish verdict: REQUEST_CHANGES\n\n`
      + rg.buildFindingsMarker({ pr: PR, head: HEAD1, verdict: 'REQUEST_CHANGES', findings: [finding()] });
    const reports = rg.extractReports([body], PR);
    const expected = vf.computeFindingsManifestHash([{ head: HEAD1, findings: reports[0].findings }]);
    assert.strictEqual(vf.computeFindingsManifestHash(reports), expected);
  });
});

describe('#133 前置硬门槛：用满轮次 + 精确 HEAD 严格收据', () => {
  test('常规对抗审查未用满 max_rounds → fail-closed', () => {
    const r = vf.prerequisiteCheck({ rounds: 2, maxRounds: 3, receiptOk: true });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'rounds_not_exhausted');
  });

  test('用满轮次但当前 HEAD 无严格 change-quality 收据 → fail-closed', () => {
    const r = vf.prerequisiteCheck({ rounds: 3, maxRounds: 3, receiptOk: false });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'strict_receipt_missing');
  });

  test('用满轮次且收据有效 → 放行', () => {
    const r = vf.prerequisiteCheck({ rounds: 3, maxRounds: 3, receiptOk: true });
    assert.deepStrictEqual(r, { ok: true, code: 'ok' });
  });
});

describe('#133 最多 2 个验证周期（同 HEAD 幂等）', () => {
  test('首个新 HEAD → cycle 1', () => {
    const r = vf.nextVerifyCycle({ verifiedHeads: [], head: HEAD1 });
    assert.deepStrictEqual(r, { ok: true, cycle: 1, idempotent: false });
  });

  test('同 HEAD 重跑 → 幂等，不增加周期', () => {
    const r = vf.nextVerifyCycle({ verifiedHeads: [HEAD1], head: HEAD1 });
    assert.deepStrictEqual(r, { ok: true, cycle: 1, idempotent: true });
  });

  test('第二个新 HEAD → cycle 2', () => {
    const r = vf.nextVerifyCycle({ verifiedHeads: [HEAD1], head: HEAD2 });
    assert.deepStrictEqual(r, { ok: true, cycle: 2, idempotent: false });
  });

  test('第三个新 HEAD → 超限 fail-closed（升级人工）', () => {
    const r = vf.nextVerifyCycle({ verifiedHeads: [HEAD1, HEAD2], head: HEAD3 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'verify_cycle_exceeded');
  });
});

describe('#133 逐条核销与分级证据硬约束', () => {
  const prior = [
    { key: vf.normalizeFindingKey(finding({ file: 'a.js', line: 1 })), severity: 'P0', file: 'a.js', line: 1, summary: finding().summary },
    { key: vf.normalizeFindingKey(finding({ file: 'b.js', line: 2, severity: 'P2' })), severity: 'P2', file: 'b.js', line: 2, summary: finding().summary },
  ];

  function item(key, over = {}) {
    return { key, status: 'fixed', evidence: 'see below', code_refs: ['lib/a.js:42'], ...over };
  }

  test('P0/P1 fixed 缺可复跑测试/命令 → fail-closed', () => {
    const out = vf.evaluateVerification({
      priorFindings: [prior[0]],
      items: [item(prior[0].key, { evidence: 'looks fine', code_refs: ['lib/a.js:42'] })],
      newFindings: [],
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.verdict, 'NOT_VERIFIED');
    assert.ok(out.errors.some((e) => e.code === 'fixed_missing_evidence' && e.key === prior[0].key));
  });

  test('P0/P1 fixed 带测试命令 + 代码引用 → 通过', () => {
    const out = vf.evaluateVerification({
      priorFindings: [prior[0]],
      items: [item(prior[0].key, { evidence: 'node --test tests/unit/a.test.js', code_refs: ['lib/a.js:42'] })],
      newFindings: [],
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out.errors));
    assert.strictEqual(out.verdict, 'APPROVE');
  });

  test('P2 fixed 带代码引用 + 可复核断言 → 通过；缺断言 → fail-closed', () => {
    const ok = vf.evaluateVerification({
      priorFindings: [prior[1]],
      items: [item(prior[1].key, { evidence: 'assert throws on empty', code_refs: ['lib/b.js:9'] })],
      newFindings: [],
    });
    assert.strictEqual(ok.ok, true, JSON.stringify(ok.errors));

    const bad = vf.evaluateVerification({
      priorFindings: [prior[1]],
      items: [item(prior[1].key, { evidence: 'looks fine', code_refs: ['lib/b.js:9'] })],
      newFindings: [],
    });
    assert.strictEqual(bad.ok, false);
  });

  test('模型自行宣布 declined → fail-closed；人类 accepted_by 才允许', () => {
    const selfDeclined = vf.evaluateVerification({
      priorFindings: [prior[0]],
      items: [item(prior[0].key, { status: 'declined', evidence: 'not a bug' })],
      newFindings: [],
    });
    assert.strictEqual(selfDeclined.ok, false);
    assert.ok(selfDeclined.errors.some((e) => e.code === 'declined_requires_human'));

    const human = vf.evaluateVerification({
      priorFindings: [prior[0]],
      items: [item(prior[0].key, { status: 'declined', evidence: 'owner accepted risk' })],
      newFindings: [],
      acceptedBy: 'owner',
    });
    assert.strictEqual(human.ok, true, JSON.stringify(human.errors));
  });

  test('任一条 reproducible 未闭环 → NOT_VERIFIED', () => {
    const out = vf.evaluateVerification({
      priorFindings: [prior[0]],
      items: [item(prior[0].key, { status: 'reproducible', evidence: 'still reproduces on HEAD' })],
      newFindings: [],
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.verdict, 'NOT_VERIFIED');
  });

  test('遗漏已知 finding → fail-closed', () => {
    const out = vf.evaluateVerification({
      priorFindings: prior,
      items: [item(prior[0].key, { evidence: 'node --test tests/unit/a.test.js' })],
      newFindings: [],
    });
    assert.strictEqual(out.ok, false);
    assert.ok(out.errors.some((e) => e.code === 'missing_disposition' && e.key === prior[1].key));
  });
});

describe('#133 禁止压制新 P0/P1；新 P2/P3 只记录', () => {
  test('验证轮发现新 P1 → 立即 NOT_VERIFIED 升级人工', () => {
    const out = vf.evaluateVerification({
      priorFindings: [],
      items: [],
      newFindings: [{ severity: 'P1', file: 'lib/new.js', line: 1, summary: 'new regression' }],
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.verdict, 'NOT_VERIFIED');
    assert.strictEqual(out.new_p0_p1.length, 1);
  });

  test('新 P2 记入非阻塞 backlog、P3 只记录一次，均不阻断', () => {
    const out = vf.evaluateVerification({
      priorFindings: [],
      items: [],
      newFindings: [
        { severity: 'P2', file: 'lib/p2.js', line: 1, summary: 'backlog item' },
        { severity: 'P3', file: 'lib/p3.js', line: 2, summary: 'nit' },
        { severity: 'P3', file: 'lib/p3.js', line: 2, summary: 'nit' },
      ],
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out.errors));
    assert.strictEqual(out.backlog_p2.length, 1);
    assert.strictEqual(out.recorded_p3.length, 1, 'P3 必须去重只记录一次');
  });
});

describe('#133 review-verify 标记：绑定与 JSON 往返自校验', () => {
  test('build/parse round-trip 保留全部绑定字段', () => {
    const payload = {
      pr: PR, head: HEAD1, verify_cycle: 1, manifest_hash: 'f'.repeat(64),
      receipt_id: 'cqr_test', verdict: 'APPROVE', items: [{ key: 'a.js|1|x', status: 'fixed' }], new_p0_p1: [],
    };
    const text = vf.buildReviewVerifyMarker(payload);
    assert.match(text, /<!-- loopx-review-verify: \{/);
    const parsed = vf.parseReviewVerifyMarker(text);
    assert.deepStrictEqual(parsed, {
      schema_version: vf.VERIFY_FIXES_SCHEMA,
      pr: PR, head: HEAD1, verify_cycle: 1, manifest_hash: 'f'.repeat(64),
      receipt_id: 'cqr_test', verdict: 'APPROVE', items: [{ key: 'a.js|1|x', status: 'fixed' }], new_p0_p1: [],
    });
  });

  test('围栏代码块中的 marker 不被解析', () => {
    const text = `\`\`\`\n<!-- loopx-review-verify: {"schema_version":"${vf.VERIFY_FIXES_SCHEMA}"} -->\n\`\`\``;
    assert.strictEqual(vf.parseReviewVerifyMarker(text), null);
  });

  test('review-verify flow marker 只统计同一 PR 的去重 head', () => {
    const bodies = [
      `<!-- loopx-flow:review-verify:${PR}@${HEAD1} -->`,
      `<!-- loopx-flow:review-verify:${PR}@${HEAD1} -->`,
      `<!-- loopx-flow:review-verify:${PR}@${HEAD2} -->`,
      `<!-- loopx-flow:review-verify:999@${HEAD3} -->`,
    ];
    assert.deepStrictEqual(vf.parseVerifyFlowMarkers(bodies, PR), [HEAD1, HEAD2]);
  });
});

// ---------------------------------------------------------------------------
// PR #210 Round 1（Codex F1/F3/F4/F5 + P3×2）：反事实回归
// ---------------------------------------------------------------------------

describe('#133 F5：标记安全编解码与证据收紧', () => {
  test('CF9：含围栏代码块/反引号/花括号的 evidence 往返自校验通过', () => {
    const payload = {
      pr: PR, head: HEAD1, verify_cycle: 1, manifest_hash: 'a'.repeat(64), receipt_id: 'cqr_x',
      verdict: 'APPROVE',
      items: [{
        key: 'lib/a.js|1|guard', status: 'fixed',
        evidence: '```sh\nnpm test --> ok {x}\n```\n`inline` <!-- -->',
      }],
      new_p0_p1: [],
    };
    const text = vf.buildReviewVerifyMarker(payload);
    assert.deepStrictEqual(vf.parseReviewVerifyMarker(text), {
      schema_version: vf.VERIFY_FIXES_SCHEMA,
      ...payload,
    });
  });

  test('重复键 JSON 视为无效标记（fail-closed）', () => {
    const text = `<!-- loopx-review-verify: {"schema_version":"${vf.VERIFY_FIXES_SCHEMA}","pr":${PR},"pr":210} -->`;
    assert.strictEqual(vf.parseReviewVerifyMarker(text), null);
  });

  test('newFindings 小写 p1 必须立即 NOT_VERIFIED', () => {
    const out = vf.evaluateVerification({
      priorFindings: [], items: [],
      newFindings: [{ severity: 'p1', file: 'lib/a.js', line: 1, summary: 'lowercase critical' }],
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.verdict, 'NOT_VERIFIED');
    assert.strictEqual(out.new_p0_p1.length, 1);
  });

  test('同一 key 重复条目拒绝（后条不得覆盖 reproducible）', () => {
    const prior = [{ key: 'lib/a.js|1|guard', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'guard' }];
    const fixed = { key: prior[0].key, status: 'fixed', evidence: 'lib/a.js:2 + node --test', code_refs: ['lib/a.js:2'], tests: ['node --test tests/unit/a.test.js'] };
    const repro = { key: prior[0].key, status: 'reproducible', evidence: 'still fails' };
    const out = vf.evaluateVerification({ priorFindings: prior, items: [fixed, repro], newFindings: [] });
    assert.strictEqual(out.ok, false);
    assert.ok(out.errors.some((e) => e.code === 'duplicate_item'));
  });

  test('CF4：输出 items 统一回填规范化稳定 key（投影不再断链）', () => {
    const prior = [{ key: 'lib/a.js|1|guard', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'guard' }];
    const out = vf.evaluateVerification({
      priorFindings: prior,
      items: [{ finding_index: 1, status: 'fixed', evidence: 'lib/a.js:2 node --test', code_refs: ['lib/a.js:2'], tests: ['node --test tests/unit/a.test.js'] }],
      newFindings: [],
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out.errors));
    assert.strictEqual(out.items[0].key, prior[0].key);
    const projected = vf.applyVerifyItemsToReports([{ head: HEAD1, findings: [{ file: 'lib/a.js', line: 1, summary: 'guard', severity: 'P1', status: 'reproducible' }] }], out.items);
    assert.strictEqual(projected[0].findings[0].status, 'fixed');
  });

  test('CF10：证据校验拒绝无意义单字符引用，接受 .sh/.yml/.md 且不把 tested 当断言', () => {
    assert.strictEqual(vf.itemHasRequiredEvidence({ evidence: 'x', code_refs: ['x'], tests: ['node --test a'] }, 'P1'), false);
    assert.strictEqual(vf.itemHasRequiredEvidence({ evidence: 'fix lib/a.sh', command: 'bash tests/a.sh' }, 'P1'), true);
    assert.strictEqual(vf.itemHasRequiredEvidence({ evidence: 'fix lib/a.yml', code_refs: ['lib/a.yml'], assertion: ['status must be valid'] }, 'P2'), true);
    assert.strictEqual(vf.itemHasRequiredEvidence({ evidence: 'this was tested manually' }, 'P2'), false);
    assert.strictEqual(vf.itemHasRequiredEvidence({ evidence: 'fix lib/a.md', code_refs: ['lib/a.md'], assertion: ['expect tests to pass'] }, 'P2'), true);
  });

  test('P3×2：nextVerifyCycle 空 head → invalid_head', () => {
    assert.deepStrictEqual(vf.nextVerifyCycle({ verifiedHeads: [], head: '' }), { ok: false, code: 'invalid_head' });
  });
});

describe('#133 F3：严格收据解析与 receipt_id 绑定', () => {
  const valid = {
    ok: true, status: 'valid', enforcement_applied: true,
    scope: { head_commit: HEAD1 }, receipt_id: 'cqr_abc',
  };

  test('ok+valid+精确 HEAD+receipt_id 才通过', () => {
    assert.deepStrictEqual(vf.parseStrictReceiptPayload(valid, HEAD1), { ok: true, receiptId: 'cqr_abc' });
  });

  test('disabled / head 错位 / 缺 receipt_id 一律 fail-closed', () => {
    assert.strictEqual(vf.parseStrictReceiptPayload({ ...valid, status: 'disabled' }, HEAD1).ok, false);
    assert.strictEqual(vf.parseStrictReceiptPayload({ ...valid, scope: { head_commit: HEAD2 } }, HEAD1).ok, false);
    assert.strictEqual(vf.parseStrictReceiptPayload({ ...valid, receipt_id: '' }, HEAD1).ok, false);
    assert.strictEqual(vf.parseStrictReceiptPayload({ ...valid, ok: false }, HEAD1).ok, false);
  });

  test('发布载荷绑定 receipt_id', () => {
    const body = vf.buildVerifyPublishBody({
      pr: PR, head: HEAD1, cycle: 1, manifestHash: 'b'.repeat(64), receiptId: 'cqr_abc',
      evaluation: { verdict: 'APPROVE', items: [], new_p0_p1: [] },
    });
    const parsed = vf.parseReviewVerifyMarker(body);
    assert.strictEqual(parsed.receipt_id, 'cqr_abc');
  });
});

describe('#133 F4：精确 HEAD CI 载荷与 fail-closed 边界', () => {
  const row = (over = {}) => ({ name: 'Four Gates', status: 'completed', conclusion: 'success', head_sha: HEAD1, ...over });

  test('check-runs 分页按精确 head_sha 过滤并映射为 check 行', () => {
    const out = vf.classifyCheckRunsPayload({
      status: 0,
      stdout: JSON.stringify([{ total_count: 2, check_runs: [row(), row({ name: 'Other', head_sha: HEAD2 })] }]),
    }, HEAD1);
    assert.deepStrictEqual(out.checks, [{ name: 'Four Gates', state: 'SUCCESS', bucket: 'pass' }]);
  });

  test('替身载荷（空/非 JSON/零页/非 check-runs）→ unavailable，不按通过也不阻断夹具', () => {
    for (const stdout of ['', 'Mock GH unknown', '[]', '[{"nope":1}]']) {
      const out = vf.classifyCheckRunsPayload({ status: 0, stdout }, HEAD1);
      assert.ok(out.unavailable, stdout);
    }
  });

  test('真实读取失败（非 0 退出）→ error', () => {
    const out = vf.classifyCheckRunsPayload({ status: 1, stderr: 'HTTP 500' }, HEAD1);
    assert.match(out.error, /HTTP 500/);
  });

  test('CF6：error 单独 fail-closed，--allow-pending-ci 也不得豁免', () => {
    let code = 0;
    vf.checkStandaloneCi({
      fetchChecks: () => ({ checks: [], error: 'HTTP 401 Unauthorized' }),
      allowPendingCi: true,
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(code, 1);
  });

  test('CF6：status=0 的空数组 [] 按 ci_checks_empty 阻断（仅 --allow-pending-ci 可诊断降级）', () => {
    let code = 0;
    vf.checkStandaloneCi({ fetchChecks: () => ({ checks: [], error: null }), log: () => {}, exit: (c) => { code = c; } });
    assert.strictEqual(code, 1);
    const waived = vf.checkStandaloneCi({ fetchChecks: () => ({ checks: [], error: null }), allowPendingCi: true, log: () => {} });
    assert.strictEqual(waived.waived, true);
  });
});

describe('#133 F1：standalone review-verify 先校验后发布 + 同 HEAD upsert', () => {
  test('核销失败 → exit 非 0 且零评论发布', () => {
    let code = 0;
    const posted = [];
    const patched = [];
    vf.publishStandaloneVerifyMarker({
      pr: PR, head: HEAD1, verdict: 'APPROVE', receiptId: 'cqr_x',
      findings: [], priorFindings: [{ key: 'lib/a.js|1|guard', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'guard' }],
      carryover: [{ finding_index: 1, status: 'reproducible', evidence: 'still fails' }],
      loadComments: () => [],
      postComment: (b) => { posted.push(b); return { ok: true }; },
      findExistingComment: () => 7,
      patchComment: (id, b) => { patched.push({ id, b }); return { ok: true }; },
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(code, 1);
    assert.strictEqual(posted.length, 0);
    assert.strictEqual(patched.length, 0);
  });

  test('同 HEAD 已有 review-verify 评论 → PATCH 更新而不是新增', () => {
    const posted = [];
    const patched = [];
    const out = vf.publishStandaloneVerifyMarker({
      pr: PR, head: HEAD1, verdict: 'APPROVE', receiptId: 'cqr_x',
      findings: [], priorFindings: [], carryover: [],
      loadComments: () => [],
      postComment: (b) => { posted.push(b); return { ok: true }; },
      findExistingComment: () => 42,
      patchComment: (id, b) => { patched.push({ id, b }); return { ok: true }; },
      log: () => {},
      exit: () => { throw new Error('must not exit'); },
    });
    assert.strictEqual(out.published, true);
    assert.strictEqual(posted.length, 0);
    assert.strictEqual(patched.length, 1);
    assert.strictEqual(patched[0].id, 42);
    assert.doesNotMatch(patched[0].b, /loopx-flow:review:/);
    assert.match(patched[0].b, /loopx-flow:review-verify:/);
  });
});

// ---------------------------------------------------------------------------
// F1 薄宿主集成：--verify-fixes --prepare/--submit（含 --json）不得发布普通 review
// ---------------------------------------------------------------------------

function reviewComment(head, findings, verdict = 'REQUEST_CHANGES', extra = '') {
  const marker = rg.buildFindingsMarker({ pr: PR, head, verdict, findings });
  return `Reviewer: model_agent\n\nEnglish verdict: ${verdict}\n\n${marker}\n\n<!-- loopx-flow:review:${PR}@${head} -->${extra}`;
}

function hostCtx({ comments = [], receipt, issueComments } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-host-'));
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    single_owner_risk_acceptance: { accepted_by: 'owner', accepted_at: '2026-12-01T00:00:00Z' },
    review: { max_rounds: 3 },
  }));
  const rows = comments.map((c, i) => ({
    id: 1000 + i,
    body: typeof c === 'string' ? c : c.body,
    author: { login: (typeof c === 'string' ? 'owner' : c.author) || 'owner' },
    createdAt: (typeof c === 'string' ? '' : c.createdAt) || `2026-12-0${(i % 9) + 1}T0${i % 9}:00:00Z`,
  }));
  const posts = [];
  const patches = [];
  const outs = [];
  const errts = [];
  let invalidations = 0;
  const snap = {
    headRefOid: HEAD1, isDraft: false,
    body: '<!-- loopx-meta: {"goal_id":"verification-harness-goal"} -->',
    files: [{ path: 'lib/x.js' }],
    comments: rows,
  };
  const restComments = issueComments || rows.map((r) => ({ ...r, id: Number(r.id) }));
  const ctx = {
    projectRoot: dir,
    workflowRoot: path.resolve(__dirname, '../..'),
    env: {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'o/r' }),
      getPrSnapshot: () => ({ ok: true, pr: snap }),
      getIssueComments: () => ({ ok: true, comments: restComments }),
      invalidatePr: () => { invalidations += 1; },
      tryExec: () => ({ ok: false, status: 1, stdout: '', stderr: 'unexpected gh' }),
      commentPr: (pr, body) => { posts.push(body); return { ok: true, id: 900 + posts.length }; },
      patchComment: (id, body) => { patches.push({ id, body }); return { ok: true }; },
    },
    git: () => ({ status: 0, stdout: `${HEAD1}\n`, stderr: '' }),
    featureFromBranch: () => '',
    loopxRun: () => ({ status: 0, stdout: '{}', stderr: '' }),
    readLoopxJson: () => ({
      status: 0,
      payload: receipt || { ok: true, status: 'valid', enforcement_applied: true, scope: { head_commit: HEAD1 }, receipt_id: 'cqr_test' },
    }),
    out: (m) => outs.push(m),
    errt: (m) => errts.push(m),
    runNodeModule: () => { throw new Error('不得启动模型审查'); },
  };
  return { ctx, dir, posts, patches, outs, errts, invalidations: () => invalidations, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function withPatchedHostDelegation(patches, fn) {
  const original = {};
  for (const key of Object.keys(patches)) { original[key] = hostDelegation[key]; hostDelegation[key] = patches[key]; }
  try { return await fn(); } finally { Object.assign(hostDelegation, original); }
}

const ROUNDS = [HEAD1, HEAD2, HEAD3].map((h) => reviewComment(h, []));

describe('#133 F1：薄宿主 --verify-fixes 先校验后发布', () => {
  test('--submit 核销失败：零普通 review 评论、零 review-verify 评论、退出非 0', async () => {
    const s = hostCtx({
      comments: [reviewComment(HEAD1, [{ id: 'F1', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'guard', status: 'reproducible' }]), ...ROUNDS.slice(1)],
    });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    let called = null;
    try {
      const code = await withPatchedHostDelegation({
        submitReview: async (args) => { called = args; return { ok: true, verdict: 'APPROVE', status: 'dry_run' }; },
      }, () => review.cmdReview(s.ctx, [String(PR), '--verify-fixes', '--submit', draft]));
      assert.strictEqual(code, 1);
    } finally { s.cleanup(); }
    assert.ok(called, '必须调用 submitReview');
    assert.strictEqual(called.dryRun, true, 'verify 模式必须强制 dryRun，禁止普通发布');
    assert.strictEqual(s.posts.length, 0, '核销失败时不得发布任何评论');
    assert.strictEqual(s.patches.length, 0);
  });

  test('--submit --json 通过：只发 review-verify（upsert），JSON 载荷含 verify_fixes', async () => {
    const s = hostCtx({ comments: ROUNDS });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    try {
      const code = await withPatchedHostDelegation({
        submitReview: async () => ({ ok: true, verdict: 'APPROVE', status: 'dry_run' }),
      }, () => review.cmdReview(s.ctx, [String(PR), '--verify-fixes', '--submit', draft, '--json']));
      assert.strictEqual(code, 0);
    } finally { s.cleanup(); }
    assert.strictEqual(s.posts.length, 1, '仅发布一条 review-verify 评论');
    assert.doesNotMatch(s.posts[0], /loopx-flow:review:/);
    assert.match(s.posts[0], /loopx-flow:review-verify:/);
    const json = JSON.parse(s.outs.find((m) => m.trim().startsWith('{')) || '{}');
    assert.strictEqual(json.verify_fixes && json.verify_fixes.published, true);
    assert.strictEqual(json.verify_fixes.manifest_hash.length, 64);
  });

  test('--prepare --json：仍写 verify-fixes-context.json 且 JSON 含 verify_fixes', async () => {
    const s = hostCtx({ comments: ROUNDS });
    const workDir = path.join(s.dir, 'work');
    fs.mkdirSync(workDir, { recursive: true });
    try {
      const code = await withPatchedHostDelegation({
        prepareReview: async () => ({ status: 'ok', workDir, submit_hint: 'loopx-flow review 209 --submit draft.json' }),
      }, () => review.cmdReview(s.ctx, [String(PR), '--verify-fixes', '--prepare', '--json']));
      assert.strictEqual(code, 0);
      assert.ok(fs.existsSync(path.join(workDir, 'verify-fixes-context.json')), '--prepare --json 也必须写上下文');
    } finally { s.cleanup(); }
    const json = JSON.parse(s.outs.find((m) => m.trim().startsWith('{')) || '{}');
    assert.strictEqual(json.verify_fixes && json.verify_fixes.cycle, 1);
    assert.strictEqual(json.verify_fixes.receipt_id, 'cqr_test');
  });
});

// ---------------------------------------------------------------------------
// PR #210 Round 2（R2-F1 / R2-F2 / R2-F4）：真实 REST ID、轮次守卫、全量基线
// ---------------------------------------------------------------------------

function verifyMarkerBody(head = HEAD1) {
  return [
    `<!-- loopx-flow:review-verify:${PR}@${head} -->`,
    vf.buildReviewVerifyMarker({
      pr: PR, head, verify_cycle: 1, manifest_hash: vf.computeFindingsManifestHash([]),
      receipt_id: 'cqr_test', verdict: 'APPROVE', items: [], new_p0_p1: [],
    }),
    '',
    'English verdict: APPROVE',
    '',
  ].join('\n');
}

async function submitOk(s, draft) {
  return withPatchedHostDelegation({
    submitReview: async () => ({ ok: true, verdict: 'APPROVE', status: 'dry_run' }),
  }, () => review.cmdReview(s.ctx, [String(PR), '--verify-fixes', '--submit', draft, '--json']));
}

describe('#133 R2-F1：同 HEAD review-verify upsert 只接受 REST 数字 ID', () => {
  test('REST 数字 ID + accepted_by + 非围栏 marker → PATCH 并刷新缓存', async () => {
    const s = hostCtx({
      comments: ROUNDS,
      issueComments: [{ id: 42, body: verifyMarkerBody(), author: { login: 'owner' }, createdAt: '2026-12-04T00:00:00Z' }],
    });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    try { assert.strictEqual(await submitOk(s, draft), 0); } finally { s.cleanup(); }
    assert.strictEqual(s.patches.length, 1);
    assert.strictEqual(s.patches[0].id, 42);
    assert.strictEqual(s.posts.length, 0);
    assert.strictEqual(s.invalidations(), 1, 'PATCH 后必须刷新 PR 缓存');
  });

  test('GraphQL Node ID（IC_...）绝不进入 REST PATCH', async () => {
    const s = hostCtx({
      comments: ROUNDS,
      issueComments: [{ id: 'IC_kwDOVjmMNc8AAAAByWFqTg', body: verifyMarkerBody(), author: { login: 'owner' } }],
    });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    try { assert.strictEqual(await submitOk(s, draft), 0); } finally { s.cleanup(); }
    assert.strictEqual(s.patches.length, 0);
    assert.strictEqual(s.posts.length, 1);
    for (const p of s.patches) assert.match(String(p.id), /^[0-9]+$/);
  });

  test('非 accepted_by 作者或围栏代码块内 marker 不得被劫持 upsert', async () => {
    const s = hostCtx({
      comments: ROUNDS,
      issueComments: [
        { id: 77, body: verifyMarkerBody(), author: { login: 'mallory' } },
        { id: 78, body: '```\n' + verifyMarkerBody() + '\n```\n', author: { login: 'owner' } },
      ],
    });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    try { assert.strictEqual(await submitOk(s, draft), 0); } finally { s.cleanup(); }
    assert.strictEqual(s.patches.length, 0);
    assert.strictEqual(s.posts.length, 1);
  });
});

describe('#133 R2-F2：轮次守卫反转与跨轮全量核销基线', () => {
  function guard(args) {
    let code = null;
    const logs = [];
    const ok = pipelineSteps.enforceRoundLimit({
      ...args,
      log: (m) => logs.push(m),
      exit: (c) => { code = c; },
    });
    return { ok, code, logs };
  }

  test('--verify-fixes 用满 3 轮放行；不足 3 轮 exit 2；普通模式 3 轮仍 exit 2', () => {
    assert.strictEqual(guard({ verifyFixes: true, roundsBefore: 3, maxRounds: 3 }).ok, true);
    assert.deepStrictEqual(
      (() => { const r = guard({ verifyFixes: true, roundsBefore: 2, maxRounds: 3 }); return { ok: r.ok, code: r.code }; })(),
      { ok: false, code: 2 },
    );
    assert.deepStrictEqual(
      (() => { const r = guard({ verifyFixes: false, roundsBefore: 3, maxRounds: 3 }); return { ok: r.ok, code: r.code }; })(),
      { ok: false, code: 2 },
    );
    assert.strictEqual(guard({ verifyFixes: false, roundsBefore: 2, maxRounds: 3 }).ok, true);
  });

  test('standalone verify 基线取跨轮全量未闭环 findings（不只末轮）', () => {
    const older = { id: 'A', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'older guard', status: 'reproducible' };
    const newer = { id: 'B', severity: 'P1', file: 'lib/b.js', line: 2, summary: 'newer guard', status: 'reproducible' };
    const bodies = [
      reviewComment(HEAD1, [older]).split(`<!-- loopx-flow:review:${PR}@${HEAD1} -->`)[0],
      reviewComment(HEAD2, [newer]).split(`<!-- loopx-flow:review:${PR}@${HEAD2} -->`)[0],
    ];
    // 仅末轮 priorFindings（模拟 packet.js 的 last-round 视图）
    const priorFindings = [{ key: vf.normalizeFindingKey(newer), severity: 'P1', file: newer.file, line: newer.line, summary: newer.summary }];
    let code = 0;
    const out = vf.publishStandaloneVerifyMarker({
      pr: PR, head: HEAD3, verdict: 'APPROVE', receiptId: 'cqr_test',
      findings: [], priorFindings,
      carryover: [{ finding_index: 1, status: 'fixed', evidence: 'node --test tests/unit/b.test.js', code_refs: ['lib/b.js:2'] }],
      loadComments: () => bodies,
      postComment: () => ({ ok: true }),
      log: () => {},
      exit: (c) => { code = c; },
    });
    assert.strictEqual(out.published, false);
    assert.strictEqual(code, 1, '跨轮未闭环 A 必须使 standalone verify fail-closed');
  });
});

describe('#133 R2-F4：check-run 同名重跑去重与 --json 失败一致性', () => {
  test('同名 check-run 先 failure 后 success → 只保留最新 SUCCESS', () => {
    const runs = [
      { name: 'Four Gates', status: 'completed', conclusion: 'failure', head_sha: HEAD1, id: 1, completed_at: '2026-12-01T00:00:00Z' },
      { name: 'Four Gates', status: 'completed', conclusion: 'success', head_sha: HEAD1, id: 2, completed_at: '2026-12-02T00:00:00Z' },
    ];
    const out = vf.classifyCheckRunsPayload({ status: 0, stdout: JSON.stringify([{ total_count: 2, check_runs: runs }]) }, HEAD1);
    assert.deepStrictEqual(out.checks, [{ name: 'Four Gates', state: 'SUCCESS', bucket: 'pass' }]);
  });

  test('--verify-fixes --submit 核销失败：--json ok === false', async () => {
    const s = hostCtx({
      comments: [reviewComment(HEAD1, [{ id: 'F1', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'guard', status: 'reproducible' }]), ...ROUNDS.slice(1)],
    });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    try { assert.strictEqual(await submitOk(s, draft), 1); } finally { s.cleanup(); }
    const json = JSON.parse(s.outs.find((m) => m.trim().startsWith('{')) || '{}');
    assert.strictEqual(json.ok, false, '失败时顶层 ok 必须为 false');
    assert.strictEqual(json.verify_fixes.published, false);
  });

  test('--verify-fixes --submit 核销失败：文本模式不得输出绿色已发布行', async () => {
    const s = hostCtx({
      comments: [reviewComment(HEAD1, [{ id: 'F1', severity: 'P1', file: 'lib/a.js', line: 1, summary: 'guard', status: 'reproducible' }]), ...ROUNDS.slice(1)],
    });
    const draft = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draft, JSON.stringify({ verdict: 'APPROVE', verify_items: [], findings: [] }));
    try {
      const code = await withPatchedHostDelegation({
        submitReview: async () => ({ ok: true, verdict: 'APPROVE', status: 'dry_run' }),
      }, () => review.cmdReview(s.ctx, [String(PR), '--verify-fixes', '--submit', draft]));
      assert.strictEqual(code, 1);
    } finally { s.cleanup(); }
    assert.strictEqual(s.outs.some((m) => m.includes('评审结论已发布')), false);
    assert.ok(s.errts.some((m) => m.includes('NOT_VERIFIED')));
  });
});
