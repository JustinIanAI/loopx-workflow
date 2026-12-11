const { test } = require('node:test');
const assert = require('node:assert');
const {
  recommendSkillForStage,
  buildGateRequirements,
  hasValidEvidenceContent,
  evaluateCrossAuthorityDrift,
} = require('../../lib/domain/conductor');

test('conductor G5 (200h+ recovery): rejects spoofed NOT PASSING evidence, detects expired leases & SHA drift', () => {
  assert.strictEqual(hasValidEvidenceContent('Status: NOT PASSING'), false);
  assert.strictEqual(hasValidEvidenceContent('Status: NO PASS'), false);
  assert.strictEqual(hasValidEvidenceContent('DO NOT PASS'), false);
  assert.strictEqual(hasValidEvidenceContent('| test | PENDING_EXECUTION |'), false);
  assert.strictEqual(hasValidEvidenceContent('| test | FAILED |'), false);
  assert.strictEqual(hasValidEvidenceContent('| test | PASS |'), true);

  assert.strictEqual(recommendSkillForStage('4_contract'), 'spec-capsule');
  assert.strictEqual(recommendSkillForStage('5_implementation'), 'tdd-anti-entropy');
  assert.strictEqual(recommendSkillForStage('7_review'), 'code-review');

  const reqs = buildGateRequirements('5_implementation', 'independent');
  assert.strictEqual(reqs.gate1_required, false);
  assert.strictEqual(reqs.gate2_required, true);
  assert.strictEqual(reqs.verify_command, 'npm run verify');

  // Simulate 200+ hours elapsed after lease creation
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const t200hLater = t0 + 210 * 3600 * 1000;
  const alarms = evaluateCrossAuthorityDrift({
    currentHead: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
    gateResultHead: '99990000bbbb2222cccc3333dddd4444eeee5555',
    proofBoundHead: '88880000bbbb2222cccc3333dddd4444eeee5555',
    prHead: '77770000bbbb2222cccc3333dddd4444eeee5555',
    activeLeases: [{ todo_id: 'todo-42', expires_at: new Date(t0 + 3600 * 1000).toISOString() }],
    nowMs: t200hLater,
  });

  const kinds = alarms.map((a) => a.kind);
  assert.ok(kinds.includes('gate_results_head_mismatch'));
  assert.ok(kinds.includes('proof_head_mismatch'));
  assert.ok(kinds.includes('pr_head_mismatch'));
  assert.ok(kinds.includes('lease_expired'));
  assert.strictEqual(alarms.find((a) => a.kind === 'lease_expired').recovery_command, 'loopx-flow todo claim todo-42');
});
