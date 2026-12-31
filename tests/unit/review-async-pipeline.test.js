'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { describe, test } = require('node:test');
const { execFileSync } = require('node:child_process');

const { GhClient } = require('../../lib/adapters/gh');
const { shAsync, runWithConcurrency } = require('../../lib/review/shell');
const { runEvidenceCommandsAsync } = require('../../lib/review/packet');
const hostDelegation = require('../../lib/review/host-delegation');
const receiptStore = require('../../lib/review/receipt-store');
const review = require('../../lib/workflows/review');
const authenticReview = require('../../lib/workflows/authentic-review');

const HEAD = '1111111111111111111111111111111111111111';
const STALE_HEAD = '2222222222222222222222222222222222222222';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n');
  execFileSync('git', ['-C', dir, 'add', 'README.md']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init']);
}

describe('async subprocess primitives (shAsync, runWithConcurrency, GhClient.tryExecAsync)', () => {
  test('shAsync preserves stdout, stderr, exit status, env, cwd, stdin, and timeout', async () => {
    const dir = makeTempDir('loopx-shasync-');
    try {
      const ok = await shAsync(process.execPath, ['-e', 'process.stdout.write(process.env.TEST_MARKER + ":" + process.cwd())'], 10000, { ...process.env, TEST_MARKER: 'ok42' }, undefined, dir);
      assert.strictEqual(ok.status, 0);
      assert.strictEqual(ok.stdout, `ok42:${fs.realpathSync(dir)}`);

      const stdinRes = await shAsync(process.execPath, ['-e', 'let s=""; process.stdin.on("data",d=>s+=d); process.stdin.on("end",()=>process.stdout.write(s.toUpperCase()));'], 10000, process.env, 'hello');
      assert.strictEqual(stdinRes.status, 0);
      assert.strictEqual(stdinRes.stdout, 'HELLO');

      const fail = await shAsync(process.execPath, ['-e', 'process.stderr.write("boom"); process.exit(7);'], 10000);
      assert.strictEqual(fail.status, 7);
      assert.strictEqual(fail.stderr, 'boom');

      const timedOut = await shAsync(process.execPath, ['-e', 'setTimeout(() => {}, 5000);'], 100);
      assert.notStrictEqual(timedOut.status, 0);
      assert.ok(timedOut.error || timedOut.signal);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('runWithConcurrency bounds in-flight workers and preserves input order', async () => {
    let active = 0;
    let maxActive = 0;
    const delays = [60, 10, 50, 20, 40, 15];
    const results = await runWithConcurrency(delays, 2, async (ms, idx) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, ms));
      active -= 1;
      return `item-${idx}-${ms}`;
    });
    assert.ok(maxActive <= 2, `expected maxActive <= 2, got ${maxActive}`);
    assert.strictEqual(maxActive, 2);
    assert.deepStrictEqual(results, delays.map((ms, idx) => `item-${idx}-${ms}`));
  });

  test('GhClient.tryExecAsync supports injected async doubles and error handling', async () => {
    const ghOk = new GhClient({
      cwd: process.cwd(),
      execGh: async (args) => {
        await new Promise((r) => setTimeout(r, 20));
        return { stdout: `args:${args.join(',')}` };
      },
    });
    const resOk = await ghOk.tryExecAsync(['pr', 'diff', '42']);
    assert.deepStrictEqual(resOk, { ok: true, status: 0, stdout: 'args:pr,diff,42', stderr: '' });

    const ghErr = new GhClient({
      cwd: process.cwd(),
      execGh: async () => {
        const err = Object.assign(new Error('gh failed'), { status: 4, stderr: 'HTTP 403' });
        throw err;
      },
    });
    const resErr = await ghErr.tryExecAsync(['api', 'user']);
    assert.strictEqual(resErr.ok, false);
    assert.strictEqual(resErr.status, 4);
    assert.strictEqual(resErr.stderr, 'HTTP 403');
  });
});

