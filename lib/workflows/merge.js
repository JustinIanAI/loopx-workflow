// @ts-check
'use strict';

/**
 * Gate2 merge / Feature closeout (`merge`, `close`).
 */
const fs = require('node:fs');
const path = require('node:path');
const { FlowFailure, COLOR } = require('./runtime');
const auth = require('./auth-gate');
const { writeArchiveStateSnapshot } = require('./core');
const { discoverBaseRef } = require('../paths');
const { compareImpactLevel } = require('../domain/impact-policy');
const { issueIdFromBranch, normalizeIssueId, normalizeIssueGoalId } = require('../feature-identity');
const prProgram = require('../pr-program');

/**
 * 单 PR Feature 的 `close` 权威读回（ADR-0030 M4 缺口修复）。
 *
 * 历史缺陷：`close <feature>` 只接受显式 `--snapshot` 或
 * `.loopx/cache/pr-program/<feature>/baseline.json`，导致从未登记多 PR Program
 * 的单 PR Feature（如 #194 / #196）合入后永远被 `[MISSING_PR_PROGRAM_SNAPSHOT]` 阻断。
 *
 * 修复边界（严格 fail-closed）：
 *   - PR 清单必须**全量分页**读回（`gh pr list --limit N` 会截断并误判多 PR Feature）；
 *   - 仅当该 Feature 有且仅有一个归属 PR、且该 PR 已 MERGED 时，才用权威 GitHub 读回
 *     构造 `loopx_pr_program_snapshot_v0` 单 PR 快照；
 *   - `contract_sha` 必须来自 PR 的权威绑定（`loopx-meta.contract_sha` 或绑定该 head 的
 *     `release-authorization` Gate2 评论），且与当前 `04-contract.md` 一致；
 *   - `checks` / `review` 必须按真实 check-runs 与 review/Gate2 证据读回，缺失或非通过即阻断；
 *   - 多 PR / 多 slice 信号仍必须提供真实 PR Program 快照，绝不在此绕过；
 *   - 零归属 PR / 未合入（OPEN/CLOSED）/ 读回失败一律 fail-closed，不移动胶囊。
 *
 * @param {any} ctx @param {string} feature @param {string} contractSha @param {string} outFile
 * @returns {{ ok: boolean, code: string, path?: string, pr?: any, pulls?: any[], message?: string, source?: string }}
 */
function resolveSinglePrProgramSnapshot(ctx, feature, contractSha, outFile) {
  const repoRes = ctx.gh.getRepo();
  if (!repoRes.ok || !repoRes.repo) {
    return { ok: false, code: 'GH_UNAVAILABLE', message: '无法解析 GitHub 仓库，跳过单 PR 权威读回' };
  }
  const repo = String(repoRes.repo);
  const listing = ctx.gh.listAllPulls();
  if (!listing.ok) {
    return {
      ok: false,
      code: 'GH_UNAVAILABLE',
      message: `全量分页读取 PR 清单失败（拒绝截断误判）: ${String(listing.error || '').trim().slice(0, 200)}`,
    };
  }
  const pulls = listing.pulls.map((pr) => ({
    ...pr,
    meta: auth.markerFromBody(String((pr && pr.body) || ''), 'meta'),
  }));
  const matched = prProgram.selectFeaturePullRequests(feature, pulls);
  if (matched.length === 0) {
    return { ok: false, code: 'NO_AUTHORITATIVE_PR', message: `未找到属于 Feature ${feature} 的权威 PR（分支或 loopx-meta 均无匹配）` };
  }
  if (matched.length > 1) {
    return {
      ok: false,
      code: 'MULTI_PR_REQUIRES_SNAPSHOT',
      pulls: matched,
      message: `Feature ${feature} 关联 ${matched.length} 个 PR（${matched.map((p) => `#${p.number}`).join(', ')}），属于多 PR Feature，必须提供完整 PR Program 快照（--snapshot 或 .loopx/cache/pr-program/${feature}/baseline.json）`,
    };
  }
  const pr = matched[0];
  const state = String(pr.state || '').toUpperCase();
  if (state !== 'MERGED') {
    return {
      ok: false,
      code: 'PR_NOT_MERGED',
      pr,
      message: `Feature ${feature} 的权威 PR #${pr.number} 当前状态为 ${state || 'UNKNOWN'}（要求 MERGED），禁止归档`,
    };
  }
  // 多 slice 拆分声明：即使当前只匹配到一个 PR，也不得合成 coverage=complete 的单 PR 快照。
  const meta = pr.meta || {};
  const headRef = String(pr.headRefName || '');
  const prRole = String(meta.pr_role || '');
  if (headRef.startsWith(`feature/${feature}/`) || meta.slice_id || prRole === 'slice' || prRole === 'spec_anchor') {
    return {
      ok: false,
      code: 'MULTI_PR_REQUIRES_SNAPSHOT',
      pr,
      message: `Feature ${feature} 的 PR #${pr.number} 带有多 slice 信号（head=${headRef || '-'}, slice_id=${meta.slice_id || '-'}, pr_role=${prRole || '-'}），不允许按单 PR 完整覆盖归档`,
    };
  }

  const prNumber = pr.number;
  const head = String(pr.headRefOid || '');
  const commentsRes = ctx.gh.getIssueComments(prNumber);
  if (!commentsRes.ok) {
    return { ok: false, code: 'EVIDENCE_READ_FAILED', pr, message: `无法读取 PR #${prNumber} 评论，无法核验契约绑定与 Gate2 证据: ${String(commentsRes.error || '').trim().slice(0, 200)}` };
  }
  if (!contractSha) {
    return { ok: false, code: 'CONTRACT_SHA_MISMATCH', pr, message: `当前 specs/features/${feature}/04-contract.md 不可读，无法校验 PR 绑定的 contract_sha` };
  }
  const currentSha = String(contractSha).toLowerCase();
  const mode = auth.authMode(ctx);
  const metaBound = prProgram.extractBoundContractSha({ meta });
  // F6：Gate2 评论只允许经 auth-gate 的权威谓词判定（作者 == accepted_by、
  // release-authorization:<pr>@<head> marker、gate/mode/head/contract_sha/
  // principal/risk_acceptance/epoch 全匹配，且剥离 fenced code block）。
  const gate2Valid = mode === 'single_owner'
    && Boolean(auth.releaseAuthorizationOk(ctx, prNumber, head, currentSha));
  const bound = metaBound.sha
    ? metaBound
    : (gate2Valid ? { sha: currentSha, source: 'gate2-comment' } : { sha: '', source: '' });
  if (!bound.sha) {
    const signedOtherSha = mode === 'single_owner' ? auth.gate2AuthorizedContractSha(ctx, prNumber, head) : '';
    if (signedOtherSha) {
      return {
        ok: false,
        code: 'CONTRACT_SHA_MISMATCH',
        pr,
        message: `PR #${prNumber} 的权威 Gate2 评论绑定 contract_sha=${signedOtherSha.slice(0, 12)}，当前 04-contract.md=${currentSha.slice(0, 12)}；契约已漂移，必须由覆盖新契约的已合入证据放行`,
      };
    }
    return {
      ok: false,
      code: 'MISSING_BOUND_CONTRACT_SHA',
      pr,
      message: `PR #${prNumber} 未提供权威契约绑定（loopx-meta.contract_sha，或由 accepted_by 签署且 marker/mode/head/contract_sha/principal/risk_acceptance/epoch 全部匹配的 release-authorization Gate2 评论），拒绝用当前契约 SHA 顶替`,
    };
  }
  if (bound.sha !== currentSha) {
    return {
      ok: false,
      code: 'CONTRACT_SHA_MISMATCH',
      pr,
      message: `PR #${prNumber} 绑定 contract_sha=${bound.sha.slice(0, 12)}（${bound.source}），当前 04-contract.md=${currentSha.slice(0, 12)}；契约已漂移，必须由覆盖新契约的已合入证据放行`,
    };
  }

  // F7：审查证据必须与 cmdMerge 同口径——Mode B 要求当前 head 的 review marker /
  // Agent COMMENT review 且与有效 Gate2 一致；其他模式要求非作者 APPROVED
  // formal review 且 commit_id === head、最终 reviewDecision 为 APPROVED。
  if (mode === 'single_owner') {
    const reviewGate = auth.resolveReviewGate(ctx, prNumber, head, { baseRef: String(pr.baseRefName || 'main') });
    if (!reviewGate.ok) {
      return {
        ok: false,
        code: 'PR_REVIEW_NOT_APPROVED',
        pr,
        message: `PR #${prNumber} 当前 head ${head.slice(0, 12)} 上缺少与 merge 同口径的 Mode B 审查证据（loopx-flow:review:/review-summary: marker 且作者为授权人，或绑定当前 head 的 Agent COMMENT review）: ${reviewGate.code}`,
      };
    }
    if (reviewGate.source === 'patch_id_rebind') {
      ctx.errt(`    [i] review_rebind: 复用已审 head ${String(reviewGate.reviewedHead).slice(0, 12)} 的真实 APPROVE（patch-id 一致，零代码改动）\n`);
    }
    if (!gate2Valid) {
      return {
        ok: false,
        code: 'PR_GATE2_NOT_AUTHORIZED',
        pr,
        message: `PR #${prNumber} 的 Mode B 审查证据缺少绑定当前 head/contract 的有效 release-authorization Gate2 授权`,
      };
    }
  } else if (!auth.modeAReviewOk(ctx, prNumber, head)) {
    return {
      ok: false,
      code: 'PR_REVIEW_NOT_APPROVED',
      pr,
      message: `PR #${prNumber} 未获得绑定当前 head ${head.slice(0, 12)} 的非作者 APPROVED formal review（最终 reviewDecision 必须为 APPROVED，且 commit_id === head）`,
    };
  }

  const checksRes = ctx.gh.getCommitCheckRuns(head);
  if (!checksRes.ok) {
    return { ok: false, code: 'EVIDENCE_READ_FAILED', pr, message: `无法读取 PR #${prNumber} head 的 check-runs，无法核验 CI: ${String(checksRes.error || '').trim().slice(0, 200)}` };
  }
  const runs = checksRes.runs || [];
  if (runs.length === 0) {
    return { ok: false, code: 'PR_CHECKS_MISSING', pr, message: `PR #${prNumber} head ${String(pr.headRefOid || '').slice(0, 12)} 无任何 check-run，禁止把缺失 CI 当作 passing` };
  }
  const PASS_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
  const failing = runs.filter((r) => {
    const status = String((r && r.status) || '').toLowerCase();
    const conclusion = String((r && r.conclusion) || '').toLowerCase();
    return status !== 'completed' || !PASS_CONCLUSIONS.has(conclusion);
  });
  if (failing.length > 0) {
    const sample = failing.slice(0, 3).map((r) => `${String((r && r.name) || '(unnamed)')}=${String((r && r.conclusion) || (r && r.status) || 'unknown')}`).join(', ');
    return { ok: false, code: 'PR_CHECKS_NOT_PASSING', pr, message: `PR #${prNumber} 存在非通过 check-run（${sample}${failing.length > 3 ? ', ...' : ''}），禁止归档` };
  }

  const contractFile = path.join(ctx.featurePath(feature), '04-contract.md');
  const contractText = fs.existsSync(contractFile) ? fs.readFileSync(contractFile, 'utf8') : '';
  const snapshot = prProgram.buildSinglePrSnapshot({
    repository: repo,
    feature,
    pr,
    contractSha: bound.sha,
    requirementIds: prProgram.extractRequirementIds(contractText),
    checks: 'passing',
    review: 'approved',
    coverage: 'complete',
  });
  const verdict = prProgram.validateSnapshot(snapshot);
  if (!verdict.ok) {
    return { ok: false, code: 'INVALID_SYNTHETIC_SNAPSHOT', message: `权威读回快照不合法: ${verdict.errors.join('; ')}` };
  }
  fs.writeFileSync(outFile, `${JSON.stringify(snapshot, null, 2)}\n`);
  return { ok: true, code: 'OK', path: outFile, pr, source: bound.source };
}


