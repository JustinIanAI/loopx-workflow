const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { createFakeBin } = require('./helpers/fake-adapters');
const m0 = require('./helpers/m0-sandbox');
const ratchet = require('../../scripts/l0-ratchet');
const auth = require('../../lib/workflows/auth-gate');

const sandbox = createHermeticRepo({ prefix: 'fastpath-' });
const PROJECT_ROOT = sandbox.root;
const REAL_ROOT = path.resolve(__dirname, '../..');
const RATCHET_SCRIPT = path.join(REAL_ROOT, 'scripts/l0-ratchet.js');
const FAST_FIX_SCRIPT = path.join(PROJECT_ROOT, 'scripts/fast-fix-push.sh');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const BRANCH_PROTECTION_MODULE = path.join(PROJECT_ROOT, 'lib/workflows/branch-protection.js');
const CONFIG_PATH = path.join(PROJECT_ROOT, 'loopx-workflow.config.json');
const PROOF_FRESHNESS_WORKFLOW = path.join(PROJECT_ROOT, '.github/workflows/proof-freshness.yml');

test.after(() => sandbox.cleanup());

const INDEPENDENT_PROTECTION = {
  required_status_checks: { strict: true, contexts: ['Four Gates', 'Proof Freshness'] },
  required_pull_request_reviews: {
    dismiss_stale_reviews: true,
    require_last_push_approval: true,
    required_approving_review_count: 1
  },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false }
};

const SINGLE_OWNER_WITH_REVIEWS = {
  required_status_checks: { strict: true, contexts: ['Four Gates', 'Proof Freshness'] },
  required_pull_request_reviews: { required_approving_review_count: 1 },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false }
};

function configContent(mode) {
  const config = {
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: mode
  };
  if (mode === 'single_owner') {
    config.single_owner_risk_acceptance = {
      accepted_by: 'mock-owner',
      accepted_at: '2026-01-01T00:00:00Z'
    };
  }
  return JSON.stringify(config, null, 2) + '\n';
}

