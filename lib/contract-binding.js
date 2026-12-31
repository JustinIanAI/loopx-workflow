// @ts-check
'use strict';

/**
 * S0 Pre-S1 Contract-Binding Integration (ADR 0038 D5.1 / 04-contract §6.4).
 *
 * Single selector deciding *which* scope contract guards a PR / slice / todo:
 *   - legacy (no strict marker in the trusted baseline main contract): always
 *     the main `specs/features/<feature>/04-contract.md`, behaviour unchanged.
 *   - strict (exact marker line at the top of the trusted main contract): the
 *     selector fixes the Gate1-approved commit P via its persistent freeze ref
 *     (or annotated tag fallback), verifies the main contract marker and the
 *     SHA256 of the main contract + all seven slice anchors from P's tree,
 *     and returns the frozen slice anchor for `slice` roles or the frozen main
 *     contract for `spec_anchor`/`full` roles.
 *
 * Trusted inputs (`approvedBaseRevision`, `frozenAnchorDigests`) MUST come from
 * Gate1 freeze metadata; this module never reads them from PR meta/body, CLI
 * flags, the PR branch, the worktree or environment variables. Callers obtain
 * them through `collectTrustedFreezeMetadata`.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { extractAllowedWriteScopes } = require('./contract-spec');

const STRICT_MARKER = '<!-- loopx-contract-scope-binding: strict-slice-anchors-v1 -->';
const STRICT_MARKER_MAX_LINE = 10;
const SLICE_IDS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
const ROLE_VALUES = ['spec_anchor', 'slice', 'full'];
const FREEZE_RECORD_SCHEMA = 'loopx_gate1_freeze_record_v0';
// Delivery/candidate branch namespaces never qualify as a trusted baseline:
// otherwise a candidate can pass `--base <itself>` (or point origin/HEAD at
// itself) and compare against its own tree, emptying the diff and hiding a
// deleted capsule / write-scope violation.
const CANDIDATE_BRANCH_PREFIXES = ['feature/', 'feat/', 'fix/', 'bugfix/', 'hotfix/', 'slice/'];
const NORMAL_DEFAULT_BRANCH_RE = /^(?:main|master|trunk|develop|development|dev|release\/.+)$/;
const ORIGIN_LS_REMOTE_TIMEOUT_MS = 15000;

function fail(code, message) {
  return { ok: false, code, message: String(message || code) };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isHex40(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{40}$/.test(value.trim());
}

function normalizeOid(value) {
  return String(value || '').trim().toLowerCase();
}

function isSafeFeature(feature) {
  return typeof feature === 'string' && /^[A-Za-z0-9._-]+$/.test(feature) && feature !== '.' && feature !== '..';
}

function parseBranchIdentity(branch) {
  const raw = String(branch || '').trim();
  const m = /^feature\/([^/\s]+)(?:\/([^/\s]+))?(?:\/.*)?$/.exec(raw);
  if (!m) return { feature: '', segment: '' };
  return { feature: m[1], segment: m[2] || '' };
}

function protectedFeaturePath(feature, relPath) {
  const prefix = `specs/features/${feature}/`;
  if (!relPath.startsWith(prefix)) return false;
  const sub = relPath.slice(prefix.length);
  return /^0[0-4]-[^/]+$/.test(sub) || /^slices\/[^/]+-contract\.md$/.test(sub);
}

function git(repoRoot, args, opts = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) };
  try {
    const raw = execFileSync('git', ['-C', repoRoot, ...args], {
      encoding: opts.binary ? null : 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts.timeout || 30000,
      env,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, status: 0, stdout: raw, stderr: '' };
  } catch (err) {
    const stdout = err && err.stdout != null ? String(err.stdout) : '';
    const stderr = err && err.stderr != null ? String(err.stderr) : String(err && err.message || '');
    return { ok: false, status: typeof err.status === 'number' ? err.status : 1, stdout, stderr };
  }
}

function gitText(repoRoot, args, opts) {
  return git(repoRoot, args, opts).stdout.trim();
}

function resolveCommit(repoRoot, ref) {
  const r = git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!r.ok) return '';
  return normalizeOid(r.stdout);
}

/**
 * Exact marker check: `STRICT_MARKER` must be a standalone exact HTML comment
 * line near the top of the main contract (byte-exact; CRLF/extra whitespace or
 * inline/backticked mentions do not opt in).
 */
function hasStrictMarker(contractText) {
  const lines = String(contractText || '').split('\n');
  const limit = Math.min(lines.length, STRICT_MARKER_MAX_LINE);
  for (let i = 0; i < limit; i += 1) {
    if (lines[i] === STRICT_MARKER) return true;
  }
  return false;
}

function mainContractRel(feature) {
  return `specs/features/${feature}/04-contract.md`;
}

function anchorRel(feature, sliceId) {
  return `specs/features/${feature}/slices/${sliceId}-contract.md`;
}

function readTreeBytes(repoRoot, rev, relPath) {
  const r = git(repoRoot, ['cat-file', 'blob', `${rev}:${relPath}`], { binary: true });
  if (!r.ok) return null;
  return Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout || '');
}

function listTreeFiles(repoRoot, rev, pathspec) {
  const r = git(repoRoot, ['ls-tree', '-r', '--name-only', rev, '--', pathspec]);
  if (!r.ok) return [];
  return String(r.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
}

function readWorktreeText(repoRoot, relPath) {
  try { return fs.readFileSync(path.join(repoRoot, relPath), 'utf8'); } catch (_) { return ''; }
}

function isTrustedBranchName(branch) {
  const b = String(branch || '').trim();
  if (!b || b === 'HEAD' || b.startsWith('-') || b.startsWith('.')) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(b) || b.includes('..') || b.includes('//') || b.endsWith('/')) return false;
  // Never accept a raw object id / abbreviated SHA as a trusted branch name.
  if (/^[0-9a-fA-F]{7,40}$/.test(b)) return false;
  return true;
}

function isCandidateBranchName(branch) {
  const b = String(branch || '').trim();
  if (!b) return false;
  const bare = b.endsWith('/') ? b.slice(0, -1) : b;
  return CANDIDATE_BRANCH_PREFIXES.some((p) => b.startsWith(p) || bare === p.slice(0, -1));
}

function isNormalDefaultBranch(branch) {
  return NORMAL_DEFAULT_BRANCH_RE.test(String(branch || '').trim());
}

