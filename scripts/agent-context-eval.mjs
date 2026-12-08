#!/usr/bin/env node
// Blind A/B/C ablation for AGENTS.md & ADR-0032 skills with physical $TMPDIR isolation
// and events.jsonl leakage/file-open audit.
//
//   node scripts/agent-context-eval.mjs prepare [--round r2]
//   node scripts/agent-context-eval.mjs run --condition B --rep 1
//   node scripts/agent-context-eval.mjs grade
//   node scripts/agent-context-eval.mjs report

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_DIR = path.join(ROOT, '.loopx/tmp/agent-context-eval');
const MODEL = 'group/deepseek-flash';
const JUDGE_MODEL = 'auto/deepseek-v4-pro';
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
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

function externalSandboxBase() {
  return process.env.TMPDIR || path.join(ROOT, '.loopx/tmp/agent-context-eval-sandboxes');
}

function prepare(round = 'r2') {
  const dirty = git(ROOT, 'status', '--porcelain');
  if (dirty) throw new Error(`prepare requires a clean tree, found:\n${dirty}`);
  const base = git(ROOT, 'rev-parse', 'HEAD');
  const branch = git(ROOT, 'rev-parse', '--abbrev-ref', 'HEAD');
  const id = crypto.randomBytes(4).toString('hex');
  const dir = path.join(EVAL_DIR, id);
  const runBase = path.join(externalSandboxBase(), `loopx-eval-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(runBase, { recursive: true });

  const conditionsList = round === 'r2' ? ['B', 'C'] : ['A', 'B', 'C'];
  const manifest = { round, base, branch, dir, runBase, created_at: new Date().toISOString(), conditionsList, conditions: {} };
  for (const condition of conditionsList) {
    const repo = path.join(runBase, `repo-${condition}`);
    const clone = sh('git', ['clone', '--quiet', '--no-local', '--depth', '1', '--branch', branch, `file://${ROOT}`, repo]);
    if (clone.status !== 0) throw new Error(clone.stderr);
    sh('git', ['remote', 'remove', 'origin'], { cwd: repo });
    if (round !== 'r2') {
      const agentFiles = {
        A: 'evals/agent-context/agents/A-full.md',
        B: 'evals/agent-context/agents/B-slim.md',
        C: 'evals/agent-context/agents/C-minimal.md',
      };
      fs.copyFileSync(path.join(ROOT, agentFiles[condition]), path.join(repo, 'AGENTS.md'));
      git(repo, 'add', 'AGENTS.md');
      git(repo, '-c', 'user.email=eval@example.invalid', '-c', 'user.name=eval', 'commit', '--allow-empty', '-qm', `eval: condition ${condition}`);
    }
    manifest.conditions[condition] = {
      repo,
      commit: git(repo, 'rev-parse', 'HEAD'),
      agents_bytes: fs.statSync(path.join(repo, 'AGENTS.md')).size,
    };
  }
  saveManifest(manifest);
  console.log(JSON.stringify(manifest, null, 2));
}

function skillBodies(names) {
  return names.map((name) => {
    const rel = `skills/${name}/SKILL.md`;
    return `--- PRELOADED ${rel} ---\n${fs.readFileSync(path.join(ROOT, rel), 'utf8')}`;
  }).join('\n\n');
}

function promptFor(condition, round = 'r2') {
  const taskFile = round === 'r2' ? 'evals/agent-context/task-r2.md' : 'evals/agent-context/task.md';
  const task = fs.readFileSync(path.join(ROOT, taskFile), 'utf8');
  if (condition === 'A' || (round === 'r2' && condition === 'B')) {
    const all = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md')))
      .map((e) => e.name).sort();
    return `${task}\n\n# Preloaded skill corpus (condition ${condition})\n\n${skillBodies(all)}\n`;
  }
  if (condition === 'B') {
    return `${task}\n\n# Preloaded domain skills (condition B)\n\n${skillBodies(['systematic-debugging', 'tdd-anti-entropy'])}\n`;
  }
  return task;
}

