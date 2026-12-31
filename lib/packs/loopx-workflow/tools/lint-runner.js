#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * Single-process lint runner (replaces 107x `node -c` child spawns with in-process vm.Script).
 * Preserves all 7 gate-lint.sh checks + tests/** isolation hygiene.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFile } = require('node:child_process');
const { checkAdrIndex, checkTestsCwdHygiene, runSyntaxAndHygiene, runGovernanceInvariants, checkApprovalAuthenticityWiring, runVerifyTreeDriftGuards } = require('../../../infra/acceptance-rules');

const ROOT = path.resolve(__dirname, '../../../..');

/** @param {string} bin @param {string[]} args */
function execAsync(bin, args) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        status: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

/** @param {string} dir @param {(rel: string) => void} visitor */
function walkDir(dir, visitor) {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkDir(full, visitor);
    else if (ent.isFile()) visitor(path.relative(ROOT, full).replace(/\\/g, '/'));
  }
}

/** @param {string[]} [argv] @param {NodeJS.ProcessEnv} [env] */
function resolveRatchetBaseRef(argv = process.argv.slice(2), env = process.env) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base-ref') {
      const next = String(argv[i + 1] || '').trim();
      if (!next || next.startsWith('--')) return { baseRef: '', error: '--base-ref 缺少目标分支参数（fail-closed）' };
      return { baseRef: next, error: '' };
    }
    if (a.startsWith('--base-ref=')) {
      const val = a.slice('--base-ref='.length).trim();
      if (!val) return { baseRef: '', error: '--base-ref 缺少目标分支参数（fail-closed）' };
      return { baseRef: val, error: '' };
    }
  }
  const envRef = String(env.LOOPX_RATCHET_BASE_REF || '').trim();
  if (envRef) return { baseRef: envRef, error: '' };
  const ghBase = String(env.GITHUB_BASE_REF || '').trim();
  const ghEvent = String(env.GITHUB_EVENT_NAME || '').trim();
  if (ghBase && (!ghEvent || ghEvent.startsWith('pull_request'))) {
    return { baseRef: `origin/${ghBase}`, error: '' };
  }
  return { baseRef: '', error: '' };
}

