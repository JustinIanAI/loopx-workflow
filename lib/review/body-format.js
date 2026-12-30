'use strict';
/**
 * body-format — 审查正文的确定性规整（不改写五段内容）。
 *
 *   - Reviewer 行 / English verdict 行唯一且合规；
 *   - 精确 head 独立成行；
 *   - 原生 motivation 与 problem_context 要素发布进「动机」段；
 *   - 上轮 findings 裁决与 Salvage 披露；
 *   - verdict 封顶与模型输出形状归一。
 */
const { declaredModelFamily } = require('./model-runner');

const AUTHOR_OWNED_REVIEW_TITLES = {
  APPROVE: 'Approval conclusion (author-owned PR; GitHub blocks formal self-approval)',
  REQUEST_CHANGES: 'Request changes conclusion (author-owned PR; GitHub blocks formal self-review)',
};

// 把模型 verdict 归一为大写原生值
function normalizeVerdict(v) {
  const s = String(v || '').trim().toUpperCase();
  if (s === 'APPROVE') return 'APPROVE';
  if (s === 'REQUEST_CHANGES' || s === 'REQUEST CHANGES' || s === 'CHANGES_REQUESTED') return 'REQUEST_CHANGES';
  return 'REQUEST_CHANGES'; // fail-closed default
}

// 把模型 findings 的严重度归一为原生 P0-P3
function normalizeFindings(findings) {
  if (!Array.isArray(findings)) return [];
  const map = { blocker: 'P0', major: 'P1', minor: 'P2', advisory: 'P3' };
  return findings.map(f => {
    let sev = String(f.severity || '').trim();
    if (map[sev]) sev = map[sev];
    if (!['P0', 'P1', 'P2', 'P3'].includes(sev)) sev = 'P3';
    return {
      file: f.file || 'unknown',
      line: typeof f.line === 'number' ? f.line : (f.line == null ? null : Number(f.line) || null),
      severity: sev,
      summary: f.summary || '',
      repro: f.repro || '',
      blocking: sev === 'P0' || sev === 'P1',
    };
  });
}

// #100：salvage 恢复必须显式披露恢复范围到「我的整体评价」，禁止静默把残缺/补全输出当正常结果。
function salvageDisclosureLine(salvage) {
  if (!salvage || typeof salvage !== 'object') return '';
  const stageLabel = salvage.stage === 'stage2'
    ? '阶段 2 证据对齐'
    : (salvage.stage === 'cross-validate' ? '交叉核验' : '阶段 1 评审');
  const scope = Array.isArray(salvage.scope) && salvage.scope.length ? salvage.scope.join('、') : '完整 JSON';
  const attempt = salvage.attempt == null ? '?' : String(salvage.attempt);
  const errorClass = salvage.error_class || 'ETIMEDOUT';
  return `> 恢复披露（salvage）：${stageLabel}在 ${errorClass} 中断后，主机从第 ${attempt} 次尝试的部分输出中恢复出完整 JSON（恢复范围：${scope}；原始输出 ${Number(salvage.bytes) || 0} bytes；恢复依据：JSON 可解析且当前阶段必备可核验件齐全）。`;
}

function insertIntoSection(text, heading, block, { create = false } = {}) {
  const lines = String(text || '').split('\n');
  const idx = lines.findIndex((l) => l.trim().replace(/^#+\s*/, '') === heading && /^#+\s/.test(l.trim()));
  if (idx === -1) return create ? `${String(text || '')}\n\n## ${heading}\n${block}` : String(text || '');
  let end = lines.length;
  for (let i = idx + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i].trim())) { end = i; break; }
  }
  const before = lines.slice(0, end).join('\n').replace(/\s+$/, '');
  const after = lines.slice(end).join('\n');
  return after ? `${before}\n\n${block}\n\n${after}` : `${before}\n\n${block}`;
}

function appendSalvageDisclosure(reviewBody, salvage) {
  const list = Array.isArray(salvage) ? salvage : (salvage ? [salvage] : []);
  const lines = list.map(salvageDisclosureLine).filter(Boolean);
  if (!lines.length) return String(reviewBody || '');
  return insertIntoSection(String(reviewBody || ''), '我的整体评价', lines.join('\n'), { create: true });
}

