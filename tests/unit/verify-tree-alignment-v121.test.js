'use strict';
/**
 * Feature: v121-kr1-verifytree-alignment — V1.2.1 KR1（方案 A）收敛回归。
 *
 * 覆盖五件闭环：
 *   1. `lib/domain/verify-tree.js` 权威纯领域模块 + `acceptance-tree.js`/`acceptable-tree.js` 薄兼容壳
 *   2. `.loopx/state/verify-tree/` 写入 / 新读 / legacy 双读平滑迁移
 *   3. VerifyTree / AcceptanceTree（Goal 级）/ 已废止 AcceptableTree 的术语与 committed Proof 纠偏
 *   4. LoopX base 2.4.4 锚点 + doctor 仓库级 VerifyTree 与 Goal 级 AcceptanceTree 探针分栏
 *   5. L0 确定性反孤儿 / 术语回流 / committed Proof / ADR 引用完整性守卫
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

/** @type {string[]} */
const tmpDirs = [];
function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-v121-kr1-'));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

/** @param {string} root @param {string} rel @param {string} body */
function write(root, rel, body) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

describe('1. VerifyTree 权威模块与薄兼容壳', () => {
  const verify = require('../../lib/domain/verify-tree');
  const acceptance = require('../../lib/domain/acceptance-tree');
  const acceptable = require('../../lib/domain/acceptable-tree');

  test('verify-tree.js 导出权威 API', () => {
    for (const name of [
      'VERIFY_TREE_NODES', 'buildVerifyTree', 'observeVerifyTree', 'VerifyTreeProtocolError',
      'LAYERS', 'STATES', 'validateNode', 'computeNodeInputDigest', 'testsForChangedFiles',
      'refsOverlap', 'refsOfRole', 'normalizeRef', 'globMatches', 'getNode', 'isBlocked',
    ]) {
      assert.ok(verify[name] !== undefined, `verify-tree 必须导出 ${name}`);
    }
    assert.ok(Array.isArray(verify.VERIFY_TREE_NODES) && verify.VERIFY_TREE_NODES.length >= 20);
  });

  test('verify-tree.js 是零 I/O 纯领域模块（arch-guard 约束）', () => {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/domain/verify-tree.js'), 'utf8');
    assert.ok(!/require\(\s*['"](?:node:)?(?:fs|child_process|http|https|net)['"]\s*\)/.test(src),
      'verify-tree.js 不得 require fs/child_process/http');
    assert.ok(!/from\s+['"](?:node:)?(?:fs|child_process)['"]/.test(src));
    assert.ok(!/\.\.\/(?:adapters|workflows|review)\//.test(src), 'domain 模块不得依赖上层');
  });

  test('acceptance-tree.js / acceptable-tree.js 保留全部历史别名', () => {
    assert.strictEqual(acceptance.VERIFY_TREE_NODES, verify.VERIFY_TREE_NODES);
    assert.strictEqual(acceptance.ACCEPTANCE_TREE_NODES, verify.VERIFY_TREE_NODES);
    assert.strictEqual(acceptance.ACCEPTABLE_TREE_NODES, verify.VERIFY_TREE_NODES);
    for (const alias of ['AcceptanceTreeProtocolError', 'AcceptableTreeProtocolError']) {
      assert.strictEqual(acceptance[alias], verify.VerifyTreeProtocolError);
      assert.strictEqual(acceptable[alias], verify.VerifyTreeProtocolError);
    }
    for (const alias of ['buildAcceptanceTree', 'buildAcceptableTree']) {
      assert.strictEqual(acceptance[alias], verify.buildVerifyTree);
      assert.strictEqual(acceptable[alias], verify.buildVerifyTree);
    }
    for (const alias of ['observeAcceptanceTree', 'observeAcceptableTree']) {
      assert.strictEqual(acceptance[alias], verify.observeVerifyTree);
      assert.strictEqual(acceptable[alias], verify.observeVerifyTree);
    }
    assert.strictEqual(acceptable, acceptance, 'acceptable-tree 壳必须导出同一对象');
  });

  test('两个兼容壳标记 @deprecated', () => {
    for (const rel of ['lib/domain/acceptance-tree.js', 'lib/domain/acceptable-tree.js']) {
      const src = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      assert.match(src, /@deprecated/, `${rel} 必须显式 @deprecated`);
    }
  });

  test('verify-tree-drift-guards 已挂入 L0', () => {
    const node = verify.getNode('verify-tree-drift-guards');
    assert.ok(node, 'verify-tree-drift-guards L0 节点必须存在');
    assert.strictEqual(node.layer, verify.LAYERS.L0);
    assert.deepStrictEqual(node.checker.args, ['--verify-tree-guards']);
    for (const ref of ['lib/domain/verify-tree.js', 'lib/infra/acceptance-rules.js']) {
      assert.ok(node.input_refs.includes(ref), `input_refs 必须包含 ${ref}`);
    }
    assert.ok(node.unit_tests.includes('tests/unit/verify-tree-alignment-v121.test.js'));
  });
});

describe('2. 运行时回执平滑迁移（verify-tree 目录权威 / 未迁移时 legacy 回退）', () => {
  const gateCache = require('../../lib/workflows/gate-cache');
  const check = require('../../lib/workflows/check');

  test('新回执目录为 .loopx/state/verify-tree，legacy 目录仍可读', () => {
    const root = tmpRepo();
    assert.strictEqual(gateCache.verifyTreeReceiptDir(root), path.join(root, '.loopx/state/verify-tree'));
    assert.strictEqual(gateCache.legacyVerifyTreeReceiptDir(root), path.join(root, '.loopx/state/acceptable-tree'));
    assert.strictEqual(gateCache.acceptanceTreeReceiptDir(root), gateCache.verifyTreeReceiptDir(root),
      '兼容别名必须指向新目录，禁止继续写 legacy');
  });

  test('新目录回执可写入并读回', () => {
    const root = tmpRepo();
    check.writeVerifyTreeReceipt({ projectRoot: root }, 'typecheck-all', 'passed', { note: 'ok' });
    const file = path.join(gateCache.verifyTreeReceiptDir(root), 'typecheck-all.json');
    assert.ok(fs.existsSync(file), '必须写入 verify-tree 目录');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(data.schema_version, 'loopx_verify_tree_receipt_v1');
    assert.strictEqual(data.node_id, 'typecheck-all');
    assert.strictEqual(data.status, 'passed');
    const receipts = gateCache.readVerifyTreeReceipts(root);
    assert.strictEqual(receipts['typecheck-all'].note, 'ok');
  });

  test('仅存在 legacy 回执时仍可读（平滑升级）', () => {
    const root = tmpRepo();
    const legacyDir = gateCache.legacyVerifyTreeReceiptDir(root);
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'old-node.json'), JSON.stringify({ node_id: 'old-node', ok: true, legacy: true }));
    const receipts = gateCache.readVerifyTreeReceipts(root);
    assert.strictEqual(receipts['old-node'].legacy, true);
    assert.strictEqual(gateCache.readAcceptanceTreeReceipts(root)['old-node'].legacy, true);
  });

  test('新目录回执优先于 legacy 同名回执', () => {
    const root = tmpRepo();
    const legacyDir = gateCache.legacyVerifyTreeReceiptDir(root);
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'typecheck-all.json'), JSON.stringify({ node_id: 'typecheck-all', status: 'failed' }));
    check.writeVerifyTreeReceipt({ projectRoot: root }, 'typecheck-all', 'passed');
    assert.strictEqual(gateCache.readVerifyTreeReceipts(root)['typecheck-all'].status, 'passed');
  });

  test('新字段 verify_tree_source_digest 与 legacy 字段同为兼容别名', () => {
    assert.strictEqual(gateCache.computeAcceptanceTreeSourceDigest, gateCache.computeVerifyTreeSourceDigest);
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/check.js'), 'utf8');
    assert.match(src, /verify_tree_source_digest/);
    assert.match(src, /acceptable_tree_source_digest/, '平滑升级期必须同时镜像 legacy 字段');
  });

  test('gate-cache 命中来源标记为 verify-tree-digest', () => {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/gate-cache.js'), 'utf8');
    assert.match(src, /'verify-tree-digest'/);
    assert.match(src, /'acceptable-tree-digest'/);
  });
});

describe('3. 术语 / committed Proof 纠偏', () => {
  const rules = require('../../lib/infra/acceptance-rules');

  test('活跃代码 / 文档 / skills 不再回流 AcceptableTree 术语', () => {
    const r = rules.checkLegacyTreeTerminology(PROJECT_ROOT);
    assert.deepStrictEqual(r.violations, []);
  });

  test('注入 AcceptableTree 到活跃源码会被拦截', () => {
    const root = tmpRepo();
    write(root, 'lib/domain/example.js', "'use strict';\n// AcceptableTree\n");
    const r = rules.checkLegacyTreeTerminology(root);
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => v.includes('lib/domain/example.js')));
  });

  test('归档 / 发布说明 / 历史 ADR / 测试夹具 / 兼容壳豁免', () => {
    const root = tmpRepo();
    write(root, 'docs/releases/v1.0.0.md', 'AcceptableTree\n');
    write(root, 'specs/archive/x/04-contract.md', 'AcceptableTree\n');
    write(root, 'CHANGELOG.md', 'AcceptableTree\n');
    write(root, 'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md', 'AcceptableTree\n');
    write(root, 'tests/unit/fixture.test.js', 'AcceptableTree\n');
    write(root, 'lib/domain/acceptance-tree.js', '/** @deprecated AcceptableTree */\n');
    write(root, 'lib/domain/acceptable-tree.js', '/** @deprecated AcceptableTree */\n');
    const r = rules.checkLegacyTreeTerminology(root);
    assert.deepStrictEqual(r.violations, []);
  });

  test('skills 与活跃 scripts 不得读取已退役的入库 Proof', () => {
    assert.deepStrictEqual(rules.checkRetiredCommittedProof(PROJECT_ROOT).violations, []);
    const root = tmpRepo();
    write(root, 'skills/verification-harness/SKILL.md',
      '运行 specs/archive/verification-harness/proofs/cli-surface-proof.json\n');
    const r = rules.checkRetiredCommittedProof(root);
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => v.includes('skills/verification-harness/SKILL.md')));
  });

  test('活跃 script（含 prove-freshness legacy 退役后）读取退役 Proof 一律被拦截', () => {
    const root = tmpRepo();
    write(root, 'scripts/read-proof.js', "const p = 'specs/archive/verification-harness/proofs/cli-surface-proof.json';\n");
    write(root, 'scripts/prove-freshness.js', "const p = 'specs/archive/verification-harness/proofs/cli-surface-proof.json';\n");
    const r = rules.checkRetiredCommittedProof(root);
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => v.includes('scripts/read-proof.js')));
    assert.ok(r.violations.some((v) => v.includes('scripts/prove-freshness.js')));
  });

  test('全仓 ADR-NNNN 引用完整性：现存零违规，注入 ADR-9999 被拦截', () => {
    assert.deepStrictEqual(rules.checkAdrReferenceIntegrity(PROJECT_ROOT).violations, []);
    const root = tmpRepo();
    write(root, 'docs/adr/0001-fixture.md', '# ADR-0001\n');
    write(root, 'docs/adr/README.md', '| 0001 | [0001-fixture.md](0001-fixture.md) | fixture | Accepted |\n');
    write(root, 'docs/design/design.md', '见 ADR-0001 与 ADR-9999。\n');
    const r = rules.checkAdrReferenceIntegrity(root);
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => v.includes('ADR-9999')));
  });

  test('记录在案的空号 ADR（0033）允许被引用', () => {
    const root = tmpRepo();
    write(root, 'docs/adr/0001-fixture.md', '# ADR-0001\n');
    write(root, 'docs/adr/README.md', '| 0001 | [0001-fixture.md](0001-fixture.md) | fixture | Accepted |\n');
    write(root, 'docs/design/design.md', 'ADR-0033 为保留空号。\n');
    assert.deepStrictEqual(rules.checkAdrReferenceIntegrity(root).violations, []);
  });

  test('ADR-0034 追加 V1.2.1 修订并废止 AcceptableTree 术语', () => {
    const adr = fs.readFileSync(path.join(PROJECT_ROOT, 'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md'), 'utf8');
    assert.match(adr, /V1\.2\.1/);
    assert.match(adr, /VerifyTree/);
    assert.match(adr, /AcceptanceTree/);
    assert.match(adr, /废止|abolish|retire/i);
    assert.match(fs.readFileSync(path.join(PROJECT_ROOT, 'docs/adr/README.md'), 'utf8'), /0034/);
  });

  test('skills/** 不再把 specs/archive 下的 Proof 称为入库 Proof', () => {
    const rulesResult = rules.checkRetiredCommittedProof(PROJECT_ROOT);
    assert.deepStrictEqual(rulesResult.violations, []);
  });
});

