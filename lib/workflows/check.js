// @ts-check
'use strict';

/**
 * `loopx-flow check`: four hard gates + quality ingestion + strict receipt.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { FlowFailure, COLOR, isolatedGateEnv } = require('./runtime');
const auth = require('./auth-gate');
const { verifyContractStage } = require('./approve');
const {
  readValidGateReceipt,
  gateReceiptPath,
  computeVerifyTreeSourceDigest,
  verifyTreeReceiptDir,
  readVerifyTreeReceipts,
  createDigestReader,
} = require('./gate-cache');
const { getNode, computeNodeInputDigest } = require('../domain/verify-tree');
const { issueIdFromBranch } = require('../feature-identity');
const { discoverBaseRef } = require('../paths');
const { checkScopeGuard } = require('./todo');

/** @param {string} gate @param {string} cwd @param {NodeJS.ProcessEnv} env */
function runGateAsync(gate, cwd, env) {
  return new Promise((resolve) => {
    execFile('npm', ['run', gate], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30 * 60 * 1000,
      maxBuffer: 128 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

/** @param {any} ctx @param {string} branch */
function bindingFeature(ctx, branch) {
  const parsed = require('../contract-binding').parseBranchIdentity(branch);
  return parsed.feature || ctx.featureFromBranch(branch);
}

/** @param {any} ctx @param {string[]} argv */
async function cmdCheck(ctx, argv) {
  let withOcr = false; let feature = ''; let goalId = ''; let sliceId = ''; let prRole = '';
  let sliceWriteScopes = ctx.env.LOOPX_SLICE_WRITE_SCOPES || '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--with-ocr') withOcr = true;
    else if (a === '--goal-id') goalId = argv[++i] || '';
    else if (a === '--role') {
      prRole = argv[++i] || '';
      if (!prRole || prRole.startsWith('-')) throw new FlowFailure('[-] [FAIL-CLOSED] --role 需要 spec_anchor|slice|full。', 2);
    } else if (a === '--slice') {
      sliceId = argv[++i] || '';
      if (!sliceId || sliceId.startsWith('-')) throw new FlowFailure('[-] [FAIL-CLOSED] --slice 需要非空切片标识。', 2);
    } else if (a === '--write-scope') {
      const ws = argv[++i] || '';
      if (!ws || ws.startsWith('-')) throw new FlowFailure('[-] [FAIL-CLOSED] --write-scope 需要非空路径/glob 取值。', 2);
      sliceWriteScopes = sliceWriteScopes ? `${sliceWriteScopes},${ws}` : ws;
    } else if (!a.startsWith('-') && !feature) feature = a;
  }
  const cliSlice = sliceId;
  const branch = ctx.branch(); if (!feature) feature = bindingFeature(ctx, branch); if (!sliceId && feature) sliceId = ctx.sliceFromBranch(branch);
  const branchIssue = issueIdFromBranch(branch);
  if (branchIssue && feature) throw new FlowFailure(`[-] [FAIL-CLOSED] 当前分支 ${branch} 属于 Issue #${branchIssue}，拒绝以 Feature ${feature} 执行 check（Issue 交付必须固定校验 issue-${branchIssue}-goal）。`);
  if (!feature && !goalId) {
    if (branchIssue) { goalId = `issue-${branchIssue}-goal`; ctx.out(`    ${COLOR.blue}[i] 从修复分支 ${branch} 推断 Issue Goal: ${goalId}${COLOR.nc}\n`); }
  }
  if (!feature && !goalId) {
    throw new FlowFailure('[-] [FAIL-CLOSED] check 无法解析 Goal 身份：既不在 feature/<name>、fix/issue-<id> 或 fast-fix/issue-<id> 分支，也没有显式 feature 或 --goal-id。\n💡 为什么阻断？没有 Goal 就无法核验 change-quality 严格收据，不能进入交付。\n🛠️ 修复指令: 检出 feature/<name> / fix/issue-<id> / fast-fix/issue-<id> 分支，或执行: loopx-flow check --goal-id <goal-id>');
  }
  if (withOcr && !feature) throw new FlowFailure('[-] [FAIL-CLOSED] --with-ocr 只适用于 Feature 胶囊（OCR 证据需回写 05-evidence）；Issue 修复不写 05-evidence。');
  let checkContractText = '';
  if (feature) {
    const cf = path.join(ctx.featurePath(feature), '04-contract.md'); const af = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
    checkContractText = fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8') : (fs.existsSync(af) ? fs.readFileSync(af, 'utf8') : '');
  }
  const checkIdent = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliGoalId: goalId, cliSlice: sliceId, branch, contractText: checkContractText, registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
  if (!checkIdent.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] check Goal 身份解析失败 (${checkIdent.code}): ${checkIdent.message}`);
  const resolvedGoal = checkIdent.goal_id;

  const dirty = ctx.git(['-C', ctx.projectRoot, 'status', '--porcelain', '--', '.', ':(exclude).loopx']);
  if (dirty.status !== 0) throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取工作区状态（git status 失败），check 必须能证明工作区干净。');
  if (dirty.stdout.trim()) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] 工作区不干净：check 会把凭据绑定到已提交 HEAD，未提交改动无法被证据覆盖。\n${dirty.stdout.trim().split('\n').slice(0, 20).join('\n')}\n🛠️ 修复指令: 先提交（git add -A && git commit）或暂存（git stash）改动，再重跑 loopx-flow check。`);
  }
  let baseRef;
  try { baseRef = discoverBaseRef(ctx.projectRoot); } catch (e) {
    throw new FlowFailure('[-] [FAIL-CLOSED] 无法解析远程默认基线：origin/HEAD / origin/main / origin/master 均不存在。\n🛠️ 修复指令: git fetch origin && git remote set-head origin -a');
  }
  if (feature) checkScopeGuard(ctx, feature, baseRef, sliceWriteScopes, { sliceId: cliSlice, prRole, branch, goalId: resolvedGoal });
  preflightCqQualification(ctx, resolvedGoal, 'check');
  ctx.out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}        执行本地四大硬门禁与代码质量一体化自检                          ${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}======================================================================${COLOR.nc}\n`);
  if (feature) {
    const contract = path.join(ctx.featurePath(feature), '04-contract.md');
    const archived = path.join(ctx.archivedFeaturePath(feature), '04-contract.md');
    if (fs.existsSync(contract) || fs.existsSync(archived)) {
      ctx.out(`${COLOR.bold}[0/3] 先验证冻结节契约 (gate verify contract)...${COLOR.nc}\n`);
      const gate = verifyContractStage(ctx, feature, { goalId: resolvedGoal });
      if (!gate.ok) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 契约门禁未通过，禁止进入 check。${COLOR.nc}`);
    }
  }
  ctx.out(`${COLOR.bold}[1/3] 正在运行本地四大硬门禁 (Typecheck, Lint, Build, Test)...${COLOR.nc}\n`);
  const runDir = ctx.runDir('check'); const gateResultsFile = path.join(runDir, 'gate-results.json'); let gateFailed = false;
  const stateDir = path.join(ctx.projectRoot, '.loopx', 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const gateScope = feature || resolvedGoal;
  const scopeFile = gateScope ? gateReceiptPath(ctx.projectRoot, gateScope) : '';
  const fourGateBridge = require('../polyfills/four-gate-bridge');
  const bridgeRes = fourGateBridge.resolve({ localSelfCheck: 'pass', env: ctx.env });
  let digestReader = createDigestReader(ctx.projectRoot);
  const cache = bridgeRes.decision === 'blocked'
    ? { hit: false }
    : readValidGateReceipt(ctx.projectRoot, gateScope, { readDigest: digestReader });
  if (bridgeRes.decision === 'blocked') {
    ctx.out(`    ${COLOR.yellow}[i] P8 four-gate-bridge 开关已禁用（resolution=blocked），跳过门禁缓存复用并重新执行四门禁。${COLOR.nc}\n`);
  }
  if (cache.hit) {
    ctx.out(`    ${COLOR.green}[✓] 命中同源摘要门禁收据（${cache.source || 'cache'}），跳过重复四门禁执行；刷新绑定当前 HEAD 的新收据。${COLOR.nc}\n`);
    // P1-1: a digest-only hit still has to re-bind the receipt to the current
    // HEAD. Without this, committing 05-evidence.md after `check` left an old
    // head in `.loopx/state`, and `review` could never admit the new commit.
    const refreshedHead = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
    const refreshedTree = String(ctx.git(['rev-parse', 'HEAD^{tree}']).stdout || '').trim();
    const sourceDigest = cache.source_digest || computeVerifyTreeSourceDigest(ctx.projectRoot, undefined, digestReader);
    const refreshed = {
      schema_version: 'loopx_flow_gate_results_v0',
      gates: Array.isArray(cache.gates) ? cache.gates : [],
      head: refreshedHead,
      tree_oid: refreshedTree,
      verify_tree_source_digest: sourceDigest,
      // Compatibility mirror for pre-v1.2.1 readers; remove after the next major.
      acceptable_tree_source_digest: sourceDigest,
      cache_hit: true,
      cached_from: cache.source || 'cache',
      refreshed_at: new Date().toISOString(),
    };
    fs.writeFileSync(gateResultsFile, JSON.stringify(refreshed, null, 2));
    fs.writeFileSync(gateReceiptPath(ctx.projectRoot), JSON.stringify(refreshed, null, 2));
    if (scopeFile) fs.writeFileSync(scopeFile, JSON.stringify(refreshed, null, 2));
    writeVerifyTreeReceipts(ctx, refreshed, digestReader);
  } else {
    const results = { schema_version: 'loopx_flow_gate_results_v0', gates: [] };
    fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
    const record = (name, code) => {
      const status = code === 0 ? 'passed' : 'failed';
      results.gates = results.gates.filter((g) => g.name !== name);
      results.gates.push({ name, command: `npm run ${name}`, exit_code: code, status });
      fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
      return status;
    };
    // ADR-0034 D1: run typecheck + lint + build concurrently, then only run the
    // (expensive) test gate when the fast structural gates are green. A failure
    // short-circuits `test` instead of wasting its runtime.
    const fastGates = ['typecheck', 'lint', 'build'];
    const fastResults = await Promise.all(fastGates.map((gate) => runGateAsync(gate, ctx.projectRoot, isolatedGateEnv(ctx.env))));
    fastGates.forEach((gate, idx) => {
      const res = fastResults[idx];
      if (res.stdout) ctx.out(res.stdout);
      if (res.stderr) ctx.errt(res.stderr);
      const status = record(gate, res.code);
      if (status !== 'passed') gateFailed = true;
    });
    if (gateFailed) {
      record('test', null);
      results.gates[results.gates.length - 1].status = 'not_run';
      fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
    } else {
      const testRes = await runGateAsync('test', ctx.projectRoot, isolatedGateEnv(ctx.env));
      if (testRes.stdout) ctx.out(testRes.stdout);
      if (testRes.stderr) ctx.errt(testRes.stderr);
      if (record('test', testRes.code) !== 'passed') gateFailed = true;
    }
    results.head = String(ctx.git(['rev-parse', 'HEAD']).stdout || '').trim();
    const tree = String(ctx.git(['rev-parse', 'HEAD^{tree}']).stdout || '').trim();
    if (tree) results.tree_oid = tree;
    // ADR-0034 D1: bind the receipt to the code/config/contract source digest so a
    // pure-docs change can reuse it at 0ms without re-running the four gates.
    digestReader = createDigestReader(ctx.projectRoot);
    results.verify_tree_source_digest = computeVerifyTreeSourceDigest(ctx.projectRoot, undefined, digestReader);
    // Compatibility mirror for pre-v1.2.1 readers; remove after the next major.
    results.acceptable_tree_source_digest = results.verify_tree_source_digest;
    fs.writeFileSync(gateResultsFile, JSON.stringify(results, null, 2));
    fs.writeFileSync(gateReceiptPath(ctx.projectRoot), JSON.stringify(results, null, 2));
    if (scopeFile) fs.writeFileSync(scopeFile, JSON.stringify(results, null, 2));
    writeVerifyTreeReceipts(ctx, results, digestReader);
  }
  if (gateFailed) {
    if (feature) ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 四大硬门禁未全绿；仍会写 05-evidence 的 failed/not_run 实测，但禁止进入交付。${COLOR.nc}`);
    else ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] 四大硬门禁未全绿；Issue 路径不写 05-evidence，禁止进入交付。${COLOR.nc}`);
    ctx.errt(`    四门禁实测结果文件: ${gateResultsFile}`);
  } else {
    ctx.out(`    ${COLOR.green}[✓] 四大硬门禁 100% 全绿通过！${COLOR.nc}\n`);
  }
  // ADR-0034 D1: after the gates are green, materialise the runtime cli-surface
  // receipt under .loopx/state/verify-tree/ (never in Git). A still-fresh
  // receipt (same source digest) is reused so a cache hit stays at 0ms.
  if (!gateFailed) {
    if (cliSurfaceReceiptFresh(ctx, digestReader)) {
      ctx.out(`    ${COLOR.green}[✓] cli-surface 运行时回执仍新鲜（源摘要未变），跳过重跑。${COLOR.nc}\n`);
    } else if (runCliSurfaceReceipt(ctx) !== 0) {
      gateFailed = true;
    }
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
    const runQualityIngest = typeof ctx.runQualityIngest === 'function' ? ctx.runQualityIngest : require('./quality-ingest').runQualityIngest;
    if (runQualityIngest(qArgs, require('../infra/io-opts').ctxIo(ctx)) !== 0) gateFailed = true;
  }
  if (gateFailed) throw new FlowFailure(`[-] [FAIL-CLOSED] ${feature ? '四大硬门禁未全绿；已写 05-evidence 实测状态，交付阻断。' : '四门禁未全绿；Issue 路径不写 05-evidence，交付阻断。'}`);
  ctx.out(`\n${COLOR.bold}[3/3] 正在核验 LoopX change-quality 严格收据凭据 (Fail-Closed)...${COLOR.nc}\n`);
  if (!ctx.loopx.available) throw new FlowFailure('[-] [FAIL-CLOSED] 严格收据核验失败: 未检测到 loopx CLI，禁止进入交付阶段。');
  const cq = ctx.readLoopxJson('change-quality.verify', ['change-quality', 'verify', '--goal-id', resolvedGoal, '--repo-path', ctx.projectRoot, '--base-ref', baseRef, '--format', 'json']);
  const cqOk = cq.status === 0 && cq.payload && cq.payload.ok === true;
  if (!cqOk) throw new FlowFailure(`[-] [FAIL-CLOSED] LoopX change-quality 收据核验未通过 (ok=false)，禁止进入交付阶段。\n    verify 退出码: ${cq.status}；载荷: ${(cq.raw || '').slice(0, 300)}`);
  writeVerifyTreeReceipt(ctx, 'change-quality-strict-receipt', 'recorded', {}, digestReader);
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
  if (feature) {
    const evidenceBuilderPolyfill = require('../polyfills/evidence-builder');
    const evRes = evidenceBuilderPolyfill.resolve({ localSelfCheck: 'pass', env: ctx.env });
    if (evRes.decision === 'blocked') {
      ctx.out(`    ${COLOR.yellow}[i] P9 evidence-builder 开关已禁用（resolution=blocked），跳过自动证据投影。${COLOR.nc}\n`);
    } else {
      require('./evidence-builder').safeProjectEvidence(ctx, { feature, goalId: resolvedGoal, slice: sliceId, autoPr: false });
    }
  }
  return 0;
}

