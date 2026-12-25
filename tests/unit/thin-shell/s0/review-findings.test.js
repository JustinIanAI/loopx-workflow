'use strict';
/**
 * S0 PR #235 review regressions (4 High + 3 Medium findings):
 * 1. strict opt-in comes only from read-only baseline, never candidate/HEAD/worktree;
 * 2. local freeze ref/tag accepted only with trusted-origin publication proof;
 * 3. strict checkScopeGuard resolves binding before missing-contract shortcut;
 * 4. pr update/ready validate local HEAD == PR headRefOid before pre-review;
 * 5. pre-review forwards LoopX evidence reader for Gate1-only freeze metadata;
 * 6. feature pr update preserves/emits a single resolved loopx-meta marker;
 * 7. strict buildCheckVerdict rejects legacy Story-table scopes.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const f = require('./fixture.js');
const binding = require('../../../../lib/contract-binding.js');
const guard = require('../../../../lib/write-scope-guard.js');
const todo = require('../../../../lib/workflows/todo.js');
const preReview = require('../../../../lib/workflows/pre-review-check.js');
const rg = require('../../../../lib/review-governance.js');

const dirs = [];
const world = f.makeStrictWorld({ prefix: 's0-review-findings-world-' });
after(() => {
  f.cleanup(world.dir);
  for (const d of dirs) f.cleanup(d);
});

function fresh(branchSeg = 'S1', prefix = 's0-review-findings-') {
  const clone = f.cloneFresh(world, { prefix });
  dirs.push(clone);
  f.makeBranch(clone, `feature/${world.feature}/${branchSeg}`);
  return clone;
}

function snapshotGhBody({ pr = 77, headRefOid, headRefName, isDraft = false, bodyFile, editFile, readyFile }) {
  return `
if [[ "$1" == "repo" && "$2" == "view" ]]; then printf 'owner/repo\\n'; exit 0; fi
if [[ "$1" == "api" && "$2" == "user" ]]; then printf 'tester\\n'; exit 0; fi
if [[ "$1" == "api" && "$2" == "graphql" ]]; then printf ''; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  case "$*" in
    *"--json reviews,author,reviewDecision,isDraft"*) printf '%s\\n' '["tester","", "${isDraft}", []]'; exit 0;;
    *"--json headRefOid --jq .headRefOid"*) printf '%s\\n' ${JSON.stringify(headRefOid)}; exit 0;;
    *"--json headRefName --jq .headRefName"*) printf '%s\\n' ${JSON.stringify(headRefName)}; exit 0;;
    *"--json isDraft --jq .isDraft"*) printf '%s\\n' '${isDraft}'; exit 0;;
    *"--json body --jq"*) cat ${JSON.stringify(bodyFile)}; exit 0;;
    *"number,url,state,mergedAt"*) printf '%s\\n' '${pr}%https://example.test/pr/${pr}%OPEN%%%${headRefOid}%${headRefName}%main'; exit 0;;
    *"comments"*) printf ''; exit 0;;
    *"files"*) printf ''; exit 0;;
  esac
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > ${JSON.stringify(editFile)}; exit 0; fi
if [[ "$1" == "pr" && "$2" == "ready" ]]; then printf 'ready\\n' > ${JSON.stringify(readyFile)}; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then printf '[]\\n'; exit 0; fi
exit 0
`;
}

function setupPrSnapshot(clone, opts = {}) {
  const bodyFile = path.join(clone, '.loopx/pr-body-source.txt');
  f.write(clone, '.loopx/pr-body-source.txt', opts.body || '');
  const editFile = path.join(clone, '.loopx/pr-edit-body.txt');
  const readyFile = path.join(clone, '.loopx/pr-ready.txt');
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
    evidence: opts.evidence,
    ghBody: snapshotGhBody({
      pr: opts.pr || 77,
      headRefOid: opts.headRefOid,
      headRefName: opts.headRefName || `feature/${world.feature}/S1`,
      isDraft: Boolean(opts.isDraft),
      bodyFile, editFile, readyFile,
    }),
  });
  return { bodyFile, editFile, readyFile };
}

test('F1: strict opt-in is decided only by read-only baseline (candidate worktree/HEAD cannot add or remove marker)', () => {
  const { dir } = f.makeBaseRepo('s0-f1-baseline-');
  dirs.push(dir);
  f.makeBranch(dir, 'feature/demo/S1');
  // Baseline main truly has no contract; candidate worktree adds a marked main contract.
  f.write(dir, 'specs/features/demo/04-contract.md', f.mainContract('demo', { goal: 'demo-goal' }));
  const live = binding.resolveScopeContract({
    repoRoot: dir, feature: 'demo', branch: 'feature/demo/S1', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(live.ok, true, JSON.stringify(live));
  assert.equal(live.source, 'legacy_main');
  assert.equal(live.strictScope, false);

  // Even committing the marker on the candidate branch must not switch baseline mode.
  f.git(dir, ['add', '-A']);
  f.git(dir, ['commit', '-qm', 'feat: candidate adds strict marker']);
  const liveCommitted = binding.resolveScopeContract({
    repoRoot: dir, feature: 'demo', branch: 'feature/demo/S1', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(liveCommitted.ok, true, JSON.stringify(liveCommitted));
  assert.equal(liveCommitted.source, 'legacy_main');
  assert.equal(liveCommitted.strictScope, false);

  // Detached shallow-like checkout without origin/main or local main/master:
  // even a single-branch checkout carrying a strict-marker candidate must fail
  // closed (never downgrade to legacy_main by inspecting candidate content).
  const orphan = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f1-no-baseline-'));
  dirs.push(orphan);
  f.git(orphan, ['init', '-q', '-b', 'feature/demo/S1']);
  f.git(orphan, ['config', 'user.email', 's0@example.com']);
  f.git(orphan, ['config', 'user.name', 's0']);
  f.write(orphan, 'specs/features/demo/04-contract.md', f.mainContract('demo', { goal: 'demo-goal' }));
  f.git(orphan, ['add', '-A']);
  f.git(orphan, ['commit', '-qm', 'feat: only candidate branch exists']);
  f.git(orphan, ['checkout', '-q', '--detach', 'HEAD']);
  f.git(orphan, ['update-ref', '-d', 'refs/heads/feature/demo/S1']);
  const singleBranch = binding.resolveScopeContract({
    repoRoot: orphan, feature: 'demo', branch: 'feature/demo/S1', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(singleBranch.ok, false, JSON.stringify(singleBranch));
  assert.equal(singleBranch.code, 'SLICE_ANCHOR_UNVERIFIED');
  assert.match(String(singleBranch.message), /只读基线/);

  // Absent feature capsule (non-feature/offline review fixture) is not an
  // applicable feature for the live write-scope guard even without a baseline.
  const fixtureOnly = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f1-no-capsule-'));
  dirs.push(fixtureOnly);
  f.git(fixtureOnly, ['init', '-q', '-b', 'feature/x']);
  f.git(fixtureOnly, ['config', 'user.email', 's0@example.com']);
  f.git(fixtureOnly, ['config', 'user.name', 's0']);
  f.write(fixtureOnly, 'README.md', '# fixture\n');
  f.git(fixtureOnly, ['add', '-A']);
  f.git(fixtureOnly, ['commit', '-qm', 'fixture']);
  const noCapsule = preReview.runWriteScopeGuard(fixtureOnly, {
    feature: 'x', branch: 'feature/x', cliSlice: '', cliRole: '',
  });
  assert.equal(noCapsule.ok, true, JSON.stringify(noCapsule));

  // An explicit baseBranch is a trusted-baseline assertion: it resolves only
  // origin/<baseBranch> and local <baseBranch>, never falling back to main.
  const explicitRepo = f.makeBaseRepo('s0-f1-explicit-base-');
  dirs.push(explicitRepo.dir);
  f.write(explicitRepo.dir, 'specs/features/demo/04-contract.md', f.mainContract('demo', { marker: null, goal: 'demo-goal' }));
  f.git(explicitRepo.dir, ['add', '-A']);
  f.git(explicitRepo.dir, ['commit', '-qm', 'docs: legacy main contract']);
  f.makeBranch(explicitRepo.dir, 'feature/demo/S1');
  const defaultBaseline = binding.resolveScopeContract({
    repoRoot: explicitRepo.dir, feature: 'demo', branch: 'feature/demo/S1', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(defaultBaseline.ok, true, JSON.stringify(defaultBaseline));
  assert.equal(defaultBaseline.source, 'legacy_main');
  const explicitMissing = binding.resolveScopeContract({
    repoRoot: explicitRepo.dir, feature: 'demo', branch: 'feature/demo/S1', cliSlice: 'S1', cliRole: 'slice', baseBranch: 'trunk',
  });
  assert.equal(explicitMissing.ok, false, JSON.stringify(explicitMissing));
  assert.equal(explicitMissing.code, 'SLICE_ANCHOR_UNVERIFIED');
  assert.match(String(explicitMissing.message), /只读基线/);
});

test('F2: local freeze ref/tag requires trusted-origin publication proof; missing/unreachable origin fails closed', () => {
  const localOnly = f.makeStrictWorld({ prefix: 's0-f2-no-origin-' });
  dirs.push(localOnly.dir);
  // Valid local primary ref + P object exist, but no origin proves publication.
  f.git(localOnly.dir, ['fetch', '-q', 'origin', `${localOnly.primaryRef}:${localOnly.primaryRef}`]);
  assert.equal(f.git(localOnly.dir, ['rev-parse', localOnly.primaryRef]), localOnly.P);
  f.git(localOnly.dir, ['remote', 'remove', 'origin']);
  const noOrigin = binding.resolveScopeContract({
    repoRoot: localOnly.dir, feature: localOnly.feature, branch: `feature/${localOnly.feature}/S1`,
    approvedBaseRevision: localOnly.P, frozenAnchorDigests: localOnly.digests,
  });
  assert.equal(noOrigin.ok, false, JSON.stringify(noOrigin));
  assert.equal(noOrigin.code, 'SLICE_ANCHOR_UNVERIFIED');

  const broken = f.makeStrictWorld({ prefix: 's0-f2-broken-origin-' });
  dirs.push(broken.dir);
  f.git(broken.dir, ['fetch', '-q', 'origin', `${broken.primaryRef}:${broken.primaryRef}`]);
  f.git(broken.dir, ['remote', 'set-url', 'origin', path.join(broken.dir, 'does-not-exist.git')]);
  const unreachable = binding.resolveScopeContract({
    repoRoot: broken.dir, feature: broken.feature, branch: `feature/${broken.feature}/S1`,
    approvedBaseRevision: broken.P, frozenAnchorDigests: broken.digests,
  });
  assert.equal(unreachable.ok, false, JSON.stringify(unreachable));
  assert.equal(unreachable.code, 'SLICE_ANCHOR_UNVERIFIED');
});

test('F3: strict checkScopeGuard still runs selector + frozen-anchor lock when 04-contract.md is deleted', () => {
  const clone = fresh('S1', 's0-f3-deleted-contract-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(clone, `specs/features/${world.feature}/04-contract.md`));
  f.git(clone, ['add', '-A']);
  f.git(clone, ['commit', '-qm', 'test: delete frozen main contract']);
  f.makeMocks(clone, { feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P });
  const r = f.run(clone, ['check', world.feature, '--goal-id', world.goal, '--write-scope', 'lib/paths.js']);
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_MODIFIED/);

  // Legacy no-marker feature with no applicable contract keeps historical early-return.
  const legacy = f.makeBaseRepo('s0-f3-legacy-missing-');
  dirs.push(legacy.dir);
  f.writeProtectedFiles(legacy.dir, 'billing', { marker: null, scopes: '`lib/billing-a/**`' });
  f.git(legacy.dir, ['add', '-A']);
  f.git(legacy.dir, ['commit', '-qm', 'docs: legacy billing contract']);
  f.git(legacy.dir, ['push', '-q', 'origin', 'main']);
  f.makeBranch(legacy.dir, 'feature/billing/S1');
  fs.rmSync(path.join(legacy.dir, 'specs/features/billing/04-contract.md'));
  const ctx = {
    projectRoot: legacy.dir,
    registryPath: path.join(legacy.dir, '.loopx/registry.json'),
    featurePath: (feature) => path.join(legacy.dir, 'specs/features', feature),
    branch: () => 'feature/billing/S1',
    env: {},
    out: () => {},
    errt: () => {},
    git: (args) => {
      const res = spawnSync('git', args, { cwd: legacy.dir, encoding: 'utf8' });
      return { status: res.status == null ? 1 : res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
    },
  };
  assert.equal(todo.checkScopeGuard(ctx, 'billing', 'origin/main', '', { sliceId: 'S1', prRole: 'slice', branch: 'feature/billing/S1' }), true);
});

test('F4: pr update and pr ready reject a stale local checkout whose HEAD != PR headRefOid', () => {
  const clone = fresh('S1', 's0-f4-head-mismatch-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  const localHead = f.git(clone, ['rev-parse', 'HEAD']);
  const remoteHead = 'd'.repeat(40);
  assert.notEqual(localHead, remoteHead);
  const oldMeta = { feature: world.feature, goal_id: world.goal, contract_sha: world.contractSha, slice_id: 'S1', pr_role: 'slice' };
  const { editFile, readyFile } = setupPrSnapshot(clone, {
    headRefOid: remoteHead,
    body: `old body\n\n<!-- loopx-meta: ${JSON.stringify(oldMeta)} -->`,
    isDraft: true,
  });

  const update = f.run(clone, ['pr', 'update', '77', world.feature]);
  assert.notEqual(update.status, 0, `${update.stdout}\n${update.stderr}`);
  assert.match(`${update.stdout}\n${update.stderr}`, /HEAD 不一致|headRefOid/);
  assert.match(`${update.stdout}\n${update.stderr}`, /FAIL-CLOSED/);
  assert.equal(fs.existsSync(editFile), false, 'stale checkout must not edit the remote PR body');

  const ready = f.run(clone, ['pr', 'ready', '77']);
  assert.notEqual(ready.status, 0, `${ready.stdout}\n${ready.stderr}`);
  assert.match(`${ready.stdout}\n${ready.stderr}`, /HEAD 不一致|headRefOid/);
  assert.equal(fs.existsSync(readyFile), false, 'stale checkout must not flip PR to Ready');
});

test('F5: pre-review forwards ctx LoopX evidence reader when Gate1 user_gate is the only freeze source', () => {
  const clone = fresh('S1', 's0-f5-evidence-reader-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(clone, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  const evidence = [
    'authorization_mode=independent',
    `feature=${world.feature}`,
    `approved_base_revision=${world.P}`,
    `frozen_anchor_digests=${encodeURIComponent(JSON.stringify(world.digests))}`,
  ].join(';');
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
    evidence,
  });
  const r = f.run(clone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const json = JSON.parse(r.stdout);
  assert.equal(json.ok, true, JSON.stringify(json.violations));
  assert.equal(json.l0['write-scope-guard'].ok, true);
});

test('F6: feature pr update preserves/emits one resolved loopx-meta marker and subsequent ready keeps S1 identity', () => {
  const clone = fresh('S1', 's0-f6-meta-preserve-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  const head = f.git(clone, ['rev-parse', 'HEAD']);
  const oldMeta = { feature: world.feature, goal_id: world.goal, contract_sha: world.contractSha, slice_id: 'S1', pr_role: 'slice' };
  const { bodyFile, editFile, readyFile } = setupPrSnapshot(clone, {
    headRefOid: head,
    body: `old body\n\n<!-- loopx-meta: ${JSON.stringify(oldMeta)} -->`,
    isDraft: true,
  });

  const update = f.run(clone, ['pr', 'update', '77', world.feature]);
  assert.equal(update.status, 0, `${update.stdout}\n${update.stderr}`);
  const edited = fs.readFileSync(editFile, 'utf8');
  const markers = edited.match(/<!--\s*loopx-meta:\s*\{[\s\S]*?\}\s*-->/g) || [];
  assert.equal(markers.length, 1, `expected exactly one loopx-meta marker:\n${edited}`);
  const meta = JSON.parse(markers[0].replace(/^<!--\s*loopx-meta:\s*/, '').replace(/\s*-->$/, ''));
  assert.equal(meta.feature, world.feature);
  assert.equal(meta.goal_id, world.goal);
  assert.equal(meta.slice_id, 'S1');
  assert.equal(meta.pr_role, 'slice');
  assert.equal(meta.contract_sha, world.contractSha);
  const topic = rg.parseTopicMarker(edited);
  assert.equal(topic.slice_id, 'S1');
  assert.equal(topic.pr_role, 'slice');

  // Subsequent ready sees the preserved marker/head and succeeds (no spec_anchor fallback).
  f.write(clone, '.loopx/pr-body-source.txt', edited);
  const ready = f.run(clone, ['pr', 'ready', '77']);
  assert.equal(ready.status, 0, `${ready.stdout}\n${ready.stderr}`);
  assert.equal(fs.existsSync(readyFile), true);

  // Update of a PR without a pre-existing marker still emits resolved meta from flags/branch.
  const clone2 = fresh('S1', 's0-f6-meta-new-');
  f.commitFile(clone2, 'lib/paths.js', 'module.exports = {};\n');
  const head2 = f.git(clone2, ['rev-parse', 'HEAD']);
  const snap2 = setupPrSnapshot(clone2, { headRefOid: head2, body: 'old body without meta', isDraft: true });
  const update2 = f.run(clone2, ['pr', 'update', '77', world.feature, '--slice', 'S1', '--role', 'slice', '--goal-id', world.goal]);
  assert.equal(update2.status, 0, `${update2.stdout}\n${update2.stderr}`);
  const edited2 = fs.readFileSync(snap2.editFile, 'utf8');
  const markers2 = edited2.match(/<!--\s*loopx-meta:\s*\{[\s\S]*?\}\s*-->/g) || [];
  assert.equal(markers2.length, 1, edited2);
  const meta2 = JSON.parse(markers2[0].replace(/^<!--\s*loopx-meta:\s*/, '').replace(/\s*-->$/, ''));
  assert.equal(meta2.slice_id, 'S1');
  assert.equal(meta2.pr_role, 'slice');
  assert.equal(meta2.goal_id, world.goal);
  assert.equal(meta2.contract_sha, world.contractSha);
});

