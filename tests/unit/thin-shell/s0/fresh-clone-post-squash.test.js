'use strict';
/**
 * S0 mandatory fresh-clone post-squash regression:
 * P is the Spec Anchor PR HEAD, published to the persistent freeze ref before
 * squash; main receives a new squash commit S and the PR branch is deleted;
 * a fresh `git clone --no-local` of main has no P object. The selector must
 * fetch + verify P through the deterministic ref/tag and all live commands
 * (pr create --write-scope / pre-review --l0-only --json / todo claim+done /
 * check) must pass with scope coming only from P's frozen tree.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const f = require('./fixture.js');
const binding = require('../../../../lib/contract-binding.js');
const rg = require('../../../../lib/review-governance.js');

const dirs = [];
after(() => { for (const d of dirs) f.cleanup(d); });
function track(...paths) { for (const p of paths) dirs.push(p); }

function assertNoUnverified(text, label) {
  assert.doesNotMatch(text, /SLICE_ANCHOR_UNVERIFIED/, `${label}: ${text}`);
}

test('fresh clone post-squash (primary ref): P absent, selector fetches/verifies P, all live commands pass', () => {
  const w = f.makeStrictWorld({ prefix: 's0-fresh-primary-' });
  const c = f.cloneFresh(w, { prefix: 's0-fresh-primary-clone-' });
  track(w.dir, c);

  // 1) Clone really lacks P and the deleted PR branch; default main is squash S.
  assert.equal(f.git(c, ['rev-parse', 'main']), w.S);
  assert.notEqual(w.S, w.P);
  assert.notEqual(f.gitStatus(c, ['cat-file', '-e', `${w.P}^{commit}`]).status, 0, 'fresh clone must not have P object');
  assert.ok(!f.git(c, ['rev-list', 'main']).split('\n').includes(w.P), 'P must not be in main history');
  assert.equal(f.gitStatus(c, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${w.specBranch}`]).status !== 0, true);
  assert.equal(f.git(w.bare, ['for-each-ref', '--format=%(refname)', `refs/heads/${w.specBranch}`]), '');

  // 2) Selector: fetch+verify P via deterministic persistent ref from origin.
  const live = binding.resolveLiveBinding({
    repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal,
  });
  assert.equal(live.selection.ok, true, JSON.stringify(live.selection));
  assert.equal(live.selection.source, 'frozen_anchor');
  assert.equal(live.selection.strictScope, true);
  assert.equal(live.selection.contractPath, `specs/features/${w.feature}/slices/S1-contract.md`);
  assert.equal(live.selection.approvedBaseRevision, w.P);
  assert.equal(live.selection.anchorDigest, w.digests[live.selection.contractPath]);
  // Local primary ref was materialized with exactly P; origin still advertises P.
  assert.equal(f.git(c, ['rev-parse', w.primaryRef]), w.P);
  assert.match(f.git(c, ['ls-remote', 'origin', w.primaryRef]), new RegExp(`^${w.P}\\s`));
  // Selected scope text equals frozen P bytes (not worktree/S).
  const frozenS1 = f.git(c, ['show', `${w.P}:specs/features/${w.feature}/slices/S1-contract.md`]);
  assert.equal(binding.readScopeContractText(c, w.feature, live.selection).trim(), frozenS1.trim());
  for (const id of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    const r = binding.resolveScopeContract({
      repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/${id}`,
      approvedBaseRevision: w.P, frozenAnchorDigests: w.digests,
    });
    assert.equal(r.ok, true, `${id}: ${JSON.stringify(r)}`);
    assert.equal(r.contractPath, `specs/features/${w.feature}/slices/${id}-contract.md`);
    assert.equal(r.anchorDigest, w.digests[r.contractPath]);
  }
  const mainSel = binding.resolveScopeContract({
    repoRoot: c, feature: w.feature, branch: `feature/${w.feature}`, cliRole: 'spec_anchor',
    approvedBaseRevision: w.P, frozenAnchorDigests: w.digests,
  });
  assert.equal(mainSel.ok, true, JSON.stringify(mainSel));
  assert.equal(mainSel.source, 'frozen_main');
  assert.equal(mainSel.anchorDigest, w.digests[`specs/features/${w.feature}/04-contract.md`]);

  // 3) Live branch S1: claim before commit so baseline is main S; then commit allowed scope.
  f.makeBranch(c, `feature/${w.feature}/S1`);
  const capture = path.join(c, '.loopx/pr-body.md');
  f.makeMocks(c, { feature: w.feature, goal: w.goal, contractSha: w.contractSha, specCommit: w.P, capturePrBody: capture });
  const claim = f.run(c, ['todo', 'claim', 'todo_s1', '--goal-id', w.goal]);
  assert.equal(claim.status, 0, `${claim.stdout}\n${claim.stderr}`);
  f.write(c, 'lib/paths.js', 'module.exports = { paths: true };\n');
  f.write(c, 'tests/unit/thin-shell/s1/unit.test.js', "'use strict';\n");
  f.git(c, ['add', '-A']);
  f.git(c, ['commit', '-qm', 'feat(s1): paths']);

  const pre = f.run(c, ['pre-review', '--l0-only', '--json']);
  assert.equal(pre.status, 0, `${pre.stdout}\n${pre.stderr}`);
  const preJson = JSON.parse(pre.stdout);
  assert.equal(preJson.ok, true, JSON.stringify(preJson.violations));
  assert.equal(preJson.l0['write-scope-guard'].ok, true);
  assertNoUnverified(pre.stdout + pre.stderr, 'pre-review');

  const create = f.run(c, [
    'pr', 'create', w.feature, '--slice', 'S1', '--role', 'slice',
    '--covers-ac', 'AC-S1-ANCHOR', '--write-scope', 'lib/paths.js',
  ]);
  assert.equal(create.status, 0, `${create.stdout}\n${create.stderr}`);
  assertNoUnverified(create.stdout + create.stderr, 'pr create');
  const body = fs.readFileSync(capture, 'utf8');
  const meta = JSON.parse(body.match(/<!-- loopx-meta: (\{.*?\}) -->/)[1]);
  assert.equal(meta.contract_sha, w.contractSha);
  assert.equal(meta.slice_id, 'S1');
  assert.equal(rg.parseTopicMarker(body).slice_id, 'S1');
  assert.equal(f.git(c, ['rev-parse', w.primaryRef]), w.P);

  const done = f.run(c, ['todo', 'done', 'todo_s1', '--goal-id', w.goal]);
  assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`);
  assertNoUnverified(done.stdout + done.stderr, 'todo done');

  const check = f.run(c, ['check', w.feature]);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
  assert.match(check.stdout, /写范围核验通过（contract_allowed_write_scope; frozen_anchor）/);
  assert.match(check.stdout, /Gate1 授权记录核验通过/);
  assertNoUnverified(check.stdout + check.stderr, 'check');
  assert.equal(f.git(c, ['rev-parse', w.primaryRef]), w.P);
});

test('fresh clone post-squash (annotated tag fallback): fetch+verify annotated tag peeled to P and live pre-review passes', () => {
  const w = f.makeStrictWorld({ prefix: 's0-fresh-tag-', persist: 'tag' });
  const c = f.cloneFresh(w, { prefix: 's0-fresh-tag-clone-' });
  track(w.dir, c);
  // Remove any locally auto-followed tag to force selector fetch fallback from origin.
  f.gitStatus(c, ['tag', '-d', w.tagName]);
  f.gitStatus(c, ['update-ref', '-d', `refs/tags/${w.tagName}`]);
  assert.notEqual(f.gitStatus(c, ['rev-parse', '--verify', '--quiet', `refs/tags/${w.tagName}`]).status, 0);
  assert.equal(f.git(w.bare, ['for-each-ref', '--format=%(refname)', `refs/tags/${w.tagName}`]), `refs/tags/${w.tagName}`);

  f.makeBranch(c, `feature/${w.feature}/S1`);
  f.commitFile(c, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(c, { feature: w.feature, goal: w.goal, contractSha: w.contractSha, specCommit: w.P });
  const live = binding.resolveLiveBinding({ repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal });
  assert.equal(live.selection.ok, true, JSON.stringify(live.selection));
  assert.equal(live.selection.source, 'frozen_anchor');
  assert.equal(live.selection.anchorDigest, w.digests[live.selection.contractPath]);
  assert.equal(f.git(c, ['cat-file', '-t', `refs/tags/${w.tagName}`]), 'tag');
  assert.equal(f.git(c, ['rev-parse', `refs/tags/${w.tagName}^{commit}`]), w.P);
  const pr = f.run(c, ['pre-review', '--l0-only', '--json']);
  assert.equal(pr.status, 0, `${pr.stdout}\n${pr.stderr}`);
  assertNoUnverified(pr.stdout + pr.stderr, 'tag pre-review');
  assert.equal(JSON.parse(pr.stdout).l0['write-scope-guard'].ok, true);
});

test('fresh clone negative: unpresisted P (PR branch locally/remote reachable but no persistent ref) => SLICE_ANCHOR_UNVERIFIED live', () => {
  const w = f.makeStrictWorld({ prefix: 's0-fresh-unpersisted-', persist: 'none' });
  // Keep a PR branch on the bare remote pointing at P: selector still must not use it.
  f.git(w.dir, ['push', '-q', 'origin', `${w.P}:refs/heads/${w.specBranch}`]);
  const c = f.cloneFresh(w, { prefix: 's0-fresh-unpersisted-clone-' });
  track(w.dir, c);
  f.makeBranch(c, `feature/${w.feature}/S1`);
  f.commitFile(c, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(c, { feature: w.feature, goal: w.goal, contractSha: w.contractSha, specCommit: w.P });
  const live = binding.resolveLiveBinding({ repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal });
  assert.equal(live.selection.ok, false, JSON.stringify(live.selection));
  assert.equal(live.selection.code, 'SLICE_ANCHOR_UNVERIFIED');
  const pr = f.run(c, ['pre-review', '--l0-only', '--json']);
  assert.equal(pr.status, 1, `${pr.stdout}\n${pr.stderr}`);
  assert.match(pr.stdout + pr.stderr, /SLICE_ANCHOR_UNVERIFIED/);
  const create = f.run(c, ['pr', 'create', w.feature, '--slice', 'S1', '--role', 'slice', '--covers-ac', 'AC-S1-ANCHOR', '--write-scope', 'lib/paths.js']);
  assert.notEqual(create.status, 0);
  assert.match(create.stdout + create.stderr, /SLICE_ANCHOR_UNVERIFIED/);
});

test('fresh clone negative: missing ref, wrong ref pointer, unreachable object/fetch failure, tampered digest => SLICE_ANCHOR_UNVERIFIED', () => {
  // (a) persistent ref deleted from remote => missing ref.
  const missing = f.makeStrictWorld({ prefix: 's0-fresh-missing-ref-' });
  const cm = f.cloneFresh(missing, { prefix: 's0-fresh-missing-ref-clone-' });
  track(missing.dir, cm);
  f.git(missing.bare, ['update-ref', '-d', missing.primaryRef]);
  assert.equal(f.git(missing.bare, ['for-each-ref', '--format=%(refname)', missing.primaryRef]), '');
  const rm = binding.resolveLiveBinding({ repoRoot: cm, feature: missing.feature, branch: `feature/${missing.feature}/S1`, goalId: missing.goal });
  assert.equal(rm.selection.ok, false, JSON.stringify(rm.selection));
  assert.equal(rm.selection.code, 'SLICE_ANCHOR_UNVERIFIED');
  f.makeBranch(cm, `feature/${missing.feature}/S1`);
  f.commitFile(cm, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(cm, { feature: missing.feature, goal: missing.goal, contractSha: missing.contractSha, specCommit: missing.P });
  const prm = f.run(cm, ['pre-review', '--l0-only', '--json']);
  assert.equal(prm.status, 1);
  assert.match(prm.stdout + prm.stderr, /SLICE_ANCHOR_UNVERIFIED/);

  // (b) persistent ref points to a different commit (S) => fail.
  const wrong = f.makeStrictWorld({ prefix: 's0-fresh-wrong-ref-' });
  const cw = f.cloneFresh(wrong, { prefix: 's0-fresh-wrong-ref-clone-' });
  track(wrong.dir, cw);
  f.git(wrong.dir, ['push', '-q', '-f', 'origin', `${wrong.S}:${wrong.primaryRef}`]);
  const rw = binding.resolveLiveBinding({ repoRoot: cw, feature: wrong.feature, branch: `feature/${wrong.feature}/S1`, goalId: wrong.goal });
  assert.equal(rw.selection.ok, false, JSON.stringify(rw.selection));
  assert.equal(rw.selection.code, 'SLICE_ANCHOR_UNVERIFIED');

  // (c) ref advertised but commit object unreachable / fetch fails => fail closed.
  const unreachable = f.makeStrictWorld({ prefix: 's0-fresh-unreachable-' , persist: 'none' });
  const cu = f.cloneFresh(unreachable, { prefix: 's0-fresh-unreachable-clone-' });
  track(unreachable.dir, cu);
  // P was never pushed to the bare remote; write the ref file directly so
  // ls-remote advertises P while the object is absent from the remote object db.
  f.write(unreachable.bare, `${unreachable.primaryRef}`, `${unreachable.P}\n`);
  const ru = binding.resolveLiveBinding({ repoRoot: cu, feature: unreachable.feature, branch: `feature/${unreachable.feature}/S1`, goalId: unreachable.goal });
  assert.equal(ru.selection.ok, false, JSON.stringify(ru.selection));
  assert.equal(ru.selection.code, 'SLICE_ANCHOR_UNVERIFIED');

  // (d) origin fetch unreachable/broken => fail closed.
  const broken = f.makeStrictWorld({ prefix: 's0-fresh-fetch-fail-', persist: 'none' });
  const cb = f.cloneFresh(broken, { prefix: 's0-fresh-fetch-fail-clone-' });
  track(broken.dir, cb);
  f.git(cb, ['remote', 'set-url', 'origin', path.join(broken.dir, 'does-not-exist.git')]);
  const rb = binding.resolveLiveBinding({ repoRoot: cb, feature: broken.feature, branch: `feature/${broken.feature}/S1`, goalId: broken.goal });
  assert.equal(rb.selection.ok, false, JSON.stringify(rb.selection));
  assert.equal(rb.selection.code, 'SLICE_ANCHOR_UNVERIFIED');

  // (e) frozenAnchorDigests tampered in trusted freeze record => fail.
  const tampered = f.makeStrictWorld({ prefix: 's0-fresh-digest-' });
  const ct = f.cloneFresh(tampered, { prefix: 's0-fresh-digest-clone-' });
  track(tampered.dir, ct);
  const badDigests = { ...tampered.digests, [`specs/features/${tampered.feature}/slices/S1-contract.md`]: '0'.repeat(64) };
  f.writeFreezeRecord(ct, tampered.feature, tampered.P, badDigests);
  const rt = binding.resolveLiveBinding({ repoRoot: ct, feature: tampered.feature, branch: `feature/${tampered.feature}/S1`, goalId: tampered.goal });
  assert.equal(rt.selection.ok, false, JSON.stringify(rt.selection));
  assert.equal(rt.selection.code, 'SLICE_ANCHOR_UNVERIFIED');
  f.makeBranch(ct, `feature/${tampered.feature}/S1`);
  f.commitFile(ct, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(ct, { feature: tampered.feature, goal: tampered.goal, contractSha: tampered.contractSha, specCommit: tampered.P });
  const prt = f.run(ct, ['pre-review', '--l0-only', '--json']);
  assert.equal(prt.status, 1);
  assert.match(prt.stdout + prt.stderr, /SLICE_ANCHOR_UNVERIFIED/);
});

test('fresh clone: tampered working tree/S never replaces frozen P tree scope (selector still reads P; lock catches modified S)', () => {
  const w = f.makeStrictWorld({ prefix: 's0-fresh-scope-source-' });
  const c = f.cloneFresh(w, { prefix: 's0-fresh-scope-source-clone-' });
  track(w.dir, c);
  // Tamper worktree copy of S1 anchor to widen scope; selector must still return P digest and P text.
  const rel = `specs/features/${w.feature}/slices/S1-contract.md`;
  const originalBytes = fs.readFileSync(path.join(c, rel), 'utf8');
  f.write(c, rel, '# widened worktree anchor\n\n- **Allowed Write Scope**: `lib/adapters/**`\n');
  const sel = binding.resolveScopeContract({
    repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`,
    approvedBaseRevision: w.P, frozenAnchorDigests: w.digests,
  });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  assert.equal(sel.anchorDigest, w.digests[rel]);
  assert.match(binding.readScopeContractText(c, w.feature, sel), /lib\/paths\.js/);
  assert.doesNotMatch(binding.readScopeContractText(c, w.feature, sel), /lib\/adapters\/\*\*/);
  // Lock detects working tree tampering against frozen P (content/digest, not ancestry).
  const lock = binding.checkFrozenAnchorImmutability({ repoRoot: c, feature: w.feature, approvedBaseRevision: w.P, frozenAnchorDigests: w.digests });
  assert.equal(lock.ok, false, JSON.stringify(lock));
  assert.equal(lock.code, 'SLICE_ANCHOR_MODIFIED');
  // Restore, then tamper commit S instead: fresh clone with modified S still reads P via selector,
  // and strict lock rejects S/worktree protected bytes as SLICE_ANCHOR_MODIFIED.
  fs.writeFileSync(path.join(c, rel), originalBytes);
  const w2 = f.makeStrictWorld({ prefix: 's0-fresh-tampered-S-' });
  f.write(w2.dir, `specs/features/${w2.feature}/slices/S1-contract.md`, '# tampered squash S\n\n- **Allowed Write Scope**: `lib/adapters/**`\n');
  f.git(w2.dir, ['add', '-A']);
  f.git(w2.dir, ['commit', '-qm', 'tamper S1 anchor in squash']);
  const S2 = f.git(w2.dir, ['rev-parse', 'HEAD']);
  f.git(w2.dir, ['push', '-q', '-f', 'origin', 'main']);
  const c2 = f.cloneFresh(w2, { prefix: 's0-fresh-tampered-S-clone-' });
  track(w2.dir, c2);
  assert.equal(f.git(c2, ['rev-parse', 'main']), S2);
  const sel2 = binding.resolveScopeContract({
    repoRoot: c2, feature: w2.feature, branch: `feature/${w2.feature}/S1`,
    approvedBaseRevision: w2.P, frozenAnchorDigests: w2.digests,
  });
  assert.equal(sel2.ok, true, JSON.stringify(sel2));
  assert.equal(sel2.anchorDigest, w2.digests[`specs/features/${w2.feature}/slices/S1-contract.md`]);
  assert.doesNotMatch(binding.readScopeContractText(c2, w2.feature, sel2), /lib\/adapters\/\*\*/);
  f.makeBranch(c2, `feature/${w2.feature}/S1`);
  f.commitFile(c2, 'lib/paths.js', 'module.exports = {};\n');
  f.makeMocks(c2, { feature: w2.feature, goal: w2.goal, contractSha: w2.contractSha, specCommit: w2.P });
  const pr = f.run(c2, ['pre-review', '--l0-only', '--json']);
  assert.equal(pr.status, 1, `${pr.stdout}\n${pr.stderr}`);
  assert.match(pr.stdout + pr.stderr, /SLICE_ANCHOR_MODIFIED/);
});

