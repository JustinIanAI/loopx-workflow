const { test } = require('node:test');
const assert = require('node:assert');

const rg = require('../../lib/review-governance.js');

test('classify: docs/specs markdown is docs-only; AGENTS.md is not', () => {
  assert.deepStrictEqual(rg.classifyChangedFiles(['docs/a.md', 'specs/features/x/01-decisions.md']), {
    docsOnly: true,
    roots: ['capsule:x'],
  });
  const mixed = rg.classifyChangedFiles(['docs/a.md', 'AGENTS.md']);
  assert.strictEqual(mixed.docsOnly, false);
  assert.deepStrictEqual(mixed.roots, ['agents']);
  assert.strictEqual(rg.classifyChangedFiles([]).docsOnly, false);
  assert.strictEqual(rg.classifyChangedFiles(['skills/x/SKILL.md']).docsOnly, false);
});

test('authority roots cover adr/prd/design/capsule/skill/cli', () => {
  const roots = rg.authorityRoots([
    'AGENTS.md',
    'docs/adr/0026-review-governance.md',
    'docs/prd/loopx-workflow.md',
    'docs/design/loopx-workflow-design.md',
    'specs/features/review-governance/04-contract.md',
    'skills/code-review/scripts/authentic-review.js',
    'bin/loopx-flow',
    'tests/unit/x.test.js',
  ]);
  assert.deepStrictEqual(roots, [
    'adr:0026', 'agents', 'capsule:review-governance', 'cli', 'design', 'prd', 'skill:code-review',
  ]);
});

test('topic conflict: same capsule/ADR topic; different ADR does not conflict; stack parent exempt', () => {
  const candidate = { key: 'capsule:x', roots: ['capsule:x', 'cli'], stack_parent: null, issue: null };
  const open = [
    { pr: 112, marker: { key: 'capsule:x', roots: ['capsule:x'], stack_parent: null, issue: null } },
    { pr: 109, marker: { key: 'adr:0025', roots: ['adr:0025', 'agents'], stack_parent: null, issue: null } },
  ];
  assert.deepStrictEqual(rg.detectTopicConflict(candidate, open), {
    conflict: true, with: [112], shared: ['capsule:x'],
  });
  assert.strictEqual(rg.detectTopicConflict({ ...candidate, stack_parent: 112 }, open).conflict, false);
  assert.strictEqual(
    rg.detectTopicConflict({ key: 'adr:0026', roots: ['adr:0026', 'agents'], stack_parent: null, issue: null }, open).conflict,
    false,
  );
  assert.strictEqual(
    rg.detectTopicConflict({ key: 'adr:0025', roots: ['adr:0025', 'prd'], stack_parent: null, issue: null }, open).conflict,
    true,
  );
  // 无可识别 product root 的纯代码 PR 不能被常量键误判为同主题。
  assert.strictEqual(
    rg.detectTopicConflict({ roots: ['cli'], stack_parent: null, issue: null }, [
      { pr: 1, marker: { roots: ['cli'], stack_parent: null, issue: null } },
    ]).conflict,
    false,
  );
});

test('findings marker round-trips and ignores fenced examples', () => {
  const marker = {
    pr: 116, head: 'ABC1234', verdict: 'REQUEST_CHANGES',
    findings: [{ id: 'R1-F1', severity: 'P1', file: 'a.md', line: 3, summary: 'bad', status: 'fixed', evidence: 'git show' }],
    p3: [{ id: 'R1-P3', file: 'a.md', line: 9, summary: 'nit' }],
  };
  const body = `text\n${rg.buildFindingsMarker(marker)}\n`;
  const parsed = rg.parseFindingsMarker(body);
  assert.strictEqual(parsed.head, 'abc1234');
  assert.strictEqual(parsed.findings[0].status, 'fixed');
  assert.strictEqual(parsed.p3[0].severity, 'P3');
  const fenced = `\`\`\`\n${rg.buildFindingsMarker(marker)}\n\`\`\``;
  assert.strictEqual(rg.parseFindingsMarker(fenced), null);
});

test('findings marker escapes comment/brace literals and round-trips them', () => {
  const summary = 'literal } --> boundary <!-- nested -->';
  const evidence = 'git show } --> `x`';
  const marker = rg.buildFindingsMarker({
    pr: 187, head: 'abc1234', findings: [{ id: 'A', summary, evidence }],
  });
  assert.strictEqual(marker.includes('<!--', 4), false);
  assert.strictEqual(marker.includes('`'), false);
  assert.strictEqual(marker.indexOf('} -->'), marker.length - 5);
  assert.strictEqual(marker.lastIndexOf('} -->'), marker.length - 5);
  const parsed = rg.parseFindingsMarker(marker);
  assert.ok(parsed);
  assert.strictEqual(parsed.findings[0].summary, summary);
  assert.strictEqual(parsed.findings[0].evidence, evidence);
});