test('F7: strict buildCheckVerdict rejects legacy Story-table scopes while legacy mode keeps compatibility', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f7-legacy-table-'));
  dirs.push(repo);
  const legacyStoryContract = [
    '# Contract: billing',
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '',
    '| Story ID | Required Write Scope | Depends On | Validation Command |',
    '|---|---|---|---|',
    '| Story-1 | `lib/paths.js` | - | npm test |',
    '',
  ].join('\n');
  const strict = guard.buildCheckVerdict({
    feature: 'demo', contractText: legacyStoryContract, repoRoot: repo,
    changedPaths: ['lib/paths.js'], strictScope: true,
  });
  assert.equal(strict.ok, false, JSON.stringify(strict));
  assert.equal(strict.code, 'INVALID_CONTRACT_SCOPES');
  assert.equal(strict.source, 'legacy_story_table');
  assert.match(strict.message, /Allowed Write Scope|历史 Story/);

  const legacy = guard.buildCheckVerdict({
    feature: 'demo', contractText: legacyStoryContract, repoRoot: repo,
    changedPaths: ['lib/paths.js'], strictScope: false,
  });
  assert.equal(legacy.ok, true, JSON.stringify(legacy));
  assert.equal(legacy.source, 'legacy_story_table');
  assert.deepEqual(legacy.effective_scopes.includes('lib/paths.js'), true);
});


