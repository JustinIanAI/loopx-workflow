'use strict';
/**
 * result-normalizer：确定性无损归一化 + 本地预检（对齐 loopx result_check.py）。
 *
 * 只做机械纠偏，绝不伪造语义结论或篡改 verdict：
 *   - `string[]` 标量文本字段无损拼接为多行字符串；
 *   - 空容器按契约声明「不在场」，`verified` 行缺证据明细时标回 `unverified`；
 *   - 本地预检五段/字数/Reviewer/Reviewed head/carryover/English verdict。
 */
const { test } = require('node:test');
const assert = require('node:assert');

const {
  normalizeResult,
  precheckResult,
  reviewSectionSizes,
  normalizeTextScalar,
} = require('../../lib/review/result-normalizer');

const HEAD = 'a'.repeat(40);

function prose(n) {
  return '说明'.repeat(Math.ceil(n / 2)).slice(0, n);
}

const MOTIVATION_TEXTS = [
  'operator sees a stuck job',
  'before it hangs; after it fails closed',
  'a precise error and no silent publish',
  'does not change the review template',
];

function body({ verdict = 'REQUEST_CHANGES', head = HEAD } = {}) {
  return [
    'Reviewer: model_agent · model=codex · provider=openai · source=self_reported',
    '',
    `Reviewed head: ${head}`,
    '## 动机',
    ...MOTIVATION_TEXTS,
    prose(80),
    '## 改动思路',
    prose(160),
    '## 具体改动',
    '### 关键代码讲解',
    prose(360),
    '## 对主干的风险',
    prose(240),
    '## 我的整体评价',
    prose(120),
    `English verdict: ${verdict}`,
    '',
  ].join('\n');
}

function packet(overrides = {}) {
  return {
    agent_response_contract: {
      review_execution_contract: {
        policy_revision: 7,
        evidence_requirements: [
          {
            evidence_id: 'problem_context',
            fields: [
              'affected_caller_or_operator', 'before_after_scenario',
              'observable_outcome', 'non_goals',
            ],
          },
          {
            evidence_id: 'change_proportionality',
            fields: ['architecture_assessment'],
          },
        ],
      },
    },
    pull_requests: [{
      number: 193,
      head_oid: HEAD,
      review_action_kind: 'fresh_audit',
      review_template: {
        sections: [
          { label: '动机', minimum_prose_characters: 40 },
          { label: '改动思路', minimum_prose_characters: 80 },
          { label: '具体改动', minimum_prose_characters: 180 },
          { label: '对主干的风险', minimum_prose_characters: 120 },
          { label: '我的整体评价', minimum_prose_characters: 60 },
        ],
      },
      review_plan: {
        required_evidence_ids: ['problem_context', 'change_proportionality'],
      },
    }],
    ...overrides,
  };
}

function result(overrides = {}) {
  return {
    schema_version: 'pull_request_review_result_v1',
    review_policy_revision: 7,
    target_exact_head: `193@${HEAD}`,
    verdict: 'REQUEST_CHANGES',
    evidence: {
      problem_context: {
        status: 'verified',
        affected_caller_or_operator: 'operator sees a stuck job',
        before_after_scenario: 'before it hangs; after it fails closed',
        observable_outcome: 'a precise error and no silent publish',
        non_goals: 'does not change the review template',
      },
      change_proportionality: {
        status: 'verified',
        architecture_assessment: {
          reason: 'the adapter reuses the native contract',
          current_pr_boundary: 'only the review adapter surface',
          validation_evidence: 'unit and integration tests',
        },
      },
    },
    review_body: body(),
    reviewer: {
      actor_kind: 'model_agent',
      declaration_source: 'self_reported',
      declared_model: 'codex',
      declared_provider: 'openai',
    },
    findings: [],
    ...overrides,
  };
}

test('normalizeTextScalar：数组无损拼接为多行字符串，标量原样返回', () => {
  assert.strictEqual(normalizeTextScalar(['a', 'b']), 'a\nb');
  assert.strictEqual(normalizeTextScalar('a'), 'a');
  assert.strictEqual(normalizeTextScalar(42), 42);
});

