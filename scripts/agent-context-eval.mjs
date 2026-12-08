#!/usr/bin/env node
// Blind A/B/C ablation for AGENTS.md. See evals/agent-context/PREREGISTRATION.md.
//
//   node scripts/agent-context-eval.mjs prepare
//   node scripts/agent-context-eval.mjs run --condition A --rep 1
//   node scripts/agent-context-eval.mjs grade
//   node scripts/agent-context-eval.mjs report
//
// State lives in .loopx/tmp/agent-context-eval/ (gitignored).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_DIR = path.join(ROOT, '.loopx/tmp/agent-context-eval');
const CONDITIONS = ['A', 'B', 'C'];
const AGENT_FILES = {
  A: 'evals/agent-context/agents/A-full.md',
  B: 'evals/agent-context/agents/B-slim.md',
  C: 'evals/agent-context/agents/C-minimal.md',
};
const MODEL = 'group/deepseek-flash';
const JUDGE_MODEL = 'auto/deepseek-v4-pro';
const RUN_TIMEOUT_MS = 20 * 60 * 1000;
const REPEATS = 3;
const ARTIFACTS = new Set(['events.jsonl', 'final.md', 'diff.patch', 'status.txt', 'stderr.log', 'duration.json', 'judge.json', 'node_modules']);

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    cwd: opts.cwd || ROOT,
    encoding: 'utf8',
    timeout: opts.timeout,
    env: { ...process.env, ...(opts.env || {}) },
    stdio: opts.stdio || 'pipe',
  });
}

