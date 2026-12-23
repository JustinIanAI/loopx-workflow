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
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sandbox = require('./helpers/m0-sandbox');
const { issueIdFromBranch, normalizeIssueId, normalizeIssueGoalId } = require('../../lib/feature-identity');
const prWorkflow = require('../../lib/workflows/pr');
const preReview = require('../../lib/workflows/pre-review-check');
const binding = require('../../lib/contract-binding');
const evidence = require('../../lib/workflows/evidence-builder');
const auth = require('../../lib/workflows/auth-gate');
const { resolvePrFeature } = require('../../lib/workflows/approve');
const { featureFromPr, cmdMerge } = require('../../lib/workflows/merge');

const HEAD = 'a'.repeat(40);
const REG = (dir) => path.join(dir, '.loopx', 'registry.json');
const meta = (obj) => `<!-- loopx-meta: ${JSON.stringify(obj)} -->`;
const impact = (extra = {}) => `<!-- loopx-impact: ${JSON.stringify({
  level: 'R1', issue: 49, contract_impact: 'none', adrs: [],
  regression: ['tests/unit/issue-branch-identity.test.js'], rollback: 'revert', ...extra,
})} -->`;
const SNAPSHOT = (extra = {}) => ({
  number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null,
  headRefOid: HEAD, headRefName: 'fix/issue-49', baseRefName: 'main', files: [], body: '', ...extra,
});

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

function withSetup(branch, fn) {
  const dir = setup(branch);
  try {
    const r = fn(dir);
    return r && typeof r.then === 'function' ? r.finally(() => sandbox.cleanup(dir)) : (sandbox.cleanup(dir), r);
  } catch (e) { sandbox.cleanup(dir); throw e; }
}

function withTmp(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const r = fn(dir);
    return r && typeof r.then === 'function' ? r.finally(done) : (done(), r);
  } catch (e) { done(); throw e; }
}

function withStubs(stubs, fn) {
  const saved = stubs.map(([obj, key]) => [obj, key, obj[key]]);
  for (const [obj, key, value] of stubs) obj[key] = value;
  const restore = () => { for (const [obj, key, orig] of saved) obj[key] = orig; };
  try {
    const r = fn();
    return r && typeof r.then === 'function' ? r.finally(restore) : (restore(), r);
  } catch (e) { restore(); throw e; }
}

function run(dir, args) {
  return sandbox.run(dir, args, { SANDBOX_ISSUE_JSON: path.join(dir, 'issue.json') });
}

function writeRegistry(file, goals) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: '0.1', goals }, null, 2));
}

/** 生成通用 mock gh：可指定 pr snapshot / body / files 与附加壳片段；payload 写入 gitignore 的 .mockbin。 */
function ghMock(dir, { snapshot, body, files, extra = [], issue = true } = {}) {
  const lines = [
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == "graphql" ]]; then exit 1; fi',
    'if [[ "$1" == "api" && "$2" == repos/*/pulls/*/files ]]; then echo "[]"; exit 0; fi',
    ...extra,
    'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
    '  case "$*" in',
  ];
  const write = (name, text) => {
    const file = path.join(dir, '.mockbin', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  if (snapshot !== undefined) lines.push(`    *"number,url,state"*) cat "${write('gh-snap.json', JSON.stringify(snapshot))}"; exit 0;;`);
  if (body !== undefined) lines.push(`    *"--json body"*) cat "${write('gh-body.txt', body)}"; exit 0;;`);
  if (files !== undefined) lines.push(`    *"--json files"*) echo "${files.join(' ')}"; exit 0;;`);
  lines.push('    *) exit 0;;', '  esac', 'fi');
  if (issue) lines.push('if [[ "$1" == "issue" && "$2" == "view" ]]; then cat "$SANDBOX_ISSUE_JSON"; exit 0; fi');
  lines.push('echo "[mock gh] $*"; exit 0');
  sandbox.mockGh(dir, lines.join('\n'));
}

function nodeRunner({ candidate = '{}', topic = false } = {}) {
  return (mod, args) => {
    if (mod.includes('authentic-review')) return { status: 0, stdout: '动机\n改动思路\n具体改动\n对主干的风险\n整体评价\n', stderr: '' };
    const cmd = args[0];
    if (cmd === 'candidate') return { status: 0, stdout: candidate, stderr: '' };
    if (cmd === 'index-open') return { status: 0, stdout: '[]', stderr: '' };
    if (cmd === 'conflict') return { status: 0, stdout: '{"conflict":false}', stderr: '' };
    if (topic && cmd === 'topic-marker') return { status: 0, stdout: '<!-- loopx-topic: {} -->', stderr: '' };
    return { status: 0, stdout: '{}', stderr: '' };
  };
}

function prCtx({
  branch = 'feature/demo', feature = 'demo', slice = '', head = HEAD,
  snapshot, freshSnapshot, getSnapshot, gh = {}, ctx = {}, git,
} = {}) {
  return {
    branch: () => branch, featureFromBranch: () => feature, sliceFromBranch: () => slice,
    out: () => {}, errt: () => {},
    git: git || ((args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? `${head}\n` : '', stderr: '' })),
    gh: {
      getPrSnapshot: getSnapshot || ((_pr, o = {}) => ({ ok: true, pr: o.fresh && freshSnapshot ? freshSnapshot : snapshot })),
      ...gh,
    },
    ...ctx,
  };
}

function mergeCtx(dir, { snapshot, issueBody = '', gh = {}, ctx = {} } = {}) {
  return {
    projectRoot: dir, registryPath: REG(dir), env: {},
    out: () => {}, errt: () => {}, branch: () => 'chore/scratch', featureFromBranch: () => '',
    featurePath: (f) => path.join(dir, 'specs/features', f),
    archivedFeaturePath: (f) => path.join(dir, 'specs/archive', f),
    loopx: { available: false },
    gh: {
      getPrSnapshot: () => ({ ok: true, pr: snapshot }),
      getIssue: () => ({ ok: true, issue: { body: issueBody } }),
      ...gh,
    },
    ...ctx,
  };
}

function setupUpdateGh(dir, headRefName, bodyText) {
  const bodyFile = path.join(dir, 'pr-edit-body.txt');
  sandbox.write(dir, 'pr-payload.json', JSON.stringify({
    number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, reviewDecision: '',
    headRefOid: HEAD, headRefName, baseRefName: 'main', files: [{ path: 'lib/workflows/pr.js' }],
  }));
  sandbox.write(dir, 'pr-body.txt', bodyText);
  sandbox.mockGh(dir, [
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == "graphql" ]]; then exit 1; fi',
    'if [[ "$1" == "api" && "$2" == repos/*/pulls/*/files ]]; then echo "[]"; exit 0; fi',
    `if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "${bodyFile}"; exit 0; fi`,
    'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
    '  case "$*" in',
    `    *"number,url,state"*) cat "${path.join(dir, 'pr-payload.json')}"; exit 0;;`,
    `    *"--json body"*) cat "${path.join(dir, 'pr-body.txt')}"; exit 0;;`,
    '    *) exit 0;;',
    '  esac',
    'fi',
    'if [[ "$1" == "issue" && "$2" == "view" ]]; then cat "$SANDBOX_ISSUE_JSON"; exit 0; fi',
    'echo "[mock gh] $*"; exit 0',
  ].join('\n'));
  fs.cpSync(path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'), path.join(dir, 'skills/code-review/scripts'), { recursive: true });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'update gh mocks'], { cwd: dir });
  return bodyFile;
}

