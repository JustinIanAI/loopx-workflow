// @ts-check
'use strict';

/**
 * PR lifecycle: create / preview / update / supersede / ready.
 */
const fs = require('node:fs'); const path = require('node:path');
const { FlowFailure, COLOR } = require('./runtime');
const auth = require('./auth-gate'); const preReview = require('./pre-review-check');
const binding = require('../contract-binding');
const { issueIdFromBranch, normalizeIssueId, normalizeIssueGoalId, parseBranchIdentity } = require('../feature-identity');
const { buildImpactMarkerPayload, compareImpactLevel } = require('../domain/impact-policy'); const { ensureSixQuestions } = require('../pr/body-generator');

const PR_HELP = `按照 LoopX PR #7545 官方标准生成双语 4-Part 描述。

用法:
  loopx-flow pr <create|preview|update|ready|supersede>
  loopx-flow pr create [feature] [--title "feat(...)"] [--base "main"] [--draft]
                       [--slice <id>] [--role spec_anchor|slice|full] [--covers-ac <AC>] [--write-scope <glob>]
  loopx-flow pr create --issue <id> [--goal-id <gid>] [--impact R0|R1|R2]
  loopx-flow pr create ... [--stack-on <pr>]   声明堆叠父 PR（仅当父 head 是当前 HEAD 祖先）
  loopx-flow pr supersede <pr> [--reason "..."] 同作者关闭旧 PR 并声明被后续交付取代
  loopx-flow pr preview [feature]
  loopx-flow pr update <pr_id> [feature] [--slice <id>] [--role ...] [--covers-ac ...] [--write-scope ...]
  loopx-flow pr ready <pr_id>
`;

/**
 * @param {string[]} argv
 * @param {Record<string, any>} flags
 */
function parseFlags(argv, flags) {
  /** @type {any} */
  const out = { positional: [], ...flags };
  if (!Array.isArray(out.passthrough)) out.passthrough = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('-')) { out.positional.push(a); continue; }
    let key = a;
    let val = null;
    if (a.includes('=')) { key = a.slice(0, a.indexOf('=')); val = a.slice(a.indexOf('=') + 1); }
    else if (Object.prototype.hasOwnProperty.call(flags, a) && typeof flags[a] === 'boolean') { out[a] = true; continue; }
    else if (Object.prototype.hasOwnProperty.call(flags, a) && flags[a] !== true) {
      if (i + 1 >= argv.length) throw new FlowFailure(`[-] 错误: ${a} 需要取值`);
      val = argv[++i];
    }
    if (!Object.prototype.hasOwnProperty.call(flags, key)) {
      if (a.includes('=')) { out.passthrough.push(a); continue; }
      out.passthrough.push(a);
      const knownBoolean = key === '--web' || key === '--fill' || key === '--recover' || key.startsWith('--no-');
      const next = argv[i + 1];
      if (!knownBoolean && next && !next.startsWith('-')) { out.passthrough.push(next); i += 1; }
      continue;
    }
    const current = out[key];
    if (Array.isArray(current)) current.push(val);
    else out[key] = val;
  }
  return out;
}

const PR_SCAN_VALUE_FLAGS = new Set([
  '--title', '--base', '--issue', '--goal-id', '--slice', '--role', '--covers-ac', '--write-scope',
  '--impact', '--contract-impact', '--contract-rationale', '--adr', '--regression', '--rollback', '--stack-on', '--feature',
]);

/** Minimal, positional-safe scan used before the main PR mutation pre-review. */
function scanPrArgs(rest) {
  const out = { positional: [], values: {}, booleans: {} };
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('-')) { out.positional.push(a); continue; }
    if (a.includes('=')) {
      const idx = a.indexOf('=');
      out.values[a.slice(0, idx)] = a.slice(idx + 1);
      continue;
    }
    if (PR_SCAN_VALUE_FLAGS.has(a)) { out.values[a] = rest[i + 1] || ''; i += 1; continue; }
    out.booleans[a] = true;
  }
  return out;
}

/** Snapshot-derived issue id (never trust local branch or --issue alone). */
function issueIdFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const headRef = String(snapshot.headRefName || '');
  const head = issueIdFromBranch(headRef);
  if (head) return head;
  const body = String(snapshot.body || '');
  const meta = auth.markerFromBody(body, 'meta');
  if (meta && typeof meta === 'object') {
    const goal = /^issue-([0-9]+)-goal$/.exec(normalizeIssueGoalId(String(meta.goal_id || '')));
    if (goal) {
      const metaFeature = typeof meta.feature === 'string' ? meta.feature.trim() : '';
      if (metaFeature) throw new FlowFailure(`[-] [FAIL-CLOSED] META_IDENTITY_CONFLICT: PR loopx-meta 冲突: feature=${metaFeature} 与 Issue Goal=${normalizeIssueGoalId(String(meta.goal_id || ''))} 不得并存。`);
      return normalizeIssueId(goal[1]);
    }
  }
  const impact = auth.markerFromBody(body, 'impact');
  if (impact && typeof impact === 'object' && !impact.__duplicate__ && /^[0-9]+$/.test(String(impact.issue || '').trim())) {
    return normalizeIssueId(String(impact.issue).trim());
  }
  return '';
}

/** @param {any} ctx @returns {string} */
function projectRegistryPath(ctx) {
  if (ctx && ctx.registryPath) return String(ctx.registryPath);
  const root = ctx && (ctx.goalProjectRoot || ctx.projectRoot) ? String(ctx.goalProjectRoot || ctx.projectRoot) : '';
  if (!root) return '';
  const fallback = path.join(root, '.loopx', 'registry.json');
  return fs.existsSync(fallback) ? fallback : '';
}

/** @param {string} ref */
function isFeatureBranchName(ref) {
  const raw = String(ref || '').trim();
  if (!raw) return false;
  if (parseBranchIdentity(raw).kind === 'feature') return true;
  if (binding.parseBranchIdentity(raw).feature) return true;
  return /^feature\//.test(raw);
}

/** @param {any} ctx @param {string} feature @returns {string} */
function featureContractText(ctx, feature) {
  if (!ctx || !feature) return '';
  const candidates = [];
  if (typeof ctx.featurePath === 'function') candidates.push(path.join(ctx.featurePath(feature), '04-contract.md'));
  else if (ctx.projectRoot) candidates.push(path.join(ctx.projectRoot, 'specs', 'features', feature, '04-contract.md'));
  if (typeof ctx.archivedFeaturePath === 'function') candidates.push(path.join(ctx.archivedFeaturePath(feature), '04-contract.md'));
  else if (ctx.projectRoot) candidates.push(path.join(ctx.projectRoot, 'specs', 'archive', feature, '04-contract.md'));
  for (const file of candidates) if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  return '';
}

/** Validate PR snapshot identity against the unified Resolver before any GitHub mutation. @param {any} snapshot @param {string} [explicitGoalId] @param {string} [registryPath] @param {string} [contractText] */
function assertSnapshotIdentityResolvable(snapshot, explicitGoalId = '', registryPath = '', contractText = '', projectRoot = '') {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new FlowFailure('[-] [FAIL-CLOSED] IDENTITY_UNRESOLVED: 缺少 PR snapshot，禁止在未知身份上执行 pr ready。');
  }
  assertSnapshotModeConsistent(snapshot);
  const headRef = String(snapshot.headRefName || '').trim();
  if (!headRef) {
    throw new FlowFailure('[-] [FAIL-CLOSED] IDENTITY_UNRESOLVED: PR snapshot 缺少 headRefName，禁止在未知分支身份上执行 pr ready。');
  }
  const branchIssue = issueIdFromBranch(headRef);
  const parsed = parseBranchIdentity(headRef);
  const featureRef = isFeatureBranchName(headRef);
  const branchFeature = branchIssue ? '' : (parsed.kind === 'feature' ? parsed.feature : (featureRef ? (binding.parseBranchIdentity(headRef).feature || '') : ''));
  let meta = auth.markerFromBody(snapshot.body || '', 'meta');
  let metaGoal = meta && typeof meta === 'object' ? normalizeIssueGoalId(String(meta.goal_id || '').trim()) : '';
  if (branchIssue && meta && typeof meta === 'object') {
    const goal = metaGoal;
    if (goal && !/^issue-[0-9]+-goal$/.test(goal) && !String(meta.feature || '').trim()) {
      const copy = { ...meta }; delete copy.goal_id; meta = copy; metaGoal = '';
    }
  }
  const metaFeatureDeclared = meta && typeof meta === 'object' && typeof meta.feature === 'string' ? meta.feature.trim() : '';
  let cliGoal = normalizeIssueGoalId(String(explicitGoalId || '').trim());
  if (!cliGoal && !metaGoal && !branchIssue && !branchFeature) {
    const snapIssue = issueIdFromSnapshot(snapshot);
    if (snapIssue) cliGoal = `issue-${normalizeIssueId(snapIssue)}-goal`;
  }
  const ident = require('../feature-identity').resolveFeatureIdentity({
    cliFeature: branchFeature,
    cliGoalId: cliGoal,
    prMeta: meta && typeof meta === 'object' ? meta : null,
    branch: headRef,
    contractText: String(contractText || ''),
    registryPath: (branchFeature || metaFeatureDeclared) ? String(registryPath || '').trim() : '',
    projectRoot: String(projectRoot || ''),
    mode: 'read',
  });
  if (!ident.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] ${ident.code}: ${ident.message}`);
  if ((branchFeature || (featureRef && !branchIssue)) && ident.kind === 'issue') {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature 分支 ${headRef} 不得绑定 Issue Goal ${ident.goal_id || ''}。`);
  }
}

