// @ts-check
'use strict';

/**
 * `loopx-flow check`: four hard gates + quality ingestion + strict receipt.
 */
const fs = require('node:fs');
const path = require('node:path');
const { FlowFailure, COLOR, isolatedGateEnv } = require('./runtime');
const auth = require('./auth-gate');
const { verifyContractStage } = require('./approve');
const { readValidGateReceipt, gateReceiptPath } = require('./gate-cache');
const { discoverBaseRef } = require('../paths');
const { checkScopeGuard } = require('./todo');

/** @param {any} ctx @param {string[]} argv */
async function cmdCheck(ctx, argv) {
  let withOcr = false;
  let feature = '';
  let goalId = '';
  let sliceId = '';
  let sliceWriteScopes = ctx.env.LOOPX_SLICE_WRITE_SCOPES || '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--with-ocr') withOcr = true;
    else if (a === '--goal-id') goalId = argv[++i] || '';
    else if (a === '--slice') {
      sliceId = argv[++i] || '';
      if (!sliceId || sliceId.startsWith('-')) throw new FlowFailure('[-] [FAIL-CLOSED] --slice 需要非空切片标识。', 2);
    } else if (a === '--write-scope') {
      const ws = argv[++i] || '';
      if (!ws || ws.startsWith('-')) throw new FlowFailure('[-] [FAIL-CLOSED] --write-scope 需要非空路径/glob 取值。', 2);
      sliceWriteScopes = sliceWriteScopes ? `${sliceWriteScopes},${ws}` : ws;
    } else if (!a.startsWith('-') && !feature) feature = a;
  }
  const branch = ctx.branch();
  if (!feature) feature = ctx.featureFromBranch(branch);
  if (!sliceId && feature) sliceId = ctx.sliceFromBranch(branch);
  if (!feature && !goalId) {
    const m = branch.match(/^fix\/issue-([0-9]+)/);
    if (m) { goalId = `issue-${m[1]}-goal`; ctx.out(`    ${COLOR.blue}[i] 从修复分支 ${branch} 推断 Issue Goal: ${goalId}${COLOR.nc}\n`); }
  }
  if (!feature && !goalId) {
    throw new FlowFailure('[-] [FAIL-CLOSED] check 无法解析 Goal 身份：既不在 feature/<name> 或 fix/issue-<id> 分支，也没有显式 feature 或 --goal-id。\n💡 为什么阻断？没有 Goal 就无法核验 change-quality 严格收据，不能进入交付。\n🛠️ 修复指令: 检出 feature/<name> / fix/issue-<id> 分支，或执行: loopx-flow check --goal-id <goal-id>');
  }
  if (withOcr && !feature) throw new FlowFailure('[-] [FAIL-CLOSED] --with-ocr 只适用于 Feature 胶囊（OCR 证据需回写 05-evidence）；Issue 修复不写 05-evidence。');
  const resolvedGoal = goalId || `${feature}-goal`;

  const dirty = ctx.git(['-C', ctx.projectRoot, 'status', '--porcelain', '--', '.', ':(exclude).loopx']);
  if (dirty.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取工作区状态（git status 失败），check 必须能证明工作区干净。');
  if (dirty.stdout.trim()) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 工作区不干净：check 会把凭据绑定到已提交 HEAD，未提交改动无法被证据覆盖。\n${dirty.stdout.trim().split('\n').slice(0, 20).join('\n')}\n🛠️ 修复指令: 先提交（git add -A && git commit）或暂存（git stash）改动，再重跑 loopx-flow check。`);
  }
  let baseRef;
  try { baseRef = discoverBaseRef(ctx.projectRoot); } catch (e) {
    throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析远程默认基线：origin/HEAD / origin/main / origin/master 均不存在。\n🛠️ 修复指令: git fetch origin && git remote set-head origin -a');
  }
  if (feature) checkScopeGuard(ctx, feature, baseRef, sliceWriteScopes);
  preflightCqQualification(ctx, resolvedGoal, 'check');
  ctx.out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}        执行本地四大硬门禁与代码质量一体化自检                          ${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  if (feature) {
    const contract = path.join(ctx.featurePath(feature), '04-contract.md');
    const archived = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
    if (fs.existsSync(contract) || fs.existsSync(archived)) {
      ctx.out(`${COLOR.bold}[0/3] 先验证冻结节契约 (gate verify contract)...${COLOR.nc}\n`);
      const gate = verifyContractStage(ctx, feature);
      if (!gate.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 契约门禁未通过，禁止进入 check。${COLOR.nc}`);
    }
  }
  ctx.out(`${COLOR.bold}[1/3] 正在运行本地四大硬门禁 (Typecheck, Lint, Build, Test)...${COLOR.nc}\n`);
  const runDir = ctx.runDir('check');
  const gateResultsFile = path.join(runDir, 'gate-results.json');
  let gateFailed = false;
  const stateDir = path.join(ctx.projectRoot, '.loopx', 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const gateScope = feature || resolvedGoal;
  const scopeFile = gateScope ? gateReceiptPath(ctx.projectRoot, gateScope) : '';
  const cache = readValidGateReceipt(ctx.projectRoot, gateScope);
  if (cache.hit) {
    ctx.out(`    ${COLOR.green}[✓] 命中同 HEAD + tree_oid 干净树门禁收据，跳过重复四门禁执行。${COLOR.nc}\n`);
    fs.copyFileSync(gateReceiptPath(ctx.projectRoot), gateResultsFile);
  } else {
    const results = { schema_version: 'loopx_flow_gate_results_v0', gates: [] };
    fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
    for (const gate of ['typecheck', 'lint', 'build', 'test']) {
      if (gateFailed) {
        results.gates.push({ name: gate, command: `npm run ${gate}`, exit_code: null, status: 'not_run' });
        fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
        continue;
      }
      const res = require('node:child_process').spawnSync('npm', ['run', gate], {
        cwd: ctx.projectRoot,
        env: isolatedGateEnv(ctx.env),
        encoding: 'utf8',
        timeout: 30 * 60 * 1000,
        maxBuffer: 128 * 1024 * 1024,
      });
      const code = res.status ?? 1;
      const status = code === 0 ? 'passed' : 'failed';
      if (res.stdout) ctx.out(res.stdout);
      if (res.stderr) ctx.errt(res.stderr);
      results.gates = results.gates.filter((g) => g.name !== gate);
      results.gates.push({ name: gate, command: `npm run ${gate}`, exit_code: code, status });
      fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
      if (code !== 0) gateFailed = true;
    }
    results.head = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
    const tree = String(ctx.git(['rev-parse', 'HEAD^{tree}']).stdout || '').trim();
    if (tree) results.tree_oid = tree;
    fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
    fs.writeFileSync(gateReceiptPath(ctx.projectRoot), JSON.stringify(results, null, 2));
    if (scopeFile) fs.writeFileSync(scopeFile, JSON.stringify(results, null, 2));
  }
  if (gateFailed) {
    if (feature) ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 四大硬门禁未全绿；仍会写 05-evidence 的 failed/not_run 实测，但禁止进入交付。${COLOR.nc}`);
    else ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 四大硬门禁未全绿；Issue 路径不写 05-evidence，禁止进入交付。${COLOR.nc}`);
    ctx.errt(`    四门禁实测结果文件: ${gateResultsFile}`);
  } else {
    ctx.out(`    ${COLOR.green}[✓] 四大硬门禁 100% 全绿通过！${COLOR.nc}\n`);
  }
  ctx.out(`\n${COLOR.bold}[2/3] 正在执行代码级审查与质量适配映射...${COLOR.nc}\n`);
  if (withOcr && !gateFailed) {
    ctx.out('    检测到启用阿里 OCR 选配项，调用技能内自闭环脚本...\n');
    if (runOcrStep(ctx, baseRef, feature, gateResultsFile) !== 0) gateFailed = true;
  } else {
    ctx.out('    调用默认语义契约审查并送入 LoopX Quality 适配器...\n');
    const qArgs = [];
    if (feature) qArgs.push('--feature', feature);
    if (sliceId) qArgs.push('--slice', sliceId);
    qArgs.push('--goal-id', resolvedGoal, '--base-ref', baseRef, '--gate-results', gateResultsFile);
    const r = ctx.runNodeModule('lib/workflows/quality-ingest.js', qArgs);
    if (r.stdout) ctx.out(r.stdout);
    if (r.stderr) ctx.errt(r.stderr);
    if (r.status !== 0) gateFailed = true;
  }
  if (gateFailed) throw new FlowFailure(`[-] [FAIL-CLOSED] ${feature ? '四大硬门禁未全绿；已写 05-evidence 实测状态，交付阻断。' : '四门禁未全绿；Issue 路径不写 05-evidence，交付阻断。'}`);
  ctx.out(`\n${COLOR.bold}[3/3] 正在核验 LoopX change-quality 严格收据凭据 (Fail-Closed)...${COLOR.nc}\n`);
  if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 严格收据核验失败: 未检测到 loopx CLI，禁止进入交付阶段。');
  const cq = ctx.readLoopxJson('change-quality.verify', ['change-quality', 'verify', '--goal-id', resolvedGoal, '--repo-path', ctx.projectRoot, '--base-ref', baseRef, '--format', 'json']);
  const cqOk = cq.status === 0 && cq.payload && cq.payload.ok === true;
  if (!cqOk) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX change-quality 收据核验未通过 (ok=false)，禁止进入交付阶段。\n    verify 退出码: ${cq.status}；载荷: ${(cq.raw || '').slice(0, 300)}`);
  ctx.out(`    ${COLOR.green}[✓] 严格收据核验通过 (ok=true)。${COLOR.nc}\n`);
  ctx.out(`${COLOR.green}======================================================================${COLOR.nc}\n`);
  ctx.out(`${COLOR.green}[✓] 本地门禁、代码审查与质量收据 100% 通过！${COLOR.nc}\n`);
  if (feature && fs.existsSync(ctx.featurePath(feature))) {
    if (sliceId && sliceId !== 'full' && sliceId !== 'spec') ctx.out(`${COLOR.green}    切片凭据已隔离写入: specs/features/${feature}/evidence/${sliceId}.md${COLOR.nc}\n`);
    else ctx.out(`${COLOR.green}    凭据已同步写入: specs/features/${feature}/05-evidence.md${COLOR.nc}\n`);
  } else {
    ctx.out(`${COLOR.green}    严格收据已记录到 Goal: ${resolvedGoal} (无 feature 胶囊，未写 05-evidence)${COLOR.nc}\n`);
  }
  ctx.out(`${COLOR.green}======================================================================${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string} goalId @param {'check'|'doctor'} mode */
