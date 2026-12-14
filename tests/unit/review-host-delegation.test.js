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
  reviewMarker,
  readPriorFindings,
  publishReviewComment,
  readbackReviewComment,
  partitionPrDiffEvidence,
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

// ---------------------------------------------------------------------------
// Round 2（Codex #issuecomment-7622767769）：P1 create 路径解析 commentId
// ---------------------------------------------------------------------------
/**
 * 最小 gh 状态机：真实复刻 create（`gh api -X POST` / `gh pr comment`）、
 * marker 分页检索、PATCH 与单条读回，供真实 create 路径回归使用。
 */
function fakeGhState({ create = 'api-json', repo = 'o/r', pr = 193 } = {}) {
  const calls = [];
  const state = { comments: [], nextId: 777 };
  const exec = (args, opts = {}) => {
    calls.push({ args: args.slice(), input: opts.input });
    const joined = args.join(' ');
    // 单条读回：repos/<repo>/issues/comments/<id>
    const single = joined.match(/issues\/comments\/(\d+)$/);
    if (args[0] === 'api' && single) {
      const found = state.comments.find((c) => c.id === Number(single[1]));
      if (!found) return { status: 1, stdout: '', stderr: 'not found' };
      return { status: 0, stdout: JSON.stringify({ id: found.id, body: found.body }), stderr: '' };
    }
    // PATCH 更新
    if (args[0] === 'api' && args.includes('PATCH')) {
      const id = Number((joined.match(/issues\/comments\/(\d+)/) || [])[1]);
      const found = state.comments.find((c) => c.id === id);
      if (found) found.body = String(opts.input || '');
      return { status: 0, stdout: JSON.stringify({ id }), stderr: '' };
    }
    // 分页检索（upsert 预检 / marker 兜底检索）
    if (args[0] === 'api' && args.includes('--paginate')) {
      const page = state.comments.map((c) => ({ id: c.id, body: c.body }));
      return { status: 0, stdout: JSON.stringify([page]), stderr: '' };
    }
    // 创建：gh api -X POST repos/<repo>/issues/<pr>/comments -F body=@-
    if (args[0] === 'api' && args.includes('POST')) {
      if (create === 'api-fail') return { status: 1, stdout: '', stderr: 'HTTP 500' };
      const id = state.nextId;
      state.nextId += 1;
      state.comments.push({ id, body: String(opts.input || '') });
      if (create === 'api-empty-json') return { status: 0, stdout: '{}', stderr: '' };
      return {
        status: 0,
        stdout: JSON.stringify({ id, html_url: `https://github.com/${repo}/pull/${pr}#issuecomment-${id}` }),
        stderr: '',
      };
    }
    // 兼容路径：gh pr comment 只回纯 URL
    if (args[0] === 'pr' && args[1] === 'comment') {
      const id = 888;
      state.comments.push({ id, body: String(opts.input || '') });
      return { status: 0, stdout: `https://github.com/${repo}/pull/${pr}#issuecomment-${id}\n`, stderr: '' };
    }
    return { status: 1, stdout: '', stderr: `unexpected gh args: ${joined}` };
  };
  return { exec, calls, state };
}

test('P1：首次创建走 gh api -X POST，原生 JSON 返回 commentId', () => {
  const { exec, calls } = fakeGhState({ create: 'api-json' });
  const out = publishReviewComment({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'review body', exec });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.mode, 'created');
  assert.strictEqual(out.commentId, 777);
  const create = calls.find((c) => c.args[0] === 'api' && c.args.includes('POST'));
  assert.ok(create, '必须用 gh api -X POST 创建评论');
  assert.deepStrictEqual(create.args.slice(0, 4), ['api', '-X', 'POST', 'repos/o/r/issues/193/comments']);
  assert.ok(create.args.includes('body=@-'), '正文经 stdin 传入，不落临时文件');
  assert.ok(String(create.input).includes(reviewMarker(193, HEAD)), '创建正文必须携带 marker');
});