/**
 * Write a single runtime node receipt under `.loopx/state/verify-tree/`.
 * Receipts are runtime state only and must never be committed (ADR-0034 D2).
 * @param {any} ctx
 * @param {string} nodeId
 * @param {'passed'|'recorded'|'failed'|'unavailable'} status
 * @param {Record<string, any>} [extra]
 * @param {((ref: string) => string | null) | { readDigest: (ref: string) => string | null }} [digestReader]
 */
function writeVerifyTreeReceipt(ctx, nodeId, status, extra = {}, digestReader) {
  const node = getNode(nodeId);
  if (!node) return;
  const io = digestReader ? (typeof digestReader === 'function' ? { readDigest: digestReader } : digestReader) : createDigestReader(ctx.projectRoot);
  let digest = null;
  try { digest = computeNodeInputDigest(node, io); } catch (_) {}
  const dir = verifyTreeReceiptDir(ctx.projectRoot);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${nodeId}.json`);
  fs.writeFileSync(file, JSON.stringify({
    schema_version: 'loopx_verify_tree_receipt_v1',
    node_id: nodeId,
    layer: node.layer,
    status,
    source_digest: digest,
    recorded_at: new Date().toISOString(),
    ...extra,
  }, null, 2) + '\n');
}

/**
 * @param {any} ctx
 * @param {any} results
 * @param {((ref: string) => string | null) | { readDigest: (ref: string) => string | null }} [digestReader]
 */
function writeVerifyTreeReceipts(ctx, results, digestReader) {
  const typecheck = (results.gates || []).find((g) => g.name === 'typecheck');
  const status = typecheck && typecheck.status === 'passed' ? 'passed' : 'failed';
  writeVerifyTreeReceipt(ctx, 'typecheck-all', status, {}, digestReader);
}

/**
 * True when the recorded cli-surface receipt still describes the current
 * checker+input_refs bytes, so the oracle does not need to run again.
 *
 * Receipts follow directory-level authority (V1.2.1 KR1): once
 * `.loopx/state/verify-tree/` exists only that directory is read; the legacy
 * `.loopx/state/acceptable-tree/` directory is consulted only for a worktree
 * that has not migrated yet. A missing, failed or corrupt new-dir node never
 * falls back to a stale legacy receipt.
 * @param {any} ctx
 * @param {((ref: string) => string | null) | { readDigest: (ref: string) => string | null }} [digestReader]
 */
function cliSurfaceReceiptFresh(ctx, digestReader) {
  const node = getNode('cli-surface-oracle');
  if (!node) return false;
  const receipt = readVerifyTreeReceipts(ctx.projectRoot)['cli-surface-oracle'];
  if (!receipt || (receipt.status !== 'passed' && receipt.status !== 'recorded')) return false;
  const io = digestReader ? (typeof digestReader === 'function' ? { readDigest: digestReader } : digestReader) : createDigestReader(ctx.projectRoot);
  let digest = null;
  try { digest = computeNodeInputDigest(node, io); } catch (_) { return false; }
  return Boolean(digest) && String(receipt.source_digest || '') === digest;
}

/**
 * Run the cli-surface oracle and materialise its runtime receipt. The Proof is
 * written under `.loopx/state/verify-tree/` (runtime, never in Git). A
 * non-zero Prove is a gate failure; a `partial` Proof is recorded as such.
 * @param {any} ctx
 * @returns {number} exit code (0 when the receipt was written)
 */
function runCliSurfaceReceipt(ctx) {
  if (process.env.LOOPX_CHECK_CLI_SURFACE === '0') {
    ctx.out('    [i] 跳过 cli-surface 运行时回执（LOOPX_CHECK_CLI_SURFACE=0）。\n');
    return 0;
  }
  const script = path.join(ctx.workflowRoot, 'skills', 'verification-harness', 'scripts', 'prove-cli-surface.js');
  if (!fs.existsSync(script)) {
    ctx.errt('    [WARN] 未找到 cli-surface oracle 脚本，跳过运行时回执。\n');
    return 0;
  }
  const outputDir = verifyTreeReceiptDir(ctx.projectRoot);
  fs.mkdirSync(outputDir, { recursive: true });
  const res = require('node:child_process').spawnSync(process.execPath, [script, '--output-dir', outputDir], {
    cwd: ctx.projectRoot,
    env: { ...ctx.env, LOOPX_USAGE_PING: '0' },
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (res.stdout) ctx.out(res.stdout);
  if (res.stderr) ctx.errt(res.stderr);
  let overall = '';
  try {
    overall = JSON.parse(fs.readFileSync(path.join(outputDir, 'cli-surface-proof.json'), 'utf8')).overall_status || '';
  } catch (_) {}
  if ((res.status ?? 1) !== 0) {
    // ADR-0034 D2: the live Proof gate that fail-closes is CI (`Proof Freshness
    // --verify-live`). A local environment that cannot drive the oracle (mock
    // loopx, restricted sandbox) records an honest `unavailable` receipt so the
    // pre-review gate can demand `--allow-unverified-gates` instead of blocking
    // every local PR on a tooling limitation. `LOOPX_CHECK_CLI_SURFACE=strict`
    // restores the hard local failure.
    writeVerifyTreeReceipt(ctx, 'cli-surface-oracle', 'unavailable', { overall_status: overall });
    const detail = `cli-surface 运行时 oracle 失败 (exit=${res.status ?? 'signal'})。`;
    if (process.env.LOOPX_CHECK_CLI_SURFACE === 'strict') {
      ctx.errt(`    ${COLOR.red}[-] [FAIL-CLOSED] ${detail}${COLOR.nc}\n`);
      return res.status || 1;
    }
    ctx.errt(`    ${COLOR.yellow}[WARN] ${detail} 已记录 unavailable 回执；CI Proof Freshness 仍会实时 fail-closed。${COLOR.nc}\n`);
    return 0;
  }
  writeVerifyTreeReceipt(ctx, 'cli-surface-oracle', overall === 'passed' ? 'passed' : 'recorded', { overall_status: overall });
  ctx.out(`    ${COLOR.green}[✓] cli-surface 运行时回执已落盘 (.loopx/state/verify-tree/)。${COLOR.nc}\n`);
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

