const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const { createFakeBin } = require('./helpers/fake-adapters');
const h = require('./helpers/m0-sandbox');

const ROOT = path.resolve(__dirname, '../..');

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-gov-cli-'));
  const { copyWorkflowRuntime } = require('./helpers/copy-workflow-runtime');
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.mockbin'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.loopx/tmp'), { recursive: true });
  copyWorkflowRuntime(ROOT, dir, { extraFiles: ['scripts/docs-static-check.js'] });
  // CI 没有 loopx：提供满足 review 能力探针的替身（--version + pr-review --help）。
  createFakeBin(path.join(dir, '.mockbin'), 'loopx', `if [[ "$1" == "--version" ]]; then echo "loopx 2.3.0"; exit 0; fi
if [[ "$1" == "pr-review" && "$2" == "--help" ]]; then
  echo "usage: loopx pr-review --check-merge-readiness --check-result --format json"
  exit 0
fi
exit 0`);
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    single_owner_risk_acceptance: { accepted_by: 'owner' },
    review: { max_rounds: 3 },
  }));
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  return { dir, git };
}

function writeGh(dir, body) {
  return createFakeBin(path.join(dir, '.mockbin'), 'gh', body);
}

function run(dir, args, env = {}) {
  return spawnSync(process.execPath, [path.join(dir, 'bin/loopx-flow'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${path.join(dir, '.mockbin')}:${process.env.PATH}`, ...env },
  });
}

test('第 4 轮 review 直接拒绝并提示 --summary', () => {
  const { dir, git } = makeSandbox();
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  const comments = JSON.stringify([
    { id: 1, user: { login: 'owner' }, body: '<!-- loopx-flow:review:12@aaaaaaa -->' },
    { id: 2, user: { login: 'owner' }, body: '<!-- loopx-flow:review:12@bbbbbbb -->' },
    { id: 3, user: { login: 'owner' }, body: '<!-- loopx-flow:review:12@ccccccc -->' },
  ]);
  fs.writeFileSync(path.join(dir, 'comments.json'), comments);
  // P2 Round 3: PR headRefOid must equal the local HEAD for `review` to reach
  // the round-limit check instead of failing the HEAD-binding guard.
  const head = git(['rev-parse', 'HEAD']);
  writeGh(dir, `
if [[ "$1" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi
if [[ "$1" == "repo" ]]; then echo owner/repo; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  case "$*" in
    *"--json isDraft"*) echo false ;;
    *"--json headRefOid"*) echo ${head} ;;
    *"--json comments"*) cat "${path.join(dir, 'comments.json')}" ;;
  esac
  exit 0
fi
if [[ "$1" == "api" ]]; then cat "${path.join(dir, 'comments.json')}"; exit 0; fi
exit 0
`);
  const r = run(dir, ['review', '12']);
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /3 轮复审上限/);
  assert.match(r.stderr, /--summary/);
});

test('--docs 用于含代码的 PR 时非 0', () => {
  const { dir, git } = makeSandbox();
  fs.writeFileSync(path.join(dir, 'bin/code.js'), 'x\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'code']);
  // P2 Round 3: keep the mock PR head equal to the local HEAD so `review`
  // reaches the `--docs` applicability check (not the HEAD-binding guard).
  const head = git(['rev-parse', 'HEAD']);
  writeGh(dir, `
if [[ "$1" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi
if [[ "$1" == "repo" ]]; then echo owner/repo; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  case "$*" in
    *"--json isDraft"*) echo false ;;
    *"--json headRefOid"*) echo ${head} ;;
    *"--json files"*) echo "bin/code.js" ;;
  esac
  exit 0
fi
exit 0
`);
  const r = run(dir, ['review', '12', '--docs']);
  assert.strictEqual(r.status, 1, r.stderr);
  assert.match(r.stderr, /--docs 只适用于/);
});

test('review --summary --ledger 透传账本并在正文标注账本裁决', () => {
  const { dir, git } = makeSandbox();
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  const head = 'abcdef1234';
  const ledger = path.join(dir, 'ledger.json');
  fs.writeFileSync(ledger, JSON.stringify({
    reports: [{
      head,
      verdict: 'REQUEST_CHANGES',
      findings: [{
        id: 'F1', severity: 'P1', type: '文档口径', file: 'docs/a.md', line: 1,
        summary: '仍只写 `acceptance_gaps`，没有列出结构契约', status: 'fixed', evidence: '提交 `6163053` 已改',
      }],
      p3: [],
    }],
  }));
  const evidence = path.join(dir, 'evidence.txt');
  fs.writeFileSync(evidence, `head=${head}\nchange-quality verify ok=true\n`);
  const posted = path.join(dir, 'posted.md');
  // V1.1.2 KR1：--reports-file 只能补充线上已存在的 review head；这里提供
  // 该 head 的线上真实 review 评论（REQUEST_CHANGES 与账本一致）。
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{
    id: 1,
    user: { login: 'owner' },
    created_at: '2026-01-03T00:00:00Z',
    body: `<!-- loopx-flow:review:12@${head} -->\n\nEnglish verdict: REQUEST_CHANGES\n`,
  }]));
  writeGh(dir, `
if [[ "$1" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi
if [[ "$1" == "repo" ]]; then echo owner/repo; exit 0; fi
if [[ "$1" == "api" ]]; then cat "${path.join(dir, 'comments.json')}"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  case "$*" in
    *"--json isDraft"*) echo false ;;
    *"--json headRefOid"*) echo ${head} ;;
    *"--json files"*) echo "docs/a.md" ;;
    *"--json comments"*) cat "${path.join(dir, 'comments.json')}" ;;
  esac
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "comment" ]]; then cat > "${posted}"; echo "https://example/comment"; exit 0; fi
exit 0
`);

  const blocked = run(dir, ['review', '12', '--summary', '--ledger']);
  assert.strictEqual(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /--ledger 需要 --reports-file/);

  const r = run(dir, ['review', '12', '--summary', '--ledger', '--reports-file', ledger, '--evidence', evidence]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const body = fs.readFileSync(posted, 'utf8');
  assert.match(body, /fixed（账本裁决）/);
  assert.match(body, /`acceptance_gaps`/);
  assert.match(body, /末轮 verdict 为历史结论/);
  assert.doesNotMatch(body, /本轮要求修改/);
});

test('同主题在途 PR：pr create 在创建前阻断', () => {
  const { dir, git } = makeSandbox();
  for (const rel of ['docs/adr/0026-x.md', 'specs/features/review-governance/01-decisions.md']) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), '# x\n');
  }
  const contract = '# Contract: review-governance\n\n- **LoopX Goal**: `review-governance-goal`\n';
  fs.writeFileSync(path.join(dir, 'specs/features/review-governance/04-contract.md'), contract);
  fs.mkdirSync(path.join(dir, '.loopx'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({ schema_version: '0.1', goals: [h.fixtureGoalRecord(dir, 'review-governance-goal', h.sha256(contract))] }, null, 2));
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  git(['branch', '-M', 'feature/review-governance']);
  fs.writeFileSync(path.join(dir, 'open.json'), JSON.stringify([{
    number: 55,
    body: '',
    files: [{ path: 'docs/adr/0026-x.md' }, { path: 'specs/features/review-governance/01-decisions.md' }],
  }]));
  writeGh(dir, `
if [[ "$1" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi
if [[ "$1" == "repo" ]]; then echo owner/repo; exit 0; fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then cat "${path.join(dir, 'open.json')}"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "create" ]]; then echo "SHOULD_NOT_CREATE"; exit 0; fi
exit 0
`);
  const r = run(dir, ['pr', 'create', 'review-governance', '--title', 'x'], {
    LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp'),
    LOOPX_REGISTRY: path.join(dir, '.loopx/registry.json'),
  });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /同一主题已有在途 PR/);
  assert.match(r.stderr, /#55/);
  assert.doesNotMatch(r.stdout, /SHOULD_NOT_CREATE/);
});
