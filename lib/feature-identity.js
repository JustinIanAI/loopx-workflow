#!/usr/bin/env node
'use strict';

/**
 * lib/feature-identity.js — ADR-0030 M1 统一 Feature / Goal / Slice 身份解析器
 *
 * 严格贯彻 `1 Feature : 1 Goal` 与分支命名解耦（REQ-FEATURE-GOAL-BINDING-1）：
 *   解析优先级：① 显式 CLI 参数 (--feature / --goal-id / --slice)
 *              > ② PR body 机器标记 loopx-meta
 *              > ③ 分支名 feature/<name> 或 feature/<name>/<slice>（以及 fix/issue-<id>）
 *              > ④ 无法唯一解析时 Fail-Closed
 */

const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isSafeSegment(value) {
  return Boolean(value) && SAFE_SEGMENT_RE.test(value) && value !== '.' && value !== '..';
}

function parseBranchIdentity(branch) {
  const name = clean(branch);
  if (!name || name === 'HEAD') {
    return { kind: 'other', feature: '', goal_id: '', slice_id: null, issue: null };
  }

  const issueMatch = name.match(/^(?:fast-)?fix\/issue-([0-9]+)(?:[-/].*)?$/);
  if (issueMatch) {
    const issue = Number(issueMatch[1]);
    return {
      kind: 'issue',
      feature: '',
      goal_id: `issue-${issue}-goal`,
      slice_id: null,
      issue,
    };
  }

  const featureMatch = name.match(/^feature\/([^/\s]+)(?:\/([^/\s]+))?$/);
  if (featureMatch) {
    const feature = featureMatch[1];
    const slice = featureMatch[2] || null;
    if (!isSafeSegment(feature) || (slice !== null && !isSafeSegment(slice))) {
      return { kind: 'invalid', feature: '', goal_id: '', slice_id: null, issue: null };
    }
    return {
      kind: 'feature',
      feature,
      goal_id: `${feature}-goal`,
      slice_id: slice,
      issue: null,
    };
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
 * 是否为该 Issue 的规范修复分支（`fix/issue-<id>` 或 `fast-fix/issue-<id>`，无 epoch/后缀）。
 * @param {string} branch
 * @param {string|number} issue
 */
function isCanonicalIssueBranch(branch, issue) {
  const name = clean(branch);
  const id = String(issue == null ? '' : issue).trim();
  if (!name || !/^[0-9]+$/.test(id)) return false;
  return new RegExp(`^(?:fast-)?fix/issue-${id}$`).test(name);
}

function featureFromGoalId(goalId) {
  const gid = clean(goalId);
  if (!gid) return '';
  if (/^issue-[0-9]+-goal$/.test(gid)) return '';
  if (gid.endsWith('-goal')) return gid.slice(0, -'-goal'.length);
  return '';
}

function resolveFeatureIdentity(input = {}) {
  const cliFeature = clean(input.cliFeature);
  const cliGoalId = clean(input.cliGoalId);
  const cliSlice = clean(input.cliSlice);
  const branchInfo = parseBranchIdentity(input.branch || '');
  const meta = input.prMeta && typeof input.prMeta === 'object' ? input.prMeta : null;

  if (cliFeature && !isSafeSegment(cliFeature)) {
    return {
      ok: false,
      code: 'INVALID_FEATURE_NAME',
      message: `非法 feature 名称: ${cliFeature}`,
    };
  }
  if (cliSlice && !isSafeSegment(cliSlice)) {
    return {
      ok: false,
      code: 'INVALID_SLICE_NAME',
      message: `非法 slice 名称: ${cliSlice}`,
    };
  }
  if (branchInfo.kind === 'invalid') {
    return {
      ok: false,
      code: 'INVALID_BRANCH_IDENTITY',
      message: `非法特性分支格式: ${input.branch}`,
    };
  }

  const metaFeature = meta ? clean(meta.feature) : '';
  const metaGoalId = meta ? clean(meta.goal_id) : '';
  const metaSlice = meta ? clean(meta.slice_id) : '';

  if (metaFeature && metaGoalId) {
    const derived = featureFromGoalId(metaGoalId);
    if (derived && derived !== metaFeature) {
      return {
        ok: false,
        code: 'META_IDENTITY_CONFLICT',
        message: `PR loopx-meta 冲突: feature=${metaFeature} 与 goal_id=${metaGoalId} 不一致`,
      };
    }
  }

  let feature = '';
  let goalId = '';
  let sliceId = null;
  let source = 'none';

  // 1. 显式 CLI 参数最高优先
  if (cliFeature || cliGoalId) {
    feature = cliFeature || featureFromGoalId(cliGoalId);
    goalId = cliGoalId || (feature ? `${feature}-goal` : '');
    sliceId = cliSlice || metaSlice || branchInfo.slice_id || null;
    source = 'cli';
  } else if (metaFeature || metaGoalId) {
    // 2. PR loopx-meta
    if (/^issue-[0-9]+-goal$/.test(metaGoalId)) {
      feature = '';
      goalId = metaGoalId;
      sliceId = null;
    } else {
      feature = metaFeature || featureFromGoalId(metaGoalId);
      goalId = metaGoalId || (feature ? `${feature}-goal` : '');
      sliceId = metaSlice || branchInfo.slice_id || null;
    }
    source = 'pr_meta';
  } else if (branchInfo.kind === 'feature' || branchInfo.kind === 'issue') {
    // 3. 分支名解析（支持 feature/<name> 与 feature/<name>/<slice>）
    feature = branchInfo.feature;
    goalId = branchInfo.goal_id;
    sliceId = branchInfo.slice_id;
    source = 'branch';
  }

  if (!feature && !goalId) {
    return {
      ok: false,
      code: 'IDENTITY_UNRESOLVED',
      message: '无法解析 Feature / Goal 身份（请传 --feature / --goal-id 或检出 feature/<name>[/<slice>] 分支）',
      feature: '',
      goal_id: '',
      slice_id: null,
      source: 'none',
    };
  }

  return {
    ok: true,
    feature,
    goal_id: goalId,
    slice_id: sliceId,
    source,
    kind: /^issue-[0-9]+-goal$/.test(goalId) ? 'issue' : 'feature',
  };
}

function cli(argv) {
  const [sub, ...rest] = argv;
  const opt = (flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : '';
  };

  if (sub === 'parse-branch') {
    const branch = rest[0] && !rest[0].startsWith('--') ? rest[0] : opt('--branch');
    const field = opt('--field');
    const parsed = parseBranchIdentity(branch);
    if (field) {
      const val = parsed[field];
      process.stdout.write(val == null ? '' : String(val));
      return 0;
    }
    process.stdout.write(`${JSON.stringify(parsed)}\n`);
    return 0;
  }

  if (sub === 'resolve') {
    let prMeta = null;
    const rawMeta = opt('--pr-meta-json');
    if (rawMeta) {
      try {
        prMeta = JSON.parse(rawMeta);
      } catch (e) {
        process.stderr.write(`非法 --pr-meta-json: ${e.message}\n`);
        return 2;
      }
    }
    const res = resolveFeatureIdentity({
      cliFeature: opt('--feature'),
      cliGoalId: opt('--goal-id'),
      cliSlice: opt('--slice'),
      branch: opt('--branch'),
      prMeta,
    });
    const field = opt('--field');
    if (field) {
      if (!res.ok) return 1;
      const val = res[field];
      process.stdout.write(val == null ? '' : String(val));
      return 0;
    }
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return res.ok ? 0 : 1;
  }

  process.stderr.write(`unknown subcommand: ${sub || '(empty)'}\n`);
  return 2;
}

module.exports = {
  isSafeSegment,
  parseBranchIdentity,
  issueIdFromBranch,
  isCanonicalIssueBranch,
  featureFromGoalId,
  resolveFeatureIdentity,
};

if (require.main === module) {
  process.exit(cli(process.argv.slice(2)));
}