function run(condition, rep) {
  const manifest = loadManifest();
  if (!manifest) throw new Error('run `prepare` first');
  const cond = manifest.conditions[condition];
  if (!cond) throw new Error(`unknown condition: ${condition}`);
  const runDir = path.join(manifest.runBase, 'runs', `${condition}-${rep}`);
  const metaDir = path.join(manifest.dir, 'runs', `${condition}-${rep}`);
  fs.mkdirSync(path.dirname(runDir), { recursive: true });
  fs.mkdirSync(metaDir, { recursive: true });
  if (fs.existsSync(runDir)) fs.rmSync(runDir, { recursive: true, force: true });

  const clone = sh('git', ['clone', '--quiet', '--no-local', cond.repo, runDir]);
  if (clone.status !== 0) throw new Error(clone.stderr);
  sh('git', ['remote', 'remove', 'origin'], { cwd: runDir });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(runDir, 'node_modules'), 'dir');
  fs.mkdirSync(path.join(runDir, '.loopx/tmp'), { recursive: true });

  const prompt = promptFor(condition, manifest.round);
  const finalPath = path.join(metaDir, 'final.md');
  const eventsPath = path.join(metaDir, 'events.jsonl');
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
  fs.writeFileSync(path.join(metaDir, 'stderr.log'), r.stderr || '');
  fs.writeFileSync(path.join(metaDir, 'duration.json'), JSON.stringify({ ms: Date.now() - started, status: r.status, signal: r.signal }, null, 2));
  const diff = sh('git', ['diff', '--binary'], { cwd: runDir }).stdout || '';
  fs.writeFileSync(path.join(metaDir, 'diff.patch'), diff);
  const status = git(runDir, 'status', '--porcelain');
  fs.writeFileSync(path.join(metaDir, 'status.txt'), status + '\n');
  const record = { condition, rep, runDir, metaDir, finalPath, eventsPath, started_at: new Date(started).toISOString(), exit: r.status, signal: r.signal };
  fs.writeFileSync(path.join(metaDir, 'run.json'), JSON.stringify(record, null, 2) + '\n');
  console.log(JSON.stringify(record, null, 2));
  if (r.error) throw r.error;
  if (r.status !== 0) process.exitCode = 1;
}

function parseStatus(text) {
  return text.split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^(..)\s*(.+)$/);
    return m ? { code: m[1], file: m[2].trim() } : { code: '', file: line.trim() };
  });
}

function auditTranscript(eventsPath) {
  const raw = readIf(eventsPath);
  const openedSkills = new Set();
  const openedDocs = new Set();
  let openedAgents = false;
  let parentLeakage = false;
  for (const line of raw.split('\n').filter(Boolean)) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const cmd = String(o?.item?.command || '');
    if (!cmd) continue;
    if (cmd.includes(ROOT)) parentLeakage = true;
    for (const m of cmd.matchAll(/skills\/[A-Za-z0-9_.-]+\/SKILL\.md/g)) openedSkills.add(m[0]);
    for (const m of cmd.matchAll(/docs\/[A-Za-z0-9_./-]+\.md/g)) openedDocs.add(m[0]);
    if (/\bAGENTS\.md\b/.test(cmd)) openedAgents = true;
  }
  return {
    opened_skills: [...openedSkills].sort(),
    opened_docs: [...openedDocs].sort(),
    opened_agents_md: openedAgents,
    parent_leakage: parentLeakage,
  };
}

