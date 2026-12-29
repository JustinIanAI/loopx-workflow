'use strict';
/**
 * 集中式 LoopX 三层能力探针（ADR-0010 决策 4 / ADR-0015 决策 4）。
 * 第 1 层：真实子命令 `--help` 的必填 Flag / 子命令签名；第 2 层：`schema_version` 白名单；
 * 第 3 层：`loopx --version` 软提示。BLOCK / WARN 成员只登记在这里，doctor 与各 L0 命令共用。
 * 探测口径取自金丝雀锚点 `loopx 2.4.4`（loopx-project/loopx@v2.4.4）的真实帮助输出；
 * 兼容区间 `>=2.3.0 <3.0.0`（保留已验证下限 2.3.0，所有 2.x 小版本按区间兼容，3.x 仅软提示）。
 *
 * 术语边界（V1.2.1 KR1）：本探针里的 `goal.acceptance` 探测的是 LoopX 原生
 * Goal 级 `AcceptanceTree`（`loopx goal-acceptance`），与仓库级 `VerifyTree`
 * （`lib/domain/verify-tree.js`）是两个独立能力面，不得混称。
 */
const { spawnSync, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveLoopxAvailability } = require('./paths');

const ANCHOR = {
  version: '2.4.4',
  compatibleRange: '>=2.3.0 <3.0.0',
  ref: 'loopx-project/loopx@v2.4.4',
  allows(version) {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || ''));
    const r = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)\.(\d+)\.(\d+)$/.exec(this.compatibleRange);
    if (!m || !r) return false;
    const x = Number(m[1]) * 1e6 + Number(m[2]) * 1e3 + Number(m[3]);
    const lo = Number(r[1]) * 1e6 + Number(r[2]) * 1e3 + Number(r[3]);
    const hi = Number(r[4]) * 1e6 + Number(r[5]) * 1e3 + Number(r[6]);
    return x >= lo && x < hi;
  },
};
const P = (argv, required, choices) => ({ argv, required, choices: choices || {} });
const C = (id, tier, commands, signal, probes, impact, cli) => ({ id, tier, commands, signal, probes, impact, cli });

const CAPABILITIES = [
  C('goal.bootstrap', 'BLOCK', ['feature'], 'loopx bootstrap --help', [
    P(['bootstrap', '--help'], ['--goal-id', '--state-file'])
  ], 'feature 创建与 Goal 绑定'),
  C('todo.lease', 'BLOCK', ['todo'], 'loopx todo claim|complete --help', [
    P(['todo', 'claim', '--help'], ['--goal-id', '--todo-id', '--agent-id', '--claimed-by', '--claim-operation-id']),
    P(['todo', 'complete', '--help'], ['--claim-operation-id'])
  ], 'todo claim / todo done 受管执行'),
  C('todo.user_gate', 'BLOCK', ['todo'], 'loopx todo add|complete --help', [
    P(['todo', 'add', '--help'], ['--required-write-scope', '--task-domain', '--task-repository', '--validation-command', '--operation-id', '--task-class', '--decision-scope', '--global-gate']),
    P(['todo', 'complete', '--help'], ['--decision-outcome'])
  ], 'User Gate Todo 注入与受管完成'),
  C('todo.plan', 'BLOCK', ['todo'], 'loopx todo plan --help', [
    P(['todo', 'plan', '--help'], ['--goal-id', '--agent-id', '--text'])
  ], 'todo plan 只读规划检查点（ADR-0030）'),
  C('change-quality.strict-receipt', 'BLOCK', ['check'], 'loopx change-quality prepare|record|verify --help', [
    P(['change-quality', 'prepare', '--help'], ['--goal-id', '--base-ref']),
    P(['change-quality', 'record', '--help'], ['--goal-id', '--result-json', '--execute', '--base-ref']),
    P(['change-quality', 'verify', '--help'], ['--goal-id'])
  ], 'check 严格质量收据准备/写入/核验'),
  C('pr-review.merge-readiness', 'BLOCK', ['review', 'merge'], 'loopx pr-review --help', [
    P(['pr-review', '--help'], ['--check-merge-readiness'])
  ], 'review / merge 合并就绪核验'),
  C('pr-review.check-result', 'BLOCK', ['review'], 'loopx pr-review --help', [
    P(['pr-review', '--help'], ['--check-result'])
  ], 'review 审查结论核验'),
  C('goal.lifecycle', 'BLOCK', ['merge'], 'loopx goal-lifecycle|sync-global --help', [
    P(['goal-lifecycle', '--help'], ['--goal-id', '--operation'], { '--operation': ['stop', 'resume'] }),
    P(['sync-global', '--help'], ['--goal-id'])
  ], 'merge 后 Goal 收尾与全局同步'),
  C('issue-fix.feasibility', 'BLOCK', ['issue'], 'loopx issue-fix --help', [
    P(['issue-fix', '--help'], ['feasibility'])
  ], 'issue 缺陷可行性裁决（缺失即 issue 非 0）'),
  C('issue-fix.workflow-plan', 'WARN', ['issue'], 'loopx issue-fix workflow-plan --help', [
    P(['issue-fix', 'workflow-plan', '--help'], [
      '--repo-path', '--base-branch', '--issue-branch', '--no-write-domain-state', '--format'
    ])
  ], 'issue dry-run 计划输出（缺失时仍可输出 feasibility 路由）'),
  C('issue-fix.caller-repo-branch', 'WARN', ['issue'], 'loopx issue-fix caller-repo-branch --help', [
    P(['issue-fix', 'caller-repo-branch', '--help'], [
      '--repo-path', '--repo', '--issue-ref', '--base-branch', '--issue-branch',
      '--validation-command', '--execute'
    ])
  ], 'issue --execute 建/领修复分支（缺失时 --execute 非 0）'),
  C('integration-branch', 'BLOCK', ['integrate'], 'loopx integration-branch --help', [
    P(['integration-branch', '--help'], ['configure', 'status', 'sync'])
  ], 'integrate 集成分支预演（缺失即 integrate 非 0）'),
  C('goal.acceptance', 'WARN', [], 'loopx goal-acceptance --help', [
    // `--execute` 是「真的执行验收」的唯一开关：2.3.0 无此 flag 时 verify 只返回
    // planned（executed:false），编排层若静默回退就是 fail-open（#130 R3 P1）。
    P(['goal-acceptance', '--help'], ['--goal-id', '--execute'])
  ], '可选 Goal 级 AcceptanceTree（loopx goal-acceptance 原生动态验收）探针（默认 WARN 降级）'),
  C('gh.cli', 'BLOCK', ['pr', 'review', 'merge', 'issue', 'release-approve'], 'gh --version', [], 'GitHub PR / Review / Merge / Issue 事实读写', 'gh')
];

