'use strict';
/**
 * packet — LoopX 原生 `pr-review` packet 获取、policy_revision 解析、
 * PR 远端观测与上轮 findings / carryover 账本。
 *
 * 版式权威在 LoopX packet；本模块不做任何降级模板。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sh } = require('./shell');
const {
  resolveRepoRoot,
  isExecutableFile,
  findOnPath,
  discoverBaseRef,
} = require('../paths');
const reviewGovernance = require('../review-governance');

// policy_revision 属于本机已安装 loopx 的运行时契约。禁止写死旧修订号，
// 也无法从评审包或该可执行文件解析出正整数时直接 fail-closed。
function parsePolicyRevision(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) return Number(value.trim());
  return null;
}

function readShebangProgram(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(256);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const line = buf.slice(0, n).toString('utf8').split('\n', 1)[0];
    if (!line.startsWith('#!')) return '';
    return line.slice(2).trim();
  } catch (_) {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

function resolveShebangProgram(shebang, env, loopxBin) {
  const parts = String(shebang || '').split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  if (path.basename(parts[0]) === 'env') {
    const prog = parts.slice(1).find(arg => !arg.startsWith('-'));
    if (!prog) return null;
    if (loopxBin) {
      const sibling = path.join(path.dirname(loopxBin), prog);
      if (isExecutableFile(sibling)) return sibling;
    }
    return findOnPath(prog, env.PATH);
  }
  return isExecutableFile(parts[0]) ? parts[0] : null;
}

function lastNonEmptyLine(text) {
  const lines = String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

function clipDiag(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function probeLoopxPolicyRevision(loopxBin, env) {
  const attempts = [];
  const interp = resolveShebangProgram(readShebangProgram(loopxBin), env || {}, loopxBin);
  if (interp && /python/i.test(path.basename(interp))) {
    const r = sh(interp, ['-c', [
      'from loopx.capabilities.pr_review_queue.review_contract import REVIEW_POLICY_REVISION',
      'print(REVIEW_POLICY_REVISION)',
    ].join('\n')], 30000);
    const revision = r && r.status === 0 ? parsePolicyRevision(lastNonEmptyLine(r.stdout)) : null;
    if (revision) {
      return { ok: true, revision, source: 'loopx.review_contract.REVIEW_POLICY_REVISION' };
    }
    attempts.push(`python import exited ${r && r.status}: ${clipDiag(r && (r.stderr || r.stdout))}`);
  }
  const probed = sh(loopxBin, ['pr-review', '--print-policy-revision'], 30000);
  const revision = probed && probed.status === 0 ? parsePolicyRevision(lastNonEmptyLine(probed.stdout)) : null;
  if (revision) {
    return { ok: true, revision, source: 'loopx pr-review --print-policy-revision' };
  }
  attempts.push(`--print-policy-revision exited ${probed && probed.status}: ${clipDiag(probed && (probed.stderr || probed.stdout))}`);
  return { ok: false, error: attempts.filter(Boolean).join('; ') || 'runtime probe produced no policy_revision' };
}

function matchPacketPullRequest(packet, pr, headOid) {
  const prs = packet && Array.isArray(packet.pull_requests) ? packet.pull_requests : [];
  const head = String(headOid || '').toLowerCase();
  return prs.find(p => `${p.number}@${String(p.head_oid || '').toLowerCase()}` === `${pr}@${head}`) || prs[0] || null;
}

function matchExactPacketPullRequest(packet, pr, headOid) {
  const prs = packet && Array.isArray(packet.pull_requests) ? packet.pull_requests : [];
  if (pr && headOid) {
    const head = String(headOid).toLowerCase();
    return prs.find(p => `${p.number}@${String(p.head_oid || '').toLowerCase()}` === `${pr}@${head}`) || null;
  }
  return prs.length === 1 ? prs[0] : null;
}

function policyRevisionFromPacket(packet, pr, headOid) {
  if (!packet || typeof packet !== 'object') return null;
  const contract = packet.agent_response_contract && packet.agent_response_contract.review_execution_contract;
  const fromContract = parsePolicyRevision(contract && contract.policy_revision);
  if (fromContract) {
    return {
      revision: fromContract,
      source: 'agent_response_contract.review_execution_contract.policy_revision',
    };
  }
  const match = matchExactPacketPullRequest(packet, pr, headOid);
  if (!match) return null;
  const fromResult = parsePolicyRevision(match.result_template && match.result_template.review_policy_revision);
  if (fromResult) {
    return { revision: fromResult, source: 'pull_requests.result_template.review_policy_revision' };
  }
  const planTemplate = match.review_plan && match.review_plan.result_template;
  const fromPlan = parsePolicyRevision(planTemplate && planTemplate.review_policy_revision);
  if (fromPlan) {
    return { revision: fromPlan, source: 'pull_requests.review_plan.result_template.review_policy_revision' };
  }
  return null;
}

/** @param {{ packet?: any, pr?: any, headOid?: string, loopxBin?: string, env?: any, probe?: any }} [opts] */
function resolveReviewPolicyRevision({ packet, pr, headOid, loopxBin, env, probe } = {}) {
  const fromPacket = policyRevisionFromPacket(packet, pr, headOid);
  if (fromPacket) return { ok: true, revision: fromPacket.revision, source: fromPacket.source };
  const probed = typeof probe === 'function'
    ? probe(loopxBin)
    : probeLoopxPolicyRevision(loopxBin, env || process.env);
  if (probed && probed.ok && parsePolicyRevision(probed.revision)) {
    return { ok: true, revision: probed.revision, source: probed.source || 'loopx-runtime-probe' };
  }
  const detail = probed && probed.error ? ` Runtime probe failed: ${probed.error}` : '';
  return {
    ok: false,
    error: 'Unable to resolve a positive integer policy_revision from the loopx packet (agent_response_contract.review_execution_contract.policy_revision or result_template.review_policy_revision) or from the local loopx runtime.' + detail + ' Refusing to fall back to a hardcoded revision (fail-closed).',
  };
}

