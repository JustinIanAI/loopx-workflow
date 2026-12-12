'use strict';
/**
 * GitHub Issue #187 回归守卫：findings marker 边界截断与重复键。
 *
 * 1. 正文/摘要中的字面量 `} -->`、`<!--`、`-->`、反引号不得让 marker 提前截断，
 *    build → parse 必须无损往返（#162 修复的行内代码保留语义不得回退）；
 * 2. 发射端对字符串做安全编码（`<`、`>`、`{`、`}`、反引号），并在发射前做
 *    往返自校验，校验失败即 fail-closed；
 * 3. 解析端按完整 JSON 对象边界定位 marker，并对所有层级对象做严格重复键检测，
 *    含 `\uXXXX` 转义等价键（Unicode 归一后同键）与嵌套对象；
 * 4. 重复键必须拒绝（返回 null），不得静默采用后者覆盖前者。
 */
const { test } = require('node:test');
const assert = require('node:assert');

const rg = require('../../../lib/review-governance.js');

const SCHEMA = 'loopx_review_findings_v1';

function rawMarker(jsonText) {
  return `<!-- loopx-review-findings: ${jsonText} -->`;
}

function markerFor(finding, extra = {}) {
  return rg.buildFindingsMarker({
    pr: 187,
    head: 'ABCDEF0',
    verdict: 'REQUEST_CHANGES',
    findings: [finding],
    p3: [],
    ...extra,
  });
}

function payloadTextOf(marker) {
  return marker.replace(/^<!--\s*loopx-review-findings:\s*/, '').replace(/\s*-->$/, '');
}

test('literal "} -->" in summary/evidence survives build→parse round trip', () => {
  const summary = 'literal } --> boundary and <!-- comment --> tail';
  const evidence = 'git show --format=%s; } --> `x` <!-- y';
  const marker = markerFor({
    id: 'R1-F1', severity: 'P2', file: 'lib/x.js', line: 7,
    summary, status: 'reproducible', evidence,
  });

  // 发射端必须编码注释定界符与花括号，正文里只剩真正的结束标记。
  const payload = payloadTextOf(marker);
  assert.strictEqual(payload.includes('<!--'), false);
  assert.strictEqual(payload.includes('-->'), false);
  assert.strictEqual(payload.includes('`'), false);
  assert.strictEqual(payload.includes('} -->'), false);
  assert.strictEqual(marker.indexOf('} -->'), marker.length - 5);
  assert.strictEqual(marker.lastIndexOf('} -->'), marker.length - 5);

  const parsed = rg.parseFindingsMarker(`报告正文\n${marker}\n结尾\n`);
  assert.ok(parsed, '标记必须可解析');
  assert.strictEqual(parsed.head, 'abcdef0');
  assert.strictEqual(parsed.findings[0].summary, summary);
  assert.strictEqual(parsed.findings[0].evidence, evidence);
  assert.strictEqual(parsed.findings[0].status, 'reproducible');
});

test('odd backtick counts 1/3/7 round-trip without data loss', () => {
  for (const count of [1, 3, 7]) {
    const summary = `${'`'.repeat(count)} odd backticks and \` lone ${'`'.repeat(count)}`;
    const marker = markerFor({ id: `F${count}`, severity: 'P3', file: 'a.md', line: count, summary });
    assert.strictEqual(payloadTextOf(marker).includes('`'), false);
    const parsed = rg.parseFindingsMarker(marker);
    assert.ok(parsed, `backtick=${count} 必须可解析`);
    assert.strictEqual(parsed.findings[0].summary, summary);
  }
});

test('parse keeps the full marker boundary when a foreign marker embeds literal "} -->"', () => {
  // 旧写入方/手写评论可能未转义；解析端仍必须按完整 JSON 边界读取。
  const summary = 'literal } --> boundary';
  const body = rawMarker(JSON.stringify({
    schema_version: SCHEMA,
    pr: 187,
    head: 'abcdef0',
    verdict: 'REQUEST_CHANGES',
    findings: [{ id: 'A', severity: 'P2', file: 'f', line: 1, summary, status: 'reproducible' }],
    p3: [],
  }));
  const parsed = rg.parseFindingsMarker(body);
  assert.ok(parsed);
  assert.strictEqual(parsed.findings[0].summary, summary);
});

test('duplicate keys are rejected fail-closed', () => {
  const body = rawMarker(
    `{"schema_version":"${SCHEMA}","pr":187,"head":"abcdef0","verdict":"REQUEST_CHANGES",`
    + '"findings":[{"id":"A","severity":"P2","file":"f","line":1,"summary":"x",'
    + '"status":"reproducible","status":"fixed"}],"p3":[]}',
  );
  assert.strictEqual(rg.parseFindingsMarker(body), null);
});

