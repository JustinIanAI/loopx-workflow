#!/usr/bin/env node
/**
 * Reproducible before/after ruler for G1 (orchestration latency & subprocesses),
 * G2 (honest net byte reduction), and G5 (cold-start context footprint).
 *
 * Usage:
 *   node scripts/bench-baseline.mjs --save
 *   node scripts/bench-baseline.mjs --compare
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = path.join(ROOT, '.loopx/tmp/baseline-metrics.json');

function gitLs(subdir = '') {
  const args = ['-C', ROOT, 'ls-files'];
  if (subdir) args.push(subdir);
  return execFileSync('git', args, { encoding: 'utf8' })
    .split('\n')
    .filter((f) => f && fs.existsSync(path.join(ROOT, f)));
}

function sumBytes(files) {
  return files.reduce((acc, f) => acc + fs.statSync(path.join(ROOT, f)).size, 0);
}

function collectInventory() {
  const all = gitLs();
  const loopxFlow = fs.readFileSync(path.join(ROOT, 'bin/loopx-flow'), 'utf8');
  const nodeE = (loopxFlow.match(/\bnode\s+-e\b/g) || []).length;
  const heredoc = (loopxFlow.match(/<<'?NODE'?/g) || []).length;

  const libFiles = all.filter((f) => f.startsWith('lib/'));
  const shellWorkflowFiles = all.filter((f) => f.startsWith('lib/workflows/shell/') && f.endsWith('.sh'));
  const prodCodeFiles = all.filter((f) => (f.startsWith('lib/') || f === 'bin/loopx-flow') && /\.(js|mjs|cjs|sh)$/.test(f));
  const lineCount = (files) => files.reduce((acc, f) => acc + fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').length - 1, 0);
  const scriptFiles = all.filter((f) => f.startsWith('scripts/'));
  const skillScripts = all.filter((f) => f.startsWith('skills/') && /\.(js|mjs|cjs|sh)$/.test(f));
  const skillProse = all.filter((f) => f.startsWith('skills/') && !/\.(js|mjs|cjs|sh)$/.test(f));
  const docsAgents = all.filter((f) => f.startsWith('docs/agents/'));
  const agentsBytes = fs.existsSync(path.join(ROOT, 'AGENTS.md'))
    ? fs.statSync(path.join(ROOT, 'AGENTS.md')).size
    : 0;

  return {
    head: execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
    loopx_flow_bytes: Buffer.byteLength(loopxFlow, 'utf8'),
    loopx_flow_lines: loopxFlow.split('\n').length - 1,
    inline_node_spawns: nodeE + heredoc,
    lib_files: libFiles.length,
    lib_bytes: sumBytes(libFiles),
    lib_cli_lines: fs.existsSync(path.join(ROOT, 'lib/cli.js')) ? fs.readFileSync(path.join(ROOT, 'lib/cli.js'), 'utf8').split('\n').length - 1 : 0,
    shell_workflow_lines: lineCount(shellWorkflowFiles),
    total_prod_lines: lineCount(prodCodeFiles),
    scripts_bytes: sumBytes(scriptFiles),
    skills_script_bytes: sumBytes(skillScripts),
    skills_prose_bytes: sumBytes(skillProse),
    agents_md_bytes: agentsBytes,
    docs_agents_bytes: sumBytes(docsAgents),
    total_orchestration_and_skills_bytes:
      Buffer.byteLength(loopxFlow, 'utf8')
      + sumBytes(libFiles)
      + sumBytes(scriptFiles)
      + sumBytes(skillScripts)
      + sumBytes(skillProse)
      + agentsBytes
      + sumBytes(docsAgents),
  };
}

function median(nums) {
  const s = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function measureCliSpawns() {
  const tmpBase = process.env.LOOPX_TMP_DIR || path.join(ROOT, '.loopx/tmp');
  fs.mkdirSync(tmpBase, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(tmpBase, 'loopx-bench-'));
  const countFile = path.join(tmpDir, 'node-spawns.log');
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const realNode = process.execPath;
  const wrapperPath = path.join(binDir, 'node');
  fs.writeFileSync(
    wrapperPath,
    `#!/usr/bin/env bash\necho 1 >> "${countFile}"\nexec "${realNode}" "$@"\n`,
    { mode: 0o755 },
  );

  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  const commands = [
    ['--help'],
    ['status'],
    ['doctor'],
  ];

  const runs = [];
  let cliFailures = 0;
  for (let i = 0; i < 3; i += 1) {
    fs.writeFileSync(countFile, '');
    const t0 = Date.now();
    for (const args of commands) {
      const r = spawnSync(path.join(ROOT, 'bin/loopx-flow'), args, { cwd: ROOT, env, stdio: 'ignore' });
      if (r.status !== 0) cliFailures += 1;
    }
    const elapsed = Date.now() - t0;
    const spawns = fs.readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length;
    runs.push({ elapsed_ms: elapsed, node_spawns: spawns });
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  return {
    cli_sample_median_ms: Math.round(median(runs.map((r) => r.elapsed_ms))),
    cli_sample_node_spawns: runs[0].node_spawns,
    cli_sample_failures: cliFailures,
  };
}

function measureTestSuite() {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['scripts/run-unit-tests.mjs'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  return {
    unit_test_ms: Date.now() - t0,
    unit_test_exit: r.status,
  };
}

function collect() {
  const inv = collectInventory();
  const cli = measureCliSpawns();
  const tests = measureTestSuite();
  return { timestamp: new Date().toISOString(), ...inv, ...cli, ...tests };
}

const mode = process.argv.includes('--compare') ? 'compare' : 'save';
const current = collect();

if (mode === 'save') {
  fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(current, null, 2) + '\n');
  console.log('Saved baseline metrics to', path.relative(ROOT, BASELINE_FILE));
  console.log(JSON.stringify(current, null, 2));
} else {
  if (!fs.existsSync(BASELINE_FILE)) {
    console.error('Baseline file missing:', BASELINE_FILE);
    process.exit(1);
  }
  const base = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const keys = [
    'loopx_flow_bytes',
    'loopx_flow_lines',
    'inline_node_spawns',
    'lib_bytes',
    'lib_cli_lines',
    'shell_workflow_lines',
    'total_prod_lines',
    'skills_prose_bytes',
    'agents_md_bytes',
    'docs_agents_bytes',
    'total_orchestration_and_skills_bytes',
    'cli_sample_median_ms',
    'cli_sample_node_spawns',
    'unit_test_ms',
  ];
  console.log('| Metric | Baseline | Current | Delta |');
  console.log('|---|---:|---:|---:|');
  for (const k of keys) {
    const b = Number(base[k] || 0);
    const c = Number(current[k] || 0);
    const pct = b > 0 ? `${(((c - b) / b) * 100).toFixed(1)}%` : 'n/a';
    console.log(`| ${k} | ${b} | ${c} | ${c - b} (${pct}) |`);
  }
}

// ADR-0035 D1：任一子进程非 0 必须让计时/门禁脚本整体非 0，禁止静默吞错。
if (current.unit_test_exit !== 0 || current.cli_sample_failures > 0) {
  console.error(`[✗] 子进程失败: unit_test_exit=${current.unit_test_exit} cli_failures=${current.cli_sample_failures}`);
  process.exit(1);
}
