'use strict';
/**
 * V1.1.1 KR1：`loopx-flow close` 单 PR 自动归档 + `cmdArchive` 幂等重入回归。
 *
 * 背景（#194 acceptable-tree-l0-l1 / #196 thin-review-adapter 实测断层）：
 * 这两个单 PR Feature 合入后运行 `loopx-flow close <feature>` 会被
 * `[MISSING_PR_PROGRAM_SNAPSHOT]` 永久阻断——它们从未登记多 PR Program 快照。
 *
 * 覆盖矩阵（先红后绿）：
 *   - 单 PR 已 MERGED、无 pr-program snapshot → close 通过权威 GitHub 读回自动归档；
 *   - 单 PR 仍 OPEN → fail-closed，胶囊不动；
 *   - 多 PR Feature 缺 snapshot → 仍 fail-closed（不得绕过完整 PR Program 闭环）；
 *   - cmdArchive 首次归档 / 重复归档幂等 / 双边共存冲突 fail-closed。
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

function contractText() {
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
    '',
  ].join('\n');
}

function pr(number, state, headRefName, extra = {}) {
  return {
    number,
    state,
    isDraft: false,
    url: `https://github.com/owner/repo/pull/${number}`,
    headRefOid: HEAD,
    headRefName,
    baseRefName: 'main',
    body: '',
    ...extra,
  };
}

function setup({ prs }) {
  const dir = h.makeSandbox('close-archive-');
  const contract = contractText();
  h.write(dir, `specs/features/${FEATURE}/04-contract.md`, contract);
  h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
  const sha = h.sha256(contract);
  h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, `# Evidence\n\n- **Status**: PASSING\n- **Contract-SHA**: ${sha}\n`);
  h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
  h.registryWithGoal(dir, GOAL_ID, sha);

  h.mockLoopx(dir, [
    'if [[ "$*" == *"goal-acceptance verify"* ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify({
      ok: true, executed: true, checks_passed: true, acceptance_ready: true, status: 'passed',
    })) + '; exit 0; fi',
    'if [[ "$*" == *"todo list"* ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify({ schema_version: 'todo_list_v0', todos: [] })) + '; exit 0; fi',
    'if [[ "$*" == *"goal-lifecycle"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'if [[ "$*" == *"retire-global-goal"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'if [[ "$*" == *"sync-global"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
    'exit 0',
  ].join('\n'));

  h.mockGh(dir, [
    'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "list" ]]; then printf \'%s\\n\' ' + JSON.stringify(JSON.stringify(prs)) + '; exit 0; fi',
    'exit 0',
  ].join('\n'));

  return { dir, sha };
}

test('单 PR 已合入且无 pr-program snapshot → close 权威读回并自动归档', () => {
  const { dir } = setup({
    prs: [pr(194, 'MERGED', `feature/${FEATURE}`)],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /单 PR Feature 权威读回成功/);
    assert.match(r.stdout, /delivery_outcome=primary_goal_outcome/);
    assert.ok(!fs.existsSync(path.join(dir, `specs/features/${FEATURE}`)), '活跃胶囊应已迁移');
    const archived = path.join(dir, `specs/archive/${FEATURE}/05-evidence.md`);
    assert.ok(fs.existsSync(archived), '归档胶囊内应存在 05-evidence.md');
    assert.match(fs.readFileSync(archived, 'utf8'), /owner\/repo#194/);
  } finally {
    h.cleanup(dir);
  }
});

test('单 PR 仍 OPEN → close fail-closed 且不归档', () => {
  const { dir } = setup({
    prs: [pr(195, 'OPEN', `feature/${FEATURE}`)],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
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
    prs: [pr(300, 'MERGED', 'feature/unrelated-feature')],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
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
    prs: [
      pr(196, 'MERGED', `feature/${FEATURE}`),
      pr(197, 'MERGED', `feature/${FEATURE}/slice-b`),
    ],
  });
  try {
    const r = h.run(dir, ['close', FEATURE, '--goal-id', GOAL_ID], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.notStrictEqual(r.status, 0, '多 PR Feature 缺快照必须阻断');
    assert.match(r.stderr, /MULTI_PR_REQUIRES_SNAPSHOT/);
    assert.ok(fs.existsSync(path.join(dir, `specs/features/${FEATURE}/04-contract.md`)));
    assert.ok(!fs.existsSync(path.join(dir, `specs/archive/${FEATURE}`)));
  } finally {
    h.cleanup(dir);
  }
});

test('cmdArchive：首次归档 → 重复归档幂等 exit 0 → 双边共存 fail-closed', () => {
  const dir = h.makeSandbox('archive-idem-');
  try {
    h.write(dir, 'specs/features/legacy-x/04-contract.md', '# Legacy Contract\n');

    // 1) 首次归档
    const r1 = h.run(dir, ['archive', 'legacy-x']);
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /已成功归档/);
    assert.ok(fs.existsSync(path.join(dir, 'specs/archive/legacy-x/04-contract.md')));
    assert.ok(!fs.existsSync(path.join(dir, 'specs/features/legacy-x')));

    // 2) 重复归档：幂等成功，不产生嵌套目录、不改变内容
    const r2 = h.run(dir, ['archive', 'legacy-x']);
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /幂等重入/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/archive/legacy-x/04-contract.md'), 'utf8'), '# Legacy Contract\n');
    assert.ok(!fs.existsSync(path.join(dir, 'specs/archive/legacy-x/legacy-x')), '不得嵌套归档');

    // 3) 双边共存：fail-closed，不覆盖既有归档
    h.write(dir, 'specs/features/legacy-x/04-contract.md', '# Conflicting Contract\n');
    const r3 = h.run(dir, ['archive', 'legacy-x']);
    assert.notStrictEqual(r3.status, 0, '双边共存必须 fail-closed');
    assert.match(r3.stderr, /FAIL-CLOSED/);
    assert.match(r3.stderr, /同时存在/);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'specs/archive/legacy-x/04-contract.md'), 'utf8'), '# Legacy Contract\n', '既有归档不得被覆盖');
    assert.ok(!fs.existsSync(path.join(dir, 'specs/archive/legacy-x/legacy-x')));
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

test('buildSinglePrSnapshot：生成的快照通过 validateSnapshot 且 checkCloseEligibility 放行', () => {
  const snapshot = prp.buildSinglePrSnapshot({
    repository: 'owner/repo',
    feature: FEATURE,
    contractSha: 'c'.repeat(64),
    requirementIds: ['REQ-SINGLE-PR-1', 'AC-1'],
    pr: { number: 194, baseRefName: 'main', headRefOid: HEAD, url: 'https://example.test/194' },
  });
  const verdict = prp.validateSnapshot(snapshot);
  assert.strictEqual(verdict.ok, true, verdict.errors.join('; '));
  assert.strictEqual(verdict.complete, true);
  assert.strictEqual(prp.checkCloseEligibility(snapshot).ok, true);
  assert.strictEqual(snapshot.change_requests[0].state, 'merged');
  assert.strictEqual(snapshot.change_requests[0].contract_sha, 'c'.repeat(64));
});