/** Feature identity declared by the PR snapshot itself (Feature head branch or loopx-meta.feature). */
function declaredFeatureFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const headRef = String(snapshot.headRefName || '').trim();
  const parsed = parseBranchIdentity(headRef);
  if (parsed.kind === 'feature') return parsed.feature;
  const meta = auth.markerFromBody(String(snapshot.body || ''), 'meta');
  return meta && typeof meta === 'object' && typeof meta.feature === 'string' ? meta.feature.trim() : '';
}

/** Reject Feature identity + Issue delivery loopx-impact label before Feature is cleared for pre-review. */
function assertSnapshotModeConsistent(snapshot) {
  const feature = declaredFeatureFromSnapshot(snapshot);
  if (!feature) return;
  const impact = auth.markerFromBody(String((snapshot && snapshot.body) || ''), 'impact');
  if (!impact || typeof impact !== 'object') return;
  const rawIssue = impact.issue === undefined || impact.issue === null ? '' : normalizeIssueId(String(impact.issue).trim());
  if (!/^[0-9]+$/.test(rawIssue)) return;
  throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: 跨模式冲突：Feature 身份 ${feature}（Feature 分支或 loopx-meta.feature）与 loopx-impact Issue #${rawIssue} 标记并存；拒绝清空 Feature 并跳过写范围预审。`);
}

/** Snapshot-based issue-delivery detection (never trust local branch or --issue alone). */
function isIssueDeliverySnapshot(snapshot) {
  return Boolean(issueIdFromSnapshot(snapshot));
}

/** Parse a PR review target (feature/slice/role/meta) for the pre-mutation pre-review. @param {any} ctx @param {string} sub @param {string[]} rest @param {string} localBranch @param {any} [prefetchedSnapshot] */
function prReviewTarget(ctx, sub, rest, localBranch, prefetchedSnapshot = null) {
  const scanned = scanPrArgs(rest);
  const flags = scanned.values;
  let feature = flags['--feature'] || '';
  let prNo = '';
  if (sub === 'create') {
    if (!feature) feature = scanned.positional[0] || '';
  } else if (sub === 'update') {
    prNo = scanned.positional[0] || '';
    if (!feature) feature = scanned.positional[1] || '';
  } else if (sub === 'ready') {
    prNo = scanned.positional[0] || '';
  }
  let prMeta = null;
  let targetBranch = localBranch;
  let snapshot = null;
  let snapshotOk = false;
  if (prNo && /^[0-9]+$/.test(String(prNo)) && ctx.gh && typeof ctx.gh.getPrSnapshot === 'function') {
    try {
      const snap = prefetchedSnapshot ? { ok: true, pr: prefetchedSnapshot } : ctx.gh.getPrSnapshot(prNo);
      if (snap && snap.ok && snap.pr) {
        snapshot = snap.pr;
        snapshotOk = true;
        const meta = auth.markerFromBody(snap.pr.body, 'meta');
        if (meta && typeof meta === 'object') prMeta = meta;
        if (!feature && meta && typeof meta.feature === 'string') feature = meta.feature;
        if (snap.pr.headRefName) targetBranch = snap.pr.headRefName;
      }
    } catch (_) { /* pre-review will fail closed if selector cannot resolve */ }
  }
  if (snapshot && snapshotOk) assertSnapshotModeConsistent(snapshot);
  const targetRef = snapshot && typeof snapshot.headRefName === 'string' ? snapshot.headRefName.trim() : '';
  const explicitIssue = normalizeIssueId(flags['--issue'] || '');
  const explicitIssueValid = /^[0-9]+$/.test(explicitIssue);
  const targetIsIssue = Boolean((targetRef && issueIdFromBranch(targetRef)) || (snapshot && isIssueDeliverySnapshot(snapshot)) || (explicitIssueValid && (sub === 'create' || sub === 'update')));
  if (targetIsIssue) {
    feature = '';
  } else if (!feature) {
    if (targetRef) {
      const ti = parseBranchIdentity(targetRef);
      feature = ti.kind === 'feature' ? ti.feature : '';
    } else {
      const tb = parseBranchIdentity(targetBranch);
      const lb = parseBranchIdentity(localBranch);
      feature = (tb.kind === 'feature' ? tb.feature : '')
        || (lb.kind === 'feature' ? lb.feature : '')
        || (typeof ctx.featureFromBranch === 'function' ? ctx.featureFromBranch(localBranch) : '');
    }
  }
  let targetGoalId = normalizeIssueGoalId(flags['--goal-id'] || (prMeta && prMeta.goal_id ? String(prMeta.goal_id) : ''));
  if (!targetGoalId && targetIsIssue) {
    const targetIssue = issueIdFromSnapshot(snapshot) || issueIdFromBranch(targetRef) || (explicitIssueValid ? explicitIssue : '');
    if (targetIssue) targetGoalId = `issue-${targetIssue}-goal`;
  }
  return {
    feature,
    sliceId: flags['--slice'] || '',
    prRole: flags['--role'] || '',
    goalId: targetGoalId,
    prMeta,
    branch: targetBranch,
    prBaseRef: snapshot ? String(snapshot.baseRefName || '') : '',
    snapshot,
    snapshotOk,
    headRefOid: snapshot ? String(snapshot.headRefOid || '') : '',
  };
}