test('fresh clone Spec revision: new P2 + new persistent ref resolves new anchors while old P ref remains recoverable', () => {
  const w = f.makeStrictWorld({ prefix: 's0-fresh-revision-' });
  const c = f.cloneFresh(w, { prefix: 's0-fresh-revision-clone-' });
  track(w.dir, c);
  const oldLive = binding.resolveLiveBinding({ repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal });
  assert.equal(oldLive.selection.ok, true, JSON.stringify(oldLive.selection));
  const oldDigest = oldLive.selection.anchorDigest;

  // Create P2 spec revision on current main (contains S) and publish its new persistent ref.
  const newContract = w.contract.replace('AC-1 契约绑定可验证', 'AC-1 契约绑定可验证 v2') + '\n<!-- spec revision v2 -->\n';
  const newS1 = f.sliceContract(w.feature, 'S1') + '\n<!-- spec revision v2 -->\n';
  f.write(c, `specs/features/${w.feature}/04-contract.md`, newContract);
  f.write(c, `specs/features/${w.feature}/slices/S1-contract.md`, newS1);
  f.git(c, ['add', '-A']);
  f.git(c, ['commit', '-qm', 'docs: spec revision P2']);
  const P2 = f.git(c, ['rev-parse', 'HEAD']);
  const d2 = f.computeDigests(c, w.feature);
  const ref2 = `refs/loopx/contract-freezes/${w.feature}/${P2}`;
  f.git(c, ['push', '-q', 'origin', `${P2}:${ref2}`]);
  f.writeFreezeRecord(c, w.feature, P2, d2);

  const liveNew = binding.resolveLiveBinding({ repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal });
  assert.equal(liveNew.selection.ok, true, JSON.stringify(liveNew.selection));
  assert.equal(liveNew.selection.approvedBaseRevision, P2);
  assert.equal(liveNew.selection.anchorDigest, d2[`specs/features/${w.feature}/slices/S1-contract.md`]);
  assert.notEqual(liveNew.selection.anchorDigest, oldDigest);
  assert.equal(f.git(c, ['rev-parse', ref2]), P2);

  // Old persistent ref remains at P on origin and old metadata still recovers the old anchor.
  assert.equal(f.git(c, ['rev-parse', w.primaryRef]), w.P);
  const oldAgain = binding.resolveScopeContract({
    repoRoot: c, feature: w.feature, branch: `feature/${w.feature}/S1`,
    approvedBaseRevision: w.P, frozenAnchorDigests: w.digests,
  });
  assert.equal(oldAgain.ok, true, JSON.stringify(oldAgain));
  assert.equal(oldAgain.anchorDigest, oldDigest);
  assert.equal(oldAgain.approvedBaseRevision, w.P);
  // Current HEAD=P2 differs from old frozen P anchors => immutable lock fails.
  const lockOld = binding.checkFrozenAnchorImmutability({ repoRoot: c, feature: w.feature, approvedBaseRevision: w.P, frozenAnchorDigests: w.digests });
  assert.equal(lockOld.ok, false, JSON.stringify(lockOld));
  assert.equal(lockOld.code, 'SLICE_ANCHOR_MODIFIED');
});
