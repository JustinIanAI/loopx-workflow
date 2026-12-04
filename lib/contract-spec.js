#!/usr/bin/env node
'use strict';

/**
 * lib/contract-spec.js — ADR-0030 M1 契约结构化解析与 Gate1 规格完整性核验
 *
 * 能力边界（REQ-FEATURE-REQUIREMENT-1 / REQ-FEATURE-AC-1）：
 *   1. 支持 Story 为 0..N（有 Story-* 时每条 Story 必须在 AC 矩阵占一行；0 Story 时允许 Technical Requirement + Feature-level AC）
 *   2. 强制要求至少一条结构化 Requirement（REQ-* / ADR-* / TR-* / Technical Requirement）
 *   3. 解析冻结的 Allowed Write Scope：显式声明但为空或仅为占位符时 Fail-Closed；
 *      0 Story 契约强制要求非空 Allowed Write Scope；存量未声明该节的老胶囊向后兼容。
 */

const fs = require('node:fs');

function stripToken(raw) {
  return String(raw || '')
    .trim()
    .replace(/^`+|`+$/g, '')
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

function isPlaceholderScope(token) {
  const t = stripToken(token);
  if (!t) return true;
  if (/^(—|-|–|none|n\/a|无|待填写|todo)$/i.test(t)) return true;
  if (/^<[^>]+>$/.test(t)) return true;
  return false;
}

function extractGoalId(contractText) {
  const m = String(contractText || '').match(
    /^\s*[-*]\s*\*\*(?:LoopX\s+Goal|Goal-ID|Goal)\*\*\s*[:：]\s*`?([A-Za-z0-9._-]+)`?/im
  );
  return m ? m[1].trim() : '';
}

function extractAcMatrix(contractText) {
  const text = String(contractText || '');
  const heading = text.search(/^#{1,6}[^\n]*(?:AC\s*矩阵|Acceptance Criteria|Feature-level\s+AC)/im);
  if (heading >= 0) {
    const rest = text.slice(heading);
    const next = rest.slice(1).search(/\n#{1,6} /);
    return next >= 0 ? rest.slice(0, next + 1) : rest;
  }
  const acHeading = text.search(/^#{1,6}[^\n]*\bAC\b/im);
  if (acHeading >= 0) {
    const rest = text.slice(acHeading);
    const next = rest.slice(1).search(/\n#{1,6} /);
    return next >= 0 ? rest.slice(0, next + 1) : rest;
  }
  return text
    .split(/\r?\n/)
    .filter((line) => /\*\*AC\*\*|\bAC-\d+/i.test(line))
    .join('\n');
}

function extractAllowedWriteScopes(contractText) {
  const text = String(contractText || '');
  const scopes = [];
  let declared = false;

  // 形式 1：单行声明 `- **Allowed Write Scope**: `lib/**`, `bin/loopx-flow``
  const inlineRe = /^\s*[-*]\s*\*\*Allowed\s+Write\s+Scope\*\*\s*[:：](.*)$/gim;
  let m;
  while ((m = inlineRe.exec(text)) !== null) {
    declared = true;
    const rawLine = m[1].replace(/[（(][^）)]*[）)]/g, '').trim();
    const backtickMatches = [...rawLine.matchAll(/`([^`]+)`/g)].map((x) => x[1]);
    const candidates = backtickMatches.length ? backtickMatches : rawLine.split(/[,，]/);
    for (const c of candidates) {
      const cleaned = stripToken(c);
      if (!isPlaceholderScope(cleaned)) scopes.push(cleaned);
    }
  }

  // 形式 2：独立标题节 `### Allowed Write Scope`
  const sectionIdx = text.search(/^#{1,6}[^\n]*Allowed\s+Write\s+Scope[^\n]*$/im);
  if (sectionIdx >= 0) {
    declared = true;
    const rest = text.slice(sectionIdx);
    const firstNl = rest.indexOf('\n');
    if (firstNl >= 0) {
      const bodyAll = rest.slice(firstNl + 1);
      const nextHeading = bodyAll.search(/\n#{1,6} /);
      const body = nextHeading >= 0 ? bodyAll.slice(0, nextHeading) : bodyAll;
      for (const line of body.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('>')) continue;
        const item = trimmed.replace(/^[-*]\s+/, '');
        const backticks = [...item.matchAll(/`([^`]+)`/g)].map((x) => x[1]);
        const candidates = backticks.length ? backticks : item.split(/[,，]/);
        for (const c of candidates) {
          const cleaned = stripToken(c);
          if (!isPlaceholderScope(cleaned)) scopes.push(cleaned);
        }
      }
    }
  }

  return {
    declared,
    scopes: [...new Set(scopes)],
  };
}

function extractStoryIds(storiesText) {
  const text = String(storiesText || '');
  return [...new Set([...text.matchAll(/\bStory-[A-Za-z0-9_-]+\b/g)].map((m) => m[0]))];
}

function hasStructuredRequirement(contractText) {
  const text = String(contractText || '');
  if (/\b(?:REQ-[A-Z0-9-]+|ADR-\d{4}|TR-[A-Za-z0-9_-]+)\b/.test(text)) return true;
  if (/^#{1,6}[^\n]*(?:Technical\s+Requirement|Requirements)\b/im.test(text)) {
    const idx = text.search(/^#{1,6}[^\n]*(?:Technical\s+Requirement|Requirements)\b/im);
    const rest = text.slice(idx);
    const nl = rest.indexOf('\n');
    if (nl < 0) return false;
    const bodyAll = rest.slice(nl + 1);
    const next = bodyAll.search(/\n#{1,6} /);
    const body = (next >= 0 ? bodyAll.slice(0, next) : bodyAll).trim();
    return body.split(/\r?\n/).some((line) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(line));
  }
  return false;
}

function verifyContractSpec({ contractText, storiesText = '', hasStoriesFile = false }) {
  const errors = [];
  const text = String(contractText || '');

  const hasAc = /(^|[^A-Za-z])AC([^A-Za-z]|$)|AC[ \t]*矩阵|Acceptance Criteria|Feature-level\s+AC/i.test(text);
  const hasScope = /(^|[^A-Za-z])Scope([^A-Za-z]|$)/i.test(text);
  const hasVerification = /(^|[^A-Za-z])Verification([^A-Za-z]|$)/i.test(text);
  const hasDependency = /依赖|Dependency|Order/i.test(text);
  const hasReq = hasStructuredRequirement(text);
  const goalId = extractGoalId(text);
  const writeScopeInfo = extractAllowedWriteScopes(text);

  if (!hasAc) errors.push('04-contract.md 缺少 AC 矩阵 / Feature-level AC');
  if (!hasScope) errors.push('04-contract.md 缺少 Scope 声明');
  if (!hasVerification) errors.push('04-contract.md 缺少 Verification Plan');
  if (!hasDependency) errors.push('04-contract.md 缺少依赖顺序 (Dependency Order)');
  if (!hasReq) errors.push('04-contract.md 缺少结构化 Requirement（至少一条 REQ-* / ADR-* / Technical Requirement）');

  if (writeScopeInfo.declared && writeScopeInfo.scopes.length === 0) {
    errors.push('04-contract.md 已声明 Allowed Write Scope 但值为空（或仅含占位符），Gate1 必须 fail-closed');
  }

  const storyIds = hasStoriesFile ? extractStoryIds(storiesText) : [];
  const storiesHasExplicitItem =
    hasStoriesFile &&
    (storyIds.length > 0 ||
      /(?:^|\n)\s*(?:[-*]|\d+\.)\s*\*{0,2}Story\s+\d+/i.test(storiesText) ||
      /(?:^|\n)#{1,6}\s+Story\b/i.test(storiesText));
  const isZeroStory = !storiesHasExplicitItem;

  if (hasStoriesFile && storyIds.length > 0) {
    if (!/(^|[^A-Za-z])AC([^A-Za-z]|$)|Acceptance Criteria/i.test(storiesText)) {
      errors.push('03-stories.md 含 Story 但缺少 AC 关联说明');
    }
    const matrix = extractAcMatrix(text);
    const missing = storyIds.filter((id) => !new RegExp(`\\b${id}\\b`).test(matrix));
    if (missing.length) {
      errors.push(`AC 矩阵缺少 story: ${missing.join(',')}`);
    }
  } else if (hasStoriesFile && storiesHasExplicitItem) {
    // 兼容既有 03-stories.md 使用 "Story 1"（无连字符）但仍需声明 AC 的历史测试夹具
    if (!/(^|[^A-Za-z])AC([^A-Za-z]|$)|Acceptance Criteria/i.test(storiesText)) {
      errors.push('03-stories.md 含 Story 但缺少 AC 关联说明');
    }
  } else if (isZeroStory) {
    // 0 Story 契约（ADR-0030 决策 3/4/6）：若显式声明 0 Story 或新契约不含 Story，
    // 须通过上面的 Requirement + Feature-level AC 校验；若声明了 Allowed Write Scope 须非空（已在上方校验），
    // 且当文件显式为 0 Story（有 03-stories.md 且无 Story 项，或含 Technical Requirement）时强制非空 Allowed Write Scope。
    const explicitZeroStory =
      (hasStoriesFile && !storiesHasExplicitItem) ||
      /Technical\s+Requirement|\bTR-\d+\b/i.test(text);
    if (explicitZeroStory && (!writeScopeInfo.declared || writeScopeInfo.scopes.length === 0)) {
      errors.push('0 Story 契约必须声明非空 Allowed Write Scope');
    }
  }

  return {
    ok: errors.length === 0,
    goal_id: goalId,
    story_ids: storyIds,
    zero_story: isZeroStory,
    allowed_write_scopes: writeScopeInfo.scopes,
    allowed_write_scopes_declared: writeScopeInfo.declared,
    errors,
  };
}

function cli(argv) {
  const [sub, ...rest] = argv;
  const opt = (flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : '';
  };

  if (sub === 'verify') {
    const contractPath = opt('--contract');
    const storiesPath = opt('--stories');
    if (!contractPath || !fs.existsSync(contractPath)) {
      process.stderr.write(`未找到契约文件: ${contractPath || '(未提供)'}\n`);
      return 1;
    }
    const contractText = fs.readFileSync(contractPath, 'utf8');
    const hasStoriesFile = Boolean(storiesPath && fs.existsSync(storiesPath));
    const storiesText = hasStoriesFile ? fs.readFileSync(storiesPath, 'utf8') : '';
    const result = verifyContractSpec({ contractText, storiesText, hasStoriesFile });
    if (rest.includes('--json')) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else if (!result.ok) {
      for (const err of result.errors) process.stderr.write(`${err}\n`);
    }
    return result.ok ? 0 : 1;
  }

  if (sub === 'write-scopes') {
    const contractPath = opt('--contract');
    if (!contractPath || !fs.existsSync(contractPath)) {
      process.stderr.write(`未找到契约文件: ${contractPath || '(未提供)'}\n`);
      return 1;
    }
    const contractText = fs.readFileSync(contractPath, 'utf8');
    const info = extractAllowedWriteScopes(contractText);
    if (info.declared && info.scopes.length === 0) {
      process.stderr.write('Allowed Write Scope 已声明但为空\n');
      return 1;
    }
    for (const s of info.scopes) process.stdout.write(`${s}\n`);
    return 0;
  }

  process.stderr.write(`unknown subcommand: ${sub || '(empty)'}\n`);
  return 2;
}

module.exports = {
  extractGoalId,
  extractAcMatrix,
  extractAllowedWriteScopes,
  extractStoryIds,
  hasStructuredRequirement,
  verifyContractSpec,
};

if (require.main === module) {
  process.exit(cli(process.argv.slice(2)));
}