test('findings marker parser rejects duplicate keys at any depth', () => {
  const head = (findings) => `<!-- loopx-review-findings: {"schema_version":"loopx_review_findings_v1",`
    + `"pr":187,"head":"abc1234","verdict":"REQUEST_CHANGES","findings":${findings},"p3":[]} -->`;
  assert.strictEqual(rg.parseFindingsMarker(head(
    '[{"id":"A","status":"reproducible","status":"fixed"}]',
  )), null);
  // Unicode 转义等价键："status" 与 "status" 归一后同键。
  assert.strictEqual(rg.parseFindingsMarker(head(
    '[{"id":"A","status":"reproducible","\\u0073tatus":"fixed"}]',
  )), null);
  // 嵌套对象同样严格。
  assert.strictEqual(rg.parseFindingsMarker(head(
    '[{"id":"A","meta":{"a":1,"\\u0061":2}}]',
  )), null);
  const ok = rg.parseFindingsMarker(head('[{"id":"A","status":"reproducible","meta":{"a":1,"b":2}}]'));
  assert.ok(ok);
  assert.strictEqual(ok.findings[0].status, 'reproducible');
});

test('rounds count distinct heads only for the target PR', () => {
  const comments = [
    '<!-- loopx-flow:review:116@aaaaaaa -->',
    '<!-- loopx-flow:review:116@aaaaaaa -->',
    '<!-- loopx-flow:review:116@bbbbbbb -->',
    '<!-- loopx-flow:review:117@ccccccc -->',
    '<!-- loopx-flow:docs-static:116@ddddddd -->',
  ];
  assert.strictEqual(rg.countReviewRounds(comments, 116), 2);
  assert.strictEqual(rg.countReviewRounds(comments, 999), 0);
});

test('summary blocks unresolved P0-P2, ignores fixed/obsolete and P3', () => {
  const reports = [
    {
      head: 'aaaaaaa', verdict: 'REQUEST_CHANGES',
      findings: [
        { id: 'F1', severity: 'P1', file: 'a', line: 1, summary: 'fixed one', status: 'fixed', evidence: 'c1' },
        { id: 'F2', severity: 'P2', file: 'b', line: 2, summary: 'still broken', status: 'reproducible', evidence: 'c2' },
      ],
      p3: [{ id: 'F3', file: 'c', line: 3, summary: 'nit' }],
    },
    { head: 'bbbbbbb', verdict: 'REQUEST_CHANGES', findings: [], p3: [] },
  ];
  const blocked = rg.buildSummary({ pr: 116, head: 'bbbbbbb', reports, evidence: ['npm test PASS'] });
  assert.strictEqual(blocked.ok, false);
  assert.deepStrictEqual(blocked.blockers.map((b) => b.id), ['F2']);
  assert.match(blocked.body, /不可进入 Gate2/);
  assert.match(blocked.body, /非阻塞建议（P3，仅记录一次）/);
  assert.match(blocked.body, /loopx-flow:review-summary:116@bbbbbbb/);

  const clean = rg.buildSummary({
    pr: 116, head: 'bbbbbbb', evidence: ['npm test PASS'],
    reports: [{ head: 'aaaaaaa', verdict: 'APPROVE', findings: [{ id: 'F1', severity: 'P1', file: 'a', line: 1, summary: 'ok', status: 'fixed', evidence: 'c1' }], p3: [] }],
  });
  assert.strictEqual(clean.ok, true);
  assert.match(clean.body, /可进入 Gate2/);
});

test('summary dedupes by stable finding key and accepts declined with reason', () => {
  const reports = [
    { head: 'aaaaaaa', verdict: 'REQUEST_CHANGES', findings: [
      { id: 'R1-F1', severity: 'P2', file: 'a.md', line: 3, summary: 'same issue' },
    ], p3: [] },
    { head: 'bbbbbbb', verdict: 'REQUEST_CHANGES', findings: [
      { id: 'R2-F9', severity: 'P2', file: 'a.md', line: 3, summary: 'same issue', status: 'declined', evidence: 'accepted risk: follow-up #200' },
    ], p3: [] },
  ];
  const r = rg.buildSummary({ pr: 131, head: 'bbbbbbb', reports, evidence: ['check ok'] });
  assert.strictEqual(r.ok, true, JSON.stringify(r.blockers));
  assert.match(r.body, /declined/);

  const noReason = rg.buildSummary({
    pr: 131, head: 'bbbbbbb', evidence: [],
    reports: [{ head: 'aaaaaaa', verdict: 'REQUEST_CHANGES', findings: [
      { id: 'R1-F1', severity: 'P1', file: 'a.md', line: 3, summary: 'x', status: 'declined' },
    ], p3: [] }],
  });
  assert.strictEqual(noReason.ok, false);
});

test('verdict parsing and marker presence', () => {
  assert.strictEqual(rg.verdictFromBody('x\nEnglish verdict: APPROVE\n'), 'APPROVE');
  assert.strictEqual(rg.hasMarker(['a <!-- loopx-flow:docs-static:1@abc -->'], '<!-- loopx-flow:docs-static:1@abc -->'), true);
});

