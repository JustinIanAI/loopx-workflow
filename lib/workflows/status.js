// @ts-check
'use strict';

/**
 * Read-only status projection, `status --next`, and integrate commands.
 */
const fs = require('node:fs');
const path = require('node:path');
const { FlowFailure, COLOR } = require('./runtime');
const auth = require('./auth-gate');
const { verifyContractStage } = require('./approve');
const { hasValidEvidenceContent } = require('../domain/conductor');

/** @param {any} ctx @param {string[]} argv */
function cmdStatus(ctx, argv) {
  if (ctx.loopx.available) {
    const r = ctx.loopxRun(['status']);
    if (r.stdout) ctx.out(r.stdout);
    if (r.stderr) ctx.errt(r.stderr);
    return 0;
  }
  ctx.out(`${COLOR.yellow}[!] 未安装 loopx CLI。正在显示本地 specs/features/ 状态:${COLOR.nc}\n`);
  const dir = path.join(ctx.projectRoot, 'specs', 'features');
  try {
    for (const name of fs.readdirSync(dir)) ctx.out(`${name}\n`);
  } catch (_) {}
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdStatusNext(ctx, argv) {
  let feature = '';
  let format = 'text';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--format') { format = argv[++i] || 'text'; }
    else if (a.startsWith('--format=')) format = a.slice('--format='.length);
    else if (a.startsWith('-')) { /* ignored for compatibility */ }
    else if (!feature) feature = a;
  }
  if (!['text', 'json'].includes(format)) throw new FlowFailure('[-] 错误: --format 只支持 text 或 json', 2);
  if (!feature) feature = ctx.featureFromBranch();
  if (!feature) throw new FlowFailure('[-] 无法解析 feature；请指定 status --next <feature>');
  const activeDir = ctx.featurePath(feature); const archiveDir = ctx.archivedFeaturePath(feature);
  let terminal = 'active'; let capsulePath = ''; let archivePath = '';
  if (!fs.existsSync(activeDir)) {
    if (fs.existsSync(archiveDir)) { terminal = 'archived'; archivePath = archiveDir; }
    else terminal = 'unknown';
  } else capsulePath = activeDir;
  let goalId = '';
  let goalIdent = null;
  if (terminal === 'active') {
    try { if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry(); } catch (_) {}
    const gcf = path.join(activeDir, '04-contract.md');
    goalIdent = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, branch: ctx.branch(), contractText: fs.existsSync(gcf) ? fs.readFileSync(gcf, 'utf8') : '', registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'read' });
    if (goalIdent.ok) goalId = goalIdent.goal_id;
  }
  const contractFile = path.join(activeDir, '04-contract.md');
  const contractPresent = fs.existsSync(contractFile);
  const contractFrozen = contractPresent && /Contract-Status.*FROZEN & APPROVED/.test(fs.readFileSync(contractFile, 'utf8'));
  const contractSha = contractPresent ? auth.contractShaFor(ctx, feature) : '';
  const mode = fs.existsSync(auth.authConfigPath(ctx)) ? auth.authMode(ctx) : '';
  const acceptedBy = fs.existsSync(auth.authConfigPath(ctx)) ? auth.authAcceptedBy(ctx) : '';
  const has = (f) => fs.existsSync(path.join(activeDir, f));

  const privateDir = ctx.runDir('status-next');
  const savedTmp = ctx.env.LOOPX_TMP_DIR;
  ctx.env.LOOPX_TMP_DIR = privateDir;
  let gateRc = 0; let gateOut = '';
  if (contractPresent) {
    const savedOut = ctx.stdout;
    const savedErr = ctx.stderr;
    let captured = '';
    ctx.stdout = (s) => { captured += s; };
    ctx.stderr = (s) => { captured += s; };
    const gate = verifyContractStage(ctx, feature, { capture: true, mode: 'read' });
    ctx.stdout = savedOut;
    ctx.stderr = savedErr;
    gateRc = gate.code;
    gateOut = `${gate.out}${gate.err}${captured}`;
  }
  let loopxRc = 0; let loopxOut = ''; let cqRc = 0; let cqOut = ''; let ghRc = 0; let ghOut = '';
  let prRc = 0; let prOut = ''; let prNumber = ''; let prHead = ''; let branchName = '';
  if (terminal === 'active') {
    const goalArgs = goalId ? ['--goal-id', goalId] : [];
    const ls = ctx.readLoopxJson('status', ['--format', 'json', 'status', ...goalArgs, '--include-task-graph']);
    loopxRc = ls.status;
    loopxOut = ls.status === 0 ? JSON.stringify(ls.payload) : ls.raw;
    const cq = ctx.readLoopxJson('change-quality.verify', ['change-quality', 'verify', ...goalArgs, '--repo-path', ctx.projectRoot, '--format', 'json']);
    cqRc = cq.status;
    cqOut = cq.status === 0 ? JSON.stringify(cq.payload) : cq.raw;
    const cur = ctx.branch();
    if (cur && cur !== 'HEAD' && ctx.featureFromBranch(cur) === feature) branchName = cur;
    if (!branchName) branchName = `feature/${feature}`;
    let list = ctx.gh.listPrsByHead(branchName, 'all', 30);
    ghRc = list.ok ? 0 : 1;
    ghOut = JSON.stringify(list.prs || []);
    if ((!list.prs || list.prs.length === 0) && branchName === `feature/${feature}`) {
      const wide = ctx.gh.listPrsByHead('', 'all', 100);
      const filtered = (wide.prs || []).filter((x) => x && typeof x.headRefName === 'string' && (x.headRefName === `feature/${feature}` || x.headRefName.startsWith(`feature/${feature}/`)));
      if (filtered.length) {
        list = { ok: true, prs: filtered };
        ghOut = JSON.stringify(filtered);
      }
    }
    const pick = selectPr(list.prs || []);
    if (pick) {
      prNumber = String(pick.number || '');
      prHead = String(pick.headRefOid || '');
      if (pick.headRefName) branchName = String(pick.headRefName);
      if (prNumber && prHead) {
        const r = ctx.readLoopxJson('pr-review.merge-readiness', ['--format', 'json', 'pr-review', '--check-merge-readiness', `${prNumber}@${prHead}`, '--format', 'json'], { parseFailure: true });
        prRc = r.status ?? 1;
        prOut = r.payload ? JSON.stringify(r.payload) : '';
      }
    }
  }
  const evidenceFile = path.join(activeDir, '05-evidence.md');
  let hasEvidence = false;
  if (fs.existsSync(evidenceFile)) {
    try { hasEvidence = hasValidEvidenceContent(fs.readFileSync(evidenceFile, 'utf8')); } catch (_) {}
  }
  const head = String(ctx.git(['-C', ctx.projectRoot, 'rev-parse', 'HEAD']).stdout || '').trim();
  const artifactAlerts = require('./evidence-builder').collectArtifactAlerts(ctx, {
    feature, goalId, terminal, prNumber,
  });
  const env = {
    ...ctx.env,
    STATUS_NEXT_CONTEXT: feature,
    STATUS_NEXT_GOAL: goalId,
    STATUS_NEXT_GOAL_METADATA: goalIdent && goalIdent.ok && goalIdent.goal ? JSON.stringify(goalIdent.goal) : '',
    STATUS_NEXT_GOAL_SOURCE: goalIdent && goalIdent.ok ? goalIdent.source : 'none',
    STATUS_NEXT_GOAL_LEGACY: goalIdent && goalIdent.legacy_derived ? 'true' : 'false',
    STATUS_NEXT_GOAL_ERROR: goalIdent && !goalIdent.ok ? `${goalIdent.code}: ${goalIdent.message}` : '',
    STATUS_NEXT_TERMINAL: terminal,
    STATUS_NEXT_CAPSULE: capsulePath,
    STATUS_NEXT_ARCHIVE: archivePath,
    STATUS_NEXT_BRANCH: branchName,
    STATUS_NEXT_HAS_DECISIONS: has('01-decisions.md') ? 'true' : 'false',
    STATUS_NEXT_HAS_PRD: has('02-prd.md') ? 'true' : 'false',
    STATUS_NEXT_HAS_STORIES: has('03-stories.md') ? 'true' : 'false',
    STATUS_NEXT_MODE: mode,
    STATUS_NEXT_PRINCIPAL: acceptedBy,
    STATUS_NEXT_CONTRACT_PRESENT: contractPresent ? 'true' : 'false',
    STATUS_NEXT_CONTRACT_FROZEN: contractFrozen ? 'true' : 'false',
    STATUS_NEXT_CONTRACT_SHA: contractSha,
    STATUS_NEXT_GATE_RC: String(gateRc),
    STATUS_NEXT_GATE_OUT: gateOut,
    STATUS_NEXT_HEAD: head,
    STATUS_NEXT_LOOPX_RC: String(loopxRc),
    STATUS_NEXT_LOOPX_OUT: loopxOut,
    STATUS_NEXT_CQ_RC: String(cqRc),
    STATUS_NEXT_CQ_OUT: cqOut,
    STATUS_NEXT_GH_RC: String(ghRc),
    STATUS_NEXT_GH_OUT: ghOut,
    STATUS_NEXT_PR_RC: String(prRc),
    STATUS_NEXT_PR_OUT: prOut,
    STATUS_NEXT_PR_NUMBER: prNumber,
    STATUS_NEXT_PR_HEAD: prHead,
    STATUS_NEXT_FORMAT: format,
    STATUS_NEXT_HAS_EVIDENCE: hasEvidence ? 'true' : 'false',
    STATUS_NEXT_ARTIFACT_ALERTS: JSON.stringify(artifactAlerts),
    STATUS_NEXT_WORKFLOW_ROOT: ctx.workflowRoot,
    STATUS_NEXT_PROJECT_ROOT: ctx.projectRoot,
  };
  const r = ctx.runNodeModule('lib/workflows/status-next.js', [], { env });
  if (r.stdout) ctx.out(r.stdout);
  if (r.stderr) ctx.errt(r.stderr);
  if (savedTmp === undefined) delete ctx.env.LOOPX_TMP_DIR;
  else ctx.env.LOOPX_TMP_DIR = savedTmp;
  try { fs.rmSync(privateDir, { recursive: true, force: true }); } catch (_) {}
  return r.status;
}

