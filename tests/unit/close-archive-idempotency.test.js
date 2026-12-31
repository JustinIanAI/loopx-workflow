'use strict';
/**
 * V1.1.1 KR1：`loopx-flow close` 单 PR 自动归档 + `cmdArchive` 幂等重入回归。
 *
 * Round 1 审查（PR #205 / issuecomment-7664080237）后补齐：
 *   F1 全量分页：跨页（>100）多 PR Feature 不得被截断误判为单 PR；
 *   F2 契约保鲜：合成快照的 contract_sha 必须来自 PR 权威绑定（loopx-meta 或
 *      绑定 head 的 release-authorization Gate2 评论），且与当前 04-contract.md 一致；
 *   F3 真实读回：checks / review 不得硬编码 passing/approved，缺失或失败必须 fail-closed；
 *   F4 cmdArchive 双边皆缺失 → fail-closed；
 *   F5 feature 名路径段白名单（拒绝 ../、/、.. 等穿越输入）。
 *
 * Round 2 审查（PR #205 / issuecomment-7664738681）后补齐：
 *   F6 Gate2 评论真实性：复用 auth-gate 权威谓词校验作者/ marker / mode / head /
 *      contract_sha / principal / risk_acceptance / epoch，伪造与代码块引用一律拒绝；
 *   F7 Review 精确绑定：正式 APPROVED 必须 commit_id === head 且最终 decision 为
 *      APPROVED；Mode B 必须使用与 merge 相同的 reviewGateOk 证据。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');
const prp = require('../../lib/pr-program');

const FEATURE = 'single-pr-feature';
const GOAL_ID = `${FEATURE}-goal`;
const HEAD = 'a'.repeat(40);
const OLD_HEAD = 'b'.repeat(40);

function contractText(extra = []) {
  return [
    `# Contract: ${FEATURE}`,
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    `- **Goal-ID**: ${GOAL_ID}`,
    '- **AC**: AC-1, AC-2',
    '- **Scope**: lib/single-pr.js, tests/unit/single-pr.test.js',
    '- **Verification Plan**: npm test',
    '- **依赖顺序**: 无',
    '- **引用**: REQ-SINGLE-PR-1, REQ-SINGLE-PR-2',
    ...extra,
    '',
  ].join('\n');
}

/** REST `/pulls` 形态（F1 分页读回使用）。 */
function restPr(number, opts = {}) {
  const merged = opts.merged !== false;
  return {
    number,
    title: `PR #${number}`,
    state: merged ? 'closed' : 'open',
    draft: false,
    html_url: `https://github.com/owner/repo/pull/${number}`,
    user: { login: opts.author || 'pr-author' },
    head: { ref: opts.headRefName || `feature/${FEATURE}`, sha: opts.head || HEAD },
    base: { ref: 'main' },
    merged_at: merged ? '2026-01-02T00:00:00Z' : null,
    body: opts.body || '',
  };
}

/** 旧版 `gh pr list` 形态（仅用于还原修复前的截断行为）。 */
function legacyPr(p) {
  return {
    number: p.number,
    state: p.merged_at ? 'MERGED' : (p.state === 'open' ? 'OPEN' : 'CLOSED'),
    isDraft: Boolean(p.draft),
    url: p.html_url,
    headRefOid: p.head.sha,
    headRefName: p.head.ref,
    baseRefName: p.base.ref,
    body: p.body || '',
  };
}

function gate2Comment(number, head, contractSha, opts = {}) {
  const author = opts.author || 'owner';
  const markerHead = opts.markerHead || head;
  const fieldHead = opts.fieldsHead || head;
  const fields = [
    'gate=2',
    `mode=${opts.mode || 'single_owner'}`,
    `head=${fieldHead}`,
    `contract_sha=${contractSha}`,
    `principal=${opts.principal || author}`,
    `risk_acceptance=${opts.risk || 'owner@2026-01-01T00:00:00Z'}`,
  ];
  if (opts.epoch) fields.push(`authorization_mode_epoch=${opts.epoch}`);
  const marker = opts.includeMarker === false
    ? ''
    : `<!-- loopx-flow:release-authorization:${number}@${markerHead} -->`;
  let body = [marker, fields.join(';')].filter(Boolean).join('\n');
  if (opts.fence) body = `\`\`\`text\n${body}\n\`\`\``;
  return { user: { login: author }, body };
}

