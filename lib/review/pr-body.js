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
const { renderPrBody } = require('../pr/body-generator');

function describeFile(f, fileDiff) {
  if (fileDiff) return describeFileFromDiff(f, fileDiff);
  return 'NOT_PROVIDED（diff 中无该文件明细，禁止套用固定模板）';
}

function buildBody(feature, diff, repoRoot, opts = {}) {
  const root = repoRoot || resolveRepoRoot(process.cwd());
  const sec = { '02-prd.md': null, '01-decisions.md': null };
  for (const file of ['02-prd.md', '01-decisions.md']) {
    const p = path.join(root, 'specs', 'features', feature, file);
    if (fs.existsSync(p)) { const raw = fs.readFileSync(p, 'utf8'); sec[file] = raw.length > 6000 ? `${raw.slice(0, 6000)}\n\n[TRUNCATED]` : raw; }
  }
  const prdText = sec['02-prd.md'];
  const decisionsText = sec['01-decisions.md'];
  const evFile = feature ? path.join(root, 'specs', 'features', feature, '05-evidence.md') : '';
  const evidenceText = evFile && fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8') : '';
  const issueBodyText = typeof opts.issueBodyText === 'string' ? opts.issueBodyText
    : (opts.issueBodyFile === '-' ? fs.readFileSync(0, 'utf8')
      : (opts.issueBodyFile && fs.existsSync(opts.issueBodyFile) ? fs.readFileSync(opts.issueBodyFile, 'utf8') : ''));
  const gOpts = { cwd: root, env: opts.env, noCache: opts.noCache !== false };
  const matrixItems = evidenceText && /###\s+验证矩阵[\s\S]*?(?=\n##|$)/.test(evidenceText)
    ? []
    : buildValidationMatrix(opts.gateResultsFile ? recordedGates(opts.gateResultsFile, root) : gates(gOpts));

  return renderPrBody({
    diff, prdText, decisionsText, evidenceText, issueBodyText,
    impact: opts.impact || 'R1', matrixItems, scanFindings: scanDiff(diff), describeFile, splitFileDiffs,
  });
}

/**
 * In-process PR body generator (no `process.exit`).
 * @param {any} o
 * @param {string} repoRoot
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function generatePrBodyText(o, repoRoot, env) {
  let feature = o.feature || '';
  if (!feature && !o.issueBodyFile && typeof o.issueBodyText !== 'string') {
    const branchRes = sh('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], undefined, env);
    const branch = branchRes.stdout ? branchRes.stdout.trim() : '';
    if (branch.startsWith('feature/')) feature = branch.replace(/^feature\//, '');
    else if (branch.startsWith('fix/')) feature = branch.replace(/^fix\//, '');
  }
  let diff = '';
  if (o.diffFile && fs.existsSync(o.diffFile)) {
    diff = fs.readFileSync(o.diffFile, 'utf8');
  } else if (o.pr && o.repo) {
    diff = prDiff(o.repo, o.pr, env);
  } else {
    let baseRef = '';
    try { baseRef = discoverBaseRef(repoRoot); } catch (_) { baseRef = ''; }
    const diffRes = baseRef ? sh('git', ['-C', repoRoot, 'diff', `${baseRef}...HEAD`], undefined, env) : { status: 1, stdout: '' };
    if (diffRes.status === 0 && diffRes.stdout) {
      diff = diffRes.stdout;
    } else {
      const fbMain = sh('git', ['-C', repoRoot, 'diff', 'main...HEAD'], undefined, env);
      const fbMaster = fbMain.status === 0 && fbMain.stdout ? null : sh('git', ['-C', repoRoot, 'diff', 'master...HEAD'], undefined, env);
      diff = (fbMain.status === 0 && fbMain.stdout) ? fbMain.stdout : ((fbMaster && fbMaster.stdout) || '');
    }
  }
  return buildBody(feature, diff, repoRoot, {
    issueBodyFile: o.issueBodyFile, issueBodyText: o.issueBodyText, gateResultsFile: o.gateResultsFile, impact: o.impact, env, noCache: true,
  });
}

/**
 * `--generate-pr-body` / `--preview-pr-body` 的完整执行（含 diff 发现）。
 * @param {any} o
 * @param {string} repoRoot
 * @param {{ stdout?: (s: string) => void, exit?: (code: number) => void }} [io]
 */
function generatePrBodyPreview(o, repoRoot, io = {}) {
  const { out } = require('../infra/io-opts').resolveIo(io);
  const body = generatePrBodyText(o, repoRoot);
  if (o.outputFile) { fs.writeFileSync(o.outputFile, body, 'utf8'); out(`[✓] Generated PR #7545 compliant body to ${o.outputFile}\n`); }
  else out(`${body}\n`);
  (io.exit || process.exit)(0);
}

module.exports = {
  describeFile,
  buildBody,
  generatePrBodyText,
  generatePrBodyPreview,
};
