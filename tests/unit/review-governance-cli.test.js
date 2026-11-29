const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-gov-cli-'));
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.mockbin'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.loopx/tmp'), { recursive: true });
  for (const rel of ['bin/loopx-flow', 'lib/paths.sh', 'lib/paths.js', 'lib/capability-probe.js', 'lib/review-governance.js', 'scripts/docs-static-check.js']) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  fs.chmodSync(path.join(dir, 'bin/loopx-flow'), 0o755);
  // CI 没有 loopx：提供满足 review 能力探针的替身（--version + pr-review --help）。
  fs.writeFileSync(path.join(dir, '.mockbin/loopx'), `#!/usr/bin/env bash
if [[ "$1" == "--version" ]]; then echo "loopx 2.3.0"; exit 0; fi
if [[ "$1" == "pr-review" && "$2" == "--help" ]]; then
  echo "usage: loopx pr-review --check-merge-readiness --check-result --format json"
  exit 0
fi
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    review: { max_rounds: 3 },
  }));
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  return { dir, git };
}

function writeGh(dir, body) {
  const p = path.join(dir, '.mockbin/gh');
  fs.writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return p;
}

function run(dir, args, env = {}) {
  return spawnSync('bash', [path.join(dir, 'bin/loopx-flow'), ...args], {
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
    '<!-- loopx-flow:review:12@aaaaaaa -->',
    '<!-- loopx-flow:review:12@bbbbbbb -->',
    '<!-- loopx-flow:review:12@ccccccc -->',
  ]);
  fs.writeFileSync(path.join(dir, 'comments.json'), comments);
  writeGh(dir, `
if [[ "$1" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi
if [[ "$1" == "repo" ]]; then echo owner/repo; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  case "$*" in
    *"--json isDraft"*) echo false ;;
    *"--json headRefOid"*) echo ccccccc ;;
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
  writeGh(dir, `
if [[ "$1" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi
if [[ "$1" == "repo" ]]; then echo owner/repo; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  case "$*" in
    *"--json isDraft"*) echo false ;;
    *"--json headRefOid"*) echo aaaaaaa ;;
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

test('同主题在途 PR：pr create 在创建前阻断', () => {
  const { dir, git } = makeSandbox();
  for (const rel of ['docs/adr/0026-x.md', 'specs/features/review-governance/01-decisions.md']) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), '# x\n');
  }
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
  });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /同一主题已有在途 PR/);
  assert.match(r.stderr, /#55/);
  assert.doesNotMatch(r.stdout, /SHOULD_NOT_CREATE/);
});