// 第 2 层：编排层真实读取的 LoopX JSON 载荷白名单（ADR-0015 决策 4）。
// 只登记「本仓库有真实读取点、且读取点已经执行本表校验」的消费方；没有读取点的项
// 一律不登记，避免出现「已登记但不执行」的死代码。`path` 指向载荷内承载 schema 的
// 字段（点号分隔，默认顶层 `schema_version`），取值来自锚点 loopx 2.3.0 实测：
//   - `todo list` 的 schema 在 `projection_envelope.schema_version`（顶层没有 schema_version）；
//   - `agent-directory` / `task-lease inspect` 在顶层 `schema_version`。
// 已删除的登记项与原因（不留空声明）：
// - `todo.update`：loopx-flow 只在修复指令文本里建议该命令，没有任何读取其 JSON 的调用点；
// - `change-quality.record`：仅 ingest 脚本关心退出码，不解析载荷；
// - `pr-review.contract` / `pr-review.result`：由 skills/code-review 的 Node 审查管线读取，
//   入口已对 `pull_request_review_result_v1` 做显式校验（authentic-review.js），不经过 shell wrapper。
// 覆盖边界（不登记 schema_version 白名单，改由 PAYLOAD_CONTRACTS 协商字段契约）：
// - `pr-review --check-merge-readiness`：核心字段 ready / blocking_reasons，新增可选字段仅 advisory；
// - `issue-fix.feasibility`：核心字段 decision.route，新增可选字段仅 advisory；
// 两者由薄适配层统一解析并校验，核心 workflow 只消费稳定核心字段。
const SCHEMA_WHITELIST = {
  status: { path: 'projection_envelope.schema_version', allowed: ['loopx_projection_envelope_v0'] },
  'todo.list': { path: 'projection_envelope.schema_version', allowed: ['loopx_projection_envelope_v0'] },
  'agent-directory': { allowed: ['peer_agent_directory_v0'] },
  'task-lease.inspect': { allowed: ['task_lease_v0'] },
  'todo.add': { allowed: ['loopx_coordination_todo_create_result_v0'] },
  'todo.plan': { allowed: ['loopx_task_planning_v0'] },
  'todo.claim': { allowed: ['loopx_coordination_todo_claim_result_v0'] },
  'todo.complete': { allowed: ['loopx_coordination_todo_terminal_lifecycle_result_v0'] },
  'change-quality.prepare': { allowed: ['change_quality_prepare_packet_v2'] },
  'change-quality.verify': { allowed: ['change_quality_receipt_verification_v2'] },
  'capability.list': { allowed: ['loopx_capability_catalog_v0'] },
  'capability.show': { allowed: ['loopx_capability_detail_v0'] }
};