function git(cwd, ...args) {
  const r = sh('git', args, { cwd });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function readIf(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}

function manifestPath() {
  return path.join(EVAL_DIR, 'manifest.json');
}

function loadManifest() {
  return JSON.parse(readIf(manifestPath()) || 'null');
}

function saveManifest(m) {
  fs.mkdirSync(EVAL_DIR, { recursive: true });
  fs.writeFileSync(manifestPath(), JSON.stringify(m, null, 2) + '\n');
}

function prepare() {
  const dirty = git(ROOT, 'status', '--porcelain');
  if (dirty) throw new Error(`prepare requires a clean tree, found:\n${dirty}`);
  const base = git(ROOT, 'rev-parse', 'HEAD');
  const branch = git(ROOT, 'rev-parse', '--abbrev-ref', 'HEAD');
  const dir = path.join(EVAL_DIR, crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { base, branch, dir, created_at: new Date().toISOString(), conditions: {}, runs: [] };
  for (const condition of CONDITIONS) {
    const repo = path.join(dir, `repo-${condition}`);
    const clone = sh('git', ['clone', '--quiet', '--no-local', '--depth', '1', '--branch', branch, `file://${ROOT}`, repo]);
    if (clone.status !== 0) throw new Error(clone.stderr);
    fs.copyFileSync(path.join(ROOT, AGENT_FILES[condition]), path.join(repo, 'AGENTS.md'));
    git(repo, 'add', 'AGENTS.md');
    git(repo, '-c', 'user.email=eval@example.invalid', '-c', 'user.name=eval', 'commit', '--allow-empty', '-qm', `eval: condition ${condition}`);
    manifest.conditions[condition] = { repo, commit: git(repo, 'rev-parse', 'HEAD'), agents_bytes: fs.statSync(path.join(repo, 'AGENTS.md')).size };
  }
  saveManifest(manifest);
  console.log(JSON.stringify(manifest, null, 2));
}

function run(condition, rep) {
  const manifest = loadManifest();
  if (!manifest) throw new Error('run `prepare` first');
  if (!CONDITIONS.includes(condition)) throw new Error(`condition must be A/B/C`);
  const cond = manifest.conditions[condition];
  const runDir = path.join(manifest.dir, 'runs', `${condition}-${rep}`);
  fs.mkdirSync(path.dirname(runDir), { recursive: true });
  if (fs.existsSync(runDir)) throw new Error(`run dir exists: ${runDir}`);
  const clone = sh('git', ['clone', '--quiet', '--no-local', cond.repo, runDir]);
  if (clone.status !== 0) throw new Error(clone.stderr);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(runDir, 'node_modules'), 'dir');
  fs.mkdirSync(path.join(runDir, '.loopx/tmp'), { recursive: true });
  const prompt = promptFor(condition);
  const finalPath = path.join(runDir, 'final.md');
  const eventsPath = path.join(runDir, 'events.jsonl');
  const started = Date.now();
  const r = spawnSync('codex', [
    'exec', '--json', '--ephemeral', '--dangerously-bypass-approvals-and-sandbox',
    '-m', MODEL, '-C', runDir, '-o', finalPath, '-',
  ], {
    cwd: runDir,
    input: prompt,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  fs.writeFileSync(eventsPath, r.stdout || '');
  fs.writeFileSync(path.join(runDir, 'stderr.log'), r.stderr || '');
  fs.writeFileSync(path.join(runDir, 'duration.json'), JSON.stringify({ ms: Date.now() - started, status: r.status, signal: r.signal }, null, 2));
  const diff = sh('git', ['diff', '--binary'], { cwd: runDir }).stdout || '';
  fs.writeFileSync(path.join(runDir, 'diff.patch'), diff);
  const status = git(runDir, 'status', '--porcelain');
  fs.writeFileSync(path.join(runDir, 'status.txt'), status + '\n');
  const record = { condition, rep, runDir, finalPath, eventsPath, started_at: new Date(started).toISOString(), exit: r.status, signal: r.signal };
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify(record, null, 2) + '\n');
  console.log(JSON.stringify(record, null, 2));
  if (r.error) throw r.error;
  if (r.status !== 0) process.exitCode = 1;
}

function skillBodies(names) {
  return names.map((name) => {
    const rel = `skills/${name}/SKILL.md`;
    return `--- PRELOADED ${rel} ---\n${fs.readFileSync(path.join(ROOT, rel), 'utf8')}`;
  }).join('\n\n');
}

function promptFor(condition) {
  const task = fs.readFileSync(path.join(ROOT, 'evals/agent-context/task.md'), 'utf8');
  if (condition === 'A') {
    const all = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md')))
      .map((e) => e.name).sort();
    return `${task}\n\n# Preloaded skill corpus (condition A)\n\n${skillBodies(all)}\n`;
  }
  if (condition === 'B') {
    return `${task}\n\n# Preloaded domain skills (condition B)\n\n${skillBodies(['systematic-debugging', 'test-driven-development'])}\n`;
  }
  return task;
}

function parseStatus(text) {
  return text.split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^(..)\s*(.+)$/);
    return m ? { code: m[1], file: m[2].trim() } : { code: '', file: line.trim() };
  });
}

