// @ts-check
'use strict';

/**
 * Gate commands: `approve contract`, `release-approve`, `gate verify`.
 * Human authorization facts are never fabricated here.
 */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { FlowFailure, COLOR } = require('./runtime');
const auth = require('./auth-gate');
const { extractAllowedWriteScopes } = require('../contract-spec');
const { issueIdFromBranch, normalizeIssueGoalId } = require('../feature-identity');

/** @param {any} ctx @param {string} feature @param {{ capture?: boolean, mode?: 'read' | 'write', goalId?: string }} [opts] */
function verifyContractStage(ctx, feature, opts = {}) {
  const out = [];
  const err = [];
  const emit = (s) => { out.push(s); if (!opts.capture) ctx.out(s); };
  const emiterr = (s) => { err.push(s); if (!opts.capture) ctx.errt(s); };
  const file = path.join(ctx.featurePath(feature), '04-contract.md');
  const archived = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
  const target = fs.existsSync(file) ? file : (fs.existsSync(archived) ? archived : '');
  if (!target) {
    emiterr(`${COLOR.red}[-] [GATE FAIL] 未找到契约文件: ${file}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  const text = fs.readFileSync(target, 'utf8');
  if (!/Contract-Status.*FROZEN & APPROVED/.test(text)) {
    emiterr(`${COLOR.red}[-] [GATE FAIL] 阶段 4 契约未冻结或未批准: ${target}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  try { ctx.requireRegistry(); } catch (e) {
    emiterr(`${COLOR.red}${e instanceof Error ? e.message : String(e)}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  const currentSha = ctx.sha256File(target);
  const ident = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: typeof opts.goalId === 'string' ? opts.goalId : '', branch: ctx.branch(), contractText: text, registryPath: ctx.registryPath, projectRoot: ctx.projectRoot || ctx.goalProjectRoot || '', mode: opts.mode === 'read' ? 'read' : 'write' });
  if (!ident.ok) { emiterr(`${COLOR.red}[-] [FAIL-CLOSED] Goal 身份解析失败 (${ident.code}): ${ident.message}${COLOR.nc}`); return { ok: false, code: 1, out: out.join(''), err: err.join('') }; }
  const goalId = ident.goal_id;
  let locked = '';
  let found = false;
  try {
    const reg = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8'));
    const g = (reg.goals || []).find((x) => x && (x.id === goalId || x.goal_id === goalId || x.id === `${feature}-feature` || x.goal_id === `${feature}-feature`));
    if (g) {
      found = true;
      locked = String((g.control_plane && g.control_plane.progress_review && g.control_plane.progress_review.contract_revision)
        || (g.progress_review && g.progress_review.contract_revision) || '');
    }
  } catch (_) {}
  if (!found) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] 目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: ${goalId})！${COLOR.nc}\n💡 为什么阻断？契约标记为 FROZEN & APPROVED，但注册表中未登记对应 Goal，存在虚假审批或状态脱管风险。\n🛠️ 修复指令: 由决策者执行审批以锁定指纹: loopx-flow approve contract ${feature}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  if (!locked) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] 契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION)！${COLOR.nc}\n🛠️ 修复指令: 由决策者执行审批以锁定指纹: loopx-flow approve contract ${feature}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  if (locked !== currentSha) {
    emiterr(`${COLOR.red}[-] [FAIL-CLOSED] 契约已被篡改 (CONTRACT_TAMPERED)! 契约指纹不一致，门禁物理熔断！${COLOR.nc}\n    文件当前 SHA256: ${COLOR.bold}${currentSha}${COLOR.nc}\n    已锁定基线指纹: ${COLOR.bold}${locked}${COLOR.nc}`);
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  try {
    auth.gate1VerifyAuthorization(ctx, feature, currentSha, goalId);
  } catch (e) {
    emiterr(e instanceof Error ? e.message : String(e));
    return { ok: false, code: 1, out: out.join(''), err: err.join('') };
  }
  emit(`${COLOR.green}[✓] [GATE PASS] 阶段 4 契约双重锚定核验通过 (SHA256: ${currentSha})${COLOR.nc}\n`);
  return { ok: true, code: 0, out: out.join(''), err: err.join(''), sha: currentSha };
}

/** @param {any} ctx @param {string} stage @param {string} feature */
function verifyDecisionsStage(ctx, stage, feature) {
  const file = path.join(ctx.featurePath(feature), '01-decisions.md');
  const archived = path.join(ctx.archivedFeaturePath(feature), '01-decisions.md');
  const target = fs.existsSync(file) ? file : (fs.existsSync(archived) ? archived : '');
  if (!target) throw new FlowFailure(`${COLOR.red}[-] [GATE FAIL] 未找到决策文件: ${file}${COLOR.nc}`);
  if (auth.decisionsIsVetoed(target)) {
    throw new FlowFailure(`${COLOR.red}[-] [GATE FAIL] 阶段 1 架构决策含否决/挂起状态，不得视为已批准: ${target}${COLOR.nc}\n${auth.decisionsStatusLines(target).join('\n')}`);
  }
  if (!auth.decisionsIsApproved(target)) {
    throw new FlowFailure(`${COLOR.red}[-] [GATE FAIL] 阶段 1 架构决策未标记 APPROVED: ${target}${COLOR.nc}\n💡 修复指令: 先完成 Gate1 人工授权，再执行 loopx-flow approve contract <feature> 由命令落款；手工改写 'status: APPROVED' 会绕过 gate=1 评论与 user_gate 授权记录（ADR-0025）。`);
  }
  ctx.out(`${COLOR.green}[✓] [GATE PASS] 阶段 1 架构决策签名通过（文本校验；权威授权事实是 gate=1 评论 + user_gate）: ${target}${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
function cmdGate(ctx, argv) {
  const [subaction, stage, feature] = argv;
  if (subaction !== 'verify') throw new FlowFailure(`${COLOR.red}[-] 错误: 目前仅支持 gate verify <stage> <feature>${COLOR.nc}`);
  if (!stage || !feature) throw new FlowFailure(`${COLOR.red}[-] 错误: 请指定阶段与特性名称，例如: loopx-flow gate verify contract user-auth${COLOR.nc}`);
  if (stage === 'decisions') return verifyDecisionsStage(ctx, stage, feature);
  if (stage === 'contract') {
    const r = verifyContractStage(ctx, feature, { mode: 'read' });
    return r.code;
  }
  throw new FlowFailure(`${COLOR.red}[-] 未知守卫阶段: ${stage} (可选: decisions, contract)${COLOR.nc}`);
}

/** @param {any} ctx @param {string} feature @param {string} mode */
function authorizationCommentTemplate(ctx, feature, mode, contractSha, specCommit) {
  const epochField = auth.authEpoch(ctx) ? `;authorization_mode_epoch=${auth.authEpoch(ctx)}` : '';
  if (mode === 'single_owner') {
    const by = auth.authAcceptedBy(ctx);
    return [
      `<!-- loopx-flow:gate1-authorization:${feature}@${contractSha} -->`,
      `gate=1;mode=single_owner;contract_sha=${contractSha};spec_commit=${specCommit};approver=${by}${epochField}`,
    ].join('\n');
  }
  return [
    `<!-- loopx-flow:gate1-authorization:${feature}@${contractSha} -->`,
    `gate=1;mode=independent;contract_sha=${contractSha};spec_commit=${specCommit};approver=<第二 GitHub 账号 login>${epochField}`,
  ].join('\n');
}

/** @param {any} ctx @param {string[]} argv */
async function cmdApprove(ctx, argv) {
  let target = ''; let feature = ''; let yes = false; let prepare = false; let interactive = false;
  const positional = [];
  for (const a of argv) {
    if (a === '--yes') yes = true;
    else if (a === '--prepare') prepare = true;
    else if (a === '--interactive') interactive = true;
    else if (!a.startsWith('-')) positional.push(a);
  }
  target = positional[0] || '';
  feature = positional[1] || '';
  if (target !== 'contract') throw new FlowFailure('[-] 错误: 目前仅支持 approve contract，例如: loopx-flow approve contract user-auth');
  if (!feature) feature = ctx.featureFromBranch();
  if (!feature) throw new FlowFailure('[-] 错误: 请指定特性名称，例如: loopx-flow approve contract user-auth');
  const contractFile = path.join(ctx.featurePath(feature), '04-contract.md');
  const decisionFile = path.join(ctx.featurePath(feature), '01-decisions.md');
  const indexFile = path.join(ctx.featurePath(feature), '00-INDEX.md');
  if (!fs.existsSync(contractFile)) throw new FlowFailure(`[-] 未找到契约文件: ${contractFile}`);
  if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 未检测到 loopx CLI，禁止写批准标记。');
  auth.requireAuthConfig(ctx);
  const mode = auth.authMode(ctx);
  if (!mode) throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取 authorization_mode');
  if (!fs.existsSync(decisionFile)) throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到 01-decisions.md: ${decisionFile}`);
  if (!auth.decisionsHasContent(decisionFile)) throw new FlowFailure(`[-] [FAIL-CLOSED] 01-decisions 没有可审阅正文（仅空白/标题）: ${decisionFile}\n    修复指令: 先写下本胶囊的实现取舍与关联 ADR，再重跑 approve。`);
  if (auth.decisionsIsVetoed(decisionFile)) {
    const lines = auth.decisionsStatusLines(decisionFile);
    throw new FlowFailure(`[-] [FAIL-CLOSED] 01-decisions 含否决/挂起状态，不得进入 Gate1 批准: ${decisionFile}\n${lines.join('\n')}\n    修复指令: 先由人类改回 PROPOSED 并写明原因，再重跑 approve（ADR-0025）。`);
  }
  const spec = auth.gate1SpecComplete(ctx, feature);
  if (!spec.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 规格不完整: 04-contract 需含 AC/Scope/Verification Plan/依赖顺序/REQ或ADR，且每个 story id 在 AC 矩阵中有一行\n${(spec.errors || []).join('\n')}`);
  if (yes) throw new FlowFailure('[-] [FAIL-CLOSED] 不支持 --yes：授权必须来自 accepted_by 的 GitHub 评论或 --interactive TTY');
  if (interactive && !ctx.isTTY) throw new FlowFailure('[-] [FAIL-CLOSED] --interactive 需要 TTY 交互确认');

  const temp = path.join(ctx.tmpDir, `contract-${process.pid}-${Date.now()}.tmp`);
  fs.mkdirSync(ctx.tmpDir, { recursive: true });
  auth.freezeContract(contractFile, temp);
  const contractSha = ctx.sha256File(temp);
  const dirty = String(ctx.git(['status', '--porcelain', '--untracked-files=no']).stdout || '').trim();
  if (dirty) { fs.rmSync(temp, { force: true }); throw new FlowFailure('[-] [FAIL-CLOSED] 工作区不干净，Spec-Commit 无法确定；请先提交'); }
  const specCommit = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();

  if (prepare) {
    fs.rmSync(temp, { force: true });
    ctx.out('[i] Gate1 准备完成（未写入任何批准标记）\n');
    ctx.out(`    feature      : ${feature}\n    contract_sha : ${contractSha}\n    spec_commit  : ${specCommit}\n`);
    if (mode === 'single_owner') {
      const by = auth.authAcceptedBy(ctx);
      ctx.out(`    approver     : ${by}\n\n请在 PR 上以 ${by} 身份粘贴以下评论，然后重跑 loopx-flow approve contract ${feature}：\n\n`);
    } else {
      ctx.out('\n请由【另一个 GitHub 账号】在 PR 上粘贴以下评论（approver 必须替换为该账号 login），\n然后由执行者重跑 loopx-flow approve contract ' + feature + '：\n\n');
    }
    ctx.out(authorizationCommentTemplate(ctx, feature, mode, contractSha, specCommit) + '\n');
    return 0;
  }

  auth.gate1PublicationPreflight(ctx, feature);

  let principal = '';
  if (mode === 'single_owner') {
    const acceptedBy = auth.authAcceptedBy(ctx);
    if (interactive) {
      const executor = auth.ghLogin(ctx);
      if (!executor) { fs.rmSync(temp, { force: true }); throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取 gh api user login'); }
      if (executor !== acceptedBy) { fs.rmSync(temp, { force: true }); throw new FlowFailure(`[-] [FAIL-CLOSED] 当前 gh login (${executor}) 与 accepted_by (${acceptedBy}) 不一致`); }
      principal = executor;
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const reply = await new Promise((resolve) => rl.question(`确认以 single_owner (${principal}) 签署 Gate1 契约授权 [${feature}]? 请输入 yes 继续: `, resolve));
      rl.close();
      if (!['yes', 'y', 'YES'].includes(String(reply).trim())) { fs.rmSync(temp, { force: true }); throw new FlowFailure('[-] [FAIL-CLOSED] Gate1 授权已取消（需输入 yes 确认）。'); }
    } else {
      principal = auth.findGate1SingleOwnerComment(ctx, feature, contractSha, specCommit, acceptedBy);
      if (!principal) {
        fs.rmSync(temp, { force: true });
        throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到 single_owner 的 GitHub gate=1 授权评论：作者必须是 accepted_by=${acceptedBy}，且 contract_sha/spec_commit 与当前一致。\n🧭 下一步: 运行 loopx-flow approve contract ${feature} --prepare，把输出评论粘贴到 PR，然后重跑本命令。\n🧭 如确实要走本机 TTY 确认：追加 --interactive。`);
      }
    }
  } else {
    const executor = auth.ghLogin(ctx);
    if (!executor) throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取 gh api user login');
    principal = auth.findGate1IndependentComment(ctx, feature, contractSha, executor, specCommit);
    if (!principal) throw new FlowFailure('[-] [FAIL-CLOSED] independent 缺少有效的第二 GitHub 账号 gate=1 评论（评论 contract_sha 必须等于最终锁定字节的 SHA）');
  }

  const timestamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const operator = principal || ctx.env.USER || '';
  ctx.out(`    契约 SHA256 指纹: ${contractSha} (mode=${mode}, principal=${principal})\n`);
  const ident = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, branch: ctx.branch(), contractText: fs.readFileSync(temp, 'utf8'), registryPath: ctx.registryPath, projectRoot: ctx.projectRoot || ctx.goalProjectRoot || '', mode: 'write' });
  if (!ident.ok) { fs.rmSync(temp, { force: true }); throw new FlowFailure(`[-] [FAIL-CLOSED] Goal 身份解析失败 (${ident.code}): ${ident.message}`); }
  const goalId = ident.goal_id;
  const scopes = extractAllowedWriteScopes(fs.readFileSync(temp, 'utf8')).scopes || [];
  const configureArgs = ['configure-goal', '--goal-id', goalId, '--progress-review-contract-revision', contractSha];
  for (const s of scopes) configureArgs.push('--write-scope', s);
  if (scopes.length) configureArgs.push('--replace-write-scope');
  configureArgs.push('--execute');
  const cfg = ctx.loopxRun(configureArgs);
  if (cfg.status !== 0) {
    fs.rmSync(temp, { force: true });
    throw new FlowFailure(`[-] [FAIL-CLOSED] 契约 SHA256 物理锁定失败: ${cfg.stdout}${cfg.stderr}`);
  }
  const agent = ctx.env.LOOPX_AGENT_ID || 'loopx-flow-agent';
  registerAgent(ctx, goalId, agent);
  const epoch = auth.authEpoch(ctx);
  const epochField = epoch ? `;authorization_mode_epoch=${epoch}` : '';
  const evidence = mode === 'single_owner'
    ? `authorization_mode=single_owner;contract_sha=${contractSha};spec_commit=${specCommit};feature=${feature};principal=${principal};risk_acceptance=${auth.authAcceptedBy(ctx)}@${auth.authAcceptedAt(ctx)}${epochField}`
    : `authorization_mode=independent;contract_sha=${contractSha};spec_commit=${specCommit};feature=${feature};principal=${principal}${epochField}`;
  try {
    require('./todo-helpers').completeGate1(ctx, { goalId, feature, agent, contractSha, evidence });
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
  fs.renameSync(temp, contractFile);
  if (fs.existsSync(decisionFile)) auth.stampDecisions(decisionFile, operator, timestamp);
  if (fs.existsSync(indexFile)) auth.stampIndex(indexFile);
  const sync = ctx.loopxRun(['sync-global', '--goal-id', goalId]);
  if (sync.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] 契约已锁定成功，但 sync-global 失败（已锁定、未同步）');
  require('./evidence-builder').safeProjectEvidence(ctx, { feature, goalId, autoPr: false });
  ctx.out('[✓] 断点 1 方案与规格审批通过；契约已锁定。\n');
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
async function cmdReleaseApprove(ctx, argv) {
  const pr = argv.find((a) => /^\d+$/.test(a)) || '';
  const yes = argv.includes('--yes');
  const prepare = argv.includes('--prepare');
  const interactive = argv.includes('--interactive');
  if (!pr) throw new FlowFailure('[-] 错误: 请指定 PR 编号，例如: loopx-flow release-approve 12');
  auth.requireAuthConfig(ctx);
  const mode = auth.authMode(ctx);
  if (yes) throw new FlowFailure('[-] [FAIL-CLOSED] 不支持 --yes：授权必须来自 accepted_by 的 GitHub 评论或 --interactive TTY');
  if (mode !== 'single_owner') {
    if (!prepare) throw new FlowFailure('[-] [FAIL-CLOSED] release-approve 只用于 single_owner；independent 模式的合入授权走 GitHub Approve。');
    const snap = ctx.gh.getPrSnapshot(pr);
    if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的 head。`);
    const marker = auth.markerFromBody(snap.pr.body, 'impact');
    if (marker && String(marker.contract_impact || 'none') === 'changed' && ((snap.pr.files || []).length === 0 || snap.pr.files_read_failed)) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的正文/变更文件，无法确认 ADR 接受行。`);
    }
    const lines = releaseAdrAcceptLines(ctx, pr);
    if (!lines) { ctx.out('[i] 本 PR 未新增/修改需要 Owner 接受的 ADR：independent 模式下没有 adr-accepted 行。\n'); return 0; }
    const approver = auth.modeAApprover(ctx, pr, snap.pr.headRefOid);
    ctx.out('[i] independent 模式：Gate2 合入授权由非作者 formal review 覆盖，不产出 gate=2 评论。\n    本 PR 新增/修改了 ADR，仍需该 approver 的授权评论：\n\n');
    const epoch = auth.authEpoch(ctx);
    ctx.out(`请在 PR #${pr} 上以 ${approver || '<Mode A approver>'} 身份粘贴以下评论（head 必须等于当前 head）：\n\n${lines}\nhead=${snap.pr.headRefOid}\n${epoch ? `authorization_mode_epoch=${epoch}\n` : ''}`);
    return 0;
  }
  const principal = auth.ghLogin(ctx);
  const acceptedBy = auth.authAcceptedBy(ctx);
  if (!principal) throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取 gh api user login');
  if (!acceptedBy) throw new FlowFailure('[-] [FAIL-CLOSED] 缺少 single_owner risk acceptance');
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr}`);
  if (snap.pr.isDraft) throw new FlowFailure(`[-] [FAIL-CLOSED] PR #${pr} 仍为 Draft：先 pr ready，再签发 release-approve。`);
  let feature = '';
  try { feature = resolvePrFeature(ctx, pr, snap.pr.headRefName); } catch (e) { throw e; }
  let contractSha = 'none';
  if (feature) {
    contractSha = auth.contractShaFor(ctx, feature);
    if (!contractSha) throw new FlowFailure(`[-] [FAIL-CLOSED] 缺少 feature ${feature} 的 04-contract.md`);
  } else {
    ctx.errt('[WARN] Issue Goal / 非 feature PR 不绑定 Feature 契约：Gate2 评论 contract_sha=none。');
  }
  const adrLines = releaseAdrAcceptLines(ctx, pr);
  if (prepare) {
    ctx.out('[i] Gate2 准备完成（未写入任何授权评论）\n');
    ctx.out(`    pr           : #${pr}\n    head         : ${snap.pr.headRefOid}\n    contract_sha : ${contractSha}\n    principal    : ${acceptedBy}\n`);
    if (adrLines) ctx.out(`    adr          : ${adrLines.split('\n').map((l) => l.replace(/^adr-accepted:\s*/, '')).join(',')}\n`);
    ctx.out(`\n请在 PR #${pr} 上以 ${acceptedBy} 身份粘贴以下评论，然后重跑 loopx-flow merge ${pr}：\n\n`);
    ctx.out(`<!-- loopx-flow:release-authorization:${pr}@${snap.pr.headRefOid} -->\ngate=2;mode=single_owner;head=${snap.pr.headRefOid};contract_sha=${contractSha};principal=${acceptedBy};risk_acceptance=${auth.authRisk(ctx)}${auth.authEpoch(ctx) ? `;authorization_mode_epoch=${auth.authEpoch(ctx)}` : ''}\n`);
    if (adrLines) ctx.out(adrLines + '\n');
    return 0;
  }
  if (auth.releaseAuthorizationOk(ctx, pr, snap.pr.headRefOid, contractSha)) {
    require('./todo-helpers').syncGate2UserGate(ctx, { feature, contractSha, pr, head: snap.pr.headRefOid, principal: acceptedBy }, auth);
    ctx.out(`[✓] 已检测到 Gate2 GitHub 授权评论（author=${acceptedBy}, head=${snap.pr.headRefOid}）\n`);
    return 0;
  }
  if (!interactive) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到 accepted_by=${acceptedBy} 的 Gate2 GitHub 授权评论（head 与 contract_sha 必须与当前一致）。\n🧭 下一步: 运行 loopx-flow release-approve ${pr} --prepare，把输出评论粘贴到 PR，然后重跑 loopx-flow merge ${pr}。\n🧭 如确实要走本机 TTY 确认：追加 --interactive。`);
  }
  if (principal !== acceptedBy) throw new FlowFailure(`[-] [FAIL-CLOSED] principal (${principal}) != accepted_by (${acceptedBy})`);
  if (!ctx.isTTY) throw new FlowFailure('[-] [FAIL-CLOSED] --interactive 需要 TTY 交互确认');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const reply = await new Promise((resolve) => rl.question(`确认以 single_owner (${principal}) 签发 Gate2 发布授权 PR #${pr}? 请输入 yes 继续: `, resolve));
  rl.close();
  if (!['yes', 'y', 'YES'].includes(String(reply).trim())) throw new FlowFailure('[-] [FAIL-CLOSED] Gate2 发布授权已取消（需输入 yes 确认）。');
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  let body = `<!-- loopx-flow:release-authorization:${pr}@${snap.pr.headRefOid} -->\ngate=2;mode=single_owner;head=${snap.pr.headRefOid};contract_sha=${contractSha};principal=${principal};approved_at=${timestamp};risk_acceptance=${auth.authRisk(ctx)}${auth.authEpoch(ctx) ? `;authorization_mode_epoch=${auth.authEpoch(ctx)}` : ''}`;
  if (adrLines) body += `\n${adrLines}`;
  const c = ctx.gh.commentPr(pr, body);
  if (!c.ok) throw new FlowFailure('[-] [FAIL-CLOSED] 写入 release-authorization 评论失败');
  require('./todo-helpers').syncGate2UserGate(ctx, { feature, contractSha, pr, head: snap.pr.headRefOid, principal }, auth);
  ctx.out(`[✓] Mode B 发布授权已记录到 PR #${pr} @ ${snap.pr.headRefOid} (principal=${principal})\n`);
  return 0;
}

/** @param {any} ctx @returns {string} */
function projectRegistryPath(ctx) {
  if (ctx && ctx.registryPath) return String(ctx.registryPath);
  const root = ctx && (ctx.projectRoot || ctx.goalProjectRoot) ? String(ctx.projectRoot || ctx.goalProjectRoot) : '';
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
function resolvePrFeature(ctx, pr, headRef) {
  const branchIssue = issueIdFromBranch(headRef);
  const parsed = require('../feature-identity').parseBranchIdentity(headRef || '');
  const branchFeature = branchIssue ? '' : (parsed.kind === 'feature' ? parsed.feature : (typeof ctx.featureFromBranch === 'function' ? ctx.featureFromBranch(headRef) : ''));
  let feature = branchFeature;
  const snap = ctx.gh && typeof ctx.gh.getPrSnapshot === 'function' ? ctx.gh.getPrSnapshot(pr) : null;
  if (snap && snap.ok && snap.pr) {
    const marker = featureMetaForIssueBranch(branchIssue, auth.markerFromBody(snap.pr.body, 'meta'));
    if (marker) {
      const markerFeature = typeof marker.feature === 'string' ? marker.feature.trim() : '';
      const identity = require('../feature-identity').resolveFeatureIdentity({ cliFeature: branchFeature, prMeta: marker, branch: headRef, registryPath: (branchFeature || markerFeature) ? projectRegistryPath(ctx) : '', projectRoot: ctx.projectRoot || ctx.goalProjectRoot || '' });
      if (!identity.ok) {
        if (branchFeature || markerFeature || identity.code === 'META_IDENTITY_CONFLICT' || identity.code === 'GOAL_BINDING_CONFLICT') throw new FlowFailure(`[-] [FAIL-CLOSED] ${identity.code}: ${identity.message}`);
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

/** @param {any} ctx @param {string|number} pr */
function releaseAdrAcceptLines(ctx, pr) {
  const snap = ctx.gh.getPrSnapshot(pr);
  if (!snap.ok || !snap.pr) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr}，无法确认 ADR 接受行。`);
  const marker = auth.markerFromBody(snap.pr.body, 'impact');
  const declaredMode = Boolean(marker) && String(marker.contract_impact || 'none') === 'changed';
  const files = new Set((snap.pr.files || []).map((f) => String(f.path || '')));
  const touched = adrPathsInDiff(files);
  if (declaredMode) {
    // 既有路径保持不变：contract_impact=changed 时按标记声明的 ADR + diff 联合。
    if (snap.pr.files_read_failed || files.size === 0) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的正文/变更文件，无法确认 ADR 接受行。`);
    const declared = Array.isArray(marker.adrs) ? marker.adrs.map(String) : [];
    return [...new Set([...declared, ...touched])].filter((a) => files.has(a)).map((a) => `adr-accepted: ${a}`).join('\n');
  }
  // Issue #163：不依赖 loopx-impact，与 scripts/docs-static-check.js 口径对齐——
  // 本 PR diff 中变更、且在 head 上状态为 Accepted 的 ADR 都要求 Owner 授权行。
  // P2：区分「确实没有 ADR 变更」与「读不到」；后者必须 fail-closed，不能静默 exit 0。
  if (snap.pr.files_read_failed || !Array.isArray(snap.pr.files)) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的变更文件，无法确认是否需要 adr-accepted 行（禁止把「读不到」当成「无 ADR 变更」）。`);
  }
  const head = String(snap.pr.headRefOid || '');
  if (!head) throw new FlowFailure(`[-] [FAIL-CLOSED] 无法读取 PR #${pr} 的 head commit，无法核对 ADR 状态。`);
  const accepted = [];
  for (const file of touched) {
    const status = adrStatusAtHead(ctx, file, head);
    if (status.state === 'error') {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 无法在 PR #${pr} 的 head(${head}) 上读取 ${file}${status.error ? `：${status.error}` : ''}。请修复 gh/git 访问后重跑；禁止把「读不到」当成「无 ADR 变更」。`);
    }
    if (status.state === 'absent') {
      // P3-4：删除/重命名移出 docs/adr/ 的 ADR 在 head 上不可读，这不是读取故障，
      // 但也不能静默当作「没有契约变更」——显式告警交给人判断。
      ctx.errt(`[WARN] ${file} 在 PR #${pr} 的 head 上不存在（删除或重命名移出 docs/adr/）：不生成 adr-accepted 行；如该删除属于契约变更，请人工确认 Owner 授权。\n`);
      continue;
    }
    if (status.state === 'accepted') accepted.push(file);
  }
  return accepted.map((a) => `adr-accepted: ${a}`).join('\n');
}

/** @param {Set<string>} files @returns {string[]} */
function adrPathsInDiff(files) {
  return [...files].filter((f) => /^docs\/adr\/.+\.md$/i.test(f) && !/^docs\/adr\/(README|index)\.md$/i.test(f));
}

/**
 * 与 scripts/docs-static-check.js 的 ADR 状态解析完全一致：读被审 head 的内容，不读工作树。
 * 区分三种结果：accepted / 其他状态 / head 上不存在（404）；其余读取失败一律交由调用方 fail-closed。
 * @param {any} ctx @param {string} file @param {string} head
 * @returns {{ state: 'accepted'|'other'|'absent'|'error', error?: string }}
 */
function adrStatusAtHead(ctx, file, head) {
  const r = ctx.gh.getFileContent(file, head);
  if (!r || !r.ok) {
    const error = String((r && r.error) || '').trim();
    // 只有明确的 404 才是「head 上不存在」；网络/认证/超时等瞬时故障必须 fail-closed。
    if (/\b404\b|not found/i.test(error)) return { state: 'absent', error };
    return { state: 'error', error };
  }
  const m = String(r.content || '').match(/^\s*-\s*\*\*状态\*\*\s*[:：]\s*([^\s（(，,]+)/m);
  if (!m) return { state: 'other' };
  return { state: m[1].replace(/[，,。].*$/, '').trim() === 'Accepted' ? 'accepted' : 'other' };
}


/** @param {any} ctx @param {string} goalId @param {string} agent */
function registerAgent(ctx, goalId, agent) {
  const reg = ctx.loopxRun(['register-agent', '--goal-id', goalId, '--agent-id', agent, '--execute']);
  const output = `${reg.stdout}${reg.stderr}`;
  const idempotent = /already|exist|duplicate|idempot|已注册|已存在|重复/i.test(output);
  if (reg.status !== 0 && !idempotent) {
    ctx.errt(`${COLOR.yellow}[WARN] register-agent 失败（非幂等冲突，继续审批但需人工核查）: ${output}${COLOR.nc}`);
  }
  return { ok: reg.status === 0, idempotent, output };
}

module.exports = { cmdApprove, registerAgent, cmdReleaseApprove, cmdGate, verifyContractStage, verifyDecisionsStage, resolvePrFeature, releaseAdrAcceptLines };
