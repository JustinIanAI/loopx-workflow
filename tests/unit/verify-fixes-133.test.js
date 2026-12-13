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

const vf = require('../../lib/review/verify-fixes');
const rg = require('../../lib/review-governance');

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
      verdict: 'APPROVE', items: [{ key: 'a.js|1|x', status: 'fixed' }], new_p0_p1: [],
    };
    const text = vf.buildReviewVerifyMarker(payload);
    assert.match(text, /<!-- loopx-review-verify: \{/);
    const parsed = vf.parseReviewVerifyMarker(text);
    assert.deepStrictEqual(parsed, {
      schema_version: vf.VERIFY_FIXES_SCHEMA,
      pr: PR, head: HEAD1, verify_cycle: 1, manifest_hash: 'f'.repeat(64),
      verdict: 'APPROVE', items: [{ key: 'a.js|1|x', status: 'fixed' }], new_p0_p1: [],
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
