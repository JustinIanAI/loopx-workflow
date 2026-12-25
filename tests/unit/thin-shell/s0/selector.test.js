'use strict';
/**
 * S0: contract-binding selector, strict freeze verification, legacy fallback,
 * squash anchor immutability and Spec-revision recoverability matrix.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const binding = require('../../../../lib/contract-binding.js');
const f = require('./fixture.js');

const dirs = [];
after(() => {
  for (const d of dirs) f.cleanup(d);
});
function world(opts = {}) {
  const w = f.makeStrictWorld(opts);
  dirs.push(w.dir);
  return w;
}
function select(w, repoRoot, opts = {}) {
  return binding.resolveScopeContract({
    repoRoot,
    feature: w.feature,
    approvedBaseRevision: w.P,
    frozenAnchorDigests: w.digests,
    ...opts,
  });
}

test('strict selector: S0–S6 each select their own frozen slice anchor (unique scope contract)', () => {
  const w = world({ prefix: 's0-sel-slices-' });
  for (const id of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']) {
    const r = select(w, w.dir, { branch: `feature/${w.feature}/${id}` });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.contractPath, `specs/features/${w.feature}/slices/${id}-contract.md`);
    assert.equal(r.sliceId, id);
    assert.equal(r.prRole, 'slice');
    assert.equal(r.source, 'frozen_anchor');
    assert.equal(r.strictScope, true);
    assert.equal(r.approvedBaseRevision, w.P);
    assert.equal(r.anchorDigest, w.digests[r.contractPath]);
  }
  // S4/S5 verified independently through explicit flags as well.
  for (const id of ['S4', 'S5']) {
    const r = select(w, w.dir, { branch: `feature/${w.feature}/docs`, cliSlice: id, cliRole: 'slice' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.sliceId, id);
    assert.equal(r.source, 'frozen_anchor');
  }
});

test('strict selector: spec_anchor / full select the frozen main contract only', () => {
  const w = world({ prefix: 's0-sel-main-' });
  const mainRel = `specs/features/${w.feature}/04-contract.md`;
  for (const opts of [
    { branch: `feature/${w.feature}`, cliRole: 'spec_anchor' },
    { branch: `feature/${w.feature}/phase0-contract-capsule` },
    { branch: `feature/${w.feature}`, cliSlice: 'spec', cliRole: 'spec_anchor' },
    { branch: `feature/${w.feature}`, cliRole: 'full' },
  ]) {
    const r = select(w, w.dir, opts);
    assert.equal(r.ok, true, `${JSON.stringify(opts)} => ${JSON.stringify(r)}`);
    assert.equal(r.contractPath, mainRel);
    assert.equal(r.source, 'frozen_main');
    assert.equal(r.anchorDigest, w.digests[mainRel]);
    assert.equal(r.strictScope, true);
  }
  // Non-S0–S6 third branch segments (case-sensitive, including S7/s1/docs) are
  // not strict slice signals; without explicit slice they are spec_anchor.
  for (const seg of ['docs', 's1', 'S7']) {
    const docsBranch = select(w, w.dir, { branch: `feature/${w.feature}/${seg}` });
    assert.equal(docsBranch.ok, true, `${seg} => ${JSON.stringify(docsBranch)}`);
    assert.equal(docsBranch.prRole, 'spec_anchor');
    assert.equal(docsBranch.source, 'frozen_main');
  }
  // PR metadata carries slice_id / pr_role exactly like CLI flags.
  const meta = select(w, w.dir, { branch: `feature/${w.feature}`, prMeta: { slice_id: 'S2', pr_role: 'slice' } });
  assert.equal(meta.ok, true, JSON.stringify(meta));
  assert.equal(meta.sliceId, 'S2');
});

test('strict selector: identity, role, slice and feature conflicts fail closed', () => {
  const w = world({ prefix: 's0-sel-conflict-' });
  const cases = [
    [{ branch: `feature/${w.feature}/S1`, cliSlice: 'S2' }, 'SLICE_IDENTITY_CONFLICT'],
    [{ branch: `feature/${w.feature}/S1`, prMeta: { slice_id: 'S2' } }, 'SLICE_IDENTITY_CONFLICT'],
    [{ branch: `feature/${w.feature}`, cliRole: 'slice', prMeta: { pr_role: 'full' } }, 'SLICE_IDENTITY_CONFLICT'],
    [{ branch: 'feature/other-feature/S1' }, 'SLICE_IDENTITY_CONFLICT'],
    [{ branch: `feature/${w.feature}`, cliRole: 'spec_anchor', cliSlice: 'S1' }, 'SLICE_IDENTITY_CONFLICT'],
    [{ branch: `feature/${w.feature}`, cliRole: 'full', cliSlice: 'S1' }, 'SLICE_IDENTITY_CONFLICT'],
    [{ branch: `feature/${w.feature}`, cliRole: 'slice' }, 'SLICE_CONTRACT_UNRESOLVED'],
    [{ branch: `feature/${w.feature}`, cliSlice: 'S7', cliRole: 'slice' }, 'SLICE_CONTRACT_UNRESOLVED'],
    [{ branch: `feature/${w.feature}`, cliRole: 'reviewer' }, 'SLICE_CONTRACT_UNRESOLVED'],
    [{ branch: 'random', feature: '' }, 'SLICE_CONTRACT_UNRESOLVED'],
  ];
  for (const [opts, code] of cases) {
    const r = select(w, w.dir, opts);
    assert.equal(r.ok, false, `${JSON.stringify(opts)} should fail`);
    assert.equal(r.code, code, `${JSON.stringify(opts)} => ${JSON.stringify(r)}`);
  }
});

test('legacy (no marker): any slice/role resolves main contract without strict scope', () => {
  const w = world({ prefix: 's0-legacy-', marker: null, feature: 'billing-fixture' });
  // No freeze metadata: legacy path based on baseline main contract without marker.
  for (const opts of [
    { branch: 'feature/billing-fixture/slice-a', cliSlice: 'slice-a', cliRole: 'slice' },
    { branch: 'feature/billing-fixture/slice-b', cliSlice: 'slice-b', cliRole: 'slice' },
    { branch: 'feature/billing-fixture/slice-a' },
    { branch: 'feature/billing-fixture', cliRole: 'spec_anchor' },
    { branch: 'feature/billing-fixture', cliRole: 'full' },
    { branch: 'feature/billing-fixture', cliSlice: 'anything-goes', cliRole: 'slice' },
  ]) {
    const r = binding.resolveScopeContract({
      repoRoot: w.dir,
      feature: w.feature,
      approvedBaseRevision: null,
      frozenAnchorDigests: null,
      ...opts,
    });
    assert.equal(r.ok, true, `${JSON.stringify(opts)} => ${JSON.stringify(r)}`);
    assert.equal(r.contractPath, `specs/features/${w.feature}/04-contract.md`);
    assert.equal(r.source, 'legacy_main');
    assert.equal(r.strictScope, false);
    assert.equal(r.approvedBaseRevision, null);
    assert.equal(r.anchorDigest, null);
  }
});

test('selector baseline is read from committed main (not working tree or branch)', () => {
  const w = world({ prefix: 's0-baseline-' });
  f.makeBranch(w.dir, `feature/${w.feature}/S1`);
  // Mutating the working tree contract cannot flip strict mode off or alter selection.
  f.write(w.dir, `specs/features/${w.feature}/slices/S1-contract.md`, '# tampered working tree\n');
  const r = select(w, w.dir, { branch: `feature/${w.feature}/S1` });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.contractPath, `specs/features/${w.feature}/slices/S1-contract.md`);
  assert.equal(r.anchorDigest, w.digests[r.contractPath]);
  f.git(w.dir, ['checkout', '--', `specs/features/${w.feature}/slices/S1-contract.md`]);
  f.git(w.dir, ['checkout', '-q', 'main']);
});

test('freeze integrity: missing/malformed trusted claim, ref/tag failures and digest/marker tampering fail closed', () => {
  const w = world({ prefix: 's0-freeze-' });
  const baseOpts = { branch: `feature/${w.feature}/S1` };
  const cases = [
    ['empty claim', { ...baseOpts, approvedBaseRevision: null, frozenAnchorDigests: null }, null],
    ['non-40-hex P', { ...baseOpts, approvedBaseRevision: 'abc123' }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['uppercase P accepted? reject non-lowercase exact', { ...baseOpts, approvedBaseRevision: w.P.toUpperCase() }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['digests missing', { ...baseOpts, frozenAnchorDigests: null }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['digest not hex64', { ...baseOpts, frozenAnchorDigests: { ...w.digests, [`specs/features/${w.feature}/slices/S1-contract.md`]: 'zz' } }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['digest tampered', { ...baseOpts, frozenAnchorDigests: { ...w.digests, [`specs/features/${w.feature}/slices/S1-contract.md`]: '0'.repeat(64) } }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['digest key missing', { ...baseOpts, frozenAnchorDigests: Object.fromEntries(Object.entries(w.digests).filter(([k]) => !k.endsWith('S1-contract.md'))) }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['main digest tampered', { ...baseOpts, frozenAnchorDigests: { ...w.digests, [`specs/features/${w.feature}/04-contract.md`]: '1'.repeat(64) } }, 'SLICE_ANCHOR_UNVERIFIED'],
    ['other anchor missing from map', { ...baseOpts, frozenAnchorDigests: Object.fromEntries(Object.entries(w.digests).filter(([k]) => !k.endsWith('S6-contract.md'))) }, 'SLICE_ANCHOR_UNVERIFIED'],
  ];
  for (const [label, opts, code] of cases) {
    const r = binding.resolveScopeContract({ repoRoot: w.dir, feature: w.feature, ...opts });
    assert.equal(r.ok, false, label);
    if (code) assert.equal(r.code, code, `${label} => ${JSON.stringify(r)}`);
    else assert.ok(['SLICE_ANCHOR_UNVERIFIED', 'SLICE_CONTRACT_UNRESOLVED'].includes(r.code), `${label} => ${JSON.stringify(r)}`);
  }

  // Missing persistent ref (PR branch only / no ref) fails even though local/remote branch has P.
  for (const persist of ['none', 'branchOnly']) {
    const np = world({ prefix: `s0-freeze-${persist}-`, persist });
    const r = binding.resolveScopeContract({ repoRoot: np.dir, feature: np.feature, branch: `feature/${np.feature}/S1`, approvedBaseRevision: np.P, frozenAnchorDigests: np.digests });
    assert.equal(r.ok, false, persist);
    assert.equal(r.code, 'SLICE_ANCHOR_UNVERIFIED', `${persist} => ${JSON.stringify(r)}`);
  }

  // Persistent ref points at a different commit => fail.
  const wrong = world({ prefix: 's0-freeze-wrongref-' });
  f.git(wrong.dir, ['push', '-q', '-f', 'origin', `${wrong.S}:${wrong.primaryRef}`]);
  const rWrong = select(wrong, wrong.dir, baseOpts);
  assert.equal(rWrong.ok, false, JSON.stringify(rWrong));
  assert.equal(rWrong.code, 'SLICE_ANCHOR_UNVERIFIED');

  // Both local primary (valid) and local tag (wrong) => fail closed.
  const both = world({ prefix: 's0-freeze-both-' });
  f.git(both.dir, ['tag', '-a', '-m', 'wrong tag', both.tagName, both.S]);
  const rBoth = select(both, both.dir, baseOpts);
  assert.equal(rBoth.ok, false, JSON.stringify(rBoth));
  assert.equal(rBoth.code, 'SLICE_ANCHOR_UNVERIFIED');

  // Marker absent or not exact in P main contract => strict claim still fails closed.
  for (const [label, marker] of [['no marker', null], ['prefix marker', `  ${f.STRICT_MARKER}`], ['inline marker', `text ${f.STRICT_MARKER}`]]) {
    const mk = world({ prefix: 's0-freeze-marker-', marker });
    const r = binding.resolveScopeContract({ repoRoot: mk.dir, feature: mk.feature, branch: `feature/${mk.feature}/S1`, approvedBaseRevision: mk.P, frozenAnchorDigests: mk.digests });
    assert.equal(r.ok, false, label);
    assert.equal(r.code, 'SLICE_ANCHOR_UNVERIFIED', `${label} => ${JSON.stringify(r)}`);
  }
});

test('selected slice anchor missing => SLICE_CONTRACT_MISSING (never fallback); empty scope => SLICE_CONTRACT_INVALID', () => {
  const missing = world({ prefix: 's0-missing-anchor-', anchors: { S2: null } });
  const rMiss = select(missing, missing.dir, { branch: `feature/${missing.feature}/S2` });
  assert.equal(rMiss.ok, false, JSON.stringify(rMiss));
  assert.equal(rMiss.code, 'SLICE_CONTRACT_MISSING');
  assert.ok(!rMiss.contractPath, 'must not fall back to main contract');
  // Other anchors fail integrity because the frozen anchor set is incomplete.
  const rOther = select(missing, missing.dir, { branch: `feature/${missing.feature}/S1` });
  assert.equal(rOther.ok, false, JSON.stringify(rOther));
  assert.equal(rOther.code, 'SLICE_ANCHOR_UNVERIFIED');

  const empty = world({ prefix: 's0-empty-scope-', anchors: { S1: { scopes: '' } } });
  const e1 = select(empty, empty.dir, { branch: `feature/${empty.feature}/S1` });
  assert.equal(e1.ok, false, JSON.stringify(e1));
  assert.equal(e1.code, 'SLICE_CONTRACT_INVALID');

  const undeclared = world({ prefix: 's0-no-scope-', anchors: { S3: { scopes: null } } });
  const e2 = select(undeclared, undeclared.dir, { branch: `feature/${undeclared.feature}/S3` });
  assert.equal(e2.ok, false, JSON.stringify(e2));
  assert.equal(e2.code, 'SLICE_CONTRACT_INVALID');
});

test('fresh-clone persistent refs: primary ref and annotated tag fallback fetch/verify from trusted origin', () => {
  const primary = world({ prefix: 's0-ref-primary-' });
  const cp = f.cloneFresh(primary, { prefix: 's0-ref-primary-clone-' });
  dirs.push(cp);
  assert.notEqual(f.gitStatus(cp, ['cat-file', '-e', `${primary.P}^{commit}`]).status, 0, 'fresh clone must not contain P before fetch');
  const rp = binding.resolveScopeContract({ repoRoot: cp, feature: primary.feature, branch: `feature/${primary.feature}/S1`, approvedBaseRevision: primary.P, frozenAnchorDigests: primary.digests });
  assert.equal(rp.ok, true, JSON.stringify(rp));
  assert.equal(f.git(cp, ['rev-parse', primary.primaryRef]), primary.P);

  const tag = world({ prefix: 's0-ref-tag-', persist: 'tag' });
  const ct = f.cloneFresh(tag, { prefix: 's0-ref-tag-clone-' });
  dirs.push(ct);
  // Force the selector to take the fetch path even if clone auto-followed the tag.
  f.gitStatus(ct, ['tag', '-d', tag.tagName]);
  f.gitStatus(ct, ['update-ref', '-d', `refs/tags/${tag.tagName}`]);
  assert.notEqual(f.gitStatus(ct, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag.tagName}`]).status, 0);
  const rt = binding.resolveScopeContract({ repoRoot: ct, feature: tag.feature, branch: `feature/${tag.feature}/S5`, approvedBaseRevision: tag.P, frozenAnchorDigests: tag.digests });
  assert.equal(rt.ok, true, JSON.stringify(rt));
  assert.equal(rt.sliceId, 'S5');
  assert.equal(f.git(ct, ['cat-file', '-t', `refs/tags/${tag.tagName}`]), 'tag');
  assert.equal(f.git(ct, ['rev-parse', `${tag.tagName}^{commit}`]), tag.P);

  // Local tag unpushed to origin must fail closed when origin is reachable.
  const un = world({ prefix: 's0-ref-unpushed-', persist: 'none' });
  const cu = f.cloneFresh(un, { prefix: 's0-ref-unpushed-clone-' });
  dirs.push(cu);
  // Create local annotated tag while remote has none, and inject P into local object db via fetch of the PR branch.
  f.git(un.dir, ['tag', '-a', '-m', 'local only', un.tagName, un.P]);
  const rUn = binding.resolveScopeContract({ repoRoot: cu, feature: un.feature, branch: `feature/${un.feature}/S1`, approvedBaseRevision: un.P, frozenAnchorDigests: un.digests });
  assert.equal(rUn.ok, false, JSON.stringify(rUn));
  assert.equal(rUn.code, 'SLICE_ANCHOR_UNVERIFIED');
});

test('squash anchor immutability: any edit/add/delete under protected paths fails even when contract_sha is unchanged', () => {
  const w = world({ prefix: 's0-lock-' });
  const opts = { feature: w.feature, approvedBaseRevision: w.P, frozenAnchorDigests: w.digests };
  const clean = binding.checkFrozenAnchorImmutability({ ...opts, repoRoot: w.dir });
  assert.equal(clean.ok, true, JSON.stringify(clean));

  const cases = [
    [`specs/features/${w.feature}/04-contract.md`, '# edited main\n', 'main contract'],
    [`specs/features/${w.feature}/01-decisions.md`, '# edited decisions\n', 'capsule 01'],
    [`specs/features/${w.feature}/slices/S1-contract.md`, '# edited own anchor\n', 'own anchor'],
    [`specs/features/${w.feature}/slices/S4-contract.md`, '# edited other anchor\n', 'other anchor'],
    [`specs/features/${w.feature}/slices/S7-contract.md`, '# new anchor\n', 'new slice file'],
  ];
  for (const [rel, content, label] of cases) {
    const before = fs.existsSync(path.join(w.dir, rel)) ? fs.readFileSync(path.join(w.dir, rel), 'utf8') : null;
    f.write(w.dir, rel, content);
    const r = binding.checkFrozenAnchorImmutability({ ...opts, repoRoot: w.dir });
    assert.equal(r.ok, false, label);
    assert.equal(r.code, 'SLICE_ANCHOR_MODIFIED', `${label} => ${JSON.stringify(r)}`);
    assert.ok(r.modifiedPaths.includes(rel), `${label} modifiedPaths=${JSON.stringify(r.modifiedPaths)}`);
    if (before === null) fs.rmSync(path.join(w.dir, rel), { force: true });
    else fs.writeFileSync(path.join(w.dir, rel), before);
  }
  // Deletion also fails.
  const s6 = path.join(w.dir, `specs/features/${w.feature}/slices/S6-contract.md`);
  const saved = fs.readFileSync(s6);
  fs.rmSync(s6);
  const del = binding.checkFrozenAnchorImmutability({ ...opts, repoRoot: w.dir });
  assert.equal(del.ok, false, JSON.stringify(del));
  assert.equal(del.code, 'SLICE_ANCHOR_MODIFIED');
  assert.ok(del.modifiedPaths.includes(`specs/features/${w.feature}/slices/S6-contract.md`));
  fs.writeFileSync(s6, saved);
  assert.equal(binding.checkFrozenAnchorImmutability({ ...opts, repoRoot: w.dir }).ok, true);

  // Digest mismatch between trusted metadata and P trees also fails closed.
  const bad = binding.checkFrozenAnchorImmutability({ ...opts, repoRoot: w.dir, frozenAnchorDigests: { ...w.digests, [`specs/features/${w.feature}/slices/S0-contract.md`]: '2'.repeat(64) } });
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.equal(bad.code, 'SLICE_ANCHOR_UNVERIFIED');
});

test('Spec revision: new P2 + new persistent ref preserves old ref and recovers old vs new anchors', () => {
  const w = world({ prefix: 's0-revision-' });
  const oldAnchor = binding.resolveScopeContract({ repoRoot: w.dir, feature: w.feature, branch: `feature/${w.feature}/S1`, approvedBaseRevision: w.P, frozenAnchorDigests: w.digests });
  assert.equal(oldAnchor.ok, true);

  // P2 is a legal Spec revision commit (parent = squash commit S) touching main + S1.
  const newMain = f.mainContract(w.feature).replace('AC-1 契约绑定可验证', 'AC-1 契约绑定可验证（修订版）') + '\n<!-- revision v2 -->\n';
  const newS1 = f.sliceContract(w.feature, 'S1') + '\n<!-- revision v2 -->\n';
  f.write(w.dir, `specs/features/${w.feature}/04-contract.md`, newMain);
  f.write(w.dir, `specs/features/${w.feature}/slices/S1-contract.md`, newS1);
  f.git(w.dir, ['add', '-A']);
  f.git(w.dir, ['commit', '-qm', 'docs: spec revision v2']);
  const P2 = f.git(w.dir, ['rev-parse', 'HEAD']);
  assert.notEqual(P2, w.P);
  const d2 = f.computeDigests(w.dir, w.feature);
  const ref2 = `refs/loopx/contract-freezes/${w.feature}/${P2}`;
  f.git(w.dir, ['push', '-q', 'origin', `${P2}:${ref2}`]);

  const rNew = binding.resolveScopeContract({ repoRoot: w.dir, feature: w.feature, branch: `feature/${w.feature}/S1`, approvedBaseRevision: P2, frozenAnchorDigests: d2 });
  assert.equal(rNew.ok, true, JSON.stringify(rNew));
  assert.equal(rNew.anchorDigest, d2[`specs/features/${w.feature}/slices/S1-contract.md`]);
  assert.notEqual(rNew.anchorDigest, oldAnchor.anchorDigest);

  // Old persistent ref P remains published and still resolves the old frozen anchor.
  assert.equal(f.git(w.dir, ['rev-parse', w.primaryRef]), w.P);
  const rOld = binding.resolveScopeContract({ repoRoot: w.dir, feature: w.feature, branch: `feature/${w.feature}/S1`, approvedBaseRevision: w.P, frozenAnchorDigests: w.digests });
  assert.equal(rOld.ok, true, JSON.stringify(rOld));
  assert.equal(rOld.anchorDigest, oldAnchor.anchorDigest);
  assert.equal(rOld.approvedBaseRevision, w.P);
  // Current HEAD (=P2) modified old frozen anchors, so immutability against old P fails.
  const lockOld = binding.checkFrozenAnchorImmutability({ repoRoot: w.dir, feature: w.feature, approvedBaseRevision: w.P, frozenAnchorDigests: w.digests });
  assert.equal(lockOld.ok, false, JSON.stringify(lockOld));
  assert.equal(lockOld.code, 'SLICE_ANCHOR_MODIFIED');
});

test('live binding collects trusted metadata from Gate1 freeze record file / registry goal / user_gate evidence, never CLI/env', () => {
  const w = world({ prefix: 's0-trusted-' });
  assert.equal(f.gitStatus(w.dir, ['cat-file', '-e', `${w.P}^{commit}`]).status, 0);
  // 1) No trusted metadata: strict marker on committed main must fail closed even if env hints exist.
  const none = binding.resolveLiveBinding({ repoRoot: w.dir, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal, env: { LOOPX_APPROVED_BASE_REVISION: w.P, LOOPX_FROZEN_ANCHOR_DIGESTS: JSON.stringify(w.digests) } });
  assert.equal(none.selection.ok, false, JSON.stringify(none));
  assert.equal(none.selection.code, 'SLICE_ANCHOR_UNVERIFIED');

  // 2) .loopx/state/gate1-freeze-<feature>.json
  f.writeFreezeRecord(w.dir, w.feature, w.P, w.digests);
  const fileLive = binding.resolveLiveBinding({ repoRoot: w.dir, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal });
  assert.equal(fileLive.selection.ok, true, JSON.stringify(fileLive.selection));
  assert.match(fileLive.trusted.source, /^metadata_file:/);

  // 3) explicit gate metadata fixture
  const explicit = binding.resolveLiveBinding({ repoRoot: w.dir, feature: w.feature, branch: `feature/${w.feature}/S1`, goalId: w.goal, gateMetadata: f.freezeRecord(w.feature, w.P, w.digests) });
  assert.equal(explicit.selection.ok, true, JSON.stringify(explicit.selection));
  assert.equal(explicit.trusted.source, 'gateMetadata');

  // 4) LoopX registry goal freeze metadata
  const regWorld = world({ prefix: 's0-trusted-registry-' });
  f.writeRegistry(regWorld.dir, regWorld.feature, regWorld.contractSha, { goal: regWorld.goal });
  const regFile = path.join(regWorld.dir, '.loopx/registry.json');
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  reg.goals[0].gate1_freeze = f.freezeRecord(regWorld.feature, regWorld.P, regWorld.digests);
  fs.writeFileSync(regFile, JSON.stringify(reg, null, 2));
  const fromReg = binding.resolveLiveBinding({ repoRoot: regWorld.dir, feature: regWorld.feature, branch: `feature/${regWorld.feature}/S1`, goalId: regWorld.goal });
  assert.equal(fromReg.selection.ok, true, JSON.stringify(fromReg.selection));
  assert.equal(fromReg.trusted.source, 'registry_goal');

  // 5) Gate1 user_gate approve evidence (via ctx.readLoopxJson todo.list --role user)
  const evWorld = world({ prefix: 's0-trusted-evidence-' });
  f.writeRegistry(evWorld.dir, evWorld.feature, evWorld.contractSha, { goal: evWorld.goal });
  const evidence = [
    'authorization_mode=independent',
    `feature=${evWorld.feature}`,
    `approved_base_revision=${evWorld.P}`,
    `frozen_anchor_digests=${encodeURIComponent(JSON.stringify(evWorld.digests))}`,
  ].join(';');
  const fakeCtx = {
    projectRoot: evWorld.dir,
    registryPath: path.join(evWorld.dir, '.loopx/registry.json'),
    readLoopxJson: (consumer, args) => {
      assert.equal(consumer, 'todo.list');
      assert.ok(args.includes('--role') && args.includes('user'));
      return { status: 0, payload: { todos: [{ task_class: 'user_gate', decision_outcome: 'approve', superseded_by: null, evidence }] } };
    },
  };
  const fromEvidence = binding.resolveLiveBinding({
    repoRoot: evWorld.dir, feature: evWorld.feature, branch: `feature/${evWorld.feature}/S1`,
    goalId: evWorld.goal, registryPath: fakeCtx.registryPath, ctx: fakeCtx,
  });
  assert.equal(fromEvidence.selection.ok, true, JSON.stringify(fromEvidence.selection));
  assert.equal(fromEvidence.trusted.source, 'gate1_evidence');
  assert.equal(fromEvidence.selection.approvedBaseRevision, evWorld.P);
});