function writeGateResults(dir, head) {
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: dir, encoding: 'utf8' }).trim();
  sandbox.write(dir, '.loopx/state/gate-results.json', JSON.stringify({
    schema_version: 'loopx_flow_gate_results_v0', head, tree_oid: tree,
    gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({ name, status: 'passed', exit_code: 0 })),
  }));
}

test('issueIdFromBranch：fix 与 fast-fix 同口径，非 Issue 分支返回空串', () => {
  for (const [branch, want] of [
    ['fix/issue-49', '49'], ['fast-fix/issue-49', '49'], ['fast-fix/issue-49-1700000000', '49'],
    ['fix/issue-049', '49'], ['feature/demo', ''], ['chore/scratch', ''], ['fix/issue-49extra', ''],
  ]) assert.strictEqual(issueIdFromBranch(branch), want, branch);
});

test('normalizeIssueId：049 等价 49，非数字原样返回交由调用方拒绝', () => {
  for (const [raw, want] of [['049', '49'], ['49', '49'], [' 050 ', '50'], ['abc', 'abc'], ['', '']]) {
    assert.strictEqual(normalizeIssueId(raw), want, raw);
  }
});

test('check 在 fast-fix/issue-<id>-<epoch> 分支上同口径推断 Issue Goal', () => withSetup('fast-fix/issue-19-1700000000', (dir) => {
  const res = run(dir, ['check', '--with-ocr']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stdout, /推断 Issue Goal: issue-19-goal/);
  assert.match(res.stderr, /--with-ocr 只适用于 Feature 胶囊/);
}));

test('pr create --issue 在 fast-fix 分支上与分支号不一致时 fail-closed', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  const res = run(dir, ['pr', 'create', '--issue', '50']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /当前分支 fast-fix\/issue-49-1700000000 与 --issue 50 不一致/);
}));

test('pr create 在 fast-fix 分支上未传 --issue 时按分支号生成 Issue PR 正文', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  const res = run(dir, ['pr', 'create']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(`${res.stdout}${res.stderr}`, /按 Issue #49 生成 PR 正文/);
  assert.match(res.stdout, /presentation=published/);
}));

test('pr create --issue 049 与 fix/issue-49 按数值等价放行（#159-3）', () => withSetup('fix/issue-49', (dir) => {
  const res = run(dir, ['pr', 'create', '--issue', '049']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stdout, /presentation=published/);
}));

test('pr create --issue 49 与 fix/issue-50 仍 fail-closed', () => withSetup('fix/issue-50', (dir) => {
  const res = run(dir, ['pr', 'create', '--issue', '49']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /当前分支 fix\/issue-50 与 --issue 49 不一致/);
}));

test('pr update 在 fast-fix 分支自动按分支号归属 Issue #49 并继承既有 loopx-meta', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  const bodyFile = setupUpdateGh(dir, 'fast-fix/issue-49-1700000000', `${meta({ goal_id: 'issue-49-goal' })}\n${impact()}\n`);
  const res = run(dir, ['pr', 'update', '115']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  const written = fs.readFileSync(bodyFile, 'utf8');
  assert.match(written, /"issue":\s*49/);
  assert.match(written, /"goal_id":"issue-49-goal"/);
}));

test('pr update --issue 49 在 fast-fix epoch 分支无需既有标记即可按分支归属放行', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  const bodyFile = setupUpdateGh(dir, 'fast-fix/issue-49-1700000000', 'plain PR body without markers\n');
  const res = run(dir, ['pr', 'update', '115', '--issue', '49']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(fs.readFileSync(bodyFile, 'utf8'), /"issue":\s*49/, 'fast-fix/issue-<id>-<epoch> 属于同一 Issue 交付，不得被要求额外 meta/impact 标记');
}));

test('pr update --issue 049 在 fix/issue-49 上按数值等价放行并归一化写回 49', () => withSetup('fix/issue-49', (dir) => {
  const bodyFile = setupUpdateGh(dir, 'fix/issue-49', `${meta({ goal_id: 'issue-49-goal' })}\n${impact()}\n`);
  const res = run(dir, ['pr', 'update', '115', '--issue', '049']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  const written = fs.readFileSync(bodyFile, 'utf8');
  assert.match(written, /"issue":\s*49/);
  assert.doesNotMatch(written, /049/, '写回标记必须使用归一化后的 Issue 编号');
}));

test('pr update 校验 PR head 分支属于同一 Issue：fast-fix 本地分支 vs 他号 head fail-closed', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  setupUpdateGh(dir, 'fix/issue-50', `${impact({ issue: 50 })}\n`);
  const res = run(dir, ['pr', 'update', '115', '--issue', '49']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /PR #115 的 head 分支 fix\/issue-50 与 --issue 49 不一致/);
}));

test('merge 将 fast-fix 分支识别为 Issue #49 交付，缺失 loopx-impact 时 fail-closed 指向 --issue 49', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  ghMock(dir, {
    snapshot: SNAPSHOT({ headRefOid: sandbox.headSha(dir), headRefName: 'fast-fix/issue-49-1700000000', reviewDecision: '' }),
    body: 'plain pr without marker\n', files: ['lib/workflows/pr.js'],
  });
  const res = run(dir, ['merge', '115']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /缺少 loopx-impact 标记/);
  assert.match(res.stderr, /--issue 49/);
}));

test('approve resolvePrFeature：fast-fix 分支按 Issue 交付返回空 Feature，但仍读 snapshot 做 meta 冲突校验', () => {
  let snapshotRead = false;
  const ctx = { featureFromBranch: () => 'demo', gh: { getPrSnapshot: () => { snapshotRead = true; return { ok: true, pr: { body: '' } }; } } };
  assert.strictEqual(resolvePrFeature(ctx, 9, 'fast-fix/issue-49-1700000000'), '');
  assert.strictEqual(snapshotRead, true, 'Issue/Feature 分支都必须读 snapshot 以校验 PR meta 冲突');
});

test('review respond 在 fast-fix 分支按 Issue #49 Goal 调用 LoopX status', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  sandbox.mockLoopx(dir, 'exit 0');
  const head = sandbox.headSha(dir);
  writeGateResults(dir, head);
  const reviewBody = [
    'Reviewer: model_agent · model=codex · provider=openai · source=self_reported',
    `Reviewed head: ${head}`, '',
    '## 动机', '动机段落内容足够长以通过原生字数下限，说明问题背景与改进目标。',
    '## 改动思路', '改动思路段落说明架构与实现取舍，满足原生字数下限要求。',
    '## 具体改动', '### 关键代码讲解', '- `bin/loopx-flow` — 命令编排改造',
    '## 对主干的风险', '风险段落说明触发条件、影响范围与最小修复方向。',
    '## 我的整体评价', '评价段落给出交付、长程与体验判断，并记录残余风险。',
    'English verdict: APPROVE',
  ].join('\n');
  sandbox.write(dir, `.loopx/cache/reviews/7@${head}.json`, JSON.stringify({
    schema_version: 'loopx_flow_review_artifact_v0', pr: 7, head_oid: head, verdict: 'APPROVE',
    reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' },
    findings: [], native_check: { ok: true, errors: [] }, review_body: reviewBody,
  }, null, 2));
  ghMock(dir, {
    snapshot: { number: 7, url: 'https://example.test/pr/7', state: 'OPEN', mergedAt: null, reviewDecision: '', headRefOid: head, headRefName: 'fast-fix/issue-50-1700000000', baseRefName: 'main', files: [{ path: 'lib/workflows/pr.js' }] },
    body: 'plain pr', issue: false,
  });
  const res = run(dir, ['respond', '7', '--dry-run']);
  assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  const callsLog = fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8');
  assert.match(callsLog, /status[\s\S]*--goal-id issue-50-goal/, 'respond 必须按 PR head 分支推断 Issue Goal，而不是本地分支');
  assert.doesNotMatch(callsLog, /issue-49-goal/, '不得从无关本地分支推导目标 Goal');
}));

