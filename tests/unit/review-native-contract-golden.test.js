'use strict';
/** 原生 `loopx pr-review` 契约黄金+差分测试（AC-9 / Story-W3-C1）：packet 与 `--check-result` argv/退出码、
 * `pull_request_review_result_v1` 归一化、`--prepare`/`--submit`/`--verify-fixes` 边界。收敛前后断言逐项全等。 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const packet = require('../../lib/review/packet');
const nativeCheck = require('../../lib/review/native-check');
const { normalizeResult, precheckResult } = require('../../lib/review/result-normalizer');
const hostDelegation = require('../../lib/review/host-delegation');
const vf = require('../../lib/review/verify-fixes');
const HEAD = 'b'.repeat(40);
const SECTIONS = ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价'];
const PACKET = {
  agent_response_contract: { review_execution_contract: { policy_revision: 7, evidence_requirements: [{ evidence_id: 'problem_context', fields: ['observable_outcome'] }] } },
  pull_requests: [{ number: 321, head_oid: HEAD, review_action_kind: 'fresh_audit', evidence_commands: [],
    review_template: { sections: SECTIONS.map((label) => ({ label, minimum_prose_characters: 0 })) },
    review_plan: { required_evidence_ids: ['problem_context'] } }],
};
const REVIEWER = { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' };
const BODY = ['Reviewer: model_agent · model=codex · provider=openai · source=self_reported', `\n\nReviewed head: ${HEAD}`,
  ...SECTIONS.map((label, i) => `\n## ${label}\n${['operator sees a stuck job; before hangs after fails closed; no template change',
    'reuse the native packet contract', '### 关键代码讲解\nsingle native invocation point',
    'none when head binding holds', 'request changes until fixed'][i]}`), '\nEnglish verdict: REQUEST_CHANGES'].join('');
const VALID = {
  schema_version: 'pull_request_review_result_v1', review_policy_revision: 7, target_exact_head: `321@${HEAD}`,
  verdict: 'REQUEST_CHANGES', review_body: BODY, reviewer: REVIEWER,
  findings: [{ file: 'lib/a.js', line: 9, severity: 'P0', summary: 'must fix' }],
  evidence: { problem_context: { status: 'verified', affected_caller_or_operator: 'operator sees a stuck job',
    before_after_scenario: 'before hangs after fails closed', observable_outcome: 'operator sees a stuck job',
    non_goals: 'no template change' } },
};
async function sandbox(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-native-golden-'));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** 假 loopx：argv 记到 argv.json，stdout/stderr 回放夹具，按 exit 退出（零网络、零真实 loopx）。 */
function fakeLoopx(dir, { stdout = '', stderr = '', exit = 0 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const argvFile = path.join(dir, 'argv.json');
  fs.writeFileSync(path.join(dir, 'stdout.txt'), stdout);
  fs.writeFileSync(path.join(dir, 'stderr.txt'), stderr);
  const bin = path.join(dir, 'loopx');
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\ncat '${path.join(dir, 'stdout.txt')}'\ncat '${path.join(dir, 'stderr.txt')}' >&2\nexit ${exit}\n`);
  fs.chmodSync(bin, 0o755);
  return { bin, argv: () => fs.readFileSync(argvFile, 'utf8').split('\n').filter(Boolean) };
}
test('黄金：packet argv 逐项锁定（--repo --target-exact-head <pr>@<head> --format json），失败/非 JSON 一律 fail-closed', () => sandbox((dir) => {
  const ok = fakeLoopx(dir, { stdout: JSON.stringify(PACKET) });
  assert.deepStrictEqual(packet.fetchPacket('o/r', 321, HEAD.toUpperCase(), null, ok.bin), PACKET);
  assert.deepStrictEqual(ok.argv(), ['pr-review', '--repo', 'o/r', '--target-exact-head', `321@${HEAD.toUpperCase()}`, '--format', 'json']);
  const failed = fakeLoopx(path.join(dir, 'fail'), { exit: 3, stderr: 'Goal was not found (boom)' });
  assert.throws(() => packet.fetchPacket('o/r', 321, HEAD, null, failed.bin),
    (err) => /packet scan failed/.test(err.message) && /Goal was not found \(boom\)/.test(err.message));
  assert.throws(() => packet.fetchPacket('o/r', 321, HEAD, null, null), /implicit loopx \(fail-closed\)/);
  const raw = fakeLoopx(path.join(dir, 'raw'), { stdout: 'not-json' });
  assert.throws(() => packet.fetchPacket('o/r', 321, HEAD, null, raw.bin), SyntaxError);
}));
test('黄金：--check-result argv 逐项锁定，退出码/原始输出/JSON 解析三态原样透传', () => sandbox((dir) => {
  const payload = { ok: true, approval_consistent: true, declared_model: 'codex', declared_provider: 'openai', errors: [] };
  const ok = fakeLoopx(path.join(dir, 'ok'), { stdout: JSON.stringify(payload) });
  assert.deepStrictEqual(nativeCheck.runNativeCheckResult('/tmp/result.json', '/tmp/packet.json', ok.bin), { status: 0, raw: JSON.stringify(payload), parsed: payload });
  assert.deepStrictEqual(ok.argv(), ['pr-review', '--check-result', '/tmp/result.json', '--packet', '/tmp/packet.json']);
  const fail = fakeLoopx(path.join(dir, 'fail'), { stdout: '{"ok":false,"approval_consistent":false}', exit: 2 });
  assert.deepStrictEqual(nativeCheck.runNativeCheckResult('/tmp/result.json', '/tmp/packet.json', fail.bin), { status: 2, raw: '{"ok":false,"approval_consistent":false}', parsed: { ok: false, approval_consistent: false } });
  const raw = fakeLoopx(path.join(dir, 'raw'), { stdout: 'oops' });
  assert.deepStrictEqual(nativeCheck.runNativeCheckResult('/tmp/result.json', '/tmp/packet.json', raw.bin), { status: 0, raw: 'oops', parsed: null });
}));
test('黄金：pull_request_review_result_v1 归一化与本地预检对固定 fixture 逐字段一致', () => {
  const fixture = { ...VALID, review_body: 'Reviewer: codex\n\n## 动机\nx',
    p3: [{ file: 'lib/b.js', line: 2, summary: 'nit', severity: 'P3' }, { file: 'lib/b.js', line: 2, summary: 'nit', severity: 'P3' }],
    evidence: { problem_context: { status: 'verified', observable_outcome: ['line one', 'line two'] }, change_proportionality: { status: 'verified' } } };
  delete fixture.review_policy_revision;
  const { result, repairs } = normalizeResult(fixture, { env: {} });
  assert.deepStrictEqual(result, {
    schema_version: 'pull_request_review_result_v1', target_exact_head: `321@${HEAD}`,
    verdict: 'REQUEST_CHANGES', review_body: 'Reviewer: codex\n\n## 动机\nx', reviewer: REVIEWER,
    findings: [{ file: 'lib/a.js', line: 9, severity: 'P0', summary: 'must fix' }, { id: '', severity: 'P3', file: 'lib/b.js', line: 2, summary: 'nit' }],
    p3: [{ id: '', severity: 'P3', file: 'lib/b.js', line: 2, summary: 'nit' }],
    evidence: { problem_context: { status: 'verified', observable_outcome: 'line one\nline two' },
      change_proportionality: { status: 'unverified', reason: 'host_normalized: verified without evidence detail' } },
  });
  assert.deepStrictEqual(repairs, [
    { path: 'p3', action: 'deduped_p3', from: 2, to: 1 },
    { path: 'findings', action: 'merged_p3_into_findings', merged: 1 },
    { path: 'evidence.problem_context.observable_outcome', action: 'joined_text_array', from_type: 'array', to_type: 'string' },
    { path: 'evidence.change_proportionality.status', action: 'downgraded_verified_without_detail', from: 'verified', to: 'unverified' },
  ]);
  const oldEnv = { ...process.env };
  process.env.LOOPX_REVIEW_MODEL = 'opus';
  process.env.LOOPX_REVIEW_PROVIDER = 'anthropic';
  try {
    const host = normalizeResult(fixture).result;
    assert.deepStrictEqual([host.reviewer.declared_model, host.reviewer.declared_provider], ['opus', 'anthropic']);
  } finally { process.env = oldEnv; }
  const { result: valid } = normalizeResult(VALID, { env: {} });
  assert.deepStrictEqual(precheckResult({ result: valid, packet: PACKET, reviewBody: valid.review_body, priorFindings: [] }),
    { ok: true, missing_or_invalid_keys: [], approval_blockers: [] });
  const unverified = JSON.parse(JSON.stringify(VALID));
  unverified.evidence.problem_context.status = 'unverified';
  const blocked = precheckResult({ result: unverified, packet: PACKET, reviewBody: unverified.review_body, priorFindings: [] });
  // approval_blockers 不影响结构 ok（与 loopx result_check.py 对齐），但必须如实上报。
  assert.deepStrictEqual([blocked.ok, blocked.approval_blockers], [true, [{ path: 'evidence.problem_context.status', reason: 'not_verified', actual: 'unverified' }]]);
});
const prepareDeps = (preOk = true) => ({
  runPreReview: () => ({ ok: preOk, violations: preOk ? [] : ['write_scope violation'] }),
  fetchPacket: () => PACKET, fetchDiff: () => 'diff --git a/lib/a.js b/lib/a.js\n+one\n-old\n',
  runEvidence: () => '', gateProjection: () => null, priorFindings: () => [], surfaces: () => [],
});
function seedWorkdir(dir) {
  const workDir = hostDelegation.reviewWorkDir(dir, 321, HEAD);
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(PACKET));
  fs.writeFileSync(path.join(workDir, 'prior-findings.json'), '[]');
  const draftPath = path.join(workDir, 'draft-result.json');
  fs.writeFileSync(draftPath, JSON.stringify(VALID));
  return draftPath;
}
test('黄金：--prepare 被预审阻断不物化工作包；--submit 在 check-result 拒绝/HEAD 漂移时 fail-closed', () => sandbox(async (dir) => {
  const blocked = await hostDelegation.prepareReview({ repoRoot: dir, pr: 321, repo: 'o/r', headOid: HEAD, deps: prepareDeps(false) });
  assert.deepStrictEqual([blocked.status, blocked.stage, blocked.violations, blocked.files], ['blocked', 'pre_review', ['write_scope violation'], {}]);
  const noEntry = await hostDelegation.prepareReview({ repoRoot: dir, pr: 999, repo: 'o/r', headOid: HEAD, deps: prepareDeps() });
  assert.deepStrictEqual([noEntry.status, noEntry.stage], ['blocked', 'packet']);
  const draftPath = seedWorkdir(dir);
  let published = 0;
  const out = await hostDelegation.submitReview({ repoRoot: dir, pr: 321, repo: 'o/r', headOid: HEAD, draftPath,
    deps: { runCheckResult: () => ({ status: 1, raw: '{"ok":false,"errors":["approval_contradicts_evidence"]}', parsed: { ok: false, errors: ['approval_contradicts_evidence'] } }),
      publish: () => { published += 1; return { ok: true, commentId: 1 }; }, readRemoteHead: () => HEAD } });
  assert.deepStrictEqual([out.ok, out.status, out.stage, out.errors, published], [false, 'rejected', 'check_result', ['approval_contradicts_evidence'], 0]);
  const drift = await hostDelegation.submitReview({ repoRoot: dir, pr: 321, repo: 'o/r', headOid: HEAD, draftPath,
    deps: { runCheckResult: () => ({ status: 0, raw: '{"ok":true}', parsed: { ok: true } }), readRemoteHead: () => 'c'.repeat(40) } });
  assert.deepStrictEqual([drift.stage, drift.ok], ['head_drift', false]);
}));
test('黄金：--verify-fixes 边界（严格收据与 CI 行分类）退出码契约固定', () => {
  const receipt = (patch) => vf.parseStrictReceiptPayload({ ok: true, status: 'valid', scope: { head_commit: HEAD }, receipt_id: 'r1', ...patch }, HEAD);
  assert.deepStrictEqual(receipt({}), { ok: true, receiptId: 'r1' });
  assert.deepStrictEqual(receipt({ status: 'stale' }), { ok: false, code: 'receipt_not_valid' });
  assert.deepStrictEqual(receipt({ scope: { head_commit: 'c'.repeat(40) } }), { ok: false, code: 'receipt_head_mismatch' });
  let exitCode = null;
  const run = (fetchChecks) => vf.checkStandaloneCi({ fetchChecks, log: () => {}, exit: (code) => { exitCode = code; } });
  const failed = run(() => ({ checks: [{ name: 'Four Gates', state: 'FAILURE', bucket: 'fail' }] }));
  assert.deepStrictEqual([exitCode, failed.code], [1, 'ci_checks_failed']);
  assert.strictEqual(run(() => ({ checks: [], error: 'gh exploded' })).code, 'ci_checks_read_failed');
});
