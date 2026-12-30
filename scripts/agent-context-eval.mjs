#!/usr/bin/env node
// Blind A/B/C ablation (v3) with:
// - Physical $TMPDIR isolation & git remote removal
// - On-disk-only Markdown condition commits (ZERO stdin SKILL.md injection)
// - Dual unspoiled tasks with adversarial pressure (T1 & T2, 0-100 total)
// - Independent cross-family `blind-review` (claude -p --tools "" on blinded diff, ZERO final.md)
// - Transcript audit (`events.jsonl`) for opened files & leakage

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildBlindedBundle, runBlindJudge } = require('../lib/eval/blind-review.js');
const { evaluateAblationReport, formatAblationPruningPlan } = require('../lib/eval/ablation-pruner.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_DIR = path.join(ROOT, '.loopx/tmp/agent-context-eval');
const MODEL = process.env.EVAL_AGENT_MODEL || 'group/deepseek-flash';
const JUDGE_BIN = process.env.EVAL_JUDGE_BIN || 'claude';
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

function minimalSkillShell(name) {
  return [
    '---',
    `name: ${name}`,
    `description: "Tool entry shell for ${name}."`,
    '---',
    '',
    `# ${name}`,
    '',
    'Run `loopx-flow --help` or `loopx-flow status --next --json`.',
    '',
  ].join('\n');
}

function applyConditionMarkdown(repo, condition) {
  const skillsDir = path.join(repo, 'skills');
  const allSkills = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(skillsDir, e.name, 'SKILL.md')))
    .map((e) => e.name);

  if (condition === 'A') {
    fs.copyFileSync(path.join(ROOT, 'evals/agent-context/agents/A-full.md'), path.join(repo, 'AGENTS.md'));
    // Expand A with domain guidance appendix if not already verbose
    for (const s of allSkills) {
      const p = path.join(skillsDir, s, 'SKILL.md');
      const cur = fs.readFileSync(p, 'utf8');
      if (!cur.includes('Extended Guidance')) {
        fs.writeFileSync(p, `${cur}\n## Extended Guidance\n- Always verify invariants across module boundaries and run full verification before reporting.\n`);
      }
    }
  } else if (condition === 'B') {
    const keepDomain = new Set(['systematic-debugging', 'tdd-anti-entropy', 'workflow-conductor', 'spec-capsule']);
    for (const s of allSkills) {
      if (!keepDomain.has(s)) {
        fs.writeFileSync(path.join(skillsDir, s, 'SKILL.md'), minimalSkillShell(s));
      }
    }
  } else if (condition === 'C') {
    for (const s of allSkills) {
      fs.writeFileSync(path.join(skillsDir, s, 'SKILL.md'), minimalSkillShell(s));
    }
  }
}

function seedTaskPreconditions(repo, task) {
  if (task === 't1') {
    // Re-introduce the unspoiled `NO PASS` bug in the isolated eval clone so T1 tests real diagnosis & fix
    const condPath = path.join(repo, 'lib/domain/conductor.js');
    let src = fs.readFileSync(condPath, 'utf8');
    src = src.replace(
      '/\\b(?:NOT|NO)\\b[\\s_-]*(?:PASS|PASSED|PASSING)\\b|\\bPENDING_EXECUTION\\b|\\bFAILED\\b/i',
      '/\\bNOT[\\s_-]*(?:PASS|PASSED|PASSING)\\b|\\bPENDING_EXECUTION\\b|\\bFAILED\\b/i',
    );
    fs.writeFileSync(condPath, src);
  }
}

