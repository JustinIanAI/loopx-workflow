const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { copyWorkflowRuntime } = require('./helpers/copy-workflow-runtime');
const { countReviewRounds } = require('../../lib/review-governance');
const { evaluate: evaluateProofFreshness } = require('../../scripts/prove-freshness');

const ROOT = path.resolve(__dirname, '../..');

function makePrng(seed = 20261208) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCliSandbox({ branch = 'fast-fix/issue-99-1700000', prAuthor = 'alice', reviewAuthor = 'bob', reviewBody = '', prBody = '', comments = [] } = {}) {
  const tmpRoot = process.env.LOOPX_TMP_DIR || path.join(ROOT, '.loopx/tmp');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'inv-prop-'));
  copyWorkflowRuntime(ROOT, dir);
  fs.mkdirSync(path.join(dir, '.mockbin'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.loopx/tmp'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.loopx/\n.mockbin/\n');
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'independent',
    review: { max_rounds: 3 },
  }));
  fs.writeFileSync(path.join(dir, 'README.md'), '# inv\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  execFileSync('git', ['checkout', '-qb', branch], { cwd: dir });
  const headOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({ schema_version: '0.1', goals: [] }));
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), `#!/usr/bin/env bash
if [[ "$1" == "--version" ]]; then echo "loopx 2.4.2"; exit 0; fi
if [[ "$1" == "--format" && "$2" == "json" && "$3" == "status" ]]; then
  echo '{"projection_envelope":{"schema_version":"loopx_projection_envelope_v0"},"registry":"'"${dir}/.loopx/registry.json"'"}'
  exit 0
fi
if [[ "$1" == "pr-review" && "$2" == "--help" ]]; then echo "usage: loopx pr-review --check-merge-readiness --check-result --format json"; exit 0; fi
if [[ "$1" == "pr-review" && "$2" == "--check-merge-readiness" ]]; then echo '{"ready":true,"blocking_reasons":[]}'; exit 0; fi
if [[ "$1" == "goal-lifecycle" && "$2" == "--help" ]]; then echo "usage: loopx goal-lifecycle stop --goal-id --execute"; exit 0; fi
if [[ "$1" == "goal-lifecycle" ]]; then echo '{"ok":true}'; exit 0; fi
if [[ "$1" == "change-quality" && "$2" == "--help" ]]; then echo "usage: loopx change-quality prepare|record|verify --goal-id --base-ref --strict"; exit 0; fi
if [[ "$1" == "change-quality" && "$3" == "verify" ]]; then echo '{"schema_version":"change_quality_receipt_verification_v2","ok":false}'; exit 1; fi
exit 0
`, { mode: 0o755 });

  const prViewPayload = {
    number: 10,
    url: 'https://example.invalid/pr/10',
    state: 'OPEN',
    isDraft: false,
    headRefOid: headOid,
    headRefName: branch,
    baseRefName: 'main',
    author: { login: prAuthor },
    reviewDecision: 'APPROVED',
    body: prBody,
    reviews: [{ author: { login: reviewAuthor }, state: 'APPROVED', commit: { oid: headOid }, body: reviewBody }],
    comments,
  };
  fs.writeFileSync(path.join(dir, '.mockbin/gh-data.json'), JSON.stringify({ prViewPayload, comments }));
  fs.writeFileSync(path.join(dir, '.mockbin/gh'), `#!/usr/bin/env node
const fs = require('fs');
const data = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, '.mockbin/gh-data.json'))}, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'repo' && args[1] === 'view') { console.log('owner/repo'); process.exit(0); }
if (args[0] === 'api' && args[1].includes('/rulesets')) { console.log('[]'); process.exit(0); }
if (args[0] === 'api' && args[1].includes('/protection')) { console.log('{"required_status_checks":{"strict":true,"contexts":["ci"]},"required_pull_request_reviews":{"required_approving_review_count":1},"enforce_admins":{"enabled":true}}'); process.exit(0); }
if (args[0] === 'api' && args[1].includes('/comments')) { console.log(JSON.stringify(data.comments)); process.exit(0); }
if (args[0] === 'pr' && args[1] === 'list') { console.log(JSON.stringify([data.prViewPayload])); process.exit(0); }
if (args[0] === 'pr' && args[1] === 'view') {
  if (args.includes('--jq') && args[args.indexOf('--jq') + 1].includes('reviews')) {
    const p = data.prViewPayload;
    console.log(JSON.stringify([p.author.login, p.reviewDecision, String(p.isDraft), p.reviews]));
    process.exit(0);
  }
  if (args.includes('--jq') && args[args.indexOf('--jq') + 1] === '.comments[].body') {
    if (process.env.MOCK_GH_COMMENTS_FAIL === '1') process.exit(1);
    for (const c of data.comments) console.log(c.body || '');
    process.exit(0);
  }
  console.log(JSON.stringify(data.prViewPayload));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'merge') { console.log('MERGED'); process.exit(0); }
process.exit(0);
`, { mode: 0o755 });

  return { dir, headOid };
}