function prView(repo, prId) {
  const r = sh('gh', ['pr', 'view', String(prId), '--repo', repo, '--json', 'headRefOid,headRefName,changedFiles,comments']);
  if (r.status !== 0) throw new Error(`gh pr view failed: ${(r.stderr || r.stdout || '').slice(0, 200)}`);
  return JSON.parse(r.stdout);
}

function prDiff(repo, prId) {
  const r = sh('gh', ['pr', 'diff', String(prId), '--repo', repo]);
  if (r.status !== 0) throw new Error(`gh pr diff failed: ${(r.stderr || r.stdout || '').slice(0, 200)}`);
  return r.stdout || '';
}

function fetchPrChecks(repo, prId) {
  const r = sh('gh', ['pr', 'checks', String(prId), '--repo', repo, '--json', 'name,state,bucket,link']);
  if (r.status !== 0) {
    const detail = (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(0, 200);
    console.warn(`[WARN] gh pr checks failed for ${repo}#${prId}: ${detail}`);
    return { checks: [], error: detail };
  }
  if (!r.stdout || !r.stdout.trim()) return { checks: [], error: null };
  try {
    const parsed = JSON.parse(r.stdout);
    if (!Array.isArray(parsed)) {
      const detail = 'gh pr checks returned non-array JSON';
      console.warn(`[WARN] ${detail} for ${repo}#${prId}`);
      return { checks: [], error: detail };
    }
    return { checks: parsed, error: null };
  } catch (e) {
    const detail = `gh pr checks JSON parse error: ${e.message}`;
    console.warn(`[WARN] ${detail} for ${repo}#${prId}`);
    return { checks: [], error: detail };
  }
}

function extractJson(text) {
  if (!text) return null;
  const fence = text.match(/```json\s*([\s\S]*?)```/);
  const candidates = [];
  if (fence) candidates.push(fence[1]);
  const brace = text.match(/\{[\s\S]*\}/);
  if (brace) candidates.push(brace[0]);
  for (const c of candidates) {
    try { return JSON.parse(c); } catch (_) { /* try next */ }
  }
  return null;
}

// 取原生评审包：review_template / review_plan / evidence_commands / motivation
// 注意：若 loopx 命令本身失败 -> 抛错（无法获取原生能力，fail-closed）；
// 若命令成功但本 PR 不在 pull_requests（如测试/无该 PR 的环境）-> 返回包，由 main 判定降级。
function fetchPacket(repo, pr, headOid, packetFile, loopxBin) {
  if (packetFile && fs.existsSync(packetFile)) {
    return JSON.parse(fs.readFileSync(packetFile, 'utf8'));
  }
  if (!loopxBin) {
    throw new Error('loopx executable is not resolved; refusing to invoke an implicit loopx (fail-closed).');
  }
  const r = sh(
    loopxBin,
    ['pr-review', '--repo', repo, '--target-exact-head', `${pr}@${headOid}`, '--format', 'json'],
    300000,
  );
  if (r.status !== 0) {
    // P3-10：错误摘要放宽到 4000 字符，保留 `Goal was not found` 等根因，避免只剩尾部噪声。
    const detail = (r.stderr || r.stdout || (r.error && r.error.message) || '').slice(0, 4000).replace(/\n/g, ' ');
    throw new Error(`loopx pr-review packet scan failed (bin=${loopxBin}): ${detail}`);
  }
  return JSON.parse(r.stdout);
}

// 从原生包提取本 PR 的评审模板与证据指令。
// hasNativeTemplate: 该 PR 是否在包中且带原生 review_template（决定走原生主路径还是降级）。
function extractPacketReview(packet, pr, headOid) {
  const match = matchPacketPullRequest(packet, pr, headOid);
  const hasNativeTemplate = !!match && !!match.review_template && Array.isArray(match.review_template.sections) && match.review_template.sections.length > 0;
  const rt = match && match.review_template ? match.review_template : {};
  const plan = match && match.review_plan ? match.review_plan : {};
  return {
    hasNativeTemplate,
    reviewTemplate: rt,
    reviewPlan: plan,
    evidenceContract: packet.agent_response_contract && packet.agent_response_contract.review_execution_contract
      ? packet.agent_response_contract.review_execution_contract
      : {},
    evidenceCommands: match && Array.isArray(match.evidence_commands) ? match.evidence_commands : [],
    motivation: match && typeof match.motivation === 'string' ? match.motivation : '',
    behaviorBearing: !!(plan.applicability && plan.applicability.behavior_bearing_change),
    authorOwned: !!(match && match.author_owned === true),
  };
}

// 执行原生 evidence_commands，收集证据文本（供模型参考，也用于把 motivation 发布进报告）
function runEvidenceCommands(evidenceCommands) {
  const parts = [];
  for (const cmd of evidenceCommands) {
    if (typeof cmd !== 'string' || !cmd.trim()) continue;
    const r = sh('bash', ['-c', cmd], 120000);
    const out = (r.stdout || '').trim();
    parts.push(`### \`${cmd}\`\n\n\`\`\`\n${out.slice(0, 6000) || '(no output)'}\n\`\`\``);
  }
  return parts.join('\n\n');
}

function readConfiguredReviewModel() {
  const raw = (v) => {
    const s = String(v || '').trim();
    return s || null;
  };
  if (process.env.REVIEW_MODEL) return raw(process.env.REVIEW_MODEL);
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    const m = text.match(/^model\s*=\s*"([^"]+)"/m);
    return m ? raw(m[1]) : null;
  } catch (_) { return null; }
}

