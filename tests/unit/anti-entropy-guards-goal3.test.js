'use strict';
/**
 * Goal 3 Story-S3: VerifyTree L0 orphan-module / test-only reference guard
 * and generic pack `/no-prose` L0 node (every violation must include a rewrite suggestion).
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checkProductionModuleReferences } = require('../../lib/infra/acceptance-rules');
const { runNoProseAudit } = require('../../lib/infra/no-prose-audit');
const genericPack = require('../../lib/packs/generic');
const { getNode } = require('../../lib/domain/verify-tree');

const REPO_ROOT = path.resolve(__dirname, '../..');

test('AC-S3-1: checkProductionModuleReferences detects orphan modules and test-only referenced production modules', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goal3-orphan-'));
  try {
    fs.mkdirSync(path.join(tmp, 'lib', 'domain'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'lib', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'tests', 'unit'), { recursive: true });

    // Live module imported by production workflow
    fs.writeFileSync(path.join(tmp, 'lib', 'domain', 'live.js'), 'module.exports = { ok: true };\n');
    fs.writeFileSync(path.join(tmp, 'lib', 'workflows', 'pipeline.js'), "const live = require('../domain/live');\nmodule.exports = { live };\n");
    fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'bin', 'loopx-flow'), "require('../lib/workflows/pipeline');\n");

    // Test-only module: ONLY imported by tests/unit/**
    fs.writeFileSync(path.join(tmp, 'lib', 'domain', 'phantom.js'), 'module.exports = { phantom: 1 };\n');
    fs.writeFileSync(path.join(tmp, 'tests', 'unit', 'phantom.test.js'), "require('../../lib/domain/phantom');\n");

    // Completely unreferenced orphan module
    fs.writeFileSync(path.join(tmp, 'lib', 'domain', 'orphan.js'), 'module.exports = { dead: 1 };\n');

    // @deprecated module must be exempt
    fs.writeFileSync(path.join(tmp, 'lib', 'domain', 'legacy.js'), '/** @deprecated */\nmodule.exports = {};\n');

    const res = checkProductionModuleReferences(tmp);
    assert.strictEqual(res.ok, false);
    assert.deepStrictEqual(res.test_only_modules, ['lib/domain/phantom.js']);
    assert.deepStrictEqual(res.orphan_modules, ['lib/domain/orphan.js']);
    assert.ok(res.violations.some((v) => v.includes('lib/domain/phantom.js') && v.includes('仅被 tests/** 引用')));
    assert.ok(res.violations.some((v) => v.includes('lib/domain/orphan.js') && v.includes('孤儿模块')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC-S3-1: real repository passes checkProductionModuleReferences with 0 false positives', () => {
  const res = checkProductionModuleReferences(REPO_ROOT);
  assert.strictEqual(res.ok, true, `unexpected violations: ${res.violations.join('\n')}`);
});

test('AC-S3-2: generic pack /no-prose L0 node flags dead links, budget overruns, and mechanical prose with mandatory rewrite suggestions', () => {
  const noProseRule = genericPack.rules.find((r) => r.id === 'generic-no-prose');
  assert.ok(noProseRule && noProseRule.applicable === true, 'generic pack must declare applicable generic-no-prose rule');

  const vtNode = getNode('no-prose-context-audit');
  assert.ok(vtNode && vtNode.layer === 'L0', 'VerifyTree must declare L0 no-prose-context-audit node');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goal3-noprose-'));
  try {
    fs.mkdirSync(path.join(tmp, 'skills', 'demo'), { recursive: true });
    // Trigger all 3 violation classes: dead link, mechanical prose, and over-budget AGENTS.md + skill description
    const filler = 'x'.repeat(2500);
    fs.writeFileSync(
      path.join(tmp, 'AGENTS.md'),
      `# AGENTS\nSee [missing](docs/missing.md)\nAlways use 2 spaces for indentation.\n${filler}\n`,
    );
    fs.writeFileSync(
      path.join(tmp, 'skills', 'demo', 'SKILL.md'),
      `---\nname: demo\ndescription: ${'a'.repeat(350)}\n---\n# Demo\n`,
    );

    const audit = runNoProseAudit(tmp);
    assert.strictEqual(audit.ok, false);
    assert.ok(audit.violations.length >= 4);
    for (const v of audit.violations) {
      assert.ok(v.suggestion && v.suggestion.length > 5, `violation ${v.rule_id} must include suggestion`);
    }
    for (const line of audit.formatted_violations) {
      assert.match(line, /替代写法:/, `formatted violation must include 替代写法: ${line}`);
    }

    const packResult = noProseRule.run({ repoRoot: tmp });
    assert.strictEqual(packResult.ok, false);
    assert.ok(packResult.violations.every((v) => v.includes('替代写法:')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Real repository must pass generic /no-prose L0 audit
  const realAudit = runNoProseAudit(REPO_ROOT);
  assert.strictEqual(realAudit.ok, true, `real repo /no-prose violations: ${realAudit.formatted_violations.join('\n')}`);
});