/** @param {any} ctx @param {any} target @param {string} branch @param {string[]} argv @param {{ currentHead?: string }} [opts] */
function runPrPreReview(ctx, target, branch, argv, opts = {}) {
  const scannedForMode = scanPrArgs(argv);
  // Legacy features keep the historical pr-create pre-review behaviour (no
  // feature-scoped diff verdict here; createPr still runs the main contract
  // guard + legacy 01~04 immutable check). Strict features run the selector,
  // strict scope verdict and frozen-anchor lock inside pre-review.
  let preFeature = target.feature;
  if (target.feature) {
    const probe = binding.resolveLiveBinding({
      repoRoot: ctx.projectRoot,
      feature: target.feature,
      branch: target.branch,
      cliSlice: target.sliceId,
      cliRole: target.prRole,
      prMeta: target.prMeta,
      goalId: target.goalId,
      registryPath: ctx.registryPath || '',
      ctx,
    });
    if (probe.selection.ok && probe.selection.strictScope === false) preFeature = '';
    // A local legacy repo without a trusted baseline cannot classify strict
    // opt-in; keep fail-closed precedence, but report an existing same-topic
    // in-flight PR first when one is already known.
    if (!probe.selection.ok && probe.selection.code === 'SLICE_ANCHOR_UNVERIFIED'
      && /只读基线/.test(String(probe.selection.message || ''))) {
      detectTopicConflict(ctx, branch, target.feature, scannedForMode.values);
    }
  }
  let preReviewBase = String(scannedForMode.values['--base'] || '').trim();
  if (!preReviewBase) {
    try {
      const resolvedBase = String(preReview.resolveBaseRef(ctx.projectRoot, '') || '').trim();
      preReviewBase = /^[0-9a-fA-F]{7,40}$/.test(resolvedBase) ? '' : resolvedBase;
    } catch (_) { preReviewBase = ''; }
  }
  const pre = preReview.runPreReviewCheck(ctx, {
    allowUnverifiedGates: argv.includes('--allow-unverified-gates'),
    base: preReviewBase,
    feature: preFeature,
    sliceId: target.sliceId,
    prRole: target.prRole,
    goalId: target.goalId,
    prMeta: target.prMeta,
    branch: target.branch,
    prBaseRef: target.prBaseRef || '',
    registryPath: ctx.registryPath || '',
    ...(opts.currentHead ? { currentHead: opts.currentHead } : {}),
  });
  if (!pre.ok) {
    throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 预审准入未通过，禁止创建/更新/置备 PR。${COLOR.nc}\n` +
      pre.violations.map((v) => `    - ${v}`).join('\n') +
      '\n🛠️ 修复指令: 重新执行 loopx-flow check 生成运行时回执，或确认改动后重试；紧急放行仅限缺失回执: --allow-unverified-gates');
  }
  return pre;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdPr(ctx, argv) {
  const sub = argv[0] || '';
  if (!sub || sub === '--help' || sub === '-h') { ctx.out(PR_HELP); return 0; }
  const branch = ctx.branch();
  if (branch === 'main' || branch === 'master') throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 严禁在主干分支直接操作 PR。请检出特性分支 (feature/<name>)。${COLOR.nc}`);
  // ADR-0034 D1: L0/L1 aggregate admission gate before any PR mutation. It is
  // inert until a run has produced acceptable-tree state, and
  // `--allow-unverified-gates` only waives missing (never stale/failed) receipts.
  const rest = argv.slice(1);
  let target = null;
  if (sub === 'create' || sub === 'update' || sub === 'ready') {
    target = prReviewTarget(ctx, sub, rest, branch);
    const scannedForMode = scanPrArgs(rest);
    if (sub === 'ready') {
      if (!target.snapshotOk || !target.snapshot) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${rest[0] || ''} 的 snapshot，禁止在未知身份上执行 pr ready。`);
      }
      assertSnapshotIdentityResolvable(target.snapshot, scannedForMode.values['--goal-id'] || '', projectRegistryPath(ctx), featureContractText(ctx, target.feature), ctx.goalProjectRoot || ctx.projectRoot || '');
    }
    const issueDelivery = isIssueDeliverySnapshot(target.snapshot);
    const targetIssueId = issueIdFromSnapshot(target.snapshot);
    const explicitIssue = normalizeIssueId(scannedForMode.values['--issue'] || '');
    const localIssue = issueIdFromBranch(branch);
    const localFeature = Boolean(binding.parseBranchIdentity(branch).feature);
    const createScan = sub === 'create' ? parseFlags(rest, {
      '--title': '', '--base': '', '--issue': '', '--goal-id': '', '--slice': '', '--role': '',
      '--feature': '', '--covers-ac': [], '--write-scope': [], '--impact': '', '--contract-impact': 'none',
      '--contract-rationale': '', '--adr': [], '--regression': [], '--rollback': '',
      '--draft': false, '--no-draft': false, '--stack-on': '', passthrough: [],
    }) : null;
    const requestedFeatureName = sub === 'create'
      ? String((createScan.positional[0] || createScan['--feature'] || '')).trim()
      : String(scannedForMode.positional[1] || scannedForMode.values['--feature'] || '').trim();
    const featureArg = sub === 'update'
      ? Boolean(scannedForMode.values['--feature'] || scannedForMode.positional[1])
      : Boolean(requestedFeatureName);
    if (sub === 'create' && localIssue && requestedFeatureName) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 属于 Issue #${localIssue}，拒绝按 Feature (${requestedFeatureName}) 路径创建 PR。`);
    }
    const featureRequestPath = localFeature || featureArg;
    const issuePath = sub === 'update'
      ? Boolean(explicitIssue) || Boolean(localIssue)
      : !featureRequestPath && (Boolean(localIssue) || issueDelivery);
    const headCheckExempt = issueDelivery && issuePath;
    if (issueDelivery && !issuePath) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 跨模式冲突：PR #${rest[0] || ''} 是 issue-delivery PR（Issue #${targetIssueId}），但本次请求/分支 ${branch} 走 feature 路径；拒绝跳过 HEAD 校验或覆盖远端 loopx-impact 标记。`);
    }
    if (sub === 'ready' && issueDelivery) {
      if (localIssue && localIssue !== targetIssueId) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 与目标 PR #${rest[0] || ''} 的 Issue #${targetIssueId} 不一致，拒绝转为 Ready。`);
      }
      if (!target.snapshotOk || !target.snapshot) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${rest[0] || ''} 的 headRefOid，禁止在未知远端 HEAD 上执行 pr ready。`);
      }
      const remoteHead = String(target.snapshot.headRefOid || '').trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(remoteHead)) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${rest[0] || ''} 的 headRefOid 缺失或非 40-hex（实际：${remoteHead || '(空)'}），拒绝更新/转 Ready。`);
      }
      const localHead = String((ctx.git(['rev-parse', 'HEAD']) || {}).stdout || '').trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(localHead)) {
        throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析本地 HEAD，拒绝在未知工作树上更新/置备 PR。');
      }
      if (localHead !== remoteHead) {
        throw new FlowFailure(
          `[-] [FAIL-CLOSED] HEAD 不一致：本地 ${localHead} ≠ PR #${rest[0] || ''} headRefOid ${remoteHead}。\n` +
          '    本地检出不是目标 PR 的实际 head，跨片改动或锚点篡改可能绕过预审；拒绝执行 update/ready。\n' +
          `    🛠️ 先 \`git checkout ${remoteHead}\` 到 PR 精确 HEAD，再重试。`,
        );
      }
    }
    // For an explicit --issue update, validate the target PR's issue binding
    // before any HEAD diagnostic so non-issue targets get their canonical
    // rejection; --issue alone never waives HEAD equality.
    if (sub === 'update' && scannedForMode.values['--issue'] && target.snapshotOk && target.snapshot && !issueDelivery) {
      const issue = normalizeIssueId(String(scannedForMode.values['--issue'] || ''));
      const localIssue = issueIdFromBranch(branch);
      if (/^[0-9]+$/.test(issue) && (!localIssue || localIssue === issue)) {
        const headRef = String(target.snapshot.headRefName || '');
        const prevMeta = auth.markerFromBody(target.snapshot.body || '', 'meta');
        const metaGoal = prevMeta && prevMeta.goal_id ? normalizeIssueGoalId(String(prevMeta.goal_id)) : '';
        if (issueIdFromBranch(headRef)) {
          // Let updatePr's canonical branch/--issue mismatch check handle these.
        } else if (metaGoal !== `issue-${issue}-goal`) {
          const bind = auth.markerFromBody(target.snapshot.body || '', 'impact', issue);
          if (!bind || normalizeIssueId(String(bind.issue || '')) !== issue) {
            throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${rest[0] || ''} 的 head 分支 ${headRef} 不属于 Issue #${issue}：既不是 fix/issue-${issue}（或 fast-fix/issue-${issue}），也没有绑定 issue-${issue}-goal。`);
          }
        }
      }
    }
    if ((sub === 'update' || sub === 'ready') && target.feature && !headCheckExempt) {
      if (!target.snapshotOk || !target.snapshot) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${rest[0] || ''} 的 headRefOid，禁止在未知远端 HEAD 上执行 pr ${sub}。`);
      }
      const remoteHead = String(target.snapshot.headRefOid || '').trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(remoteHead)) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${rest[0] || ''} 的 headRefOid 缺失或非 40-hex（实际：${remoteHead || '(空)'}），拒绝更新/转 Ready。`);
      }
      const localHead = String((ctx.git(['rev-parse', 'HEAD']) || {}).stdout || '').trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(localHead)) {
        throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析本地 HEAD，拒绝在未知工作树上更新/置备 PR。');
      }
      if (localHead !== remoteHead) {
        throw new FlowFailure(
          `[-] [FAIL-CLOSED] HEAD 不一致：本地 ${localHead} ≠ PR #${rest[0] || ''} headRefOid ${remoteHead}。\n` +
          '    本地检出不是目标 PR 的实际 head，跨片改动或锚点篡改可能绕过预审；拒绝执行 update/ready。\n' +
          `    🛠️ 先 \`git checkout ${remoteHead}\` 到 PR 精确 HEAD，再重试。`,
        );
      }
    }
    runPrPreReview(ctx, target, branch, rest);
  }
  if (sub === 'preview') {
    let feature = rest[0] || '';
    if (!feature) feature = ctx.featureFromBranch(branch);
    if (!feature && branch.startsWith('fix/')) feature = branch.slice(4);
    if (!feature) throw new FlowFailure('[-] 错误: 请指定特性名称或检出 feature/<name> 分支。');
    const r = ctx.runNodeModule('lib/workflows/authentic-review.js', ['--generate-pr-body', '--feature', feature]);
    if (r.stdout) ctx.out(r.stdout);
    if (r.stderr) ctx.errt(r.stderr);
    return r.status;
  }
  if (sub === 'supersede') return supersedePr(ctx, rest);
  let rc = 0;
  if (sub === 'create') rc = createPr(ctx, rest, branch);
  else if (sub === 'update') rc = updatePr(ctx, rest, branch);
  else if (sub === 'ready') rc = readyPr(ctx, rest, target);
  else throw new FlowFailure(`[-] 未知操作: ${sub}。可用操作: create, preview, update, ready, supersede`);
  if (rc === 0 && target && target.feature) {
    const targetPr = sub === 'update' || sub === 'ready' ? String(scanPrArgs(rest).positional[0] || '').trim() : '';
    require('./evidence-builder').safeProjectEvidence(ctx, {
      feature: target.feature,
      pr: /^\d+$/.test(targetPr) ? targetPr : '',
      branch: target.branch || branch,
      autoPr: sub === 'create',
    });
  }
  return rc;
}

