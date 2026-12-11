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
  assert.ok(na.has('default_off_isolation'), 'core-lib 未变 -> 可剪枝');
  assert.strictEqual(na.get('default_off_isolation').reason, 'unchanged_subtree');
  assert.strictEqual(na.get('default_off_isolation').tree_sha, 'lib-sha');
  assert.strictEqual(na.get('default_off_isolation').subtree_id, 'core-lib');
  assert.strictEqual(na.has('authority_semantics'), false, '命中子树声明的维度不得剪枝');
  assert.strictEqual(na.has('scope_coverage'), false, '命中的 governance 声明了 scope_coverage');
  assert.ok(na.has('behavior_change_disclosure'), 'review-runtime 未变 -> 可剪枝');
  for (const item of out.not_applicable) {
    assert.match(String(item.tree_sha), /^[a-z0-9-]+-sha$/);
    assert.strictEqual(item.status, 'not_applicable');
  }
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
  assert.strictEqual(ids.includes('default_off_isolation'), true, '其它有树证明的未变子树仍可剪枝');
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
        evidence_id: 'domain_neutrality',
        fields: ['reason'],
        verdict_values: ['preserved', 'not_applicable'],
      },
      {
        evidence_id: 'authority_semantics',
        fields: ['reason'],
        verdict_values: ['preserved', 'not_applicable'],
      },
    ],
  };
  const plan = { required_evidence_ids: ['domain_neutrality', 'authority_semantics'] };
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
      { evidence_id: 'domain_neutrality', reason: 'unchanged_subtree', tree_sha: 'abc123', subtree_id: 'core-lib' },
    ],
  });
  assert.strictEqual(evidence.domain_neutrality.status, 'verified');
  assert.strictEqual(evidence.domain_neutrality.verdict, 'not_applicable');
  assert.strictEqual(evidence.domain_neutrality.pruned, true);
  assert.strictEqual(evidence.domain_neutrality.tree_sha, 'abc123');
  assert.match(evidence.domain_neutrality.reason, /unchanged_subtree/);
  assert.ok(evidence.domain_neutrality.fields === undefined || evidence.domain_neutrality.reason);
  assert.strictEqual(evidence.authority_semantics.status, 'unverified', '未提供 tree 证明的维度不得剪枝');
});

test('evidence-builder 主机剪枝：契约不允许 not_applicable 时保持 unverified', () => {
  const contract = {
    evidence_requirements: [
      {
        evidence_id: 'domain_neutrality',
        fields: ['reason'],
        verdict_values: ['preserved', 'intentional_change_validated'],
      },
    ],
  };
  const evidence = buildEvidenceGraph({
    contract,
    plan: { required_evidence_ids: ['domain_neutrality'] },
    diff: '',
    headOid: 'f'.repeat(40),
    pr: 1,
    motivation: '',
    validation: [],
    modelEvidence: {},
    repoRoot: '/nonexistent',
    notApplicable: [
      { evidence_id: 'domain_neutrality', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.strictEqual(evidence.domain_neutrality.status, 'unverified');
});

test('Stage 1 提示词：主机已剪枝维度从必填清单移除并显式说明', () => {
  const ar = require('../../skills/code-review/scripts/authentic-review.js');
  const prompt = ar.buildNativePrompt({
    pr: 1,
    headOid: 'a'.repeat(40),
    branch: 'feat/x',
    motivation: 'm',
    reviewTemplate: { sections: [{ label: '动机', minimum_prose_characters: 1, agent_instruction: 'do' }], output_hint: 'hint' },
    reviewPlan: { required_evidence_ids: ['domain_neutrality', 'authority_semantics'] },
    evidenceCommands: [],
    evidenceText: '',
    diff: '',
    priorFindings: [],
    evidenceContract: {
      evidence_requirements: [
        { evidence_id: 'domain_neutrality', fields: ['reason'], verdict_values: ['preserved', 'not_applicable'] },
        { evidence_id: 'authority_semantics', fields: ['reason'], verdict_values: ['preserved', 'not_applicable'] },
      ],
    },
    remoteChecks: [],
    remoteChecksError: null,
    artifactManifest: null,
    prunedEvidence: [
      { evidence_id: 'domain_neutrality', reason: 'unchanged_subtree', tree_sha: 'abc123' },
    ],
  });
  assert.match(prompt, /## 主机已剪枝（未变子树，无需填写）/);
  assert.match(prompt, /domain_neutrality.*unchanged_subtree.*abc123/);
  const requiredLine = prompt.match(/## 评审范围 evidence（required_evidence_ids）\n(.+)/)[1];
  assert.doesNotMatch(requiredLine, /domain_neutrality/);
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