function defaultRemoteBranch(repoRoot) {
  if (!repoRoot) return '';
  const ref = String(gitText(repoRoot, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']) || '').trim();
  const prefix = 'refs/remotes/origin/';
  if (!ref.startsWith(prefix)) return '';
  const branch = ref.slice(prefix.length);
  if (isCandidateBranchName(branch)) return '';
  return isTrustedBranchName(branch) ? branch : '';
}

/**
 * Validate a branch name proposed as a trusted baseline. Candidate/delivery
 * namespaces and the currently evaluated branch are never trusted baselines.
 * @param {string} branch
 * @param {string} [currentBranchName]
 * @param {{ allowDefaultSelf?: boolean }} [options]
 * @returns {string} empty when allowed, otherwise a rejection reason
 */
function baselineBranchError(branch, currentBranchName = '', options = {}) {
  const b = String(branch || '').trim();
  if (!b) return '';
  if (!isTrustedBranchName(b)) return `不可信基线分支名：${b}`;
  if (isCandidateBranchName(b)) return `候选/交付分支禁止冒充可信基线：${b}`;
  const cur = String(currentBranchName || '').trim();
  if (cur && b === cur && !(options.allowDefaultSelf && isNormalDefaultBranch(b))) {
    return `当前分支禁止冒充可信基线：${b}`;
  }
  return '';
}

function originRemoteUrl(repoRoot) {
  if (!repoRoot) return '';
  return String(gitText(repoRoot, ['config', '--get', 'remote.origin.url']) || '').trim();
}

function lsRemoteRaw(repoRoot, args) {
  return git(repoRoot, ['ls-remote', ...args], { timeout: ORIGIN_LS_REMOTE_TIMEOUT_MS });
}

function parseRemoteBranchOid(stdout, branch) {
  const wanted = `refs/heads/${branch}`;
  for (const line of String(stdout || '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2 && isHex40(parts[0]) && parts[1] === wanted) return normalizeOid(parts[0]);
  }
  return '';
}

function parseRemoteHeadSymref(stdout) {
  let targetBranch = '';
  let oid = '';
  for (const line of String(stdout || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sym = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/.exec(trimmed);
    if (sym) { targetBranch = sym[1]; continue; }
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2 && isHex40(parts[0]) && parts[1] === 'HEAD') oid = normalizeOid(parts[0]);
  }
  return { targetBranch, oid };
}

function authenticatedOriginDefault(repoRoot, originUrl, originSnapshot) {
  const cache = originSnapshot && typeof originSnapshot === 'object' ? originSnapshot : null;
  const key = `default\0${repoRoot}\0${originUrl || ''}`;
  if (cache && Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
  const r = lsRemoteRaw(repoRoot, ['--symref', 'origin', 'HEAD']);
  const remote = r.ok ? parseRemoteHeadSymref(r.stdout) : { targetBranch: '', oid: '' };
  const res = !r.ok
    ? { ok: false, message: '无法验证只读基线 origin/HEAD：origin 远端不可达' }
    : (!remote.targetBranch || !remote.oid
      ? { ok: false, message: '无法验证只读基线 origin/HEAD：origin 远端未声明默认分支 HEAD' }
      : { ok: true, targetBranch: remote.targetBranch, oid: remote.oid });
  if (cache) cache[key] = res;
  return res;
}

function remoteDefaultBranchMatches(repoRoot, remote, branch) {
  if (remote.targetBranch === branch) return true;
  const legacyAlias = (remote.targetBranch === 'main' && branch === 'master')
    || (remote.targetBranch === 'master' && branch === 'main');
  if (!legacyAlias) return false;
  return resolveCommit(repoRoot, `refs/remotes/origin/${remote.targetBranch}`) === remote.oid
    && resolveCommit(repoRoot, `refs/remotes/origin/${branch}`) === remote.oid;
}

function featureCapsuleInHistory(repoRoot, feature) {
  if (!repoRoot || !isSafeFeature(feature)) return false;
  const r = git(repoRoot, ['log', '--all', '--format=%H', '-n', '1', '--', mainContractRel(feature)]);
  return r.ok && String(r.stdout || '').trim() !== '';
}

function featureStrictMarkerInHistory(repoRoot, feature) {
  if (!repoRoot || !isSafeFeature(feature)) return false;
  const r = git(repoRoot, ['log', '--all', '-S', STRICT_MARKER, '--format=%H', '-n', '1', '--', mainContractRel(feature)]);
  return r.ok && String(r.stdout || '').trim() !== '';
}

function localBaselineRefCommit(repoRoot, branch) {
  for (const ref of [`refs/remotes/origin/${branch}`, `origin/${branch}`, `refs/heads/${branch}`]) {
    const commit = resolveCommit(repoRoot, ref);
    if (commit) return { ref, commit };
  }
  return { ref: '', commit: '' };
}

function localAliasBaselineError(repoRoot, branch) {
  const local = localBaselineRefCommit(repoRoot, branch);
  const head = resolveCommit(repoRoot, 'HEAD');
  if (!local.commit || !head || local.commit !== head) return '';
  for (const name of ['main', 'master', 'trunk']) {
    if (name === branch) continue;
    for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
      const oid = resolveCommit(repoRoot, ref);
      if (oid && oid !== head) {
        return `当前候选 HEAD 不能通过本地别名分支 ${branch} 冒充只读基线（${name} OID ${oid} ≠ HEAD ${head}）`;
      }
    }
  }
  return '';
}

function offlineExplicitBaselineError(repoRoot, branch, options = {}) {
  if (!['main', 'master', 'trunk'].includes(branch)) {
    return `离线无 origin 仓库禁止将非默认分支 ${branch} 作为可信基线`;
  }
  const local = localBaselineRefCommit(repoRoot, branch);
  const head = resolveCommit(repoRoot, 'HEAD');
  if (local.commit && head && local.commit === head && resolveCommit(repoRoot, 'HEAD^')) {
    const feature = String(options.feature || '').trim();
    if (feature && featureCapsuleInHistory(repoRoot, feature)
      && !hasMainContractInTrustedBaseline(repoRoot, feature, branch)) {
      return `离线无 origin 仓库中默认基线 ${branch} 指向候选 HEAD 且 ${feature} 胶囊已从基线树消失`;
    }
  }
  return '';
}

function originBranchBaselineError(repoRoot, branch, options = {}) {
  const originUrl = originRemoteUrl(repoRoot);
  if (!originUrl) return offlineExplicitBaselineError(repoRoot, branch, options);
  const auth = authenticatedOriginDefault(repoRoot, originUrl, options.originSnapshot || options.originCache);
  if (!auth.ok) return auth.message;
  const prBase = normalizeBaseBranch(options.prBaseRef || '', repoRoot);
  if (!remoteDefaultBranchMatches(repoRoot, auth, branch) && !(prBase && branch === prBase)) {
    return `显式只读基线 ${branch} 既不是经认证的远端默认分支 ${auth.targetBranch}，也不是可信 PR 基线`;
  }
  let remoteOid = branch === auth.targetBranch ? auth.oid : '';
  if (!remoteOid) {
    const raw = options.originSnapshot || options.originCache;
    const cache = raw && typeof raw === 'object' ? raw : null;
    const key = `branch\0${repoRoot}\0${originUrl}\0${branch}`;
    const r = cache && Object.prototype.hasOwnProperty.call(cache, key) ? cache[key] : lsRemoteRaw(repoRoot, ['origin', `refs/heads/${branch}`]);
    if (cache) cache[key] = r;
    if (!r.ok) {
      const detail = String(r.stderr || '').trim().split('\n')[0].slice(0, 160);
      return `无法验证只读基线 origin/${branch}：origin 远端不可达${detail ? `（${detail}）` : ''}`;
    }
    remoteOid = parseRemoteBranchOid(r.stdout, branch);
    if (!remoteOid) return `无法验证只读基线 origin/${branch}：远端 origin 不存在分支 refs/heads/${branch}`;
  }
  const local = localBaselineRefCommit(repoRoot, branch);
  if (!local.commit) return `无法验证只读基线 origin/${branch}：本地缺少对应的 origin/${branch} 或 ${branch} 引用`;
  if (local.commit !== remoteOid) {
    return `只读基线 origin/${branch} 与远端 OID 不一致：远端 ${remoteOid} ≠ 本地 ${local.ref} ${local.commit}`;
  }
  return '';
}

function originDefaultHeadBaselineError(repoRoot, localBranch, originSnapshot) {
  const originUrl = originRemoteUrl(repoRoot);
  if (!originUrl) return localAliasBaselineError(repoRoot, localBranch);
  const auth = authenticatedOriginDefault(repoRoot, originUrl, originSnapshot);
  if (!auth.ok) return auth.message;
  if (!remoteDefaultBranchMatches(repoRoot, auth, localBranch)) {
    return `只读基线 origin/HEAD 与远端默认分支不一致：本地指向 ${localBranch}，远端指向 ${auth.targetBranch}`;
  }
  const localBranchOid = resolveCommit(repoRoot, `refs/remotes/origin/${localBranch}`);
  if (!localBranchOid) return `只读基线 origin/${localBranch} 缺失，无法验证远端默认分支`;
  if (localBranchOid !== auth.oid) {
    return `只读基线 origin/${localBranch} 与远端默认分支 OID 不一致：远端 ${auth.oid} ≠ 本地 ${localBranchOid}`;
  }
  return '';
}

/**
 * Validate an explicit baseline ref (local branch, origin/<branch>, or
 * origin/HEAD symbolic ref) against candidate/current-branch impersonation and
 * origin provenance. With a configured origin remote, explicit branches must
 * exist remotely with an OID matching the local ref used for baseline reads;
 * origin/HEAD must match the remote symref target/OID. Pure local repos keep
 * offline compatibility while rejecting HEAD-pointing alias branches.
 * @param {string} repoRoot
 * @param {string} ref
 * @param {string} [currentBranchName]
 * @param {{
 *   allowDefaultSelf?: boolean,
 *   verifyOrigin?: boolean,
 *   prBaseRef?: string,
 *   feature?: string,
 *   originSnapshot?: Record<string, any>,
 *   originCache?: Record<string, any>,
 * }} [options]
 * @returns {string}
 */
function baselineRefRejection(repoRoot, ref, currentBranchName = '', options = {}) {
  const raw = String(ref || '').trim();
  if (!raw) return '';
  if (raw === 'origin/HEAD' || raw === 'refs/remotes/origin/HEAD') {
    if (!repoRoot) return '无法解析 origin/HEAD 可信基线';
    const symbolic = String(gitText(repoRoot, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']) || '').trim();
    if (!symbolic) return 'origin/HEAD 不是符号引用，禁止作为可信基线';
    const prefix = 'refs/remotes/origin/';
    if (!symbolic.startsWith(prefix)) return `origin/HEAD 指向非法引用：${symbolic}`;
    const localBranch = symbolic.slice(prefix.length);
    const nameErr = baselineBranchError(localBranch, currentBranchName, options);
    if (nameErr) return nameErr;
    return options.verifyOrigin !== false ? originDefaultHeadBaselineError(repoRoot, localBranch, options.originSnapshot || options.originCache) : '';
  }
  if (raw.startsWith('refs/') && !raw.startsWith('refs/heads/') && !raw.startsWith('refs/remotes/origin/')) {
    return `不可信基线引用：${raw}`;
  }
  let b = raw;
  if (b.startsWith('refs/remotes/origin/')) b = b.slice('refs/remotes/origin/'.length);
  else if (b.startsWith('origin/')) b = b.slice('origin/'.length);
  else if (b.startsWith('refs/heads/')) b = b.slice('refs/heads/'.length);
  const nameErr = baselineBranchError(b, currentBranchName, options);
  if (nameErr) return nameErr;
  return options.verifyOrigin !== false ? originBranchBaselineError(repoRoot, b, options) : '';
}

/**
 * Validate the implicit origin/HEAD-derived default baseline. When origin/HEAD
 * itself points at a candidate/current branch or a locally forged target that
 * does not match `ls-remote --symref origin HEAD`, fail closed instead of
 * silently falling back to main/master.
 * @param {string} repoRoot
 * @param {string} [currentBranchName]
 * @param {{
 *   allowDefaultSelf?: boolean,
 *   verifyOrigin?: boolean,
 *   originSnapshot?: Record<string, any>,
 *   originCache?: Record<string, any>,
 * }} [options]
 * @returns {string}
 */
function defaultBaselineRejection(repoRoot, currentBranchName = '', options = {}) {
  if (!repoRoot) return '';
  const symbolic = String(gitText(repoRoot, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']) || '').trim();
  if (!symbolic) {
    return resolveCommit(repoRoot, 'refs/remotes/origin/HEAD') ? 'origin/HEAD 不是符号引用，禁止作为可信基线' : '';
  }
  const prefix = 'refs/remotes/origin/';
  if (!symbolic.startsWith(prefix)) return `origin/HEAD 指向非法引用：${symbolic}`;
  const localBranch = symbolic.slice(prefix.length);
  const nameErr = baselineBranchError(localBranch, currentBranchName, options);
  if (nameErr) return nameErr;
  return options.verifyOrigin !== false ? originDefaultHeadBaselineError(repoRoot, localBranch, options.originSnapshot || options.originCache) : '';
}

function normalizeBaseBranch(base, repoRoot = '') {
  const raw = String(base || '').trim();
  if (!raw) return '';
  if (raw === 'origin/HEAD' || raw === 'refs/remotes/origin/HEAD') return defaultRemoteBranch(repoRoot);
  let b = raw;
  if (b.startsWith('refs/remotes/origin/')) b = b.slice('refs/remotes/origin/'.length);
  else if (b.startsWith('origin/')) b = b.slice('origin/'.length);
  else if (b.startsWith('refs/heads/')) b = b.slice('refs/heads/'.length);
  return isTrustedBranchName(b) ? b : '';
}

/**
 * Resolve a diff base ref to a trusted baseline branch name. Only real branch
 * refs (local or origin tracking) qualify; raw revisions/SHAs never do.
 */
function trustedBaseBranchFromRef(repoRoot, ref) {
  const raw = String(ref || '').trim();
  if (!raw || !repoRoot) return '';
  if (raw === 'origin/HEAD' || raw === 'refs/remotes/origin/HEAD') return defaultRemoteBranch(repoRoot);
  let b = raw;
  let remoteOnly = false;
  if (raw.startsWith('refs/remotes/origin/')) { b = raw.slice('refs/remotes/origin/'.length); remoteOnly = true; }
  else if (raw.startsWith('origin/')) { b = raw.slice('origin/'.length); remoteOnly = true; }
  else if (raw.startsWith('refs/heads/')) b = raw.slice('refs/heads/'.length);
  if (baselineBranchError(b, '')) return '';
  if (remoteOnly && !resolveCommit(repoRoot, `refs/remotes/origin/${b}`)) return '';
  if (!remoteOnly && !resolveCommit(repoRoot, `refs/heads/${b}`) && !resolveCommit(repoRoot, `refs/remotes/origin/${b}`)) return '';
  return b;
}

function baselineRefsFor(base, repoRoot = '') {
  const raw = String(base || '').trim();
  if (raw) {
    const b = normalizeBaseBranch(raw, repoRoot);
    if (!b || baselineBranchError(b, '')) return [];
    // Explicit baseline assertion: only origin/<base> and local <base>.
    // Never fall back to main/master when the requested branch is missing.
    return [...new Set([
      `refs/remotes/origin/${b}`, `origin/${b}`,
      `refs/heads/${b}`,
    ])];
  }
  const refs = [];
  const def = defaultRemoteBranch(repoRoot);
  if (def) refs.push(`refs/remotes/origin/${def}`, `origin/${def}`);
  // Never read raw origin/HEAD unconditionally: it may point at a candidate
  // branch. Only the validated symbolic default (`def`) is trusted.
  refs.push(
    'refs/remotes/origin/main', 'origin/main',
    'refs/remotes/origin/master', 'origin/master',
    'refs/heads/main', 'refs/heads/master',
  );
  return [...new Set(refs)];
}

/**
 * Read the main contract from a read-only baseline commit only. Candidate
 * branch commits, HEAD and the worktree are never consulted: an implementation
 * branch must not be able to add/remove the strict marker and switch its own
 * binding mode. Distinguish a baseline commit that has no `04-contract.md`
 * (legacy, hasFile=false) from an unavailable baseline (available=false).
 */
function readBaselineMainContract(repoRoot, feature, base = '') {
  const rel = mainContractRel(feature);
  for (const ref of baselineRefsFor(base, repoRoot)) {
    const commit = resolveCommit(repoRoot, ref);
    if (!commit) continue;
    const bytes = readTreeBytes(repoRoot, commit, rel);
    return {
      available: true,
      hasFile: Boolean(bytes),
      text: bytes ? bytes.toString('utf8') : '',
      baseline: ref,
      commit,
    };
  }
  return { available: false, hasFile: false, text: '', baseline: '', commit: '' };
}

function baselineHasStrictOptIn(repoRoot, feature, baseBranch = '') {
  if (!repoRoot || !isSafeFeature(feature)) return false;
  const baseline = readBaselineMainContract(repoRoot, feature, baseBranch);
  return Boolean(baseline.available && baseline.hasFile && hasStrictMarker(baseline.text));
}

function hasMainContractInTrustedBaseline(repoRoot, feature, baseBranch = '') {
  if (!repoRoot || !isSafeFeature(feature)) return false;
  const rel = mainContractRel(feature);
  for (const ref of baselineRefsFor(baseBranch, repoRoot)) {
    const commit = resolveCommit(repoRoot, ref);
    if (!commit) continue;
    if (readTreeBytes(repoRoot, commit, rel)) return true;
  }
  return false;
}

function hasFeatureInTrustedBaseline(repoRoot, feature, baseBranch = '') {
  if (!repoRoot || !isSafeFeature(feature)) return false;
  const prefix = `specs/features/${feature}/`;
  for (const ref of baselineRefsFor(baseBranch, repoRoot)) {
    const commit = resolveCommit(repoRoot, ref);
    if (!commit) continue;
    const files = listTreeFiles(repoRoot, commit, prefix.slice(0, -1));
    if (files.some((rel) => rel.startsWith(prefix))) return true;
  }
  return false;
}

function hasTrustedFreezeForFeature(options = {}) {
  const { repoRoot, feature, goalId = '', registryPath = '', ctx = null, gateMetadata = null } = options;
  if (!feature || !isSafeFeature(feature)) return false;
  const trusted = collectTrustedFreezeMetadata({ repoRoot, feature, goalId, registryPath, ctx, gateMetadata });
  if (trusted.approvedBaseRevision || trusted.frozenAnchorDigests || trusted.source) return true;
  const root = repoRoot || (ctx && ctx.projectRoot) || '';
  return Boolean(root && fs.existsSync(path.join(root, '.loopx', 'state', `gate1-freeze-${feature}.json`)));
}

/**
 * Whether a feature capsule is applicable to the live write-scope guard.
 * Worktree presence alone is attacker-controlled (a candidate can delete the
 * whole capsule), so trusted baseline trees and trusted Gate1 freeze evidence
 * also establish applicability and keep the frozen-anchor lock active.
 */
function isFeatureCapsuleApplicable(options = {}) {
  const feature = options.feature;
  const root = options.repoRoot || (options.ctx && options.ctx.projectRoot) || '';
  if (!root || !feature || !isSafeFeature(feature)) return false;
  if (fs.existsSync(path.join(root, 'specs', 'features', feature))) return true;
  if (hasFeatureInTrustedBaseline(root, feature, options.baseBranch || '')) return true;
  if (!originRemoteUrl(root) && featureCapsuleInHistory(root, feature)) return true;
  return hasTrustedFreezeForFeature({ ...options, repoRoot: root });
}

function normalizeDigestMap(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof k !== 'string' || !k) return null;
    if (typeof v !== 'string' || !/^[0-9a-fA-F]{64}$/.test(v.trim())) return null;
    out[k] = v.trim().toLowerCase();
  }
  return out;
}

function pickRecordFields(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw.approved_base_revision != null ? raw.approved_base_revision
    : raw.approvedBaseRevision != null ? raw.approvedBaseRevision
      : raw.approvedBase != null ? raw.approvedBase : '';
  const d = raw.frozen_anchor_digests != null ? raw.frozen_anchor_digests
    : raw.frozenAnchorDigests != null ? raw.frozenAnchorDigests
      : raw.anchor_digests != null ? raw.anchor_digests : null;
  if (!p && !d) return null;
  return { approvedBaseRevision: p, frozenAnchorDigests: d, feature: raw.feature || '' };
}

function readJsonFileSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function extractRecordFromContainer(container, feature) {
  if (!container || typeof container !== 'object' || Array.isArray(container)) return null;
  const direct = pickRecordFields(container);
  if (direct && (!direct.feature || direct.feature === feature)) return direct;
  const nestedPlaces = [
    container.features && container.features[feature],
    container.features && container.features[feature] && container.features[feature].gate1,
    container.features && container.features[feature] && container.features[feature].gate1 && container.features[feature].gate1.freeze,
    container.gate1_freezes && container.gate1_freezes[feature],
    container.gate1Freezes && container.gate1Freezes[feature],
    container.gate1 && container.gate1.freezes && container.gate1.freezes[feature],
    container.gate1 && container.gate1.freeze && container.gate1.freeze[feature],
    container.freezes && container.freezes[feature],
  ];
  for (const item of nestedPlaces) {
    const picked = pickRecordFields(item);
    if (picked) return picked;
  }
  return null;
}

function recordFromGoal(goal, feature) {
  if (!goal || typeof goal !== 'object') return null;
  const fields = pickRecordFields(goal);
  if (fields && (!fields.feature || fields.feature === feature)) return fields;
  const places = [
    goal.gate1_freeze, goal.gate1Freeze, goal.contract_freeze, goal.contractFreeze,
    goal.gate1 && goal.gate1.freeze, goal.gate1 && goal.gate1.freeze && goal.gate1.freeze[feature],
    goal.control_plane && goal.control_plane.gate1_freeze,
    goal.control_plane && goal.control_plane.gate1 && goal.control_plane.gate1.freeze,
    goal.control_plane && goal.control_plane.progress_review && goal.control_plane.progress_review.gate1_freeze,
    goal.control_plane && goal.control_plane.progress_review && goal.control_plane.progress_review.freeze,
    goal.gate_metadata && goal.gate_metadata.gate1_freeze,
    goal.gate_metadata && goal.gate_metadata.gate1 && goal.gate_metadata.gate1.freeze,
  ];
  for (const item of places) {
    const picked = pickRecordFields(item);
    if (picked && (!picked.feature || picked.feature === feature)) return picked;
  }
  return null;
}

function decodeEvidenceDigests(raw) {
  if (raw && typeof raw === 'object') return raw;
  const s = String(raw || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch (_) { /* continue */ }
  if (/^base64:/i.test(s)) {
    try { return JSON.parse(Buffer.from(s.slice(7), 'base64').toString('utf8')); } catch (_) { /* continue */ }
  }
  try { return JSON.parse(decodeURIComponent(s)); } catch (_) { return null; }
}

function recordFromGate1Evidence(ctx, goalId, feature) {
  if (!ctx || typeof ctx.readLoopxJson !== 'function' || !goalId) return null;
  try {
    const r = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId, '--role', 'user']);
    if (!r || r.status !== 0 || !r.payload) return null;
    const rows = (r.payload.todos || []).filter((t) => t
      && t.task_class === 'user_gate' && t.decision_outcome === 'approve' && !t.superseded_by);
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const fields = {};
      for (const part of String(rows[i].evidence || '').split(/[;\n]/)) {
        const idx = part.indexOf('=');
        if (idx > 0) fields[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
      if (fields.feature && fields.feature !== feature) continue;
      const p = fields.approved_base_revision || fields.approvedBaseRevision || '';
      const d = decodeEvidenceDigests(fields.frozen_anchor_digests || fields.frozenAnchorDigests || '');
      if (p || d) return { approvedBaseRevision: p, frozenAnchorDigests: d, feature };
    }
  } catch (_) { /* evidence source is optional for legacy fixtures */ }
  return null;
}

/**
 * Read the trusted Gate1 freeze record for a feature. This is the ONLY
 * production entry point for `approvedBaseRevision` / `frozenAnchorDigests`.
 * Sources (all runtime/gate metadata, never PR meta/body, CLI flags, env,
 * worktree or PR branch):
 *   1. explicit trusted `gateMetadata` fixture (tests/injection);
 *   2. local Gate1 metadata files under `.loopx/state/`
 *      (`gate1-freeze-<feature>.json`, `gate1-freeze.json`, `gate-metadata.json`);
 *   3. LoopX registry goal freeze metadata;
 *   4. Gate1 approve evidence (`todo list --role user`), when a ctx/goalId is available.
 */
/**
 * @param {{
 *   repoRoot?: string,
 *   feature?: string,
 *   goalId?: string,
 *   registryPath?: string,
 *   ctx?: any,
 *   gateMetadata?: any,
 * }} [options]
 */
function collectTrustedFreezeMetadata(options = {}) {
  const { repoRoot, feature, goalId = '', registryPath = '', ctx = null, gateMetadata = null } = options;
  const empty = { approvedBaseRevision: '', frozenAnchorDigests: null, source: '' };
  if (!feature || !isSafeFeature(feature)) return empty;
  if (gateMetadata && typeof gateMetadata === 'object') {
    const picked = extractRecordFromContainer(gateMetadata, feature) || pickRecordFields(gateMetadata);
    if (picked) return { ...empty, ...picked, source: 'gateMetadata' };
  }
  const root = repoRoot || (ctx && ctx.projectRoot) || '';
  if (root) {
    const files = [
      path.join(root, '.loopx', 'state', `gate1-freeze-${feature}.json`),
      path.join(root, '.loopx', 'state', 'gate1-freeze.json'),
      path.join(root, '.loopx', 'state', 'gate-metadata.json'),
      path.join(root, '.loopx', 'state', 'gate1-metadata.json'),
    ];
    for (const file of files) {
      const data = readJsonFileSafe(file);
      if (!data) continue;
      const picked = extractRecordFromContainer(data, feature);
      if (picked) return { ...empty, ...picked, source: `metadata_file:${path.basename(file)}` };
    }
  }
  const regFile = registryPath || (ctx && ctx.registryPath) || (root ? path.join(root, '.loopx', 'registry.json') : '');
  if (regFile) {
    const reg = readJsonFileSafe(regFile);
    const goals = reg && Array.isArray(reg.goals) ? reg.goals : [];
    for (const goal of goals) {
      if (goalId && goal && goal.id !== goalId && goal.goal_id !== goalId) continue;
      const picked = recordFromGoal(goal, feature);
      if (picked) return { ...empty, ...picked, source: 'registry_goal' };
    }
  }
  const fromEvidence = recordFromGate1Evidence(ctx, goalId, feature);
  if (fromEvidence) return { ...fromEvidence, source: 'gate1_evidence' };
  return empty;
}

function remoteRefInfo(repoRoot, remote, ref) {
  const r = git(repoRoot, ['ls-remote', remote, ref], { timeout: 30000 });
  if (!r.ok) return { queried: false, present: false, oid: '', peeled: '', error: r.stderr };
  const lines = String(r.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  let oid = '';
  let peeled = '';
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    if (parts[1] === ref) oid = normalizeOid(parts[0]);
    else if (parts[1] === `${ref}^{}`) peeled = normalizeOid(parts[0]);
  }
  return { queried: true, present: Boolean(oid), oid, peeled, error: '' };
}

function inspectLocalRef(repoRoot, ref, kind, P) {
  const direct = git(repoRoot, ['rev-parse', '--verify', '--quiet', ref]);
  if (!direct.ok) return { present: false, valid: false, reason: '' };
  const oid = normalizeOid(direct.stdout);
  if (kind === 'tag') {
    const typeRes = git(repoRoot, ['cat-file', '-t', ref]);
    if (!typeRes.ok || String(typeRes.stdout || '').trim() !== 'tag') {
      return { present: true, valid: false, reason: `fallback tag ${ref} 不是 annotated tag` };
    }
    const peel = resolveCommit(repoRoot, ref);
    if (peel !== P) return { present: true, valid: false, reason: `fallback tag ${ref} peel ${peel || '(unresolvable)'} != ${P}` };
    return { present: true, valid: true, oid };
  }
  if (oid !== P) return { present: true, valid: false, reason: `primary freeze ref ${ref} 指向 ${oid || '(unresolvable)'} != ${P}` };
  const peel = resolveCommit(repoRoot, ref);
  if (peel !== P) return { present: true, valid: false, reason: `primary freeze ref ${ref} commit ${peel || '(unresolvable)'} != ${P}` };
  return { present: true, valid: true, oid };
}

/**
 * Resolve and verify P via its deterministic persistent freeze ref or the
 * annotated tag fallback. Fresh clones without the ref/object fetch from the
 * trusted `origin` remote and verify the advertised/peeled OID equals P.
 */
function resolveFrozenCommit(repoRoot, feature, P) {
  if (!isSafeFeature(feature) || !isHex40(P)) return fail('SLICE_ANCHOR_UNVERIFIED', 'approvedBaseRevision 非法或 feature 非法');
  const commitP = normalizeOid(P);
  const primaryRef = `refs/loopx/contract-freezes/${feature}/${commitP}`;
  const tagRef = `refs/tags/loopx-contract-freezes/${feature}/${commitP}`;
  let primary = inspectLocalRef(repoRoot, primaryRef, 'primary', commitP);
  let tag = inspectLocalRef(repoRoot, tagRef, 'tag', commitP);
  if (primary.present && !primary.valid) return fail('SLICE_ANCHOR_UNVERIFIED', primary.reason);
  if (tag.present && !tag.valid) return fail('SLICE_ANCHOR_UNVERIFIED', tag.reason);

  const originUrl = gitText(repoRoot, ['remote', 'get-url', 'origin']);
  if (!originUrl) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `缺少受信 origin，无法证明持久 freeze ref/tag 已发布：${primaryRef}`);
  }
  const rp = remoteRefInfo(repoRoot, 'origin', primaryRef);
  const rt = remoteRefInfo(repoRoot, 'origin', tagRef);
  if (!rp.queried && !rt.queried) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `无法从受信 origin 核验持久 freeze ref/tag：${primaryRef}`);
  }
  if (primary.present && !(rp.queried && rp.present)) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `本地 ${primaryRef} 未发布到受信 origin`);
  }
  if (tag.present && !(rt.queried && rt.present)) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `本地 ${tagRef} 未发布到受信 origin`);
  }
  if (!rp.present && !rt.present) {
    if (!rp.queried || !rt.queried) {
      return fail('SLICE_ANCHOR_UNVERIFIED', `无法从受信 origin 完整核验持久 freeze ref/tag：${primaryRef}`);
    }
    return fail('SLICE_ANCHOR_UNVERIFIED', `持久 freeze ref/tag 缺失：${primaryRef} / ${tagRef}`);
  }
  if (rp.present) {
    if (rp.oid !== commitP) return fail('SLICE_ANCHOR_UNVERIFIED', `远端 ${primaryRef} 指向 ${rp.oid || '?'} != ${commitP}`);
    if (!primary.present) {
      const f = git(repoRoot, ['fetch', '--no-tags', '--quiet', 'origin', `+${primaryRef}:${primaryRef}`]);
      if (!f.ok) return fail('SLICE_ANCHOR_UNVERIFIED', `无法从 origin fetch ${primaryRef}: ${f.stderr}`);
      primary = inspectLocalRef(repoRoot, primaryRef, 'primary', commitP);
      if (!primary.valid) return fail('SLICE_ANCHOR_UNVERIFIED', primary.reason || `fetch 后 ${primaryRef} 校验失败`);
    }
  }
  if (rt.present) {
    if (rt.peeled && rt.peeled !== commitP) return fail('SLICE_ANCHOR_UNVERIFIED', `远端 ${tagRef} peel ${rt.peeled} != ${commitP}`);
    if (!tag.present) {
      const f = git(repoRoot, ['fetch', '--no-tags', '--quiet', 'origin', `+${tagRef}:${tagRef}`]);
      if (!f.ok) return fail('SLICE_ANCHOR_UNVERIFIED', `无法从 origin fetch ${tagRef}: ${f.stderr}`);
      tag = inspectLocalRef(repoRoot, tagRef, 'tag', commitP);
      if (!tag.valid) return fail('SLICE_ANCHOR_UNVERIFIED', tag.reason || `fetch 后 ${tagRef} 校验失败`);
    } else if (rt.oid && tag.oid !== rt.oid) {
      return fail('SLICE_ANCHOR_UNVERIFIED', `本地 ${tagRef} 与远端 advertised OID 不一致`);
    }
  }
  if (!primary.valid && !tag.valid) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `持久 freeze ref/tag 未解析为 ${commitP}`);
  }
  const exists = git(repoRoot, ['cat-file', '-e', `${commitP}^{commit}`]);
  if (!exists.ok) return fail('SLICE_ANCHOR_UNVERIFIED', `冻结 commit 对象不可解析：${commitP}`);
  return { ok: true, approvedBaseRevision: commitP };
}

