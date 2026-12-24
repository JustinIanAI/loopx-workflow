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

function insertIntoSection(text, heading, block, { create = false, toEnd = false } = {}) {
  const pattern = toEnd
    ? new RegExp(`(##\\s*${heading}[\\s\\S]*?)$`)
    : new RegExp(`(##\\s*${heading}[\\s\\S]*?)(?=\\n##\\s|$)`);
  if (!pattern.test(text)) return create ? `${text}\n\n## ${heading}\n${block}` : text;
  return text.replace(pattern, (m) => `${m}\n\n${block}`);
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

  // 去除模型可能已写的 Reviewer / English verdict 行，统一由脚本注入，确保唯一且合规
  text = text.split('\n').filter(line => {
    const s = line.trim().replace(/\*\*/g, '');
    if (/^reviewer\s*:/i.test(s)) return false;
    if (/^english verdict\s*:/i.test(s)) return false;
    return true;
  }).join('\n').trim();
  text = text.replace(/^#\s+(动机|改动思路|具体改动|对主干的风险|我的整体评价)\s*$/gm, '## $1');

  const reviewerLine = `Reviewer: model_agent · model=${modelName} · provider=${provider} · source=${declSrc}${effort}`;
  if (headOid) {
    // 精确 head 必须是一条独立可检索的行：模型常在正文里顺手写 oid，按「全文是否
    // 含 oid」判断会漏掉标签（review P3）。先归一化已有标签，再前置唯一一条。
    text = text.split('\n').filter((line) => !/^\**\s*reviewed head\s*\**\s*:/i.test(line.trim())).join('\n').trim();
    text = `Reviewed head: ${headOid}\n\n${text}`;
  }

  // 在「动机」段内原样发布原生 motivation（满足 native problem_context 发布校验）
  if (motivation && motivation.trim() && !text.includes(motivation.trim().slice(0, 40))) {
    text = text.replace(/(^|\n)(#+\s*动机[\s\S]*?)(?=\n#+\s*改动思路)/,
      (m, p1, p2) => `${p1}${p2}\n\n> 问题背景（LoopX 抽取，原生发布）：\n>\n> ${motivation.trim().replace(/\n/g, '\n> ')}`);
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
    ];
    if (problemContext.verdict === 'justified_increment') pcItems.push(problemContext.remaining_gap);
    const published = pcItems.filter(s => typeof s === 'string' && s.trim());
    const missing = published.filter(s => !text.includes(s));
    if (missing.length > 0) {
      const pcBlock = missing.map(s => `> - ${s}`).join("\n");
      text = text.replace(/(^|\n)(#+\s*动机[\s\S]*?)(?=\n#+\s*改动思路)/,
        (m, p1, p2) => `${p1}${p2}\n\n> 动机要素（LoopX 原生契约）：\n${pcBlock}`);
    }
    const vr = problemContext.outcome_impact
      && problemContext.outcome_impact.user_experience
      && problemContext.outcome_impact.user_experience.visual_review;
    if (vr && vr.decision && vr.decision !== 'not_applicable') {
      const vrMissing = [vr.reason, vr.unverified_scope].filter(s => typeof s === 'string' && s.trim() && !text.includes(s));
      if (vrMissing.length > 0) {
        text = insertIntoSection(text, '我的整体评价', `> 视觉复核：${vrMissing.join('；unverified_scope: ')}`);
      }
    }
    const sb = problemContext.spec_basis;
    if (sb && sb.decision === 'mapped') {
      const refs = [sb.spec_ref, sb.spec_revision].concat(
        Array.isArray(sb.criteria) ? sb.criteria.map(c => c && c.criterion_id) : [],
      ).filter(s => typeof s === 'string' && s.trim() && !text.includes(s));
      if (refs.length > 0) {
        text = insertIntoSection(text, '具体改动', `> 规格映射引用：${refs.join(' · ')}`);
      }
    }
  }

  // #100：salvage 恢复范围必须在正文「我的整体评价」显式披露。
  if (salvage) text = appendSalvageDisclosure(text, salvage);

  if (carryoverSection && String(carryoverSection).trim() && !text.includes('### 上轮 findings 裁决')) {
    text = /##\s*我的整体评价/.test(text)
      ? insertIntoSection(text, '我的整体评价', carryoverSection, { toEnd: true })
      : `${text}\n\n${carryoverSection}`;
  }

  const verdictLine = `English verdict: ${verdict}`;
  return `${reviewerLine}\n\n${text}\n\n${verdictLine}\n`;
}

function capVerdictInBody(reviewBody, { authorOwned = false, approvalBlockers = [] } = {}) {
  let text = String(reviewBody || '');
  if (authorOwned) {
    if (text.includes(AUTHOR_OWNED_REVIEW_TITLES.APPROVE)) text = text.replace(AUTHOR_OWNED_REVIEW_TITLES.APPROVE, AUTHOR_OWNED_REVIEW_TITLES.REQUEST_CHANGES);
    else if (!text.includes(AUTHOR_OWNED_REVIEW_TITLES.REQUEST_CHANGES)) text = `${AUTHOR_OWNED_REVIEW_TITLES.REQUEST_CHANGES}\n\n${text}`;
  }
  const blockers = Array.isArray(approvalBlockers) ? approvalBlockers.map(String) : [], effect = [], other = [], reasons = [];
  for (const b of blockers) (/effect_check|blocking_verdict|blocking_decision|architecture_assessment/i.test(b) ? effect : /unverified|unresolved/i.test(b) ? other : []).push(b);
  if (effect.length) reasons.push('机制效果评估存在 blocking verdict/decision');
  if (other.length) reasons.push('仍有 unverified 必填证据或 unresolved 验证失败');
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
  capVerdictInBody,
  bodyFormatPasses,
  resolveReviewerDeclaration,
  assertKeyCodeWalkthrough,
  acceptModelOutput,
};
