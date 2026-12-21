'use strict';
/**
 * S0 live wiring regressions across pr.js / pre-review-check.js / todo.js /
 * check.js / review.js, plus strict S3 scope matrix and legacy billing smoke.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const f = require('./fixture.js');
const binding = require('../../../../lib/contract-binding.js');
const rg = require('../../../../lib/review-governance.js');

const dirs = [];
const world = f.makeStrictWorld({ prefix: 's0-live-world-' });
after(() => {
  f.cleanup(world.dir);
  for (const d of dirs) f.cleanup(d);
});

function fresh(branchSeg, opts = {}) {
  const clone = f.cloneFresh(world, { prefix: opts.prefix || 's0-live-' });
  dirs.push(clone);
  if (branchSeg) f.makeBranch(clone, `feature/${world.feature}/${branchSeg}`);
  const capturePrBody = path.join(clone, '.loopx/pr-body.md');
  f.makeMocks(clone, {
    feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P,
    capturePrBody,
    todoScopes: opts.todoScopes,
  });
  return { clone, capturePrBody };
}

function preReview(clone, extra = []) {
  const r = f.run(clone, ['pre-review', '--l0-only', '--json', ...extra]);
  let json = null;
  try { json = JSON.parse(r.stdout); } catch (_) { /* leave null */ }
  return { r, json };
}

test('strict S1: live pr create --write-scope lib/paths.js accepted from frozen S1 anchor; meta contract_sha stays main contract SHA', () => {
  const { clone, capturePrBody } = fresh('S1');
  f.commitFile(clone, 'lib/paths.js', 'module.exports = { paths: true };\n');
  const r = f.run(clone, [
    'pr', 'create', world.feature, '--slice', 'S1', '--role', 'slice',
    '--covers-ac', 'AC-S1-ANCHOR', '--write-scope', 'lib/paths.js',
  ]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /PR 创建成功/);
  const body = fs.readFileSync(capturePrBody, 'utf8');
  const metaMatch = body.match(/<!-- loopx-meta: (\{.*?\}) -->/);
  assert.ok(metaMatch, body);
  const meta = JSON.parse(metaMatch[1]);
  assert.equal(meta.contract_sha, world.contractSha);
  assert.equal(meta.slice_id, 'S1');
  assert.equal(meta.pr_role, 'slice');
  const topic = rg.parseTopicMarker(body);
  assert.equal(topic.schema_version, 'loopx_topic_v2');
  assert.equal(topic.slice_id, 'S1');
  assert.deepEqual(topic.write_scopes, ['lib/paths.js']);
  // Frozen ref was fetched from origin and points at P.
  assert.equal(f.git(clone, ['rev-parse', world.primaryRef]), world.P);
  // Main contract token set never includes implementation paths.
  const mainScopes = require('../../../../lib/contract-spec.js').extractAllowedWriteScopes(world.contract).scopes;
  assert.ok(mainScopes.length > 0);
  assert.ok(mainScopes.every((s) => !s.startsWith('lib/')), JSON.stringify(mainScopes));
});

test('strict S1: cross-slice lib/adapters/loopx.js and lib/polyfills/** rejected by pre-review and pr create', () => {
  const { clone } = fresh('S1');
  f.write(clone, 'lib/adapters/loopx.js', 'module.exports = {};\n');
  f.write(clone, 'lib/polyfills/verify-tree/index.js', 'module.exports = {};\n');
  f.git(clone, ['add', '-A']);
  f.git(clone, ['commit', '-qm', 'feat: cross-slice change']);
  const pr = preReview(clone);
  assert.equal(pr.r.status, 1, `${pr.r.stdout}\n${pr.r.stderr}`);
  assert.equal(pr.json.ok, false);
  const violations = pr.json.violations.join('\n');
  assert.match(violations, /严格切片锚点/);
  assert.match(violations, /lib\/adapters\/loopx\.js/);
  assert.match(violations, /lib\/polyfills\/verify-tree\/index\.js/);
  assert.deepEqual(pr.json.l0['write-scope-guard'].ok, false);

  const create = f.run(clone, [
    'pr', 'create', world.feature, '--slice', 'S1', '--role', 'slice',
    '--covers-ac', 'AC-S1-ANCHOR', '--write-scope', 'lib/adapters/loopx.js',
  ]);
  assert.notEqual(create.status, 0);
  assert.match(`${create.stdout}\n${create.stderr}`, /严格切片锚点|Allowed Write Scope|跨/);
  const check = f.run(clone, ['check', world.feature]);
  assert.notEqual(check.status, 0);
  assert.match(`${check.stdout}\n${check.stderr}`, /严格切片锚点|越出|写范围/);
});

