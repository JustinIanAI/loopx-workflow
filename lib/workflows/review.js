// @ts-check
'use strict';

/**
 * Delivery review orchestration: sync/async/resume/status/summary/docs-static/respond.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { FlowFailure, COLOR, isolatedGateEnv } = require('./runtime');
const auth = require('./auth-gate');
const preReview = require('./pre-review-check');
const jobs = require('./review-job');
const rg = require('../review-governance');
const paths = require('../paths');
const hostDelegation = require('../review/host-delegation');
const { ACCEPTANCE_TREE_NODES, LAYERS } = require('../domain/acceptance-tree');

const REVIEW_HELP = `用法: loopx-flow review <pr_id> [options]

执行模式（互斥，默认同步；ADR-0028）:
  --async                        异步：落 queued 句柄并 fork detached worker 后立即退出 0
  --status                       纯读：聚合句柄 + stage state + pipeline.log 尾部 + 完成 marker
  --resume                       续跑：仅当句柄 resumable===true 且阶段 1 产物已落盘

可选参数（default-off：未传且未设置对应环境变量时，不向 codex/claude 附加模型参数）:
  --agent-bin <codex|claude>     审查执行器
  --model <id>                   透传模型（codex: -m <id>；claude: --model <id>）
  --reasoning-effort <level>     none|minimal|low|medium|high|xhigh|max|ultra
                                 codex: -c model_reasoning_effort=<level>；claude: --effort <level>
  --cross-validate / --rebuild-body / --force-recheck
  --docs / --full-review
  --summary / --evidence <file> / --reports-file <json> / --ledger / --legacy
  --goal-id <gid>

一等宿主委派（ADR-0034；零 LLM，与执行模式互斥）:
  --prepare                      预审准入 + 原生 packet + 只读工作包物化，输出 --submit 指令
  --submit <draft.json>          归一化 → 本地预检 → 原生 check-result → HEAD 零漂移 → 幂等发布 → Readback
  --dry-run                      仅配合 --submit：完成校验但不发布
  --json                         以 JSON 打印 --prepare/--submit 结果
  --receipt-file <path>          额外 gate-results 收据（文件或目录，限 .loopx/state/）
  --allow-unverified-gates       紧急放行：仅豁免 unverified/unavailable 运行时回执
                                 （绝不豁免 stale/failed）

空值、换行/空白/控制字符、非法 reasoning-effort 一律 Fail-Closed，不静默忽略。

异步作业环境边界（ADR-0028 决策 4）:
  POSIX 本机：detached+unref，父进程立即退出，worker stdout/stderr 全量落 log_file（禁止 pipe）。
  容器/沙箱可能回收进程组，这些环境应把审查本身当作 CI job，不得依赖仓库内 detached 后台存活。
`;

const REASONING = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/**
 * Ordering key for a GitHub check-run. Newer runs must win so that re-running a
 * failed CI job on the SAME sha can turn the gate green again.
 *
 * P2 (Codex Round 3): the endpoint `commits/<sha>/check-runs` keeps *every*
 * historical run for the sha, so after a re-run it returns both the old
 * `failure` and the new `success` under the same `name`. Aggregating all of
 * them (the previous behaviour) left the gate permanently `FAILURE`. We take the
 * latest run per name, ranked by `completed_at`/`started_at` then numeric `id`.
 * When neither timestamp nor id distinguishes two runs, the states are merged
 * **fail-closed** (a failure can never be hidden by an ambiguous duplicate).
 *
 * @param {any} c
 * @returns {{ when: number, id: number }}
 */
function checkRunOrder(c) {
  const ts = (v) => {
    const n = Date.parse(String(v || ''));
    return Number.isFinite(n) ? n : -Infinity;
  };
  const when = Math.max(ts(c && c.completed_at), ts(c && c.started_at));
  const rawId = Number(c && c.id);
  const id = Number.isFinite(rawId) ? rawId : -Infinity;
  return { when, id };
}

/** @param {{when:number,id:number}} a @param {{when:number,id:number}} b */
function checkRunNewer(a, b) {
  if (a.when !== b.when) return a.when > b.when;
  return a.id > b.id;
}

/** 0 = SUCCESS, 1 = PENDING, 2 = FAILURE (higher is worse). @param {any} c */
function checkRunSeverity(c) {
  const status = String((c && c.status) || '').toLowerCase();
  if (status !== 'completed') return 1;
  return String((c && c.conclusion) || '').toLowerCase() === 'success' ? 0 : 2;
}

/**
 * Map a named required check-run set on the exact head to a gate state.
 * Fail-closed: a missing check is MISSING, a non-`completed` run is PENDING, and
 * any non-`success` conclusion is FAILURE — only all-`success` is SUCCESS.
 *
 * Only the **latest** run of each distinct check `name` counts (P2 Round 3), so
 * a same-sha re-run that turns red→green restores SUCCESS while a green→red
 * re-run still surfaces FAILURE.
 *
 * @param {any[]} runs
 * @param {string} headOid
 * @param {RegExp} nameRe
 * @returns {'SUCCESS'|'FAILURE'|'PENDING'|'MISSING'}
 */
function checkRunState(runs, headOid, nameRe) {
  const target = String(headOid || '').toLowerCase();
  const latestByName = new Map();
  for (const c of Array.isArray(runs) ? runs : []) {
    if (!c || String(c.head_sha || '').toLowerCase() !== target) continue;
    const name = String(c.name || '');
    if (!nameRe.test(name)) continue;
    const prior = latestByName.get(name);
    if (!prior) { latestByName.set(name, c); continue; }
    const candidateOrder = checkRunOrder(c);
    const priorOrder = checkRunOrder(prior);
    if (checkRunNewer(candidateOrder, priorOrder)) {
      latestByName.set(name, c);
    } else if (!checkRunNewer(priorOrder, candidateOrder) && checkRunSeverity(c) > checkRunSeverity(prior)) {
      // Indistinguishable ordering: fail closed by keeping the worse run.
      latestByName.set(name, c);
    }
  }
  if (!latestByName.size) return 'MISSING';
  const states = [...latestByName.values()].map((c) => {
    const status = String(c.status || '').toLowerCase();
    const conclusion = String(c.conclusion || '').toLowerCase();
    if (status !== 'completed') return 'PENDING';
    return conclusion === 'success' ? 'SUCCESS' : 'FAILURE';
  });
  if (states.every((s) => s === 'SUCCESS')) return 'SUCCESS';
  if (states.some((s) => s === 'FAILURE')) return 'FAILURE';
  return 'PENDING';
}

