'use strict';
/**
 * 一等宿主委派协议：`--prepare` / `--submit`。
 * 全部用例通过注入 deps 驱动，零真实 loopx/gh/模型调用。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  prepareReview,
  submitReview,
  reviewWorkDir,
  buildDiffIndex,
  stripGeneratedFiles,
  isNoActionPacket,
  surfaceForFile,
  listIssueComments,
} = require('../../lib/review/host-delegation');

const HEAD = 'b'.repeat(40);
const OTHER_HEAD = 'c'.repeat(40);

function prose(n) {
  return '说明'.repeat(Math.ceil(n / 2)).slice(0, n);
}

function body({ head = HEAD, verdict = 'REQUEST_CHANGES' } = {}) {
  return [
    'Reviewer: model_agent · model=codex · provider=openai · source=self_reported',
    '',
    `Reviewed head: ${head}`,
    '## 动机',
    'operator sees a stuck job',
    'before it hangs; after it fails closed',
    'a precise error and no silent publish',
    'does not change the review template',
    prose(80),
    '## 改动思路',
    prose(160),
    '## 具体改动',
    '### 关键代码讲解',
    prose(360),
    '## 对主干的风险',
    prose(240),
    '## 我的整体评价',
    prose(120),
    `English verdict: ${verdict}`,
    '',
  ].join('\n');
}

function packet({ actionKind = 'fresh_audit', head = HEAD } = {}) {
  return {
    agent_response_contract: {
      review_execution_contract: {
        policy_revision: 7,
        evidence_requirements: [
          {
            evidence_id: 'problem_context',
            fields: ['affected_caller_or_operator', 'before_after_scenario', 'observable_outcome', 'non_goals'],
          },
          { evidence_id: 'change_proportionality', fields: ['architecture_assessment'] },
        ],
      },
    },
    pull_requests: [{
      number: 193,
      head_oid: head,
      review_action_kind: actionKind,
      evidence_commands: ['true'],
      motivation: 'a stuck review job',
      review_template: {
        sections: [
          { label: '动机', minimum_prose_characters: 40 },
          { label: '改动思路', minimum_prose_characters: 80 },
          { label: '具体改动', minimum_prose_characters: 180 },
          { label: '对主干的风险', minimum_prose_characters: 120 },
          { label: '我的整体评价', minimum_prose_characters: 60 },
        ],
      },
      review_plan: { required_evidence_ids: ['problem_context', 'change_proportionality'] },
    }],
  };
}

function draft(overrides = {}) {
  return {
    schema_version: 'pull_request_review_result_v1',
    review_policy_revision: 7,
    target_exact_head: `193@${HEAD}`,
    verdict: 'REQUEST_CHANGES',
    evidence: {
      problem_context: {
        status: 'verified',
        affected_caller_or_operator: 'operator sees a stuck job',
        before_after_scenario: 'before it hangs; after it fails closed',
        observable_outcome: 'a precise error and no silent publish',
        non_goals: 'does not change the review template',
      },
      change_proportionality: {
        status: 'verified',
        architecture_assessment: {
          reason: 'the adapter reuses the native contract',
          current_pr_boundary: 'only the review adapter surface',
          validation_evidence: 'unit and integration tests',
        },
      },
    },
    review_body: body(),
    reviewer: {
      actor_kind: 'model_agent',
      declaration_source: 'self_reported',
      declared_model: 'codex',
      declared_provider: 'openai',
    },
    findings: [],
    ...overrides,
  };
}

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-delegation-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function basePrepareDeps(s, packetValue, { preOk = true, diff = 'diff --git a/x b/x\n+x\n' } = {}) {
  return {
    runPreReview: () => ({ ok: preOk, violations: preOk ? [] : ['write_scope violation'] }),
    fetchPacket: () => packetValue,
    fetchDiff: () => diff,
    runEvidence: () => '### `true`\n\n```\n\n```',
    gateProjection: () => ({ typecheck: 'PASSED', lint: 'PASSED', build: 'PASSED', test: 'PASSED' }),
    priorFindings: () => [],
    surfaces: () => [
      { id: 'review-adapter', prefixes: ['lib/review/'] },
      { id: 'docs', prefixes: ['docs/'] },
    ],
  };
}

test('isNoActionPacket：review_action_kind === null 才是 no-action', () => {
  assert.strictEqual(isNoActionPacket(packet({ actionKind: null }), 193, HEAD), true);
  assert.strictEqual(isNoActionPacket(packet({ actionKind: 'fresh_audit' }), 193, HEAD), false);
  assert.strictEqual(isNoActionPacket(packet({ actionKind: null }), 999, HEAD), false);
});

test('stripGeneratedFiles / buildDiffIndex：剥离生成物并按表面分组', () => {
  const diff = [
    'diff --git a/lib/review/a.js b/lib/review/a.js',
    '--- a/lib/review/a.js',
    '+++ b/lib/review/a.js',
    '+const a = 1;',
    'diff --git a/package-lock.json b/package-lock.json',
    '--- a/package-lock.json',
    '+++ b/package-lock.json',
    '+{}',
  ].join('\n');
  const stripped = stripGeneratedFiles(diff);
  assert.doesNotMatch(stripped.text, /package-lock/);
  assert.match(stripped.text, /lib\/review\/a\.js/);
  assert.deepStrictEqual(stripped.removed, ['package-lock.json']);

  const index = buildDiffIndex({
    diff: stripped.text,
    surfaces: [
      { id: 'review-adapter', prefixes: ['lib/review/'] },
      { id: 'docs', prefixes: ['docs/'] },
    ],
  });
  assert.match(index, /review-adapter/);
  assert.match(index, /lib\/review\/a\.js/);
});

test('--prepare：review_action_kind === null 时零模型秒退，不物化工作包', async () => {
  const s = sandbox();
  try {
    const workDir = reviewWorkDir(s.dir, 193, HEAD);
    const out = await prepareReview({
      repoRoot: s.dir,
      pr: 193,
      repo: 'o/r',
      headOid: HEAD,
      deps: basePrepareDeps(s, packet({ actionKind: null })),
    });
    assert.strictEqual(out.status, 'no_action_needed');
    assert.deepStrictEqual(out.files, {});
    assert.strictEqual(fs.existsSync(workDir), false);
  } finally {
    s.cleanup();
  }
});

test('--prepare：预审未通过时 BLOCKED，不物化工作包', async () => {
  const s = sandbox();
  try {
    const out = await prepareReview({
      repoRoot: s.dir,
      pr: 193,
      repo: 'o/r',
      headOid: HEAD,
      deps: basePrepareDeps(s, packet(), { preOk: false }),
    });
    assert.strictEqual(out.status, 'blocked');
    assert.deepStrictEqual(out.violations, ['write_scope violation']);
    assert.deepStrictEqual(out.files, {});
  } finally {
    s.cleanup();
  }
});

test('--prepare：物化只读工作包六件套并输出 --submit 指令', async () => {
  const s = sandbox();
  try {
    const out = await prepareReview({
      repoRoot: s.dir,
      pr: 193,
      repo: 'o/r',
      headOid: HEAD,
      deps: basePrepareDeps(s, packet()),
    });
    assert.strictEqual(out.status, 'prepared');
    const workDir = reviewWorkDir(s.dir, 193, HEAD);
    assert.strictEqual(out.workDir, workDir);
    for (const name of [
      'packet.json', 'pr.diff', 'diff-index.md', 'evidence-output.md',
      'gate-projection.json', 'prior-findings.json',
    ]) {
      assert.ok(fs.existsSync(path.join(workDir, name)), `${name} must exist`);
      assert.ok(out.files[name], `${name} must be listed`);
    }
    assert.match(out.submit_hint, /--submit/);
    assert.match(out.submit_hint, /review-pr193-bbbbbbbbbb/);
  } finally {
    s.cleanup();
  }
});

function preparedFixture(s) {
  return reviewWorkDir(s.dir, 193, HEAD);
}

function submitDeps(s, { check, remoteHead = HEAD, readback } = {}) {
  const calls = { check: [], publish: [], cache: [] };
  return {
    calls,
    deps: {
      readRemoteHead: () => remoteHead,
      runCheckResult: (resultPath, packetPath) => {
        calls.check.push({ resultPath, packetPath });
        if (check) return check(resultPath, packetPath);
        const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
        return { status: 0, parsed: { ok: true }, raw: '{"ok":true}', result };
      },
      publish: (body, meta) => {
        calls.publish.push({ body, meta });
        return { ok: true, commentId: 4242, mode: 'updated' };
      },
      readback: readback || (() => `${body()}\n\n<!-- loopx-flow:review:193@${HEAD} -->`),
      writeCache: (cachePath, payload) => {
        calls.cache.push({ cachePath, payload });
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        fs.writeFileSync(cachePath, JSON.stringify(payload), 'utf8');
        return cachePath;
      },
    },
  };
}

test('--submit：non_goals: ["a","b"] 归一化为字符串后送交 check-result', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    const input = draft();
    input.evidence.problem_context.non_goals = ['does not change the review template'];
    fs.writeFileSync(draftPath, JSON.stringify(input), 'utf8');

    const { deps, calls } = submitDeps(s);
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(out.status, 'published');
    assert.strictEqual(calls.check.length, 2, '提交校验 + Readback 二次校验');
    const checked = JSON.parse(fs.readFileSync(calls.check[0].resultPath, 'utf8'));
    assert.strictEqual(checked.evidence.problem_context.non_goals, 'does not change the review template');
    assert.ok(out.repairs.some((r) => r.action === 'joined_text_array'));
    assert.strictEqual(calls.publish.length, 1);
    assert.strictEqual(calls.cache.length, 1);
    assert.match(calls.cache[0].cachePath, /\.loopx\/cache\/reviews\/193@b{40}\.json$/);
    assert.strictEqual(out.readback_check.ok, true);
  } finally {
    s.cleanup();
  }
});

test('--submit：本地预检失败保留工作包并返回精确 key，修复后二次提交成功（幂等 Upsert + Readback）', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    const broken = draft({ verdict: 'REQUEST_CHANGES' });
    broken.review_body = broken.review_body.replace(/^Reviewed head:.*$/m, '');
    fs.writeFileSync(draftPath, JSON.stringify(broken), 'utf8');

    const { deps, calls } = submitDeps(s);
    const first = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(first.ok, false);
    assert.strictEqual(first.status, 'rejected');
    assert.strictEqual(first.workdir_kept, true);
    assert.ok(first.missing_or_invalid_keys.some((k) => k.path === 'review_body.reviewed_head'));
    assert.strictEqual(calls.check.length, 0, '本地预检失败不得调用原生 check-result');
    assert.ok(fs.existsSync(workDir), '工作包必须保留');

    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');
    const second = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(second.ok, true, JSON.stringify(second));
    assert.strictEqual(calls.check.length, 2, '提交校验 + Readback 二次校验');
    assert.strictEqual(calls.publish.length, 1);
    assert.strictEqual(second.published.mode, 'updated');
    assert.strictEqual(second.published.commentId, 4242);
    assert.strictEqual(second.readback_check.ok, true);
  } finally {
    s.cleanup();
  }
});

test('--submit：原生 check-result 拒绝时保留工作包并给出结构化错误', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');

    const { deps, calls } = submitDeps(s, {
      check: () => ({ status: 0, parsed: { ok: false, errors: ['problem_context:not_verified'] }, raw: '{}' }),
    });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.stage, 'check_result');
    assert.deepStrictEqual(out.errors, ['problem_context:not_verified']);
    assert.strictEqual(out.workdir_kept, true);
    assert.ok(fs.existsSync(workDir));
    assert.strictEqual(calls.publish.length, 0);
  } finally {
    s.cleanup();
  }
});

test('--submit：远端 head 漂移时拒绝发布', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');

    const { deps, calls } = submitDeps(s, { remoteHead: OTHER_HEAD });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.stage, 'head_drift');
    assert.strictEqual(calls.publish.length, 0);
  } finally {
    s.cleanup();
  }
});

test('--submit --dry-run：完成校验但不发布', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');

    const { deps, calls } = submitDeps(s);
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, dryRun: true, deps,
    });
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.status, 'dry_run');
    assert.strictEqual(calls.publish.length, 0);
  } finally {
    s.cleanup();
  }
});

// ---------------------------------------------------------------------------
// P2-3 / P2-4 / P2-7 / P3-9（Codex Round 1 复审）
// ---------------------------------------------------------------------------
test('P2-3：Readback 为空 → 拒绝成功，不写缓存、非零结构错误', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');
    const { deps, calls } = submitDeps(s, { readback: () => '' });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.stage, 'readback');
    assert.strictEqual(calls.cache.length, 0, 'readback 失败绝不写缓存');
    assert.ok(out.errors.some((e) => /empty body/i.test(e)));
  } finally {
    s.cleanup();
  }
});

test('P2-3：Readback 缺少本 head marker → fail-closed，不写缓存', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');
    const { deps, calls } = submitDeps(s, { readback: () => body() });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.stage, 'readback');
    assert.strictEqual(calls.cache.length, 0);
  } finally {
    s.cleanup();
  }
});

test('P2-4：远端 HEAD 读取失败/空值 → fail-closed，绝不跳过零漂移检查', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');
    const { deps, calls } = submitDeps(s, { remoteHead: '' });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.stage, 'head_drift');
    assert.strictEqual(calls.publish.length, 0, 'HEAD 不可知时绝不发布');
  } finally {
    s.cleanup();
  }
});

test('P2-7：lib/review 归入 review-adapter（最长前缀），不被 L0 的宽泛 lib 吞掉', () => {
  const surfaces = [
    { id: 'syntax-and-hygiene', prefixes: ['bin', 'lib', 'skills', 'tests'] },
    { id: 'review-adapter', prefixes: ['lib/workflows/review.js', 'lib/workflows/review-job.js', 'lib/review'] },
  ];
  assert.strictEqual(surfaceForFile('lib/review/host-delegation.js', surfaces), 'review-adapter');
  assert.strictEqual(surfaceForFile('lib/review', surfaces), 'review-adapter');
  assert.strictEqual(surfaceForFile('lib/workflows/authentic-review.js', surfaces), 'syntax-and-hygiene');
  assert.strictEqual(surfaceForFile('lib/foo.js', surfaces), 'syntax-and-hygiene');
  const index = buildDiffIndex({
    diff: 'diff --git a/lib/review/a.js b/lib/review/a.js\n--- a/lib/review/a.js\n+++ b/lib/review/a.js\n+x\n',
    surfaces,
  });
  assert.match(index, /## review-adapter/);
  assert.doesNotMatch(index, /## syntax-and-hygiene/);
});

test('P3-9：Upsert 检索使用 gh api --paginate --slurp（分页遍历全部评论）', () => {
  const calls = [];
  const pages = JSON.stringify([[{ id: 1, body: 'x' }], [{ id: 2, body: 'y' }]]);
  const comments = listIssueComments({
    repo: 'o/r',
    pr: 193,
    exec: (args) => {
      calls.push(args);
      return { status: 0, stdout: pages, stderr: '' };
    },
  });
  assert.deepStrictEqual(comments.map((c) => c.id), [1, 2]);
  assert.ok(calls[0].includes('--paginate'));
  assert.ok(calls[0].includes('--slurp'));
  assert.strictEqual(calls[0][1], '--paginate');
});
