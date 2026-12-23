'use strict';
/**
 * Issue 修复管线（管线 B）端到端：`loopx-flow issue <id>` 的 dry-run / Goal 初始化 / --execute。
 * 覆盖 ADR-0023 的 impact 解析与 fail-closed 边界；修复执行本身仍由 Agent 完成。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sandbox = require('./helpers/m0-sandbox');

const LOOPX_BODY = [
  'args="$*"',
  'if [[ "$args" == *"issue-fix feasibility"* ]]; then',
  '  if [[ "${MOCK_ROUTE:-fix_pr}" == "comment_only" ]]; then',
  '    echo \'{"decision":{"route":"comment_only","reason_codes":["needs_more_info"]}}\'',
  '  elif [[ "${MOCK_ROUTE:-fix_pr}" == "triage_only" ]]; then',
  '    echo \'{"decision":{"route":"triage_only","reason_codes":["needs_triage"]}}\'',
  '  else',
  '    echo \'{"decision":{"route":"fix_pr","reason_codes":["bounded_scope","reproduction_confirmed"]}}\'',
  '  fi',
  '  exit 0',
  'fi',
  'if [[ "$args" == *"issue-fix workflow-plan"* ]]; then',
  '  echo \'{"branch_plan":{"base":"main","issue_branch":"fix/issue-123"},"validation_plan":["npm run test"],"next_safe_action":"implement_fix","ordered_loopx_todo_writeback_preview":[{"command_preview":"loopx todo add","would_write":false}]}\'',
  '  exit 0',
  'fi',
  'if [[ "$args" == *"issue-fix caller-repo-branch"* ]]; then',
  '  echo \'{"branch_action":"created","issue_branch":"fix/issue-123"}\'',
  '  exit 0',
  'fi',
  'if [[ "$args" == *"bootstrap"* ]]; then',
  '  goal=""',
  '  for ((i=1; i<=$#; i++)); do case "${!i}" in --goal-id) j=$((i+1)); goal="${!j}" ;; esac; done',
  '  node -e \'const fs=require("fs");const p=process.argv[1];const gid=process.argv[2];let d={schema_version:"0.1",goals:[]};try{d=JSON.parse(fs.readFileSync(p,"utf8"))}catch(e){};if(!Array.isArray(d.goals))d.goals=[];if(!d.goals.some(g=>g&&g.id===gid))d.goals.push({id:gid,state_file:".loopx/goals/"+gid+"/ACTIVE_GOAL_STATE.md"});fs.writeFileSync(p,JSON.stringify(d,null,2));\' "$LOOPX_REGISTRY" "$goal"',
  '  echo \'{"ok":true}\'',
  '  exit 0',
  'fi',
  'if [[ "$args" == *"configure-goal"* ]]; then echo \'{"ok":true}\'; exit 0; fi',
  // --execute 前会核验 Goal 资格（Review 21）：prepare 必须返回可解析的启用态。
  'if [[ "$args" == *"change-quality prepare"* ]]; then if [[ "${MOCK_CQ_DISABLED:-}" == "1" ]]; then echo \'{"ok":true,"schema_version":"change_quality_prepare_packet_v2","policy":{"enabled":false},"status":"disabled"}\'; exit 0; fi; echo \'{"ok":true,"schema_version":"change_quality_prepare_packet_v2","policy":{"enabled":true},"status":"review_required"}\'; exit 0; fi',
  'echo "[mock loopx] $args"',
  'exit 0'
].join('\n');

const GH_BODY = [
  'if [[ "${1:-}" == "--version" ]]; then echo "gh version 2.0.0"; exit 0; fi',
  'if [[ "${1:-}" == "issue" && "${2:-}" == "view" ]]; then',
  '  if [[ "${MOCK_ISSUE_FAIL:-}" == "1" ]]; then exit 1; fi',
  '  cat "$SANDBOX_ISSUE_JSON"',
  '  exit 0',
  'fi',
  'if [[ "${1:-}" == "repo" && "${2:-}" == "view" ]]; then echo "owner/repo"; exit 0; fi',
  'echo "[mock gh] $*"',
  'exit 0'
].join('\n');

function writeIssue(dir, { title = 'Bug: gate flaky on reruns', body = '- **Impact**: R2\n' } = {}) {
  return sandbox.write(dir, 'issue.json', JSON.stringify({ number: 123, title, state: 'OPEN', body, labels: [] }));
}

function setup(options = {}) {
  const dir = sandbox.makeSandbox('issue-pipeline-');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.loopx/\nloopx-calls.log\n');
  writeIssue(dir, options.issue || {});
  sandbox.mockLoopx(dir, LOOPX_BODY);
  sandbox.mockGh(dir, GH_BODY);
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'sandbox mocks'], { cwd: dir });
  return dir;
}

// --execute --goal-id 现在要求 Goal 已登记：测试显式注册，避免把 bootstrap 当唯一登记途径。
function registerGoal(dir, gid = 'issue-123-goal') {
  sandbox.write(dir, '.loopx/registry.json', JSON.stringify({ schema_version: '0.1', goals: [{ id: gid }] }, null, 2));
  return dir;
}

function calls(dir) {
  const file = path.join(dir, 'loopx-calls.log');
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line && !line.includes('--help') && !line.includes('--version'))
    .join('\n');
}

function run(dir, args, envExtra = {}) {
  return sandbox.run(dir, args, { SANDBOX_ISSUE_JSON: path.join(dir, 'issue.json'), ...envExtra });
}

test('1. dry-run issue: feasibility + workflow-plan without goal, branch, or domain-state writes', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '123']);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /impact:R2/, 'impact from Issue body must be printed');
    assert.match(res.stdout, /bounded_scope/, 'decision.reason_codes must be printed');
    const log = calls(dir);
    assert.match(log, /issue-fix feasibility/);
    assert.match(log, /issue-fix workflow-plan/);
    assert.match(log, /--no-write-domain-state/);
    assert.doesNotMatch(log, /caller-repo-branch/);
    assert.match(res.stdout, /--init-goal/, 'dry-run must guide the operator to bind a Goal');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2. dry-run with --goal-id forwards the goal and project into workflow-plan', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '123', '--goal-id', 'issue-123-goal']);
    assert.strictEqual(res.status, 0, res.stderr);
    const log = calls(dir);
    assert.match(log, /workflow-plan .*--goal-id issue-123-goal --project /);
    assert.doesNotMatch(log, /bootstrap/);
    assert.match(res.stdout, /loopx-flow check --goal-id issue-123-goal/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2b. feasibility 收到公开安全的复现/验证标签，并透传 comment-value 与仓库上下文', () => {
  const dir = setup();
  const ctx = path.join(dir, 'ctx.json');
  fs.writeFileSync(ctx, '{"schema_version":"issue_fix_repository_context_input_v0","sources":[]}');
  try {
    const res = run(dir, [
      'issue', '123', '--reproduction', 'confirmed', '--scope', 'bounded',
      '--comment-value', 'diagnosis', '--repository-context-json', ctx
    ]);
    assert.strictEqual(res.status, 0, res.stderr);
    const log = calls(dir);
    assert.match(log, /issue-fix feasibility .*--reproduction-label issue-123-repro/,
      'fix_pr 要求 compact public-safe 的 reproduction-label');
    assert.match(log, /--validation-label npm-run-test/, 'fix_pr 要求具名验证面');
    assert.match(log, /--comment-value diagnosis/);
    assert.match(log, /--repository-context-json .*ctx\.json/);
    assert.match(log, /workflow-plan .*--validation-label npm-run-test/);
    assert.match(log, /workflow-plan .*--repo owner\/repo --issue-ref 123/,
      'workflow-plan 必须带真实 repo/issue，避免落到 fixture');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2c. 非法 --reproduction / --scope / --comment-value 本地 fail-closed，不调用 loopx', () => {
  const dir = setup();
  try {
    for (const args of [
      ['issue', '123', '--reproduction', 'maybe'],
      ['issue', '123', '--scope', 'huge'],
      ['issue', '123', '--comment-value', 'rant']
    ]) {
      const res = run(dir, args);
      assert.strictEqual(res.status, 1, `${args.join(' ')} 必须非 0`);
      assert.match(res.stderr, /FAIL-CLOSED/);
    }
    assert.doesNotMatch(calls(dir), /issue-fix feasibility/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2d. impact:R0 不允许 --init-goal / --execute（ADR-0023：R0 0 Goal、不建分支）', () => {
  const dir = setup({ issue: { body: '- **Impact**: R0\n' } });
  try {
    for (const args of [
      ['issue', '123', '--impact', 'R0', '--init-goal'],
      ['issue', '123', '--impact', 'R0', '--execute']
    ]) {
      const res = run(dir, args);
      assert.strictEqual(res.status, 1, `${args.join(' ')} 必须非 0`);
      assert.match(res.stderr, /impact:R0 不建 Goal/);
    }
    assert.doesNotMatch(calls(dir), /bootstrap/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2e. impact:R0 dry-run 的下一步提示不得引导 --init-goal（与 fail-closed 约束一致）', () => {
  const dir = setup({ issue: { body: '- **Impact**: R0\n' } });
  try {
    const res = run(dir, ['issue', '123']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.doesNotMatch(res.stdout, /--init-goal/, 'R0 不允许建 Goal，提示不能与真实约束冲突');
    assert.match(res.stdout, /pr create --issue 123 --impact R0/);
    assert.match(res.stdout, /Gate2/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2f. impact:R0 即使显式给 --goal-id 也不打印 R1/R2 的 check 步骤', () => {
  const dir = setup({ issue: { body: '- **Impact**: R0\n' } });
  try {
    const res = run(dir, ['issue', '123', '--goal-id', 'issue-123-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.doesNotMatch(res.stdout, /check --goal-id/, 'R0 不跑 check');
    assert.match(res.stdout, /不使用 Goal issue-123-goal/);
    assert.match(res.stdout, /pr create --issue 123 --impact R0/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('3. invalid impact fails closed (CLI value and Issue body value)', () => {
  const cliDir = setup();
  try {
    const cli = run(cliDir, ['issue', '123', '--impact', 'R9']);
    assert.strictEqual(cli.status, 1);
    assert.match(cli.stderr, /非法影响分级/);
    assert.strictEqual(calls(cliDir), '', 'invalid impact must fail before calling LoopX');
  } finally {
    sandbox.cleanup(cliDir);
  }

  const bodyDir = setup({ issue: { body: '- **Impact**: R7\n' } });
  try {
    const body = run(bodyDir, ['issue', '123']);
    assert.strictEqual(body.status, 1);
    assert.match(body.stderr, /影响分级非法/);
  } finally {
    sandbox.cleanup(bodyDir);
  }
});

test('3b. 自然语言 Impact: 行不是分级声明，不得整条命令 fail-closed', () => {
  const dir = setup({ issue: { body: 'Impact: users cannot log in after upgrade\n' } });
  try {
    const res = run(dir, ['issue', '123']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /impact:R1/, '未声明等级时按 R1 处理');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('4. --execute without a Goal fails closed and never creates a branch', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '123', '--execute']);
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /--execute 需要 --goal-id/);
    const log = calls(dir);
    assert.match(log, /issue-fix feasibility/);
    assert.doesNotMatch(log, /workflow-plan/);
    assert.doesNotMatch(log, /caller-repo-branch/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('4b. --execute with a registered Goal fails closed before any write when change-quality is disabled', () => {
  const dir = registerGoal(setup());
  try {
    const res = run(dir, ['issue', '123', '--execute', '--goal-id', 'issue-123-goal'], { MOCK_CQ_DISABLED: '1' });
    assert.strictEqual(res.status, 1, res.stderr);
    assert.match(res.stderr, /change-quality 资格/);
    const log = calls(dir);
    assert.doesNotMatch(log, /workflow-plan/);
    assert.doesNotMatch(log, /caller-repo-branch/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('5. --init-goal bootstraps once, enables strict change-quality, and is idempotent', () => {
  const dir = setup();
  try {
    const first = run(dir, ['issue', '123', '--init-goal']);
    assert.strictEqual(first.status, 0, first.stderr);
    let log = calls(dir);
    assert.match(log, /bootstrap .*--goal-id issue-123-goal/);
    assert.match(log, /configure-goal --goal-id issue-123-goal --change-quality-enabled --change-quality-strict-receipt --execute/);
    assert.match(log, /workflow-plan .*--goal-id issue-123-goal/);

    fs.rmSync(path.join(dir, 'loopx-calls.log'), { force: true });
    const second = run(dir, ['issue', '123', '--init-goal']);
    assert.strictEqual(second.status, 0, second.stderr);
    log = calls(dir);
    assert.doesNotMatch(log, /bootstrap/, 'a registered Goal must be reused, not bootstrapped again');
    assert.match(log, /configure-goal --goal-id issue-123-goal/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('6. --execute creates the fix/issue-<id> branch through caller-repo-branch', () => {
  const dir = registerGoal(setup());
  try {
    const res = run(dir, ['issue', '123', '--execute', '--goal-id', 'issue-123-goal', '--impact', 'R2']);
    assert.strictEqual(res.status, 0, res.stderr);
    const log = calls(dir);
    assert.match(log, /caller-repo-branch --repo-path .* --repo owner\/repo --issue-ref 123 --base-branch main --issue-branch fix\/issue-123 --validation-command npm run test --execute --format json/);
    assert.match(res.stdout, /修复分支已就绪/);
    assert.doesNotMatch(log, /bootstrap/, '--goal-id must not trigger a Goal bootstrap');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('6a. --execute 绑定未登记的 Goal → 在任何 LoopX 写入前 fail-closed', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '123', '--execute', '--goal-id', 'issue-123-goal']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /尚未登记/);
    assert.match(res.stderr, /--init-goal/);
    const log = calls(dir);
    assert.doesNotMatch(log, /workflow-plan/, '未登记 Goal 必须在生成计划之前阻断');
    assert.doesNotMatch(log, /caller-repo-branch/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('6b. --project 同时决定 workflow-plan 与 caller-repo-branch 的 --repo-path', () => {
  const dir = registerGoal(setup());
  const other = path.join(dir, 'other-project');
  fs.mkdirSync(other, { recursive: true });
  // 目标项目自己的 registry 必须显式 repo 归属 other（全局/外部同名 Goal 不等于本项目已登记）。
  sandbox.write(other, '.loopx/registry.json', JSON.stringify({
    schema_version: '0.1',
    goals: [{ id: 'issue-123-goal', repo: other, state_file: '.loopx/goals/issue-123-goal/ACTIVE_GOAL_STATE.md' }],
  }, null, 2));
  try {
    const res = run(dir, ['issue', '123', '--project', other, '--execute', '--goal-id', 'issue-123-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const log = calls(dir);
    const escaped = other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(log, new RegExp('workflow-plan [^\\n]*--repo-path ' + escaped));
    assert.match(log, new RegExp('caller-repo-branch --repo-path ' + escaped));

    // --init-goal 也必须落在 --project 指定的项目，而不是调用方仓库。
    // 先清空两侧 registry：Goal 已登记时 --init-goal 会幂等跳过 bootstrap，本断言就失去意义。
    sandbox.write(dir, '.loopx/registry.json', JSON.stringify({ schema_version: '0.1', goals: [] }));
    sandbox.write(other, '.loopx/registry.json', JSON.stringify({ schema_version: '0.1', goals: [] }));
    const initRes = run(dir, ['issue', '123', '--project', other, '--init-goal']);
    assert.strictEqual(initRes.status, 0, `${initRes.stdout}${initRes.stderr}`);
    assert.match(calls(dir), new RegExp('bootstrap --project ' + escaped));
  } finally {
    sandbox.cleanup(dir);
  }
});

test('7. --execute refuses a dirty worktree before creating the branch', () => {
  const dir = setup();
  try {
    sandbox.write(dir, 'dirty.txt', 'uncommitted\n');
    const res = run(dir, ['issue', '123', '--execute', '--goal-id', 'issue-123-goal']);
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /工作区干净/);
    const log = calls(dir);
    assert.doesNotMatch(log, /caller-repo-branch/);
    // 守卫必须在 workflow-plan 之前：--execute 的 plan 不传 --no-write-domain-state，可能已落盘。
    assert.doesNotMatch(log, /workflow-plan/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('7b. --init-goal --execute on a dirty worktree writes nothing (guard precedes bootstrap)', () => {
  const dir = setup();
  try {
    sandbox.write(dir, 'dirty.txt', 'uncommitted\n');
    const res = run(dir, ['issue', '123', '--init-goal', '--execute']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /工作区干净/);
    const log = calls(dir);
    // 守卫必须早于 --init-goal 的 bootstrap/configure-goal：否则脏树也会留下已登记的 Goal。
    assert.doesNotMatch(log, /bootstrap/);
    assert.doesNotMatch(log, /configure-goal/);
    assert.doesNotMatch(log, /workflow-plan/);
    assert.doesNotMatch(log, /caller-repo-branch/);
    // sandbox 预置了空 registry，但脏树守卫之前不得登记任何 Goal。
    const registry = JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8'));
    assert.deepStrictEqual(registry.goals, [], '脏树不得写出 Goal 登记');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('7c. --init-goal alone also requires a clean worktree', () => {
  const dir = setup();
  try {
    sandbox.write(dir, 'dirty.txt', 'uncommitted\n');
    const res = run(dir, ['issue', '123', '--init-goal']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /工作区干净/);
    const log = calls(dir);
    assert.doesNotMatch(log, /bootstrap/);
    assert.doesNotMatch(log, /configure-goal/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('8. comment_only and triage_only never plan or create a branch', () => {
  for (const route of ['comment_only', 'triage_only']) {
    const dir = setup();
    try {
      const res = run(dir, ['issue', '123', '--init-goal'], { MOCK_ROUTE: route });
      assert.strictEqual(res.status, 0, res.stderr);
      const log = calls(dir);
      assert.match(log, /issue-fix feasibility/);
      assert.doesNotMatch(log, /workflow-plan/);
      assert.doesNotMatch(log, /bootstrap/);
      assert.doesNotMatch(log, /caller-repo-branch/);
      assert.match(res.stdout, route === 'comment_only' ? /仅评论响应/ : /仅分诊处理/);
    } finally {
      sandbox.cleanup(dir);
    }
  }
});

test('9. an unreadable Issue fails closed before feasibility', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '123'], { MOCK_ISSUE_FAIL: '1' });
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /无法读取 Issue #123 元数据/);
    assert.strictEqual(calls(dir), '');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('10. issue --help documents the new Issue pipeline flags', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '--help']);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.match(res.stdout, /--init-goal/);
    assert.match(res.stdout, /--impact R0\|R1\|R2/);
    assert.match(res.stdout, /fix\/issue-<id>/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2g. Issue 正文围栏/行内 code 里的示例 impact 标记不是分级声明', () => {
  const dir = setup({ issue: { body: [
    '示例（不要照抄）：',
    '',
    '```html',
    '<!-- loopx-impact: {"level":"R0","contract_impact":"none","adrs":[],"regression":[],"rollback":""} -->',
    '```',
    '',
    '行内示例：`Impact: R0`',
    '',
    '- **Impact**: R2',
    ''
  ].join('\n') } });
  try {
    const res = run(dir, ['issue', '123']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /impact:R2/, '代码块里的示例标记不得被当成真实分级');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('2h. --impact 低于 Issue 正文声明的分级 → fail-closed（与 pr create 对齐）', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '123', '--impact', 'R1']);
    assert.strictEqual(res.status, 1, `${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /低于 Issue #123 声明的 R2/);
    assert.strictEqual(calls(dir), '', '降级必须在调用 LoopX 之前阻断');
  } finally {
    sandbox.cleanup(dir);
  }
});

test('11. issue 049 --init-goal 数值归一化为 issue-49-goal（与 check/merge 分支推断同口径）', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '049', '--init-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const log = calls(dir);
    assert.match(log, /bootstrap[\s\S]*--goal-id issue-49-goal[\s\S]*--state-file \.loopx\/goals\/issue-49-goal\/ACTIVE_GOAL_STATE\.md/);
    assert.match(log, /issue-fix feasibility[\s\S]*--issue-ref 49(?:\s|$)/);
    assert.match(log, /configure-goal --goal-id issue-49-goal/);
    assert.doesNotMatch(log, /issue-049-goal/, '不得生成未归一化的 049 Goal');
    assert.match(res.stdout, /loopx-flow check --goal-id issue-49-goal/);
    const reg = JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8'));
    assert.ok(reg.goals.some((g) => g && g.id === 'issue-49-goal'), 'registry 必须登记归一化后的 Goal');
    assert.ok(!reg.goals.some((g) => g && g.id === 'issue-049-goal'));
  } finally {
    sandbox.cleanup(dir);
  }
});


test('11b. issue 49 --init-goal --goal-id issue-049-goal 归一化并 bootstrap 规范 issue-49-goal', () => {
  const dir = setup();
  try {
    const res = run(dir, ['issue', '49', '--init-goal', '--goal-id', 'issue-049-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const log = calls(dir);
    assert.match(log, /bootstrap[\s\S]*--goal-id issue-49-goal[\s\S]*--state-file \.loopx\/goals\/issue-49-goal\/ACTIVE_GOAL_STATE\.md/);
    assert.match(log, /configure-goal --goal-id issue-49-goal/);
    assert.doesNotMatch(log, /issue-049-goal/, '显式前导零别名不得生成第二份非规范 Goal');
    const reg = JSON.parse(fs.readFileSync(path.join(dir, '.loopx/registry.json'), 'utf8'));
    assert.ok(reg.goals.some((g) => g && g.id === 'issue-49-goal'));
    assert.ok(!reg.goals.some((g) => g && g.id === 'issue-049-goal'));
  } finally {
    sandbox.cleanup(dir);
  }
});

test('12. issue --goal-id 指向其他 Issue Goal（含空白/前导零）在任何 LoopX 调用前 GOAL_BINDING_CONFLICT', () => {
  for (const badGoal of ['issue-50-goal', ' issue-50-goal ', 'issue-050-goal']) {
    const dir = setup();
    try {
      const res = run(dir, ['issue', '123', '--init-goal', '--goal-id', badGoal]);
      assert.strictEqual(res.status, 1, `${badGoal}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-0?50-goal/);
      assert.strictEqual(calls(dir), '', '冲突必须在 feasibility/bootstrap/configure/workflow-plan/execute 之前阻断');

      const exec = run(dir, ['issue', '123', '--execute', '--goal-id', badGoal]);
      assert.strictEqual(exec.status, 1, `${badGoal}: ${exec.stdout}${exec.stderr}`);
      assert.match(exec.stderr, /GOAL_BINDING_CONFLICT/);
      assert.strictEqual(calls(dir), '', '冲突不得产生分支或规划副作用');
    } finally {
      sandbox.cleanup(dir);
    }
  }
});

test('13. issue 显式非 issue-*-goal 自定义 Goal 语义保留（仅由 --goal-id 授权）', () => {
  const dir = registerGoal(setup(), 'custom-goal');
  try {
    const res = run(dir, ['issue', '123', '--execute', '--goal-id', 'custom-goal']);
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const log = calls(dir);
    assert.match(log, /workflow-plan [^\n]*--goal-id custom-goal/);
    assert.match(log, /caller-repo-branch /);
    assert.doesNotMatch(log, /issue-123-goal/);
  } finally {
    sandbox.cleanup(dir);
  }
});

test('14. issue --init-goal 不把 global/其他仓库同名 Issue Goal 当作本项目已登记', () => {
  const dir = setup();
  const codexHome = `${dir}-codexhome`;
  try {
    sandbox.write(codexHome, 'loopx/registry.global.json', JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'issue-123-goal', repo: '/nonexistent/other-checkout' }],
    }, null, 2));
    const res = run(dir, ['issue', '123', '--init-goal'], { CODEX_HOME: codexHome });
    assert.strictEqual(res.status, 0, `${res.stdout}${res.stderr}`);
    const log = calls(dir);
    assert.match(log, /bootstrap[\s\S]*--goal-id issue-123-goal/, '其他仓库同名 Goal 不得污染登记门');
    assert.doesNotMatch(res.stdout, /已登记，跳过 bootstrap/);
  } finally {
    sandbox.cleanup(dir);
    fs.rmSync(codexHome, { recursive: true, force: true });
  }
});

test('R7：issue --init-goal 面对仅存在非规范前导零 Goal 条目时 fail-closed 迁移提示，不 bootstrap/configure', () => {
  for (const invocation of [
    ['issue', '49', '--init-goal'],
    ['issue', '49', '--init-goal', '--goal-id', 'issue-049-goal'],
  ]) {
    const dir = setup();
    try {
      sandbox.write(dir, '.loopx/registry.json', JSON.stringify({
        schema_version: '0.1', goals: [{ id: 'issue-049-goal', repo: dir }],
      }, null, 2));
      const res = run(dir, invocation);
      assert.strictEqual(res.status, 1, `${invocation.join(' ')}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /GOAL_BINDING_CONFLICT[\s\S]*issue-049-goal[\s\S]*迁移[\s\S]*issue-49-goal/);
      const log = calls(dir);
      assert.doesNotMatch(log, /bootstrap|configure-goal/, '非规范条目不得静默跳过 bootstrap 或 configure 规范 Goal');
      assert.match(log, /issue-fix feasibility/, 'feasibility 之前的身份校验保持既有顺序');
    } finally {
      sandbox.cleanup(dir);
    }
  }
});
