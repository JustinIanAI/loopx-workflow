'use strict';
/**
 * Goal 3 Story-S2: quality-ingest Oracle Kind anti-spoofing, configurable
 * ocr_block_severity (default high+medium), and mechanical anti-entropy projection.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ORACLE_KINDS,
  DEFAULT_OCR_BLOCK_SEVERITIES,
  parseOcrBlockSeverities,
  resolveOcrBlockSeverities,
  classifyOracleKind,
  buildAntiEntropyProjection,
  formatAntiEntropyLine,
  buildEvidenceContent,
} = require('../../lib/workflows/quality-ingest');

const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

test('AC-S2-1: Oracle Kind classification & anti-spoofing (proven without verified receipt fails closed)', () => {
  assert.deepStrictEqual([...ORACLE_KINDS], ['proven', 'tested', 'trusted', 'na']);

  // Real local exit code -> tested
  assert.strictEqual(classifyOracleKind({ name: 'test', status: 'passed', exitCode: 0 }), 'tested');
  assert.strictEqual(classifyOracleKind({ name: 'lint', status: 'failed', exitCode: 1 }), 'tested');
  // Not run -> na
  assert.strictEqual(classifyOracleKind({ name: 'build', status: 'not_run', exitCode: null }), 'na');
  // Passed without local exitCode -> trusted
  assert.strictEqual(classifyOracleKind({ name: 'test', status: 'passed', exitCode: null }), 'trusted');

  // Counterexample: claiming proven WITHOUT a verified receipt MUST fail closed
  assert.throws(
    () => classifyOracleKind({ name: 'test', status: 'passed', exitCode: 0, oracle_kind: 'proven' }, { headOid: HEAD }),
    (err) => err && err.code === 'ORACLE_KIND_UNPROVEN',
  );

  // Counterexample: claiming proven with MISMATCHED attestation head MUST fail closed
  assert.throws(
    () => classifyOracleKind(
      { name: 'test', status: 'passed', exitCode: 0, oracle_kind: 'proven' },
      {
        headOid: HEAD,
        verifiedAttestation: { ok: true, identities: { business_repo_sha: 'b'.repeat(40) } },
      },
    ),
    (err) => err && err.code === 'ORACLE_KIND_UNPROVEN',
  );

  // Valid verified attestation matching HEAD -> proven allowed
  assert.strictEqual(
    classifyOracleKind(
      { name: 'test', status: 'passed', exitCode: 0, oracle_kind: 'proven' },
      {
        headOid: HEAD,
        verifiedAttestation: { ok: true, identities: { business_repo_sha: HEAD } },
      },
    ),
    'proven',
  );

  // Invalid oracle_kind -> fail closed
  assert.throws(
    () => classifyOracleKind({ name: 'test', status: 'passed', exitCode: 0, oracle_kind: 'magic' }),
    (err) => err && err.code === 'ORACLE_KIND_INVALID',
  );
});

test('AC-S2-2: ocr_block_severity defaults to high+medium, supports config & CLI, and rejects invalid values', () => {
  assert.deepStrictEqual([...DEFAULT_OCR_BLOCK_SEVERITIES], ['high', 'medium']);
  assert.deepStrictEqual(parseOcrBlockSeverities(''), ['high', 'medium']);
  assert.deepStrictEqual(parseOcrBlockSeverities('high'), ['high']);
  assert.deepStrictEqual(parseOcrBlockSeverities('high+medium+low'), ['high', 'medium', 'low']);
  assert.deepStrictEqual(parseOcrBlockSeverities(['HIGH', 'low']), ['high', 'low']);

  assert.throws(
    () => parseOcrBlockSeverities('critical'),
    (err) => err && err.code === 'INVALID_OCR_BLOCK_SEVERITY',
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goal3-ocr-'));
  try {
    fs.writeFileSync(path.join(tmp, 'loopx-workflow.config.json'), JSON.stringify({
      review: { ocr_block_severity: 'high' },
    }));
    assert.deepStrictEqual(resolveOcrBlockSeverities('', tmp), ['high']);
    assert.deepStrictEqual(resolveOcrBlockSeverities('high+medium', tmp), ['high', 'medium']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC-S2-3: hardcoded anti-entropy slogan removed and replaced by real mechanical projection', () => {
  const sampleDiff = [
    'diff --git a/lib/old.js b/lib/old.js',
    'deleted file mode 100644',
    '--- a/lib/old.js',
    '+++ /dev/null',
    '-const dead = 1;',
    '-const dead2 = 2;',
    'diff --git a/lib/new.js b/lib/new.js',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/lib/new.js',
    '+const live = 1;',
  ].join('\n');

  const proj = buildAntiEntropyProjection({ diffText: sampleDiff, ratchetStatus: 'pass', orphanViolations: 0, shortcutViolations: 0 });
  assert.strictEqual(proj.measured, true);
  assert.strictEqual(proj.files_added, 1);
  assert.strictEqual(proj.files_deleted, 1);
  assert.strictEqual(proj.lines_added, 1);
  assert.strictEqual(proj.lines_deleted, 2);
  assert.strictEqual(proj.net_lines, -1);

  const line = formatAntiEntropyLine(proj);
  assert.match(line, /files\(\+1\/~0\/-1\)/);
  assert.match(line, /net=-1/);
  assert.match(line, /ratchet=pass/);

  const unmeasured = formatAntiEntropyLine(buildAntiEntropyProjection({}));
  assert.match(unmeasured, /NOT_MEASURED/);

  const content = buildEvidenceContent({
    feature: 'demo',
    slice: 'full',
    headOid: HEAD,
    reviewSource: 'Default Semantic Review',
    blockerCount: 0,
    warningCount: 0,
    diffSha256: 'd'.repeat(64),
    scope: { fingerprint: 'fp-1' },
    gateSnapshot: { source: 'fixture', error: '', entries: {} },
    gates: [{ name: 'test', command: 'npm run test', coverage: 'ok', residual: '无', exitCode: 0, status: 'passed' }],
    gateVerdict: 'passed',
    docsOnly: false,
    packageLockChanged: false,
    contractRevision: 'c'.repeat(64),
    traceWarnings: [],
    antiEntropy: proj,
  });
  assert.strictEqual(content.includes('彻底消除旧逻辑与废弃变量，零幽灵代码'), false, '硬编码反熵口号必须彻底移除');
  assert.match(content, /反熵增机械投影/);
  assert.match(content, /\| Oracle \| Oracle Kind \|/);
});