function reviewComment(number, head, author = 'owner') {
  return {
    user: { login: author },
    body: `<!-- loopx-flow:review:${number}@${head} -->\n\n## 审查结论\n\nEnglish verdict: APPROVE\n`,
  };
}

function reviewSummaryComment(number, head, author = 'owner') {
  return {
    user: { login: author },
    body: [
      `<!-- loopx-flow:review-summary:${number}@${head} -->`,
      '',
      `- **审查 head**：\`${head}\``,
      '- **遗留 P0–P2**：0',
      '- **Gate2 判定**：可进入 Gate2 人工授权',
      '',
      '可进入 Gate2（复审处置后无未闭环 P0–P2）',
    ].join('\n'),
  };
}

function setup({
  pages = [[restPr(194)]],
  legacyPrList = null,
  comments = [],
  reviews = [{ state: 'APPROVED', commit_id: HEAD, user: { login: 'reviewer' } }],
  checkRuns = [{ status: 'completed', conclusion: 'success' }],
  contract = contractText(),
  evidence = true,
  mode = 'single_owner',
  epoch = '',
  reviewDecision = 'APPROVED',
  gqlReviews = null,
  reviewSummary = true,
} = {}) {
  const dir = h.makeSandbox('close-archive-');
  h.write(dir, `specs/features/${FEATURE}/04-contract.md`, contract);
  h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
  const sha = h.sha256(contract);
  if (evidence) {
    h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, `# Evidence\n\n- **Status**: PASSING\n- **Contract-SHA**: ${sha}\n`);
  }
  const cfg = { schema_version: 'loopx_workflow_config_v0', authorization_mode: mode };
  if (mode === 'single_owner') {
    cfg.single_owner_risk_acceptance = { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' };
  }
  if (epoch) cfg.authorization_mode_epoch = epoch;
  h.write(dir, 'loopx-workflow.config.json', JSON.stringify(cfg, null, 2));
  h.registryWithGoal(dir, GOAL_ID, sha);

  const flat = [].concat(...pages);
  const primary = flat[0] || restPr(194);
  const number = Number(primary.number);
  const head = String(primary.head.sha);
  const gqlComments = [
    ...(reviewSummary ? [reviewComment(number, head), reviewSummaryComment(number, head)] : []),
    ...comments,
  ];
  const fixtures = path.join(dir, 'fixtures');
  fs.mkdirSync(fixtures, { recursive: true });
  const toSearchNode = (p) => ({
    number: p.number,
    title: p.title,
    state: p.merged_at ? 'MERGED' : (p.state === 'open' ? 'OPEN' : 'CLOSED'),
    isDraft: Boolean(p.draft),
    url: p.html_url,
    headRefName: p.head.ref,
    headRefOid: p.head.sha,
    baseRefName: p.base.ref,
    mergedAt: p.merged_at,
    body: p.body || '',
  });
  const exactHeadPulls = flat.filter((p) => p.head && p.head.ref === `feature/${FEATURE}`);
  const sliceSearchPulls = flat.filter((p) => p.head && String(p.head.ref || '').startsWith(`feature/${FEATURE}/`));
  const metaSearchPulls = flat.filter((p) => String(p.body || '').includes('loopx-meta') && String(p.body || '').includes(FEATURE));
  const searchPayload = (list) => JSON.stringify({
    data: {
      search: {
        issueCount: list.length,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: list.map(toSearchNode),
      },
    },
  });
  fs.writeFileSync(path.join(fixtures, 'pulls.json'), JSON.stringify([exactHeadPulls]));
  fs.writeFileSync(path.join(fixtures, 'search-slice.json'), searchPayload(sliceSearchPulls));
  fs.writeFileSync(path.join(fixtures, 'search-meta.json'), searchPayload(metaSearchPulls));
  fs.writeFileSync(path.join(fixtures, 'prlist.json'), JSON.stringify(legacyPrList || flat.map(legacyPr)));
  fs.writeFileSync(path.join(fixtures, 'comments.json'), JSON.stringify(gqlComments));
  fs.writeFileSync(path.join(fixtures, 'reviews.json'), JSON.stringify(reviews));
  fs.writeFileSync(path.join(fixtures, 'checks.json'), JSON.stringify([
    { total_count: checkRuns.length, check_runs: checkRuns },
  ]));
  const state = primary.merged_at ? 'MERGED' : (primary.state === 'open' ? 'OPEN' : 'CLOSED');
  const reviewsNodes = gqlReviews || [{
    state: 'APPROVED',
    body: '',
    author: { login: 'reviewer' },
    commit: { oid: head },
    submittedAt: '2026-01-03T00:00:00Z',
  }];
  fs.writeFileSync(path.join(fixtures, 'graphql.json'), JSON.stringify({
    data: {
      viewer: { login: 'owner' },
      repository: {
        pullRequest: {
          number,
          url: primary.html_url,
          state,
          isDraft: false,
          headRefName: primary.head.ref,
          headRefOid: head,
          baseRefName: primary.base.ref,
          mergedAt: primary.merged_at,
          reviewDecision,
          body: primary.body,
          author: { login: primary.user.login },
          reviews: { nodes: reviewsNodes, pageInfo: { hasNextPage: false, endCursor: null } },
          comments: {
            nodes: gqlComments.map((c, i) => ({
              id: `c${i + 1}`,
              body: c.body,
              author: { login: ((c.user || c.author || {}).login) || '' },
              createdAt: '2026-01-03T00:00:00Z',
            })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
          files: { nodes: [{ path: 'lib/single-pr.js' }], pageInfo: { hasNextPage: false, endCursor: null } },
        },
      },
    },
  }));

  h.mockLoopx(dir, [
    'if [[ "$*" == *"goal-acceptance verify"* ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify({
      ok: true, executed: true, checks_passed: true, acceptance_ready: true, status: 'applied',
    })) + '; exit 0; fi',
    'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify({ projection_envelope: { schema_version: 'loopx_projection_envelope_v0' }, todos: [] })) + '; exit 0; fi',
    'if [[ "$*" == *"goal-lifecycle"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'if [[ "$*" == *"retire-global-goal"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'if [[ "$*" == *"sync-global"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'exit 0',
  ].join('\n'));

  const q = (name) => JSON.stringify(path.join(fixtures, name));
  h.mockGh(dir, [
    'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "list" ]]; then cat ' + q('prlist.json') + '; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == "graphql" ]]; then',
    '  if [[ "$*" == *"head:feature/"* ]]; then cat ' + q('search-slice.json') + '; exit 0; fi',
    '  if [[ "$*" == *"in:body"* ]]; then cat ' + q('search-meta.json') + '; exit 0; fi',
    '  cat ' + q('graphql.json') + '; exit 0',
    'fi',
    'if [[ "$1" == "api" ]]; then',
    '  if [[ "$*" == *"/pulls?state=all&head="* ]]; then cat ' + q('pulls.json') + '; exit 0; fi',
    '  if [[ "$*" == *"/comments"* ]]; then cat ' + q('comments.json') + '; exit 0; fi',
    '  if [[ "$*" == *"/reviews"* ]]; then cat ' + q('reviews.json') + '; exit 0; fi',
    '  if [[ "$*" == *"/check-runs"* ]]; then cat ' + q('checks.json') + '; exit 0; fi',
    'fi',
    'exit 0',
  ].join('\n'));

  return { dir, sha };
}

function runClose(dir, extraArgs = []) {
  return h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID, ...extraArgs], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
}

