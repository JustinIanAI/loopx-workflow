// @ts-check
'use strict';

/**
 * In-process Gate2 branch protection check & convergence (`lib/workflows/branch-protection.js`).
 * Consolidates `scripts/setup-branch-protection.sh` and `scripts/branch-protection.js`.
 */
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../paths');
const statusChecks = require('../domain/status-checks');
const { createGhClient } = require('../adapters/gh');
const { FlowFailure } = require('./runtime');

const SCHEMA_VERSION = 'branch_protection_check_v0';
const PROOF_FRESHNESS_WORKFLOW_REL = '.github/workflows/proof-freshness.yml';
const VALID_BRANCH_RE = /^[A-Za-z0-9._-]+$/;
const VALID_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

const USAGE = `用法: loopx-flow branch-protection [--mode independent|single_owner] [--branch main] [--check|--apply]

  --check   只读检查 (默认); 输出一行 JSON, ok=true 时 exit 0
  --apply   幂等收敛分支保护, 然后内部 --check 并按其结果退出
  --mode    显式模式; 缺省读取 loopx-workflow.config.json 的 authorization_mode
  --branch  目标分支, 默认 main

分支保护规则按 authorization_mode 区分 (见 ADR-0012):
  independent  : PR + >=1 approving review + status check "Four Gates" + "Proof Freshness" (strict)
  single_owner : PR + status check "Four Gates" + "Proof Freshness" (strict), 不要求 approving review
共同: enforce_admins=true, allow_force_pushes=false, allow_deletions=false
`;

/** @param {string} configPath */
function readAuthMode(configPath) {
  let config;
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (_) {
    return { ok: false, code: 2, mode: '', error: `配置不是合法 JSON 对象: ${configPath} [config_invalid]` };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { ok: false, code: 2, mode: '', error: `配置不是合法 JSON 对象: ${configPath} [config_invalid]` };
  }
  if (typeof config.schema_version !== 'undefined' && config.schema_version !== 'loopx_workflow_config_v0') {
    return { ok: false, code: 3, mode: '', error: `配置 schema_version 非法: ${configPath} [config_invalid]` };
  }
  const mode = config.authorization_mode;
  if (mode !== 'independent' && mode !== 'single_owner') {
    return { ok: false, code: 4, mode: '', error: `authorization_mode 缺失或非法: ${configPath} [mode_invalid]` };
  }
  return { ok: true, code: 0, mode, error: '' };
}

/** @param {string} configPath */
function readRequiredChecks(configPath) {
  if (!configPath || !fs.existsSync(configPath)) return { ok: true, code: 0, checks: [], error: '' };
  let config;
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (_) {
    return { ok: false, code: 2, checks: [], error: `配置 required_status_checks 非法: ${configPath} [config_invalid]` };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { ok: false, code: 2, checks: [], error: `配置 required_status_checks 非法: ${configPath} [config_invalid]` };
  }
  const res = statusChecks.parseConfiguredStatusChecks(config);
  if (!res.ok) return { ok: false, code: 5, checks: [], error: `配置 required_status_checks 非法: ${configPath} [config_invalid]` };
  return { ok: true, code: 0, checks: res.custom ? res.checks : [], error: '' };
}

/** @param {any} value */
function isEnabledFlag(value) {
  if (typeof value === 'boolean') return value;
  if (value && typeof value === 'object' && typeof value.enabled === 'boolean') return value.enabled;
  return null;
}

/** @param {string} text */
function classifyApiFailure(text = '') {
  const s = String(text || '');
  if (s.includes('HTTP 404') || s.includes('Not Found') || s.includes('Branch not protected')) {
    return 'protection_missing';
  }
  return 'gh_api_failed';
}

/**
 * Compare classic branch protection + rulesets against mode policy.
 * @param {any} protectionInput
 * @param {{
 *   mode: string, branch: string, rules?: any[], requireProofFreshness?: boolean,
 *   expectedChecks?: string[], requiredChecksRaw?: string
 * }} opts
 */