/** @param {any} ctx @param {string[]} argv @param {string} branch */
function createPr(ctx, argv, branch) {
  const flags = parseFlags(argv, {
    '--title': '', '--base': 'main', '--issue': '', '--goal-id': '', '--slice': '', '--role': '',
    '--feature': '', '--covers-ac': [], '--write-scope': [], '--impact': '', '--contract-impact': 'none',
    '--contract-rationale': '', '--adr': [], '--regression': [], '--rollback': '',
    '--draft': false, '--no-draft': false, '--stack-on': '', passthrough: [],
  });
  let feature = flags.positional.find((p) => !p.startsWith('-')) || ''; let issueId = normalizeIssueId(flags['--issue'] || '');
  if (!feature && flags['--feature']) feature = String(flags['--feature']).trim();
  let title = flags['--title'] || ''; let goalId = normalizeIssueGoalId(flags['--goal-id'] || '');
  const branchIssue = issueIdFromBranch(branch);
  if (branchIssue && feature) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 属于 Issue #${branchIssue}，拒绝按 Feature (${feature}) 路径创建 PR。`);
  }
  if (issueId && isFeatureBranchName(branch)) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: 当前分支 ${branch} 是 Feature 分支，禁止按 Issue #${issueId} 创建 Issue 交付 PR。`);
  }
  if (issueId && branchIssue && branchIssue !== issueId) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 与 --issue ${issueId} 不一致。`);
  }
  if (branchIssue && !issueId) issueId = branchIssue;
  let impact = flags['--impact'] || ''; let impactExplicit = Boolean(flags['--impact']);
  let contractImpact = flags['--contract-impact'] || 'none'; let contractRationale = flags['--contract-rationale'] || '';
  let rollback = flags['--rollback'] || ''; let sliceId = flags['--slice'] || ''; let prRole = flags['--role'] || '';
  const coversAc = Array.isArray(flags['--covers-ac']) ? flags['--covers-ac'].join(',') : '';
  const writeScopes = Array.isArray(flags['--write-scope']) ? flags['--write-scope'].join(',') : '';
  const adrs = Array.isArray(flags['--adr']) ? flags['--adr'] : [];
  const regressions = Array.isArray(flags['--regression']) ? flags['--regression'] : [];
  const draft = Boolean(flags['--draft']) && !flags['--no-draft'];
  const base = flags['--base'] || 'main';
  const stackOn = flags['--stack-on'] ? Number(flags['--stack-on']) : 0;
  if (flags['--slice'] && (!sliceId || sliceId.startsWith('-'))) throw new FlowFailure('[-] 错误: --slice 需要非空切片标识', 2);
  if (flags['--role'] && !['spec_anchor', 'slice', 'full'].includes(prRole)) throw new FlowFailure('[-] 错误: --role 只接受 spec_anchor|slice|full', 2);
  if (flags['--stack-on'] && !Number.isInteger(stackOn)) throw new FlowFailure('[-] 错误: --stack-on 需要 PR 编号', 2);
  if (branchIssue && issueId === branchIssue) {
    ctx.errt(`    ${COLOR.yellow}[i] 检测到分支 ${branch}：按 Issue #${issueId} 生成 PR 正文（等价 --issue ${issueId}）。${COLOR.nc}`);
  }
  if (issueId) {
    const gm = /^issue-([0-9]+)-goal$/.exec(String(goalId || ''));
    if (gm && normalizeIssueId(gm[1]) !== issueId) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: --goal-id ${goalId} 与 Issue #${issueId} 冲突，Issue 交付不得绑定到其他 Issue Goal。`);
    }
  }
  if (!issueId) {
    if (!feature) feature = binding.parseBranchIdentity(branch).feature || ctx.featureFromBranch(branch);
    if (!feature && branch.startsWith('fix/')) feature = branch.slice(4);
  }
  let selection = null;
  let trustedFreeze = { approvedBaseRevision: '', frozenAnchorDigests: null };
  if (!issueId && feature) {
    const live = binding.resolveLiveBinding({
      repoRoot: ctx.projectRoot,
      feature,
      branch,
      cliSlice: flags['--slice'] || '',
      cliRole: flags['--role'] || '',
      goalId,
      registryPath: ctx.registryPath || '',
      ctx,
    });
    if (!live.selection.ok) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] ${live.selection.code}: ${live.selection.message}`, 2);
    }
    selection = live.selection;
    trustedFreeze = live.trusted;
    sliceId = selection.sliceId || '';
    prRole = selection.prRole || prRole;
  }
  const changed = changedFiles(ctx, base);
  if (changed.length === 0) ctx.errt(`${COLOR.yellow}[WARN] 无法计算变更文件集；本次跳过同主题检查。${COLOR.nc}`);
  if (!issueId && feature && selection) {
    const contract = path.join(ctx.featurePath(feature), '04-contract.md');
    let selectedText = '';
    try { selectedText = binding.readScopeContractText(ctx.projectRoot, feature, selection); } catch (err) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] SLICE_ANCHOR_UNVERIFIED: ${err instanceof Error ? err.message : String(err)}`, 2);
    }
    if (!selection.strictScope && prRole === 'slice') {
      if (ctx.git(['cat-file', '-e', `origin/${base}:specs/features/${feature}/04-contract.md`]).status === 0
        || ctx.git(['cat-file', '-e', `${base}:specs/features/${feature}/04-contract.md`]).status === 0) {
        const touched = changed.filter((f) => new RegExp(`^specs/features/${feature}/0[1-4]-.*\\.md$`).test(f));
        if (touched.length) throw new FlowFailure(`[-] [FAIL-CLOSED] Spec Anchor 已合入基线分支 (${base})，Slice PR 严禁修改 specs/features/${feature}/01~04：\n    - ${touched.join('\n    - ')}\n    🛠️ 如需修订契约，请单独发起 Spec 修订 PR 并重新通过 Gate1（ADR-0030 决策 7）。`, 2);
      }
    }
    if (selection.strictScope) {
      const lock = binding.checkFrozenAnchorImmutability({
        repoRoot: ctx.projectRoot,
        feature,
        approvedBaseRevision: selection.approvedBaseRevision,
        frozenAnchorDigests: trustedFreeze.frozenAnchorDigests,
        useWorktree: true,
      });
      if (!lock.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] ${lock.message}`, 2);
    }
    if (writeScopes && (selectedText || fs.existsSync(contract))) {
      const v = require('../write-scope-guard').buildCheckVerdict({ feature, contractText: selectedText, repoRoot: ctx.projectRoot, sliceScopes: writeScopes.split(',').map((s) => s.trim()).filter(Boolean), changedPaths: [], strictScope: selection.strictScope === true });
      if (!v.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] --write-scope 超出契约冻结的 Allowed Write Scope（ADR-0030 决策 6）：\n${v.message || ''}\n${(v.slice_violations || []).join('\n')}`, 2);
    }
  }
  if (!issueId && feature) {
    const pcf = path.join(ctx.featurePath(feature), '04-contract.md'); if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry();
    const pint = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: goalId, cliSlice: sliceId, branch, contractText: fs.existsSync(pcf) ? fs.readFileSync(pcf, 'utf8') : '', registryPath: ctx.registryPath || path.join(ctx.goalProjectRoot || ctx.projectRoot, '.loopx', 'registry.json'), projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
    if (!pint.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] PR Goal 身份解析失败 (${pint.code}): ${pint.message}`);
    if (pint.kind === 'issue' || /^issue-[0-9]+-goal$/.test(pint.goal_id || '')) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 不得绑定 Issue Goal ${pint.goal_id || ''}；Feature 写路径必须使用独立 Goal。`);
    }
    goalId = pint.goal_id;
  }
  // Same-topic conflict detection uses the authoritative review-governance module.
  const candArgs = ['candidate', '--files', '-', '--stack-parent', String(stackOn || 0), '--issue', String(issueId || 0)];
  if (!issueId && feature && sliceId) {
    const mainRel = `specs/features/${feature}/04-contract.md`;
    let contractSha = '';
    if (selection && selection.strictScope) {
      contractSha = trustedFreeze.frozenAnchorDigests && trustedFreeze.frozenAnchorDigests[mainRel] ? String(trustedFreeze.frozenAnchorDigests[mainRel]) : '';
    } else {
      const mainContract = path.join(ctx.featurePath(feature), '04-contract.md');
      contractSha = fs.existsSync(mainContract) ? ctx.sha256File(mainContract) : '';
    }
    candArgs.push('--feature', feature, '--goal-id', goalId, '--contract-sha', contractSha, '--slice', sliceId, '--role', prRole || 'slice');
    if (coversAc) candArgs.push('--covers-ac', coversAc);
    if (writeScopes) candArgs.push('--write-scope', writeScopes);
  }
  const cand = ctx.runNodeModule('lib/review-governance.js', candArgs, { input: changed.join('\n') });
  const topic = ctx.runNodeModule('lib/review-governance.js', ['topic-marker', '--candidate', '-'], { input: cand.stdout });
  const open = ctx.gh.listOpenPrs();
  if (!open.ok) ctx.errt(`${COLOR.yellow}[WARN] 无法解析 open PR 列表（gh 输出非 JSON）；本次跳过同主题检查。${COLOR.nc}`);
  if (open.ok) {
    // Issue #119（P1）：本分支自己的既有 open PR 是幂等读回目标，不能参与同主题冲突。
    // 否则常规重复 `pr create` 会先在这里退出 2，finalizeCreate 的读回逻辑永远走不到。
    // 只有其他分支的同主题 open PR 才构成真正的 in-flight 冲突。
    const otherOpenPrs = open.prs.filter((p) => p && String(p.headRefName || '') !== branch);
    const indexed = ctx.runNodeModule('lib/review-governance.js', ['index-open', '--json', '-'], { input: JSON.stringify(otherOpenPrs) });
    // conflict accepts files; emulate CLI by writing temp files.
    const dir = ctx.runDir('pr-topic');
    fs.writeFileSync(path.join(dir, 'candidate.json'), cand.stdout);
    fs.writeFileSync(path.join(dir, 'open.json'), indexed.stdout);
    const cf = ctx.runNodeModule('lib/review-governance.js', ['conflict', '--candidate', path.join(dir, 'candidate.json'), '--open', path.join(dir, 'open.json')]);
    fs.rmSync(dir, { recursive: true, force: true });
    try {
      const cfJson = JSON.parse(cf.stdout);
      if (cfJson.conflict) {
        const details = (cfJson.reasons || []).map((r) => `    - 冲突原因 (#${r.pr}): ${r.reason} (${r.detail})`).join('\n');
        throw new FlowFailure(`[-] [FAIL-CLOSED] 同一主题已有在途 PR：${(cfJson.with || []).map((n) => `#${n}`).join(', ')}\n    共享 authority roots: ${(cfJson.shared || []).join(', ')}\n${details}\n    🛠️ 如属堆叠，使用 --stack-on <pr>；如属替代，先运行 loopx-flow pr supersede <old_pr>`, 2);
      }
    } catch (e) { if (e instanceof FlowFailure) throw e; }
  }
  if (stackOn) {
    const s = ctx.gh.getPrSnapshot(stackOn);
    if (!s.ok || !s.pr || !s.pr.headRefOid) throw new FlowFailure(`[-] [FAIL-CLOSED] --stack-on #${stackOn} 的 head 不是当前 HEAD 的祖先，拒绝伪造堆叠。`, 2);
    if (ctx.git(['merge-base', '--is-ancestor', s.pr.headRefOid, 'HEAD']).status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] --stack-on #${stackOn} 的 head 不是当前 HEAD 的祖先，拒绝伪造堆叠。`, 2);
  }
  if (issueId) {
    if (!/^[0-9]+$/.test(issueId)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --issue ${issueId}（只接受数字编号）`);
    if (!goalId) goalId = `issue-${issueId}-goal`;
    const issue = ctx.gh.getIssue(issueId);
    if (!issue.ok || !issue.issue) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 Issue #${issueId} 正文，拒绝生成无动机的 PR。`);
    const issueImpact = auth.issueImpactFromBody(String(issue.issue.body || ''));
    if (issueImpact.startsWith('INVALID:')) throw new FlowFailure(`[-] [FAIL-CLOSED] Issue #${issueId} 的 impact 分级非法（${issueImpact.slice(8)}），只接受 R0|R1|R2。`);
    if (impactExplicit) {
      if (issueImpact && compareImpactLevel(impact, issueImpact) < 0) throw new FlowFailure(`[-] [FAIL-CLOSED] --impact ${impact} 低于 Issue #${issueId} 声明的 ${issueImpact}：不能降级。`);
    } else if (issueImpact) impact = issueImpact;
    if (!impact) impact = 'R1';
    if (!['R0', 'R1', 'R2'].includes(impact)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法影响分级 --impact ${impact}（只接受 R0|R1|R2）`);
    if (!['none', 'changed'].includes(contractImpact)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --contract-impact ${contractImpact}（只接受 none|changed）`);
    if (impact === 'R0' && contractImpact !== 'none') throw new FlowFailure('[-] [FAIL-CLOSED] impact:R0 断言「无行为影响」，不能声明 --contract-impact changed；请改用 R1/R2。');
    if (contractImpact === 'changed' && adrs.length === 0) throw new FlowFailure('[-] [FAIL-CLOSED] --contract-impact changed 必须用 --adr 指明至少一份 ADR（merge 会核验其在 PR head 上为 Accepted）。');
    if (impact === 'R2' && contractImpact === 'none' && !contractRationale.trim()) throw new FlowFailure('[-] [FAIL-CLOSED] impact:R2 且 contract_impact=none 必须用 --contract-rationale 说明为何不改契约。');
    if (branchIssue && branchIssue !== issueId) throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 与 --issue ${issueId} 不一致。`);
    if (!title) title = `fix(issue-${issueId}): ${issue.issue.title || `resolve issue #${issueId}`}`;
    const bodyArgs = ['--generate-pr-body', '--issue-body-file', '-', '--impact', impact];
    const stateDir = path.join(ctx.projectRoot, '.loopx', 'state');
    const scoped = path.join(stateDir, `gate-results-${goalId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    const gateEvidence = fs.existsSync(scoped) ? scoped : path.join(stateDir, 'gate-results.json');
    if (fs.existsSync(gateEvidence)) {
      const verify = ctx.loopxRun(['change-quality', 'verify', '--goal-id', goalId, '--format', 'json']);
      if (verify.status === 0) bodyArgs.push('--gate-results', gateEvidence);
      else ctx.errt(`${COLOR.yellow}[WARN] LoopX 未核验到 ${goalId} 的严格收据；不引用本地 gate-results.json，PR 验证矩阵由本次生成时的实测结果填充。${COLOR.nc}`);
    }
    const gen = ctx.runNodeModule('lib/workflows/authentic-review.js', bodyArgs, { input: String(issue.issue.body || '') });
    if (gen.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] PR 正文生成失败');
    const marker = buildImpactMarkerPayload({
      issue: issueId, level: impact, contract: contractImpact, adrs,
      regressions: regressions.length ? regressions : [`tests/unit/issues/issue-${issueId}.test.js`],
      rollback, rationale: contractRationale,
    });
    const meta = impact !== 'R0' ? `<!-- loopx-meta: ${JSON.stringify({ goal_id: goalId })} -->\n` : '';
    // REQ-PR-BODY-1：Issue 路径也必须携带六问；生成器已注入时幂等跳过。
    const sixQuestionBody = ensureSixQuestions(gen.stdout, { impact });
    const fullBody = `${sixQuestionBody}\n\n${meta}<!-- loopx-impact: ${JSON.stringify(marker)} -->\n\n${topic.stdout}`;
    return finalizeCreate(ctx, { title, base, draft, body: fullBody, extra: flags.passthrough, feature: '', issueId, branch });
  }
  if (!feature) throw new FlowFailure('[-] 错误: 请指定特性名称、--issue <id>，或检出 feature/<name> 分支。');
  if (!title) title = `feat(${feature}): implement ${feature} aligned with PR #7545 protocol`;
  const gen = ctx.runNodeModule('lib/workflows/authentic-review.js', ['--generate-pr-body', '--feature', feature]);
  if (gen.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] PR 正文生成失败');
  let body = ensureSixQuestions(gen.stdout, { impact: 'R1' });
  const mainContractPath = path.join(ctx.featurePath(feature), '04-contract.md');
  const metaContractSha = selection && selection.strictScope
    ? (trustedFreeze.frozenAnchorDigests && trustedFreeze.frozenAnchorDigests[`specs/features/${feature}/04-contract.md`] || undefined)
    : (fs.existsSync(mainContractPath) ? ctx.sha256File(mainContractPath) : undefined);
  const includeMeta = Boolean(selection && selection.sliceId) || Boolean(flags['--slice']) || Boolean(flags['--role']);
  if (includeMeta) body += `\n\n<!-- loopx-meta: ${JSON.stringify({ feature, goal_id: goalId, contract_sha: metaContractSha, slice_id: sliceId || undefined, pr_role: prRole || 'full' })} -->`;
  body += `\n\n${topic.stdout}`;
  return finalizeCreate(ctx, { title, base, draft, body, extra: flags.passthrough, feature, issueId: '', branch });
}

/**
 * 读回分支上已有的 open PR（Issue #119）：`gh pr create` 对「PR 已存在」不是幂等操作，
 * 旧实现会把它当错误并写入 presentation=pending，导致 Gate1 发布前置永久阻断。
 * 先按 head 分支查一次；创建因竞态/已存在失败时再查一次（此时不能复用进程内缓存）。
 * @param {any} ctx @param {string} branch @param {{ afterFailure?: boolean }} [opts]
 * @returns {{ number: string, url: string, isDraft?: boolean } | null}
 */
function findOpenPrByHead(ctx, branch, opts = {}) {
  if (!branch) return null;
  try {
    if (opts.afterFailure) {
      const num = String(ctx.gh.findPrNumberByHead(branch) || '').trim();
      if (!/^[0-9]+$/.test(num)) return null;
      let url = '';
      const snap = ctx.gh.getPrSnapshot(num);
      if (snap && snap.ok && snap.pr) url = String(snap.pr.url || '');
      // 竞态读回只保证 PR 存在；不把 snapshot 的默认 isDraft=false 当成权威 Draft 状态。
      return { number: num, url };
    }
    const r = ctx.gh.listOpenPrs(branch);
    if (!r || !r.ok || !Array.isArray(r.prs)) return null;
    const hit = r.prs.find((p) => p
      && String(p.headRefName || '') === branch
      && String(p.state || 'OPEN').toUpperCase() === 'OPEN');
    if (!hit) return null;
    return {
      number: String(hit.number || ''),
      url: String(hit.url || ''),
      isDraft: hit.isDraft === true,
    };
  } catch (_) { return null; }
}

/**
 * @param {any} ctx @param {string} marker
 * @param {{ number: string, url: string, isDraft?: boolean }} pr
 * @param {{ draft?: boolean, base?: string }} [desired]
 */
function finalizeExistingPr(ctx, marker, pr, desired = {}) {
  if (marker && fs.existsSync(marker)) fs.rmSync(marker, { force: true });
  const ref = [pr.number ? `#${pr.number}` : '', pr.url].filter(Boolean).join(' ');
  ctx.out(`${COLOR.green}[✓] 分支已有 open PR${ref ? ` ${ref}` : ''}：读回既有 PR，跳过重复创建（幂等）。${COLOR.nc}\n`);
  // P3-1：读回不修改既有 PR，但 Draft 意图不一致必须显式提示，避免静默忽略 --draft。
  // base 无法从 `gh pr list` 的现有字段核对（未请求 baseRefName），因此不在此断言。
  if (typeof desired.draft === 'boolean' && typeof pr.isDraft === 'boolean' && pr.isDraft !== desired.draft) {
    ctx.errt(`${COLOR.yellow}[WARN] 既有 PR 的 Draft 状态（isDraft=${pr.isDraft}）与本次期望（--draft=${desired.draft}）不一致：pr create 不会修改既有 PR；如需切换请运行 loopx-flow pr ready ${pr.number || '<pr>'} 或 gh pr ready。${COLOR.nc}\n`);
  }
  ctx.out('presentation=published\n');
  return 0;
}

/** @param {any} ctx @param {any} opts */
function finalizeCreate(ctx, opts) {
  const marker = opts.feature ? auth.presentationStateFile(ctx, opts.feature) : '';
  const existing = findOpenPrByHead(ctx, opts.branch);
  if (existing) return finalizeExistingPr(ctx, marker, existing, { draft: opts.draft, base: opts.base });
  ctx.out(`${COLOR.blue}==> [PR 提交] 正在通过 GitHub CLI 创建 PR (对齐 PR #7545 双语 4-Part 体系)...${COLOR.nc}\n`);
  const r = ctx.gh.createPr({ title: opts.title, base: opts.base, body: opts.body, draft: opts.draft, extra: opts.extra });
  if (r.ok) {
    if (marker && fs.existsSync(marker)) fs.rmSync(marker, { force: true });
    ctx.out(`${COLOR.green}[✓] PR 创建成功: ${r.stdout.trim()}${COLOR.nc}\n`);
    ctx.out('presentation=published\n');
    return 0;
  }
  // `gh pr create` 可能因并发/已存在而失败：再读回一次，命中则按幂等成功处理。
  const raced = findOpenPrByHead(ctx, opts.branch, { afterFailure: true });
  if (raced) return finalizeExistingPr(ctx, marker, raced, { draft: opts.draft, base: opts.base });
  if (marker) {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ schema_version: 'loopx_flow_presentation_v0', feature: opts.feature, presentation: 'pending', draft: Boolean(opts.draft), reason: (r.stderr || '').slice(0, 400), recorded_at: new Date().toISOString() }, null, 2) + '\n');
    ctx.errt(`${COLOR.red}[-] PR 创建失败（presentation=pending）。${COLOR.nc}`);
  } else ctx.errt(`${COLOR.red}[-] PR 创建失败（Issue 修复路径无 Feature 胶囊，不写 presentation 标记）。${COLOR.nc}`);
  if (r.stderr) ctx.errt(`    gh 输出: ${r.stderr.slice(0, 400)}`);
  if (opts.issueId) ctx.errt(`🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create --issue ${opts.issueId}${opts.draft ? ' --draft' : ''}。`);
  else ctx.errt(`🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create ${opts.feature}${opts.draft ? ' --draft' : ''}；presentation=pending 会阻断 Gate1 approve。`);
  return 1;
}