describe('prepareReview async concurrency and event-loop liveness', () => {
  test('overlaps fetchDiff, runEvidence, gateProjection, priorFindings, and surfaces with non-zero heartbeat ticks', async () => {
    const repoRoot = makeTempDir('loopx-prepare-async-');
    try {
      const packet = {
        pull_requests: [{
          number: 99,
          head_oid: HEAD,
          review_action_kind: 'review',
          evidence_commands: ['echo ok'],
        }],
      };
      const asyncSubprocDelay = () => shAsync(process.execPath, ['-e', 'setTimeout(() => process.stdout.write("done"), 150);'], 10000);

      let ticks = 0;
      const timer = setInterval(() => { ticks += 1; }, 10);
      const t0 = Date.now();
      let res;
      try {
        res = await hostDelegation.prepareReview({
          repoRoot,
          pr: 99,
          repo: 'owner/repo',
          headOid: HEAD,
          feature: 'async-test',
          deps: {
            runPreReview: async () => ({ ok: true, violations: [] }),
            fetchPacket: async () => packet,
            fetchDiff: async () => {
              await asyncSubprocDelay();
              return { diff: 'diff --git a/a.js b/a.js\n+const x = 1;\n', diff_source: 'gh_pr_diff' };
            },
            runEvidence: async () => {
              await asyncSubprocDelay();
              return '### `echo ok`\n\n```\nok\n```';
            },
            gateProjection: async () => {
              await asyncSubprocDelay();
              return { typecheck: 'PASSED', lint: 'PASSED', build: 'PASSED', test: 'PASSED' };
            },
            priorFindings: async () => {
              await asyncSubprocDelay();
              return [];
            },
            surfaces: async () => {
              await asyncSubprocDelay();
              return [];
            },
            invokePrefilter: async () => ({ status: 'skipped' }),
          },
        });
      } finally {
        clearInterval(timer);
      }
      const elapsed = Date.now() - t0;
      assert.strictEqual(res.status, 'prepared');
      assert.ok(ticks > 0, `expected non-zero event-loop heartbeat ticks, got ${ticks}`);
      // 5x 150ms sequential would be >= 750ms; overlapped should complete well under 600ms.
      assert.ok(elapsed < 600, `expected concurrent prepareReview < 600ms, got ${elapsed}ms`);
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});

describe('runEvidenceCommandsAsync concurrent execution, ordering, and allowlist enforcement', () => {
  test('runs allowlisted commands concurrently while preserving input order and blocking disallowed payloads', async () => {
    const binDir = makeTempDir('loopx-evid-async-bin-');
    const canary = path.join(binDir, 'cmdi-canary.txt');
    try {
      const ghShim = path.join(binDir, 'gh');
      fs.writeFileSync(
        ghShim,
        [
          '#!/bin/sh',
          'case "$3" in',
          '  1) sleep 0.18; echo first ;;',
          '  2) sleep 0.05; echo second ;;',
          '  3) sleep 0.12; echo third ;;',
          'esac',
        ].join('\n'),
        { mode: 0o755 },
      );
      const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
      const cmds = [
        'gh pr view 1 --repo owner/demo',
        'gh pr view 2 --repo owner/demo',
        'gh pr view 3 --repo owner/demo',
        `gh pr view 4; touch ${canary}`,
      ];
      let ticks = 0;
      const timer = setInterval(() => { ticks += 1; }, 10);
      const t0 = Date.now();
      let out;
      try {
        out = await runEvidenceCommandsAsync(cmds, { env });
      } finally {
        clearInterval(timer);
      }
      const elapsed = Date.now() - t0;
      assert.strictEqual(fs.existsSync(canary), false, 'disallowed shell metacharacter command must not execute');
      assert.ok(ticks > 0, `expected non-zero event-loop ticks, got ${ticks}`);
      // Sequential would be ~350ms+; concurrent should finish near max(180ms) + shell overhead.
      assert.ok(elapsed < 340, `expected concurrent runEvidenceCommandsAsync < 340ms, got ${elapsed}ms`);

      const idxFirst = out.indexOf('### `gh pr view 1 --repo owner/demo`\n\n```\nfirst\n```');
      const idxSecond = out.indexOf('### `gh pr view 2 --repo owner/demo`\n\n```\nsecond\n```');
      const idxThird = out.indexOf('### `gh pr view 3 --repo owner/demo`\n\n```\nthird\n```');
      const idxBlocked = out.indexOf('[BLOCKED] disallowed evidence command:');
      assert.ok(idxFirst >= 0 && idxSecond > idxFirst && idxThird > idxSecond && idxBlocked > idxThird, `unexpected order in output:\n${out}`);
    } finally {
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });
});

describe('readReviewGateReceipt deferred git ls-files check', () => {
  test('spawns zero git ls-files calls for missing or stale receipts, but still rejects tracked matching receipt', () => {
    const dir = makeTempDir('loopx-receipt-lsfiles-');
    const shimDir = makeTempDir('loopx-git-shim-');
    const logFile = path.join(shimDir, 'git-calls.log');
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const origPath = process.env.PATH;
    try {
      initGitRepo(dir);
      const stateDir = path.join(dir, '.loopx', 'state');
      fs.mkdirSync(stateDir, { recursive: true });
      // Write 10 stale receipt files (wrong head)
      for (let i = 0; i < 10; i += 1) {
        fs.writeFileSync(
          path.join(stateDir, `gate-results-stale-${i}.json`),
          JSON.stringify({
            schema_version: 'loopx_flow_gate_results_v0',
            ok: true,
            head: STALE_HEAD,
            gates: [{ name: 'typecheck', status: 'passed', exit_code: 0 }],
          }),
        );
      }

      const shimPath = path.join(shimDir, 'git');
      fs.writeFileSync(
        shimPath,
        `#!/bin/sh\necho "$*" >> "${logFile}"\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      );
      process.env.PATH = `${shimDir}:${origPath}`;

      // 1. Missing + 10 stale receipts -> must return null with ZERO git ls-files calls
      fs.writeFileSync(logFile, '');
      const miss = receiptStore.readReviewGateReceipt(dir, HEAD, 'my-scope');
      assert.strictEqual(miss, null);
      const calls1 = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
      const lsFiles1 = calls1.filter((c) => c.includes('ls-files'));
      assert.strictEqual(lsFiles1.length, 0, `expected 0 git ls-files calls on stale/missing receipts, got: ${lsFiles1.join('; ')}`);

      // 2. Forged git-tracked receipt matching HEAD -> MUST run git ls-files and reject it
      const forgedPath = path.join(stateDir, 'gate-results-forged.json');
      fs.writeFileSync(forgedPath, JSON.stringify({
        schema_version: 'loopx_flow_gate_results_v0',
        ok: true,
        head: HEAD,
        gates: [{ name: 'typecheck', status: 'passed', exit_code: 0 }],
      }));
      execFileSync(realGit, ['-C', dir, 'add', '-f', forgedPath]);
      fs.writeFileSync(logFile, '');
      const rejected = receiptStore.readReviewGateReceipt(dir, HEAD, 'my-scope');
      assert.strictEqual(rejected, null);
      const calls2 = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
      const lsFiles2 = calls2.filter((c) => c.includes('ls-files'));
      assert.strictEqual(lsFiles2.length, 1, `expected exactly 1 git ls-files call for matching candidate, got ${lsFiles2.length}`);
    } finally {
      process.env.PATH = origPath;
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(shimDir, { recursive: true, force: true });
    }
  });
});

describe('cmdReview single check-runs query and authentic-review pre-fetched vs standalone CLI', () => {
  test('cmdReview queries exact-HEAD check-runs only once and forwards pre-fetched context to runAuthenticReview', async () => {
    const dir = makeTempDir('loopx-cmdreview-once-');
    try {
      initGitRepo(dir);
      const localHead = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const checkRuns = [
        { name: 'Four Gates', head_sha: localHead, status: 'completed', conclusion: 'success', completed_at: '2026-01-01T00:00:00Z' },
        { name: 'Proof Freshness', head_sha: localHead, status: 'completed', conclusion: 'success', completed_at: '2026-01-01T00:00:00Z' },
      ];
      let checkRunsCalls = 0;
      let capturedIo = null;
      const ctx = {
        projectRoot: dir,
        env: { ...process.env },
        out: () => {},
        errt: () => {},
        git: (args) => {
          if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { status: 0, stdout: `${localHead}\n`, stderr: '' };
          return { status: 0, stdout: '', stderr: '' };
        },
        gh: {
          getRepo: () => ({ ok: true, repo: 'owner/repo' }),
          getPrSnapshot: () => ({
            ok: true,
            pr: {
              number: 77,
              isDraft: false,
              headRefOid: localHead,
              headRefName: 'fix/issue-77-test',
              baseRefName: 'main',
              body: '<!-- loopx-meta: {"goal_id":"issue-77-goal"} -->',
              files: [{ path: 'lib/a.js' }],
              comments: [],
            },
          }),
          tryExec: (args) => {
            if (Array.isArray(args) && args.some((a) => String(a).includes('/check-runs'))) {
              checkRunsCalls += 1;
              return { ok: true, status: 0, stdout: JSON.stringify([{ total_count: 2, check_runs: checkRuns }]), stderr: '' };
            }
            return { ok: true, status: 0, stdout: '', stderr: '' };
          },
        },
        runAuthenticReview: async (_args, io) => {
          capturedIo = io;
          return 0;
        },
      };

      const rc = await review.cmdReview(ctx, ['77', '--allow-unverified-gates']);
      assert.strictEqual(rc, 0);
      assert.strictEqual(checkRunsCalls, 1, `expected exactly 1 check-runs call, got ${checkRunsCalls}`);
      assert.ok(capturedIo && capturedIo.prefetched, 'expected prefetched context passed to runAuthenticReview');
      assert.strictEqual(capturedIo.prefetched.pr, 77);
      assert.strictEqual(capturedIo.prefetched.repo, 'owner/repo');
      assert.strictEqual(capturedIo.prefetched.head.headRefOid, localHead);
      assert.strictEqual(capturedIo.prefetched.checkRuns.length, 2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('direct CLI execution of authentic-review without pre-fetched context still fetches and validates CI fail-closed', async () => {
    const dir = makeTempDir('loopx-ar-standalone-');
    const shimDir = makeTempDir('loopx-gh-shim-');
    const callsLog = path.join(shimDir, 'gh-calls.log');
    try {
      initGitRepo(dir);
      const localHead = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const ghShim = path.join(shimDir, 'gh');
      fs.writeFileSync(
        ghShim,
        [
          '#!/bin/sh',
          `echo "$*" >> "${callsLog}"`,
          'if [ "$1" = "pr" ] && [ "$2" = "view" ]; then',
          `  echo '{"headRefOid":"${localHead}","headRefName":"fix/test","changedFiles":1,"comments":[]}'`,
          '  exit 0',
          'fi',
          'if [ "$1" = "api" ]; then',
          '  echo \'[{"total_count":0,"check_runs":[]}]\'',
          '  exit 0',
          'fi',
          'exit 1',
        ].join('\n'),
        { mode: 0o755 },
      );

      const { buf, io } = require('../../lib/infra/io-opts').captureIo({
        cwd: dir,
        env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
      });
      const rc = await authenticReview.runAuthenticReview(['--pr', '55', '--repo', 'owner/repo'], io);
      assert.strictEqual(rc, 1, 'empty check-runs on direct CLI execution must fail-closed');
      assert.match(buf.stderr, /ci_checks_empty|NOT_VERIFIED/);
      const calls = fs.readFileSync(callsLog, 'utf8');
      assert.match(calls, /pr view 55/);
      assert.match(calls, /check-runs/);

      // With prefetched head + empty checkRuns, authentic-review still fails closed on CI without invoking gh
      fs.writeFileSync(callsLog, '');
      const { buf: buf2, io: io2 } = require('../../lib/infra/io-opts').captureIo({
        cwd: dir,
        env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
      });
      const rc2 = await authenticReview.runAuthenticReview(['--pr', '55', '--repo', 'owner/repo'], {
        ...io2,
        prefetched: {
          pr: 55,
          repo: 'owner/repo',
          head: { headRefOid: localHead, headRefName: 'fix/test', changedFiles: 1, comments: [] },
          checkRuns: [],
        },
      });
      assert.strictEqual(rc2, 1, 'prefetched empty check-runs must still fail-closed');
      assert.match(buf2.stderr, /ci_checks_empty|NOT_VERIFIED/);
      assert.strictEqual(fs.readFileSync(callsLog, 'utf8').trim(), '', 'prefetched context should skip gh pr view and check-runs');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(shimDir, { recursive: true, force: true });
    }
  });
});