/** @param {any} ctx @param {string} pr @param {string} head @param {string} headRef @param {string} issueId */
function enforceIssueImpact(ctx, pr, head, headRef, issueId) {
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 正文，无法核验 impact 分级。`);
  if (snap.pr.body_read_failed) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 正文，无法核验 impact 分级。`);
  const files = (snap.pr.files || []).map((f) => String(f.path || '')).filter(Boolean);
  const marker = auth.markerFromBody(snap.pr.body, 'impact', issueId);
  if (files.length === 0 && !marker) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的 body/files，无法核验 impact 分级。`);
  if (issueId && marker && !marker.__duplicate__) {
    const issue = ctx.gh.getIssue(issueId);
    if (!issue.ok || !issue.issue || !String(issue.issue.body || '').trim()) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 Issue #${issueId} 正文，无法核验 impact 是否被下调。`);
    const declared = auth.issueImpactFromBody(String(issue.issue.body || ''));
    const markerLevel = String(marker.level || '').toUpperCase();
    if (declared.startsWith('INVALID:')) throw new FlowFailure(`[-] [FAIL-CLOSED] Issue #${issueId} 的 impact 分级非法（${declared.slice(8)}），无法核对 PR 标记是否被降级。`);
    if (/^R[012]$/.test(declared) && compareImpactLevel(markerLevel, declared) < 0) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] PR 标记的 impact:${markerLevel} 低于 Issue #${issueId} 声明的 ${declared}：不能借改正文降级。`);
    }
  }
  const verdict = auth.mergeImpactVerdict(snap.pr.body, issueId, files);
  if (verdict === 'OK R0') { ctx.out(`    ${COLOR.yellow}[i] impact:R0 纯文档/隔离配置 PR，免 check 收据，仍走 Gate2。${COLOR.nc}\n`); return true; }
  if (verdict.startsWith('R0_WITH_CODE')) throw new FlowFailure(`[-] [FAIL-CLOSED] PR 标记 impact:R0，但包含代码文件：${verdict.slice('R0_WITH_CODE'.length).trim()}。R0 豁免失效，请改为 R1/R2 并提供复现测试与 Goal。`);
  if (verdict === 'OK R1' || verdict === 'OK R2' || verdict.startsWith('WARN_NO_REGRESSION')) {
    ctx.out(`    ${COLOR.green}[✓] impact:${verdict.replace(/^(OK|WARN_NO_REGRESSION)\s*/, '')} 回归路径已随 PR 变更${COLOR.nc}\n`);
    if (verdict === 'OK R2') ctx.out(`    ${COLOR.green}[✓] impact:R2 readiness 与 review-thread 将在本命令后续步骤强制校验${COLOR.nc}\n`);
    return true;
  }
  const messages = {
    REGRESSION_UNKNOWN: '无法确定复现测试：PR body 未声明 regression[]，且无法从分支推导 Issue 编号。',
    ROLLBACK_MISSING: 'impact:R2 缺少 rollback 说明。',
    DUPLICATE_IMPACT_MARKER: 'PR body 含多条针对同一 Issue 的 loopx-impact 标记：机器声明必须唯一，只允许 pr create/update 生成的那一条。',
    INVALID: 'PR body 的 loopx-impact 标记非法（level 只接受 R0|R1|R2；contract_impact 只接受 none|changed，R0 只能是 none）。',
    ADR_MISSING: 'contract_impact=changed，但 adrs[] 为空。',
    CONTRACT_RATIONALE_MISSING: 'impact:R2 且 contract_impact=none，但 PR 标记没有 contract_rationale：必须说明为何不改契约。',
  };
  if (messages[verdict]) throw new FlowFailure(`[-] [FAIL-CLOSED] ${messages[verdict]}`);
  if (verdict.startsWith('REGRESSION_MISSING')) throw new FlowFailure(`[-] [FAIL-CLOSED] impact 回归证据缺失：PR 未包含 ${verdict.slice('REGRESSION_MISSING'.length).trim()}。`);
  if (verdict.startsWith('REGRESSION_NOT_TEST')) throw new FlowFailure(`[-] [FAIL-CLOSED] impact 回归证据不是测试文件：${verdict.slice('REGRESSION_NOT_TEST'.length).trim()}。regression[] 必须指向 tests/ 下的用例（或 *.test.*）。`);
  if (verdict.startsWith('ISSUE_MISMATCH')) throw new FlowFailure(`[-] [FAIL-CLOSED] PR body 的 loopx-impact 标记属于 Issue #${verdict.slice('ISSUE_MISMATCH'.length).trim()}，与分支 issue #${issueId} 不一致。`);
  if (verdict === 'MISSING') throw new FlowFailure(`[-] [FAIL-CLOSED] PR body 缺少 loopx-impact 标记：无法确定分级，不能默认按 R1 放行。\n    💡 修复: loopx-flow pr update <pr_id> --issue ${issueId || '<id>'} --goal-id <gid> --impact R1|R2 --regression <path>（R2 另需 --contract-impact/--adr）`);
  if (verdict.startsWith('ADR_CHECK')) {
    const plan = buildAdrCheckPlan(ctx, marker, files);
    if (!plan.ok) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] contract_impact=changed 的 ADR 引用无法解析：${plan.error}。\n    💡 修复: loopx-impact.adrs 使用 docs/adr/<NNNN>-<slug>.md 完整路径，或确保四位短 ID 在本地 docs/adr 与 PR diff 中唯一匹配。`);
    }
    return verifyAdrAcceptance(ctx, pr, head, marker, plan);
  }
  throw new FlowFailure(`[-] [FAIL-CLOSED] impact 核验输出无法识别: ${verdict}`);
}

const ADR_PATH_RE = /^docs\/adr\/[^/]+\.md$/i;
const ADR_INDEX_RE = /^docs\/adr\/(README|index)\.md$/i;

/** @param {any} ctx */
function listLocalAdrPaths(ctx) {
  try {
    const dir = path.join(ctx.projectRoot, 'docs', 'adr');
    return fs.readdirSync(dir)
      .filter((name) => /^\d{4}-.+\.md$/i.test(name))
      .map((name) => `docs/adr/${name}`);
  } catch (_) {
    return [];
  }
}

/**
 * 把 loopx-impact.adrs 的引用统一解析为 canonical ADR 路径。
 * 只接受完整路径 `docs/adr/*.md` 或四位短 ID；短 ID 必须在「本地 docs/adr ∪ PR diff」中唯一匹配，
 * 0 匹配或歧义匹配一律 fail-closed（消灭 PR #200 撞到的短 ID 404 坑）。
 * @param {any} ctx @param {string} raw @param {string[]} diffAdrFiles
 * @returns {{ ok: boolean, path?: string, error?: string }}
 */