// 非 schema_version 型载荷契约：某些 LoopX 2.3.0 输出没有 `schema_version` 字段，
// 只能用上游真实字段识别。`goal-acceptance verify` 即此类：
//   - `control_plane/goals/acceptance.py:523-543` 的 `public_goal_acceptance` 只投影
//     `ok/status/goal_id/provider_revision/... /goal_acceptance_contract`，**没有** schema_version；
//   - `verify_goal_acceptance` 在执行后追加 `executed`、`checks_passed`、`acceptance_ready`；
//     未执行（`--execute` 缺失）时返回 `status:"planned"` + `executed:false`（acceptance.py:573-576）。
// 因此本契约只认真实字段，禁止伪造 schema_version；缺失/类型不符归为契约漂移（schema_drift），
// 无法识别为 goal-acceptance 载荷的归为 contract_unrecognized，交给 merge 统一输出 blocking_reasons。
const GOAL_ACCEPTANCE_STATUSES = ['loaded', 'applied', 'recovered', 'replayed', 'planned', 'no_change'];
const PAYLOAD_CONTRACTS = {
  _additive(reason, payload, known, nested = {}, nestedVersions = {}) {
    const extra = []; for (const key of Object.keys(payload)) if (!known.includes(key)) extra.push(key);
    for (const [section, allowed] of Object.entries(nested)) {
      const obj = payload[section], vs = nestedVersions[section]; if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      if (Array.isArray(vs) && Object.prototype.hasOwnProperty.call(obj, 'schema_version') && (typeof obj.schema_version !== 'string' || !vs.includes(obj.schema_version))) return { ok: false, code: 'contract_unrecognized', reason: `未知 ${section}.schema_version=${JSON.stringify(obj.schema_version)}（期望 ${vs.join(' | ')}）` };
      for (const key of Object.keys(obj)) if (!allowed.includes(key)) extra.push(`${section}.${key}`);
    }
    return { ok: true, code: extra.length ? 'schema_additive' : null, advisory: extra.length ? `新增可选字段: ${extra.join(', ')}（已忽略，不阻断）` : '', reason };
  },
  _version(payload, allowed) { const has = Object.prototype.hasOwnProperty.call(payload, 'schema_version'), version = has ? payload.schema_version : null; return !has ? '' : (typeof version === 'string' && allowed.includes(version)) ? '' : `未知 schema_version=${JSON.stringify(version)}（期望 ${allowed.join(' | ') || '无顶层 schema_version'}）`; },
  'pr-review.merge-readiness': {
    id: 'pull_request_merge_readiness_negotiated_v0',
    validate(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, code: 'contract_unrecognized', reason: '载荷不是 JSON 对象' };
      const vErr = PAYLOAD_CONTRACTS._version(payload, ['pull_request_merge_readiness_v0']); if (vErr) return { ok: false, code: 'contract_unrecognized', reason: vErr };
      const obs = payload.readiness_observation && typeof payload.readiness_observation === 'object' && !Array.isArray(payload.readiness_observation) ? payload.readiness_observation : {};
      const reasons = Array.isArray(payload.blocking_reasons) ? payload.blocking_reasons : (Array.isArray(obs.blocking_reasons) ? obs.blocking_reasons : null);
      if (typeof payload.ready !== 'boolean' || !reasons) {
        return { ok: false, code: 'contract_unrecognized', reason: '缺少或类型错误的 ready/blocking_reasons 核心字段（需 ready:boolean 且顶层或 readiness_observation 存在 blocking_reasons:array）' };
      }
      if (payload.ready === true && reasons.length > 0) return { ok: false, code: 'contract_unrecognized', reason: 'ready=true 与非空 blocking_reasons 自相矛盾' };
      const known = ['schema_version', 'ok', 'ready', 'blocking_reasons', 'readiness_observation', 'pr', 'head', 'head_oid', 'base_ref', 'merge_state', 'repository', 'source', 'expected_exact_head', 'observed_exact_head', 'url', 'state', 'mergeability', 'review_decision', 'review_conclusion', 'checks', 'review_threads', 'pr_body_visual_evidence', 'author_owned_commented_approval', 'admin_bypass_required', 'ci_policy', 'wait_for_ci', 'material_state', 'material_fingerprint', 'authority', 'generated_at', 'local_goal_observation_write_performed'];
      return PAYLOAD_CONTRACTS._additive('merge readiness 核心字段匹配', payload, known, { readiness_observation: ['schema_version', 'goal_id', 'repository', 'exact_head', 'material_fingerprint', 'ready', 'blocking_reasons', 'observed_at'] }, { readiness_observation: ['pull_request_merge_readiness_observation_v0'] });
    }
  },
  'issue-fix.feasibility': {
    id: 'issue_fix_feasibility_negotiated_v0',
    validate(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, code: 'contract_unrecognized', reason: '载荷不是 JSON 对象' };
      const vErr = PAYLOAD_CONTRACTS._version(payload, ['issue_fix_feasibility_v0']); if (vErr) return { ok: false, code: 'contract_unrecognized', reason: vErr };
      const decision = payload.decision && typeof payload.decision === 'object' && !Array.isArray(payload.decision) ? payload.decision : null;
      if (!decision || typeof decision.route !== 'string' || !decision.route) return { ok: false, code: 'contract_unrecognized', reason: '缺少 decision.route 核心字段' };
      const known = ['decision', 'ok', 'schema_version', 'repo', 'repository', 'issue_ref', 'reproduction_status', 'scope_class', 'mode', 'generated_at', 'observation', 'repository_context_effect', 'transition', 'domain_state_projection', 'external_reads_performed', 'external_writes_performed', 'todo_write_performed', 'issue_body_captured', 'comment_bodies_captured', 'response_payloads_captured', 'raw_logs_captured', 'local_paths_captured', 'destructive_git_used', 'capability_execution_binding', 'validation'];
      return PAYLOAD_CONTRACTS._additive('feasibility 核心字段匹配', payload, known, { decision: ['schema_version', 'route', 'reason_codes', 'observation_fingerprint'] }, { decision: ['issue_fix_feasibility_decision_v0'] });
    }
  },
  'goal-acceptance.verify': {
    id: 'goal_acceptance_verify_payload_v0',
    validate(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, code: 'contract_unrecognized', reason: '载荷不是 JSON 对象' };
      const vErr = PAYLOAD_CONTRACTS._version(payload, []); if (vErr) return { ok: false, code: 'contract_unrecognized', reason: vErr };
      if (typeof payload.ok !== 'boolean' || typeof payload.status !== 'string') return { ok: false, code: 'contract_unrecognized', reason: '缺少 goal-acceptance 载荷标识字段 ok/status' };
      if (payload.ok === false) return { ok: true, code: null, reason: '上游错误包（ok=false）' };
      if (!GOAL_ACCEPTANCE_STATUSES.includes(payload.status)) return { ok: false, code: 'schema_drift', reason: `未知 status=${JSON.stringify(payload.status)}` };
      if (typeof payload.executed !== 'boolean') return { ok: false, code: 'schema_drift', reason: 'executed 字段缺失或非布尔（无法区分"已执行"与"仅计划"）' };
      if (payload.executed === true) {
        if (typeof payload.checks_passed !== 'boolean') return { ok: false, code: 'schema_drift', reason: 'checks_passed 字段缺失或非布尔' };
        if (typeof payload.acceptance_ready !== 'boolean') return { ok: false, code: 'schema_drift', reason: 'acceptance_ready 字段缺失或非布尔' };
      } else if (payload.status !== 'planned') return { ok: false, code: 'schema_drift', reason: `executed=false 与 status=${JSON.stringify(payload.status)} 不一致` };
      return PAYLOAD_CONTRACTS._additive('goal-acceptance 真实载荷契约匹配', payload, ['ok', 'status', 'goal_id', 'provider_revision', 'source_authority', 'changed', 'operation_id', 'goal_acceptance_contract', 'executed', 'checks_passed', 'acceptance_ready', 'error', 'error_code', 'reason_code', 'message']);
    }
  }
};

const run = (bin, args) => spawnSync(bin, args, { encoding: 'utf8', timeout: 15000 });

