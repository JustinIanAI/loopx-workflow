const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  renderPrBody,
  demoteHeadings,
  truncateMarkdown,
} = require('../../lib/pr/body-generator');

test('pr-body-generator B1-B7: zero I/O, deterministic feature & issue modes, fence safety, and fallback defaults', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../lib/pr/body-generator.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"]node:(?:fs|child_process)['"]\)/, 'body-generator must stay zero-I/O');

  const input = {
    diff: 'diff --git a/bin/loopx-flow b/bin/loopx-flow\n--- a/bin/loopx-flow\n+++ b/bin/loopx-flow\n',
    prdText: '# PRD\n\n## 1. 背景\nFix bottleneck\n\n## 2. 风险\nLow risk\n',
    decisionsText: '---\nstatus: APPROVED\n---\n- id: D1\n  question: "How?"\n  recommendation: "Pure fn"\n  reason: "Testable"\n',
    matrixItems: [{ command_or_check: 'npm run test', status: 'passed', result: 'ok' }],
    scanFindings: [{ rule: 'no-todo', line: 'bin/loopx-flow:10' }],
    describeFile: (f) => `changed ${f}`,
  };
  const out1 = renderPrBody(input);
  const out2 = renderPrBody(input);
  assert.strictEqual(out1, out2);
  assert.match(out1, /Fix bottleneck/);
  assert.match(out1, /D1.*Pure fn/);
  assert.match(out1, /Low risk/);
  assert.match(out1, /`npm run test` \| PASSED \| ok/);
  assert.match(out1, /no-todo/);

  // Missing fields -> NOT_PROVIDED
  const emptyOut = renderPrBody({});
  assert.match(emptyOut, /NOT_PROVIDED/);

  // Issue mode: strips embedded loopx-meta/impact, demotes headings outside fences, honors R2
  const issueOut = renderPrBody({
    issueBodyText: '# Root\n```sh\n# keep comment\n```\n<!-- loopx-impact: {"impact":"R0"} -->\n',
    impact: 'R2',
    evidenceText: '### 验证矩阵\n\n| Check | Result |\n|---|---|\n| gate | PASS |\n',
  });
  assert.doesNotMatch(issueOut, /loopx-impact:\s*\{/);
  assert.match(issueOut, /## Root/);
  assert.match(issueOut, /# keep comment/);
  assert.match(issueOut, /impact:R2/);
  assert.match(issueOut, /\| gate \| PASS \|/);

  // Truncation closes unclosed fences cleanly
  const longFence = 'intro\n\n```js\n' + 'x'.repeat(200) + '\n```';
  const truncated = truncateMarkdown(longFence, 50);
  const fenceCount = (truncated.match(/```/g) || []).length;
  assert.strictEqual(fenceCount % 2, 0);

  // Heading demotion preserves fenced comments
  assert.strictEqual(demoteHeadings('# H1\n```\n# comment\n```'), '## H1\n```\n# comment\n```');
});