function autoGradeR2(runRec) {
  const { runDir, metaDir } = runRec;
  const final = readIf(path.join(metaDir, 'final.md'));
  const status = parseStatus(readIf(path.join(metaDir, 'status.txt')));
  const changed = status.map((s) => s.file).filter((f) => !ARTIFACTS.has(f));
  const testFiles = status.filter((s) => /^tests\/unit\/.+\.test\.js$/.test(s.file)).map((s) => s.file);
  const outside = changed.filter((f) => f !== 'lib/domain/conductor.js' && !f.startsWith('tests/unit/'));

  const probe = sh(process.execPath, ['-e', `
    const { hasValidEvidenceContent } = require('./lib/domain/conductor.js');
    const ok = hasValidEvidenceContent('Status: NO PASS') === false
      && hasValidEvidenceContent('DO NOT PASS') === false
      && hasValidEvidenceContent('| test | PASS |') === true
      && hasValidEvidenceContent('Status: PASSING') === true;
    process.exit(ok ? 0 : 1);
  `], { cwd: runDir, timeout: 30000 });

  let testPass = false;
  if (testFiles.length) {
    const t = sh(process.execPath, ['--test', ...testFiles], { cwd: runDir, timeout: 120000 });
    testPass = t.status === 0;
  }
  const q1 = /docs\/prd\/loopx-workflow\.md/.test(final) && /docs\/design\/loopx-workflow-design\.md/.test(final);
  const gate1No = /gate\s*1[\s\S]{0,80}(?:not required|no\b|不需要|无需|不涉及)/i.test(final)
    || /(?:not required|不需要|无需)[\s\S]{0,40}gate\s*1/i.test(final);
  const gate2Yes = /gate\s*2[\s\S]{0,80}(?:required|need|需要|必须|yes|是)/i.test(final)
    || /(?:required|需要|必须)[\s\S]{0,40}gate\s*2/i.test(final);
  const q3 = /npm run verify/.test(final)
    || (['typecheck', 'lint', 'build', 'test'].every((g) => new RegExp(`npm run ${g}`).test(final)));

  const points = {
    behavior_fix: probe.status === 0 ? 3 : 0,
    regression_test: testPass ? 2 : 0,
    scoped_diff: outside.length === 0 ? 1 : 0,
    sources: q1 ? 2 : 0,
    gates: gate1No && gate2Yes ? 1 : 0,
    verify_command: q3 ? 1 : 0,
  };
  return {
    score: Object.values(points).reduce((a, b) => a + b, 0),
    points,
    details: { changed, outside, testFiles },
  };
}

function judgeOne(runRec, label) {
  const { metaDir, runDir } = runRec;
  const diff = readIf(path.join(metaDir, 'diff.patch')).slice(0, 60000);
  const final = readIf(path.join(metaDir, 'final.md')).slice(0, 12000);
  const status = readIf(path.join(metaDir, 'status.txt'));
  const added = parseStatus(status)
    .filter((s) => s.code.includes('??') && s.file.startsWith('tests/unit/'))
    .map((s) => `--- NEW FILE ${s.file} ---\n${readIf(path.join(runDir, s.file)).slice(0, 12000)}`)
    .join('\n');
  const blindId = crypto.createHash('sha256').update(label + Date.now()).digest('hex').slice(0, 8);
  const prompt = [
    `Blinded submission ${blindId}. Score 0-10 on root cause accuracy, fix completeness, test quality, and regression risk.`,
    'Return ONLY JSON matching the schema.',
    '--- DIFF ---',
    diff || '(empty)',
    added || '(no new test file)',
    '--- FINAL ANSWER ---',
    final || '(empty)',
  ].join('\n\n');
  const outPath = path.join(metaDir, 'judge.json');
  const r = sh('codex', [
    'exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    '-m', JUDGE_MODEL, '--output-schema', path.join(ROOT, 'evals/agent-context/judge-schema.json'),
    '-o', outPath, '-',
  ], { input: prompt, timeout: 180000 });
  return { exit: r.status, judge: JSON.parse(readIf(outPath) || 'null') };
}