const runAsync = (bin, args) => new Promise((resolve) => {
  execFile(bin, args, { encoding: 'utf8', timeout: 15000 }, (err, stdout, stderr) => {
    resolve({
      status: err ? (typeof err.code === 'number' ? err.code : null) : 0,
      stdout: stdout || '',
      stderr: stderr || '',
    });
  });
});

function resolveBinary(binName) {
  if (!binName) return null;
  if (binName.includes('/') || binName.includes('\\')) {
    return fs.existsSync(binName) ? binName : null;
  }
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, binName);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch (_) {}
  }
  return null;
}

function binaryFingerprint(binName) {
  const resolved = resolveBinary(binName);
  if (!resolved) return `missing:${binName}`;
  try {
    const real = fs.realpathSync(resolved);
    let target = real;
    if (process.env.LOOPX_CAPABILITY_CACHE_BY_CONTENT === '1' && resolved !== real) {
      const dir = path.dirname(resolved);
      const base = path.basename(resolved);
      const shSidecar = path.join(dir, `.${base}.body.sh`);
      const jsSidecar = path.join(dir, `.${base}.body.js`);
      if (fs.existsSync(shSidecar)) target = shSidecar;
      else if (fs.existsSync(jsSidecar)) target = jsSidecar;
    }
    const st = fs.statSync(target);
    if (st.size < 65536) {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex').slice(0, 16);
      if (process.env.LOOPX_CAPABILITY_CACHE_BY_CONTENT === '1') {
        return `content:${st.size}:${hash}`;
      }
      return `${target}:${st.mtimeMs}:${st.size}:${hash}`;
    }
    return `${target}:${st.mtimeMs}:${st.size}`;
  } catch (_) {
    return `unstat:${resolved}`;
  }
}

// ADR-0034 D2 / Component 2: anchor the capability probe cache at the canonical
// `git-common-dir` so every linked worktree of the same repository shares one
// warm cache (a fresh Orca worktree then hits 0ms instead of spawning 13 Python
// probes). Falls back to the per-user cache when not inside a Git repository.
// An explicit `LOOPX_CAPABILITY_CACHE` still wins and stays fully isolated (tests).
let cachedCommonDir;
function resolveCanonicalCommonDir() {
  if (cachedCommonDir !== undefined) return cachedCommonDir;
  const root = path.join(__dirname, '..');
  try {
    const res = spawnSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (res.status === 0 && res.stdout && res.stdout.trim()) {
      const rel = res.stdout.trim();
      cachedCommonDir = path.isAbsolute(rel) ? rel : path.resolve(root, rel);
      return cachedCommonDir;
    }
  } catch (_) {}
  cachedCommonDir = null;
  return null;
}

function cacheFilePath(scope = 'all') {
  if (process.env.LOOPX_CAPABILITY_CACHE === 'off') return null;
  if (process.env.LOOPX_CAPABILITY_CACHE) return process.env.LOOPX_CAPABILITY_CACHE;
  const suffix = scope === 'all' ? 'v1' : `v1-${scope}`;
  const commonDir = resolveCanonicalCommonDir();
  const dir = commonDir
    ? path.join(commonDir, 'loopx-cache')
    : path.join(os.homedir(), '.cache', 'loopx-workflow');
  return path.join(dir, `capabilities-cache-${suffix}.json`);
}

function readCache(key, scope = 'all') {
  const file = cacheFilePath(scope);
  if (!file) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && data.entriesByKey && data.entriesByKey[`${scope}|${key}`]) {
      const hit = data.entriesByKey[`${scope}|${key}`];
      if (hit && Array.isArray(hit.entries)) return hit;
    }
    if (data && data.key === key && data.scope === scope && data.payload && Array.isArray(data.payload.entries)) {
      return data.payload;
    }
  } catch (_) {}
  return null;
}

function writeCache(key, payload, scope = 'all') {
  const file = cacheFilePath(scope);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    /** @type {Record<string, any>} */
    let entriesByKey = {};
    try {
      const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (prev && prev.entriesByKey && typeof prev.entriesByKey === 'object') {
        entriesByKey = prev.entriesByKey;
      }
    } catch (_) {}
    const keys = Object.keys(entriesByKey);
    if (keys.length >= 64) delete entriesByKey[keys[0]];
    entriesByKey[`${scope}|${key}`] = payload;
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(2).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ key, scope, cached_at: Date.now(), payload, entriesByKey }) + '\n');
    fs.renameSync(tmp, file);
  } catch (_) {}
}

function resolveProbeLoopx(loopxBin, loopxAvailable) {
  if (loopxAvailable === false) {
    return { available: false, bin: '', error: 'loopx CLI is unavailable (resolver verdict, fail-closed)' };
  }
  const explicit = loopxBin === undefined || loopxBin === null ? '' : String(loopxBin).trim();
  const r = resolveLoopxAvailability(process.env, explicit);
  return r.available
    ? { available: true, bin: r.bin, error: '' }
    : { available: false, bin: '', error: r.error || 'No executable loopx found (fail-closed)' };
}

function readLoopxVersion(loopxBin) {
  const resolved = resolveProbeLoopx(loopxBin, undefined);
  if (!resolved.available) return { ok: false, raw: resolved.error, version: '' };
  const r = run(resolved.bin, ['--version']);
  const raw = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const match = raw.match(/(\d+\.\d+\.\d+)/);
  if (r.status !== 0 || !match) return { ok: false, raw: raw || `<exit ${r.status}>`, version: '' };
  return { ok: true, raw: raw.split('\n')[0].trim(), version: match[1] };
}

