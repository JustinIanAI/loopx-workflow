// @ts-check
'use strict';

/**
 * Parallelized `loopx-flow doctor` workflow (`lib/workflows/doctor.js`).
 *
 * ADR-0034 D1 (fast L0/L1 admission): the slow advisory probes (preflight shell
 * sentinel, `gh auth`, `gh api rate_limit`, branch-protection drift) are cached in
 * the canonical git-common-dir for a short TTL. The cache key is a content
 * fingerprint of every input those probes read, so mutating the preflight script,
 * the branch-protection script, the authorization config or the branch forces a
 * real re-run instead of a stale green. Hot-path doctor stays under 1.5s.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { probeCapabilitiesAsync, formatMatrix, assertSchemaVersion } = require('../capability-probe');
const { VERIFY_TREE_NODES } = require('../domain/verify-tree');

// V1.2.1 KR1: two independent verification planes. The repository-level
// VerifyTree is owned by loopx-workflow; the Goal-level AcceptanceTree is a
// LoopX-native dynamic acceptance capability (`loopx goal-acceptance`). They are
// reported in separate, independently labelled sections and never merged.
const VERIFY_TREE_STATUS_LABEL = '仓库级 VerifyTree（L0 / L1-Quick / L1-Premerge 静态+单测验证树）';
const LOOPX_BASE_STATUS_LABEL = 'LoopX base 2.x（兼容区间 >=2.3.0 <3.0.0，金丝雀锚点 2.4.4）+ Goal 级 AcceptanceTree（loopx goal-acceptance）能力探针';

/**
 * Pure formatting of the two verification planes for the doctor report.
 * @param {{ verifyTree?: { status?: string, detail?: string }, loopxVersion?: string, goalAcceptance?: { status?: string, tier?: string, detail?: string } }} [input]
 * @returns {{ verifyTreeLabel: string, loopxBaseLabel: string, verifyTreeLine: string, loopxBaseLine: string, text: string }}
 */
function describeVerificationBoundaries(input = {}) {
  const verifyTree = input.verifyTree && typeof input.verifyTree === 'object' ? input.verifyTree : {};
  const goalAcceptance = input.goalAcceptance && typeof input.goalAcceptance === 'object' ? input.goalAcceptance : {};
  const version = input.loopxVersion || '(unknown)';
  const verifyTreeLine = `[i] ${VERIFY_TREE_STATUS_LABEL}: status=${verifyTree.status || 'unverified'}`
    + (verifyTree.detail ? `（${verifyTree.detail}）` : '');
  const loopxBaseLine = `[i] ${LOOPX_BASE_STATUS_LABEL}: loopx=${version}, `
    + `goal-acceptance=${goalAcceptance.status || 'UNKNOWN'}`
    + (goalAcceptance.tier ? ` [${goalAcceptance.tier}]` : '')
    + (goalAcceptance.detail ? `（${goalAcceptance.detail}）` : '');
  return {
    verifyTreeLabel: VERIFY_TREE_STATUS_LABEL,
    loopxBaseLabel: LOOPX_BASE_STATUS_LABEL,
    verifyTreeLine,
    loopxBaseLine,
    text: `${verifyTreeLine}\n${loopxBaseLine}`,
  };
}
const { extractFirstJsonObject } = require('../infra/json');
const { resolveRepoRoot, resolveLoopxAvailability, classifyGhCli, isLoopxWorkflowSourceTree } = require('../paths');
const { parseBranchIdentity } = require('../feature-identity');
const { discoverBaseRef } = require('./quality-ingest');
const { evaluateDoctorPayload, formatFailure } = require('../domain/skill-readiness');
const { validateAuthConfig } = require('./auth-gate');

const DOCTOR_CACHE_SCHEMA = 'loopx_doctor_cache_v1';
const DEFAULT_DOCTOR_CACHE_TTL_MS = 300 * 1000;

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {string} [cwd]
 * @param {number} [timeoutMs]
 * @param {NodeJS.ProcessEnv} [env]
 */
