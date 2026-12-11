'use strict';
/**
 * VerifyTree L2：纯静态依赖树 + 未变子树剪枝 + Diff 降噪导览。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const vt = require('../../lib/workflows/verify-tree');
const { buildEvidenceGraph } = require('../../lib/workflows/evidence-builder');

function makeDiff(files) {
  return files.map(({ file, added = 'line', removed = '' }) => [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1,1 +1,2 @@',
    removed ? `-${removed}` : null,
    `+${added}`,
  ].filter(Boolean).join('\n')).join('\n');
}

function treeReader(map) {
  return (_repoRoot, ref, subtreePath) => {
    const key = `${ref}:${subtreePath}`;
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  };
}

function baseTreeMap(overrides = {}) {
  const map = {
    'base:lib/workflows': 'wf-sha',
    'HEAD:lib/workflows': 'wf-sha',
    'base:lib/review-governance.js': 'gov-sha-base',
    'HEAD:lib/review-governance.js': 'gov-sha-head',
    'base:lib': 'lib-sha',
    'HEAD:lib': 'lib-sha',
    'base:bin': 'bin-sha',
    'HEAD:bin': 'bin-sha',
    'base:scripts': 'scripts-sha',
    'HEAD:scripts': 'scripts-sha',
    'base:skills': 'skills-sha',
    'HEAD:skills': 'skills-sha',
    'base:docs': 'docs-sha',
    'HEAD:docs': 'docs-sha',
    'base:specs': 'specs-sha',
    'HEAD:specs': 'specs-sha',
    'base:tests': 'tests-sha',
    'HEAD:tests': 'tests-sha',
  };
  return { ...map, ...overrides };
}

test('声明映射确定性：同一输入两次解析完全一致', () => {
  const opts = {
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['lib/review-governance.js'],
    _readTreeSha: treeReader(baseTreeMap()),
  };
  const a = vt.resolveAffectedVerifyTree(opts);
  const b = vt.resolveAffectedVerifyTree(opts);
  assert.deepStrictEqual(a, b);
  assert.deepStrictEqual(a.affected_evidence_dimensions, ['authority_semantics', 'guidance_vs_obligation', 'scope_coverage', 'semantic_alignment']);
});

test('命中子树给出受影响单测 / Proof 叶 / 证据维度', () => {
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['lib/workflows/authentic-review.js', 'tests/unit/verify-tree-l2.test.js'],
    _readTreeSha: treeReader(baseTreeMap({
      'base:lib/workflows': 'wf-base',
      'HEAD:lib/workflows': 'wf-head',
      'base:tests': 'tests-base',
      'HEAD:tests': 'tests-head',
    })),
  });
  const ids = out.subtrees.filter(s => s.changed).map(s => s.id);
  assert.deepStrictEqual(ids, ['review-runtime', 'tests']);
  assert.ok(out.affected_unit_tests.includes('tests/unit/verify-tree-l2.test.js'));
  assert.ok(out.affected_unit_tests.includes('tests/unit/review-retry-budget.test.js'));
  assert.ok(out.affected_proof_leaves.includes('specs/archive/verification-harness/proofs/cli-surface-proof.json'));
  assert.ok(out.affected_evidence_dimensions.includes('typed_state_rule'));
});

test('未变子树写入 not_applicable（reason=unchanged_subtree + tree_sha），命中维度不剪枝', () => {
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['lib/review-governance.js'],
    _readTreeSha: treeReader(baseTreeMap()),
  });
  const na = new Map(out.not_applicable.map(item => [item.evidence_id, item]));
  // P1-1：LoopX 跨切面必填维度永久禁剪，即使声明它的子树未变。
  assert.strictEqual(na.has('default_off_isolation'), false, 'default_off_isolation 属跨切面必填维度，禁止剪枝');
  assert.strictEqual(na.has('behavior_change_disclosure'), false, 'behavior_change_disclosure 属跨切面必填维度，禁止剪枝');
  assert.ok(na.has('typed_state_rule'), '非必填且所有声明者未变 -> 可剪枝');
  assert.strictEqual(na.get('typed_state_rule').reason, 'unchanged_subtree');
  assert.strictEqual(na.get('typed_state_rule').tree_sha, 'wf-sha');
  assert.strictEqual(na.get('typed_state_rule').subtree_id, 'review-runtime');
  assert.strictEqual(na.has('authority_semantics'), false, '命中子树声明的维度不得剪枝');
  assert.strictEqual(na.has('scope_coverage'), false, '命中的 governance 声明了 scope_coverage');
  for (const item of out.not_applicable) {
    assert.match(String(item.tree_sha), /^[a-z0-9-]+-sha$/);
    assert.strictEqual(item.status, 'not_applicable');
  }
});

test('P1-1：lib/workflows-only 变更不得误剪任何跨切面必填维度', () => {
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['lib/workflows/authentic-review.js'],
    _readTreeSha: treeReader(baseTreeMap({
      'base:lib/workflows': 'wf-base',
      'HEAD:lib/workflows': 'wf-head',
      'base:lib': 'lib-base',
      'HEAD:lib': 'lib-head',
      'base:lib/review-governance.js': 'gov-sha',
      'HEAD:lib/review-governance.js': 'gov-sha',
    })),
  });
  const ids = new Set(out.not_applicable.map(item => item.evidence_id));
  for (const dim of [
    'authority_semantics',
    'semantic_alignment',
    'default_off_isolation',
    'domain_neutrality',
    'behavior_change_disclosure',
    'guidance_vs_obligation',
  ]) {
    assert.strictEqual(ids.has(dim), false, `${dim} 不得被主机剪枝`);
  }
  // core-lib supertree 的 lib tree sha 已变化，必须计入 changedDims。
  assert.ok(out.affected_evidence_dimensions.includes('default_off_isolation'));
  assert.ok(out.affected_evidence_dimensions.includes('domain_neutrality'));
  assert.strictEqual(out.missing_tree_proof.includes('lib'), false, '已变化的 supertree 不是缺证明');
});

test('P1-1/P2-6：tests-only 变更反向映射 owner 子树，必填维度不得被剪枝', () => {
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['tests/unit/verify-tree-l2.test.js'],
    _readTreeSha: treeReader(baseTreeMap({
      'base:tests': 'tests-base',
      'HEAD:tests': 'tests-head',
    })),
  });
  const runtime = out.subtrees.find(s => s.id === 'review-runtime');
  assert.strictEqual(runtime.changed, true, '修改 owner 声明的单测必须标记 owner 子树受影响');
  assert.deepStrictEqual(runtime.changed_test_files, ['tests/unit/verify-tree-l2.test.js']);
  assert.ok(runtime.unit_tests.includes('tests/unit/verify-tree-l2.test.js'));
  assert.ok(runtime.unit_tests.includes('tests/unit/review-retry-budget.test.js'));
  assert.ok(out.affected_unit_tests.includes('tests/unit/verify-tree-l2.test.js'));
  const ids = new Set(out.not_applicable.map(item => item.evidence_id));
  for (const dim of [
    'authority_semantics',
    'semantic_alignment',
    'default_off_isolation',
    'domain_neutrality',
    'behavior_change_disclosure',
    'guidance_vs_obligation',
  ]) {
    assert.strictEqual(ids.has(dim), false, `${dim} 不得被主机剪枝`);
  }
});

test('P2-4：base_oid 合法时优先锚定不可变 oid，非法时 fail-closed 不剪枝', () => {
  const baseOid = 'a'.repeat(40);
  const seenRefs = [];
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseOid,
    headRef: 'HEAD',
    changedFiles: ['lib/review-governance.js'],
    _readTreeSha: (repo, ref, subtreePath) => {
      seenRefs.push(ref);
      const key = `${ref}:${subtreePath}`;
      return baseTreeMap({ [`${baseOid}:lib/workflows`]: 'wf-sha' })[key] ?? null;
    },
  });
  assert.strictEqual(out.base_ref, baseOid);
  assert.strictEqual(out.base_oid, baseOid);
  assert.ok(seenRefs.every(ref => ref === baseOid || ref === 'HEAD'), '所有树解析必须锚定 base_oid/HEAD');
  assert.ok(out.not_applicable.length > 0);

  const invalid = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseOid: 'main',
    headRef: 'HEAD',
    changedFiles: ['lib/review-governance.js'],
    _readTreeSha: () => 'sha',
  });
  assert.strictEqual(invalid.base_ref, '');
  assert.strictEqual(invalid.base_oid, null);
  assert.deepStrictEqual(invalid.not_applicable, [], '无可信 base_oid 时禁止剪枝');
});

test('tree hash 不可得时保守不剪枝，并记录 missing_tree_proof', () => {
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['lib/review-governance.js'],
    _readTreeSha: treeReader(baseTreeMap({
      'base:lib/workflows': null,
      'HEAD:lib/workflows': null,
    })),
  });
  assert.ok(out.missing_tree_proof.includes('lib/workflows'));
  const ids = out.not_applicable.map(i => i.evidence_id);
  assert.strictEqual(ids.includes('state_projection_counterfactuals'), false, '无树证明的 review-runtime 维度不得剪枝');
  assert.strictEqual(ids.includes('typed_state_rule'), false, 'tests 子树虽未变，但与缺证明的 review-runtime 共享该维度，禁止剪枝');
  assert.strictEqual(ids.includes('default_off_isolation'), false, '跨切面必填维度永久禁剪');
});

test('未命中任何已知子树时保守不剪枝（例如仅 README）', () => {
  const out = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['README.md'],
    _readTreeSha: treeReader(baseTreeMap()),
  });
  assert.strictEqual(out.subtrees.some(s => s.changed), false);
  assert.deepStrictEqual(out.not_applicable, []);
});

test('changedFiles 缺省时使用注入的 git diff 列举；纯函数不写盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-tree-pure-'));
  const before = fs.readdirSync(dir);
  try {
    let listed = 0;
    const out = vt.resolveAffectedVerifyTree({
      repoRoot: dir,
      baseRef: 'base',
      headRef: 'HEAD',
      _listChangedFiles: () => { listed += 1; return ['lib/workflows/review.js']; },
      _readTreeSha: treeReader(baseTreeMap({
        'base:lib/workflows': 'a',
        'HEAD:lib/workflows': 'b',
      })),
    });
    assert.strictEqual(listed, 1);
    assert.deepStrictEqual(out.changed_files, ['lib/workflows/review.js']);
    assert.deepStrictEqual(fs.readdirSync(dir), before, '解析过程零状态写入');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyPath / isGeneratedPath 覆盖源码、测试、文档、配置与生成物', () => {
  assert.strictEqual(vt.classifyPath('src/a.js'), 'source');
  assert.strictEqual(vt.classifyPath('tests/unit/a.test.js'), 'test');
  assert.strictEqual(vt.classifyPath('docs/a.md'), 'docs');
  assert.strictEqual(vt.classifyPath('package.json'), 'config');
  assert.strictEqual(vt.classifyPath('specs/archive/verification-harness/proofs/cli-surface-proof.json'), 'generated');
  assert.strictEqual(vt.classifyPath('package-lock.json'), 'generated');
  assert.strictEqual(vt.isGeneratedPath('dist/app.min.js'), true);
  assert.strictEqual(vt.isGeneratedPath('lib/app.js'), false);
});

test('partitionDiff：生成物移至 pr.generated.diff，主 diff 仅保留可读变更 + 精确 stat 摘要', () => {
  const diff = makeDiff([
    { file: 'lib/workflows/review.js', added: 'const readable = true;' },
    { file: 'tests/unit/review-retry-budget.test.js', added: 'assert.ok(true);' },
    { file: 'docs/design/x.md', added: 'doc line' },
    { file: 'specs/archive/verification-harness/proofs/cli-surface-proof.json', added: '{"proof":true}' },
    { file: 'package-lock.json', added: '"lockfileVersion": 3' },
  ]);
  const part = vt.partitionDiff(diff);
  assert.ok(part.groups.source.includes('lib/workflows/review.js'));
  assert.ok(part.groups.test.includes('tests/unit/review-retry-budget.test.js'));
  assert.ok(part.groups.docs.includes('docs/design/x.md'));
  assert.deepStrictEqual(part.groups.generated, [
    'package-lock.json',
    'specs/archive/verification-harness/proofs/cli-surface-proof.json',
  ]);
  assert.match(part.readableDiff, /const readable = true;/);
  assert.doesNotMatch(part.readableDiff, /"lockfileVersion": 3/);
  assert.doesNotMatch(part.readableDiff, /"proof":true/);
  assert.match(part.generatedDiff, /"lockfileVersion": 3/);
  assert.match(part.readableDiff, /机器生成文件已移至只读沙箱 `pr\.generated\.diff`/);
  const proofStat = part.generatedStats.find(s => s.file.endsWith('cli-surface-proof.json'));
  assert.ok(proofStat && proofStat.additions === 1 && proofStat.bytes > 0);
});

test('buildDiffSandboxFiles / renderDiffIndex：分组 + VerifyTree 命中子树 + 定向验证命令', () => {
  const diff = makeDiff([
    { file: 'lib/workflows/verify-tree.js', added: 'const x = 1;' },
    { file: 'specs/archive/verification-harness/proofs/cli-surface-proof.json', added: '{}' },
  ]);
  const tree = vt.resolveAffectedVerifyTree({
    repoRoot: '/nonexistent',
    baseRef: 'base',
    headRef: 'HEAD',
    changedFiles: ['lib/workflows/verify-tree.js'],
    _readTreeSha: treeReader(baseTreeMap({
      'base:lib/workflows': 'a',
      'HEAD:lib/workflows': 'b',
    })),
  });
  const files = vt.buildDiffSandboxFiles(diff, tree);
  assert.match(files['diff-index.md'], /## 源码（1）/);
  assert.match(files['diff-index.md'], /## 机器生成物（1）/);
  assert.match(files['diff-index.md'], /VerifyTree L2 命中子树/);
  assert.match(files['diff-index.md'], /`review-runtime`/);
  assert.match(files['diff-index.md'], /node --test .*verify-tree-l2\.test\.js/);
  // 生成物文件名只允许出现在顶部 stat 摘要，正文 diff 必须移出主 pr.diff。
  assert.match(files['pr.diff'], /机器生成文件已移至只读沙箱/);
  assert.doesNotMatch(files['pr.diff'], /diff --git a\/specs\/archive\/verification-harness\/proofs\//);
  assert.match(files['pr.generated.diff'], /diff --git a\/specs\/archive\/verification-harness\/proofs\//);

  const noGen = vt.buildDiffSandboxFiles(makeDiff([{ file: 'lib/a.js', added: 'x' }]), tree);
  assert.strictEqual(noGen['pr.generated.diff'], null);
  assert.match(noGen['pr.diff'], /lib\/a\.js/);
});

test('evidence-builder 主机剪枝：允许 not_applicable 的维度确定性写成 verified + tree_sha', () => {
  const contract = {
    evidence_requirements: [
      {
        evidence_id: 'scope_coverage',
        fields: ['reason'],
        verdict_values: ['covered', 'not_applicable'],
      },
      {
        evidence_id: 'authority_semantics',
        fields: ['reason'],
        verdict_values: ['preserved', 'not_applicable'],
      },
    ],
  };
  const plan = { required_evidence_ids: ['scope_coverage', 'authority_semantics'] };
  const evidence = buildEvidenceGraph({
    contract,
    plan,
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'scope_coverage', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'review-runtime' },
      { evidence_id: 'authority_semantics', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'cli-surface' },
    ],
  });
  assert.strictEqual(evidence.scope_coverage.status, 'verified');
  assert.strictEqual(evidence.scope_coverage.verdict, 'not_applicable');
  assert.strictEqual(evidence.scope_coverage.pruned, true);
  assert.strictEqual(evidence.scope_coverage.tree_sha, 'abc123');
  assert.match(evidence.scope_coverage.reason, /unchanged_subtree/);
  assert.strictEqual(evidence.authority_semantics.status, 'unverified', '跨切面必填维度即使给出 tree 证明也不得剪枝');
});

test('P1-1：LoopX 跨切面必填维度即使 unchanged 也不得被主机剪枝', () => {
  const required = [
    'authority_semantics',
    'semantic_alignment',
    'default_off_isolation',
    'domain_neutrality',
    'behavior_change_disclosure',
    'guidance_vs_obligation',
  ];
  const contract = {
    evidence_requirements: required.map(id => ({
      evidence_id: id,
      fields: ['reason'],
      verdict_values: ['preserved', 'not_applicable'],
    })),
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: required },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: required.map(id => ({ evidence_id: id, reason: 'unchanged_subtree', tree_sha: 'abc123' })),
  });
  for (const id of required) {
    assert.strictEqual(evidence[id].status, 'unverified', `${id} 不得被剪枝`);
    assert.notStrictEqual(evidence[id].verdict, 'not_applicable', `${id} 不得写成 N/A`);
  }
});

test('P1-2：模型实质 verdict 不得被 host prune 覆盖成 not_applicable', () => {
  const contract = {
    evidence_requirements: [
      { evidence_id: 'scope_coverage', fields: ['reason'], verdict_values: ['covered', 'not_applicable'] },
      { evidence_id: 'authority_semantics', fields: ['reason'], verdict_values: ['preserved', 'not_applicable'] },
    ],
  };
  const plan = { required_evidence_ids: ['scope_coverage', 'authority_semantics'] };
  const evidence = buildEvidenceGraph({
    contract,
    plan,
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {
      scope_coverage: { status: 'verified', verdict: 'misleading' },
      authority_semantics: { status: 'verified', verdict: 'misleading' },
    },
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'scope_coverage', reason: 'unchanged_subtree', tree_sha: 'abc123' },
      { evidence_id: 'authority_semantics', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.strictEqual(evidence.scope_coverage.status, 'unverified', '实质 verdict 必须 fail-closed 保留 unverified');
  assert.notStrictEqual(evidence.scope_coverage.verdict, 'not_applicable');
  assert.strictEqual(evidence.authority_semantics.status, 'unverified');
  assert.notStrictEqual(evidence.authority_semantics.verdict, 'not_applicable');
});

test('P1-2：模型行缺失或显式 N/A 时才允许 host prune', () => {
  const contract = {
    evidence_requirements: [
      { evidence_id: 'scope_coverage', fields: ['reason'], verdict_values: ['covered', 'not_applicable'] },
      { evidence_id: 'state_projection_counterfactuals', fields: ['reason'], verdict_values: ['covered', 'not_applicable'] },
    ],
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: ['scope_coverage', 'state_projection_counterfactuals'] },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {
      state_projection_counterfactuals: { status: 'not_applicable', verdict: 'not_applicable', reason: 'no state projection changes' },
    },
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'scope_coverage', reason: 'unchanged_subtree', tree_sha: 'abc123' },
      { evidence_id: 'state_projection_counterfactuals', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.strictEqual(evidence.scope_coverage.status, 'verified');
  assert.strictEqual(evidence.scope_coverage.pruned, true);
  assert.strictEqual(evidence.state_projection_counterfactuals.pruned, undefined, '模型已显式 N/A 时采用模型行');
});

test('evidence-builder 主机剪枝：契约不允许 not_applicable 时保持 unverified', () => {
  const contract = {
    evidence_requirements: [
      {
        evidence_id: 'scope_coverage',
        fields: ['reason'],
        verdict_values: ['covered', 'intentional_change_validated'],
      },
    ],
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: ['scope_coverage'] },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'scope_coverage', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.strictEqual(evidence.scope_coverage.status, 'unverified');
});

test('F3 主机剪枝：结构化/枚举/数组字段不得接收自由文本', () => {
  const contract = {
    evidence_requirements: [
      {
        evidence_id: 'scope_coverage',
        fields: ['scope_coverage', 'verdict'],
        verdict_values: ['covered', 'not_applicable'],
        scope_coverage: {
          fields: ['decision', 'reason', 'cases'],
          decision_values: ['not_applicable', 'verified', 'overbroad', 'not_yet_proven'],
          applicable_fields: ['cases'],
          case_ids: ['covered_subject', 'scope_escape_attempt'],
          case_fields: ['case_id', 'status'],
          case_statuses: ['passed', 'failed', 'unverified', 'not_applicable'],
        },
      },
      {
        evidence_id: 'decision_text_assessment',
        fields: ['decision_text_assessment', 'verdict'],
        verdict_values: ['equivalent', 'not_applicable'],
        decision_text_assessment: {
          fields: ['verdict', 'checked_scope', 'reason'],
          verdict_values: ['equivalent', 'not_applicable'],
          applicable_fields: ['clause_comparisons'],
        },
      },
      {
        evidence_id: 'typed_state_rule',
        fields: ['state_classification_rule', 'matching_mechanism', 'typed_contract_or_enum'],
        // P2-B / ADR-0033 D10：顶层契约必须显式声明 not_applicable 才允许主机写成 N/A。
        verdict_values: ['preserved', 'not_applicable'],
      },
    ],
  };
  const plan = { required_evidence_ids: ['scope_coverage', 'decision_text_assessment', 'typed_state_rule'] };
  const evidence = buildEvidenceGraph({
    contract,
    plan,
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'scope_coverage', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'review-runtime' },
      { evidence_id: 'decision_text_assessment', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'review-runtime' },
      { evidence_id: 'typed_state_rule', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'tests' },
    ],
  });

  // scope_coverage 子契约的必填 fields 含 cases[]（无法凭空构造合法数组）-> fail-closed unverified。
  assert.strictEqual(evidence.scope_coverage.status, 'unverified');
  assert.strictEqual(evidence.scope_coverage.pruned, true);
  assert.strictEqual(evidence.scope_coverage.tree_sha, 'abc123');
  assert.strictEqual(typeof evidence.scope_coverage.scope_coverage, 'undefined', '不得把自由文本塞进结构化字段');
  assert.match(evidence.scope_coverage.reason, /unchanged_subtree/);

  // decision_text_assessment 子契约支持 not_applicable -> 构造合法嵌套对象，而非字符串。
  assert.strictEqual(evidence.decision_text_assessment.status, 'verified');
  assert.strictEqual(evidence.decision_text_assessment.pruned, true);
  const dta = evidence.decision_text_assessment.decision_text_assessment;
  assert.ok(dta && typeof dta === 'object', 'decision_text_assessment 必须是对象');
  assert.strictEqual(dta.verdict, 'not_applicable');
  assert.ok(typeof dta.reason === 'string' && dta.reason.length > 0);
  assert.ok(typeof dta.checked_scope === 'string' && dta.checked_scope.length > 0);

  // 纯标量维度仍可确定性剪枝为 verified + not_applicable。
  assert.strictEqual(evidence.typed_state_rule.status, 'verified');
  assert.strictEqual(evidence.typed_state_rule.verdict, 'not_applicable');
  assert.match(evidence.typed_state_rule.state_classification_rule, /unchanged_subtree/);
});

test('F3 主机剪枝：顶层契约无 not_applicable 枚举时输出 unverified 而非伪造形状', () => {
  const contract = {
    evidence_requirements: [
      {
        evidence_id: 'observable_semantics',
        fields: ['scope_coverage', 'decision_text_assessment', 'verdict'],
        verdict_values: ['equivalent', 'intentional_change_validated', 'unintended_drift', 'not_yet_proven'],
        scope_coverage: {
          fields: ['decision', 'reason'],
          decision_values: ['not_applicable', 'verified', 'overbroad', 'not_yet_proven'],
          applicable_fields: ['cases'],
          case_ids: ['covered_subject'],
          case_fields: ['case_id', 'status'],
        },
        decision_text_assessment: {
          fields: ['verdict', 'checked_scope', 'reason'],
          verdict_values: ['equivalent', 'not_applicable'],
        },
      },
    ],
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: ['observable_semantics'] },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'observable_semantics', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.strictEqual(evidence.observable_semantics.status, 'unverified');
  assert.strictEqual(typeof evidence.observable_semantics.scope_coverage, 'undefined', '不得伪造 scope_coverage');
  assert.strictEqual(typeof evidence.observable_semantics.decision_text_assessment, 'undefined', '不得伪造 decision_text_assessment');
});

test('P2-B 回归：契约条目省略 verdict_values 时主机剪枝必须 fail-closed 为 unverified', () => {
  // Codex Round 3 探针：typed_state_rule 只声明 fields，不声明 verdict_values。
  // 旧实现让 hostPrunableRequirement 返回 true，输出 { status:'verified', verdict:'not_applicable' }，
  // 违反 ADR-0033 D10（顶层契约未声明 not_applicable 时不得宣称 not_applicable）。
  const contract = {
    evidence_requirements: [
      { evidence_id: 'typed_state_rule', fields: ['state_classification_rule', 'verdict'] },
    ],
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: ['typed_state_rule'] },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'typed_state_rule', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'tests' },
    ],
  });
  assert.strictEqual(evidence.typed_state_rule.status, 'unverified');
  assert.notStrictEqual(evidence.typed_state_rule.verdict, 'not_applicable', '不得伪造契约未声明的裁决值');
  assert.strictEqual(evidence.typed_state_rule.pruned, true, '仍须留下剪枝证明');
  assert.strictEqual(evidence.typed_state_rule.tree_sha, 'abc123');
  assert.match(evidence.typed_state_rule.reason, /unchanged_subtree/);
});

test('P2-B 回归：verdict_values 显式不含 not_applicable 时同样 fail-closed', () => {
  const contract = {
    evidence_requirements: [
      { evidence_id: 'typed_state_rule', fields: ['state_classification_rule', 'verdict'], verdict_values: ['preserved', 'drifted'] },
    ],
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: ['typed_state_rule'] },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'typed_state_rule', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.strictEqual(evidence.typed_state_rule.status, 'unverified');
  assert.notStrictEqual(evidence.typed_state_rule.verdict, 'not_applicable');
});

test('Stage 1 提示词：主机已剪枝维度从必填清单移除并显式说明', () => {
  const ar = require('../../skills/code-review/scripts/authentic-review.js');
  const prompt = ar.buildNativePrompt({
    pr: 1,
    headOid: 'a'.repeat(40),
    branch: 'feat/x',
    motivation: 'm',
    reviewTemplate: { sections: [{ label: '动机', minimum_prose_characters: 1, agent_instruction: 'do' }], output_hint: 'hint' },
    reviewPlan: { required_evidence_ids: ['scope_coverage', 'authority_semantics'] },
    evidenceCommands: [],
    evidenceText: '',
    diff: '',
    priorFindings: [],
    evidenceContract: {
      evidence_requirements: [
        { evidence_id: 'scope_coverage', fields: ['reason'], verdict_values: ['covered', 'not_applicable'] },
        { evidence_id: 'authority_semantics', fields: ['reason'], verdict_values: ['preserved', 'not_applicable'] },
      ],
    },
    remoteChecks: [],
    remoteChecksError: null,
    artifactManifest: null,
    prunedEvidence: [
      { evidence_id: 'scope_coverage', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.match(prompt, /## 主机已剪枝（未变子树，无需填写）/);
  assert.match(prompt, /scope_coverage.*unchanged_subtree.*abc123/);
  const requiredLine = prompt.match(/## 评审范围 evidence（required_evidence_ids）\n(.+)/)[1];
  assert.doesNotMatch(requiredLine, /scope_coverage/);
  assert.match(requiredLine, /authority_semantics/);
});

test('repoHasGit 在普通目录与 git 目录上的判定', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-tree-git-'));
  try {
    assert.strictEqual(vt.repoHasGit(dir), false);
    fs.mkdirSync(path.join(dir, '.git'));
    assert.strictEqual(vt.repoHasGit(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
