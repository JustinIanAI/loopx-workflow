'use strict';
/** 同步 `review` 契约黄金+差分测试（AC-10 / Story-W3-C2）：五段式中文报告 + English verdict、精确 HEAD 绑定、
 * `--prepare`/`--submit` 共享上下文/评论渲染/收据缓存与 fail-closed 退出码。 */
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bodyFormat = require('../../lib/review/body-format');
const { normalizeResult, precheckResult } = require('../../lib/review/result-normalizer');
const hostDelegation = require('../../lib/review/host-delegation');
const cacheStore = require('../../lib/review/cache-store');
const rg = require('../../lib/review-governance');
const vf = require('../../lib/review/verify-fixes');
const { evaluateCiChecks, assertReviewCiReady } = require('../../lib/workflows/review');
const HEAD = 'b'.repeat(40);
const SECTIONS = ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价'];
const PACKET = { agent_response_contract: { review_execution_contract: { policy_revision: 7,
  evidence_requirements: [{ evidence_id: 'problem_context', fields: ['observable_outcome'] }] } },
  pull_requests: [{ number: 321, head_oid: HEAD, review_action_kind: 'fresh_audit', evidence_commands: ['gh pr diff 321 --repo o/r'],
    review_template: { sections: SECTIONS.map((label) => ({ label, minimum_prose_characters: 0 })) },
    review_plan: { required_evidence_ids: ['problem_context'] } }] };
