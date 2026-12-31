#!/usr/bin/env node
// @ts-check
'use strict';
// V1.2.2 Wave 0 L0 防回胖棘轮（ADR-0035 D1，纯本地 <1s）：
// ① 生产面逐模块代码行/函数节点只降不升；② `// shortcut:` 必须具备 target 与
// remove-by 且未过期；③ worktree/分支泄漏默认告警、严格模式阻断。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../../..');
const BASELINE = 'slimming-baseline.json';
const METRICS = ['lines', 'top_level', 'functions'];
const LABELS = { lines: '代码行', top_level: '顶层节点', functions: '函数节点' };
const CODE_RE = /\.(?:js|mjs|cjs|sh)$/;
const SHORTCUT_RE = /^\s*\/\/ shortcut:/;
const WORKBENCH_RE = /^loopx-workbench\//;
const REGEX_AFTER = new Set(['', 'return', 'typeof', 'case', 'delete', 'void', 'instanceof', 'in', 'of', 'yield', 'await']);

/** @param {string} dir @param {string[]} out @param {string} base */
function walk(dir, out, base) {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out, base);
    else if (ent.isFile() && CODE_RE.test(ent.name)) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
}
/** @param {string} root */
function listModules(root) {
  const out = [];
  walk(path.join(root, 'lib'), out, root);
  walk(path.join(root, 'scripts'), out, root);
  if (fs.existsSync(path.join(root, 'bin', 'loopx-flow'))) out.push('bin/loopx-flow');
  return out.sort();
}
/** @param {string} src 去掉纯空行与纯注释行后的代码行数 */
function codeLines(src) {
  let block = false;
  let count = 0;
  for (const raw of src.split('\n')) {
    let line = raw.trim();
    if (block) {
      const end = line.indexOf('*/');
      if (end < 0) continue;
      block = false;
      line = line.slice(end + 2).trim();
    }
    if (line.startsWith('/*')) {
      const end = line.indexOf('*/', 2);
      if (end < 0) { block = true; continue; }
      line = line.slice(end + 2).trim();
    }
    if (line && !line.startsWith('//') && !line.startsWith('*') && !line.startsWith('#')) count += 1;
  }
  return count;
}
/** @param {string} src 轻量词法计数：顶层语句 + function/箭头函数（typescript 7 原生版无 JS parser） */
function countNodes(src) {
  let i = 0, depth = 0, top = 0, funcs = 0, prev = '';
  const id = (c) => /[A-Za-z0-9_$]/.test(c);
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { const n = src.indexOf('\n', i); i = n < 0 ? src.length : n; continue; }
    if (c === '/' && d === '*') { const n = src.indexOf('*/', i + 2); i = n < 0 ? src.length : n + 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      i += 1;
      while (i < src.length) { if (src[i] === '\\') i += 2; else if (src[i] === c) { i += 1; break; } else i += 1; }
      prev = 'str';
      continue;
    }
    if (c === '/' && (REGEX_AFTER.has(prev) || '=(,:;!&|?{[)]}'.includes(prev))) {
      i += 1;
      let cls = false;
      while (i < src.length) {
        const ch = src[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '[') cls = true; else if (ch === ']') cls = false;
        else if (ch === '/' && !cls) { i += 1; break; } else if (ch === '\n') break;
        i += 1;
      }
      prev = 'str';
      continue;
    }
    if (id(c) && !/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && id(src[j])) j += 1;
      const word = src.slice(i, j);
      if (word === 'function') {
        funcs += 1;
        if (depth === 0 && /^(?:|;|\})$/.test(prev)) top += 1;
      } else if (word === 'class' && depth === 0 && /^(?:|;|\})$/.test(prev)) top += 1;
      i = j;
      prev = word;
      continue;
    }
    if (c === '=' && d === '>') { funcs += 1; i += 2; prev = '=>'; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (c === ';' && depth === 0) top += 1;
    prev = c;
    i += 1;
  }
  return { top, funcs };
}
/** @param {string} root */
function measureTree(root) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const rel of listModules(root)) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    const n = /\.(?:js|mjs|cjs)$/.test(rel) ? countNodes(src) : { top: 0, funcs: 0 };
    out[rel] = { lines: codeLines(src), top_level: n.top, functions: n.funcs };
  }
  return out;
}
/** @param {string} root */
function loadBaseline(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, BASELINE), 'utf8')); } catch (_) { return null; }
}
/** @param {string} root @param {string[]} args @returns {string|null} */
function gitOut(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (_) { return null; }
}
/** @param {string} root @param {string} revPath */
function gitHas(root, revPath) {
  try { execFileSync('git', ['-C', root, 'cat-file', '-e', revPath], { stdio: 'ignore' }); return true; } catch (_) { return false; }
}
/** @param {string} root @param {number} wave */
function checkShortcuts(root, wave) {
  /** @type {string[]} */
  const violations = [];
  for (const rel of listModules(root)) {
    fs.readFileSync(path.join(root, rel), 'utf8').split('\n').forEach((line, idx) => {
      if (!SHORTCUT_RE.test(line)) return;
      const target = /target=ADR-(\d{4})/.exec(line);
      const removeBy = /remove-by=Wave-(\d+)/.exec(line);
      const where = `${rel}:${idx + 1}`;
      if (!target) violations.push(`${where} 缺少 target=ADR-NNNN`);
      if (!removeBy) violations.push(`${where} 缺少 remove-by=Wave-N`);
      else if (wave > Number(removeBy[1])) violations.push(`${where} 已超过 remove-by=Wave-${removeBy[1]}（当前 Wave ${wave}），必须删除`);
    });
  }
  if (fs.existsSync(path.join(root, 'scripts/fast-fix-push.sh'))) violations.push('退役路径回流: scripts/fast-fix-push.sh（ADR-0035 D3.2，Wave 1 已退役）；改用 loopx-flow issue <id> --execute + loopx-flow pr create --issue <id>');
  for (const rel of ['lib/workflows/review-job.js', 'lib/review/job-handle.js']) if (fs.existsSync(path.join(root, rel))) violations.push(`退役路径回流: ${rel}（ADR-0035 D3.3，Wave 3 已退役）；改用 loopx-flow review <pr> --prepare 或 --submit，或同步 loopx-flow review <pr>`);
  for (const rel of ['lib/paths.sh', 'scripts/setup-branch-protection.sh', 'scripts/branch-protection.js', 'scripts/preflight-check.sh', 'scripts/workflow-init.sh', 'scripts/loopx-skill-readiness.js', 'scripts/run-ocr-audit.sh', 'skills/open-code-review/tools/run-ocr.sh']) if (fs.existsSync(path.join(root, rel))) violations.push(`退役路径回流: ${rel}（已收敛至 lib/workflows/ Node 模块，禁止回流）`);
  return violations; }