function preflightCqQualification(ctx, goalId, mode = 'check') {
  if (!goalId || !ctx.loopx.available) return 0;
  let baseRef = '';
  try { baseRef = discoverBaseRef(ctx.projectRoot); } catch (_) { baseRef = 'origin/main'; }
  const r = ctx.readLoopxJson('change-quality.prepare', ['change-quality', 'prepare', '--goal-id', goalId, '--repo-path', ctx.projectRoot, '--base-ref', baseRef, '--format', 'json']);
  if (r.diagnostic) ctx.errt(r.diagnostic);
  let verdict = 'UNKNOWN';
  if (r.status === 0 && r.payload) {
    if (r.payload.ok === false) verdict = 'UNKNOWN';
    else if (r.payload.status === 'disabled' || (r.payload.policy && r.payload.policy.enabled === false)) verdict = 'DISABLED';
    else verdict = 'OK';
  }
  if (verdict === 'DISABLED') {
    const msg = `${COLOR.red}[-] [FAIL-CLOSED] Goal '${goalId}' 未启用 change-quality 资格，无法生成质量收据。${COLOR.nc}\n[-] 为什么阻断？资格未启用时 loopx change-quality record 会以 "qualification is disabled for this goal" 拒绝。\n💡 原因：Goal 的 control_plane.change_quality_qualification.enabled 未打开，收据无法写入。\n🛠️ 修复指令: loopx configure-goal --goal-id ${goalId} --change-quality-enabled --execute`;
    ctx.errt(msg);
    if (mode === 'check') throw new FlowFailure(msg);
    return 1;
  }
  if (verdict === 'UNKNOWN') {
    const msg = `${COLOR.red}[-] [FAIL-CLOSED] 无法判定 Goal '${goalId}' 的 change-quality 资格（prepare 非零退出或返回 ok=false），禁止放行。${COLOR.nc}\n[-] 为什么阻断？资格状态 UNKNOWN 时生成的质量收据不可信；check 不得空跑四大门禁后进入交付。\n    prepare 退出码: ${r.status}；prepare 输出: ${String(r.raw || r.stderr || '').slice(0, 400)}\n🛠️ 修复指令: 确认 Goal 已注册并启用资格: loopx configure-goal --goal-id ${goalId} --change-quality-enabled --execute\n🛠️ 诊断指令: loopx change-quality prepare --goal-id ${goalId} --base-ref ${baseRef} --format json`;
    ctx.errt(msg);
    if (mode === 'check') throw new FlowFailure(msg);
    return 1;
  }
  return 0;
}

/** @param {any} ctx @param {string} baseRef @param {string} feature @param {string} gateResultsFile */
function runOcrStep(ctx, baseRef, feature, gateResultsFile) {
  const r = ctx.runShellModule('skills/open-code-review/tools/run-ocr.sh', [baseRef, feature, gateResultsFile]);
  if (r.stdout) ctx.out(r.stdout);
  if (r.stderr) ctx.errt(r.stderr);
  return r.status;
}

module.exports = { cmdCheck, preflightCqQualification, runOcrStep };
