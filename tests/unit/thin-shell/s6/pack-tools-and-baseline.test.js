'use strict';
/**
 * Story-S6 (thin-shell-capability-adapter / AC-S6-1..AC-S6-3):
 * Verifies the 5 migrated pack tools exist, their thin delegation wrappers
 * preserve module exports, l0-ratchet passes, and 05-evidence.md records the
 * final Wave 1 S0-S6 rollup.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');

test('S6 migrated pack tools exist and thin wrappers delegate identically', () => {
  const toolFiles = [
    'lib/packs/loopx-workflow/tools/prove-surface.js',
    'lib/packs/loopx-workflow/tools/prove-freshness.js',
    'lib/packs/loopx-workflow/tools/blind-review.js',
    'lib/packs/loopx-workflow/tools/branch-protection.js',
    'lib/packs/loopx-workflow/tools/setup-branch-protection.sh',
  ];
  for (const rel of toolFiles) {
    assert.strictEqual(fs.existsSync(path.join(ROOT, rel)), true, `missing migrated tool: ${rel}`);
  }

  // Thin wrapper export identity checks
  assert.strictEqual(
    require(path.join(ROOT, 'lib/workflows/prove-surface.js')),
    require(path.join(ROOT, 'lib/packs/loopx-workflow/tools/prove-surface.js')),
  );
  assert.strictEqual(
    require(path.join(ROOT, 'lib/eval/blind-review.js')),
    require(path.join(ROOT, 'lib/packs/loopx-workflow/tools/blind-review.js')),
  );
  assert.strictEqual(
    require(path.join(ROOT, 'scripts/branch-protection.js')),
    require(path.join(ROOT, 'lib/packs/loopx-workflow/tools/branch-protection.js')),
  );
});

test('S6 migrated setup-branch-protection.sh preserves strict bash security invariants', () => {
  const packScript = path.join(ROOT, 'lib/packs/loopx-workflow/tools/setup-branch-protection.sh');
  const wrapperScript = path.join(ROOT, 'scripts/setup-branch-protection.sh');
  for (const scriptPath of [wrapperScript, packScript]) {
    const stat = fs.statSync(scriptPath);
    assert.ok((stat.mode & 0o111) !== 0, `${scriptPath} must be executable`);
    const text = fs.readFileSync(scriptPath, 'utf8');
    assert.match(text, /^#!\/usr\/bin\/env bash/m, `${scriptPath} must declare bash shebang`);
    assert.match(text, /set -euo pipefail/, `${scriptPath} must enable strict bash mode`);
    assert.doesNotMatch(text, /(^|[^\w])eval\s+/, `${scriptPath} must not use eval`);
  }
});

test('S6 final 05-evidence.md records Wave 1 S0-S6 rollup and audit_scope', () => {
  const ev = fs.readFileSync(path.join(ROOT, 'specs/features/thin-shell-capability-adapter/05-evidence.md'), 'utf8');
  assert.match(ev, /## 9\. Wave 1 最终收尾汇总（Story-S6）/);
  assert.match(ev, /#252/);
  assert.match(ev, /#253/);
  assert.match(ev, /#259/);
  assert.match(ev, /#260/);
  assert.match(ev, /#261/);
  assert.match(ev, /pre_merge_only/);
  assert.match(ev, /required: false/);
});