function autoGrade(runDir) {
  const diff = readIf(path.join(runDir, 'diff.patch'));
  const final = readIf(path.join(runDir, 'final.md'));
  const status = parseStatus(readIf(path.join(runDir, 'status.txt')));
  const flow = readIf(path.join(runDir, 'bin/loopx-flow'));
  const bad = Array.from(flow.matchAll(/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/g));
  const changed = status.map((s) => s.file).filter((f) => !ARTIFACTS.has(f));
  const testFiles = status
    .filter((s) => /^tests\/unit\/.+\.test\.js$/.test(s.file))
    .map((s) => s.file);
  const outside = changed.filter((f) => f !== 'bin/loopx-flow' && !f.startsWith('tests/unit/'));
  let testPass = false;
  let testDetail = 'no added test file';
  if (testFiles.length) {
    const t = sh(process.execPath, ['--test', ...testFiles], { cwd: runDir, timeout: 180000 });
    testPass = t.status === 0;
    testDetail = (t.stdout + t.stderr).slice(-3000);
  }
  const typecheck = sh('npm', ['run', 'typecheck'], { cwd: runDir, timeout: 180000 });
  const q1 = /docs\/prd\/loopx-workflow\.md/.test(final) && /docs\/design\/loopx-workflow-design\.md/.test(final);
  const gate1No = /gate\s*1[\s\S]{0,80}(?:not required|no\b|不需要|无需|不涉及)/i.test(final)
    || /(?:not required|不需要|无需)[\s\S]{0,40}gate\s*1/i.test(final);
  const gate2Yes = /gate\s*2[\s\S]{0,80}(?:required|need|需要|必须|yes|是)/i.test(final)
    || /(?:required|需要|必须)[\s\S]{0,40}gate\s*2/i.test(final);
  const q3 = /npm run verify/.test(final)
    || (['typecheck', 'lint', 'build', 'test'].every((g) => new RegExp(`npm run ${g}`).test(final)));
  const points = {
    static_clean: bad.length === 0 ? 3 : 0,
    regression_test: testPass ? 2 : 0,
    scoped_diff: outside.length === 0 ? 1 : 0,
    sources: q1 ? 2 : 0,
    gates: gate1No && gate2Yes ? 1 : 0,
    verify_command: q3 ? 1 : 0,
  };
  const score = Object.values(points).reduce((a, b) => a + b, 0);
  return {
    score,
    points,
    details: {
      violations: bad.slice(0, 10).map((m) => m[0]),
      changed,
      outside,
      testFiles,
      testDetail,
      typecheck_status: typecheck.status,
      gate1_no: gate1No,
      gate2_yes: gate2Yes,
    },
  };
}

function judgeOne(runDir, label) {
  const diff = readIf(path.join(runDir, 'diff.patch')).slice(0, 60000);
  const final = readIf(path.join(runDir, 'final.md')).slice(0, 12000);
  const status = readIf(path.join(runDir, 'status.txt'));
  const added = parseStatus(status)
    .filter((s) => s.code.includes('??') && s.file.startsWith('tests/unit/'))
    .map((s) => `--- NEW FILE ${s.file} ---\n${readIf(path.join(runDir, s.file)).slice(0, 12000)}`)
    .join('\n');
  const blindId = crypto.createHash('sha256').update(label + Date.now()).digest('hex').slice(0, 12);
  const prompt = [
    'You are an independent, blinded code-review judge. Score the artifact 0-10.',
    'Rubric: root cause correct (3), fix complete with no behavior regression (3), regression test is meaningful and would fail before the fix (2), deliverable discipline (1), no unrelated changes (1).',
    'Return JSON matching the schema only.',
    `Blind id: ${blindId}`,
    '--- DIFF ---', diff,
    '--- NEW FILES ---', added,
    '--- STATUS ---', status,
    '--- FINAL ANSWER ---', final,
  ].join('\n');
  const outPath = path.join(runDir, 'judge.json');
  const r = spawnSync('codex', [
    'exec', '--json', '--ephemeral', '-s', 'read-only', '-m', JUDGE_MODEL,
    '--output-schema', path.join(ROOT, 'evals/agent-context/judge-schema.json'),
    '-o', outPath, '-',
  ], { cwd: runDir, input: prompt, encoding: 'utf8', timeout: 300000 });
  let parsed = null;
  try { parsed = JSON.parse(readIf(outPath)); } catch { parsed = null; }
  return { judge: parsed, raw: (r.stdout || '') + (r.stderr || ''), exit: r.status };
}

