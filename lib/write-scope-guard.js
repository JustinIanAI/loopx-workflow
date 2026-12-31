#!/usr/bin/env node
'use strict';

/**
 * lib/write-scope-guard.js — ADR-0030 M2 双层写范围守卫（REQ-GOAL-PLANNING-1 / REQ-FEATURE-AC-1）
 *
 * 保留 ADR-0016 决策 6「禁止单任务增量与全分支校验复用同一把尺子」原则，
 * 将权威来源从已退役的 Story 执行表迁移至：
 *   1. `todo done`：单任务增量 diff ⊆ Todo 在 LoopX 注册的 `required_write_scopes`
 *   2. `check`（单 PR）：已提交 diff ⊆ `PR Declared Slice Scope`（且满足 `Slice Scope ⊆ Contract Allowed Write Scope`）
 *      ∪ 合法胶囊/Proof/ADR/（仅当改动契约时的）PRD & Design 白名单；
 *      对尚未声明 Allowed Write Scope 的历史 ADR-0016 胶囊兼容解析旧四列 Story 执行表。
 */

const fs = require('node:fs'), path = require('node:path');
const { extractAllowedWriteScopes } = require('./contract-spec.js');
const {
  normalizePath,
  scopeToRegExp,
  matchScopes,
  segmentCoveredBy,
  isScopeCoveredBy,
  checkSliceSubset,
} = require('./domain/write-scope');

const LEGACY_COLUMNS = ['Story ID', 'Required Write Scope', 'Depends On', 'Validation Command'];

function stripCell(raw) {
  return String(raw || '').trim().replace(/^`+|`+$/g, '').trim();
}

function splitCells(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) body = body.slice(0, -1);
  return body.split('|').map((cell) => cell.trim());
}

function parseLegacyStoryScopes(contractText) {
  const lines = String(contractText || '').split(/\r?\n/);
  let headerAt = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*\|/.test(lines[i])) continue;
    const cells = splitCells(lines[i]).map(stripCell);
    if (cells.length === LEGACY_COLUMNS.length && cells.every((cell, idx) => cell === LEGACY_COLUMNS[idx])) {
      headerAt = i;
      break;
    }
  }
  if (headerAt < 0) return { present: false, scopes: [] };

  const scopes = new Set();
  let rowCount = 0;
  for (let i = headerAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) break;
    const cells = splitCells(line);
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, '')))) continue;
    if (cells.length !== LEGACY_COLUMNS.length) {
      return { present: true, scopes: [], error: `历史 Story 执行表第 ${i + 1} 行列数异常` };
    }
    rowCount += 1;
    const rowScopes = stripCell(cells[1]).split(',').map(stripCell).filter(Boolean);
    if (!rowScopes.length) {
      return { present: true, scopes: [], error: `历史 Story 执行表第 ${i + 1} 行 Required Write Scope 为空` };
    }
    for (const s of rowScopes) scopes.add(s);
  }
  if (rowCount === 0) return { present: true, scopes: [], error: '历史 Story 执行表没有数据行' };
  return { present: true, scopes: [...scopes] };
}

function extractContractWriteScopes(contractText) {
  const modern = extractAllowedWriteScopes(contractText);
  if (modern.declared) {
    if (modern.scopes.length === 0) {
      return {
        ok: false,
        has_constraint: true,
        source: 'contract_allowed_write_scope',
        scopes: [],
        error: '04-contract.md 已声明 Allowed Write Scope 但值为空或仅含占位符（Fail-Closed）'
      };
    }
    return {
      ok: true,
      has_constraint: true,
      source: 'contract_allowed_write_scope',
      scopes: modern.scopes
    };
  }

  const legacy = parseLegacyStoryScopes(contractText);
  if (legacy.present) {
    if (legacy.error || legacy.scopes.length === 0) {
      return {
        ok: false,
        has_constraint: true,
        source: 'legacy_story_table',
        scopes: [],
        error: legacy.error || '历史 Story 执行表写范围为空（Fail-Closed）'
      };
    }
    return {
      ok: true,
      has_constraint: true,
      source: 'legacy_story_table',
      scopes: legacy.scopes
    };
  }

  return { ok: true, has_constraint: false, source: 'none', scopes: [] };
}

