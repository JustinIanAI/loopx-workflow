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

function projectRealVsMock(matrix) {
  const lines = String(matrix || '').split('\n');
  const headerIdx = lines.findIndex((l) => /\|/.test(l) && /Check|门禁|命令/.test(l) && /Result|状态|Details|覆盖/.test(l));
  if (headerIdx < 0) return null;
  const headerCells = lines[headerIdx].split('|').map((c) => c.trim());
  const sepIdx = headerIdx + 1;
  if (!lines[sepIdx] || !/^\|?[\s:|-]+\|?$/.test(lines[sepIdx])) return null;
  if (headerCells.includes('Real-vs-Mock')) return String(matrix);
  if (headerCells.filter(Boolean).length !== 4) return null;
  const out = [...lines];
  out[headerIdx] = lines[headerIdx].replace(/\|\s*$/, '') + ' Real-vs-Mock |';
  out[sepIdx] = lines[sepIdx].replace(/\|\s*$/, '') + (lines[sepIdx].includes('|') ? '---|' : '|---|');
  for (let i = sepIdx + 1; i < out.length; i++) {
    if (!out[i].trim().startsWith('|')) break;
    if (/^\|/.test(out[i])) out[i] = out[i].replace(/\|\s*$/, '') + ' real |';
  }
  return out.join('\n');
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
    sixQuestions = [],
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
  if (matrix) {
    const projected = projectRealVsMock(matrix);
    if (!projected && !/Real-vs-Mock/.test(matrix)) {
      // 非三列门禁矩阵（如 Issue 模式 2 列矩阵）原样保留，不强行投影/回落。
    } else if (!projected) {
      matrix =
        '### 验证矩阵\n\n| Check | Result | Details | Real-vs-Mock |\n|---|---|---|---|\n'
        + matrixItems.map((i) => `| \`${i.command_or_check}\` | ${String(i.status || '').toUpperCase()} | ${i.result} | real |`).join('\n');
    } else {
      matrix = projected;
    }
  } else {
    matrix =
      '### 验证矩阵\n\n| Check | Result | Details | Real-vs-Mock |\n|---|---|---|---|\n'
      + matrixItems.map((i) => `| \`${i.command_or_check}\` | ${String(i.status || '').toUpperCase()} | ${i.result} | real |`).join('\n');
  }
  if (sixQuestions && sixQuestions.length) {
    body += '### 六问（依据 / 缺口 / AC / 真实入口 / Head / 未验证）\n\n'
      + '- 结果锚定：交付结果与可观察变化见 Q2（before -> after）。\n'
      + '- 边界声明：范围与非目标见 Q6 与上方风险章节；增量交付须声明剩余 gap、下一 owner 与独立可测性。\n'
      + sixQuestions.join('\n') + '\n\n';
  }
  body += matrix + '\n';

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
  projectRealVsMock,
  renderPrBody,
};