/**
 * Best-effort remote gate evidence for pre-review source B. Requires both the
 * `Four Gates` and `Proof Freshness` checks to be SUCCESS on this exact head;
 * any failure or missing data returns null (source A still applies).
 *
 * F2 (Codex Round 2): `gh pr checks --json ...,headSha` is invalid — `gh pr
 * checks` has no `headSha` field, so the command always exited 1 and source B
 * was dead. We now query the exact-commit `check-runs` endpoint, which embeds
 * the reviewed head in the URL and can never report another commit's run.
 *
 * @param {any} ctx
 * @param {number|string} pr
 * @param {string} head
 * @returns {{ head: string, fourGates: string, proofFreshness: string } | null}
 */
function fetchRemoteGateEvidence(ctx, pr, head) {
  try {
    const headOid = String(head || '').trim();
    if (!headOid) return null;
    const repoRes = ctx.gh.getRepo();
    const repo = repoRes && repoRes.ok ? String(repoRes.repo || '') : '';
    if (!repo) return null;
    const r = ctx.gh.tryExec(['api', `repos/${repo}/commits/${headOid}/check-runs?per_page=100`]);
    if (!r || r.ok === false || !r.stdout) return null;
    const payload = JSON.parse(r.stdout);
    const runs = Array.isArray(payload && payload.check_runs) ? payload.check_runs : [];
    if (!runs.length) return null;
    return {
      head: headOid,
      fourGates: checkRunState(runs, headOid, /^Four Gates/),
      proofFreshness: checkRunState(runs, headOid, /^Proof Freshness/),
    };
  } catch (_) {
    return null;
  }
}

/** @param {string[]} argv */
function parseReviewArgs(argv) {
  const first = argv[0] || '';
  if (first === '--help' || first === '-h') return { help: true };
  if (!first || first.startsWith('-')) throw new FlowFailure('[-] 错误: 请指定 PR 编号，例如: loopx-flow review 12');
  const out = {
    pr: first, pass: [], summary: false, docsMode: 'auto', evidence: '', reportsFile: '',
    legacy: false, ledger: false, goalId: '', async: false, status: false, resume: false,
    prepare: false, submit: '', receiptFiles: [], allowUnverifiedGates: false, dryRun: false, json: false,
  };
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--summary') out.summary = true;
    else if (flag === '--async') out.async = true;
    else if (flag === '--status') out.status = true;
    else if (flag === '--resume') out.resume = true;
    else if (flag === '--prepare') out.prepare = true;
    else if (flag === '--dry-run') out.dryRun = true;
    else if (flag === '--json') out.json = true;
    else if (flag === '--allow-unverified-gates') out.allowUnverifiedGates = true;
    else if (flag === '--docs') out.docsMode = 'force';
    else if (flag === '--full-review') out.docsMode = 'full';
    else if (flag === '--evidence') out.evidence = argv[++i] || '';
    else if (flag === '--reports-file') out.reportsFile = argv[++i] || '';
    else if (flag === '--legacy') out.legacy = true;
    else if (flag === '--ledger') out.ledger = true;
    else if (flag === '--goal-id') out.goalId = argv[++i] || '';
    else if (flag === '--receipt-file') {
      const token = argv[++i];
      if (!token || token.startsWith('--')) throw new FlowFailure('[-] [FAIL-CLOSED] --receipt-file 需要文件或目录路径');
      if (/[\x00-\x1f]/.test(token)) throw new FlowFailure('[-] [FAIL-CLOSED] --receipt-file 含控制字符，拒绝执行');
      out.receiptFiles.push(token);
    } else if (flag === '--submit') {
      const token = argv[++i];
      if (!token || token.startsWith('--')) throw new FlowFailure('[-] [FAIL-CLOSED] --submit 需要草稿 JSON 路径');
      if (/[\x00-\x1f]/.test(token)) throw new FlowFailure('[-] [FAIL-CLOSED] --submit 含控制字符，拒绝执行');
      out.submit = token;
    }
    else if (flag === '--cross-validate' || flag === '--rebuild-body' || flag === '--force-recheck') out.pass.push(flag);
    else if (flag.startsWith('--agent-bin') || flag.startsWith('--model') || flag.startsWith('--reasoning-effort')) {
      let name = flag;
      let token;
      if (flag.includes('=')) { name = flag.slice(0, flag.indexOf('=')); token = flag.slice(flag.indexOf('=') + 1); }
      else { token = argv[++i]; }
      if (name === '--agent-bin') {
        if (!token || token.startsWith('--')) throw new FlowFailure('[-] [FAIL-CLOSED] --agent-bin 需要 codex 或 claude');
        if (/[\s\x00-\x1f]/.test(token)) throw new FlowFailure('[-] [FAIL-CLOSED] --agent-bin 含换行、空白或控制字符，拒绝执行');
      } else {
        if (!token || token.startsWith('--')) throw new FlowFailure(`[-] [FAIL-CLOSED] ${name} 为空，拒绝执行`);
        if (/[\s\x00-\x1f]/.test(token)) throw new FlowFailure(`[-] [FAIL-CLOSED] ${name} 含换行、空白或控制字符，拒绝执行`);
        if (name === '--reasoning-effort' && !REASONING.has(token)) throw new FlowFailure(`[-] [FAIL-CLOSED] --reasoning-effort 非法值 "${token}"，允许: none|minimal|low|medium|high|xhigh|max|ultra`);
      }
      out.pass.push(name, token);
    }
  }
  return out;
}