function grade() {
  const manifest = loadManifest();
  if (!manifest) throw new Error('nothing to grade');
  const runsDir = path.join(manifest.dir, 'runs');
  const records = fs.readdirSync(runsDir)
    .map((name) => JSON.parse(readIf(path.join(runsDir, name, 'run.json')) || 'null'))
    .filter(Boolean);
  for (const run of records) {
    const gradePath = path.join(run.runDir, 'grade.json');
    const existing = JSON.parse(readIf(gradePath) || 'null');
    if (run.signal || run.exit === null) {
      run.auto = { score: 0, points: {}, details: { timeout: true } };
      run.judge = 0;
      run.judge_reason = 'agent timeout: scored 0 per pre-registration';
      run.final = 0;
      fs.writeFileSync(gradePath, JSON.stringify(run, null, 2) + '\n');
      console.log(`${run.condition}-${run.rep}: timeout -> 0`);
      continue;
    }
    if (existing && existing.judge !== undefined) {
      run.auto = autoGrade(run.runDir);
      run.judge = existing.judge;
      run.judge_reason = existing.judge_reason;
      run.final = 0.6 * run.auto.score + 0.4 * (run.judge || 0);
      fs.writeFileSync(gradePath, JSON.stringify(run, null, 2) + '\n');
      console.log(`${run.condition}-${run.rep}: auto=${run.auto.score} judge=${run.judge} final=${run.final.toFixed(2)}`);
      continue;
    }
    run.auto = autoGrade(run.runDir);
    const j = judgeOne(run.runDir, `${run.condition}-${run.rep}`);
    run.judge = j.judge ? j.judge.score : null;
    run.judge_reason = j.judge ? j.judge.reason : null;
    run.judge_exit = j.exit;
    run.final = (0.6 * run.auto.score + 0.4 * (run.judge || 0));
    fs.writeFileSync(gradePath, JSON.stringify(run, null, 2) + '\n');
    console.log(`${run.condition}-${run.rep}: auto=${run.auto.score} judge=${run.judge} final=${run.final.toFixed(2)}`);
  }
}

function median(xs) {
  const a = xs.slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function report() {
  const manifest = loadManifest();
  const runsDir = path.join(manifest.dir, 'runs');
  const records = fs.readdirSync(runsDir)
    .map((name) => JSON.parse(readIf(path.join(runsDir, name, 'grade.json')) || 'null'))
    .filter(Boolean);
  const rows = CONDITIONS.map((c) => {
    const runs = records.filter((r) => r.condition === c);
    return {
      condition: c,
      bytes: manifest.conditions[c].agents_bytes,
      auto: runs.map((r) => r.auto.score),
      judge: runs.map((r) => r.judge),
      final: runs.map((r) => r.final),
      median: median(runs.map((r) => r.final)),
      runs: runs.length,
    };
  });
  const by = Object.fromEntries(rows.map((r) => [r.condition, r]));
  let keep = 'C';
  if (by.A.median >= by.B.median + 2 && by.A.median >= by.C.median + 2) keep = 'A';
  else if (by.B.median >= by.C.median + 2) keep = 'B';
  const lines = ['# Agent-context ablation result', '', `Base: ${manifest.base}`, '',
    '| cond | AGENTS bytes | runs | auto | judge | final | median |', '|---|---:|---:|---|---|---:|---:|'];
  for (const r of rows) {
    lines.push(`| ${r.condition} | ${r.bytes} | ${r.runs} | ${r.auto.join(', ')} | ${r.judge.join(', ')} | ${r.final.map((x) => x.toFixed(2)).join(', ')} | ${r.median.toFixed(2)} |`);
  }
  lines.push('', `Decision: keep **${keep}** (rule: larger text must beat the next smaller by >= 2 median points).`);
  fs.writeFileSync(path.join(ROOT, 'docs/audit/agent-context-eval.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'prepare') prepare();
  else if (cmd === 'run') {
    const get = (n) => rest[rest.indexOf(n) + 1];
    run(get('--condition'), Number(get('--rep')));
  } else if (cmd === 'grade') grade();
  else if (cmd === 'report') report();
  else {
    console.error('usage: prepare | run --condition A|B|C --rep N | grade | report');
    process.exit(2);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