describe('4. LoopX base 锚点与 doctor 分栏', () => {
  const probe = require('../../lib/capability-probe');
  const doctor = require('../../lib/workflows/doctor');

  test('capability-probe 使用兼容区间 >=2.3.0 <3.0.0，金丝雀锚点为 2.4.4', () => {
    assert.strictEqual(probe.ANCHOR.version, '2.4.4');
    assert.strictEqual(probe.ANCHOR.compatibleRange, '>=2.3.0 <3.0.0');
    for (const version of ['2.3.0', '2.4.4', '2.5.0', '2.9.9']) assert.strictEqual(probe.ANCHOR.allows(version), true, version);
    for (const version of ['2.2.9', '3.0.0', '4.1.0']) assert.strictEqual(probe.ANCHOR.allows(version), false, version);
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/capability-probe.js'), 'utf8');
    assert.ok(!/锚点\s*`loopx 2\.3\.0`/.test(src), '过期锚点注释必须清除');
    assert.match(src, /2\.4\.4/);
  });

  test('goal.acceptance 被登记为 Goal 级 AcceptanceTree 原生探针', () => {
    const cap = probe.CAPABILITIES.find((c) => c.id === 'goal.acceptance');
    assert.ok(cap, 'goal.acceptance 能力必须存在');
    assert.ok(/AcceptanceTree/.test(cap.impact), 'impact 文案必须点明 Goal 级 AcceptanceTree');
    assert.ok(cap.probes[0].required.includes('--execute'));
  });

  test('doctor 将仓库级 VerifyTree 与 LoopX base / goal-acceptance 分栏独立标注', () => {
    assert.strictEqual(typeof doctor.describeVerificationBoundaries, 'function');
    const out = doctor.describeVerificationBoundaries({
      verifyTree: { status: 'current', detail: '26 nodes' },
      loopxVersion: '2.4.4',
      goalAcceptance: { tier: 'WARN', status: 'available' },
    });
    assert.notStrictEqual(out.verifyTreeLabel, out.loopxBaseLabel);
    assert.match(out.verifyTreeLabel, /VerifyTree/);
    assert.match(out.loopxBaseLabel, /goal-acceptance/);
    assert.match(out.loopxBaseLabel, /AcceptanceTree/);
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/doctor.js'), 'utf8');
    assert.match(src, /仓库级 VerifyTree/);
    assert.match(src, /LoopX base/);
  });
});