/** @param {any} ctx @param {number|string} pr @param {string} head @param {string} baseRef */
function runDocsStatic(ctx, pr, head, baseRef) {
  const snap = ctx.gh.getPrSnapshot(pr);
  if (snap.ok && snap.pr && snap.pr.baseRefName) baseRef = snap.pr.baseRefName;
  ctx.git(['fetch', '-q', 'origin', baseRef]);
  ctx.git(['fetch', '-q', 'origin', `pull/${pr}/head`]);
  let mergeBase = String(ctx.git(['merge-base', `origin/${baseRef}`, head]).stdout || '').trim();
  if (!mergeBase) mergeBase = String(ctx.git(['merge-base', baseRef, head]).stdout || '').trim();
  if (!mergeBase) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法计算 ${baseRef} 与 ${head} 的 merge-base`);
  const accepted = auth.prAdrAcceptedPaths(ctx, pr, head).join(',');
  const args = ['--repo', ctx.projectRoot, '--base', mergeBase, '--head', head];
  if (accepted) args.push('--adr-accepted', accepted);
  const r = ctx.runNodeModule('scripts/docs-static-check.js', args);
  const marker = `<!-- loopx-flow:docs-static:${pr}@${String(head).toLowerCase()} -->`;
  if (r.status === 3) { ctx.errt(`${COLOR.yellow}[i] 文件集已不是纯文档，改走完整审查。${COLOR.nc}`); return 3; }
  if (r.status === 0) {
    const body = `${r.stdout}\n\n${marker}\n`;
    const c = ctx.gh.commentPr(pr, body);
    if (!c.ok) return 1;
    ctx.out(`${COLOR.green}[✓] 文档静态三项通过，已发布 docs-static 报告。${COLOR.nc}\n`);
    return 0;
  }
  if (r.stdout) ctx.errt(r.stdout);
  if (r.stderr) ctx.errt(r.stderr);
  ctx.errt(`${COLOR.red}[-] 文档静态三项失败，未发布可放行标记。${COLOR.nc}`);
  return r.status;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdReview(ctx, argv) {
  const opts = parseReviewArgs(argv);
  if (opts.help) { ctx.out(REVIEW_HELP); return 0; }
  const modes = [opts.async, opts.status, opts.resume].filter(Boolean).length;
  if (modes > 1) throw new FlowFailure('[-] [FAIL-CLOSED] --async/--status/--resume 互斥，只能选一个');
  const hostModes = [opts.prepare, Boolean(opts.submit)].filter(Boolean).length;
  if (hostModes > 1) throw new FlowFailure('[-] [FAIL-CLOSED] --prepare 与 --submit 互斥，只能选一个');
  if (hostModes > 0 && (modes > 0 || opts.summary)) {
    throw new FlowFailure('[-] [FAIL-CLOSED] --prepare/--submit 与 --async/--status/--resume/--summary 互斥');
  }
  if (modes > 0 && opts.summary) throw new FlowFailure('[-] [FAIL-CLOSED] --summary 与 --async/--status/--resume 互斥（复审 #3 风险项）');
  // P3-10：--dry-run 只对 --submit 有意义；与 --prepare 组合会让"不发布"的预期落空，必须 fail-closed。
  if (opts.dryRun && !opts.submit) {
    throw new FlowFailure('[-] [FAIL-CLOSED] --dry-run 只能与 --submit 一起使用（--prepare 本身不发布）');
  }
  if (opts.status) {
    const jobPath = jobs.findJob(path.join(ctx.projectRoot, '.loopx', 'jobs'), opts.pr);
    return jobs.printJobStatus(ctx.projectRoot, opts.pr, jobPath);
  }
  if (!ctx.gh.getRepo().ok) throw new FlowFailure(`${COLOR.red}[-] 错误: 未安装 gh CLI，无法执行交付审查。${COLOR.nc}`);
  const repo = ctx.gh.getRepo().repo;
  const snap = ctx.gh.getPrSnapshot(opts.pr);
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${opts.pr}`);
  if (snap.pr.isDraft) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${opts.pr} 仍是 Draft：先 loopx-flow pr ready，再发布 formal review。`);
  const head = snap.pr.headRefOid;
  if (!head) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${opts.pr} 的精确 head`);
  const docsOnly = auth.prIsDocsOnly(ctx, opts.pr);
  // P3-17: `--summary` is a convergence path and must not be blocked by the L1
  // pre-review gate; it returns before the admission check below.
  if (opts.summary) {
    if (opts.reportsFile && !opts.legacy && !opts.ledger) throw new FlowFailure('[-] [FAIL-CLOSED] --reports-file 只允许与 --ledger（结构化 PR 账本）或 --legacy（历史 PR）一起使用。');
    if (opts.ledger && !opts.reportsFile) throw new FlowFailure('[-] [FAIL-CLOSED] --ledger 需要 --reports-file <json> 提供人工账本，且必须覆盖全部 review head、fixed 必须带 evidence。');
    return emitSummary(ctx, opts, head, docsOnly);
  }
  // P2 (Codex Round 3): the L1 pre-review gate below reads the *worktree's* HEAD
  // and diff (`collectChangedFiles`) and the source digest, so it may only ever
  // vouch for the exact commit under review (the PR `headRefOid`). On a checkout
  // sitting on a different commit the diff can be empty (`changedFiles=[]`) and
  // the gate would hand out a false `ok: true` for the wrong tree. Fail closed
  // before spending a model review round; this is a hard guard that
  // `--allow-unverified-gates` never waives.
  const localHead = String((ctx.git(['rev-parse', 'HEAD']) || {}).stdout || '').trim().toLowerCase();
  const remoteHead = String(head).trim().toLowerCase();
  if (!localHead) {
    throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析本地 HEAD：禁止在未知工作树上执行预审/源摘要。');
  }
  if (localHead !== remoteHead) {
    throw new FlowFailure(
      `[-] [FAIL-CLOSED] HEAD 不一致：本地 ${localHead} ≠ PR #${opts.pr} headRefOid ${remoteHead}。\n` +
      '    预审读取本地工作树与分支 diff，错位工作树可能因空变更集而误放行；拒绝在错误提交上评审。\n' +
      `    🛠️ 先 \`git checkout ${remoteHead}\` 到被审精确 HEAD，再重试 review。`,
    );
  }
  // ADR-0034 Component 4：一等宿主委派协议（零 LLM）。
  // P1-2（Codex Round 3）：宿主委派同样受 ADR-0026 的 3 轮硬上限约束。轮次熔断
  // 必须先于分流执行，否则 `--prepare`/`--submit` 会绕过下方模型路径的门禁。
  if (opts.prepare || opts.submit) {
    assertReviewRoundBudget(ctx, opts.pr, head);
    return runHostDelegation(ctx, opts, { repo, head, snap });
  }
  // ADR-0034 D1 / P1-1: cheap L0 (live) + L1 dual-source admission gate before
  // spending a model review round. L1 is fail-closed: a missing `.loopx/state`
  // is not an inert bypass. `--allow-unverified-gates` waives missing/unavailable
  // receipts only (never stale/failed).
  const remote = fetchRemoteGateEvidence(ctx, opts.pr, head);
  const pre = preReview.runPreReviewCheck(ctx, {
    allowUnverifiedGates: argv.includes('--allow-unverified-gates'),
    enforceL1: true,
    currentHead: head,
    feature: ctx.featureFromBranch(),
    prBody: snap.pr.body,
    remote,
    // review formats violations in its own FAIL-CLOSED block below.
    quiet: true,
  });
  if (!pre.ok) {
    throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 预审准入未通过，禁止发布正式审查。${COLOR.nc}\n` +
      pre.violations.map((v) => `    - ${v}`).join('\n') +
      '\n🛠️ 修复指令: 重新执行 loopx-flow check 刷新绑定当前 HEAD 的四门禁收据；或等待远端 Four Gates + Proof Freshness 双绿；紧急放行仅限 unverified/unavailable 回执: --allow-unverified-gates');
  }
  ctx.out(`${COLOR.blue}==> [交付审查 L2] 正在执行真实模型审查管线 (LoopX check-result 核验)...${COLOR.nc}\n`);
  if (opts.docsMode === 'force' && !docsOnly) throw new FlowFailure('[-] [FAIL-CLOSED] --docs 只适用于 docs/** 或 specs/** 的纯 Markdown PR；当前文件集含代码/指令面。');
  if (docsOnly && opts.docsMode !== 'full') {
    const rc = runDocsStatic(ctx, opts.pr, head, snap.pr.baseRefName || 'main');
    if (rc !== 3) return rc;
  }
  const rounds = auth.prReviewRounds(ctx, opts.pr);
    if (!Number.isFinite(rounds)) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${opts.pr} 的复审轮次（gh 或 review-governance.js 失败）。`);
  const maxRounds = auth.reviewMaxRounds(ctx);
  if (rounds >= maxRounds) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${opts.pr} 已达到 ${maxRounds} 轮复审上限（当前 ${rounds} 轮）。\n    🛠️ 修复后运行: loopx-flow review ${opts.pr} --summary`, 2);
  const feature = ctx.featureFromBranch();
  const args = ['--pr', String(opts.pr), '--repo', repo];
  if (feature) args.push('--feature', feature);
  const meta = auth.markerFromBody(snap.pr.body, 'meta');
  const reviewGoalId = resolveGoalId({ explicitGoalId: opts.goalId, meta });
  if (reviewGoalId) args.push('--goal-id', String(reviewGoalId));
  for (const f of opts.receiptFiles || []) args.push('--receipt-file', f);
  args.push(...opts.pass);
  process.env.REVIEW_SHORTCIRCUIT = process.env.REVIEW_SHORTCIRCUIT || '1';
  process.env.REVIEW_DEBOUNCE_SECONDS = process.env.REVIEW_DEBOUNCE_SECONDS || '60';
  process.env.REVIEW_UPSERT_PUBLISH = process.env.REVIEW_UPSERT_PUBLISH || '1';
  if (opts.async || opts.resume) return runReviewJob(ctx, opts, head, args);
  const r = ctx.runNodeModule('lib/workflows/authentic-review.js', args, { env: { ...ctx.env, ...process.env } });
  if (r.stdout) ctx.out(r.stdout);
  if (r.stderr) ctx.errt(r.stderr);
  if (r.status !== 0) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 真实审查管线未通过 (NOT_VERIFIED / HEAD 漂移 / 门禁失败 / check-result 拒绝)。${COLOR.nc}`);
  ctx.out(`${COLOR.green}[✓] Authentic 审查管线完成：真实 findings 已核验并发布至 PR ${opts.pr}。${COLOR.nc}\n`);
  return 0;
}

