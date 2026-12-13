'use strict';
/**
 * Feature: PR 六问 + Real-vs-Mock 证据矩阵（REQ-PR-BODY-1，V1.2 Wave 1B）
 *
 * 验收点：
 *   - 六问缺失输入必须是显式 NOT_PROVIDED，禁止静态伪造“已通过”；
 *   - 验证矩阵必须携带 Real-vs-Mock 列（real / mock / not_applicable）；
 *   - L0 `pr-structured-consistency` 能机检新格式正文，同时兼容无六问的历史正文。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SIX_QUESTIONS,
  SIX_QUESTION_HEADING,
  REAL_VS_MOCK_VALUES,
  normalizeRealVsMock,
  inferRealVsMock,
  buildSixQuestions,
  renderSixQuestions,
  ensureSixQuestions,
  renderPrBody,
} = require('../../lib/pr/body-generator');
const {
  buildValidationMatrix,
  realVsMockForRow,
  summarizeValidationForSixQuestions,
} = require('../../lib/workflows/evidence-builder');
const { checkSixQuestionContract } = require('../../lib/workflows/pre-review-check');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

function questionsByKey(questions) {
  return Object.fromEntries(questions.map((q) => [q.key, q.answer]));
}

function fullSixQuestionBody() {
  const blocks = [SIX_QUESTION_HEADING, ''];
  for (const q of SIX_QUESTIONS) {
    blocks.push(`### ${q.label}`, '', q.key === 'real_vs_mock_coverage'
      ? 'Real-vs-Mock 覆盖：见下方验证矩阵。'
      : '按实测填写。', '');
  }
  blocks.push(
    '### 验证矩阵',
    '',
    '| Check | Result | Details | Real-vs-Mock |',
    '|---|---|---|---|',
    '| `npm run test` | PASSED | exit 0 | real |',
    '',
  );
  return blocks.join('\n');
}

test('1. 缺输入时六问全部显式 NOT_PROVIDED，绝不伪造“已通过”', () => {
  const questions = buildSixQuestions({});
  assert.strictEqual(questions.length, 6);
  assert.deepStrictEqual(questions.map((q) => q.key), SIX_QUESTIONS.map((q) => q.key));
  const byKey = questionsByKey(questions);
  assert.match(byKey.what_and_why, /NOT_PROVIDED/);
  assert.match(byKey.approach_and_boundary, /NOT_PROVIDED/);
  assert.match(byKey.verification_and_commands, /NOT_PROVIDED/);
  assert.match(byKey.real_vs_mock_coverage, /NOT_PROVIDED/);
  assert.match(byKey.risk_and_rollback, /NOT_PROVIDED/);

  const rendered = renderSixQuestions(questions);
  assert.ok(rendered.includes(SIX_QUESTION_HEADING));
  for (const q of SIX_QUESTIONS) assert.ok(rendered.includes(q.label), `缺少 ${q.label}`);
  assert.strictEqual(/已通过/.test(rendered), false, '六问不得出现静态“已通过”');
});

test('2. 验证矩阵带 Real-vs-Mock 列，六问统计 real/mock 计数', () => {
  const body = renderPrBody({
    diff: 'diff --git a/lib/a.js b/lib/a.js\n+const a = 1;\n',
    prdText: '## 动机\n让 PR 在 30 秒内可读。',
    decisionsText: '## 决策\n复用现有渲染器并追加六问。',
    matrixItems: [
      { command_or_check: 'npm run typecheck', status: 'passed', result: '0' },
      { command_or_check: 'npm run test', status: 'failed', result: '1' },
      { command_or_check: '人工复核文案', status: 'passed', result: 'ok', real_vs_mock: 'mock' },
    ],
  });
  assert.match(body, /^### 验证矩阵$/m);
  assert.match(body, /\| Check \| Result \| Details \| Real-vs-Mock \|/);
  assert.match(body, /`npm run typecheck` \| PASSED \| 0 \| real/);
  assert.ok(body.includes(SIX_QUESTION_HEADING), 'PR body 必须包含六问');
  assert.match(body, /real=2 \/ mock=1 \/ not_applicable=0/);
  assert.match(body, /npm run typecheck/);
  assert.strictEqual(
    (body.match(new RegExp(SIX_QUESTION_HEADING.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length,
    1,
    '六问只能出现一次',
  );
});

test('3. ensureSixQuestions 幂等：已有六问的正文不再追加', () => {
  const once = ensureSixQuestions('# PR\n\n正文', { diff: 'diff --git a/a.js b/a.js\n+x\n' });
  const twice = ensureSixQuestions(once, { diff: 'diff --git a/a.js b/a.js\n+x\n' });
  assert.strictEqual(twice, once);
  assert.strictEqual((twice.match(/## PR 六问/g) || []).length, 1);
});

test('4. Real-vs-Mock 归一化与推断只认真实执行', () => {
  assert.deepStrictEqual([...REAL_VS_MOCK_VALUES], ['real', 'mock', 'not_applicable']);
  assert.strictEqual(normalizeRealVsMock('MOCK'), 'mock');
  assert.strictEqual(normalizeRealVsMock('not_applicable'), 'not_applicable');
  assert.strictEqual(normalizeRealVsMock('bogus', 'real'), 'real');
  assert.strictEqual(normalizeRealVsMock('bogus'), 'not_applicable');

  assert.strictEqual(inferRealVsMock({ command_or_check: 'npm run build', status: 'passed' }), 'real');
  assert.strictEqual(inferRealVsMock({ command_or_check: 'git diff --stat', status: 'failed' }), 'real');
  assert.strictEqual(inferRealVsMock({ command_or_check: '人工目测页面', status: 'passed' }), 'not_applicable');
  assert.strictEqual(inferRealVsMock({ command_or_check: 'npm run build', status: 'NOT_RUN' }), 'not_applicable');
  assert.strictEqual(inferRealVsMock({ command_or_check: 'npm run build', status: 'passed', real_vs_mock: 'mock' }), 'mock');
});

test('5. evidence-builder 验证矩阵行携带 real_vs_mock，汇总与行分类一致', () => {
  const rows = buildValidationMatrix({
    typecheck: 'PASSED',
    lint: 'PASSED',
    build: 'PASSED',
    test: 'PASSED',
  });
  assert.strictEqual(rows.every((row) => ['real', 'mock', 'not_applicable'].includes(row.real_vs_mock)), true);
  const gateRows = rows.filter((row) => ['typecheck', 'lint', 'build', 'test'].includes(row.case_id));
  assert.strictEqual(gateRows.length, 4);
  assert.strictEqual(gateRows.every((row) => row.real_vs_mock === 'real'), true, '四门禁实测必须标 real');
  assert.strictEqual(realVsMockForRow({ status: 'unverified', command_or_check: 'npm run test' }), 'not_applicable');
  assert.strictEqual(realVsMockForRow({ status: 'passed', command_or_check: 'NOT_RUN: npm run test @ x' }), 'not_applicable');

  const summary = summarizeValidationForSixQuestions(rows);
  assert.strictEqual(summary.total, rows.length);
  assert.strictEqual(summary.counts.real, 5, '四门禁 + repository-required checks');
  assert.strictEqual(summary.counts.not_applicable, 2, '两个未提供数据的 invariant 行');
  assert.strictEqual(summary.gaps.length, 2);
  assert.strictEqual(summary.gaps.every((gap) => gap.startsWith('NOT_RUN')), true);
});

test('6. L0 六问契约：新格式逐项机检，历史无六问正文保持兼容', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'six-question-root-'));
  try {
    // 历史正文（无 `## PR 六问`）不强制六问字段。
    assert.deepStrictEqual(checkSixQuestionContract(tmpRoot, '## 动机\n老格式正文'), []);

    const okBody = fullSixQuestionBody();
    assert.deepStrictEqual(checkSixQuestionContract(tmpRoot, okBody), []);

    const missing = okBody.replace(/^### ⑥ 人类需决策项$/m, '### 其他');
    assert.ok(checkSixQuestionContract(tmpRoot, missing).some((v) => v.includes('⑥ 人类需决策项')));

    const faked = okBody.replace('按实测填写。', '已通过。');
    assert.ok(checkSixQuestionContract(tmpRoot, faked).some((v) => v.includes('已通过')));

    const noRealMockColumn = okBody.replace('| Check | Result | Details | Real-vs-Mock |', '| Check | Result | Details |');
    assert.ok(checkSixQuestionContract(tmpRoot, noRealMockColumn).some((v) => v.includes('Real-vs-Mock')));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('7. 仓库源码仍渲染六问与 Real-vs-Mock（静态防回退）', () => {
  const violations = checkSixQuestionContract(PROJECT_ROOT, '');
  assert.deepStrictEqual(violations, []);
});