/** @param {any[]} prs */
function selectPr(prs) {
  if (!Array.isArray(prs) || prs.length === 0) return null;
  const open = prs.filter((x) => x && x.state === 'OPEN');
  const pool = open.length ? open : prs;
  return [...pool].sort((a, b) => Number(b.number || 0) - Number(a.number || 0))[0];
}

/** @param {any} ctx @param {string[]} argv */
async function cmdIntegrateConfigure(ctx, argv) {
  const seen = new Set();
  const configureArgs = [];
  let execute = false;
  const allowed = new Set(['--base-ref', '--integration-branch', '--source-branch', '--plan-file', '--replace', '--execute']);
  for (let i = 0; i < argv.length; i += 1) {
    const option = argv[i];
    if (!allowed.has(option)) throw new FlowFailure(`[-] [FAIL-CLOSED] integrate configure 未知参数: ${option}`, 2);
    if (seen.has(option)) throw new FlowFailure(`[-] [FAIL-CLOSED] integrate configure 参数重复: ${option}`, 2);
    seen.add(option);
    if (option === '--replace' || option === '--execute') {
      configureArgs.push(option);
      if (option === '--execute') execute = true;
    } else {
      const value = argv[i + 1];
      if (value === undefined || !String(value).trim() || String(value).startsWith('--')) {
        throw new FlowFailure(`[-] [FAIL-CLOSED] integrate configure ${option} 需要非空白值`, 2);
      }
      configureArgs.push(option, value);
      i += 1;
    }
  }
  for (const option of ['--base-ref', '--integration-branch', '--source-branch']) {
    if (!seen.has(option)) throw new FlowFailure(`[-] [FAIL-CLOSED] integrate configure 缺少必填参数: ${option}`, 2);
  }
  if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法配置集成分支。');
  const cap = await ctx.loopx.requireCapabilities('integrate');
  if (!cap.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX 能力探针未通过（integration-branch），integrate configure 已阻断。\n${cap.diagnostic}`);
  const r = ctx.loopxRun(['integration-branch', 'configure', '--repo-path', ctx.projectRoot, ...configureArgs]);
  if (r.stdout) ctx.out(r.stdout);
  if (r.stderr) ctx.errt(r.stderr);
  if (r.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] LoopX 集成分支配置失败，操作已阻断。');
  ctx.out(execute ? '[✓] 集成分支配置已落盘。\n' : '[✓] 集成分支配置预演完成；显式传入 --execute 才会落盘。\n');
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdIntegrate(ctx, argv) {
  if (argv[0] === 'configure') return await cmdIntegrateConfigure(ctx, argv.slice(1));
  let mode = 'sync';
  let execute = false;
  for (const a of argv) {
    if (a === '--execute') execute = true;
    else if (a === '--status') mode = 'status';
  }
  if (!ctx.loopx.available) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 LoopX 原生集成分支预演。${COLOR.nc}`);
  const cap = await ctx.loopx.requireCapabilities('integrate');
  if (!cap.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 能力探针未通过（integration-branch），integrate 命令已阻断。${COLOR.nc}\n${cap.diagnostic}`);
  if (mode === 'status') {
    ctx.out(`${COLOR.blue}==> 正在查询 LoopX 集成分支状态 (base/source/integration heads)...${COLOR.nc}\n`);
    const r = ctx.loopxRun(['integration-branch', 'status', '--repo-path', ctx.projectRoot]);
    if (r.status !== 0) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 集成分支状态查询失败，请核查 integration-branch configure。${COLOR.nc}`);
    if (r.stdout) ctx.out(r.stdout);
    return 0;
  }
  if (execute) {
    ctx.out(`${COLOR.blue}==> 正在执行 LoopX 本地集成合入 (temporary worktree, --execute)...${COLOR.nc}\n`);
    const r = ctx.loopxRun(['integration-branch', 'sync', '--repo-path', ctx.projectRoot, '--execute']);
    if (r.status !== 0) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 本地集成合入失败: 源头未按序合入，操作已阻断。${COLOR.nc}`);
    ctx.out(`${COLOR.green}[✓] 本地预集成已落盘完成。${COLOR.nc}\n`);
  } else {
    ctx.out(`${COLOR.blue}==> 正在预演 LoopX 本地集成 (preview, 不落盘)...${COLOR.nc}\n`);
    const r = ctx.loopxRun(['integration-branch', 'sync', '--repo-path', ctx.projectRoot]);
    if (r.status !== 0) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 本地集成预演失败，操作已阻断。${COLOR.nc}`);
    ctx.out(`${COLOR.yellow}[i] 预演模式未落盘；确认无误后执行: loopx-flow integrate --execute${COLOR.nc}\n`);
  }
  return 0;
}

module.exports = { cmdStatus, cmdStatusNext, cmdIntegrate, cmdIntegrateConfigure, selectPr };
