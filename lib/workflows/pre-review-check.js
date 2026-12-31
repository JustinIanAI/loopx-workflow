// @ts-check
'use strict';

/**
 * Pre-review admission gate (ADR-0034 D1).
 *
 * Runs the deterministic, network-free slice of the VerifyTree *before* a PR
 * is opened or a review is dispatched, so a broken L0/L1 leaf fails in <2s
 * instead of after a full review round trip. There is deliberately no model
 * call and no `npm run test` here: this is the cheap aggregate.
 *
 * Layered contract (P1-1):
 *   - L0 (always): the five sub-0.5s static checks (`syntax-and-hygiene`,
 *     `arch-layer-boundary`, `adr-and-context-index`, `write-scope-guard`,
 *     `pr-structured-consistency`) are *executed live*. They never require a
 *     runtime receipt file on disk, so committing evidence after `check` cannot
 *     re-lock the review entry.
 *   - L1: every *changed* L1 node must be vouched by one of two equivalent
 *     sources:
 *       A. `.loopx/state/gate-results*.json` (local or cross-worktree, never
 *          Git-tracked) with all four gates green **and** either
 *          `head === current HEAD` or
 *          `verify_tree_source_digest === current source digest` (legacy
 *          `acceptable_tree_source_digest` only when the verify key is absent); or
 *       B. remote GitHub CI on this exact HEAD with both `Four Gates` and
 *          `Proof Freshness` SUCCESS (when PR/remote check data is supplied).
 *     `stale` / `failed` node receipts always block. A missing local
 *     `.loopx/state` is **not** an inert bypass: with neither source green the
 *     gate fails closed unless the caller explicitly passes
 *     `--allow-unverified-gates` (which waives only missing/unavailable
 *     receipts). `pr create/update` intentionally runs L0-only before Gate1.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  TREE,
  LAYERS,
  testsForChangedFiles,
  getNode,
  computeNodeInputDigest,
  validateNode,
  VerifyTreeProtocolError,
} = require('../domain/verify-tree');
const {
  readVerifyTreeReceipts,
  verifyTreeReceiptDir,
  gateReceiptPath,
  readRefDigest,
  computeVerifyTreeSourceDigest,
} = require('./gate-cache');
const { discoverBaseRef, isLoopxWorkflowSourceTree } = require('../paths');
const { checkAdrIndex, runSyntaxAndHygiene, runGovernanceInvariants, runVerifyTreeDriftGuards } = require('../infra/acceptance-rules');
const { extractContractWriteScopes, buildCheckVerdict } = require('../write-scope-guard');
const binding = require('../contract-binding');
const { normalizeIssueGoalId } = require('../feature-identity'), { isRemoteSourceBPassed, remoteSourceBLabel } = require('../domain/status-checks');

const GATE_NAMES = ['typecheck', 'lint', 'build', 'test'];
// VerifyTree node receipts that represent a completed execution. Anything
// else (`failed`, `unavailable`) is handled explicitly; an unknown enum is
// fail-closed as `unverified` (F3).
//
// P2 (Codex Round 3): `recorded` is NOT a success status. `check.js:324` writes
// `status: 'recorded'` when a Proof's `overall_status` is not `passed` (e.g.
// `partial`), and design.md §8.2.3 defines `recorded = 保留待裁决` — pending
// adjudication, never an admission pass. Keeping it here let a partial Proof
// clear the L1 gate; removing it makes such a receipt `unverified` and blocks.
const SUCCESSFUL_RECEIPT_STATUS = new Set(['passed']);
const L0_NODES = TREE.filter((node) => node.layer === LAYERS.L0);

/**
 * Resolve an explicit base ref, falling back to `origin/<base>` and then the
 * remote default. Never hardcodes `main`; an unresolvable ref is an error.
 * @param {string} root
 * @param {string} [base]
 * @returns {string}
 */
/** @param {string} root @returns {string} */
function rootCommit(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-list', '--max-parents=0', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split('\n').filter(Boolean).pop() || '';
  } catch (_) { return ''; }
}

function resolveBaseRef(root, base) {
  const exists = (ref) => {
    try {
      execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { stdio: 'ignore' });
      return true;
    } catch (_) { return false; }
  };
  const explicit = String(base || '').trim();
  if (!explicit) {
    try { return discoverBaseRef(root); } catch (_) { /* fall back to a local default branch */ }
    for (const ref of ['main', 'master']) if (exists(ref)) return ref;
    const rootRef = rootCommit(root);
    if (rootRef) return rootRef;
    throw new Error('无法解析远程默认基线：origin/HEAD / origin/main / origin/master 与本地 main/master 均不存在');
  }
  const candidates = [explicit];
  if (!explicit.startsWith('origin/')) candidates.push(`origin/${explicit}`);
  // `main`/`master` are synonyms for the default branch; a checkout that only
  // has the other spelling must still resolve. When no default branch exists at
  // all, compare against the root commit — the most conservative (never empty)
  // base, so a branch rename cannot turn the gate inert.
  if (/^(?:origin\/)?(?:main|master)$/.test(explicit)) {
    candidates.push('main', 'master', 'origin/main', 'origin/master');
  }
  for (const ref of candidates) {
    if (exists(ref)) return ref;
  }
  if (/^(?:origin\/)?(?:main|master)$/.test(explicit)) {
    const rootRef = rootCommit(root);
    if (rootRef) return rootRef;
  }
  throw new Error(`无法解析基线 '${explicit}'（本地与 origin/${explicit} 均不存在）`);
}

/**
 * Collect changed files against an explicit base ref.
 *
 * P1-2: a git failure is a hard error, never a silent `[]`. Swallowing it makes
 * the whole gate vacuous (0 changed files => 0 affected nodes).
 *
 * @param {string} root
 * @param {string} base
 * @returns {string[]}
 */