/** @param {any} ctx @param {string[]} argv @param {string} branch */
function updatePr(ctx, argv, branch) {
  const flags = parseFlags(argv, {
    '--issue': '', '--goal-id': '', '--slice': '', '--role': '', '--covers-ac': [], '--write-scope': [],
    '--impact': '', '--contract-impact': '', '--contract-rationale': '', '--rollback': '', '--adr': [],
    '--regression': [], '--title': '', passthrough: [],
  });
  let pr = '';
  let feature = '';
  for (const p of flags.positional) { if (!pr) pr = p; else if (!feature) feature = p; }
  if (!pr) throw new FlowFailure('[-] 错误: 请指定待更新的 PR 编号，例如: loopx-flow pr update 13');
  let issue = normalizeIssueId(flags['--issue'] || '');
  const branchIssue = issueIdFromBranch(branch);
  if (!issue && branchIssue) issue = branchIssue;
  if (!feature && !issue) { feature = ctx.featureFromBranch(branch); if (!feature && branch.startsWith('fix/')) feature = branch.slice(4); }
  if (!feature && !issue) throw new FlowFailure('[-] 错误: 请指定特性名称、--issue <id>，或检出 feature/<name> 分支。');
  if (issue && branchIssue && branchIssue !== issue) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 与 --issue ${issue} 不一致。`);
  }
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr}`);
  if (snap.pr.body_read_failed) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 正文，拒绝在不知道既有标记的情况下重写（会把 R2 静默降级为 R1）。`);
  let updateSelection = null;
  let updateTrusted = { approvedBaseRevision: '', frozenAnchorDigests: null };
  let updateSlice = flags['--slice'] || '';
  let updateRole = flags['--role'] || '';
  let updateMeta = null;
  let updateContractText = '';
  let updateGoalId = normalizeIssueGoalId(flags['--goal-id'] || '');
  if (!issue && feature) {
    updateMeta = auth.markerFromBody(snap.pr.body, 'meta');
    if (!updateGoalId && updateMeta && typeof updateMeta.goal_id === 'string') updateGoalId = normalizeIssueGoalId(updateMeta.goal_id);
    const live = binding.resolveLiveBinding({
      repoRoot: ctx.projectRoot,
      feature,
      branch: snap.pr.headRefName || branch,
      cliSlice: flags['--slice'] || '',
      cliRole: flags['--role'] || '',
      prMeta: updateMeta && typeof updateMeta === 'object' ? updateMeta : null,
      goalId: updateGoalId,
      registryPath: ctx.registryPath || '',
      ctx,
      prBaseRef: String(snap.pr.baseRefName || ''),
    });
    if (!live.selection.ok) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] ${live.selection.code}: ${live.selection.message}`, 2);
    }
    updateSelection = live.selection;
    updateTrusted = live.trusted;
    updateSlice = updateSelection.sliceId || updateSlice;
    updateRole = updateSelection.prRole || updateRole;
    try {
      updateContractText = binding.readScopeContractText(ctx.projectRoot, feature, updateSelection);
    } catch (err) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] SLICE_ANCHOR_UNVERIFIED: ${err instanceof Error ? err.message : String(err)}`, 2);
    }
    const resolvedGoal = require('../feature-identity').resolveFeatureIdentity({
      cliFeature: feature,
      cliGoalId: flags['--goal-id'] || '',
      cliSlice: updateSlice,
      branch: snap.pr.headRefName || branch,
      contractText: updateContractText,
      prMeta: updateMeta && typeof updateMeta === 'object' ? updateMeta : null,
      registryPath: ctx.registryPath || path.join(ctx.goalProjectRoot || ctx.projectRoot, '.loopx', 'registry.json'),
      projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '',
      mode: 'write',
    });
    if (!resolvedGoal.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] PR Goal 身份解析失败 (${resolvedGoal.code}): ${resolvedGoal.message}`);
    if (resolvedGoal.kind === 'issue' || /^issue-[0-9]+-goal$/.test(resolvedGoal.goal_id || '')) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 不得绑定 Issue Goal ${resolvedGoal.goal_id || ''}；Feature 写路径必须使用独立 Goal。`);
    }
    updateGoalId = normalizeIssueGoalId(resolvedGoal.goal_id);
    if (updateSelection.strictScope) {
      const lock = binding.checkFrozenAnchorImmutability({
        repoRoot: ctx.projectRoot,
        feature,
        approvedBaseRevision: updateSelection.approvedBaseRevision,
        frozenAnchorDigests: updateTrusted.frozenAnchorDigests,
        useWorktree: true,
      });
      if (!lock.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] ${lock.message}`, 2);
    }
    const updateScopes = Array.isArray(flags['--write-scope']) ? flags['--write-scope'].join(',') : '';
    if (updateScopes) {
      const v = require('../write-scope-guard').buildCheckVerdict({
        feature, contractText: updateContractText, repoRoot: ctx.projectRoot,
        sliceScopes: updateScopes.split(',').map((s) => s.trim()).filter(Boolean),
        changedPaths: [], strictScope: updateSelection.strictScope === true,
      });
      if (!v.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] --write-scope 超出契约冻结的 Allowed Write Scope（ADR-0030 决策 6）：\n${v.message || ''}\n${(v.slice_violations || []).join('\n')}`, 2);
    }
  }
  if (issue) {
    if (!/^[0-9]+$/.test(issue)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --issue ${issue}（只接受数字编号）`);
    const headRef = snap.pr.headRefName;
    if (!headRef) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的 head 分支，拒绝在无法核对 Issue 归属时重写正文。`);
    if (isFeatureBranchName(headRef)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: PR #${pr} 的 head 分支 ${headRef} 是 Feature 分支，禁止按 Issue #${issue} 更新 Issue 交付 PR。`);
    }
    const headIssue = issueIdFromBranch(headRef);
    if (headIssue && headIssue !== issue) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 的 head 分支 ${headRef} 与 --issue ${issue} 不一致。`);
    const prevMeta = auth.markerFromBody(snap.pr.body, 'meta');
    const metaGoal = prevMeta && prevMeta.goal_id ? normalizeIssueGoalId(String(prevMeta.goal_id)) : '';
    const explicitGoal = normalizeIssueGoalId(String(flags['--goal-id'] || ''));
    const authoritativeGoal = `issue-${issue}-goal`;
    const metaIssue = /^issue-([0-9]+)-goal$/.exec(metaGoal || '');
    if (metaIssue && normalizeIssueId(metaIssue[1]) !== String(issue)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: PR 既有 meta Goal ${metaGoal} 属于其他 Issue，与 Issue #${issue} 权威 Goal ${authoritativeGoal} 冲突，不得由显式 --goal-id 覆盖。`);
    }
    if (!explicitGoal && (headIssue || branchIssue) && metaGoal && metaGoal !== authoritativeGoal) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: PR meta Goal ${metaGoal} 与 Issue #${issue} 权威 Goal ${authoritativeGoal} 冲突；Issue 分支无显式 --goal-id 不得覆盖 issue-N-goal，自定义 Goal 须显式 --goal-id 授权。`);
    }
    let goalId = explicitGoal || metaGoal || authoritativeGoal;
    const gm = /^issue-([0-9]+)-goal$/.exec(String(goalId || ''));
    if (gm && normalizeIssueId(gm[1]) !== String(issue)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Goal ${goalId} 与 Issue #${issue}（head ${headRef}）冲突，拒绝重绑到其他 Issue Goal。`);
    }
    if (headIssue !== issue && metaGoal !== `issue-${issue}-goal`) {
      const bind = auth.markerFromBody(snap.pr.body, 'impact', issue);
      if (!bind || normalizeIssueId(String(bind.issue || '')) !== normalizeIssueId(String(issue))) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 的 head 分支 ${headRef} 不属于 Issue #${issue}：既不是 fix/issue-${issue}（或 fast-fix/issue-${issue}），也没有绑定 issue-${issue}-goal。`);
    }
    const prev = auth.markerFromBody(snap.pr.body, 'impact', issue);
    if (prev && prev.__duplicate__) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 正文含多条针对 Issue #${issue} 的 loopx-impact 标记，无法确定权威声明；请先清理为唯一标记。`);
    let impact = flags['--impact'] || String((prev && prev.level) || '').toUpperCase();
    const issueRes = ctx.gh.getIssue(issue);
    const issueImpact = issueRes.ok ? auth.issueImpactFromBody(String(issueRes.issue.body || '')) : '';
    if (issueImpact.startsWith('INVALID:')) throw new FlowFailure(`[-] [FAIL-CLOSED] Issue #${issue} 的 impact 分级非法（${issueImpact.slice(8)}）。`);
    if (issueImpact && (!impact || compareImpactLevel(issueImpact, impact) > 0)) {
      if (flags['--impact']) throw new FlowFailure(`[-] [FAIL-CLOSED] --impact ${impact} 低于 Issue #${issue} 声明的 ${issueImpact}：不能降级。`);
      ctx.errt(`    ${COLOR.yellow}[WARN] Issue #${issue} 已上调为 ${issueImpact}，PR 标记随之上调（原 ${impact || '未声明'}）。${COLOR.nc}`);
      impact = issueImpact;
    }
    if (!impact) impact = 'R1';
    let contract = flags['--contract-impact'] || String((prev && prev.contract_impact) || 'none');
    let rationale = flags['--contract-rationale'] || String((prev && prev.contract_rationale) || '');
    const prevLevel = String((prev && prev.level) || '').toUpperCase();
    if (flags['--impact'] && prevLevel && compareImpactLevel(flags['--impact'], prevLevel) < 0) throw new FlowFailure(`[-] [FAIL-CLOSED] --impact ${flags['--impact']} 低于现有标记的 ${prevLevel}：不能降级。`);
    if (flags['--contract-impact'] === 'none' && prev && prev.contract_impact === 'changed') throw new FlowFailure('[-] [FAIL-CLOSED] --contract-impact none 低于现有标记的 changed：不能降级。');
    if (!['R0', 'R1', 'R2'].includes(impact)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法影响分级 --impact ${impact}（只接受 R0|R1|R2）`);
    if (!['none', 'changed'].includes(contract)) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法 --contract-impact ${contract}（只接受 none|changed）`);
    if (impact === 'R2' && contract === 'none' && !rationale.trim()) throw new FlowFailure('[-] [FAIL-CLOSED] impact:R2 且 contract_impact=none 必须用 --contract-rationale 说明为何不改契约。');
    if (impact === 'R0' && contract !== 'none') throw new FlowFailure('[-] [FAIL-CLOSED] impact:R0 断言「无行为影响」，不能声明 --contract-impact changed；请先上调分级。');
    const adrs = Array.isArray(flags['--adr']) ? flags['--adr'] : [];
    const prevAdrs = Array.isArray(prev && prev.adrs) ? prev.adrs : [];
    if (contract === 'changed' && adrs.length === 0 && prevAdrs.length === 0) throw new FlowFailure('[-] [FAIL-CLOSED] --contract-impact changed 必须用 --adr 指明至少一份 ADR（merge 会核验其在 PR head 上为 Accepted）。');
    const regressions = (Array.isArray(flags['--regression']) && flags['--regression'].length) ? flags['--regression'] : (Array.isArray(prev && prev.regression) ? prev.regression : []);
    const rollback = flags['--rollback'] || (prev && prev.rollback) || 'revert the squash commit of this PR';
    const marker = buildImpactMarkerPayload({ issue, level: impact, contract, adrs: [...new Set([...adrs, ...prevAdrs])], regressions, rollback, rationale });
    const gen = ctx.runNodeModule('lib/workflows/authentic-review.js', ['--generate-pr-body', '--issue-body-file', '-', '--impact', impact], { input: String(issueRes.ok ? issueRes.issue.body : '') });
    const meta = impact !== 'R0' ? `<!-- loopx-meta: ${JSON.stringify({ goal_id: goalId })} -->\n` : '';
    const topic = buildTopic(ctx, feature, issue, flags);
    const sixQuestionBody = ensureSixQuestions(gen.stdout, { impact });
    const body = `${sixQuestionBody}\n\n${meta}<!-- loopx-impact: ${JSON.stringify(marker)} -->\n\n${topic}`;
    const r = ctx.gh.editPr(pr, { title: flags['--title'] || '', body });
    if (!r.ok) throw new FlowFailure('[-] PR 更新失败。');
    ctx.out(`${COLOR.green}[✓] PR #${pr} 描述已成功更新！${COLOR.nc}\n`);
    return 0;
  }
  const gen = ctx.runNodeModule('lib/workflows/authentic-review.js', ['--generate-pr-body', '--feature', feature]);
  if (gen.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] PR 正文生成失败');
  const metaContractRel = `specs/features/${feature}/04-contract.md`;
  updateGoalId = normalizeIssueGoalId(updateGoalId);
  const metaContractSha = updateSelection && updateSelection.strictScope
    ? (updateTrusted.frozenAnchorDigests && updateTrusted.frozenAnchorDigests[metaContractRel] || undefined)
    : (fs.existsSync(path.join(ctx.featurePath(feature), '04-contract.md'))
      ? ctx.sha256File(path.join(ctx.featurePath(feature), '04-contract.md'))
      : (updateMeta && typeof updateMeta.contract_sha === 'string' ? updateMeta.contract_sha : undefined));
  const metaPayload = {
    feature,
    goal_id: updateGoalId || undefined,
    contract_sha: metaContractSha,
    slice_id: updateSlice || undefined,
    pr_role: updateRole || (updateSelection && updateSelection.prRole) || 'full',
  };
  const metaTag = `<!-- loopx-meta: ${JSON.stringify(metaPayload)} -->`;
  const topicFlags = { ...flags, '--slice': updateSlice, '--role': updateRole };
  if (updateGoalId) topicFlags['--goal-id'] = updateGoalId;
  const topic = buildTopic(ctx, feature, '', topicFlags);
  const body = ensureSixQuestions(gen.stdout, { impact: 'R1' }) + `\n\n${metaTag}\n\n${topic}`;
  const r = ctx.gh.editPr(pr, { title: flags['--title'] || '', body });
  if (!r.ok) throw new FlowFailure('[-] PR 更新失败。');
  ctx.out(`${COLOR.green}[✓] PR #${pr} 描述已成功更新！${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string} feature @param {string} issue @param {any} flags */
/** Fail-closed same-topic conflict preflight used before selector-only admission failures. */
function detectTopicConflict(ctx, branch, feature, flags) {
  const base = flags['--base'] || 'main';
  const changed = changedFiles(ctx, base);
  const stackOn = flags['--stack-on'] ? Number(flags['--stack-on']) : 0;
  const issueId = flags['--issue'] || '';
  const candArgs = ['candidate', '--files', '-', '--stack-parent', String(stackOn || 0), '--issue', String(issueId || 0)];
  if (!issueId && feature) {
    const slice = flags['--slice'] || (typeof ctx.sliceFromBranch === 'function' ? ctx.sliceFromBranch(branch) : '');
    if (slice) candArgs.push('--feature', feature, '--slice', slice, '--role', flags['--role'] || 'slice');
  }
  const cand = ctx.runNodeModule('lib/review-governance.js', candArgs, { input: changed.join('\n') });
  const open = ctx.gh.listOpenPrs();
  if (!open.ok) return;
  const otherOpenPrs = open.prs.filter((p) => p && String(p.headRefName || '') !== branch);
  const indexed = ctx.runNodeModule('lib/review-governance.js', ['index-open', '--json', '-'], { input: JSON.stringify(otherOpenPrs) });
  const dir = ctx.runDir('pr-topic');
  fs.writeFileSync(path.join(dir, 'candidate.json'), cand.stdout);
  fs.writeFileSync(path.join(dir, 'open.json'), indexed.stdout);
  const cf = ctx.runNodeModule('lib/review-governance.js', ['conflict', '--candidate', path.join(dir, 'candidate.json'), '--open', path.join(dir, 'open.json')]);
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    const cfJson = JSON.parse(cf.stdout);
    if (cfJson.conflict) {
      const details = (cfJson.reasons || []).map((r) => `    - 冲突原因 (#${r.pr}): ${r.reason} (${r.detail})`).join('\n');
      throw new FlowFailure(`[-] [FAIL-CLOSED] 同一主题已有在途 PR：${(cfJson.with || []).map((n) => `#${n}`).join(', ')}\n    共享 authority roots: ${(cfJson.shared || []).join(', ')}\n${details}\n    🛠️ 如属堆叠，使用 --stack-on <pr>；如属替代，先运行 loopx-flow pr supersede <old_pr>`, 2);
    }
  } catch (e) { if (e instanceof FlowFailure) throw e; }
}