test('strict main/spec_anchor/full: implementation path rejected by pr create --write-scope and pre-review', () => {
  // pr create --role spec_anchor / full on a non-slice branch has main frozen scopes only.
  for (const role of ['spec_anchor', 'full']) {
    const { clone } = fresh('phase0-contract-capsule', { prefix: `s0-main-${role}-` });
    const r = f.run(clone, ['pr', 'create', world.feature, '--role', role, '--write-scope', 'lib/paths.js']);
    assert.equal(r.status, 2, `${role}: ${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /Allowed Write Scope/);
    assert.match(r.stderr, /lib\/paths\.js/);
  }
  // pre-review on feature/<feature> (default spec_anchor) with implementation path change.
  const { clone } = fresh('', { prefix: 's0-main-pre-' });
  f.makeBranch(clone, `feature/${world.feature}`);
  f.commitFile(clone, 'lib/paths.js', 'module.exports = {};\n');
  const pr = preReview(clone);
  assert.equal(pr.r.status, 1, `${pr.r.stdout}\n${pr.r.stderr}`);
  assert.match(pr.json.violations.join('\n'), /严格切片锚点.*lib\/paths\.js/);
  // Explicit --role full still selects frozen main contract and rejects implementation path.
  const prFull = preReview(clone, ['--role', 'full']);
  assert.equal(prFull.r.status, 1, `${prFull.r.stdout}\n${prFull.r.stderr}`);
  assert.match(prFull.json.violations.join('\n'), /严格切片锚点.*lib\/paths\.js/);
  // zero-width guard: selector confirms main contract for spec_anchor/full
  const selSpec = binding.resolveScopeContract({ repoRoot: clone, feature: world.feature, branch: `feature/${world.feature}`, approvedBaseRevision: world.P, frozenAnchorDigests: world.digests, cliRole: 'spec_anchor' });
  assert.equal(selSpec.contractPath, `specs/features/${world.feature}/04-contract.md`);
  assert.equal(selSpec.source, 'frozen_main');
});

test('strict S4/S5 branches select their own frozen anchors (not main)', () => {
  for (const [seg, rel] of [['S4', 'lib/review/s4-live.js'], ['S5', 'lib/workflows/gate-cache.js']]) {
    const { clone } = fresh(seg, { prefix: `s0-${seg}-` });
    f.commitFile(clone, rel, seg === 'S4' ? 'module.exports = {};\n' : "'use strict';\nmodule.exports = { ok: true };\n");
    const sel = binding.resolveLiveBinding({ repoRoot: clone, feature: world.feature, branch: `feature/${world.feature}/${seg}`, goalId: world.goal });
    assert.equal(sel.selection.ok, true, JSON.stringify(sel.selection));
    assert.equal(sel.selection.contractPath, `specs/features/${world.feature}/slices/${seg}-contract.md`);
    assert.equal(sel.selection.source, 'frozen_anchor');
    const pr = preReview(clone);
    assert.equal(pr.r.status, 0, `${seg}: ${pr.r.stdout}\n${pr.r.stderr}`);
    assert.equal(pr.json.l0['write-scope-guard'].ok, true);
  }
});

test('strict S3: legal own tokens pass pre-review; modifying 04/05/PRD/Design/ADR/S6/own anchor all exit 1', () => {
  const legal = fresh('S3', { prefix: 's0-s3-legal-' });
  f.write(legal.clone, 'lib/write-scope-guard.js', "'use strict';\nmodule.exports = { ok: true };\n");
  f.write(legal.clone, 'slimming-baseline.json', '{"modules":{}}\n');
  f.git(legal.clone, ['add', '-A']);
  f.git(legal.clone, ['commit', '-qm', 'feat(s3): legal own tokens']);
  const legalPr = preReview(legal.clone);
  assert.equal(legalPr.r.status, 0, `${legalPr.r.stdout}\n${legalPr.r.stderr}`);
  assert.equal(legalPr.json.ok, true);
  assert.equal(legalPr.json.l0['write-scope-guard'].ok, true);

  const cases = [
    ['04-contract', `specs/features/${world.feature}/04-contract.md`, '\n- S3 edit\n', 'SLICE_ANCHOR_MODIFIED'],
    ['05-evidence', `specs/features/${world.feature}/05-evidence.md`, '\n- S3 edit\n', 'strict-scope'],
    ['prd', 'docs/prd/loopx-workflow.md', '# PRD edit\n', 'strict-scope'],
    ['design', 'docs/design/loopx-workflow-design.md', '# Design edit\n', 'strict-scope'],
    ['adr', 'docs/adr/ADR-0038-thin-shell-capability-adapter.md', '# ADR edit\n', 'strict-scope'],
    ['S6-anchor', `specs/features/${world.feature}/slices/S6-contract.md`, '\n- S3 edit\n', 'SLICE_ANCHOR_MODIFIED'],
    ['own-S3-anchor', `specs/features/${world.feature}/slices/S3-contract.md`, '\n- **Allowed Write Scope**: `docs/**`\n', 'SLICE_ANCHOR_MODIFIED'],
  ];
  for (const [label, rel, suffix, expect] of cases) {
    const { clone } = fresh('S3', { prefix: `s0-s3-${label}-` });
    const abs = path.join(clone, rel);
    if (fs.existsSync(abs)) fs.appendFileSync(abs, suffix);
    else f.write(clone, rel, suffix);
    f.git(clone, ['add', '-A']);
    f.git(clone, ['commit', '-qm', `test: modify ${label}`]);
    const pr = preReview(clone);
    assert.equal(pr.r.status, 1, `${label}: ${pr.r.stdout}\n${pr.r.stderr}`);
    assert.equal(pr.json.ok, false, label);
    const text = pr.json.violations.join('\n');
    if (expect === 'SLICE_ANCHOR_MODIFIED') {
      assert.match(text, /SLICE_ANCHOR_MODIFIED/, `${label}: ${text}`);
      // Anchor/capsule edits do not change the main contract SHA when testing own/S6 anchors,
      // yet are still rejected by content/digest lock.
      if (label !== '04-contract') {
        assert.equal(f.sha256(fs.readFileSync(path.join(clone, `specs/features/${world.feature}/04-contract.md`))), world.contractSha, label);
      }
    } else {
      assert.match(text, /严格切片锚点/, `${label}: ${text}`);
    }
  }
});

test('strict S1: modifying own anchor / adding a slice anchor fails with SLICE_ANCHOR_MODIFIED even when contract_sha unchanged', () => {
  const { clone } = fresh('S1', { prefix: 's0-s1-anchor-lock-' });
  f.write(clone, 'lib/paths.js', 'module.exports = {};\n');
  f.write(clone, `specs/features/${world.feature}/slices/S1-contract.md`, '# widened own anchor\n\n- **Allowed Write Scope**: `docs/**`\n');
  f.write(clone, `specs/features/${world.feature}/slices/S1-extra-contract.md`, '# new anchor\n');
  f.git(clone, ['add', '-A']);
  f.git(clone, ['commit', '-qm', 'test: touch own and new anchors']);
  // Main contract file was not modified => same contract_sha as Gate1 freeze.
  assert.equal(f.sha256(fs.readFileSync(path.join(clone, `specs/features/${world.feature}/04-contract.md`))), world.contractSha);
  const pr = preReview(clone);
  assert.equal(pr.r.status, 1, `${pr.r.stdout}\n${pr.r.stderr}`);
  const text = pr.json.violations.join('\n');
  assert.match(text, /SLICE_ANCHOR_MODIFIED/);
  assert.match(text, /S1-contract\.md/);
  assert.match(text, /S1-extra-contract\.md/);

  const create = f.run(clone, [
    'pr', 'create', world.feature, '--slice', 'S1', '--role', 'slice',
    '--covers-ac', 'AC-S1-ANCHOR', '--write-scope', 'lib/paths.js',
  ]);
  assert.notEqual(create.status, 0);
  assert.match(`${create.stdout}\n${create.stderr}`, /SLICE_ANCHOR_MODIFIED/);
});

test('strict S1: todo claim/done uses LoopX required_write_scopes + claim baseline (no main-contract false reject; cross-scope rejected)', () => {
  const ok = fresh('S1', { prefix: 's0-todo-ok-' });
  f.makeMocks(ok.clone, { feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P });
  // Claim before committing the S1 increment so baseline is main S.
  const claim = f.run(ok.clone, ['todo', 'claim', 'todo_s1', '--goal-id', world.goal]);
  assert.equal(claim.status, 0, `${claim.stdout}\n${claim.stderr}`);
  f.commitFile(ok.clone, 'lib/paths.js', 'module.exports = {};\n');
  const done = f.run(ok.clone, ['todo', 'done', 'todo_s1', '--goal-id', world.goal]);
  assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`);
  assert.match(done.stdout, /Todo 已完成/);
  // Main contract would reject lib/paths.js, proving todo path did not consult main contract scopes.
  const mainScopes = require('../../../../lib/contract-spec.js').extractAllowedWriteScopes(world.contract).scopes;
  assert.ok(!mainScopes.includes('lib/paths.js'));

  // Cross-scope increment: required_write_scopes is S1-only but commit touches lib/adapters/loopx.js.
  const bad = fresh('S1', { prefix: 's0-todo-bad-' });
  f.makeMocks(bad.clone, { feature: world.feature, goal: world.goal, contractSha: world.contractSha, specCommit: world.P });
  const claim2 = f.run(bad.clone, ['todo', 'claim', 'todo_s1', '--goal-id', world.goal]);
  assert.equal(claim2.status, 0, `${claim2.stdout}\n${claim2.stderr}`);
  f.commitFile(bad.clone, 'lib/adapters/loopx.js', 'module.exports = {};\n');
  const done2 = f.run(bad.clone, ['todo', 'done', 'todo_s1', '--goal-id', world.goal]);
  assert.notEqual(done2.status, 0);
  assert.match(`${done2.stdout}\n${done2.stderr}`, /required_write_scopes|越界/);
});

test('check: S1 scope guard selects frozen S1 anchor; S3 legal tokens pass full check with mocks', () => {
  const s1 = fresh('S1', { prefix: 's0-check-s1-' });
  f.commitFile(s1.clone, 'lib/paths.js', 'module.exports = {};\n');
  const r = f.run(s1.clone, ['check', world.feature, '--write-scope', 'lib/paths.js']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /写范围核验通过（contract_allowed_write_scope; frozen_anchor）/);
  assert.match(r.stdout, /Gate1 授权记录核验通过/);

  const s3 = fresh('S3', { prefix: 's0-check-s3-' });
  f.write(s3.clone, 'lib/write-scope-guard.js', "'use strict';\nmodule.exports = {};\n");
  f.write(s3.clone, 'slimming-baseline.json', '{"modules":{}}\n');
  f.git(s3.clone, ['add', '-A']);
  f.git(s3.clone, ['commit', '-qm', 'feat(s3): legal check']);
  const r3 = f.run(s3.clone, ['check', world.feature]);
  assert.equal(r3.status, 0, `${r3.stdout}\n${r3.stderr}`);
  assert.match(r3.stdout, /写范围核验通过（contract_allowed_write_scope; frozen_anchor）/);
});

test('legacy billing without marker: pr create --slice slice-b succeeds via main contract and has no strict requirement', () => {
  const { dir } = f.makeBaseRepo('s0-legacy-live-');
  dirs.push(dir);
  const feature = 'billing';
  const goal = 'billing-goal';
  const scopes = '`lib/billing-a/**`, `lib/billing-b/**`';
  f.writeProtectedFiles(dir, feature, { marker: null, scopes });
  const contract = f.mainContract(feature, { marker: null, scopes })
    .replace('| AC-1 | strict selector 校验冻结摘要 |', '| AC-1 | billing-a ok |\n| AC-2 | billing-b ok |');
  f.write(dir, `specs/features/${feature}/04-contract.md`, contract);
  f.git(dir, ['add', '-A']);
  f.git(dir, ['commit', '-qm', 'docs: legacy spec capsule']);
  f.git(dir, ['push', '-q', 'origin', 'main']);
  const contractSha = f.sha256(fs.readFileSync(path.join(dir, `specs/features/${feature}/04-contract.md`)));
  f.writeRegistry(dir, feature, contractSha, { goal });
  f.makeBranch(dir, `feature/${feature}/slice-b`);
  f.commitFile(dir, 'lib/billing-b/index.js', 'module.exports = { b: true };\n');
  const capture = path.join(dir, '.loopx/pr-body.md');
  f.makeMocks(dir, { feature, goal, contractSha, specCommit: f.git(dir, ['rev-parse', 'HEAD']), capturePrBody: capture });
  const live = binding.resolveLiveBinding({ repoRoot: dir, feature, branch: `feature/${feature}/slice-b`, cliSlice: 'slice-b', cliRole: 'slice' });
  assert.equal(live.selection.ok, true, JSON.stringify(live.selection));
  assert.equal(live.selection.source, 'legacy_main');
  assert.equal(live.selection.strictScope, false);
  assert.equal(live.selection.contractPath, `specs/features/${feature}/04-contract.md`);
  // Arbitrary slice IDs (not S0–S6) remain valid in legacy mode.
  const r = f.run(dir, [
    'pr', 'create', 'billing', '--slice', 'slice-b', '--role', 'slice',
    '--covers-ac', 'AC-2', '--write-scope', 'lib/billing-b/**',
  ]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const body = fs.readFileSync(capture, 'utf8');
  const topic = rg.parseTopicMarker(body);
  assert.equal(topic.slice_id, 'slice-b');
  assert.equal(topic.contract_sha, contractSha);
  assert.deepEqual(topic.write_scopes, ['lib/billing-b/**']);
  assert.match(body, /"contract_sha":"[0-9a-f]{64}"/);
  assert.match(body, /"slice_id":"slice-b"/);
});

test('review.js pre-review wiring forwards PR head branch, loopx-meta slice/role, goal and registry', async () => {
  const review = require('../../../../lib/workflows/review.js');
  const preReview = require('../../../../lib/workflows/pre-review-check.js');
  const HEAD = 'c'.repeat(40);
  const meta = { feature: world.feature, goal_id: world.goal, slice_id: 'S3', pr_role: 'slice' };
  let captured = null;
  const ctx = {
    projectRoot: '/tmp/s0-review', registryPath: '/tmp/s0-review/.loopx/registry.json', env: {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'owner/repo' }),
      getPrSnapshot: () => ({
        ok: true,
        pr: {
          headRefOid: HEAD,
          headRefName: `feature/${world.feature}/S3`,
          isDraft: false,
          baseRefName: 'main',
          body: `PR body\n\n<!-- loopx-meta: ${JSON.stringify(meta)} -->`,
          files: [{ path: 'lib/write-scope-guard.js' }],
          comments: [],
        },
      }),
      tryExec: () => ({ ok: false, status: 1, stdout: '', stderr: 'offline' }),
    },
    git: (args) => (args[0] === 'rev-parse' && args[1] === 'HEAD'
      ? { status: 0, stdout: `${HEAD}\n`, stderr: '' }
      : { status: 1, stdout: '', stderr: '' }),
    featureFromBranch: () => world.feature,
    out: () => {}, errt: () => {},
    loopxRun: () => ({ status: 0, stdout: '{}', stderr: '' }),
    runNodeModule: () => { throw new Error('must not reach model review after pre-review rejects'); },
  };
  const original = preReview.runPreReviewCheck;
  preReview.runPreReviewCheck = (c, opts) => {
    captured = opts;
    return { ok: false, violations: ['stub-violation'] };
  };
  try {
    await assert.rejects(() => review.cmdReview(ctx, ['42']), /预审准入未通过/);
  } finally {
    preReview.runPreReviewCheck = original;
  }
  assert.ok(captured, 'pre-review must be called');
  assert.equal(captured.branch, `feature/${world.feature}/S3`);
  assert.deepEqual(captured.prMeta, meta);
  assert.equal(captured.goalId, world.goal);
  assert.equal(captured.registryPath, '/tmp/s0-review/.loopx/registry.json');
  assert.equal(captured.feature, world.feature);
});
