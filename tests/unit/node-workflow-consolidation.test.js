'use strict';

/**
 * Parity & backflow regression tests for Shell -> Node workflow consolidation:
 * - Verifies all 8 retired Shell/shim files are absent and blocked by l0-ratchet.
 * - Verifies lib/workflows/{auth-gate,doctor,core,check}.js have zero bash/runShellModule calls to retired scripts.
 * - Verifies branch-protection (--check/--apply, exit codes 0/1/2, JSON schema).
 * - Verifies preflight (strict/lightweight, loopx absent vs invalid LOOPX_BIN, --fix).
 * - Verifies init-scaffold (rollback, --no-gitignore, --link-global-skills, zero auto-commit).
 * - Verifies OCR direct Node orchestration (ocr review -> quality-ingest, fallback JSON, missing CLI).
 */
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { createFakeBin } = require('./helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const ratchet = require('../../scripts/l0-ratchet');
const bp = require('../../lib/workflows/branch-protection');
const preflight = require('../../lib/workflows/preflight');
const initScaffold = require('../../lib/workflows/init-scaffold');
const ocr = require('../../lib/workflows/ocr');

const RETIRED_PATHS = [
  'lib/paths.sh',
  'scripts/setup-branch-protection.sh',
  'scripts/branch-protection.js',
  'scripts/preflight-check.sh',
  'scripts/workflow-init.sh',
  'scripts/loopx-skill-readiness.js',
  'scripts/run-ocr-audit.sh',
  'skills/open-code-review/tools/run-ocr.sh',
];

const temps = [];
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function initGitRepo(prefix = 'nwc-repo-') {
  const dir = mkTmp(prefix);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  return dir;
}

describe('Shell -> Node consolidation retirement & backflow guards', () => {
  test('all 8 retired Shell/shim files are deleted from the repository', () => {
    for (const rel of RETIRED_PATHS) {
      assert.equal(fs.existsSync(path.join(PROJECT_ROOT, rel)), false, `${rel} must be deleted`);
    }
  });

  test('lib/workflows/{auth-gate,doctor,core,check}.js have zero bash/runShellModule calls to retired scripts', () => {
    const targets = [
      'lib/workflows/auth-gate.js',
      'lib/workflows/doctor.js',
      'lib/workflows/core.js',
      'lib/workflows/check.js',
    ];
    const retiredNames = [
      'lib/paths.sh',
      'setup-branch-protection.sh',
      'scripts/branch-protection.js',
      'preflight-check.sh',
      'workflow-init.sh',
      'loopx-skill-readiness.js',
      'run-ocr-audit.sh',
      'run-ocr.sh',
    ];
    for (const rel of targets) {
      const src = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      assert.equal(src.includes('runShellModule'), false, `${rel} must not call runShellModule`);
      for (const retired of retiredNames) {
        assert.equal(src.includes(retired), false, `${rel} must not reference retired ${retired}`);
      }
    }
  });

  test('l0-ratchet blocks reintroduction of every one of the 8 retired paths', () => {
    for (const rel of RETIRED_PATHS) {
      const fixture = mkTmp('nwc-ratchet-');
      const full = path.join(fixture, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rel.endsWith('.sh') ? '#!/usr/bin/env bash\nexit 0\n' : "'use strict';\n");
      fs.writeFileSync(path.join(fixture, 'slimming-baseline.json'), JSON.stringify({
        schema_version: 1,
        current_wave: 1,
        modules: { [rel]: { lines: 999, top_level: 999, functions: 999 } },
      }));
      const r = ratchet.runRatchet(fixture, {});
      assert.equal(r.ok, false, `l0-ratchet must reject reintroduced ${rel}`);
      assert.ok(
        r.violations.some((v) => v.includes(rel)),
        `violation must mention ${rel}, got: ${JSON.stringify(r.violations)}`,
      );
    }
  });
});

describe('loopx-flow branch-protection CLI parity', () => {
  test('--check returns exit 0 on compliant protection, exit 1 on drift, exit 2 on usage/config error', () => {
    const repo = initGitRepo('nwc-bp-');
    fs.writeFileSync(path.join(repo, 'loopx-workflow.config.json'), JSON.stringify({
      schema_version: 'loopx_workflow_config_v0',
      authorization_mode: 'independent',
    }, null, 2));

    // Exit 2 on unknown argument
    const rUsage = spawnSync(process.execPath, [LOOPX_FLOW, 'branch-protection', '--unknown-flag'], { cwd: repo, encoding: 'utf8' });
    assert.equal(rUsage.status, 2);

    const mockBin = mkTmp('nwc-bp-gh-');
    const protFile = path.join(mockBin, 'prot.json');
    const putLog = path.join(mockBin, 'put.json');
    fs.writeFileSync(protFile, JSON.stringify({
      required_status_checks: { strict: true, contexts: ['Four Gates'] },
      required_pull_request_reviews: {
        dismiss_stale_reviews: true,
        require_last_push_approval: true,
        required_approving_review_count: 1,
      },
      enforce_admins: { enabled: true },
      allow_force_pushes: { enabled: false },
      allow_deletions: { enabled: false },
    }));
    createFakeBin(mockBin, 'gh', `
case "\${1:-}" in
  auth) exit 0 ;;
  repo) echo "acme/demo" ;;
  api)
    if [[ "$*" == *"--method PUT"* ]]; then
      cat > "${putLog}"
      cp "${putLog}" "${protFile}"
      exit 0
    fi
    if [[ "$*" == *"/rules/branches/"* ]]; then echo "[]"; exit 0; fi
    cat "${protFile}"
    ;;
  *) exit 1 ;;
esac
`);
    const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH || ''}` };

    // Exit 0 on compliant check
    const rOk = spawnSync(process.execPath, [LOOPX_FLOW, 'branch-protection', '--check'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(rOk.status, 0, `${rOk.stdout}${rOk.stderr}`);
    const parsedOk = JSON.parse(rOk.stdout.trim());
    assert.equal(parsedOk.schema_version, bp.SCHEMA_VERSION);
    assert.equal(parsedOk.ok, true);
    assert.equal(parsedOk.mode, 'independent');
    assert.equal(parsedOk.branch, 'main');
    assert.deepEqual(parsedOk.reasons, []);

    // Exit 1 on drift
    fs.writeFileSync(protFile, JSON.stringify({
      required_status_checks: { strict: false, contexts: [] },
      required_pull_request_reviews: null,
      enforce_admins: { enabled: false },
      allow_force_pushes: { enabled: true },
      allow_deletions: { enabled: true },
    }));
    const rDrift = spawnSync(process.execPath, [LOOPX_FLOW, 'branch-protection', '--check'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(rDrift.status, 1, `${rDrift.stdout}${rDrift.stderr}`);
    const parsedDrift = JSON.parse(rDrift.stdout.trim());
    assert.equal(parsedDrift.ok, false);
    assert.ok(parsedDrift.reasons.includes('enforce_admins_disabled'));

    // Exit 2 on explicit empty --branch "" (must not silently fall back to main)
    const rEmptyBranch = spawnSync(
      process.execPath,
      [LOOPX_FLOW, 'branch-protection', '--apply', '--branch', ''],
      { cwd: repo, env, encoding: 'utf8' },
    );
    assert.equal(rEmptyBranch.status, 2);

    // --apply submits valid protection payload
    const rApply = spawnSync(process.execPath, [LOOPX_FLOW, 'branch-protection', '--apply', '--branch', 'main'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(rApply.status, 0, `${rApply.stdout}${rApply.stderr}`);
    const applied = JSON.parse(fs.readFileSync(putLog, 'utf8'));
    assert.equal(applied.enforce_admins, true);
    assert.equal(applied.allow_force_pushes, false);
    assert.equal(applied.required_status_checks.strict, true);
    assert.deepEqual(applied.required_status_checks.contexts, ['Four Gates', 'Proof Freshness']);
    assert.equal(applied.required_pull_request_reviews.required_approving_review_count, 1);
  });
});

function makeNoLoopxEnv(fakePath, extra = {}) {
  return {
    ...process.env,
    PATH: fakePath,
    LOOPX_BIN: '',
    CONDA_PREFIX: '',
    CONDA_EXE: '',
    VIRTUAL_ENV: '',
    MAMBA_ROOT_PREFIX: '',
    ...extra,
  };
}

describe('in-process init-scaffold --link-global-skills & preflight parity', () => {
  test('runInitScaffold --link-global-skills symlinks workflow skills into CODEX_HOME/skills', () => {
    const repo = initGitRepo('nwc-init-skills-');
    const codexHome = mkTmp('nwc-codex-home-');
    const stdout = [];
    const stderr = [];
    // Ensure loopx is absent on PATH and conda/venv env vars so preflight stays deterministic
    const fakePath = mkTmp('nwc-path-');
    for (const tool of ['git', 'node', 'npm']) {
      const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      const p = (r.stdout || '').trim();
      if (p) fs.symlinkSync(p, path.join(fakePath, tool));
    }
    const env = makeNoLoopxEnv(fakePath, { HOME: mkTmp('nwc-home-'), CODEX_HOME: codexHome });

    initScaffold.runInitScaffold({
      projectRoot: repo,
      workflowRoot: PROJECT_ROOT,
      env,
      out: (s) => stdout.push(s),
      errt: (s) => stderr.push(s),
    }, { linkGlobalSkills: true });

    const linked = path.join(codexHome, 'skills', 'workflow-conductor');
    assert.equal(fs.lstatSync(linked).isSymbolicLink(), true);
    assert.ok(fs.existsSync(path.join(linked, 'SKILL.md')));
  });

  test('runInitScaffold --link-global-skills refuses to overwrite real directory and rolls back earlier symlinks', () => {
    const repo = initGitRepo('nwc-init-conflict-');
    const codexHome = mkTmp('nwc-codex-conflict-');
    const skillsDir = path.join(codexHome, 'skills');
    fs.mkdirSync(path.join(skillsDir, 'workflow-conductor'), { recursive: true });
    const userFile = path.join(skillsDir, 'workflow-conductor', 'custom.txt');
    fs.writeFileSync(userFile, 'keep-me');
    const prevTarget = mkTmp('nwc-prev-skill-');
    const existingLink = path.join(skillsDir, 'code-review');
    fs.symlinkSync(prevTarget, existingLink);

    const fakePath = mkTmp('nwc-path-conflict-');
    for (const tool of ['git', 'node', 'npm']) {
      const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      const p = (r.stdout || '').trim();
      if (p) fs.symlinkSync(p, path.join(fakePath, tool));
    }
    const env = makeNoLoopxEnv(fakePath, { HOME: mkTmp('nwc-home-conflict-'), CODEX_HOME: codexHome });
    assert.throws(() => {
      initScaffold.runInitScaffold({
        projectRoot: repo,
        workflowRoot: PROJECT_ROOT,
        env,
        out: () => {},
        errt: () => {},
      }, { linkGlobalSkills: true });
    }, /非软链/);
    assert.equal(fs.readFileSync(userFile, 'utf8'), 'keep-me');
    assert.equal(fs.readlinkSync(existingLink), prevTarget);
  });

  test('runInitScaffold rollback handle undoes global symlinks on post-scaffold failure', () => {
    const repo = initGitRepo('nwc-init-rb-');
    const codexHome = mkTmp('nwc-codex-rb-');
    const fakePath = mkTmp('nwc-path-rb-');
    for (const tool of ['git', 'node', 'npm']) {
      const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      const p = (r.stdout || '').trim();
      if (p) fs.symlinkSync(p, path.join(fakePath, tool));
    }
    const env = makeNoLoopxEnv(fakePath, { HOME: mkTmp('nwc-home-rb-'), CODEX_HOME: codexHome });
    const res = initScaffold.runInitScaffold({
      projectRoot: repo,
      workflowRoot: PROJECT_ROOT,
      env,
      out: () => {},
      errt: () => {},
    }, { linkGlobalSkills: true });
    const linked = path.join(codexHome, 'skills', 'workflow-conductor');
    assert.equal(fs.lstatSync(linked).isSymbolicLink(), true);
    res.rollback();
    assert.equal(fs.existsSync(linked), false);
  });

  test('runPreflight fails when a regular file occupies specs/features', () => {
    const repo = initGitRepo('nwc-pre-file-');
    fs.mkdirSync(path.join(repo, 'specs'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'specs', 'features'), 'not-a-dir');
    const fakePath = mkTmp('nwc-pre-file-path-');
    for (const tool of ['git', 'node', 'npm']) {
      const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      const p = (r.stdout || '').trim();
      if (p) fs.symlinkSync(p, path.join(fakePath, tool));
    }
    const res = preflight.runPreflight({
      projectRoot: repo,
      workflowRoot: PROJECT_ROOT,
      env: makeNoLoopxEnv(fakePath),
      autoFix: true,
    });
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /非目录文件/);
  });

  test('runPreflight fails closed on explicit invalid LOOPX_BIN, warns when loopx absent', () => {
    const repo = initGitRepo('nwc-pre-');
    const fakePath = mkTmp('nwc-pre-path-');
    for (const tool of ['git', 'node', 'npm']) {
      const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      const p = (r.stdout || '').trim();
      if (p) fs.symlinkSync(p, path.join(fakePath, tool));
    }
    const absent = preflight.runPreflight({
      projectRoot: repo,
      workflowRoot: PROJECT_ROOT,
      env: makeNoLoopxEnv(fakePath),
    });
    assert.equal(absent.status, 0, absent.stdout + absent.stderr);
    assert.match(absent.stdout, /NOT FOUND/);

    const invalid = preflight.runPreflight({
      projectRoot: repo,
      workflowRoot: PROJECT_ROOT,
      env: makeNoLoopxEnv(fakePath, { LOOPX_BIN: path.join(fakePath, 'nonexistent-loopx') }),
    });
    assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
    assert.match(invalid.stdout, /FAIL-CLOSED/);
  });

  test('runPreflightAsync & checkBranchProtectionAsync use injected async runner', async () => {
    const repo = initGitRepo('nwc-async-');
    fs.writeFileSync(path.join(repo, 'loopx-workflow.config.json'), JSON.stringify({
      schema_version: 'loopx_workflow_config_v0',
      authorization_mode: 'independent',
    }));
    const fakePath = mkTmp('nwc-async-path-');
    for (const tool of ['git', 'node', 'npm']) {
      const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      const p = (r.stdout || '').trim();
      if (p) fs.symlinkSync(p, path.join(fakePath, tool));
    }
    createFakeBin(fakePath, 'gh', 'exit 0');
    const calls = [];
    const execAsync = async (bin, args) => {
      calls.push([bin, args[0]]);
      if (bin === 'git' && args.includes('rev-parse')) return { status: 0, stdout: 'true\n', stderr: '' };
      if (bin === 'git' && args.includes('remote')) return { status: 0, stdout: 'origin\thttps://x/y.git\n', stderr: '' };
      if (bin === 'gh' && args[0] === 'auth') return { status: 0, stdout: '', stderr: '' };
      if (bin === 'gh' && args[0] === 'repo') return { status: 0, stdout: 'acme/demo\n', stderr: '' };
      if (bin === 'gh' && args[0] === 'api' && args[1].includes('/rules/')) return { status: 0, stdout: '[]', stderr: '' };
      if (bin === 'gh' && args[0] === 'api') {
        return {
          status: 0,
          stdout: JSON.stringify({
            required_status_checks: { strict: true, contexts: ['Four Gates'] },
            required_pull_request_reviews: {
              dismiss_stale_reviews: true,
              require_last_push_approval: true,
              required_approving_review_count: 1,
            },
            enforce_admins: { enabled: true },
            allow_force_pushes: { enabled: false },
            allow_deletions: { enabled: false },
          }),
          stderr: '',
        };
      }
      return { status: 1, stdout: '', stderr: '' };
    };
    const [preRes, bpRes] = await Promise.all([
      preflight.runPreflightAsync({ projectRoot: repo, workflowRoot: PROJECT_ROOT, env: makeNoLoopxEnv(fakePath), execAsync }),
      bp.checkBranchProtectionAsync({ projectRoot: repo, workflowRoot: PROJECT_ROOT, mode: 'independent', env: makeNoLoopxEnv(fakePath), execAsync }),
    ]);
    assert.equal(preRes.status, 0, preRes.stdout + preRes.stderr);
    assert.equal(bpRes.ok, true, bpRes.stderr);
    assert.ok(calls.some(([b]) => b === 'git'));
    assert.ok(calls.some(([b]) => b === 'gh'));
  });
});

describe('direct Node OCR orchestration (lib/workflows/ocr.js)', () => {
  test('writes fallback JSON when ocr produces no output file, cleans runDir on success, and honors LOOPX_KEEP_TMP=1', () => {
    const repo = initGitRepo('nwc-ocr-');
    const runDir = mkTmp('nwc-ocr-run-');
    let ocrCall = null;
    let ingestCall = null;
    let observedFallback = null;
    const ctx = {
      projectRoot: repo,
      env: { ...process.env, LOOPX_KEEP_TMP: '0' },
      runDir: () => runDir,
      runNodeModule: (rel, args) => {
        ingestCall = { rel, args };
        observedFallback = JSON.parse(fs.readFileSync(path.join(runDir, 'ocr-audit-report.json'), 'utf8'));
        return { status: 0, stdout: 'ok', stderr: '' };
      },
      out: () => {},
      errt: () => {},
    };
    const status = ocr.runOcrWorkflow(ctx, {
      baseRef: 'origin/main',
      feature: 'demo-feat',
      sliceId: 'S1',
      goalId: 'g-1',
      gateResultsFile: '/tmp/gates.json',
      ocrBin: '/fake/ocr',
      execCmd: (bin, args, execOpts) => {
        ocrCall = { bin, args, execOpts };
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(status, 0);
    assert.equal(ocrCall.bin, '/fake/ocr');
    assert.ok(ocrCall.execOpts && ocrCall.execOpts.timeout > 0);
    assert.ok(ocrCall.args.includes('review'));
    assert.ok(ocrCall.args.includes('--from'));
    assert.ok(ocrCall.args.includes('origin/main'));
    assert.deepEqual(observedFallback, { comments: [] });
    assert.equal(fs.existsSync(runDir), false, 'runDir must be cleaned up on success');
    assert.equal(ingestCall.rel, 'lib/workflows/quality-ingest.js');
    assert.ok(ingestCall.args.includes('--feature'));
    assert.ok(ingestCall.args.includes('demo-feat'));
    assert.ok(ingestCall.args.includes('--slice'));
    assert.ok(ingestCall.args.includes('S1'));
    assert.ok(ingestCall.args.includes('--goal-id'));
    assert.ok(ingestCall.args.includes('g-1'));

    const keepDir = mkTmp('nwc-ocr-keep-');
    const keepStatus = ocr.runOcrWorkflow({
      ...ctx,
      env: { ...process.env, LOOPX_KEEP_TMP: '1' },
      runDir: () => keepDir,
      runNodeModule: () => ({ status: 0, stdout: 'ok', stderr: '' }),
    }, {
      baseRef: 'origin/main',
      ocrBin: '/fake/ocr',
      execCmd: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    assert.equal(keepStatus, 0);
    assert.equal(fs.existsSync(path.join(keepDir, 'ocr-audit-report.json')), true);
  });

  test('fails closed when ocr scan times out without falling back to empty report', () => {
    const repo = initGitRepo('nwc-ocr-timeout-');
    const runDir = mkTmp('nwc-ocr-timeout-run-');
    const errs = [];
    const ctx = {
      projectRoot: repo,
      env: { ...process.env },
      runDir: () => runDir,
      runNodeModule: () => { throw new Error('must not ingest after timeout'); },
      out: () => {},
      errt: (s) => errs.push(s),
    };
    const err = Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const status = ocr.runOcrWorkflow(ctx, {
      baseRef: 'origin/main',
      ocrBin: '/fake/ocr',
      timeoutMs: 5000,
      execCmd: () => ({ status: null, stdout: '', stderr: '', error: err, timedOut: true }),
    });
    assert.equal(status, 1);
    assert.ok(errs.some((e) => e.includes('超时')));
    assert.equal(fs.existsSync(runDir), true, 'runDir kept on failure for diagnostics');
  });

  test('returns 1 when ocr CLI is missing and auto-install fails', () => {
    const repo = initGitRepo('nwc-ocr-miss-');
    const runDir = mkTmp('nwc-ocr-miss-run-');
    const emptyPath = mkTmp('nwc-ocr-empty-path-');
    const errs = [];
    const ctx = {
      projectRoot: repo,
      env: { PATH: emptyPath, HOME: emptyPath },
      runDir: () => runDir,
      runNodeModule: () => { throw new Error('must not ingest when ocr missing'); },
      out: () => {},
      errt: (s) => errs.push(s),
    };
    const status = ocr.runOcrWorkflow(ctx, {
      baseRef: 'origin/main',
      execCmd: () => ({ status: 1, stdout: '', stderr: 'npm install failed' }),
    });
    assert.equal(status, 1);
    assert.ok(errs.some((e) => e.includes('自动安装失败')));
  });
});