test('review respond 本地 HEAD 与 PR headRefOid 不一致时 fail-closed', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  sandbox.mockLoopx(dir, 'exit 0');
  ghMock(dir, {
    snapshot: { number: 7, url: 'https://example.test/pr/7', state: 'OPEN', mergedAt: null, reviewDecision: '', headRefOid: 'b'.repeat(40), headRefName: 'fast-fix/issue-49-1700000000', baseRefName: 'main', files: [{ path: 'lib/workflows/pr.js' }] },
    body: 'plain pr', files: ['lib/workflows/pr.js'], issue: false,
  });
  const res = run(dir, ['respond', '7', '--dry-run']);
  assert.notStrictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /本地 HEAD[\s\S]*与 PR #7 headRefOid[\s\S]*不一致/);
}));

test('pr create 在 Issue 分支上拒绝带 Feature 位置参数（不得绕过 Issue PR 路径）', () => withSetup('fix/issue-49', (dir) => {
  const res = run(dir, ['pr', 'create', 'demo']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /Issue #49[\s\S]*拒绝按 Feature \(demo\) 路径创建 PR/);
}));

test('check 在 Issue 分支拒绝 Feature 参数，固定走 Issue Goal 收据', () => {
  for (const branch of ['fix/issue-49', 'fast-fix/issue-49-1700000000']) {
    withSetup(branch, (dir) => {
      const res = run(dir, ['check', 'demo']);
      assert.strictEqual(res.status, 1, `${branch}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /Issue #49[\s\S]*拒绝以 Feature demo 执行 check/);
    });
  }
});

test('merge 在 Issue 分支拒绝 Feature 参数，不得按 Feature Goal 收据/收尾', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  setupUpdateGh(dir, 'fast-fix/issue-49-1700000000', '');
  const res = run(dir, ['merge', '115', 'demo']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /Issue #49[\s\S]*拒绝以 Feature demo 执行 merge/);
}));

test('pr create --goal-id 指向其他 Issue Goal（含前后空白/前导零）时 fail-closed GOAL_BINDING_CONFLICT', () => {
  for (const badGoal of ['issue-50-goal', ' issue-50-goal ', 'issue-050-goal']) {
    withSetup('fix/issue-49', (dir) => {
      const res = run(dir, ['pr', 'create', '--issue', '49', '--goal-id', badGoal]);
      assert.strictEqual(res.status, 1, `${badGoal}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-0?50-goal/);
    });
  }
});

test('pr update 既有 loopx-meta 指向其他 Issue Goal 时 fail-closed，拒绝重绑 Goal', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  setupUpdateGh(dir, 'fast-fix/issue-49-1700000000', `${meta({ goal_id: '  issue-50-goal  ' })}\n${impact()}\n`);
  const res = run(dir, ['pr', 'update', '115', '--issue', '49']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-50-goal/);
}));

test('pr update Issue 分支无显式 --goal-id 不得用 PR meta 自定义 Goal 覆盖 issue-N-goal，显式 --goal-id 才允许', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  const bodyFile = setupUpdateGh(dir, 'fast-fix/issue-49-1700000000', `${meta({ goal_id: 'custom-goal' })}\n${impact()}\n`);
  const blocked = run(dir, ['pr', 'update', '115', '--issue', '49']);
  assert.strictEqual(blocked.status, 1, `${blocked.stdout}${blocked.stderr}`);
  assert.match(blocked.stderr, /GOAL_BINDING_CONFLICT[\s\S]*custom-goal[\s\S]*issue-49-goal/);
  const allowed = run(dir, ['pr', 'update', '115', '--issue', '49', '--goal-id', 'custom-goal']);
  assert.strictEqual(allowed.status, 0, `${allowed.stdout}${allowed.stderr}`);
  assert.match(fs.readFileSync(bodyFile, 'utf8'), /"goal_id":"custom-goal"/);
}));

test('review respond 在 PR snapshot 缺 headRefName 时 fail-closed，不回落本地分支猜测 Goal', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  sandbox.mockLoopx(dir, 'exit 0');
  const head = sandbox.headSha(dir);
  writeGateResults(dir, head);
  ghMock(dir, {
    snapshot: { number: 7, url: 'https://example.test/pr/7', state: 'OPEN', mergedAt: null, reviewDecision: '', headRefOid: head, headRefName: '', baseRefName: 'main', files: [{ path: 'lib/workflows/pr.js' }] },
    body: 'plain pr',
  });
  const res = run(dir, ['respond', '7', '--dry-run']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /headRefName[\s\S]*Fail|FAIL-CLOSED[\s\S]*headRefName/);
  const callsLog = fs.existsSync(path.join(dir, 'loopx-calls.log')) ? fs.readFileSync(path.join(dir, 'loopx-calls.log'), 'utf8') : '';
  assert.doesNotMatch(callsLog, /--goal-id issue-49-goal/, '缺少 headRefName 不得回落本地分支推导 Goal');
}));

test('review respond 缺 headRefName 时在四门禁之前立即 fail-closed（无收据也不先跑 npm 门禁）', () => withSetup('fast-fix/issue-49-1700000000', (dir) => {
  sandbox.mockLoopx(dir, 'exit 0');
  const head = sandbox.headSha(dir);
  ghMock(dir, {
    snapshot: { number: 7, url: 'https://example.test/pr/7', state: 'OPEN', mergedAt: null, reviewDecision: '', headRefOid: head, headRefName: '' },
    body: 'plain pr', issue: false,
  });
  const res = run(dir, ['respond', '7', '--dry-run']);
  assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /headRefName[\s\S]*FAIL-CLOSED|FAIL-CLOSED[\s\S]*headRefName/);
  assert.doesNotMatch(res.stdout, /执行 typecheck/, '缺 headRefName 必须在校验门禁之前失败，不得先跑四门禁');
}));

test('normalizeIssueGoalId：仅归一 Issue Goal 前导零与空白，保留自定义 Goal', () => {
  for (const [raw, want] of [['issue-049-goal', 'issue-49-goal'], [' issue-00049-goal ', 'issue-49-goal'], ['issue-0-goal', 'issue-0-goal'], ['custom-goal', 'custom-goal'], ['', '']]) {
    assert.strictEqual(normalizeIssueGoalId(raw), want, raw);
  }
});