function resolveAdrRef(ctx, raw, diffAdrFiles) {
  const value = String(raw == null ? '' : raw).trim().replace(/^`+|`+$/g, '');
  if (!value) return { ok: false, error: 'ADR 引用为空' };
  if (ADR_PATH_RE.test(value)) return { ok: true, path: value };
  const short = value.match(/^(\d{4})$/);
  if (!short) return { ok: false, error: `无法识别的 ADR 引用 "${value}"（只接受 docs/adr/<NNNN>-<slug>.md 或四位短 ID）` };
  const id = short[1];
  const re = new RegExp(`^docs/adr/${id}-[^/]+\\.md$`, 'i');
  const candidates = [...new Set([...(diffAdrFiles || []), ...listLocalAdrPaths(ctx)].filter((p) => re.test(p)))];
  if (candidates.length === 1) return { ok: true, path: candidates[0] };
  if (candidates.length === 0) return { ok: false, error: `ADR 短 ID "${id}" 在本地 docs/adr 与 PR diff 中无匹配` };
  return { ok: false, error: `ADR 短 ID "${id}" 歧义匹配: ${candidates.join(', ')}` };
}

/**
 * 结构化 ADR_CHECK：替代 `ADR_CHECK<all>|<changed>|<declaredNotInDiff>` 字符串协议。
 * @param {any} ctx @param {any} marker @param {string[]} files
 * @returns {{ ok: boolean, error?: string, adrs?: string[], changed?: Set<string>, declared?: string[], declaredInDiff?: boolean, diffAdrFiles?: string[] }}
 */
function buildAdrCheckPlan(ctx, marker, files) {
  const diffAdrFiles = (files || [])
    .filter((f) => ADR_PATH_RE.test(f) && !ADR_INDEX_RE.test(f));
  const declaredRaw = Array.isArray(marker && marker.adrs) ? marker.adrs.map(String) : [];
  /** @type {string[]} */
  const declared = [];
  for (const raw of declaredRaw) {
    const res = resolveAdrRef(ctx, raw, diffAdrFiles);
    if (!res.ok || !res.path) return { ok: false, error: res.error || 'ADR 引用无法解析' };
    declared.push(res.path);
  }
  const adrs = [...new Set([...declared, ...diffAdrFiles])];
  const changed = new Set(diffAdrFiles);
  const fileSet = new Set((files || []).map((f) => String(f)));
  const declaredInDiff = declared.some((p) => fileSet.has(p)) || diffAdrFiles.length > 0;
  return { ok: true, adrs, changed, declared, declaredInDiff, diffAdrFiles };
}