function compareProtection(protectionInput, opts) {
  const mode = String(opts.mode || '');
  const branch = String(opts.branch || 'main');
  const requireProofFreshness = Boolean(opts.requireProofFreshness);
  const expectedChecks = Array.isArray(opts.expectedChecks) && opts.expectedChecks.length > 0
    ? opts.expectedChecks
    : statusChecks.parseExpectedChecksArg(opts.requiredChecksRaw || '');
  /** @type {string[]} */
  const reasons = [];

  let protection = protectionInput;
  let parseFailed = false;
  if (typeof protectionInput === 'string') {
    try { protection = JSON.parse(protectionInput); } catch (_) { parseFailed = true; protection = null; }
  }
  const rules = Array.isArray(opts.rules) ? opts.rules : [];
  const hasRuleset = rules.length > 0;

  if ((parseFailed || !protection || typeof protection !== 'object' || Array.isArray(protection)) && !hasRuleset) {
    reasons.push('malformed_protection_json');
  } else {
    const p = (protection && typeof protection === 'object' && !Array.isArray(protection)) ? protection : {};
    const requiredStatusChecks = p.required_status_checks;
    /** @type {string[]} */ const rulesetChecks = []; /** @type {string[]} */ const strictRulesetChecks = [];
    for (const r of rules) {
      if (!r || r.type !== 'required_status_checks' || !r.parameters || !Array.isArray(r.parameters.required_status_checks)) continue;
      const isStrict = r.parameters.strict_required_status_checks_policy === true;
      for (const item of r.parameters.required_status_checks) {
        const ctxName = (item && item.context) || '';
        if (ctxName) { rulesetChecks.push(ctxName); if (isStrict) strictRulesetChecks.push(ctxName); }
      }
    }

    const { contexts, checks } = statusChecks.evaluateProtectionStatusChecks({
      expectedChecks, requiredStatusChecks, rulesetChecks, strictRulesetChecks, rulesetStrict: strictRulesetChecks.length > 0, reasons });

    if (requireProofFreshness) {
      const proofPresent = contexts.includes('Proof Freshness') || checks.includes('Proof Freshness') || rulesetChecks.includes('Proof Freshness');
      if (!proofPresent) reasons.push('status_check_proof_freshness_missing');
    }

    const requiredReviews = p.required_pull_request_reviews;
    const rulesetPrRule = rules.find((r) => r && r.type === 'pull_request');
    const rulesetPrParams = (rulesetPrRule && rulesetPrRule.parameters
      && typeof rulesetPrRule.parameters === 'object') ? rulesetPrRule.parameters : null;

    if (mode === 'independent') {
      const rulesetOk = Boolean(
        rulesetPrParams
        && typeof rulesetPrParams.required_approving_review_count === 'number'
        && rulesetPrParams.required_approving_review_count >= 1
        && rulesetPrParams.dismiss_stale_reviews_on_push === true
        && rulesetPrParams.require_last_push_approval === true,
      );
      if (!rulesetOk) {
        if (!requiredReviews || typeof requiredReviews !== 'object') {
          reasons.push('required_pull_request_reviews_missing');
        } else {
          const count = requiredReviews.required_approving_review_count;
          if (!(typeof count === 'number' && count >= 1)) reasons.push('required_approving_review_count_below_1');
          if (requiredReviews.dismiss_stale_reviews !== true) reasons.push('dismiss_stale_reviews_disabled');
          if (requiredReviews.require_last_push_approval !== true) reasons.push('require_last_push_approval_disabled');
        }
      }
    } else if (mode === 'single_owner') {
      const classicCount = (requiredReviews && typeof requiredReviews === 'object') ? requiredReviews.required_approving_review_count : null;
      const classicCodeOwner = Boolean(requiredReviews && requiredReviews.require_code_owner_reviews === true);
      const classicZeroPr = Boolean(requiredReviews && typeof requiredReviews === 'object' && classicCount === 0 && !classicCodeOwner);
      const classicDisallowed = Boolean(
        requiredReviews && typeof requiredReviews === 'object'
        && (typeof classicCount !== 'number' || classicCount >= 1 || classicCodeOwner),
      );
      const rulesetPrCount = rulesetPrParams ? rulesetPrParams.required_approving_review_count : null;
      const rulesetZeroPr = Boolean(
        rulesetPrParams && typeof rulesetPrCount === 'number'
        && rulesetPrCount === 0 && rulesetPrParams.require_code_owner_review !== true,
      );
      const rulesetDisallowed = Boolean(
        rulesetPrParams
        && (typeof rulesetPrCount !== 'number' || rulesetPrCount >= 1 || rulesetPrParams.require_code_owner_review === true),
      );
      if (classicDisallowed || rulesetDisallowed) reasons.push('unexpected_required_pull_request_reviews');
      else if (!classicZeroPr && !rulesetZeroPr) reasons.push('pull_request_not_required');
    }

    const rulesetNoForcePush = rules.some((r) => r && r.type === 'non_fast_forward');
    const rulesetNoDeletion = rules.some((r) => r && r.type === 'deletion');
    if (isEnabledFlag(p.enforce_admins) !== true && !(hasRuleset && !protection)) reasons.push('enforce_admins_disabled');
    if (isEnabledFlag(p.allow_force_pushes) !== false && !rulesetNoForcePush) reasons.push('force_pushes_allowed');
    if (isEnabledFlag(p.allow_deletions) !== false && !rulesetNoDeletion) reasons.push('deletions_allowed');
  }

  return {
    schema_version: SCHEMA_VERSION,
    ok: reasons.length === 0,
    mode,
    branch,
    reasons,
  };
}