test('单 PR 已合入且无 pr-program snapshot → close 权威读回并闭环（ADR-0041 不移动胶囊）', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha)],
  });
  try {
    const r = runClose(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /单 PR Feature 权威读回成功/);
    assert.match(r.stdout, /delivery_outcome=primary_goal_outcome/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)), 'ADR-0041: close 不得移动目录到 specs/archive/');
    const evidence = path.join(dir, `specs/features/${FEATURE}/05-evidence.md`);
    assert.ok(fs.existsSync(evidence), '胶囊内应存在 05-evidence.md');
    assert.match(fs.readFileSync(evidence, 'utf8'), /owner\/repo#194/);
  } finally {
    h.cleanup(dir);
  }
});

test('F1 全量分页：跨页较早归属 PR 可见 → 多 PR 不得被截断误判为单 PR', () => {
  // 修复前 `gh pr list --limit 100` 只看到 page1（1 个归属 PR）→ 误判单 PR 并归档。
  // 修复后 `gh api --paginate` 看到 page2 的第二个归属 PR → MULTI_PR fail-closed。
  const recent = [restPr(194)];
  for (let i = 0; i < 99; i += 1) recent.push(restPr(1000 + i, { headRefName: `feature/unrelated-${i}` }));
  const older = [restPr(150, { headRefName: `feature/${FEATURE}/slice-b` })];
  const { dir } = setup({
    pages: [recent, older],
    legacyPrList: recent.map(legacyPr),
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '跨页多 PR Feature 必须 fail-closed');
    assert.match(r.stderr, /MULTI_PR_REQUIRES_SNAPSHOT/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)), '胶囊不得被归档');
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)), '归档目录不得创建');
  } finally {
    h.cleanup(dir);
  }
});

