'use strict';
/**
 * pr-body — PR #7545 双语 4-Part 提交正文生成（委托 lib/pr/body-generator）。
 *
 * 本模块只做胶囊读取与门禁矩阵投影；版式渲染由 body-generator 统一负责。
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  buildValidationMatrix,
  splitFileDiffs,
  describeFileFromDiff,
  scanDiff,
} = require('../workflows/evidence-builder');
const { resolveRepoRoot, discoverBaseRef } = require('../paths');
const { sh } = require('./shell');
const { gates, recordedGates } = require('./receipt-store');
const { prDiff } = require('./packet');
const {
  renderPrBody,
} = require('../pr/body-generator');

function capsuleSection(feature, file, maxChars, repoRoot) {
  const root = repoRoot || resolveRepoRoot(process.cwd());
  const p = path.join(root, 'specs', 'features', feature, file);
  if (!fs.existsSync(p)) return null;
  const raw = fs.readFileSync(p, 'utf8');
  return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n\n[TRUNCATED]` : raw;
}

function describeFile(f, fileDiff) {
  if (fileDiff) return describeFileFromDiff(f, fileDiff);
  return 'NOT_PROVIDED（diff 中无该文件明细，禁止套用固定模板）';
}

function buildBody(feature, diff, repoRoot, opts = {}) {
  const root = repoRoot || resolveRepoRoot(process.cwd());
  const prdText = capsuleSection(feature, '02-prd.md', 6000, root);
  const decisionsText = capsuleSection(feature, '01-decisions.md', 6000, root);
  const evFile = feature ? path.join(root, 'specs', 'features', feature, '05-evidence.md') : '';
  const evidenceText = evFile && fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8') : '';
  const issueBodyText = typeof opts.issueBodyText === 'string'
    ? opts.issueBodyText
    : (opts.issueBodyFile === '-'
      ? fs.readFileSync(0, 'utf8')
      : (opts.issueBodyFile && fs.existsSync(opts.issueBodyFile)
        ? fs.readFileSync(opts.issueBodyFile, 'utf8')
        : ''));
  const matrixItems = evidenceText && /###\s+验证矩阵[\s\S]*?(?=\n##|$)/.test(evidenceText)
    ? []
    : buildValidationMatrix(opts.gateResultsFile ? recordedGates(opts.gateResultsFile, root) : gates());

  return renderPrBody({
    diff,
    prdText,
    decisionsText,
    evidenceText,
    issueBodyText,
    impact: opts.impact || 'R1',
    matrixItems,
    scanFindings: scanDiff(diff),
    describeFile,
    splitFileDiffs,
  });
}

/**
 * In-process PR body generator (no `process.exit`).
 * @param {any} o
 * @param {string} repoRoot
 * @returns {string}
 */
function generatePrBodyText(o, repoRoot) {
  let feature = o.feature || '';
  if (!feature && !o.issueBodyFile && typeof o.issueBodyText !== 'string') {
    const branchRes = sh('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = branchRes.stdout ? branchRes.stdout.trim() : '';
    if (branch.startsWith('feature/')) feature = branch.replace(/^feature\//, '');
    else if (branch.startsWith('fix/')) feature = branch.replace(/^fix\//, '');
  }
  let diff = '';
  if (o.diffFile && fs.existsSync(o.diffFile)) {
    diff = fs.readFileSync(o.diffFile, 'utf8');
  } else if (o.pr && o.repo) {
    diff = prDiff(o.repo, o.pr);
  } else {
    let baseRef = '';
    try { baseRef = discoverBaseRef(repoRoot); } catch (_) { baseRef = ''; }
    const diffRes = baseRef ? sh('git', ['-C', repoRoot, 'diff', `${baseRef}...HEAD`]) : { status: 1, stdout: '' };
    if (diffRes.status === 0 && diffRes.stdout) {
      diff = diffRes.stdout;
    } else {
      const fbMain = sh('git', ['-C', repoRoot, 'diff', 'main...HEAD']);
      diff = (fbMain.status === 0 && fbMain.stdout) ? fbMain.stdout : (sh('git', ['-C', repoRoot, 'diff', 'master...HEAD']).stdout || '');
    }
  }
  return buildBody(feature, diff, repoRoot, {
    issueBodyFile: o.issueBodyFile,
    issueBodyText: o.issueBodyText,
    gateResultsFile: o.gateResultsFile,
    impact: o.impact,
  });
}

/**
 * `--generate-pr-body` / `--preview-pr-body` 的完整执行（含 diff 发现）。
 * @param {any} o
 * @param {string} repoRoot
 * @param {{ stdout?: (s: string) => void, exit?: (code: number) => void }} [io]
 */
function generatePrBodyPreview(o, repoRoot, io = {}) {
  const out = typeof io.stdout === 'function' ? io.stdout : (s) => process.stdout.write(s);
  const body = generatePrBodyText(o, repoRoot);
  if (o.outputFile) {
    fs.writeFileSync(o.outputFile, body, 'utf8');
    out(`[✓] Generated PR #7545 compliant body to ${o.outputFile}\n`);
  } else {
    out(`${body}\n`);
  }
  if (typeof io.exit === 'function') io.exit(0);
  else process.exit(0);
}

module.exports = {
  describeFile,
  buildBody,
  generatePrBodyText,
  generatePrBodyPreview,
};
