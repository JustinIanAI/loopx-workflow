'use strict';
/**
 * #100：salvage 可核验件 + 正文披露。
 *
 * 规则：
 *   - 只有当前阶段**全部可核验件**齐全（stage1: review_body + verdict + declaration；
 *     stage2: 非空 evidence 对象）才允许从部分输出恢复；
 *   - 恢复成功后必须把恢复范围显式披露到正文「我的整体评价」。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  runStageWithState,
  readPartialStageOutput,
  salvageCompleteness,
  salvageDisclosureLine,
  appendSalvageDisclosure,
  finalizeReviewBody,
  pipelineLogPath,
} = require('../../skills/code-review/scripts/authentic-review.js');

const HEAD = 'e'.repeat(40);

function sandbox(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prevTmp = process.env.LOOPX_TMP_DIR;
  process.env.LOOPX_TMP_DIR = path.join(dir, 'tmp');
  return {
    dir,
    restore() {
      if (prevTmp === undefined) delete process.env.LOOPX_TMP_DIR;
      else process.env.LOOPX_TMP_DIR = prevTmp;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function timedOutWith(stdout) {
  return {
    error: 'exit null: timed out',
    stdout,
    stderr: '',
    rawStdout: stdout,
    status: null,
    signal: 'SIGTERM',
    error_code: 'ETIMEDOUT',
    timed_out: true,
    timeout_ms: 1000,
    tmp_msg: null,
  };
}

test('salvageCompleteness：stage1 必须同时有 review_body/verdict/declaration', () => {
  const reviewer = { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex' };
  assert.ok(salvageCompleteness('stage1', { review_body: 'x', verdict: 'APPROVE', reviewer }), '缺 findings 仍可接受');
  assert.strictEqual(salvageCompleteness('stage1', { review_body: '', verdict: 'APPROVE', reviewer }), null, '空 review_body 不得放行');
  assert.strictEqual(salvageCompleteness('stage1', { review_body: 'x', reviewer }), null, '缺 verdict 不得放行');
  assert.strictEqual(salvageCompleteness('stage1', { review_body: 'x', verdict: 'APPROVE', findings: [] }), null, '缺 declaration 不得放行');
  assert.strictEqual(salvageCompleteness('stage1', { evidence: { e1: { status: 'verified' } } }), null, 'stage1 仅有 evidence 不得放行');
  const ok = salvageCompleteness('stage1', {
    review_body: '## 动机\nbody',
    verdict: 'APPROVE',
    findings: [],
    reviewer,
  });
  assert.ok(ok);
  assert.deepStrictEqual(ok.scope, ['review_body', 'verdict', 'declaration']);
  // declaration 也可来自 Reviewer 行本身的 source= 声明。
  const viaBody = salvageCompleteness('stage1', {
    review_body: 'Reviewer: model_agent · model=codex · provider=openai · source=self_reported\n## 动机\nbody',
    verdict: 'APPROVE',
  });
  assert.ok(viaBody);
});

test('salvageCompleteness：stage2 必须有非空 evidence 对象', () => {
  assert.strictEqual(salvageCompleteness('stage2', { evidence: {} }), null);
  assert.strictEqual(salvageCompleteness('stage2', { evidence: [] }), null);
  assert.strictEqual(salvageCompleteness('stage2', { review_body: 'x', verdict: 'APPROVE', findings: [] }), null);
  const ok = salvageCompleteness('stage2', { evidence: { default_off_isolation: { status: 'verified' } } });
  assert.ok(ok);
  assert.deepStrictEqual(ok.scope, ['evidence']);
});

test('readPartialStageOutput：残缺文本记字节但不标记 salvaged', () => {
  const partial = readPartialStageOutput(timedOutWith('```json\n{"review_body":"## 动机\\nx","verdict":"APPROVE"}\n```'), 'stage1');
  assert.strictEqual(partial.salvaged, false);
  assert.ok(partial.bytes > 0);
  assert.strictEqual(partial.text, '');
  assert.deepStrictEqual(partial.scope, []);
});

test('runStageWithState：残缺输出不放行（ok=false），完整可核验件才 salvage', async () => {
  const s = sandbox('salvage-stage-');
  try {
    const incomplete = await runStageWithState({
      repoRoot: s.dir,
      pr: 91,
      stage: 'stage1',
      prompt: 'p1',
      agentBin: 'codex',
      runDir: null,
      diffText: '',
      selection: null,
      headOid: HEAD,
      timeoutMs: 1000,
      maxAttempts: 1,
      backoffBaseMs: 1,
      heartbeatIntervalMs: 0,
      runFn: () => timedOutWith('```json\n{"review_body":"## 动机\\nx","verdict":"APPROVE"}\n```'),
    });
    assert.strictEqual(incomplete.ok, false);
    assert.strictEqual(incomplete.salvaged, undefined);
    assert.match(fs.readFileSync(pipelineLogPath(s.dir, 91), 'utf8'), /partial_bytes=\d+/);
  } finally {
    s.restore();
  }
  const s2 = sandbox('salvage-stage-');
  try {
    const complete = await runStageWithState({
      repoRoot: s2.dir,
      pr: 91,
      stage: 'stage1',
      prompt: 'p1',
      agentBin: 'codex',
      runDir: null,
      diffText: '',
      selection: null,
      headOid: HEAD,
      timeoutMs: 1000,
      maxAttempts: 1,
      backoffBaseMs: 1,
      heartbeatIntervalMs: 0,
      runFn: () => timedOutWith('```json\n{"review_body":"## 动机\\nx","verdict":"APPROVE","findings":[],"reviewer":{"declaration_source":"self_reported","declared_model":"codex"}}\n```'),
    });
    assert.strictEqual(complete.ok, true);
    assert.strictEqual(complete.salvaged, true);
    assert.deepStrictEqual(complete.salvage_scope, ['review_body', 'verdict', 'declaration']);
    assert.strictEqual(complete.error_class, 'ETIMEDOUT');
    const log = fs.readFileSync(pipelineLogPath(s2.dir, 91), 'utf8');
    assert.match(log, /event=salvage .*scope=review_body\+verdict\+declaration/);
  } finally {
    s2.restore();
  }
});

test('stage2 salvage 仅接受完整 evidence JSON', async () => {
  const s = sandbox('salvage-stage2-');
  try {
    const r = await runStageWithState({
      repoRoot: s.dir,
      pr: 92,
      stage: 'stage2',
      prompt: 'p2',
      agentBin: 'codex',
      runDir: null,
      diffText: '',
      selection: null,
      headOid: HEAD,
      timeoutMs: 1000,
      maxAttempts: 1,
      backoffBaseMs: 1,
      heartbeatIntervalMs: 0,
      runFn: () => timedOutWith('```json\n{"evidence":{"domain_neutrality":{"status":"verified"}}}\n```'),
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.salvaged, true);
    assert.deepStrictEqual(r.salvage_scope, ['evidence']);
  } finally {
    s.restore();
  }
});

test('披露：恢复范围写入「我的整体评价」，finalize 后同时保留 English verdict', () => {
  const body = [
    '## 动机',
    'motivation body',
    '## 改动思路',
    'approach',
    '## 具体改动',
    '### 关键代码讲解',
    'code walkthrough',
    '## 对主干的风险',
    'risk',
    '## 我的整体评价',
    'overall assessment',
  ].join('\n');
  const salvage = [{
    stage: 'stage1',
    attempt: 2,
    error_class: 'ETIMEDOUT',
    scope: ['review_body', 'verdict', 'declaration'],
    bytes: 1234,
  }];
  const line = salvageDisclosureLine(salvage[0]);
  assert.match(line, /恢复披露（salvage）/);
  assert.match(line, /阶段 1 评审/);
  assert.match(line, /第 2 次尝试/);
  assert.match(line, /review_body、verdict、declaration/);
  const withDisclosure = appendSalvageDisclosure(body, salvage);
  const overall = withDisclosure.match(/##\s*我的整体评价[\s\S]*/)[0];
  assert.match(overall, /恢复披露（salvage）/);
  assert.doesNotMatch(withDisclosure.match(/##\s*动机[\s\S]*?(?=\n##\s*改动思路)/)[0], /恢复披露/);

  const finalized = finalizeReviewBody(body, {
    headOid: HEAD,
    verdict: 'REQUEST_CHANGES',
    reviewer: { declared_model: 'codex', declared_provider: 'openai', declaration_source: 'self_reported' },
    salvage,
  });
  assert.match(finalized, /恢复披露（salvage）/);
  assert.match(finalized, /English verdict: REQUEST_CHANGES/);
  assert.match(finalized, /Reviewer: model_agent/);
});
