'use strict';
/**
 * ADR-0030 M3 多 PR 交付、`loopx_topic_v2` 防改名绕过、Spec Anchor / Stacked PR 与证据隔离测试
 * 覆盖验收矩阵：T10 / T11 / T12 / T14
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execSync } = require('node:child_process');
const rg = require('../../lib/review-governance.js');
const { evidenceRelPath } = require('../../skills/code-review/scripts/ingest-to-loopx-quality.js');
const {
  makeSandbox,
  write,
  writeConfig,
  writeCapsule,
  mockLoopx,
  mockGh,
  run,
  cleanup
} = require('./helpers/m0-sandbox');

const sandboxes = [];
after(() => {
  for (const dir of sandboxes) cleanup(dir);
});

test('T10 / T11（纯函数）：loopx_topic_v2 支持并行切片、阻断同切片/契约锁/改名绕过（AC & write_scope 重叠）', () => {
  const sliceA = {
    schema_version: 'loopx_topic_v2',
    key: 'feature:pay:slice:slice-a',
    feature: 'pay',
    goal_id: 'pay-goal',
    contract_sha: 'a'.repeat(64),
    slice_id: 'slice-a',
    pr_role: 'slice',
    covers_acs: ['AC-1'],
    write_scopes: ['lib/pay-a/**'],
    touches_contract: false,
    roots: ['capsule:pay'],
    stack_parent: null,
    issue: null,
  };
  const markerA = rg.buildTopicMarker(sliceA);
  const parsedA = rg.parseTopicMarker(markerA);
  assert.equal(parsedA.schema_version, 'loopx_topic_v2');
  assert.equal(parsedA.key, 'feature:pay:slice:slice-a');
  assert.deepEqual(parsedA.covers_acs, ['AC-1']);
  assert.deepEqual(parsedA.write_scopes, ['lib/pay-a/**']);

  const openA = [{ pr: 10, marker: parsedA }];

  // T10：独立切片 slice-b（AC 与 write_scope 均不重叠，不碰 04-contract）→ 允许并行
  const sliceB = {
    ...sliceA,
    key: 'feature:pay:slice:slice-b',
    slice_id: 'slice-b',
    covers_acs: ['AC-2'],
    write_scopes: ['lib/pay-b/**'],
  };
  const okParallel = rg.detectTopicConflict(sliceB, openA);
  assert.equal(okParallel.conflict, false);

  // T11a：同切片重复创建 → 阻断 (same_slice)
  const dupSlice = { ...sliceA };
  const cDup = rg.detectTopicConflict(dupSlice, openA);
  assert.equal(cDup.conflict, true);
  assert.deepEqual(cDup.with, [10]);
  assert.ok(cDup.reasons.some((r) => r.reason === 'same_slice'));

  // T11b：改名绕过 —— 换 slice_id 但 covers_acs 重叠 → 阻断 (ac_overlap)
  const renameAc = {
    ...sliceA,
    key: 'feature:pay:slice:slice-renamed-1',
    slice_id: 'slice-renamed-1',
    covers_acs: ['AC-1', 'AC-3'],
    write_scopes: ['lib/pay-c/**'],
  };
  const cAc = rg.detectTopicConflict(renameAc, openA);
  assert.equal(cAc.conflict, true);
  assert.ok(cAc.reasons.some((r) => r.reason === 'ac_overlap'));

  // T11c：改名绕过 —— 换 slice_id 与 AC，但 write_scopes 实质重叠 → 阻断 (write_scope_overlap)
  const renameScope = {
    ...sliceA,
    key: 'feature:pay:slice:slice-renamed-2',
    slice_id: 'slice-renamed-2',
    covers_acs: ['AC-9'],
    write_scopes: ['lib/pay-a/sub.js'],
  };
  const cScope = rg.detectTopicConflict(renameScope, openA);
  assert.equal(cScope.conflict, true);
  assert.ok(cScope.reasons.some((r) => r.reason === 'write_scope_overlap'));

  // T11d：显式 --stack-on 10 跳过与父 PR #10 的冲突
  const stackedOnA = { ...renameScope, stack_parent: 10 };
  const okStack = rg.detectTopicConflict(stackedOnA, openA);
  assert.equal(okStack.conflict, false);

  // 契约独占锁：两条 OPEN PR 同时触碰 04-contract.md → 阻断 (contract_exclusive_lock)
  const openSpec = [{ pr: 11, marker: { ...sliceA, slice_id: 'spec', key: 'feature:pay:slice:spec', pr_role: 'spec_anchor', touches_contract: true, covers_acs: [], write_scopes: [] } }];
  const secondSpec = { ...sliceB, touches_contract: true };
  const cContract = rg.detectTopicConflict(secondSpec, openSpec);
  assert.equal(cContract.conflict, true);
  assert.ok(cContract.reasons.some((r) => r.reason === 'contract_exclusive_lock'));
});

test('T10 / T11 / Spec Anchor 保护（CLI 端到端）：pr create 支持 --slice/--role/--covers-ac/--write-scope 并按规则阻断', () => {
  const dir = makeSandbox('m3-pr-create-');
  sandboxes.push(dir);
  write(dir, 'skills/code-review/scripts/authentic-review.js', 'console.log("## 动机\\n\\ntest pr body");\n');
  const contract = [
    '# Contract: billing',
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '- **LoopX Goal**: `billing-goal`',
    '- **Spec Anchors**: `REQ-FEATURE-MULTI-PR-1`',
    '- **Scope**: billing',
    '- **Allowed Write Scope**: `lib/billing-a/**`, `lib/billing-b/**`',
    '- **Verification Plan**: npm run test',
    '- **依赖顺序**: 无',
    '',
    '## AC 矩阵',
    '| AC | 断言 |',
    '|---|---|',
    '| AC-1 | billing-a ok |',
    '| AC-2 | billing-b ok |',
    ''
  ].join('\n');
  writeCapsule(dir, 'billing', { contract });
  execSync('git add -A && git commit -qm "merge spec anchor"', { cwd: dir, stdio: 'ignore' });
  const mainHead = execSync('git rev-parse HEAD', { cwd: dir, encoding: 'utf8' }).trim();
  execSync(`git branch -M main && git update-ref refs/remotes/origin/main ${mainHead}`, { cwd: dir, stdio: 'ignore' });

  // 切到 slice-b 分支
  execSync('git checkout -qb feature/billing/slice-b', { cwd: dir, stdio: 'ignore' });
  write(dir, 'lib/billing-b/index.js', 'module.exports = { b: true };\n');
  execSync('git add -A && git commit -qm "feat: slice-b"', { cwd: dir, stdio: 'ignore' });

  const openFile = path.join(dir, 'open-prs.json');
  const bodyCapture = path.join(dir, 'pr-body-captured.md');
  const openSliceAMarker = rg.buildTopicMarker({
    schema_version: 'loopx_topic_v2',
    feature: 'billing',
    goal_id: 'billing-goal',
    slice_id: 'slice-a',
    pr_role: 'slice',
    covers_acs: ['AC-1'],
    write_scopes: ['lib/billing-a/**'],
    touches_contract: false,
    roots: ['capsule:billing'],
  });
  fs.writeFileSync(openFile, JSON.stringify([
    { number: 201, body: `PR A\n\n${openSliceAMarker}`, files: [{ path: 'lib/billing-a/index.js' }] }
  ]));

  mockLoopx(dir, 'exit 0');
  mockGh(dir, `
if [[ "$1" == "pr" && "$2" == "list" ]]; then cat "${openFile}"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "${bodyCapture}"; echo "https://example.test/pr/202"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then echo "deadbeef00000000000000000000000000000000"; exit 0; fi
exit 0
`);

  // 1. T11：改名成 slice-b 但 --covers-ac AC-1 与 #201 冲突 → 退出码 2
  const rAcConflict = run(dir, ['pr', 'create', 'billing', '--slice', 'slice-b', '--role', 'slice', '--covers-ac', 'AC-1', '--write-scope', 'lib/billing-b/**']);
  assert.equal(rAcConflict.status, 2);
  assert.match(rAcConflict.stderr, /ac_overlap|冲突/);

  // 2. --write-scope 超出契约 Allowed Write Scope → 退出码 2
  const rBadScope = run(dir, ['pr', 'create', 'billing', '--slice', 'slice-b', '--role', 'slice', '--covers-ac', 'AC-2', '--write-scope', 'docs/**']);
  assert.equal(rBadScope.status, 2);
  assert.match(rBadScope.stderr, /Allowed Write Scope/);

  // 3. T12：--stack-on 201 但 #201 head 不是当前 HEAD 祖先 → 退出码 2
  const rBadStack = run(dir, ['pr', 'create', 'billing', '--slice', 'slice-b', '--role', 'slice', '--covers-ac', 'AC-2', '--write-scope', 'lib/billing-b/**', '--stack-on', '201']);
  assert.equal(rBadStack.status, 2);
  assert.match(rBadStack.stderr, /不是当前 HEAD 的祖先/);

  // 4. T10：独立切片 slice-b（AC-2 + lib/billing-b/**）→ 成功创建并写入 loopx_topic_v2 与 loopx-meta
  const rOk = run(dir, ['pr', 'create', 'billing', '--slice', 'slice-b', '--role', 'slice', '--covers-ac', 'AC-2', '--write-scope', 'lib/billing-b/**']);
  assert.equal(rOk.status, 0, `${rOk.stdout}\n${rOk.stderr}`);
  const captured = fs.readFileSync(bodyCapture, 'utf8');
  const parsedTopic = rg.parseTopicMarker(captured);
  assert.equal(parsedTopic.schema_version, 'loopx_topic_v2');
  assert.equal(parsedTopic.feature, 'billing');
  assert.equal(parsedTopic.goal_id, 'billing-goal');
  assert.equal(parsedTopic.slice_id, 'slice-b');
  assert.deepEqual(parsedTopic.covers_acs, ['AC-2']);
  assert.match(captured, /<!-- loopx-meta: \{.*"goal_id":"billing-goal".*"slice_id":"slice-b".*\} -->/);

  // 5. Spec Anchor 保护：Spec Anchor 已在 main 后，Slice PR 改动 04-contract.md → 退出码 2
  write(dir, 'specs/features/billing/04-contract.md', `${contract}\n- unauthorized edit\n`);
  execSync('git add -A && git commit -qm "try edit contract in slice"', { cwd: dir, stdio: 'ignore' });
  const rSpecTouch = run(dir, ['pr', 'create', 'billing', '--slice', 'slice-b', '--role', 'slice', '--covers-ac', 'AC-2', '--write-scope', 'lib/billing-b/**']);
  assert.equal(rSpecTouch.status, 2);
  assert.match(rSpecTouch.stderr, /Spec Anchor 已合入|严禁修改/);
});

test('T12（merge 阶段）：Stacked PR 在父 PR 未 MERGED 前禁止合入', () => {
  const dir = makeSandbox('m3-stacked-merge-');
  sandboxes.push(dir);
  writeConfig(dir, 'independent');
  writeCapsule(dir, 'pay', { contract: '# Contract: pay\n\n- **LoopX Goal**: `pay-goal`\n' });
  mockLoopx(dir, 'exit 0');

  const stackedTopic = rg.buildTopicMarker({
    schema_version: 'loopx_topic_v2',
    feature: 'pay',
    goal_id: 'pay-goal',
    slice_id: 'slice-b',
    pr_role: 'slice',
    covers_acs: ['AC-2'],
    write_scopes: ['lib/pay-b/**'],
    stack_parent: 301,
    roots: ['capsule:pay'],
  });
  const childBodyFile = path.join(dir, 'child-body.txt');
  fs.writeFileSync(childBodyFile, `Child PR\n\n${stackedTopic}\n`);

  mockGh(dir, `
if [[ "$1" == "pr" && "$2" == "view" && "$3" == "302" ]]; then
  if [[ "$*" == *"--json body"* ]]; then cat "${childBodyFile}"; exit 0; fi
  if [[ "$*" == *"state,mergedAt"* ]]; then echo '{"state":"OPEN","mergedAt":null,"headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","headRefName":"feature/pay/slice-b","reviewDecision":"APPROVED","isDraft":false}'; exit 0; fi
  echo '{"headRefName":"feature/pay/slice-b","headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","isDraft":false}'
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "view" && "$3" == "301" ]]; then
  echo "OPEN"
  exit 0
fi
exit 0
`);

  const r = run(dir, ['merge', '302']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Stacked PR #302 依赖父 PR #301|父 PR 未合入前禁止合入/);
});

test('T14 / 多 PR 证据隔离：evidenceRelPath 在 slice 模式下落盘 evidence/<slice>.md 且不争写 05-evidence.md', () => {
  assert.equal(evidenceRelPath('billing', ''), 'specs/features/billing/05-evidence.md');
  assert.equal(evidenceRelPath('billing', 'full'), 'specs/features/billing/05-evidence.md');
  assert.equal(evidenceRelPath('billing', 'spec'), 'specs/features/billing/05-evidence.md');
  assert.equal(evidenceRelPath('billing', 'slice-a'), 'specs/features/billing/evidence/slice-a.md');
  assert.throws(() => evidenceRelPath('billing', '../escape'), /非法 slice 名称/);
});