/**
 * Goal 解析优先级（P2 / Codex Round 2）：显式 CLI `--goal-id` > PR 正文
 * `loopx-meta.goal_id` > 分支推导（返回空串时由原生 pr-review 自行推导）。
 * 显式值绝不能被 PR 正文覆盖：独立审查环境常显式指定本机已注册的 Goal。
 * @param {{explicitGoalId?:string, meta?:any}} args
 */
function resolveGoalId({ explicitGoalId, meta } = {}) {
  const explicit = typeof explicitGoalId === 'string' ? explicitGoalId.trim() : '';
  if (explicit) return explicit;
  const fromMeta = meta && typeof meta.goal_id === 'string' ? meta.goal_id.trim() : '';
  return fromMeta || '';
}

/**
 * ADR-0026 轮次硬上限（P1-2 / Codex Round 3）：宿主委派与模型审查共用同一套
 * `prReviewRounds` / `reviewMaxRounds` 口径。
 *
 * - 当前精确 head 已有 review marker：允许同 head 幂等 `--prepare` / `--submit`
 *   Upsert，避免"最后一轮修完却无法重发同 head 结论"的死锁；
 * - 新 head 且历史不同 head 轮次已达 `review.max_rounds`：立即 fail-closed
 *   （退出码 2），唯一出口是 `review <pr> --summary`。
 * @param {any} ctx @param {number|string} pr @param {string} head
 */