function loadPriorFindings(carryPath) {
  if (!carryPath || !fs.existsSync(carryPath)) return [];
  try {
    const prev = JSON.parse(fs.readFileSync(carryPath, 'utf8'));
    return (prev.findings || [])
      .filter(f => f && !String(f.file || '').includes('authentic-review.js'))
      .map((f, i) => ({
      index: i + 1,
      file: String(f.file || 'unknown').replace(/[\r\n`]/g, ''),
      line: f.line == null ? null : f.line,
      severity: String(f.severity || 'P3').replace(/[\r\n`]/g, ''),
      summary: String(f.summary || '').replace(/[\r\n]+/g, ' ').slice(0, 300),
    }));
  } catch (_) { return []; }
}

function configuredMaxRounds(repoRoot) {
  try {
    const p = path.join(repoRoot, 'loopx-workflow.config.json');
    const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
    const v = cfg && cfg.review && cfg.review.max_rounds;
    return Number.isInteger(v) && v >= 1 && v <= 5 ? v : 3;
  } catch (_) { return 3; }
}

function findingsFromPriorComments(comments, pr, headOid) {
  const reports = reviewGovernance.extractReports(comments, pr)
    .filter((r) => r.head && r.head !== String(headOid).toLowerCase());
  // null = 找不到上轮报告（fail-closed）；[] = 上轮报告存在但没有 P0–P2（合法，继续审）。
  if (!reports.length) return null;
  const latest = reports[reports.length - 1];
  return (latest.findings || [])
    .filter((f) => ['P0', 'P1', 'P2'].includes(String(f.severity)))
    .filter((f) => !['fixed', 'obsolete'].includes(String(f.status || '')))
    .map((f, i) => ({
      index: i + 1,
      id: String(f.id || `R-${latest.head.slice(0, 7)}-F${i + 1}`),
      file: String(f.file || 'unknown'),
      line: f.line == null ? null : f.line,
      severity: String(f.severity || 'P2'),
      summary: String(f.summary || '').slice(0, 300),
    }));
}

