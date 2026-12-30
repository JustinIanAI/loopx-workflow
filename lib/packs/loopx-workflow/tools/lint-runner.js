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
const { execFile, execFileSync } = require('node:child_process');
const { checkAdrIndex, checkTestsCwdHygiene, runSyntaxAndHygiene, runGovernanceInvariants, checkApprovalAuthenticityWiring, runVerifyTreeDriftGuards } = require('../../../infra/acceptance-rules');

const ROOT = path.resolve(__dirname, '../../../..');

/** @param {string} bin @param {string[]} args */
function execAsync(bin, args) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd: ROOT, encoding: 'utf8' }, (err, stdout, stderr) => {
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

  // 1. Shell syntax (parallel bash -n)
  const bashResults = await Promise.all(shellFiles.map(async (rel) => {
    const r = await execAsync('bash', ['-n', path.join(ROOT, rel)]);
    return { rel, ok: r.status === 0, err: r.stderr };
  }));
  const badShell = bashResults.filter((r) => !r.ok);
  if (badShell.length) {
    errors += badShell.length;
    for (const b of badShell) process.stdout.write(`      [!] 语法错误在: ${b.rel}\n`);
  } else {
    process.stdout.write(`    [1/12] Shell 语法 PASS (${shellFiles.length} 个脚本)\n`);
  }

  // 2. JS AST syntax (in-process vm.Script for .js; node --check only for .mjs)
  let jsErrors = 0;
  const mjsFiles = [];
  for (const rel of jsFiles) {
    if (rel.endsWith('.mjs')) {
      mjsFiles.push(rel);
      continue;
    }
    try {
      checkJsSyntax(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel);
    } catch (err) {
      jsErrors += 1;
      process.stdout.write(`      [!] JS 语法错误在: ${rel}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  const mjsResults = await Promise.all(mjsFiles.map(async (rel) => {
    const r = await execAsync(process.execPath, ['--check', path.join(ROOT, rel)]);
    return { rel, ok: r.status === 0, err: r.stderr };
  }));
  for (const r of mjsResults) {
    if (!r.ok) {
      jsErrors += 1;
      process.stdout.write(`      [!] MJS 语法错误在: ${r.rel}: ${r.err}\n`);
    }
  }
  if (jsErrors > 0) errors += jsErrors;
  else process.stdout.write(`    [2/12] JS AST 语法 PASS (${jsFiles.length} 个文件)\n`);

  // 3. Executable bits
  const execTargets = ['bin/loopx-flow', 'scripts/preflight-check.sh', 'scripts/verify.sh'];
  let permErrors = 0;
  for (const rel of execTargets) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) {
      try { fs.accessSync(abs, fs.constants.X_OK); } catch (_) {
        permErrors += 1;
        process.stdout.write(`      [!] 缺失可执行权限: ${rel}\n`);
      }
    }
  }
  if (permErrors > 0) errors += permErrors;
  else process.stdout.write('    [3/12] 可执行入口权限 PASS\n');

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
      const shellGuardTarget = rel === 'bin/loopx-flow'
        || (rel.startsWith('scripts/') && rel.endsWith('.sh'))
        ;
      if (shellGuardTarget
        && /\bnode\s+-e\b|<<'?NODE'?/.test(line)) {
        hygieneViolations.push(`${where} 禁止在 Shell 中内联 node -e / <<NODE（须收敛至 lib/workflows/ 或 lib/domain/）`);
      }
      if (shellGuardTarget
        && /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(line)) {
        hygieneViolations.push(`${where} $var 紧邻非 ASCII 字符，请改用 \${var}`);
      }
    });
  }
  if (hygieneViolations.length) {
    errors += 1;
    for (const v of hygieneViolations) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [4/12] 临时工件与跨平台静态卫生守卫 PASS\n');
  }

  // 5. Git tracked boundary & secret leak guard
  let tracked = [];
  try {
    tracked = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' })
      .split('\n').map((s) => s.trim()).filter(Boolean);
  } catch (err) {
    process.stderr.write(`git ls-files 失败: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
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

  // 6 & 7. Run agent-context-audit.mjs --check and arch-guard.js in parallel (when present)
  const auditScript = path.join(ROOT, 'scripts/agent-context-audit.mjs');
  const archScript = path.join(ROOT, 'scripts/arch-guard.js');
  const [auditRes, archRes] = await Promise.all([
    fs.existsSync(auditScript)
      ? execAsync(process.execPath, [auditScript, '--check'])
      : Promise.resolve({ status: 0, stdout: '', stderr: '' }),
    fs.existsSync(archScript)
      ? execAsync(process.execPath, [archScript])
      : Promise.resolve({ status: 0, stdout: '', stderr: '' }),
  ]);
  if (auditRes.status !== 0) {
    errors += 1;
    process.stdout.write(auditRes.stderr || auditRes.stdout);
  } else {
    process.stdout.write('    [6/12] Agent 指令、技能与命令面零漂移 PASS\n');
  }
  if (archRes.status !== 0) {
    errors += 1;
    process.stdout.write(archRes.stderr || archRes.stdout);
  } else {
    process.stdout.write('    [7/12] 分层架构边界（zero-I/O & 单向依赖） PASS\n');
  }

  // 8. ADR files ↔ docs/adr/README.md bidirectional index (ADR-0034 D1)
  const adr = checkAdrIndex(ROOT);
  if (!adr.ok) {
    errors += 1;
    for (const v of adr.violations) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [8/12] ADR 索引双向一致 PASS\n');
  }

  // 9. tests/** cwd hygiene: never mutate the real checkout (ADR-0034 D1)
  const cwdHygiene = checkTestsCwdHygiene(ROOT);
  if (!cwdHygiene.ok) {
    errors += 1;
    for (const v of cwdHygiene.violations) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [9/12] tests cwd 隔离卫生 PASS\n');
  }

  // 10. V1.1.2 KR1 governance invariants: single approval authority, banned
  // short-circuit anti-patterns, governance drift_guard (ADR-0034 D1 L0).
  // Partial lint sandboxes that only copy the lint surface have no workflow
  // tree; the full repository (and every pre-review runtime) enforces this.
  const hasWorkflowSurface = fs.existsSync(path.join(ROOT, 'lib/workflows/auth-gate.js'));
  if (!hasWorkflowSurface) {
    process.stdout.write('    [10/12] 治理不变量（部分夹具无 lib/workflows，跳过） SKIP\n');
    process.stdout.write('    [11/12] 审批真实性结构化接口接线（部分夹具无 lib/workflows，跳过） SKIP\n');
  } else {
  const gov = runGovernanceInvariants(ROOT);
  if (!gov.ok) {
    errors += 1;
    for (const v of gov.violations) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [10/12] 治理不变量（单一裁决权威 / 禁短路 / drift_guard） PASS\n');
  }

  // 11. Approval authenticity wiring is exported for the L1-Premerge node.
  const wiring = checkApprovalAuthenticityWiring(ROOT);
  if (!wiring.ok) {
    errors += 1;
    for (const v of wiring.violations) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [11/12] 审批真实性结构化接口接线 PASS\n');
  }
  }

  // 12. V1.2.1 KR1 VerifyTree drift guards (deterministic, local, <1s):
  // legacy terminology backflow, retired committed Proof reads, ADR-NNNN
  // reference integrity, anti-orphan test coverage.
  const drift = runVerifyTreeDriftGuards(ROOT);
  if (!drift.ok) {
    errors += 1;
    for (const v of drift.violations) process.stdout.write(`      [!] ${v}\n`);
  } else {
    process.stdout.write('    [12/12] VerifyTree 漂移守卫（术语 / 退役 Proof / ADR 引用 / 反孤儿） PASS\n');
  }

  // 12b. Slice 2 permanent L0 package/docs guards (package metadata + tarball
  // whitelist, README/QUICKSTART onboarding docs).
  /** @type {Array<{ id: string, file: string, run: () => { ok: boolean, violations: string[] } }>} */
  const guardSpecs = [
    { id: 'package-metadata-guard', file: 'scripts/package-metadata-guard.js', run: () => require(path.join(ROOT, 'scripts/package-metadata-guard')).runPackageMetadataGuard(ROOT) },
    { id: 'user-docs-onboarding-guard', file: 'scripts/user-docs-onboarding-guard.js', run: () => require(path.join(ROOT, 'scripts/user-docs-onboarding-guard')).runUserDocsOnboardingGuard(ROOT) },
  ];
  for (const spec of guardSpecs) {
    if (!fs.existsSync(path.join(ROOT, spec.file))) {
      if (!fs.existsSync(path.join(ROOT, 'package.json'))) {
        process.stdout.write(`    [L0-guard] ${spec.id}（部分夹具无 ${spec.file}，跳过） SKIP\n`);
        continue;
      }
      errors += 1;
      process.stdout.write(`      [!] ${spec.id}: 缺失 ${spec.file}\n`);
      continue;
    }
    try {
      const res = spec.run();
      if (!res.ok) {
        errors += 1;
        for (const v of res.violations) process.stdout.write(`      [!] ${spec.id}: ${v}\n`);
      } else {
        process.stdout.write(`    [L0-guard] ${spec.id} PASS\n`);
      }
    } catch (err) {
      errors += 1;
      process.stdout.write(`      [!] ${spec.id} 执行异常: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  // 13. V1.2.2 Wave 0 slimming ratchet (ADR-0035 D1): per-module code lines and
  // function nodes may only fall; `// shortcut:` must carry target and expiry.
  let ratchet = null;
  try { ratchet = require('./l0-ratchet'); } catch (_) { ratchet = null; }
  const refSpec = resolveRatchetBaseRef();
  if (refSpec.error) {
    errors += 1;
    process.stdout.write(`      [!] ${refSpec.error}\n`);
  } else if (!ratchet) {
    process.stdout.write('    [L0-ratchet] 精简棘轮（部分夹具无 l0-ratchet，跳过） SKIP\n');
  } else {
    const slim = ratchet.runRatchet(ROOT, refSpec.baseRef ? { baseRef: refSpec.baseRef } : {});
    for (const w of slim.warnings) process.stdout.write(`      [WARN] ${w}\n`);
    if (slim.ok) process.stdout.write(`    [L0-ratchet] 精简棘轮${slim.skipped ? ' SKIP' : ' PASS'}\n`);
    else { errors += 1; for (const v of slim.violations) process.stdout.write(`      [!] ${v}\n`); }
  }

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