/**
 * Build GitHub PUT payload for branch protection convergence.
 * @param {string} mode
 * @param {string[]} customChecks
 * @param {boolean} requireProofFreshness
 */
function buildProtectionPayload(mode, customChecks = [], requireProofFreshness = false) {
  const contexts = statusChecks.buildApplyContexts(JSON.stringify(customChecks || []), requireProofFreshness);
  return {
    required_status_checks: { strict: true, contexts },
    enforce_admins: true,
    allow_force_pushes: false,
    allow_deletions: false,
    required_pull_request_reviews: mode === 'independent'
      ? { dismiss_stale_reviews: true, require_code_owner_reviews: false, required_approving_review_count: 1, require_last_push_approval: true }
      : { dismiss_stale_reviews: false, require_code_owner_reviews: false, required_approving_review_count: 0, require_last_push_approval: false },
    restrictions: null,
  };
}

/** @param {{ projectRoot?: string, workflowRoot?: string, mode?: string, branch?: string }} opts */
function resolveConfigInputs(opts) {
  const targetRoot = path.resolve(opts.projectRoot || process.cwd()), branch = opts.branch !== undefined ? String(opts.branch) : 'main';
  if (!VALID_BRANCH_RE.test(branch)) return { ok: false, error: `branch 非法 (仅支持不含 / 的分支名): ${branch}` };
  const trusted = require('../infra/trusted-config'), cfgRes = trusted.readTrustedConfig(targetRoot, { baseRef: branch });
  if (!cfgRes.ok) return { ok: false, error: `${cfgRes.error} [config_invalid]` };
  const cfg = cfgRes.found ? cfgRes.config : null;
  const label = cfgRes.ref ? `${cfgRes.ref}:loopx-workflow.config.json` : path.join(targetRoot, 'loopx-workflow.config.json');
  let mode = String(opts.mode || '').trim();
  if (mode) {
    if (mode !== 'independent' && mode !== 'single_owner') return { ok: false, error: `非法 --mode: ${mode} (可选 independent|single_owner)` };
  } else {
    if (!cfg) return { ok: false, error: `缺少授权配置: ${label} (fail closed; 先执行 loopx-flow init)` };
    if (typeof cfg.schema_version !== 'undefined' && cfg.schema_version !== 'loopx_workflow_config_v0') {
      return { ok: false, error: `配置 schema_version 非法: ${label} [config_invalid]` };
    }
    if (cfg.authorization_mode !== 'independent' && cfg.authorization_mode !== 'single_owner') {
      return { ok: false, error: `authorization_mode 缺失或非法: ${label} [mode_invalid]` };
    }
    mode = cfg.authorization_mode;
  }
  const checksRes = cfg ? statusChecks.parseConfiguredStatusChecks(cfg) : { ok: true, custom: false, checks: [] };
  if (!checksRes.ok) return { ok: false, error: `配置 required_status_checks 非法: ${label} [config_invalid]` };
  const requireProofFreshness = trusted.trustedFileExists(targetRoot, PROOF_FRESHNESS_WORKFLOW_REL, { baseRef: branch });
  return { ok: true, targetRoot, branch, mode, customChecks: checksRes.custom ? checksRes.checks : [], requireProofFreshness };
}