function finalizeReviewBody(body, { headOid, verdict, reviewer, motivation, problemContext, carryoverSection, authorOwned, salvage }) {
  let text = String(body || '');
  const modelName = String((reviewer && reviewer.declared_model) || 'codex').replace(/[\/:@]/g, '-');
  const provider = String((reviewer && reviewer.declared_provider) || 'openai').replace(/[\/:@]/g, '-');
  const declSrc = reviewer && reviewer.declaration_source === 'runtime_reported' ? 'runtime_reported' : 'self_reported';
  const effort = declSrc === 'runtime_reported'
    ? ` · reasoning_effort=${String((reviewer && reviewer.declared_reasoning_effort) || 'effort_unavailable').replace(/[\/:@]/g, '-')}`
    : '';

  text = text.split('\n').filter((line) => {
    const s = line.trim().replace(/\*\*/g, '');
    return !/^reviewer\s*:/i.test(s) && !/^english verdict\s*:/i.test(s);
  }).join('\n').trim();
  text = text.replace(/^#\s+(动机|改动思路|具体改动|对主干的风险|我的整体评价)\s*$/gm, '## $1');

  const reviewerLine = `Reviewer: model_agent · model=${modelName} · provider=${provider} · source=${declSrc}${effort}`;
  if (headOid) {
    text = text.split('\n').filter((line) => !/^\**\s*reviewed head\s*\**\s*:/i.test(line.trim())).join('\n').trim();
    text = `Reviewed head: ${headOid}\n\n${text}`;
  }
  if (motivation && motivation.trim() && !text.includes(motivation.trim().slice(0, 40))) {
    text = insertIntoSection(text, '动机', `> 问题背景（LoopX 抽取，原生发布）：\n>\n> ${motivation.trim().replace(/\n/g, '\n> ')}`);
  }
  if (authorOwned && AUTHOR_OWNED_REVIEW_TITLES[verdict] && !text.includes(AUTHOR_OWNED_REVIEW_TITLES[verdict])) {
    text = `${AUTHOR_OWNED_REVIEW_TITLES[verdict]}\n\n${text}`;
  }
  if (problemContext) {
    const pcItems = [
      problemContext.affected_caller_or_operator,
      problemContext.before_after_scenario,
      problemContext.observable_outcome,
      problemContext.non_goals,
      problemContext.verdict === 'justified_increment' ? problemContext.remaining_gap : '',
    ].filter((s) => typeof s === 'string' && s.trim() && !text.includes(s));
    if (pcItems.length > 0) {
      text = insertIntoSection(text, '动机', `> 动机要素（LoopX 原生契约）：\n${pcItems.map((s) => `> - ${s}`).join('\n')}`);
    }
    const vr = problemContext.outcome_impact && problemContext.outcome_impact.user_experience && problemContext.outcome_impact.user_experience.visual_review;
    if (vr && vr.decision && vr.decision !== 'not_applicable') {
      const vrMissing = [vr.reason, vr.unverified_scope].filter((s) => typeof s === 'string' && s.trim() && !text.includes(s));
      if (vrMissing.length > 0) text = insertIntoSection(text, '我的整体评价', `> 视觉复核：${vrMissing.join('；unverified_scope: ')}`);
    }
    const sb = problemContext.spec_basis;
    if (sb && sb.decision === 'mapped') {
      const refs = [sb.spec_ref, sb.spec_revision].concat(Array.isArray(sb.criteria) ? sb.criteria.map((c) => c && c.criterion_id) : [])
        .filter((s) => typeof s === 'string' && s.trim() && !text.includes(s));
      if (refs.length > 0) text = insertIntoSection(text, '具体改动', `> 规格映射引用：${refs.join(' · ')}`);
    }
  }
  if (salvage) text = appendSalvageDisclosure(text, salvage);
  if (carryoverSection && String(carryoverSection).trim() && !text.includes('### 上轮 findings 裁决')) {
    text = insertIntoSection(text, '我的整体评价', carryoverSection, { create: true });
  }
  return `${reviewerLine}\n\n${text}\n\nEnglish verdict: ${verdict}\n`;
}

/**
 * ADR-0013 Goal 4 S1: Mechanically project LoopX `approval_blockers` into
 * Section 5 `### 证据核验清单（LoopX 契约投影）` right before `## 我的整体评价`.
 * 100% derived from `approvalBlockers` (and optional `evidence` summary); never fabricates passes.
 * @param {any[]} approvalBlockers
 * @param {Record<string, any> | null} [evidence]
 * @returns {string}
 */
function renderApprovalBlockersChecklist(approvalBlockers, evidence = null) {
  const blockers = Array.isArray(approvalBlockers)
    ? approvalBlockers.map((b) => (typeof b === 'string' ? b : `${b && b.path ? b.path : 'unknown'}: ${b && b.reason ? b.reason : JSON.stringify(b)}`)).filter(Boolean)
    : [];
  if (!blockers.length) return '';
  let total = blockers.length;
  let passed = 0;
  let failed = blockers.length;
  if (evidence && typeof evidence === 'object' && !Array.isArray(evidence)) {
    const entries = Object.values(evidence).filter((v) => v && typeof v === 'object');
    if (entries.length > 0) {
      total = entries.length;
      passed = entries.filter((v) => v.status === 'verified' || v.status === 'not_applicable').length;
      failed = Math.max(blockers.length, total - passed);
    }
  }
  const lines = [
    '### 证据核验清单（LoopX 契约投影）',
    `- **核验统计**：应审 ${total} / 通过 ${passed} / 阻断 ${failed}（100% 源自 LoopX \`check-result\` \`approval_blockers\` 机械投影）`,
    ...blockers.map((b) => `- [BLOCK] \`${b}\``),
  ];
  return lines.join('\n');
}

function capVerdictInBody(reviewBody, { authorOwned = false, approvalBlockers = [], evidence = null } = {}) {
  let text = String(reviewBody || '');
  if (authorOwned) {
    if (text.includes(AUTHOR_OWNED_REVIEW_TITLES.APPROVE)) text = text.replace(AUTHOR_OWNED_REVIEW_TITLES.APPROVE, AUTHOR_OWNED_REVIEW_TITLES.REQUEST_CHANGES);
    else if (!text.includes(AUTHOR_OWNED_REVIEW_TITLES.REQUEST_CHANGES)) text = `${AUTHOR_OWNED_REVIEW_TITLES.REQUEST_CHANGES}\n\n${text}`;
  }
  const blockers = Array.isArray(approvalBlockers) ? approvalBlockers.map((b) => (typeof b === 'string' ? b : `${b && b.path ? b.path : ''}:${b && b.reason ? b.reason : ''}`)) : [], effect = [], other = [], reasons = [];
  for (const b of blockers) (/effect_check|blocking_verdict|blocking_decision|architecture_assessment/i.test(b) ? effect : /unverified|unresolved/i.test(b) ? other : []).push(b);
  if (effect.length) reasons.push('机制效果评估存在 blocking verdict/decision');
  if (other.length) reasons.push('仍有 unverified 必填证据或 unresolved 验证失败');
  const checklist = renderApprovalBlockersChecklist(approvalBlockers, evidence);
  if (checklist && !text.includes('### 证据核验清单（LoopX 契约投影）')) {
    const sec5Re = /^##\s+我的整体评价(?:\s|\/|$)/m;
    if (sec5Re.test(text)) {
      text = text.replace(sec5Re, `${checklist}\n\n$&`);
    } else {
      text = `${text.trimEnd()}\n\n${checklist}\n`;
    }
  }
  const detail = reasons.length ? `原因：${reasons.join('；')}（approval_contradicts_evidence）` : '审批与证据冲突（approval_contradicts_evidence）';
  return text.replace(/^English verdict:\s*APPROVE\s*$/m, `> [VERDICT CAPPED] ${detail}，按 LoopX verdict policy 封顶为 REQUEST_CHANGES。\n\nEnglish verdict: REQUEST_CHANGES`);
}

// 判定原生门禁是否通过（硬门禁）：以 LoopX 自己的 `ok === true` 为唯一裁决，
// 不再用 "errors 里是否含 reviewer:" 之类的前缀猜测（避免真实运行时声明错误被误判为版式错误）。
function bodyFormatPasses(checkReport) {
  const parsed = checkReport && checkReport.parsed;
  if (!parsed || typeof parsed !== 'object') {
    return { pass: false, reason: '无法解析原生 check-result 输出（fail-closed）' };
  }
  if (parsed.ok === true) return { pass: true };
  const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
  return {
    pass: false,
    reason: errors.length ? errors.join('; ') : '原生 check-result 未返回 ok=true',
  };
}

// 按原生 reviewer_declaration 契约解析声明来源：
// 仅当 LoopX 运行时（packet.reviewer_execution.status === 'runtime_reported'）才声明
// runtime_reported，并携带 model/provider/reasoning_effort/observation_id；
// 第三方模型自报（无运行时绑定）一律 self_reported，禁止伪造运行时观测。
function resolveReviewerDeclaration(packet, modelOut, primaryAgent, configuredModel, explicitRawModel) {
  const sanitizeName = (value, fallback) => {
    const s = String(value || fallback || '').replace(/[\/:@\r\n`]/g, '-').trim();
    return s || String(fallback || '');
  };
  const execution = packet && packet.reviewer_execution;
  if (execution && execution.status === 'runtime_reported') {
    return {
      actor_kind: 'model_agent',
      declaration_source: 'runtime_reported',
      declared_model: declaredModelFamily(execution.model, explicitRawModel || configuredModel || primaryAgent),
      declared_provider: sanitizeName(execution.provider, 'openai'),
      declared_reasoning_effort: sanitizeName(execution.reasoning_effort, 'effort_unavailable'),
      execution_observation_id: sanitizeName(execution.observation_id, 'observation-unavailable'),
    };
  }
  const modelDecl = modelOut && modelOut.reviewer && typeof modelOut.reviewer === 'object'
    ? modelOut.reviewer
    : null;
  const reported = modelDecl && modelDecl.declared_model;
  const raw = explicitRawModel || reported || configuredModel || primaryAgent;
  return {
    actor_kind: 'model_agent',
    declaration_source: 'self_reported',
    declared_model: declaredModelFamily(raw, primaryAgent || 'codex'),
    declared_provider: sanitizeName(modelDecl && modelDecl.declared_provider, 'openai'),
  };
}

// 原生 review_template 要求：代码类变更必须在「具体改动」下提供 `### 关键代码讲解`。
// check_review_body 只校验五段骨架，不含该子章节；这里做本地补强（fail-closed）。
function assertKeyCodeWalkthrough(reviewBody, behaviorBearing) {
  if (!behaviorBearing) return { pass: true };
  const text = String(reviewBody || '');
  const section = text.match(/##\s*具体改动[\s\S]*?(?=\n##\s|$)/);
  const hasSub = section && /###\s*关键代码讲解/.test(section[0]);
  return hasSub
    ? { pass: true }
    : { pass: false, reason: '原生 review_template 要求「具体改动」下包含 ### 关键代码讲解（代码类变更）' };
}

// 兼容模型输出：同时接受「原生新 schema」(review_body + verdict + findings + reviewer)
// 与旧 authentic_review_result_v1 schema。统一映射为本脚本内部结构。
function acceptModelOutput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const decl = raw.declaration && typeof raw.declaration === 'object' ? raw.declaration : {};
  // 模型自报的 head oid（用于 INV2 head 漂移比对）；非原生 schema 强制字段，缺省为 null。
  const headOid = typeof raw.headOid === 'string' ? raw.headOid : null;
  const reviewerFromDecl = {
    actor_kind: 'model_agent',
    declaration_source: decl.declaration || 'self_reported',
    declared_model: decl.model || decl.reviewer || 'codex',
    declared_provider: decl.provider || 'openai',
  };
  // 新 schema：模型已按原生五段式产出 review_body
  if (typeof raw.review_body === 'string' && raw.review_body.trim()) {
    return {
      review_body: raw.review_body,
      verdict: normalizeVerdict(raw.verdict),
      findings: normalizeFindings(raw.findings),
      reviewer: raw.reviewer && typeof raw.reviewer === 'object' ? raw.reviewer : reviewerFromDecl,
      evidence: raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : null,
      carryover: Array.isArray(raw.carryover) ? raw.carryover : null,
      nativeSchema: true,
      headOid,
    };
  }
  // 旧 schema：authentic_review_result_v1（无 review_body）-> 降级渲染
  if (raw.schemaVersion === 'authentic_review_result_v1' || raw.verdict || decl.reviewer) {
    // 缺失模型运行时声明 -> 视为未核验，拒绝发布（保留 INV1 fail-closed 不变量）
    if (!decl.declaration) return null;
    return {
      review_body: '',
      verdict: normalizeVerdict(raw.verdict),
      findings: normalizeFindings(raw.findings),
      reviewer: reviewerFromDecl,
      evidence: null,
      nativeSchema: false,
      headOid,
    };
  }
  return null;
}

module.exports = {
  salvageDisclosureLine,
  appendSalvageDisclosure,
  finalizeReviewBody,
  renderApprovalBlockersChecklist,
  capVerdictInBody,
  bodyFormatPasses,
  resolveReviewerDeclaration,
  assertKeyCodeWalkthrough,
  acceptModelOutput,
};
