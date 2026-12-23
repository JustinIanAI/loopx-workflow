'use strict';
/**
 * Issue 修复模式的 PR 正文生成（authentic-review.js --issue-body-file）。
 * 动机来自 Issue 正文，不读 Feature 胶囊；验证矩阵仍来自本地四门禁实测。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const AUTH = path.join(PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js');
const sandbox = require('./helpers/m0-sandbox');

test('pr create --issue: contract_impact=changed 缺 --adr 时 fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-flags-');
  try {
    sandbox.mockGh(dir, 'echo "[mock gh] $*"; exit 0');
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--impact', 'R2', '--contract-impact', 'changed']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /--adr/);
    assert.match(res.stderr, /FAIL-CLOSED/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('--issue-body-file --impact R2：风险章节披露本次分级的合入义务（ADR/收据/回滚）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-pr-risk-'));
  try {
    fs.writeFileSync(path.join(dir, 'issue.md'), 'Gate flaky on reruns\n');
    fs.writeFileSync(path.join(dir, 'diff.patch'), 'diff --git a/bin/loopx-flow b/bin/loopx-flow\n--- a/bin/loopx-flow\n+++ b/bin/loopx-flow\n@@ -1 +1 @@\n-a\n+b\n');
    const res = spawnSync(process.execPath, [
      AUTH, '--generate-pr-body',
      '--issue-body-file', path.join(dir, 'issue.md'),
      '--diff-file', path.join(dir, 'diff.patch'),
      '--impact', 'R2'
    ], { cwd: dir, encoding: 'utf8', timeout: 180000 });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /impact:R2 的合入义务/);
    assert.match(res.stdout, /adr-accepted/);
    assert.match(res.stdout, /回滚/);
    assert.doesNotMatch(res.stdout, /impact:R0 为纯文档/, '风险章节必须按实际分级输出，而不是固定句式');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--issue-body-file 生成含 Issue 动机与真实 diff 的 PR 正文，不读 Feature 胶囊', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-pr-body-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'issue.md'), 'Gate flaky on reruns\n\nReproduction confirmed on main.\n');
    fs.writeFileSync(path.join(dir, 'diff.patch'), [
      'diff --git a/bin/loopx-flow b/bin/loopx-flow',
      'new file mode 100755',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/bin/loopx-flow',
      '@@ -0,0 +1 @@',
      '+echo hi',
      ''
    ].join('\n'));

    const res = spawnSync(process.execPath, [
      AUTH, '--generate-pr-body',
      '--issue-body-file', path.join(dir, 'issue.md'),
      '--diff-file', path.join(dir, 'diff.patch')
    ], { cwd: dir, encoding: 'utf8', timeout: 180000 });

    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /## 动机 \/ Motivation/);
    assert.match(res.stdout, /Gate flaky on reruns/);
    assert.match(res.stdout, /## 改动思路 \/ Approach/);
    assert.match(res.stdout, /`bin\/loopx-flow`/);
    assert.match(res.stdout, /### 验证矩阵/);
    assert.doesNotMatch(res.stdout, /NOT_PROVIDED（diff 中无该文件明细/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issue 正文自带的 loopx-meta / loopx-impact 标记不会混入 PR 正文', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-pr-markers-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'issue.md'), [
      '<!-- loopx-impact: {"level":"R0","contract_impact":"none","adrs":[],"regression":[],"rollback":""} -->',
      '',
      '## 动机',
      '',
      'Gate flaky on reruns',
      '',
      '<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->',
      ''
    ].join('\n'));

    const res = spawnSync(process.execPath, [
      AUTH, '--generate-pr-body',
      '--issue-body-file', path.join(dir, 'issue.md')
    ], { cwd: dir, encoding: 'utf8', timeout: 180000 });

    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /Gate flaky on reruns/);
    assert.strictEqual((res.stdout.match(/^## 动机 \/ Motivation$/gm) || []).length, 1, '4-Part 章节不得重复');
    assert.match(res.stdout, /^### 动机$/m, 'Issue 自带标题必须降一级');
    assert.doesNotMatch(res.stdout, /<!--\s*loopx-impact/, 'Issue 自带标记必须剥离，否则 merge 会读到错误分级');
    assert.doesNotMatch(res.stdout, /<!--\s*loopx-meta/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pr create --issue 从 Issue 正文读取 impact；失败提示指向 Issue 模式且不写 presentation', () => {
  const dir = sandbox.makeSandbox('issue-pr-impact-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    // sandbox 只复制 bin/lib/scripts；Issue 模式正文由 code-review 脚本及其依赖生成。
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-impact: {"level":"R0","contract_impact":"none","adrs":[],"regression":[],"rollback":""} -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    assert.match(body, /"level":"R0"/, '未传 --impact 时必须沿用 Issue 的分级，不能静默默认为 R1');
    assert.match(res.stderr, /pr create --issue 49/);
    assert.doesNotMatch(res.stderr, /presentation=pending/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 未显式传参时继承现有 R2 标记（不静默降级为 R1/none）', () => {
  const dir = sandbox.makeSandbox('issue-pr-inherit-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R2', issue: 49, contract_impact: 'changed',
      adrs: ['docs/adr/0023-x.md'],
      regression: ['tests/unit/issues/issue-49-alt.test.js'],
      rollback: 'revert PR #115'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    const written = JSON.parse(found[1]);
    assert.strictEqual(written.level, 'R2');
    assert.strictEqual(written.contract_impact, 'changed');
    assert.deepStrictEqual(written.adrs, ['docs/adr/0023-x.md']);
    assert.deepStrictEqual(written.regression, ['tests/unit/issues/issue-49-alt.test.js']);
    assert.strictEqual(written.rollback, 'revert PR #115');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 未传 --goal-id 时拒绝 PR meta 自定义 Goal 覆盖权威 issue-49-goal', () => {
  const dir = sandbox.makeSandbox('issue-pr-goal-inherit-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const impact = { level: 'R1', issue: 49, contract_impact: 'none', adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert' };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"custom-issue-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(impact) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.notStrictEqual(res.status, 0, `Issue 分支无显式 --goal-id 时不得用自定义 meta 覆盖权威 issue-49-goal: ${res.stdout}${res.stderr}`);
    assert.match(`${res.stdout}${res.stderr}`, /GOAL_BINDING_CONFLICT[\s\S]*issue-49-goal/);
    assert.strictEqual(fs.existsSync(bodyFile), false, 'fail-closed 不得调用 gh pr edit 写回正文');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 显式 --impact 低于 Issue 声明 → fail-closed（不允许静默降级）', () => {
  const dir = sandbox.makeSandbox('issue-pr-impact-warn-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R2"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--impact', 'R1']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /低于 Issue #49 声明的 R2/, 'R2→R1 会丢掉 rollback/ADR 义务，必须阻断');
    assert.ok(!fs.existsSync(bodyFile), '降级被阻断时不得写出 PR 正文');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 只在 LoopX 严格收据存在时才引用本地 gate-results.json', () => {
  const dir = sandbox.makeSandbox('issue-pr-evidence-');
  try {
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, 'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi\nif [[ "$1" == "pr" && "$2" == "create" ]]; then exit 1; fi\nexit 0');
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
      head,
      gates: [
        { name: 'typecheck', status: 'passed' },
        { name: 'lint', status: 'passed' },
        { name: 'build', status: 'passed' },
        { name: 'test', status: 'passed' }
      ]
    }));
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /未核验到 .*严格收据/, '没有 LoopX 收据时不得把本地 gate-results.json 当证据');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 显式 --impact/--contract-impact 不能低于现有标记', () => {
  const dir = sandbox.makeSandbox('issue-pr-update-downgrade-');
  try {
    const marker = {
      level: 'R2', issue: 49, contract_impact: 'changed',
      adrs: ['docs/adr/0023-x.md'],
      regression: ['tests/unit/issues/issue-49.test.js'],
      rollback: 'revert PR #115'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const downgraded = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--impact', 'R1']);
    assert.strictEqual(downgraded.status, 1, `${downgraded.stdout}${downgraded.stderr}`);
    assert.match(downgraded.stderr, /低于现有标记的 R2/);

    const contractDowngrade = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--contract-impact', 'none']);
    assert.strictEqual(contractDowngrade.status, 1, `${contractDowngrade.stdout}${contractDowngrade.stderr}`);
    assert.match(contractDowngrade.stderr, /低于现有标记的 changed/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 读取现有标记失败 → fail-closed（不静默降级）', () => {
  const dir = sandbox.makeSandbox('issue-pr-update-readfail-');
  try {
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      // head 分支可读，正文/标记读取失败才是本用例要验证的守卫。
      '  if [[ "$*" == *"headRefName"* ]]; then echo "fix/issue-49"; exit 0; fi',
      '  exit 1',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /无法读取 PR #115 (正文|的 loopx-meta)/, '读不到既有标记时必须阻断，不能重写成 R1 或重绑 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 按 goal 读取门禁证据，避免并发 check 交叉覆盖', () => {
  const dir = sandbox.makeSandbox('issue-pr-scoped-evidence-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    sandbox.mockLoopx(dir, 'exit 0');
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const gates = ['typecheck', 'lint', 'build', 'test'].map((name) => ({ name, status: 'passed', exit_code: 0 }));
    fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
    // 无后缀文件会被同一 checkout 里另一个 Goal 的 check 覆盖；本 Goal 必须读带作用域的文件。
    fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head: 'f'.repeat(40),
      gates: gates.map((g) => ({ ...g, status: 'failed', exit_code: 1 }))
    }));
    fs.writeFileSync(path.join(dir, '.loopx/state/gate-results-issue-49-goal.json'), JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0', head, gates
    }));
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    for (const name of ['typecheck', 'lint', 'build', 'test']) {
      assert.match(body, new RegExp('`npm run ' + name + '` \\| PASSED'), body);
    }
    assert.doesNotMatch(body, /FAILED/, '被其他 Goal 覆盖的无后缀证据不得混入');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue --regression 覆盖默认复现测试路径', () => {
  const dir = sandbox.makeSandbox('issue-pr-regression-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--regression', 'tests/unit/issues/custom-49.test.js']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    assert.deepStrictEqual(JSON.parse(found[1]).regression, ['tests/unit/issues/custom-49.test.js']);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create/update --issue 与 fix/issue-<n> 分支不一致 → fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-branch-');
  try {
    sandbox.mockGh(dir, 'echo "[mock gh] $*"; exit 0');
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const created = sandbox.run(dir, ['pr', 'create', '--issue', '77']);
    assert.strictEqual(created.status, 1, `${created.stdout}${created.stderr}`);
    assert.match(created.stderr, /不一致/);
    const updated = sandbox.run(dir, ['pr', 'update', '115', '--issue', '77']);
    assert.strictEqual(updated.status, 1, `${updated.stdout}${updated.stderr}`);
    assert.match(updated.stderr, /不一致/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue: 非法 --issue/--contract-impact 与 changed 缺 --adr 均 fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-update-');
  try {
    // head 分支必须可读且指向同一 Issue：本用例验证的是参数校验，不是归属守卫。
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" && "$*" == *"headRefName"* ]]; then echo "fix/issue-49"; exit 0; fi',
      'echo "[mock gh] $*"',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const badIssue = sandbox.run(dir, ['pr', 'update', '115', '--issue', 'abc']);
    assert.strictEqual(badIssue.status, 1, `${badIssue.stdout}${badIssue.stderr}`);
    assert.match(badIssue.stderr, /--issue/);

    const badImpact = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--impact', 'R9']);
    assert.strictEqual(badImpact.status, 1, `${badImpact.stdout}${badImpact.stderr}`);
    assert.match(badImpact.stderr, /--impact/);

    const badContract = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--contract-impact', 'maybe']);
    assert.strictEqual(badContract.status, 1, `${badContract.stdout}${badContract.stderr}`);
    assert.match(badContract.stderr, /--contract-impact/);

    const missingAdr = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--impact', 'R2', '--contract-impact', 'changed']);
    assert.strictEqual(missingAdr.status, 1, `${missingAdr.stdout}${missingAdr.stderr}`);
    assert.match(missingAdr.stderr, /--adr/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue: impact:R0 + --contract-impact changed 自相矛盾 → fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-r0-contract-');
  try {
    sandbox.mockGh(dir, 'echo "[mock gh] $*"; exit 0');
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--impact', 'R0', '--contract-impact', 'changed', '--adr', 'docs/adr/0023-x.md']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /impact:R0/);
    assert.match(res.stderr, /FAIL-CLOSED/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue: impact:R2 + contract_impact=none 缺 --contract-rationale → fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-rationale-');
  try {
    sandbox.mockGh(dir, 'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi\nexit 0');
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--impact', 'R2', '--contract-impact', 'none']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /--contract-rationale/);
    assert.match(res.stderr, /FAIL-CLOSED/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 把 --contract-rationale 写进 loopx-impact 标记', () => {
  const dir = sandbox.makeSandbox('issue-pr-rationale-marker-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, [
      'pr', 'create', '--issue', '49', '--impact', 'R2', '--contract-impact', 'none',
      '--contract-rationale', '只改内部编排，公开契约未变'
    ]);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    const marker = JSON.parse(found[1]);
    assert.strictEqual(marker.level, 'R2');
    assert.strictEqual(marker.contract_impact, 'none');
    assert.strictEqual(marker.contract_rationale, '只改内部编排，公开契约未变');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 继承现有 contract_rationale，缺说明时不阻断（R2 + none）', () => {
  const dir = sandbox.makeSandbox('issue-pr-rationale-inherit-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R2', issue: 49, contract_impact: 'none',
      adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert',
      contract_rationale: '只改内部编排，公开契约未变'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    assert.strictEqual(JSON.parse(found[1]).contract_rationale, '只改内部编排，公开契约未变');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue：超长正文在围栏中途截断时仍保留可解析的 loopx-impact 标记', () => {
  const dir = sandbox.makeSandbox('issue-pr-long-body-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    const issueFile = path.join(dir, 'issue-long.md');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    // 截断点（第 2000 字符）正好落在代码围栏内部。
    fs.writeFileSync(issueFile, [
      '## 现象', '', 'x'.repeat(1500), '', '```bash', 'y'.repeat(1200), '```', '', '## 期望', '正常工作', ''
    ].join('\n'));
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then cat "' + issueFile + '"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    sandbox.run(dir, ['pr', 'create', '--issue', '49']);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const fences = (body.match(/^[ \t]*(```|~~~)/gm) || []).length;
    assert.strictEqual(fences % 2, 0, 'PR 正文的代码围栏必须闭合，否则后续标记会被当成代码丢弃');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, '追加的 loopx-impact 标记必须留在正文里');
    assert.strictEqual(JSON.parse(found[1]).issue, 49);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 的 --adr 与既有 adrs 取并集，不静默丢弃旧 ADR 的接受义务', () => {
  const dir = sandbox.makeSandbox('issue-pr-adr-union-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R2', issue: 49, contract_impact: 'changed',
      adrs: ['docs/adr/0001-a.md', 'docs/adr/0002-b.md'],
      regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--adr', 'docs/adr/0003-c.md']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    const adrs = JSON.parse(found[1]).adrs;
    for (const p of ['docs/adr/0001-a.md', 'docs/adr/0002-b.md', 'docs/adr/0003-c.md']) {
      assert.ok(adrs.includes(p), `adrs 必须是并集，缺 ${p}：${JSON.stringify(adrs)}`);
    }
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create 在 fix/issue-<id> 分支未传 --issue 时自动按 Issue 模式生成（不再当成 Feature）', () => {
  const dir = sandbox.makeSandbox('issue-pr-autoinfer-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create']);
    assert.match(res.stderr, /按 Issue #49 生成 PR 正文/);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, '必须写入 loopx-impact 标记，否则 merge 会以 MISSING 阻断');
    const marker = JSON.parse(found[1]);
    assert.strictEqual(marker.issue, 49);
    assert.match(body, /"goal_id":"issue-49-goal"/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 目标 PR 的 head 分支属于别的 Issue → fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-wrong-pr-');
  try {
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then echo "fix/issue-77"; exit 0; fi',
      '  printf "%s" \'<!-- loopx-impact: {"level":"R1","issue":49,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-49.test.js"],"rollback":"revert"} -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /fix\/issue-77 与 --issue 49 不一致/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 读不到目标 PR 的 head 分支 → fail-closed（不把读不到当成不冲突）', () => {
  const dir = sandbox.makeSandbox('issue-pr-head-unreadable-');
  try {
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then exit 1; fi',
      '  printf "%s" \'<!-- loopx-impact: {"level":"R1","issue":49,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-49.test.js"],"rollback":"revert"} -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /无法读取 PR #115 的 head 分支/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 的 --rollback 能覆盖已有标记的回滚说明', () => {
  const dir = sandbox.makeSandbox('issue-pr-rollback-update-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R2', issue: 49, contract_impact: 'none', contract_rationale: '公开契约未变',
      adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert the old way'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--rollback', 'git revert <squash-commit> 并重跑 check']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    assert.strictEqual(JSON.parse(found[1]).rollback, 'git revert <squash-commit> 并重跑 check',
      '显式 --rollback 必须覆盖既有说明，而不是被旧标记冻结');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 在 impact:R0 时不写 loopx-meta（R0 没有 Goal）', () => {
  const dir = sandbox.makeSandbox('issue-pr-r0-meta-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    sandbox.run(dir, ['pr', 'create', '--issue', '49', '--impact', 'R0']);
    const body = fs.readFileSync(bodyFile, 'utf8');
    assert.match(body, /"level":"R0"/);
    assert.doesNotMatch(body, /loopx-meta/, 'R0 不建 Goal，正文不得声明一个不存在的 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 跟随 Issue 正文上调分级（旧标记 R1 + Issue 现为 R2 → 写入 R2）', () => {
  const dir = sandbox.makeSandbox('issue-pr-impact-reconcile-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R1', issue: 49, contract_impact: 'none',
      adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R2"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    // 上调到 R2 后 contract_impact=none 必须补书面理由，否则 fail-closed（ADR-0023）。
    const blocked = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(blocked.status, 1);
    assert.match(blocked.stderr, /--contract-rationale/);

    const res = sandbox.run(dir, [
      'pr', 'update', '115', '--issue', '49', '--contract-rationale', '仅内部编排调整，公开契约未变'
    ]);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /已上调为 R2/);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    assert.strictEqual(JSON.parse(found[1]).level, 'R2', 'Issue 上调后 PR 标记必须跟上');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 显式 --impact 高于 Issue 声明是合法上调（不误判为降级）', () => {
  const dir = sandbox.makeSandbox('issue-pr-impact-explicit-upgrade-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R1', issue: 49, contract_impact: 'none',
      adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then echo "fix/issue-49"; exit 0; fi',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R1"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    // Issue 声明是下限：显式 R2 属于上调，必须允许，而不是报「低于 Issue 声明的 R1」。
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--impact', 'R2',
      '--contract-rationale', '仅内部编排调整，公开契约未变']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    assert.strictEqual(JSON.parse(found[1]).level, 'R2');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 显式 --impact 低于 Issue 声明仍 fail-closed（即使标记原本更低）', () => {
  const dir = sandbox.makeSandbox('issue-pr-impact-explicit-below-');
  try {
    const marker = {
      level: 'R1', issue: 49, contract_impact: 'none',
      adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then echo "fix/issue-49"; exit 0; fi',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R2"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--impact', 'R1']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /低于 Issue #49 声明的 R2/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 正文含多条同 Issue 的 loopx-impact → fail-closed（无法确定权威声明）', () => {
  const dir = sandbox.makeSandbox('issue-pr-duplicate-marker-');
  try {
    const strict = {
      level: 'R2', issue: 49, contract_impact: 'changed', adrs: ['docs/adr/0023-x.md'],
      regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert'
    };
    const weak = {
      level: 'R2', issue: 49, contract_impact: 'none', contract_rationale: 'no contract change',
      adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert'
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then echo "fix/issue-49"; exit 0; fi',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(strict) + ' -->\n<!-- loopx-impact: ' + JSON.stringify(weak) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R2"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /多条针对 Issue #49 的 loopx-impact|无法确定权威声明/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 目标 PR 的 head 不是 fix/issue-<id> 且无绑定 → fail-closed', () => {
  const dir = sandbox.makeSandbox('issue-pr-unbound-head-');
  try {
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then echo "feature/other"; exit 0; fi',
      '  printf "%s" "plain body without markers"',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R1"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /不属于 Issue #49/, '非 fix/issue-<id> 且未绑定 Goal 的 PR 不能被改写成 Issue 交付');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue 的 --rollback 写进标记，未传时用可执行的 squash revert 默认文案', () => {
  const dir = sandbox.makeSandbox('issue-pr-rollback-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R2"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    sandbox.run(dir, ['pr', 'create', '--issue', '49', '--impact', 'R2', '--contract-impact', 'changed',
      '--adr', 'docs/adr/0023-x.md', '--rollback', 'revert commit abc123（仅影响 cmd_issue）']);
    const body = fs.readFileSync(bodyFile, 'utf8');
    const found = /<!-- loopx-impact: (\{[^]*?\}) -->/.exec(body);
    assert.ok(found, body);
    assert.match(JSON.parse(found[1]).rollback, /revert commit abc123/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 在 impact:R0 时不写 loopx-meta（与 create 对齐）', () => {
  const dir = sandbox.makeSandbox('issue-pr-r0-update-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const marker = {
      level: 'R0', issue: 49, contract_impact: 'none',
      adrs: [], regression: [], rollback: ''
    };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  if [[ "$*" == *"headRefName"* ]]; then echo "docs/issue-49-readme"; exit 0; fi',
      '  printf "%s" \'<!-- loopx-meta: {"goal_id":"issue-49-goal"} -->\n<!-- loopx-impact: ' + JSON.stringify(marker) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R0"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'docs/issue-49-readme'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    assert.match(body, /"level":"R0"/);
    assert.doesNotMatch(body, /loopx-meta/, 'R0 不得声明 Goal，否则 merge 会替无关 Goal 做停机/退役');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr create --issue forwards unknown gh options with their values through cmdPr', () => {
  const dir = sandbox.makeSandbox('issue-pr-passthrough-');
  try {
    const argsFile = path.join(dir, 'pr-create-args.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat >/dev/null; printf "%s\\n" "$@" > "' + argsFile + '"; exit 1; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--label', 'keep', '--assignee', 'me']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    const args = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.deepStrictEqual(args.slice(-4), ['--label', 'keep', '--assignee', 'me']);
  } finally {
    sandbox.cleanup(dir);
  }
});


test('pr create --issue 49 显式 --goal-id issue-049-goal 归一化写回 issue-49-goal，不生成前导零 meta', () => {
  const dir = sandbox.makeSandbox('issue-pr-create-zero-');
  try {
    const bodyFile = path.join(dir, 'pr-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    sandbox.mockGh(dir, [
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "- **Impact**: R1"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "create" ]]; then cat > "' + bodyFile + '"; echo "https://example.test/pr/201"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'create', '--issue', '49', '--goal-id', 'issue-049-goal', '--impact', 'R1']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    assert.match(body, /"goal_id":"issue-49-goal"/, 'PR meta 必须写回规范 Goal');
    assert.doesNotMatch(body, /issue-049-goal/, '不得写入非规范前导零 Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('pr update --issue 49 显式 --goal-id issue-049-goal 归一化写回 issue-49-goal', () => {
  const dir = sandbox.makeSandbox('issue-pr-update-zero-');
  try {
    const bodyFile = path.join(dir, 'edited-body.txt');
    fs.cpSync(
      path.join(sandbox.PROJECT_ROOT, 'skills/code-review/scripts'),
      path.join(dir, 'skills/code-review/scripts'),
      { recursive: true }
    );
    const impact = { level: 'R1', issue: 49, contract_impact: 'none', adrs: [], regression: ['tests/unit/issues/issue-49.test.js'], rollback: 'revert' };
    sandbox.mockGh(dir, [
      'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
      '  printf "%s" \'<!-- loopx-impact: ' + JSON.stringify(impact) + ' -->\'',
      '  exit 0',
      'fi',
      'if [[ "$1" == "issue" && "$2" == "view" ]]; then printf "%s" "Issue body"; exit 0; fi',
      'if [[ "$1" == "pr" && "$2" == "edit" ]]; then cat > "' + bodyFile + '"; exit 0; fi',
      'exit 0'
    ].join('\n'));
    execFileSync('git', ['checkout', '-q', '-b', 'fix/issue-49'], { cwd: dir });
    const res = sandbox.run(dir, ['pr', 'update', '115', '--issue', '49', '--goal-id', 'issue-049-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const body = fs.readFileSync(bodyFile, 'utf8');
    assert.match(body, /"goal_id":"issue-49-goal"/);
    assert.doesNotMatch(body, /issue-049-goal/);
  } finally {
    sandbox.cleanup(dir);
  }
});