/** @param {boolean} ok @param {string} mode @param {string} branch @param {string[]} reasons */
function makeCheckResult(ok, mode, branch, reasons) {
  return { schema_version: SCHEMA_VERSION, ok, mode, branch, reasons };
}

/** @param {boolean} ok @param {number} exitCode @param {any} result @param {string} [error] */
function makeCheckOutcome(ok, exitCode, result, error = '') {
  return { ok, exitCode, status: exitCode, result, stdout: result ? JSON.stringify(result) : '', stderr: error, error };
}

/**
 * Read-only branch protection check using GhClient (`lib/adapters/gh.js`).
 * @param {{ projectRoot?: string, workflowRoot?: string, mode?: string, branch?: string, gh?: any, env?: NodeJS.ProcessEnv }} [opts]
 */
function checkBranchProtection(opts = {}) {
  const cfg = resolveConfigInputs(opts);
  if (!cfg.ok) return makeCheckOutcome(false, 2, null, cfg.error);
  const { targetRoot, branch, mode, customChecks, requireProofFreshness } = cfg;
  const env = opts.env || process.env;
  const gh = opts.gh || createGhClient({ cwd: targetRoot, env });
  const hasCustomExec = Boolean(gh && gh.execGhImpl);
  if (!hasCustomExec && !paths.findOnPath('gh', env.PATH)) {
    return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, ['gh_missing']));
  }
  const authRes = gh.tryExec(['auth', 'status']);
  if (!authRes.ok) {
    return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, ['gh_unauthenticated']));
  }
  const repoRes = gh.getRepo();
  const repo = repoRes && repoRes.ok ? String(repoRes.repo || '').trim() : '';
  if (!repo || !VALID_REPO_RE.test(repo)) {
    return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, ['repo_identity_unresolved']));
  }

  const protRes = gh.tryExec(['api', `repos/${repo}/branches/${branch}/protection`]);
  let protErrKind = '';
  if (!protRes.ok) {
    protErrKind = classifyApiFailure(`${protRes.stderr || ''}${protRes.stdout || ''}`);
    if (protErrKind !== 'protection_missing') {
      return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, [protErrKind]));
    }
  }
  let rules = [];
  const rulesRes = gh.tryExec(['api', `repos/${repo}/rules/branches/${branch}`]);
  if (rulesRes.ok) {
    try {
      const parsed = JSON.parse(rulesRes.stdout);
      if (Array.isArray(parsed)) rules = parsed;
    } catch (_) {}
  }

  if (protRes.ok) {
    const result = compareProtection(protRes.stdout, {
      mode, branch, rules, requireProofFreshness,
      requiredChecksRaw: JSON.stringify(customChecks),
    });
    return makeCheckOutcome(result.ok, result.ok ? 0 : 1, result);
  }
  if (rules.length > 0) {
    const result = compareProtection(null, {
      mode, branch, rules, requireProofFreshness,
      requiredChecksRaw: JSON.stringify(customChecks),
    });
    return makeCheckOutcome(result.ok, result.ok ? 0 : 1, result);
  }
  return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, [protErrKind || 'protection_missing']));
}

