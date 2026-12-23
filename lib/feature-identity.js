#!/usr/bin/env node
'use strict';
/** lib/feature-identity.js — ADR-0036 统一 Goal / Feature / Slice Resolver（唯一入口）。 */
const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isSafeSegment(value) {
  return typeof value === 'string' && Boolean(value) && SAFE_SEGMENT_RE.test(value) && value !== '.' && value !== '..';
}

function parseBranchIdentity(branch) {
  const name = typeof branch === 'string' ? branch.trim() : '';
  if (!name || name === 'HEAD') return { kind: 'other', feature: '', goal_id: '', slice_id: null, issue: null };
  const issueMatch = name.match(/^(?:fast-)?fix\/issue-([0-9]+)(?:[-/].*)?$/);
  if (issueMatch) { const issue = normalizeIssueId(issueMatch[1]); return { kind: 'issue', feature: '', goal_id: `issue-${issue}-goal`, slice_id: null, issue }; }
  const featureMatch = name.match(/^feature\/([^/\s]+)(?:\/([^/\s]+))?(?:\/.*)?$/);
  if (featureMatch) {
    const feature = featureMatch[1];
    const slice = featureMatch[2] || null;
    if (!isSafeSegment(feature) || (slice !== null && !isSafeSegment(slice))) return { kind: 'invalid', feature: '', goal_id: '', slice_id: null, issue: null };
    return { kind: 'feature', feature, goal_id: '', slice_id: slice, issue: null };
  }
  return { kind: 'other', feature: '', goal_id: '', slice_id: null, issue: null };
}

/**
 * Issue 修复分支的 Issue 编号（`fix/issue-<id>` 与 `fast-fix/issue-<id>[-<epoch>]` 同口径）。
 * 所有命令必须共用这一个解析器：改分支名不得绕过 Goal 绑定与 Issue 归属核对。
 * @param {string} branch
 * @returns {string}
 */
function issueIdFromBranch(branch) {
  const info = parseBranchIdentity(branch);
  return info.kind === 'issue' ? String(info.issue) : '';
}

/**
 * 数值归一化 Issue 编号（`049` ≡ `49`）；非纯数字原样返回交由调用方 fail-closed。
 * @param {string|number} raw
 * @returns {string}
 */
function normalizeIssueId(raw) {
  const v = String(raw == null ? '' : raw).trim();
  return /^[0-9]+$/.test(v) ? v.replace(/^0+(?=\d)/, '') : v;
}

/**
 * 归一化 Issue Goal ID：`issue-049-goal` -> `issue-49-goal`；非 Issue Goal 原样保留。
 * 所有冲突比较、registry 查询、bootstrap 与 PR meta 写回必须共用此口径，禁止生成第二份前导零 Goal。
 * @param {string} raw
 * @returns {string}
 */
function normalizeIssueGoalId(raw) {
  const gid = String(raw == null ? '' : raw).trim();
  const m = /^issue-([0-9]+)-goal$/.exec(gid);
  return m ? `issue-${normalizeIssueId(m[1])}-goal` : gid;
}

function featureFromGoalId(goalId) {
  const gid = typeof goalId === 'string' ? goalId.trim() : '';
  if (!gid || /^issue-[0-9]+-goal$/.test(gid)) return '';
  return gid.endsWith('-goal') ? gid.slice(0, -'-goal'.length) : '';
}

function firstTrimmedString(...values) {
  for (const v of values) if (typeof v === 'string' && v.trim()) return v.trim();
  return '';
}

function goalFeatureOwner(goal, gid) {
  if (!goal || typeof goal !== 'object') return '';
  let gf = firstTrimmedString(goal.feature, goal.feature_name, goal.feature_id);
  if (!gf && goal.metadata && typeof goal.metadata === 'object') gf = firstTrimmedString(goal.metadata.feature, goal.metadata.feature_name);
  if (!gf && goal.coordination && typeof goal.coordination === 'object') gf = firstTrimmedString(goal.coordination.feature, goal.coordination.feature_name);
  if (!gf) gf = featureFromGoalId(typeof gid === 'string' ? gid : '');
  return gf.trim();
}

function canonicalRegistryPath(file) {
  const fs = require('node:fs'); const path = require('node:path');
  const abs = path.resolve(String(file || ''));
  try { return fs.realpathSync(abs); } catch (_) {
    try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch (__) { return abs; }
  }
}