/**
 * Goal 4 S2: External extension parity gate for legacy OCR workflow retirement (ADR-0013 / REQ-REVIEW-8).
 * Only marks `retire_ready: true` when the external extension is bound AND
 * backed by a verified parity receipt (`parity_verified === true` and `zero_regression === true`).
 * @param {{ extensionBound?: boolean, parityReceipt?: { parity_verified?: boolean, zero_regression?: boolean } | null }} [opts]
 * @returns {{ retire_ready: boolean, route: 'external_extension' | 'legacy_run_ocr_sh', reason: string }}
 */
function evaluateOcrRetirementGate(opts = {}) {
  const bound = Boolean(opts && opts.extensionBound);
  const receipt = opts && opts.parityReceipt;
  if (bound && receipt && receipt.parity_verified === true && receipt.zero_regression === true) {
    return {
      retire_ready: true,
      route: 'external_extension',
      reason: '外部扩展已绑定且对等实证通过（parity_verified=true, zero_regression=true），可按 delete-first 切换外部扩展',
    };
  }
  return {
    retire_ready: false,
    route: 'legacy_run_ocr_sh',
    reason: bound
      ? '外部扩展已绑定但尚缺 parity_verified/zero_regression 实证回执，保留内置 OCR 工作流'
      : '外部扩展尚未绑定，按 ADR-0013 Goal 4 门禁保留内置 OCR 工作流直至对等实证完成',
  };
}

/** @param {any} ctx @param {string} baseRef @param {string} feature @param {string} gateResultsFile */
function runOcrStep(ctx, baseRef, feature, gateResultsFile) {
  return require('./ocr').runOcrWorkflow(ctx, { baseRef, feature, gateResultsFile });
}

module.exports = {
  cmdCheck,
  preflightCqQualification,
  evaluateOcrRetirementGate,
  runOcrStep,
  writeVerifyTreeReceipt,
  writeVerifyTreeReceipts,
  cliSurfaceReceiptFresh,
  runCliSurfaceReceipt,
  // Backward-compatible aliases (pre-v1.2.1 names).
  writeAcceptanceTreeReceipt: writeVerifyTreeReceipt,
  writeAcceptanceTreeReceipts: writeVerifyTreeReceipts,
};
