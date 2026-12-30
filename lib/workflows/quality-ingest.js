#!/usr/bin/env node
/**
 * Ingests code review outcomes (Default Semantic Review or Alibaba OCR)
 * and 4-gate verification status into LoopX change-quality engine.
 *
 * Output:
 * 1. Formats result conforming to change_quality_agent_result_v2
 * 2. Invokes `loopx change-quality record` and `loopx change-quality verify`
 * 3. Formats and writes `specs/features/<feature>/05-evidence.md` with exact Diff SHA256
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const {
  resolveRepoRoot,
  resolveTmpDir,
  allocateTempArtifactPath,
  createRunDir,
  discoverBaseRef,
  resolveLoopxExecutable,
  sanitizeEvidenceText,
} = require('../paths');
const { parseBranchIdentity } = require('../feature-identity');
const { isDocOnlyRef } = require('./gate-cache');

const SAFE_SLICE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function evidenceRelPath(feature, slice) {
  if (!feature) return '';
  const s = String(slice || '').trim();
  if (s && s !== 'full' && s !== 'spec') {
    if (!SAFE_SLICE_RE.test(s)) {
      throw new Error(`非法 slice 名称: ${JSON.stringify(s)}`);
    }
    return `specs/features/${feature}/evidence/${s}.md`;
  }
  return `specs/features/${feature}/05-evidence.md`;
}

function parseArgs(argv = process.argv.slice(2), cwd = process.cwd(), logErr = (s) => console.error(s)) {
  const args = Array.isArray(argv) ? argv : process.argv.slice(2);
  const options = {
    feature: '',
    slice: '',
    goalId: '',
    reviewJson: '',
    ocrJson: '',
    ocrBlockSeverity: '',
    gateResults: '',
    baseRef: '', // 空值表示在 main() 中按 discoverBaseRef() 解析真实基线
    strict: true,
    exitCode: 0,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--feature' && args[i + 1]) {
      options.feature = args[++i];
    } else if (arg === '--slice' && args[i + 1]) {
      options.slice = args[++i];
    } else if (arg === '--goal-id' && args[i + 1]) {
      options.goalId = args[++i];
    } else if (arg === '--review-json' && args[i + 1]) {
      options.reviewJson = args[++i];
    } else if (arg === '--ocr-json' && args[i + 1]) {
      options.ocrJson = args[++i];
    } else if (arg === '--ocr-block-severity') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) {
        logErr('[BLOCKED] --ocr-block-severity 需要非空值（如 high、high+medium、high+medium+low）。');
        options.exitCode = 2;
        return options;
      }
      options.ocrBlockSeverity = args[++i];
    } else if (arg === '--gate-results' && args[i + 1]) {
      options.gateResults = args[++i];
    } else if (arg === '--base-ref' && args[i + 1]) {
      options.baseRef = args[++i];
    }
  }

  // Infer feature & slice from git branch if omitted (ADR-0030: feature/<name>[/<slice>])
  if (!options.feature || !options.slice) {
    try {
      const branch = execFileSync('git', ['-C', resolveRepoRoot(cwd), 'rev-parse', '--abbrev-ref', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const parsed = parseBranchIdentity(branch);
      if (parsed && parsed.ok) {
        if (!options.feature) options.feature = parsed.feature;
        if (!options.slice && parsed.slice_id && parsed.feature === options.feature) {
          options.slice = parsed.slice_id;
        }
      }
    } catch (_) {}
  }

  if (!options.goalId && options.feature) {
    options.goalId = `${options.feature}-goal`;
  }
  if (!options.feature && !options.goalId) {
    logErr('[BLOCKED] 无法解析 feature 或 --goal-id；拒绝在没有交付身份的情况下生成质量收据（防止写错胶囊）。');
    return null;
  }

  return options;
}

function resolveExactScope(goalId, baseRef, repoRoot, loopxBin, env = process.env) {
  // Authoritative exact-scope resolution via LoopX prepare packet.
  // 必须把解析出的真实基线传给原生命令，否则 loopx 默认值 origin/main 会在 master 主干仓库
  // 以 `fatal: Needed a single rev` 失败（GitHub Issue #13）。
  try {
    const prep = spawnSync(loopxBin || 'loopx', [
      'change-quality', 'prepare',
      '--goal-id', goalId,
      '--repo-path', repoRoot || resolveRepoRoot(process.cwd()),
      '--base-ref', baseRef,
      '--format', 'json'
    ], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
    if (prep.status === 0) {
      const packet = JSON.parse(prep.stdout);
      const scope = packet && packet.scope;
      if (scope && scope.scope_fingerprint) {
        return {
          fingerprint: scope.scope_fingerprint,
          baseCommit: scope.base_commit || '',
          baseRef: scope.base_ref || baseRef,
          status: packet.status || '',
          policyEnabled: packet.policy ? packet.policy.enabled : undefined
        };
      }
    } else {
      console.warn(`[!] LoopX prepare unavailable for goal ${goalId}: ${(prep.stderr || prep.stdout || '').trim().slice(0, 200)}`);
    }
  } catch (err) {
    console.warn(`[!] LoopX prepare failed: ${err.message}`);
  }
  return null;
}

// Goal 未启用 change-quality 资格时，fail-closed 输出诊断卡（原因 + 可执行修复命令）。
function qualificationDiagnostic(goalId, scope) {
  if (!scope || (scope.status !== 'disabled' && scope.policyEnabled !== false)) return false;
  console.error(`\n[-] [FAIL-CLOSED] Goal '${goalId}' 未启用 change-quality 资格，无法生成质量收据。`);
  console.error('[-] 为什么阻断？资格未启用时 loopx change-quality record 会以 "qualification is disabled for this goal" 拒绝。');
  console.error('💡 原因：Goal 的 control_plane.change_quality_qualification.enabled 未打开，收据无法写入。');
  console.error(`🛠️ 修复指令: loopx configure-goal --goal-id ${goalId} --change-quality-enabled --execute`);
  return true;
}

function getScopeDiff(baseCommit, repoRoot) {
  const root = repoRoot || resolveRepoRoot(process.cwd());
  try {
    if (baseCommit) {
      return execFileSync('git', ['-C', root, 'diff', baseCommit], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    }
    return execFileSync('git', ['-C', root, 'diff', 'HEAD'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (_) {
    return '';
  }
}

// 05-evidence 会写回扫描范围内。哈希若包含它自己，每次 check 都会改文件，
// 提交后又让收据的 head 落后。指纹只覆盖证据文件以外的 diff。
function diffExcludingEvidence(diffText, relPath) {
  if (!diffText || !relPath) return diffText || '';
  const chunks = diffText.split(/(?=^diff --git )/m);
  return chunks.filter((chunk) => {
    if (!chunk.startsWith('diff --git ')) return true;
    const header = chunk.split('\n', 1)[0];
    const hit = header.endsWith(`a/${relPath}`) || header.endsWith(`b/${relPath}`);
    return !hit;
  }).join('');
}

// 运行时工件：LoopX/宿主私有状态与锁文件，永不作为收据 reuse 证据。
// 收据只允许引用「本次交付已提交」的源码/文档文件，否则 loopx change-quality record
// 会以 `reuse references unknown evidence: path:<x>` fail-closed（见 ADR-0007）。
function isRuntimeArtifact(relPath) {
  const posix = String(relPath || '').replace(/\\/g, '/');
  if (!posix) return true;
  if (/(^|\/)\.codex(\/|$)/.test(posix)) return true;
  if (/(^|\/)\.loopx(\/|$)/.test(posix)) return true;
  if (/\.lock$/.test(posix)) return true;
  if (/(^|\/)\.DS_Store$/.test(posix)) return true;
  if (/(^|\/)node_modules(\/|$)/.test(posix)) return true;
  return false;
}

// 仅取「已提交」的 exact-scope 变更文件（<base-ref>...HEAD），并过滤运行时工件。
// 与 getScopeDiff() 的差别：后者含工作区改动，会把锁文件/反向前进的分支基线算进证据。
function committedScopeFiles(baseCommit, repoRoot) {
  if (!baseCommit) return [];
  const root = repoRoot || resolveRepoRoot(process.cwd());
  try {
    const out = execFileSync('git', ['-C', root, 'diff', '--name-only', `${baseCommit}...HEAD`], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    return out.split('\n').map((line) => line.trim()).filter(Boolean).filter((f) => !isRuntimeArtifact(f));
  } catch (_) {
    return [];
  }
}

function scanDiffForDefects(diffText) {
  const defects = [];
  // Split the detector literals so this scanner never matches its own source;
  // the previous whole-file exemption also hid real injections in this file.
  const blockerToken = '[BLOCKER' + '_INJECTED]';
  const secretToken = 'HARDCODED_FATAL' + '_SECRET_KEY';
  try {
    const lines = diffText.split('\n');
    let currentFile = 'unknown';

    for (const line of lines) {
      if (line.startsWith('+++ b/')) {
        currentFile = line.replace('+++ b/', '').trim();
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        // Skip test files and the legacy review-script shim.
        if (currentFile.startsWith('tests/') || currentFile.includes('ingest-to-loopx-quality.js')) {
          continue;
        }
        // Detect injected blockers or high-risk patterns
        if (line.includes(blockerToken) || line.includes(secretToken)) {
          defects.push({
            lens: 'security/credentials',
            severity: 'blocker',
            summary: `High risk defect detected in ${currentFile}: dangerous token or explicit blocker injected`,
            file: currentFile,
            line: 1
          });
        }
      }
    }
  } catch (_) {}
  return defects;
}

// ── 四门禁实测结果：check 落盘 → ingest 消费，ingest 绝不重跑门禁（ADR-0011 §2/§3） ──
// typecheck/lint/build/test 是固定证据槽位，不得标 not_applicable；缺结果时写 not_run
// 并让 check 非 0，禁止把缺失结果补写成 passed。
const REQUIRED_GATES = ['typecheck', 'lint', 'build', 'test'];
const GATE_RESULTS_SCHEMA = 'loopx_flow_gate_results_v0';
const GATE_COMMANDS = {
  typecheck: 'npm run typecheck',
  lint: 'npm run lint',
  build: 'npm run build',
  test: 'npm run test'
};
const GATE_COVERAGE = {
  typecheck: '覆盖核心类型与接口定义',
  lint: '语法与格式校验',
  build: '产物构建与 CLI 入口健康度',
  test: '单测套件与独立断言'
};
const GATE_RESIDUAL = {
  typecheck: '无',
  lint: '无',
  build: '无',
  test: '依赖本地环境'
};

// 读取 --gate-results：缺失/不可读/非法 JSON/schema 不符都降级为「没有结果」，
// 由 normalizeGate 统一写 not_run 并让进程非 0（fail-closed，无例外）。
function readGateResults(gateResultsPath) {
  const snapshot = {
    source: gateResultsPath ? String(gateResultsPath) : '',
    error: '',
    head: '',
    entries: {}
  };
  if (!gateResultsPath) {
    snapshot.error = '未提供 --gate-results（ingest 不重跑四门禁，缺结果拒绝写 passed）';
    return snapshot;
  }
  let raw;
  try {
    raw = fs.readFileSync(gateResultsPath, 'utf8');
  } catch (err) {
    snapshot.error = `gate-results 不可读: ${err.message}`;
    return snapshot;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    snapshot.error = `gate-results 不是合法 JSON: ${err.message}`;
    return snapshot;
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.gates)) {
    snapshot.error = 'gate-results 缺少 gates 数组';
    return snapshot;
  }
  if (parsed.schema_version !== undefined && parsed.schema_version !== GATE_RESULTS_SCHEMA) {
    snapshot.error = `gate-results schema_version 不是 ${GATE_RESULTS_SCHEMA}`;
    return snapshot;
  }
  // 四门禁运行时的 head：证据 Head / Freshness 以此为准，避免证据提交本身漂移。
  snapshot.head = typeof parsed.head === 'string' ? parsed.head.trim() : '';
  for (const entry of parsed.gates) {
    if (!entry || typeof entry.name !== 'string' || !entry.name) continue;
    // 同名门禁重复出现时以首次为准，不叠加/不择优。
    if (Object.prototype.hasOwnProperty.call(snapshot.entries, entry.name)) continue;
    snapshot.entries[entry.name] = entry;
  }
  return snapshot;
}

// 门禁归一化（fail-closed）：只有 status=passed 且 exit_code===0 才算 passed；
// 非零真实退出码优先判 failed；其余缺失/未跑/自相矛盾一律 not_run。
function normalizeGate(name, entry) {
  const defaultCommand = GATE_COMMANDS[name] || `npm run ${name}`;
  const coverage = GATE_COVERAGE[name] || '门禁实测';
  const residual = GATE_RESIDUAL[name] || '无';
  if (!entry) {
    return { name, command: defaultCommand, coverage, residual, exitCode: null, status: 'not_run', reason: '门禁结果缺失' };
  }
  const exitCode = typeof entry.exit_code === 'number' && Number.isFinite(entry.exit_code) ? entry.exit_code : null;
  const declared = typeof entry.status === 'string' ? entry.status : '';
  const command = typeof entry.command === 'string' && entry.command.trim() ? entry.command.trim() : defaultCommand;
  if (exitCode !== null && exitCode !== 0) {
    return { name, command, coverage, residual, exitCode, status: 'failed', reason: `真实退出码 ${exitCode}` };
  }
  if (declared === 'failed') {
    return { name, command, coverage, residual, exitCode, status: 'failed', reason: 'status=failed' };
  }
  if (declared === 'passed' && exitCode === 0) {
    return { name, command, coverage, residual, exitCode, status: 'passed', reason: '' };
  }
  return {
    name, command, coverage, residual, exitCode, status: 'not_run',
    reason: declared ? `status=${declared}` : 'status 缺失或未实测'
  };
}

function collectGates(snapshot) {
  return REQUIRED_GATES.map((name) => normalizeGate(name, snapshot.entries[name]));
}

function summarizeGateVerdict(gates) {
  if (gates.some((g) => g.status === 'failed')) return 'failed';
  if (gates.some((g) => g.status !== 'passed')) return 'not_run';
  return 'passed';
}

// LoopX validation.status 只能是 passed/failed/skipped（ADR-0011 §10）：
// not_run/blocked/deferred → skipped + required:true；not_applicable 不进入门禁行。
function toLoopXValidation(gates) {
  return gates.map((g) => ({
    validator: g.name,
    status: g.status === 'passed' ? 'passed' : (g.status === 'failed' ? 'failed' : 'skipped'),
    scope: 'exact_scope',
    required: true
  }));
}

function receiptStatusLabel(gateVerdict) {
  if (gateVerdict === 'passed') return 'PASSING (Strict Mode Verified)';
  if (gateVerdict === 'failed') return 'FAILED (Gate Failures Present)';
  return 'NOT_RUN (Gate Results Missing or Incomplete)';
}

function formatGateExitCode(gate) {
  return gate.exitCode === null ? 'N/A' : String(gate.exitCode);
}

// ── 05-evidence 结构化 16 字段 / 六态 / Freshness（REQ-EVIDENCE-1，V1.2 Wave 1B）──
const EVIDENCE_FIELDS = Object.freeze([
  'Evidence Ref',
  'Status',
  'Oracle',
  'Scope',
  'Real-vs-Mock',
  'Freshness',
  'Linked Receipt',
  'Command',
  'Exit Code',
  'Coverage',
  'Residual Risk',
  'Head',
  'Scope Fingerprint',
  'Contract Revision',
  'Docs Only',
  'Gate Verdict',
]);
// 与 AcceptanceTree 同源的六态：证据既可机检又可投影到分层验证树。
const EVIDENCE_STATES = Object.freeze(['unverified', 'recorded', 'current', 'stale', 'failed', 'unavailable']);

// ADR-0026 第 24 行：AGENTS.md / README.md / skills/** / .github/** 是常驻指令
// 与模板面，不属于文档静态路径；其余交给 gate-cache 的权威判定，避免词表漂移。
const NON_DOC_SURFACE_RE = /^(?:AGENTS\.md|README\.md)$/i;

function isDocOnlyPath(relPath) {
  const posix = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!posix) return false;
  if (NON_DOC_SURFACE_RE.test(posix)) return false;
  if (/^\.github\//.test(posix)) return false;
  if (/^skills\//.test(posix)) return false;
  return isDocOnlyRef(posix);
}

/** @param {string[]} files */
function isDocsOnlyChange(files) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  return list.length > 0 && list.every(isDocOnlyPath);
}