describe('5. L0 反孤儿覆盖与守卫聚合', () => {
  const rules = require('../../lib/infra/acceptance-rules');
  const verify = require('../../lib/domain/verify-tree');

  const LIB_DIRS = ['adapters', 'domain', 'infra', 'pr', 'review', 'workflows'];

  test('每个 lib/<dir>/*.js（除 @deprecated 壳）至少映射一个单测', () => {
    /** @type {string[]} */
    const orphans = [];
    for (const dir of LIB_DIRS) {
      const absDir = path.join(PROJECT_ROOT, 'lib', dir);
      if (!fs.existsSync(absDir)) continue;
      for (const name of fs.readdirSync(absDir)) {
        if (!name.endsWith('.js')) continue;
        const rel = `lib/${dir}/${name}`;
        const src = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
        if (/@deprecated/.test(src.slice(0, 1200))) continue;
        if (verify.testsForChangedFiles([rel]).tests.length < 1) orphans.push(rel);
      }
    }
    assert.deepStrictEqual(orphans, [], `存在反孤儿覆盖缺口: ${orphans.join(', ')}`);
  });

  test('反孤儿守卫本身对真实仓库通过', () => {
    assert.deepStrictEqual(rules.checkVerifyTreeOrphanCoverage(PROJECT_ROOT).violations, []);
  });

  test('反孤儿守卫拦截未映射的新模块', () => {
    const root = tmpRepo();
    write(root, 'lib/domain/orphan.js', "'use strict';\nmodule.exports = {};\n");
    // 复制真实 verify-tree 的映射表不可行，这里直接使用真实 TREE 对空仓库求解：
    const r = rules.checkVerifyTreeOrphanCoverage(root, { nodes: verify.VERIFY_TREE_NODES });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => v.includes('lib/domain/orphan.js')));
  });

  test('聚合入口 runVerifyTreeDriftGuards 对真实仓库通过', () => {
    const r = rules.runVerifyTreeDriftGuards(PROJECT_ROOT);
    assert.deepStrictEqual(r.violations, []);
    assert.strictEqual(r.ok, true);
  });
});

