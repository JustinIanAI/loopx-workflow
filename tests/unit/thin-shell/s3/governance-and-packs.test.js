'use strict';
/**
 * Story-S3 (thin-shell-capability-adapter / AC-S3-1..AC-S3-4):
 * Generic governance engine, pack selection & fail-closed validation,
 * external repo `not_applicable` honesty (never fakes PASS), D6 source pack,
 * thin-delegation wrappers for lint-runner/docs-static-check/l0-ratchet,
 * preflight-check.sh reusing S1 `--resolve-loopx`, and deleted dead shims.
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../../../..');
const { evaluateGovernance } = require('../../../../lib/governance');
const { selectPack, validatePack } = require('../../../../lib/packs');

const temps = [];
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function mkTmp(prefix = 's3-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

describe('S3 AC-S3-1: generic governance engine & pack selector', () => {
  test('external repo selects generic pack, reports not_applicable with reasons, never fakes PASS', () => {
    const ext = mkTmp('s3-ext-');
    const pack = selectPack(ext);
    assert.strictEqual(pack.id, 'generic');
    assert.strictEqual(pack.strict_d6, false);
    const res = evaluateGovernance({ repoRoot: ext, pack });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.pack_id, 'generic');
    const naNodes = res.nodes.filter((n) => n.status === 'not_applicable');
    assert.ok(naNodes.length >= 4);
    for (const n of naNodes) {
      assert.ok(n.reason && n.reason.length > 0, `${n.id} must declare not_applicable reason`);
    }
    const genericSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/governance/engine.js'), 'utf8');
    assert.strictEqual(genericSrc.includes('docs/prd/loopx-workflow.md'), false);
  });

  test('loopx-workflow source tree selects strict D6 pack', () => {
    const pack = selectPack(PROJECT_ROOT);
    assert.strictEqual(pack.id, 'loopx-workflow');
    assert.strictEqual(pack.strict_d6, true);
    assert.ok(pack.required_skills.length > 0);
    assert.strictEqual(validatePack(pack).ok, true);
  });

  test('unknown explicit pack id fails closed', () => {
    assert.throws(() => selectPack(PROJECT_ROOT, { packId: 'nonexistent-pack' }), /unknown governance pack/);
  });

  test('invalid pack without not_applicable_reason fails closed', () => {
    assert.throws(() => evaluateGovernance({
      repoRoot: PROJECT_ROOT,
      pack: {
        schema_version: 'wf_governance_pack_v0',
        id: 'bad',
        strict_d6: false,
        required_skills: [],
        rules: [{ id: 'r1', applicable: false }],
      },
    }), /invalid governance pack/);
  });
});

describe('S3 AC-S3-2: tool thin wrappers, preflight --resolve-loopx, and delete-first shims', () => {
  test('legacy scripts/{lint-runner,docs-static-check,l0-ratchet}.js are thin delegation wrappers only', () => {
    for (const name of ['lint-runner.js', 'docs-static-check.js', 'l0-ratchet.js']) {
      const legacyPath = path.join(PROJECT_ROOT, 'scripts', name);
      const packPath = path.join(PROJECT_ROOT, 'lib/packs/loopx-workflow/tools', name);
      assert.ok(fs.existsSync(packPath), `canonical pack tool missing: ${packPath}`);
      const src = fs.readFileSync(legacyPath, 'utf8');
      assert.ok(src.includes(`../lib/packs/loopx-workflow/tools/${name}`), `${name} must delegate to pack tool`);
      assert.ok(src.split('\n').length <= 15, `${name} wrapper must stay thin (<=15 lines)`);
    }
  });

  test('scripts/l0-ratchet.js thin wrapper propagates exact exit code on CLI call', () => {
    const r = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'scripts/l0-ratchet.js'), '--root', PROJECT_ROOT], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  });

  test('scripts/preflight-check.sh is retired and lib/workflows/preflight.js reuses lib/paths.js resolver', () => {
    assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, 'scripts/preflight-check.sh')), false, 'preflight-check.sh must be retired');
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/preflight.js'), 'utf8');
    assert.ok(src.includes('resolveLoopxAvailability'), 'preflight.js must reuse S1 Node resolver from lib/paths.js');
  });

  test('dead shim acceptable-tree.js is deleted; acceptance-tree.js is a 1-line deprecated re-export pending S4', () => {
    assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, 'lib/domain/acceptable-tree.js')), false);
    assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, 'tests/unit/acceptable-tree.test.js')), false);
    const reexport = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/domain/acceptance-tree.js'), 'utf8');
    assert.match(reexport, /@deprecated/);
    assert.match(reexport, /require\('\.\/verify-tree'\)/);
  });
});
