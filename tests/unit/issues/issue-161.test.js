'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const rg = require('../../../lib/review-governance.js');

// 与 review-governance.test.js 一致：跨轮稳定键 = file|line|规范化 summary。
// 这里刻意让同一 finding 在不同轮次使用「带/不带行内代码」的 summary，
// 复现 stripCode 在 marker 解析阶段删除行内代码导致的 key 漂移。
function markerBody({ pr, head, findings, p3 = [] }) {
  return rg.buildFindingsMarker({ pr, head, verdict: 'REQUEST_CHANGES', findings, p3 });
}

function roundRow(body, index) {
  return body.split('\n').find((line) => line.startsWith(`| ${index} |`)) || '';
}

function cells(row) {
  return row.split('|').map((c) => c.trim());
}

test('findings marker 解析保留行内代码，跨轮稳定键不漂移', () => {
  const pr = 221;
  const round1 = markerBody({
    pr,
    head: 'a'.repeat(10),
    findings: [{
      id: 'R1-F1',
      severity: 'P2',
      type: '文档口径',
      file: 'docs/adr/0015-x.md',
      line: 100,
      summary: '仍只写 `acceptance_gaps`，没有列出结构契约',
      status: 'reproducible',
      evidence: 'git grep `acceptance_gaps` 命中 2',
    }],
  });
  const round2 = markerBody({
    pr,
    head: 'b'.repeat(10),
    // 模型本轮不再加反引号：语义相同，但旧实现会把它当成另一条 finding。
    findings: [{
      id: 'R2-F1',
      severity: 'P2',
      file: 'docs/adr/0015-x.md',
      line: 100,
      summary: '仍只写 acceptance_gaps，没有列出结构契约',
      status: 'reproducible',
      evidence: 'git grep acceptance_gaps 命中 2',
    }],
  });

  const reports = rg.extractReports([round1, round2].map((b) => `${b}\nEnglish verdict: REQUEST_CHANGES\n`), pr);
  assert.strictEqual(reports.length, 2);
  // 解析阶段不得删除行内代码：处置依据必须可读。
  assert.match(reports[0].findings[0].evidence, /`acceptance_gaps`/);
  assert.match(reports[0].findings[0].summary, /`acceptance_gaps`/);

  const summary = rg.buildSummary({ pr, head: 'b'.repeat(10), reports, evidence: ['head=bbbbbbbbbb'] });
  assert.strictEqual(summary.ok, false);
  // 第二轮没有新增 finding：稳定键在带/不带反引号之间保持一致。
  assert.strictEqual(cells(roundRow(summary.body, 2))[4], '0', summary.body);
  // 账本只有一行该 finding（不因 key 漂移重复）。
  const occurrences = summary.body.split('\n').filter((l) => l.startsWith('| R'));
  assert.strictEqual(occurrences.length, 1, summary.body);
});

test('三轮后以 --ledger 闭环末轮 P1：exit 0 且正文不自相矛盾', () => {
  const pr = 221;
  const head = 'c'.repeat(10);
  const baseFinding = {
    file: 'docs/adr/0015-x.md',
    line: 100,
    summary: '仍只写 `acceptance_gaps`，没有列出结构契约',
  };
  const reports = [
    {
      head: 'a'.repeat(10),
      verdict: 'REQUEST_CHANGES',
      findings: [{ id: 'R1-F1', severity: 'P2', type: '文档口径', ...baseFinding, status: 'reproducible', evidence: 'git grep 命中' }],
      p3: [],
    },
    {
      head: 'b'.repeat(10),
      verdict: 'REQUEST_CHANGES',
      findings: [{ id: 'R2-F1', severity: 'P2', ...baseFinding, status: 'reproducible', evidence: 'git grep 仍命中' }],
      p3: [],
    },
    {
      head,
      verdict: 'REQUEST_CHANGES',
      findings: [{ id: 'R3-F1', severity: 'P1', ...baseFinding, status: 'reproducible', evidence: '同类缺陷重复出现' }],
      p3: [],
    },
  ];
  // 末轮之后由提交 6163053 真实修复；人工账本把它裁决为 fixed + evidence。
  const ledgerReports = reports.map((r, i) => (i === reports.length - 1
    ? {
      ...r,
      findings: r.findings.map((f) => ({
        ...f,
        status: 'fixed',
        evidence: '提交 `6163053` 回写 ADR-0015:100/154；`git grep acceptance_gaps` 0 命中',
      })),
    }
    : r));

  const summary = rg.buildSummary({
    pr,
    head,
    reports: ledgerReports,
    evidence: ['head=cccccccccc', 'change-quality verify ok=true'],
    ledger: true,
  });

  assert.strictEqual(summary.ok, true, JSON.stringify(summary.blockers));
  // 不允许「本轮要求修改」与「可进入 Gate2」并存。
  assert.doesNotMatch(summary.body, /本轮要求修改/);
  assert.match(summary.body, /可进入 Gate2/);
  // 明确说明末轮 verdict 是历史结论，关闭依据来自账本。
  assert.match(summary.body, /末轮 verdict 为历史结论/);
  assert.match(summary.body, /账本裁决后无未闭环 P0–P2/);
  // 账本裁决条目必须可区分。
  assert.match(summary.body, /fixed（账本裁决）/);
  // 处置依据里的行内代码保留。
  assert.match(summary.body, /`6163053`/);
  assert.match(summary.body, /`acceptance_gaps`/);
});