/**
 * Idempotent branch protection convergence (PUT + verify via checkBranchProtection).
 * @param {{
 *   projectRoot?: string, workflowRoot?: string, mode?: string, branch?: string,
 *   gh?: any, env?: NodeJS.ProcessEnv, log?: (line: string) => void
 * }} [opts]
 */
function applyBranchProtection(opts = {}) {
  const cfg = resolveConfigInputs(opts);
  if (!cfg.ok) return { ok: false, exitCode: 2, result: null, error: cfg.error };
  const { targetRoot, branch, mode, customChecks, requireProofFreshness } = cfg;
  const env = opts.env || process.env;
  const log = opts.log || (() => {});
  const gh = opts.gh || createGhClient({ cwd: targetRoot, env });
  const hasCustomExec = Boolean(gh && gh.execGhImpl);
  if (!hasCustomExec && !paths.findOnPath('gh', env.PATH)) {
    return { ok: false, exitCode: 1, result: null, error: '缺少 gh' };
  }
  if (!gh.tryExec(['auth', 'status']).ok) {
    return { ok: false, exitCode: 1, result: null, error: 'gh 未认证' };
  }
  const repoRes = gh.getRepo();
  const repo = repoRes && repoRes.ok ? String(repoRes.repo || '').trim() : '';
  if (!repo || !VALID_REPO_RE.test(repo)) {
    return { ok: false, exitCode: 1, result: null, error: '无法解析 owner/repo' };
  }
  log(`[branch-protection] apply mode=${mode} branch=${branch} repo=${repo}`);
  const payload = buildProtectionPayload(mode, customChecks, requireProofFreshness);
  log('[branch-protection] PUT 分支保护...');
  const putRes = gh.tryExec(
    ['api', '--method', 'PUT', `repos/${repo}/branches/${branch}/protection`, '--input', '-'],
    { input: JSON.stringify(payload) },
  );
  if (!putRes.ok) {
    return { ok: false, exitCode: 1, result: null, error: `收敛分支保护失败 (PUT): ${putRes.stderr || putRes.stdout}` };
  }
  log('[branch-protection] 收敛完成，执行 --check 验证...');
  const checked = checkBranchProtection({ ...opts, projectRoot: targetRoot, mode, branch, gh, env });
  if (checked.ok) log('[branch-protection] 分支保护已收敛并通过校验');
  return checked;
}

/** @param {any} ctx @param {string[]} [argv] */
function cmdBranchProtection(ctx, argv = []) {
  let mode = '';
  let branch = 'main';
  let action = 'check';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode') {
      if (i + 1 >= argv.length) throw new FlowFailure('[-] [branch-protection] 缺少 --mode 参数值', 2);
      mode = argv[++i];
    } else if (a === '--branch') {
      if (i + 1 >= argv.length) throw new FlowFailure('[-] [branch-protection] 缺少 --branch 参数值', 2);
      branch = argv[++i];
    } else if (a === '--check' || a === '--apply') {
      action = a.slice(2);
    } else if (a === '-h' || a === '--help') {
      ctx.out(USAGE);
      return 0;
    } else {
      throw new FlowFailure(`[-] [branch-protection] 未知参数: ${a}`, 2);
    }
  }
  const commonOpts = {
    projectRoot: ctx.projectRoot,
    workflowRoot: ctx.workflowRoot,
    mode,
    branch,
    gh: ctx.gh,
    env: ctx.env,
    log: (/** @type {string} */ line) => ctx.errt(line),
  };
  const res = action === 'apply' ? applyBranchProtection(commonOpts) : checkBranchProtection(commonOpts);
  if (res.error) {
    ctx.errt(`[-] [branch-protection] ${res.error}`);
  }
  if (res.result) {
    ctx.out(`${JSON.stringify(res.result)}\n`);
  }
  return res.exitCode;
}