test('P1：gh api 失败时兼容 gh pr comment 纯 URL 响应（#issuecomment-<id>）', () => {
  const { exec } = fakeGhState({ create: 'api-fail' });
  const out = publishReviewComment({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'review body', exec });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.mode, 'created');
  assert.strictEqual(out.commentId, 888, '必须从纯 URL 提取 issuecomment id');
});

test('P1：创建成功但响应无 id 时按 marker 重新分页检索 commentId', () => {
  const { exec, calls } = fakeGhState({ create: 'api-empty-json' });
  const out = publishReviewComment({ repo: 'o/r', pr: 193, headOid: HEAD, body: 'review body', exec });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.commentId, 777, '必须按 marker 回查已创建评论的 id');
  assert.ok(calls.filter((c) => c.args.includes('--paginate')).length >= 1, '兜底需分页检索');
});

test('P1：首次 --submit 单趟完成 create → Readback ok=true → cache written', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft()), 'utf8');

    const { exec, calls } = fakeGhState({ create: 'api-json' });
    const { deps, calls: submitCalls } = submitDeps(s);
    // 用真实 create/readback 底座替换注入桩，验证线上真实路径。
    deps.publish = (reviewBody) => publishReviewComment({
      repo: 'o/r', pr: 193, headOid: HEAD, body: reviewBody, mode: 'upsert', exec,
    });
    deps.readback = (published) => readbackReviewComment({
      repo: 'o/r', commentId: published && published.commentId, exec,
    });

    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(out.published.mode, 'created');
    assert.strictEqual(out.published.commentId, 777);
    assert.strictEqual(out.readback_check.ok, true);
    assert.strictEqual(submitCalls.cache.length, 1, '单趟提交必须写缓存');

    const postIdx = calls.findIndex((c) => c.args[0] === 'api' && c.args.includes('POST'));
    const readbackIdx = calls.findIndex((c) => /issues\/comments\/777$/.test(c.args.join(' ')));
    assert.ok(postIdx >= 0, '必须先创建评论');
    assert.ok(readbackIdx > postIdx, 'readback 必须读回刚创建的评论');
  } finally {
    s.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Round 2：P3 复用 --prepare 已拉取 diff，跳过重复 gh pr diff 远端请求
// ---------------------------------------------------------------------------
test('P3：prDiffEvidence 只复用指向同一 PR 的纯 gh pr diff（--name-only 归入推导通道）', () => {
  const { reusable, nameOnly, remaining } = partitionPrDiffEvidence([
    'gh pr diff --patch',
    'gh pr diff 193 --repo o/r --patch',
    'gh pr diff 999 --patch',
    'gh pr diff --name-only',
    'echo ok',
    'gh pr diff 193 --repo other/r',
  ], { pr: 193, repo: 'o/r' });
  assert.deepStrictEqual(reusable, ['gh pr diff --patch', 'gh pr diff 193 --repo o/r --patch']);
  assert.deepStrictEqual(nameOnly, ['gh pr diff --name-only']);
  assert.deepStrictEqual(remaining, [
    'gh pr diff 999 --patch',
    'echo ok',
    'gh pr diff 193 --repo other/r',
  ]);
});

test('P3：--prepare 复用已拉取 diff，不重复执行 gh pr diff', async () => {
  const s = sandbox();
  try {
    const diff = 'diff --git a/lib/review/a.js b/lib/review/a.js\n+y\n';
    const value = packet();
    value.pull_requests[0].evidence_commands = ['gh pr diff --patch', 'echo evidence-ok'];
    let fetchDiffCalls = 0;
    const evidenceSeen = [];
    const deps = basePrepareDeps(s, value, { diff });
    deps.fetchDiff = () => { fetchDiffCalls += 1; return diff; };
    deps.runEvidence = (commands) => {
      evidenceSeen.push(commands.slice());
      return '### `echo evidence-ok`\n\n```\nok\n```';
    };
    const out = await prepareReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, deps,
    });
    assert.strictEqual(out.status, 'prepared');
    assert.strictEqual(fetchDiffCalls, 1, 'diff 只允许拉取一次');
    assert.deepStrictEqual(evidenceSeen, [['echo evidence-ok']], '重复的 gh pr diff 不得再次执行');
    assert.deepStrictEqual(out.reused_evidence_commands, ['gh pr diff --patch']);
    const evidenceText = fs.readFileSync(out.files['evidence-output.md'], 'utf8');
    assert.match(evidenceText, /gh pr diff --patch/, '证据仍须标注该命令');
    assert.match(evidenceText, /复用已拉取 PR diff/);
    assert.match(evidenceText, /\+y/);
  } finally {
    s.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Round 3（Codex #issuecomment-7624407707）：P2-2 findings 标记发射与 carryover 恢复
// ---------------------------------------------------------------------------
function findingsMarkerComment({ head, findings = [], p3 = [], pr = 193 }) {
  const payload = {
    schema_version: 'loopx_review_findings_v1',
    pr,
    head,
    verdict: 'REQUEST_CHANGES',
    findings,
    p3,
  };
  return `审查报告正文\n\n<!-- loopx-review-findings: ${JSON.stringify(payload)} -->`;
}

test('P2-2：--submit 发布体同时携带 loopx-flow:review 与 loopx-review-findings，review 标记在后', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    const input = draft({
      findings: [
        { id: 'R-3-F1', severity: 'P1', file: 'lib/workflows/review.js', line: 315, summary: 'round cap bypass' },
        { id: 'R-3-F2', severity: 'P3', file: 'lib/review/host-delegation.js', line: 42, summary: 'nit' },
      ],
    });
    fs.writeFileSync(draftPath, JSON.stringify(input), 'utf8');

    const { exec, state } = fakeGhState({ create: 'api-json' });
    const { deps } = submitDeps(s);
    deps.publish = (reviewBody) => publishReviewComment({
      repo: 'o/r', pr: 193, headOid: HEAD, body: reviewBody, mode: 'upsert', exec,
    });
    deps.readback = (published) => readbackReviewComment({
      repo: 'o/r', commentId: published && published.commentId, exec,
    });

    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(state.comments.length, 1);
    const posted = state.comments[0].body;
    assert.match(posted, /<!-- loopx-review-findings: /, '必须追加结构化 findings 标记');
    assert.match(posted, /<!-- loopx-flow:review:193@b{40} -->/, '必须保留 review 标记');
    assert.ok(
      posted.indexOf('loopx-review-findings:') < posted.indexOf('loopx-flow:review:193@'),
      'findings 标记必须在 review 标记之前（与 standalone 顺序一致）',
    );
    const marker = JSON.parse(posted.match(/<!-- loopx-review-findings: (\{[\s\S]*?\}) -->/)[1]);
    assert.deepStrictEqual(marker.findings.map((f) => f.id), ['R-3-F1'], 'P0–P2 进入 findings');
    assert.deepStrictEqual(marker.p3.map((f) => f.id), ['R-3-F2'], 'P3 进入 p3');
    assert.strictEqual(marker.head, HEAD);
    assert.strictEqual(marker.pr, 193);
  } finally {
    s.cleanup();
  }
});