function collectChangedFiles(root, base) {
  if (!base) {
    throw new Error('collectChangedFiles 需要显式 base ref（拒绝 HEAD~1 与硬编码 main）');
  }
  const out = execFileSync('git', ['-C', root, 'diff', '--name-only', `${base}...HEAD`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  });
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

/**
 * `.loopx/state` directories that may hold a gate receipt: this worktree first,
 * then the canonical main checkout resolved through `git --git-common-dir`
 * (ADR-0027). Runtime state is never Git-tracked.
 * @param {string} root
 * @returns {string[]}
 */
function gateStateDirs(root) {
  const dirs = [path.join(root, '.loopx', 'state')];
  try {
    const common = execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const absCommon = path.resolve(root, common);
    const mainRoot = path.dirname(absCommon);
    const mainState = path.join(mainRoot, '.loopx', 'state');
    if (mainState !== dirs[0]) dirs.push(mainState);
  } catch (_) { /* bare checkout without git: only the local dir */ }
  return dirs;
}

/**
 * Read the aggregate four-gate receipt (source A).
 *
 * Accepts a green receipt when its `head` equals the current HEAD **or** its
 * `verify_tree_source_digest` equals the current source digest (so a pure
 * docs/evidence commit can reuse the code gate). Field precedence is one-way:
 * when the `verify_tree_source_digest` key exists it is the only digest
 * considered — even when empty or mismatched — and the legacy
 * `acceptable_tree_source_digest` is consulted only when that key is absent.
 * A receipt whose HEAD cannot be resolved is never treated as same-head
 * (P3-15 fail-closed).
 *
 * @param {string} root
 * @param {string} [expectedHead] reviewed target HEAD (e.g. PR `headRefOid`).
 *   When supplied, a `head`-based receipt only counts when its `head` equals this
 *   target — never merely the worktree's local HEAD (F4 / Codex Round 2). The
 *   digest fast path is unaffected.
 * @returns {{ present: boolean, passed: boolean, head: string, source: string }}
 */
function readFourGateReceipt(root, expectedHead) {
  const candidates = [];
  let present = false;
  for (const stateDir of gateStateDirs(root)) {
    let entries = [];
    try { entries = fs.readdirSync(stateDir); } catch (_) { continue; }
    for (const name of entries) {
      if (/^gate-results.*\.json$/.test(name)) {
        present = true;
        candidates.push(path.join(stateDir, name));
      }
    }
  }
  let head = '';
  try {
    head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) {}
  const boundHead = String(expectedHead || head || '').trim();
  let activeDigest = '';
  try { activeDigest = computeVerifyTreeSourceDigest(root); } catch (_) {}
  for (const file of candidates) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const gates = Array.isArray(data.gates) ? data.gates : [];
      const allPassed = GATE_NAMES.every((name) => gates.some(
        (/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0,
      ));
      if (!allPassed) continue;
      const sameHead = Boolean(boundHead) && Boolean(data.head)
        && String(data.head).toLowerCase() === boundHead.toLowerCase();
      const hasVerifyDigest = Object.prototype.hasOwnProperty.call(data, 'verify_tree_source_digest');
      const sourceDigest = hasVerifyDigest ? data.verify_tree_source_digest : data.acceptable_tree_source_digest;
      const digestMatch = Boolean(sourceDigest) && Boolean(activeDigest)
        && String(sourceDigest) === activeDigest;
      if (sameHead || digestMatch) {
        return {
          present: true,
          passed: true,
          head: String(data.head || boundHead || head),
          source: sameHead ? 'head' : 'source-digest',
        };
      }
    } catch (_) { /* ignore malformed receipt */ }
  }
  return { present, passed: false, head: boundHead || head, source: '' };
}

// ---------------------------------------------------------------------------
// L0 live checks (executed in-process / via short-lived static scripts)
// ---------------------------------------------------------------------------

/**
 * @param {string} root
 * @returns {{ ok: boolean, violations: string[] }}
 */
function runArchGuard(root) {
  const script = path.join(root, 'scripts', 'arch-guard.js');
  if (!fs.existsSync(script)) return { ok: true, violations: [] };
  try {
    execFileSync(process.execPath, [script], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60 * 1000,
    });
    return { ok: true, violations: [] };
  } catch (err) {
    const raw = String((err && (err.stderr || err.message)) || '').trim();
    const violations = raw ? raw.split('\n').map((s) => s.replace(/^\[arch-guard\]\s*/, '').trim()).filter(Boolean) : ['arch-guard 失败'];
    return { ok: false, violations };
  }
}

/**
 * Live write-scope check: every capsule contract's `Allowed Write Scope` must be
 * well-formed, and when a feature is known the S0 selector picks the unique
 * scope contract (strict frozen slice anchor or legacy main contract). Strict
 * mode also enforces the frozen-anchor immutable lock by content/digest.
 * @param {string} root
 * @param {{
 *   feature?: string, changedFiles?: string[], sliceId?: string, prRole?: string, branch?: string,
 *   baseBranch?: string, baseBranchError?: string, prBaseRef?: string, prMeta?: any, goalId?: string,
 *   registryPath?: string, gateMetadata?: any, cliSlice?: string, cliRole?: string, ctx?: any,
 *   readLoopxJson?: Function, originSnapshot?: Record<string, any>, originCache?: Record<string, any>,
 * }} opts
 * @returns {{ ok: boolean, violations: string[] }}
 */