/**
 * 门禁运行 head 与当前 HEAD 之间 package.json / package-lock.json 是否发生 blob 变化。
 * 任一 head 不可用（缺失/相同/非法）时不判定失效，避免把合规 PR 永久标 stale。
 * @param {string} gateHead @param {string} currentHead @param {string} [repoRoot]
 * @returns {boolean}
 */
function packageLockChangedSinceGate(gateHead, currentHead, repoRoot) {
  const from = String(gateHead || '').trim();
  const to = String(currentHead || '').trim();
  if (!from || !to || from === to) return false;
  const root = repoRoot || resolveRepoRoot(process.cwd());
  try {
    const out = execFileSync('git', [
      '-C', root, 'diff', '--name-only', `${from}..${to}`, '--', 'package.json', 'package-lock.json',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return String(out || '').trim().length > 0;
  } catch (_) {
    return false;
  }
}

function gateEvidenceState(gate, context = {}) {
  if (!gate) return 'unverified';
  // package.json / lock 的 blob 变化使全部 Test 行失效（REQ-EVIDENCE-FRESH-1）。
  if (gate.name === 'test' && context.packageLockChanged) return 'stale';
  if (gate.status === 'passed') return 'current';
  if (gate.status === 'failed') return 'failed';
  return 'unverified';
}

function buildStructuredEvidenceRows(context) {
  const head = String(context.headOid || '');
  const fingerprint = context.scope && context.scope.fingerprint ? String(context.scope.fingerprint) : '';
  const contractRevision = String(context.contractRevision || '');
  const docsOnly = context.docsOnly ? 'yes' : 'no';
  return (Array.isArray(context.gates) ? context.gates : []).map((gate) => {
    const status = gateEvidenceState(gate, context);
    return {
      evidenceRef: `REQ-GATE-1:${gate.name}`,
      status,
      oracle: gate.command,
      scope: 'exact_scope',
      realVsMock: 'real',
      // P3-2：Freshness 跟随 Status——stale 证据不得被标成 current。
      freshness: status === 'stale' ? 'stale' : (head ? 'current' : 'unavailable'),
      linkedReceipt: `change-quality:${context.gateVerdict}`,
      command: gate.command,
      exitCode: formatGateExitCode(gate),
      coverage: gate.coverage,
      residualRisk: gate.residual,
      head: head || 'NOT_PROVIDED',
      scopeFingerprint: fingerprint || 'NOT_PROVIDED',
      contractRevision: contractRevision || 'NOT_PROVIDED',
      docsOnly,
      gateVerdict: context.gateVerdict,
    };
  });
}

function buildFreshnessMatrix(context) {
  const head = String(context.headOid || '');
  const fingerprint = context.scope && context.scope.fingerprint ? String(context.scope.fingerprint) : '';
  const docsOnly = Boolean(context.docsOnly);
  const lockChanged = Boolean(context.packageLockChanged);
  return [
    {
      trigger: 'scope_fingerprint',
      observed: fingerprint || 'NOT_PROVIDED',
      state: fingerprint ? 'current' : 'unavailable',
      effect: '指纹漂移会使全部证据投影为 stale',
    },
    {
      trigger: 'headRefOid',
      observed: head || 'NOT_PROVIDED',
      state: head ? 'current' : 'unavailable',
      effect: 'head 漂移会使门禁证据 stale，必须在新 head 重跑',
    },
    {
      trigger: 'contract_revision',
      observed: String(context.contractRevision || 'NOT_PROVIDED'),
      state: context.contractRevision ? 'recorded' : 'unavailable',
      effect: '04-contract.md 变化只走 Gate1 SHA，不使运行期证据自动失效',
    },
    {
      trigger: 'docs-only diff',
      observed: docsOnly ? 'yes' : 'no',
      state: docsOnly ? 'current' : 'recorded',
      effect: '纯 docs / 非契约 *.md 变更不使代码证据失效',
    },
    {
      trigger: 'package.json / package-lock.json',
      observed: lockChanged ? 'changed' : 'unchanged',
      state: lockChanged ? 'stale' : 'current',
      effect: '依赖 blob 变化使全部 Test 行失效',
    },
  ];
}

/**
 * REQ-TRACE-3：02-prd.md 引用的 REQ 若在 03-stories.md 与 04-contract.md 均未追踪，
 * 输出 WARN（不阻断）。没有胶囊目录时返回空数组。
 * @param {string} feature @param {string} repoRoot
 * @returns {string[]}
 */
function collectTraceWarnings(feature, repoRoot) {
  if (!feature) return [];
  const capsuleDir = path.join(repoRoot, 'specs', 'features', feature);
  if (!fs.existsSync(capsuleDir)) return [];
  const read = (name) => {
    const file = path.join(capsuleDir, name);
    try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; } catch (_) { return ''; }
  };
  const reqs = (text) => [...new Set([...String(text || '').matchAll(/REQ-[A-Z0-9-]+/g)].map((m) => m[0]))];
  const prdReqs = reqs(read('02-prd.md'));
  const tracked = new Set([...reqs(read('03-stories.md')), ...reqs(read('04-contract.md'))]);
  return prdReqs
    .filter((req) => !tracked.has(req))
    .map((req) => `REQ-TRACE-3: 未追踪需求 ${req}（02-prd.md 引用，但 03-stories.md/04-contract.md 均未追踪）`);
}

/**
 * 过滤运行态临时 evidence_refs：`.loopx/`、`.codex/`、锁文件、tmp 目录，以及
 * （当已提交清单非空时）不在 exact scope 内的路径。保留 `path:<file>:<line>` 形态。
 * @param {string[]} refs @param {string[]} allowedFiles
 * @returns {string[]}
 */
function filterEvidenceRefs(refs, allowedFiles) {
  const allow = (Array.isArray(allowedFiles) ? allowedFiles : [])
    .map((f) => String(f || '').replace(/\\/g, '/'))
    .filter(Boolean);
  const out = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const raw = String(ref == null ? '' : ref).trim();
    if (!raw) continue;
    const match = raw.match(/^path:(.+?)(?::\d+)?$/);
    const relPath = String(match ? match[1] : raw).replace(/\\/g, '/');
    if (!relPath) continue;
    if (isRuntimeArtifact(relPath)) continue;
    if (/(^|\/)(tmp|temp)(\/|$)/.test(relPath)) continue;
    if (allow.length && !allow.includes(relPath)) continue;
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

/** @param {{evidenceRef:string,status:string,oracle:string,scope:string,realVsMock:string,freshness:string,linkedReceipt:string,command:string,exitCode:string,coverage:string,residualRisk:string,head:string,scopeFingerprint:string,contractRevision:string,docsOnly:string,gateVerdict:string}[]} rows */
function renderStructuredEvidenceTable(rows) {
  const header = `| ${EVIDENCE_FIELDS.join(' | ')} |`;
  const divider = `|${EVIDENCE_FIELDS.map(() => '---').join('|')}|`;
  const body = rows.map((row) => `| ${[
    `\`${row.evidenceRef}\``,
    row.status,
    `\`${row.oracle}\``,
    row.scope,
    row.realVsMock,
    row.freshness,
    row.linkedReceipt,
    `\`${row.command}\``,
    `\`${row.exitCode}\``,
    row.coverage,
    row.residualRisk,
    row.head,
    row.scopeFingerprint,
    row.contractRevision,
    row.docsOnly,
    row.gateVerdict,
  ].join(' | ')} |`).join('\n');
  return [header, divider, body].join('\n');
}

function renderFreshnessMatrix(rows) {
  const header = '| Trigger | Observed | State | Effect |';
  const divider = '|---|---|---|---|';
  const body = rows.map((row) => `| ${row.trigger} | ${row.observed} | ${row.state} | ${row.effect} |`).join('\n');
  return [header, divider, body].join('\n');
}

// ── Goal 3 S2: 本地 Oracle Kind（防伪）、ocr_block_severity 配置化与机械反熵投影 ──
const ORACLE_KINDS = Object.freeze(['proven', 'tested', 'trusted', 'na']);
const VALID_OCR_SEVERITIES = Object.freeze(['high', 'medium', 'low']);
const DEFAULT_OCR_BLOCK_SEVERITIES = Object.freeze(['high', 'medium']);

/**
 * 解析 ocr_block_severity 配置（默认 high+medium 向后兼容；非法值 fail-closed）。
 * @param {string | string[] | null | undefined} raw
 * @returns {string[]}
 */
function parseOcrBlockSeverities(raw) {
  if (raw == null || raw === '') return [...DEFAULT_OCR_BLOCK_SEVERITIES];
  const parts = Array.isArray(raw)
    ? raw.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
    : String(raw).split(/[+,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) {
    const err = new Error('INVALID_OCR_BLOCK_SEVERITY: ocr_block_severity 不能为空');
    /** @type {any} */ (err).code = 'INVALID_OCR_BLOCK_SEVERITY';
    throw err;
  }
  const out = [];
  for (const sev of parts) {
    if (!VALID_OCR_SEVERITIES.includes(sev)) {
      const err = new Error(`INVALID_OCR_BLOCK_SEVERITY: 非法严重度 "${sev}"（允许 ${VALID_OCR_SEVERITIES.join('|')}）`);
      /** @type {any} */ (err).code = 'INVALID_OCR_BLOCK_SEVERITY';
      throw err;
    }
    if (!out.includes(sev)) out.push(sev);
  }
  return out;
}

/**
 * 从 CLI 参数或 loopx-workflow.config.json 解析生效的 ocr_block_severity。
 * @param {string} cliValue
 * @param {string} [repoRoot]
 * @returns {string[]}
 */
function resolveOcrBlockSeverities(cliValue, repoRoot) {
  if (cliValue) return parseOcrBlockSeverities(cliValue);
  if (repoRoot) {
    const cfgPath = path.join(repoRoot, 'loopx-workflow.config.json');
    if (fs.existsSync(cfgPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const configured = cfg && cfg.review && cfg.review.ocr_block_severity;
        if (configured !== undefined) return parseOcrBlockSeverities(configured);
      } catch (err) {
        if (err && /** @type {any} */ (err).code === 'INVALID_OCR_BLOCK_SEVERITY') throw err;
      }
    }
  }
  return [...DEFAULT_OCR_BLOCK_SEVERITIES];
}

/**
 * 本地 Oracle Kind 分类与防伪校验（ADR-0034 Goal 3 S2 / REQ-EVIDENCE-2）。
 * 无有效实证回执时声明 `proven` 一律 fail-closed 抛出 ORACLE_KIND_UNPROVEN。
 * @param {any} gate
 * @param {{ headOid?: string, verifiedAttestation?: any, receiptVerified?: boolean, claimedOracleKind?: string }} [context]
 * @returns {'proven'|'tested'|'trusted'|'na'}
 */
function classifyOracleKind(gate, context = {}) {
  const claimed = String((gate && (gate.oracle_kind || gate.oracleKind)) || context.claimedOracleKind || '').trim().toLowerCase();
  if (claimed && !ORACLE_KINDS.includes(claimed)) {
    const err = new Error(`ORACLE_KIND_INVALID: 非法 oracle_kind "${claimed}"（允许 ${ORACLE_KINDS.join('|')}）`);
    /** @type {any} */ (err).code = 'ORACLE_KIND_INVALID';
    throw err;
  }
  const att = context.verifiedAttestation;
  const attHeadMatches = Boolean(
    att && att.ok === true
    && (!context.headOid || (att.identities && String(att.identities.business_repo_sha || '').toLowerCase() === String(context.headOid).toLowerCase())),
  );
  const hasVerifiedProof = attHeadMatches || context.receiptVerified === true;

  if (claimed === 'proven') {
    if (!hasVerifiedProof) {
      const err = new Error('[FAIL-CLOSED] ORACLE_KIND_UNPROVEN: 无有效实证回执禁止声明 oracle_kind=proven');
      /** @type {any} */ (err).code = 'ORACLE_KIND_UNPROVEN';
      throw err;
    }
    return 'proven';
  }
  if (claimed) return /** @type {'tested'|'trusted'|'na'} */ (claimed);
  if (!gate || gate.status === 'not_run') return 'na';
  if (gate.exitCode !== null && gate.exitCode !== undefined && (gate.status === 'passed' || gate.status === 'failed')) {
    return attHeadMatches && gate.status === 'passed' ? 'proven' : 'tested';
  }
  if (gate.status === 'passed' || gate.status === 'failed') return 'trusted';
  return 'na';
}

/**
 * 基于真实 git diff 统计与守卫结果生成反熵机械投影（取代硬编码口号）。
 * @param {{ diffText?: string, ratchetStatus?: 'pass'|'fail'|'not_measured', orphanViolations?: number|null, shortcutViolations?: number|null }} [input]
 */
function buildAntiEntropyProjection(input = {}) {
  const diffText = typeof input.diffText === 'string' ? input.diffText : '';
  const hasDiff = diffText.length > 0;
  let filesAdded = 0;
  let filesModified = 0;
  let filesDeleted = 0;
  let linesAdded = 0;
  let linesDeleted = 0;
  if (hasDiff) {
    const chunks = diffText.split(/(?=^diff --git )/m).filter((c) => c.startsWith('diff --git '));
    for (const chunk of chunks) {
      if (/^new file mode /m.test(chunk)) filesAdded += 1;
      else if (/^deleted file mode /m.test(chunk)) filesDeleted += 1;
      else filesModified += 1;
      for (const line of chunk.split('\n')) {
        if (line.startsWith('+') && !line.startsWith('+++')) linesAdded += 1;
        else if (line.startsWith('-') && !line.startsWith('---')) linesDeleted += 1;
      }
    }
  }
  const ratchetStatus = input.ratchetStatus || 'not_measured';
  const orphanViolations = typeof input.orphanViolations === 'number' ? input.orphanViolations : null;
  const shortcutViolations = typeof input.shortcutViolations === 'number' ? input.shortcutViolations : null;
  const measured = hasDiff || ratchetStatus !== 'not_measured' || orphanViolations !== null || shortcutViolations !== null;
  return {
    measured,
    files_added: filesAdded,
    files_modified: filesModified,
    files_deleted: filesDeleted,
    lines_added: linesAdded,
    lines_deleted: linesDeleted,
    net_lines: linesAdded - linesDeleted,
    ratchet_status: ratchetStatus,
    orphan_violations: orphanViolations,
    shortcut_violations: shortcutViolations,
  };
}

/** @param {ReturnType<typeof buildAntiEntropyProjection> | null | undefined} projection */
function formatAntiEntropyLine(projection) {
  if (!projection || !projection.measured) {
    return '`NOT_MEASURED`（未提供 diff/守卫实测数据，禁止使用静态口号替代）';
  }
  const netSign = projection.net_lines > 0 ? `+${projection.net_lines}` : String(projection.net_lines);
  const orphanLabel = projection.orphan_violations === null ? 'not_measured' : String(projection.orphan_violations);
  const shortcutLabel = projection.shortcut_violations === null ? 'not_measured' : String(projection.shortcut_violations);
  return `\`files(+${projection.files_added}/~${projection.files_modified}/-${projection.files_deleted}), lines(+${projection.lines_added}/-${projection.lines_deleted}, net=${netSign}), ratchet=${projection.ratchet_status}, orphan=${orphanLabel}, shortcut=${shortcutLabel}\``;
}

// 05-evidence.md 由 ingest 生成（禁止手写覆盖）：逐门禁写真实退出码 + gate-results 来源。
function buildEvidenceContent(context) {
  const gateRows = context.gates.map((gate) => {
    const kind = classifyOracleKind(gate, {
      headOid: context.headOid,
      verifiedAttestation: context.verifiedAttestation,
      receiptVerified: context.receiptVerified,
    });
    return `| \`${gate.name}\` | \`${gate.command}\` | \`${formatGateExitCode(gate)}\` | ${gate.status} | ${gate.coverage} | \`${gate.command}\` | \`${kind}\` | exact_scope | real | ${gate.residual} |`;
  }).join('\n');
  const sourceLabel = context.gateSnapshot.error ? 'NOT_PROVIDED' : GATE_RESULTS_SCHEMA;
  const gateWarning = context.gateSnapshot.error
    ? `- **Gate Results Warning**: \`${context.gateSnapshot.error}\`\n`
    : '';
  const antiEntropyLine = formatAntiEntropyLine(context.antiEntropy);

  const sliceLine = context.slice && context.slice !== 'full' && context.slice !== 'spec'
    ? `- **Delivery Slice**: \`${context.slice}\`\n`
    : '';

  return `# Quality & Verification Evidence: ${context.feature}${context.slice && context.slice !== 'full' && context.slice !== 'spec' ? ` (slice: ${context.slice})` : ''}

## 1. LoopX 质量凭据 (Change Quality Receipt)
- **Status**: \`${receiptStatusLabel(context.gateVerdict)}\`
${sliceLine}- **Review Engine**: \`${context.reviewSource}\`
- **Diff SHA256 (scan scope)**: \`${context.diffSha256}\`
- **Receipt Chain**: \`Fail-Closed (prepare -> record -> verify, gate re-verified in check [3/3])\`
- **LoopX Scope Fingerprint**: see the LoopX change-quality receipt

## 2. 代码审查结论 (Code Review Insights)
- **Reviewer**: \`${context.reviewSource}\`
- **Blocker 缺陷数**: \`${context.blockerCount}\`
- **Warnings / Advisory**: \`${context.warningCount}\`
- **反熵增机械投影**: ${antiEntropyLine}

## 3. 本地四大硬门禁实测 (4-Slot Fresh Evidence)
- **Gate Results Source**: \`${sourceLabel}\`
- **Gate Results Schema**: \`${GATE_RESULTS_SCHEMA}\`
- **Gate Verdict**: \`${context.gateVerdict}\`
${gateWarning}
| 门禁动作 | 命令 | 退出码 | 实测状态 | 覆盖说明 | Oracle | Oracle Kind | Scope | Real-vs-Mock | 残余风险与假设 |
|---|---|---|---|---|---|---|---|---|---|
${gateRows}

## 4. 结构化证据合同 (16-Field Evidence Contract)
> 可机检字段固定 16 列；Status 六态：${EVIDENCE_STATES.join(' | ')}。四门禁的 Real-vs-Mock 必须为 real。

${renderStructuredEvidenceTable(buildStructuredEvidenceRows(context))}

## 5. 证据新鲜度失效矩阵 (Freshness Invalidation Matrix)

${renderFreshnessMatrix(buildFreshnessMatrix(context))}

## 6. 需求追溯 (REQ-TRACE-3)

${Array.isArray(context.traceWarnings) && context.traceWarnings.length
    ? context.traceWarnings.map((w) => `- **WARN**: ${w}`).join('\n')
    : '- 无未追踪需求 WARN（02-prd.md 的 REQ 均已在 03-stories.md / 04-contract.md 追踪，或胶囊未提供）。'}
`;
}

// 仅在 feature 胶囊目录存在时写证据；多 PR 切片写 specs/features/<f>/evidence/<slice>.md 避免并发争写 05-evidence.md（ADR-0030 决策 7）。
function writeEvidence(opts, content, repoRoot) {
  const root = repoRoot || resolveRepoRoot(process.cwd());
  const capsuleDir = path.join(root, 'specs', 'features', opts.feature);
  if (!fs.existsSync(capsuleDir)) {
    return '';
  }
  const rel = evidenceRelPath(opts.feature, opts.slice);
  const evidencePath = path.join(root, rel);
  fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
  fs.writeFileSync(evidencePath, sanitizeEvidenceText(content, { repoRoot: root }), 'utf8');
  return evidencePath;
}

function runQualityIngest(argv = process.argv.slice(2), io = {}) {
  const cwd = io.cwd || process.cwd();
  const env = io.env || process.env;
  const out = typeof io.stdout === 'function' ? io.stdout : (s) => process.stdout.write(s);
  const err = typeof io.stderr === 'function' ? io.stderr : (s) => process.stderr.write(s);
  const log = (s) => out(`${s}\n`);
  const logErr = (s) => err(`${s}\n`);
  const opts = parseArgs(argv, cwd, logErr);
  if (!opts) return 1;
  if (opts.exitCode) return opts.exitCode;
  const repoRoot = resolveRepoRoot(cwd);
  const resolvedLoopx = resolveLoopxExecutable(env);
  const loopxBin = resolvedLoopx.ok ? resolvedLoopx.bin : '';
  log(`[LoopX Quality Ingestion] Processing for feature: ${opts.feature || 'default'}, goal: ${opts.goalId || 'default'}`);

  // 0. 解析真实远程默认基线（GitHub Issue #13）；显式 --base-ref 优先。
  let baseRef;
  try {
    baseRef = opts.baseRef || discoverBaseRef(repoRoot);
  } catch (e) {
    logErr(`[BLOCKED] ${e.message}`);
    return 1;
  }
  log(`[✓] Trunk baseline resolved: ${baseRef}`);

  const risks = [];
  let reviewSource = 'Default Semantic Review';
  let blockerCount = 0;
  let warningCount = 0;

  // 0.1 Resolve LoopX authoritative exact-scope (fingerprint + base) when goal is bound
  const scope = (opts.goalId && loopxBin) ? resolveExactScope(opts.goalId, baseRef, repoRoot, loopxBin, env) : null;
  if (scope) {
    log(`[✓] Exact-scope resolved: fingerprint=${scope.fingerprint.slice(0, 12)}... base=${scope.baseRef}@${scope.baseCommit.slice(0, 10)}`);
  }
  // 资格未启用时前置 fail-closed，不必等到 record 阶段才失败。
  const qualDiag = qualificationDiagnostic(opts.goalId, scope);
  if (qualDiag) {
    logErr(qualDiag);
    return 1;
  }
  const scopeDiff = getScopeDiff(scope && scope.baseCommit, repoRoot);
  const evidenceRel = evidenceRelPath(opts.feature, opts.slice);
  const hashedDiff = diffExcludingEvidence(scopeDiff, evidenceRel);
  const diffSha256 = crypto.createHash('sha256').update(hashedDiff || 'clean').digest('hex');
  // 证据 Head 只取「四门禁实际运行时的 head」（gate-results 记录），而不是 ingest
  // 现场的 HEAD：提交 05-evidence 本身会移动 HEAD，不应让证据字节漂移。
  // 提交范围内的变更文件（用于 docs-only / 依赖 blob / Freshness 判定），过滤运行态工件。
  const committedChangedFiles = scope && scope.baseCommit ? committedScopeFiles(scope.baseCommit, repoRoot) : [];
  const scopedChangedFiles = committedChangedFiles.filter((f) => f !== evidenceRel);
  const docsOnly = isDocsOnlyChange(scopedChangedFiles);
  // 依赖 blob 漂移只看「门禁运行 head → 当前 HEAD」：合法修改 package.json 并在
  // 该 HEAD 跑通四门禁的 PR 必须保持 current；门禁之后又改依赖才 stale（P2-3）。
  const gateSnapshot = readGateResults(opts.gateResults);
  let currentHead = '';
  try {
    currentHead = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (_) {}
  const packageLockChanged = packageLockChangedSinceGate(gateSnapshot.head, currentHead, repoRoot);
  let contractRevision = '';
  if (opts.feature) {
    const contractFile = path.join(repoRoot, 'specs', 'features', opts.feature, '04-contract.md');
    try {
      if (fs.existsSync(contractFile)) contractRevision = crypto.createHash('sha256').update(fs.readFileSync(contractFile)).digest('hex');
    } catch (_) { contractRevision = ''; }
  }
  const traceWarnings = collectTraceWarnings(opts.feature, repoRoot);
  for (const warning of traceWarnings) console.warn(`[WARN] ${warning}`);

  // 1. Process Alibaba OCR JSON if provided (configurable ocr_block_severity, default high+medium)
  let ocrBlockSeverities = [...DEFAULT_OCR_BLOCK_SEVERITIES];
  try {
    ocrBlockSeverities = resolveOcrBlockSeverities(opts.ocrBlockSeverity, repoRoot);
  } catch (err) {
    logErr(`[BLOCKED] ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  if (opts.ocrJson && fs.existsSync(opts.ocrJson)) {
    reviewSource = 'Escalated Alibaba OCR Audit';
    try {
      const ocrData = JSON.parse(fs.readFileSync(opts.ocrJson, 'utf8'));
      const comments = ocrData.comments || [];
      for (const c of comments) {
        const sev = (c.severity || 'low').toLowerCase();
        if (ocrBlockSeverities.includes(sev)) {
          blockerCount++;
          risks.push({
            lens: 'security/release',
            severity: 'blocker',
            summary: `[OCR ${sev.toUpperCase()}] ${c.comment || 'Defect detected'}`,
            evidence_refs: [`path:${c.path || 'unknown'}:${c.line || 1}`]
          });
        } else {
          warningCount++;
          risks.push({
            lens: 'quality/simplification',
            severity: 'warning',
            summary: `[OCR ${sev.toUpperCase()}] ${c.comment || 'Advisory comment'}`,
            evidence_refs: [`path:${c.path || 'unknown'}:${c.line || 1}`]
          });
        }
      }
    } catch (err) {
      console.warn(`[!] Failed to parse OCR JSON: ${err.message}`);
    }
  }

  // 2. Process Default Review JSON if provided
  if (opts.reviewJson && fs.existsSync(opts.reviewJson)) {
    try {
      const revData = JSON.parse(fs.readFileSync(opts.reviewJson, 'utf8'));
      const defects = revData.defects || revData.actionable_defects || [];
      for (const d of defects) {
        blockerCount++;
        risks.push({
          lens: d.lens || 'type_api_boundary',
          severity: 'blocker',
          summary: d.summary || d.comment || 'Contract violation',
          evidence_refs: [`path:${d.path || d.file || 'unknown'}:${d.line || 1}`]
        });
      }
    } catch (err) {
      console.warn(`[!] Failed to parse Review JSON: ${err.message}`);
    }
  }

  // 3. Fallback: Dynamic Git Diff Semantic Analysis if no external JSON was provided
  if (!opts.ocrJson && !opts.reviewJson) {
    const diffDefects = scanDiffForDefects(scopeDiff);
    for (const d of diffDefects) {
      blockerCount++;
      risks.push({
        lens: d.lens,
        severity: 'blocker',
        summary: d.summary,
        evidence_refs: [`path:${d.file}:${d.line}`]
      });
    }
  }

  // 3.5 Fail-closed gate: blocker defects must never reach receipt recording
  if (blockerCount > 0) {
    logErr(`\n[BLOCKED] Quality Gate Failed: ${blockerCount} blocker defects detected!`);
    logErr('[BLOCKED] Fix the blocker defects before recording a change-quality receipt.');
    return 1;
  }

  // 3.6 四门禁实测结果（check 落盘 → ingest 消费）：缺结果或任一门禁失败必须先写
  //     真实证据再非 0；绝不记录 passed 收据，也绝不把缺失结果补写成 passed。
  const gates = collectGates(gateSnapshot);
  const gateVerdict = summarizeGateVerdict(gates);
  const antiEntropy = buildAntiEntropyProjection({ diffText: hashedDiff });
  const evidenceContext = {
    feature: opts.feature,
    slice: opts.slice,
    headOid: String(gateSnapshot.head || ''),
    reviewSource,
    blockerCount,
    warningCount,
    diffSha256,
    scope,
    gateSnapshot,
    gates,
    gateVerdict,
    docsOnly,
    packageLockChanged,
    contractRevision,
    traceWarnings,
    antiEntropy,
  };

  if (gateVerdict !== 'passed') {
    if (gateSnapshot.error) {
      logErr(`[!] ${gateSnapshot.error}；四门禁按 not_run 处理。`);
    }
    if (opts.feature) {
      const nonPassingEvidence = writeEvidence(opts, buildEvidenceContent(evidenceContext), repoRoot);
      if (nonPassingEvidence) {
        logErr(`[!] 已写入非全绿证据: ${nonPassingEvidence}`);
      }
    }
    const failedGates = gates.filter((g) => g.status === 'failed');
    const notRunGates = gates.filter((g) => g.status !== 'passed' && g.status !== 'failed');
    const detailParts = [];
    if (failedGates.length > 0) {
      detailParts.push(`failed: ${failedGates.map((g) => `${g.name}(exit=${formatGateExitCode(g)})`).join(', ')}`);
    }
    if (notRunGates.length > 0) {
      detailParts.push(`not_run: ${notRunGates.map((g) => g.name).join(', ')}`);
    }
    logErr(`\n[BLOCKED] 四门禁未全绿 (${gateVerdict}): ${detailParts.join(' | ') || '无实测结果'}`);
    logErr('[BLOCKED] ingest 只消费 check 的四门禁退出码；缺结果或失败时拒绝写 passed 收据。');
    return 1;
  }

  // 4. Assemble change_quality_agent_result_v2 payload
  const changedFiles = [];
  for (const m of scopeDiff.matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)) {
    if (!changedFiles.includes(m[2])) changedFiles.push(m[2]);
  }
  // 证据 refs 必须落在「已提交 exact scope」内；工作区 diff 里的运行时锁文件与
  // 落后基线的反向改动都在此被过滤（否则 record 会 fail-closed）。
  const committedFiles = committedChangedFiles;
  if (!opts.feature && committedFiles.length === 0 && changedFiles.length === 0) {
    logErr('[BLOCKED] Issue 修复路径没有可锚定的变更文件（committed/changed 均为空），拒绝用 package.json 冒充证据。');
    return 1;
  }
  // 运行态临时 evidence_refs 一律过滤，避免把 .loopx/ 锁/ tmp 路径写进收据。
  const allowedEvidenceFiles = [...committedFiles, ...changedFiles.map((f) => String(f).trim())];
  for (const risk of risks) {
    if (Array.isArray(risk.evidence_refs)) {
      risk.evidence_refs = filterEvidenceRefs(risk.evidence_refs, allowedEvidenceFiles);
    }
  }
  const fallbackRefs = evidenceRel
    ? [`path:${evidenceRel}`]
    : [];
  const groundedRefs = committedFiles.length > 0
    ? committedFiles.slice(0, 3).map(f => `path:${f}`)
    : (changedFiles.length > 0
      ? changedFiles.map(f => String(f).trim()).filter(f => !isRuntimeArtifact(f)).slice(0, 3).map(f => `path:${f}`)
      : fallbackRefs);

  const qualityResult = {
    schema_version: 'change_quality_agent_result_v2',
    reviewed_final_scope: true,
    reuse: {
      outcome: 'retained',
      summary: 'Reused established helpers, types, and durable knowledge across the exact scope',
      evidence_refs: groundedRefs
    },
    simplification: {
      outcome: 'retained',
      summary: formatAntiEntropyLine(antiEntropy),
      evidence_refs: groundedRefs,
      safe_fix_applied: false
    },
    risks,
    // 只翻译实测结果：passed→passed；failed→failed；not_run→skipped+required:true。
    validation: toLoopXValidation(gates)
  };
  if (scope) {
    qualityResult.scope_fingerprint = scope.fingerprint;
  }

  const runDir = createRunDir('change-quality', repoRoot);
  const tempResultPath = runDir.file('agent-result.json');
  fs.writeFileSync(tempResultPath, JSON.stringify(qualityResult, null, 2));
  log(`[✓] Generated standardized quality payload: ${tempResultPath}`);

  // 5. Update specs/features/<feature>/05-evidence.md BEFORE recording.
  //    Order matters: any file write after record/verify would drift the
  //    exact-scope fingerprint and break the strict verification gate.
  if (opts.feature) {
    const evidencePath = writeEvidence(opts, buildEvidenceContent(evidenceContext), repoRoot);
    if (evidencePath) {
      log(`[✓] Synced quality evidence to: ${evidencePath}`);
    }
  }

  // 5.5 Re-resolve the exact scope AFTER evidence writeback so the recorded
  //     fingerprint matches the final working tree state (no drift).
  let receiptRecorded = false;
  let receiptVerified = false;
  let loopxError = '';

  if (loopxBin && opts.goalId) {
    try {
      const finalScope = resolveExactScope(opts.goalId, baseRef, repoRoot, loopxBin, env);
      if (finalScope && (!scope || finalScope.fingerprint !== scope.fingerprint)) {
        qualityResult.scope_fingerprint = finalScope.fingerprint;
        fs.writeFileSync(tempResultPath, JSON.stringify(qualityResult, null, 2));
        log(`[✓] Scope fingerprint refreshed after evidence writeback: ${finalScope.fingerprint.slice(0, 12)}...`);
      }

      log(`==> [LoopX] Recording receipt into goal: ${opts.goalId}...`);
      const rec = spawnSync(loopxBin, [
        'change-quality', 'record',
        '--goal-id', opts.goalId,
        '--repo-path', repoRoot,
        '--base-ref', baseRef,
        '--result-json', tempResultPath,
        '--execute',
        '--format', 'json'
      ], { encoding: 'utf8', env });

      if (rec.status === 0) {
        receiptRecorded = true;
        log(`[✓] LoopX Quality Receipt recorded successfully.`);
      } else {
        loopxError = (rec.stderr || rec.stdout || '').trim();
        logErr(`[BLOCKED] LoopX change-quality record failed: ${loopxError.slice(0, 400)}`);
        return 1;
      }

      log(`==> [LoopX] Verifying receipt...`);
      const ver = spawnSync(loopxBin, [
        'change-quality', 'verify',
        '--goal-id', opts.goalId,
        '--repo-path', repoRoot,
        '--base-ref', baseRef,
        '--format', 'json'
      ], { encoding: 'utf8', env });

      if (ver.status !== 0) {
        loopxError = (ver.stderr || ver.stdout || '').trim();
        logErr(`[BLOCKED] LoopX change-quality verify failed: ${loopxError.slice(0, 400)}`);
        return 1;
      }
      try {
        const verdict = JSON.parse(ver.stdout);
        if (verdict && verdict.ok === false) {
          logErr(`[BLOCKED] LoopX change-quality verify reports failure: ${JSON.stringify(verdict).slice(0, 300)}`);
          return 1;
        }
      } catch (_) {
        // Non-JSON verdict: keep legacy tolerant behavior for mock environments
      }
      receiptVerified = true;
      log(`[✓] LoopX Quality Receipt strictly verified.`);
    } catch (e) {
      loopxError = e.message;
    }
  }

  if (!receiptVerified) {
    logErr('[BLOCKED] 严格收据未验证（loopx 缺失或 record/verify 未完成），禁止打印 PASSED。');
    return 1;
  }
  log(`\n[PASSED] Code Review and LoopX Quality Ingestion 100% Passed.`);
  return 0;
}

function main() {
  const code = runQualityIngest(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}

module.exports = {
  main,
  runQualityIngest,
  isRuntimeArtifact,
  committedScopeFiles,
  discoverBaseRef,
  resolveTmpDir,
  allocateTempArtifactPath,
  evidenceRelPath,
  scanDiffForDefects,
  EVIDENCE_FIELDS,
  EVIDENCE_STATES,
  ORACLE_KINDS,
  VALID_OCR_SEVERITIES,
  DEFAULT_OCR_BLOCK_SEVERITIES,
  parseOcrBlockSeverities,
  resolveOcrBlockSeverities,
  classifyOracleKind,
  buildAntiEntropyProjection,
  formatAntiEntropyLine,
  gateEvidenceState,
  buildStructuredEvidenceRows,
  buildFreshnessMatrix,
  collectTraceWarnings,
  filterEvidenceRefs,
  isDocsOnlyChange,
  packageLockChangedSinceGate,
  renderStructuredEvidenceTable,
  renderFreshnessMatrix,
  buildEvidenceContent,
};
