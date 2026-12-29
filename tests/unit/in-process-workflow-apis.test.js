'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');

function walkJs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(full, out);
    else if (ent.isFile() && /\.(?:js|mjs|cjs)$/.test(ent.name)) out.push(full);
  }
  return out;
}

function makeLoggedGitDir(realGit, logFile) {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-spy-'));
  const gitWrapper = path.join(binDir, 'git');
  fs.writeFileSync(
    gitWrapper,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(logFile)}\nexec ${JSON.stringify(realGit)} "$@"\n`,
    { mode: 0o755 },
  );
  return binDir;
}

describe('In-process workflow APIs & CLI harness retirement', () => {
  test('zero runNodeModule references in lib/ and FlowContext.prototype.runNodeModule is removed', () => {
    const libFiles = walkJs(path.join(PROJECT_ROOT, 'lib'));
    const hits = [];
    for (const file of libFiles) {
      const src = fs.readFileSync(file, 'utf8');
      if (src.includes('runNodeModule')) hits.push(path.relative(PROJECT_ROOT, file));
    }
    assert.deepStrictEqual(hits, [], `lib/ must not reference runNodeModule: ${hits.join(', ')}`);

    const { FlowContext } = require('../../lib/workflows/runtime');
    assert.strictEqual(FlowContext.prototype.runNodeModule, undefined);
    assert.strictEqual(typeof FlowContext.prototype.runShellModule, 'function');
  });

  test('zero require.main === module CLI harnesses remain under lib/ (excluding standalone pack tools)', () => {
    const libFiles = walkJs(path.join(PROJECT_ROOT, 'lib'));
    const hits = [];
    for (const file of libFiles) {
      const rel = path.relative(PROJECT_ROOT, file).replace(/\\/g, '/');
      if (/^lib\/packs\/[^/]+\/tools\//.test(rel)) continue;
      const src = fs.readFileSync(file, 'utf8');
      if (/require\.main\s*===\s*module/.test(src)) hits.push(rel);
    }
    assert.deepStrictEqual(hits, [], `lib/ must not contain require.main === module: ${hits.join(', ')}`);
  });

  test('runL0Pipeline(["--help"]) and bin/loopx-flow --help spawn zero git subprocesses and work outside a git repo', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'help-nogit-'));
    const logFile = path.join(tmpDir, 'git.log');
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const spyBin = makeLoggedGitDir(realGit, logFile);
    const spyEnv = { ...process.env, PATH: `${spyBin}:${process.env.PATH}` };

    try {
      const { runL0Pipeline, USAGE } = require('../../lib/workflows/pipeline');
      let out = '';
      let err = '';
      const code = await runL0Pipeline(['--help'], {
        cwd: tmpDir,
        env: spyEnv,
        stdout: (s) => { out += s; },
        stderr: (s) => { err += s; },
      });
      assert.strictEqual(code, 0);
      assert.strictEqual(err, '');
      assert.strictEqual(out, USAGE);
      assert.strictEqual(fs.existsSync(logFile), false, 'in-process --help must spawn zero git subprocesses');

      const cli = spawnSync(process.execPath, [LOOPX_FLOW, '--help'], {
        cwd: tmpDir,
        env: spyEnv,
        encoding: 'utf8',
      });
      assert.strictEqual(cli.status, 0, cli.stderr);
      assert.strictEqual(cli.stdout, USAGE);
      assert.strictEqual(fs.existsSync(logFile), false, 'CLI --help must spawn zero git subprocesses');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(spyBin, { recursive: true, force: true });
    }
  });

  test('new FlowContext({ cwd }) inside a git repo executes at most 1 git rev-parse subprocess', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-git-probe-'));
    const repoDir = path.join(tmpDir, 'repo');
    const logFile = path.join(tmpDir, 'git.log');
    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const spyBin = makeLoggedGitDir(realGit, logFile);
    const prevPath = process.env.PATH;

    try {
      process.env.PATH = `${spyBin}:${prevPath}`;
      const { FlowContext } = require('../../lib/workflows/runtime');
      const ctx = new FlowContext({ cwd: repoDir, env: { ...process.env, LOOPX_REGISTRY: '' } });
      assert.strictEqual(ctx.isGitRepo, true);
      assert.strictEqual(fs.realpathSync(ctx.projectRoot), fs.realpathSync(repoDir));

      const calls = fs.existsSync(logFile)
        ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean)
        : [];
      const revParseCalls = calls.filter((line) => line.includes('rev-parse'));
      assert.ok(revParseCalls.length <= 1, `Expected at most 1 git rev-parse call, got ${revParseCalls.length}: ${JSON.stringify(calls)}`);
    } finally {
      process.env.PATH = prevPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(spyBin, { recursive: true, force: true });
    }
  });

  test('pr topic-conflict and close evaluation run in-process without temp JSON handoff files', () => {
    const rg = require('../../lib/review-governance');
    const fc = require('../../lib/feature-closeout');

    const candidate = rg.buildCandidate({
      feature: 'demo-feat',
      files: ['lib/workflows/pr.js'],
      prRole: 'slice',
      sliceId: 's1',
    });
    const openPrs = rg.indexOpenPrs([
      {
        number: 42,
        title: 'feat(demo-feat): slice 1',
        headRefName: 'feature/demo-feat/s1',
        body: rg.buildTopicMarker({ roots: ['lib/workflows'], feature: 'demo-feat', pr_role: 'slice', slice_id: 's1' }),
      },
    ]);
    const verdict = rg.detectTopicConflict(candidate, openPrs);
    assert.strictEqual(verdict.conflict, true);

    const closeRes = fc.evaluateFeatureCloseout({
      feature: 'demo-feat',
      snapshot: null,
      acceptance: { ok: false },
      todos: [],
      contractSha: 'abc',
      repoRoot: PROJECT_ROOT,
    });
    assert.strictEqual(closeRes.ok, false);

    const prSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/pr.js'), 'utf8');
    const mergeSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/merge.js'), 'utf8');
    for (const tempFile of ['candidate.json', 'open.json', 'acceptance.json', 'todos.json']) {
      assert.strictEqual(prSrc.includes(tempFile), false, `pr.js must not reference ${tempFile}`);
      assert.strictEqual(mergeSrc.includes(tempFile), false, `merge.js must not reference ${tempFile}`);
    }
  });
});