function assertReviewRoundBudget(ctx, pr, head) {
  const c = auth.prComments(ctx, pr);
  if (!c.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的复审轮次（gh 或 review-governance.js 失败）。`);
  const maxRounds = auth.reviewMaxRounds(ctx);
  const canonical = String(head || '').toLowerCase();
  if (rg.hasMarker(c.bodies, hostDelegation.reviewMarker(pr, canonical))) return;
  const rounds = rg.countReviewRounds(c.bodies, Number(pr));
  if (rounds >= maxRounds) {
    throw new FlowFailure(
      `[-] [FAIL-CLOSED] PR #${pr} 已达到 ${maxRounds} 轮复审上限（当前 ${rounds} 轮）；宿主委派不得绕过该门禁。\n` +
      `    🛠️ 修复后运行: loopx-flow review ${pr} --summary`,
      2,
    );
  }
}

/**
 * ADR-0034 Component 4：一等宿主委派（零 LLM）。`--prepare` 只做预审、原生 packet
 * 与只读工作包物化；`--submit` 做归一化/本地预检/原生 check-result/幂等发布。
 * 两个入口均不启动任何模型进程。
 * @param {any} ctx @param {any} opts @param {{repo:string, head:string, snap:any}} base
 */
async function runHostDelegation(ctx, opts, { repo, head, snap }) {
  const pr = opts.pr;
  const feature = ctx.featureFromBranch();
  const meta = auth.markerFromBody(snap.pr.body, 'meta');
  const goalId = resolveGoalId({ explicitGoalId: opts.goalId, meta });
  // P2-7：表面归类只使用 L1-Quick 域表面（具体前缀），避免 L0 的宽泛 `lib` 把
  // `lib/review/*` 吞进 syntax-and-hygiene；host-delegation 内部再按最长前缀裁决。
  const surfaces = () => ACCEPTANCE_TREE_NODES
    .filter((node) => node.layer === LAYERS.L1_QUICK)
    .map((node) => ({ id: node.id, prefixes: Array.isArray(node.input_refs) ? node.input_refs.slice() : [] }))
    .filter((node) => node.prefixes.length);
  const fetchPacket = () => {
    const args = ['pr-review', '--repo', repo, '--target-exact-head', `${pr}@${String(head).toLowerCase()}`, '--format', 'json'];
    if (goalId) args.push('--goal-id', String(goalId));
    const r = ctx.loopxRun(args, { timeout: 300000 });
    if (r.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] 原生 pr-review packet 获取失败: ${String(r.stderr || r.stdout).slice(0, 4000)}`);
    try { return JSON.parse(r.stdout); } catch (_) { throw new FlowFailure('[-] [FAIL-CLOSED] 原生 pr-review packet 不是合法 JSON'); }
  };
  const runPreReview = () => preReview.runPreReviewCheck(ctx, {
    allowUnverifiedGates: opts.allowUnverifiedGates,
    enforceL1: true,
    currentHead: head,
    feature,
    prBody: snap.pr.body,
    remote: fetchRemoteGateEvidence(ctx, pr, head),
    quiet: true,
  });

  if (opts.prepare) {
    const out = await hostDelegation.prepareReview({
      repoRoot: ctx.projectRoot,
      pr,
      repo,
      headOid: head,
      goalId,
      feature,
      deps: {
        runPreReview,
        fetchPacket,
        fetchDiff: () => {
          // P3-2：与 standalone 路径保持一致，显式 120s；默认 30s 会让大 PR 偶发 ETIMEDOUT。
          const r = ctx.gh.tryExec(['pr', 'diff', String(pr), '--repo', repo], { timeout: 120000 });
          if (!r || r.ok === false) throw new FlowFailure(`[-] [FAIL-CLOSED] 读取 PR #${pr} diff 失败: ${String((r && (r.stderr || r.stdout)) || '').slice(0, 300)}`);
          return r.stdout;
        },
        runEvidence: (commands) => (commands || []).map((cmd) => {
          const r = spawnSync('bash', ['-c', String(cmd)], {
            cwd: ctx.projectRoot, env: ctx.env, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024,
          });
          return `### \`${cmd}\`\n\n\`\`\`\n${String(r.stdout || '').slice(0, 6000)}\n\`\`\``;
        }).join('\n\n'),
        gateProjection: () => hostDelegation.readGateProjection(ctx.projectRoot, head),
        priorFindings: () => {
          // P2-2：优先从 PR 历史评论的 loopx-review-findings 标记恢复 carryover，
          // 再兼容合并可选的 review-carryover.json。评论不可读时降级为文件通道，
          // 不让只读 prepare 因辅助信息缺失而中断。
          let commentBodies = [];
          try {
            const c = auth.prComments(ctx, pr);
            if (c.ok) commentBodies = c.bodies;
          } catch (_) { commentBodies = []; }
          return hostDelegation.readPriorFindings(ctx.projectRoot, feature, {
            pr,
            headOid: head,
            commentBodies,
          });
        },
        surfaces,
      },
    });
    if (opts.json) { ctx.out(`${JSON.stringify(out, null, 2)}\n`); }
    else if (out.status === 'no_action_needed') {
      ctx.out(`${COLOR.green}[✓] PR #${pr} 在 ${String(head).slice(0, 10)} 上无需新动作（review_action_kind=null）。${COLOR.nc}\n`);
    } else if (out.status === 'blocked') {
      ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] --prepare 被阻断 (${out.stage})${COLOR.nc}\n${(out.violations || []).map((v) => `    - ${v}`).join('\n')}`);
    } else {
      ctx.out(`${COLOR.green}[✓] 只读评审工作包已物化（零模型）${COLOR.nc}\n    ${out.workDir}\n    ${out.submit_hint}\n`);
    }
    return out.status === 'blocked' ? 1 : 0;
  }

  const remoteHead = () => {
    const r = ctx.gh.tryExec(['pr', 'view', String(pr), '--repo', repo, '--json', 'headRefOid']);
    if (!r || r.ok === false) return '';
    try { return JSON.parse(r.stdout).headRefOid || ''; } catch (_) { return ''; }
  };
  const runCheckResult = (resultPath, packetPath) => {
    const r = ctx.loopxRun(['pr-review', '--check-result', resultPath, '--packet', packetPath], { timeout: 300000 });
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch (_) { parsed = null; }
    return { status: r.status, parsed, raw: r.stdout };
  };
  // P2-3 / P3-9：发布与 Readback 共用 host-delegation 共享底座（--paginate 全量评论 +
  // marker upsert + readback 校验），禁止第二套实现。
  const ghExec = (args, opts = {}) => {
    const r = ctx.gh.tryExec(args, opts);
    const ok = r && r.ok !== false;
    return { status: ok ? 0 : 1, stdout: (r && r.stdout) || '', stderr: (r && (r.stderr || r.stdout)) || '' };
  };
  const publish = (body) => hostDelegation.publishReviewComment({
    repo, pr, headOid: head, body, mode: 'upsert', exec: ghExec,
  });
  const readback = (published) => hostDelegation.readbackReviewComment({
    repo, commentId: published && published.commentId, exec: ghExec,
  });
  const out = await hostDelegation.submitReview({
    repoRoot: ctx.projectRoot,
    pr,
    repo,
    headOid: head,
    draftPath: opts.submit,
    workDir: hostDelegation.reviewWorkDir(ctx.projectRoot, pr, head),
    dryRun: opts.dryRun,
    deps: { runCheckResult, readRemoteHead: remoteHead, publish, readback },
  });
  if (opts.json) { ctx.out(`${JSON.stringify(out, null, 2)}\n`); }
  else if (out.ok) {
    ctx.out(`${COLOR.green}[✓] 评审结论已发布并二次校验 (${out.verdict}, mode=${out.published && out.published.mode || '-'})${COLOR.nc}\n    缓存: ${out.cache_path || '-'}\n`);
  } else {
    ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] --submit 被拒绝 (${out.stage})${COLOR.nc}`);
    for (const key of out.missing_or_invalid_keys || []) ctx.errt(`    - ${key.path}: ${key.reason}`);
    for (const err of out.errors || []) ctx.errt(`    - ${err}`);
    if (out.hint) ctx.errt(`    🛠️ ${out.hint}`);
  }
  return out.ok ? 0 : 1;
}