test('F2 契约保鲜：PR 绑定 sha1、当前契约已改为 sha2 → close fail-closed 不归档', () => {
  const sha1 = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha1)],
  });
  try {
    // Contract v1 -> v2：受影响 AC 需要新绑定 sha2 的覆盖，旧 PR 不得伪装成 sha2。
    h.write(dir, `specs/features/${FEATURE}/04-contract.md`, contractText([
      '- **Contract-Revision-Affected-ACs**: AC-2',
    ]));
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '契约 SHA 漂移必须阻断');
    assert.match(r.stderr, /CONTRACT_SHA_MISMATCH/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F2 契约保鲜：读不到权威 contract_sha 绑定 → close fail-closed 不归档', () => {
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [], // 无 loopx-meta.contract_sha，也无 Gate2 绑定评论
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F3 真实读回：已 MERGED 但 check-runs 失败 → close fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha)],
    reviews: [{ state: 'APPROVED' }],
    checkRuns: [{ status: 'completed', conclusion: 'failure' }],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, 'CI 失败不得被硬编码为 passing');
    assert.match(r.stderr, /PR_CHECKS_NOT_PASSING/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F3 真实读回：无 APPROVED review 且无 Gate2 评论 → close fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const body = `<!-- loopx-meta: ${JSON.stringify({ feature: FEATURE, goal_id: GOAL_ID, contract_sha: sha })} -->`;
  const { dir } = setup({
    pages: [[restPr(194, { body })]],
    comments: [],
    reviews: [],
    reviewSummary: false,
    checkRuns: [{ status: 'completed', conclusion: 'success' }],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '缺失有效 review/Gate2 证据不得被硬编码为 approved');
    assert.match(r.stderr, /PR_REVIEW_NOT_APPROVED/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：非 accepted_by 伪造完整 Gate2 评论 → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha, { author: 'random-commenter', principal: 'random-commenter' })],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '任何非 accepted_by 的评论不得充当 Gate2 授权');
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：缺少 release-authorization marker → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha, { includeMarker: false })],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '缺少 marker 的纯文本字段不得充当授权');
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：代码块内引用授权模板 → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha, { fence: true })],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, 'fenced code block 中的模板不得被当作真实授权');
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：mode 不是 single_owner → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha, { mode: 'independent' })],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, 'Gate2 评论 mode 与授权模式不一致必须拒绝');
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：绑定到旧 head 的授权 → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, sha, { markerHead: OLD_HEAD, fieldsHead: OLD_HEAD })],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, 'Gate2 必须精确绑定当前 head');
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：contract_sha 与当前契约不一致 → CONTRACT_SHA_MISMATCH', () => {
  const sha = h.sha256(contractText());
  const { dir } = setup({
    pages: [[restPr(194)]],
    comments: [gate2Comment(194, HEAD, 'c'.repeat(64))],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /CONTRACT_SHA_MISMATCH/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F6 Gate2 真实性：授权纪元缺失 → fail-closed；纪元匹配 → 放行', () => {
  const sha = h.sha256(contractText());
  const bad = setup({
    pages: [[restPr(194)]],
    epoch: 'epoch-2',
    comments: [gate2Comment(194, HEAD, sha)],
  });
  try {
    const r = runClose(bad.dir);
    assert.notStrictEqual(r.status, 0, '旧纪元/无纪元的授权评论必须失效');
    assert.match(r.stderr, /MISSING_BOUND_CONTRACT_SHA/);
    assert.ok(!fs.existsSync(path.join(bad.dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(bad.dir);
  }
  const good = setup({
    pages: [[restPr(194)]],
    epoch: 'epoch-2',
    comments: [gate2Comment(194, HEAD, sha, { epoch: 'epoch-2' })],
  });
  try {
    const r = runClose(good.dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(good.dir, `specs/features/${FEATURE}/05-evidence.md`)));
    assert.ok(!fs.existsSync(path.join(good.dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(good.dir);
  }
});

test('F7 Review 精确绑定：旧 commit 的 stale APPROVED → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const body = `<!-- loopx-meta: ${JSON.stringify({ feature: FEATURE, goal_id: GOAL_ID, contract_sha: sha })} -->`;
  const { dir } = setup({
    pages: [[restPr(194, { body })]],
    mode: 'independent',
    // 旧代码只看 state；真实 reviewDecision 与 commit 绑定必须让旧审批失效。
    reviews: [{ state: 'APPROVED', commit_id: OLD_HEAD, user: { login: 'reviewer' } }],
    gqlReviews: [{ state: 'APPROVED', body: '', author: { login: 'reviewer' }, commit: { oid: OLD_HEAD } }],
    reviewDecision: 'APPROVED',
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '旧 commit 上的 APPROVED 不得充当当前 head 批准');
    assert.match(r.stderr, /PR_REVIEW_NOT_APPROVED/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F7 Review 精确绑定：APPROVED 后被 CHANGES_REQUESTED 覆盖 → fail-closed', () => {
  const sha = h.sha256(contractText());
  const body = `<!-- loopx-meta: ${JSON.stringify({ feature: FEATURE, goal_id: GOAL_ID, contract_sha: sha })} -->`;
  const { dir } = setup({
    pages: [[restPr(194, { body })]],
    mode: 'independent',
    reviews: [{ state: 'APPROVED', commit_id: HEAD, user: { login: 'reviewer' } }],
    gqlReviews: [{ state: 'APPROVED', body: '', author: { login: 'reviewer' }, commit: { oid: HEAD } }],
    reviewDecision: 'CHANGES_REQUESTED',
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '最终 reviewDecision 非 APPROVED 必须拒绝');
    assert.match(r.stderr, /PR_REVIEW_NOT_APPROVED/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F7 Review 精确绑定：作者自审 APPROVED → fail-closed 不归档', () => {
  const sha = h.sha256(contractText());
  const body = `<!-- loopx-meta: ${JSON.stringify({ feature: FEATURE, goal_id: GOAL_ID, contract_sha: sha })} -->`;
  const { dir } = setup({
    pages: [[restPr(194, { body, author: 'pr-author' })]],
    mode: 'independent',
    reviews: [{ state: 'APPROVED', commit_id: HEAD, user: { login: 'pr-author' } }],
    gqlReviews: [{ state: 'APPROVED', body: '', author: { login: 'pr-author' }, commit: { oid: HEAD } }],
    reviewDecision: 'APPROVED',
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '作者自审不构成非作者 APPROVED');
    assert.match(r.stderr, /PR_REVIEW_NOT_APPROVED/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('F7 Review 精确绑定：非作者 APPROVED 精确绑定当前 head → 放行', () => {
  const sha = h.sha256(contractText());
  const body = `<!-- loopx-meta: ${JSON.stringify({ feature: FEATURE, goal_id: GOAL_ID, contract_sha: sha })} -->`;
  const { dir } = setup({
    pages: [[restPr(194, { body })]],
    mode: 'independent',
    reviews: [{ state: 'APPROVED', commit_id: HEAD, user: { login: 'reviewer' } }],
    gqlReviews: [{ state: 'APPROVED', body: '', author: { login: 'reviewer' }, commit: { oid: HEAD } }],
    reviewDecision: 'APPROVED',
  });
  try {
    const r = runClose(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/05-evidence.md`)));
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('单 PR 仍 OPEN → close fail-closed 且不归档', () => {
  const { dir } = setup({
    pages: [[restPr(195, { merged: false })]],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '未合入 PR 必须阻断');
    assert.match(r.stderr, /PR_NOT_MERGED/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)), '胶囊不得被归档');
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)), '归档目录不得创建');
  } finally {
    h.cleanup(dir);
  }
});

test('零归属 PR（找不到权威已合入 PR）→ close 仍 fail-closed，不归档', () => {
  const { dir } = setup({
    pages: [[restPr(300, { headRefName: 'feature/unrelated-feature' })]],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '无权威归属 PR 必须阻断');
    assert.match(r.stderr, /MISSING_PR_PROGRAM_SNAPSHOT/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('多 PR Feature 缺 snapshot → 仍 fail-closed，不得被单 PR 读回绕过', () => {
  const { dir } = setup({
    pages: [[
      restPr(196),
      restPr(197, { headRefName: `feature/${FEATURE}/slice-b` }),
    ]],
  });
  try {
    const r = runClose(dir);
    assert.notStrictEqual(r.status, 0, '多 PR Feature 缺快照必须阻断');
    assert.match(r.stderr, /MULTI_PR_REQUIRES_SNAPSHOT/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('cmdArchive 四态矩阵：仅源归档 / 仅归档幂等 0 / 双边冲突 / 双边皆缺失 fail-closed', () => {
  const dir = h.makeSandbox('archive-idem-');
  try {
    // 1) 仅源存在 → 正常归档（现代契约绑定显式 LoopX Goal，写路径禁止历史派生）
    const modernContract = '# Contract: legacy-x\n\n- **LoopX Goal**: `legacy-x-goal`\n';
    h.write(dir, 'specs/features/legacy-x/04-contract.md', modernContract);
    h.registryWithGoal(dir, 'legacy-x-goal', h.sha256(modernContract));
    const r1 = h.run(dir, ['archive', 'legacy-x']);
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /已成功归档/);
    assert.ok(fs.existsSync(path.join(dir, 'specs/archive/legacy-x/04-contract.md')));
    assert.ok(!fs.existsSync(path.join(dir, 'specs/features/legacy-x')));

    // 2) 仅归档存在 → 幂等 exit 0，不嵌套、不改内容
    const r2 = h.run(dir, ['archive', 'legacy-x']);
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /幂等重入/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/archive/legacy-x/04-contract.md'), 'utf8'), modernContract);
    assert.ok(!fs.existsSync(path.join(dir, 'specs/archive/legacy-x/legacy-x')), '不得嵌套归档');

    // 3) 双边共存 → fail-closed，不覆盖既有归档
    h.write(dir, 'specs/features/legacy-x/04-contract.md', '# Conflicting Contract\n\n- **LoopX Goal**: `legacy-x-goal`\n');
    const r3 = h.run(dir, ['archive', 'legacy-x']);
    assert.notStrictEqual(r3.status, 0, '双边共存必须 fail-closed');
    assert.match(r3.stderr, /FAIL-CLOSED/);
    assert.match(r3.stderr, /同时存在/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/archive/legacy-x/04-contract.md'), 'utf8'), modernContract);
    assert.ok(!fs.existsSync(path.join(dir, 'specs/archive/legacy-x/legacy-x')));

    // 4) 双边皆缺失 → fail-closed，不得假成功
    const r4 = h.run(dir, ['archive', 'does-not-exist']);
    assert.notStrictEqual(r4.status, 0, '双边皆缺失必须 fail-closed');
    assert.match(r4.stderr, /未找到特性目录/);
    assert.ok(!fs.existsSync(path.join(dir, 'specs/archive/does-not-exist')));
  } finally {
    h.cleanup(dir);
  }
});

test('F5 feature 名路径段白名单：archive / close 拒绝 ../ 与 / 输入（exit 2）', () => {
  const dir = h.makeSandbox('feature-name-guard-');
  try {
    // Hermetic: without a loopx stub the capability probe (which runs before the
    // handler on CI) would fail for a different reason than the name guard.
    h.mockLoopx(dir, 'exit 0');
    for (const bad of ['../escape', 'a/b', '..', '.', '']) {
      const ra = h.run(dir, ['archive', bad]);
      assert.strictEqual(ra.status, 2, `archive ${bad} 必须 exit 2: ${ra.stdout}${ra.stderr}`);
      const rc = h.run(dir, ['close', bad]);
      assert.strictEqual(rc.status, 2, `close ${bad} 必须 exit 2: ${rc.stdout}${rc.stderr}`);
    }
    assert.ok(!fs.existsSync(path.join(dir, 'specs/escape')), '不得发生目录穿越');
  } finally {
    h.cleanup(dir);
  }
});

test('selectFeaturePullRequests：只按 feature 分支或 loopx-meta.feature 归属，忽略无关 PR', () => {
  const pulls = [
    { number: 1, headRefName: `feature/${FEATURE}`, meta: null },
    { number: 2, headRefName: `feature/${FEATURE}/slice-a`, meta: null },
    { number: 3, headRefName: 'fix/issue-9', meta: { feature: FEATURE } },
    { number: 4, headRefName: 'feature/elsewhere', meta: { feature: 'elsewhere' } },
    { number: 5, headRefName: 'chore/docs', meta: null },
  ];
  assert.deepStrictEqual(
    prp.selectFeaturePullRequests(FEATURE, pulls).map((p) => p.number),
    [1, 2, 3],
  );
  assert.deepStrictEqual(prp.selectFeaturePullRequests('', pulls), []);
});

test('extractBoundContractSha：只采信 loopx-meta，Gate2 评论文本由 auth-gate 权威校验', () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  assert.deepStrictEqual(
    prp.extractBoundContractSha({ meta: { contract_sha: shaA }, comments: [], head: HEAD }),
    { sha: shaA, source: 'loopx-meta' },
  );
  // F6：纯文本 gate=2/head/contract_sha 一律不采信，即使字段齐全。
  assert.deepStrictEqual(
    prp.extractBoundContractSha({
      meta: null,
      head: HEAD,
      comments: [{ body: `gate=2;mode=single_owner;head=${HEAD};contract_sha=${shaB};principal=owner` }],
    }),
    { sha: '', source: '' },
  );
  assert.deepStrictEqual(
    prp.extractBoundContractSha({
      meta: null,
      head: HEAD,
      comments: [{
        user: { login: 'owner' },
        body: `<!-- loopx-flow:release-authorization:194@${HEAD} -->\ngate=2;mode=single_owner;head=${HEAD};contract_sha=${shaB};principal=owner`,
      }],
    }),
    { sha: '', source: '' },
  );
});

test('buildSinglePrSnapshot：生成的快照通过 validateSnapshot 且 checkCloseEligibility 放行', () => {
  const snapshot = prp.buildSinglePrSnapshot({
    repository: 'owner/repo',
    feature: FEATURE,
    contractSha: 'c'.repeat(64),
    requirementIds: ['REQ-SINGLE-PR-1', 'AC-1'],
    checks: 'passing',
    review: 'approved',
    pr: { number: 194, baseRefName: 'main', headRefOid: HEAD, url: 'https://example.test/194' },
  });
  const verdict = prp.validateSnapshot(snapshot);
  assert.strictEqual(verdict.ok, true, verdict.errors.join('; '));
  assert.strictEqual(verdict.complete, true);
  assert.strictEqual(prp.checkCloseEligibility(snapshot).ok, true);
  assert.strictEqual(snapshot.change_requests[0].state, 'merged');
  assert.strictEqual(snapshot.change_requests[0].contract_sha, 'c'.repeat(64));
  assert.strictEqual(snapshot.change_requests[0].checks, 'passing');
  assert.strictEqual(snapshot.change_requests[0].review, 'approved');
});

test('checkCloseEligibility：显式失败 checks / rejected review 必须拒签', () => {
  const base = prp.buildSinglePrSnapshot({
    repository: 'owner/repo',
    feature: FEATURE,
    contractSha: 'c'.repeat(64),
    requirementIds: ['AC-1'],
    checks: 'passing',
    review: 'approved',
    pr: { number: 194, baseRefName: 'main', headRefOid: HEAD },
  });
  const badChecks = JSON.parse(JSON.stringify(base));
  badChecks.change_requests[0].checks = 'failed';
  assert.strictEqual(prp.checkCloseEligibility(badChecks).ok, false);
  const badReview = JSON.parse(JSON.stringify(base));
  badReview.change_requests[0].review = 'changes_requested';
  assert.strictEqual(prp.checkCloseEligibility(badReview).ok, false);
});
