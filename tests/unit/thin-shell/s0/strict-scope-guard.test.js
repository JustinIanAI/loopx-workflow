'use strict';
/**
 * S0: strictScope mode in lib/write-scope-guard.js and the
 * `check-branch --strict-scope` CLI entry.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const guard = require('../../../../lib/write-scope-guard.js');
const f = require('./fixture.js');

const dirs = [];
after(() => { for (const d of dirs) f.cleanup(d); });

const STRICT_CONTRACT = [
  '# Slice Anchor: demo / S1',
  '',
  '- **Contract-Status**: FROZEN & APPROVED',
  '- **Allowed Write Scope**: `lib/paths.js`, `tests/unit/thin-shell/s1/**`',
  '- **Reference**: ADR-0038',
  '',
].join('\n');

const LEGACY_CONTRACT = [
  '# Contract: billing',
  '',
  '- **Contract-Status**: FROZEN & APPROVED',
  '- **Allowed Write Scope**: `lib/billing-a/**`, `lib/billing-b/**`',
  '- **Reference**: ADR-0038',
  '',
].join('\n');

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's0-scope-guard-'));
  dirs.push(dir);
  f.write(dir, 'docs/adr/ADR-0038-thin-shell-capability-adapter.md', '# ADR 0038\n');
  f.write(dir, 'docs/adr/0038-demo-legacy.md', '# ADR 0038 legacy name\n');
  f.write(dir, 'docs/prd/loopx-workflow.md', '# PRD\n');
  f.write(dir, 'docs/design/loopx-workflow-design.md', '# Design\n');
  f.write(dir, 'specs/archive/demo/proofs/p.md', '# proof\n');
  return dir;
}

test('buildCheckVerdict strictScope allows only explicit anchor tokens', () => {
  const repo = makeRepo();
  const ok = guard.buildCheckVerdict({
    feature: 'demo', contractText: STRICT_CONTRACT, repoRoot: repo,
    changedPaths: ['lib/paths.js', 'tests/unit/thin-shell/s1/unit.test.js'], strictScope: true,
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.skipped, false);
  assert.deepEqual(ok.effective_scopes, ['lib/paths.js', 'tests/unit/thin-shell/s1/**']);

  for (const bad of [
    'specs/features/demo/05-evidence.md',
    'specs/features/demo/04-contract.md',
    'specs/archive/demo/proofs/p.md',
    'docs/adr/ADR-0038-thin-shell-capability-adapter.md',
    'docs/prd/loopx-workflow.md',
    'docs/design/loopx-workflow-design.md',
    'lib/adapters/loopx.js',
  ]) {
    const r = guard.buildCheckVerdict({
      feature: 'demo', contractText: STRICT_CONTRACT, repoRoot: repo,
      changedPaths: [bad], strictScope: true,
    });
    assert.equal(r.ok, false, `${bad} => ${JSON.stringify(r)}`);
    assert.equal(r.code, 'PATH_OUT_OF_SCOPE');
    assert.match(r.message, /严格切片锚点/);
    assert.ok(r.path_violations.includes(bad));
    assert.ok(!r.effective_scopes.includes('specs/features/demo/**'));
    assert.ok(!r.effective_scopes.includes('specs/archive/**/proofs/**'));
    assert.ok(!r.effective_scopes.some((s) => s.startsWith('docs/')));
  }
});

test('buildCheckVerdict strictScope fails closed without declared scopes and validates sliceScopes subset', () => {
  const repo = makeRepo();
  const noScopes = guard.buildCheckVerdict({
    feature: 'demo', contractText: '# Contract\n\n- Some line\n', repoRoot: repo,
    changedPaths: ['lib/paths.js'], strictScope: true,
  });
  assert.equal(noScopes.ok, false, JSON.stringify(noScopes));
  assert.equal(noScopes.code, 'INVALID_CONTRACT_SCOPES');

  const subsetOk = guard.buildCheckVerdict({
    feature: 'demo', contractText: STRICT_CONTRACT, repoRoot: repo,
    sliceScopes: ['lib/paths.js'], changedPaths: ['lib/paths.js'], strictScope: true,
  });
  assert.equal(subsetOk.ok, true, JSON.stringify(subsetOk));
  assert.deepEqual(subsetOk.effective_scopes, ['lib/paths.js']);
  const subsetBadPath = guard.buildCheckVerdict({
    feature: 'demo', contractText: STRICT_CONTRACT, repoRoot: repo,
    sliceScopes: ['lib/paths.js'], changedPaths: ['tests/unit/thin-shell/s1/unit.test.js'], strictScope: true,
  });
  assert.equal(subsetBadPath.ok, false, JSON.stringify(subsetBadPath));
  assert.equal(subsetBadPath.code, 'PATH_OUT_OF_SCOPE');

  const subsetExceeds = guard.buildCheckVerdict({
    feature: 'demo', contractText: STRICT_CONTRACT, repoRoot: repo,
    sliceScopes: ['lib/adapters/loopx.js'], changedPaths: [], strictScope: true,
  });
  assert.equal(subsetExceeds.ok, false, JSON.stringify(subsetExceeds));
  assert.equal(subsetExceeds.code, 'SLICE_SCOPE_EXCEEDS_CONTRACT');
});

test('legacy (strictScope=false) keeps implicit capsule/proof/ADR/PRD+Design allowlists', () => {
  const repo = makeRepo();
  const contractWithAdrToken = `${STRICT_CONTRACT}\nADR-0038 设计约束\n`;
  const r = guard.buildCheckVerdict({
    feature: 'demo', contractText: contractWithAdrToken, repoRoot: repo,
    changedPaths: [
      'specs/features/demo/05-evidence.md',
      'specs/archive/demo/proofs/p.md',
      'docs/adr/0038-demo-legacy.md',
      'docs/prd/loopx-workflow.md',
      'docs/design/loopx-workflow-design.md',
      'specs/features/demo/04-contract.md',
    ],
    strictScope: false,
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.effective_scopes.includes('specs/features/demo/**'));
  assert.ok(r.effective_scopes.includes('specs/archive/**/proofs/**'));
  assert.ok(r.effective_scopes.includes('docs/adr/0038-demo-legacy.md'));
  assert.ok(r.effective_scopes.includes('docs/prd/loopx-workflow.md'));
  assert.ok(r.effective_scopes.includes('docs/design/loopx-workflow-design.md'));

  // Legacy billing slice with main contract still resolves via explicit contract text.
  const bill = guard.buildCheckVerdict({
    feature: 'billing', contractText: LEGACY_CONTRACT, repoRoot: repo,
    changedPaths: ['lib/billing-b/index.js'], strictScope: false,
  });
  assert.equal(bill.ok, true, JSON.stringify(bill));
});

test('CLI check-branch --strict-scope applies strict mode and returns canonical JSON verdicts', () => {
  const repo = makeRepo();
  const contract = f.write(repo, 'specs/features/demo/04-contract.md', STRICT_CONTRACT);
  const cli = path.join(f.PROJECT_ROOT, 'lib/write-scope-guard.js');
  const invoke = (paths, extra = []) => spawnSync(process.execPath, [cli, 'check-branch', '--feature', 'demo', '--contract', contract, '--repo', repo, ...extra], {
    input: paths.join('\n'), encoding: 'utf8',
  });
  const pass = invoke(['lib/paths.js', 'tests/unit/thin-shell/s1/unit.test.js'], ['--strict-scope']);
  assert.equal(pass.status, 0, `${pass.stdout}\n${pass.stderr}`);
  const pj = JSON.parse(pass.stdout);
  assert.equal(pj.ok, true);
  assert.equal(pj.skipped, false);
  assert.deepEqual(pj.effective_scopes, ['lib/paths.js', 'tests/unit/thin-shell/s1/**']);

  const fail = invoke(['lib/paths.js', 'docs/prd/loopx-workflow.md'], ['--strict-scope']);
  assert.equal(fail.status, 1, fail.stdout);
  const fj = JSON.parse(fail.stdout);
  assert.equal(fj.ok, false);
  assert.equal(fj.code, 'PATH_OUT_OF_SCOPE');
  assert.equal(fj.path_violations[0], 'docs/prd/loopx-workflow.md');

  // Same changed paths without --strict-scope follow legacy implicit allowlist.
  const legacy = invoke(['lib/paths.js', 'docs/prd/loopx-workflow.md', 'specs/features/demo/04-contract.md']);
  assert.equal(legacy.status, 0, legacy.stdout);
  assert.equal(JSON.parse(legacy.stdout).ok, true);
});