describe('6. 反孤儿映射补齐：此前 0 单测模块的真实行为', () => {
  test('lib/infra/json.js：安全解析 / 提取 / 点路径', () => {
    const { safeParseJson, extractFirstJsonObject, jsonPathGet } = require('../../lib/infra/json');
    assert.deepStrictEqual(safeParseJson('{"a":1}'), { a: 1 });
    assert.strictEqual(safeParseJson('not json', 'fallback'), 'fallback');
    assert.deepStrictEqual(extractFirstJsonObject('noise {"a":{"b":2}} tail'), { a: { b: 2 } });
    assert.strictEqual(extractFirstJsonObject('none'), null);
    assert.strictEqual(jsonPathGet({ a: { b: [{ c: 3 }] } }, 'a.b.0.c'), 3);
    assert.strictEqual(jsonPathGet(null, 'a'), undefined);
  });

  test('lib/domain/markers.js：注释标记解析与重复 impact 检测', () => {
    const { extractHtmlCommentJson, prMarkerFromBody, parsePrBodyMarkers } = require('../../lib/domain/markers');
    const body = [
      '<!-- loopx-meta: {"goal_id":"g1"} -->',
      '<!-- loopx-impact: {"issue":"7","level":"R2"} -->',
      '```',
      '<!-- loopx-meta: {"goal_id":"ignored"} -->',
      '```',
    ].join('\n');
    assert.deepStrictEqual(extractHtmlCommentJson(body, 'loopx-meta'), { goal_id: 'g1' });
    assert.deepStrictEqual(parsePrBodyMarkers(body).impact, { issue: '7', level: 'R2' });
    assert.strictEqual(prMarkerFromBody(body, 'meta').marker.goal_id, 'g1');
    const dup = '<!-- loopx-impact: {"issue":"7","level":"R1"} -->\n<!-- loopx-impact: {"issue":"7","level":"R2"} -->';
    assert.strictEqual(prMarkerFromBody(dup, 'impact', '7').duplicate, true);
  });

  test('lib/domain/impact-policy.js：级别解析 / 聚合 / 文档分类', () => {
    const {
      parseIssueImpactFromBody, buildImpactMarkerPayload, classifyChangedFiles, compareImpactLevel,
    } = require('../../lib/domain/impact-policy');
    assert.deepStrictEqual(parseIssueImpactFromBody('Impact: R0'), { level: 'R0', valid: true, explicit: true });
    assert.deepStrictEqual(parseIssueImpactFromBody('<!-- loopx-impact: {"level":"R2"} -->'), { level: 'R2', valid: true, explicit: true });
    assert.deepStrictEqual(parseIssueImpactFromBody('no marker'), { level: 'R1', valid: true, explicit: false });
    const payload = buildImpactMarkerPayload({
      issue: '9', level: 'R2', adrs: ['ADR-0034'], prev: { adrs: ['ADR-0034', 'ADR-0011'], regression: ['r1'] },
    });
    assert.deepStrictEqual(payload.adrs, ['ADR-0011', 'ADR-0034']);
    assert.deepStrictEqual(payload.regression, ['r1']);
    assert.deepStrictEqual(classifyChangedFiles(['docs/a.md', 'specs/b.md']).pureDocs, true);
    assert.deepStrictEqual(classifyChangedFiles(['lib/a.js']).codeFiles, ['lib/a.js']);
    assert.ok(compareImpactLevel('R2', 'R1') > 0);
    const bigPayload = buildImpactMarkerPayload({ issue: '9007199254740993', level: 'R1', adrs: [] });
    assert.strictEqual(bigPayload.issue, '9007199254740993', '超安全整数 Issue 编号必须以字符串保留精度，禁止 Number 舍入');
    assert.strictEqual(buildImpactMarkerPayload({ issue: '049', level: 'R1', adrs: [] }).issue, 49);
  });

  test('lib/domain/skill-readiness.js：缺技能 fail-closed 并给出修复指令', () => {
    const { evaluateDoctorPayload, formatFailure } = require('../../lib/domain/skill-readiness');
    const bad = evaluateDoctorPayload({ checks: [] });
    assert.strictEqual(bad.ok, false);
    assert.ok(bad.reasons.length > 0);
    const good = evaluateDoctorPayload({
      checks: [
        { id: 'installed_required_skills', ok: true },
        { id: 'installed_required_skill_routes', ok: true },
      ],
      skills: { s1: { exists: true, required_phrases: true, route_conflict: false } },
      install_freshness: { status: 'fresh' },
    });
    assert.strictEqual(good.ok, true);
    assert.match(formatFailure(bad), /FAIL-CLOSED/);
  });

  test('lib/adapters/loopx.js：适配器构造与注入 bin 可用性', () => {
    const { createLoopxAdapter, LoopxAdapter } = require('../../lib/adapters/loopx');
    const adapter = createLoopxAdapter({ cwd: PROJECT_ROOT, env: {}, bin: process.execPath });
    assert.ok(adapter instanceof LoopxAdapter);
    assert.strictEqual(adapter.bin, process.execPath);
    assert.strictEqual(adapter.available, true);
    const res = adapter.run(['-e', 'process.exit(0)']);
    assert.strictEqual(res.status, 0);
  });
});