/** @param {string} src @param {string} filename */
function checkJsSyntax(src, filename) {
  const clean = src.startsWith('#!') ? src.replace(/^#![^\n]*\n/, '\n') : src;
  new vm.Script(clean, { filename });
}

async function main() {
  const t0 = Date.now();
  let errors = 0;

  /** @type {string[]} */
  const shellFiles = [];
  /** @type {string[]} */
  const jsFiles = [];
  for (const top of ['bin', 'lib', 'scripts', 'skills', 'tests']) {
    walkDir(path.join(ROOT, top), (rel) => {
      let isNodeEntry = false;
      if (rel.startsWith('bin/')) {
        try { isNodeEntry = fs.readFileSync(path.join(ROOT, rel), 'utf8').startsWith('#!'); } catch (_) { isNodeEntry = false; }
      }
      if (rel.endsWith('.sh') || rel.startsWith('scripts/git-hooks/') || (rel.startsWith('bin/') && !isNodeEntry)) {
        if (top !== 'tests') shellFiles.push(rel);
      }
      if ((rel.endsWith('.js') || rel.endsWith('.mjs')) && top !== 'bin') {
        jsFiles.push(rel);
      }
      if (isNodeEntry) {
        const first = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n', 1)[0];
        if (/node/.test(first)) jsFiles.push(rel);
        else shellFiles.push(rel);
      }
    });
  }

  /** @type {string[]} */
  const mjsFiles = [];
  for (const rel of jsFiles) if (rel.endsWith('.mjs')) mjsFiles.push(rel);

  // Launch all independent subprocesses in one parallel batch before sync checks.
  const auditScript = path.join(ROOT, 'scripts/agent-context-audit.mjs');
  const archScript = path.join(ROOT, 'scripts/arch-guard.js');
  const batchPromise = Promise.all([
    Promise.all(shellFiles.map(async (rel) => {
      const r = await execAsync('bash', ['-n', path.join(ROOT, rel)]);
      return { rel, ok: r.status === 0, err: r.stderr };
    })),
    Promise.all(mjsFiles.map(async (rel) => {
      const r = await execAsync(process.execPath, ['--check', path.join(ROOT, rel)]);
      return { rel, ok: r.status === 0, err: r.stderr };
    })),
    execAsync('git', ['-C', ROOT, 'ls-files']),
    fs.existsSync(auditScript)
      ? execAsync(process.execPath, [auditScript, '--check'])
      : Promise.resolve({ status: 0, stdout: '', stderr: '' }),
  ]);

  // 2a. JS AST syntax (in-process vm.Script for .js; .mjs checked in parallel batch)
  let jsErrors = 0;
  let sec2Out = '';
  for (const rel of jsFiles) {
    if (rel.endsWith('.mjs')) continue;
    try {
      checkJsSyntax(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel);
    } catch (err) {
      jsErrors += 1;
      sec2Out += `      [!] JS 语法错误在: ${rel}: ${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  // 3. Executable bits
  const execTargets = ['bin/loopx-flow', 'scripts/verify.sh'];
  let permErrors = 0;
  let sec3Out = '';
  for (const rel of execTargets) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) {
      try { fs.accessSync(abs, fs.constants.X_OK); } catch (_) {
        permErrors += 1;
        sec3Out += `      [!] 缺失可执行权限: ${rel}\n`;
      }
    }
  }
  if (permErrors > 0) errors += permErrors;
  else sec3Out = '    [3/12] 可执行入口权限 PASS\n';

  // 4. Temp artifact & cross-platform static hygiene (bin, lib, scripts, skills)
  /** @type {string[]} */
  const hygieneViolations = [];
  for (const rel of [...shellFiles, ...jsFiles.filter((f) => !f.startsWith('tests/'))]) {
    if (rel === 'scripts/gate-lint.sh' || rel === 'scripts/lint-runner.js' || rel === 'lib/packs/loopx-workflow/tools/lint-runner.js') continue;
    const isJs = /\.(js|cjs|mjs)$/.test(rel);
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed || /loopx-allow:\s*\S+/.test(line)) return;
      if (isJs && (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))) return;
      if (!isJs && trimmed.startsWith('#')) return;
      const where = `${rel}:${idx + 1}`;
      if (/\bos\.tmpdir\s*\(|\btmpdir\s*\(/.test(line)) hygieneViolations.push(`${where} 禁止直接调用 os.tmpdir()/tmpdir()`); // loopx-allow: hygiene-rule-definition
      if (!isJs && /\bmktemp\b/.test(line) && !/mktemp\s+(-d\s+)?"?\$\{?LOOPX_TMP_DIR\}?\//.test(line)) {
        hygieneViolations.push(`${where} 禁止裸 mktemp`); // loopx-allow: hygiene-rule-definition
      }
      if (/(?:^|[\s;|&\x60(])which\s+[A-Za-z0-9_$-]|spawnSync\(\s*['"]which['"]|execFileSync\(\s*['"]which['"]|sh\(\s*['"]which['"]/.test(line)) {
        hygieneViolations.push(`${where} 禁止外部 which`); // loopx-allow: hygiene-rule-definition
      }
      if (/\bpython3\b/.test(line)) hygieneViolations.push(`${where} 禁止隐式 python3 依赖`); // loopx-allow: hygiene-rule-definition
      if (/spawnSync\(\s*['"]sleep['"]/.test(line)) hygieneViolations.push(`${where} 禁止外部 spawnSync('sleep')`); // loopx-allow: hygiene-rule-definition
      if (isJs && /['"]\.loopx\/(?!tmp|cache)/.test(line)) hygieneViolations.push(`${where} 禁止 CWD 相对 .loopx/ 路径`); // loopx-allow: hygiene-rule-definition
      if (/\/Users\/[A-Za-z0-9_.-]+\/|\/home\/[A-Za-z0-9_.-]+\/|C:\\\\[A-Za-z0-9_.-]+/.test(line) && rel !== 'scripts/git-hooks/pre-commit') {
        hygieneViolations.push(`${where} 禁止宿主机绝对路径字面量`);
      }
      const shellGuardTarget = rel === 'bin/loopx-flow' || (rel.startsWith('scripts/') && rel.endsWith('.sh'));
      if (shellGuardTarget && /\bnode\s+-e\b|<<'?NODE'?/.test(line)) {
        hygieneViolations.push(`${where} 禁止在 Shell 中内联 node -e / <<NODE（须收敛至 lib/workflows/ 或 lib/domain/）`);
      }
      if (shellGuardTarget && /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(line)) {
        hygieneViolations.push(`${where} $var 紧邻非 ASCII 字符，请改用 \${var}`);
      }
    });
  }
  let sec4Out = '';
  if (hygieneViolations.length) {
    errors += 1;
    for (const v of hygieneViolations) sec4Out += `      [!] ${v}\n`;
  } else {
    sec4Out = '    [4/12] 临时工件与跨平台静态卫生守卫 PASS\n';
  }

  // 7. Run arch-guard in-process while subprocess batch completes
  let sec7Out = '    [7/12] 分层架构边界（zero-I/O & 单向依赖） PASS\n';
  if (fs.existsSync(archScript)) {
    const archMod = require(archScript);
    const archRun = archMod.runArchGuardCheck || archMod.runArchGuard;
    const archOut = archRun(ROOT);
    if (!archOut.ok) {
      errors += 1;
      sec7Out = '';
      for (const e of (archOut.violations || archOut.errors || [])) sec7Out += `[arch-guard] ${e}\n`;
    }
  }

  // 8-13. Run remaining in-process checks while subprocess batch executes
  let tailOut = '';
  const adr = checkAdrIndex(ROOT);
  if (!adr.ok) { errors += 1; for (const v of adr.violations) tailOut += `      [!] ${v}\n`; }
  else tailOut += '    [8/12] ADR 索引双向一致 PASS\n';

  const cwdHygiene = checkTestsCwdHygiene(ROOT);
  if (!cwdHygiene.ok) { errors += 1; for (const v of cwdHygiene.violations) tailOut += `      [!] ${v}\n`; }
  else tailOut += '    [9/12] tests cwd 隔离卫生 PASS\n';

  const hasWorkflowSurface = fs.existsSync(path.join(ROOT, 'lib/workflows/auth-gate.js'));
  if (!hasWorkflowSurface) {
    tailOut += '    [10/12] 治理不变量（部分夹具无 lib/workflows，跳过） SKIP\n';
    tailOut += '    [11/12] 审批真实性结构化接口接线（部分夹具无 lib/workflows，跳过） SKIP\n';
  } else {
    const gov = runGovernanceInvariants(ROOT);
    if (!gov.ok) { errors += 1; for (const v of gov.violations) tailOut += `      [!] ${v}\n`; }
    else tailOut += '    [10/12] 治理不变量（单一裁决权威 / 禁短路 / drift_guard） PASS\n';
    const wiring = checkApprovalAuthenticityWiring(ROOT);
    if (!wiring.ok) { errors += 1; for (const v of wiring.violations) tailOut += `      [!] ${v}\n`; }
    else tailOut += '    [11/12] 审批真实性结构化接口接线 PASS\n';
  }

  const drift = runVerifyTreeDriftGuards(ROOT);
  if (!drift.ok) { errors += 1; for (const v of drift.violations) tailOut += `      [!] ${v}\n`; }
  else tailOut += '    [12/12] VerifyTree 漂移守卫（术语 / 退役 Proof / ADR 引用 / 反孤儿） PASS\n';

  /** @type {Array<{ id: string, file: string, run: () => { ok: boolean, violations: string[] } }>} */
  const guardSpecs = [
    { id: 'package-metadata-guard', file: 'scripts/package-metadata-guard.js', run: () => require(path.join(ROOT, 'scripts/package-metadata-guard')).runPackageMetadataGuard(ROOT) },
    { id: 'user-docs-onboarding-guard', file: 'scripts/user-docs-onboarding-guard.js', run: () => require(path.join(ROOT, 'scripts/user-docs-onboarding-guard')).runUserDocsOnboardingGuard(ROOT) },
  ];
  for (const spec of guardSpecs) {
    if (!fs.existsSync(path.join(ROOT, spec.file))) {
      if (!fs.existsSync(path.join(ROOT, 'package.json'))) {
        tailOut += `    [L0-guard] ${spec.id}（部分夹具无 ${spec.file}，跳过） SKIP\n`;
        continue;
      }
      errors += 1;
      tailOut += `      [!] ${spec.id}: 缺失 ${spec.file}\n`;
      continue;
    }
    try {
      const res = spec.run();
      if (!res.ok) {
        errors += 1;
        for (const v of res.violations) tailOut += `      [!] ${spec.id}: ${v}\n`;
      } else {
        tailOut += `    [L0-guard] ${spec.id} PASS\n`;
      }
    } catch (err) {
      errors += 1;
      tailOut += `      [!] ${spec.id} 执行异常: ${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  let ratchet = null;
  try { ratchet = require('./l0-ratchet'); } catch (_) { ratchet = null; }
  const refSpec = resolveRatchetBaseRef();
  if (refSpec.error) {
    errors += 1;
    tailOut += `      [!] ${refSpec.error}\n`;
  } else if (!ratchet) {
    tailOut += '    [L0-ratchet] 精简棘轮（部分夹具无 l0-ratchet，跳过） SKIP\n';
  } else {
    const slim = ratchet.runRatchet(ROOT, refSpec.baseRef ? { baseRef: refSpec.baseRef } : {});
    for (const w of slim.warnings) tailOut += `      [WARN] ${w}\n`;
    if (slim.ok) tailOut += `    [L0-ratchet] 精简棘轮${slim.skipped ? ' SKIP' : ' PASS'}\n`;
    else { errors += 1; for (const v of slim.violations) tailOut += `      [!] ${v}\n`; }
  }

  // Await overlapped subprocess batch and emit all sections in [1/12]..[12/12] order.
  const [bashResults, mjsResults, gitLsRes, auditRes] = await batchPromise;

  const badShell = [];
  for (const r of bashResults) if (!r.ok) badShell.push(r);
  if (badShell.length) {
    errors += badShell.length;
    for (const b of badShell) process.stdout.write(`      [!] 语法错误在: ${b.rel}\n`);
  } else {
    process.stdout.write(`    [1/12] Shell 语法 PASS (${shellFiles.length} 个脚本)\n`);
  }

  for (const r of mjsResults) {
    if (!r.ok) {
      jsErrors += 1;
      sec2Out += `      [!] MJS 语法错误在: ${r.rel}: ${r.err}\n`;
    }
  }
  if (jsErrors > 0) {
    errors += jsErrors;
    process.stdout.write(sec2Out);
  } else {
    process.stdout.write(`    [2/12] JS AST 语法 PASS (${jsFiles.length} 个文件)\n`);
  }

  process.stdout.write(sec3Out);
  process.stdout.write(sec4Out);

  if (gitLsRes.status !== 0) {
    process.stderr.write(`git ls-files 失败: ${gitLsRes.stderr || gitLsRes.stdout}\n`);
    process.exit(1);
  }
  const tracked = [];
  for (const s of gitLsRes.stdout.split('\n')) {
    const t = s.trim();
    if (t) tracked.push(t);
  }
  const boundaryIssues = [];
  for (const rel of tracked) {
    if (/^(\.loopx\/|\.codex\/|qa-acceptance\/)/.test(rel) && rel !== path.posix.join('.loopx', 'pr-review-profile.json')) {
      boundaryIssues.push(`禁止跟踪运行时/私有目录文件: ${rel}`);
      continue;
    }
    if (rel === 'scripts/git-hooks/pre-commit' || rel === 'scripts/gate-lint.sh' || rel === 'scripts/lint-runner.js' || rel === 'lib/packs/loopx-workflow/tools/lint-runner.js') continue;
    if (/\.(png|jpg|jpeg|gif|pdf|ico|woff|woff2|zip|tar|gz)$/i.test(rel)) continue;
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (/loopx-allow:\s*\S+/.test(line)) return;
      const where = `${rel}:${idx + 1}`;
      if (/\b(?:oc|ou)_[0-9a-f]{32}\b|\bcli_[0-9a-f]{16}\b/.test(line)) boundaryIssues.push(`${where} 疑似飞书真实标识`);
      if (/"(?:base_token|app_secret)"\s*:\s*"(?![*<])[A-Za-z0-9_-]{12,}"/.test(line)) boundaryIssues.push(`${where} 疑似真实凭据`);
      if (!rel.startsWith('tests/') && !rel.startsWith('skills/systematic-debugging/') && /\/(?:Users|home)\/[A-Za-z0-9_.-]+\//.test(line)) {
        boundaryIssues.push(`${where} 宿主机本机绝对路径`);
      }
    });
  }
  if (boundaryIssues.length) {
    errors += 1;
    for (const v of boundaryIssues) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [5/12] Git 跟踪面边界与敏感凭据防泄露 PASS\n');
  }

  if (auditRes.status !== 0) {
    errors += 1;
    process.stdout.write(auditRes.stderr || auditRes.stdout);
  } else {
    process.stdout.write('    [6/12] Agent 指令、技能与命令面零漂移 PASS\n');
  }
  process.stdout.write(sec7Out);
  process.stdout.write(tailOut);

  if (errors > 0) {
    process.stdout.write(`[✗] Lint 门禁未通过，发现 ${errors} 项阻断问题 (${Date.now() - t0} ms)\n`);
    process.exit(1);
  }
  process.stdout.write(`[✓] Lint verification passed (${Date.now() - t0} ms)\n`);
}

/** @param {string} mode */
function runSingleRule(mode) {
  /** @type {Record<string, [(root: string) => { ok: boolean, violations: string[] }, string]>} */
  const rules = {
    'adr-index-only': [checkAdrIndex, '[✓] ADR 索引双向一致\n'],
    'governance-invariants': [runGovernanceInvariants, '[✓] 治理不变量（单一裁决权威 / 禁短路 / drift_guard） PASS\n'],
    'approval-authenticity': [checkApprovalAuthenticityWiring, '[✓] 审批真实性结构化接口接线 PASS\n'],
    'verify-tree-guards': [runVerifyTreeDriftGuards, '[✓] VerifyTree 漂移守卫（术语 / 退役 Proof / ADR 引用 / 反孤儿） PASS\n'],
  };
  const [run, okMsg] = rules[mode] || [runSyntaxAndHygiene, '[✓] JS/Shell 语法与 tests 隔离卫生 PASS\n'];
  const res = run(ROOT);
  if (!res.ok) {
    for (const v of res.violations) process.stdout.write(`      [!] ${v}\n`);
    process.exit(1);
  }
  process.stdout.write(okMsg);
  process.exit(0);
}

if (require.main === module) {
  const cliModes = new Set(['--adr-index-only', '--syntax-only', '--governance-invariants', '--approval-authenticity', '--verify-tree-guards']);
  const cliMode = process.argv.slice(2).find((a) => cliModes.has(a));
  if (cliMode) {
    runSingleRule(cliMode.slice(2));
  } else {
    main().catch((err) => {
      process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
      process.exit(1);
    });
  }
}

module.exports = { checkAdrIndex, checkTestsCwdHygiene, runSyntaxAndHygiene, resolveRatchetBaseRef };