test('pr update Issue PR 预审：本地在 feature/demo 时 target.feature 必须为空，不得泄漏 demo', () => withTmp('pr-target-issue-', (dir) => {
  let preOpts = null;
  const stubPre = (c, o) => { preOpts = o; return { ok: false, violations: ['stub'] }; };
  return withStubs([[preReview, 'runPreReviewCheck', stubPre]], async () => {
    const snapshot = SNAPSHOT({ number: 115, url: 'https://example.test/pr/115', headRefName: 'fix/issue-49', files: [{ path: 'lib/workflows/pr.js' }] });
    const ctx = prCtx({
      snapshot,
      git: () => ({ status: 0, stdout: '', stderr: '' }),
      gh: { getRepo: () => ({ ok: true, repo: 'owner/repo' }), listOpenPrs: () => ({ ok: true, prs: [] }) },
      ctx: {
        projectRoot: dir, registryPath: REG(dir), env: {},
        runNodeModule: () => ({ status: 0, stdout: '', stderr: '' }), loopxRun: () => ({ status: 0, stdout: '{}', stderr: '' }),
      },
    });
    await assert.rejects(() => prWorkflow.cmdPr(ctx, ['update', '115', '--issue', '49']), /预审准入未通过/);
    assert.ok(preOpts, '必须进入预审并捕获参数');
    assert.strictEqual(preOpts.feature, '', '目标 PR head 为 Issue 分支时 target.feature 必须为空');
    assert.strictEqual(preOpts.branch, 'fix/issue-49');
    assert.strictEqual(preOpts.goalId, 'issue-49-goal');
  });
}));

test('R7：approve resolvePrFeature / merge featureFromPr 按 resolver kind 判定 Issue，不依赖 raw meta.goal_id', () => {
  const body = meta({ goal_id: ' issue-049-goal ' });
  const ctx = { featureFromBranch: () => '', gh: { getPrSnapshot: () => ({ ok: true, pr: { body, files: [] } }) } };
  for (const fn of [resolvePrFeature, featureFromPr]) assert.strictEqual(fn(ctx, 9, 'bugfix/payment'), '', '空白/前导零 Issue Goal 必须解析为 Issue 交付（Feature 为空）');
  const conflictCtx = { featureFromBranch: () => '', gh: { getPrSnapshot: () => ({ ok: true, pr: { body: meta({ feature: 'demo', goal_id: ' issue-049-goal ' }), files: [] } }) } };
  for (const fn of [resolvePrFeature, featureFromPr]) assert.throws(() => fn(conflictCtx, 9, 'bugfix/payment'), /META_IDENTITY_CONFLICT/);
});

test('R7：impact marker 的 issue 归一（049/49/空白）并通过重复检测归一', () => {
  const marker = JSON.stringify({ issue: ' 049 ', level: 'R1', contract_impact: 'none', adrs: [], regression: ['tests/unit/fastpath-protection.test.js'], rollback: 'revert' });
  assert.strictEqual(auth.mergeImpactVerdict(`<!-- loopx-impact: ${marker} -->`, '49', ['tests/unit/fastpath-protection.test.js']), 'OK R1');
  const dupBody = `<!-- loopx-impact: ${marker} -->\n<!-- loopx-impact: ${JSON.stringify({ ...JSON.parse(marker), issue: '49' })} -->`;
  assert.strictEqual(auth.mergeImpactVerdict(dupBody, '49', []), 'DUPLICATE_IMPACT_MARKER');
  assert.deepStrictEqual(auth.markerFromBody(dupBody, 'impact', '049'), { __duplicate__: 'impact', issue: '49' });
});