/** @param {any} ctx @param {any} opts @param {string} head @param {string[]} args */
function runReviewJob(ctx, opts, head, args) {
  const jobsDir = path.join(ctx.projectRoot, '.loopx', 'jobs');
  if (opts.async) {
    const jobPath = path.join(jobsDir, `review-${opts.pr}@${head.slice(0, 10).toLowerCase()}.json`);
    const log = `${jobPath.slice(0, -5)}.log`;
    const claim = jobs.claimJob(jobPath, process.pid);
    if (!claim.ok) { ctx.out(`${COLOR.yellow}[i] 同 head 已有作业正在启动 (pid=${claim.owner || '?'})，复用现有句柄${COLOR.nc}\n    ${jobPath}\n`); return 0; }
    const alive = jobs.alivePid(jobPath);
    if (alive) { jobs.releaseClaim(jobPath); ctx.out(`${COLOR.yellow}[i] 同 head 已有活跃作业 (pid=${alive})，复用现有句柄${COLOR.nc}\n    ${jobPath}\n`); return 0; }
    jobs.writeJob(jobPath, 'queued', 'evidence', opts.pr, head, log, '{"artifact":null,"last_error":null,"resumable":false,"resume_from":null}', true);
    const pid = jobs.spawnDetached(log, ctx.projectRoot, [process.execPath, path.join(ctx.workflowRoot, 'lib/workflows/authentic-review.js'), ...args, '--job', jobPath]);
    if (!pid) { jobs.releaseClaim(jobPath); jobs.writeJob(jobPath, 'failed', 'evidence', opts.pr, head, log, '{"last_error":"spawn detached worker failed"}', true); throw new FlowFailure('[-] [FAIL-CLOSED] spawn detached worker failed'); }
    jobs.setJobPid(jobPath, pid);
    jobs.releaseClaim(jobPath);
    ctx.out(`${COLOR.green}[✓] 异步审查已排队: ${jobPath} (pid=${pid})${COLOR.nc}\n    log: ${log}\n    查询: loopx-flow review ${opts.pr} --status\n`);
    return 0;
  }
  const jobPath = jobs.findJob(jobsDir, opts.pr);
  if (!jobPath) throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到 PR #${opts.pr} 的作业句柄，无法续跑`);
  const log = `${jobPath.slice(0, -5)}.log`;
  const alive = jobs.alivePid(jobPath);
  if (alive) throw new FlowFailure(`[-] [FAIL-CLOSED] 该作业已有活跃 worker (pid=${alive})，禁止重复 fork 写同一阶段目录（ADR-0028 决策 6）`);
  const claim = jobs.claimJob(jobPath, process.pid);
  if (!claim.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 另一进程正在启动该作业 (pid=${claim.owner || '?'})，拒绝重复 fork`);
  let resumeFrom = '';
  try {
    const h = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    const remote = String(head || '').toLowerCase();
    const local = String(h.head_oid || '').toLowerCase();
    if (!remote || remote !== local) throw new FlowFailure(`[-] [FAIL-CLOSED] 续跑前置未满足（HEAD DRIFT: handle=${local || '-'} remote=${remote || '-'}）`);
    if (h.resumable !== true) throw new FlowFailure('[-] [FAIL-CLOSED] 续跑前置未满足（句柄 resumable=false）');
    if (!h.stage_state_dir || !fs.existsSync(path.join(h.stage_state_dir, 'stage1.state.json'))) throw new FlowFailure('[-] [FAIL-CLOSED] 续跑前置未满足（阶段 1 产物缺失）');
    resumeFrom = String(h.resume_from || 'stage2');
  } catch (e) {
    jobs.releaseClaim(jobPath);
    throw e;
  }
  jobs.writeJob(jobPath, 'queued', resumeFrom, opts.pr, head, log, '{"artifact":null,"last_error":null}', true);
  const pid = jobs.spawnDetached(log, ctx.projectRoot, [process.execPath, path.join(ctx.workflowRoot, 'lib/workflows/authentic-review.js'), ...args, '--job', jobPath]);
  if (!pid) { jobs.releaseClaim(jobPath); jobs.writeJob(jobPath, 'failed', resumeFrom, opts.pr, head, log, '{"last_error":"spawn resume worker failed"}', true); throw new FlowFailure('[-] [FAIL-CLOSED] spawn resume worker failed'); }
  jobs.setJobPid(jobPath, pid);
  jobs.releaseClaim(jobPath);
  ctx.out(`${COLOR.green}[✓] 续跑已排队: ${jobPath} (from=${resumeFrom}, pid=${pid})${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {any} opts @param {string} head @param {boolean} docsOnly */
function emitSummary(ctx, opts, head, docsOnly) {
  // 漏洞 4：始终以 GitHub 线上真源为准。`--reports-file` 只能补充线上已存在的
  // review head（或历史无 findings JSON 的老报告映射），绝不能离线制造新 HEAD
  // 或把线上 REQUEST_CHANGES 篡改为 APPROVE。
  const online = auth.prComments(ctx, opts.pr);
  if (!online.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${opts.pr} 线上评论，拒绝离线生成 review-summary。`);
  const onlineReports = rg.extractReports(online.bodies, Number(opts.pr));
  let reports = onlineReports;
  if (opts.reportsFile) {
    if (!fs.existsSync(opts.reportsFile)) throw new FlowFailure(`[-] --reports-file 不存在: ${opts.reportsFile}`);
    const parsed = JSON.parse(fs.readFileSync(opts.reportsFile, 'utf8'));
    const fileReports = Array.isArray(parsed.reports) ? parsed.reports : [];
    const onlineHeads = auth.onlineReviewVerdicts(ctx, opts.pr);
    for (const report of fileReports) {
      const reportHead = String((report && report.head) || '').toLowerCase();
      if (!reportHead) {
        throw new FlowFailure('[-] [FAIL-CLOSED] --reports-file 存在缺少 head 的报告，无法绑定线上 review。');
      }
      if (!onlineHeads.has(reportHead)) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] --reports-file 引用的 head ${reportHead.slice(0, 12)} 在线上不存在对应 review 评论；拒绝伪造线上不存在 HEAD 的终局汇总。`);
      }
      const fileVerdict = String((report && report.verdict) || '').toUpperCase();
      const onlineVerdict = String(onlineHeads.get(reportHead) || '').toUpperCase();
      if (fileVerdict === 'APPROVE' && onlineVerdict !== 'APPROVE') {
        throw new FlowFailure(`[-] [FAIL-CLOSED] --reports-file 试图把线上 ${onlineVerdict || 'UNKNOWN'} 篡改为 APPROVE（head ${reportHead.slice(0, 12)}）；拒绝发布 review-summary。`);
      }
    }
    const merged = new Map();
    for (const r of onlineReports) merged.set(String(r.head || '').toLowerCase(), r);
    for (const r of fileReports) merged.set(String((r && r.head) || '').toLowerCase(), r);
    reports = [...merged.values()];
  }
  if (reports.length === 0) throw new FlowFailure('[-] [FAIL-CLOSED] 没有可汇总的结构化 findings（报告可能早于 ADR-0026）。请用 --reports-file 提供账本。');
  const evidence = [];
  if (!docsOnly) {
    const gid = opts.goalId || (() => { const f = ctx.featureFromBranch(); return f ? `${f}-goal` : ''; })();
    if (!gid) throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析 feature/Goal；请显式传 --goal-id。');
    const v = ctx.loopxRun(['change-quality', 'verify', '--goal-id', gid, '--format', 'json']);
    if (v.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] change-quality verify 失败（goal=${gid}）：${v.stdout}${v.stderr}`);
    let ok = false;
    try { ok = JSON.parse(v.stdout).ok === true; } catch (_) {}
    if (!ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 严格收据未通过（goal=${gid}）。`);
    evidence.push(`head=${head}`, `change-quality verify ok=true (goal=${gid})`);
  }
  if (opts.evidence) {
    if (!fs.existsSync(opts.evidence)) throw new FlowFailure(`[-] --evidence 不存在: ${opts.evidence}`);
    const txt = fs.readFileSync(opts.evidence, 'utf8');
    if (!txt.toLowerCase().includes(String(head).toLowerCase())) throw new FlowFailure(`[-] [FAIL-CLOSED] --evidence 未包含当前 head ${head}；拒绝用陈旧/无锚证据生成 summary。`);
    evidence.push(txt);
  }
  const result = rg.buildSummary({ reports, pr: Number(opts.pr), head, evidence, ledger: opts.ledger, strictEvidence: opts.ledger });
  if (!result.ok) {
    if (result.body) ctx.errt(result.body);
    throw new FlowFailure('[-] [FAIL-CLOSED] 仍有未闭环 P0–P2，拒绝发布终局汇总。');
  }
  const c = ctx.gh.commentPr(opts.pr, result.body);
  if (!c.ok) throw new FlowFailure('[-] [FAIL-CLOSED] 发布终局汇总失败');
  ctx.out(`${COLOR.green}[✓] 终局汇总已发布（review-summary）。${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
function cmdRespond(ctx, argv) {
  const pr = argv[0] || '';
  if (!pr || pr === '--help' || pr === '-h') {
    ctx.out('用法: loopx-flow respond <pr_id> [--result-file <path>] [--resolutions-file <path>] [--dry-run]\n');
    return 0;
  }
  let resultFile = '';
  let resolutionsFile = '';
  let dryRun = false;
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--result-file') resultFile = argv[++i] || '';
    else if (argv[i] === '--resolutions-file') resolutionsFile = argv[++i] || '';
    else if (argv[i] === '--dry-run') dryRun = true;
  }
  const repo = ctx.gh.getRepo();
  if (!repo.ok) throw new FlowFailure(`${COLOR.red}[-] 错误: 无法获取 GitHub repo 标识。${COLOR.nc}`);
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr || !snap.pr.headRefOid) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法获取 PR #${pr} 的 HEAD commit，PR 不存在或无访问权限！`);
  const head = snap.pr.headRefOid;
  const short = head.slice(0, 9);
  ctx.out(`${COLOR.blue}==> [Review 回复] 复用 LoopX 原生五段式格式，执行门禁实测并生成逐项闭环汇报 (Commit ${short})...${COLOR.nc}\n`);
  const { readValidGateReceipt } = require('./gate-cache');
  if (!readValidGateReceipt(ctx.projectRoot).hit) {
    for (const gate of ['typecheck', 'lint', 'build', 'test']) {
      ctx.out(`    [${gate === 'typecheck' ? '1' : gate === 'lint' ? '2' : gate === 'build' ? '3' : '4'}/5] 执行 ${gate}...\n`);
      const r = require('node:child_process').spawnSync('npm', ['run', gate], { cwd: ctx.projectRoot, env: isolatedGateEnv(ctx.env), encoding: 'utf8', timeout: 30 * 60 * 1000 });
      if (r.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] ${gate} 失败，阻断回复发布！`);
    }
  } else ctx.out(`    ${COLOR.green}[✓] 命中同 HEAD + tree_oid 干净树门禁收据，跳过重复四门禁。${COLOR.nc}\n`);
  ctx.out('    [5/5] 执行 LoopX Status...\n');
  let loopxStatus = 'PASSED';
  if (ctx.loopx.available) {
    let respondGoal = '';
    const branch = ctx.branch();
    const m = branch.match(/^fix\/issue-([0-9]+)/);
    if (m) respondGoal = `issue-${m[1]}-goal`;
    const args = ['status'];
    if (respondGoal) args.push('--goal-id', respondGoal);
    if (ctx.loopxRun(args).status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] LoopX status 检查失败，阻断回复发布！');
  } else loopxStatus = 'SKIPPED';
  const gatesJson = JSON.stringify({ typecheck: 'PASSED', lint: 'PASSED', build: 'PASSED', test: 'PASSED', loopx_status: loopxStatus });
  const helperArgs = ['--pr', pr, '--head', head, '--review-dir', paths.resolveReviewCacheDir(ctx.projectRoot), '--gates-json', gatesJson];
  if (resultFile) helperArgs.push('--result-file', resultFile);
  if (resolutionsFile) helperArgs.push('--resolutions-file', resolutionsFile);
  if (dryRun) {
    const r = ctx.runNodeModule('lib/workflows/respond.js', [...helperArgs, '--print']);
    if (r.stdout) ctx.out(r.stdout);
    if (r.stderr) ctx.errt(r.stderr);
    if (r.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] 原生格式回复生成失败（dry-run），未发布。');
    ctx.out(`${COLOR.green}[✓] dry-run 完成：未向 PR 发布评论。${COLOR.nc}\n`);
    return 0;
  }
  const gen = ctx.runNodeModule('lib/workflows/respond.js', [...helperArgs, '--print']);
  if (gen.status !== 0 || !gen.stdout.trim()) throw new FlowFailure('[-] [FAIL-CLOSED] 原生格式回复生成失败（缺少评审产物或格式不符），未发布。');
  const marker = `<!-- loopx-flow:respond:${pr}@${short} -->`;
  let body = `${gen.stdout}\n\n${marker}`;
  const existing = (snap.pr.comments || []).find((c) => String(c.body || '').includes(marker));
  if (existing && existing.id && process.env.REVIEW_UPSERT_PUBLISH !== '0') {
    const patch = ctx.gh.patchComment(existing.id, body);
    if (patch.ok) { ctx.out(`${COLOR.green}[✓] 已更新既有 respond 汇报（comment ${existing.id}，head ${short}）！${COLOR.nc}\n`); return 0; }
  }
  const c = ctx.gh.commentPr(pr, body);
  if (!c.ok) throw new FlowFailure('[-] [FAIL-CLOSED] gh pr comment 失败，回复未发布。');
  ctx.out(`${COLOR.green}[✓] 已发布 LoopX 原生五段式更新汇报至 PR #${pr}（head ${short}）！${COLOR.nc}\n`);
  return 0;
}

module.exports = { cmdReview, cmdRespond, parseReviewArgs, runDocsStatic, runHostDelegation, emitSummary, fetchRemoteGateEvidence, checkRunState };