function withBaseTreeOverride(fn, mutator) {
  const prevMain = execFileSync('git', ['-C', PROJECT_ROOT, 'rev-parse', 'refs/remotes/origin/main'], { encoding: 'utf8' }).trim();
  const prevMaster = execFileSync('git', ['-C', PROJECT_ROOT, 'rev-parse', 'refs/remotes/origin/master'], { encoding: 'utf8' }).trim();
  const tmpIdx = path.join(PROJECT_ROOT, '.git', `fp-idx-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    const envIdx = { ...process.env, GIT_INDEX_FILE: tmpIdx };
    execFileSync('git', ['-C', PROJECT_ROOT, 'read-tree', prevMain], { env: envIdx, stdio: 'ignore' });
    mutator(envIdx);
    const tree = execFileSync('git', ['-C', PROJECT_ROOT, 'write-tree'], { env: envIdx, encoding: 'utf8' }).trim();
    const commit = execFileSync(
      'git',
      ['-C', PROJECT_ROOT, 'commit-tree', tree, '-p', prevMain, '-m', 'test: base override'],
      { encoding: 'utf8' }
    ).trim();
    execFileSync('git', ['-C', PROJECT_ROOT, 'update-ref', 'refs/remotes/origin/main', commit], { stdio: 'ignore' });
    execFileSync('git', ['-C', PROJECT_ROOT, 'update-ref', 'refs/remotes/origin/master', commit], { stdio: 'ignore' });
    return fn();
  } finally {
    try { fs.rmSync(tmpIdx, { force: true }); } catch (_) {}
    execFileSync('git', ['-C', PROJECT_ROOT, 'update-ref', 'refs/remotes/origin/main', prevMain], { stdio: 'ignore' });
    execFileSync('git', ['-C', PROJECT_ROOT, 'update-ref', 'refs/remotes/origin/master', prevMaster], { stdio: 'ignore' });
  }
}

// 临时写入仓库根配置及可信基线 origin/main；无论成功与否都恢复原状
function withConfig(mode, fn) {
  const existed = fs.existsSync(CONFIG_PATH);
  const original = existed ? fs.readFileSync(CONFIG_PATH, 'utf8') : null;
  fs.writeFileSync(CONFIG_PATH, configContent(mode));
  try {
    return withBaseTreeOverride(fn, (envIdx) => {
      const blob = execFileSync('git', ['-C', PROJECT_ROOT, 'hash-object', '-w', CONFIG_PATH], { encoding: 'utf8' }).trim();
      execFileSync('git', ['-C', PROJECT_ROOT, 'update-index', '--add', '--cacheinfo', `100644,${blob},loopx-workflow.config.json`], { env: envIdx, stdio: 'ignore' });
    });
  } finally {
    try {
      if (existed && original !== null) {
        fs.writeFileSync(CONFIG_PATH, original);
      } else if (fs.existsSync(CONFIG_PATH)) {
        fs.unlinkSync(CONFIG_PATH);
      }
    } catch (_) {
      // 清理失败不应掩盖断言结果
    }
  }
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    // best effort
  }
}

// 唯一临时目录中的 mock gh：auth/repo 成功，api 返回指定保护 JSON
function createMockGh(protection) {
  const dir = makeTempDir('loopx-fastpath-protection-');
  const protectionFile = path.join(dir, 'protection.json');
  fs.writeFileSync(protectionFile, JSON.stringify(protection, null, 2) + '\n');

  const script = [
    'set -euo pipefail',
    'case "${1:-}" in',
    '  auth) exit 0 ;;',
    '  repo) echo "mock-owner/mock-repo" ;;',
    '  api) cat "${MOCK_PROTECTION_FILE:?}" ;;',
    '  *) echo "mock gh: unhandled: $*" >&2; exit 1 ;;',
    'esac'
  ].join('\n');
  createFakeBin(dir, 'gh', script);
  return { dir, protectionFile };
}

// 构造一个不含 gh 的 PATH：仅提供脚本所需 bash / dirname / git / node
function createPathWithoutGh() {
  const dir = makeTempDir('loopx-nogh-bin-');
  const bashPath = fs.existsSync('/bin/bash') ? '/bin/bash' : '/usr/bin/bash';
  const dirnamePath = fs.existsSync('/usr/bin/dirname') ? '/usr/bin/dirname' : '/bin/dirname';
  const gitPath = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : '/bin/git';
  fs.symlinkSync(bashPath, path.join(dir, 'bash'));
  fs.symlinkSync(dirnamePath, path.join(dir, 'dirname'));
  fs.symlinkSync(gitPath, path.join(dir, 'git'));
  fs.symlinkSync(process.execPath, path.join(dir, 'node'));
  return dir;
}

function runCheck(options) {
  const env = Object.assign({}, sandbox.env);
  // 宿主的 C.UTF-8 在缺少 locale 的机器上会让 bash 向 stderr 打 warning，
  // 被脚本的 `2>&1` 捕进保护 JSON。测试固定 C locale，避免把环境噪声当响应体。
  env.LC_ALL = 'C';
  if (options.mockDir) {
    env.PATH = options.mockDir + path.delimiter + (process.env.PATH || '');
  }
  if (options.cleanPath) {
    env.PATH = options.cleanPath;
  }
  if (options.protectionFile) {
    env.MOCK_PROTECTION_FILE = options.protectionFile;
  }
  return spawnSync(process.execPath, [LOOPX_FLOW, 'branch-protection', '--check'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env
  });
}

function stdoutJsonLines(res) {
  const lines = (res.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.map((line) => JSON.parse(line));
}

test('1. scripts/fast-fix-push.sh 已退役，同名脚本回流被 L0 守卫 fail-closed 拦截', () => {
  assert.strictEqual(fs.existsSync(FAST_FIX_SCRIPT), false, '退役脚本不得存在');
  const fixture = makeTempDir('loopx-retired-fastfix-');
  try {
    fs.mkdirSync(path.join(fixture, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fixture, 'scripts/fast-fix-push.sh'), '#!/usr/bin/env bash\nexit 0\n');
    fs.writeFileSync(path.join(fixture, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1, current_wave: 1,
      modules: { 'scripts/fast-fix-push.sh': { lines: 999, top_level: 999, functions: 999 } }
    }));
    const r = ratchet.runRatchet(fixture, {});
    assert.strictEqual(r.ok, false, '同名脚本回流必须使 L0 失败');
    assert.ok(
      r.violations.some((v) => v.includes('scripts/fast-fix-push.sh') && v.includes('loopx-flow issue') && v.includes('pr create --issue')),
      '违规必须指引受控路径; 实际: ' + JSON.stringify(r.violations)
    );
    const cli = spawnSync(process.execPath, [RATCHET_SCRIPT, '--root', fixture], { encoding: 'utf8' });
    assert.strictEqual(cli.status, 1, 'L0 CLI 必须 exit 1; stdout=' + cli.stdout + ' stderr=' + cli.stderr);
  } finally {
    cleanupDir(fixture);
  }
});

test('1b. Issue R0/R1/R2 仅经 loopx-flow issue + pr create --issue 交付，不绕过 Gate2/Receipt', () => {
  const impacts = [
    { level: 'R0', execute: false, flags: [] },
    { level: 'R1', execute: true, flags: [] },
    { level: 'R2', execute: true, flags: ['--contract-rationale', 'no contract change', '--rollback', 'revert PR'] }
  ];
  for (const { level, execute, flags } of impacts) {
    const dir = m0.makeSandbox('fastpath-' + level + '-');
    try {
      const tmp = path.join(dir, '.loopx/tmp');
      fs.mkdirSync(tmp, { recursive: true });
      const issueFile = path.join(tmp, 'issue.json');
      const bodyFile = path.join(tmp, 'pr-body.txt');
      const ghLog = path.join(tmp, 'gh.log');
      fs.writeFileSync(issueFile, JSON.stringify({ number: 77, title: 'fix ' + level, state: 'OPEN', body: '- **Impact**: ' + level + '\n', labels: [] }));
      fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({ schema_version: '0.1', goals: [{ id: 'issue-77-goal' }] }));
      m0.mockLoopx(dir, [
        'if [[ "$*" == *"issue-fix feasibility"* ]]; then echo \'{"decision":{"route":"fix_pr","reason_codes":["bounded_scope"]}}\'; exit 0; fi',
        'if [[ "$*" == *"issue-fix workflow-plan"* ]]; then echo \'{"branch_plan":{"issue_branch":"fix/issue-77"},"validation_plan":["npm run test"]}\'; exit 0; fi',
        'if [[ "$*" == *"issue-fix caller-repo-branch"* ]]; then echo \'{"branch_action":"created","issue_branch":"fix/issue-77"}\'; exit 0; fi',
        'if [[ "$*" == *"change-quality prepare"* ]]; then echo \'{"ok":true,"schema_version":"change_quality_prepare_packet_v2","policy":{"enabled":true},"status":"review_required"}\'; exit 0; fi',
        'if [[ "$*" == *"change-quality verify"* ]]; then echo \'{"ok":false,"status":"stale"}\'; exit 1; fi',
        'echo "[mock loopx] $*"',
        'exit 0'
      ].join('\n'));
      m0.mockGh(dir, [
        'echo "$*" >> "' + ghLog + '"',
        'if [[ "$1" == "issue" && "$2" == "view" ]]; then cat "$SANDBOX_ISSUE_JSON"; exit 0; fi',
        'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
        'if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "[]"; exit 0; fi',
        'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "$PR_BODY_FILE"; echo "https://github.com/owner/repo/pull/9"; exit 0; fi',
        'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "tester"; exit 0; fi',
        'if [[ "$1" == "auth" ]]; then exit 0; fi',
        'exit 0'
      ].join('\n'));
      const env = { SANDBOX_ISSUE_JSON: issueFile, PR_BODY_FILE: bodyFile, LOOPX_MOCK_LOG: path.join(tmp, 'loopx-calls.log') };
      const dry = m0.run(dir, ['issue', '77'], env);
      assert.strictEqual(dry.status, 0, level + ': ' + dry.stdout + dry.stderr);
      const exec = execute
        ? m0.run(dir, ['issue', '77', '--execute', '--goal-id', 'issue-77-goal', '--impact', level], env)
        : m0.run(dir, ['issue', '77', '--execute', '--goal-id', 'issue-77-goal', '--impact', 'R0'], env);
      if (execute) assert.strictEqual(exec.status, 0, level + ': ' + exec.stdout + exec.stderr);
      else { assert.strictEqual(exec.status, 1, 'R0 不得建 Goal/分支'); assert.match(exec.stderr, /impact:R0 不建 Goal/); }
      assert.match(dry.stdout + exec.stdout, /Gate2|release-approve|pr create --issue 77/);
      const meaningful = (file) => fs.readFileSync(file, 'utf8').split('\n')
        .filter((line) => line && !line.includes('--help') && !line.includes('--version')).join('\n');
      const loopxAfterIssue = meaningful(path.join(tmp, 'loopx-calls.log'));
      if (execute) {
        assert.match(loopxAfterIssue, /caller-repo-branch .*--issue-branch fix\/issue-77/);
        assert.match(loopxAfterIssue, /change-quality prepare/, level + ' 必须绑定 Receipt 资格');
      } else {
        assert.doesNotMatch(loopxAfterIssue, /caller-repo-branch/);
      }
      assert.doesNotMatch(loopxAfterIssue, /\brelease-approve\b|\bmerge\b/);
      fs.cpSync(path.join(REAL_ROOT, 'skills/code-review/scripts'), path.join(dir, 'skills/code-review/scripts'), { recursive: true });
      execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-77'], { cwd: dir });
      const prArgs = ['pr', 'create', '--issue', '77', '--impact', level];
      if (level !== 'R0') prArgs.push('--goal-id', 'issue-77-goal', ...flags);
      const pr = m0.run(dir, prArgs, env);
      assert.strictEqual(pr.status, 0, level + ': ' + pr.stdout + pr.stderr);
      const body = fs.readFileSync(bodyFile, 'utf8');
      const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
      assert.ok(found, level + ' PR 正文缺少 loopx-impact 标记');
      const marker = JSON.parse(found[1]);
      assert.strictEqual(marker.level, level);
      assert.strictEqual(String(marker.issue), '77');
      if (level === 'R0') assert.doesNotMatch(body, /loopx-meta:/);
      else assert.match(body, /"goal_id":"issue-77-goal"/);
      const files = level === 'R0' ? [] : ['tests/unit/issues/issue-77.test.js'];
      assert.strictEqual(auth.mergeImpactVerdict(body, '77', files), 'OK ' + level);
      assert.doesNotMatch(meaningful(ghLog), /pr merge|--method PUT|reviews/);
    } finally {
      m0.cleanup(dir);
    }
  }
});

test('2. lib/workflows/branch-protection.js 存在且已替代退役的 setup-branch-protection.sh', () => {
  assert.strictEqual(fs.existsSync(path.join(PROJECT_ROOT, 'scripts/setup-branch-protection.sh')), false, 'setup-branch-protection.sh 已退役');
  assert.strictEqual(fs.existsSync(BRANCH_PROTECTION_MODULE), true, 'Node 分支保护模块必须存在');
  const content = fs.readFileSync(BRANCH_PROTECTION_MODULE, 'utf8');
  assert.strictEqual(content.includes('eval('), false, '不得使用 eval');
  assert.match(content, /cmdBranchProtection/);
});

test('3. independent 模式 + 合规保护 JSON → --check 退出 0 且 ok=true', () => {
  withConfig('independent', () => {
    const mock = createMockGh(INDEPENDENT_PROTECTION);
    try {
      const res = runCheck({ mockDir: mock.dir, protectionFile: mock.protectionFile });
      assert.strictEqual(res.status, 0, '合规保护必须 exit 0; stderr=' + res.stderr);
      const lines = stdoutJsonLines(res);
      assert.strictEqual(lines.length, 1, '--check 必须只输出一行 JSON');
      assert.strictEqual(lines[0].schema_version, 'branch_protection_check_v0');
      assert.strictEqual(lines[0].ok, true);
      assert.strictEqual(lines[0].mode, 'independent');
      assert.strictEqual(lines[0].branch, 'main');
      assert.deepStrictEqual(lines[0].reasons, []);
    } finally {
      cleanupDir(mock.dir);
    }
  });
});

test('4. single_owner 模式 + 仍要求 approving review → --check 非 0 且 ok=false', () => {
  withConfig('single_owner', () => {
    const mock = createMockGh(SINGLE_OWNER_WITH_REVIEWS);
    try {
      const res = runCheck({ mockDir: mock.dir, protectionFile: mock.protectionFile });
      assert.notStrictEqual(res.status, 0, 'single_owner 仍要求 approving review 必须非 0');
      const lines = stdoutJsonLines(res);
      assert.strictEqual(lines.length, 1, '--check 必须只输出一行 JSON');
      assert.strictEqual(lines[0].ok, false);
      assert.strictEqual(lines[0].mode, 'single_owner');
      assert.ok(
        lines[0].reasons.includes('unexpected_required_pull_request_reviews'),
        'reason 必须包含 unexpected_required_pull_request_reviews; 实际: ' + JSON.stringify(lines[0].reasons)
      );
    } finally {
      cleanupDir(mock.dir);
    }
  });
});

test('5. PATH 中缺少 gh → --check fail closed (ok=false)', () => {
  withConfig('independent', () => {
    const cleanDir = createPathWithoutGh();
    try {
      const res = runCheck({ cleanPath: cleanDir });
      assert.notStrictEqual(res.status, 0, 'gh 缺失必须非 0');
      const lines = stdoutJsonLines(res);
      assert.strictEqual(lines.length, 1, '--check 必须只输出一行 JSON');
      assert.strictEqual(lines[0].ok, false);
      assert.ok(
        lines[0].reasons.includes('gh_missing'),
        'reason 必须包含 gh_missing; 实际: ' + JSON.stringify(lines[0].reasons)
      );
    } finally {
      cleanupDir(cleanDir);
    }
  });
});

test('6. single_owner + Ruleset pull_request(count=0) 或 classic count=0 → --check 通过; 缺 PR 约束则阻断 (P1-2)', () => {
  withConfig('single_owner', () => {
    const dir = makeTempDir('loopx-ruleset-');
    const protectionFile = path.join(dir, 'protection.json');
    const rulesFile = path.join(dir, 'rules.json');
    fs.writeFileSync(protectionFile, JSON.stringify({
      required_status_checks: { strict: true, contexts: ['Four Gates', 'Proof Freshness'] },
      required_pull_request_reviews: null,
      enforce_admins: { enabled: true },
      allow_force_pushes: { enabled: false },
      allow_deletions: { enabled: false }
    }));
    fs.writeFileSync(rulesFile, JSON.stringify([
      { type: 'pull_request', parameters: { required_approving_review_count: 0, require_code_owner_review: false } }
    ]));
    createFakeBin(dir, 'gh', `set -euo pipefail
case "\${1:-}" in
  auth) exit 0 ;;
  repo) echo "mock-owner/mock-repo" ;;
  api)
    if [[ "\${2:-}" == *"/rules/branches/"* ]]; then cat "${rulesFile}"; exit 0; fi
    cat "${protectionFile}"
    ;;
  *) exit 1 ;;