test('归一化 problem_context.non_goals: ["a","b"] 为字符串，且不篡改 verdict/findings', () => {
  const input = result();
  input.evidence.problem_context.non_goals = ['a', 'b'];
  input.evidence.problem_context.affected_caller_or_operator = ['ops', 'caller'];
  const { result: out, repairs } = normalizeResult(input);
  assert.strictEqual(out.evidence.problem_context.non_goals, 'a\nb');
  assert.strictEqual(out.evidence.problem_context.affected_caller_or_operator, 'ops\ncaller');
  assert.strictEqual(out.verdict, input.verdict);
  assert.deepStrictEqual(out.findings, input.findings);
  assert.ok(repairs.some((r) => r.path === 'evidence.problem_context.non_goals'
    && r.action === 'joined_text_array'));
});

test('归一化 architecture_assessment 的 string[] 字段', () => {
  const input = result();
  Object.assign(input.evidence.change_proportionality.architecture_assessment, {
    reason: ['r1', 'r2'],
    current_pr_boundary: ['b1', 'b2'],
    validation_evidence: ['v1', 'v2'],
  });
  const { result: out, repairs } = normalizeResult(input);
  const aa = out.evidence.change_proportionality.architecture_assessment;
  assert.strictEqual(aa.reason, 'r1\nr2');
  assert.strictEqual(aa.current_pr_boundary, 'b1\nb2');
  assert.strictEqual(aa.validation_evidence, 'v1\nv2');
  assert.strictEqual(repairs.filter((r) => r.action === 'joined_text_array').length, 3);
});

test('禁空容器：移除 unverified_dimensions: []，verified 行缺明细降级为 unverified', () => {
  const input = result();
  input.unverified_dimensions = [];
  input.evidence.problem_context = { status: 'verified' };
  const { result: out, repairs } = normalizeResult(input);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(out, 'unverified_dimensions'), false);
  assert.strictEqual(out.evidence.problem_context.status, 'unverified');
  assert.ok(repairs.some((r) => r.action === 'removed_empty_container'));
  assert.ok(repairs.some((r) => r.action === 'downgraded_verified_without_detail'));
});

test('归一化后的草稿通过本地预检', () => {
  const input = result();
  input.evidence.problem_context.non_goals = ['does not change the review template'];
  const { result: out } = normalizeResult(input);
  const check = precheckResult({ result: out, packet: packet() });
  assert.deepStrictEqual(check.missing_or_invalid_keys, []);
  assert.strictEqual(check.ok, true);
});

test('预检：数组 non_goals 未归一化时精确报 problem_explanation_not_text', () => {
  const input = result();
  input.evidence.problem_context.non_goals = ['a', 'b'];
  const check = precheckResult({ result: input, packet: packet() });
  assert.strictEqual(check.ok, false);
  assert.ok(check.missing_or_invalid_keys.some(
    (k) => k.path === 'evidence.problem_context.non_goals' && k.reason === 'not_text',
  ));
});

