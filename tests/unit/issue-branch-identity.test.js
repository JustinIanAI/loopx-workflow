'use strict';
/**
 * ADR-0010 决策 7 / ADR-0023 / ADR-0036：`fast-fix/issue-<id>` 与 `fix/issue-<id>` 必须同口径。
 *
 * 修复前：`check` / `pr create` / `pr update` 只识别 `fix/issue-<id>`，
 * `fast-fix/issue-<id>-<epoch>` 既不推断 Issue Goal，也跳过分支与 `--issue` 一致性核对，
 * 使 Fast Path 成为一条改分支名即可绕过的旁路。
 * 修复后：两族分支统一走同一身份解析器（`issueIdFromBranch`），判断口径只保留一份；
 * `--issue` 数值归一化（`049` 等价 `49`）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sandbox = require('./helpers/m0-sandbox');
const { issueIdFromBranch, isCanonicalIssueBranch } = require('../../lib/feature-identity');

const GH_BODY = [
  'if [[ "${1:-}" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi',
  'if [[ "${1:-}" == "issue" && "${2:-}" == "view" ]]; then cat "$SANDBOX_ISSUE_JSON"; exit 0; fi',
  'if [[ "${1:-}" == "repo" && "${2:-}" == "view" ]]; then echo "owner/repo"; exit 0; fi',
  'if [[ "${1:-}" == "pr" && "${2:-}" == "list" ]]; then echo ""; exit 0; fi',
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

test('issueIdFromBranch：fix 与 fast-fix 同口径，非 Issue 分支返回空串', () => {
  assert.strictEqual(issueIdFromBranch('fix/issue-49'), '49');
  assert.strictEqual(issueIdFromBranch('fast-fix/issue-49'), '49');
  assert.strictEqual(issueIdFromBranch('fast-fix/issue-49-1700000000'), '49');
  assert.strictEqual(issueIdFromBranch('fix/issue-049'), '49');
  assert.strictEqual(issueIdFromBranch('feature/demo'), '');
  assert.strictEqual(issueIdFromBranch('chore/scratch'), '');
  assert.strictEqual(issueIdFromBranch('fix/issue-49extra'), '');
});

test('isCanonicalIssueBranch：只认无 epoch/后缀的 fix|fast-fix 规范分支', () => {
  assert.strictEqual(isCanonicalIssueBranch('fix/issue-49', '49'), true);
  assert.strictEqual(isCanonicalIssueBranch('fast-fix/issue-49', '49'), true);
  assert.strictEqual(isCanonicalIssueBranch('fast-fix/issue-49-1700000000', '49'), false);
  assert.strictEqual(isCanonicalIssueBranch('fix/issue-49-round27', '49'), false);
  assert.strictEqual(isCanonicalIssueBranch('fix/issue-50', '49'), false);
});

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

test('pr create --issue 049 与 fix/issue-49 按数值等价放行（#159-3）', () => {
  const dir = setup('fix/issue-49');
  try {
    const res = run(dir, ['pr', 'create', '--issue', '049']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /presentation=published/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 49 与 fix/issue-50 仍 fail-closed', () => {
  const dir = setup('fix/issue-50');
  try {
    const res = run(dir, ['pr', 'create', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /当前分支 fix\/issue-50 与 --issue 49 不一致/);
  } finally {
    sandbox.cleanup(dir);
  }
});