function verifyFrozenContract(repoRoot, feature, approvedBaseRevision, frozenAnchorDigests, opts = {}) {
  if (!isHex40(approvedBaseRevision)) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `approvedBaseRevision 缺失或非 40-hex：${approvedBaseRevision}`);
  }
  const P = normalizeOid(approvedBaseRevision);
  const refCheck = resolveFrozenCommit(repoRoot, feature, P);
  if (!refCheck.ok) return refCheck;
  const digestMap = normalizeDigestMap(frozenAnchorDigests);
  if (!digestMap) return fail('SLICE_ANCHOR_UNVERIFIED', 'frozenAnchorDigests 缺失、类型错误或摘要非 64-hex');

  const mainRel = mainContractRel(feature);
  const mainBytes = readTreeBytes(repoRoot, P, mainRel);
  if (!mainBytes) return fail('SLICE_ANCHOR_UNVERIFIED', `冻结树缺少主契约：${mainRel}`);
  if (!hasStrictMarker(mainBytes.toString('utf8'))) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `冻结主契约缺少精确 strict marker（${STRICT_MARKER}）`);
  }
  const selectedPath = String(opts.selectedPath || '');
  const expectedPaths = [mainRel, ...SLICE_IDS.map((id) => anchorRel(feature, id))];
  const files = new Map();
  for (const rel of expectedPaths) {
    const bytes = rel === mainRel ? mainBytes : readTreeBytes(repoRoot, P, rel);
    if (!bytes) {
      // A missing selected slice anchor is reported by the selector as
      // SLICE_CONTRACT_MISSING (never fallback to the main contract). Integrity
      // failures of the rest of the frozen set still fail as SLICE_ANCHOR_UNVERIFIED.
      if (rel === selectedPath && rel !== mainRel) continue;
      return fail('SLICE_ANCHOR_UNVERIFIED', `冻结树缺少锚点：${rel}`);
    }
    if (!Object.prototype.hasOwnProperty.call(digestMap, rel)) {
      return fail('SLICE_ANCHOR_UNVERIFIED', `frozenAnchorDigests 缺少冻结路径：${rel}`);
    }
    const actual = sha256(bytes);
    if (actual !== digestMap[rel]) {
      return fail('SLICE_ANCHOR_UNVERIFIED', `冻结摘要不符：${rel} (expected ${digestMap[rel]}, actual ${actual})`);
    }
    files.set(rel, bytes);
  }
  return { ok: true, approvedBaseRevision: P, frozenAnchorDigests: digestMap, files };
}

