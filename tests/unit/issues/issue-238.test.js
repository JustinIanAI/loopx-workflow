'use strict';
/**
 * Issue #238 回归守卫：LoopX 2.x 小版本升级无感化。
 * 1. 兼容主版本区间替代写死补丁号锚点；
 * 2. 可选字段协商降级为 advisory，缺失核心字段仍 fail-closed；
 * 3. 上游输出噪音由薄适配层 readJson 容错并透传 advisory。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const probe = require('../../../lib/capability-probe');
const { createLoopxAdapter } = require('../../../lib/adapters/loopx');

test('issue-238: 兼容区间 >=2.3.0 <3.0.0 覆盖 2.x 小版本且排除区间外', () => {
  assert.strictEqual(probe.ANCHOR.version, '2.4.4');
  assert.strictEqual(probe.ANCHOR.compatibleRange, '>=2.3.0 <3.0.0');
  for (const v of ['2.3.0', '2.4.0', '2.4.4', '2.5.0', '2.9.9']) {
    assert.strictEqual(probe.ANCHOR.allows(v), true, v);
  }
  for (const v of ['2.2.9', '3.0.0', '3.1.0']) {
    assert.strictEqual(probe.ANCHOR.allows(v), false, v);
  }
});

test('issue-238: schema 协商容许附加可选字段但核心字段缺失仍阻断', () => {
  const ok = probe.validatePayload('pr-review.merge-readiness', { ready: true, blocking_reasons: [], future_field: 1 });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.code, 'schema_additive');
  assert.match(ok.advisory, /future_field/);
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { schema_version: 'pull_request_merge_readiness_v0', ready: true, blocking_reasons: [] }).ok, true);
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { schema_version: 'future_v9', ready: true, blocking_reasons: [] }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { future_field: 1 }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { blocking_reasons: [] }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: true }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: 'yes', blocking_reasons: [] }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: false, readiness_observation: { blocking_reasons: ['draft_pull_request'] } }).ok, true);
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: true, blocking_reasons: ['draft_pull_request'] }).code, 'contract_unrecognized');
  const nestedFeas = probe.validatePayload('issue-fix.feasibility', { decision: { route: 'fix_pr', future_nested: 1 } });
  assert.strictEqual(nestedFeas.code, 'schema_additive');
  assert.match(nestedFeas.advisory, /decision\.future_nested/);
  const nestedReady = probe.validatePayload('pr-review.merge-readiness', { ready: true, blocking_reasons: [], readiness_observation: { blocking_reasons: [], future_obs: 1 } });
  assert.strictEqual(nestedReady.code, 'schema_additive');
  assert.match(nestedReady.advisory, /readiness_observation\.future_obs/);
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { decision: { route: 'fix_pr' }, future_field: 1 }).code, 'schema_additive');
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { schema_version: 'issue_fix_feasibility_v0', decision: { route: 'fix_pr' } }).ok, true);
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { schema_version: 'future_v9', decision: { route: 'fix_pr' } }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { decision: {} }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: true, readiness_observation: { schema_version: 'pull_request_merge_readiness_observation_v0', blocking_reasons: [] } }).ok, true);
  assert.strictEqual(probe.validatePayload('pr-review.merge-readiness', { ready: true, readiness_observation: { schema_version: 'future_v9', blocking_reasons: [] } }).code, 'contract_unrecognized');
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { decision: { schema_version: 'issue_fix_feasibility_decision_v0', route: 'fix_pr' } }).ok, true);
  assert.strictEqual(probe.validatePayload('issue-fix.feasibility', { decision: { schema_version: 'future_v9', route: 'fix_pr' } }).code, 'contract_unrecognized');
});

test('issue-238: 薄适配层容错噪音前缀并透传协商 advisory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-238-adapter-'));
  const bin = path.join(dir, 'loopx');
  fs.writeFileSync(bin, '#!/bin/bash\nprintf \'[WARN] noisy prefix {not-json} {"decision":{"route":"fix_pr"},"future_field":true}\\n\'\n', { mode: 0o755 });
  try {
    const r = createLoopxAdapter({ cwd: path.resolve(__dirname, '../../..'), bin }).readJson('issue-fix.feasibility', []);
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.payload.decision.route, 'fix_pr');
    assert.match(r.advisory, /future_field/);
    fs.writeFileSync(bin, '#!/bin/bash\nprintf \'%s\\n\' \'{"schema_version":"future_v9","decision":{"route":"fix_pr"}}\'\n', { mode: 0o755 });
    const bad = createLoopxAdapter({ cwd: path.resolve(__dirname, '../../..'), bin }).readJson('issue-fix.feasibility', []);
    assert.notStrictEqual(bad.status, 0);
    assert.strictEqual(bad.schema.code, 'contract_unrecognized');
    fs.writeFileSync(bin, '#!/bin/bash\nprintf \'%s\\n\' \'{"decision":{"route":"fix_pr"}}\'\nkill -TERM $$\n', { mode: 0o755 });
    const signaled = createLoopxAdapter({ cwd: path.resolve(__dirname, '../../..'), bin }).readJson('issue-fix.feasibility', [], { parseFailure: true });
    assert.strictEqual(signaled.status, 1);
    assert.strictEqual(signaled.payload.decision.route, 'fix_pr');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