/** @param {string} root @param {{strict?: boolean, retentionDays?: number}} [opts] */
function checkWorktreeLeaks(root, opts = {}) {
  /** @type {string[]} */
  const warnings = [];
  if (!gitOut(root, ['rev-parse', '--git-dir'])) return { ok: true, warnings };
  const remoteHead = gitOut(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const base = remoteHead ? remoteHead.replace(/^refs\/remotes\//, '') : (gitOut(root, ['rev-parse', '--verify', 'main']) ? 'main' : '');
  const current = gitOut(root, ['branch', '--show-current']) || ''; if (base) {
    const merged = gitOut(root, ['branch', '--merged', base, '--format=%(refname:short)']) || '';
    for (const b of merged.split('\n').map((s) => s.trim()).filter(Boolean)) {
      if (b !== base && b !== current && b !== 'main' && b !== 'master') warnings.push(`本地分支 ${b} 已合入 ${base}，应删除`);
    }
  }
  for (const block of (gitOut(root, ['worktree', 'list', '--porcelain']) || '').split('\n\n').filter(Boolean)) {
    const wtPath = (block.match(/^worktree (.+)$/m) || [])[1];
    const branch = (block.match(/^branch refs\/heads\/(.+)$/m) || [])[1] || '';
    if (wtPath && !fs.existsSync(wtPath)) warnings.push(`worktree 指向不存在的目录: ${wtPath}`);
    else if (/^prunable/m.test(block)) warnings.push(`worktree 已失效（prunable）: ${wtPath}`);
    if (WORKBENCH_RE.test(branch)) {
      const ts = Number(gitOut(root, ['log', '-1', '--format=%ct', branch]) || 0);
      if (ts && Date.now() / 1000 - ts > (opts.retentionDays ?? 7) * 86400) warnings.push(`loopx-workbench 分支超期未清理: ${branch}`);
    }
  }
  return { ok: !opts.strict || warnings.length === 0, warnings };
}
/** @param {string} root @param {string} baseRef */
function loadBaselineAtRef(root, baseRef) {
  const raw = gitOut(root, ['show', `${baseRef}:${BASELINE}`]);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}
/** @param {string} root @param {{update?: boolean, wave?: number, strict?: boolean, retentionDays?: number, baseRef?: string}} [opts] */
function runRatchet(root = ROOT, opts = {}) {
  const baseline = loadBaseline(root);
  const baseRef = String(opts.baseRef || '').trim();
  const trustedBase = baseRef ? loadBaselineAtRef(root, baseRef) : null;
  const wave = Number.isInteger(opts.wave) ? opts.wave : Number(baseline && baseline.current_wave) || 0;
  const current = measureTree(root);
  const violations = checkShortcuts(root, wave);
  let skipped = Object.keys(current).length === 0;
  if (!skipped) {
    const validTrusted = Boolean(trustedBase && trustedBase.modules && typeof trustedBase.modules === 'object' && !Array.isArray(trustedBase.modules));
    if (baseRef && !validTrusted) {
      violations.push(`${baseRef}:${BASELINE} 不可用、解析失败或缺少有效 modules 映射（fail-closed）`);
    }
    if (!baseline) {
      if (gitHas(root, `HEAD:${BASELINE}`) || (baseRef && gitHas(root, `${baseRef}:${BASELINE}`))) {
        violations.push(`${BASELINE} 缺失（基线文件已被删除）`);
      } else if (!opts.update) skipped = true;
    } else {
      const candMods = baseline.modules || {};
      const baseMods = validTrusted ? trustedBase.modules : null;
      for (const rel of Object.keys(current)) {
        const b = candMods[rel];
        if (!b) { violations.push(`新增生产模块未登记基线: ${rel}（运行 node scripts/l0-ratchet.js --update）`); continue; }
        for (const k of METRICS) {
          const cur = current[rel][k];
          const cand = Number(b[k]) || 0;
          if (cur > cand) violations.push(`${rel} ${LABELS[k]} ${cur} > 基线 ${cand}（+${cur - cand}）`);
          if (baseMods) {
            const tb = baseMods[rel];
            if (tb) {
              const baseVal = Number(tb[k]) || 0;
              if (cand > baseVal) violations.push(`${rel} 候选基线 ${LABELS[k]} ${cand} > 可信基准(${baseRef}) ${baseVal}（禁止无依据抬高阈值）`);
            } else if (cand !== cur) {
              violations.push(`${rel} 独立新增模块基线 ${LABELS[k]} ${cand} != 实测 ${cur}（必须零余量精确登记）`);
            }
          }
        }
      }
      if (baseMods) {
        for (const [rel, tb] of Object.entries(baseMods)) {
          const cb = candMods[rel];
          if (!cb || Object.prototype.hasOwnProperty.call(current, rel)) continue;
          for (const k of METRICS) {
            const cand = Number(cb[k]) || 0;
            const baseVal = Number(tb[k]) || 0;
            if (cand > baseVal) violations.push(`${rel} 已删除/未变化模块候选基线 ${LABELS[k]} ${cand} > 可信基准(${baseRef}) ${baseVal}`);
          }
        }
      }
    }
  }
  const leaks = checkWorktreeLeaks(root, opts);
  if (opts.strict) violations.push(...leaks.warnings.map((w) => `[strict] ${w}`));
  const shouldUpdate = opts.update && !violations.length && !skipped;
  if (shouldUpdate) {
    fs.writeFileSync(path.join(root, BASELINE), `${JSON.stringify({
      schema_version: 1,
      reference_baseline_commit: (baseline && baseline.reference_baseline_commit) || '2211723', reference_baseline_total_lines: (baseline && baseline.reference_baseline_total_lines) || 32457, ratchet_initialized_wave: baseline ? baseline.ratchet_initialized_wave || `wave-${baseline.current_wave || 0}` : 'wave-0', baseline_note: 'modules 为当前 Wave 棘轮快照（Wave 1 起随下降写回，含 Wave 0 新增 scripts/l0-ratchet.js），非提交 2211723 逐模块测量；2211723 仅作 AC-1 历史基线锚点（32,457 原始行）。',
      current_wave: Number.isInteger(opts.wave) ? opts.wave : (baseline ? baseline.current_wave : 0),
      scope: ['lib/**', 'bin/loopx-flow', 'scripts/**'],
      modules: current,
    }, null, 2)}\n`);
  }
  return { ok: violations.length === 0, violations, warnings: leaks.warnings, skipped, updated: shouldUpdate };
}
/** @param {string[]} argv @param {string} name @param {string} [def] */
function arg(argv, name, def = '') {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
}
/** @param {string[]} argv */
function main(argv) {
  const root = path.resolve(arg(argv, '--root', ROOT));
  const wave = arg(argv, '--wave');
  const baseRef = arg(argv, '--base-ref', '');
  const r = runRatchet(root, {
    update: argv.includes('--update'),
    strict: argv.includes('--strict-worktrees') || process.env.LOOPX_STRICT_WORKTREE_GUARD === '1',
    wave: wave === '' ? undefined : Number(wave),
    baseRef: baseRef || undefined,
  });
  for (const w of r.warnings) process.stdout.write(`[WARN] ${w}\n`);
  for (const v of r.violations) process.stdout.write(`[✗] ${v}\n`);
  if (r.skipped && r.ok) return process.stdout.write('[i] 精简棘轮跳过（无生产面或基线尚未建立）\n'), 0;
  if (r.updated) process.stdout.write(`[✓] 已写回更低基线 ${BASELINE}\n`);
  if (!r.ok) return process.stdout.write(`[✗] 精简棘轮未通过（${r.violations.length} 项）\n`), 1;
  process.stdout.write('[✓] 精简棘轮 PASS（逐模块只降不升 + shortcut 未到期 + 本地 Git 事实）\n');
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { measureTree, codeLines, countNodes, checkShortcuts, checkWorktreeLeaks, runRatchet, loadBaseline, listModules };