// 从 `--help` 文本抽取可核验签名：长选项 + 每个选项**自己的** `{a,b,c}` 选择集。
// 逐字符扫描而非整段正则，保证 `--operation {stop,resume}` 这类写法不会被漏判。
// 选择集归属单位是「同一 usage 段落」（Issue #84）：argparse 在 80 列终端会把
// `--operation` 与 `{stop,resume}` 折到两行，按行归属会把无害排版变化误判为缺少取值。
// 段落以空行（含仅空白行）为界——跨空行不再回溯归属，避免退化为「全文词表匹配」的
// false pass；段内仍归属它前面最近的 Flag，单行语义与原实现完全一致。
// 边界判定必须换行无关：CRLF（\r\n）、纯 CR（\r）与 LF（\n）都要识别，否则 CRLF/CR
// 来源的帮助文本会把空行当成普通行，段落起点停在 0，后一段 choices 回溯归给更早段落
// 的 Flag（fail-open）。这里按行终止符扫描完整行，未终止的尾行（choices 所在行的前缀）
// 天然被排除，不能作为分段边界。
// 没有归属 Flag 的裸选择集（例如 `issue-fix {feasibility,...}` 子命令枚举）只进 `words`，
// 供必填子命令校验。
function paragraphStartBefore(source, index) {
  const head = source.slice(0, index);
  const lineTerminator = /\r\n|\r|\n/g;
  let start = 0;
  let lineStart = 0;
  let match;
  while ((match = lineTerminator.exec(head)) !== null) {
    const line = head.slice(lineStart, match.index);
    lineStart = match.index + match[0].length;
    if (/^[ \t]*$/.test(line)) start = lineStart;
  }
  return start;
}

function extractSignature(text) {
  const flags = new Set();
  const words = new Set();
  const choices = new Map();
  const source = String(text || '');
  const flagPattern = /(^|[^\w-])(--[A-Za-z][A-Za-z0-9-]*)/g;
  const flagAt = [];
  let match;
  while ((match = flagPattern.exec(source)) !== null) {
    flags.add(match[2]);
    flagAt.push({ flag: match[2], index: match.index + match[1].length });
  }
  const choicePattern = /\{([^{}]+)\}/g;
  while ((match = choicePattern.exec(source)) !== null) {
    const values = match[1].split(',').map((part) => part.trim()).filter(Boolean);
    if (values.length === 0) continue;
    for (const value of values) words.add(value);
    const paraStart = paragraphStartBefore(source, match.index);
    let owner = null;
    for (let i = flagAt.length - 1; i >= 0; i -= 1) {
      const candidate = flagAt[i];
      if (candidate.index > match.index) continue;
      if (candidate.index >= paraStart) { owner = candidate.flag; break; }
    }
    if (!owner) continue;
    if (!choices.has(owner)) choices.set(owner, new Set());
    for (const value of values) choices.get(owner).add(value);
  }
  return { flags, words, choices };
}

const signatureHas = (signature, token) => (token.startsWith('--') ? signature.flags.has(token) : signature.words.has(token));

// P2：choices 只认同该 Flag 自己的选择集，禁止用全局词表兜底（会 false pass）。
const signatureChoices = (signature, flag) => signature.choices.get(flag) || new Set();

// ADR-0010 / ADR-0015：issue-fix 与 integration-branch 只对 issue / integrate 为 BLOCK；
// 在 doctor（全局视图）与其他命令视角下降级为 WARN。
function effectiveTier(capability, scope) {
  if (capability.tier !== 'BLOCK') return capability.tier;
  if (!scope || scope === 'doctor' || scope === 'all') {
    const optionalOnly = capability.commands.length > 0 && capability.commands.every((cmd) => cmd === 'issue' || cmd === 'integrate');
    return optionalOnly ? 'WARN' : 'BLOCK';
  }
  return capability.commands.includes(scope) ? 'BLOCK' : 'WARN';
}

function probeCapability(capability, { loopxBin, scope, loopxAvailable }) {
  const tier = effectiveTier(capability, scope);
  const entry = { id: capability.id, tier, signal: capability.signal, status: 'PASS', detail: 'help 签名完整', missing: [], unevaluable: [], location: `lib/capability-probe.js#CAPABILITIES[${capability.id}]` };
  const degraded = tier === 'BLOCK' ? 'BLOCK' : 'WARN';
  if (capability.cli) {
    if (run(capability.cli, ['--version']).status === 0) entry.detail = `${capability.cli} CLI 可用`;
    else { entry.status = degraded; entry.missing.push(capability.cli); entry.detail = `${capability.cli} CLI 缺失`; }
    return entry;
  }
  if (!loopxAvailable) {
    entry.status = tier === 'BLOCK' ? 'UNKNOWN' : 'WARN';
    entry.detail = 'loopx CLI 未安装或 --version 不可用，无法探测';
    entry.unevaluable.push(`loopx ${capability.signal}`);
    return entry;
  }
  for (const probe of capability.probes) {
    const argsLabel = `loopx ${probe.argv.join(' ')}`;
    const r = run(loopxBin, probe.argv);
    const output = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) {
      entry.unevaluable.push(`${argsLabel} 退出码 ${r.status === null ? 'null' : r.status}`);
      continue;
    }
    if (!output.trim()) {
      entry.unevaluable.push(`${argsLabel} 无 help 输出`);
      continue;
    }
    const signature = extractSignature(output);
    for (const token of probe.required) {
      if (!signatureHas(signature, token)) entry.missing.push(`${argsLabel} → ${token}`);
    }
    for (const [flag, expected] of Object.entries(probe.choices)) {
      // P2：按 Flag 取它自己的 choices 集合，绝不能退化成「全文任意位置出现过该词」。
      const offered = signatureChoices(signature, flag);
      if (!signature.flags.has(flag)) {
        entry.missing.push(`${argsLabel} → 缺少 Flag ${flag}（无法核验取值 ${expected.join('|')}）`);
        continue;
      }
      for (const choice of expected) {
        if (!offered.has(choice)) entry.missing.push(`${argsLabel} → ${flag} 缺少取值 ${choice}`);
      }
    }
  }
  if (entry.missing.length > 0) {
    entry.status = degraded;
    entry.detail = `缺少必需 Flag/子命令: ${entry.missing.join('; ')}`;
  } else if (entry.unevaluable.length > 0) {
    entry.status = tier === 'BLOCK' ? 'UNKNOWN' : 'WARN';
    entry.detail = `help 探测不可用: ${entry.unevaluable.join('; ')}`;
  }
  return entry;
}

