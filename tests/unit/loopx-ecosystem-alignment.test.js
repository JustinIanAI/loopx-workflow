const { readFlowSource } = require('./helpers/flow-source');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const AUTHENTIC_REVIEW_SCRIPT = path.join(PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js');
const AUTHENTIC_REVIEW_IMPL = path.join(PROJECT_ROOT, 'lib/workflows/authentic-review.js');
const RESPOND_IMPL = path.join(PROJECT_ROOT, 'lib/workflows/respond.js');

test('1. PR #7545 Alignment: buildBody generates bilingual 4-Part structure and verification matrix', () => {
  const { renderPrBody } = require(path.join(PROJECT_ROOT, 'lib/pr/body-generator.js'));
  const out = renderPrBody({
    diff: 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n',
    matrixItems: [{ command_or_check: 'npm test', status: 'passed', result: 'ok' }],
  });
  assert.strictEqual(out.includes('## 动机 / Motivation'), true, 'Must include Motivation header');
  assert.strictEqual(out.includes('## 改动思路 / Approach'), true, 'Must include Approach header');
  assert.strictEqual(out.includes('## 具体改动 / Changes'), true, 'Must include Changes header');
  assert.strictEqual(out.includes('## 对主干的风险 / Risks'), true, 'Must include Risks header');
  assert.strictEqual(out.includes('### 验证矩阵'), true, 'Must include Verification Matrix header');
});

test('2. 3D Model Review: Block 4 renders delivery, long_horizon, user_experience and Verdict', () => {
  const scriptContent = fs.readFileSync(AUTHENTIC_REVIEW_IMPL, 'utf8');
  assert.strictEqual(scriptContent.includes('delivery'), true, 'Review prompt/body must evaluate delivery');
  assert.strictEqual(scriptContent.includes('long_horizon'), true, 'Review prompt/body must evaluate long_horizon');
  assert.strictEqual(scriptContent.includes('user_experience'), true, 'Review prompt/body must evaluate user_experience');
  assert.strictEqual(scriptContent.includes('我的整体评价 / Verdict') || scriptContent.includes('Verdict'), true, 'Must include Verdict section');
});

test('3. Registry Boundary: .loopx/registry.json is untracked by Git and ignored in .gitignore', () => {
  const gitignore = fs.readFileSync(path.join(PROJECT_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /\.loopx\/registry\.json|\.loopx\//, '.gitignore must ignore .loopx registry');

  const lsFiles = execSync('git ls-files .loopx/registry.json', { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();
  assert.strictEqual(lsFiles, '', '.loopx/registry.json must not be tracked in git index');
});

test('4. Goal State Runtime Binding: cmd_feature binds state-file into .loopx/goals/<goal_id>/ACTIVE_GOAL_STATE.md (ADR-0008)', () => {
  const flowCode = readFlowSource(LOOPX_FLOW);
  assert.match(
    flowCode,
    /state_file="\.loopx\/goals\/\$\{?goal_id\}?\/ACTIVE_GOAL_STATE\.md"/,
    'cmd_feature must bind runtime state_file into .loopx/goals/<goal_id>/ACTIVE_GOAL_STATE.md'
  );
  assert.match(
    flowCode,
    /--state-file\s+"\$state_file"/,
    'cmd_feature must pass --state-file "$state_file" to loopx bootstrap'
  );
});

test('5. Lifecycle Sync & Retirement: cmd_merge triggers retire-global-goal and sync-global', () => {
  const flowCode = readFlowSource(LOOPX_FLOW);
  assert.match(
    flowCode,
    /loopx.*retire-global-goal/,
    'cmd_merge must invoke loopx retire-global-goal upon feature completion'
  );
  assert.match(
    flowCode,
    /loopx.*sync-global/,
    'cmd_merge must invoke loopx sync-global'
  );
});

test('6. loopx-flow respond subcommand exists and displays help', () => {
  const res = spawnSync(LOOPX_FLOW, ['respond', '--help'], { encoding: 'utf8' });
  // Should handle respond or display usage
  assert.match(res.stderr + res.stdout, /respond <pr_id>|针对 Review 意见的更新与验证汇报/, 'Must provide respond subcommand');
});
test("7. Key Code Explanations: buildBody explains changes per file rather than flat paths", () => {
  const { renderPrBody } = require(path.join(PROJECT_ROOT, 'lib/pr/body-generator.js'));
  const body = renderPrBody({
    diff: 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n',
    prdText: '# PRD\n\n## 1. Motivation\nWhy\n\n## 2. Risks\nLow\n',
    decisionsText: '## 2. 决策要点摘要\nApproach\n',
    describeFile: (f) => `explained ${f}`,
  });
  assert.strictEqual(body.includes("具体改动 / Changes (关键代码讲解)"), true, "Header must follow PR #7545 format");
  assert.strictEqual(body.includes("explained x.js"), true, "Must describe changed files");
  assert.strictEqual(body.includes("Why"), true, "Must extract motivation robustly");
  assert.strictEqual(body.includes("Approach"), true, "Must extract approach robustly");
});

test("8. Response Safety & Native Format Reuse: cmd_respond delegates to respond-report.js without leaking raw test logs", () => {
  const flowCode = readFlowSource(LOOPX_FLOW);
  // 禁止未加引号的 heredoc 命令替换 + 禁止硬编码静态矩阵
  assert.doesNotMatch(flowCode, /cat\s*<<\s*RESPEOF[\s\S]*?npm\s*test/, "cmd_respond must not embed npm test inside unquoted heredoc");
  assert.doesNotMatch(flowCode, /All unit suites passed 100% green/, "cmd_respond must not hardcode a static verification matrix");
  // 必须复用原生评审产物 + 原生五段式报告生成器
  assert.match(flowCode, /respond-report\.js|lib\/workflows\/respond\.js/, "cmd_respond must reuse respond workflow (LoopX native five-section format)");
  assert.match(flowCode, /LOOPX_REVIEW_CACHE_DIR|\.loopx\/cache\/reviews/, "cmd_respond must read native review cache from LOOPX_REVIEW_CACHE_DIR (.loopx/cache/reviews)");
});

test("9. Cross-Model CLI Adaptation: runReviewAgent supports claude -p vs codex exec and parseArgs handles --agent-bin", () => {
  const scriptContent = fs.readFileSync(AUTHENTIC_REVIEW_IMPL, "utf8");
  assert.match(scriptContent, /--sandbox',\s*'read-only'/, 'codex must use the documented read-only sandbox');
  assert.match(scriptContent, /--tools',\s*'Read'/, 'claude must be limited to the Read tool');
  assert.match(scriptContent, /--add-dir/, 'claude must receive the sandbox via --add-dir');
  assert.match(scriptContent, /--permission-mode',\s*'dontAsk'/);
  assert.strictEqual(scriptContent.includes("o.agentBin = argv[++i]"), true, "Must parse --agent-bin argument");
  const flowCode = readFlowSource(LOOPX_FLOW);
  assert.match(flowCode, /--agent-bin/, "cmd_review must forward --agent-bin flag");
});

test("10. Native Formatting & Verdict Visibility: review report is driven by LoopX native pr-review packet, not hand-written 5-Block", () => {
  const scriptContent = fs.readFileSync(AUTHENTIC_REVIEW_IMPL, "utf8");
  assert.strictEqual(scriptContent.includes("loopx pr-review"), true, "Must drive review via LoopX native pr-review capability");
  assert.strictEqual(scriptContent.includes("target-exact-head"), true, "Must fetch native packet by exact-head");
  assert.strictEqual(scriptContent.includes("required_final_sections"), true, "Must honor native required_final_sections (动机/改动思路/具体改动/对主干的风险/我的整体评价)");
  assert.strictEqual(scriptContent.includes("English verdict"), true, "Must render native English verdict line");
  assert.strictEqual(scriptContent.includes("fiveBlock"), false, "Must NOT hand-write a 5-Block template");
  assert.strictEqual(scriptContent.includes("buildPrompt"), false, "Must NOT hand-write a custom review prompt schema");
});

test("11. Carryover Isolation: authentic-review filters out review script from code carryover", () => {
  const scriptContent = fs.readFileSync(AUTHENTIC_REVIEW_IMPL, "utf8");
  assert.strictEqual(scriptContent.includes("!String(f.file || '').includes('authentic-review.js')"), true, "Must isolate authentic-review.js toolchain checks from code carryover");
});

test("12. Multi-Severity Native Response: respond-report recognizes P0-P3 severities from native review artifacts", () => {
  const helper = fs.readFileSync(RESPOND_IMPL, "utf8");
  assert.match(helper, /P0|P1|P2|P3/i, "respond-report must map native P0-P3 severities");
  const flowCode = readFlowSource(LOOPX_FLOW);
  assert.match(flowCode, /respond-report\.js|lib\/workflows\/respond\.js/, "cmd_respond must delegate to respond workflow");
});

test("13. PR Submission Generator: loopx-flow pr exists, displays help and enforces fail-closed branch guard", () => {
  const res = spawnSync(LOOPX_FLOW, ["pr", "--help"], { encoding: "utf8" });
  assert.match(res.stderr + res.stdout, /loopx-flow pr <create\|preview\|update>|按照 LoopX PR #7545 官方标准/, "Must provide pr subcommand with actions");

  const flowCode = readFlowSource(LOOPX_FLOW);
  assert.match(flowCode, /current_branch.*==.*main/, "cmd_pr must fail closed on main branch");
});

test("14. PR #7545 Body Generation: authentic-review --generate-pr-body outputs complete 4-Part structure", () => {
  const res = spawnSync("node", [AUTHENTIC_REVIEW_SCRIPT, "--generate-pr-body", "--feature", "loopx-ecosystem-alignment"], { encoding: "utf8" });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /## 动机 \/ Motivation/, "Must include Motivation header");
  assert.match(res.stdout, /## 改动思路 \/ Approach/, "Must include Approach header");
  assert.match(res.stdout, /## 具体改动 \/ Changes/, "Must include Changes header");
  assert.match(res.stdout, /## 对主干的风险 \/ Risks/, "Must include Risks header");
  assert.match(res.stdout, /### 验证矩阵/, "Must include Verification Matrix");
});