test('Findings 表含类型列：有 type 展示原值，缺省写未标注', () => {
  const pr = 221;
  const summary = rg.buildSummary({
    pr,
    head: 'd'.repeat(10),
    evidence: ['head=dddddddddd'],
    reports: [{
      head: 'd'.repeat(10),
      verdict: 'APPROVE',
      findings: [
        {
          id: 'F1', severity: 'P0', type: '测试缺口', file: 'a.md', line: 1, summary: 'one', status: 'fixed', evidence: 'c1',
        },
        {
          id: 'F2', severity: 'P1', file: 'b.md', line: 2, summary: 'two', status: 'obsolete',
        },
        {
          id: 'F3', severity: 'P3', file: 'c.md', line: 3, summary: 'non-blocking',
        },
      ],
      p3: [],
    }],
  });

  assert.match(summary.body, /\| id \| 首见轮 \| 最后轮 \| 严重度 \| 位置 \| 问题 \| 类型 \| 处置 \| 处置依据 \| 对 main 的风险 \|/);
  const rowF1 = summary.body.split('\n').find((l) => l.startsWith('| F1 |'));
  const rowF2 = summary.body.split('\n').find((l) => l.startsWith('| F2 |'));
  assert.ok(rowF1.includes('测试缺口'), summary.body);
  assert.ok(rowF2.includes('未标注'), summary.body);
});

test('行内代码中的示例 marker 不得被解析为 report', () => {
  const pr = 221;
  const example = markerBody({
    pr,
    head: 'f'.repeat(10),
    findings: [{ id: 'EXAMPLE', severity: 'P1', file: 'a.md', line: 1, summary: 'example' }],
  });
  const inline = `说明：\`${example}\` 只是 marker 格式示例。`;
  assert.strictEqual(rg.parseFindingsMarker(inline), null);
  assert.strictEqual(rg.extractReports([inline], pr).length, 0);

  // 双反引号（``...``）同样是代码跨度，必须按反引号 run 长度配对识别。
  const doubleWrapped = `说明：\`\`${example}\`\` 只是 marker 格式示例。`;
  assert.strictEqual(rg.parseFindingsMarker(doubleWrapped), null);
  assert.strictEqual(rg.extractReports([doubleWrapped], pr).length, 0);

  // 真实 marker 与行内示例共存时，只接受真实 marker。
  const real = markerBody({
    pr,
    head: 'a'.repeat(10),
    findings: [{ id: 'REAL', severity: 'P2', file: 'b.md', line: 2, summary: 'real' }],
  });
  const reports = rg.extractReports([`${inline}\n\n${doubleWrapped}\n\n${real}\nEnglish verdict: REQUEST_CHANGES\n`], pr);
  assert.strictEqual(reports.length, 1);
  assert.strictEqual(reports[0].findings[0].id, 'REAL');

  // 未配对的孤立反引号按字面量处理，不能吞掉其后的真实 marker。
  assert.strictEqual(rg.extractReports([`孤立反引号 \` 说明\n\n${real}`], pr).length, 1);
});

test('围栏示例不误伤其后的真实 marker；未闭合围栏保持 fail-closed', () => {
  const pr = 221;
  const example = markerBody({
    pr,
    head: 'f'.repeat(10),
    findings: [{ id: 'EXAMPLE', severity: 'P1', file: 'a.md', line: 1, summary: 'example' }],
  });
  const real = markerBody({
    pr,
    head: 'a'.repeat(10),
    findings: [{ id: 'REAL', severity: 'P2', file: 'b.md', line: 2, summary: 'real' }],
  });
  const fencedThenReal = `示例：\n\`\`\`\n${example}\n\`\`\`\n\n${real}\nEnglish verdict: REQUEST_CHANGES\n`;
  const reports = rg.extractReports([fencedThenReal], pr);
  assert.strictEqual(reports.length, 1);
  assert.strictEqual(reports[0].findings[0].id, 'REAL');
  assert.strictEqual(rg.parseFindingsMarker(`\`\`\`\n${real}\n`), null);
});

test('--ledger 模式 fixed 缺 evidence 不闭环；默认路径保持既有口径', () => {
  const reports = [{
    head: 'e'.repeat(10),
    verdict: 'REQUEST_CHANGES',
    findings: [{ id: 'F1', severity: 'P1', file: 'a.md', line: 1, summary: 'needs proof', status: 'fixed' }],
    p3: [],
  }];
  const strict = rg.buildSummary({ pr: 221, head: 'e'.repeat(10), evidence: [], reports, ledger: true });
  assert.strictEqual(strict.ok, false);
  assert.strictEqual(strict.blockers.length, 1);

  // 非 --ledger 的模型 marker 路径沿用既有语义：fixed 自评即关闭，不引入静默行为变更。
  const baseline = rg.buildSummary({ pr: 221, head: 'e'.repeat(10), evidence: [], reports });
  assert.strictEqual(baseline.ok, true);
});