test('预检：五段标题/字数/Reviewer/Reviewed head/English verdict', () => {
  const shortBody = body().replace(/## 我的整体评价[\s\S]*?English verdict:/, '## 我的整体评价\n短\nEnglish verdict:');
  const noHead = body().replace(`Reviewed head: ${HEAD}`, '');
  const badVerdict = body({ verdict: 'APPROVE' });
  const noReviewer = body().replace(/^Reviewer:.*$/m, '');

  const cases = [
    [result({ review_body: shortBody }), 'review_body.我的整体评价'],
    [result({ review_body: noHead }), 'review_body.reviewed_head'],
    [result({ review_body: badVerdict }), 'review_body.english_verdict'],
    [result({ review_body: noReviewer }), 'review_body.reviewer'],
  ];
  for (const [res, expectedPath] of cases) {
    const check = precheckResult({ result: res, packet: packet() });
    assert.strictEqual(check.ok, false, expectedPath);
    assert.ok(
      check.missing_or_invalid_keys.some((k) => k.path === expectedPath),
      `${expectedPath} not in ${JSON.stringify(check.missing_or_invalid_keys)}`,
    );
  }
});

test('预检：Reviewer 行必须且只能有一条', () => {
  const res = result({ review_body: body() + '\nReviewer: model_agent · model=codex\n' });
  const check = precheckResult({ result: res, packet: packet() });
  assert.ok(check.missing_or_invalid_keys.some((k) => k.path === 'review_body.reviewer'));
});

test('预检：carryover 必须覆盖全部上轮 findings 索引', () => {
  const priorFindings = [{ index: 1 }, { index: 2 }];
  const missing = precheckResult({
    result: result({ carryover: [{ finding_index: 1, status: 'fixed', evidence: 'x' }] }),
    packet: packet(),
    priorFindings,
  });
  assert.ok(missing.missing_or_invalid_keys.some((k) => k.path === 'carryover'));

  const ok = precheckResult({
    result: result({
      carryover: [
        { finding_index: 1, status: 'fixed', evidence: 'x' },
        { finding_index: 2, status: 'reproducible', evidence: '' },
      ],
    }),
    packet: packet(),
    priorFindings,
  });
  assert.deepStrictEqual(ok.missing_or_invalid_keys, []);
});

test('预检：evidence 必填行缺失与状态非法', () => {
  const input = result();
  delete input.evidence.change_proportionality;
  input.evidence.problem_context.status = 'unknown';
  const check = precheckResult({ result: input, packet: packet() });
  assert.ok(check.missing_or_invalid_keys.some((k) => k.path === 'evidence.change_proportionality'));
  assert.ok(check.missing_or_invalid_keys.some(
    (k) => k.path === 'evidence.problem_context.status' && k.reason === 'invalid_status',
  ));
});

test('reviewSectionSizes：按可见文本统计字母数字，忽略链接与提交号', () => {
  const sizes = reviewSectionSizes([
    '## 动机',
    'abc 123 [link](https://example.com) ' + 'a'.repeat(40),
    '## 我的整体评价',
    'ok',
  ].join('\n'));
  assert.strictEqual(sizes['动机'], 10);
  assert.strictEqual(sizes['我的整体评价'], 2);
});

// ---------------------------------------------------------------------------
// P2-5：loopx 2.4.4 result_check.py 边界对齐（5 条）
// ---------------------------------------------------------------------------
test('P2-5 边界 1：detail 只排除 status/verdict，仅含 reason 的 verified 行不得降级', () => {
  const input = result();
  input.evidence.change_proportionality = { status: 'verified', reason: 'host reason is legal detail' };
  const { result: out, repairs } = normalizeResult(input);
  assert.strictEqual(out.evidence.change_proportionality.status, 'verified');
  assert.strictEqual(repairs.some((r) => r.path === 'evidence.change_proportionality.status'), false);
});

test('P2-5 边界 2：必填证据行未 verified → approval_blockers.not_verified（不污染 ok）', () => {
  const input = result();
  input.evidence.problem_context = { status: 'unverified' };
  const pre = precheckResult({ result: input, packet: packet() });
  assert.strictEqual(pre.ok, true, 'blockers 不影响结构 ok');
  assert.ok(pre.approval_blockers.some(
    (b) => b.path === 'evidence.problem_context.status' && b.reason === 'not_verified',
  ));
});

test('P2-5 边界 3：重复的中文二级标题 → duplicate_section', () => {
  const input = result({ review_body: `${body()}\n## 动机\n重复章节\n` });
  const pre = precheckResult({ result: input, packet: packet() });
  assert.ok(pre.missing_or_invalid_keys.some(
    (k) => k.path === 'review_body.动机' && k.reason === 'duplicate_section',
  ));
});

test('P2-5 边界 4：Reviewed head 必须等于精确 target head', () => {
  const input = result({ review_body: body({ head: 'b'.repeat(40) }) });
  const pre = precheckResult({ result: input, packet: packet() });
  assert.ok(pre.missing_or_invalid_keys.some(
    (k) => k.path === 'review_body.reviewed_head' && k.reason === 'mismatched_head' && k.expected === HEAD,
  ));
});

test('P2-5 边界 5：标量数组含对象元素时拒绝归一化，绝不产出 "[object Object]"', () => {
  assert.deepStrictEqual(normalizeTextScalar([{ a: 1 }, 'x']), [{ a: 1 }, 'x']);
  const input = result();
  input.evidence.problem_context.non_goals = [{ nested: true }];
  const { result: out, repairs } = normalizeResult(input);
  assert.ok(Array.isArray(out.evidence.problem_context.non_goals), '拒绝改写，保持原数组');
  assert.strictEqual(JSON.stringify(out.evidence.problem_context.non_goals).includes('[object Object]'), false);
  assert.ok(repairs.some(
    (r) => r.path === 'evidence.problem_context.non_goals' && r.action === 'rejected_non_string_items',
  ));
});

// ---------------------------------------------------------------------------
// PR #210 Round 1（F5 / P3×2）：p3 回灌 findings、Reviewer 行一致性
// ---------------------------------------------------------------------------

test('F5：p3 去重后同时回灌 result.findings（severity=P3）', () => {
  const input = {
    verdict: 'APPROVE',
    findings: [],
    p3: [
      { file: 'a.js', line: 1, summary: 'nit' },
      { id: 'X', severity: 'P3', file: 'a.js', line: 1, summary: 'nit' },
      { file: 'b.js', line: 2, summary: 'other' },
    ],
  };
  const { result: out, repairs } = normalizeResult(input, { env: {} });
  assert.strictEqual(out.p3.length, 2);
  assert.strictEqual(out.findings.length, 2);
  assert.ok(out.findings.every((f) => f.severity === 'P3'));
  assert.ok(repairs.some((r) => r.action === 'merged_p3_into_findings'));
  assert.deepStrictEqual(out.findings.map((f) => `${f.file}:${f.line}`).sort(), ['a.js:1', 'b.js:2']);
});

test('F5：p3 与既有 findings 同键时不重复回灌', () => {
  const input = {
    verdict: 'APPROVE',
    findings: [{ id: 'F9', severity: 'P3', file: 'a.js', line: 1, summary: 'nit' }],
    p3: [{ file: 'a.js', line: 1, summary: 'nit' }],
  };
  const { result: out, repairs } = normalizeResult(input, { env: {} });
  assert.strictEqual(out.findings.length, 1);
  assert.strictEqual(repairs.some((r) => r.action === 'merged_p3_into_findings'), false);
});

test('P3×2：宿主覆盖型号后 review_body 顶部 Reviewer 行不一致 → 记录 repair 警告', () => {
  const input = {
    verdict: 'APPROVE',
    findings: [],
    reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'old-model', declared_provider: 'old-provider' },
    review_body: 'Reviewer: old-model · provider=old-provider · source=self_reported\n\n## 动机\nx\n',
  };
  const { result: out, repairs } = normalizeResult(input, {
    env: { LOOPX_REVIEW_MODEL: 'gpt-5.1-codex', LOOPX_REVIEW_PROVIDER: 'openai' },
  });
  assert.strictEqual(out.reviewer.declared_model, 'gpt-5.1-codex');
  assert.ok(repairs.some((r) => r.action === 'reviewer_line_mismatch'));
});