function buildProbeResult(scope, version, entries) {
  const inScopeIds = new Set(
    (!scope || scope === 'doctor' || scope === 'all'
      ? CAPABILITIES
      : CAPABILITIES.filter((capability) => capability.commands.includes(scope))
    ).map((c) => c.id),
  );
  const scopedEntries = entries
    .filter((entry) => inScopeIds.has(entry.id))
    .map((entry) => {
      const cap = CAPABILITIES.find((c) => c.id === entry.id);
      const tier = cap ? effectiveTier(cap, scope) : entry.tier;
      if (tier === entry.tier) return entry;
      let status = entry.status;
      if (entry.missing && entry.missing.length > 0) status = tier === 'BLOCK' ? 'BLOCK' : 'WARN';
      else if (entry.unevaluable && entry.unevaluable.length > 0) status = tier === 'BLOCK' ? 'UNKNOWN' : 'WARN';
      return { ...entry, tier, status };
    });
  const blocked = scopedEntries.filter((entry) => entry.tier === 'BLOCK' && (entry.status === 'BLOCK' || entry.status === 'UNKNOWN'));
  let advisory = '';
  if (!version.ok) {
    advisory = '未检测到可用的 loopx CLI，能力矩阵按 UNKNOWN / WARN 降级呈现。';
  } else if (!ANCHOR.allows(version.version)) {
    advisory = blocked.length === 0
      ? `版本软提示: loopx ${version.version} 不在兼容区间 ${ANCHOR.compatibleRange}（金丝雀锚点 ${ANCHOR.version}）；Flag 签名与 schema 协商均通过，建议执行本地金丝雀自测（不阻断）。`
      : `版本差异: loopx ${version.version} 不在兼容区间 ${ANCHOR.compatibleRange}，且存在未通过能力。`;
  }
  return {
    schema_version: 'loopx_flow_capability_matrix_v0',
    scope,
    loopx_version: version.version || '',
    loopx_version_raw: version.raw,
    anchor: ANCHOR,
    advisory,
    blocked,
    entries: scopedEntries
  };
}

/**
 * @param {{ loopxBin?: string, scope?: string, loopxAvailable?: boolean }} [opts]
 */
function probeCapabilities({ loopxBin, scope = 'doctor', loopxAvailable } = {}) {
  const resolved = resolveProbeLoopx(loopxBin, loopxAvailable);
  const binKey = resolved.bin || '<loopx-unavailable>';
  const fullKey = `${ANCHOR.version}|${ANCHOR.compatibleRange}|${binaryFingerprint(binKey)}|${binaryFingerprint('gh')}`;
  const fullCached = readCache(fullKey, 'all');
  if (fullCached) {
    return buildProbeResult(scope, fullCached.version, fullCached.entries);
  }
  const isScoped = Boolean(scope && scope !== 'doctor' && scope !== 'all');
  const cacheScope = isScoped ? scope : 'all';
  if (isScoped) {
    const scopedCached = readCache(fullKey, cacheScope);
    if (scopedCached) {
      return buildProbeResult(scope, scopedCached.version, scopedCached.entries);
    }
  }
  const version = resolved.available
    ? readLoopxVersion(resolved.bin)
    : { ok: false, raw: resolved.error, version: '' };
  const targets = isScoped
    ? CAPABILITIES.filter((capability) => capability.commands.includes(scope))
    : CAPABILITIES;
  const entries = targets.map((capability) => probeCapability(capability, { loopxBin: resolved.bin, scope: cacheScope, loopxAvailable: version.ok }));
  if (version.ok && entries.every((e) => e.status !== 'UNKNOWN')) {
    writeCache(fullKey, { version, entries }, cacheScope);
  }
  return buildProbeResult(scope, version, entries);
}

async function probeCapabilityAsync(capability, { loopxBin, scope, loopxAvailable }) {
  const tier = effectiveTier(capability, scope);
  const entry = { id: capability.id, tier, signal: capability.signal, status: 'PASS', detail: 'help 签名完整', missing: [], unevaluable: [], location: `lib/capability-probe.js#CAPABILITIES[${capability.id}]` };
  const degraded = tier === 'BLOCK' ? 'BLOCK' : 'WARN';
  if (capability.cli) {
    const r = await runAsync(capability.cli, ['--version']);
    if (r.status === 0) entry.detail = `${capability.cli} CLI 可用`;
    else { entry.status = degraded; entry.missing.push(capability.cli); entry.detail = `${capability.cli} CLI 缺失`; }
    return entry;
  }
  if (!loopxAvailable) {
    entry.status = tier === 'BLOCK' ? 'UNKNOWN' : 'WARN';
    entry.detail = 'loopx CLI 未安装或 --version 不可用，无法探测';
    entry.unevaluable.push(`loopx ${capability.signal}`);
    return entry;
  }
  const results = await Promise.all(capability.probes.map((p) => runAsync(loopxBin, p.argv)));
  capability.probes.forEach((probe, idx) => {
    const argsLabel = `loopx ${probe.argv.join(' ')}`;
    const r = results[idx];
    const output = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) {
      entry.unevaluable.push(`${argsLabel} 退出码 ${r.status === null ? 'null' : r.status}`);
      return;
    }
    if (!output.trim()) {
      entry.unevaluable.push(`${argsLabel} 无 help 输出`);
      return;
    }
    const signature = extractSignature(output);
    for (const token of probe.required) {
      if (!signatureHas(signature, token)) entry.missing.push(`${argsLabel} → ${token}`);
    }
    for (const [flag, expected] of Object.entries(probe.choices)) {
      const offered = signatureChoices(signature, flag);
      if (!signature.flags.has(flag)) {
        entry.missing.push(`${argsLabel} → 缺少 Flag ${flag}（无法核验取值 ${expected.join('|')}）`);
        continue;
      }
      for (const choice of expected) {
        if (!offered.has(choice)) entry.missing.push(`${argsLabel} → ${flag} 缺少取值 ${choice}`);
      }
    }
  });
  if (entry.missing.length > 0) {
    entry.status = degraded;
    entry.detail = `缺少必需 Flag/子命令: ${entry.missing.join('; ')}`;
  } else if (entry.unevaluable.length > 0) {
    entry.status = tier === 'BLOCK' ? 'UNKNOWN' : 'WARN';
    entry.detail = `help 探测不可用: ${entry.unevaluable.join('; ')}`;
  }
  return entry;
}