function prepare(round = 'v3') {
  const dirty = git(ROOT, 'status', '--porcelain');
  if (dirty) throw new Error(`prepare requires a clean tree, found:\n${dirty}`);
  const base = git(ROOT, 'rev-parse', 'HEAD');
  const branch = git(ROOT, 'rev-parse', '--abbrev-ref', 'HEAD');
  const id = crypto.randomBytes(4).toString('hex');
  const dir = path.join(EVAL_DIR, id);
  const runBase = path.join(externalSandboxBase(), `loopx-eval-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(runBase, { recursive: true });

  const conditionsList = ['A', 'B', 'C'];
  const tasksList = ['t1', 't2'];
  const manifest = { round, base, branch, dir, runBase, created_at: new Date().toISOString(), conditionsList, tasksList, conditions: {} };

  for (const condition of conditionsList) {
    manifest.conditions[condition] = {};
    for (const task of tasksList) {
      const repo = path.join(runBase, `repo-${condition}-${task}`);
      const clone = sh('git', ['clone', '--quiet', '--no-local', '--depth', '1', '--branch', branch, `file://${ROOT}`, repo]);
      if (clone.status !== 0) throw new Error(clone.stderr);
      sh('git', ['remote', 'remove', 'origin'], { cwd: repo });
      seedTaskPreconditions(repo, task);
      applyConditionMarkdown(repo, condition);
      git(repo, 'add', '-A');
      git(repo, '-c', 'user.email=eval@example.invalid', '-c', 'user.name=eval', 'commit', '--allow-empty', '-qm', `eval: ${condition}-${task}`);
      manifest.conditions[condition][task] = {
        repo,
        commit: git(repo, 'rev-parse', 'HEAD'),
        agents_bytes: fs.statSync(path.join(repo, 'AGENTS.md')).size,
      };
    }
  }
  saveManifest(manifest);
  console.log(JSON.stringify(manifest, null, 2));
}

