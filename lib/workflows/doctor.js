// @ts-check
'use strict';

/**
 * Parallelized `loopx-flow doctor` workflow (`lib/workflows/doctor.js`).
 * Replaces 8 inline Node spawns + duplicate `loopx doctor` calls with a single concurrent pass.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { probeCapabilitiesAsync, formatMatrix, assertSchemaVersion } = require('../capability-probe');
const { extractFirstJsonObject } = require('../infra/json');
const { resolveRepoRoot } = require('../paths');
const { parseBranchIdentity } = require('../feature-identity');
const { discoverBaseRef } = require('./quality-ingest');
const { evaluateDoctorPayload, formatFailure } = require('../domain/skill-readiness');

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {string} [cwd]
 */
function execAsync(bin, args, cwd) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 15000 }, (err, stdout, stderr) => {
      resolve({
        status: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

/** @param {string} p */
function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * @param {{ projectRoot?: string, workflowRoot?: string, registryArg?: string }} [opts]
 * @returns {Promise<number>}
 */
async function runDoctor(opts = {}) {
  const workflowRoot = path.resolve(opts.workflowRoot || path.join(__dirname, '../..'));
  const projectRoot = resolveRepoRoot(opts.projectRoot || process.cwd());
  const regPath = opts.registryArg || process.env.LOOPX_REGISTRY_PATH || process.env.LOOPX_REGISTRY || path.join(projectRoot, '.loopx', 'registry.json');
  const regExplicit = Boolean(opts.registryArg || process.env.LOOPX_REGISTRY_EXPLICIT === '1' || (process.env.LOOPX_REGISTRY && process.env.LOOPX_REGISTRY.trim()));
  const regArgs = fs.existsSync(regPath) ? ['--registry', regPath] : [];
  const loopxEnv = process.env.LOOPX_BIN || 'loopx';

  const hasLoopx = (await execAsync('sh', ['-c', `command -v "${loopxEnv}" >/dev/null 2>&1`])).status === 0;
  const hasGh = (await execAsync('sh', ['-c', 'command -v gh >/dev/null 2>&1'])).status === 0;

  process.stdout.write('==> [1/3] 并发执行环境、控制面与能力探针体检 (Doctor)...\n');

  const [
    loopxDocRes,
    loopxStatusRes,
    ghRateRes,
    ghAuthRes,
    trackedRes,
    branchRes,
    gitDirRes,
    gitCommonDirRes,
    capMatrix,
  ] = await Promise.all([
    hasLoopx ? execAsync(loopxEnv, ['doctor', '--format', 'json'], projectRoot) : Promise.resolve(null),
    hasLoopx ? execAsync(loopxEnv, [...regArgs, '--format', 'json', 'status'], projectRoot) : Promise.resolve(null),
    hasGh ? execAsync('gh', ['api', 'rate_limit'], projectRoot) : Promise.resolve(null),
    hasGh ? execAsync('gh', ['auth', 'status'], projectRoot) : Promise.resolve(null),
    execAsync('git', ['-C', projectRoot, 'ls-files'], projectRoot),
    execAsync('git', ['-C', projectRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], projectRoot),
    execAsync('git', ['-C', projectRoot, 'rev-parse', '--git-dir'], projectRoot),
    execAsync('git', ['-C', projectRoot, 'rev-parse', '--git-common-dir'], projectRoot),
    probeCapabilitiesAsync({ loopxBin: loopxEnv, scope: 'doctor' }),
  ]);

  // 1. Preflight & LoopX Doctor
  if (!hasLoopx) {
    process.stderr.write('[-] [FAIL-CLOSED] 未检测到 loopx CLI，流水线控制面不可用。\n');
    return 1;
  }
  if (!loopxDocRes || loopxDocRes.status !== 0) {
    process.stderr.write(`[-] [FAIL-CLOSED] LoopX 原生健康自检失败 (exit=${loopxDocRes ? loopxDocRes.status : 1})\n`);
    return 1;
  }
  if (loopxDocRes.stdout && loopxDocRes.stdout.trim()) {
    const docPayload = extractFirstJsonObject(loopxDocRes.stdout);
    const readiness = evaluateDoctorPayload(docPayload);
    if (!readiness.ok) {
      process.stderr.write(formatFailure(readiness));
      return 1;
    }
  }
  process.stdout.write('[✓] LoopX 原生健康自检、required skills 与安装新鲜度通过。\n');

  if (ghAuthRes && ghAuthRes.status === 0) {
    process.stdout.write('[✓] GitHub CLI 已登录。\n');
  } else {
    process.stdout.write('[WARN] GitHub CLI 未登录或不可用。\n');
  }

  // 2. Control Plane consistency
  process.stdout.write('\n==> [2/3] 控制面一致性检查 (runtime route / registry / 运行时工件)...\n');
  let cpWarn = 0;
  let runtimeRoot = '';
  let statusRegistry = '';
  if (loopxStatusRes && loopxStatusRes.stdout) {
    const statusPayload = extractFirstJsonObject(loopxStatusRes.stdout);
    if (statusPayload && assertSchemaVersion('status', statusPayload).ok) {
      runtimeRoot = String(statusPayload.runtime_root || '');
      if (typeof statusPayload.registry === 'string' && statusPayload.registry.trim()) {
        statusRegistry = statusPayload.registry.trim();
      }
    }
  }

  let effectiveRegistry = regPath;
  if (!fs.existsSync(regPath)) {
    if (regExplicit) {
      process.stdout.write(`[WARN] 显式指定的 LoopX registry 不存在: ${regPath}\n`);
      cpWarn += 1;
    } else if (statusRegistry && fs.existsSync(statusRegistry)) {
      effectiveRegistry = statusRegistry;
      process.stdout.write(`[✓] 本地 .loopx/registry.json 缺失，生效 registry = LoopX 自报: ${effectiveRegistry}\n`);
    } else {
      process.stdout.write(`[WARN] 本地 LoopX registry 缺失: ${regPath}\n`);
      cpWarn += 1;
    }
  }

  // Linked worktree local registry shadow check
  if (gitDirRes.status === 0 && gitCommonDirRes.status === 0) {
    const gd = path.resolve(projectRoot, gitDirRes.stdout.trim());
    const gcd = path.resolve(projectRoot, gitCommonDirRes.stdout.trim());
    if (gd !== gcd) {
      const wtShadow = path.join(projectRoot, '.loopx', 'registry.json');
      if (fs.existsSync(wtShadow)) {
        let sameAsEffective = false;
        try {
          if (fs.existsSync(effectiveRegistry)) {
            sameAsEffective = fs.realpathSync(wtShadow) === fs.realpathSync(effectiveRegistry);
          }
        } catch (_) {}
        if (!sameAsEffective) {
          process.stdout.write(`[WARN] 检测到 worktree 本地 registry 影子: ${wtShadow}\n`);
          cpWarn += 1;
        }
      }
    }
  }

  const regObj = fs.existsSync(effectiveRegistry) ? readJsonSafe(effectiveRegistry) : null;
  const declaredRoot = regObj && regObj.common_runtime_root ? String(regObj.common_runtime_root) : '';

  if (runtimeRoot && declaredRoot && runtimeRoot !== declaredRoot) {
    process.stdout.write(`[WARN] runtime root 不一致: 生效=${runtimeRoot} 项目声明=${declaredRoot}\n`);
    cpWarn += 1;
  } else if (runtimeRoot && declaredRoot) {
    process.stdout.write(`[✓] runtime root 路由一致: ${runtimeRoot}\n`);
  } else if (runtimeRoot) {
    process.stdout.write(`[i] runtime root 由 LoopX 自报: ${runtimeRoot}（生效 registry 未声明 common_runtime_root，无法比对）\n`);
  }

  // ~/.loopx half-migration check
  const homeLoopx = path.join(os.homedir(), '.loopx');
  if (fs.existsSync(homeLoopx)) {
    try {
      const items = fs.readdirSync(homeLoopx);
      if (!fs.existsSync(path.join(homeLoopx, 'registry.global.json')) && items.length > 0) {
        process.stdout.write(`[WARN] ~/.loopx 存在半迁移残留（${items.length} 项，无 registry.global.json）\n`);
        cpWarn += 1;
      }
    } catch (_) {}
  }

  // Missing state_file in registry
  const badGoals = [];
  const checkFiles = new Set([effectiveRegistry]);
  if (runtimeRoot) checkFiles.add(path.join(runtimeRoot, 'registry.global.json'));
  checkFiles.add(path.join(homeLoopx, 'registry.global.json'));
  for (const f of checkFiles) {
    const d = readJsonSafe(f);
    for (const g of (d && Array.isArray(d.goals) ? d.goals : [])) {
      if (g && g.id && !g.state_file) badGoals.push(`${f}#${g.id}`);
    }
  }
  if (badGoals.length) {
    process.stdout.write(`[WARN] registry 存在缺 state_file 的 goal: ${badGoals.join(' ')}\n`);
    cpWarn += 1;
  } else {
    process.stdout.write('[✓] registry goal 记录完整（state_file 无缺失）\n');
  }

  // Tracked runtime artifacts
  const trackedRuntime = (trackedRes.stdout || '')
    .split('\n')
    .filter((/** @type {string} */ f) => /^(\.codex\/|\.loopx\/|qa-acceptance\/)/.test(f))
    .slice(0, 5);
  if (trackedRuntime.length) {
    process.stdout.write(`[WARN] 运行时工件仍被 Git 跟踪: ${trackedRuntime.join(', ')}\n`);
    cpWarn += 1;
  } else {
    process.stdout.write('[✓] 运行时工件未被 Git 跟踪\n');
  }

  // 3. GitHub API budget
  process.stdout.write('\n==> [3/3] GitHub API 预算基线检查 (官方上限 50% 安全基线)...\n');
  if (!hasGh) {
    process.stdout.write('[WARN] 未检测到 gh CLI，跳过 API 预算检查\n');
  } else if (ghRateRes && ghRateRes.status === 0) {
    const rl = readJsonSafeFromText(ghRateRes.stdout);
    const core_limit = Number(rl && rl.resources && rl.resources.core && rl.resources.core.limit) || 0;
    const coreRemaining = Number(rl && rl.resources && rl.resources.core && rl.resources.core.remaining) || 0;
    if (core_limit > 0) {
      const baseline = Math.floor(core_limit / 2);
      process.stdout.write(`    core REST: limit=${core_limit}/h  remaining=${coreRemaining}  → 50% 安全基线=${baseline}/h\n`);
      process.stdout.write('    secondary: ≤ 900 points/min（GET=1, POST/PATCH=5）、≤ 80 content/min、≤ 500 content/h\n');
      process.stdout.write(`    → 安全基线建议: ${baseline} req/h、450 points/min、40 content/min、250 content/h\n`);
      if (coreRemaining < baseline) {
        process.stdout.write(`[WARN] 当前剩余额度低于 50% 基线 (${coreRemaining} < ${baseline})\n`);
        cpWarn += 1;
      } else {
        process.stdout.write('[✓] 当前额度高于 50% 安全基线\n');
      }
    } else {
      process.stdout.write('[WARN] gh api rate_limit 不可用，无法评估 API 预算\n');
    }
  } else {
    process.stdout.write('[WARN] gh api rate_limit 不可用，无法评估 API 预算\n');
  }

  // Change-quality base_ref & feature goal check
  let baseRef = '';
  try { baseRef = discoverBaseRef(projectRoot); } catch (_) { baseRef = ''; }
  if (baseRef) process.stdout.write(`[✓] 远程默认基线解析: ${baseRef}\n`);
  else process.stdout.write('[WARN] 无法解析远程默认基线\n');

  const branch = (branchRes.stdout || '').trim();
  const ident = parseBranchIdentity(branch);
  if (ident && ident.kind === 'feature' && ident.feature) {
    process.stdout.write(`[i] 当前特性分支: ${branch} (goal=${ident.feature}-goal)\n`);
  }

  // Capability matrix
  process.stdout.write('\n==> LoopX 能力矩阵 (Required Capability Set · PASS / WARN / BLOCK / UNKNOWN)\n');
  process.stdout.write(`${formatMatrix(capMatrix)}\n`);

  // Authorization config
  const authPath = path.join(projectRoot, 'loopx-workflow.config.json');
  const authCfg = readJsonSafe(authPath);
  if (!authCfg) {
    process.stdout.write(`\n[WARN] 未找到 ${authPath}：authorization_mode 尚未确认\n`);
  } else {
    process.stdout.write(`\n[✓] 授权配置合法: authorization_mode=${authCfg.authorization_mode}\n`);
  }

  if (cpWarn > 0) {
    process.stdout.write(`\n[i] Doctor 完成（${cpWarn} 项环境告警）。\n`);
  }
  return 0;
}

/** @param {string} raw */
function readJsonSafeFromText(raw) {
  try { return JSON.parse(raw); } catch (_) { return null; }
}

if (require.main === module) {
  runDoctor().then((code) => process.exit(code)).catch((err) => {
    process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

module.exports = { runDoctor };
