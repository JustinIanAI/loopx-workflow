// @ts-check
'use strict';

/**
 * Direct Node OCR orchestration (`lib/workflows/ocr.js`).
 * Replaces `skills/open-code-review/tools/run-ocr.sh` and `scripts/run-ocr-audit.sh`
 * without Bash wrappers.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const paths = require('../paths');

/** @param {NodeJS.ProcessEnv} env */
function buildOcrPath(env) {
  const home = env.HOME || os.homedir();
  const extra = [path.join(home, '.npm-global', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  return [env.PATH || '', ...extra].filter(Boolean).join(path.delimiter);
}

const DEFAULT_OCR_TIMEOUT_MS = 30 * 60 * 1000;

/** @param {{ error?: any, timedOut?: boolean } | null | undefined} res */
function isTimedOut(res) {
  return Boolean(res && (res.timedOut || (res.error && res.error.code === 'ETIMEDOUT')));
}

/**
 * Execute Alibaba Open Code Review CLI and ingest findings into LoopX quality-ingest.
 * @param {any} ctx
 * @param {{
 *   baseRef?: string,
 *   feature?: string,
 *   sliceId?: string,
 *   goalId?: string,
 *   gateResultsFile?: string,
 *   ocrBin?: string,
 *   timeoutMs?: number,
 *   execCmd?: (bin: string, args: string[], opts: any) =>
 *     { status: number|null, stdout: string, stderr: string, error?: Error, timedOut?: boolean },
 * }} opts
 * @returns {number}
 */
function runOcrWorkflow(ctx, opts = {}) {
  const env = { ...(ctx.env || process.env) };
  env.PATH = buildOcrPath(env);
  const projectRoot = ctx.projectRoot || process.cwd();
  let baseRef = String(opts.baseRef || '').trim();
  if (!baseRef) {
    try { baseRef = paths.discoverBaseRef(projectRoot); } catch (_) { baseRef = 'origin/main'; }
  }
  const feature = String(opts.feature || '').trim();
  const sliceId = String(opts.sliceId || '').trim();
  const goalId = String(opts.goalId || '').trim();
  const gateResultsFile = String(opts.gateResultsFile || '').trim();
  const timeoutMs = Number.isFinite(opts.timeoutMs) && Number(opts.timeoutMs) > 0
    ? Number(opts.timeoutMs)
    : DEFAULT_OCR_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remainingTimeout = () => Math.max(1, deadline - Date.now());

  const execCmd = opts.execCmd || ((bin, args, execOpts) => {
    const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...execOpts });
    const timedOut = Boolean(r.error && /** @type {any} */ (r.error).code === 'ETIMEDOUT');
    return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error, timedOut };
  });

  const runDir = typeof ctx.runDir === 'function'
    ? ctx.runDir('ocr')
    : paths.createRunDir('ocr', projectRoot).dir;
  const outputJson = path.join(runDir, 'ocr-audit-report.json');

  ctx.out('==> [OCR 选配闭环] [1/3] 执行环境自检 (Self-Check)...\n');
  let ocrBin = opts.ocrBin || paths.findOnPath('ocr', env.PATH);
  if (!ocrBin) {
    ctx.out('    [!] 本机未检测到 ocr CLI。正在执行自动安装 (Auto-Install)...\n');
    const install = execCmd(
      'npm',
      ['install', '-g', '@alibaba-group/open-code-review'],
      { cwd: projectRoot, env, timeout: remainingTimeout() },
    );
    if (isTimedOut(install)) {
      ctx.errt(`    [-] [FAIL-CLOSED] OCR CLI 自动安装超时 (${timeoutMs}ms)`);
      return 1;
    }
    ocrBin = paths.findOnPath('ocr', env.PATH);
    if (install.status !== 0 || !ocrBin) {
      ctx.errt('    [-] 警告: 自动安装失败，若权限不足请手动执行: npm install -g @alibaba-group/open-code-review');
      return 1;
    }
    ctx.out('    [✓] 阿里 OCR CLI 安装完成！\n');
  } else {
    ctx.out(`    [✓] 阿里 OCR CLI 已就绪: ${ocrBin}\n`);
  }

  ctx.out(`==> [OCR 选配闭环] [2/3] 执行深度代码审查扫描 (from ${baseRef} to HEAD)...\n`);
  const scan = execCmd(ocrBin, [
    'review', '--audience', 'agent',
    '--repo', projectRoot,
    '--from', baseRef, '--to', 'HEAD',
    '--format', 'json', '--output', outputJson,
  ], { cwd: projectRoot, env, timeout: remainingTimeout() });
  if (scan.stdout) ctx.out(scan.stdout);
  if (scan.stderr) ctx.errt(scan.stderr);
  if (isTimedOut(scan)) {
    ctx.errt(`[-] [FAIL-CLOSED] OCR 代码审查扫描超时 (${timeoutMs}ms)，拒绝以空报告放行。`);
    return 1;
  }

  if (!fs.existsSync(outputJson)) {
    fs.writeFileSync(outputJson, '{"comments": []}\n');
  }

  ctx.out('==> [OCR 选配闭环] [3/3] 将 OCR 审查结果送入 LoopX 代码质量契约适配器...\n');
  const qArgs = ['--ocr-json', outputJson, '--base-ref', baseRef];
  if (gateResultsFile) qArgs.push('--gate-results', gateResultsFile);
  if (feature) qArgs.push('--feature', feature);
  if (sliceId) qArgs.push('--slice', sliceId);
  if (goalId) qArgs.push('--goal-id', goalId);

  const runQualityIngest = typeof ctx.runQualityIngest === 'function' ? ctx.runQualityIngest : require('./quality-ingest').runQualityIngest;
  const qStatus = runQualityIngest(qArgs, require('../infra/io-opts').ctxIo(ctx, { cwd: projectRoot, env }));
  if (qStatus !== 0) return qStatus;

  if (env.LOOPX_KEEP_TMP !== '1') {
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch (_) {}
  }

  ctx.out('[✓] OCR 选配审查与质量融合完成！\n');
  return 0;
}

module.exports = {
  DEFAULT_OCR_TIMEOUT_MS,
  runOcrWorkflow,
  buildOcrPath,
};