function uniqueSignal(values, label) {
  const present = values.map((v) => String(v || '').trim()).filter(Boolean);
  const uniq = [...new Set(present)];
  if (uniq.length > 1) return fail('SLICE_IDENTITY_CONFLICT', `${label} 信号冲突：${uniq.join(' vs ')}`);
  return { ok: true, value: uniq[0] || '' };
}

function metaField(prMeta, snake, camel) {
  if (!prMeta || typeof prMeta !== 'object') return '';
  const v = prMeta[snake] != null ? prMeta[snake] : prMeta[camel];
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}

/**
 * Select the single authoritative scope contract for (feature, slice_id, pr_role).
 * @param {{
 *   repoRoot?: string,
 *   feature?: string,
 *   branch?: string,
 *   cliSlice?: string,
 *   cliRole?: string,
 *   prMeta?: any,
 *   approvedBaseRevision?: string | null,
 *   frozenAnchorDigests?: Record<string, string> | null,
 *   baseBranch?: string,
 *   prBaseRef?: string,
 *   originSnapshot?: Record<string, any>,
 *   originCache?: Record<string, any>,
 * }} options
 */
function resolveScopeContract(options = {}) {
  const repoRoot = options.repoRoot;
  if (!repoRoot || !fs.existsSync(repoRoot)) return fail('SLICE_CONTRACT_UNRESOLVED', 'repoRoot 缺失或不存在');
  const prMeta = options.prMeta && typeof options.prMeta === 'object' ? options.prMeta : {};
  const branchInfo = parseBranchIdentity(options.branch);
  const featureSignals = uniqueSignal([options.feature, metaField(prMeta, 'feature', 'feature'), branchInfo.feature], 'feature');
  if (!featureSignals.ok) return featureSignals;
  const feature = featureSignals.value;
  if (!feature || !isSafeFeature(feature)) return fail('SLICE_CONTRACT_UNRESOLVED', `无法解析合法 feature：${feature || '(空)'}`);

  const evaluatedBranch = String(options.branch || '').trim() || currentBranch(repoRoot);
  const explicitBase = String(options.baseBranch || '').trim();
  const originSnapshot = options.originSnapshot || options.originCache;
  const baselineRejection = explicitBase
    ? baselineRefRejection(repoRoot, explicitBase, evaluatedBranch, { prBaseRef: options.prBaseRef || '', feature, originSnapshot })
    : defaultBaselineRejection(repoRoot, evaluatedBranch, { originSnapshot });
  if (baselineRejection) return fail('SLICE_ANCHOR_UNVERIFIED', `${baselineRejection}，拒绝将其作为可信基线`);
  if (!originRemoteUrl(repoRoot) && featureCapsuleInHistory(repoRoot, feature)
    && !hasMainContractInTrustedBaseline(repoRoot, feature, explicitBase)) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `离线无 origin 且历史存在 ${feature} 胶囊但只读基线树缺失，拒绝跳过守卫`);
  }
  if (!originRemoteUrl(repoRoot) && featureStrictMarkerInHistory(repoRoot, feature)) {
    return fail('SLICE_ANCHOR_UNVERIFIED', `离线无 origin 且历史存在 ${feature} strict marker，禁止降级为 legacy_main`);
  }

  const hasP = options.approvedBaseRevision != null && String(options.approvedBaseRevision).trim() !== '';
  const hasD = options.frozenAnchorDigests != null;
  const hasFreezeClaim = hasP || hasD;
  let strict = false;
  if (hasFreezeClaim) {
    strict = true;
  } else {
    const baseline = readBaselineMainContract(repoRoot, feature, explicitBase);
    if (!baseline.available) {
      return fail('SLICE_ANCHOR_UNVERIFIED', '无法解析只读基线（origin/main 或本地 main/master），拒绝从候选分支或工作树推断绑定模式');
    }
    strict = baseline.hasFile && hasStrictMarker(baseline.text);
  }

  const branchSliceSignal = strict
    ? (SLICE_IDS.includes(branchInfo.segment) ? branchInfo.segment : '')
    : branchInfo.segment;
  const sliceSignals = uniqueSignal([
    options.cliSlice,
    metaField(prMeta, 'slice_id', 'sliceId'),
    branchSliceSignal,
  ], 'slice');
  if (!sliceSignals.ok) return sliceSignals;
  const sliceId = sliceSignals.value;

  const roleSignals = uniqueSignal([
    options.cliRole,
    metaField(prMeta, 'pr_role', 'prRole'),
  ], 'role');
  if (!roleSignals.ok) return roleSignals;
  let role = roleSignals.value;
  if (role && !ROLE_VALUES.includes(role)) {
    return fail('SLICE_CONTRACT_UNRESOLVED', `未知角色：${role}（只接受 spec_anchor|slice|full）`);
  }
  if (!role) {
    if (sliceId) role = sliceId === 'spec' ? 'spec_anchor' : 'slice';
    else role = 'spec_anchor';
  }

  if (strict) {
    if (role === 'slice') {
      if (!sliceId || !SLICE_IDS.includes(sliceId)) {
        return fail('SLICE_CONTRACT_UNRESOLVED', `strict 显式 slice 角色必须提供合法 S0–S6，实际：${sliceId || '(缺失)'}`);
      }
    } else if (role === 'spec_anchor') {
      if (sliceId && sliceId !== 'spec') {
        return fail('SLICE_IDENTITY_CONFLICT', `spec_anchor 仅允许无切片或 spec，实际切片信号：${sliceId}`);
      }
    } else if (role === 'full') {
      if (sliceId) return fail('SLICE_IDENTITY_CONFLICT', `full 仅用于无切片整 Feature PR，实际切片信号：${sliceId}`);
    }
    if (!hasFreezeClaim) {
      return fail('SLICE_ANCHOR_UNVERIFIED', 'strict 模式缺少可信 Gate1 冻结记录（approvedBaseRevision/frozenAnchorDigests）');
    }
    const selectedRel = role === 'slice' ? anchorRel(feature, sliceId) : mainContractRel(feature);
    const frozen = verifyFrozenContract(repoRoot, feature, options.approvedBaseRevision, options.frozenAnchorDigests, { selectedPath: selectedRel });
    if (!frozen.ok) return frozen;
    const bytes = frozen.files.get(selectedRel);
    if (!bytes) return fail('SLICE_CONTRACT_MISSING', `冻结基线缺少选中切片锚点：${selectedRel}`);
    const extracted = extractAllowedWriteScopes(bytes.toString('utf8'));
    if (!extracted.declared || extracted.scopes.length === 0) {
      return fail('SLICE_CONTRACT_INVALID', `${selectedRel} 的 Allowed Write Scope 为空或非法`);
    }
    return {
      ok: true,
      contractPath: selectedRel,
      sliceId: role === 'slice' ? sliceId : (sliceId || null),
      prRole: role,
      source: role === 'slice' ? 'frozen_anchor' : 'frozen_main',
      strictScope: true,
      approvedBaseRevision: frozen.approvedBaseRevision,
      anchorDigest: sha256(bytes),
    };
  }

  // Legacy (no strict marker): any role selects the main contract; slice IDs
  // are not constrained to S0–S6 and no standalone anchors are required.
  return {
    ok: true,
    contractPath: mainContractRel(feature),
    sliceId: sliceId || null,
    prRole: role,
    source: 'legacy_main',
    strictScope: false,
    approvedBaseRevision: null,
    anchorDigest: null,
  };
}