test('R7：pr update --issue 显式 --goal-id 不得覆盖既有跨 Issue meta 冲突（含前导零/空白）', () => {
  for (const [metaGoal, explicitGoal] of [['issue-50-goal', 'issue-49-goal'], [' issue-050-goal ', 'custom-goal']]) {
    withSetup('fast-fix/issue-49-1700000000', (dir) => {
      const bodyFile = setupUpdateGh(dir, 'fast-fix/issue-49-1700000000', `${meta({ goal_id: metaGoal })}\n${impact()}\n`);
      const res = run(dir, ['pr', 'update', '115', '--issue', '49', '--goal-id', explicitGoal]);
      assert.strictEqual(res.status, 1, `${metaGoal}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-50-goal/);
      assert.strictEqual(fs.existsSync(bodyFile), false, '跨 Issue meta 冲突必须在写回前阻断');
    });
  }
});

test('R7：pr ready 面对 meta.feature 与 Issue Goal 并存时 META_IDENTITY_CONFLICT fail-closed、不转 Ready', async () => {
  let readyCalls = 0;
  const snapshot = SNAPSHOT({
    headRefName: 'bugfix/payment', isDraft: true,
    body: meta({ feature: 'demo', goal_id: ' issue-049-goal ' }),
  });
  const ctx = prCtx({
    branch: 'feature/demo', feature: 'demo', snapshot,
    gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
  });
  await assert.rejects(() => prWorkflow.cmdPr(ctx, ['ready', '115']), /META_IDENTITY_CONFLICT/);
  assert.strictEqual(readyCalls, 0);
});

test('R7：pr create/update/ready 成功后的 evidence hook 按目标身份触发，Issue 目标不投影本地 Feature', () => withTmp('pr-evidence-target-', (dir) => {
  const calls = [];
  return withStubs([
    [preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })],
    [evidence, 'safeProjectEvidence', (c, opts) => { calls.push(opts); return { ok: true }; }],
  ], async () => {
    fs.mkdirSync(path.join(dir, '.loopx'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'specs/features/demo'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs/features/demo/04-contract.md'), '# Feature Contract: demo\n- **LoopX Goal**: `goal-demo-uuid`\n');
    writeRegistry(REG(dir), [{ id: 'goal-demo-uuid', feature: 'demo', display_name: 'Demo', status: 'active', repo: dir, state_file: '.loopx/goals/goal-demo-uuid/ACTIVE_GOAL_STATE.md' }]);
    const head = HEAD;
    const makeCtx = (snapshot, { draft = true } = {}) => prCtx({
      snapshot: { ...snapshot, isDraft: draft },
      git: (args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? `${head}\n` : 'lib/workflows/pr.js\n', stderr: '' }),
      gh: {
        getRepo: () => ({ ok: true, repo: 'owner/repo' }), listOpenPrs: () => ({ ok: true, prs: [] }),
        getIssue: () => ({ ok: true, issue: { body: '- **Impact**: R1\n', title: 'fix' } }),
        editPr: () => ({ ok: true }), readyPr: () => ({ ok: true }),
      },
      ctx: {
        projectRoot: dir, registryPath: REG(dir), env: {},
        sha256File: () => 'b'.repeat(64), runDir: () => fs.mkdtempSync(path.join(dir, 'run-')),
        runNodeModule: nodeRunner({ topic: true }), loopxRun: () => ({ status: 0, stdout: '{}', stderr: '' }),
      },
    });
    const issueSnapshot = {
      number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null,
      headRefOid: head, headRefName: 'fix/issue-49', baseRefName: 'main', files: [{ path: 'lib/workflows/pr.js' }],
      body: `${meta({ goal_id: 'issue-49-goal' })}\n${impact({ issue: 49, regression: [] })}`,
    };
    await prWorkflow.cmdPr(makeCtx(issueSnapshot), ['update', '115', '--issue', '49']);
    assert.strictEqual(calls.length, 0, 'Issue PR 成功路径不得按本地 feature/demo 调用 evidence hook');
    const featureSnapshot = {
      number: 116, url: 'https://example.test/pr/116', state: 'OPEN', mergedAt: null,
      headRefOid: head, headRefName: 'feature/demo', baseRefName: 'main', files: [{ path: 'lib/workflows/pr.js' }], body: '',
    };
    await prWorkflow.cmdPr(makeCtx(featureSnapshot), ['ready', '116']);
    assert.strictEqual(calls.length, 1, 'Feature 目标 ready 成功仍须调用 evidence hook');
    assert.strictEqual(calls[0].feature, 'demo');
    assert.strictEqual(calls[0].pr, '116');
    assert.strictEqual(calls[0].branch, 'feature/demo');
    assert.strictEqual(calls[0].autoPr, false);
  });
}));

test('R8：approve/merge 在 feature 与 issue 分支上始终校验 PR meta 冲突，不提前绕过', () => {
  const conflictBody = meta({ feature: 'demo', goal_id: 'issue-49-goal' });
  for (const branch of ['feature/demo', 'fix/issue-49', 'fast-fix/issue-49-1700000000', 'bugfix/payment']) {
    const ctx = { featureFromBranch: () => 'demo', gh: { getPrSnapshot: () => ({ ok: true, pr: { body: conflictBody, files: [] } }) } };
    for (const fn of [resolvePrFeature, featureFromPr]) assert.throws(() => fn(ctx, 9, branch), /META_IDENTITY_CONFLICT/, `${fn.name} ${branch}`);
  }
});

test('R8：Feature 分支与 PR meta 的 Issue Goal/不同 Feature 冲突一律 GOAL_BINDING_CONFLICT', () => {
  const ctxFor = (body) => ({ featureFromBranch: () => 'demo', gh: { getPrSnapshot: () => ({ ok: true, pr: { body, files: [] } }) } });
  for (const body of [meta({ goal_id: 'issue-49-goal' }), meta({ feature: 'beta', goal_id: 'beta-goal' })]) {
    for (const fn of [resolvePrFeature, featureFromPr]) assert.throws(() => fn(ctxFor(body), 9, 'feature/demo'), /GOAL_BINDING_CONFLICT/, `${fn.name} ${body}`);
  }
  for (const fn of [resolvePrFeature, featureFromPr]) assert.strictEqual(fn(ctxFor(meta({ feature: 'demo', goal_id: 'demo-goal' })), 9, 'feature/demo'), 'demo');
});

test('R8：updatePr Feature 写路径统一 Resolver，拒绝 Issue Goal/未登记 Goal 且不调用 gh editPr', () => withTmp('pr-update-feature-resolver-', (dir) => {
  let edits = 0;
  const head = HEAD;
  const registryFile = REG(dir);
  const baseGoal = { id: 'demo-goal', display_name: 'Demo Goal', status: 'active', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' };
  const issueGoal = { id: 'issue-49-goal', display_name: 'Issue 49 Goal', status: 'active', repo: dir, state_file: '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md' };
  const stubs = [
    [binding, 'resolveLiveBinding', () => ({ selection: { ok: true, sliceId: 'S1', prRole: 'slice', strictScope: false, approvedBaseRevision: '' }, trusted: { approvedBaseRevision: '', frozenAnchorDigests: null } })],
    [binding, 'readScopeContractText', () => ''],
    [preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })],
    [evidence, 'safeProjectEvidence', () => ({ ok: true })],
  ];
  const makeCtx = (body) => prCtx({
    snapshot: { number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, headRefOid: head, headRefName: 'feature/demo', baseRefName: 'main', isDraft: true, body, files: [{ path: 'lib/workflows/pr.js' }] },
    git: (args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? `${head}\n` : 'lib/workflows/pr.js\n', stderr: '' }),
    gh: {
      getRepo: () => ({ ok: true, repo: 'owner/repo' }), listOpenPrs: () => ({ ok: true, prs: [] }),
      getIssue: () => ({ ok: true, issue: { body: '', title: 'fix' } }), editPr: () => { edits += 1; return { ok: true }; },
    },
    ctx: {
      projectRoot: dir, registryPath: registryFile, env: {}, featurePath: (f) => path.join(dir, 'specs/features', f),
      sha256File: () => 'b'.repeat(64), runDir: () => dir,
      runNodeModule: nodeRunner({ candidate: JSON.stringify({ key: '', roots: [], stack_parent: null, issue: null }) }),
      loopxRun: () => ({ status: 0, stdout: '{}', stderr: '' }),
    },
  });
  return withStubs(stubs, async () => {
    writeRegistry(registryFile, [issueGoal]);
    await assert.rejects(() => prWorkflow.cmdPr(makeCtx(''), ['update', '115', '--goal-id', 'issue-49-goal']), /GOAL_BINDING_CONFLICT[\s\S]*不得绑定 Issue Goal/, 'Feature 写路径显式绑定 Issue Goal 必须由统一 Resolver 门拒绝');
    writeRegistry(registryFile, [baseGoal, issueGoal]);
    const cases = [
      { args: ['update', '115', '--goal-id', 'goal-ghost-uuid'], body: '', re: /GOAL_NOT_FOUND/ },
      { args: ['update', '115'], body: meta({ feature: 'demo', goal_id: 'issue-49-goal' }), re: /META_IDENTITY_CONFLICT/ },
    ];
    for (const { args, body, re } of cases) await assert.rejects(() => prWorkflow.cmdPr(makeCtx(body), args), re, `${args.join(' ')} body=${body}`);
    assert.strictEqual(edits, 0, 'Resolver 拒绝必须发生在 gh.editPr 与 evidence hook 之前');
  });
}));

test('R8：pr update --title fix 115 demo 等选项在前时 evidence hook 仍拿到真实 PR 号', () => withTmp('pr-evidence-position-', (dir) => {
  const calls = [];
  const head = HEAD;
  const registryFile = REG(dir);
  writeRegistry(registryFile, [{ id: 'demo-goal', display_name: 'Demo Goal', status: 'active', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' }]);
  const stubs = [
    [binding, 'resolveLiveBinding', () => ({ selection: { ok: true, sliceId: 'S1', prRole: 'slice', strictScope: false, approvedBaseRevision: '' }, trusted: { approvedBaseRevision: '', frozenAnchorDigests: null } })],
    [binding, 'readScopeContractText', () => ''],
    [preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })],
    [evidence, 'safeProjectEvidence', (ctx, opts) => { calls.push(opts); return { ok: true }; }],
  ];
  return withStubs(stubs, async () => {
    const ctx = prCtx({
      snapshot: { number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, headRefOid: head, headRefName: 'feature/demo', baseRefName: 'main', isDraft: true, body: meta({ feature: 'demo', goal_id: 'demo-goal' }), files: [] },
      git: (args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? `${head}\n` : 'lib/workflows/pr.js\n', stderr: '' }),
      gh: {
        getRepo: () => ({ ok: true, repo: 'owner/repo' }), listOpenPrs: () => ({ ok: true, prs: [] }),
        getIssue: () => ({ ok: true, issue: { body: '', title: 'fix' } }), editPr: () => ({ ok: true }),
      },
      ctx: {
        projectRoot: dir, registryPath: registryFile, env: {}, featurePath: (f) => path.join(dir, 'specs/features', f),
        sha256File: () => 'b'.repeat(64), runDir: () => dir,
        runNodeModule: nodeRunner({ candidate: JSON.stringify({ key: '', roots: [], stack_parent: null, issue: null }) }),
        loopxRun: () => ({ status: 0, stdout: '{}', stderr: '' }),
      },
    });
    const rc = await prWorkflow.cmdPr(ctx, ['update', '--title', 'fix', '115', 'demo']);
    assert.strictEqual(rc, 0);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].pr, '115', 'options 在前时 evidence hook 必须拿到真实 PR 号');
    assert.strictEqual(calls[0].feature, 'demo');
  });
}));

test('R9：approve/merge 在 Issue 分支解析单一自定义 Goal meta 不误判 stray，冲突仍拒绝', () => {
  const customCtx = { featureFromBranch: () => '', gh: { getPrSnapshot: () => ({ ok: true, pr: { body: meta({ goal_id: 'custom-goal' }), files: [] } }) } };
  for (const branch of ['fix/issue-49', 'fast-fix/issue-49-1700000000']) {
    for (const fn of [resolvePrFeature, featureFromPr]) assert.strictEqual(fn(customCtx, 9, branch), '', `${fn.name} ${branch} 单一自定义 Goal meta 应归入 Issue 权威`);
  }
  const crossGoalCtx = { featureFromBranch: () => '', gh: { getPrSnapshot: () => ({ ok: true, pr: { body: meta({ goal_id: 'issue-50-goal' }), files: [] } }) } };
  for (const fn of [resolvePrFeature, featureFromPr]) assert.throws(() => fn(crossGoalCtx, 9, 'fix/issue-49'), /GOAL_BINDING_CONFLICT/);
});

test('R9：Feature 分支 pr create --issue 在创建前被 GOAL_BINDING_CONFLICT 拒绝', async () => {
  let createCalls = 0;
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    const ctx = prCtx({ branch: 'feature/demo', feature: 'demo', gh: { createPr: () => { createCalls += 1; return { ok: true }; } } });
    await assert.rejects(() => prWorkflow.cmdPr(ctx, ['create', '--issue', '49']), /GOAL_BINDING_CONFLICT[\s\S]*Feature 分支/);
    assert.strictEqual(createCalls, 0);
  });
});

test('R9：pr update --issue 目标 PR head 为 Feature 分支时拒绝且不 editPr/evidence', async () => {
  let edits = 0;
  const snapshot = SNAPSHOT({ headRefName: 'feature/demo', isDraft: true, body: meta({ goal_id: 'issue-49-goal' }) });
  await withStubs([
    [preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })],
    [evidence, 'safeProjectEvidence', () => { edits += 100; return { ok: true }; }],
  ], async () => {
    const ctx = prCtx({ branch: 'chore/scratch', feature: '', snapshot, gh: { editPr: () => { edits += 1; return { ok: true }; } } });
    await assert.rejects(() => prWorkflow.cmdPr(ctx, ['update', '115', '--issue', '49']), /GOAL_BINDING_CONFLICT[\s\S]*Feature 分支/);
    assert.strictEqual(edits, 0);
  });
});

test('R9：pr ready 统一走 Resolver，拒绝 Feature 分支绑定 Issue Goal 且不调用 readyPr', async () => {
  let readyCalls = 0;
  const snapshot = SNAPSHOT({ headRefName: 'feature/demo', isDraft: true, body: meta({ goal_id: 'issue-49-goal' }) });
  const ctx = prCtx({ branch: 'chore/scratch', feature: '', snapshot, gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } } });
  await assert.rejects(() => prWorkflow.cmdPr(ctx, ['ready', '115']), /GOAL_BINDING_CONFLICT/);
  assert.strictEqual(readyCalls, 0);
});

test('R10：merge 主路径对 Issue 分支单一自定义 Goal meta 不再误报 GOAL_BINDING_CONFLICT', () => withTmp('merge-custom-issue-goal-', async (dir) => {
  const snapshot = {
    number: 9, headRefName: 'fix/issue-49', headRefOid: HEAD, baseRefName: 'main', state: 'OPEN', mergedAt: null,
    reviewDecision: 'CHANGES_REQUESTED', body: `${meta({ goal_id: 'custom-goal' })}\n${impact()}`,
    files: [{ path: 'tests/unit/issue-branch-identity.test.js' }],
  };
  const ctx = mergeCtx(dir, { snapshot, issueBody: '- **Impact**: R1\n' });
  let error = null;
  try { await cmdMerge(ctx, ['9']); } catch (e) { error = e; }
  assert.ok(error, '应进入后续审批/登记门');
  assert.doesNotMatch(String(error.message), /GOAL_BINDING_CONFLICT/);
  assert.match(String(error.message), /未登记|APPROVED/);
}));

test('R10：pr ready 缺失 headRefName 或首次快照失败均 fail-closed 且不调用 readyPr', async () => {
  let readyCalls = 0;
  const missingHead = {
    number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, headRefOid: HEAD, headRefName: '',
    baseRefName: 'main', isDraft: true, body: meta({ goal_id: 'issue-49-goal' }), files: [],
  };
  const makeCtx = (getSnap) => prCtx({ branch: 'chore/scratch', feature: '', getSnapshot: getSnap, gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } } });
  await assert.rejects(() => prWorkflow.cmdPr(makeCtx(() => ({ ok: true, pr: missingHead })), ['ready', '115']), /headRefName[\s\S]*pr ready|IDENTITY_UNRESOLVED/);
  assert.strictEqual(readyCalls, 0);
  const valid = { ...missingHead, headRefName: 'bugfix/payment', body: impact({ issue: 99 }) };
  let calls = 0;
  await assert.rejects(() => prWorkflow.cmdPr(makeCtx(() => { calls += 1; return calls === 1 ? { ok: false, pr: null } : { ok: true, pr: valid }; }), ['ready', '115']), /无法读取 PR #115 的 snapshot/);
  assert.strictEqual(readyCalls, 0);
});

test('R10：多段/畸形 feature/* 分支 create/update/ready 统一按 Feature 门拒绝', async () => {
  let createCalls = 0; let editCalls = 0; let readyCalls = 0;
  const headRef = 'feature/demo/S1/x';
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    const createCtx = prCtx({ branch: headRef, feature: 'demo', gh: { createPr: () => { createCalls += 1; return { ok: true }; } } });
    await assert.rejects(() => prWorkflow.cmdPr(createCtx, ['create', '--issue', '49']), /GOAL_BINDING_CONFLICT[\s\S]*Feature 分支/);
    assert.strictEqual(createCalls, 0);
    const snapshot = SNAPSHOT({ headRefName: headRef, isDraft: true, body: `${meta({ goal_id: 'issue-49-goal' })}\n${impact()}` });
    const targetCtx = prCtx({
      branch: 'chore/scratch', feature: '', snapshot,
      gh: { editPr: () => { editCalls += 1; return { ok: true }; }, readyPr: () => { readyCalls += 1; return { ok: true }; } },
    });
    await assert.rejects(() => prWorkflow.cmdPr(targetCtx, ['update', '115', '--issue', '49']), /GOAL_BINDING_CONFLICT[\s\S]*Feature 分支/);
    assert.strictEqual(editCalls, 0);
    await assert.rejects(() => prWorkflow.cmdPr(targetCtx, ['ready', '115']), /GOAL_BINDING_CONFLICT/);
    assert.strictEqual(readyCalls, 0);
  });
});

test('R11：pr ready 二次读取必须 fresh snapshot，并以 fresh 身份结果复验后才转 Ready', async () => {
  let readyCalls = 0;
  const seenOpts = [];
  const snapshot = SNAPSHOT({ headRefName: 'feature/demo', isDraft: true });
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    const ctx = prCtx({
      branch: 'feature/demo', feature: 'demo', snapshot,
      getSnapshot: (_pr, opts = {}) => {
        seenOpts.push(opts.fresh === true);
        return { ok: true, pr: opts.fresh === true ? { ...snapshot, headRefName: '' } : snapshot };
      },
      gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
    });
    await assert.rejects(() => prWorkflow.cmdPr(ctx, ['ready', '115']), /IDENTITY_UNRESOLVED|headRefName/);
    assert.strictEqual(seenOpts[0], false, '首次读取为普通快照');
    assert.strictEqual(seenOpts[1], true, 'readyPr 二次读取必须要求 fresh: true 绕过缓存');
    assert.strictEqual(readyCalls, 0);
  });
});

test('R11：pr ready / approve resolvePrFeature 对 registry 显式归属其他 Feature 的 UUID Goal 拒绝', () => withTmp('goal-uuid-owner-', async (dir) => {
  const registryFile = REG(dir);
  writeRegistry(registryFile, [
    { id: 'goal-beta-uuid-1234', feature: 'beta', display_name: 'Beta Goal', status: 'active', repo: dir, state_file: '.loopx/goals/goal-beta-uuid-1234/ACTIVE_GOAL_STATE.md' },
    { id: 'demo-goal', feature: 'demo', display_name: 'Demo Goal', status: 'active', repo: dir, state_file: '.loopx/goals/demo-goal/ACTIVE_GOAL_STATE.md' },
  ]);
  const body = meta({ goal_id: 'goal-beta-uuid-1234' });
  let readyCalls = 0;
  const readyCtx = prCtx({
    branch: 'feature/demo', feature: 'demo',
    snapshot: { number: 115, headRefName: 'feature/demo', headRefOid: HEAD, isDraft: true, body },
    gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
    ctx: { projectRoot: dir, registryPath: registryFile, env: {} },
  });
  await assert.rejects(() => prWorkflow.cmdPr(readyCtx, ['ready', '115']), /GOAL_BINDING_CONFLICT/);
  assert.strictEqual(readyCalls, 0, '归属其他 Feature 的 UUID Goal 不得调用 readyPr');
  const approveCtx = { projectRoot: dir, registryPath: registryFile, featureFromBranch: () => 'demo', gh: { getPrSnapshot: () => ({ ok: true, pr: { headRefName: 'feature/demo', body } }) } };
  assert.throws(() => resolvePrFeature(approveCtx, 9, 'feature/demo'), /GOAL_BINDING_CONFLICT/);
}));

test('R11：merge 显式 --goal-id 携带 meta.feature 时必须用 registry 校验目标 Goal 归属', () => withTmp('merge-meta-feature-owner-', async (dir) => {
  const registryFile = REG(dir);
  writeRegistry(registryFile, [
    { id: 'issue-49-goal', display_name: 'Issue 49 Goal', status: 'active', repo: dir, state_file: '.loopx/goals/issue-49-goal/ACTIVE_GOAL_STATE.md' },
    { id: 'goal-beta-uuid-1234', feature: 'beta', display_name: 'Beta Goal', status: 'active', repo: dir, state_file: '.loopx/goals/goal-beta-uuid-1234/ACTIVE_GOAL_STATE.md' },
  ]);
  const body = `${meta({ feature: 'demo', goal_id: 'goal-beta-uuid-1234' })}\n${impact()}`;
  let mergeCalls = 0; let lifecycleCalls = 0;
  const snapshot = {
    number: 9, headRefName: 'fix/issue-49', headRefOid: HEAD, baseRefName: 'main', state: 'OPEN', mergedAt: null,
    reviewDecision: 'CHANGES_REQUESTED', body, files: [{ path: 'tests/unit/issue-branch-identity.test.js' }],
  };
  const ctx = mergeCtx(dir, {
    snapshot, issueBody: '- **Impact**: R1\n',
    gh: { mergePr: () => { mergeCalls += 1; return { ok: true }; } },
    ctx: { loopxRun: () => { lifecycleCalls += 1; return { status: 0, stdout: '{}', stderr: '' }; } },
  });
  await assert.rejects(() => cmdMerge(ctx, ['9', '--goal-id', 'goal-beta-uuid-1234']), /GOAL_BINDING_CONFLICT/);
  assert.strictEqual(mergeCalls, 0, '身份门失败不得调用 gh merge');
  assert.strictEqual(lifecycleCalls, 0, '身份门失败不得执行 Goal 生命周期补偿');
}));

test('R12：pr ready fresh 快照必须重新执行 HEAD 一致性与跨模式校验，不只看身份', async () => {
  let readyCalls = 0; let reads = 0;
  const headA = 'a'.repeat(40); const headB = 'b'.repeat(40);
  const baseSnap = { number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, baseRefName: 'main', isDraft: true, body: '', files: [] };
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    const ctxHead = prCtx({
      branch: 'feature/demo', feature: 'demo', head: headA,
      getSnapshot: (_pr, opts = {}) => {
        reads += 1;
        return { ok: true, pr: { ...baseSnap, headRefOid: opts.fresh === true ? headB : headA, headRefName: 'feature/demo' } };
      },
      gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
    });
    await assert.rejects(() => prWorkflow.cmdPr(ctxHead, ['ready', '115']), /HEAD 不一致/);
    assert.strictEqual(readyCalls, 0, 'fresh 快照 head 变化后不得调用 readyPr');
    assert.ok(reads >= 2);
    const ctxMode = prCtx({
      branch: 'feature/demo', feature: 'demo', head: headA,
      getSnapshot: (_pr, opts = {}) => ({
        ok: true,
        pr: opts.fresh === true
          ? { ...baseSnap, headRefOid: headA, headRefName: 'fix/issue-49', body: impact() }
          : { ...baseSnap, headRefOid: headA, headRefName: 'feature/demo' },
      }),
      gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
    });
    await assert.rejects(() => prWorkflow.cmdPr(ctxMode, ['ready', '115']), /跨模式冲突|headRefName/);
    assert.strictEqual(readyCalls, 0, 'fresh 快照变为 issue-delivery 后跨模式必须拒绝');
  });
});

test('R12：pr ready 支持选项在前的 --goal-id（按位置参数扫 PR 号）', async () => {
  let readyCalls = 0;
  const head = HEAD;
  const snapshot = SNAPSHOT({ headRefOid: head, headRefName: 'fix/issue-49', isDraft: true, body: impact() });
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    const ctx = prCtx({ branch: 'fix/issue-49', feature: '', head, snapshot, gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } } });
    await prWorkflow.cmdPr(ctx, ['ready', '--goal-id', 'issue-49-goal', '115']);
    assert.strictEqual(readyCalls, 1, '选项在前仍必须取到 PR 115 并转 Ready');
  });
});

test('R12：merge 非 Feature 分支仅 meta.feature 无 goal_id 时也必须 Resolver fail-closed，不得静默合入 docs-only', () => withTmp('merge-meta-feature-nogoal-', async (dir) => {
  writeRegistry(REG(dir), []);
  let mergeCalls = 0;
  const snapshot = {
    number: 9, headRefName: 'chore/scratch', headRefOid: HEAD, baseRefName: 'main', state: 'OPEN', mergedAt: null,
    reviewDecision: 'CHANGES_REQUESTED', body: meta({ feature: 'demo' }), files: [{ path: 'docs/readme.md' }],
  };
  const ctx = mergeCtx(dir, { snapshot, gh: { mergePr: () => { mergeCalls += 1; return { ok: true }; } } });
  await assert.rejects(() => cmdMerge(ctx, ['9']), /GOAL_NOT_FOUND|GOAL_BINDING_CONFLICT|无法读取 PR|未分类/);
  assert.strictEqual(mergeCalls, 0, 'meta.feature 身份解析失败不得合入');
}));

test('R13：merge 非 Feature/Issue 分支显式 --goal-id 必须校验项目 registry repo 作用域并零副作用失败', () => withTmp('merge-explicit-goal-scope-', async (dir) => {
  writeRegistry(REG(dir), [{
    id: 'goal-foreign-uuid', feature: 'beta', display_name: 'Foreign Goal', status: 'active',
    repo: path.join(dir, 'other-repo'), state_file: '.loopx/goals/goal-foreign-uuid/ACTIVE_GOAL_STATE.md',
  }]);
  let mergeCalls = 0; let lifecycleCalls = 0;
  const snapshot = {
    number: 9, headRefName: 'chore/scratch', headRefOid: HEAD, baseRefName: 'main', state: 'OPEN', mergedAt: null,
    reviewDecision: 'CHANGES_REQUESTED', body: '', files: [{ path: 'docs/readme.md' }],
  };
  const ctx = mergeCtx(dir, {
    snapshot,
    gh: { mergePr: () => { mergeCalls += 1; return { ok: true }; } },
    ctx: { loopxRun: () => { lifecycleCalls += 1; return { status: 0, stdout: '{}', stderr: '' }; } },
  });
  await assert.rejects(() => cmdMerge(ctx, ['9', '--goal-id', 'goal-foreign-uuid']), /GOAL_NOT_FOUND|GOAL_BINDING_CONFLICT/);
  assert.strictEqual(mergeCalls, 0, '显式 --goal-id 身份门失败不得合入');
  assert.strictEqual(lifecycleCalls, 0, '身份门失败不得执行任何 Goal 生命周期补偿');
}));

test('R13：pr ready fresh 快照丢失 Feature/Issue 分类时必须在 HEAD 门之前 fail-closed', async () => {
  let readyCalls = 0;
  const head = HEAD;
  const baseSnap = { number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, headRefOid: head, baseRefName: 'main', isDraft: true, files: [] };
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    const ctx = prCtx({
      branch: 'feature/demo', feature: 'demo', head,
      getSnapshot: (_pr, opts = {}) => ({
        ok: true,
        pr: opts.fresh === true
          ? { ...baseSnap, headRefName: 'chore/renamed', body: meta({ goal_id: 'custom-goal' }) }
          : { ...baseSnap, headRefName: 'feature/demo', body: '' },
      }),
      gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
    });
    await assert.rejects(() => prWorkflow.cmdPr(ctx, ['ready', '115']), /跨模式冲突|分类漂移/);
    assert.strictEqual(readyCalls, 0, 'fresh 丢失 Feature 分类不得调用 readyPr');
  });
});

test('R13：pr ready fresh 重建后必须用 fresh 目标重新执行预审，不得沿用首次元数据放行', async () => {
  const seen = [];
  const head = HEAD;
  const prMeta = (label) => `<!-- loopx-meta: {"feature":"demo","goal_id":"demo-goal","slice_id":"${label}","pr_role":"slice"} -->`;
  await withStubs([
    [binding, 'resolveLiveBinding', () => ({ selection: { ok: true, sliceId: 'S1', prRole: 'slice', strictScope: false, approvedBaseRevision: '' }, trusted: { approvedBaseRevision: '', frozenAnchorDigests: null } })],
    [preReview, 'runPreReviewCheck', (_ctx, opts) => { seen.push(opts); return seen.length >= 2 ? { ok: false, violations: ['fresh pre-review drift'] } : { ok: true, violations: [] }; }],
  ], async () => {
    let readyCalls = 0;
    const ctx = prCtx({
      branch: 'feature/demo', feature: 'demo', head,
      getSnapshot: (_pr, opts = {}) => ({
        ok: true,
        pr: {
          number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, headRefOid: head,
          headRefName: 'feature/demo', baseRefName: 'main', isDraft: true, files: [], body: opts.fresh === true ? prMeta('S2') : prMeta('S1'),
        },
      }),
      gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } },
    });
    await assert.rejects(() => prWorkflow.cmdPr(ctx, ['ready', '115']), /fresh pre-review drift/);
    assert.strictEqual(seen.length, 2, '首次预审 + fresh 重建后预审必须各执行一次');
    assert.strictEqual(seen[0].prMeta.slice_id, 'S1');
    assert.strictEqual(seen[1].prMeta.slice_id, 'S2', 'fresh 预审必须使用 fresh 快照的 loopx-meta');
    assert.strictEqual(seen[1].currentHead, head, 'fresh 预审必须绑定 fresh headRefOid');
    assert.strictEqual(readyCalls, 0, 'fresh 预审失败不得调用 readyPr');
  });
});

test('R14：pr ready 在清空 Feature 前拒绝 Feature 分支/ meta.feature 与带编号 loopx-impact 的跨模式并存', async () => {
  let readyCalls = 0;
  const head = HEAD;
  const conflictSnapshots = [
    { number: 115, url: 'https://example.test/pr/115', state: 'OPEN', mergedAt: null, headRefOid: head, headRefName: 'feature/demo', baseRefName: 'main', isDraft: true, files: [], body: `${meta({ feature: 'demo', goal_id: 'demo-goal' })}\n${impact()}` },
    { number: 116, url: 'https://example.test/pr/116', state: 'OPEN', mergedAt: null, headRefOid: head, headRefName: 'bugfix/payment', baseRefName: 'main', isDraft: true, files: [], body: `${meta({ feature: 'demo', goal_id: 'demo-goal' })}\n${impact()}` },
  ];
  await withStubs([[preReview, 'runPreReviewCheck', () => ({ ok: true, violations: [] })]], async () => {
    for (const snapshot of conflictSnapshots) {
      const ctx = prCtx({ branch: 'HEAD', feature: '', head, snapshot, gh: { readyPr: () => { readyCalls += 1; return { ok: true }; } } });
      await assert.rejects(() => prWorkflow.cmdPr(ctx, ['ready', String(snapshot.number)]), /跨模式冲突/);
    }
    assert.strictEqual(readyCalls, 0, 'Feature 与 Issue 交付标记冲突不得调用 readyPr');
  });
});