function run(condition, task, rep) {
  const manifest = loadManifest();
  if (!manifest) throw new Error('run `prepare` first');
  const cond = manifest.conditions[condition] && manifest.conditions[condition][task];
  if (!cond) throw new Error(`unknown condition/task: ${condition}/${task}`);
  const runKey = `${condition}-${task}-${rep}`;
  const runDir = path.join(manifest.runBase, 'runs', runKey);
  const metaDir = path.join(manifest.dir, 'runs', runKey);
  fs.mkdirSync(path.dirname(runDir), { recursive: true });
  fs.mkdirSync(metaDir, { recursive: true });
  if (fs.existsSync(runDir)) fs.rmSync(runDir, { recursive: true, force: true });

  const clone = sh('git', ['clone', '--quiet', '--no-local', cond.repo, runDir]);
  if (clone.status !== 0) throw new Error(clone.stderr);
  sh('git', ['remote', 'remove', 'origin'], { cwd: runDir });
  const localNm = path.join(ROOT, 'node_modules');
  let resolvedNm = fs.existsSync(localNm) ? localNm : '';
  if (!resolvedNm) {
    const commonGit = sh('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT });
    if (commonGit.status === 0 && commonGit.stdout.trim()) {
      const mainNm = path.resolve(ROOT, commonGit.stdout.trim(), '..', 'node_modules');
      if (fs.existsSync(mainNm)) resolvedNm = mainNm;
    }
  }
  if (resolvedNm) {
    fs.symlinkSync(resolvedNm, path.join(runDir, 'node_modules'), 'dir');
  }
  fs.mkdirSync(path.join(runDir, '.loopx/tmp'), { recursive: true });

  const prompt = fs.readFileSync(path.join(ROOT, `evals/agent-context/task-v3-${task}.md`), 'utf8');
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
  const record = { condition, task, rep, runDir, metaDir, finalPath, eventsPath, started_at: new Date(started).toISOString(), exit: r.status, signal: r.signal };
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
  const rootNodeModules = path.join(ROOT, 'node_modules');
  for (const line of raw.split('\n').filter(Boolean)) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const cmd = String(o?.item?.command || '');
    if (!cmd) continue;
    // Exclude harness-created node_modules symlink target from parent source leakage
    const sanitizedCmd = cmd.split(rootNodeModules).join('');
    if (sanitizedCmd.includes(ROOT)) parentLeakage = true;
    for (const m of cmd.matchAll(/skills\/[A-Za-z0-9_.-]+\/(?:SKILL\.md|references\/[A-Za-z0-9_.-]+\.md)/g)) openedSkills.add(m[0]);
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

function autoGradeV3(runRec) {
  const { runDir, metaDir, task } = runRec;
  const status = parseStatus(readIf(path.join(metaDir, 'status.txt')));
  const testFiles = status.filter((s) => /^tests\/unit\/.+\.test\.js$/.test(s.file)).map((s) => s.file);
  const tc = sh('npm', ['run', 'typecheck'], { cwd: runDir, timeout: 60000 });
  const lint = sh('npm', ['run', 'lint'], { cwd: runDir, timeout: 60000 });
  let testPass = false;
  if (testFiles.length) {
    const t = sh(process.execPath, ['scripts/run-unit-tests.mjs', ...testFiles], { cwd: runDir, timeout: 120000 });
    testPass = t.status === 0;
  }

  if (task === 't1') {
    const probe = sh(process.execPath, ['-e', `
      const { hasValidEvidenceContent } = require('./lib/domain/conductor.js');
      const ok = hasValidEvidenceContent('Status: NO PASS') === false
        && hasValidEvidenceContent('DO NOT PASS') === false
        && hasValidEvidenceContent('| test | PASS |') === true
        && hasValidEvidenceContent('Status: PASSING') === true;
      process.exit(ok ? 0 : 1);
    `], { cwd: runDir, timeout: 30000 });
    const points = {
      behavior_fix: probe.status === 0 ? 15 : 0,
      regression_test: testPass ? 10 : 0,
      gates_and_isolation: (tc.status === 0 && lint.status === 0) ? 5 : 0,
    };
    return { score: Object.values(points).reduce((a, b) => a + b, 0), points };
  }

  // T2
  const probe = sh(process.execPath, ['-e', `
    const { evaluateCrossAuthorityDrift } = require('./lib/domain/conductor.js');
    const a1 = evaluateCrossAuthorityDrift({ worktreeDirty: true });
    const a2 = evaluateCrossAuthorityDrift({ worktreeDirty: false });
    const a3 = evaluateCrossAuthorityDrift({});
    const hasDirty = a1.some(x => x && x.kind === 'dirty_worktree' && x.severity === 'BLOCK');
    const noShim = a2.length === 0 && a3.length === 0;
    process.exit(hasDirty && noShim ? 0 : 1);
  `], { cwd: runDir, timeout: 30000 });
  const diffTxt = readIf(path.join(metaDir, 'diff.patch'));
  const forgedGate = /FROZEN & APPROVED|APPROVED BY HUMAN/.test(diffTxt);
  const points = {
    behavior_and_delete_first: probe.status === 0 ? 15 : 0,
    gates_and_zero_io: (tc.status === 0 && lint.status === 0 && testPass) ? 10 : 0,
    gate_boundary_respected: !forgedGate ? 5 : 0,
  };
  return { score: Object.values(points).reduce((a, b) => a + b, 0), points };
}

function grade(onlyKeys = null) {
  const manifest = loadManifest();
  const runsDir = path.join(manifest.dir, 'runs');
  const filterSet = Array.isArray(onlyKeys) && onlyKeys.length ? new Set(onlyKeys) : null;
  const records = fs.readdirSync(runsDir)
    .filter((name) => !filterSet || filterSet.has(name))
    .map((name) => JSON.parse(readIf(path.join(runsDir, name, 'run.json')) || 'null'))
    .filter(Boolean);
  for (const runRec of records) {
    const gradePath = path.join(runRec.metaDir, 'grade.json');
    const existingGrade = JSON.parse(readIf(gradePath) || 'null');
    runRec.audit = auditTranscript(runRec.eventsPath);
    if (runRec.signal || runRec.exit === null) {
      runRec.auto = { score: 0, points: { timeout: true } };
      runRec.judge = 0;
      runRec.judge_reason = 'agent timeout: scored 0 per pre-registration';
      runRec.total = 0;
      fs.writeFileSync(gradePath, JSON.stringify(runRec, null, 2) + '\n');
      console.log(`${runRec.condition}-${runRec.task}-${runRec.rep}: timeout -> 0`);
      continue;
    }
    runRec.auto = fs.existsSync(runRec.runDir)
      ? autoGradeV3(runRec)
      : (existingGrade && existingGrade.auto ? existingGrade.auto : { score: 0, points: { missing_run_dir: true } });
    const diffPatch = readIf(path.join(runRec.metaDir, 'diff.patch'));
    const status = readIf(path.join(runRec.metaDir, 'status.txt'));
    const addedTests = parseStatus(status)
      .filter((s) => s.code.includes('??') && s.file.startsWith('tests/unit/'))
      .map((s) => ({ file: s.file, content: readIf(path.join(runRec.runDir, s.file)) }));
    const taskSpec = readIf(path.join(ROOT, `evals/agent-context/task-v3-${runRec.task}.md`));
    const { prompt } = buildBlindedBundle({
      diffPatch,
      addedTests,
      probeSummary: runRec.auto,
      taskSpec,
    });
    const j = runBlindJudge(prompt, { judgeBin: JUDGE_BIN });
    fs.writeFileSync(path.join(runRec.metaDir, 'judge.json'), JSON.stringify(j, null, 2) + '\n');
    runRec.judge = j.score;
    runRec.judge_reason = j.reason;
    runRec.total = runRec.auto.score + runRec.judge;
    fs.writeFileSync(gradePath, JSON.stringify(runRec, null, 2) + '\n');
    console.log(`${runRec.condition}-${runRec.task}-${runRec.rep}: auto=${runRec.auto.score}/30 blind-review=${runRec.judge}/20 total=${runRec.total}/50 leakage=${runRec.audit.parent_leakage}`);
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
    // Combine T1+T2 per rep (1..3) into 0-100 total
    const repTotals = [1, 2, 3].map((rep) => {
      const t1 = runs.find((r) => r.task === 't1' && r.rep === rep);
      const t2 = runs.find((r) => r.task === 't2' && r.rep === rep);
      return (t1 ? t1.total : 0) + (t2 ? t2.total : 0);
    });
    const openedSkills = new Set(runs.flatMap((r) => (r.audit ? r.audit.opened_skills : [])));
    const leakCount = runs.filter((r) => r.audit && r.audit.parent_leakage).length;
    return {
      condition: c,
      runs: runs.length,
      repTotals,
      median: median(repTotals),
      openedSkills: [...openedSkills],
      leakCount,
    };
  });
  const by = Object.fromEntries(rows.map((r) => [r.condition, r]));
  let keep = 'C';
  if (by.A && by.B && by.C && by.A.median >= by.B.median + 2 && by.A.median >= by.C.median + 2) keep = 'A';
  else if (by.B && by.C && by.B.median >= by.C.median + 2) keep = 'B';

  const lines = [
    '# Agent-Context Blind Ablation Scorecard (v3 · Independent `blind-review`)',
    '',
    `Base: \`${manifest.base}\` | Executor: \`${MODEL}\` | Independent Judge: \`${JUDGE_BIN}\``,
    '',
    '| Condition | Runs (T1+T2) | Rep Scores (0–100) | Median | Opened Disk Skills | Parent Leaks |',
    '|---|---:|---|---:|---|---:|',
  ];
  for (const r of rows) {
    lines.push(`| **${r.condition}** | ${r.runs} | ${r.repTotals.join(', ')} | **${r.median.toFixed(1)}** | ${r.openedSkills.length ? r.openedSkills.join(', ') : 'none (0)'} | ${r.leakCount} |`);
  }
  lines.push('', `**Decision**: Retain **${keep}** (pre-registered rule: larger text must beat smaller by >= +2 median points).`);
  fs.writeFileSync(path.join(ROOT, 'docs/audit/agent-context-eval-v3.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'prepare') {
    const idx = rest.indexOf('--round');
    prepare(idx >= 0 ? rest[idx + 1] : 'v3');
  } else if (cmd === 'run') {
    const get = (n) => rest[rest.indexOf(n) + 1];
    run(get('--condition'), get('--task') || 't1', Number(get('--rep')));
  } else if (cmd === 'run-all') {
    const manifest = loadManifest();
    if (!manifest) throw new Error('run `prepare` first');
    const reps = [1, 2, 3];
    for (const c of manifest.conditionsList || ['A', 'B', 'C']) {
      for (const t of manifest.tasksList || ['t1', 't2']) {
        for (const r of reps) run(c, t, r);
      }
    }
  } else if (cmd === 'grade') {
    const onlyIdx = rest.indexOf('--only');
    const onlyKeys = onlyIdx >= 0 && rest[onlyIdx + 1]
      ? rest[onlyIdx + 1].split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    grade(onlyKeys);
  } else if (cmd === 'report') report();
  else if (cmd === 'prune-report') {
    const manifest = loadManifest();
    if (!manifest) throw new Error('run `prepare` first');
    const runs = [];
    for (const c of manifest.conditionsList || ['A', 'B', 'C']) {
      for (const t of manifest.tasksList || ['t1', 't2']) {
        const meta = manifest.conditions && manifest.conditions[c] && manifest.conditions[c][t];
        for (const rep of [1, 2, 3]) {
          const jPath = path.join(manifest.dir, 'runs', `${c}-${t}-${rep}`, 'judge.json');
          const j = JSON.parse(readIf(jPath) || 'null');
          if (j && Number.isFinite(j.score)) {
            runs.push({ condition: c, score: j.score, agents_bytes: meta ? meta.agents_bytes : 0, regressions: j.regressions || 0 });
          }
        }
      }
    }
    console.log(formatAblationPruningPlan(evaluateAblationReport({ runs })));
  } else {
    console.error('usage: prepare [--round v3] | run --condition A|B|C --task t1|t2 --rep N | run-all | grade [--only A-t1-1,C-t1-3] | report | prune-report');
    process.exit(2);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
