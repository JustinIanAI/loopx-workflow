// @ts-check
'use strict';
/**
 * verify-tree.js — VerifyTree L2「按图索骥」静态依赖树与未变子树剪枝。
 *
 * 设计边界：
 *   - 纯静态、确定性：声明映射是数据，不含模型调用、不含网络请求、零状态写入。
 *   - 唯一的外部观测是只读 git 命令（`git diff --name-only` 与 `git rev-parse <ref>:<subtree>`）。
 *   - 只回答两个问题：
 *       1) 本 PR 命中了哪些 VerifyTree 子树（受影响单测 / Proof 叶 / 证据维度）；
 *       2) 哪些子树在本 PR 中完全未变（base tree sha === head tree sha），
 *          从而可把对应证据维度确定性写成 `not_applicable`（附 tree_sha 证明）。
 *   - Gate2 合入前的全量四门禁不受影响：本模块只服务局部开发/复审期的定向验证，
 *     以及审查期 Stage 1 的提示词剪枝。
 *
 * 本模块不写任何文件；`resolveAffectedVerifyTree` 可直接被 CLI 或复审脚本调用。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { splitFileDiffs, diffStats, HOST_PRUNABLE_JUDGMENT_IDS, LOOPX_REQUIRED_CROSS_CUTTING_DIMENSIONS } = require('./evidence-builder');

/**
 * 只有显式允许 `not_applicable` 的判断类证据维度才可被主机剪枝。
 * `problem_context` / `validation_matrix` / `changed_line_classification` /
 * `code_volume` / `symbol_map` 等主机事实或跨 PR 判断维度永不剪枝。
 * 白名单与 evidence-builder.js 共用同一份集合。
 */
const PRUNABLE_EVIDENCE_IDS = HOST_PRUNABLE_JUDGMENT_IDS;

/**
 * 纯静态声明：路径前缀 → VerifyTree 子树。
 * `files` 用于根目录配置文件的精确匹配；`prefix` 用于目录/文件前缀匹配。
 * 长前缀优先（见 resolveSubtreeForFile）。
 */
const VERIFY_TREE_DECLARATION = [
  {
    id: 'review-runtime',
    prefix: 'lib/workflows/',
    unit_tests: [
      'tests/unit/authentic-review-pipeline.test.js',
      'tests/unit/authentic-review-evidence.test.js',
      'tests/unit/review-pipeline-stage-state.test.js',
      'tests/unit/review-retry-budget.test.js',
      'tests/unit/review-salvage-disclosure.test.js',
      'tests/unit/review-pipeline-throttle.test.js',
      'tests/unit/verify-tree-l2.test.js',
    ],
    proof_leaves: ['specs/archive/verification-harness/proofs/cli-surface-proof.json'],
    evidence_dimensions: [
      'behavior_change_disclosure',
      'typed_state_rule',
      'guidance_vs_obligation',
      'state_projection_counterfactuals',
      'scope_coverage',
      'decision_text_assessment',
    ],
  },
  {
    id: 'governance',
    prefix: 'lib/review-governance.js',
    unit_tests: ['tests/unit/review-governance.test.js', 'tests/unit/review-governance-cli.test.js'],
    proof_leaves: [],
    evidence_dimensions: ['authority_semantics', 'semantic_alignment', 'scope_coverage', 'guidance_vs_obligation'],
  },
  {
    id: 'cli-surface',
    prefix: 'bin/',
    unit_tests: ['tests/unit/cli-surface.test.js'],
    proof_leaves: ['specs/archive/verification-harness/proofs/cli-surface-proof.json'],
    evidence_dimensions: ['authority_semantics', 'semantic_alignment'],
  },
  {
    id: 'core-lib',
    prefix: 'lib/',
    unit_tests: [],
    proof_leaves: [],
    evidence_dimensions: ['default_off_isolation', 'domain_neutrality', 'compatibility_assessment'],
  },
  {
    id: 'build-scripts',
    prefix: 'scripts/',
    unit_tests: [],
    proof_leaves: [],
    evidence_dimensions: ['default_off_isolation', 'behavior_change_disclosure'],
  },
  {
    id: 'skills',
    prefix: 'skills/',
    unit_tests: [],
    proof_leaves: ['specs/archive/verification-harness/proofs/cli-surface-proof.json'],
    evidence_dimensions: ['guidance_vs_obligation', 'semantic_alignment'],
  },
  {
    id: 'docs',
    prefix: 'docs/',
    unit_tests: [],
    proof_leaves: [],
    evidence_dimensions: ['domain_neutrality', 'guidance_vs_obligation', 'decision_text_assessment'],
  },
  {
    id: 'specs',
    prefix: 'specs/',
    unit_tests: [],
    proof_leaves: [],
    evidence_dimensions: ['semantic_alignment', 'guidance_vs_obligation'],
  },
  {
    id: 'tests',
    prefix: 'tests/',
    unit_tests: [],
    proof_leaves: [],
    evidence_dimensions: ['typed_state_rule', 'default_off_isolation'],
  },
  {
    id: 'root-config',
    files: ['package.json', 'loopx-workflow.config.json', 'package-lock.json'],
    unit_tests: [],
    proof_leaves: [],
    evidence_dimensions: ['compatibility_assessment', 'default_off_isolation'],
  },
];