describe('7. Codex Round 2：双读防陈旧 legacy 伪命中（P1/P2）', () => {
  const gateCache = require('../../lib/workflows/gate-cache');
  const check = require('../../lib/workflows/check');
  const preReview = require('../../lib/workflows/pre-review-check');
  const verify = require('../../lib/domain/verify-tree');

  /** @param {string} root */
  function ensureNewDir(root) {
    fs.mkdirSync(gateCache.verifyTreeReceiptDir(root), { recursive: true });
  }

  /**
   * @param {string} dir
   * @param {string} nodeId
   * @param {Record<string, any>} data
   */
  function writeReceipt(dir, nodeId, data) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${nodeId}.json`), JSON.stringify({ node_id: nodeId, ...data }));
  }

  /**
   * @param {string} root
   * @param {string} nodeId
   * @param {Record<string, any>} data
   */
  function writeLegacy(root, nodeId, data) {
    writeReceipt(gateCache.legacyVerifyTreeReceiptDir(root), nodeId, data);
  }

  /**
   * Temp repo whose cli-surface-oracle refs are all materialised and tracked, so
   * `computeNodeInputDigest` yields a real digest for the legacy fast path.
   * @returns {string}
   */
  function cliSurfaceRepo() {
    const root = tmpRepo();
    write(root, '.gitignore', '.loopx/\n');
    write(root, 'bin/loopx-flow', '#!/usr/bin/env node\n');
    write(root, 'lib/placeholder.js', "'use strict';\nmodule.exports = {};\n");
    write(root, 'skills/verification-harness/features/README.md', '# features\n');
    write(root, 'skills/verification-harness/scripts/prove-cli-surface.js', "'use strict';\n");
    const git = (args) => execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'test']);
    git(['add', '-A']);
    git(['commit', '-qm', 'init']);
    return root;
  }

  /** @param {string} root */
  function cliSurfaceDigest(root) {
    const node = verify.getNode('cli-surface-oracle');
    return verify.computeNodeInputDigest(node, {
      readDigest: (ref) => gateCache.readRefDigest(root, ref),
    });
  }

  /**
   * Clean temp git repo for the aggregate four-gate receipt (git ignored state).
   * @returns {string}
   */
  function gateRepo() {
    const root = tmpRepo();
    write(root, '.gitignore', '.loopx/\n');
    write(root, 'lib/placeholder.js', "'use strict';\nmodule.exports = {};\n");
    const git = (args) => execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'test']);
    git(['add', '-A']);
    git(['commit', '-qm', 'init']);
    return root;
  }

  /**
   * @param {string} root
   * @param {Record<string, any>} extra
   */
  function writeGateReceipt(root, extra) {
    const dir = path.join(root, '.loopx', 'state');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'gate-results.json'), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head: 'a'.repeat(40),
      tree_oid: 'b'.repeat(40),
      gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({
        name, status: 'passed', exit_code: 0,
      })),
      ...extra,
    }));
  }

  test('新目录已存在但节点缺失：绝不回退 legacy 伪命中', () => {
    const root = tmpRepo();
    ensureNewDir(root);
    writeLegacy(root, 'typecheck-all', { status: 'passed', source_digest: 'legacy' });
    assert.deepStrictEqual(gateCache.readVerifyTreeReceipts(root), {});
  });

  test('新目录节点 failed：新目录权威，legacy passed 不得覆盖', () => {
    const root = tmpRepo();
    writeReceipt(gateCache.verifyTreeReceiptDir(root), 'typecheck-all', { status: 'failed', source_digest: 'new' });
    writeLegacy(root, 'typecheck-all', { status: 'passed', source_digest: 'legacy' });
    assert.strictEqual(gateCache.readVerifyTreeReceipts(root)['typecheck-all'].status, 'failed');
  });

  test('新目录节点 JSON 损坏：不得回退 legacy passed', () => {
    const root = tmpRepo();
    ensureNewDir(root);
    fs.writeFileSync(path.join(gateCache.verifyTreeReceiptDir(root), 'typecheck-all.json'), '{broken');
    writeLegacy(root, 'typecheck-all', { status: 'passed', source_digest: 'legacy' });
    assert.deepStrictEqual(gateCache.readVerifyTreeReceipts(root), {});
  });

  test('cliSurfaceReceiptFresh：新目录已存在但节点缺失时，legacy fresh 回执不得伪命中', () => {
    const root = cliSurfaceRepo();
    const digest = cliSurfaceDigest(root);
    ensureNewDir(root);
    writeLegacy(root, 'cli-surface-oracle', { status: 'passed', source_digest: digest });
    assert.strictEqual(check.cliSurfaceReceiptFresh({ projectRoot: root }), false);
  });

  test('cliSurfaceReceiptFresh：新目录 failed 时不得回退 legacy passed', () => {
    const root = cliSurfaceRepo();
    const digest = cliSurfaceDigest(root);
    writeReceipt(gateCache.verifyTreeReceiptDir(root), 'cli-surface-oracle', { status: 'failed', source_digest: digest });
    writeLegacy(root, 'cli-surface-oracle', { status: 'passed', source_digest: digest });
    assert.strictEqual(check.cliSurfaceReceiptFresh({ projectRoot: root }), false);
  });

  test('cliSurfaceReceiptFresh：新目录 JSON 损坏时不得回退 legacy passed', () => {
    const root = cliSurfaceRepo();
    const digest = cliSurfaceDigest(root);
    ensureNewDir(root);
    fs.writeFileSync(path.join(gateCache.verifyTreeReceiptDir(root), 'cli-surface-oracle.json'), 'not-json');
    writeLegacy(root, 'cli-surface-oracle', { status: 'passed', source_digest: digest });
    assert.strictEqual(check.cliSurfaceReceiptFresh({ projectRoot: root }), false);
  });

  test('新旧同名回执冲突：严格新目录胜出', () => {
    const root = tmpRepo();
    writeReceipt(gateCache.verifyTreeReceiptDir(root), 'typecheck-all', { status: 'passed', source_digest: 'new' });
    writeLegacy(root, 'typecheck-all', { status: 'failed', source_digest: 'legacy' });
    assert.strictEqual(gateCache.readVerifyTreeReceipts(root)['typecheck-all'].status, 'passed');
  });

  test('未迁移仓库（新目录不存在）：legacy 匹配 digest 平滑命中', () => {
    const root = cliSurfaceRepo();
    const digest = cliSurfaceDigest(root);
    writeLegacy(root, 'cli-surface-oracle', { status: 'passed', source_digest: digest });
    assert.strictEqual(check.cliSurfaceReceiptFresh({ projectRoot: root }), true);
  });

  test('未迁移仓库：legacy 陈旧 digest 投影 stale 且不伪命中', () => {
    const root = cliSurfaceRepo();
    const digest = cliSurfaceDigest(root);
    const node = verify.getNode('cli-surface-oracle');
    const io = { readDigest: (ref) => gateCache.readRefDigest(root, ref) };
    const stale = verify.observeVerifyTree({
      nodes: [node],
      io,
      receipts: { 'cli-surface-oracle': { status: 'passed', source_digest: 'deadbeef' } },
    });
    assert.strictEqual(stale.nodes[0].state, 'stale');
    const current = verify.observeVerifyTree({
      nodes: [node],
      io,
      receipts: { 'cli-surface-oracle': { status: 'passed', source_digest: digest } },
    });
    assert.strictEqual(current.nodes[0].state, 'current');
    writeLegacy(root, 'cli-surface-oracle', { status: 'passed', source_digest: 'deadbeef' });
    assert.strictEqual(check.cliSurfaceReceiptFresh({ projectRoot: root }), false);
  });

  test('gate cache：verify 字段存在但不匹配 + legacy 字段匹配 → 严格不命中', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, {
      verify_tree_source_digest: 'deadbeef',
      acceptable_tree_source_digest: active,
    });
    assert.strictEqual(gateCache.readValidGateReceipt(root).hit, false);
  });

  test('gate cache：verify 字段为空 + legacy 字段匹配 → 严格不命中', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, {
      verify_tree_source_digest: '',
      acceptable_tree_source_digest: active,
    });
    assert.strictEqual(gateCache.readValidGateReceipt(root).hit, false);
  });

  test('gate cache：verify 字段缺失 + legacy 字段匹配 → 平滑命中 legacy digest', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, { acceptable_tree_source_digest: active });
    const hit = gateCache.readValidGateReceipt(root);
    assert.strictEqual(hit.hit, true);
    assert.strictEqual(hit.source, 'acceptable-tree-digest');
  });

  test('gate cache：verify 字段匹配 → 命中 verify-tree-digest', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, {
      verify_tree_source_digest: active,
      acceptable_tree_source_digest: 'deadbeef',
    });
    const hit = gateCache.readValidGateReceipt(root);
    assert.strictEqual(hit.hit, true);
    assert.strictEqual(hit.source, 'verify-tree-digest');
  });

  test('pre-review readFourGateReceipt：verify 字段不匹配 + legacy 匹配 → 不通过', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, {
      verify_tree_source_digest: 'deadbeef',
      acceptable_tree_source_digest: active,
    });
    assert.strictEqual(preReview.readFourGateReceipt(root, 'f'.repeat(40)).passed, false);
  });

  test('pre-review readFourGateReceipt：verify 字段为空 + legacy 匹配 → 严格不通过', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, {
      verify_tree_source_digest: '',
      acceptable_tree_source_digest: active,
    });
    assert.strictEqual(preReview.readFourGateReceipt(root, 'f'.repeat(40)).passed, false);
  });

  test('pre-review readFourGateReceipt：verify 字段缺失 + legacy 匹配 → 平滑通过', () => {
    const root = gateRepo();
    const active = gateCache.computeVerifyTreeSourceDigest(root);
    writeGateReceipt(root, { acceptable_tree_source_digest: active });
    const gate = preReview.readFourGateReceipt(root, 'f'.repeat(40));
    assert.strictEqual(gate.passed, true);
    assert.strictEqual(gate.source, 'source-digest');
  });
});