function execAsync(bin, args, cwd, timeoutMs, env) {
  return new Promise((resolve) => {
    execFile(bin, args, {
      cwd: cwd || process.cwd(),
      encoding: 'utf8',
      timeout: timeoutMs || 15000,
      env: env || process.env,
    }, (err, stdout, stderr) => {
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

/** @param {string} p */
function sha256File(p) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  } catch (_) {
    return 'missing';
  }
}

// ADR states that are considered "settled". Anything else on a merged ADR
// (Proposed / Draft / missing) is visible drift, not a hard failure.
const ADR_SETTLED_STATUSES = new Set(['accepted', 'absorbed', 'superseded']);

/**
 * Parse the status field of an ADR Markdown document.
 * Supports the repository's canonical `- **状态**：Accepted` form as well as
 * `Status:` / `**Status**:` variants. Returns the leading status token
 * (`Accepted`, `Proposed`, ...) or `null` when no status field exists.
 * @param {string} text
 * @returns {string | null}
 */
function parseAdrStatus(text) {
  const re = /^\s*(?:[-*]\s*)?(?:\*\*)?\s*(?:status|状态)\s*(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.*)$/i;
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(re);
    if (!match) continue;
    const value = match[1].replace(/\*\*/g, '').replace(/`/g, '').trim();
    if (!value) return '';
    return value.split(/[\s（(:：,，;；]/)[0].trim();
  }
  return null;
}

/**
 * Read-only scan of `docs/adr/NNNN-*.md` for merged ADRs whose status is still
 * not Accepted/Superseded (Issue #148 AC-3). Returns drift entries sorted by
 * filename. Never throws: a missing directory is simply "no drift".
 * @param {string} adrDir
 * @returns {Array<{ file: string, status: string }>}
 */
function scanAdrStatusDrift(adrDir) {
  let names = [];
  try { names = fs.readdirSync(adrDir); } catch (_) { return []; }
  const drift = [];
  for (const name of names) {
    if (!/^\d{4}-.*\.md$/.test(name) || /^readme\.md$/i.test(name)) continue;
    let text = '';
    try { text = fs.readFileSync(path.join(adrDir, name), 'utf8'); } catch (_) { continue; }
    const status = parseAdrStatus(text);
    if (status && ADR_SETTLED_STATUSES.has(status.toLowerCase())) continue;
    drift.push({ file: name, status: status || 'missing' });
  }
  return drift.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Canonical cache dir shared by linked worktrees (`--git-common-dir`).
 * @param {string} projectRoot
 * @returns {string | null}
 */
function doctorCacheDir(projectRoot) {
  try {
    const rel = execFileSync('git', ['-C', projectRoot, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    if (!rel) return null;
    const commonDir = path.isAbsolute(rel) ? rel : path.resolve(projectRoot, rel);
    return path.join(commonDir, 'loopx-cache');
  } catch (_) {
    return null;
  }
}

/** @param {string} projectRoot @returns {string | null} */
function doctorCachePath(projectRoot) {
  const dir = doctorCacheDir(projectRoot);
  return dir ? path.join(dir, 'doctor.json') : null;
}

/**
 * Content fingerprint of every input the cached advisory probes read.
 * @param {{ projectRoot: string, workflowRoot: string, branch: string, mode: string, hasGh: boolean }} input
 */
function doctorCacheFingerprint(input) {
  const parts = [
    `schema:${DOCTOR_CACHE_SCHEMA}`,
    `branch:${input.branch}`,
    `mode:${input.mode}`,
    `gh:${input.hasGh ? '1' : '0'}`,
    `preflight:${sha256File(path.join(input.workflowRoot, 'scripts', 'preflight-check.sh'))}`,
    `branch-protection:${sha256File(path.join(input.workflowRoot, 'scripts', 'setup-branch-protection.sh'))}`,
    `config:${sha256File(path.join(input.projectRoot, 'loopx-workflow.config.json'))}`,
  ];
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
}

/** @param {string} projectRoot */
function readDoctorCache(projectRoot) {
  if (process.env.LOOPX_DOCTOR_CACHE === 'off') return null;
  const file = doctorCachePath(projectRoot);
  if (!file) return null;
  const data = readJsonSafe(file);
  if (!data || data.schema_version !== DOCTOR_CACHE_SCHEMA) return null;
  const ttl = Number(process.env.LOOPX_DOCTOR_CACHE_TTL_MS || DEFAULT_DOCTOR_CACHE_TTL_MS);
  if (!(ttl > 0) || Date.now() - Number(data.created_at || 0) > ttl) return null;
  return data;
}

/**
 * @param {string} projectRoot
 * @param {any} payload
 */
function writeDoctorCache(projectRoot, payload) {
  if (process.env.LOOPX_DOCTOR_CACHE === 'off') return;
  const file = doctorCachePath(projectRoot);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...payload, schema_version: DOCTOR_CACHE_SCHEMA }, null, 2) + '\n');
  } catch (_) {}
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
  const loopxAvailability = resolveLoopxAvailability(process.env);
  const hasLoopx = loopxAvailability.available;
  const loopxEnv = hasLoopx ? loopxAvailability.bin : (process.env.LOOPX_BIN || 'loopx');
  const ghInitial = classifyGhCli(process.env, { authStatus: null });
  const hasGh = ghInitial.available;

  const authPath = path.join(projectRoot, 'loopx-workflow.config.json');
  const authCfg = readJsonSafe(authPath);
  const authMode = authCfg ? String(authCfg.authorization_mode || '') : '';
  const bpScript = path.join(workflowRoot, 'scripts', 'setup-branch-protection.sh');
  const preflightScript = path.join(workflowRoot, 'scripts', 'preflight-check.sh');
  // The loopx-workflow source tree keeps strict preflight semantics; external
  // target repositories default to the lightweight warning-only mode.
  const isWorkflowSourceTree = isLoopxWorkflowSourceTree(projectRoot);
  const preflightEnv = isWorkflowSourceTree
    ? { ...process.env, LOOPX_PREFLIGHT_STRICT: '1' }
    : process.env;

  // Branch is a cheap sync read; it is part of the cache fingerprint.
  let branch = '';
  try {
    branch = execFileSync('git', ['-C', projectRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim();
  } catch (_) {}

  const fingerprint = doctorCacheFingerprint({
    projectRoot, workflowRoot, branch, mode: authMode, hasGh,
  });
  const cached = readDoctorCache(projectRoot);
  const cacheHit = Boolean(cached && cached.fingerprint === fingerprint);
  const replay = cacheHit ? cached : null;

  process.stdout.write('==> [1/4] 运行流水线前置哨兵体检 (Preflight Sentinel)...\n');

  let baseRef = '';
  try { baseRef = discoverBaseRef(projectRoot); } catch (_) { baseRef = ''; }
  const ident = parseBranchIdentity(branch);
  const cqGoal = ident && ident.kind === 'feature' && ident.feature && baseRef ? `${ident.feature}-goal` : '';

  const [
    preflightRes,
    loopxDocRes,
    loopxStatusRes,
    ghRateRes,
    ghAuthRes,
    trackedRes,
    branchRes,
    gitDirRes,
    gitCommonDirRes,
    capMatrix,
    bpRes,
    cqRes,
  ] = await Promise.all([
    replay && replay.preflight
      ? Promise.resolve({ ...replay.preflight, cached: true })
      : execAsync('bash', [preflightScript], projectRoot, 120000, preflightEnv),
    hasLoopx ? execAsync(loopxEnv, ['doctor', '--format', 'json'], projectRoot) : Promise.resolve(null),
    hasLoopx ? execAsync(loopxEnv, [...regArgs, '--format', 'json', 'status'], projectRoot) : Promise.resolve(null),
    hasGh
      ? (replay && replay.gh_rate ? Promise.resolve({ ...replay.gh_rate, cached: true }) : execAsync('gh', ['api', 'rate_limit'], projectRoot))
      : Promise.resolve(null),
    hasGh
      ? (replay && replay.gh_auth ? Promise.resolve({ ...replay.gh_auth, cached: true }) : execAsync('gh', ['auth', 'status'], projectRoot))
      : Promise.resolve(null),
    execAsync('git', ['-C', projectRoot, 'ls-files'], projectRoot),
    execAsync('git', ['-C', projectRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], projectRoot),
    execAsync('git', ['-C', projectRoot, 'rev-parse', '--git-dir'], projectRoot),
    execAsync('git', ['-C', projectRoot, 'rev-parse', '--git-common-dir'], projectRoot),
    probeCapabilitiesAsync({
      ...(hasLoopx ? { loopxBin: loopxEnv } : { loopxAvailable: false }),
      scope: 'doctor',
    }),
    // Branch protection is the slowest probe (~7-8s). Run it concurrently and
    // replay a cached verdict when the fingerprint is unchanged.
    authMode && fs.existsSync(bpScript)
      ? (replay && replay.branch_protection
        ? Promise.resolve({ ...replay.branch_protection, cached: true })
        : execAsync('bash', [bpScript, '--check', '--mode', authMode], projectRoot, 60000))
      : Promise.resolve(null),
    // change-quality qualification is an advisory diagnostic; fetch it in the
    // same wave instead of serialising another ~0.6s behind the probes.
    hasLoopx && cqGoal
      ? execAsync(loopxEnv, [
        ...regArgs, 'change-quality', 'prepare',
        '--goal-id', cqGoal,
        '--repo-path', projectRoot,
        '--base-ref', baseRef,
        '--format', 'json',
      ], projectRoot, 30000)
      : Promise.resolve(null),
  ]);

  if (!replay || !replay.preflight) {
    if (preflightRes.stdout) process.stdout.write(preflightRes.stdout);
    if (preflightRes.stderr) process.stderr.write(preflightRes.stderr);
  }
  if (preflightRes.status !== 0) {
    process.stderr.write('[-] [FAIL-CLOSED] Preflight 前置体检失败，环境未就绪。\n');
    process.stderr.write(isWorkflowSourceTree
      ? '🛠️ 修复指令: 按上方诊断修复；源码仓可运行 bash scripts/preflight-check.sh --fix 后重试。\n'
      : '🛠️ 修复指令: 按上方诊断修复，或运行 loopx-flow init / loopx-flow doctor 后重试。\n');
    return 1;
  }
  process.stdout.write(preflightRes.cached
    ? '[✓] Preflight 前置体检通过 (缓存命中，5 分钟 TTL)。\n'
    : '[✓] Preflight 前置体检通过。\n');

  process.stdout.write('\n==> [2/4] 并发执行环境、控制面与能力探针体检 (Doctor)...\n');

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

  const ghClass = classifyGhCli(process.env, {
    authStatus: ghAuthRes ? ghAuthRes.status : null,
  });
  if (ghClass.status === 'ready') {
    process.stdout.write('[✓] GitHub CLI 已登录。\n');
  } else if (ghClass.status === 'missing') {
    process.stdout.write(`[WARN] 未检测到 gh CLI。${ghClass.detail}\n`);
  } else {
    process.stdout.write(`[WARN] GitHub CLI 未认证。修复: gh auth login（${ghClass.detail}）\n`);
  }

  // 2. Control Plane consistency
  process.stdout.write('\n==> [3/4] 控制面一致性检查 (runtime route / registry / 运行时工件)...\n');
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

  // ADR status drift (Issue #148 AC-3): a merged ADR that is still Proposed /
  // Draft / status-less is visible drift. It is a WARN only — doctor must stay
  // exit 0 so the advisory scan never blocks the pipeline.
  const adrDir = path.join(projectRoot, 'docs', 'adr');
  if (fs.existsSync(adrDir)) {
    const adrDrift = scanAdrStatusDrift(adrDir);
    if (adrDrift.length) {
      process.stdout.write(`[WARN] ADR 状态漂移（已合入但非 Accepted/Absorbed/Superseded）：${adrDrift.length} 个\n`);
      for (const item of adrDrift) {
        process.stdout.write(`       - docs/adr/${item.file}: ${item.status}\n`);
      }
      cpWarn += adrDrift.length;
    } else {
      process.stdout.write('[✓] ADR 状态一致（全部 Accepted/Absorbed/Superseded）\n');
    }
  }

  // 3. GitHub API budget
  process.stdout.write('\n==> [4/4] GitHub API 预算基线检查 (官方上限 50% 安全基线)...\n');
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
  if (baseRef) process.stdout.write(`[✓] 远程默认基线解析: ${baseRef}\n`);
  else process.stdout.write('[WARN] 无法解析远程默认基线\n');

  if (ident && ident.kind === 'feature' && ident.feature) {
    process.stdout.write(`[i] 当前特性分支: ${branch} (goal=${ident.feature}-goal)\n`);
  }

  // change-quality Goal qualification (REQ-ENV-2 / Design §3.3): doctor is a
  // diagnostic view, so a missing qualification is a WARN with a fix card.
  process.stdout.write('\n==> change-quality 资格与远程默认基线诊断 (GitHub Issue #13)...\n');
  if (hasLoopx && cqGoal) {
    const payload = cqRes && cqRes.status === 0 ? readJsonSafeFromText(cqRes.stdout) : null;
    const disabled = Boolean(payload && (payload.status === 'disabled'
      || (payload.policy && payload.policy.enabled === false)));
    if (!payload || payload.ok === false) {
      process.stdout.write(`[WARN] 无法判定 Goal '${cqGoal}' 的 change-quality 资格（未注册或控制面异常）。\n`);
      process.stdout.write(`       🛠️ 修复: loopx configure-goal --goal-id ${cqGoal} --change-quality-enabled --execute\n`);
      process.stdout.write(`       🛠️ 诊断: loopx change-quality prepare --goal-id ${cqGoal} --base-ref ${baseRef} --format json\n`);
      cpWarn += 1;
    } else if (disabled) {
      process.stdout.write(`[WARN] Goal '${cqGoal}' 未启用 change-quality 资格，check 会在前置阶段 fail-closed。\n`);
      process.stdout.write(`       🛠️ 修复: loopx configure-goal --goal-id ${cqGoal} --change-quality-enabled --execute\n`);
      cpWarn += 1;
    } else {
      process.stdout.write(`[✓] Goal '${cqGoal}' 已启用 change-quality 资格\n`);
    }
  } else if (hasLoopx) {
    process.stdout.write('[i] 当前非 feature/<name> 分支，跳过 Goal 资格诊断（可用: loopx-flow check --goal-id <id> 触发）\n');
  }

  // Capability matrix
  process.stdout.write('\n==> LoopX 能力矩阵 (Required Capability Set · PASS / WARN / BLOCK / UNKNOWN)\n');
  process.stdout.write(`${formatMatrix(capMatrix)}\n`);

  // A1 negotiation resolution summary (AC-S2-3): deterministic cache fingerprint + catalog status.
  try {
    const { buildCacheKey } = require('../negotiation');
    const { createLoopxAdapter } = require('../adapters/loopx');
    const cryptoMod = require('node:crypto');
    const catResult = hasLoopx
      ? createLoopxAdapter({ cwd: projectRoot, env: process.env, bin: loopxEnv || undefined }).listCapabilities()
      : { available: false, payload: null, reason: 'loopx_unavailable' };
    const catalogStatus = catResult.available && catResult.payload
      ? `available (${catResult.payload.capabilities.length} capabilities)`
      : catResult.reason;
    const catalogDigest = catResult.available && catResult.payload
      ? cryptoMod.createHash('sha256').update(JSON.stringify(catResult.payload)).digest('hex')
      : '';
    const cacheKey = buildCacheKey({
      loopxBin: hasLoopx ? (loopxEnv || 'loopx') : '',
      loopxVersion: capMatrix.loopx_version || '',
      catalogDigest,
      protocolSchemas: require('../capability-probe').SCHEMA_WHITELIST || {},
      probeVersion: '1',
    });
    process.stdout.write('\n==> A1 能力协商摘要 (resolution)\n');
    process.stdout.write(`    catalog: ${catalogStatus}\n`);
    process.stdout.write(`    cache_key: ${cacheKey}\n`);
  } catch (_) {}

  // V1.2.1 KR1: keep the repository-level VerifyTree and the LoopX Goal-level
  // AcceptanceTree capability in separate sections with independent labels, so
  // neither status can mask the other.
  const goalAcceptanceEntry = (capMatrix.entries || []).find((entry) => entry && entry.id === 'goal.acceptance') || {};
  const boundaries = describeVerificationBoundaries({
    verifyTree: { status: 'declared', detail: `${VERIFY_TREE_NODES.length} nodes` },
    loopxVersion: capMatrix.loopx_version,
    goalAcceptance: goalAcceptanceEntry,
  });
  process.stdout.write('\n==> 验证面分栏（仓库级 VerifyTree / LoopX base 与 Goal 级 AcceptanceTree）\n');
  process.stdout.write(`${boundaries.text}\n`);

  // Goal 3 S1: optional read-only L2/L3 external attestation consumer (zero intrusion into loopx-verify-trees).
  const { evaluateAttestationGate } = require('../infra/attestation-consumer');
  const attGate = evaluateAttestationGate({
    projectRoot,
    env: process.env,
    expectedCoreVersion: capMatrix.loopx_version || undefined,
  });
  process.stdout.write('\n==> 外部 L2/L3 验证树只读回执 (held_out_verify_tree_attestation_v0)\n');
  if (!attGate.configured) {
    process.stdout.write('[i] 未配置外部 L2/L3 验证树回执（可选门禁，零侵入 loopx-verify-trees）\n');
  } else if (attGate.ok && attGate.identities) {
    const id = attGate.identities;
    process.stdout.write(
      `[✓] 外部回执校验通过: repo=${id.business_repo}@${id.business_repo_sha.slice(0, 10)} `
      + `core=${id.core_version} tree=${id.verify_tree_version} issuer=${id.issuer}\n`,
    );
  } else {
    process.stdout.write(`[WARN] 外部 L2/L3 验证树回执校验失败: ${attGate.errors.join('; ')}\n`);
    cpWarn += 1;
    if (attGate.required) {
      process.stderr.write(`[-] [FAIL-CLOSED] 必需的外部 L2/L3 回执门禁未通过: ${attGate.errors.join('; ')}\n`);
      return 1;
    }
  }

  // Authorization config (ADR-0009): validate before claiming it is legal,
  // then check branch protection against the declared mode.
  if (!authCfg) {
    process.stdout.write(`\n[WARN] 未找到 ${authPath}：authorization_mode 尚未确认\n`);
  } else {
    const authReason = validateAuthConfig(authCfg);
    if (authReason) {
      process.stderr.write(`[-] [FAIL-CLOSED] 授权配置非法: ${authReason}\n`);
      process.stderr.write('🛠️ 修复指令: 修正 loopx-workflow.config.json，或运行 loopx-flow init 重新确认 authorization_mode。\n');
      return 1;
    }
    const mode = authMode;
    process.stdout.write(`\n[✓] 授权配置合法: authorization_mode=${mode}\n`);
    if (!fs.existsSync(bpScript)) {
      process.stdout.write(`[WARN] 缺少分支保护检查脚本: ${bpScript}\n`);
      cpWarn += 1;
    } else if (bpRes && bpRes.status === 0) {
      process.stdout.write(`[✓] 分支保护与 authorization_mode=${mode} 匹配\n`);
    } else if (bpRes) {
      const detail = (bpRes.stderr || bpRes.stdout || '<no output>').trim().slice(0, 300);
      process.stdout.write(`[WARN] 分支保护未满足 authorization_mode=${mode}: ${detail}\n`);
      process.stdout.write(`       🛠️ 修复指令: 运行 loopx-flow doctor 复核；仓库维护者可在 loopx-workflow 源码仓运行 scripts/setup-branch-protection.sh --apply --mode ${mode}\n`);
      cpWarn += 1;
    }
  }

  // Persist a successful advisory snapshot only. A failed preflight must never
  // be cached: the next doctor run has to re-prove the environment.
  if (preflightRes.status === 0) {
    writeDoctorCache(projectRoot, {
      fingerprint,
      created_at: Date.now(),
      preflight: { status: preflightRes.status, stdout: '', stderr: '' },
      gh_auth: ghAuthRes ? { status: ghAuthRes.status } : null,
      gh_rate: ghRateRes ? { status: ghRateRes.status, stdout: ghRateRes.stdout } : null,
      branch_protection: bpRes ? { status: bpRes.status, stdout: bpRes.stdout, stderr: bpRes.stderr } : null,
    });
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

module.exports = { runDoctor, parseAdrStatus, scanAdrStatusDrift, describeVerificationBoundaries };
