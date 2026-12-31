'use strict';
/**
 * Regression tests for parallel `status --next` probe execution, targeted server-side
 * PR search fallback, in-process projection routing, and async adapter methods.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const h = require('./helpers/m0-sandbox');
const { FlowContext } = require('../../lib/workflows/runtime');
const { cmdStatusNext } = require('../../lib/workflows/status');
const { createGhClient } = require('../../lib/adapters/gh');
const { createLoopxAdapter } = require('../../lib/adapters/loopx');
const { evaluateArtifactAlerts } = require('../../lib/workflows/evidence-builder');
const { verifyContractStageAsync } = require('../../lib/workflows/approve');
const { gate1UserGateEvidenceAsync, gate1VerifyAuthorizationAsync } = require('../../lib/workflows/auth-gate');

const FEATURE = 'par-probe';
const HEAD_SHA = 'a'.repeat(40);

function makeContract() {
  return [
    `# Contract: ${FEATURE}`,
    '',
    '- **Contract-Status**: FROZEN & APPROVED',
    '- **AC**: AC-1',
    `- **Scope**: ${FEATURE}`,
    '- **Verification Plan**: npm test',
    '- **依赖顺序**: S1',
    '- **引用**: REQ-PAR-1',
    '',
  ].join('\n');
}

function makeFixture(opts = {}) {
  const dir = h.makeSandbox('status-next-par-');
  const body = makeContract();
  h.write(dir, `specs/features/${FEATURE}/04-contract.md`, body);
  h.write(dir, `specs/features/${FEATURE}/01-decisions.md`, '# Decisions\n\n- **Status**: APPROVED\n');
  h.write(dir, `specs/features/${FEATURE}/00-INDEX.md`, '# Index\n');
  h.writeConfig(dir, 'single_owner', { accepted_by: 'owner', accepted_at: '2026-01-01T00:00:00Z' });
  const lockedSha = h.sha256(h.lockedContractText(body));
  const goalId = `${FEATURE}-goal`;
  h.registryWithGoal(dir, goalId, lockedSha);
  const evidence = h.gate1Evidence({
    mode: 'single_owner', sha: lockedSha, spec: 'b'.repeat(40),
    feature: FEATURE, principal: 'owner', risk: 'owner@2026-01-01T00:00:00Z',
  });
  const todos = JSON.parse(h.userGateTodos(lockedSha, evidence));
  const statusPayload = {
    projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
    run_history: { goals: [{ goal_id: goalId, status: 'active', lifecycle_phase: 'implementation' }] },
    attention_queue: { items: [{ goal_id: goalId, goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null } }] },
    goal_channel_projection: { user_todos: [], agent_todos: [], active_leases: [], next_action: null },
    explore_graph: null,
  };
  const cqPayload = {
    schema_version: 'change_quality_receipt_verification_v2',
    ok: true, status: 'enabled', enforcement_applied: true, goal_id: goalId,
    scope: { head_commit: HEAD_SHA },
  };
  const readinessPayload = {
    schema_version: 'pull_request_merge_readiness_v0',
    ok: true, ready: true, blocking_reasons: [],
  };
  const sourcesPayload = {
    sources: opts.sources || [
      { id: `wf.${FEATURE}.prd`, freshness: 'current', revision: 'r1' },
      { id: `wf.${FEATURE}.design`, freshness: 'current', revision: 'r1' },
      { id: `wf.${FEATURE}.contract`, freshness: 'current', revision: 'r1' },
      { id: `wf.${FEATURE}.evidence.main`, freshness: 'current', revision: 'r1' },
    ],
    next_offset: null,
  };
  return { dir, goalId, lockedSha, todos, statusPayload, cqPayload, readinessPayload, sourcesPayload };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('cmdStatusNext parallel probes and guardrails', () => {
  test('pre-PR feature runs independent probes concurrently, calls ctx.branch() <= 1, skips 100-PR fallback, and routes output via ctx.out', async () => {
    const fx = makeFixture();
    try {
      let active = 0;
      let maxConcurrency = 0;
      let branchCalls = 0;
      let outBuf = '';
      let errBuf = '';
      const ghCalls = [];

      const gh = createGhClient({
        cwd: fx.dir,
        execGh: async (args) => {
          ghCalls.push(args.slice());
          active += 1;
          maxConcurrency = Math.max(maxConcurrency, active);
          await delay(40);
          active -= 1;
          return { status: 0, stdout: '[]', stderr: '' };
        },
      });

      const stdoutFn = (s) => { outBuf += s; };
      const stderrFn = (s) => { errBuf += s; };
      const ctx = new FlowContext({
        cwd: fx.dir,
        env: { ...process.env, LOOPX_REGISTRY: path.join(fx.dir, '.loopx', 'registry.json') },
        stdout: stdoutFn,
        stderr: stderrFn,
        gh,
      });
      ctx.loopx.available = true;
      const origBranch = ctx.branch.bind(ctx);
      ctx.branch = (b) => {
        if (b === undefined) branchCalls += 1;
        return origBranch(b);
      };
      ctx.runNodeModule = () => {
        throw new Error('must not spawn child node process for status-next.js');
      };

      const runMock = async (args) => {
        // Verify ctx.stdout and ctx.stderr are never mutated during concurrent probes
        assert.strictEqual(ctx.stdout, stdoutFn, 'ctx.stdout must not be mutated during probes');
        assert.strictEqual(ctx.stderr, stderrFn, 'ctx.stderr must not be mutated during probes');
        active += 1;
        maxConcurrency = Math.max(maxConcurrency, active);
        await delay(40);
        active -= 1;
        const joined = args.join(' ');
        if (joined.includes('todo list')) return { status: 0, stdout: JSON.stringify(fx.todos), stderr: '' };
        if (joined.includes('--include-task-graph')) return { status: 0, stdout: JSON.stringify(fx.statusPayload), stderr: '' };
        if (joined.includes('change-quality verify')) return { status: 0, stdout: JSON.stringify(fx.cqPayload), stderr: '' };
        if (joined.includes('authority-sources')) return { status: 0, stdout: JSON.stringify(fx.sourcesPayload), stderr: '' };
        return { status: 1, stdout: '', stderr: `unexpected loopx args: ${joined}` };
      };
      ctx.loopx.runAsync = runMock;
      ctx.gitAsync = async () => {
        active += 1;
        maxConcurrency = Math.max(maxConcurrency, active);
        await delay(40);
        active -= 1;
        return { status: 0, stdout: `${HEAD_SHA}\n`, stderr: '', error: undefined };
      };

      const rc = await cmdStatusNext(ctx, [FEATURE, '--format', 'json']);
      assert.strictEqual(rc, 0, `expected exit 0, stderr=${errBuf}, out=${outBuf}`);
      assert.ok(maxConcurrency >= 4, `expected concurrent probes (maxConcurrency >= 4), got ${maxConcurrency}`);
      assert.ok(branchCalls <= 1, `expected ctx.branch() called at most once, got ${branchCalls}`);

      // Verify targeted server-side search fallback replaced the 100-PR repo-wide scan
      assert.strictEqual(ghCalls.length, 2, `expected primary head query + targeted search fallback, got ${JSON.stringify(ghCalls)}`);
      assert.ok(!ghCalls.some((a) => a.includes('--limit') && a.includes('100')), 'must never call listPrsByHead("", "all", 100)');
      const fallback = ghCalls[1];
      assert.ok(fallback.includes('--search'), `fallback must use --search: ${JSON.stringify(fallback)}`);
      assert.ok(fallback.includes(`head:feature/${FEATURE}/`), `fallback must scope search to head:feature/${FEATURE}/`);
      assert.ok(fallback.includes('30'), `fallback limit must be 30: ${JSON.stringify(fallback)}`);

      const json = JSON.parse(outBuf);
      assert.strictEqual(json.schema_version, 'loopx_flow_status_next_v1');
      assert.strictEqual(json.result, 'SUCCESS');
      assert.strictEqual(json.segments.authorities.gate1_contract.status, 'ok');
      assert.strictEqual(json.segments.authorities.github_pr.status, 'absent');
      assert.deepStrictEqual(json.drift_alarms, []);
    } finally {
      h.cleanup(fx.dir);
    }
  });

  test('server-side search fallback applies exact client-side branch prefix filter and chains pr-review + in-memory alerts', async () => {
    const fx = makeFixture();
    try {
      let outBuf = '';
      const prReviewCalls = [];
      const gh = createGhClient({
        cwd: fx.dir,
        execGh: async (args) => {
          if (args.includes('--head')) return { status: 0, stdout: '[]', stderr: '' };
          if (args.includes('--search')) {
            return {
              status: 0,
              stdout: JSON.stringify([
                // False prefix match that must be excluded by exact client-side filter
                { number: 99, state: 'OPEN', isDraft: false, url: 'https://example.test/pr/99', headRefOid: HEAD_SHA, reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', headRefName: `feature/${FEATURE}-other/s1` },
                // True slice branch match
                { number: 42, state: 'OPEN', isDraft: false, url: 'https://example.test/pr/42', headRefOid: HEAD_SHA, reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', headRefName: `feature/${FEATURE}/s1` },
              ]),
              stderr: '',
            };
          }
          return { status: 0, stdout: '[]', stderr: '' };
        },
      });
      const ctx = new FlowContext({
        cwd: fx.dir,
        env: { ...process.env, LOOPX_REGISTRY: path.join(fx.dir, '.loopx', 'registry.json') },
        stdout: (s) => { outBuf += s; },
        stderr: () => {},
        gh,
      });
      ctx.loopx.available = true;
      ctx.loopx.runAsync = async (args) => {
        const joined = args.join(' ');
        if (joined.includes('todo list')) return { status: 0, stdout: JSON.stringify(fx.todos), stderr: '' };
        if (joined.includes('--include-task-graph')) return { status: 0, stdout: JSON.stringify(fx.statusPayload), stderr: '' };
        if (joined.includes('change-quality verify')) return { status: 0, stdout: JSON.stringify(fx.cqPayload), stderr: '' };
        if (joined.includes('authority-sources')) return { status: 0, stdout: JSON.stringify(fx.sourcesPayload), stderr: '' };
        if (joined.includes('pr-review') && joined.includes('--check-merge-readiness')) {
          prReviewCalls.push(args.slice());
          return { status: 0, stdout: JSON.stringify(fx.readinessPayload), stderr: '' };
        }
        return { status: 1, stdout: '', stderr: joined };
      };
      ctx.gitAsync = async () => ({ status: 0, stdout: `${HEAD_SHA}\n`, stderr: '', error: undefined });

      const rc = await cmdStatusNext(ctx, [FEATURE, '--format', 'json']);
      assert.strictEqual(rc, 0, outBuf);
      const json = JSON.parse(outBuf);
      assert.strictEqual(json.branch, `feature/${FEATURE}/s1`);
      assert.strictEqual(json.segments.authorities.github_pr.data.number, 42);
      assert.strictEqual(json.segments.authorities.pr_review.status, 'ok');
      assert.strictEqual(prReviewCalls.length, 1);
      assert.ok(prReviewCalls[0].includes(`42@${HEAD_SHA}`));
      // In-memory alert evaluation must detect missing PR #42 & review #42 authority sources
      assert.ok(json.drift_alarms.some((a) => a.detail.includes(`wf:${FEATURE}:pr:42`)));
      assert.ok(json.drift_alarms.some((a) => a.detail.includes(`wf:${FEATURE}:review:42`)));
    } finally {
      h.cleanup(fx.dir);
    }
  });

  test('try/finally restores ctx.env and removes privateDir when a concurrent probe rejects', async () => {
    const fx = makeFixture();
    try {
      const origTmp = process.env.LOOPX_TMP_DIR;
      const env = { ...process.env, LOOPX_REGISTRY: path.join(fx.dir, '.loopx', 'registry.json') };
      let createdDir = '';
      const ctx = new FlowContext({
        cwd: fx.dir,
        env,
        stdout: () => {},
        stderr: () => {},
        gh: createGhClient({
          cwd: fx.dir,
          execGh: async () => { throw new Error('simulated gh rejection'); },
        }),
      });
      const origRunDir = ctx.runDir.bind(ctx);
      ctx.runDir = (prefix) => {
        createdDir = origRunDir(prefix);
        return createdDir;
      };
      ctx.gitAsync = async () => { throw new Error('boom'); };

      await assert.rejects(() => cmdStatusNext(ctx, [FEATURE, '--format', 'json']), /boom/);
      assert.strictEqual(ctx.env, env, 'ctx.env must be restored in finally');
      assert.strictEqual(ctx.env.LOOPX_TMP_DIR, origTmp);
      assert.ok(createdDir && !fs.existsSync(createdDir), 'privateDir must be deleted in finally');
    } finally {
      h.cleanup(fx.dir);
    }
  });
});

describe('Async adapter methods and exported probe helpers', () => {
  test('GhClient tryExecAsync, listPrsByHeadAsync, and searchPrsAsync support sync/async execGhImpl and deduplicate inflight calls', async () => {
    let calls = 0;
    const gh = createGhClient({
      cwd: process.cwd(),
      execGh: async (args) => {
        calls += 1;
        await delay(25);
        return { status: 0, stdout: JSON.stringify([{ number: 7, headRefName: args[args.length - 1] }]), stderr: '' };
      },
    });
    const [a, b] = await Promise.all([
      gh.listPrsByHeadAsync('feature/x', 'all', 30),
      gh.listPrsByHeadAsync('feature/x', 'all', 30),
    ]);
    assert.strictEqual(calls, 1, 'concurrent identical listPrsByHeadAsync calls must deduplicate');
    assert.deepStrictEqual(a, b);
    assert.strictEqual(a.ok, true);

    const search = await gh.searchPrsAsync('head:feature/x/', 'all', 30);
    assert.strictEqual(search.ok, true);
    assert.strictEqual(calls, 2);

    // Sync execGhImpl failure handling
    const ghSyncFail = createGhClient({
      cwd: process.cwd(),
      execGh: () => ({ status: 1, stdout: '', stderr: 'HTTP 401' }),
    });
    const fail = await ghSyncFail.tryExecAsync(['pr', 'list']);
    assert.strictEqual(fail.ok, false);
    assert.strictEqual(fail.status, 1);
    assert.match(fail.stderr, /401/);
  });

  test('LoopxAdapter runAsync and readJsonAsync handle success, non-zero exit, and schema drift', async () => {
    const adapter = createLoopxAdapter({ cwd: process.cwd(), bin: process.execPath });
    const ok = await adapter.runAsync(['-e', 'process.stdout.write("hello")']);
    assert.strictEqual(ok.status, 0);
    assert.strictEqual(ok.stdout, 'hello');

    const fail = await adapter.runAsync(['-e', 'process.stderr.write("bad"); process.exit(3);']);
    assert.strictEqual(fail.status, 3);
    assert.strictEqual(fail.stderr, 'bad');

    const drift = await adapter.readJsonAsync('status', ['-e', 'process.stdout.write(JSON.stringify({ wrong: true }))']);
    assert.notStrictEqual(drift.status, 0);
    assert.strictEqual(drift.payload, null);
  });

  test('exported async probe helpers exist on approve, auth-gate, and evidence-builder', () => {
    assert.strictEqual(typeof verifyContractStageAsync, 'function');
    assert.strictEqual(typeof gate1UserGateEvidenceAsync, 'function');
    assert.strictEqual(typeof gate1VerifyAuthorizationAsync, 'function');
    assert.strictEqual(typeof evaluateArtifactAlerts, 'function');
    const alerts = evaluateArtifactAlerts({ supported: true, sources: [] }, { feature: 'demo', prNumber: '5' });
    assert.ok(alerts.some((a) => a.detail.includes('wf:demo:pr:5')));
  });
});
