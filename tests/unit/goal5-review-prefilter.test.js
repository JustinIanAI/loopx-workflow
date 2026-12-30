'use strict';
/**
 * Goal 5 Option B: Zero-dependency Layer 1 review prefilter tool layer (`lib/prefilter/`)
 * — <=80KB sharding, 100KB indivisible unit lossless ordered continuation shards &
 * fail-closed `oversized_unit`, JS/TS 1-hop expansion, `reuse-candidates.md`,
 * Precision-over-Recall 3-tier signals, and A1 external extension override precedence.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  LOCAL_PREFILTER_SCHEMA,
  DEFAULT_MAX_SHARD_BYTES,
  PREFILTER_SEVERITIES,
  runLocalPrefilter,
  shardDiff,
  reassembleContinuationShards,
  expandOneHopDependencies,
  buildReuseCandidates,
  classifyPrefilterSignals,
} = require('../../lib/prefilter');

test('AC-S1-1 (Q05): 100KB indivisible single literal produces <=80KB ordered continuation shards with lossless reassembly, or fail-closed oversized_unit when disabled', () => {
  assert.strictEqual(DEFAULT_MAX_SHARD_BYTES, 80 * 1024);
  const bigLiteral = 'A'.repeat(100 * 1024);
  const bigDiff = [
    'diff --git a/lib/big-const.js b/lib/big-const.js',
    '--- a/lib/big-const.js',
    '+++ b/lib/big-const.js',
    '@@ -1 +1 @@',
    `+const BIG = "${bigLiteral}";`,
    '',
  ].join('\n');

  // 1. Default: ordered continuation shards strictly <= 80KB + lossless reassembly
  const sharded = shardDiff(bigDiff);
  assert.strictEqual(sharded.ok, true);
  assert.strictEqual(sharded.status, 'ok');
  assert.deepStrictEqual(sharded.continuation_units, ['lib/big-const.js']);
  assert.strictEqual(sharded.shards.length, 2);
  for (const s of sharded.shards) {
    assert.strictEqual(s.kind, 'continuation');
    assert.ok(s.bytes <= DEFAULT_MAX_SHARD_BYTES, `shard ${s.shard_id} exceeded 80KB: ${s.bytes}`);
    assert.strictEqual(s.unit_id, 'lib/big-const.js');
    assert.strictEqual(s.part_total, 2);
    assert.ok(Array.isArray(s.byte_range) && s.byte_range.length === 2);
  }
  const reassembled = reassembleContinuationShards(sharded.shards, 'lib/big-const.js');
  assert.strictEqual(reassembled.ok, true);
  assert.strictEqual(reassembled.content, bigDiff);

  // 2. Policy forbids continuation -> fail-closed oversized_unit (never silently skips/truncates)
  const blocked = shardDiff(bigDiff, { allowContinuation: false });
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.status, 'oversized_unit');
  assert.strictEqual(blocked.oversized_unit.unit_id, 'lib/big-const.js');
});

test('AC-S1-2: 1-hop JS/TS dependency expansion, reuse-candidates.md discovery, and Precision-over-Recall 3-tier signals', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goal5-prefilter-'));
  try {
    fs.mkdirSync(path.join(tmp, 'lib', 'a'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'lib', 'b'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'lib', 'a', 'helper.js'), 'function computeDigest(x) { return x; }\nmodule.exports = { computeDigest };\n');
    fs.writeFileSync(path.join(tmp, 'lib', 'b', 'target.js'), "const h = require('../a/helper');\nfunction computeDigest(x) { return h.computeDigest(x); }\nmodule.exports = { computeDigest };\n");
    fs.writeFileSync(path.join(tmp, 'lib', 'b', 'caller.js'), "const t = require('./target');\nmodule.exports = { t };\n");

    const exp = expandOneHopDependencies({ repoRoot: tmp, changedFiles: ['lib/b/target.js'] });
    assert.strictEqual(exp.fallback, false);
    assert.ok(exp.neighbors.includes('lib/a/helper.js'), 'outgoing 1-hop import must be discovered');
    assert.ok(exp.neighbors.includes('lib/b/caller.js'), 'incoming 1-hop caller must be discovered');

    const diff = [
      'diff --git a/lib/b/target.js b/lib/b/target.js',
      '--- a/lib/b/target.js',
      '+++ b/lib/b/target.js',
      '@@ -1,2 +1,4 @@',
      '+function computeDigest(x) { return x; }',
      '+const bad = eval("1+1");',
      '+try { foo(); } catch (e) {}',
      '+// TODO: clean up',
    ].join('\n');

    const reuse = buildReuseCandidates({ repoRoot: tmp, diff, changedFiles: ['lib/b/target.js'] });
    assert.strictEqual(reuse.candidates.length, 1);
    assert.strictEqual(reuse.candidates[0].symbol, 'computeDigest');
    assert.deepStrictEqual(reuse.candidates[0].existing_files, ['lib/a/helper.js']);
    assert.match(reuse.markdown, /computeDigest/);
    assert.match(reuse.markdown, /lib\/a\/helper\.js/);

    assert.deepStrictEqual([...PREFILTER_SEVERITIES], ['high', 'medium', 'low']);
    const signals = classifyPrefilterSignals(diff);
    assert.ok(signals.some((s) => s.severity === 'high' && s.rule_id === 'dynamic-code-exec'));
    assert.ok(signals.some((s) => s.severity === 'medium' && s.rule_id === 'empty-catch-block'));
    assert.ok(signals.some((s) => s.severity === 'low' && s.rule_id === 'added-todo-marker'));

    // Full runLocalPrefilter writes prefilter-manifest.json & reuse-candidates.md into workDir
    const workDir = path.join(tmp, 'work');
    fs.mkdirSync(workDir, { recursive: true });
    const full = runLocalPrefilter({ repoRoot: tmp, diff, changedFiles: ['lib/b/target.js'], workDir });
    assert.strictEqual(full.schema_version, LOCAL_PREFILTER_SCHEMA);
    assert.strictEqual(full.ok, true);
    assert.strictEqual(full.read_only, true);
    assert.ok(fs.existsSync(path.join(workDir, 'prefilter-manifest.json')));
    assert.ok(fs.existsSync(path.join(workDir, 'reuse-candidates.md')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