function carryoverModifiedInDiff(carryPath, repoRoot) {
  if (!carryPath || !fs.existsSync(carryPath)) return false;
  const root = repoRoot || resolveRepoRoot(process.cwd());
  let baseRef = '';
  try {
    baseRef = discoverBaseRef(root);
  } catch (_) {
    return false;
  }
  const r = sh('git', ['-C', root, 'diff', '--name-only', `${baseRef}...HEAD`, '--', carryPath]);
  return r.status === 0 && String(r.stdout || '').trim().length > 0;
}

function normalizeCarryover(raw, priorFindings) {
  if (!priorFindings.length) return [];
  if (!Array.isArray(raw)) return null;
  const allowed = new Set(['fixed', 'reproducible', 'obsolete']);
  const byIndex = new Map();
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const idx = Number(item.finding_index != null ? item.finding_index : item.index);
    const status = String(item.status || '').trim().toLowerCase();
    if (!Number.isInteger(idx) || !allowed.has(status)) return null;
    const evidence = String(item.evidence || '').replace(/[\r\n]+/g, ' ').slice(0, 500);
    if (status !== 'reproducible' && !evidence.trim()) return null;
    byIndex.set(idx, { finding_index: idx, status, evidence });
  }
  const out = priorFindings.map(p => byIndex.get(p.index));
  if (out.some(x => !x)) return null;
  return out;
}

function buildCarryoverSection(carryover, priorFindings) {
  if (!carryover || !carryover.length) return '';
  const rows = carryover.map((c, i) => {
    const p = priorFindings[i] || {};
    return `- #${c.finding_index} [${p.severity || 'P3'}] \`${p.file || 'unknown'}\` — ${p.summary || ''} → **${c.status}**${c.evidence ? `（${c.evidence}）` : ''}`;
  });
  return `### 上轮 findings 裁决 (Carryover)\n${rows.join('\n')}`;
}

module.exports = {
  parsePolicyRevision,
  readShebangProgram,
  resolveShebangProgram,
  lastNonEmptyLine,
  clipDiag,
  probeLoopxPolicyRevision,
  matchPacketPullRequest,
  matchExactPacketPullRequest,
  policyRevisionFromPacket,
  resolveReviewPolicyRevision,
  prView,
  prDiff,
  fetchPrChecks,
  extractJson,
  fetchPacket,
  extractPacketReview,
  runEvidenceCommands,
  readConfiguredReviewModel,
  loadPriorFindings,
  configuredMaxRounds,
  findingsFromPriorComments,
  carryoverModifiedInDiff,
  normalizeCarryover,
  buildCarryoverSection,
};
