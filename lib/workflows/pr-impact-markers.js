// @ts-check
'use strict';

/**
 * PR marker and issue impact verdict helpers (extracted from auth-gate.js).
 */
const { normalizeIssueId } = require('../feature-identity');

/** @param {string} body */
function stripFencesAndCode(body) {
  let text = String(body || '')
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
  const unclosed = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*$/m;
  if (unclosed.test(text)) text = text.slice(0, text.search(unclosed));
  return text;
}

/** @param {string} body @param {string} [kind] @param {string} [issueId] */
function markerFromBody(body, kind = 'impact', issueId = '') {
  const text = stripFencesAndCode(body);
  const re = new RegExp(`<!--\\s*loopx-${kind}:\\s*(\\{[\\s\\S]*?\\})\\s*-->`, 'g');
  const found = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    try { const d = JSON.parse(m[1]); if (d && typeof d === 'object' && !Array.isArray(d)) found.push(d); } catch (_) {}
  }
  if (kind === 'impact' && issueId) {
    const want = normalizeIssueId(String(issueId));
    const same = found.filter((d) => normalizeIssueId(String(d.issue || '')) === want);
    if (same.length > 1) return { __duplicate__: 'impact', issue: want };
  }
  let pick = null;
  if (kind !== 'impact') pick = found.length ? found[found.length - 1] : null;
  else if (issueId) {
    const want = normalizeIssueId(String(issueId));
    for (let i = found.length - 1; i >= 0 && !pick; i -= 1) {
      if (normalizeIssueId(String(found[i].issue || '')) === want) pick = found[i];
    }
    if (!pick && found.length) {
      const last = found[found.length - 1];
      if (String(last.issue || '')) pick = last;
      else if (found.length === 1) pick = last;
    }
  } else if (found.length) pick = found[found.length - 1];
  return pick;
}

/** @param {string} body @param {string} [issueId] */
function issueImpactFromBody(body, issueId = '') {
  const text = stripFencesAndCode(body);
  const tag = /<!--\s*loopx-impact:\s*(\{[\s\S]*?\})\s*-->/.exec(text);
  if (tag) {
    try {
      const marker = JSON.parse(tag[1]);
      if (marker && typeof marker.level === 'string') {
        const level = marker.level.toUpperCase();
        return /^R[012]$/.test(level) ? level : `INVALID:${marker.level}`;
      }
    } catch (_) {}
  }
  const line = /(?:^|\n)[ \t]*(?:[-*][ \t]*)?\**[ \t]*impact[ \t]*\**[ \t]*[:：][ \t]*`?\**[ \t]*([A-Za-z0-9]+)/i.exec(text);
  if (line) {
    const value = String(line[1] || '').toUpperCase();
    if (/^R[012]$/.test(value)) return value;
    if (/^R\d/.test(value)) return `INVALID:${line[1]}`;
  }
  return '';
}

/** @param {string} body @param {string} issueId */
function mergeImpactVerdict(body, issueId, files) {
  const marker = markerFromBody(body, 'impact', issueId || '');
  if (!marker) return 'MISSING';
  if (marker.__duplicate__) return 'DUPLICATE_IMPACT_MARKER';
  if (
    marker.issue !== undefined && issueId
    && normalizeIssueId(String(marker.issue)) !== normalizeIssueId(String(issueId))
  ) return `ISSUE_MISMATCH ${marker.issue}`;
  const level = String(marker.level || '').toUpperCase();
  const contract = String(marker.contract_impact || 'none');
  if (!/^R[012]$/.test(level)) return 'INVALID';
  if (!['none', 'changed'].includes(contract)) return 'INVALID';
  if (level === 'R0' && contract !== 'none') return 'INVALID';
  const fileSet = new Set(files || []);
  if (level === 'R0') {
    const isDoc = (f) => {
      const DOC_EXT = /\.(md|mdx|txt|rst|adoc|png|jpe?g|gif|svg|webp)$/i;
      if (/^(docs|specs)\//.test(f)) return DOC_EXT.test(f);
      if (/^\.github\/ISSUE_TEMPLATE\//.test(f)) return /\.(md|ya?ml)$/i.test(f);
      if (!/^(README|LICENSE|CHANGELOG|GLOSSARY)(\.[A-Za-z0-9]+)?$/.test(f)) return false;
      return !/\.[A-Za-z0-9]+$/.test(f) || DOC_EXT.test(f);
    };
    const code = [...fileSet].filter((f) => !isDoc(f));
    return code.length ? `R0_WITH_CODE ${code.slice(0, 5).join(',')}` : 'OK R0';
  }
  const regression = Array.isArray(marker.regression) ? marker.regression.map(String) : [];
  const required = regression.length ? regression : (issueId ? [`tests/unit/issues/issue-${issueId}.test.js`] : []);
  if (!required.length) return 'REGRESSION_UNKNOWN';
  const isTest = (f) => /(^|\/)tests?\//.test(f) || /\.(test|spec)\.(js|ts|mjs|cjs)$/i.test(f);
  const nonTest = required.filter((f) => !isTest(f));
  if (nonTest.length) return `REGRESSION_NOT_TEST ${nonTest.join(',')}`;
  const missing = required.filter((f) => !fileSet.has(f));
  if (missing.length) return `REGRESSION_MISSING ${missing.join(',')}`;
  if (level === 'R2' && !String(marker.rollback || '').trim()) return 'ROLLBACK_MISSING';
  if (contract === 'changed') {
    const declared = Array.isArray(marker.adrs) ? marker.adrs.map(String) : [];
    if (!declared.length) return 'ADR_MISSING';
    const inDiff = [...fileSet].filter((f) => /^docs\/adr\/.+\.md$/i.test(f) && !/^docs\/adr\/(README|index)\.md$/i.test(f));
    const merged = [...new Set([...declared, ...inDiff])];
    const declaredInDiff = declared.some((a) => fileSet.has(a)) || inDiff.length > 0;
    return `ADR_CHECK ${merged.join(',')}|${inDiff.join(',')}|${declaredInDiff ? '0' : '1'}`;
  }
  if (level === 'R2' && !String(marker.contract_rationale || '').trim()) return 'CONTRACT_RATIONALE_MISSING';
  return `${regression.length ? 'OK ' : 'WARN_NO_REGRESSION '}${level}`;
}

module.exports = {
  markerFromBody,
  issueImpactFromBody,
  mergeImpactVerdict,
};
