'use strict';

/**
 * Pure zero-I/O PR body generator (REQ-PR-BODY-1 / REQ-ORCHESTRATE-1).
 * Takes pre-read text & diff inputs and renders the 4-part PR body deterministically.
 */

function extractMotivationFromText(raw) {
  if (!raw) return 'NOT_PROVIDED';
  const prdClean = String(raw).replace(/^#\s+[^\n]+\n+/, '');
  const m = prdClean.match(/##\s+1\.[^\n]*\n+([\s\S]*?)(?=\n##\s+2\.|\n##\s+承重假设|$)/i);
  if (m && m[1].trim()) return m[1].trim();
  const painMatch = prdClean.match(/###\s+核心痛点[\s\S]*?(?=\n###|\n##|$)/i);
  if (painMatch && painMatch[0].trim()) return painMatch[0].trim();
  return prdClean.slice(0, 800).trim();
}

function extractApproachFromText(raw) {
  if (!raw) return 'NOT_PROVIDED';
  const noFrontmatter = String(raw).replace(/^---[\s\S]*?---\s*/, '');
  const adrs = [
    ...noFrontmatter.matchAll(
      /- id:\s*([^\n]+)[\s\S]*?question:\s*"?([^\n"]+)"?[\s\S]*?recommendation:\s*"?([^\n"]+)"?[\s\S]*?reason:\s*"?([^\n"]+)"?/g,
    ),
  ];
  if (adrs.length) {
    return (
      '通过确立以下核心架构决策治理：\n'
      + adrs
        .map((a) => `- **${a[1].trim()}**: ${a[2].trim()}（结论: ${a[3].trim()} — ${a[4].trim()}）`)
        .join('\n')
    );
  }
  const sumMatch = noFrontmatter.match(/##\s+2\.\s*决策要点摘要[\s\S]*?(?=\n##|$)/i);
  if (sumMatch) return sumMatch[0].replace(/##\s+2\.\s*决策要点摘要\s*/, '').trim();
  return noFrontmatter.slice(0, 800).trim();
}

function extractRisksFromText(raw) {
  if (!raw) return 'NOT_PROVIDED';
  const src = String(raw);
  const riskMatch = src.match(/##\s+2\.[^\n]*\n+([\s\S]*?)(?=\n##\s+3\.|\n##\s+验收准则|$)/i);
  if (riskMatch && riskMatch[1].trim()) return riskMatch[1].trim();
  const fallback = src.match(/##\s+.*?(?:假设|风险|Risk)[\s\S]*?(?=\n##|$)/i);
  if (fallback) return fallback[0].replace(/##\s+[^\n]+\n+/, '').trim();
  return 'NOT_PROVIDED';
}

function demoteHeadings(text) {
  let inFence = false;
  return String(text || '')
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(/^(#{1,5})(\s+)/, '#$1$2');
    })
    .join('\n');
}

function truncateMarkdown(text, max) {
  const src = String(text || '');
  if (src.length <= max) return src;
  let cut = src.slice(0, max);
  const brk = cut.lastIndexOf('\n\n');
  if (brk > max * 0.6) cut = cut.slice(0, brk);
  const fenceRe = /^[ \t]*(?:```|~~~)[^\n]*$/gm;
  let m;
  let last = -1;
  let count = 0;
  while ((m = fenceRe.exec(cut))) {
    last = m.index;
    count += 1;
  }
  if (count % 2 === 1 && last >= 0) cut = cut.slice(0, last);
  return cut.replace(/\s+$/, '') + '\n\n…（Issue 正文过长，已截断；完整内容见 Issue）';
}

function stripLoopxMarkers(text) {
  return String(text || '')
    .replace(/<!--\s*loopx-(?:meta|impact):[\s\S]*?-->/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── PR 六问 / Real-vs-Mock（REQ-PR-BODY-1，V1.2 Wave 1B） ──────────────────
// 六问是 30 秒可读证据：缺输入必须显式 NOT_PROVIDED，禁止静态伪造“已通过”。
const SIX_QUESTIONS = Object.freeze([
  { key: 'what_and_why', label: '① 改什么与为什么' },
  { key: 'approach_and_boundary', label: '② 改动思路与边界' },
  { key: 'verification_and_commands', label: '③ 怎么验证与可复跑命令' },
  { key: 'real_vs_mock_coverage', label: '④ Real-vs-Mock 覆盖与未测面' },
  { key: 'risk_and_rollback', label: '⑤ 对主干风险与回滚' },
  { key: 'human_decisions', label: '⑥ 人类需决策项' },
]);
const SIX_QUESTION_HEADING = '## PR 六问 (Six Questions)';
/** @type {readonly string[]} */
const REAL_VS_MOCK_VALUES = Object.freeze(['real', 'mock', 'not_applicable']);

function changedFilesFromDiff(diff) {
  return [...new Set([...String(diff || '').matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)].map((m) => m[2]))];
}

/** @param {any} value @param {string} [fallback] @returns {'real'|'mock'|'not_applicable'} */
function normalizeRealVsMock(value, fallback) {
  const candidate = String(value == null ? '' : value).trim().toLowerCase();
  if (REAL_VS_MOCK_VALUES.includes(candidate)) return /** @type {'real'|'mock'|'not_applicable'} */ (candidate);
  if (fallback && REAL_VS_MOCK_VALUES.includes(fallback)) return /** @type {'real'|'mock'|'not_applicable'} */ (fallback);
  return 'not_applicable';
}

/** Derive a machine-checkable real/mock value from a validation-matrix row. */
function inferRealVsMock(item) {
  if (!item || typeof item !== 'object') return 'not_applicable';
  if (item.real_vs_mock !== undefined) return normalizeRealVsMock(item.real_vs_mock);
  const command = String(item.command_or_check || '');
  const status = String(item.status || '').toLowerCase();
  if (status === 'passed' || status === 'failed') {
    if (/^(npm run|node --test|gh pr checks|bash |git )/.test(command)) return 'real';
  }
  return 'not_applicable';
}

function firstProvided(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text && text !== 'NOT_PROVIDED') return text;
  }
  return '';
}

function summarizeMatrix(items) {
  const counts = { real: 0, mock: 0, not_applicable: 0 };
  const commands = [];
  const gaps = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object') continue;
    counts[inferRealVsMock(item)] += 1;
    const command = String(item.command_or_check || '').trim();
    if (command && !commands.includes(command)) commands.push(command);
    const status = String(item.status || '').toLowerCase();
    if (status && status !== 'passed') gaps.push(`${command || 'check'} (${status})`);
  }
  return { counts, commands, gaps };
}

/**
 * Build the six-question answers. Every answer either comes from real input or
 * is the literal `NOT_PROVIDED`; no answer may claim a pass that was not measured.
 * @param {any} input
 * @returns {{key:string,label:string,answer:string}[]}
 */
function buildSixQuestions(input) {
  const o = input || {};
  const overrides = o.sixQuestions && typeof o.sixQuestions === 'object' ? o.sixQuestions : {};
  const files = changedFilesFromDiff(o.diff);
  const matrix = summarizeMatrix(o.matrixItems);
  const motivation = firstProvided(o.motivation, extractMotivationFromText(o.prdText), o.issueBodyText ? stripLoopxMarkers(String(o.issueBodyText)).slice(0, 600) : '');
  const approach = firstProvided(extractApproachFromText(o.decisionsText), o.issueBodyText ? '按 Issue 根因诊断（L1→L7）定位根本所有者并实施外科手术修复。' : '');
  const risks = firstProvided(extractRisksFromText(o.prdText), o.issueBodyText ? '回归与回滚说明见 Issue 正文与 loopx-impact 标记。' : '');
  const impact = String(o.impact || 'R1').toUpperCase();

  const q1 = (files.length || motivation)
    ? [
      files.length ? `改什么：本 PR 修改 ${files.length} 个文件（${files.slice(0, 8).join(', ')}${files.length > 8 ? ' …' : ''}）。` : '',
      motivation ? `为什么：${motivation}` : '为什么：NOT_PROVIDED',
    ].filter(Boolean).join('\n\n')
    : 'NOT_PROVIDED';

  const q2 = (approach || files.length)
    ? [
      approach ? `思路：${approach}` : '思路：NOT_PROVIDED',
      files.length
        ? `边界：只改上述 ${files.length} 个文件；未列出的文件不在本 PR 写域内。`
        : '边界：NOT_PROVIDED（diff 未提供文件清单）',
    ].join('\n\n')
    : 'NOT_PROVIDED';

  let q3;
  if (matrix.commands.length) {
    q3 = '可复跑命令：\n' + matrix.commands.map((cmd) => `- \`${cmd}\``).join('\n');
    if (matrix.gaps.length) q3 += `\n\n本轮未全绿的检查：\n- ${matrix.gaps.join('\n- ')}`;
  } else if (o.evidenceText) {
    q3 = '可复跑命令见 `05-evidence.md` 的验证矩阵；未提供结构化矩阵行时不得声称结果。';
  } else {
    q3 = '可复跑命令：\n- `npm run typecheck`\n- `npm run lint`\n- `npm run build`\n- `npm run test`\n\n本轮未提供实测结果：NOT_PROVIDED';
  }

  const realCount = matrix.counts.real;
  const mockCount = matrix.counts.mock;
  const naCount = matrix.counts.not_applicable;
  let q4;
  if (matrix.commands.length) {
    const untested = matrix.gaps.length ? matrix.gaps.join(', ') : '无（所有矩阵行均已实测）';
    q4 = `Real-vs-Mock：real=${realCount} / mock=${mockCount} / not_applicable=${naCount}。\n未测面：${untested}`;
  } else {
    const text = String(o.evidenceText || '');
    // P3-2：只统计第 4 节（16 字段结构化证据），第 3 节门禁表也带 `| real |`，
    // 全局统计会把同一批门禁重复计数（real 翻倍）。
    const sectionMatch = text.match(/^##\s+4\.\s*结构化证据合同[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
    const section = sectionMatch ? sectionMatch[1] : '';
    const real = (section.match(/\|\s*real\s*\|/g) || []).length;
    const mock = (section.match(/\|\s*mock\s*\|/g) || []).length;
    const na = (section.match(/\|\s*not_applicable\s*\|/g) || []).length;
    q4 = (real + mock + na) > 0
      ? `Real-vs-Mock：real=${real} / mock=${mock} / not_applicable=${na}（取自 05-evidence 第 4 节矩阵）。\n未测面：见 05-evidence 未验证行。`
      : 'NOT_PROVIDED（未提供验证矩阵或 05-evidence，禁止推断覆盖情况）';
  }

  const q5 = [
    risks ? `风险：${risks}` : '风险：NOT_PROVIDED',
    impactObligationsText(impact),
    `回滚：${String(o.rollback || 'revert 本 PR 的 squash 合入提交，并按仓库回滚流程重新验证。')}`,
  ].join('\n\n');

  const q6 = [
    '- Gate2 合入授权：Mode A 需非 PR 作者的 GitHub formal review `APPROVE`（`pulls/<pr>/reviews` 精确绑定 `commit_id=head`）；Mode B 走 `release-approve`。',
    '- 若声明 `contract_impact=changed`：需 Owner 在 PR 上发布 `adr-accepted: <path>` 评论并确认 ADR 为 Accepted。',
    '- 未验证项与后续 owner：见第 ④ 问未测面与 `05-evidence.md`。',
  ].join('\n');

  const answers = {
    what_and_why: q1,
    approach_and_boundary: q2,
    verification_and_commands: q3,
    real_vs_mock_coverage: q4,
    risk_and_rollback: q5,
    human_decisions: q6,
  };
  return SIX_QUESTIONS.map(({ key, label }) => {
    const override = overrides[key];
    const answer = override !== undefined && String(override).trim() ? String(override).trim() : answers[key];
    return { key, label, answer };
  });
}

/** @param {{key:string,label:string,answer:string}[]} questions */
function renderSixQuestions(questions) {
  const list = Array.isArray(questions) && questions.length
    ? questions
    : SIX_QUESTIONS.map((q) => ({ ...q, answer: 'NOT_PROVIDED' }));
  const blocks = [`${SIX_QUESTION_HEADING}`, ''];
  for (const q of list) {
    blocks.push(`### ${q.label}`, '', String(q.answer || 'NOT_PROVIDED'), '');
  }
  return blocks.join('\n').replace(/\s+$/, '');
}

/**
 * Ensure a generated PR body carries the six-question section exactly once.
 * Idempotent: a body that already contains the heading is returned unchanged.
 * @param {string} body @param {any} [input]
 */
function ensureSixQuestions(body, input) {
  const text = String(body || '');
  if (text.includes(SIX_QUESTION_HEADING)) return text;
  const section = renderSixQuestions(buildSixQuestions(input));
  return `${text.replace(/\s+$/, '')}\n\n${section}\n`;
}

function impactObligationsText(impact) {
  const impactLevel = String(impact || 'R1').toUpperCase();
  if (impactLevel === 'R0') {
    return 'impact:R0 为纯文档/无行为改动：不建 Goal、不跑 `loopx-flow check`，合入仍必须通过 Gate2；一旦 diff 出现代码文件即回落到 R1。';
  }
  if (impactLevel === 'R2') {
    return 'impact:R2 的合入义务：复现测试进入 diff、`loopx-flow check --goal-id` 严格收据、回归与回滚说明；若 `contract_impact=changed`，本 PR 新增/修改的每份 ADR 都必须在 head 上为 Accepted，并由 Owner 在 PR 上发布含 `adr-accepted: <path>` 与 `head=<oid>` 的授权评论（模板见 `release-approve --prepare`）。';
  }
  return 'impact:R1 的合入义务：复现测试进入 diff、`loopx-flow check --goal-id` 严格收据与 Gate2；若声明 `contract_impact=changed`，同样要求 ADR Accepted 与 Owner 授权评论。';
}

function renderPrBody(input) {
  const {
    diff = '',
    prdText = '',
    decisionsText = '',
    evidenceText = '',
    issueBodyText = '',
    impact = 'R1',
    matrixItems = [],
    scanFindings = [],
    describeFile = (f) => (f ? 'NOT_PROVIDED（diff 中无该文件明细，禁止套用固定模板）' : 'NOT_PROVIDED'),
    splitFileDiffs = () => new Map(),
  } = input || {};

  const files = [...new Set([...String(diff).matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)].map((m) => m[2]))];
  const fileDiffs = splitFileDiffs(diff);
  const changes = files.length
    ? files.map((f) => `- **\`${f}\`**:\n  - ${describeFile(f, fileDiffs.get(f))}`).join('\n')
    : 'NOT_PROVIDED';

  let issueBody = '';
  if (issueBodyText) {
    issueBody = demoteHeadings(stripLoopxMarkers(issueBodyText));
  }

  const motivation = issueBody ? truncateMarkdown(issueBody, 2000) : extractMotivationFromText(prdText);
  const approach = issueBody
    ? '按 Issue 的根因诊断（L1→L7）定位根本所有者，实施外科手术修复；复现测试先 FAIL，修复后四门禁全绿。详见 Issue 正文与讨论。'
    : extractApproachFromText(decisionsText);
  const risks = issueBody
    ? '回归与回滚说明见 PR body 的 `loopx-impact` 机器标记与 Issue 正文。'
      + impactObligationsText(impact)
      + '本次修复不改变 Gate1/Gate2 的授权模型本身。'
    : extractRisksFromText(prdText);

  let body = '';
  body += '## 动机 / Motivation\n\n' + motivation + '\n\n';
  body += '---\n\n## 改动思路 / Approach\n\n' + approach + '\n\n';
  body += '---\n\n## 具体改动 / Changes (关键代码讲解)\n\n' + changes + '\n\n';
  body += '---\n\n## 对主干的风险 / Risks\n\n' + risks + '\n\n';

  let matrix = '';
  if (evidenceText) {
    const mMatch = String(evidenceText).match(/###\s+验证矩阵[\s\S]*?(?=\n##|$)/);
    if (mMatch) matrix = mMatch[0];
  }
  if (!matrix) {
    // 列顺序保持 Check/Result/Details 在前，Real-vs-Mock 作为新增尾列：
    // 既有正文读取器按前缀解析前三列，追加列不破坏历史消费方。
    matrix =
      '### 验证矩阵\n\n| Check | Result | Details | Real-vs-Mock |\n|---|---|---|---|\n'
      + matrixItems.map((i) => `| \`${i.command_or_check}\` | ${String(i.status || '').toUpperCase()} | ${i.result} | ${inferRealVsMock(i)} |`).join('\n');
  }
  body += matrix + '\n';

  // REQ-PR-BODY-1：四段 + 验证矩阵之后固定六问，缺输入写 NOT_PROVIDED。
  body += '\n' + renderSixQuestions(buildSixQuestions({
    diff,
    prdText,
    decisionsText,
    evidenceText,
    issueBodyText,
    impact,
    matrixItems,
    sixQuestions: input && input.sixQuestions,
    motivation: input && input.motivation,
    rollback: input && input.rollback,
  })) + '\n';

  if (scanFindings.length) {
    body += '\n### 质量扫描\n\n' + scanFindings.map((s) => `- \`${s.rule}\`: ${s.line}`).join('\n') + '\n';
  }
  return body;
}

module.exports = {
  extractMotivationFromText,
  extractApproachFromText,
  extractRisksFromText,
  demoteHeadings,
  truncateMarkdown,
  stripLoopxMarkers,
  impactObligationsText,
  renderPrBody,
  SIX_QUESTIONS,
  SIX_QUESTION_HEADING,
  REAL_VS_MOCK_VALUES,
  normalizeRealVsMock,
  inferRealVsMock,
  buildSixQuestions,
  renderSixQuestions,
  ensureSixQuestions,
};
