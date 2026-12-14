'use strict';
/**
 * ADR-0010 决策 7 / ADR-0023：`fast-fix/issue-<id>` 与 `fix/issue-<id>` 必须同口径。
 *
 * 修复前：`check` / `pr create` / `pr update` 只识别 `fix/issue-<id>`，
 * `fast-fix/issue-<id>-<epoch>` 既不推断 Issue Goal，也跳过分支与 `--issue` 一致性核对，
 * 使 Fast Path 成为一条改分支名即可绕过的旁路。
 * 修复后：两族分支统一走同一身份解析器（`parseBranchIdentity`），判断口径只保留一份。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sandbox = require('./helpers/m0-sandbox');

const GH_BODY = [
  'if [[ "${1:-}" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi',
  'if [[ "${1:-}" == "issue" && "${2:-}" == "view" ]]; then cat "$SANDBOX_ISSUE_JSON"; exit 0; fi',
  'if [[ "${1:-}" == "repo" && "${2:-}" == "view" ]]; then echo "owner/repo"; exit 0; fi',
  'echo "[mock gh] $*"',
  'exit 0',
].join('\n');

function setup(branch) {
  const dir = sandbox.makeSandbox('issue-branch-');
  sandbox.mockLoopx(dir, 'echo "[mock loopx] $*"; exit 0');
  sandbox.mockGh(dir, GH_BODY);
  sandbox.write(dir, 'issue.json', JSON.stringify({
    number: 49, title: 'Fast Path 旁路修复', state: 'OPEN', body: '- **Impact**: R1\n', labels: [],
  }));
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'sandbox mocks'], { cwd: dir });
  execFileSync('git', ['checkout', '-q', '-b', branch], { cwd: dir });
  return dir;
}

function run(dir, args) {
  return sandbox.run(dir, args, { SANDBOX_ISSUE_JSON: path.join(dir, 'issue.json') });
}

test('check 在 fast-fix/issue-<id>-<epoch> 分支上同口径推断 Issue Goal', () => {
  const dir = setup('fast-fix/issue-19-1700000000');
  try {
    const res = run(dir, ['check', '--with-ocr']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /推断 Issue Goal: issue-19-goal/);
    assert.match(res.stderr, /--with-ocr 只适用于 Feature 胶囊/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 在 fast-fix 分支上与分支号不一致时 fail-closed', () => {
  const dir = setup('fast-fix/issue-49-1700000000');
  try {
    const res = run(dir, ['pr', 'create', '--issue', '50']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /当前分支 fast-fix\/issue-49-1700000000 与 --issue 50 不一致/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create 在 fast-fix 分支上未传 --issue 时按分支号生成 Issue PR 正文', () => {
  const dir = setup('fast-fix/issue-49-1700000000');
  try {
    const res = run(dir, ['pr', 'create']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(`${res.stdout}${res.stderr}`, /按 Issue #49 生成 PR 正文/);
    assert.match(res.stdout, /presentation=published/);
  } finally {
    sandbox.cleanup(dir);
  }
});