function registryRepoInScope(repo, registryFile, projectRoot) {
  const fs = require('node:fs'); const path = require('node:path');
  const localFile = path.join(projectRoot, '.loopx', 'registry.json');
  const local = canonicalRegistryPath(registryFile) === canonicalRegistryPath(localFile);
  if (local) {
    if (repo === undefined) return true;
    if (typeof repo !== 'string' || !repo.trim()) return false;
  } else if (typeof repo !== 'string' || !repo.trim()) return false;
  const raw = repo.trim();
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(path.dirname(registryFile), raw);
  const roots = [path.resolve(projectRoot)];
  try { roots.push(fs.realpathSync(projectRoot)); } catch (_) {}
  const forms = [candidate];
  try { forms.push(fs.realpathSync(candidate)); } catch (_) {}
  return forms.some((form) => roots.includes(form));
}

function resolveFeatureIdentity(input = {}) {
  /** @type {(code: string, message: string, extra?: any) => { ok: false, code: string, message: string, feature: string, goal_id: string, slice_id: any, source: string, kind: string, legacy_derived: boolean, binding?: any, conflicts?: any, goal?: any }} */ const fail = (code, message, extra = {}) => ({ ok: false, code, message, feature: extra.feature || '', goal_id: extra.goal_id || '', slice_id: extra.slice_id === undefined ? null : extra.slice_id, source: extra.source || 'none', kind: extra.kind || 'feature', legacy_derived: Boolean(extra.legacy_derived), ...(extra.binding ? { binding: extra.binding } : {}), ...(extra.conflicts ? { conflicts: extra.conflicts } : {}) });
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const cliFeature = str(input.cliFeature), cliGoalId = normalizeIssueGoalId(str(input.cliGoalId)), cliSlice = str(input.cliSlice);
  const branchInfo = parseBranchIdentity(input.branch || '');
  const meta = input.prMeta && typeof input.prMeta === 'object' ? input.prMeta : null;
  const metaFeature = meta ? str(meta.feature) : '', metaGoalId = meta ? normalizeIssueGoalId(str(meta.goal_id)) : '', metaSlice = meta ? str(meta.slice_id) : '';
  const mode = input.mode === 'write' ? 'write' : 'read';
  const contractText = typeof input.contractText === 'string' ? input.contractText : '';
  let contractGoalId = normalizeIssueGoalId(str(input.contractGoalId)), contractFeature = '';
  if (contractText) {
    if (!contractGoalId) {
      const gm = contractText.match(/^\s*[-*]\s*\*\*(?:LoopX\s+Goal|Goal-ID|Goal)\*\*\s*[:：]\s*`?([A-Za-z0-9._-]+)`?/im);
      if (gm) contractGoalId = normalizeIssueGoalId(gm[1].trim());
    }
    const fm = contractText.match(/^\s*[-*]\s*\*\*Feature\*\*\s*[:：]\s*`?([A-Za-z0-9._-]+)`?/im) || contractText.match(/^#\s+Feature(?:\s+Contract(?:\s*&\s*Tasks)?)?:\s*([A-Za-z0-9._-]+)/im);
    if (fm) contractFeature = fm[1].trim();
  }
  if (cliFeature && !isSafeSegment(cliFeature)) return fail('INVALID_FEATURE_NAME', `非法 feature 名称: ${cliFeature}`);
  if (cliSlice && !isSafeSegment(cliSlice)) return fail('INVALID_SLICE_NAME', `非法 slice 名称: ${cliSlice}`);
  if (branchInfo.kind === 'invalid') return fail('INVALID_BRANCH_IDENTITY', `非法特性分支格式: ${input.branch}`);
  const featurePairs = [];
  if (cliFeature) featurePairs.push({ source: 'cli', feature: cliFeature });
  if (contractFeature) featurePairs.push({ source: 'contract', feature: contractFeature });
  if (metaFeature) featurePairs.push({ source: 'pr_meta', feature: metaFeature });
  const binding = { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: true };
  if (metaFeature && metaGoalId && /^issue-[0-9]+-goal$/.test(metaGoalId)) {
    return fail('META_IDENTITY_CONFLICT', `PR loopx-meta 冲突: feature=${metaFeature} 与 Issue Goal=${metaGoalId} 不得并存`, { binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false } });
  }
  if (metaFeature && metaGoalId) { const derived = featureFromGoalId(metaGoalId); if (derived && derived !== metaFeature) return fail('META_IDENTITY_CONFLICT', `PR loopx-meta 冲突: feature=${metaFeature} 与 goal_id=${metaGoalId} 不一致`, { binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false } }); }
  const goalCandidates = [];
  if (cliGoalId) goalCandidates.push({ source: 'cli', goal_id: cliGoalId });
  if (contractGoalId) goalCandidates.push({ source: 'contract', goal_id: contractGoalId });
  if (metaGoalId) goalCandidates.push({ source: 'pr_meta', goal_id: metaGoalId });
  const validFeature = [];
  for (const pair of featurePairs) { if (!isSafeSegment(pair.feature)) return fail('INVALID_FEATURE_NAME', `非法 feature 名称: ${pair.feature}`); if (!validFeature.includes(pair.feature)) validFeature.push(pair.feature); }
  const feature = validFeature[0] || (branchInfo.kind === 'feature' ? branchInfo.feature : '');
  const sliceId = cliSlice || metaSlice || (branchInfo.kind === 'feature' ? branchInfo.slice_id : null);
  const bindingPresent = Boolean(cliGoalId || contractGoalId || metaGoalId);
  for (const c of goalCandidates) if (!isSafeSegment(c.goal_id)) return fail('INVALID_GOAL_ID', `非法 Goal ID: ${c.goal_id}`, { feature, slice_id: sliceId });
  if (branchInfo.kind === 'issue') {
    for (const c of goalCandidates) {
      const gm = /^issue-([0-9]+)-goal$/.exec(c.goal_id);
      if (gm && gm[1] !== String(branchInfo.issue)) {
        return fail('GOAL_BINDING_CONFLICT', `Goal ${c.goal_id}（${c.source}）与分支 Issue #${branchInfo.issue} 冲突：Issue 分支不得绑定到其他 Issue Goal`, { feature, goal_id: branchInfo.goal_id, slice_id: sliceId, source: c.source, kind: 'issue', binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false }, conflicts: goalCandidates });
      }
    }
  }
  const goalIds = [];
  for (const c of goalCandidates) if (!goalIds.includes(c.goal_id)) goalIds.push(c.goal_id);
  if (goalIds.length > 1) return fail('GOAL_BINDING_CONFLICT', 'Goal 绑定冲突：显式/契约/PR meta 必须一致', { feature, goal_id: '', slice_id: sliceId, binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false }, conflicts: goalCandidates });
  if (validFeature.length > 1) return fail('GOAL_BINDING_CONFLICT', `Feature 身份冲突: ${validFeature.join(', ')}`, { slice_id: sliceId, binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false }, conflicts: featurePairs });
  let goalId = goalIds[0] || '';
  let source = cliGoalId ? 'cli' : (contractGoalId ? 'contract' : (metaGoalId ? 'pr_meta' : 'none'));
  let legacyDerived = false;
  if (branchInfo.kind === 'issue') {
    if (cliGoalId) { goalId = cliGoalId; source = 'cli'; }
    else {
      const branchGoal = branchInfo.goal_id;
      const stray = goalCandidates.find((c) => c.goal_id !== branchGoal);
      if (stray) return fail('GOAL_BINDING_CONFLICT', `Goal ${stray.goal_id}（${stray.source}）与分支 Issue #${branchInfo.issue} 权威 Goal ${branchGoal} 冲突：无显式 --goal-id 不得用 PR meta/契约覆盖 issue-N-goal`, { feature, goal_id: branchGoal, slice_id: sliceId, source: stray.source, kind: 'issue', binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false }, conflicts: goalCandidates });
      goalId = branchGoal; source = 'branch';
    }
  }
  if (branchInfo.kind === 'feature' && goalId && /^issue-[0-9]+-goal$/.test(goalId)) {
    return fail('GOAL_BINDING_CONFLICT', `Feature 分支 ${branchInfo.feature} 不得绑定 Issue Goal ${goalId}`, { feature, goal_id: goalId, slice_id: sliceId, source, kind: 'feature', conflicts: goalCandidates });
  }
  const nameOwner = featureFromGoalId(goalId);
  if (feature && nameOwner && nameOwner !== feature) {
    return fail('GOAL_BINDING_CONFLICT', `目标 Goal ${goalId} 名称归属 Feature ${nameOwner}，与解析 Feature ${feature} 不一致（1 Feature : 1 Goal）`, { feature, goal_id: goalId, slice_id: sliceId, source, kind: 'feature', conflicts: goalCandidates });
  }
  if (!goalId && feature) {
    if (mode === 'write') return fail('GOAL_LEGACY_WRITE_FORBIDDEN', '写路径禁止使用历史派生 Goal；请在 04-contract.md 写入 LoopX Goal 或显式传入 --goal-id', { feature, slice_id: sliceId, source: 'branch', legacy_derived: true, ...(bindingPresent ? { binding } : {}) });
    goalId = `${feature}-goal`; // shortcut: legacy read-only fallback; target=ADR-0036; remove-by=Wave-4
    legacyDerived = true;
    source = source === 'none' ? 'branch' : source;
  }
  if (!feature && !goalId) return fail('IDENTITY_UNRESOLVED', '无法解析 Feature / Goal 身份（请传 --feature / --goal-id，提供冻结契约 LoopX Goal，或检出 feature/<name>[/<slice>] 分支）', { slice_id: sliceId });
  const kind = /^issue-[0-9]+-goal$/.test(goalId) ? 'issue' : 'feature';
  let goal;
  if (input.registryReader || input.registryPath) {
    let data = null;
    try {
      if (typeof input.registryReader === 'function') {
        const r = input.registryReader(input.registryPath || '');
        if (r && typeof r === 'object') data = r;
        else if (typeof r === 'string' && r.trim()) data = JSON.parse(r);
      }
      if (!data && typeof input.registryPath === 'string' && input.registryPath) data = JSON.parse(require('node:fs').readFileSync(input.registryPath, 'utf8'));
    } catch (_) { data = null; }
    const rawGoals = data && Array.isArray(data.goals) ? data.goals : null;
    const baseErr = { feature, goal_id: goalId, slice_id: sliceId, source, kind, legacy_derived: legacyDerived };
    if (!rawGoals) return fail('GOAL_NOT_FOUND', `无法读取 canonical registry 或目标 Goal 不存在: ${goalId}`, baseErr);
    const registryFile = typeof input.registryPath === 'string' ? input.registryPath : '';
    let registryRoot = str(input.projectRoot);
    if (!registryRoot && registryFile) {
      const path = require('node:path');
      const absReg = path.resolve(registryFile);
      if (path.basename(absReg) === 'registry.json' && path.basename(path.dirname(absReg)) === '.loopx') registryRoot = path.dirname(path.dirname(absReg));
    }
    if (!registryRoot || !registryFile) {
      return fail('GOAL_NOT_FOUND', `无法验证 registry 所属项目作用域（缺少 projectRoot 或 registry 路径）：目标 Goal ${goalId} 不视为本项目登记`, baseErr);
    }
    const goals = rawGoals.filter((g) => g && typeof g === 'object' && registryRepoInScope(g.repo, registryFile, registryRoot));
    const matches = [];
    for (const g of goals) if (g && (normalizeIssueGoalId(String(g.id || '')) === goalId || normalizeIssueGoalId(String(g.goal_id || '')) === goalId)) matches.push(g);
    if (!matches.length) return fail('GOAL_NOT_FOUND', `目标 Goal 未在 canonical registry 注册 (GOAL_NOT_FOUND: ${goalId})`, baseErr);
    if (matches.length > 1) return fail('GOAL_AMBIGUOUS', `Goal ${goalId} 在 registry 中重复定义`, baseErr);
    if (feature) {
      const bound = [];
      for (const g of goals) {
        if (!g) continue;
        const gid = normalizeIssueGoalId(String(g.id || g.goal_id || ''));
        const gf = goalFeatureOwner(g, gid);
        if (gid && gf === feature && !bound.includes(gid)) bound.push(gid);
      }
      if (bound.length > 1) { const conflicts = []; for (const gid of bound) conflicts.push({ source: 'registry', goal_id: gid }); return fail('GOAL_AMBIGUOUS', `同一 Feature ${feature} 绑定多个 Goal: ${bound.join(', ')}`, { ...baseErr, conflicts }); }
      if (bound.length === 1 && bound[0] !== goalId) return fail('GOAL_BINDING_CONFLICT', `Feature ${feature} 在 registry 绑定 ${bound[0]}，与解析目标 ${goalId} 不一致`, { ...baseErr, binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false } });
    }
    const g = matches[0];
    const id = normalizeIssueGoalId(String(g.id || g.goal_id || '').trim());
    const targetFeature = goalFeatureOwner(g, id);
    if (feature && targetFeature && targetFeature !== feature) {
      return fail('GOAL_BINDING_CONFLICT', `目标 Goal ${id} 归属 Feature ${targetFeature}，与解析 Feature ${feature} 不一致（1 Feature : 1 Goal）`, { feature, goal_id: id, slice_id: sliceId, source, kind: 'feature', binding: { contract_goal_id: contractGoalId, pr_goal_id: metaGoalId, consistent: false } });
    }
    const displayName = typeof g.display_name === 'string' ? g.display_name.trim() : '';
    const status = typeof g.status === 'string' ? g.status.trim() : '';
    const repo = typeof g.repo === 'string' ? g.repo.trim() : '';
    const stateFile = typeof g.state_file === 'string' ? g.state_file.trim() : '';
    if (!id || !displayName || !status || (!repo && !stateFile)) return fail('GOAL_METADATA_INCOMPLETE', `Goal ${id || '(unknown)'} 元数据不完整：需包含 id/display_name/status 与 repo 或 state_file`, baseErr);
    const coordination = g.coordination && typeof g.coordination === 'object' ? g.coordination : {};
    const authoritySources = Array.isArray(g.authority_sources) ? g.authority_sources : [];
    const rawStorage = g.storage_target || coordination.storage_target;
    const registeredAgents = Array.isArray(coordination.registered_agents) ? coordination.registered_agents : (Array.isArray(g.registered_agents) ? g.registered_agents : []);
    goal = { id, display_name: displayName, status, role: typeof g.role === 'string' ? g.role : '', repo, state_file: stateFile, authority_sources: authoritySources, authority_source_count: authoritySources.length, coordination, storage_target: rawStorage && typeof rawStorage === 'object' ? rawStorage : null, registered_agents: registeredAgents };
  }
  const result = /** @type {{ ok: true, [key: string]: any }} */ ({ ok: true, feature, goal_id: goalId, slice_id: sliceId, source, kind, legacy_derived: legacyDerived });
  if (bindingPresent) result.binding = binding;
  if (goal) result.goal = goal;
  return result;
}