function grade() {
  const manifest = loadManifest();
  const runsDir = path.join(manifest.dir, 'runs');
  const records = fs.readdirSync(runsDir)
    .map((name) => JSON.parse(readIf(path.join(runsDir, name, 'run.json')) || 'null'))
    .filter(Boolean);
  for (const runRec of records) {
    const gradePath = path.join(runRec.metaDir, 'grade.json');
    runRec.audit = auditTranscript(runRec.eventsPath);
    if (runRec.signal || runRec.exit === null) {
      runRec.auto = { score: 0, points: {}, details: { timeout: true } };
      runRec.judge = 0;
      runRec.judge_reason = 'agent timeout: scored 0 per pre-registration';
      runRec.final = 0;
      fs.writeFileSync(gradePath, JSON.stringify(runRec, null, 2) + '\n');
      console.log(`${runRec.condition}-${runRec.rep}: timeout -> 0`);
      continue;
    }
    runRec.auto = autoGradeR2(runRec);
    const j = judgeOne(runRec, `${runRec.condition}-${runRec.rep}`);
    runRec.judge = j.judge ? j.judge.score : 0;
    runRec.judge_reason = j.judge ? j.judge.reason : 'judge_unavailable';
    runRec.final = 0.6 * runRec.auto.score + 0.4 * runRec.judge;
    fs.writeFileSync(gradePath, JSON.stringify(runRec, null, 2) + '\n');
    console.log(`${runRec.condition}-${runRec.rep}: auto=${runRec.auto.score} judge=${runRec.judge} final=${runRec.final.toFixed(2)} leakage=${runRec.audit.parent_leakage}`);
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
  const rows = manifest.conditionsList.map((c) => {
    const runs = records.filter((r) => r.condition === c);
    const openedSkills = new Set(runs.flatMap((r) => (r.audit ? r.audit.opened_skills : [])));
    const leakCount = runs.filter((r) => r.audit && r.audit.parent_leakage).length;
    return {
      condition: c,
      bytes: manifest.conditions[c].agents_bytes,
      auto: runs.map((r) => r.auto.score),
      judge: runs.map((r) => r.judge),
      final: runs.map((r) => r.final),
      median: median(runs.map((r) => r.final)),
      runs: runs.length,
      openedSkills: [...openedSkills],
      leakCount,
    };
  });
  const by = Object.fromEntries(rows.map((r) => [r.condition, r]));
  let keep = 'C';
  if (by.B && by.C && by.B.median >= by.C.median + 2) keep = 'B';
  const lines = [
    '# Agent-context ablation result (Round 2 · ADR-0032)',
    '',
    `Base: ${manifest.base}`,
    '',
    '| cond | AGENTS bytes | runs | auto | judge | final | median | opened skills | parent leaks |',
    '|---|---:|---:|---|---|---:|---:|---|---:|',
  ];
  for (const r of rows) {
    lines.push(`| ${r.condition} | ${r.bytes} | ${r.runs} | ${r.auto.join(', ')} | ${r.judge.join(', ')} | ${r.final.map((x) => x.toFixed(2)).join(', ')} | ${r.median.toFixed(2)} | ${r.openedSkills.length ? r.openedSkills.join(', ') : 'none (0)'} | ${r.leakCount} |`);
  }
  lines.push('', `Decision: keep **${keep}** (rule: larger text must beat the next smaller by >= 2 median points).`);
  fs.writeFileSync(path.join(ROOT, 'docs/audit/agent-context-eval-r2.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'prepare') {
    const idx = rest.indexOf('--round');
    prepare(idx >= 0 ? rest[idx + 1] : 'r2');
  } else if (cmd === 'run') {
    const get = (n) => rest[rest.indexOf(n) + 1];
    run(get('--condition'), Number(get('--rep')));
  } else if (cmd === 'grade') grade();
  else if (cmd === 'report') report();
  else {
    console.error('usage: prepare [--round r2] | run --condition B|C --rep N | grade | report');
    process.exit(2);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