/**
 * @param {{ loopxBin?: string, scope?: string, loopxAvailable?: boolean }} [opts]
 */
async function probeCapabilitiesAsync({ loopxBin, scope = 'doctor', loopxAvailable } = {}) {
  const resolved = resolveProbeLoopx(loopxBin, loopxAvailable);
  const binKey = resolved.bin || '<loopx-unavailable>';
  const fullKey = `${ANCHOR.version}|${ANCHOR.compatibleRange}|${binaryFingerprint(binKey)}|${binaryFingerprint('gh')}`;
  const fullCached = readCache(fullKey, 'all');
  if (fullCached) {
    return buildProbeResult(scope, fullCached.version, fullCached.entries);
  }
  const isScoped = Boolean(scope && scope !== 'doctor' && scope !== 'all');
  const cacheScope = isScoped ? scope : 'all';
  if (isScoped) {
    const scopedCached = readCache(fullKey, cacheScope);
    if (scopedCached) {
      return buildProbeResult(scope, scopedCached.version, scopedCached.entries);
    }
  }
  let version;
  if (!resolved.available) {
    version = { ok: false, raw: resolved.error, version: '' };
  } else {
    const vRaw = await runAsync(resolved.bin, ['--version']);
    const raw = `${vRaw.stdout || ''}${vRaw.stderr || ''}`.trim();
    const match = raw.match(/(\d+\.\d+\.\d+)/);
    version = (vRaw.status !== 0 || !match)
      ? { ok: false, raw: raw || `<exit ${vRaw.status}>`, version: '' }
      : { ok: true, raw: raw.split('\n')[0].trim(), version: match[1] };
  }
  const targets = isScoped
    ? CAPABILITIES.filter((capability) => capability.commands.includes(scope))
    : CAPABILITIES;
  const entries = await Promise.all(
    targets.map((capability) => probeCapabilityAsync(capability, { loopxBin: resolved.bin, scope: cacheScope, loopxAvailable: version.ok })),
  );
  if (version.ok && entries.every((e) => e.status !== 'UNKNOWN')) {
    writeCache(fullKey, { version, entries }, cacheScope);
  }
  return buildProbeResult(scope, version, entries);
}

function formatDiagnosticCard({ trigger, expected, actual, impact, location, version }) {
  return [
    '┌─ LoopX 升级契约差异诊断卡 ─────────────────────────────────────',
    `│ 当前 loopx 版本 : ${version || 'unknown'} (兼容区间 ${ANCHOR.compatibleRange}，锚点 ${ANCHOR.version} / ${ANCHOR.ref})`,
    `│ 触发命令        : ${trigger}`,
    `│ 期望            : ${expected}`,
    `│ 实际            : ${actual}`,
    `│ 影响范围        : ${impact}`,
    `│ 适配定位        : ${location}`,
    '│ 修复建议        : 对齐上游契约后重跑 loopx-flow doctor；禁止静默降级或 fail-open',
    '└────────────────────────────────────────────────────────────────'
  ].join('\n');
}

function formatMatrix(result) {
  const header = ['能力', '探测信号', '状态', '说明'];
  const rows = result.entries.map((entry) => [entry.id, entry.signal, entry.status, entry.detail]);
  const widths = header.map((heading, index) => Math.max(heading.length, ...rows.map((row) => row[index].length)));
  const line = (cells) => cells.map((cell, index) => cell.padEnd(widths[index])).join('  ').trimEnd();
  const out = [line(header), widths.map((width) => '-'.repeat(width)).join('  '), ...rows.map(line)];
  out.push('', `[i] 第 2 层 schema_version 白名单: ${Object.keys(SCHEMA_WHITELIST).length} 个消费方（${Object.keys(SCHEMA_WHITELIST).join(', ')}）经 read_loopx_json 统一入口校验，未知版本一律 Fail-Closed；未登记的读取点（pr-review 合并就绪 / issue-fix feasibility / goal-acceptance verify）走协商式字段契约，附加可选字段降级 advisory 不阻断、缺失核心字段仍 Fail-Closed`);
  if (result.advisory) out.push(`[i] 第 3 层版本软提示: ${result.advisory}`);
  return out.join('\n');
}

function formatBlockedCards(result, trigger) {
  return result.blocked.map((entry) => formatDiagnosticCard({
    trigger,
    expected: entry.missing.length > 0 ? entry.missing.join('; ') : `可用的 help 探测（${entry.signal}）`,
    actual: entry.status === 'UNKNOWN' ? `UNKNOWN: ${entry.detail}` : `BLOCK: ${entry.detail}`,
    impact: (CAPABILITIES.find((capability) => capability.id === entry.id) || {}).impact || entry.id,
    location: entry.location,
    version: result.loopx_version_raw
  })).join('\n\n');
}

function schemaAtPath(payload, fieldPath) {
  let node = payload;
  for (const key of String(fieldPath || 'schema_version').split('.')) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return undefined;
    node = node[key];
  }
  return node;
}