test('Unicode-escaped equivalent keys are rejected as duplicates', () => {
  // "status" 与 "status" 解码后是同一个键。
  const body = rawMarker(
    `{"schema_version":"${SCHEMA}","pr":187,"head":"abcdef0","verdict":"REQUEST_CHANGES",`
    + '"findings":[{"id":"A","severity":"P2","file":"f","line":1,"summary":"x",'
    + '"status":"reproducible","\\u0073tatus":"fixed"}],"p3":[]}',
  );
  assert.strictEqual(rg.parseFindingsMarker(body), null);
  // 反例：转义键与不同键共存时不是重复键，仍可解析。
  const ok = rawMarker(
    `{"schema_version":"${SCHEMA}","pr":187,"head":"abcdef0","verdict":"REQUEST_CHANGES",`
    + '"findings":[{"id":"A","severity":"P2","file":"f","line":1,"summary":"x",'
    + '"\\u0073tatus":"reproducible","note":"y"}],"p3":[]}',
  );
  const parsed = rg.parseFindingsMarker(ok);
  assert.ok(parsed);
  assert.strictEqual(parsed.findings[0].status, 'reproducible');
  assert.strictEqual(parsed.findings[0].note, 'y');
});

test('duplicate keys in nested objects are rejected too', () => {
  const body = rawMarker(
    `{"schema_version":"${SCHEMA}","pr":187,"head":"abcdef0","verdict":"REQUEST_CHANGES",`
    + '"findings":[{"id":"A","severity":"P2","file":"f","line":1,"summary":"x",'
    + '"meta":{"a":1,"\\u0061":2}}],"p3":[]}',
  );
  assert.strictEqual(rg.parseFindingsMarker(body), null);
  // 数组中的对象逐个独立检测：不同对象内的同名键不是重复键。
  const ok = rawMarker(
    `{"schema_version":"${SCHEMA}","pr":187,"head":"abcdef0","verdict":"REQUEST_CHANGES",`
    + '"findings":[{"id":"A","meta":{"a":1}},{"id":"B","meta":{"a":2}}],"p3":[]}',
  );
  assert.ok(rg.parseFindingsMarker(ok));
});

test('#162 公共评论回归：4 findings + 1 P3，P1/reproducible 与 P2/fixed 仍阻断', () => {
  const findings = [
    {
      id: 'R1-F1', severity: 'P1', file: 'lib/review-governance.js', line: 12,
      summary: 'marker 正则用 `(\\{[\\s\\S]*?\\})` 提前截断',
      status: 'reproducible', evidence: 'git grep `FINDINGS_MARKER_RE` 命中 2',
    },
    {
      id: 'R1-F2', severity: 'P2', file: 'lib/review-governance.js', line: 368,
      summary: '`JSON.parse` 静默覆盖重复键',
      status: 'fixed', evidence: 'commit deadbee 增加严格键校验',
    },
    {
      id: 'R1-F3', severity: 'P2', file: 'tests/unit/review-governance.test.js', line: 61,
      summary: "缺少 `'} -->'` 边界回归",
      status: 'fixed', evidence: 'commit deadbee 增加回归用例',
    },
    {
      id: 'R1-F4', severity: 'P3', file: 'docs/design/loopx-workflow-design.md', line: 88,
      summary: '文档未提重复键 fail-closed 语义',
      status: 'fixed', evidence: '文档随代码同步',
    },
  ];
  const p3 = [{ id: 'R1-P3', file: 'lib/review-governance.js', line: 400, summary: '命名可更清晰' }];
  const fullMarker = rg.buildFindingsMarker({
    pr: 187, head: 'ABCDEF0', verdict: 'REQUEST_CHANGES', findings, p3,
  });
  const body = `${fullMarker}\nEnglish verdict: REQUEST_CHANGES\n`;
  const parsed = rg.parseFindingsMarker(body);
  assert.ok(parsed);
  assert.strictEqual(parsed.findings.length, 4);
  assert.strictEqual(parsed.p3.length, 1);
  assert.deepStrictEqual(
    parsed.findings.map((f) => [f.id, f.status, f.evidence]),
    findings.map((f) => [f.id, f.status, f.evidence]),
  );
  const reports = rg.extractReports([body], 187);
  assert.strictEqual(reports.length, 1);
  const summary = rg.buildSummary({ pr: 187, head: 'abcdef0', reports, evidence: ['npm test PASS'] });
  assert.strictEqual(summary.ok, false);
  assert.deepStrictEqual(summary.blockers.map((b) => b.id), ['R1-F1']);
});