function currentBranch(repoRoot) {
  const r = git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const b = String(r.stdout || '').trim();
  return b === 'HEAD' ? '' : b;
}

/**
 * Live helper shared by pr/pre-review/todo/check/review: gather trusted Gate1
 * freeze metadata and call the single selector. `gateMetadata` exists only for
 * trusted injection (tests); never pass PR meta/body/CLI/env values here.
 */
/**
 * @param {{
 *   repoRoot?: string,
 *   feature?: string,
 *   branch?: string,
 *   cliSlice?: string,
 *   cliRole?: string,
 *   prMeta?: any,
 *   goalId?: string,
 *   registryPath?: string,
 *   ctx?: any,
 *   gateMetadata?: any,
 *   baseBranch?: string,
 *   prBaseRef?: string,
 *   originSnapshot?: Record<string, any>,
 *   originCache?: Record<string, any>,
 * }} [options]
 */
function resolveLiveBinding(options = {}) {
  const {
    repoRoot, feature, branch = '', cliSlice = '', cliRole = '', prMeta = null,
    goalId = '', registryPath = '', ctx = null, gateMetadata = null, baseBranch = '', prBaseRef = '',
  } = options;
  const originSnapshot = options.originSnapshot || options.originCache || (ctx && ctx.originSnapshot) || undefined;
  const effectiveBranch = branch || currentBranch(repoRoot);
  const trusted = collectTrustedFreezeMetadata({ repoRoot, feature, goalId, registryPath, ctx, gateMetadata });
  const selection = resolveScopeContract({
    repoRoot, feature, branch: effectiveBranch, cliSlice, cliRole, prMeta,
    approvedBaseRevision: trusted.approvedBaseRevision || undefined,
    frozenAnchorDigests: trusted.frozenAnchorDigests || undefined,
    baseBranch: baseBranch || undefined, prBaseRef: prBaseRef || undefined, originSnapshot,
  });
  return { selection, trusted, branch: effectiveBranch };
}

