'use strict';
/**
 * result-normalizer — 确定性 Schema 无损归一化与本地预检。
 *
 * 规则对齐上游 `loopx/capabilities/pr_review_queue/result_check.py` 与
 * `review_body.py`：只做机械纠偏（类型、空容器、发布一致性），
 * 绝不伪造语义结论或篡改 verdict/findings。
 */
const PROBLEM_CONTEXT_TEXT_FIELDS = ['affected_caller_or_operator', 'before_after_scenario', 'observable_outcome', 'non_goals', 'remaining_gap'];
const PROBLEM_CONTEXT_PUBLISHED_FIELDS = ['affected_caller_or_operator', 'before_after_scenario', 'observable_outcome', 'non_goals'];
const ARCHITECTURE_TEXT_FIELDS = ['reason', 'current_pr_boundary', 'validation_evidence'];
const REVIEW_SECTIONS = ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价'];
const DEFAULT_FLOORS = { 动机: 40, 改动思路: 80, 具体改动: 180, '对主干的风险': 120, 我的整体评价: 60 };
const EVIDENCE_STATUS_VALUES = ['verified', 'unverified', 'not_applicable'];
const CARRYOVER_STATUS = new Set(['fixed', 'reproducible', 'obsolete']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyValue(value) {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

function hasNonStringObjectItem(value) {
  return Array.isArray(value) && value.some((item) => item !== null && typeof item === 'object');
}

/**
 * 标量文本字段遇到 `string[]` 时无损拼接。
 * P2-5：含非字符串对象元素的数组必须**拒绝**归一化——`String({})` 会产出
 * `"[object Object]"` 伪造正文。拒绝时原样返回，由调用方记录 repairs 并交给预检报错。
 */
function normalizeTextScalar(value) {
  if (!Array.isArray(value)) return value;
  if (hasNonStringObjectItem(value)) return value;
  const parts = value
    .map((item) => (typeof item === 'string' ? item : (item == null ? '' : String(item))))
    .filter((item) => item.trim().length > 0);
  return parts.join('\n');
}

function repair(repairs, path, action, extra) {
  repairs.push({ path, action, ...(extra || {}) });
}

/**
 * 薄宿主 Reviewer 型号声明收口（PR #207 Codex P3）。
 *
 * 当宿主运行时明确声明 `LOOPX_REVIEW_MODEL` / `LOOPX_REVIEW_PROVIDER` 时，以宿主
 * 观测为准覆盖模型在 `self_reported` 中可能误填的型号；`reviewer` 缺省时由宿主
 * 归一化填充，但绝不伪造 `runtime_reported`。
 */
function normalizeReviewerDeclaration(result, repairs, env) {
  const model = String((env && env.LOOPX_REVIEW_MODEL) || '').trim();
  const provider = String((env && env.LOOPX_REVIEW_PROVIDER) || '').trim();
  if (!model && !provider) return;
  if (!isPlainObject(result.reviewer)) {
    result.reviewer = { actor_kind: 'model_agent', declaration_source: 'self_reported', ...(model ? { declared_model: model } : {}), ...(provider ? { declared_provider: provider } : {}) };
    repair(repairs, 'reviewer', 'host_filled_reviewer_declaration');
  } else if (model && result.reviewer.declared_model !== model) {
    repair(repairs, 'reviewer.declared_model', 'host_override_declared_model', { from: result.reviewer.declared_model, to: model });
    result.reviewer.declared_model = model;
  }
  if (provider && result.reviewer.declared_provider !== provider) {
    repair(repairs, 'reviewer.declared_provider', 'host_override_declared_provider', { from: result.reviewer.declared_provider, to: provider });
    result.reviewer.declared_provider = provider;
  }
  // PR #210 P3：宿主覆盖型号后，review_body 顶部 `Reviewer:` 声明若仍写旧型号，
  // 会造成正文与结构化声明不一致（可被用来伪装执行者）；显式记录 repair 警告。
  const reviewBody = typeof result.review_body === 'string' ? result.review_body : '';
  const line = /^\s*Reviewer:\s*(.+)$/m.exec(reviewBody);
  if (line) {
    const declared = line[1].toLowerCase();
    const effectiveModel = String(result.reviewer.declared_model || '').toLowerCase();
    const effectiveProvider = String(result.reviewer.declared_provider || '').toLowerCase();
    const mismatch = (effectiveModel && !declared.includes(effectiveModel))
      || (effectiveProvider && !declared.includes(effectiveProvider));
    if (mismatch) {
      repair(repairs, 'review_body', 'reviewer_line_mismatch', { line: line[1].trim().slice(0, 120), declared_model: result.reviewer.declared_model, declared_provider: result.reviewer.declared_provider });
    }
  }
}

/** P3 非阻塞建议：结构归一化并按 `file|line|summary` 去重（仅记录一次）。 */
function normalizeP3(result, repairs) {
  if (!Array.isArray(result.p3)) return;
  const seen = new Set();
  const out = [];
  for (const item of result.p3) {
    if (!isPlainObject(item)) continue;
    const row = { id: String(item.id || ''), severity: 'P3', file: String(item.file || ''), line: Number.isInteger(item.line) ? item.line : null, summary: String(item.summary || '').slice(0, 300) };
    const key = `${row.file}|${row.line == null ? '-' : row.line}|${row.summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  if (out.length !== result.p3.length) {
    repair(repairs, 'p3', 'deduped_p3', { from: result.p3.length, to: out.length });
  }
  result.p3 = out;
  // F5：p3 必须同时进入 `result.findings`（severity=P3），否则发布正文的
  // findings marker 会丢失非阻塞建议，后续 carryover 也无从追踪。
  if (out.length) {
    const findings = Array.isArray(result.findings) ? result.findings : [];
    const existing = new Set(findings.map((f) => {
      if (!isPlainObject(f)) return '';
      return `${String(f.file || '')}|${f.line == null ? '-' : f.line}|${String(f.summary || '')}`;
    }));
    let merged = 0;
    for (const row of out) {
      const key = `${row.file}|${row.line == null ? '-' : row.line}|${row.summary}`;
      if (existing.has(key)) continue;
      existing.add(key);
      findings.push({ ...row });
      merged += 1;
    }
    result.findings = findings;
    if (merged) repair(repairs, 'findings', 'merged_p3_into_findings', { merged });
  }
}

/** 归一化单个字符串数组字段；拒绝对象元素时只记录 repair，不改写语义。 */
function joinTextArray(repairs, path, value) {
  if (!Array.isArray(value)) return value;
  const next = normalizeTextScalar(value);
  if (next === value) {
    repair(repairs, path, 'rejected_non_string_items', { from_type: 'array', to_type: 'array' });
    return value;
  }
  repair(repairs, path, 'joined_text_array', { from_type: 'array', to_type: 'string' });
  return next;
}

function normalizeArchitectureAssessment(repairs, path, value) {
  if (!isPlainObject(value)) return;
  for (const field of ARCHITECTURE_TEXT_FIELDS) {
    if (!Array.isArray(value[field])) continue;
    value[field] = joinTextArray(repairs, `${path}.${field}`, value[field]);
  }
  if (Array.isArray(value.mechanisms)) for (let i = 0; i < value.mechanisms.length; i++) {
    const m = value.mechanisms[i];
    if (!isPlainObject(m) || !isPlainObject(m.effect_check)) continue;
    for (const field of ['verdict', 'comparison', 'evidence']) if (Array.isArray(m.effect_check[field])) m.effect_check[field] = joinTextArray(repairs, `${path}.mechanisms[${i}].effect_check.${field}`, m.effect_check[field]);
  }
}

function normalizeEvidenceRow(repairs, path, row) {
  if (!isPlainObject(row)) return;
  if (Array.isArray(row.unverified_dimensions) && row.unverified_dimensions.length === 0) {
    delete row.unverified_dimensions;
    repair(repairs, `${path}.unverified_dimensions`, 'removed_empty_container');
  }
  if (row.problem_context && isPlainObject(row.problem_context)) {
    // 兼容 evidence 行内嵌套 problem_context 的形态。
    for (const field of PROBLEM_CONTEXT_TEXT_FIELDS) {
      if (!Array.isArray(row.problem_context[field])) continue;
      row.problem_context[field] = joinTextArray(repairs, `${path}.problem_context.${field}`, row.problem_context[field]);
    }
  }
  if (isPlainObject(row.architecture_assessment)) {
    normalizeArchitectureAssessment(repairs, `${path}.architecture_assessment`, row.architecture_assessment);
  }
}

/**
 * @param {any} input
 * @param {{ env?: Record<string, string|undefined> }} [options]
 * @returns {{ result: any, repairs: any[] }}
 */
function normalizeResult(input, options = {}) {
  const repairs = [];
  const result = JSON.parse(JSON.stringify(input == null ? {} : input));
  const env = (options && options.env) || process.env || {};
  normalizeReviewerDeclaration(result, repairs, env);
  normalizeP3(result, repairs);
  if (Array.isArray(result.unverified_dimensions) && result.unverified_dimensions.length === 0) {
    delete result.unverified_dimensions;
    repair(repairs, 'unverified_dimensions', 'removed_empty_container');
  }
  if (!Array.isArray(result.findings)) {
    if (result.findings == null) result.findings = [];
  }
  if (isPlainObject(result.evidence)) {
    for (const [id, row] of Object.entries(result.evidence)) {
      normalizeEvidenceRow(repairs, `evidence.${id}`, row);
    }
    const pc = result.evidence.problem_context;
    if (isPlainObject(pc)) {
      for (const field of PROBLEM_CONTEXT_TEXT_FIELDS) {
        if (!Array.isArray(pc[field])) continue;
        pc[field] = joinTextArray(repairs, `evidence.problem_context.${field}`, pc[field]);
      }
    }
    const cp = result.evidence.change_proportionality;
    if (isPlainObject(cp) && isPlainObject(cp.architecture_assessment)) {
      normalizeArchitectureAssessment(repairs, 'evidence.change_proportionality.architecture_assessment', cp.architecture_assessment);
    }
    for (const [id, row] of Object.entries(result.evidence)) {
      if (!isPlainObject(row) || row.status !== 'verified') continue;
      // 对齐 loopx 2.4.4 result_check.py：detail 只排除 status 与 verdict；
      // `reason`（以及 unverified_dimensions 等）都是合法证据明细，不得被忽略。
      const detail = Object.entries(row).filter(
        ([key]) => !['status', 'verdict'].includes(key),
      );
      const hasDetail = detail.some(([, value]) => !isEmptyValue(value));
      if (!hasDetail) {
        row.status = 'unverified';
        row.reason = row.reason || 'host_normalized: verified without evidence detail';
        repair(repairs, `evidence.${id}.status`, 'downgraded_verified_without_detail', {
          from: 'verified', to: 'unverified',
        });
      }
    }
  }
  return { result, repairs };
}

// ---------------------------------------------------------------------------
// 可见文本与五段字数（对齐 review_body.py：忽略代码围栏、HTML 注释、链接 URL、
// 40/64 位提交号，只统计字母/数字）。
// ---------------------------------------------------------------------------
function visibleLines(body) {
  const lines = [];
  let fence = null;
  let commentOpen = false;
  for (const line of String(body || '').split('\n')) {
    if (fence) {
      const closing = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (closing && closing[1][0] === fence[0] && closing[1].length >= fence.length) fence = null;
      continue;
    }
    let visible = '';
    let offset = 0;
    let open = commentOpen;
    while (offset < line.length) {
      if (open) {
        const end = line.indexOf('-->', offset);
        if (end < 0) break;
        open = false;
        offset = end + 3;
      } else {
        const start = line.indexOf('<!--', offset);
        if (start < 0) { visible += line.slice(offset); break; }
        visible += line.slice(offset, start);
        open = true;
        offset = start + 4;
      }
    }
    commentOpen = open;
    const opening = visible.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (opening && (opening[1][0] === '~' || !opening[2].includes('`'))) {
      fence = opening[1];
      continue;
    }
    lines.push(visible);
  }
  return lines;
}

function proseSize(lines) {
  const unique = [...new Set(lines)];
  const prose = unique.join('\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+|\b[0-9a-fA-F]{40,64}\b/g, '');
  let count = 0;
  for (const ch of prose) {
    if (/[\p{L}\p{N}]/u.test(ch)) count += 1;
  }
  return count;
}

/**
 * 解析五段正文并同时报告重复的中文二级标题（P2-5，对齐 loopx 2.4.4：
 * 重复章节会产出 `duplicate_section:<label>`）。
 * @param {string} body
 * @returns {{sections: Map<string, string[]>, duplicates: string[]}}
 */
function parseReviewSections(body) {
  const sections = new Map();
  const duplicates = [];
  let current = null;
  let level = 0;
  for (const line of visibleLines(body)) {
    const stripped = line.trim();
    const heading = stripped.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const headingLevel = heading[1].length;
      const label = heading[2].trim();
      const canonical = REVIEW_SECTIONS.find((section) =>
        label === section || label === `${section} / ${
          { 动机: 'Motivation', 改动思路: 'Approach', 具体改动: 'Changes', '对主干的风险': 'Risks', 我的整体评价: 'Verdict' }[section]
        }`);
      if (canonical) {
        if (sections.has(canonical) && !duplicates.includes(canonical)) duplicates.push(canonical);
        if (!sections.has(canonical)) sections.set(canonical, []);
        current = canonical;
        level = headingLevel;
      } else if (headingLevel <= level) {
        current = null;
      }
      continue;
    }
    if (/^english verdict\s*:/i.test(stripped.replace(/\*\*/g, ''))) continue;
    if (current && stripped) sections.get(current).push(stripped);
  }
  return { sections, duplicates };
}

/** @param {string} body @returns {Record<string, number>} */
function reviewSectionSizes(body) {
  const out = {};
  for (const [label, lines] of parseReviewSections(body).sections) out[label] = proseSize(lines);
  return out;
}

function normalizedProse(text) {
  return String(text || '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, '');
}

function englishVerdicts(body) {
  const verdicts = [];
  for (const line of visibleLines(body)) {
    const m = line.trim().replace(/\*\*/g, '').match(/^english verdict\s*:\s*(APPROVE|REQUEST_CHANGES)\b/i);
    if (m) verdicts.push(m[1].toUpperCase());
  }
  return verdicts;
}

function reviewerLines(body) {
  const lines = [];
  for (const line of visibleLines(body)) {
    const m = line.trim().replace(/\*\*/g, '').match(/^reviewer\s*:\s*(.+)$/i);
    if (m) lines.push(m[1].trim());
  }
  return lines;
}

function matchPacketPr(packet, targetOrPr, headOid) {
  const prs = isPlainObject(packet) && Array.isArray(packet.pull_requests) ? packet.pull_requests : [];
  const target = headOid !== undefined
    ? `${targetOrPr}@${String(headOid || '').toLowerCase()}`
    : String(targetOrPr || '').toLowerCase();
  if (!target) return null;
  return prs.find((p) => p && `${p.number}@${String(p.head_oid || '').toLowerCase()}` === target) || null;
}

function requiredEvidenceIds(packet, prEntry) {
  const fromPlan = prEntry && prEntry.review_plan && Array.isArray(prEntry.review_plan.required_evidence_ids)
    ? prEntry.review_plan.required_evidence_ids
    : [];
  if (fromPlan.length) return fromPlan;
  const contract = isPlainObject(packet)
    && packet.agent_response_contract
    && packet.agent_response_contract.review_execution_contract;
  const reqs = contract && Array.isArray(contract.evidence_requirements) ? contract.evidence_requirements : [];
  return reqs.map((r) => r && r.evidence_id).filter((id) => typeof id === 'string' && id);
}

function requirementFor(packet, id) {
  const contract = isPlainObject(packet)
    && packet.agent_response_contract
    && packet.agent_response_contract.review_execution_contract;
  const reqs = contract && Array.isArray(contract.evidence_requirements) ? contract.evidence_requirements : [];
  return reqs.find((r) => r && r.evidence_id === id) || null;
}

/**
 * 本地预检：返回结构化 `missing_or_invalid_keys[]`。
 * @param {{result?: any, packet?: any, reviewBody?: string, priorFindings?: any[]}} [args]
 */
function precheckResult({ result, packet, reviewBody, priorFindings } = {}) {
  const keys = [];
  // approval_blockers 对齐 loopx result_check.py 的 blockers：不影响结构 `ok`，
  // 但必须如实上报（例如必填证据行未 verified）。发布与否仍由原生 check-result 裁决。
  const blockers = [];
  const add = (path, reason, extra) => keys.push({ path, reason, ...(extra || {}) });
  const addBlocker = (path, reason, extra) => blockers.push({ path, reason, ...(extra || {}) });
  const res = isPlainObject(result) ? result : {};
  if (res.schema_version !== 'pull_request_review_result_v1') {
    add('schema_version', 'unsupported_schema', { actual: res.schema_version });
  }
  if (!Number.isInteger(res.review_policy_revision) || res.review_policy_revision <= 0) {
    add('review_policy_revision', 'not_positive_integer');
  }
  const prEntry = matchPacketPr(packet, res.target_exact_head);
  if (packet && !prEntry) add('target_exact_head', 'no_matching_packet_pr');
  if (prEntry && prEntry.review_action_kind === null) {
    add('target_exact_head', 'inventory_only_head');
  }
  const contract = packet && packet.agent_response_contract && packet.agent_response_contract.review_execution_contract;
  if (contract && Number.isInteger(contract.policy_revision)
      && res.review_policy_revision !== contract.policy_revision) {
    add('review_policy_revision', 'stale_or_mismatched', {
      expected: contract.policy_revision, actual: res.review_policy_revision,
    });
  }

  const body = String(reviewBody != null ? reviewBody : (res.review_body || ''));
  if (!body.trim()) add('review_body', 'missing');
  // 五段标题与字数下限；重复的中文二级标题必须 fail-closed（P2-5）。只解析一次。
  const parsedSections = parseReviewSections(body);
  const motivation = normalizedProse((parsedSections.sections.get('动机') || []).join('\n'));

  const evidence = isPlainObject(res.evidence) ? res.evidence : null;
  if (!evidence) add('evidence', 'not_object');
  const ids = requiredEvidenceIds(packet, prEntry);
  for (const id of ids) {
    const row = evidence ? evidence[id] : null;
    if (!isPlainObject(row)) { add(`evidence.${id}`, 'missing'); continue; }
    if (!EVIDENCE_STATUS_VALUES.includes(row.status)) {
      add(`evidence.${id}.status`, 'invalid_status', { actual: row.status });
    }
    // P2-5：必填证据行必须是 verified（对齐 loopx 2.4.4 blockers 语义）。
    if (row.status !== 'verified') {
      addBlocker(`evidence.${id}.status`, 'not_verified', { actual: row.status });
      continue;
    }
    // detail 只排除 status / verdict；reason 及其它字段都是合法证据明细。
    const detail = Object.entries(row).filter(([k, v]) => !['status', 'verdict'].includes(k) && !isEmptyValue(v));
    if (!detail.length) { add(`evidence.${id}`, 'missing_evidence_detail'); continue; }
    const requirement = requirementFor(packet, id);
    if (requirement && Array.isArray(requirement.fields)) {
      for (const field of requirement.fields) {
        if (isEmptyValue(row[field])) add(`evidence.${id}.${field}`, 'missing_field');
      }
    }
    if (id === 'problem_context') {
      const applicable = row.verdict === 'justified_increment'
        ? [...PROBLEM_CONTEXT_PUBLISHED_FIELDS, 'remaining_gap']
        : PROBLEM_CONTEXT_PUBLISHED_FIELDS;
      for (const field of PROBLEM_CONTEXT_TEXT_FIELDS) {
        if (!(field in row) || isEmptyValue(row[field])) continue;
        if (typeof row[field] !== 'string') {
          add(`evidence.${id}.${field}`, 'not_text', { actual_type: Array.isArray(row[field]) ? 'array' : typeof row[field] });
          continue;
        }
        if (applicable.includes(field) && motivation && !motivation.includes(normalizedProse(row[field]))) {
          add(`evidence.${id}.${field}`, 'not_published', { section: '动机' });
        }
      }
    }
    if (id === 'change_proportionality') {
      const aa = row.architecture_assessment;
      if (aa != null && !isPlainObject(aa)) {
        add(`evidence.${id}.architecture_assessment`, 'not_object');
      } else if (isPlainObject(aa)) {
        for (const field of ARCHITECTURE_TEXT_FIELDS) {
          if (!(field in aa) || isEmptyValue(aa[field])) continue;
          if (typeof aa[field] !== 'string') {
            add(`evidence.${id}.architecture_assessment.${field}`, 'not_text', {
              actual_type: Array.isArray(aa[field]) ? 'array' : typeof aa[field],
            });
          }
        }
        const aaSpec = isPlainObject(requirement && requirement.architecture_assessment) ? requirement.architecture_assessment : null, prefix = `evidence.${id}.architecture_assessment`;
        const ecSpec = aaSpec && isPlainObject(aaSpec.effect_check) ? aaSpec.effect_check : null, ecReq = Boolean(ecSpec) || Boolean(aaSpec && Array.isArray(aaSpec.mechanism_fields) && aaSpec.mechanism_fields.includes('effect_check'));
        if (aaSpec && Array.isArray(aaSpec.blocking_decisions) && aaSpec.blocking_decisions.includes(aa.decision)) addBlocker(`${prefix}.decision`, 'blocking_decision', { actual: aa.decision });
        if (aa.decision === 'not_applicable') {
          if (aa.mechanisms != null && (!Array.isArray(aa.mechanisms) || aa.mechanisms.length)) add(`${prefix}.mechanisms`, 'unexpected_mechanisms');
        } else if (ecReq) {
          if (!Array.isArray(aa.mechanisms) || !aa.mechanisms.length) add(`${prefix}.mechanisms`, 'missing_mechanisms');
          else for (let i = 0; i < aa.mechanisms.length; i++) {
            const m = aa.mechanisms[i], mp = `${prefix}.mechanisms[${i}]`, ec = isPlainObject(m) ? m.effect_check : null;
            if (!isPlainObject(m)) { add(mp, 'not_object'); continue; }
            for (const field of aaSpec.mechanism_fields || []) if (field !== 'effect_check' && !(typeof m[field] === 'string' && m[field].trim())) add(`${mp}.${field}`, 'missing_or_invalid_field');
            if (Array.isArray(aaSpec.responsibility_values) && !aaSpec.responsibility_values.includes(m.responsibility)) add(`${mp}.responsibility`, 'invalid_responsibility', { actual: m.responsibility });
            if (!isPlainObject(ec)) { add(`${mp}.effect_check`, 'not_object'); continue; }
            const es = ecSpec || {}, fields = es.fields || ['verdict', 'comparison', 'evidence'], verdicts = es.verdict_values || ['aligned', 'violated', 'not_yet_proven'], blocking = es.blocking_verdicts || ['violated', 'not_yet_proven'];
            for (const field of fields) if (!(typeof ec[field] === 'string' && ec[field].trim())) add(`${mp}.effect_check.${field}`, 'missing_or_invalid_field');
            if (!verdicts.includes(ec.verdict)) add(`${mp}.effect_check.verdict`, 'invalid_verdict', { actual: ec.verdict });
            else if (blocking.includes(ec.verdict)) addBlocker(`${mp}.effect_check.verdict`, 'blocking_verdict', { actual: ec.verdict });
          }
        }
      }
    }
  }

  // 五段标题与字数下限
  const templateSections = prEntry && prEntry.review_template && Array.isArray(prEntry.review_template.sections)
    ? prEntry.review_template.sections
    : [];
  const floors = templateSections.length
    ? Object.fromEntries(templateSections
      .filter((s) => s && REVIEW_SECTIONS.includes(s.label))
      .map((s) => [s.label, Number(s.minimum_prose_characters) || 0]))
    : DEFAULT_FLOORS;
  for (const label of parsedSections.duplicates) {
    add(`review_body.${label}`, 'duplicate_section');
  }
  const sizes = {};
  for (const [label, lines] of parsedSections.sections) sizes[label] = proseSize(lines);
  for (const label of REVIEW_SECTIONS) {
    const floor = Number(floors[label]);
    if (!(label in sizes)) { add(`review_body.${label}`, 'missing_section'); continue; }
    if (Number.isFinite(floor) && sizes[label] < floor) {
      add(`review_body.${label}`, 'section_too_short', { actual: sizes[label], minimum: floor });
    }
  }

  // Reviewer 行：恰好一条，且为可见首行，含四键。
  const reviewers = reviewerLines(body);
  if (reviewers.length !== 1) {
    add('review_body.reviewer', 'body_line_missing_or_ambiguous', { count: reviewers.length });
  } else {
    const firstVisible = visibleLines(body).map((l) => l.trim()).find(Boolean) || '';
    if (!/^reviewer\s*:/i.test(firstVisible.replace(/\*\*/g, ''))) {
      add('review_body.reviewer', 'not_first_visible_line');
    }
    const line = reviewers[0].toLowerCase();
    for (const token of ['model_agent', 'model=', 'provider=', 'source=']) {
      if (!line.includes(token)) add('review_body.reviewer', `missing_key:${token}`);
    }
  }

  // Reviewed head：必须是精确 head 的独立一行，且与 target_exact_head 完全一致。
  const targetOid = String(res.target_exact_head || '').split('@')[1] || '';
  const heads = visibleLines(body).filter((l) => /^\**\s*reviewed head\s*\**\s*:/i.test(l.trim()));
  if (heads.length !== 1) {
    add('review_body.reviewed_head', 'missing_or_ambiguous', { count: heads.length });
  } else {
    const head = heads[0].split(':').slice(1).join(':').trim().replace(/\*\*/g, '');
    if (!/^[0-9a-f]{40}$/i.test(head)) {
      add('review_body.reviewed_head', 'not_a_commit_id', { actual: head });
    } else if (!/^[0-9a-f]{40}$/i.test(targetOid)) {
      add('target_exact_head', 'not_a_commit_id', { actual: res.target_exact_head });
    } else if (head.toLowerCase() !== targetOid.toLowerCase()) {
      add('review_body.reviewed_head', 'mismatched_head', { expected: targetOid.toLowerCase(), actual: head.toLowerCase() });
    }
  }

  // English verdict：唯一且与结构化 verdict 一致。
  const verdicts = englishVerdicts(body);
  if (verdicts.length !== 1) {
    add('review_body.english_verdict', verdicts.length === 0 ? 'missing' : 'ambiguous', { count: verdicts.length });
  } else if (res.verdict && verdicts[0] !== String(res.verdict).toUpperCase()) {
    add('review_body.english_verdict', 'disagrees_with_verdict', {
      expected: res.verdict, actual: verdicts[0],
    });
  }

  // carryover：存在上轮 findings 时必须逐条覆盖索引。
  const prior = Array.isArray(priorFindings) ? priorFindings : [];
  if (prior.length) {
    const carry = res.carryover;
    if (!Array.isArray(carry)) {
      add('carryover', 'missing');
    } else {
      const byIndex = new Map();
      let malformed = false;
      for (const item of carry) {
        if (!isPlainObject(item)) { malformed = true; continue; }
        const idx = Number(item.finding_index != null ? item.finding_index : item.index);
        const status = String(item.status || '').toLowerCase();
        if (!Number.isInteger(idx) || !CARRYOVER_STATUS.has(status)) { malformed = true; continue; }
        if (status !== 'reproducible' && !String(item.evidence || '').trim()) { malformed = true; continue; }
        byIndex.set(idx, item);
      }
      if (malformed) add('carryover', 'malformed_entry');
      for (const item of prior) {
        const idx = Number(item && item.index != null ? item.index : 0);
        if (!byIndex.has(idx)) add('carryover', 'missing_index', { finding_index: idx });
      }
    }
  }

  return { ok: keys.length === 0, missing_or_invalid_keys: keys, approval_blockers: blockers };
}

module.exports = {
  normalizeResult,
  precheckResult,
  matchPacketPr,
  normalizeTextScalar,
  reviewSectionSizes,
  reviewerLines,
};