function assertSchemaVersion(consumer, payload) {
  const contract = PAYLOAD_CONTRACTS[consumer];
  if (contract) {
    const verdict = contract.validate(payload);
    return {
      ok: verdict.ok,
      consumer,
      field: contract.id,
      expected: contract.id,
      actual: verdict.ok ? contract.id : String(verdict.reason || '契约不匹配'),
      code: verdict.code || null,
      advisory: verdict.advisory || '',
      reason: verdict.reason
    };
  }
  const registration = SCHEMA_WHITELIST[consumer];
  const allowed = registration && Array.isArray(registration.allowed) ? registration.allowed : null;
  const fieldPath = (registration && registration.path) || 'schema_version';
  const actual = typeof schemaAtPath(payload, fieldPath) === 'string' ? schemaAtPath(payload, fieldPath) : 'missing';
  if (!allowed) {
    return {
      ok: false,
      consumer,
      field: fieldPath,
      expected: `<未登记的消费方 ${consumer}>`,
      actual,
      reason: `消费方 ${consumer} 未登记 schema_version 白名单，禁止放行`
    };
  }
  if (!allowed.includes(actual)) {
    return { ok: false, consumer, field: fieldPath, expected: allowed.join(' | '), actual, reason: `${consumer} ${fieldPath} 不在白名单: ${actual}` };
  }
  return { ok: true, consumer, field: fieldPath, expected: allowed.join(' | '), actual };
}

// 供调用点复用的契约判定：返回 {ok, code, reason}，code 用于 blocking_reasons 分类。
// 只有登记在 PAYLOAD_CONTRACTS 的消费方走字段契约；其余消费方沿用 schema_version 白名单。
function validatePayload(consumer, payload) {
  const contract = PAYLOAD_CONTRACTS[consumer];
  if (contract) return contract.validate(payload);
  const verdict = assertSchemaVersion(consumer, payload);
  return { ok: verdict.ok, code: verdict.ok ? (verdict.advisory ? 'schema_additive' : null) : 'schema_drift', advisory: verdict.advisory || '', reason: verdict.reason || verdict.actual };
}

function schemaDiagnosticCard(consumer, verdict, version) {
  return formatDiagnosticCard({
    trigger: `消费 LoopX JSON 载荷 (${consumer})`,
    expected: verdict.expected,
    actual: verdict.reason ? `${verdict.actual}（${verdict.reason}）` : verdict.actual,
    impact: `${consumer} 载荷解析与后续业务副作用`,
    location: `lib/capability-probe.js#SCHEMA_WHITELIST[${consumer}]`,
    version
  });
}

// 从命令输出中提取第一个 JSON 对象（LoopX 可能在 JSON 前后打印提示行）。
function firstJsonObject(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

function parseArgs(argv) {
  const opts = { command: 'matrix', scope: 'doctor', format: 'text', consumer: '', field: '', loopxBin: '' };
  let index = 0;
  if (argv.length > 0 && !argv[0].startsWith('-')) {
    opts.command = argv[0];
    index = 1;
  }
  for (; index < argv.length; index += 1) {
    const value = argv[index + 1];
    if (argv[index] === '--scope' && value) { opts.scope = value; index += 1; }
    else if (argv[index] === '--format' && value) { opts.format = value; index += 1; }
    else if (argv[index] === '--consumer' && value) { opts.consumer = value; index += 1; }
    else if (argv[index] === '--field' && value) { opts.field = value; index += 1; }
    else if (argv[index] === '--loopx-bin' && value) { opts.loopxBin = value; index += 1; }
    else if (argv[index] === '--json') opts.format = 'json';
  }
  return opts;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'matrix' || opts.command === 'require') {
    probeCapabilitiesAsync({ loopxBin: opts.loopxBin || undefined, scope: opts.scope }).then((result) => {
      if (opts.format !== 'quiet') {
        process.stdout.write(`${opts.format === 'json' ? JSON.stringify(result, null, 2) : formatMatrix(result)}\n`);
      }
      if (result.blocked.length > 0) {
        process.stderr.write(`${formatBlockedCards(result, `loopx-flow ${opts.scope}（能力前置探针）`)}\n`);
        process.exit(opts.command === 'require' ? 1 : 0);
      }
      process.exit(0);
    }).catch((err) => {
      process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
      process.exit(1);
    });
  } else if (opts.command === 'assert-schema') {
    if (!opts.consumer) {
      process.stderr.write('assert-schema 需要 --consumer <name>\n');
      process.exit(2);
    }
    let payload = null;
    try {
      payload = JSON.parse(firstJsonObject(fs.readFileSync(0, 'utf8')) || '');
    } catch (_) {
      payload = null;
    }
    const verdict = assertSchemaVersion(opts.consumer, payload);
    if (!verdict.ok) {
      process.stderr.write(`${schemaDiagnosticCard(opts.consumer, verdict, '')}\n`);
      process.exit(1);
    }
    if (verdict.advisory) process.stderr.write(`[WARN] schema 协商: ${verdict.advisory}\n`);
    // --field：白名单通过后按路径取字符串字段（如 status 载荷的 registry），
    // 让 shell 侧不必各抄一份解析，也避免「先解析后校验」的顺序倒置。
    if (opts.field) {
      const value = schemaAtPath(payload, opts.field);
      if (typeof value !== 'string' || !value) {
        process.stderr.write(`assert-schema: 载荷缺少可用字符串字段 ${opts.field}\n`);
        process.exit(1);
      }
      process.stdout.write(value);
      process.exit(0);
    }
    process.stdout.write(`${verdict.actual}\n`);
    process.exit(0);
  } else {
    process.stderr.write(`未知子命令: ${opts.command}（可用: matrix | require | assert-schema）\n`);
    process.exit(2);
  }
}

module.exports = {
  ANCHOR,
  CAPABILITIES,
  SCHEMA_WHITELIST,
  PAYLOAD_CONTRACTS,
  probeCapabilities,
  probeCapabilitiesAsync,
  readLoopxVersion,
  extractSignature,
  effectiveTier,
  assertSchemaVersion,
  validatePayload,
  schemaDiagnosticCard,
  formatDiagnosticCard,
  formatMatrix,
  formatBlockedCards
};
