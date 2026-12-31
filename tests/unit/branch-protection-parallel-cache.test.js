'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const bp = require('../../lib/workflows/branch-protection');
const bpCache = require('../../lib/workflows/branch-protection-cache');
const { createGhClient } = require('../../lib/adapters/gh');
const { runDoctor } = require('../../lib/workflows/doctor');
const h = require('./helpers/m0-sandbox');
const gate2 = require('./helpers/adr-0012-gate2-helper');

const COMPLIANT_INDEPENDENT_PROTECTION = {
  required_status_checks: { strict: true, contexts: ['Four Gates', 'Proof Freshness'] },
  required_pull_request_reviews: {
    required_approving_review_count: 1,
    dismiss_stale_reviews: true,
    require_last_push_approval: true,
  },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};

const COMPLIANT_SINGLE_OWNER_PROTECTION = {
  required_status_checks: { strict: true, contexts: ['Four Gates'] },
  required_pull_request_reviews: {
    required_approving_review_count: 0,
    require_code_owner_reviews: false,
  },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};

const COMPLIANT_RULESET_INDEPENDENT = [
  {
    type: 'required_status_checks',
    parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: [{ context: 'Four Gates' }, { context: 'Proof Freshness' }],
    },
  },
  {
    type: 'pull_request',
    parameters: {
      required_approving_review_count: 1,
      dismiss_stale_reviews_on_push: true,
      require_last_push_approval: true,
    },
  },
  { type: 'non_fast_forward' },
  { type: 'deletion' },
];

function makeGitSandbox(prefix, mode = 'independent') {
  const dir = h.makeSandbox(prefix);
  h.writeConfig(dir, mode, mode === 'single_owner' ? gate2.RISK : undefined);
  return dir;
}

