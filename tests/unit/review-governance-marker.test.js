const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rg = require('../../lib/review-governance.js');

function wrap(payload) {
  return `<!-- loopx-review-findings: ${payload} -->`;
}

test('public round two marker preserves four findings, one P3 and exact evidence', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../fixtures/review-round2-marker.txt'), 'utf8');
  const expected = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  const parsed = rg.parseFindingsMarker(raw);
  assert.deepEqual(parsed, expected);
  assert.equal(parsed.findings.length, 4);
  assert.equal(parsed.p3.length, 1);
  assert.deepEqual(parsed.findings.map((finding) => finding.status), ['fixed', 'fixed', 'reproducible', undefined]);
});

for (const count of [1, 3, 7]) {
  test(`marker round trip preserves ${count} backticks in every string field`, () => {
    const text = `value${'`'.repeat(count)}tail`;
    const marker = {
      pr: 187, head: 'a'.repeat(40), verdict: 'REQUEST_CHANGES',
      findings: [{ id: text, severity: 'P1', file: text, line: 1, summary: text, type: text, status: 'reproducible', evidence: text }],
      p3: [{ id: text, severity: 'P3', file: text, line: 2, summary: text }],
    };
    const encoded = rg.buildFindingsMarker(marker);
    assert.deepEqual(rg.parseFindingsMarker(encoded), { schema_version: 'loopx_review_findings_v1', ...marker });
    assert.equal(encoded.includes('`'), false);
  });
}

test('unresolved P1 cannot collapse into a fixed P2 or make summary ok', () => {
  const encoded = rg.buildFindingsMarker({
    pr: 187, head: 'a'.repeat(40),
    findings: [
      { id: 'A-REAL-P1', severity: 'P1', file: 'a.js', line: 1, summary: 'open`', status: 'reproducible' },
      { id: 'B-fixed', severity: 'P2', file: 'b.js', line: 2, summary: 'closed`', status: 'fixed' },
    ],
  });
  const parsed = rg.parseFindingsMarker(encoded);
  assert.deepEqual(parsed.findings.map((finding) => finding.status), ['reproducible', 'fixed']);
  assert.equal(rg.buildSummary({ reports: [parsed] }).ok, false);
});

for (const text of ['literal } brace', 'literal --> terminator', 'literal } --> boundary', '"} -->" \\ escaped']) {
  test(`marker boundaries preserve ${JSON.stringify(text)}`, () => {
    const encoded = rg.buildFindingsMarker({ findings: [{ id: 'A', summary: text, evidence: text, file: text }] });
    const parsed = rg.parseFindingsMarker(encoded);
    assert.equal(parsed.findings[0].summary, text);
    assert.equal(parsed.findings[0].evidence, text);
    assert.equal(parsed.findings[0].file, text);
    assert.equal(encoded.slice(0, -3).includes('-->'), false);
  });
}

for (const finding of [
  '{"id":"A","status":"reproducible","status":"fixed"}',
  '{"id":"A","status":"reproducible","statu\\u0073":"fixed"}',
  '{"id":"A","severity":"P1","id":"B","severity":"P2","status":"fixed"}',
]) {
  test(`duplicate or collapsed finding keys are rejected: ${finding}`, () => {
    assert.equal(rg.parseFindingsMarker(wrap(`{"schema_version":"loopx_review_findings_v1","findings":[${finding}]}`)), null);
  });
}

test('duplicate top-level and nested object keys reject the report', () => {
  for (const extra of [',"findings":[]', ',"metadata":{"key":1,"key":2}']) {
    assert.equal(rg.parseFindingsMarker(wrap(`{"schema_version":"loopx_review_findings_v1","findings":[]${extra}}`)), null);
  }
});

test('invalid later marker cannot fall back to an earlier approving report', () => {
  const good = rg.buildFindingsMarker({ verdict: 'APPROVE', findings: [] });
  const bad = wrap('{"schema_version":"loopx_review_findings_v1","findings":[],"findings":[{"severity":"P1"}]}');
  assert.equal(rg.parseFindingsMarker(`${good}\n${bad}`), null);
  assert.equal(rg.parseFindingsMarker(`${bad}\n${good}`), null);
});

test('raw legacy marker string delimiters cannot truncate JSON', () => {
  const payload = { schema_version: 'loopx_review_findings_v1', findings: [{ summary: 'literal } --> tail' }] };
  assert.deepEqual(rg.parseFindingsMarker(wrap(JSON.stringify(payload))), payload);
});