function runWriteScopeGuard(root, opts = {}) {
  const violations = [];
  const originSnapshot = (opts.originSnapshot && typeof opts.originSnapshot === 'object' ? opts.originSnapshot : null)
    || (opts.originCache && typeof opts.originCache === 'object' ? opts.originCache : null)
    || (opts.ctx && typeof opts.ctx === 'object' && opts.ctx.originSnapshot && typeof opts.ctx.originSnapshot === 'object' ? opts.ctx.originSnapshot : null)
    || {};
  // A candidate/current branch must never impersonate a trusted baseline
  // (`--base <candidateBranch>` or origin/HEAD pointing at the candidate):
  // that would make the diff empty and hide capsule deletion / write-scope
  // violations. Normal default branches (`main`/`trunk`/`develop`/`release/*`)
  // remain valid baselines.
  const evaluatedBranch = String(opts.branch || '').trim() || binding.currentBranch(root);
  const baselineFeatureHint = String(opts.feature || '').trim()
    || binding.parseBranchIdentity(evaluatedBranch).feature;
  let baselineViolation = String(opts.baseBranchError || '');
  if (!baselineViolation && opts.baseBranch) {
    baselineViolation = binding.baselineRefRejection(root, opts.baseBranch, evaluatedBranch, {
      allowDefaultSelf: true, prBaseRef: opts.prBaseRef || '', feature: baselineFeatureHint, originSnapshot,
    });
  }
  if (!baselineViolation) {
    baselineViolation = binding.defaultBaselineRejection(root, evaluatedBranch, { allowDefaultSelf: true, originSnapshot });
  }
  if (baselineViolation) {
    violations.push(`SLICE_ANCHOR_UNVERIFIED: ${baselineViolation}，拒绝将其作为可信基线`);
  }
  const featuresDir = path.join(root, 'specs', 'features');
  let features = [];
  try {
    features = fs.readdirSync(featuresDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch (_) { features = []; }
  for (const feature of features) {
    const contract = path.join(featuresDir, feature, '04-contract.md');
    if (!fs.existsSync(contract)) continue;
    let text = '';
    try { text = fs.readFileSync(contract, 'utf8'); } catch (_) { continue; }
    const extracted = extractContractWriteScopes(text);
    if (!extracted.ok) violations.push(`${feature}: ${extracted.error}`);
  }
  // A PR head branch may look like feature/<name> without any feature capsule
  // in this checkout (offline review fixtures, non-feature PRs). A deleted
  // worktree capsule must NOT disable the guard when trusted baseline trees or
  // trusted Gate1 freeze evidence still contain the feature; only when every
  // trusted source also lacks it is the feature not applicable. Invalid
  // identities and conflicting feature signals are rejected before any
  // applicability early-return so they can never masquerade as "no capsule".
  const requestedFeature = String(opts.feature || '');
  const branchFeature = binding.parseBranchIdentity(opts.branch || '').feature;
  const rawMeta = opts.prMeta && typeof opts.prMeta === 'object' ? opts.prMeta : {};
  const metaFeature = typeof rawMeta.feature === 'string' ? rawMeta.feature.trim() : '';
  const metaGoalId = normalizeIssueGoalId(String(rawMeta.goal_id || ''));
  const metaIssueConflict = Boolean(metaFeature && /^issue-[0-9]+-goal$/.test(metaGoalId));
  const featureSignals = [requestedFeature, metaFeature, branchFeature].filter(Boolean);
  const uniqueFeatureSignals = [...new Set(featureSignals)];
  const invalidFeature = featureSignals.find((f) => !binding.isSafeFeature(f));
  const featureConflicted = uniqueFeatureSignals.length > 1;
  if (metaIssueConflict) {
    violations.push(`GOAL_BINDING_CONFLICT: PR loopx-meta 冲突: feature=${metaFeature} 与 Issue Goal=${metaGoalId} 不得并存`);
  }
  if (invalidFeature) {
    violations.push(`FEATURE_IDENTITY_INVALID: 非法 feature 名称：${invalidFeature}，拒绝跳过写范围与冻结锚点守卫`);
  } else if (featureConflicted) {
    violations.push(`SLICE_IDENTITY_CONFLICT: feature 信号冲突（${uniqueFeatureSignals.join(' / ')}），拒绝跳过写范围与冻结锚点守卫`);
  }
  // Preserve callers that intentionally clear feature (legacy pr create/update
  // sets feature: ''); a conflict still falls back to branch feature so an
  // unrelated --feature cannot disable the branch-feature guard.
  const effectiveFeature = invalidFeature
    ? ''
    : (featureConflicted ? (branchFeature || requestedFeature || metaFeature) : requestedFeature);
  const evidenceCtx = opts.ctx || (typeof opts.readLoopxJson === 'function'
    ? { projectRoot: root, registryPath: opts.registryPath || '', readLoopxJson: opts.readLoopxJson }
    : null);
  const featureApplicable = !invalidFeature && Boolean(effectiveFeature) && binding.isFeatureCapsuleApplicable({
    repoRoot: root,
    feature: effectiveFeature,
    baseBranch: opts.baseBranch || '',
    goalId: opts.goalId || '',
    registryPath: opts.registryPath || '',
    ctx: evidenceCtx,
    gateMetadata: opts.gateMetadata || null,
  });
  if (featureApplicable) {
    const guardMeta = featureConflicted && metaFeature && metaFeature !== effectiveFeature
      ? { ...rawMeta, feature: effectiveFeature }
      : (opts.prMeta || null);
    const live = binding.resolveLiveBinding({
      repoRoot: root,
      feature: effectiveFeature,
      branch: opts.branch || '',
      cliSlice: opts.sliceId || opts.cliSlice || '',
      cliRole: opts.prRole || opts.cliRole || '',
      prMeta: guardMeta,
      goalId: opts.goalId || '',
      registryPath: opts.registryPath || '',
      ctx: evidenceCtx,
      gateMetadata: opts.gateMetadata || null,
      baseBranch: opts.baseBranch || '',
      prBaseRef: opts.prBaseRef || '',
      originSnapshot,
    });
    const sel = live.selection;
    if (!sel.ok) {
      violations.push(`${sel.code}: ${sel.message}`);
    } else {
      let contractText = '';
      try { contractText = binding.readScopeContractText(root, effectiveFeature, sel); } catch (err) {
        violations.push(`${sel.strictScope ? 'SLICE_ANCHOR_UNVERIFIED' : 'SLICE_CONTRACT_MISSING'}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (sel.strictScope) {
        const lock = binding.checkFrozenAnchorImmutability({
          repoRoot: root,
          feature: effectiveFeature,
          approvedBaseRevision: sel.approvedBaseRevision,
          frozenAnchorDigests: live.trusted.frozenAnchorDigests,
          useWorktree: true,
        });
        if (!lock.ok) violations.push(lock.message);
      }
      if (contractText && Array.isArray(opts.changedFiles) && opts.changedFiles.length > 0) {
        const verdict = buildCheckVerdict({
          feature: effectiveFeature,
          contractText,
          repoRoot: root,
          changedPaths: opts.changedFiles,
          strictScope: sel.strictScope === true,
        });
        if (!verdict.ok && !verdict.skipped) {
          const detail = Array.isArray(verdict.path_violations) && verdict.path_violations.length
            ? `: ${verdict.path_violations.join(', ')}`
            : '';
          violations.push(`${verdict.message}${detail}`);
        }
      }
    }
  }
  // Cross-feature frozen capsule protection: renaming a branch to
  // feature/<other>/... must not let a diff modify/delete another strict
  // opt-in feature's frozen 00-04 anchors. Legacy features without a strict
  // baseline marker keep their existing compatibility path.
  const roleSignal = String(opts.prRole || opts.cliRole || rawMeta.pr_role || rawMeta.prRole || '');
  const sliceSignal = String(opts.sliceId || opts.cliSlice || rawMeta.slice_id || rawMeta.sliceId || '');
  const branchSeg = binding.parseBranchIdentity(opts.branch || '').segment;
  const branchSlice = binding.SLICE_IDS.includes(branchSeg) ? branchSeg : '';
  const noSliceSignal = (!sliceSignal || sliceSignal === 'spec') && !branchSlice;
  const isSpecAnchorRole = noSliceSignal && (!roleSignal || roleSignal === 'spec_anchor');
  const protectedByFeature = new Map();
  for (const file of (Array.isArray(opts.changedFiles) ? opts.changedFiles : [])) {
    const rel = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const m = /^specs\/features\/([^/]+)\/(?:0[0-4]-.*\.md|slices\/.*-contract\.md)$/.exec(rel);
    if (!m || !binding.isSafeFeature(m[1])) continue;
    if (!protectedByFeature.has(m[1])) protectedByFeature.set(m[1], []);
    protectedByFeature.get(m[1]).push(rel);
  }
  for (const [touchedFeature, paths] of protectedByFeature) {
    if (!binding.baselineHasStrictOptIn(root, touchedFeature, opts.baseBranch || '')) continue;
    const legalSpecAnchor = !invalidFeature && !featureConflicted
      && effectiveFeature === touchedFeature && isSpecAnchorRole;
    if (legalSpecAnchor) continue;
    violations.push(`SLICE_ANCHOR_MODIFIED: 跨 feature 冻结胶囊不可变（${touchedFeature} 在可信基线为 strict opt-in），当前 PR 非其合法 spec_anchor，禁止修改/删除: ${paths.join(', ')}`);
  }
  return { ok: violations.length === 0, violations };
}

/**
 * Strip Markdown fenced code blocks and inline code spans before scanning a PR
 * body for machine markers. `.github/PULL_REQUEST_TEMPLATE.md` documents the
 * marker with an inline backtick example (`<!-- loopx-meta: ... -->`); that
 * example is documentation, not a second marker, and must never be parsed as a
 * duplicate/invalid JSON violation (F1 / Codex Round 2).
 * @param {string} markdown
 * @returns {string}
 */
function stripMarkdownCode(markdown) {
  let text = String(markdown || '');
  // Fenced code blocks (``` or ~~~, 3+ chars); the closing fence matches the run.
  text = text.replace(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm, '');
  // An unterminated opening fence runs to the end of the document: ignore it.
  text = text.replace(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*$/m, '');
  // Inline code spans (`...`, ``...``); content cannot contain the same run and
  // must stay on a single line. P3 (Codex Round 3): `[^`]` also matched newlines,
  // so a single stray backtick in prose could pair with a later backtick and
  // swallow every real top-level marker in between. Restricting to `[^`\n]`
  // keeps inline stripping local to one line and never eats a following
  // `<!-- loopx-meta: ... -->` marker.
  text = text.replace(/`+[^`\n]*?`+/g, '');
  return text;
}

const SIX_QUESTION_LABELS = [
  '① 改什么与为什么',
  '② 改动思路与边界',
  '③ 怎么验证与可复跑命令',
  '④ Real-vs-Mock 覆盖与未测面',
  '⑤ 对主干风险与回滚',
  '⑥ 人类需决策项',
];

function sixQuestionSection(body) {
  const match = String(body || '').match(/^##\s+PR 六问[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  return match ? match[1] : '';
}

/**
 * 取 `### 验证矩阵` 段落正文（不含标题行，直到下一个二/三级标题）。
 * 生成器（renderPrBody）把矩阵放在 `## PR 六问` 之前，而 ensureSixQuestions
 * 会把六问追加到既有正文之后，因此矩阵位置不固定，必须在整篇正文上定位。
 * @param {string} body
 * @returns {string}
 */
function matrixSection(body) {
  const text = String(body || '');
  const heading = text.match(/^###\s+验证矩阵\s*$/m);
  if (!heading) return '';
  const rest = text.slice(heading.index + heading[0].length);
  const end = rest.search(/^#{2,3}\s/m);
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * V1.2 Wave 1B：PR 六问与 Real-vs-Mock 的离线静态契约。
 * - 生成器源码仍在渲染六问与 Real-vs-Mock 列（文件存在时）；
 * - 新格式 PR 正文（出现 `## PR 六问`）必须包含全部六问、Real-vs-Mock、
 *   `### 验证矩阵` 段落与矩阵列；矩阵可在六问之前（生成器输出）或之后
 *   （ensureSixQuestions 追加），两种顺序都必须接受（P1-1）；
 * - “已通过”在六问段落与验证矩阵段落内都禁止，避免静态伪造结果（P2-1/P1-1）；
 * - 无六问老 PR 正文保持兼容（不做字段强制），避免历史夹具误伤。
 * @param {string} root
 * @param {string} prBody
 * @returns {string[]}
 */
function checkSixQuestionContract(root, prBody) {
  const violations = [];
  const bodyGenerator = path.join(root, 'lib', 'pr', 'body-generator.js');
  const evidenceBuilder = path.join(root, 'lib', 'workflows', 'evidence-builder.js');
  if (fs.existsSync(bodyGenerator)) {
    const src = fs.readFileSync(bodyGenerator, 'utf8');
    if (!/PR 六问/.test(src)) violations.push('lib/pr/body-generator.js 不再渲染 PR 六问');
    if (!/Real-vs-Mock/.test(src)) violations.push('lib/pr/body-generator.js 不再渲染 Real-vs-Mock 列');
  }
  if (fs.existsSync(evidenceBuilder)) {
    const src = fs.readFileSync(evidenceBuilder, 'utf8');
    if (!/real_vs_mock/.test(src)) violations.push('lib/workflows/evidence-builder.js 验证矩阵缺少 real_vs_mock 列');
  }

  const body = stripMarkdownCode(String(prBody || ''));
  if (!/^##\s+PR 六问/m.test(body)) return violations;
  const section = sixQuestionSection(body);
  for (const label of SIX_QUESTION_LABELS) {
    if (!section.includes(label)) violations.push(`PR 六问缺少「${label}」`);
  }
  if (!/Real-vs-Mock/.test(section)) violations.push('PR 六问缺少 Real-vs-Mock 覆盖说明');
  if (/已通过/.test(section)) violations.push('PR 六问禁止静态伪造「已通过」；请写实测结果或 NOT_PROVIDED');

  // 矩阵位置由生成器决定（可能在六问之前），必须在整篇正文上定位。
  const matrix = matrixSection(body);
  if (!matrix) {
    violations.push('缺少「验证矩阵」段落（### 验证矩阵）');
  } else {
    const header = matrix.match(/^\s*(\|[^\n]*\|)\n\|[-: |]+\|/m);
    if (header && !/Real-vs-Mock/.test(header[1])) {
      violations.push('验证矩阵缺少 Real-vs-Mock 列（real / mock / not_applicable）');
    }
    if (/已通过/.test(matrix)) {
      violations.push('验证矩阵禁止静态伪造「已通过」；请写实测结果或 NOT_PROVIDED');
    }
  }
  return violations;
}

/**
 * PR structured markers are generated by `lib/workflows/pr.js` and parsed by
 * `lib/review-governance.js`. Validate the live contract (and, when a PR body is
 * supplied, its marker closure).
 * @param {string} root
 * @param {{ prBody?: string }} opts
 * @returns {{ ok: boolean, violations: string[] }}
 */
function runPrStructuredCheck(root, opts = {}) {
  const violations = [];
  const prPath = path.join(root, 'lib', 'workflows', 'pr.js');
  const govPath = path.join(root, 'lib', 'review-governance.js');
  if (!fs.existsSync(prPath) || !fs.existsSync(govPath)) return { ok: true, violations };
  const prSrc = fs.readFileSync(prPath, 'utf8');
  const govSrc = fs.readFileSync(govPath, 'utf8');
  if (!/loopx-meta/.test(prSrc)) violations.push('lib/workflows/pr.js 不再生成 loopx-meta 标记');
  if (!/loopx-impact/.test(prSrc)) violations.push('lib/workflows/pr.js 不再生成 loopx-impact 标记');
  if (!/parseTopicMarker/.test(govSrc)) violations.push('lib/review-governance.js 缺少 parseTopicMarker');

  const rawBody = typeof opts.prBody === 'string' ? opts.prBody : '';
  if (rawBody) {
    // F1: only scan text outside fenced blocks / inline code spans so template
    // examples like `<!-- loopx-meta: ... -->` are not mistaken for real markers.
    const body = stripMarkdownCode(rawBody);
    const metas = [...body.matchAll(/<!--\s*loopx-meta:\s*([\s\S]*?)\s*-->/g)];
    if (metas.length > 1) violations.push('PR 正文 loopx-meta 标记重复');
    for (const m of metas) {
      try {
        const parsed = JSON.parse(m[1]);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
      } catch (_) { violations.push('PR 正文 loopx-meta 标记不是合法 JSON'); }
    }
  }
  violations.push(...checkSixQuestionContract(root, rawBody));
  return { ok: violations.length === 0, violations };
}

const EXTERNAL_GOVERNANCE_SKIP_REASON = 'external-target-repo: governance-invariants-lint is loopx-workflow source-tree only';
const EXTERNAL_DRIFT_SKIP_REASON = 'external-target-repo: verify-tree-drift-guards is loopx-workflow source-tree only';
const EXTERNAL_PACKAGE_METADATA_SKIP_REASON = 'external-target-repo: package-metadata-guard is loopx-workflow source-tree only';
const EXTERNAL_USER_DOCS_SKIP_REASON = 'external-target-repo: user-docs-onboarding-guard is loopx-workflow source-tree only';

/**
 * Only a loopx-workflow source checkout/worktree (detected from the target
 * root itself, so a globally installed CLI still enforces source governance)
 * runs repo-level governance invariants and VerifyTree drift guards. External
 * repos skip them explicitly instead of failing or being misreported as PASS.
 * @param {string} root
 * @param {{ workflowRoot?: string }} [_opts]
 * @returns {boolean}
 */
function isWorkflowSourceTree(root, _opts = {}) {
  return isLoopxWorkflowSourceTree(root);
}

/**
 * Execute every L0 node live and return a per-node verdict map.
 * @param {string} root
 * @param {{
 *   changedFiles?: string[], feature?: string, prBody?: string, workflowRoot?: string,
 *   sliceId?: string, prRole?: string, branch?: string, baseBranch?: string, baseBranchError?: string,
 *   prBaseRef?: string, prMeta?: any, goalId?: string, registryPath?: string, gateMetadata?: any,
 *   cliSlice?: string, cliRole?: string, ctx?: any, readLoopxJson?: Function,
 *   originSnapshot?: Record<string, any>, originCache?: Record<string, any>,
 * }} [opts]
 * @returns {Record<string, { ok: boolean, violations: string[], skipped?: boolean, status?: string, reason?: string }>}
 */
function runL0Checks(root, opts = {}) {
  const results = {};
  const sourceTree = isWorkflowSourceTree(root, opts);
  try {
    results['syntax-and-hygiene'] = runSyntaxAndHygiene(root, Array.isArray(opts.changedFiles)
      ? { files: opts.changedFiles }
      : {});
  } catch (err) {
    results['syntax-and-hygiene'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
  }
  results['arch-layer-boundary'] = runArchGuard(root);
  try {
    // Only enforce bidirectionality when the repository actually keeps an ADR
    // index. `npm run lint` still fails closed on a missing README; the fast
    // pre-review gate stays usable for partial fixtures without one.
    results['adr-and-context-index'] = fs.existsSync(path.join(root, 'docs', 'adr', 'README.md'))
      ? checkAdrIndex(root)
      : { ok: true, violations: [] };
  } catch (err) {
    results['adr-and-context-index'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
  }
  try {
    results['write-scope-guard'] = runWriteScopeGuard(root, opts);
  } catch (err) {
    results['write-scope-guard'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
  }
  results['pr-structured-consistency'] = runPrStructuredCheck(root, opts);
  if (sourceTree) {
    try {
      // V1.1.2 KR1: the governance L0 node is a deterministic text scan, so it can
      // execute live in the cheap pre-review slice like the other L0 checks.
      results['governance-invariants-lint'] = runGovernanceInvariants(root, { verifyTestFiles: false });
    } catch (err) {
      results['governance-invariants-lint'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
    }
    try {
      // V1.2.1 KR1: terminology / retired-Proof / ADR-reference / anti-orphan
      // guards, all deterministic local scans (<1s).
      results['verify-tree-drift-guards'] = runVerifyTreeDriftGuards(root);
    } catch (err) {
      results['verify-tree-drift-guards'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
    }
    try {
      const { runPackageMetadataGuard } = require('../../scripts/package-metadata-guard');
      results['package-metadata-guard'] = runPackageMetadataGuard(root);
    } catch (err) {
      results['package-metadata-guard'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
    }
    try {
      const { runUserDocsOnboardingGuard } = require('../../scripts/user-docs-onboarding-guard');
      results['user-docs-onboarding-guard'] = runUserDocsOnboardingGuard(root);
    } catch (err) {
      results['user-docs-onboarding-guard'] = { ok: false, violations: [String(err instanceof Error ? err.message : err)] };
    }
  } else {
    results['governance-invariants-lint'] = {
      ok: true, skipped: true, status: 'skipped', reason: EXTERNAL_GOVERNANCE_SKIP_REASON, violations: [],
    };
    results['verify-tree-drift-guards'] = {
      ok: true, skipped: true, status: 'skipped', reason: EXTERNAL_DRIFT_SKIP_REASON, violations: [],
    };
    // Source-repo-only package/docs guards do not apply to external target
    // repos; report explicit skipped/not_applicable verdicts with reasons so
    // the CLI never prints PASS for checks that did not run.
    results['package-metadata-guard'] = {
      ok: true, skipped: true, status: 'skipped', applicable: false, reason: EXTERNAL_PACKAGE_METADATA_SKIP_REASON, violations: [],
    };
    results['user-docs-onboarding-guard'] = {
      ok: true, skipped: true, status: 'skipped', applicable: false, reason: EXTERNAL_USER_DOCS_SKIP_REASON, violations: [],
    };
  }
  return results;
}

// ---------------------------------------------------------------------------
// Pure evaluation
// ---------------------------------------------------------------------------

/**
 * Pure evaluation over an already-collected state snapshot.
 *
 * @param {{
 *   root: string,
 *   changedFiles?: string[],
 *   changedError?: string,
 *   receipts?: Record<string, any>,
 *   gate?: { present: boolean, passed: boolean, head: string, source?: string },
 *   remote?: { head?: string, fourGates?: string, proofFreshness?: string, requiredChecks?: { names: string[], allPassed: boolean } } | null,
 *   currentHead?: string,
 *   allowUnverifiedGates?: boolean,
 *   enforceL1?: boolean,
 *   readDigest?: (ref: string) => string | null,
 *   l0?: Record<string, { ok: boolean, violations: string[], skipped?: boolean, status?: string, reason?: string }>,
 * }} input
 * @returns {{
 *   ok: boolean,
 *   status: 'passed'|'failed'|'skipped',
 *   lines: string[],
 *   affected: string[],
 *   violations: string[],
 *   skipped_l0: Array<{ id: string, status: string, ok: boolean, reason: string }>,
 *   l0: Record<string, { ok: boolean, violations: string[], skipped?: boolean, status?: string, reason?: string }>,
 * }}
 */
function evaluatePreReview(input) {
  const lines = [];
  const violations = [];
  const readDigest = input.readDigest || ((ref) => readRefDigest(input.root, ref));

  // --- L0: protocol integrity ------------------------------------------------
  try {
    for (const node of TREE) validateNode(node);
    lines.push(`[✓] VerifyTree 协议完整（${TREE.length} 节点，checker/input_refs/output_refs 两两不相交）`);
  } catch (err) {
    const msg = err instanceof VerifyTreeProtocolError ? err.message : String(err && err.message ? err.message : err);
    violations.push(`VerifyTree 协议错误: ${msg}`);
  }

  // --- L0: live static checks ------------------------------------------------
  const l0 = input.l0 || {};
  // The five legacy L0 checks are always mandatory. `governance-invariants-lint`
  // is executed by `runL0Checks` in the real pre-review path; direct callers
  // that pass a legacy five-entry map (older integrations/tests) are not forced
  // to synthesize a verdict for it, but providing a failing verdict still blocks.
  const LEGACY_L0_REQUIRED = new Set([
    'syntax-and-hygiene', 'arch-layer-boundary', 'adr-and-context-index',
    'write-scope-guard', 'pr-structured-consistency',
  ]);
  const skippedL0 = [];
  for (const node of L0_NODES) {
    const verdict = l0[node.id];
    if (!verdict) {
      if (!LEGACY_L0_REQUIRED.has(node.id)) continue;
      violations.push(`${node.id}: L0 静态校验未执行`);
    } else if (verdict.skipped === true || verdict.status === 'skipped') {
      const reason = String(verdict.reason || 'not applicable for target repository');
      skippedL0.push({ id: node.id, status: 'skipped', ok: true, reason });
      lines.push(`[i] L0 ${node.id}: skipped (${reason})`);
    } else if (!verdict.ok) {
      const items = Array.isArray(verdict.violations) && verdict.violations.length ? verdict.violations : ['L0 校验失败'];
      violations.push(...items.map((v) => `${node.id}: ${v}`));
    } else {
      lines.push(`[✓] L0 ${node.id}`);
    }
  }

  if (input.changedError) {
    violations.push(`变更文件收集失败（fail-closed）: ${input.changedError}`);
  }

  // --- L1: changed-node freshness (dual-source) ------------------------------
  const allAffected = testsForChangedFiles(input.changedFiles || [], TREE).surfaces;
  const affected = allAffected.filter((id) => {
    const node = getNode(id);
    return Boolean(node) && node.layer !== LAYERS.L0;
  });
  const enforceL1 = input.enforceL1 !== false;
  const currentHead = String(input.currentHead || '').trim();
  const gateSource = String((input.gate && input.gate.source) || '').trim();
  const gateHead = String((input.gate && input.gate.head) || '').trim();
  const gatePassed = Boolean(input.gate && input.gate.passed);
  // F4: a `head`-based local receipt only vouches when it is bound to the
  // reviewed target head (`currentHead`, e.g. the PR `headRefOid`), never merely
  // the worktree's local HEAD. The digest fast path is head-independent.
  const gateBindsTarget = Boolean(currentHead) && gateHead.toLowerCase() === currentHead.toLowerCase();
  const sourceA = gatePassed && (gateSource === 'source-digest' || gateBindsTarget);
  const sourceB = isRemoteSourceBPassed(input.remote, currentHead);
  const l1Vouched = sourceA || sourceB;

  const nodeIssues = [];
  if (enforceL1) {
    for (const id of affected) {
      const node = getNode(id);
      if (!node) continue;
      const receipt = (input.receipts || {})[id];
      let state = 'ok';
      if (!receipt) state = 'missing';
      else if (receipt.status === 'failed') state = 'failed';
      else if (receipt.status === 'unavailable') state = 'unavailable';
      else if (!SUCCESSFUL_RECEIPT_STATUS.has(receipt.status)) state = 'unverified'; // unknown enum
      else {
        let digest = null;
        try { digest = computeNodeInputDigest(node, { readDigest }); } catch (_) {}
        // F3: an unreadable required input is `unavailable`, a receipt that does
        // not pin `source_digest` is `unverified`; neither may stay `ok`.
        if (digest === null) state = 'unavailable';
        else if (!receipt.source_digest) state = 'unverified';
        else if (String(receipt.source_digest) !== digest) state = 'stale';
      }

      if (state === 'failed') {
        nodeIssues.push({ id, state, detail: '运行时回执为 failed' });
      } else if (state === 'stale') {
        nodeIssues.push({ id, state, detail: '输入内容已漂移，回执过期' });
      } else if (state === 'missing' || state === 'unavailable' || state === 'unverified') {
        if (l1Vouched) continue;
        const detail = state === 'unavailable'
          ? '必填输入不可读或运行时回执为 unavailable'
          : state === 'unverified'
            ? '运行时回执缺少 source_digest 或状态未知'
            : '缺少运行时回执';
        nodeIssues.push({ id, state: 'unverified', detail });
      }
    }

    for (const issue of nodeIssues) {
      if (issue.state === 'unverified' && input.allowUnverifiedGates) {
        lines.push(`[WARN] ${issue.id}: ${issue.detail}（--allow-unverified-gates 放行）`);
        continue;
      }
      violations.push(`${issue.id}: ${issue.detail}`);
    }
    if (nodeIssues.length === 0 && affected.length) {
      const via = sourceA ? '本地四门禁收据' : sourceB ? `远端 CI（${remoteSourceBLabel(input.remote)}）` : '运行时节点回执';
      lines.push(`[✓] 受影响 L1 节点已由${via}确认: ${affected.join(', ')}`);
    }
  } else if (affected.length) {
    lines.push(`[i] pr 门禁仅执行 L0（Gate1 前不改写 L1 准入），跳过 L1 凭据校验（${affected.length} 个受影响节点）`);
  }

  if (!violations.length) lines.unshift(`[✓] 预审准入通过（L0 5 项 + 受影响 L1 节点 ${affected.length} 个）`);
  else lines.unshift(`[-] [FAIL-CLOSED] 预审准入失败（${violations.length} 项）`);

  return {
    ok: violations.length === 0,
    status: violations.length === 0 ? 'passed' : 'failed',
    lines,
    affected,
    violations,
    skipped_l0: skippedL0,
    l0,
  };
}

/**
 * @param {{ projectRoot: string, out?: (s: string) => void, errt?: (s: string) => void, readLoopxJson?: Function, originSnapshot?: Record<string, any> }} ctx
 * @param {{
 *   allowUnverifiedGates?: boolean,
 *   base?: string,
 *   quiet?: boolean,
 *   enforceL1?: boolean,
 *   feature?: string,
 *   prBody?: string,
 *   sliceId?: string,
 *   prRole?: string,
 *   branch?: string,
 *   prBaseRef?: string,
 *   prMeta?: any,
 *   goalId?: string,
 *   registryPath?: string,
 *   gateMetadata?: any,
 *   cliSlice?: string,
 *   cliRole?: string,
 *   currentHead?: string,
 *   remote?: { head?: string, fourGates?: string, proofFreshness?: string, requiredChecks?: { names: string[], allPassed: boolean } } | null,
 *   workflowRoot?: string,
 *   l0?: Record<string, { ok: boolean, violations: string[], skipped?: boolean, status?: string, reason?: string }>,
 *   readLoopxJson?: Function,
 *   originSnapshot?: Record<string, any>,
 *   originCache?: Record<string, any>,
 * }} [opts]
 */
function runPreReviewCheck(ctx, opts = {}) {
  const root = ctx.projectRoot;
  const out = ctx.out ? ctx.out.bind(ctx) : (s) => process.stdout.write(s);
  const errt = ctx.errt ? ctx.errt.bind(ctx) : (s) => process.stderr.write(s);

  let changedFiles = [];
  let changedError = '';
  let baseBranch = '';
  let baseBranchError = '';
  const explicitBase = String(opts.base || '').trim();
  const originSnapshot = (opts.originSnapshot && typeof opts.originSnapshot === 'object' ? opts.originSnapshot : null)
    || (opts.originCache && typeof opts.originCache === 'object' ? opts.originCache : null)
    || (ctx && typeof ctx === 'object' && ctx.originSnapshot && typeof ctx.originSnapshot === 'object' ? ctx.originSnapshot : null)
    || {};
  try {
    const baseRef = resolveBaseRef(root, opts.base);
    const evaluatedBranch = String(opts.branch || '').trim() || binding.currentBranch(root);
    // An implicit root-commit SHA fallback (offline single-branch fixtures with
    // no origin/HEAD or main/master) is a diff base only, never an explicit
    // --base assertion. Leave baseBranch empty so default baseline probing and
    // the no-capsule path behave normally; explicit SHA/candidate --base and a
    // candidate-pointing origin/HEAD still fail closed below.
    const implicitRootFallback = !explicitBase && /^[0-9a-fA-F]{7,40}$/.test(String(baseRef || '').trim());
    if (!implicitRootFallback) {
      const prBaseRef = String(opts.prBaseRef || '').trim();
      const verifyOrigin = Boolean(explicitBase) || Boolean(prBaseRef)
        || baseRef === 'origin/HEAD' || baseRef === 'refs/remotes/origin/HEAD';
      baseBranchError = binding.baselineRefRejection(root, baseRef, evaluatedBranch, {
        allowDefaultSelf: true, verifyOrigin, prBaseRef, feature: String(opts.feature || '').trim(), originSnapshot,
      });
      if (!baseBranchError) baseBranch = binding.trustedBaseBranchFromRef(root, baseRef);
    }
    changedFiles = collectChangedFiles(root, baseRef);
  } catch (err) {
    changedError = err instanceof Error ? err.message : String(err);
  }

  const receipts = readVerifyTreeReceipts(root);
  // F4: bind the local receipt to the reviewed target head when one is supplied
  // (the PR's `headRefOid`), not merely the worktree's local HEAD.
  const gate = readFourGateReceipt(root, String(opts.currentHead || '').trim());
  const currentHead = String(opts.currentHead || gate.head || '').trim();
  const l0 = opts.l0 || runL0Checks(root, {
    changedFiles, feature: opts.feature, prBody: opts.prBody, workflowRoot: opts.workflowRoot,
    sliceId: opts.sliceId, prRole: opts.prRole, branch: opts.branch,
    baseBranch, baseBranchError, prBaseRef: opts.prBaseRef, originSnapshot,
    prMeta: opts.prMeta, goalId: opts.goalId, registryPath: opts.registryPath,
    gateMetadata: opts.gateMetadata, cliSlice: opts.cliSlice, cliRole: opts.cliRole, ctx,
    readLoopxJson: typeof ctx.readLoopxJson === 'function' ? ctx.readLoopxJson : opts.readLoopxJson,
  });

  const result = evaluatePreReview({
    root,
    changedFiles,
    changedError,
    receipts,
    gate,
    remote: opts.remote || null,
    currentHead,
    allowUnverifiedGates: Boolean(opts.allowUnverifiedGates),
    // P1-1: `review` and the CLI enforce L1 fail-closed. `pr create/update`
    // intentionally runs L0-only before Gate1 (no gate receipt can exist yet),
    // so L1 enforcement is opt-in and defaults off for those legacy callers.
    enforceL1: opts.enforceL1 === true,
    l0,
  });

  if (!opts.quiet) {
    for (const line of result.lines) {
      if (line.startsWith('[-]') || line.startsWith('[WARN]')) errt(`${line}\n`);
      else out(`${line}\n`);
    }
    for (const violation of result.violations) errt(`    - ${violation}\n`);
  }
  return result;
}

/**
 * CLI entry:
 * `loopx-flow pre-review [--allow-unverified-gates] [--base <ref>] [--l0-only] [--json]`
 * @param {any} ctx
 * @param {string[]} argv
 */
function cmdPreReviewCheck(ctx, argv) {
  let allowUnverifiedGates = process.env.LOOPX_ALLOW_UNVERIFIED_GATES === '1';
  let l0Only = false;
  let base = '';
  let json = false;
  let feature = '';
  let sliceId = '';
  let prRole = '';
  let goalId = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--allow-unverified-gates') allowUnverifiedGates = true;
    else if (a === '--l0-only') l0Only = true;
    else if (a === '--base') base = argv[++i] || '';
    else if (a === '--json') json = true;
    else if (a === '--feature') feature = argv[++i] || '';
    else if (a === '--slice') sliceId = argv[++i] || '';
    else if (a === '--role') prRole = argv[++i] || '';
    else if (a === '--goal-id') goalId = argv[++i] || '';
  }
  const branch = ctx && typeof ctx.branch === 'function' ? ctx.branch() : binding.currentBranch(ctx.projectRoot);
  if (!feature) feature = binding.parseBranchIdentity(branch).feature || (ctx && typeof ctx.featureFromBranch === 'function' ? ctx.featureFromBranch(branch) : '');
  const result = runPreReviewCheck(ctx, {
    allowUnverifiedGates,
    base,
    quiet: json,
    enforceL1: !l0Only,
    feature,
    branch,
    sliceId,
    prRole,
    goalId,
    registryPath: ctx && ctx.registryPath ? ctx.registryPath : '',
  });
  if (json) ctx.out(JSON.stringify(result, null, 2) + '\n');
  return result.ok ? 0 : 1;
}

module.exports = {
  resolveBaseRef,
  collectChangedFiles,
  gateStateDirs,
  readFourGateReceipt,
  evaluatePreReview,
  isWorkflowSourceTree,
  runL0Checks,
  EXTERNAL_GOVERNANCE_SKIP_REASON,
  EXTERNAL_DRIFT_SKIP_REASON,
  EXTERNAL_PACKAGE_METADATA_SKIP_REASON,
  EXTERNAL_USER_DOCS_SKIP_REASON,
  runArchGuard,
  runWriteScopeGuard,
  runPrStructuredCheck,
  checkSixQuestionContract,
  runPreReviewCheck,
  cmdPreReviewCheck,
  GATE_NAMES,
  LAYERS,
  gateReceiptPath,
};
