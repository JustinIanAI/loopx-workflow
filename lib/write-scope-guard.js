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

const fs = require('node:fs');
const path = require('node:path');
const { extractAllowedWriteScopes } = require('./contract-spec.js');

const LEGACY_COLUMNS = ['Story ID', 'Required Write Scope', 'Depends On', 'Validation Command'];

function normalizePath(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function stripCell(raw) {
  return String(raw || '').trim().replace(/^`+|`+$/g, '').trim();
}

function splitCells(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) body = body.slice(0, -1);
  return body.split('|').map((cell) => cell.trim());
}

function scopeToRegExp(scope) {
  const raw = normalizePath(scope);
  if (!raw) return null;
  let re = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  re = re
    .replace(/\*\*\//g, '\u0000GLOBSTAR_DIR\u0000')
    .replace(/\*\*/g, '\u0000GLOBSTAR\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000GLOBSTAR_DIR\u0000/g, '(?:.*/)?')
    .replace(/\u0000GLOBSTAR\u0000/g, '.*');
  try {
    return new RegExp('^' + re + '$');
  } catch (_) {
    return null;
  }
}

function matchScopes(paths, scopes) {
  const patterns = (scopes || []).map(scopeToRegExp).filter(Boolean);
  const violations = [];
  for (const raw of paths || []) {
    const file = normalizePath(raw);
    if (!file) continue;
    if (!patterns.some((re) => re.test(file))) violations.push(file);
  }
  return { ok: violations.length === 0, violations };
}

function segmentCoveredBy(sliceSeg, contractSeg) {
  if (sliceSeg === contractSeg) return true;
  if (contractSeg === '*' || contractSeg === '**') return true;
  if (!contractSeg.includes('*')) return false;
  if (sliceSeg.includes('**')) return false;
  const re = scopeToRegExp(contractSeg);
  if (!re) return false;
  if (!sliceSeg.includes('*')) return re.test(sliceSeg);
  // 两端探针测试：确保 sliceSeg 展开后的任意合法名称都在 contractSeg 覆盖内，且 contractSeg 通配范围不窄于 sliceSeg
  const probeA = sliceSeg.replace(/\*/g, 'a');
  const probeB = sliceSeg.replace(/\*/g, 'zz_probe_99');
  const probeEmpty = sliceSeg.replace(/\*/g, '');
  return re.test(probeA) && re.test(probeB) && re.test(probeEmpty);
}

function isScopeCoveredBy(rawSlice, rawContract) {
  const slice = normalizePath(rawSlice);
  const contract = normalizePath(rawContract);
  if (!slice || !contract) return false;
  if (slice === contract) return true;
  if (contract === '**') return true;

  if (contract.endsWith('/**')) {
    const prefix = contract.slice(0, -3);
    if (slice === prefix || slice.startsWith(`${prefix}/`)) return true;
  }

  // 具体路径（无通配符）直接走正则匹配
  if (!slice.includes('*')) {
    const re = scopeToRegExp(contract);
    return Boolean(re && re.test(slice));
  }

  // slice 含 `**` 时，若 contract 自身不含 `**`，不可能覆盖任意深度
  if (slice.includes('**') && !contract.includes('**')) {
    return false;
  }

  // 含 `/**/` 的情况：若两侧都不含 `**`，按路径段逐段校验
  if (!slice.includes('**') && !contract.includes('**')) {
    const sParts = slice.split('/');
    const cParts = contract.split('/');
    if (sParts.length !== cParts.length) return false;
    return sParts.every((seg, idx) => segmentCoveredBy(seg, cParts[idx]));
  }

  // contract 含 `**` 且 slice 也含通配符：用多层探针路径校验，且要求 contract 静态前缀是 slice 前缀
  const contractStaticPrefix = contract.split('*')[0];
  const sliceStaticPrefix = slice.split('*')[0];
  if (contractStaticPrefix && !sliceStaticPrefix.startsWith(contractStaticPrefix)) {
    return false;
  }
  const re = scopeToRegExp(contract);
  if (!re) return false;
  const probeShallow = slice.replace(/\*\*/g, 'a').replace(/\*/g, 'x');
  const probeDeep = slice.replace(/\*\*/g, 'a/b/c').replace(/\*/g, 'yy_99');
  return re.test(probeShallow) && re.test(probeDeep);
}

function checkSliceSubset(sliceScopes, contractScopes) {
  const allowed = (contractScopes || []).map(normalizePath).filter(Boolean);
  const violations = [];
  for (const raw of sliceScopes || []) {
    const item = normalizePath(raw);
    if (!item) continue;
    const covered = allowed.some((c) => isScopeCoveredBy(item, c));
    if (!covered) violations.push(item);
  }
  return { ok: violations.length === 0, violations };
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

function parseCsv(raw) {
  return String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function parseArgs(argv) {
  const opts = { feature: '', contract: '', repo: '', scopes: '', sliceScopes: '', strictScope: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const take = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} 需要取值`);
      i += 1;
      return value;
    };
    if (arg === '--feature') opts.feature = take();
    else if (arg === '--contract') opts.contract = take();
    else if (arg === '--repo') opts.repo = take();
    else if (arg === '--scopes') opts.scopes = take();
    else if (arg === '--slice-scopes') opts.sliceScopes = take();
    else if (arg === '--strict-scope') opts.strictScope = true;
    else throw new Error(`未知参数 ${arg}`);
  }
  return opts;
}

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function cli(argv) {
  const [sub, ...rest] = argv;
  let opts;
  try {
    opts = parseArgs(rest);
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, code: 'USAGE', message: err.message }) + '\n');
    return 2;
  }

  if (sub === 'match-scopes') {
    if (!opts.scopes) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'USAGE', message: 'match-scopes 需要 --scopes' }) + '\n');
      return 2;
    }
    const paths = readStdin().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const res = matchScopes(paths, parseCsv(opts.scopes));
    process.stdout.write(JSON.stringify(res) + '\n');
    return res.ok ? 0 : 1;
  }

  if (sub === 'check-subset') {
    if (!opts.contract || !fs.existsSync(opts.contract)) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'MISSING_CONTRACT', message: `未找到契约文件: ${opts.contract}` }) + '\n');
      return 1;
    }
    const contractText = fs.readFileSync(opts.contract, 'utf8');
    const extracted = extractContractWriteScopes(contractText);
    if (!extracted.ok || !extracted.has_constraint) {
      process.stdout.write(JSON.stringify({
        ok: false,
        code: 'INVALID_CONTRACT_SCOPES',
        message: extracted.error || '契约未声明 Allowed Write Scope'
      }) + '\n');
      return 1;
    }
    const subset = checkSliceSubset(parseCsv(opts.sliceScopes), extracted.scopes);
    process.stdout.write(JSON.stringify({ ok: subset.ok, contract_scopes: extracted.scopes, violations: subset.violations }) + '\n');
    return subset.ok ? 0 : 1;
  }

  if (sub === 'check-branch') {
    if (!opts.feature || !opts.contract) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'USAGE', message: 'check-branch 需要 --feature 与 --contract' }) + '\n');
      return 2;
    }
    if (!fs.existsSync(opts.contract)) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'MISSING_CONTRACT', message: `未找到契约文件: ${opts.contract}` }) + '\n');
      return 1;
    }
    const contractText = fs.readFileSync(opts.contract, 'utf8');
    const changedPaths = readStdin().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const verdict = buildCheckVerdict({
      feature: opts.feature,
      contractText,
      repoRoot: opts.repo || process.cwd(),
      sliceScopes: parseCsv(opts.sliceScopes),
      changedPaths,
      strictScope: opts.strictScope === true
    });
    process.stdout.write(JSON.stringify(verdict) + '\n');
    return verdict.ok ? 0 : 1;
  }

  process.stdout.write(JSON.stringify({ ok: false, code: 'USAGE', message: `未知子命令 ${sub || '(空)'}` }) + '\n');
  return 2;
}

module.exports = {
  scopeToRegExp,
  matchScopes,
  isScopeCoveredBy,
  checkSliceSubset,
  parseLegacyStoryScopes,
  extractContractWriteScopes,
  buildCheckVerdict
};

if (require.main === module) {
  process.exit(cli(process.argv.slice(2)));
}