function buildTopic(ctx, feature, issue, flags) {
  const base = flags['--base'] || 'main';
  const changed = changedFiles(ctx, base);
  const args = ['candidate', '--files', '-', '--issue', String(issue || 0)];
  const slice = flags['--slice'] || ctx.sliceFromBranch(ctx.branch());
  if (!issue && feature && slice) {
    const tcf = path.join(ctx.featurePath(feature), '04-contract.md'); if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry();
    const tint = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: flags['--goal-id'] || '', cliSlice: slice, branch: ctx.branch(), contractText: fs.existsSync(tcf) ? fs.readFileSync(tcf, 'utf8') : '', registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
    if (!tint.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] PR topic Goal 身份解析失败 (${tint.code}): ${tint.message}`);
    args.push('--feature', feature, '--goal-id', tint.goal_id, '--slice', slice, '--role', flags['--role'] || 'slice');
  }
  const cand = ctx.runNodeModule('lib/review-governance.js', args, { input: changed.join('\n') });
  const topic = ctx.runNodeModule('lib/review-governance.js', ['topic-marker', '--candidate', '-'], { input: cand.stdout });
  return topic.stdout;
}

/** @param {any} ctx @param {string[]} argv */
function supersedePr(ctx, argv) {
  const oldPr = argv[0] || '';
  if (!/^[0-9]+$/.test(oldPr)) throw new FlowFailure('[-] 错误: 请指定要关闭的 PR 编号，例如: loopx-flow pr supersede 129', 2);
  let reason = 'manual supersede';
  for (let i = 1; i < argv.length; i += 1) if (argv[i] === '--reason') reason = argv[++i] || reason;
  const me = auth.ghLogin(ctx);
  const snap = ctx.gh.getPrSnapshot(oldPr);
  if (!me || !snap.ok || !snap.pr) throw new FlowFailure('[-] [FAIL-CLOSED] 无法确认当前用户或 PR 作者，拒绝关闭。');
  const author = snap.pr.author && snap.pr.author.login;
  if (me !== author) throw new FlowFailure(`[-] [FAIL-CLOSED] 只能关闭自己创建的 PR（当前 ${me}，作者 ${author}）。`);
  const topic = buildTopic(ctx, '', '', {});
  const r = ctx.gh.editPr(oldPr, { body: `${snap.pr.body}\n\n${topic}` });
  if (!r.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法把 loopx-topic 写入旧 PR body，未关闭 PR #${oldPr}。`);
  const c = ctx.gh.commentPr(oldPr, `本 PR 由后续交付取代：${reason}\n\n<!-- loopx-superseded-by -->\n`);
  if (!c.ok) throw new FlowFailure('[-] [FAIL-CLOSED] 写入 superseded 评论失败');
  const closed = ctx.gh.closePr(oldPr);
  if (!closed.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 关闭 PR #${oldPr} 失败`);
  ctx.out(`${COLOR.green}[✓] PR #${oldPr} 已标记 superseded 并关闭。${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {any} target @param {string[]} argv */
function validateReadyPrTarget(ctx, target, argv) {
  const branch = ctx.branch();
  const scanned = scanPrArgs(argv);
  if (!target || !target.snapshotOk || !target.snapshot) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${scanned.positional[0] || ''} 的 snapshot，禁止在未知身份上执行 pr ready。`);
  }
  assertSnapshotIdentityResolvable(target.snapshot, scanned.values['--goal-id'] || '', projectRegistryPath(ctx), featureContractText(ctx, target.feature), ctx.goalProjectRoot || ctx.projectRoot || '');
  const issueDelivery = isIssueDeliverySnapshot(target.snapshot);
  const localIssue = issueIdFromBranch(branch);
  const localFeature = Boolean(binding.parseBranchIdentity(branch).feature);
  const featureRequestPath = localFeature || Boolean(scanned.values['--feature'] || scanned.positional[1]);
  const issuePath = !featureRequestPath && (Boolean(localIssue) || issueDelivery);
  if (issueDelivery && !issuePath) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 跨模式冲突：PR #${scanned.positional[0] || ''} 是 issue-delivery PR（Issue #${issueIdFromSnapshot(target.snapshot)}），但本次请求/分支 ${branch} 走 feature 路径；拒绝跳过 HEAD 校验或覆盖远端 loopx-impact 标记。`);
  }
  const checkHead = () => {
    const remoteHead = String(target.snapshot.headRefOid || '').trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(remoteHead)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${scanned.positional[0] || ''} 的 headRefOid 缺失或非 40-hex（实际：${remoteHead || '(空)'}），拒绝更新/转 Ready。`);
    }
    const localHead = String((ctx.git(['rev-parse', 'HEAD']) || {}).stdout || '').trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(localHead)) {
      throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析本地 HEAD，拒绝在未知工作树上更新/置备 PR。');
    }
    if (localHead !== remoteHead) {
      throw new FlowFailure(
        `[-] [FAIL-CLOSED] HEAD 不一致：本地 ${localHead} ≠ PR #${scanned.positional[0] || ''} headRefOid ${remoteHead}。\n` +
        '    本地检出不是目标 PR 的实际 head，跨片改动或锚点篡改可能绕过预审；拒绝执行 update/ready。\n' +
        `    🛠️ 先 \`git checkout ${remoteHead}\` 到 PR 精确 HEAD，再重试。`,
      );
    }
  };
  if (issueDelivery) {
    if (localIssue && localIssue !== issueIdFromSnapshot(target.snapshot)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 与目标 PR #${scanned.positional[0] || ''} 的 Issue #${issueIdFromSnapshot(target.snapshot)} 不一致，拒绝转为 Ready。`);
    }
  }
  checkHead();
}