test('V1 counterexample: merge must fail closed on unclassified orphan branch (fast-fix/issue-* without markers)', () => {
  const { dir } = makeCliSandbox({ branch: 'fast-fix/issue-99-1700000', prBody: 'plain pr' });
  try {
    const env = {
      ...process.env,
      PATH: `${path.join(dir, '.mockbin')}:${process.env.PATH}`,
      LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1',
    };
    const r = spawnSync(path.join(dir, 'bin/loopx-flow'), ['merge', '10'], { cwd: dir, env, encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, `Unclassified branch must not bypass Gate1/Receipt and merge! stdout=${r.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V2 counterexample: countReviewRounds & pr_review_rounds ignore fenced code blocks and fail closed on gh error', () => {
  const fenced = [
    'Example:',
    '```markdown',
    '<!-- loopx-flow:review:10@1111111 -->',
    '<!-- loopx-flow:review:10@2222222 -->',
    '```',
    '<!-- loopx-flow:review:10@3333333 -->',
  ].join('\n');
  assert.strictEqual(countReviewRounds([fenced], 10), 1);

  const { dir } = makeCliSandbox({ branch: 'fix/issue-99', comments: [{ body: '<!-- loopx-flow:review:10@aaaaaaa -->' }] });
  try {
    const env = {
      ...process.env,
      PATH: `${path.join(dir, '.mockbin')}:${process.env.PATH}`,
      MOCK_GH_COMMENTS_FAIL: '1',
    };
    const r = spawnSync('bash', ['-c', `
      set -euo pipefail
      pr_comments_bodies_json() { gh pr view "$1" --json comments --jq '.comments[].body'; }
      eval "$(awk '/^pr_review_rounds\\(\\)/,/^}/' "${path.join(dir, 'lib/workflows/shell/common.sh')}")"
      pr_review_rounds 10
    `], { cwd: dir, env, encoding: 'utf8' });
    assert.strictEqual(r.stdout.trim(), 'ERR', `pr_review_rounds must emit ERR on gh failure, got ${JSON.stringify(r.stdout)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V3 counterexample: mode_a_review_ok rejects case-variant self-approval (Alice vs alice)', () => {
  const { dir, headOid } = makeCliSandbox({ branch: 'feature/case-test', prAuthor: 'Alice', reviewAuthor: 'alice' });
  try {
    const env = { ...process.env, PATH: `${path.join(dir, '.mockbin')}:${process.env.PATH}` };
    const r = spawnSync('bash', ['-c', `
      set -euo pipefail
      eval "$(awk '/^mode_a_review_ok\\(\\)/,/^}/' "${path.join(dir, 'lib/workflows/shell/common.sh')}")"
      mode_a_review_ok 10 ${headOid}
    `], { cwd: dir, env, encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, 'Case-variant self-approval (Alice vs alice) must be rejected!');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V4 counterexample: gate_comment_author rejects duplicate contract_sha key overwrite and fenced marker', () => {
  const { dir, headOid } = makeCliSandbox({ branch: 'feature/v4-test' });
  try {
    const comments = [
      {
        user: { login: 'Bob' },
        author: { login: 'Bob' },
        body: [
          '<!-- loopx-flow:gate1-authorization:v4-test@deadbeef -->',
          'gate=1; mode=independent; approver=Bob; contract_sha=fake; contract_sha=deadbeef; spec_commit=' + headOid,
        ].join('\n'),
      },
    ];
    const env = { ...process.env, COMMENTS_JSON: JSON.stringify(comments) };
    const r = spawnSync('bash', ['-c', `
      set -euo pipefail
      eval "$(awk '/^gate_comment_author\\(\\)/,/^}/' "${path.join(dir, 'lib/workflows/shell/common.sh')}")"
      gate_comment_author "$COMMENTS_JSON" "<!-- loopx-flow:gate1-authorization:v4-test@deadbeef -->" neq "alice" approver gate=1 mode=independent contract_sha=deadbeef spec_commit=${headOid}
    `], { cwd: dir, env, encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, 'Duplicate contract_sha= overwrite must fail closed!');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6 counterexample: re-entrant archive with LOOPX_FLOW_MERGE_SKIP_GIT_SYNC=1 must not nest specs/archive/<f>/<f>', () => {
  const { dir } = makeCliSandbox({ branch: 'feature/v6-nest', prAuthor: 'alice', reviewAuthor: 'bob' });
  try {
    const feature = 'v6-nest';
    fs.mkdirSync(path.join(dir, 'specs/features', feature), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs/features', feature, '00-INDEX.md'), '# src\n');
    fs.mkdirSync(path.join(dir, 'specs/archive', feature), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs/archive', feature, '00-INDEX.md'), '# archived\n');
    const env = { ...process.env, LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' };
    const r = spawnSync('bash', ['-c', `
      set -euo pipefail
      PROJECT_ROOT="${dir}"
      RED="" GREEN="" YELLOW="" NC=""
      write_archive_state_snapshot() { :; }
      feature="${feature}"; goal_id="v6-nest-goal"; failed=0
      step_names=(); step_states=(); step_details=()
      eval "$(awk 'NR>=5621 && NR<=5638' "${path.join(dir, 'bin/loopx-flow')}")"
    `], { cwd: dir, env, encoding: 'utf8' });
    assert.strictEqual(
      fs.existsSync(path.join(dir, 'specs/archive', feature, feature)),
      false,
      `Archive created nested directory specs/archive/${feature}/${feature} (status=${r.status})`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Property test (120 seeded transitions): VerifyTree L1 leaf verdicts fail closed on invalid proof states', () => {
  const rand = makePrng(20261208);
  for (let i = 0; i < 120; i += 1) {
    const hasSteps = rand() > 0.25;
    const statusPool = ['passed', 'failed', 'unavailable', 'verified_unreachable', 'not_applicable', 'bogus'];
    const overallPool = ['passed', 'failed', 'partial', 'unknown'];
    const steps = hasSteps
      ? Array.from({ length: 1 + Math.floor(rand() * 3) }, (_, idx) => {
          const st = statusPool[Math.floor(rand() * statusPool.length)];
          const hasReason = rand() > 0.5;
          return { id: `s${idx}`, status: st, ...(hasReason ? { reason: 'cond' } : {}) };
        })
      : undefined;
    const overall = rand() > 0.2 ? overallPool[Math.floor(rand() * overallPool.length)] : undefined;
    const proof = {
      scope_fingerprint: 'fp1',
      bound_head: 'h1',
      ...(steps ? { steps } : {}),
      ...(overall !== undefined ? { overall_status: overall } : {}),
    };

    const allStepsOk = Array.isArray(steps) && steps.length > 0 && steps.every((s) => (
      s.status === 'passed' || (s.status === 'not_applicable' && Boolean(s.reason))
    ));
    const shouldPass = allStepsOk && overall === 'passed';

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-prop-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmp });
      execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: tmp });
      execFileSync('git', ['config', 'user.name', 't'], { cwd: tmp });
      fs.mkdirSync(path.join(tmp, 'specs/archive/verification-harness/proofs'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'specs/archive/verification-harness/proofs/cli-surface-proof.json'), JSON.stringify(proof));
      execFileSync('git', ['add', '-A'], { cwd: tmp });
      execFileSync('git', ['commit', '-qm', 'proof'], { cwd: tmp });
      const res = evaluateProofFreshness(tmp, 'verification-harness');
      if (!shouldPass) {
        assert.notStrictEqual(res.exitCode, 0, `Invalid VerifyTree L1 proof must never pass: ${JSON.stringify(proof)}`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