test('verdict 接受标准说明性尾注：破折号 / 括号 / COMMENT', () => {
  // Codex 标准尾注：不应逼着操作者手搓 review-summary。
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE — head 2b6c1f0 (comment-only fallback)\n'), 'APPROVE');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE - legacy review lane\n'), 'APPROVE');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE (comment-only fallback)\n'), 'APPROVE');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE (a) (b)\n'), 'APPROVE');
  assert.strictEqual(rg.verdictFromBody('English verdict: REQUEST_CHANGES — P1 未闭环\n'), 'REQUEST_CHANGES');
  assert.strictEqual(rg.verdictFromBody('English verdict: COMMENT (informational)\n'), 'COMMENT');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE\r\n'), 'APPROVE', 'CRLF 行尾同样可识别');
});

test('verdict 对否定/歧义文本严格 fail-closed', () => {
  assert.strictEqual(rg.verdictFromBody('English verdict: NOT APPROVE\n'), '');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE?\n'), '');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVED\n'), '');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE_MAYBE\n'), '');
  assert.strictEqual(rg.verdictFromBody('English verdict: APPROVE: not really\n'), '');
  assert.strictEqual(rg.verdictFromBody('English verdict: REQUEST_CHANGES (not APPROVE)\n'), 'REQUEST_CHANGES');
  assert.strictEqual(rg.verdictFromBody('prefix English verdict: APPROVE\n'), '');
  assert.strictEqual(rg.verdictFromBody('we should not say APPROVE here\n'), '');
  assert.strictEqual(rg.verdictFromBody(''),
    '');
});

test('summary uses effective capped verdict and prints per-round decisions', () => {
  const marker = rg.buildFindingsMarker({
    pr: 134,
    head: 'abc1234',
    verdict: 'APPROVE',
    findings: [{ id: 'F1', severity: 'P1', file: 'bin/x', line: 1, summary: 'auth bypass' }],
  });
  const reports = rg.extractReports([
    `${marker}\n[CAPPED] approval_contradicts_evidence\nEnglish verdict: REQUEST_CHANGES\n`,
  ], 134);
  assert.strictEqual(reports[0].verdict, 'REQUEST_CHANGES');
  assert.strictEqual(reports[0].model_verdict, 'APPROVE');
  assert.strictEqual(reports[0].capped, true);
  const summary = rg.buildSummary({ pr: 134, head: 'abc1234', reports, evidence: ['head=abc1234'] });
  assert.match(summary.body, /模型 APPROVE → 有效 REQUEST_CHANGES/);
  assert.match(summary.body, /本轮终局总结/);
  assert.match(summary.body, /首见轮/);
  assert.match(summary.body, /对 main 的风险/);
});


test('normalizePath & scopesOverlap handle Windows .\\path consistently with lib/domain/scope-match.js', () => {
  assert.strictEqual(rg.normalizePath('.\\src\\app.js'), 'src/app.js');
  assert.strictEqual(rg.normalizePath('.\\lib\\foo.js'), 'lib/foo.js');
  assert.strictEqual(rg.scopesOverlap('.\\lib\\foo.js', 'lib/foo.js'), true);
  assert.strictEqual(rg.scopesOverlap('.\\lib\\foo.js', 'lib/*.js'), true);
  assert.strictEqual(rg.scopesOverlap('.\\lib\\sub\\foo.js', 'lib/*.js'), false);
});

test('R8：大 Issue 编号在 topic marker/CLI candidate/detectTopicConflict 中保持精度不舍入', () => {
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const big = '9007199254740993';
  const marker = rg.buildTopicMarker({ roots: [], issue: big, stack_parent: null });
  assert.match(marker, new RegExp(`"issue":"${big}"`));
  assert.strictEqual(rg.parseTopicMarker(marker).issue, big);
  assert.strictEqual(rg.detectTopicConflict(
    { roots: [], stack_parent: null, issue: big },
    [{ pr: 9, marker: { roots: [], stack_parent: null, issue: big } }],
  ).conflict, true, '大编号同 Issue 必须判定同主题');
  assert.strictEqual(rg.detectTopicConflict(
    { roots: [], stack_parent: null, issue: big },
    [{ pr: 9, marker: { roots: [], stack_parent: null, issue: '9007199254740992' } }],
  ).conflict, false, '相邻大编号不得因 Number 舍入被误判同主题');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-big-issue-'));
  try {
    const files = path.join(dir, 'files.txt');
    fs.writeFileSync(files, 'lib/workflows/pr.js\n');
    const good = spawnSync(process.execPath, [path.resolve(__dirname, '../../lib/review-governance.js'), 'candidate', '--issue', big, '--files', files], { encoding: 'utf8' });
    assert.strictEqual(good.status, 0, good.stderr);
    const out = JSON.parse(good.stdout);
    assert.strictEqual(out.issue, big);
    assert.strictEqual(out.key, `issue:${big}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