/** @param {any} initial @param {any} fresh @param {string} pr */
function assertReadyFreshStable(initial, fresh, pr) {
  if (!initial || !initial.snapshot || !fresh || !fresh.snapshot) return;
  const initialIssue = isIssueDeliverySnapshot(initial.snapshot);
  const freshIssue = isIssueDeliverySnapshot(fresh.snapshot);
  const initialBranch = String(initial.branch || '').trim();
  const freshBranch = String(fresh.branch || '').trim();
  const initialFeature = String(initial.feature || '').trim();
  const freshFeature = String(fresh.feature || '').trim();
  if (initialIssue !== freshIssue || initialFeature !== freshFeature || (initialBranch && freshBranch && initialBranch !== freshBranch)) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 跨模式冲突或 fresh 快照身份分类漂移：PR #${pr} 首次 feature=${initialFeature || '(空)'} issue=${initialIssue} branch=${initialBranch || '(空)'}，fresh feature=${freshFeature || '(空)'} issue=${freshIssue} branch=${freshBranch || '(空)'}，拒绝转 Ready。`);
  }
}

/** @param {any} ctx @param {string[]} argv @param {any} [target] */
function readyPr(ctx, argv, target) {
  const scanned = scanPrArgs(argv);
  const pr = String(scanned.positional[0] || '').trim();
  if (!pr) throw new FlowFailure('[-] 错误: 请指定 PR 编号，例如: loopx-flow pr ready 13');
  if (!/^[0-9]+$/.test(pr)) throw new FlowFailure(`[-] 错误: 非法 PR 编号: ${pr}，例如: loopx-flow pr ready 13`);
  const snap = ctx.gh.getPrSnapshot(pr, { fresh: true });
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr}`);
  const freshTarget = prReviewTarget(ctx, 'ready', argv, ctx.branch(), snap.pr);
  assertReadyFreshStable(target, freshTarget, pr);
  validateReadyPrTarget(ctx, freshTarget, argv);
  if (target) Object.assign(target, freshTarget);
  if (!snap.pr.isDraft) { ctx.out(`${COLOR.yellow}[i] PR #${pr} 已非 Draft，无需转换。${COLOR.nc}\n`); return 0; }
  runPrPreReview(ctx, freshTarget, ctx.branch(), argv, { currentHead: freshTarget.headRefOid });
  const r = ctx.gh.readyPr(pr);
  if (!r.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 转 Ready 失败。`);
  ctx.out(`${COLOR.green}[✓] PR #${pr} 已转为 Ready（不代表合并授权；Gate2 仍须 Mode A/B 授权）。${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string} base */
function changedFiles(ctx, base) {
  let out = String(ctx.git(['diff', '--name-only', `origin/${base}...HEAD`]).stdout || '').trim();
  if (!out) out = String(ctx.git(['show', '--pretty=format:', '--name-only', 'HEAD']).stdout || '').trim();
  return out.split('\n').filter(Boolean);
}

module.exports = { cmdPr, parseFlags };