test('P2-2：草稿已含合法 findings 标记时不得重复追加', async () => {
  const s = sandbox();
  try {
    const workDir = preparedFixture(s);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
    const draftPath = path.join(s.dir, 'draft.json');
    const existing = findingsMarkerComment({
      head: HEAD,
      findings: [{ id: 'R-existing', severity: 'P2', file: 'a.js', line: 1, summary: 'existing' }],
    });
    const input = draft({ review_body: `${body()}\n\n${existing}` });
    fs.writeFileSync(draftPath, JSON.stringify(input), 'utf8');

    const { deps, calls } = submitDeps(s);
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    const posted = calls.publish[0].body;
    assert.strictEqual(
      (posted.match(/<!-- loopx-review-findings: /g) || []).length,
      1,
      '已有 findings 标记时绝不重复追加',
    );
    assert.match(posted, /R-existing/);
  } finally {
    s.cleanup();
  }
});

test('P2-2：readPriorFindings 优先从 PR 评论恢复，再兼容合并 review-carryover.json', () => {
  const s = sandbox();
  try {
    const feature = 'thin-review-adapter';
    const carryDir = path.join(s.dir, 'specs', 'features', feature);
    fs.mkdirSync(carryDir, { recursive: true });
    fs.writeFileSync(path.join(carryDir, 'review-carryover.json'), JSON.stringify({
      findings: [
        { file: 'lib/workflows/review.js', line: 315, severity: 'P1', summary: 'comment finding (duplicate)' },
        { file: 'lib/review/host-delegation.js', line: 578, severity: 'P2', summary: 'file-only carryover' },
      ],
    }, null, 2));

    const oldHead = '1'.repeat(40);
    const latestHead = '2'.repeat(40);
    const bodies = [
      findingsMarkerComment({
        head: oldHead,
        findings: [{ id: 'R-1-F1', severity: 'P1', file: 'old.js', line: 1, summary: 'already fixed' }],
      }),
      findingsMarkerComment({
        head: latestHead,
        findings: [
          { id: 'R-2-F1', severity: 'P1', file: 'lib/workflows/review.js', line: 315, summary: 'comment finding (duplicate)' },
          { id: 'R-2-F2', severity: 'P2', file: 'closed.js', line: 2, summary: 'closed last round', status: 'fixed' },
        ],
      }),
    ];

    const prior = readPriorFindings(s.dir, feature, { pr: 193, headOid: HEAD, commentBodies: bodies });
    assert.strictEqual(prior.length, 2, '上轮未闭环 P1 + carryover 独有 P2');
    assert.deepStrictEqual(prior.map((f) => f.index), [1, 2], 'index 必须连续（carryover 索引契约）');
    assert.strictEqual(prior[0].file, 'lib/workflows/review.js', 'PR 评论优先于 carryover 文件');
    assert.strictEqual(prior[0].severity, 'P1');
    assert.strictEqual(prior[1].file, 'lib/review/host-delegation.js', 'carryover 独有条目被合并');
    assert.ok(!prior.some((f) => f.summary === 'closed last round'), 'fixed 条目不再进入 carryover');
  } finally {
    s.cleanup();
  }
});

