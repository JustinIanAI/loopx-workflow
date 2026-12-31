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

  test('review failure paths invoke injected exit callback instead of process.exit (Finding #1)', () => {
    const { refuseIncompleteHostObservation } = require('../../lib/review/receipt-store');
    const { persistReviewArtifact } = require('../../lib/review/cache-store');
    const { assembleReviewBody } = require('../../lib/review/pipeline-steps');
    const exitCodes = [];
    const fakeExit = (code) => { exitCodes.push(code); throw new Error(`EXIT_${code}`); };

    assert.throws(() => {
      refuseIncompleteHostObservation(
        { validation_matrix: { items: [{ host_observation_incomplete: true, command_or_check: 'npm test', host_observation_error_class: 'TIMEOUT' }] } },
        PROJECT_ROOT, 1, 'deadbeef', fakeExit,
      );
    }, /EXIT_1/);

    assert.throws(() => {
      persistReviewArtifact({
        pr: 1, headOid: 'deadbeef', verdict: 'APPROVE', reviewBody: '', findings: [],
        reviewer: {}, repoRoot: '/dev/null/nonexistent-root', exit: fakeExit,
      });
    }, /EXIT_1/);

    assert.throws(() => {
      assembleReviewBody({
        pr: 1, headOid: 'deadbeef', verdict: 'APPROVE',
        modelOut: { review_body: '## 动机\nx\n## 改动思路\nx\n## 具体改动\nx\n## 对主干的风险\nx\n## 我的整体评价\nx' },
        autoEvidence: {}, carryover: [], priorFindings: [],
        pkt: { behaviorBearing: true, motivation: '' }, reviewer: { declared_model: 'm', declared_provider: 'p' },
        salvageNotes: [], p3Findings: [], blockingFindings: [], exit: fakeExit,
      });
    }, /EXIT_1/);

    assert.deepStrictEqual(exitCodes, [1, 1, 1]);
  });

  test('pr-body gates() runs in target repoRoot with injected env and never reuses stale cache (Findings #2 & #3)', () => {
    const { buildBody } = require('../../lib/review/pr-body');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-body-gates-'));
    const repoA = path.join(tmpDir, 'repo-a');
    const repoB = path.join(tmpDir, 'repo-b');
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });
    const fakeBin = path.join(tmpDir, 'fake-npm.sh');
    const cwdLog = path.join(tmpDir, 'cwd.log');
    fs.writeFileSync(
      fakeBin,
      `#!/usr/bin/env bash\npwd >> ${JSON.stringify(cwdLog)}\nif [ -f fail.flag ]; then exit 1; fi\nexit 0\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(repoB, 'fail.flag'), '1');

    try {
      const env = { ...process.env, AUTHENTIC_REVIEW_GATES_BIN: fakeBin };
      const bodyA = buildBody('', '', repoA, { env });
      const bodyB = buildBody('', '', repoB, { env });
      const loggedCwds = fs.readFileSync(cwdLog, 'utf8').trim().split('\n').filter(Boolean).map((p) => fs.realpathSync(p));
      assert.ok(loggedCwds.includes(fs.realpathSync(repoA)), 'gates() must run in repoA');
      assert.ok(loggedCwds.includes(fs.realpathSync(repoB)), 'gates() must run in repoB');
      assert.match(bodyA, /PASSED|PASS/i);
      assert.match(bodyB, /FAIL/i, 'repoB must not inherit cached PASSED result from repoA');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('close resolves relative --snapshot against ctx.projectRoot and respond resolves paths against cwd (Findings #4 & #5)', () => {
    const mergeSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/merge.js'), 'utf8');
    assert.match(mergeSrc, /effectiveSnapshot\s*=\s*snapshot\s*\?\s*path\.resolve\(ctx\.projectRoot,\s*snapshot\)\s*:\s*''/);

    const { parseArgs } = require('../../lib/workflows/respond');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'respond-cwd-'));
    try {
      const parsed = parseArgs(
        ['node', 'respond.js', '--pr', '7', '--result-file', 'artifacts/res.json', '--resolutions-file', 'artifacts/fix.json', '--output-file', 'out.md'],
        tmpDir,
      );
      assert.strictEqual(parsed.resultFile, path.resolve(tmpDir, 'artifacts/res.json'));
      assert.strictEqual(parsed.resolutionsFile, path.resolve(tmpDir, 'artifacts/fix.json'));
      assert.strictEqual(parsed.outputFile, path.resolve(tmpDir, 'out.md'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('readReviewGateReceipt resolves relative --receipt-file against repoRoot (Finding #6)', () => {
    const { readReviewGateReceipt } = require('../../lib/review/receipt-store');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-rel-'));
    const repoDir = path.join(tmpDir, 'repo');
    const stateDir = path.join(repoDir, '.loopx', 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    fs.writeFileSync(path.join(stateDir, 'custom.json'), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      ok: true,
      head,
      gates: [
        { name: 'typecheck', status: 'passed', exit_code: 0 },
        { name: 'lint', status: 'passed', exit_code: 0 },
        { name: 'build', status: 'passed', exit_code: 0 },
        { name: 'test', status: 'passed', exit_code: 0 },
      ],
    }));

    try {
      const res = readReviewGateReceipt(repoDir, head, 'demo', { receiptFiles: ['.loopx/state/custom.json'] });
      assert.ok(res && res.projected, 'relative .loopx/state/custom.json should resolve against repoRoot');
      assert.strictEqual(res.projected.test, 'PASSED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('authentic-review threads injected env to gh and throttleRemainingMs honors per-call debounceSeconds (Findings #7 & #8)', async () => {
    const { runAuthenticReview } = require('../../lib/workflows/authentic-review');
    const { throttleRemainingMs, REVIEW_CACHE_SCHEMA_V1 } = require('../../lib/review/cache-store');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-review-env-'));
    const binDir = path.join(tmpDir, 'bin');
    const markerFile = path.join(tmpDir, 'gh-invoked.txt');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, 'gh'),
      `#!/usr/bin/env bash\necho "INJECTED_ENV=$TEST_INJECTED_GH" > ${JSON.stringify(markerFile)}\necho "mock gh stop" >&2\nexit 1\n`,
      { mode: 0o755 },
    );

    try {
      let errOut = '';
      const code = await runAuthenticReview(['--pr', '99', '--repo', 'acme/demo'], {
        cwd: tmpDir,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, TEST_INJECTED_GH: 'yes-42' },
        stdout: () => {},
        stderr: (s) => { errOut += s; },
      });
      assert.strictEqual(code, 1);
      assert.match(errOut, /\[BLOCKED\]/);
      assert.strictEqual(fs.readFileSync(markerFile, 'utf8').trim(), 'INJECTED_ENV=yes-42');

      const cacheDir = path.join(tmpDir, '.loopx', 'cache', 'reviews');
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, '99@deadbeef.json'), JSON.stringify({
        schema_version: REVIEW_CACHE_SCHEMA_V1,
        reviewed_at: new Date(Date.now() - 5000).toISOString(),
        native_check: { ok: true },
        result_payload: { schema_version: 'pull_request_review_result_v1' },
      }));
      assert.strictEqual(throttleRemainingMs(99, tmpDir, 0), 0);
      assert.ok(throttleRemainingMs(99, tmpDir, 60) > 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('paths.createRunDir honors env.LOOPX_TMP_DIR and doctor/capability-probe honor injected env (Findings #9, #10 & #11)', async () => {
    const paths = require('../../lib/paths');
    const { probeCapabilitiesAsync } = require('../../lib/capability-probe');
    const doctorSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/doctor.js'), 'utf8');
    assert.match(doctorSrc, /readDoctorCache\(projectRoot,\s*env\)/);
    assert.match(doctorSrc, /env\.LOOPX_DOCTOR_CACHE_TTL_MS/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-isolation-'));
    const customTmp = path.join(tmpDir, 'custom-tmp');
    const fakeBinDir = path.join(tmpDir, 'fake-bin');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    fs.writeFileSync(path.join(fakeBinDir, 'gh'), '#!/bin/sh\necho "gh version 2.60.0"\nexit 0\n', { mode: 0o755 });

    try {
      const handle = paths.createRunDir('env-test', tmpDir, { ...process.env, LOOPX_TMP_DIR: customTmp, LOOPX_KEEP_TMP: '0' });
      assert.ok(handle.dir.startsWith(path.resolve(customTmp)), `Expected runDir under ${customTmp}, got ${handle.dir}`);
      handle.cleanup(0);
      assert.strictEqual(fs.existsSync(handle.dir), false);

      const withGh = await probeCapabilitiesAsync({
        scope: 'doctor',
        loopxAvailable: false,
        env: { ...process.env, PATH: fakeBinDir, LOOPX_CAPABILITY_CACHE: 'off' },
      });
      const ghEntryWith = withGh.entries.find((e) => e.id === 'gh.cli');
      assert.strictEqual(ghEntryWith && ghEntryWith.status, 'PASS');

      const withoutGh = await probeCapabilitiesAsync({
        scope: 'doctor',
        loopxAvailable: false,
        env: { ...process.env, PATH: path.join(tmpDir, 'empty-bin'), LOOPX_CAPABILITY_CACHE: 'off' },
      });
      const ghEntryWithout = withoutGh.entries.find((e) => e.id === 'gh.cli');
      assert.notStrictEqual(ghEntryWithout && ghEntryWithout.status, 'PASS');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('runQualityIngest honors injected env.LOOPX_TMP_DIR and cleans up runDir in-process (Finding #10 follow-up)', () => {
    const { runQualityIngest } = require('../../lib/workflows/quality-ingest');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qi-tmpdir-'));
    const repoDir = path.join(tmpDir, 'repo');
    const customTmp = path.join(tmpDir, 'custom-tmp');
    const fakeBinDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(fakeBinDir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v1\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v2\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'change'], { cwd: repoDir });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
    const baseCommit = execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: repoDir, encoding: 'utf8' }).trim();
    const gateFile = path.join(tmpDir, 'gate-results.json');
    fs.writeFileSync(gateFile, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      ok: true,
      head,
      gates: [
        { name: 'typecheck', status: 'passed', exit_code: 0, command: 'npm run typecheck' },
        { name: 'lint', status: 'passed', exit_code: 0, command: 'npm run lint' },
        { name: 'build', status: 'passed', exit_code: 0, command: 'npm run build' },
        { name: 'test', status: 'passed', exit_code: 0, command: 'npm run test' },
      ],
    }));
    const fakeLoopx = path.join(fakeBinDir, 'loopx');
    fs.writeFileSync(
      fakeLoopx,
      `#!/usr/bin/env bash
if [ "$1" = "change-quality" ] && [ "$2" = "prepare" ]; then
  echo '{"ok":true,"scope_fingerprint":"abc1234567890","base_ref":"HEAD~1","base_commit":"${baseCommit}","qualification_enabled":true}'
  exit 0
fi
if [ "$1" = "change-quality" ] && [ "$2" = "record" ]; then
  echo '{"ok":true}'
  exit 0
fi
if [ "$1" = "change-quality" ] && [ "$2" = "verify" ]; then
  echo '{"ok":true}'
  exit 0
fi
exit 0
`,
      { mode: 0o755 },
    );

    try {
      let stdoutText = '';
      const rc = runQualityIngest(
        ['--feature', 'demo', '--goal-id', 'G-1', '--base-ref', 'HEAD~1', '--gate-results', gateFile],
        {
          cwd: repoDir,
          env: { ...process.env, LOOPX_BIN: fakeLoopx, LOOPX_TMP_DIR: customTmp, LOOPX_KEEP_TMP: '0' },
          stdout: (s) => { stdoutText += s; },
          stderr: () => {},
        },
      );
      assert.strictEqual(rc, 0);
      const match = stdoutText.match(/Generated standardized quality payload:\s*(.+)/);
      assert.ok(match, 'expected quality payload path in stdout');
      const payloadPath = match[1].trim();
      assert.ok(
        payloadPath.startsWith(path.resolve(customTmp)),
        `Expected quality payload under ${path.resolve(customTmp)}, got ${payloadPath}`,
      );
      assert.strictEqual(
        fs.existsSync(path.dirname(payloadPath)),
        false,
        'runQualityIngest must clean up runDir in finally on exit 0',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('gates() does not leak host process.env.AUTHENTIC_REVIEW_GATES_BIN when opts.env omits it', () => {
    const { gates } = require('../../lib/review/receipt-store');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-env-leak-'));
    const markerFile = path.join(tmpDir, 'host-bin-called.txt');
    const hostBin = path.join(tmpDir, 'host-npm.sh');
    fs.writeFileSync(hostBin, `#!/usr/bin/env bash\necho leaked > ${JSON.stringify(markerFile)}\nexit 0\n`, { mode: 0o755 });
    const prevHostBin = process.env.AUTHENTIC_REVIEW_GATES_BIN;
    process.env.AUTHENTIC_REVIEW_GATES_BIN = hostBin;
    try {
      const cleanEnv = { ...process.env, PATH: path.join(tmpDir, 'empty-bin') };
      delete cleanEnv.AUTHENTIC_REVIEW_GATES_BIN;
      const res = gates({ cwd: tmpDir, env: cleanEnv, noCache: true });
      assert.strictEqual(fs.existsSync(markerFile), false, 'host AUTHENTIC_REVIEW_GATES_BIN must not leak into opts.env');
      assert.notStrictEqual(res.typecheck, 'PASSED');
    } finally {
      if (prevHostBin === undefined) delete process.env.AUTHENTIC_REVIEW_GATES_BIN;
      else process.env.AUTHENTIC_REVIEW_GATES_BIN = prevHostBin;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