/** 机器生成/低可读性大文件：审查期移出主 `pr.diff`，另存 `pr.generated.diff`。 */
const GENERATED_DIFF_PATTERNS = [
  /^specs\/archive\/verification-harness\/proofs\//,
  /^package-lock\.json$/,
  /^npm-shrinkwrap\.json$/,
  /^yarn\.lock$/,
  /^pnpm-lock\.yaml$/,
  /\.min\.(?:js|css)$/,
  /\.js\.map$/,
  /\.snap$/,
];

/** @param {string} file */
function normalizeRelPath(file) {
  return String(file || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^a\//, '')
    .replace(/^b\//, '')
    .trim();
}

/** @param {string} file */
function isGeneratedPath(file) {
  const rel = normalizeRelPath(file);
  if (!rel) return false;
  return GENERATED_DIFF_PATTERNS.some(re => re.test(rel));
}

/** @param {string} file @returns {'test'|'docs'|'generated'|'config'|'source'} */
function classifyPath(file) {
  const rel = normalizeRelPath(file);
  if (isGeneratedPath(rel)) return 'generated';
  if (/^tests\//.test(rel) || /\.test\.(?:js|mjs|cjs|ts)$/.test(rel)) return 'test';
  if (/^(?:docs|specs)\//.test(rel) || /\.(?:md|mdx)$/.test(rel)) return 'docs';
  if (/^(?:package\.json|package-lock\.json|tsconfig\.json|loopx-workflow\.config\.json|\.github\/)/.test(rel)) return 'config';
  return 'source';
}

/** @param {string} file @returns {any|null} */
function resolveSubtreeForFile(file) {
  const rel = normalizeRelPath(file);
  if (!rel) return null;
  let best = null;
  let bestLen = -1;
  for (const subtree of VERIFY_TREE_DECLARATION) {
    let hit = false;
    if (Array.isArray(subtree.files) && subtree.files.includes(rel)) hit = true;
    if (!hit && subtree.prefix && rel.startsWith(subtree.prefix)) hit = true;
    if (!hit) continue;
    const len = subtree.prefix ? subtree.prefix.length : rel.length;
    if (len > bestLen) {
      best = subtree;
      bestLen = len;
    }
  }
  return best;
}

/** @param {string} repoRoot @param {string} ref @param {string} subtreePath */
function defaultReadTreeSha(repoRoot, ref, subtreePath) {
  const target = `${ref}:${subtreePath}`;
  const r = spawnSync('git', ['-C', repoRoot, 'rev-parse', target], { encoding: 'utf8', timeout: 30000 });
  if (!r || r.status !== 0) return null;
  const sha = String(r.stdout || '').trim();
  return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
}

/** @param {string} repoRoot @param {string} baseRef @param {string} headRef */
function defaultListChangedFiles(repoRoot, baseRef, headRef) {
  const r = spawnSync('git', ['-C', repoRoot, 'diff', '--name-only', `${baseRef}...${headRef}`], {
    encoding: 'utf8',
    timeout: 60000,
  });
  if (!r || r.status !== 0) return null;
  return String(r.stdout || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

/** @param {any} subtree */
function subtreeTreePath(subtree) {
  if (subtree && subtree.prefix) return String(subtree.prefix).replace(/\/+$/, '');
  if (subtree && Array.isArray(subtree.files) && subtree.files.length === 1) return subtree.files[0];
  return '';
}

/**
 * 反向映射：声明的 unit_tests → owner 子树（P2-6 / ADR-0033 D6）。
 * 测试文件在 `resolveSubtreeForFile` 里会落到 `tests` 子树；反向映射保证
 * 修改某个 owner 声明的测试文件时，owner 子树也被标记为受影响。
 * @returns {Map<string, string[]>}
 */
function buildUnitTestOwnerMap() {
  const owners = new Map();
  for (const subtree of VERIFY_TREE_DECLARATION) {
    for (const test of subtree.unit_tests || []) {
      const rel = normalizeRelPath(test);
      if (!rel) continue;
      const list = owners.get(rel) || [];
      if (!list.includes(subtree.id)) list.push(subtree.id);
      owners.set(rel, list);
    }
  }
  return owners;
}

/**
 * 解析本 PR 命中的 VerifyTree 子树与可剪枝证据维度。
 * 纯函数：不写任何文件；只读 git。测试可通过 `_readTreeSha` / `_listChangedFiles` 注入。
 *
 * 剪枝不变量（P1-1 / ADR-0033 D1）：
 *   - `baseOid` 必须是不可变 commit oid；缺失/非法时 fail-closed（baseRef 置空，不剪枝）。
 *   - LoopX 跨切面必填维度永久禁剪。
 *   - 其余维度只有「所有声明该维度的子树都 unchanged」才可剪。
 *   - `changedDims` 纳入所有 tree_sha 发生变化的子树（含 core-lib 等 supertree）。
 *
 * @param {{repoRoot?: string, baseRef?: string, baseOid?: string, headRef?: string, changedFiles?: string[]|null,
 *          _readTreeSha?: (repoRoot: string, ref: string, subtreePath: string) => string|null,
 *          _listChangedFiles?: (repoRoot: string, baseRef: string, headRef: string) => string[]|null}} [opts]
 * @returns {{base_ref: string, base_oid: string|null, head_ref: string, changed_files: string[], subtrees: any[],
 *            affected_unit_tests: string[], affected_proof_leaves: string[],
 *            affected_evidence_dimensions: string[], not_applicable: any[],
 *            missing_tree_proof: string[]}}
 */
function resolveAffectedVerifyTree(opts = {}) {
  const repoRoot = opts.repoRoot || process.cwd();
  // P2-4：优先使用 packet 给出的精确不可变 base_oid；显式传入但非法时 fail-closed。
  const rawBaseOid = opts.baseOid === undefined ? undefined : String(opts.baseOid || '').trim();
  let baseRef;
  if (rawBaseOid === undefined) {
    baseRef = String(opts.baseRef || '');
  } else {
    baseRef = /^[0-9a-f]{40,64}$/i.test(rawBaseOid) ? rawBaseOid : '';
  }
  const headRef = String(opts.headRef || 'HEAD');
  const readTreeSha = typeof opts._readTreeSha === 'function' ? opts._readTreeSha : defaultReadTreeSha;
  const listChangedFiles = typeof opts._listChangedFiles === 'function'
    ? opts._listChangedFiles
    : defaultListChangedFiles;

  let changedFiles = Array.isArray(opts.changedFiles)
    ? opts.changedFiles.map(normalizeRelPath).filter(Boolean)
    : null;
  if (!changedFiles && baseRef) {
    const listed = listChangedFiles(repoRoot, baseRef, headRef);
    changedFiles = Array.isArray(listed) ? listed.map(normalizeRelPath).filter(Boolean) : [];
  }
  changedFiles = changedFiles || [];
  const unitTestOwners = buildUnitTestOwnerMap();

  /** @type {any[]} */
  const subtrees = [];
  /** @type {string[]} */
  const missingTreeProof = [];
  const changedBySubtree = new Set();
  const changedDims = new Set();

  for (const subtree of VERIFY_TREE_DECLARATION) {
    const matchedFiles = changedFiles.filter(file => resolveSubtreeForFile(file) === subtree);
    // P2-6：测试文件反向映射到 owner 子树，修改测试即视为 owner 受影响。
    const matchedUnitTests = changedFiles.filter((file) => {
      if (matchedFiles.includes(file)) return false;
      const owners = unitTestOwners.get(file);
      return Array.isArray(owners) && owners.includes(subtree.id);
    });
    const changed = matchedFiles.length > 0 || matchedUnitTests.length > 0;
    const treePath = subtreeTreePath(subtree);
    let baseTreeSha = null;
    let headTreeSha = null;
    if (baseRef && treePath) {
      baseTreeSha = readTreeSha(repoRoot, baseRef, treePath);
      headTreeSha = readTreeSha(repoRoot, headRef, treePath);
    }
    const treeProofComplete = Boolean(baseTreeSha && headTreeSha);
    const treeChanged = treeProofComplete && baseTreeSha !== headTreeSha;
    const unchanged = !changed && treeProofComplete && !treeChanged;
    // 只有「树证明取不到」才算缺证明；supertree（shas 变化但无文件直命中）不是缺证明。
    if (!changed && !treeProofComplete && treePath) missingTreeProof.push(treePath);
    if (changed || treeChanged) {
      changedBySubtree.add(subtree.id);
      for (const dim of subtree.evidence_dimensions || []) changedDims.add(dim);
    }
    const unitTests = [...new Set([
      ...(Array.isArray(subtree.unit_tests) ? subtree.unit_tests : []),
      ...matchedUnitTests,
    ])].sort();
    subtrees.push({
      id: subtree.id,
      prefix: subtree.prefix || '',
      files: Array.isArray(subtree.files) ? subtree.files.slice() : [],
      changed,
      tree_changed: treeChanged,
      unchanged,
      changed_files: matchedFiles,
      changed_test_files: matchedUnitTests,
      base_tree_sha: baseTreeSha,
      head_tree_sha: headTreeSha,
      unit_tests: unitTests,
      proof_leaves: Array.isArray(subtree.proof_leaves) ? subtree.proof_leaves.slice() : [],
      evidence_dimensions: Array.isArray(subtree.evidence_dimensions) ? subtree.evidence_dimensions.slice() : [],
    });
  }

  const affectedSubtrees = subtrees.filter(s => s.changed);
  const affectedUnitTests = [...new Set(affectedSubtrees.flatMap(s => s.unit_tests))].sort();
  const affectedProofLeaves = [...new Set(affectedSubtrees.flatMap(s => s.proof_leaves))].sort();
  const affectedDims = [...new Set(changedDims)].sort();

  // 每个维度由哪些子树声明；剪枝必须所有声明者都 unchanged。
  const declaringSubtrees = new Map();
  for (const subtree of subtrees) {
    for (const dim of subtree.evidence_dimensions) {
      const list = declaringSubtrees.get(dim) || [];
      list.push(subtree);
      declaringSubtrees.set(dim, list);
    }
  }

  const notApplicable = [];
  // 至少命中一个已知子树才允许剪枝；全部未命中（例如仅 README）保守不剪。
  if (affectedSubtrees.length > 0) {
    for (const subtree of subtrees) {
      if (!subtree.unchanged) continue;
      const treeSha = subtree.head_tree_sha;
      for (const dim of subtree.evidence_dimensions) {
        if (!PRUNABLE_EVIDENCE_IDS.has(dim)) continue;
        // P1-1：LoopX 跨切面必填维度永久禁止 host prune。
        if (LOOPX_REQUIRED_CROSS_CUTTING_DIMENSIONS.has(dim)) continue;
        if (changedDims.has(dim)) continue;
        const declarers = declaringSubtrees.get(dim) || [];
        if (!declarers.length || !declarers.every(item => item.unchanged)) continue;
        if (notApplicable.some(entry => entry.evidence_id === dim)) continue;
        notApplicable.push({
          evidence_id: dim,
          status: 'not_applicable',
          reason: 'unchanged_subtree',
          tree_sha: treeSha,
          subtree_id: subtree.id,
          subtree_prefix: subtree.prefix || (subtree.files || []).join(','),
        });
      }
    }
  }

  return {
    base_ref: baseRef,
    base_oid: rawBaseOid !== undefined && baseRef ? baseRef : null,
    head_ref: headRef,
    changed_files: changedFiles,
    subtrees,
    affected_unit_tests: affectedUnitTests,
    affected_proof_leaves: affectedProofLeaves,
    affected_evidence_dimensions: affectedDims,
    not_applicable: notApplicable,
    missing_tree_proof: [...new Set(missingTreeProof)].sort(),
  };
}

/**
 * 把 diff 按机器生成物拆分：`readableDiff` 只保留源码/测试/文档/配置，
 * `generatedDiff` 收纳生成物，`generatedStats` 给出精确行统计供主 diff 顶部摘要。
 *
 * @param {string} diff
 * @returns {{readableDiff: string, generatedDiff: string,
 *            generatedStats: Array<{file: string, additions: number, deletions: number, bytes: number}>,
 *            groups: Record<string, string[]>, stats: {additions: number, deletions: number}}}
 */
function partitionDiff(diff) {
  const text = String(diff || '');
  const fileDiffs = splitFileDiffs(text);
  const groups = { source: [], test: [], docs: [], config: [], generated: [] };
  const generatedStats = [];
  const readableParts = [];
  const generatedParts = [];
  for (const [file, fileDiff] of fileDiffs) {
    const kind = classifyPath(file);
    groups[kind].push(file);
    if (kind === 'generated') {
      const st = diffStats(fileDiff);
      generatedStats.push({
        file,
        additions: st.additions,
        deletions: st.deletions,
        bytes: Buffer.byteLength(fileDiff),
      });
      generatedParts.push(fileDiff);
    } else {
      readableParts.push(fileDiff);
    }
  }
  for (const key of Object.keys(groups)) groups[key].sort();
  const stats = diffStats(text);
  let readableDiff = readableParts.join('');
  if (generatedStats.length) {
    const summary = generatedStats
      .map(item => `- \`${item.file}\`: +${item.additions}/-${item.deletions} (${item.bytes} bytes)`)
      .join('\n');
    const header = [
      '# 机器生成文件已移至只读沙箱 `pr.generated.diff`（下列 stat 为精确摘要）',
      summary,
      '',
      '',
    ].join('\n');
    readableDiff = header + readableDiff;
  }
  return {
    readableDiff,
    generatedDiff: generatedParts.join(''),
    generatedStats,
    groups,
    stats,
  };
}

/**
 * 生成 `diff-index.md`：按源码/测试/文档/配置/生成物分组 + VerifyTree 命中子树清单 + 行统计。
 *
 * @param {ReturnType<typeof partitionDiff>} partition
 * @param {ReturnType<typeof resolveAffectedVerifyTree>|null} verifyTree
 * @returns {string}
 */
function renderDiffIndex(partition, verifyTree) {
  const p = partition || partitionDiff('');
  const lines = ['# PR Diff 导览索引（主机确定性生成）', ''];
  lines.push(`- 总变更：+${p.stats.additions}/-${p.stats.deletions}；文件 ${Object.values(p.groups).reduce((n, arr) => n + arr.length, 0)} 个`);
  lines.push('- 阅读顺序：先看本索引 → 再看 `pr.diff`（源码/测试/文档）→ 生成物按需查看 `pr.generated.diff`');
  lines.push('');
  const titles = [
    ['source', '源码'],
    ['test', '测试'],
    ['docs', '文档'],
    ['config', '配置'],
    ['generated', '机器生成物'],
  ];
  for (const [key, label] of titles) {
    const files = p.groups[key] || [];
    lines.push(`## ${label}（${files.length}）`);
    if (!files.length) {
      lines.push('(无)');
    } else {
      for (const file of files) {
        const gen = key === 'generated'
          ? p.generatedStats.find(item => item.file === file)
          : null;
        lines.push(gen
          ? `- \`${file}\` (+${gen.additions}/-${gen.deletions}, ${gen.bytes} bytes, 已移至 pr.generated.diff)`
          : `- \`${file}\``);
      }
    }
    lines.push('');
  }
  lines.push('## VerifyTree L2 命中子树');
  if (!verifyTree || !verifyTree.subtrees) {
    lines.push('(未解析：缺少 base/head ref 或 git 对象不可用)');
  } else {
    const affected = verifyTree.subtrees.filter(sub => sub.changed);
    if (!affected.length) {
      lines.push('(本 PR 未命中已知 VerifyTree 子树)');
    } else {
      for (const sub of affected) {
        lines.push(`- \`${sub.id}\`（${sub.prefix || (sub.files || []).join(', ')}）`);
        if (sub.unit_tests.length) lines.push(`  - 受影响单测：${sub.unit_tests.map(t => `\`${t}\``).join(', ')}`);
        if (Array.isArray(sub.changed_test_files) && sub.changed_test_files.length) {
          lines.push(`  - 变更测试（反向映射）：${sub.changed_test_files.map(t => `\`${t}\``).join(', ')}`);
        }
        if (sub.proof_leaves.length) lines.push(`  - 受影响 Proof：${sub.proof_leaves.map(t => `\`${t}\``).join(', ')}`);
        if (sub.evidence_dimensions.length) lines.push(`  - 受影响证据维度：${sub.evidence_dimensions.join(', ')}`);
      }
    }
    if (verifyTree.affected_unit_tests && verifyTree.affected_unit_tests.length) {
      lines.push('');
      lines.push(`**定向验证命令**：\`node --test ${verifyTree.affected_unit_tests.join(' ')}\``);
    }
    if (verifyTree.not_applicable && verifyTree.not_applicable.length) {
      lines.push('');
      lines.push('**宿主已剪枝（未变子树，无需手填）**：');
      for (const item of verifyTree.not_applicable) {
        lines.push(`- \`${item.evidence_id}\`: not_applicable（reason=unchanged_subtree, tree_sha=${item.tree_sha}）`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * 构建审查沙箱中的 diff 三件套。
 * @param {string} diff
 * @param {ReturnType<typeof resolveAffectedVerifyTree>|null} [verifyTree]
 * @returns {{'pr.diff': string, 'pr.generated.diff': string|null, 'diff-index.md': string}}
 */
function buildDiffSandboxFiles(diff, verifyTree) {
  const partition = partitionDiff(diff);
  return {
    'pr.diff': partition.readableDiff,
    'pr.generated.diff': partition.generatedStats.length ? partition.generatedDiff : null,
    'diff-index.md': renderDiffIndex(partition, verifyTree || null),
  };
}

/** 只读探测：仓库是否存在（供调用方决定是否尝试 git 解析）。 */
function repoHasGit(repoRoot) {
  try {
    return fs.existsSync(path.join(repoRoot, '.git'));
  } catch (_) {
    return false;
  }
}

module.exports = {
  VERIFY_TREE_DECLARATION,
  PRUNABLE_EVIDENCE_IDS,
  LOOPX_REQUIRED_CROSS_CUTTING_DIMENSIONS,
  GENERATED_DIFF_PATTERNS,
  normalizeRelPath,
  isGeneratedPath,
  classifyPath,
  resolveSubtreeForFile,
  buildUnitTestOwnerMap,
  resolveAffectedVerifyTree,
  partitionDiff,
  renderDiffIndex,
  buildDiffSandboxFiles,
  repoHasGit,
};