describe('evaluateProtection pure in-memory helper', () => {
  test('classic protection passes for independent and single_owner modes', () => {
    const ind = bp.evaluateProtection({
      protRes: { ok: true, status: 0, stdout: JSON.stringify(COMPLIANT_INDEPENDENT_PROTECTION), stderr: '' },
      rulesRes: { ok: true, status: 0, stdout: '[]', stderr: '' },
      mode: 'independent',
      branch: 'main',
      requireProofFreshness: true,
    });
    assert.equal(ind.ok, true);
    assert.equal(ind.exitCode, 0);
    assert.equal(ind.result.schema_version, 'branch_protection_check_v0');
    assert.deepEqual(ind.result.reasons, []);

    const single = bp.evaluateProtection({
      protRes: { ok: true, status: 0, stdout: JSON.stringify(COMPLIANT_SINGLE_OWNER_PROTECTION), stderr: '' },
      rulesRes: { ok: true, status: 0, stdout: '[]', stderr: '' },
      mode: 'single_owner',
      branch: 'main',
      requireProofFreshness: false,
    });
    assert.equal(single.ok, true);
    assert.equal(single.exitCode, 0);
    assert.deepEqual(single.result.reasons, []);
  });

  test('404 classic protection falls back to ruleset-only protection', () => {
    const res = bp.evaluateProtection({
      protRes: { ok: false, status: 1, stdout: '', stderr: 'gh: Branch not protected (HTTP 404)' },
      rulesRes: { ok: true, status: 0, stdout: JSON.stringify(COMPLIANT_RULESET_INDEPENDENT), stderr: '' },
      mode: 'independent',
      branch: 'main',
      requireProofFreshness: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.result.reasons, []);
  });

  test('404 classic protection with empty rulesets fails closed with protection_missing', () => {
    const res = bp.evaluateProtection({
      protRes: { ok: false, status: 1, stdout: '', stderr: 'HTTP 404 Not Found' },
      rulesRes: { ok: true, status: 0, stdout: '[]', stderr: '' },
      mode: 'independent',
      branch: 'main',
    });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.deepEqual(res.result.reasons, ['protection_missing']);
  });

  test('Proof Freshness drift is detected when requireProofFreshness is true', () => {
    const noPf = {
      ...COMPLIANT_INDEPENDENT_PROTECTION,
      required_status_checks: { strict: true, contexts: ['Four Gates'] },
    };
    const res = bp.evaluateProtection({
      protRes: { ok: true, status: 0, stdout: JSON.stringify(noPf), stderr: '' },
      rulesRes: { ok: true, status: 0, stdout: '[]', stderr: '' },
      mode: 'independent',
      branch: 'main',
      requireProofFreshness: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.ok(res.result.reasons.includes('status_check_proof_freshness_missing'));
  });

  test('non-404 API error fails closed with gh_api_failed', () => {
    const res = bp.evaluateProtection({
      protRes: { ok: false, status: 1, stdout: '', stderr: 'HTTP 500 Internal Server Error' },
      rulesRes: { ok: true, status: 0, stdout: JSON.stringify(COMPLIANT_RULESET_INDEPENDENT), stderr: '' },
      mode: 'independent',
      branch: 'main',
    });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.deepEqual(res.result.reasons, ['gh_api_failed']);
  });

  test('malformed JSON in classic protection fails closed with malformed_protection_json', () => {
    const res = bp.evaluateProtection({
      protRes: { ok: true, status: 0, stdout: '{not-json', stderr: '' },
      rulesRes: { ok: true, status: 0, stdout: '[]', stderr: '' },
      mode: 'independent',
      branch: 'main',
    });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.deepEqual(res.result.reasons, ['malformed_protection_json']);
  });
});

describe('GhClient async helpers (tryExecAsync & getRepoAsync)', () => {
  test('tryExecAsync runs concurrently and tracks _authed, getRepoAsync deduplicates in-flight calls', async () => {
    let repoCalls = 0;
    let activeApi = 0;
    let maxConcurrentApi = 0;
    const gh = createGhClient({
      cwd: process.cwd(),
      execGh: async (args) => {
        if (args[0] === 'repo') {
          repoCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return { status: 0, stdout: 'acme/demo\n', stderr: '' };
        }
        activeApi += 1;
        maxConcurrentApi = Math.max(maxConcurrentApi, activeApi);
        await new Promise((r) => setTimeout(r, 40));
        activeApi -= 1;
        return { status: 0, stdout: '{}', stderr: '' };
      },
    });
    assert.equal(gh._authed, false);
    const [r1, r2] = await Promise.all([gh.getRepoAsync(), gh.getRepoAsync()]);
    assert.equal(r1.ok, true);
    assert.equal(r1.repo, 'acme/demo');
    assert.equal(r2.repo, 'acme/demo');
    assert.equal(repoCalls, 1, 'concurrent getRepoAsync must deduplicate in-flight call');
    assert.equal(gh._authed, true);

    const [a1, a2] = await Promise.all([
      gh.tryExecAsync(['api', 'repos/acme/demo/branches/main/protection']),
      gh.tryExecAsync(['api', 'repos/acme/demo/rules/branches/main']),
    ]);
    assert.equal(a1.ok, true);
    assert.equal(a2.ok, true);
    assert.equal(maxConcurrentApi, 2, 'tryExecAsync calls must overlap concurrently');
  });
});

describe('checkBranchProtectionAsync concurrency, shared caching, and fail-closed guards', () => {
  test('cold check spawns 2 concurrent gh api calls (0 auth/repo when ctx.gh already succeeded) and warm check makes 0 gh calls', async () => {
    const dir = makeGitSandbox('bp-parallel-', 'independent');
    try {
      const calls = [];
      let activeApi = 0;
      let maxConcurrentApi = 0;
      const gh = createGhClient({
        cwd: dir,
        repo: 'owner/repo',
        execGh: async (args) => {
          calls.push(args.join(' '));
          activeApi += 1;
          maxConcurrentApi = Math.max(maxConcurrentApi, activeApi);
          await new Promise((r) => setTimeout(r, 35));
          activeApi -= 1;
          if (args[1].includes('/rules/')) return { status: 0, stdout: '[]', stderr: '' };
          return { status: 0, stdout: JSON.stringify(COMPLIANT_INDEPENDENT_PROTECTION), stderr: '' };
        },
      });
      gh._authed = true;

      const cold = await bp.checkBranchProtectionAsync({ projectRoot: dir, mode: 'independent', branch: 'main', gh });
      assert.equal(cold.ok, true);
      assert.equal(calls.length, 2, `expected exactly 2 gh api calls, got: ${JSON.stringify(calls)}`);
      assert.equal(maxConcurrentApi, 2, 'protection and rulesets calls must execute concurrently');
      assert.ok(calls.every((c) => c.startsWith('api ')), 'no auth or repo calls when ctx.gh is warm');

      const cacheFile = bpCache.resolveCachePath(dir);
      assert.ok(cacheFile && fs.existsSync(cacheFile), 'passing verdict must be persisted in shared cache');

      calls.length = 0;
      const warm = await bp.checkBranchProtectionAsync({ projectRoot: dir, mode: 'independent', branch: 'main', gh });
      assert.equal(warm.ok, true);
      assert.equal(warm.cached, true);
      assert.equal(calls.length, 0, 'warm cache hit must make 0 gh calls');

      const bypassedBp = await bp.checkBranchProtectionAsync({
        projectRoot: dir, mode: 'independent', branch: 'main', gh,
        env: { ...process.env, LOOPX_BP_CACHE: 'off' },
      });
      assert.equal(bypassedBp.ok, true);
      assert.equal(calls.length, 2, 'LOOPX_BP_CACHE=off must bypass cache');

      calls.length = 0;
      const bypassedDoc = await bp.checkBranchProtectionAsync({
        projectRoot: dir, mode: 'independent', branch: 'main', gh,
        env: { ...process.env, LOOPX_DOCTOR_CACHE: 'off' },
      });
      assert.equal(bypassedDoc.ok, true);
      assert.equal(calls.length, 2, 'LOOPX_DOCTOR_CACHE=off must bypass cache');
    } finally {
      h.cleanup(dir);
    }
  });

  test('cache invalidates when proof-freshness.yml presence or config changes', async () => {
    const dir = makeGitSandbox('bp-inv-', 'independent');
    try {
      let calls = 0;
      const gh = createGhClient({
        cwd: dir,
        repo: 'owner/repo',
        execGh: async (args) => {
          calls += 1;
          if (args[1].includes('/rules/')) return { status: 0, stdout: '[]', stderr: '' };
          return { status: 0, stdout: JSON.stringify(COMPLIANT_INDEPENDENT_PROTECTION), stderr: '' };
        },
      });
      gh._authed = true;

      const r1 = await bp.checkBranchProtectionAsync({ projectRoot: dir, mode: 'independent', branch: 'main', gh });
      assert.equal(r1.ok, true);
      assert.equal(calls, 2);

      // Adding proof-freshness.yml must invalidate the fingerprint and trigger a live check.
      const wfDir = path.join(dir, '.github', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      fs.writeFileSync(path.join(wfDir, 'proof-freshness.yml'), 'name: Proof Freshness\n');
      const r2 = await bp.checkBranchProtectionAsync({ projectRoot: dir, mode: 'independent', branch: 'main', gh });
      assert.equal(r2.ok, true);
      assert.equal(calls, 4, 'adding proof-freshness.yml must invalidate cached verdict');
    } finally {
      h.cleanup(dir);
    }
  });

  test('failing branch protection check is NEVER written to shared cache', async () => {
    const dir = makeGitSandbox('bp-nocache-', 'independent');
    try {
      let calls = 0;
      const gh = createGhClient({
        cwd: dir,
        repo: 'owner/repo',
        execGh: async () => {
          calls += 1;
          return { status: 1, stdout: '', stderr: 'HTTP 404 Not Found' };
        },
      });
      gh._authed = true;

      const r1 = await bp.checkBranchProtectionAsync({ projectRoot: dir, mode: 'independent', branch: 'main', gh });
      assert.equal(r1.ok, false);
      assert.equal(calls, 2);

      const cacheFile = bpCache.resolveCachePath(dir);
      assert.equal(Boolean(cacheFile && fs.existsSync(cacheFile)), false, 'failed verdict must not create cache file');

      const r2 = await bp.checkBranchProtectionAsync({ projectRoot: dir, mode: 'independent', branch: 'main', gh });
      assert.equal(r2.ok, false);
      assert.equal(calls, 4, 'subsequent check after failure must hit API again');
    } finally {
      h.cleanup(dir);
    }
  });
});

describe('cmdMerge and runDoctor end-to-end cache sharing and fail-closed regression', () => {
  test('passing checkBranchProtectionAsync (as run by doctor) lets cmdMerge pass with 0 bp gh api calls', async () => {
    const { dir, contractSha } = gate2.setup({
      mode: 'single_owner',
      readiness: JSON.stringify({
        ready: false,
        blocking_reasons: ['current_head_conclusion_not_approval', 'github_review_decision_not_approved'],
      }),
    });
    fs.writeFileSync(path.join(dir, 'comments.json'), gate2.releaseComment(contractSha));
    const bpLogFile = path.join(dir, 'gh-bp-calls.log');
    fs.writeFileSync(bpLogFile, '');

    // Wrap mock gh body to log every protection/rulesets api call.
    const ghBin = path.join(dir, '.mockbin', '.gh.body.sh');
    const origGh = fs.readFileSync(ghBin, 'utf8');
    const inject = 'source "$_d/../gh-vars.sh"\nif [[ "$1" == "api" && ( "$2" == *"/branches/"*"/protection" || "$2" == *"/rules/branches/"* ) ]]; then echo "$*" >> "$_d/../gh-bp-calls.log"; fi';
    const loggedGh = origGh.replace('source "$_d/../gh-vars.sh"', () => inject);
    fs.writeFileSync(ghBin, loggedGh);

    try {
      // 1. Cold check (simulating doctor populating shared cache) -> 2 gh api calls.
      const env = { ...process.env, PATH: `${path.join(dir, '.mockbin')}:${process.env.PATH}` };
      const docBp = await bp.checkBranchProtectionAsync({
        projectRoot: dir, workflowRoot: h.PROJECT_ROOT, mode: 'single_owner', branch: 'main', env, skipAuthCheck: true,
      });
      assert.equal(docBp.ok, true, docBp.stderr);
      const coldCalls = fs.readFileSync(bpLogFile, 'utf8').trim().split('\n').filter(Boolean);
      assert.equal(coldCalls.length, 2, `cold check should make 2 gh api calls, got: ${JSON.stringify(coldCalls)}`);

      // 2. Warm cmdMerge within cache TTL -> 0 branch-protection gh api calls!
      fs.writeFileSync(bpLogFile, '');
      const mergeRes = h.run(dir, ['merge', '1', gate2.FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.equal(mergeRes.status, 0, mergeRes.stdout + mergeRes.stderr);
      const warmCalls = fs.readFileSync(bpLogFile, 'utf8').trim().split('\n').filter(Boolean);
      assert.equal(warmCalls.length, 0, `warm merge should make 0 bp gh api calls, got: ${JSON.stringify(warmCalls)}`);
    } finally {
      h.cleanup(dir);
    }
  });

  test('failing branch protection is never cached and always blocks cmdMerge with exit code 1', () => {
    const { dir } = gate2.setup({ mode: 'independent', bpExit: 1 });
    try {
      const r1 = h.run(dir, ['merge', '1', gate2.FEATURE]);
      assert.equal(r1.status, 1, r1.stdout + r1.stderr);
      assert.match(r1.stderr + r1.stdout, /分支保护/);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
      const cacheFile = bpCache.resolveCachePath(dir);
      assert.equal(Boolean(cacheFile && fs.existsSync(cacheFile)), false, 'failed merge check must never write cache');

      const r2 = h.run(dir, ['merge', '1', gate2.FEATURE]);
      assert.equal(r2.status, 1, r2.stdout + r2.stderr);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
    } finally {
      h.cleanup(dir);
    }
  });

  test('runDoctor never caches failed branch protection and spawns at most 2 bp gh api calls with 0 bp auth calls', async () => {
    const dir = makeGitSandbox('bp-doc-', 'independent');
    const ghLog = path.join(dir, 'doctor-gh.log');
    fs.writeFileSync(ghLog, '');
    try {
      // Minimal passing git repo + package.json for preflight.
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
        name: 'doc-test',
        scripts: { typecheck: 'echo ok', lint: 'echo ok', build: 'echo ok', test: 'echo ok' },
      }));
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/owner/repo.git']);
      h.mockLoopx(dir, [
        'if [[ "$1" == "doctor" ]]; then echo \'{"ok":true,"checks":[{"id":"installed_required_skills","ok":true,"applicable":false},{"id":"installed_required_skill_routes","ok":true,"applicable":false}]}\'; exit 0; fi',
        'if [[ "$*" == *"status"* ]]; then echo \'{"schema_version":"0.1","goals":[]}\'; exit 0; fi',
        'exit 0',
      ].join('\n'));
      h.mockGh(dir, [
        'echo "$*" >> "$_d/../doctor-gh.log"',
        'if [[ "$1" == "auth" && "$2" == "status" ]]; then exit 0; fi',
        'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
        'if [[ "$1" == "api" && "$2" == "rate_limit" ]]; then echo \'{"resources":{"core":{"limit":5000,"remaining":4999}}}\'; exit 0; fi',
        'if [[ "$1" == "api" && "$2" == *"/branches/"*"/protection" ]]; then echo "HTTP 404 Not Found" >&2; exit 1; fi',
        'if [[ "$1" == "api" && "$2" == *"/rules/branches/"* ]]; then echo "[]"; exit 0; fi',
        'exit 0',
      ].join('\n'));
      const env = {
        ...process.env,
        HOME: dir,
        PATH: `${path.join(dir, '.mockbin')}:${process.env.PATH}`,
        LOOPX_BIN: path.join(dir, '.mockbin', 'loopx'),
        LOOPX_CAPABILITY_CACHE: 'off',
      };
      let out = '';
      await runDoctor({ projectRoot: dir, workflowRoot: h.PROJECT_ROOT, env, stdout: (s) => { out += s; }, stderr: () => {} });
      const bpCacheFile = bpCache.resolveCachePath(dir);
      assert.equal(Boolean(bpCacheFile && fs.existsSync(bpCacheFile)), false, 'doctor must not write failed bp verdict to shared cache');
      const ghCalls = fs.readFileSync(ghLog, 'utf8').trim().split('\n').filter(Boolean);
      const bpApiCalls = ghCalls.filter((c) => c.includes('/branches/') && (c.includes('/protection') || c.includes('/rules/')));
      assert.equal(bpApiCalls.length, 2, `doctor cold bp check must spawn 2 gh api calls, got: ${JSON.stringify(bpApiCalls)}`);
      // preflight (1) + doctor ghAuth probe (1) = 2; branch-protection adds 0 duplicate auth calls.
      assert.equal(ghCalls.filter((c) => c === 'auth status').length, 2, 'branch-protection must not add a 3rd gh auth status call');
      assert.match(out, /分支保护未满足/);
    } finally {
      h.cleanup(dir);
    }
  });
});