function buildCheckVerdict({ feature, contractText, repoRoot, sliceScopes = [], changedPaths = [], strictScope = false }) {
  const extracted = extractContractWriteScopes(contractText);
  if (!extracted.ok) {
    return {
      ok: false,
      skipped: false,
      code: 'INVALID_CONTRACT_SCOPES',
      source: extracted.source,
      message: extracted.error,
      contract_scopes: [],
      effective_scopes: [],
      slice_violations: [],
      path_violations: []
    };
  }

  if (strictScope && extracted.source !== 'contract_allowed_write_scope') {
    return {
      ok: false,
      skipped: false,
      code: 'INVALID_CONTRACT_SCOPES',
      source: extracted.source,
      message: extracted.has_constraint
        ? '严格切片模式拒绝历史 Story 执行表：必须显式声明 Allowed Write Scope（Fail-Closed）'
        : '严格切片模式拒绝未声明 Allowed Write Scope 的契约（Fail-Closed）',
      contract_scopes: [],
      effective_scopes: [],
      slice_violations: [],
      path_violations: []
    };
  }

  if (!extracted.has_constraint) {
    return {
      ok: true,
      skipped: true,
      code: null,
      source: 'none',
      message: '契约未声明 Allowed Write Scope 或历史 Story 执行表（历史胶囊），跳过 check 写范围核验',
      contract_scopes: [],
      effective_scopes: [],
      slice_violations: [],
      path_violations: []
    };
  }

  const normalizedSlice = (sliceScopes || []).map(normalizePath).filter(Boolean);
  if (normalizedSlice.length > 0) {
    const subset = checkSliceSubset(normalizedSlice, extracted.scopes);
    if (!subset.ok) {
      return {
        ok: false,
        skipped: false,
        code: 'SLICE_SCOPE_EXCEEDS_CONTRACT',
        source: extracted.source,
        message: `PR Declared Slice Scope 超出契约 Allowed Write Scope: ${subset.violations.join(', ')}`,
        contract_scopes: extracted.scopes,
        effective_scopes: normalizedSlice,
        slice_violations: subset.violations,
        path_violations: []
      };
    }
  }

  const effectiveCodeScopes = normalizedSlice.length > 0 ? normalizedSlice : extracted.scopes;
  const allowSet = new Set(effectiveCodeScopes);
  const repo = repoRoot || process.cwd();
  const normalizedPaths = (changedPaths || []).map(normalizePath).filter(Boolean);
  // Strict slice-anchor mode (S0 / ADR 0038 D5.1): disable ALL implicit
  // allowlists. Only explicit tokens from the selected frozen anchor (or an
  // explicit, subset-validated slice scope) may pass.
  if (!strictScope) {
    allowSet.add(`specs/features/${feature}/**`);
    allowSet.add('specs/archive/**/proofs/**');
    const adrIds = [...new Set([...String(contractText || '').matchAll(/\bADR-(\d{4})\b/g)].map((m) => m[1]))];
    for (const id of adrIds) {
      let names = [];
      try { names = fs.readdirSync(path.join(repo, 'docs/adr')); } catch (_) { names = []; }
      for (const name of names) {
        if (name.startsWith(`${id}-`)) allowSet.add(`docs/adr/${name}`);
      }
    }
    const contractRel = `specs/features/${feature}/04-contract.md`;
    if (normalizedPaths.includes(contractRel)) {
      if (fs.existsSync(path.join(repo, 'docs/prd/loopx-workflow.md'))) {
        allowSet.add('docs/prd/loopx-workflow.md');
      }
      if (fs.existsSync(path.join(repo, 'docs/design/loopx-workflow-design.md'))) {
        allowSet.add('docs/design/loopx-workflow-design.md');
      }
    }
  }

  const effectiveAllowlist = [...allowSet];
  const matched = matchScopes(normalizedPaths, effectiveAllowlist);
  if (!matched.ok) {
    const scopeLabel = strictScope
      ? '严格切片锚点 Allowed Write Scope（禁用隐式白名单）'
      : normalizedSlice.length > 0
        ? 'PR Declared Slice Scope ∪ 胶囊/Proof/ADR 白名单'
        : extracted.source === 'contract_allowed_write_scope'
          ? 'Contract Allowed Write Scope ∪ 胶囊/Proof/ADR 白名单'
          : '历史 Story 执行表写范围 ∪ 胶囊/Proof/ADR 白名单';
    return {
      ok: false,
      skipped: false,
      code: 'PATH_OUT_OF_SCOPE',
      source: extracted.source,
      message: `全分支 diff 越出「${scopeLabel}」`,
      contract_scopes: extracted.scopes,
      effective_scopes: effectiveAllowlist,
      slice_violations: [],
      path_violations: matched.violations
    };
  }

  return {
    ok: true,
    skipped: false,
    code: null,
    source: extracted.source,
    message: '写范围核验通过',
    contract_scopes: extracted.scopes,
    effective_scopes: effectiveAllowlist,
    slice_violations: [],
    path_violations: []
  };
}

module.exports = {
  normalizePath,
  scopeToRegExp,
  matchScopes,
  isScopeCoveredBy,
  checkSliceSubset,
  parseLegacyStoryScopes,
  extractContractWriteScopes,
  buildCheckVerdict
};
