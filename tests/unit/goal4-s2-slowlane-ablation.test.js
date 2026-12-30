'use strict';
/**
 * Goal 4 Story-S2: slow_lane concurrent Map-Reduce template, L3 /no-prose
 * double-blind ablation quantitative pruner, and run-ocr.sh parity retirement gate.
 */
const { test } = require('node:test');
const assert = require('node:assert');

const {
  SLOW_LANE_PLAN_SCHEMA,
  planSlowLaneShards,
  runSlowLaneMapReduce,
} = require('../../lib/review/slow-lane');
const {
  ABLATION_PRUNING_SCHEMA,
  evaluateAblationReport,
  formatAblationPruningPlan,
} = require('../../lib/eval/ablation-pruner');
const { evaluateOcrRetirementGate } = require('../../lib/workflows/check');

test('AC-S2-1: planSlowLaneShards partitions bounded shards + cross_slice + adversary and runSlowLaneMapReduce fails closed on errors or approval_gap', async () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js\n+const a = "' + 'x'.repeat(120) + '";\n',
    'diff --git a/lib/b.js b/lib/b.js\n+const b = "' + 'y'.repeat(120) + '";\n',
  ].join('');
  const plan = planSlowLaneShards({ pr: 271, headOid: 'a'.repeat(40), diff, maxShardBytes: 180 });
  assert.strictEqual(plan.schema_version, SLOW_LANE_PLAN_SCHEMA);
  assert.strictEqual(plan.total_files, 2);
  assert.ok(plan.shards.some((s) => s.kind === 'cross_slice'));
  assert.ok(plan.shards.some((s) => s.kind === 'adversary'));
  assert.strictEqual(plan.shards.filter((s) => s.kind === 'diff_slice').length, 2);

  // Full coverage pass + finding dedupe
  const okRes = await runSlowLaneMapReduce({
    shards: plan.shards,
    universeFiles: ['lib/a.js', 'lib/b.js'],
    concurrency: 2,
    mapFn: async (shard) => ({
      covered_units: shard.files,
      findings: [{ file: 'lib/a.js', line: 1, summary: 'dup finding' }],
    }),
  });
  assert.strictEqual(okRes.ok, true);
  assert.strictEqual(okRes.approval_gap, 0);
  assert.strictEqual(okRes.findings.length, 1, 'duplicate findings across shards must be deduped');

  // Counterexample: shard failure -> fail-closed
  const failShard = await runSlowLaneMapReduce({
    shards: plan.shards,
    universeFiles: ['lib/a.js', 'lib/b.js'],
    mapFn: async (shard) => {
      if (shard.kind === 'adversary') throw new Error('adversary timeout');
      return { covered_units: shard.files, findings: [] };
    },
  });
  assert.strictEqual(failShard.ok, false);
  assert.ok(failShard.errors.some((e) => e.includes('SLOW_LANE_SHARD_FAILED')));

  // Counterexample: uncovered unit -> approval_gap > 0 -> fail-closed
  const gapRes = await runSlowLaneMapReduce({
    shards: plan.shards,
    universeFiles: ['lib/a.js', 'lib/b.js'],
    mapFn: async () => ({ covered_units: ['lib/a.js'], findings: [] }),
  });
  assert.strictEqual(gapRes.ok, false);
  assert.strictEqual(gapRes.approval_gap, 1);
  assert.deepStrictEqual(gapRes.uncovered_units, ['lib/b.js']);
});

test('AC-S2-2: evaluateAblationReport decides prune_safe only on zero-regression sufficient reps, otherwise fail-closed', () => {
  // Insufficient reps -> insufficient_evidence
  const few = evaluateAblationReport({
    runs: [
      { condition: 'A', score: 90, agents_bytes: 2000 },
      { condition: 'C', score: 91, agents_bytes: 500 },
    ],
  });
  assert.strictEqual(few.schema_version, ABLATION_PRUNING_SCHEMA);
  assert.strictEqual(few.verdict, 'insufficient_evidence');

  // Regression present -> keep_required
  const reg = evaluateAblationReport({
    runs: [
      { condition: 'A', score: 90, agents_bytes: 2000 },
      { condition: 'A', score: 92, agents_bytes: 2000 },
      { condition: 'C', score: 91, agents_bytes: 500, regressions: 1 },
      { condition: 'C', score: 92, agents_bytes: 500, regressions: 0 },
    ],
  });
  assert.strictEqual(reg.verdict, 'keep_required');

  // Score drop > 1.0 -> keep_required
  const drop = evaluateAblationReport({
    runs: [
      { condition: 'A', score: 92, agents_bytes: 2000 },
      { condition: 'A', score: 94, agents_bytes: 2000 },
      { condition: 'C', score: 88, agents_bytes: 500, regressions: 0 },
      { condition: 'C', score: 89, agents_bytes: 500, regressions: 0 },
    ],
  });
  assert.strictEqual(drop.verdict, 'keep_required');

  // Zero regressions, delta >= -1.0, reps >= 2 -> prune_safe
  const safe = evaluateAblationReport({
    runs: [
      { condition: 'A', score: 90, agents_bytes: 2000 },
      { condition: 'A', score: 92, agents_bytes: 2000 },
      { condition: 'C', score: 91, agents_bytes: 500, regressions: 0 },
      { condition: 'C', score: 92, agents_bytes: 500, regressions: 0 },
    ],
  });
  assert.strictEqual(safe.verdict, 'prune_safe');
  assert.strictEqual(safe.byte_reduction_pct, 75);
  assert.match(formatAblationPruningPlan(safe), /prune_safe/);
});

test('AC-S2-3: evaluateOcrRetirementGate blocks run-ocr.sh retirement until external extension parity is verified', () => {
  const unbound = evaluateOcrRetirementGate({ extensionBound: false, parityReceipt: null });
  assert.strictEqual(unbound.retire_ready, false);
  assert.strictEqual(unbound.route, 'legacy_run_ocr_sh');

  const unverified = evaluateOcrRetirementGate({
    extensionBound: true,
    parityReceipt: { parity_verified: false, zero_regression: true },
  });
  assert.strictEqual(unverified.retire_ready, false);

  const ready = evaluateOcrRetirementGate({
    extensionBound: true,
    parityReceipt: { parity_verified: true, zero_regression: true },
  });
  assert.strictEqual(ready.retire_ready, true);
  assert.strictEqual(ready.route, 'external_extension');
});