test('F8: pr ready exempts HEAD equality only when the target snapshot is an issue-delivery PR', () => {
  const clone = fresh('S1', 's0-f8-ready-issue-exemption-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  f.git(clone, ['checkout', '-qb', 'fix/issue-99']);
  const remoteHead = 'e'.repeat(40);
  const { readyFile } = setupPrSnapshot(clone, {
    headRefName: `feature/${world.feature}/S1`,
    headRefOid: remoteHead,
    body: '',
    isDraft: true,
  });
  const ready = f.run(clone, ['pr', 'ready', '77']);
  assert.notEqual(ready.status, 0, `${ready.stdout}\n${ready.stderr}`);
  assert.match(`${ready.stdout}\n${ready.stderr}`, /HEAD 不一致|headRefOid/);
  assert.equal(fs.existsSync(readyFile), false, 'local fix/issue branch must not exempt a remote feature PR');

  const withIssueFlag = f.run(clone, ['pr', 'ready', '77', '--issue', '99']);
  assert.notEqual(withIssueFlag.status, 0, `${withIssueFlag.stdout}\n${withIssueFlag.stderr}`);
  assert.match(`${withIssueFlag.stdout}\n${withIssueFlag.stderr}`, /HEAD 不一致|headRefOid/);
  assert.equal(fs.existsSync(readyFile), false, '--issue alone must not exempt an unverified feature target');
});

test('F9: pr update reuses loopx-meta goal_id for Gate1-evidence-only strict binding', () => {
  const clone = fresh('S1', 's0-f9-update-goal-reuse-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(clone, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  const head = f.git(clone, ['rev-parse', 'HEAD']);
  const oldMeta = { feature: world.feature, goal_id: world.goal, contract_sha: world.contractSha, slice_id: 'S1', pr_role: 'slice' };
  const evidence = [
    'authorization_mode=independent',
    `feature=${world.feature}`,
    `approved_base_revision=${world.P}`,
    `frozen_anchor_digests=${encodeURIComponent(JSON.stringify(world.digests))}`,
  ].join(';');
  const { editFile } = setupPrSnapshot(clone, {
    headRefOid: head,
    body: `old body\n\n<!-- loopx-meta: ${JSON.stringify(oldMeta)} -->`,
    isDraft: true,
    evidence,
  });
  // No repeated --goal-id: the existing PR meta goal_id must feed resolveLiveBinding.
  const update = f.run(clone, ['pr', 'update', '77', world.feature]);
  assert.equal(update.status, 0, `${update.stdout}\n${update.stderr}`);
  const edited = fs.readFileSync(editFile, 'utf8');
  const marker = (edited.match(/<!--\s*loopx-meta:\s*\{[\s\S]*?\}\s*-->/g) || []).pop();
  assert.ok(marker, edited);
  const meta = JSON.parse(marker.replace(/^<!--\s*loopx-meta:\s*/, '').replace(/\s*-->$/, ''));
  assert.equal(meta.goal_id, world.goal);
  assert.equal(meta.slice_id, 'S1');
  assert.equal(meta.pr_role, 'slice');
});
test('F10: pr update/ready reject cross-mode feature requests targeting an issue-delivery PR', () => {
  const clone = fresh('S1', 's0-f10-cross-mode-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  const head = f.git(clone, ['rev-parse', 'HEAD']);
  const impact = '<!-- loopx-impact: {"level":"R1","issue":99,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-99.test.js"],"rollback":"revert"} -->';
  const { editFile, readyFile } = setupPrSnapshot(clone, {
    headRefName: 'fix/issue-99',
    headRefOid: head,
    body: `issue delivery body\n\n${impact}`,
    isDraft: true,
  });
  const update = f.run(clone, ['pr', 'update', '77', world.feature]);
  assert.notEqual(update.status, 0, `${update.stdout}\n${update.stderr}`);
  assert.match(`${update.stdout}\n${update.stderr}`, /跨模式冲突|issue-delivery/);
  assert.equal(fs.existsSync(editFile), false, 'feature update must not overwrite remote loopx-impact PR');
  const ready = f.run(clone, ['pr', 'ready', '77']);
  assert.notEqual(ready.status, 0, `${ready.stdout}\n${ready.stderr}`);
  assert.match(`${ready.stdout}\n${ready.stderr}`, /跨模式冲突|issue-delivery/);
  assert.equal(fs.existsSync(readyFile), false, 'feature checkout must not flip issue PR to Ready');
});

test('F11: strict pre-review fails closed with SLICE_ANCHOR_MODIFIED when candidate deletes the entire feature capsule', () => {
  const clone = fresh('S1', 's0-f11-delete-capsule-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(clone, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(clone, ['add', '-A']);
  f.git(clone, ['commit', '-qm', 'test: delete entire feature capsule']);
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const r = f.run(clone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_MODIFIED/);
});

test('F12: issue-delivery draft on a custom head branch can become ready only with matching local HEAD', () => {
  const impact = '<!-- loopx-impact: {"level":"R1","issue":99,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-99.test.js"],"rollback":"revert"} -->';

  const clone = fresh('S1', 's0-f12-custom-ready-ok-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  f.git(clone, ['checkout', '-qb', 'bugfix/payment']);
  const head = f.git(clone, ['rev-parse', 'HEAD']);
  const okSnap = setupPrSnapshot(clone, {
    headRefName: 'bugfix/payment',
    headRefOid: head,
    body: `issue delivery body\n\n${impact}`,
    isDraft: true,
  });
  const crossArg = f.run(clone, ['pr', 'ready', '77', '--feature', world.feature]);
  assert.notEqual(crossArg.status, 0, `${crossArg.stdout}\n${crossArg.stderr}`);
  assert.match(`${crossArg.stdout}\n${crossArg.stderr}`, /跨模式冲突|issue-delivery/);
  assert.equal(fs.existsSync(okSnap.readyFile), false, 'feature parameter conflict must not flip issue PR to Ready');

  const ready = f.run(clone, ['pr', 'ready', '77']);
  assert.equal(ready.status, 0, `${ready.stdout}\n${ready.stderr}`);
  assert.equal(fs.existsSync(okSnap.readyFile), true, 'matching custom-branch issue draft should become ready');

  const clone2 = fresh('S1', 's0-f12-custom-ready-mismatch-');
  f.commitFile(clone2, 'lib/paths.js', 'module.exports = {};\n');
  f.git(clone2, ['checkout', '-qb', 'bugfix/payment']);
  const badSnap = setupPrSnapshot(clone2, {
    headRefName: 'bugfix/payment',
    headRefOid: 'd'.repeat(40),
    body: `issue delivery body\n\n${impact}`,
    isDraft: true,
  });
  const mismatch = f.run(clone2, ['pr', 'ready', '77']);
  assert.notEqual(mismatch.status, 0, `${mismatch.stdout}\n${mismatch.stderr}`);
  assert.match(`${mismatch.stdout}\n${mismatch.stderr}`, /HEAD 不一致|headRefOid/);
  assert.equal(fs.existsSync(badSnap.readyFile), false, 'HEAD mismatch must stay fail-closed');

  const clone3 = fresh('S1', 's0-f12-custom-ready-cross-mode-');
  f.commitFile(clone3, 'lib/paths.js', 'module.exports = {};\n');
  const head3 = f.git(clone3, ['rev-parse', 'HEAD']);
  const crossSnap = setupPrSnapshot(clone3, {
    headRefName: 'bugfix/payment',
    headRefOid: head3,
    body: `issue delivery body\n\n${impact}`,
    isDraft: true,
  });
  const cross = f.run(clone3, ['pr', 'ready', '77']);
  assert.notEqual(cross.status, 0, `${cross.stdout}\n${cross.stderr}`);
  assert.match(`${cross.stdout}\n${cross.stderr}`, /跨模式冲突|issue-delivery/);
  assert.equal(fs.existsSync(crossSnap.readyFile), false, 'feature checkout must stay cross-mode rejected');
});

test('F13: pre-review detects a deleted capsule from origin/HEAD default branch (origin/trunk, no main/master, no local freeze)', () => {
  const clone = fresh('S1', 's0-f13-origin-head-trunk-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  const trunkOriginDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f13-trunk-origin-'));
  dirs.push(trunkOriginDir);
  const trunkBare = path.join(trunkOriginDir, 'origin.git');
  fs.cpSync(world.bare, trunkBare, { recursive: true });
  f.git(trunkBare, ['branch', '-m', 'main', 'trunk']);
  f.git(trunkBare, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  f.git(clone, ['remote', 'set-url', 'origin', trunkBare]);
  f.git(clone, ['branch', '-m', 'main', 'trunk']);
  f.git(clone, ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  f.git(clone, ['remote', 'set-head', 'origin', 'trunk']);
  for (const ref of ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']) {
    try { f.git(clone, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  fs.rmSync(path.join(clone, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  assert.equal(f.git(clone, ['symbolic-ref', 'refs/remotes/origin/HEAD']), 'refs/remotes/origin/trunk');
  assert.equal(binding.isFeatureCapsuleApplicable({ repoRoot: clone, feature: world.feature }), true);

  fs.rmSync(path.join(clone, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(clone, ['add', '-A']);
  f.git(clone, ['commit', '-qm', 'test: delete capsule without local freeze record']);
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const r = f.run(clone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_UNVERIFIED|SLICE_ANCHOR_MODIFIED/);
});

test('F14: invalid explicit or branch-derived feature identity fails closed before no-capsule skip', () => {
  const clone = fresh('S1', 's0-f14-invalid-feature-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  for (const bad of ['demo/', '../demo']) {
    const r = f.run(clone, ['pre-review', '--l0-only', '--json', '--feature', bad, '--goal-id', world.goal]);
    assert.notEqual(r.status, 0, `${bad}: ${r.stdout}\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /FEATURE_IDENTITY_INVALID|非法 feature/);
  }
  const fromBranch = preReview.runWriteScopeGuard(clone, {
    feature: '', branch: 'feature/../S1', changedFiles: ['lib/paths.js'],
  });
  assert.equal(fromBranch.ok, false, JSON.stringify(fromBranch));
  assert.match(fromBranch.violations.join('\n'), /FEATURE_IDENTITY_INVALID|非法 feature/);
});

test('F15: mismatched explicit/prMeta feature signals fail closed with SLICE_IDENTITY_CONFLICT without skipping branch-feature guards', () => {
  const clone = fresh('S1', 's0-f15-feature-conflict-');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const r = f.run(clone, ['pre-review', '--l0-only', '--json', '--feature', 'unrelated-feature', '--goal-id', world.goal]);
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_IDENTITY_CONFLICT/);

  const metaConflict = preReview.runWriteScopeGuard(clone, {
    feature: '', branch: `feature/${world.feature}/S1`, prMeta: { feature: 'unrelated-feature' }, changedFiles: [],
  });
  assert.equal(metaConflict.ok, false, JSON.stringify(metaConflict));
  assert.match(metaConflict.violations.join('\n'), /SLICE_IDENTITY_CONFLICT/);

  const tampered = fresh('S1', 's0-f15-conflict-branch-guard-');
  f.commitFile(tampered, 'lib/paths.js', 'module.exports = {};\n');
  f.write(tampered, `specs/features/${world.feature}/slices/S1-contract.md`, '# tampered S1 anchor\n');
  f.git(tampered, ['add', '-A']);
  f.git(tampered, ['commit', '-qm', 'test: tamper own anchor while passing unrelated feature']);
  f.makeMocks(tampered, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const tamperedRun = f.run(tampered, ['pre-review', '--l0-only', '--json', '--feature', 'unrelated-feature', '--goal-id', world.goal]);
  assert.notEqual(tamperedRun.status, 0, `${tamperedRun.stdout}\n${tamperedRun.stderr}`);
  assert.match(`${tamperedRun.stdout}\n${tamperedRun.stderr}`, /SLICE_IDENTITY_CONFLICT/);
  assert.match(`${tamperedRun.stdout}\n${tamperedRun.stderr}`, /SLICE_ANCHOR_MODIFIED/);
});

test('F16: cross-feature branch cannot modify or delete another strict opt-in feature capsule while legacy features stay compatible', () => {
  for (const [label, mutate] of [
    ['modify', (clone) => f.write(clone, `specs/features/${world.feature}/slices/S6-contract.md`, '# cross-feature tamper\n')],
    ['delete', (clone) => fs.rmSync(path.join(clone, `specs/features/${world.feature}/slices/S2-contract.md`))],
  ]) {
    const clone = fresh('S1', `s0-f16-cross-${label}-`);
    f.git(clone, ['checkout', '-qb', 'feature/unrelated-other/S1']);
    f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
    mutate(clone);
    f.git(clone, ['add', '-A']);
    f.git(clone, ['commit', '-qm', `test: cross-feature ${label}`]);
    f.makeMocks(clone, {
      feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
    });
    const r = f.run(clone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
    assert.notEqual(r.status, 0, `${label}: ${r.stdout}\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_MODIFIED/, label);
  }

  const legacy = f.makeBaseRepo('s0-f16-legacy-');
  dirs.push(legacy.dir);
  f.writeProtectedFiles(legacy.dir, 'billing', { marker: null, scopes: '`lib/billing-a/**`' });
  f.git(legacy.dir, ['add', '-A']);
  f.git(legacy.dir, ['commit', '-qm', 'docs: legacy billing capsule']);
  f.git(legacy.dir, ['push', '-q', 'origin', 'main']);
  const legacyGuard = preReview.runWriteScopeGuard(legacy.dir, {
    feature: 'unrelated-other', branch: 'feature/unrelated-other/S1',
    changedFiles: ['specs/features/billing/04-contract.md'], baseBranch: 'main',
  });
  assert.equal(legacyGuard.ok, true, JSON.stringify(legacyGuard));
});

test('F17: candidate branch cannot impersonate trusted baseline via --base or origin/HEAD; default branches and zero-commit new branches still pass', () => {
  const branchName = `feature/${world.feature}/S1`;

  // Attack 1: --base <own candidate branch> while deleting the whole capsule
  // and writing an allowed path. Without baseline validation the diff is empty
  // and the guard has no applicable feature, returning exit 0.
  const explicitAttack = fresh('S1', 's0-f17-explicit-base-');
  f.commitFile(explicitAttack, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(explicitAttack, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(explicitAttack, ['add', '-A']);
  f.git(explicitAttack, ['commit', '-qm', 'test: delete capsule under self base']);
  fs.rmSync(path.join(explicitAttack, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.makeMocks(explicitAttack, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const explicitRun = f.run(explicitAttack, ['pre-review', '--l0-only', '--json', '--base', branchName, '--goal-id', world.goal]);
  assert.notEqual(explicitRun.status, 0, `${explicitRun.stdout}\n${explicitRun.stderr}`);
  assert.match(`${explicitRun.stdout}\n${explicitRun.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  const explicitJson = JSON.parse(explicitRun.stdout);
  assert.equal(explicitJson.ok, false);
  assert.equal(explicitJson.l0['write-scope-guard'].ok, false);

  for (const baseBranch of [branchName, `origin/${branchName}`, `refs/heads/${branchName}`]) {
    const sel = binding.resolveScopeContract({
      repoRoot: explicitAttack, feature: world.feature, branch: branchName,
      baseBranch, cliSlice: 'S1', cliRole: 'slice',
    });
    assert.equal(sel.ok, false, `${baseBranch}: ${JSON.stringify(sel)}`);
    assert.equal(sel.code, 'SLICE_ANCHOR_UNVERIFIED', `${baseBranch}: ${JSON.stringify(sel)}`);
  }
  // Even a trusted freeze claim must not override baseline branch validation.
  const selClaim = binding.resolveScopeContract({
    repoRoot: explicitAttack, feature: world.feature, branch: branchName,
    baseBranch: branchName, cliSlice: 'S1', cliRole: 'slice',
    approvedBaseRevision: world.P, frozenAnchorDigests: world.digests,
  });
  assert.equal(selClaim.ok, false, JSON.stringify(selClaim));
  assert.equal(selClaim.code, 'SLICE_ANCHOR_UNVERIFIED');

  // Attack 2: local origin/HEAD symbolic ref points at the candidate branch.
  const headAttack = fresh('S1', 's0-f17-origin-head-');
  f.commitFile(headAttack, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(headAttack, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(headAttack, ['add', '-A']);
  f.git(headAttack, ['commit', '-qm', 'test: delete capsule under candidate origin/HEAD']);
  fs.rmSync(path.join(headAttack, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(headAttack, ['update-ref', `refs/remotes/origin/${branchName}`, 'HEAD']);
  f.git(headAttack, ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branchName}`]);
  f.makeMocks(headAttack, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const headRun = f.run(headAttack, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.notEqual(headRun.status, 0, `${headRun.stdout}\n${headRun.stderr}`);
  assert.match(`${headRun.stdout}\n${headRun.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  const headJson = JSON.parse(headRun.stdout);
  assert.equal(headJson.ok, false);
  assert.equal(headJson.l0['write-scope-guard'].ok, false);
  const selHead = binding.resolveScopeContract({
    repoRoot: headAttack, feature: world.feature, branch: branchName, cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(selHead.ok, false, JSON.stringify(selHead));
  assert.equal(selHead.code, 'SLICE_ANCHOR_UNVERIFIED');

  // A custom branch may not use itself as its own trusted baseline either.
  const customAttack = fresh('S1', 's0-f17-custom-self-');
  f.git(customAttack, ['checkout', '-qb', 'candidate-custom']);
  const selCustom = binding.resolveScopeContract({
    repoRoot: customAttack, feature: world.feature, branch: 'candidate-custom',
    baseBranch: 'candidate-custom', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(selCustom.ok, false, JSON.stringify(selCustom));
  assert.equal(selCustom.code, 'SLICE_ANCHOR_UNVERIFIED');

  // Positive: a freshly cut branch with 0 commits ahead of main, normal default
  // baselines (main/master/develop), and explicit --base main still pass.
  const okClone = fresh('S1', 's0-f17-default-ok-');
  f.makeMocks(okClone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  for (const baseBranch of [undefined, 'main', 'origin/main']) {
    const r = binding.resolveScopeContract({
      repoRoot: okClone, feature: world.feature, branch: branchName,
      baseBranch, cliSlice: 'S1', cliRole: 'slice',
      approvedBaseRevision: world.P, frozenAnchorDigests: world.digests,
    });
    assert.equal(r.ok, true, `${baseBranch || '(default)'}: ${JSON.stringify(r)}`);
    assert.equal(r.strictScope, true);
  }
  const preOk = f.run(okClone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.equal(preOk.status, 0, `${preOk.stdout}\n${preOk.stderr}`);
  const preOkJson = JSON.parse(preOk.stdout);
  assert.equal(preOkJson.ok, true, JSON.stringify(preOkJson.violations));
  assert.equal(preOkJson.l0['write-scope-guard'].ok, true);
});

test('F18: implicit root-commit SHA fallback without --base is not rejected as a candidate baseline; explicit SHA --base still fails closed', () => {
  const repo = f.makeBaseRepo('s0-f18-implicit-root-fallback-');
  dirs.push(repo.dir);
  f.git(repo.dir, ['remote', 'remove', 'origin']);
  for (const ref of ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/remotes/origin/HEAD']) {
    try { f.git(repo.dir, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  f.git(repo.dir, ['branch', '-m', 'main', 'feature/x']);
  const fallbackRef = preReview.resolveBaseRef(repo.dir);
  assert.match(fallbackRef, /^[0-9a-f]{40}$/, `expected implicit root SHA fallback, got ${fallbackRef}`);
  assert.equal(f.git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/x');

  const ctx = { projectRoot: repo.dir, out: () => {}, errt: () => {} };
  const direct = preReview.runPreReviewCheck(ctx, { quiet: true, enforceL1: false, branch: 'feature/x' });
  assert.equal(direct.ok, true, JSON.stringify(direct.violations));
  assert.equal(direct.l0['write-scope-guard'].ok, true, JSON.stringify(direct.l0['write-scope-guard']));

  const implicit = f.run(repo.dir, ['pre-review', '--l0-only', '--json']);
  assert.equal(implicit.status, 0, `${implicit.stdout}\n${implicit.stderr}`);
  const implicitJson = JSON.parse(implicit.stdout);
  assert.equal(implicitJson.ok, true, JSON.stringify(implicitJson.violations));
  assert.equal(implicitJson.l0['write-scope-guard'].ok, true);
  assert.doesNotMatch(`${implicit.stdout}\n${implicit.stderr}`, /SLICE_ANCHOR_UNVERIFIED|不可信基线/);

  // Explicit --base <40-hex SHA> remains an untrusted baseline assertion and fails closed.
  const explicitSha = f.run(repo.dir, ['pre-review', '--l0-only', '--json', '--base', fallbackRef]);
  assert.notEqual(explicitSha.status, 0, `${explicitSha.stdout}\n${explicitSha.stderr}`);
  assert.match(`${explicitSha.stdout}\n${explicitSha.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  const explicitJson = JSON.parse(explicitSha.stdout);
  assert.equal(explicitJson.l0['write-scope-guard'].ok, false);
});

test('F19: local alias branch or locally forged origin/HEAD cannot impersonate a trusted baseline', () => {
  const branchName = `feature/${world.feature}/S1`;

  // Scenario A: candidate makes a local alias baseline-temp at candidate HEAD
  // (after deleting capsule and local freeze) and passes --base baseline-temp.
  // The local alias has no matching remote branch on origin => fail closed.
  const aliasClone = fresh('S1', 's0-f19-local-alias-');
  f.commitFile(aliasClone, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(aliasClone, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(aliasClone, ['add', '-A']);
  f.git(aliasClone, ['commit', '-qm', 'test: delete capsule behind local alias baseline']);
  fs.rmSync(path.join(aliasClone, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(aliasClone, ['branch', 'baseline-temp', 'HEAD']);
  f.makeMocks(aliasClone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const aliasRun = f.run(aliasClone, [
    'pre-review', '--l0-only', '--json', '--goal-id', world.goal, '--base', 'baseline-temp',
  ]);
  assert.notEqual(aliasRun.status, 0, `${aliasRun.stdout}\n${aliasRun.stderr}`);
  assert.match(`${aliasRun.stdout}\n${aliasRun.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  const aliasJson = JSON.parse(aliasRun.stdout);
  assert.equal(aliasJson.ok, false);
  assert.equal(aliasJson.l0['write-scope-guard'].ok, false);
  const aliasSel = binding.resolveScopeContract({
    repoRoot: aliasClone, feature: world.feature, branch: branchName,
    baseBranch: 'baseline-temp', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(aliasSel.ok, false, JSON.stringify(aliasSel));
  assert.equal(aliasSel.code, 'SLICE_ANCHOR_UNVERIFIED');

  // Scenario B: candidate forges local refs/remotes/origin/release/baseline and
  // points local symbolic origin/HEAD at it, all at candidate HEAD. Provenance
  // must be verified against the real origin default branch => fail closed.
  const headClone = fresh('S1', 's0-f19-forged-origin-head-');
  f.commitFile(headClone, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(headClone, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(headClone, ['add', '-A']);
  f.git(headClone, ['commit', '-qm', 'test: delete capsule behind forged origin/HEAD']);
  fs.rmSync(path.join(headClone, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(headClone, ['update-ref', 'refs/remotes/origin/release/baseline', 'HEAD']);
  f.git(headClone, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release/baseline']);
  f.makeMocks(headClone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const headRun = f.run(headClone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.notEqual(headRun.status, 0, `${headRun.stdout}\n${headRun.stderr}`);
  assert.match(`${headRun.stdout}\n${headRun.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  const headJson = JSON.parse(headRun.stdout);
  assert.equal(headJson.ok, false);
  assert.equal(headJson.l0['write-scope-guard'].ok, false);
  const headSel = binding.resolveScopeContract({
    repoRoot: headClone, feature: world.feature, branch: branchName, cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(headSel.ok, false, JSON.stringify(headSel));
  assert.equal(headSel.code, 'SLICE_ANCHOR_UNVERIFIED');
});

test('F20: trunk default-branch repo resolves cmdPr default base instead of hardcoded main', () => {
  const clone = fresh('S1', 's0-f20-trunk-default-');
  const trunkOriginDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f20-trunk-origin-'));
  dirs.push(trunkOriginDir);
  const trunkBare = path.join(trunkOriginDir, 'origin.git');
  fs.cpSync(world.bare, trunkBare, { recursive: true });
  f.git(trunkBare, ['branch', '-m', 'main', 'trunk']);
  f.git(trunkBare, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  f.git(clone, ['remote', 'set-url', 'origin', trunkBare]);
  f.git(clone, ['branch', '-m', 'main', 'trunk']);
  f.git(clone, ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  f.git(clone, ['remote', 'set-head', 'origin', 'trunk']);
  for (const ref of ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']) {
    try { f.git(clone, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  assert.equal(f.git(clone, ['symbolic-ref', 'refs/remotes/origin/HEAD']), 'refs/remotes/origin/trunk');
  assert.equal(preReview.resolveBaseRef(clone), 'origin/HEAD');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = { trunk: true };\n');
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });

  const pre = f.run(clone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal]);
  assert.equal(pre.status, 0, `${pre.stdout}\n${pre.stderr}`);
  const preJson = JSON.parse(pre.stdout);
  assert.equal(preJson.ok, true, JSON.stringify(preJson.violations));
  assert.equal(preJson.l0['write-scope-guard'].ok, true);
  const preExplicitTrunk = f.run(clone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, '--base', 'trunk']);
  assert.equal(preExplicitTrunk.status, 0, `${preExplicitTrunk.stdout}\n${preExplicitTrunk.stderr}`);

  const pr = f.run(clone, [
    'pr', 'create', world.feature, '--slice', 'S1', '--role', 'slice',
    '--covers-ac', 'AC-S1-ANCHOR', '--write-scope', 'lib/paths.js',
  ]);
  assert.equal(pr.status, 0, `${pr.stdout}\n${pr.stderr}`);
  assert.match(pr.stdout, /PR 创建成功/);
  assert.doesNotMatch(`${pr.stdout}\n${pr.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
});

test('F21: pushed alias branches and offline baseline moves cannot impersonate a trusted baseline', () => {
  const branchName = `feature/${world.feature}/S1`;

  // Scenario 1: local alias branch is even pushed to the real origin, but it is
  // neither the authenticated remote default branch nor a trusted PR base.
  const pushed = fresh('S1', 's0-f21-pushed-alias-');
  const originDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f21-pushed-origin-'));
  dirs.push(originDir);
  const pushedBare = path.join(originDir, 'origin.git');
  fs.cpSync(world.bare, pushedBare, { recursive: true });
  f.git(pushed, ['remote', 'set-url', 'origin', pushedBare]);
  f.commitFile(pushed, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(pushed, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(pushed, ['add', '-A']);
  f.git(pushed, ['commit', '-qm', 'test: delete capsule before pushed alias']);
  fs.rmSync(path.join(pushed, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(pushed, ['branch', 'baseline-temp', 'HEAD']);
  f.git(pushed, ['push', '-q', 'origin', 'baseline-temp']);
  assert.equal(f.git(pushedBare, ['rev-parse', 'refs/heads/baseline-temp']), f.git(pushed, ['rev-parse', 'HEAD']));
  f.makeMocks(pushed, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const pushedRun = f.run(pushed, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, '--base', 'baseline-temp']);
  assert.notEqual(pushedRun.status, 0, `${pushedRun.stdout}\n${pushedRun.stderr}`);
  assert.match(`${pushedRun.stdout}\n${pushedRun.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  const pushedJson = JSON.parse(pushedRun.stdout);
  assert.equal(pushedJson.l0['write-scope-guard'].ok, false);
  const pushedSel = binding.resolveScopeContract({
    repoRoot: pushed, feature: world.feature, branch: branchName,
    baseBranch: 'baseline-temp', cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(pushedSel.ok, false, JSON.stringify(pushedSel));
  assert.equal(pushedSel.code, 'SLICE_ANCHOR_UNVERIFIED');

  // Scenario 2a: offline repo without origin rejects any non-default --base alias.
  const offlineAlias = fresh('S1', 's0-f21-offline-alias-');
  f.git(offlineAlias, ['remote', 'remove', 'origin']);
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
    try { f.git(offlineAlias, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  f.commitFile(offlineAlias, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(offlineAlias, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(offlineAlias, ['add', '-A']);
  f.git(offlineAlias, ['commit', '-qm', 'test: delete capsule behind offline alias']);
  fs.rmSync(path.join(offlineAlias, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(offlineAlias, ['branch', 'alias-base', 'HEAD']);
  f.makeMocks(offlineAlias, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const aliasRun = f.run(offlineAlias, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, '--base', 'alias-base']);
  assert.notEqual(aliasRun.status, 0, `${aliasRun.stdout}\n${aliasRun.stderr}`);
  assert.match(`${aliasRun.stdout}\n${aliasRun.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
  assert.equal(JSON.parse(aliasRun.stdout).l0['write-scope-guard'].ok, false);

  // Scenario 2b: offline repo where local main is moved onto the capsule-deleting
  // candidate HEAD; history proves the capsule existed, so it must not be
  // misclassified as "no applicable capsule" and skipped.
  const offlineMain = fresh('S1', 's0-f21-offline-main-');
  f.git(offlineMain, ['remote', 'remove', 'origin']);
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
    try { f.git(offlineMain, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  f.commitFile(offlineMain, 'lib/paths.js', 'module.exports = {};\n');
  fs.rmSync(path.join(offlineMain, 'specs', 'features', world.feature), { recursive: true, force: true });
  f.git(offlineMain, ['add', '-A']);
  f.git(offlineMain, ['commit', '-qm', 'test: delete capsule then move main']);
  fs.rmSync(path.join(offlineMain, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(offlineMain, ['branch', '-f', 'main', 'HEAD']);
  f.makeMocks(offlineMain, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  for (const extra of [[], ['--base', 'main']]) {
    const r = f.run(offlineMain, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, ...extra]);
    assert.notEqual(r.status, 0, `${extra.join(' ') || '(default)'}: ${r.stdout}\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_UNVERIFIED|SLICE_ANCHOR_MODIFIED/);
    assert.equal(JSON.parse(r.stdout).l0['write-scope-guard'].ok, false);
  }

  // Positive: explicit --base main on a normal repo still matches the
  // authenticated origin/HEAD default branch.
  const okClone = fresh('S1', 's0-f21-origin-default-ok-');
  f.makeMocks(okClone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  const okRun = f.run(okClone, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, '--base', 'main']);
  assert.equal(okRun.status, 0, `${okRun.stdout}\n${okRun.stderr}`);
  const okJson = JSON.parse(okRun.stdout);
  assert.equal(okJson.ok, true, JSON.stringify(okJson.violations));
  assert.equal(okJson.l0['write-scope-guard'].ok, true);

  // Trusted PR snapshot baseRefName is accepted only when explicitly supplied
  // as prBaseRef; the same pushed non-default branch alone is still rejected.
  const prBaseClone = fresh('S1', 's0-f21-pr-base-');
  const prBaseOriginDir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-f21-pr-base-origin-'));
  dirs.push(prBaseOriginDir);
  const prBaseBare = path.join(prBaseOriginDir, 'origin.git');
  fs.cpSync(world.bare, prBaseBare, { recursive: true });
  f.git(prBaseClone, ['remote', 'set-url', 'origin', prBaseBare]);
  f.git(prBaseClone, ['branch', 'release/fake', 'HEAD']);
  f.git(prBaseClone, ['push', '-q', 'origin', 'release/fake']);
  const selNoPrBase = binding.resolveScopeContract({
    repoRoot: prBaseClone, feature: world.feature, branch: branchName,
    baseBranch: 'release/fake', cliSlice: 'S1', cliRole: 'slice',
    approvedBaseRevision: world.P, frozenAnchorDigests: world.digests,
  });
  assert.equal(selNoPrBase.ok, false, JSON.stringify(selNoPrBase));
  assert.equal(selNoPrBase.code, 'SLICE_ANCHOR_UNVERIFIED');
  const selTrustedPrBase = binding.resolveScopeContract({
    repoRoot: prBaseClone, feature: world.feature, branch: branchName,
    baseBranch: 'release/fake', prBaseRef: 'release/fake', cliSlice: 'S1', cliRole: 'slice',
    approvedBaseRevision: world.P, frozenAnchorDigests: world.digests,
  });
  assert.equal(selTrustedPrBase.ok, true, JSON.stringify(selTrustedPrBase));
});

test('F22: offline strict repo with deleted 04-contract.md and README decoy cannot downgrade to legacy_main', () => {
  const offline = fresh('S1', 's0-f22-offline-readme-decoy-');
  f.git(offline, ['remote', 'remove', 'origin']);
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
    try { f.git(offline, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  f.commitFile(offline, 'lib/paths.js', 'module.exports = {};\n');
  const featureDir = path.join(offline, 'specs', 'features', world.feature);
  fs.rmSync(featureDir, { recursive: true, force: true });
  f.write(offline, `specs/features/${world.feature}/README.md`, '# decoy feature directory\n');
  f.git(offline, ['add', '-A']);
  f.git(offline, ['commit', '-qm', 'test: delete contract but keep README decoy']);
  fs.rmSync(path.join(offline, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(offline, ['branch', '-f', 'main', 'HEAD']);
  f.makeMocks(offline, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  for (const extra of [[], ['--base', 'main']]) {
    const r = f.run(offline, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, ...extra]);
    assert.notEqual(r.status, 0, `${extra.join(' ') || '(default)'}: ${r.stdout}\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_UNVERIFIED|SLICE_ANCHOR_MODIFIED/);
    assert.equal(JSON.parse(r.stdout).l0['write-scope-guard'].ok, false);
  }
});

test('F23: offline strict repo with replaced marker-less contract cannot downgrade to legacy_main', () => {
  const offline = fresh('S1', 's0-f23-offline-rewritten-contract-');
  f.git(offline, ['remote', 'remove', 'origin']);
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
    try { f.git(offline, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  const featureDir = path.join(offline, 'specs', 'features', world.feature);
  fs.rmSync(featureDir, { recursive: true, force: true });
  f.write(offline, `specs/features/${world.feature}/04-contract.md`, f.mainContract(world.feature, {
    marker: '', goal: world.goal, scopes: '`lib/paths.js`',
  }));
  f.git(offline, ['add', '-A']);
  f.git(offline, ['commit', '-qm', 'test: delete strict capsule and recreate markerless contract']);
  fs.rmSync(path.join(offline, '.loopx/state', `gate1-freeze-${world.feature}.json`), { force: true });
  f.git(offline, ['branch', '-f', 'main', 'HEAD']);
  f.commitFile(offline, 'lib/paths.js', 'module.exports = { rewritten: true };\n', 'feat: modify candidate path');
  f.makeMocks(offline, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
  });
  for (const extra of [[], ['--base', 'main']]) {
    const r = f.run(offline, ['pre-review', '--l0-only', '--json', '--goal-id', world.goal, ...extra]);
    assert.notEqual(r.status, 0, `${extra.join(' ') || '(default)'}: ${r.stdout}\n${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /SLICE_ANCHOR_UNVERIFIED/);
    assert.equal(JSON.parse(r.stdout).l0['write-scope-guard'].ok, false);
  }

  // Truly legacy feature never opted in with a strict marker stays legacy offline.
  const legacy = f.makeBaseRepo('s0-f23-offline-legacy-');
  dirs.push(legacy.dir);
  f.write(legacy.dir, 'specs/features/billing/04-contract.md', f.mainContract('billing', {
    marker: '', goal: 'billing-goal', scopes: '`lib/billing/**`',
  }));
  f.git(legacy.dir, ['add', '-A']);
  f.git(legacy.dir, ['commit', '-qm', 'docs: legacy billing capsule']);
  f.makeBranch(legacy.dir, 'feature/billing/S1');
  f.git(legacy.dir, ['remote', 'remove', 'origin']);
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
    try { f.git(legacy.dir, ['update-ref', '-d', ref]); } catch (_) { /* already absent */ }
  }
  const legacySel = binding.resolveScopeContract({
    repoRoot: legacy.dir, feature: 'billing', branch: 'feature/billing/S1',
    cliSlice: 'S1', cliRole: 'slice',
  });
  assert.equal(legacySel.ok, true, JSON.stringify(legacySel));
  assert.equal(legacySel.source, 'legacy_main');
  assert.equal(legacySel.strictScope, false);
});