test('P3×2：Reviewer 行与宿主声明一致 → 不产生警告', () => {
  const input = {
    verdict: 'APPROVE',
    findings: [],
    reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'gpt-5.1-codex', declared_provider: 'openai' },
    review_body: 'Reviewer: gpt-5.1-codex · provider=openai · source=self_reported\n',
  };
  const { repairs } = normalizeResult(input, {
    env: { LOOPX_REVIEW_MODEL: 'gpt-5.1-codex', LOOPX_REVIEW_PROVIDER: 'openai' },
  });
  assert.strictEqual(repairs.some((r) => r.action === 'reviewer_line_mismatch'), false);
});

// ---------------------------------------------------------------------------
// PR #210 Round 2（P3×2）：宿主补全 reviewer 后仍须校验 Reviewer 行
// ---------------------------------------------------------------------------

test('P3×2：reviewer 缺省由宿主补全时，Reviewer 行不一致仍记录 repair', () => {
  const input = {
    verdict: 'APPROVE',
    findings: [],
    review_body: 'Reviewer: other-model · provider=other-provider\n\n## 动机\nx\n',
  };
  const { result: out, repairs } = normalizeResult(input, {
    env: { LOOPX_REVIEW_MODEL: 'gpt-5.1-codex', LOOPX_REVIEW_PROVIDER: 'openai' },
  });
  assert.deepStrictEqual(out.reviewer, {
    actor_kind: 'model_agent', declaration_source: 'self_reported',
    declared_model: 'gpt-5.1-codex', declared_provider: 'openai',
  });
  assert.ok(repairs.some((r) => r.action === 'reviewer_line_mismatch'), JSON.stringify(repairs));
});