function cli(argv) {
  const sub = argv[0];
  const rest = argv.slice(1);
  if (sub === 'parse-branch') {
    let branch = rest[0] && !rest[0].startsWith('--') ? rest[0] : '';
    let field = '';
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--branch') branch = rest[i + 1] || '';
      else if (rest[i] === '--field') field = rest[i + 1] || '';
    }
    const parsed = parseBranchIdentity(branch);
    if (field) { const val = parsed[field]; process.stdout.write(val == null ? '' : String(val)); return 0; }
    process.stdout.write(`${JSON.stringify(parsed)}\n`);
    return 0;
  }
  if (sub === 'resolve') {
    const opts = { cliFeature: '', cliGoalId: '', cliSlice: '', branch: '', contractText: '', contractGoalId: '', registryPath: '', projectRoot: '', mode: 'read', prMeta: null };
    let rawMeta = '', contractPath = '', field = '';
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i], val = rest[i + 1] || '';
      if (flag === '--feature') { opts.cliFeature = val; i += 1; }
      else if (flag === '--goal-id') { opts.cliGoalId = val; i += 1; }
      else if (flag === '--slice') { opts.cliSlice = val; i += 1; }
      else if (flag === '--branch') { opts.branch = val; i += 1; }
      else if (flag === '--contract') { contractPath = val; i += 1; }
      else if (flag === '--contract-goal-id') { opts.contractGoalId = val; i += 1; }
      else if (flag === '--registry' || flag === '--registry-path') { opts.registryPath = val; i += 1; }
      else if (flag === '--project-root') { opts.projectRoot = val; i += 1; }
      else if (flag === '--mode') { opts.mode = val; i += 1; }
      else if (flag === '--pr-meta-json') { rawMeta = val; i += 1; }
      else if (flag === '--field') { field = val; i += 1; }
    }
    if (!opts.projectRoot) {
      let detected = '';
      try {
        detected = String(require('node:child_process').execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim();
      } catch (_) { detected = String(process.cwd() || '').trim(); }
      if (!detected) detected = String(process.cwd() || '').trim();
      opts.projectRoot = detected ? (require('./paths').resolveCanonicalProjectRoot(detected) || detected) : '';
    }
    if (contractPath) {
      if (!require('node:fs').existsSync(contractPath)) { process.stderr.write(`契约文件不存在: ${contractPath}\n`); return 2; }
      opts.contractText = require('node:fs').readFileSync(contractPath, 'utf8');
    }
    if (rawMeta) {
      try { opts.prMeta = JSON.parse(rawMeta); } catch (e) { process.stderr.write(`非法 --pr-meta-json: ${e.message}\n`); return 2; }
    }
    const res = resolveFeatureIdentity(opts);
    if (field) {
      if (!res.ok) return 1;
      let val = res;
      for (const part of field.split('.')) val = val == null ? undefined : val[part];
      process.stdout.write(val == null ? '' : (typeof val === 'object' ? JSON.stringify(val) : String(val)));
      return 0;
    }
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return res.ok ? 0 : 1;
  }
  process.stderr.write(`unknown subcommand: ${sub || '(empty)'}\n`);
  return 2;
}

module.exports = { isSafeSegment, parseBranchIdentity, issueIdFromBranch, normalizeIssueId, normalizeIssueGoalId, featureFromGoalId, goalFeatureOwner, canonicalRegistryPath, registryRepoInScope, resolveFeatureIdentity };

if (require.main === module) { process.exit(cli(process.argv.slice(2))); }