/** @param {any} ctx @param {string} pr @param {string} head @param {any} marker @param {any} plan */
function verifyAdrAcceptance(ctx, pr, head, marker, plan) {
  const repo = ctx.gh.getRepo();
  if (!repo.ok) throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析 GitHub 仓库，无法核验 ADR 状态。');
  const adrs = /** @type {string[]} */ (plan.adrs || []);
  const changed = /** @type {Set<string>} */ (plan.changed || new Set());
  for (const adr of adrs) {
    const content = ctx.gh.getFileContent(adr, head);
    if (!content.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] contract_impact=changed 要求 ${adr} 在 PR head 上可读且为 Accepted。`);
    if (!/^[ \t]*([-*][ \t]+)?(\*\*)?([Ss]tatus|状态)(\*\*)?[ \t]*(:|：)[ \t]*(\*\*)?[ \t]*Accepted/m.test(content.content)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] contract_impact=changed 要求 ${adr} 在 PR head 上为 Accepted。`);
    }
    if (changed.has(adr)) {
      const acceptedBy = auth.authMode(ctx) === 'single_owner' ? auth.authAcceptedBy(ctx) : auth.modeAApprover(ctx, pr, head);
      if (!acceptedBy) throw new FlowFailure(`[-] [FAIL-CLOSED] 本 PR 变更了 ${adr}，但无法解析 accepted_by/approver，无法核验 ADR 接受授权。`);
      const rest = ctx.gh.getIssueComments(pr);
      // ADR-0020 P3：配置存在授权纪元时，ADR 接受评论也必须绑定同一纪元，
      // 否则模式切换后同一 head 的旧 adr-accepted 仍可复用（次要治理缺口）。
      // 未执行过 `config set` 的存量项目没有 epoch，行为 100% 向后兼容。
      const epoch = auth.authEpoch(ctx);
      const epochNeedle = epoch ? `authorization_mode_epoch=${epoch}` : '';
      const ok = rest.ok && (rest.comments || []).some((c) => {
        const body = String(c.body || '');
        return body.includes(`adr-accepted: ${adr}`)
          && body.includes(`head=${head}`)
          && (!epochNeedle || body.includes(epochNeedle))
          && String((c.author && c.author.login) || '').toLowerCase() === acceptedBy.toLowerCase();
      });
      if (!ok) {
        const epochHint = epochNeedle ? `与 \`${epochNeedle}\`` : '';
        throw new FlowFailure(`[-] [FAIL-CLOSED] ${adr} 由本 PR 新增/修改，作者自写 Accepted 不能自证。\n    需要 ${acceptedBy} 在 PR #${pr} 上发布含 \`adr-accepted: ${adr}\`、\`head=${head}\`${epochHint} 的授权评论。`);
      }
    }
  }
  if (!plan.declaredInDiff) {
    const rationale = String(marker && marker.contract_rationale || '');
    if (!rationale.trim()) throw new FlowFailure('[-] [FAIL-CLOSED] [ADR_NOT_IN_DIFF] contract_impact=changed，但 adrs[] 没有一份随本 PR 变更。\n    💡 让该 ADR 随本 PR 更新，或用 --contract-rationale 说明既有 ADR 为何仍然适用。');
    ctx.out(`    ${COLOR.green}[✓] 声明的 ADR 未随本 PR 变更，已记录 contract_rationale 说明相关性${COLOR.nc}\n`);
  }
  ctx.out(`    ${COLOR.green}[✓] 契约变更 ADR 已在 PR head 接受${COLOR.nc}\n`);
  if (changed.size > 0) ctx.out(`    ${COLOR.green}[✓] 本 PR 变更的 ADR 有 accepted_by 授权评论绑定 head ${head}${COLOR.nc}\n`);
  return true;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdMerge(ctx, argv) {
  let pr = ''; let feature = ''; let featureExplicit = false; let goalFlag = ''; let goalAcceptance = ''; let closeFeature = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--feature') { feature = argv[++i] || ''; featureExplicit = true; }
    else if (a === '--goal-id') goalFlag = argv[++i] || '';
    else if (a === '--goal-acceptance') goalAcceptance = 'true';
    else if (a === '--no-goal-acceptance') goalAcceptance = 'false';
    else if (a === '--close-feature') closeFeature = 'true';
    else if (a === '--no-close-feature') closeFeature = 'false';
    else if (a === '--') break;
    else if (a.startsWith('-')) throw new FlowFailure(`[-] 错误: 未知参数 ${a}`);
    else if (!pr) pr = a;
    else if (!feature) { feature = a; featureExplicit = true; }
    else throw new FlowFailure(`[-] 错误: 多余的位置参数 ${a}`);
  }
  if (!pr) throw new FlowFailure('[-] 错误: 请指定 PR 编号，例如: loopx-flow merge 12');
  goalFlag = normalizeIssueGoalId(String(goalFlag || '').trim());
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 状态，禁止合入。`);
  const state = snap.pr.state; const mergedAt = snap.pr.mergedAt || ''; const decision = snap.pr.reviewDecision;
  let head = snap.pr.headRefOid; const headRef = snap.pr.headRefName; const baseRef = snap.pr.baseRefName || 'main';
  if (!feature) feature = ctx.featureFromBranch(headRef);
  const headBranchIssue = issueIdFromBranch(headRef);
  if (headBranchIssue && feature) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 的 head 分支 ${headRef} 属于 Issue #${headBranchIssue}，拒绝以 Feature ${feature} 执行 merge。`);
  if (!feature && !headBranchIssue) feature = featureFromPr(ctx, pr, headRef);
  const rawMeta = auth.markerFromBody(snap.pr.body, 'meta');
  const meta = headBranchIssue && !goalFlag ? featureMetaForIssueBranch(headBranchIssue, rawMeta) : rawMeta;
  const metaFeatureDeclared = meta && typeof meta === 'object' && typeof meta.feature === 'string' ? meta.feature.trim() : '';
  const metaGoalDeclared = meta && typeof meta === 'object' && typeof meta.goal_id === 'string' ? normalizeIssueGoalId(meta.goal_id.trim()) : '';
  let mergeGoal = '';
  if (feature || headBranchIssue || goalFlag || metaGoalDeclared || metaFeatureDeclared) {
    const cf = feature ? path.join(ctx.featurePath(feature), '04-contract.md') : '';
    const af = feature ? path.join(ctx.archivedFeaturePath(feature), '04-contract.md') : '';
    const ct = cf && fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8') : (af && fs.existsSync(af) ? fs.readFileSync(af, 'utf8') : '');
    // 标准 Issue 标记（meta.goal_id=issue-<n>-goal，且无 Feature/meta.feature/显式 --goal-id）
    // 的登记判定交给下方 issueGoalRegistered：它同时覆盖项目、显式与 canonical 全局 registry
    // 并按 repo 归属当前项目根过滤；显式 Goal、meta.feature 与 Feature 仍强制项目 registry 作用域。
    const issueMetaGoalOnly = Boolean(metaGoalDeclared && /^issue-[0-9]+-goal$/.test(metaGoalDeclared) && !feature && !metaFeatureDeclared && !goalFlag);
    const registryScopeForGoal = feature || metaFeatureDeclared || goalFlag || (metaGoalDeclared && !issueMetaGoalOnly);
    const ident = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: goalFlag, branch: headRef, contractText: ct, prMeta: meta, registryPath: registryScopeForGoal ? projectRegistryPath(ctx) : '', projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
    if (!ident.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] merge Goal 身份解析失败 (${ident.code}): ${ident.message}`);
    mergeGoal = ident.goal_id;
  }
  let impactActive = false;
  let impactIssue = '';
  if (headBranchIssue) { impactActive = true; impactIssue = headBranchIssue; if (!mergeGoal) mergeGoal = `issue-${impactIssue}-goal`; }
  else {
    const impact = auth.markerFromBody(snap.pr.body, 'impact');
    if (impact) {
      const issue = impact.issue === undefined || impact.issue === null ? '' : normalizeIssueId(String(impact.issue));
      if (!issue && /^feature\//.test(headRef)) ctx.out(`    ${COLOR.yellow}[i] feature 分支上的 loopx-impact 标记未声明 issue，按 Feature PR 处理（不套用 Issue 交付义务）。${COLOR.nc}\n`);
      else { impactActive = true; impactIssue = issue || ''; }
    }
  }
  if (!impactActive && /^issue-([0-9]+)-goal$/.test(mergeGoal)) { impactActive = true; impactIssue = mergeGoal.match(/^issue-([0-9]+)-goal$/)[1]; }
  if (state !== 'MERGED' && !mergedAt && impactActive) enforceIssueImpact(ctx, pr, head, headRef, impactIssue);
  if (!goalFlag && mergeGoal && impactActive && !require('./issue').issueGoalRegistered(ctx, mergeGoal)) {
    const level = auth.markerFromBody(snap.pr.body, 'impact', impactIssue)?.level || '';
    if (String(level).toUpperCase() === 'R0') { ctx.out(`    ${COLOR.yellow}[i] impact:R0 不建 Goal，跳过 Goal 补偿步骤。${COLOR.nc}\n`); mergeGoal = ''; }
    else throw new FlowFailure(`[-] [FAIL-CLOSED] Goal ${mergeGoal} 未登记：R1/R2 必须有 Goal 与 check 收据，不得静默跳过补偿。\n    💡 修复: loopx-flow issue <id> --init-goal，或显式传 --goal-id <gid>（操作者断言）。`);
  }
  if (state !== 'MERGED' && !mergedAt && impactActive) {
    const marker = auth.markerFromBody(snap.pr.body, 'impact', impactIssue);
    const level = String(marker && marker.level || '').toUpperCase();
    if (level === 'R1' || level === 'R2') requireIssueReceipt(ctx, mergeGoal);
  }
  let authModeVal = '';
  if (fs.existsSync(auth.authConfigPath(ctx))) {
    auth.requireAuthConfig(ctx);
    authModeVal = auth.authMode(ctx);
    if (!['independent', 'single_owner'].includes(authModeVal)) throw new FlowFailure('[-] [FAIL-CLOSED] authorization_mode 无法解析，禁止退回 reviewDecision。');
  }
  const originalBranch = ctx.branch();
  ctx.out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}        LoopX 原子 Squash 合并与目标归档核销 (Fail-Closed)            ${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  let alreadyMerged = false;
  if (state === 'MERGED' || mergedAt) {
    alreadyMerged = true;
    ctx.out(`${COLOR.yellow}[i] PR #${pr} 已处于 MERGED，跳过重复合并与 readiness，进入补偿模式。${COLOR.nc}\n`);
    if (!head) head = snap.pr.headRefOid;
    if (authModeVal === 'single_owner') {
      let mergedSha = feature ? auth.contractShaFor(ctx, feature) : 'none';
      if (!mergedSha) mergedSha = 'none';
      const audit = auth.resolveGate2Authorization(ctx, pr, head, mergedSha, baseRef);
      if (!audit.ok) {
        ctx.errt(`${COLOR.yellow}[WARN] 审计告警：PR #${pr} 已 MERGED，但缺少绑定当前 head 的 release-authorization；可能为网页/管理员绕过 loopx-flow merge（Mode B 挡不住该路径，仅记录告警）。${COLOR.nc}`);
      }
    } else if (authModeVal === 'independent' && !auth.modeAReviewOk(ctx, pr, head)) {
      ctx.errt(`${COLOR.yellow}[WARN] 审计告警：PR #${pr} 已 MERGED，但未找到绑定当前 head 的非作者 APPROVED formal review；可能为管理员绕过 ruleset（仅记录告警）。${COLOR.nc}`);
    }
  } else {
    ctx.out(`${COLOR.bold}[1/4] 正在校验 GitHub PR 决议与 HEAD SHA...${COLOR.nc}\n`);
    const topic = require('../review-governance').parseTopicMarker(snap.pr.body);
    const stackedParent = topic && Number.isInteger(topic.stack_parent) && topic.stack_parent > 0 ? topic.stack_parent : 0;
    if (stackedParent) {
      const parent = ctx.gh.getPrSnapshot(stackedParent);
      if (!parent.ok || !parent.pr || parent.pr.state !== 'MERGED') throw new FlowFailure(`[-] [FAIL-CLOSED] Stacked PR #${pr} 依赖父 PR #${stackedParent}（当前状态: ${parent.ok && parent.pr ? parent.pr.state : 'UNKNOWN'}），父 PR 未合入前禁止合入子 PR（ADR-0030 T12）。\n    🛠️ 修复指令: 先合入父 PR #${stackedParent}，再将当前分支 rebase 到最新主干并重跑 loopx-flow check 生成精确收据后进入 Gate2。`);
    }
    if (!feature && !impactActive && !mergeGoal && !stackedParent && !auth.prIsDocsOnly(ctx, pr)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 未分类分支 (${headRef || 'unknown'}) 缺少 Feature / Issue / Goal 归属，禁止绕过门禁直接合入。`);
    }
    if (authModeVal) {
      if (snap.pr.isDraft) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 仍为 Draft：先 loopx-flow pr ready，再走 Gate2。`);
    }
    if (authModeVal === 'single_owner') {
      const operator = auth.ghLogin(ctx);
      const accepted = auth.authAcceptedBy(ctx);
      if (!operator || operator !== accepted) throw new FlowFailure(`[-] [FAIL-CLOSED] Mode B 操作者身份校验失败: 当前 gh login (${operator || '<empty>'}) != accepted_by (${accepted})`);
      let contractSha = 'none';
      if (feature) {
        contractSha = auth.contractShaFor(ctx, feature);
        if (!contractSha) throw new FlowFailure(`[-] [FAIL-CLOSED] 缺少 specs/features/${feature}/04-contract.md，无法核验 release-authorization 的 contract_sha。`);
      }
      const gate2 = auth.resolveGate2Authorization(ctx, pr, head, contractSha, baseRef);
      if (!gate2.ok) {
        const detail = gate2.mode === 'patch_id' ? `（gate2_rebind=patch_id 未找到可安全复用的旧授权: ${gate2.code}）` : '';
        throw new FlowFailure(`[-] [FAIL-CLOSED] Mode B 缺少 release-authorization 评论，或 head/contract_sha/principal/risk_acceptance 与当前 PR 不一致${detail}`);
      }
      if (gate2.source === 'rebind') ctx.out(`    ${COLOR.green}[✓] Mode B Gate2 rebind 复用已授权 head ${String(gate2.signedHead).slice(0, 12)}（CI/review/收据门禁仍逐项校验）${COLOR.nc}\n`);
      const reviewGate = auth.resolveReviewGate(ctx, pr, head, { baseRef });
      if (!reviewGate.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] Mode B 当前 head 上缺少真实 APPROVE 的 Agent review 或受控终局 summary（先 loopx-flow review <pr>）。${reviewGate.code ? ` [${reviewGate.code}]` : ''}`);
      if (reviewGate.source === 'patch_id_rebind') {
        ctx.out(`    ${COLOR.green}[✓] review_rebind: 复用已审 head ${String(reviewGate.reviewedHead).slice(0, 12)} 的真实 APPROVE（patch-id 一致，零代码改动）${COLOR.nc}\n`);
      }
      ctx.out(`    ${COLOR.green}[✓] Mode B release-authorization 已绑定当前 head/contract，审查证据为 ${reviewGate.source}${COLOR.nc}\n`);
    } else if (authModeVal === 'independent') {
      if (!auth.modeAReviewOk(ctx, pr, head)) throw new FlowFailure(`[-] [FAIL-CLOSED] 阻断: PR #${pr} 未获得绑定当前 head 的非作者 APPROVED formal review（或仍为 Draft）`);
      ctx.out(`    ${COLOR.green}[✓] Mode A formal review 已绑定当前 head${COLOR.nc}\n`);
    } else {
      if (decision !== 'APPROVED') throw new FlowFailure(`[-] [FAIL-CLOSED] 阻断: PR #${pr} 尚未在 GitHub 获得人类 APPROVED 审批！(当前状态: ${decision || '<empty>'})`);
      ctx.out(`    ${COLOR.green}[✓] GitHub 审查决议确认: APPROVED${COLOR.nc}\n`);
    }
    ctx.out(`    当前 PR 最新 HEAD SHA: ${COLOR.bold}${head}${COLOR.nc}\n`);
    ctx.out(`\n${COLOR.bold}[2/4] 调用 LoopX 原生合入就绪度物理锁核验 (Fail-Closed)...${COLOR.nc}\n`);
    if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] LoopX 合入就绪度核验失败: 未检测到 loopx CLI，物理防偷跑锁无法核验，禁止合并。');
    if (authModeVal) {
      const bp = auth.branchProtectionOk(ctx, authModeVal, baseRef);
      if (!bp.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 分支保护未满足 authorization_mode=${authModeVal} (branch=${baseRef}): ${bp.detail}\n🛠️ 修复指令: 运行 loopx-flow doctor 复核；仓库维护者可在 loopx-workflow 源码仓运行 scripts/setup-branch-protection.sh --apply --branch ${baseRef}`);
      ctx.out(`    ${COLOR.green}[✓] 分支保护满足 ${authModeVal}（必须走 PR + Four Gates）${COLOR.nc}\n`);
    }
    if (authModeVal === 'single_owner') {
      const rd = auth.modeBReadinessCheck(ctx, pr, head, mergeGoal);
      if (!rd.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] Mode B readiness 三档判定失败（blocking_reasons: ${rd.code}）`);
      ctx.out(`    ${COLOR.green}[✓] Mode B readiness 通过${COLOR.nc}\n`);
    } else if (authModeVal === 'independent') {
      if (!auth.modeAReadinessOk(ctx, pr, head, mergeGoal)) throw new FlowFailure(`[-] [FAIL-CLOSED] Mode A readiness 未 ready=true: PR #${pr} @ ${head}`);
      ctx.out(`    ${COLOR.green}[✓] Mode A readiness ready=true${COLOR.nc}\n`);
    } else {
      const args = [];
      if (mergeGoal) args.push('--goal-id', mergeGoal);
      args.push('--check-merge-readiness', `${pr}@${head}`);
      const r = ctx.loopxRun(['pr-review', ...args]);
      if (r.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX 合入就绪度核验失败: PR #${pr} @ ${head || '<unknown>'} 未通过物理防偷跑锁核验。`);
      ctx.out(`    ${COLOR.green}[✓] 物理防偷跑核验通过${COLOR.nc}\n`);
    }
    const ga = goalAcceptance || (readGoalAcceptanceEnabled(ctx) ? 'true' : 'false');
    if (ga === 'true') {
      if (!mergeGoal) throw new FlowFailure('[-] [FAIL-CLOSED] 已启用 goal-acceptance 校验，但无法解析目标 Goal（--goal-id 缺失且 PR 无法推导）。');
      await verifyGoalAcceptance(ctx, mergeGoal);
    } else ctx.out(`    ${COLOR.yellow}[i] goal-acceptance 未启用，跳过可选校验。${COLOR.nc}\n`);
    const fresh = ctx.gh.getPrSnapshot(pr, { fresh: true });
    const headNow = fresh.ok && fresh.pr ? fresh.pr.headRefOid : '';
    if (headNow !== head) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX 合入就绪度核验失败: HEAD SHA 发生漂移 (${head} -> ${headNow})，禁止合并。`);
    ctx.out(`    ${COLOR.green}[✓] 物理防偷跑核验通过 (Lock: UNLOCKED @ ${head}）。${COLOR.nc}\n`);
    if (qualityReceiptGateEnabled(ctx)) {
      ctx.out(`\n${COLOR.bold}[2.5/4] 核验 change-quality 严格收据并绑定当前 head（ADR-0022）...${COLOR.nc}\n`);
      requireMergeQualityReceipt(ctx, mergeGoal, head);
    }
    ctx.out(`\n${COLOR.bold}[3/4] 执行原子 Squash 合并并删除特性分支...${COLOR.nc}\n`);
    const merged = ctx.gh.mergePr(pr, { squash: true, deleteBranch: true, matchHeadCommit: head });
    if (!merged.ok) throw new FlowFailure('[-] [FAIL-CLOSED] gh pr merge 失败，禁止继续补偿。');
    ctx.out(`    ${COLOR.green}[✓] GitHub PR 已成功 Squash 合入主干！${COLOR.nc}\n`);
  }
  let prRole = '';
  let doCloseout = true;
  if (feature && !impactActive) prRole = resolvePrRole(ctx, pr, headRef);
  if (closeFeature === 'true') doCloseout = true;
  else if (closeFeature === 'false') doCloseout = false;
  else if (!impactActive && feature && (prRole === 'slice' || prRole === 'spec_anchor')) doCloseout = false;
  if (!doCloseout) {
    ctx.out(`\n${COLOR.bold}[4/4] 多 PR Feature 单片合入收尾（ADR-0030 解耦模式）...${COLOR.nc}\n`);
    ctx.out(`    ${COLOR.green}[✓] PR #${pr} (pr_role=${prRole || 'slice'}) 已合入；Feature Goal 保持活跃，胶囊未归档。${COLOR.nc}\n`);
    ctx.out(`    delivery_outcome=${prRole === 'spec_anchor' ? 'surface_only' : 'outcome_progress'}\n`);
    ctx.out(`    💡 所有计划 PR 合入完成后，请执行终验闭环: loopx-flow close ${feature}${mergeGoal ? ` --goal-id ${mergeGoal}` : ''}\n`);
    return 0;
  }
  ctx.out(`\n${COLOR.bold}[4/4] ${feature ? '特性资产胶囊归档与 Goal 生命周期补偿' : 'Goal 生命周期收尾（Issue 修复无 Feature 胶囊）'}...${COLOR.nc}\n`);
  let goalCompensable = false;
  if (goalFlag || impactActive || /^feature\//.test(headRef) || (feature && fs.existsSync(ctx.featurePath(feature)))) goalCompensable = true;
  if (goalCompensable && !goalFlag && impactActive) {
    const level = String(auth.markerFromBody(snap.pr.body, 'impact', impactIssue)?.level || '').toUpperCase();
    if (level === 'R0') { ctx.out(`    ${COLOR.yellow}[i] impact:R0 不建 Goal：跳过 Goal 停机/退役/同步。${COLOR.nc}\n`); goalCompensable = false; }
  }
  let goalId = '';
  if (goalCompensable) goalId = mergeGoal;
  else if (mergeGoal) ctx.errt(`    ${COLOR.yellow}[WARN] PR 正文声明的 Goal ${mergeGoal} 不属于本次交付（非 feature/issue 分支且无本地胶囊），跳过停机/退役；如需收尾请显式传 --goal-id。${COLOR.nc}`);
  return runGoalCloseoutAndArchive(ctx, {
    feature, goalId, baseBranch: baseRef, reason: feature ? 'Feature delivered and archived' : `Issue fix delivered (PR #${pr})`,
    originalBranch, archivePrBody: `Automated capsule archival after PR #${pr} squash merge.`,
    retryCmd: `loopx-flow merge ${pr}${featureExplicit && feature ? ` ${feature}` : ''}${goalFlag ? ` --goal-id ${mergeGoal}` : ''}`,
    doneMsg: `PR #${pr} 交付全流程闭环完成！`,
  });
}

/** @param {any} ctx @returns {string} */
function projectRegistryPath(ctx) {
  if (ctx && ctx.registryPath) return String(ctx.registryPath);
  const root = ctx && (ctx.goalProjectRoot || ctx.projectRoot) ? String(ctx.goalProjectRoot || ctx.projectRoot) : '';
  if (!root) return '';
  const fallback = path.join(root, '.loopx', 'registry.json');
  return fs.existsSync(fallback) ? fallback : '';
}

/** @param {string} branchIssue @param {any} marker */
function featureMetaForIssueBranch(branchIssue, marker) {
  if (!branchIssue || !marker || typeof marker !== 'object') return marker;
  const goal = normalizeIssueGoalId(String(marker.goal_id || '').trim());
  if (goal && !/^issue-[0-9]+-goal$/.test(goal) && !String(marker.feature || '').trim()) {
    const copy = { ...marker }; delete copy.goal_id; return copy;
  }
  return marker;
}

/** @param {any} ctx @param {string|number} pr @param {string} headRef */
function featureFromPr(ctx, pr, headRef) {
  const branchIssue = issueIdFromBranch(headRef);
  const parsed = require('../feature-identity').parseBranchIdentity(headRef || '');
  const branchFeature = branchIssue ? '' : (parsed.kind === 'feature' ? parsed.feature : (typeof ctx.featureFromBranch === 'function' ? ctx.featureFromBranch(headRef) : ''));
  let feature = branchFeature;
  const snap = ctx.gh && typeof ctx.gh.getPrSnapshot === 'function' ? ctx.gh.getPrSnapshot(pr) : null;
  if (snap && snap.ok && snap.pr) {
    const meta = featureMetaForIssueBranch(branchIssue, auth.markerFromBody(snap.pr.body, 'meta'));
    if (meta) {
      const metaFeature = typeof meta.feature === 'string' ? meta.feature.trim() : '';
      const identity = require('../feature-identity').resolveFeatureIdentity({ cliFeature: branchFeature, prMeta: meta, branch: headRef, registryPath: (branchFeature || metaFeature) ? projectRegistryPath(ctx) : '', projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '' });
      if (!identity.ok) {
        if (branchFeature || metaFeature || identity.code === 'META_IDENTITY_CONFLICT' || identity.code === 'GOAL_BINDING_CONFLICT') throw new FlowFailure(`[-] [FAIL-CLOSED] ${identity.code}: ${identity.message}`);
      } else if (identity.kind === 'issue') {
        if (branchFeature) throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature 分支 ${headRef} 不得绑定 Issue Goal ${identity.goal_id || ''}。`);
        return '';
      } else feature = identity.feature || feature;
    }
  } else if (!feature && !branchIssue) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 正文，无法判定 Feature/Issue 归属。`);
  }
  return branchIssue ? '' : feature;
}

/** @param {any} ctx @param {string|number} pr @param {string} headRef */
function resolvePrRole(ctx, pr, headRef) {
  const snap = ctx.gh.getPrSnapshot(pr);
  const meta = snap.ok && snap.pr ? auth.markerFromBody(snap.pr.body, 'meta') : null;
  let role = meta && meta.pr_role ? String(meta.pr_role) : '';
  if (!role) {
    const topic = snap.ok && snap.pr ? require('../review-governance').parseTopicMarker(snap.pr.body) : null;
    if (topic && topic.pr_role) role = topic.pr_role;
  }
  if (!role) {
    const slice = ctx.sliceFromBranch(headRef);
    if (slice === 'spec') role = 'spec_anchor';
    else if (slice) role = 'slice';
  }
  return role;
}

/** @param {string} goalId @param {string} repoRoot @param {string} [baseRef] */
function buildChangeQualityVerifyArgs(goalId, repoRoot, baseRef = '') {
  return [
    'change-quality', 'verify',
    ...(goalId ? ['--goal-id', goalId] : []),
    '--repo-path', repoRoot,
    ...(baseRef ? ['--base-ref', baseRef] : []),
    '--format', 'json',
  ];
}

/** @param {any} ctx @param {string} goalId */
function requireIssueReceipt(ctx, goalId) {
  if (!goalId) throw new FlowFailure('[-] [FAIL-CLOSED] R1/R2 交付必须绑定 Goal：请显式传 --goal-id <gid>。');
  if (!ctx.loopx.available) throw new FlowFailure(`[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法核验 ${goalId} 的 change-quality 严格收据。`);
  const { r } = loadQualityReceipt(ctx, goalId);
  if (r.status !== 0 || !r.payload || r.payload.ok !== true) throw new FlowFailure(`[-] [FAIL-CLOSED] 未核验到 ${goalId} 的 LoopX change-quality 严格收据 (ok=false)：R1/R2 必须先在当前 head 跑 loopx-flow check --goal-id ${goalId}。`);
  ctx.out(`    ${COLOR.green}[✓] ${goalId} 的 change-quality 严格收据已核验${COLOR.nc}\n`);
}

const QUALITY_RECEIPT_CACHE = new WeakMap();

/**
 * 同一 Goal 在一次 merge 内只调用一次 `change-quality verify`，由各消费点自行套用判据。
 * @param {any} ctx @param {string} goalId
 */
function loadQualityReceipt(ctx, goalId) {
  let cache = QUALITY_RECEIPT_CACHE.get(ctx);
  if (!cache) { cache = new Map(); QUALITY_RECEIPT_CACHE.set(ctx, cache); }
  if (cache.has(goalId)) return cache.get(goalId);
  let baseRef = '';
  try { baseRef = discoverBaseRef(ctx.projectRoot); } catch (_) {}
  const args = buildChangeQualityVerifyArgs(goalId, ctx.projectRoot, baseRef);
  const r = ctx.readLoopxJson('change-quality.verify', args);
  const value = { r, baseRef };
  cache.set(goalId, value);
  return value;
}

/**
 * ADR-0022 Q2：开启后覆盖所有可解析 Goal 的 PR（Feature PR + Issue R1/R2 PR）。
 * 关闭态（字段缺失 / 布尔 false / 非布尔值）不新增任何 loopx 调用，与 v1.0.0 逐字节一致。
 * @param {any} ctx
 */
function qualityReceiptGateEnabled(ctx) {
  const cfg = auth.readAuthConfig(ctx);
  const value = cfg ? cfg.merge_require_quality_receipt : undefined;
  if (value === true) return true;
  if (value !== undefined && typeof value !== 'boolean') {
    ctx.errt(`${COLOR.yellow}[WARN] merge_require_quality_receipt 不是布尔值，已按关闭处理（只接受 JSON true）。${COLOR.nc}`);
  }
  return false;
}

/**
 * 合入前强制核验收据：ok=true + status=valid + 绑定精确 head（存在远程基线时再校验 base_commit）。
 * 任一失败都 fail-closed，绝不调用 `gh pr merge`。
 * @param {any} ctx @param {string} goalId @param {string} head
 */
function requireMergeQualityReceipt(ctx, goalId, head) {
  if (!goalId) {
    ctx.out(`    ${COLOR.yellow}[i] merge_require_quality_receipt 已开启，但该 PR 无法解析 Goal（R0/纯文档）；按 ADR-0022 Q2 仅覆盖可解析 Goal 的 PR，跳过并记录审计。${COLOR.nc}\n`);
    return true;
  }
  if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] merge_require_quality_receipt 已开启，但未检测到 loopx CLI，无法核验 change-quality 收据，禁止合入。');
  const { r, baseRef } = loadQualityReceipt(ctx, goalId);
  const payload = r.payload;
  if (r.status !== 0 || !payload || payload.ok !== true) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] merge_require_quality_receipt 已开启：Goal ${goalId} 的 change-quality 收据核验未通过 (ok != true)，禁止合入。\n    verify 退出码: ${r.status}；载荷: ${String(r.raw || '').slice(0, 300)}\n🛠️ 修复指令: 检出 PR head 后重跑 loopx-flow check --goal-id ${goalId}`);
  }
  const status = String(payload.status || '');
  if (status !== 'valid') {
    throw new FlowFailure(`[-] [FAIL-CLOSED] merge_require_quality_receipt 已开启：Goal ${goalId} 的收据状态为 "${status || '<missing>'}"（要求 valid）。缺失/失效/未生效的收据不得合入。\n🛠️ 修复指令: 检出 PR head 后重跑 loopx-flow check --goal-id ${goalId}`);
  }
  const evidence = payload.pr_evidence && typeof payload.pr_evidence === 'object' ? payload.pr_evidence : {};
  const scope = payload.scope && typeof payload.scope === 'object' ? payload.scope : {};
  const receiptHead = String(evidence.head_commit || scope.head_commit || '').toLowerCase();
  if (!receiptHead || receiptHead !== String(head || '').toLowerCase()) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] merge_require_quality_receipt 已开启：收据未绑定当前 PR head（receipt head=${receiptHead || '<missing>'}, PR head=${head || '<missing>'}）。\n🛠️ 修复指令: 先检出该 PR head（gh pr checkout <pr>），再重跑 loopx-flow check --goal-id ${goalId}`);
  }
  if (baseRef) {
    const receiptBase = String(evidence.base_commit || scope.base_commit || '');
    const local = String(ctx.git(['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`]).stdout || '').trim();
    if (receiptBase && local && receiptBase.toLowerCase() !== local.toLowerCase()) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] merge_require_quality_receipt 已开启：收据基线不一致（receipt base=${receiptBase}, 期望=${local} @ ${baseRef}）。\n🛠️ 修复指令: 重跑 loopx-flow check --goal-id ${goalId}`);
    }
  }
  ctx.out(`    ${COLOR.green}[✓] Goal ${goalId} 的 change-quality 收据有效且绑定当前 head${COLOR.nc}\n`);
  return true;
}

/** @param {any} ctx @param {string} goalId */
async function verifyGoalAcceptance(ctx, goalId) {
  const { probeCapabilitiesAsync, validatePayload } = require('../capability-probe');
  const probe = await probeCapabilitiesAsync({ loopxBin: ctx.loopx.available ? ctx.loopx.bin : '', loopxAvailable: ctx.loopx.available, scope: 'doctor' });
  const status = (probe.entries || []).find((e) => e && e.id === 'goal.acceptance')?.status || 'FAIL';
  if (status !== 'PASS') {
    throw new FlowFailure(`[-] [FAIL-CLOSED] goal-acceptance 已启用但能力探针未通过: status=${status || 'UNKNOWN'}\n    blocking_reasons: goal-acceptance capability unavailable (status=${status || 'UNKNOWN'})`);
  }
  const r = ctx.readLoopxJson('goal-acceptance.verify', ['goal-acceptance', 'verify', '--goal-id', goalId, '--execute', '--format', 'json']);
  const fail = (code, detail) => {
    ctx.errt(`blocking_reasons: ${code}: ${detail}`);
    throw new FlowFailure('[-] [FAIL-CLOSED] goal-acceptance 校验未通过，阻断合入。');
  };
  const p = r.payload || (require('../infra/json').extractFirstJsonObject(r.raw) || null);
  if (!p) {
    if (r.status !== 0) return fail('cli_error', `loopx goal-acceptance verify 退出码 ${r.status}，输出中没有 JSON 载荷`);
    return fail('contract_unrecognized', '输出中没有可识别的 goal-acceptance JSON 载荷');
  }
  if (p.ok === false) return fail('cli_error', `上游返回 ok=false: ${String(p.error_code || p.error || p.reason_code || 'unknown')}`);
  const v = validatePayload('goal-acceptance.verify', p);
  if (!v.ok) return fail(v.code || 'schema_drift', v.reason || '载荷契约不匹配');
  if (p.executed !== true) return fail('acceptance_failed', `executed=${String(p.executed)} status=${String(p.status)}（--execute 未生效或上游只返回计划）`);
  if (p.checks_passed !== true) return fail('acceptance_failed', `checks_passed=${String(p.checks_passed)} acceptance_ready=${String(p.acceptance_ready)}`);
  if (p.acceptance_ready === false) return fail('acceptance_failed', 'acceptance_ready=false');
  ctx.out(`    ${COLOR.green}[✓] goal-acceptance 校验通过（--execute 已执行，checks_passed=true）: Goal ${goalId}${COLOR.nc}\n`);
}

/** @param {any} ctx */
function readGoalAcceptanceEnabled(ctx) {
  const cfg = auth.readAuthConfig(ctx);
  return Boolean(cfg && cfg.merge_goal_acceptance && cfg.merge_goal_acceptance.enabled === true);
}

/** @param {any} ctx @param {any} opts */
function runGoalCloseoutAndArchive(ctx, opts) {
  const steps = [];
  let failed = false;
  if (opts.goalId) {
    if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法完成 Goal 停机/退役/同步补偿。');
    const run = (name, args, skipRe) => {
      const r = ctx.loopxRun(args);
      if (r.status === 0) { steps.push([name, 'done', '']); return true; }
      const out = `${r.stdout}${r.stderr}`;
      if (skipRe && skipRe.test(out)) { steps.push([name, 'skipped', out.trim().slice(0, 200)]); return true; }
      failed = true; steps.push([name, 'failed', out.trim().slice(0, 400)]); return false;
    };
    if (run('stop', ['goal-lifecycle', '--goal-id', opts.goalId, '--operation', 'stop', '--actor-kind', 'controller', '--reason', opts.reason, '--execute'], /not found in (the )?registry|already stopped|already inactive|no .*transition|unchanged/i)) ctx.out(`    ${COLOR.green}[✓] Goal ${opts.goalId} 已停机。${COLOR.nc}\n`);
    if (run('retire', ['retire-global-goal', '--goal-id', opts.goalId, '--execute'], /not found in global registry|already retired|live source_registry|refusing to retire/i)) ctx.out(`    ${COLOR.green}[✓] 全局 Goal ${opts.goalId} 已退役。${COLOR.nc}\n`);
    if (run('sync', ['sync-global', '--goal-id', opts.goalId])) ctx.out(`    ${COLOR.green}[✓] 全局 registry 已同步 ${opts.goalId}。${COLOR.nc}\n`);
  }
  if (!failed && opts.feature) {
    if (process.env.LOOPX_FLOW_MERGE_SKIP_GIT_SYNC === '1') {
      const src = ctx.featurePath(opts.feature);
      const dst = ctx.archivedFeaturePath(opts.feature);
      if (fs.existsSync(src) && fs.existsSync(dst)) { failed = true; steps.push(['archive', 'failed', 'archive target already exists']); }
      else if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(src, dst);
        writeArchiveStateSnapshot(ctx, opts.feature, opts.goalId, dst);
        steps.push(['archive', 'done', '']);
        ctx.out(`    ${COLOR.green}[✓] 资产包已原子迁移至归档区: specs/archive/${opts.feature}/${COLOR.nc}\n`);
      } else if (fs.existsSync(dst)) { writeArchiveStateSnapshot(ctx, opts.feature, opts.goalId, dst); steps.push(['archive', 'skipped', 'already archived']); ctx.out(`    ${COLOR.yellow}[i] 资产包已在归档区，跳过。${COLOR.nc}\n`); }
      else steps.push(['archive', 'skipped', 'no capsule']);
    } else {
      const dirty = String(ctx.git(['status', '--porcelain', '--untracked-files=no']).stdout || '').split('\n').filter((l) => l && !new RegExp(`^.. (specs/archive/${opts.feature}/|specs/features/${opts.feature}/|\\.loopx/)`).test(l));
      if (dirty.length) { failed = true; steps.push(['archive', 'failed', 'dirty worktree; base checkout skipped']); ctx.errt(`[-] 工作区存在 unrelated 未提交文件，跳过 base 切换与归档（不冒险覆盖）:\n${dirty.join('\n')}`); }
      else {
        const fetch = ctx.git(['fetch', 'origin', opts.baseBranch]);
        const co = ctx.git(['checkout', opts.baseBranch]);
        const pull = ctx.git(['pull', '--ff-only', 'origin', opts.baseBranch]);
        if (fetch.status !== 0 || co.status !== 0 || pull.status !== 0) { failed = true; steps.push(['archive', 'failed', 'base refresh failed']); }
        else {
          const src = ctx.featurePath(opts.feature);
          const dst = ctx.archivedFeaturePath(opts.feature);
          if (fs.existsSync(src) && fs.existsSync(dst)) {
            failed = true; steps.push(['archive', 'failed', 'archive target already exists (refuse nested overwrite)']);
            ctx.errt(`[-] [FAIL-CLOSED] specs/features/${opts.feature}/ 与 specs/archive/${opts.feature}/ 同时存在，拒绝嵌套覆盖。${COLOR.nc}\n`);
          } else if (fs.existsSync(src)) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.renameSync(src, dst);
            writeArchiveStateSnapshot(ctx, opts.feature, opts.goalId, dst);
            steps.push(['archive', 'done', '']);
            ctx.out(`    ${COLOR.green}[✓] 资产包已原子迁移至归档区: specs/archive/${opts.feature}/${COLOR.nc}\n`);
          } else if (fs.existsSync(dst)) { writeArchiveStateSnapshot(ctx, opts.feature, opts.goalId, dst); steps.push(['archive', 'skipped', 'already archived']); ctx.out(`    ${COLOR.yellow}[i] 资产包已在归档区，跳过。${COLOR.nc}\n`); }
          else steps.push(['archive', 'skipped', 'no capsule']);
          if (!failed) {
            ctx.git(['add', '-A', '--', `specs/archive/${opts.feature}`]);
            ctx.git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', `specs/features/${opts.feature}`]);
            const diff = ctx.git(['diff', '--cached', '--quiet']);
            if (diff.status !== 0) {
              const commit = ctx.git(['commit', '-m', `chore(${opts.feature}): archive capsule after merge`]);
              let pushed = false;
              if (commit.status === 0) pushed = ctx.git(['push', 'origin', opts.baseBranch]).status === 0;
              if (!pushed) ctx.out(`    ${COLOR.yellow}[i] ${opts.baseBranch} 拒绝直提（pre-commit/分支保护），改走归档分支 PR 闭环。${COLOR.nc}\n`);
              if (pushed) { steps.push(['push', 'done', '']); ctx.out(`    ${COLOR.green}[✓] 本地 ${opts.baseBranch} 已同步并推送 archive 移动。${COLOR.nc}\n`); }
              else {
                const ab = `chore/archive-${opts.feature}`;
                const cb = ctx.git(['checkout', '-B', ab]);
                if (cb.status === 0) {
                  let branchCommitOk = true;
                  if (ctx.git(['diff', '--cached', '--quiet']).status !== 0) branchCommitOk = ctx.git(['commit', '-m', `chore(${opts.feature}): archive capsule after merge`]).status === 0;
                  const ps = branchCommitOk ? ctx.git(['push', '-f', '-u', 'origin', ab]) : { status: 1, stdout: '', stderr: '' };
                  ctx.git(['checkout', opts.baseBranch]);
                  ctx.git(['reset', '--hard', `origin/${opts.baseBranch}`]);
                  if (!branchCommitOk) { failed = true; steps.push(['push', 'failed', 'archive branch commit failed']); }
                  else if (ps.status === 0) {
                    const existing = ctx.gh.listPrsByHead(ab, 'open', 10);
                    const url = existing.ok && existing.prs[0] ? existing.prs[0].url : '';
                    if (url) { steps.push(['push', 'pr_reused', url]); ctx.out(`    ${COLOR.yellow}[i] 归档 PR 已存在，复用: ${url}${COLOR.nc}\n`); }
                    else {
                      const cp = ctx.gh.createPr({ title: `chore(${opts.feature}): archive capsule after merge`, base: opts.baseBranch, head: ab, body: opts.archivePrBody });
                      if (cp.ok) { steps.push(['push', 'pr_created', cp.stdout.trim()]); ctx.out(`    ${COLOR.yellow}[i] 远端 ${opts.baseBranch} 受保护拦截直推，已创建归档 PR: ${cp.stdout.trim()}${COLOR.nc}\n`); }
                      else { failed = true; steps.push(['push', 'failed', 'archive PR create failed']); }
                    }
                  } else { failed = true; steps.push(['push', 'failed', 'archive branch push failed']); }
                } else { failed = true; steps.push(['push', 'failed', 'archive branch checkout failed']); }
              }
            } else steps.push(['push', 'skipped', 'no archive diff']);
          }
          if (opts.originalBranch && opts.originalBranch !== opts.baseBranch) ctx.git(['checkout', opts.originalBranch]);
        }
      }
    }
  }
  ctx.out(`\n${COLOR.bold}补偿步骤汇总:${COLOR.nc}\n`);
  for (const [name, state, detail] of steps) ctx.out(`    - ${name}: ${state}${detail ? ` (${detail})` : ''}\n`);
  if (failed) throw new FlowFailure(`\n${COLOR.red}[-] [FAIL-CLOSED] archive/stop/retire/sync 未闭环。${COLOR.nc}\n🛠️ 修复后重跑: ${opts.retryCmd}`);
  ctx.out(`\n${COLOR.green}[✓] ${opts.doneMsg}${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdClose(ctx, argv) {
  let feature = '';
  let goalFlag = '';
  let snapshot = '';
  let affectedAcs = '';
  let base = 'main';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      ctx.out('用法: loopx-flow close <feature> [--goal-id <gid>] [--snapshot <file>] [--affected-acs <csv>] [--base <branch>]\n');
      return 0;
    }
    if (a === '--feature') feature = argv[++i] || '';
    else if (a === '--goal-id') goalFlag = argv[++i] || '';
    else if (a === '--snapshot') snapshot = argv[++i] || '';
    else if (a === '--affected-acs') affectedAcs = argv[++i] || '';
    else if (a === '--base') base = argv[++i] || 'main';
    else if (a === '--') break;
    else if (a.startsWith('-')) throw new FlowFailure(`[-] 错误: 未知参数 ${a}`);
    else if (!feature) feature = a;
    else throw new FlowFailure(`[-] 错误: 多余的位置参数 ${a}`);
  }
  goalFlag = String(goalFlag || '').trim();
  const originalBranch = ctx.branch();
  if (!feature) feature = ctx.featureFromBranch(originalBranch);
  if (!feature) throw new FlowFailure('[-] 错误: 请指定 Feature 名称，例如: loopx-flow close user-auth', 2);
  // F5：Feature 名必须是单一安全路径段，杜绝 `../` 等目录穿越写入。
  if (!prProgram.isSafeFeatureName(feature)) {
    throw new FlowFailure(`[-] 错误: 非法 Feature 名称 ${JSON.stringify(feature)}（只允许单一安全路径段，禁止 ../、/、\\\\、.、..）`, 2);
  }
  const closeContract = path.join(ctx.featurePath(feature), '04-contract.md'); const closeContractArchive = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
  const closeContractText = fs.existsSync(closeContract) ? fs.readFileSync(closeContract, 'utf8') : (fs.existsSync(closeContractArchive) ? fs.readFileSync(closeContractArchive, 'utf8') : '');
  const closeIdent = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: goalFlag, contractText: closeContractText, registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
  if (!closeIdent.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] close Goal 身份解析失败 (${closeIdent.code}): ${closeIdent.message}`);
  const goalId = closeIdent.goal_id;
  ctx.out(`${COLOR.blue}==> [Feature 终验] 开始检查 Feature: ${feature} (Goal: ${goalId})...${COLOR.nc}\n`);
  const archived = !fs.existsSync(ctx.featurePath(feature)) && fs.existsSync(ctx.archivedFeaturePath(feature));
  if (archived) ctx.out(`    ${COLOR.yellow}[i] 胶囊已在 specs/archive/${feature}/，进入幂等补偿续跑模式。${COLOR.nc}\n`);
  if (!archived) {
    if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 Feature 终验。');
    const tmp = ctx.runDir(`close-${feature}`);
    let effectiveSnapshot = snapshot;
    if (!effectiveSnapshot && !fs.existsSync(path.join(prProgram.cacheDirFor(ctx.projectRoot, feature), 'baseline.json'))) {
      const contractFile = path.join(ctx.featurePath(feature), '04-contract.md');
      const contractSha = fs.existsSync(contractFile) ? ctx.sha256File(contractFile) : '';
      const auto = resolveSinglePrProgramSnapshot(ctx, feature, contractSha, path.join(tmp, 'pr-program-auto.json'));
      if (auto.ok) {
        effectiveSnapshot = auto.path;
        const label = auto.pr && auto.pr.url ? auto.pr.url : `#${auto.pr && auto.pr.number}`;
        ctx.out(`    ${COLOR.green}[✓] 单 PR Feature 权威读回成功: ${label} (MERGED, contract=${String(contractSha).slice(0, 12)}, ${auto.source || 'bound'}) → 采用单 PR PR Program 快照${COLOR.nc}\n`);
      } else if (auto.code === 'NO_AUTHORITATIVE_PR' || auto.code === 'GH_UNAVAILABLE') {
        ctx.errt(`    ${COLOR.yellow}[!] ${auto.code}: ${auto.message}；继续按严格 PR Program 快照核验。${COLOR.nc}\n`);
      } else {
        // 多 PR / 未合入 / 契约漂移 / checks 或 review 缺失/失败 / 证据读回失败：一律 fail-closed。
        throw new FlowFailure(`[-] [FAIL-CLOSED] [${auto.code}] ${auto.message}\n🛠️ 修复指令: 补齐权威 PR 证据与 PR Program 快照后重跑: loopx-flow close ${feature} --goal-id ${goalId} --snapshot <file>`);
      }
    }
    const accFile = path.join(tmp, 'acceptance.json');
    const todosFile = path.join(tmp, 'todos.json');
    ctx.out(`${COLOR.bold}[1/4] 执行 LoopX goal-acceptance verify --execute...${COLOR.nc}\n`);
    const acc = ctx.readLoopxJson('goal-acceptance.verify', ['goal-acceptance', 'verify', '--goal-id', goalId, '--execute', '--format', 'json']);
    const parsedAcc = acc.payload || require('../infra/json').extractFirstJsonObject(acc.raw);
    const accJson = parsedAcc ? JSON.stringify(parsedAcc) : JSON.stringify({ ok: false, executed: false, checks_passed: false, acceptance_ready: false, raw_rc: acc.status });
    fs.writeFileSync(accFile, accJson);
    ctx.out(`${COLOR.bold}[2/4] 读取 Goal 必需工作项（todo list）...${COLOR.nc}\n`);
    const todos = ctx.readLoopxJson('todo.list', ['--format', 'json', 'todo', 'list', '--goal-id', goalId]);
    const parsedTodos = todos.payload || require('../infra/json').extractFirstJsonObject(todos.raw);
    fs.writeFileSync(todosFile, parsedTodos ? JSON.stringify(parsedTodos) : '{"todos":[]}');
    ctx.out(`${COLOR.bold}[3/4] 执行 ADR-0030 终验核查...${COLOR.nc}\n`);
    const args = ['evaluate', '--repo', ctx.projectRoot, '--feature', feature, '--goal-id', goalId, '--todos-file', todosFile, '--acceptance-file', accFile];
    if (effectiveSnapshot) args.push('--snapshot', effectiveSnapshot);
    if (affectedAcs) args.push('--affected-acs', affectedAcs);
    const evalRes = ctx.runNodeModule('lib/feature-closeout.js', args);
    if (evalRes.status !== 0) {
      let detail = `${evalRes.stdout}${evalRes.stderr}`;
      try {
        const d = JSON.parse(evalRes.stdout);
        if (Array.isArray(d.failures) && d.failures.length) detail = d.failures.map((f) => `    - [Check ${f.check}][${f.code}] ${f.message}`).join('\n');
      } catch (_) {}
      throw new FlowFailure(`[-] [FAIL-CLOSED] Feature ${feature} 终验未通过，Goal 保持活跃且未归档:\n${detail}\n🛠️ 修复后重跑: loopx-flow close ${feature} --goal-id ${goalId}`);
    }
    ctx.out(`    ${COLOR.green}[✓] 终验检查项全部通过。${COLOR.nc}\n`);
    const evArgs = ['write-summary-evidence', '--repo', ctx.projectRoot, '--feature', feature, '--goal-id', goalId, '--acceptance-file', accFile];
    if (effectiveSnapshot) evArgs.push('--snapshot', effectiveSnapshot);
    const ev = ctx.runNodeModule('lib/feature-closeout.js', evArgs);
    if (ev.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] 生成 Feature 汇总证据 specs/features/${feature}/05-evidence.md 失败。`);
    ctx.out(`    ${COLOR.green}[✓] 已生成 Feature 终验汇总证据: specs/features/${feature}/05-evidence.md${COLOR.nc}\n`);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  ctx.out(`\n${COLOR.bold}[4/4] 执行 Goal 停机/退役/同步与胶囊归档补偿...${COLOR.nc}\n`);
  const rc = runGoalCloseoutAndArchive(ctx, {
    feature, goalId, baseBranch: base, reason: 'Feature final acceptance closed', originalBranch,
    archivePrBody: `Automated capsule archival after Feature final acceptance (loopx-flow close ${feature}).`,
    retryCmd: `loopx-flow close ${feature} --goal-id ${goalId}`, doneMsg: `Feature ${feature} 终验闭环完成！`,
  });
  if (rc === 0) ctx.out('    delivery_outcome=primary_goal_outcome\n');
  return rc;
}

module.exports = {
  cmdMerge,
  cmdClose,
  enforceIssueImpact,
  featureFromPr,
  runGoalCloseoutAndArchive,
  buildChangeQualityVerifyArgs,
  resolveAdrRef,
  buildAdrCheckPlan,
  qualityReceiptGateEnabled,
  requireMergeQualityReceipt,
};