function readScopeContractText(repoRoot, feature, selection) {
  if (!selection || !selection.ok) return '';
  if (selection.strictScope) {
    const bytes = readTreeBytes(repoRoot, selection.approvedBaseRevision, selection.contractPath);
    if (!bytes) throw new Error(`无法从冻结 commit ${selection.approvedBaseRevision} 读取 ${selection.contractPath}`);
    return bytes.toString('utf8');
  }
  return readWorktreeText(repoRoot, selection.contractPath || mainContractRel(feature));
}

function listDiskProtectedFiles(repoRoot, feature) {
  const base = path.join(repoRoot, 'specs', 'features', feature);
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!ent.isFile()) continue;
      const rel = path.relative(repoRoot, full).split(path.sep).join('/');
      if (protectedFeaturePath(feature, rel)) out.push(rel);
    }
  };
  walk(base);
  return out;
}

/**
 * Immutable frozen anchor lock: compare candidate protected paths by content
 * SHA256 (not ancestry/merge-base) against the frozen P tree. Adding, deleting,
 * renaming or modifying any `00-…04-*` or `slices/*-contract.md` (including the
 * PR's own anchor) yields `SLICE_ANCHOR_MODIFIED` even if `contract_sha` is
 * unchanged. Only a newly Gate1-frozen Spec revision (new P + new persistent
 * ref) matches the new frozen tree.
 */