/**
 * Async read-only branch protection check for parallel probes (e.g. `doctor.js`).
 * Reuses shared validation & comparison logic while avoiding synchronous blocking.
 * @param {{
 *   projectRoot?: string, workflowRoot?: string, mode?: string, branch?: string,
 *   gh?: any, env?: NodeJS.ProcessEnv, timeoutMs?: number,
 *   execAsync?: (bin: string, args: string[], cwd?: string, timeoutMs?: number, env?: NodeJS.ProcessEnv) =>
 *     Promise<{ status: number, stdout: string, stderr: string }>
 * }} [opts]
 */
async function checkBranchProtectionAsync(opts = {}) {
  const execAsync = opts.execAsync;
  if (typeof execAsync !== 'function' || (opts.gh && opts.gh.execGhImpl)) {
    return checkBranchProtection(opts);
  }
  const cfg = resolveConfigInputs(opts);
  if (!cfg.ok) return makeCheckOutcome(false, 2, null, cfg.error);
  const { targetRoot, branch, mode, customChecks, requireProofFreshness } = cfg;
  const env = opts.env || process.env;
  const timeoutMs = opts.timeoutMs || 15000;
  if (!paths.findOnPath('gh', env.PATH)) {
    return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, ['gh_missing']));
  }
  const authRes = await execAsync('gh', ['auth', 'status'], targetRoot, timeoutMs, env);
  if (authRes.status !== 0) {
    return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, ['gh_unauthenticated']));
  }
  const repoArgs = ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'];
  const repoRes = await execAsync('gh', repoArgs, targetRoot, timeoutMs, env);
  const repo = repoRes.status === 0 ? String(repoRes.stdout || '').trim().split('\n').pop() || '' : '';
  if (!repo || !VALID_REPO_RE.test(repo)) {
    return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, ['repo_identity_unresolved']));
  }
  const [protRes, rulesRes] = await Promise.all([
    execAsync('gh', ['api', `repos/${repo}/branches/${branch}/protection`], targetRoot, timeoutMs, env),
    execAsync('gh', ['api', `repos/${repo}/rules/branches/${branch}`], targetRoot, timeoutMs, env),
  ]);
  let protErrKind = '';
  if (protRes.status !== 0) {
    protErrKind = classifyApiFailure(`${protRes.stderr || ''}${protRes.stdout || ''}`);
    if (protErrKind !== 'protection_missing') {
      return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, [protErrKind]));
    }
  }
  let rules = [];
  if (rulesRes.status === 0) {
    try {
      const parsed = JSON.parse(rulesRes.stdout);
      if (Array.isArray(parsed)) rules = parsed;
    } catch (_) {}
  }
  if (protRes.status === 0) {
    const result = compareProtection(protRes.stdout, {
      mode, branch, rules, requireProofFreshness,
      requiredChecksRaw: JSON.stringify(customChecks),
    });
    return makeCheckOutcome(result.ok, result.ok ? 0 : 1, result);
  }
  if (rules.length > 0) {
    const result = compareProtection(null, {
      mode, branch, rules, requireProofFreshness,
      requiredChecksRaw: JSON.stringify(customChecks),
    });
    return makeCheckOutcome(result.ok, result.ok ? 0 : 1, result);
  }
  return makeCheckOutcome(false, 1, makeCheckResult(false, mode, branch, [protErrKind || 'protection_missing']));
}

module.exports = {
  SCHEMA_VERSION,
  readAuthMode,
  readRequiredChecks,
  classifyApiFailure,
  compareProtection,
  buildProtectionPayload,
  checkBranchProtection,
  checkBranchProtectionAsync,
  applyBranchProtection,
  cmdBranchProtection,
};