test('LoopX 2.4.4 rev28 effect_check：归一化数组、预检结构/blocking verdict/not_applicable mechanisms', () => {
  const effectSpec = {
    fields: ['verdict', 'comparison', 'evidence'],
    verdict_values: ['aligned', 'violated', 'not_yet_proven'],
    blocking_verdicts: ['violated', 'not_yet_proven'],
  };
  const pkt = packet();
  const cpReq = pkt.agent_response_contract.review_execution_contract.evidence_requirements
    .find((r) => r.evidence_id === 'change_proportionality');
  cpReq.architecture_assessment = {
    fields: ['decision', 'reason'],
    decision_values: ['retain', 'simplify_now', 'follow_up', 'not_yet_proven', 'not_applicable'],
    blocking_decisions: ['simplify_now', 'not_yet_proven'],
    applicable_fields: ['mechanisms', 'current_pr_boundary', 'validation_evidence'],
    mechanism_fields: ['mechanism', 'responsibility', 'owning_boundary', 'activation_and_default', 'failure_and_recovery', 'placement_basis', 'effect_check'],
    responsibility_values: ['invariant', 'policy', 'provider_io', 'projection', 'local_helper'],
    effect_check: effectSpec,
  };
  const makeInput = (aaOverrides = {}, effectOverrides = {}) => {
    const input = result();
    input.evidence.change_proportionality.verdict = 'proportionate';
    input.evidence.change_proportionality.architecture_assessment = {
      decision: 'retain',
      reason: 'bounded adapter',
      current_pr_boundary: 'lib/review/',
      validation_evidence: 'npm run test',
      mechanisms: [{
        mechanism: 'normalizer',
        responsibility: 'projection',
        owning_boundary: 'lib/review/result-normalizer.js',
        activation_and_default: 'always',
        failure_and_recovery: 'fail closed',
        placement_basis: 'ADR-0013',
        effect_check: { verdict: 'aligned', comparison: ['with', 'without'], evidence: ['tests/unit/a.test.js'], ...effectOverrides },
      }],
      ...aaOverrides,
    };
    return input;
  };

  const { result: out, repairs } = normalizeResult(makeInput());
  const ec = out.evidence.change_proportionality.architecture_assessment.mechanisms[0].effect_check;
  assert.strictEqual(ec.comparison, 'with\nwithout');
  assert.strictEqual(ec.evidence, 'tests/unit/a.test.js');
  assert.ok(repairs.some((r) => r.path === 'evidence.change_proportionality.architecture_assessment.mechanisms[0].effect_check.comparison'
    && r.action === 'joined_text_array'));
  assert.strictEqual(precheckResult({ result: out, packet: pkt }).ok, true);

  const missingEffect = makeInput({ mechanisms: [{ ...makeInput().evidence.change_proportionality.architecture_assessment.mechanisms[0], effect_check: undefined }] });
  const missingCheck = precheckResult({ result: missingEffect, packet: pkt });
  assert.strictEqual(missingCheck.ok, false);
  assert.ok(missingCheck.missing_or_invalid_keys.some((k) => k.path === 'evidence.change_proportionality.architecture_assessment.mechanisms[0].effect_check' && k.reason === 'not_object'));

  const invalidVerdict = precheckResult({ result: makeInput({}, { verdict: 'unknown' }), packet: pkt });
  assert.strictEqual(invalidVerdict.ok, false);
  assert.ok(invalidVerdict.missing_or_invalid_keys.some((k) => k.path.endsWith('.effect_check.verdict') && k.reason === 'invalid_verdict'));

  const blocking = precheckResult({ result: normalizeResult(makeInput({}, { verdict: 'not_yet_proven' })).result, packet: pkt });
  assert.strictEqual(blocking.ok, true, 'blocking verdict is schema-valid and reported as an approval blocker');
  assert.ok(blocking.approval_blockers.some((k) => k.path.endsWith('.effect_check.verdict') && k.reason === 'blocking_verdict'));

  const naBad = precheckResult({ result: normalizeResult(makeInput({ decision: 'not_applicable' })).result, packet: pkt });
  assert.strictEqual(naBad.ok, false);
  assert.ok(naBad.missing_or_invalid_keys.some((k) => k.path === 'evidence.change_proportionality.architecture_assessment.mechanisms' && k.reason === 'unexpected_mechanisms'));
});
