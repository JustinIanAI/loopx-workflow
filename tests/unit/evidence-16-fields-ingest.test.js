'use strict';
/**
 * Feature: 05-evidence 16 字段 / 六态 / Freshness（REQ-EVIDENCE-1，V1.2 Wave 1B）
 *
 * 验收点：
 *   - 结构化证据合同固定 16 列且 Status 只能取六态；
 *   - Freshness 失效矩阵覆盖 5 个触发源，package.json/lock 变化使 Test 行 stale；
 *   - REQ-TRACE-3 对未追踪需求只 WARN 不阻断；
 *   - 运行态临时 evidence_refs 在写收据前被过滤。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  EVIDENCE_FIELDS,
  EVIDENCE_STATES,
  gateEvidenceState,
  buildStructuredEvidenceRows,
  buildFreshnessMatrix,
  collectTraceWarnings,
  filterEvidenceRefs,
  isDocsOnlyChange,
  packageLockChangedSinceGate,
  renderStructuredEvidenceTable,
  renderFreshnessMatrix,
  buildEvidenceContent,
} = require('../../lib/workflows/quality-ingest');

const HEAD = 'a'.repeat(40);
const FINGERPRINT = 'fp-0123456789abcdef';
const CONTRACT_REVISION = 'c'.repeat(64);

function gate(name, status) {
  return {
    name,
    command: `npm run ${name}`,
    coverage: '门禁实测',
    residual: '无',
    exitCode: status === 'passed' ? 0 : 1,
    status,
    reason: '',
  };
}

function evidenceContext(overrides = {}) {
  return {
    feature: 'fixture-feature',
    slice: 'full',
    headOid: HEAD,
    reviewSource: 'Default Semantic Review',
    blockerCount: 0,
    warningCount: 0,
    diffSha256: 'd'.repeat(64),
    scope: { fingerprint: FINGERPRINT },
    gateSnapshot: { source: 'fixture', error: '', entries: {} },
    gates: [gate('typecheck', 'passed'), gate('lint', 'passed'), gate('build', 'passed'), gate('test', 'passed')],
    gateVerdict: 'passed',
    docsOnly: false,
    packageLockChanged: false,
    contractRevision: CONTRACT_REVISION,
    traceWarnings: [],
    ...overrides,
  };
}

test('1. 证据合同固定 16 字段且 Status 只能取六态', () => {
  assert.strictEqual(EVIDENCE_FIELDS.length, 16);
  for (const field of ['Oracle', 'Scope', 'Real-vs-Mock', 'Freshness', 'Gate Verdict']) {
    assert.ok(EVIDENCE_FIELDS.includes(field), `缺少字段 ${field}`);
  }
  assert.deepStrictEqual(
    [...EVIDENCE_STATES],
    ['unverified', 'recorded', 'current', 'stale', 'failed', 'unavailable'],
  );

  const rows = buildStructuredEvidenceRows(evidenceContext());
  assert.strictEqual(rows.length, 4);
  for (const row of rows) {
    assert.strictEqual(Object.keys(row).length, 16, `行必须有 16 个字段: ${row.evidenceRef}`);
    assert.ok(EVIDENCE_STATES.includes(row.status), `Status 越界: ${row.status}`);
    assert.strictEqual(row.head, HEAD);
    assert.strictEqual(row.scopeFingerprint, FINGERPRINT);
    assert.strictEqual(row.contractRevision, CONTRACT_REVISION);
    assert.strictEqual(row.docsOnly, 'no');
    assert.strictEqual(row.realVsMock, 'real');
  }
  const table = renderStructuredEvidenceTable(rows);
  assert.ok(table.startsWith(`| ${EVIDENCE_FIELDS.join(' | ')} |`));
  assert.strictEqual(table.includes('not_applicable'), false, '四门禁不得标 not_applicable');
});

test('2. 六态映射：passed→current，failed→failed，缺结果→unverified，依赖 blobs 变化→stale', () => {
  assert.strictEqual(gateEvidenceState({ name: 'typecheck', status: 'passed' }), 'current');
  assert.strictEqual(gateEvidenceState({ name: 'lint', status: 'failed' }), 'failed');
  assert.strictEqual(gateEvidenceState({ name: 'build', status: 'not_run' }), 'unverified');
  assert.strictEqual(gateEvidenceState(null), 'unverified');
  assert.strictEqual(
    gateEvidenceState({ name: 'test', status: 'passed' }, { packageLockChanged: true }),
    'stale',
    'package.json/lock 变化必须使 Test 行 stale',
  );
  assert.strictEqual(
    gateEvidenceState({ name: 'typecheck', status: 'passed' }, { packageLockChanged: true }),
    'current',
    '依赖变化只失效 Test 行',
  );

  const staleRows = buildStructuredEvidenceRows(evidenceContext({ packageLockChanged: true }));
  assert.strictEqual(staleRows.find((row) => row.evidenceRef === 'REQ-GATE-1:test').status, 'stale');
});

test('3. Freshness 失效矩阵覆盖 5 个触发源并给出状态', () => {
  const matrix = buildFreshnessMatrix(evidenceContext());
  assert.strictEqual(matrix.length, 5);
  assert.deepStrictEqual(
    matrix.map((row) => row.trigger),
    ['scope_fingerprint', 'headRefOid', 'contract_revision', 'docs-only diff', 'package.json / package-lock.json'],
  );
  assert.strictEqual(matrix.every((row) => EVIDENCE_STATES.includes(row.state)), true);

  const changed = buildFreshnessMatrix(evidenceContext({ packageLockChanged: true, docsOnly: true }));
  assert.strictEqual(changed.find((row) => row.trigger === 'package.json / package-lock.json').state, 'stale');
  assert.strictEqual(changed.find((row) => row.trigger === 'docs-only diff').state, 'current');

  const empty = buildFreshnessMatrix(evidenceContext({ headOid: '', scope: null, contractRevision: '' }));
  for (const trigger of ['scope_fingerprint', 'headRefOid', 'contract_revision']) {
    assert.strictEqual(empty.find((row) => row.trigger === trigger).state, 'unavailable');
  }
  assert.match(renderFreshnessMatrix(matrix), /^\| Trigger \| Observed \| State \| Effect \|$/m);
});

test('4. buildEvidenceContent 输出结构化合同、Freshness 矩阵与追溯段', () => {
  const content = buildEvidenceContent(evidenceContext({
    traceWarnings: ['REQ-TRACE-3: 未追踪需求 REQ-X'],
  }));
  assert.match(content, /^## 4\. 结构化证据合同/m);
  assert.match(content, /^## 5\. 证据新鲜度失效矩阵/m);
  assert.match(content, /^## 6\. 需求追溯/m);
  assert.ok(content.includes(`| ${EVIDENCE_FIELDS.join(' | ')} |`));
  assert.match(content, /REQ-TRACE-3: 未追踪需求 REQ-X/);
  assert.strictEqual(content.includes('not_applicable'), false, '全绿证据不得出现 not_applicable');

  const traceFree = buildEvidenceContent(evidenceContext());
  assert.match(traceFree, /无未追踪需求 WARN/);
});

test('5. REQ-TRACE-3：02-prd 引用的 REQ 未在 03-stories/04-contract 追踪时 WARN', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-warn-'));
  try {
    const capsule = path.join(root, 'specs', 'features', 'trace-feature');
    fs.mkdirSync(capsule, { recursive: true });
    fs.writeFileSync(path.join(capsule, '02-prd.md'), '- REQ-A-1 目标\n- REQ-B-2 目标\n');
    fs.writeFileSync(path.join(capsule, '03-stories.md'), '- 覆盖 REQ-B-2\n');
    fs.writeFileSync(path.join(capsule, '04-contract.md'), '# contract\n');

    const warnings = collectTraceWarnings('trace-feature', root);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /REQ-TRACE-3/);
    assert.match(warnings[0], /REQ-A-1/);
    assert.strictEqual(warnings.some((w) => w.includes('REQ-B-2')), false, '已追踪需求不得 WARN');
    assert.deepStrictEqual(collectTraceWarnings('missing-feature', root), [], '无胶囊目录时零告警');
    assert.deepStrictEqual(collectTraceWarnings('', root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('6. filterEvidenceRefs 过滤运行态临时/越界 refs，保留 exact scope 内 path 引用', () => {
  const refs = [
    'path:lib/a.js:3',
    'path:lib/a.js:3',
    'path:.loopx/registry.json',
    'path:.codex/loopx/state.json',
    'path:tmp/run.json',
    'path:other/b.js:1',
  ];
  assert.deepStrictEqual(filterEvidenceRefs(refs, ['lib/a.js']), ['path:lib/a.js:3']);
  assert.deepStrictEqual(
    filterEvidenceRefs(refs, []),
    ['path:lib/a.js:3', 'path:other/b.js:1'],
    'allow 为空时只过滤运行态临时路径',
  );
  assert.deepStrictEqual(filterEvidenceRefs([], ['lib/a.js']), []);
});

test('7. docs-only 判定对齐 ADR-0026：AGENTS/README/skills/.github 不算纯文档', () => {
  assert.strictEqual(isDocsOnlyChange(['docs/QUICKSTART.md']), true);
  assert.strictEqual(isDocsOnlyChange(['docs/a.md', 'notes.md']), true);
  // ADR-0026 第 24 行：常驻指令/模板面不属于文档静态路径。
  assert.strictEqual(isDocsOnlyChange(['AGENTS.md']), false);
  assert.strictEqual(isDocsOnlyChange(['README.md']), false);
  assert.strictEqual(isDocsOnlyChange(['skills/code-review/SKILL.md']), false);
  assert.strictEqual(isDocsOnlyChange(['.github/PULL_REQUEST_TEMPLATE.md']), false);
  assert.strictEqual(isDocsOnlyChange(['docs/QUICKSTART.md', 'README.md']), false);
  assert.strictEqual(isDocsOnlyChange(['specs/features/f/04-contract.md']), false);
  assert.strictEqual(isDocsOnlyChange([]), false);
});

test('8. packageLockChanged 只比较门禁 head 之后的依赖 blob，不误伤合规 PR', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-drift-'));
  const git = (args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"a","version":"1.0.0"}\n');
    fs.writeFileSync(path.join(repo, 'README.md'), '# a\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'gate-head'], { cwd: repo });
    const gateHead = git(['rev-parse', 'HEAD']);

    // 门禁就在当前 HEAD：即使 package.json 相对 base 改过，也不 stale。
    assert.strictEqual(packageLockChangedSinceGate(gateHead, gateHead, repo), false);

    fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"a","version":"1.0.1"}\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'post-gate-lock'], { cwd: repo });
    const afterGate = git(['rev-parse', 'HEAD']);
    assert.strictEqual(packageLockChangedSinceGate(gateHead, afterGate, repo), true, '门禁后改 package.json 必须 stale');

    // 只有 docs 变化不算依赖 blob 变化。
    fs.writeFileSync(path.join(repo, 'README.md'), '# a2\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'docs-only'], { cwd: repo });
    const docsHead = git(['rev-parse', 'HEAD']);
    assert.strictEqual(packageLockChangedSinceGate(afterGate, docsHead, repo), false);
    assert.strictEqual(packageLockChangedSinceGate('', docsHead, repo), false);
    assert.strictEqual(packageLockChangedSinceGate('not-a-sha', docsHead, repo), false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('9. Freshness 列跟随 Status：stale 行不得标 current（P3-2）', () => {
  const rows = buildStructuredEvidenceRows(evidenceContext({ packageLockChanged: true }));
  const testRow = rows.find((row) => row.evidenceRef === 'REQ-GATE-1:test');
  assert.strictEqual(testRow.status, 'stale');
  assert.strictEqual(testRow.freshness, 'stale', 'Status=stale 时 Freshness 必须同为 stale');

  const others = rows.filter((row) => row.evidenceRef !== 'REQ-GATE-1:test');
  assert.strictEqual(others.length, 3);
  for (const row of others) {
    assert.strictEqual(row.status, 'current');
    assert.strictEqual(row.freshness, 'current', `非 stale 行在有 head 时应为 current: ${row.evidenceRef}`);
  }

  const headless = buildStructuredEvidenceRows(evidenceContext({ headOid: '' }));
  for (const row of headless) {
    assert.strictEqual(row.freshness, 'unavailable', '无 head 时 Freshness 必须 unavailable');
  }

  const failed = buildStructuredEvidenceRows(evidenceContext({
    gates: [gate('typecheck', 'failed'), gate('lint', 'passed'), gate('build', 'passed'), gate('test', 'passed')],
  }));
  assert.strictEqual(failed.find((row) => row.evidenceRef === 'REQ-GATE-1:typecheck').freshness, 'current');
});