/**
 * @param {{
 *   repoRoot?: string,
 *   feature?: string,
 *   approvedBaseRevision?: string,
 *   frozenAnchorDigests?: Record<string, string> | null,
 *   candidateRevision?: string,
 *   useWorktree?: boolean,
 * }} [options]
 */
function checkFrozenAnchorImmutability(options = {}) {
  const {
    repoRoot, feature, approvedBaseRevision, frozenAnchorDigests = null,
    candidateRevision = 'HEAD', useWorktree = true,
  } = options;
  if (!isHex40(approvedBaseRevision) || !isSafeFeature(feature)) {
    return fail('SLICE_ANCHOR_UNVERIFIED', 'approvedBaseRevision 或 feature 非法，无法校验冻结锚点不可变锁');
  }
  const P = normalizeOid(approvedBaseRevision);
  const frozenCommit = git(repoRoot, ['cat-file', '-e', `${P}^{commit}`]);
  if (!frozenCommit.ok) return fail('SLICE_ANCHOR_UNVERIFIED', `冻结 commit 对象不可解析：${P}`);
  const frozenPaths = listTreeFiles(repoRoot, P, `specs/features/${feature}`).filter((p) => protectedFeaturePath(feature, p));
  const frozenMap = new Map();
  for (const rel of frozenPaths) {
    const bytes = readTreeBytes(repoRoot, P, rel);
    if (!bytes) return fail('SLICE_ANCHOR_UNVERIFIED', `冻结树文件不可读：${rel}`);
    frozenMap.set(rel, sha256(bytes));
  }
  if (frozenAnchorDigests && typeof frozenAnchorDigests === 'object') {
    const dm = normalizeDigestMap(frozenAnchorDigests);
    if (!dm) return fail('SLICE_ANCHOR_UNVERIFIED', 'frozenAnchorDigests 非法');
    const required = [mainContractRel(feature), ...SLICE_IDS.map((id) => anchorRel(feature, id))];
    for (const rel of required) {
      if (!dm[rel] || frozenMap.get(rel) !== dm[rel]) {
        return fail('SLICE_ANCHOR_UNVERIFIED', `冻结摘要与冻结树不一致：${rel}`);
      }
    }
  }

  const candidateMap = new Map();
  if (useWorktree) {
    const diskPaths = listDiskProtectedFiles(repoRoot, feature);
    const headPaths = candidateRevision
      ? listTreeFiles(repoRoot, candidateRevision, `specs/features/${feature}`).filter((p) => protectedFeaturePath(feature, p))
      : [];
    const all = new Set([...diskPaths, ...headPaths]);
    for (const rel of all) {
      const abs = path.join(repoRoot, rel);
      if (fs.existsSync(abs)) {
        try { candidateMap.set(rel, sha256(fs.readFileSync(abs))); } catch (_) { /* deleted/unreadable */ }
      }
    }
  } else {
    const paths = listTreeFiles(repoRoot, candidateRevision, `specs/features/${feature}`).filter((p) => protectedFeaturePath(feature, p));
    for (const rel of paths) {
      const bytes = readTreeBytes(repoRoot, candidateRevision, rel);
      if (!bytes) return fail('SLICE_ANCHOR_MODIFIED', `候选树文件不可读：${rel}`);
      candidateMap.set(rel, sha256(bytes));
    }
  }

  const modified = [];
  const union = new Set([...frozenMap.keys(), ...candidateMap.keys()]);
  for (const rel of [...union].sort()) {
    if (!frozenMap.has(rel) || !candidateMap.has(rel) || frozenMap.get(rel) !== candidateMap.get(rel)) modified.push(rel);
  }
  if (modified.length) {
    return {
      ok: false,
      code: 'SLICE_ANCHOR_MODIFIED',
      message: `SLICE_ANCHOR_MODIFIED: 冻结契约/锚点不可变（按内容/摘要比较，非 ancestry）；被修改/新增/删除/改名: ${modified.join(', ')}`,
      modifiedPaths: modified,
    };
  }
  return { ok: true, modifiedPaths: [] };
}

module.exports = {
  STRICT_MARKER,
  isSafeFeature,
  isCandidateBranchName,
  isNormalDefaultBranch,
  baselineBranchError,
  baselineRefRejection,
  defaultBaselineRejection,
  trustedBaseBranchFromRef,
  FREEZE_RECORD_SCHEMA,
  SLICE_IDS,
  parseBranchIdentity,
  currentBranch,
  hasStrictMarker,
  protectedFeaturePath,
  resolveScopeContract,
  resolveLiveBinding,
  readScopeContractText,
  collectTrustedFreezeMetadata,
  baselineHasStrictOptIn,
  hasFeatureInTrustedBaseline,
  isFeatureCapsuleApplicable,
  resolveFrozenCommit,
  verifyFrozenContract,
  checkFrozenAnchorImmutability,
};