const REVIEWER = { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' };
const REVIEWER_LINE = 'Reviewer: model_agent · model=codex · provider=openai · source=self_reported';
const SECTION_TEXT = ['operator sees a stuck job; before hangs after fails closed; no template change', 'reuse the native packet contract',
  '### 关键代码讲解\nsingle native invocation point', 'none when head binding holds', 'request changes until fixed'];
const BODY = `${REVIEWER_LINE}\n\nReviewed head: ${HEAD}\n\n`
  + SECTIONS.map((label, i) => `## ${label}\n${SECTION_TEXT[i]}`).join('\n\n') + '\n\nEnglish verdict: REQUEST_CHANGES\n';
const VALID = { schema_version: 'pull_request_review_result_v1', review_policy_revision: 7, target_exact_head: `321@${HEAD}`,
  verdict: 'REQUEST_CHANGES', review_body: BODY, reviewer: REVIEWER,
  findings: [{ file: 'lib/review/body-format.js', line: 9, severity: 'P0', summary: 'must fix' }],
  carryover: [{ finding_index: 1, status: 'fixed', evidence: 'fixed in body-format' }],
  evidence: { problem_context: { status: 'verified', affected_caller_or_operator: 'operator sees a stuck job',
    before_after_scenario: 'before hangs after fails closed', observable_outcome: 'operator sees a stuck job', non_goals: 'no template change' } } };
function cleanEnv(fn) {
  const keys = ['LOOPX_REVIEW_MODEL', 'LOOPX_REVIEW_PROVIDER'], saved = keys.map((k) => process.env[k]);
  keys.forEach((k) => delete process.env[k]);
  try { return fn(); } finally { keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }); }
}
test('黄金：同步 review 五段式中文报告 + English verdict + 精确 HEAD 绑定逐字节锁定', () => cleanEnv(() => {
  const raw = `Reviewer: wrong\n\n# 动机\n${SECTION_TEXT[0]}\n\n## 改动思路\n${SECTION_TEXT[1]}\n\n## 具体改动\n${SECTION_TEXT[2]}\n\n`
    + `## 对主干的风险\n${SECTION_TEXT[3]}\n\n## 我的整体评价\n${SECTION_TEXT[4]}\nEnglish verdict: APPROVE\n`;
  const body = bodyFormat.finalizeReviewBody(raw, { headOid: HEAD, verdict: 'REQUEST_CHANGES', reviewer: REVIEWER });
  assert.strictEqual(body, BODY);
  assert.deepStrictEqual(bodyFormat.assertKeyCodeWalkthrough(body, true), { pass: true });
  assert.deepStrictEqual(bodyFormat.assertKeyCodeWalkthrough(body.replace(/### 关键代码讲解/, '### 其他'), true), { pass: false, reason: '原生 review_template 要求「具体改动」下包含 ### 关键代码讲解（代码类变更）' });
  const capped = bodyFormat.capVerdictInBody(body.replace('English verdict: REQUEST_CHANGES', 'English verdict: APPROVE'), { authorOwned: true });
  assert.match(capped, /^Request changes conclusion \(author-owned PR; GitHub blocks formal self-review\)/);
  assert.match(capped, /> \[VERDICT CAPPED\][\s\S]*English verdict: REQUEST_CHANGES$/);
  assert.deepStrictEqual(bodyFormat.bodyFormatPasses({ parsed: { ok: false, errors: ['e1', 'e2'] } }), { pass: false, reason: 'e1; e2' });
  const normalized = normalizeResult(VALID, { env: {} }).result;
  assert.deepStrictEqual(precheckResult({ result: normalized, packet: PACKET, reviewBody: normalized.review_body, priorFindings: [] }), { ok: true, missing_or_invalid_keys: [], approval_blockers: [] });
  const drifted = JSON.parse(JSON.stringify(VALID));
  drifted.review_body = drifted.review_body.replace(HEAD, 'c'.repeat(40));
  assert.deepStrictEqual(precheckResult({ result: drifted, packet: PACKET, reviewBody: drifted.review_body, priorFindings: [] }).missing_or_invalid_keys,
    [{ path: 'review_body.reviewed_head', reason: 'mismatched_head', expected: HEAD, actual: 'c'.repeat(40) }]);
  assert.match(precheckResult({ result: VALID, packet: PACKET, reviewBody: BODY + '\nEnglish verdict: APPROVE', priorFindings: [] })
    .missing_or_invalid_keys.find((k) => k.path === 'review_body.english_verdict').reason, /ambiguous/);
}));
test('黄金：--prepare/--submit 共享上下文、评论渲染与 receipt 缓存语义零偏差', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-sync-golden-')));
  try {
    const seen = {};
    const diff = 'diff --git a/package-lock.json b/package-lock.json\n+lock\n' + 'diff --git a/lib/review/body-format.js b/lib/review/body-format.js\n+one\n-old\n';
    const deps = { runPreReview: () => ({ ok: true, violations: [] }), fetchPacket: () => PACKET, fetchDiff: () => diff,
      runEvidence: (commands) => { seen.evidenceCommands = commands; return 'evidence-output'; },
      gateProjection: () => ({ 'Four Gates': 'PASSED', source_file: '.loopx/state/gate-results.json' }),
      priorFindings: () => [{ index: 1, file: 'lib/z.js', line: 3, severity: 'P2', summary: 'old' }],
      surfaces: () => [{ id: 'review', prefixes: ['lib/review'] }] };
    const prepared = await hostDelegation.prepareReview({ repoRoot: dir, pr: 321, repo: 'o/r', headOid: HEAD, feature: 'slimming-hardening', deps });
    assert.deepStrictEqual([prepared.status, prepared.pr, prepared.head_oid, prepared.removed_generated, prepared.reused_evidence_commands],
      ['prepared', 321, HEAD, ['package-lock.json'], ['gh pr diff 321 --repo o/r']]);
    assert.deepStrictEqual(Object.keys(prepared.files), ['packet.json', 'pr.diff', 'diff-index.md', 'evidence-output.md', 'gate-projection.json', 'prior-findings.json', 'generated-files.md', 'coverage-plan.json', 'static-pass-summary.md', 'timings.json']);
    assert.deepStrictEqual(seen.evidenceCommands, []);
    assert.ok(!fs.readFileSync(prepared.files['pr.diff'], 'utf8').includes('package-lock.json'));
    assert.match(fs.readFileSync(prepared.files['evidence-output.md'], 'utf8'), /复用已拉取 PR diff/);
    assert.ok(prepared.submit_hint.includes(`loopx-flow review 321 --submit ${path.join(prepared.workDir, 'draft-result.json')}`));
    const draftPath = path.join(prepared.workDir, 'draft-result.json');
    fs.writeFileSync(draftPath, JSON.stringify(VALID));
    const published = { captured: null };
    const out = await hostDelegation.submitReview({ repoRoot: dir, pr: 321, repo: 'o/r', headOid: HEAD, draftPath, deps: {
      runCheckResult: () => ({ status: 0, raw: '{"ok":true}', parsed: { ok: true, approval_consistent: true, errors: [] } }),
      readRemoteHead: () => HEAD,
      publish: (body, ctx) => { published.captured = { body, ctx }; return { ok: true, commentId: 77, mode: 'updated' }; },
      readback: () => published.captured.body } });
    assert.deepStrictEqual([out.ok, out.status, out.pr, out.head_oid, out.verdict, out.published, out.readback_check.ok],
      [true, 'published', 321, HEAD, 'REQUEST_CHANGES', { ok: true, commentId: 77, mode: 'updated' }, true]);
    const { body, ctx } = published.captured;
    const findingsMarker = rg.buildFindingsMarker({ pr: 321, head: HEAD, verdict: 'REQUEST_CHANGES', findings: VALID.findings, p3: [] });
    const covMod = require('../../lib/review/coverage');
    const covMarker = covMod.buildCoverageMarker(covMod.parseCoverageMarker(body));
    assert.strictEqual(body, `${BODY.trimEnd()}\n\n${findingsMarker}\n\n${covMarker}\n\n${hostDelegation.reviewMarker(321, HEAD)}`);
    assert.deepStrictEqual([ctx.pr, ctx.repo, ctx.headOid, ctx.reviewMode, ctx.event, ctx.commitId], [321, 'o/r', HEAD, 'upsert', 'REQUEST_CHANGES', HEAD]);
    assert.strictEqual(ctx.result.review_body, BODY);
    assert.deepStrictEqual([ctx.result.host_facts.head_oid, ctx.result.host_facts.diff_stats,
      ctx.result.host_facts.gate_projection, ctx.result.host_facts.prior_findings_count, ctx.result.host_facts.receipt_source],
    [HEAD, { files: 1, added: 1, removed: 1 }, { 'Four Gates': 'PASSED', source_file: '.loopx/state/gate-results.json' }, 1, '.loopx/state/gate-results.json']);
    const cachePath = path.join(dir, '.loopx', 'cache', 'reviews', `321@${HEAD}.json`);
    assert.strictEqual(out.cache_path, cachePath);
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.deepStrictEqual([
      cached.schema_version, cached.pr, cached.head_oid, cached.verdict, cached.reviewer, cached.findings,
      cached.native_check, cached.published, cached.host_delegation.readback_check,
    ], [
      'loopx_flow_review_cache_v1', 321, HEAD, 'REQUEST_CHANGES', REVIEWER,
      [{ file: 'lib/review/body-format.js', line: 9, severity: 'P0', summary: 'must fix' }],
      { ok: true, approval_consistent: true, errors: [] },
      { commentId: 77, reviewId: null, mode: 'updated', headOid: HEAD },
      { ok: true, errors: [], body_sha256: crypto.createHash('sha256').update(body).digest('hex') },
    ]);
    assert.ok(Array.isArray(cached.host_delegation.repairs));
    assert.strictEqual(cached.review_body, body);
    assert.strictEqual(cached.result_payload.schema_version, 'pull_request_review_result_v1');
    assert.ok(cached.review_body.includes('## 我的整体评价'));
    assert.ok(rg.parseFindingsMarker(body).findings.length === 1);
    assert.strictEqual(cacheStore.loadReviewArtifact(321, HEAD, dir).schema_version, 'loopx_flow_review_cache_v1');
    const staleReadback = await hostDelegation.submitReview({ repoRoot: dir, pr: 321, repo: 'o/r', headOid: HEAD, draftPath, deps: {
      runCheckResult: () => ({ status: 0, raw: '{"ok":true}', parsed: { ok: true } }), readRemoteHead: () => HEAD,
      publish: () => ({ ok: true, commentId: 78, mode: 'updated' }), readback: () => `${BODY}\n\n<!-- other-marker -->`,
      writeCache: () => { throw new Error('must not write cache on rejected readback'); } } });
    assert.deepStrictEqual([staleReadback.ok, staleReadback.status, staleReadback.stage, staleReadback.errors],
      [false, 'rejected', 'readback', [`readback body does not carry marker ${hostDelegation.reviewMarker(321, HEAD)}`]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('黄金：精确 HEAD check-runs 最新运行选择、fail-closed CI 分类与退出码固定', () => {
  const runs = [
    { id: 1, name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'failure', started_at: '2026-01-01T00:00:00Z' },
    { id: 2, name: 'Four Gates', head_sha: HEAD, status: 'completed', conclusion: 'success', started_at: '2026-01-02T00:00:00Z' },
    { id: 3, name: 'Other', head_sha: 'c'.repeat(40), status: 'completed', conclusion: 'failure', started_at: '2026-01-03T00:00:00Z' } ];
  assert.deepStrictEqual(evaluateCiChecks(runs, HEAD), { ok: true, code: 'ok', pending: [], failing: [], checked: 1 });
  assert.deepStrictEqual(evaluateCiChecks([runs[0]], HEAD), { ok: false, code: 'ci_checks_failed', pending: [], failing: ['Four Gates'], checked: 1 });
  assert.deepStrictEqual(evaluateCiChecks([], HEAD), { ok: false, code: 'ci_checks_empty', pending: [], failing: [], checked: 0 });
  assert.deepStrictEqual(assertReviewCiReady({ gh: { getRepo: () => ({ repo: 'o/r' }), tryExec: () => ({ ok: true, stdout: '[]' }) } }, HEAD), { ok: true, skipped: 'check_runs_unavailable', reason: 'zero_pages' });
  assert.deepStrictEqual(vf.classifyCheckRunsPayload({ status: 0, stdout: JSON.stringify([{ total_count: 2, check_runs: [runs[0], runs[1]] }]) }, HEAD), { checks: [{ name: 'Four Gates', state: 'SUCCESS', bucket: 'pass' }] });
  assert.deepStrictEqual(vf.classifyCheckRunsPayload({ status: 0, stdout: '[]' }, HEAD), { checks: [], unavailable: 'zero_pages' });
  assert.deepStrictEqual(vf.classifyCheckRunsPayload({ status: 0, stdout: '[{"check_runs":[]}]' }, HEAD), { checks: [] });
  assert.deepStrictEqual(vf.classifyCheckRunsPayload({ status: 1, stderr: 'boom' }, HEAD), { checks: [], error: 'boom' });
  let exitCode = null;
  const ci = vf.checkStandaloneCi({ fetchChecks: () => vf.classifyCheckRunsPayload({ status: 0, stdout: JSON.stringify([{ check_runs: [runs[0]] }]) }, HEAD), log: () => {}, exit: (code) => { exitCode = code; } });
  assert.deepStrictEqual([exitCode, ci.code], [1, 'ci_checks_failed']);
});