esac`);
    try {
      const okRes = runCheck({ mockDir: dir });
      assert.strictEqual(okRes.status, 0, 'Ruleset pull_request(count=0) must satisfy single_owner: ' + okRes.stderr + okRes.stdout);
      assert.strictEqual(stdoutJsonLines(okRes)[0].ok, true);

      // When neither classic PR reviews nor ruleset pull_request rule exists -> fail closed with pull_request_not_required
      fs.writeFileSync(rulesFile, '[]');
      const missingRes = runCheck({ mockDir: dir });
      assert.notStrictEqual(missingRes.status, 0, 'single_owner without PR requirement must fail closed');
      const parsed = stdoutJsonLines(missingRes)[0];
      assert.strictEqual(parsed.ok, false);
      assert.ok(parsed.reasons.includes('pull_request_not_required'), 'expected pull_request_not_required, got ' + JSON.stringify(parsed.reasons));
    } finally {
      cleanupDir(dir);
    }
  });
});

// PR #147 复审 P3-0: `--check` must detect drift of the `Proof Freshness` required
// context once the workflow that produces it is part of the checked tree. Before
// that workflow exists (pre-merge main) requiring it would only create永久
// pending PRs, so absence of the workflow keeps the legacy `Four Gates` baseline.
test('7. P3-0: Proof Freshness required-context drift is detected when proof-freshness.yml exists, not required when absent', () => {
  withConfig('independent', () => {
    const fourGatesOnly = {
      ...INDEPENDENT_PROTECTION,
      required_status_checks: { strict: true, contexts: ['Four Gates'] }
    };
    const mock = createMockGh(fourGatesOnly);
    const originalWorkflow = fs.existsSync(PROOF_FRESHNESS_WORKFLOW)
      ? fs.readFileSync(PROOF_FRESHNESS_WORKFLOW, 'utf8')
      : null;
    try {
      assert.notStrictEqual(originalWorkflow, null, 'premise: the repository carries .github/workflows/proof-freshness.yml');

      // 7a. Workflow present + `Proof Freshness` dropped from required → drift detected.
      const drift = runCheck({ mockDir: mock.dir, protectionFile: mock.protectionFile });
      assert.notStrictEqual(drift.status, 0, 'a missing Proof Freshness context must fail the check: ' + drift.stdout + drift.stderr);
      const driftJson = stdoutJsonLines(drift);
      assert.strictEqual(driftJson.length, 1, '--check must emit exactly one JSON line');
      assert.strictEqual(driftJson[0].ok, false);
      assert.ok(
        driftJson[0].reasons.includes('status_check_proof_freshness_missing'),
        'reason must name the missing context; got ' + JSON.stringify(driftJson[0].reasons)
      );

      // 7b. Workflow present + both contexts required → ok.
      fs.writeFileSync(mock.protectionFile, JSON.stringify(INDEPENDENT_PROTECTION));
      const both = runCheck({ mockDir: mock.dir, protectionFile: mock.protectionFile });
      assert.strictEqual(both.status, 0, 'both required contexts must pass: ' + both.stdout + both.stderr);
      assert.strictEqual(stdoutJsonLines(both)[0].ok, true);

      // 7c. Workflow absent from the trusted base branch (pre-merge main shape) → the
      //     legacy `Four Gates` baseline alone must still be accepted, no false red.
      fs.rmSync(PROOF_FRESHNESS_WORKFLOW);
      const fourGatesProtectionFile = path.join(mock.dir, 'protection-four-gates.json');
      fs.writeFileSync(fourGatesProtectionFile, JSON.stringify(fourGatesOnly));
      const absentRes = withBaseTreeOverride(
        () => runCheck({ mockDir: mock.dir, protectionFile: fourGatesProtectionFile }),
        (envIdx) => {
          execFileSync('git', ['-C', PROJECT_ROOT, 'update-index', '--force-remove', '.github/workflows/proof-freshness.yml'], { env: envIdx, stdio: 'ignore' });
        }
      );
      assert.strictEqual(absentRes.status, 0, 'without the workflow the legacy baseline must pass: ' + absentRes.stdout + absentRes.stderr);
      assert.strictEqual(stdoutJsonLines(absentRes)[0].ok, true);
    } finally {
      if (originalWorkflow !== null) fs.writeFileSync(PROOF_FRESHNESS_WORKFLOW, originalWorkflow);
      cleanupDir(mock.dir);
    }
  });
});