test('P2-2：--prepare 从 PR 历史评论恢复 prior-findings.json', async () => {
  const s = sandbox();
  try {
    const priorHead = '2'.repeat(40);
    const bodies = [findingsMarkerComment({
      head: priorHead,
      findings: [{ id: 'R-2-F1', severity: 'P1', file: 'lib/workflows/review.js', line: 315, summary: 'still open' }],
    })];
    const deps = basePrepareDeps(s, packet());
    deps.priorFindings = () => readPriorFindings(s.dir, 'feat', {
      pr: 193, headOid: HEAD, commentBodies: bodies,
    });
    const out = await prepareReview({ repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, deps });
    assert.strictEqual(out.status, 'prepared');
    const written = JSON.parse(fs.readFileSync(out.files['prior-findings.json'], 'utf8'));
    assert.strictEqual(written.length, 1);
    assert.deepStrictEqual(
      { index: written[0].index, file: written[0].file, line: written[0].line, severity: written[0].severity },
      { index: 1, file: 'lib/workflows/review.js', line: 315, severity: 'P1' },
    );
  } finally {
    s.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Round 3：P3-2 `--name-only` 证据命令复用已拉取 diff
// ---------------------------------------------------------------------------
test('P3-2：--prepare 用已拉取 diff 推导 gh pr diff --name-only，不再发远端请求', async () => {
  const s = sandbox();
  try {
    const diff = [
      'diff --git a/lib/workflows/review.js b/lib/workflows/review.js',
      '+x',
      'diff --git a/tests/unit/a.test.js b/tests/unit/a.test.js',
      '+y',
    ].join('\n');
    const value = packet();
    value.pull_requests[0].evidence_commands = ['gh pr diff 193 --repo o/r --name-only', 'echo evidence-ok'];
    let fetchDiffCalls = 0;
    const evidenceSeen = [];
    const deps = basePrepareDeps(s, value, { diff });
    deps.fetchDiff = () => { fetchDiffCalls += 1; return diff; };
    deps.runEvidence = (commands) => {
      evidenceSeen.push(commands.slice());
      return '### `echo evidence-ok`\n\n```\nok\n```';
    };
    const out = await prepareReview({ repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, deps });
    assert.strictEqual(out.status, 'prepared');
    assert.strictEqual(fetchDiffCalls, 1, 'diff 只允许拉取一次');
    assert.deepStrictEqual(evidenceSeen, [['echo evidence-ok']], '--name-only 不得再次执行远端命令');
    assert.deepStrictEqual(out.reused_name_only_commands, ['gh pr diff 193 --repo o/r --name-only']);
    const evidenceText = fs.readFileSync(out.files['evidence-output.md'], 'utf8');
    assert.match(evidenceText, /gh pr diff 193 --repo o\/r --name-only/);
    assert.match(evidenceText, /由已拉取 PR diff 推导/);
    assert.match(evidenceText, /lib\/workflows\/review\.js/);
    assert.match(evidenceText, /tests\/unit\/a\.test\.js/);
  } finally {
    s.cleanup();
  }
});

test('P3-2：partitionPrDiffEvidence 区分纯 diff 复用与 --name-only 推导，其他形态保留原命令', () => {
  const { reusable, nameOnly, remaining } = partitionPrDiffEvidence([
    'gh pr diff 193 --patch',
    'gh pr diff 193 --name-only',
    'gh pr diff 999 --name-only',
    'gh pr diff 193 --stat',
    'gh pr diff --patch --name-only',
    'echo ok',
  ], { pr: 193, repo: 'o/r' });
  assert.deepStrictEqual(reusable, ['gh pr diff 193 --patch']);
  assert.deepStrictEqual(nameOnly, ['gh pr diff 193 --name-only']);
  assert.deepStrictEqual(remaining, [
    'gh pr diff 999 --name-only',
    'gh pr diff 193 --stat',
    'gh pr diff --patch --name-only',
    'echo ok',
  ]);
});

// ---------------------------------------------------------------------------
// V1.2 Wave 1B：Mode A formal review / Mode B legacy upsert 双轨
// ---------------------------------------------------------------------------
function modeFixture(s, { verdict = 'REQUEST_CHANGES' } = {}) {
  const workDir = preparedFixture(s);
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'packet.json'), JSON.stringify(packet(), null, 2));
  const draftPath = path.join(s.dir, 'draft.json');
  const payload = draft({ verdict });
  payload.review_body = payload.review_body.replace(/^English verdict:.*$/m, `English verdict: ${verdict}`);
  fs.writeFileSync(draftPath, JSON.stringify(payload), 'utf8');
  return { workDir, draftPath };
}

test('V1.2 Mode A：同作者 APPROVE 在发布前 fail-closed，绝不写缓存', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s, { verdict: 'APPROVE' });
    const { deps, calls } = submitDeps(s);
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent', caller: 'author', prAuthor: 'author',
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.stage, 'authorization_mode');
    assert.match(out.errors.join(' '), /forbids a PR author/);
    assert.strictEqual(calls.publish.length, 0, '同作者 APPROVE 不得发布');
    assert.strictEqual(calls.cache.length, 0, '拒绝时不得写缓存');
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：未知 actor 一律拒绝，连 check-result 都不发布', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent',
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.stage, 'authorization_mode');
    assert.strictEqual(calls.publish.length, 0);
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：非作者 formal review 精确绑定 commit_id，readback 校验 commit/state', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    deps.publish = (reviewBody, meta) => {
      calls.publish.push({ body: reviewBody, meta });
      return {
        ok: true,
        reviewId: 555,
        mode: 'formal',
        event: meta.event,
        state: 'CHANGES_REQUESTED',
        commitId: HEAD,
        body: reviewBody,
      };
    };
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent', caller: 'reviewer', prAuthor: 'author',
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(out.status, 'published');
    assert.strictEqual(calls.publish.length, 1);
    assert.strictEqual(calls.publish[0].meta.reviewMode, 'formal');
    assert.strictEqual(calls.publish[0].meta.event, 'REQUEST_CHANGES');
    assert.strictEqual(calls.publish[0].meta.commitId, HEAD);
    assert.ok(
      calls.publish[0].body.includes(`<!-- loopx-flow:review:193@${HEAD} -->`),
      'formal 发布正文必须补 reviewMarker',
    );
    assert.strictEqual(out.readback_check.mode, 'formal');
    assert.strictEqual(out.readback_check.commit_id, HEAD);
    assert.strictEqual(out.readback_check.state, 'CHANGES_REQUESTED');
    assert.strictEqual(calls.cache.length, 1);
    assert.strictEqual(calls.cache[0].payload.published.reviewId, 555);
    assert.strictEqual(calls.cache[0].payload.published.commitId, HEAD);
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：远端 readback 缺 body 时 fail-closed，绝不用本地草稿兜底', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    deps.publish = (reviewBody, meta) => {
      calls.publish.push({ body: reviewBody, meta });
      return { ok: true, reviewId: 555, mode: 'formal', event: meta.event, state: 'CHANGES_REQUESTED', commitId: HEAD };
    };
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent', caller: 'reviewer', prAuthor: 'author',
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.stage, 'readback');
    assert.match(out.errors.join(' '), /missing body/);
    assert.strictEqual(calls.cache.length, 0, 'readback 缺 body 不得写缓存');
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：远端 readback 缺 review marker 时 fail-closed（P3-1）', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    deps.publish = (reviewBody, meta) => {
      calls.publish.push({ body: reviewBody, meta });
      // 模拟远端正文被截断：commit/state 正确，但尾部 reviewMarker 丢失。
      return { ok: true, reviewId: 555, mode: 'formal', event: meta.event, state: 'CHANGES_REQUESTED', commitId: HEAD, body: 'truncated body without marker' };
    };
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent', caller: 'reviewer', prAuthor: 'author',
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.stage, 'readback');
    assert.match(out.errors.join(' '), /marker/);
    assert.strictEqual(calls.cache.length, 0, '缺 marker 不得写缓存');
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：缺失 caller/prAuthor 时用 deps.resolveActors 补齐（production 接口）', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    let resolveCalls = 0;
    deps.resolveActors = () => {
      resolveCalls += 1;
      return { caller: 'reviewer', prAuthor: 'author' };
    };
    deps.publish = (reviewBody, meta) => {
      calls.publish.push({ body: reviewBody, meta });
      return {
        ok: true, reviewId: 555, mode: 'formal', event: meta.event,
        state: 'CHANGES_REQUESTED', commitId: HEAD, body: reviewBody,
      };
    };
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent',
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(resolveCalls, 1);
    assert.strictEqual(calls.publish[0].meta.reviewMode, 'formal');
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：resolveActors 解析出同作者 APPROVE 仍 fail-closed', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s, { verdict: 'APPROVE' });
    const { deps, calls } = submitDeps(s);
    deps.resolveActors = () => ({ caller: 'author', prAuthor: 'author' });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent',
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.stage, 'authorization_mode');
    assert.strictEqual(calls.publish.length, 0);
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode A：formal readback commit 漂移按 head_drift 拒绝，不写缓存', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    deps.publish = () => ({
      ok: true,
      reviewId: 555,
      mode: 'formal',
      event: 'REQUEST_CHANGES',
      state: 'CHANGES_REQUESTED',
      commitId: OTHER_HEAD,
    });
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
      authorizationMode: 'independent', caller: 'reviewer', prAuthor: 'author',
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.stage, 'head_drift');
    assert.match(out.errors.join(' '), /commit_id/);
    assert.strictEqual(calls.cache.length, 0);
  } finally {
    s.cleanup();
  }
});

test('V1.2 Mode B 向后兼容：默认 authorizationMode 仍是幂等 upsert', async () => {
  const s = sandbox();
  try {
    const { workDir, draftPath } = modeFixture(s);
    const { deps, calls } = submitDeps(s);
    const out = await submitReview({
      repoRoot: s.dir, pr: 193, repo: 'o/r', headOid: HEAD, draftPath, workDir, deps,
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(calls.publish[0].meta.reviewMode, 'upsert');
    assert.strictEqual(out.published.mode, 'updated');
    assert.strictEqual(out.readback_check.mode, undefined, 'Mode B readback 不携带 formal 字段');
  } finally {
    s.cleanup();
  }
});
