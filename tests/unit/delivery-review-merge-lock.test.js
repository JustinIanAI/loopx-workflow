const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execSync } = require('node:child_process');
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { createFakeBin } = require('./helpers/fake-adapters');

const sandbox = createHermeticRepo({ prefix: 'review-lock-' });
const PROJECT_ROOT = sandbox.root;
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
// issue #8：测试临时工件必须隔离在 os.tmpdir()+mkdtemp，禁止共享 /tmp 固定文件名。
const TEST_TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-review-lock-'));
const MOCK_BIN_DIR = path.join(TEST_TMP_DIR, 'mock-bin');
const MOCK_COMMENT_LOG = path.join(TEST_TMP_DIR, 'last-mock-pr-comment.txt');
const SANDBOX_HEAD = execSync('git -C ' + JSON.stringify(PROJECT_ROOT) + ' rev-parse HEAD', { encoding: 'utf8' }).trim();
after(() => { fs.rmSync(TEST_TMP_DIR, { recursive: true, force: true }); sandbox.cleanup(); });

function setupMockGh(options = {}) {
  if (!fs.existsSync(MOCK_BIN_DIR)) {
    fs.mkdirSync(MOCK_BIN_DIR, { recursive: true });
  }

  const mockGhPath = path.join(MOCK_BIN_DIR, 'gh');
  const mockGhScript = `#!/usr/bin/env bash
cmd="$1"
subcmd="\${2:-}"

if [[ "$cmd" == "repo" && "$subcmd" == "view" ]]; then
  echo '{"nameWithOwner": "JustinIanAI/loopx-workflow"}'
  exit 0
fi

if [[ "$cmd" == "pr" && "$subcmd" == "view" ]]; then
  # Output dynamic mock json
  cat << JSONEOF
{
  "number": 123,
  "title": "feat: harden delivery review and merge lock",
  "headRefName": "feature/delivery-review-merge-lock",
  "headRefOid": "${SANDBOX_HEAD}",
  "additions": 45,
  "deletions": 12,
  "changedFiles": 3,
  "reviewDecision": "${options.reviewDecision || 'APPROVED'}"
}
JSONEOF
  exit 0
fi

if [[ "$cmd" == "pr" && "$subcmd" == "comment" ]]; then
  echo "$*" > ${JSON.stringify(MOCK_COMMENT_LOG)}
  prev=""
  for a in "$@"; do
    if [[ "$prev" == "--body-file" ]]; then cat "$a" >> ${JSON.stringify(MOCK_COMMENT_LOG)}; fi
    prev="$a"
  done
  echo "[Mock GH] Comment posted"
  exit 0
fi

# Round 2 P1：创建评论走 gh api -X POST .../issues/<pr>/comments（正文经 stdin 传入）。
if [[ "$cmd" == "api" && "$2" == "-X" && "$3" == "POST" ]]; then
  echo "$*" > ${JSON.stringify(MOCK_COMMENT_LOG)}
  cat >> ${JSON.stringify(MOCK_COMMENT_LOG)}
  echo '{"id":123456,"html_url":"https://github.com/JustinIanAI/loopx-workflow/pull/123#issuecomment-123456"}'
  exit 0
fi

if [[ "$cmd" == "pr" && "$subcmd" == "merge" ]]; then
  echo "[Mock GH] Merged"
  exit 0
fi

exit 0
`;

  createFakeBin(MOCK_BIN_DIR, 'gh', mockGhScript);

  // Feature 5: authentic review pipeline requires codex (default model), loopx check-result, npm gates stubs
  const codexStub = `cat <<'JSON'
\`\`\`json
{"review_body":"Reviewer: model_agent\\n## 动机\\nPR #123 · 分支 feature/delivery-review-merge-lock · 3 files changed。动机段落说明本次交付审查的必要性与动态元数据来源。\\n## 改动思路\\n按 LoopX 原生 review_template 五段式组织审查证据，说明实现路径与取舍，并覆盖动态证据来源。\\n## 具体改动\\n### 关键代码讲解\\n- bin/loopx-flow — dynamic review verified by mock agent\\n## 对主干的风险\\n风险段落说明触发条件与最小修复方向，并要求精确 head 复核。\\n## 我的整体评价\\n评价段落给出交付、长程与体验判断，并说明复审所需证据。\\nEnglish verdict: APPROVE","verdict":"APPROVE","findings":[{"file":"bin/loopx-flow","line":3,"severity":"minor","summary":"dynamic review verified by mock agent"}],"reviewer":{"actor_kind":"model_agent","declaration_source":"self_reported","declared_model":"codex","declared_provider":"openai"},"headOid":"${SANDBOX_HEAD}"}
\`\`\`
JSON
exit 0
`;
  createFakeBin(MOCK_BIN_DIR, 'codex', codexStub);

  const loopxStub = `${require('./helpers/capability-stub').HELP_PRELUDE}
args="$*"
if [[ "$args" == *"--check-result"* ]]; then
  echo '{"ok": true, "review_body_check": {"valid": true}, "errors": [], "approval_consistent": true}'
  exit 0
fi
if [[ "$args" == *"pr-review"* && "$args" == *"--format json"* ]]; then
  cat <<JSON
{"schema_version":"pull_request_review_packet_v0","repository":"local/sim","reviewer_execution":{"status":"unavailable","reason":"session_not_bound"},"agent_response_contract":{"review_execution_contract":{"policy_revision":26}},"pull_requests":[{"number":123,"head_oid":"${SANDBOX_HEAD}","headRefOid":"${SANDBOX_HEAD}","headRefName":"feature/delivery-review-merge-lock","title":"t","review_action_kind":"review","review_template":{"schema":"pr_review_five_block_template_v0","sections":[{"label":"动机","minimum_prose_characters":40,"agent_instruction":"x"},{"label":"改动思路","minimum_prose_characters":80,"agent_instruction":"x"},{"label":"具体改动","minimum_prose_characters":180,"agent_instruction":"x"},{"label":"对主干的风险","minimum_prose_characters":120,"agent_instruction":"x"},{"label":"我的整体评价","minimum_prose_characters":60,"agent_instruction":"x"}],"output_hint":"x"},"review_plan":{"required_evidence_ids":[],"applicability":{"behavior_bearing_change":true}},"evidence_commands":[],"motivation":"m1。m2。m3。m4。"}]}
JSON
  exit 0
fi
if [[ "$args" == *"--check-merge-readiness"* ]]; then
  if [[ "\${MOCK_LOOPX_READINESS_FAIL:-}" == "1" ]]; then exit 1; fi
  exit 0
fi
exit 0
`;
  createFakeBin(MOCK_BIN_DIR, 'loopx', loopxStub);

  createFakeBin(MOCK_BIN_DIR, 'npm', 'echo "mock gate OK"\nexit 0\n');

  return mockGhPath;
}

function cleanupMock() {
  if (fs.existsSync(MOCK_BIN_DIR)) {
    fs.rmSync(MOCK_BIN_DIR, { recursive: true, force: true });
  }
  if (fs.existsSync(MOCK_COMMENT_LOG)) {
    fs.unlinkSync(MOCK_COMMENT_LOG);
  }
  const reviewCache = path.join(PROJECT_ROOT, `.loopx/cache/reviews/123@${SANDBOX_HEAD}.json`);
  if (fs.existsSync(reviewCache)) {
    fs.unlinkSync(reviewCache);
  }
}

test('1. Native Five-Section Review: loopx-flow review must render loopx pr-review review_template format with dynamic metadata', () => {
  cleanupMock();
  setupMockGh({ reviewDecision: 'APPROVED' });

  const testEnv = {
    ...sandbox.env,
    PATH: `${MOCK_BIN_DIR}:${process.env.PATH}`
  };

  // R1-F2: review 写路径必须经统一 Resolver 且非空；为该 PR 提供显式目标 Goal。
  const registryPath = path.join(sandbox.root, '.loopx/registry.json');
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  if (!registry.goals.some((g) => g.id === 'delivery-review-merge-lock-goal')) {
    registry.goals.push({
      id: 'delivery-review-merge-lock-goal',
      display_name: 'Delivery Review Merge Lock Goal',
      status: 'active',
      repo: sandbox.root,
    });
    fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
  }

  try {
    const res = spawnSync(LOOPX_FLOW, ['review', '123', '--goal-id', 'delivery-review-merge-lock-goal'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      env: testEnv
    });

    assert.strictEqual(res.status, 0, `review command must exit 0: ${res.stderr}`);
    assert.strictEqual(fs.existsSync(MOCK_COMMENT_LOG), true, 'Must post comment via gh');
    const comment = fs.readFileSync(MOCK_COMMENT_LOG, 'utf8');

    // 原生五段式章节齐备，且必须携带动态元数据/声明/关键代码讲解
    for (const label of ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价']) {
      assert.strictEqual(comment.includes(`## ${label}`), true, `Must include native section: ${label}`);
    }
    assert.strictEqual(comment.includes('### 关键代码讲解'), true, 'Code changes must include key code walkthrough');
    assert.strictEqual(comment.includes('#123'), true, 'Must include dynamic PR number');
    assert.strictEqual(comment.includes('feature/delivery-review-merge-lock'), true, 'Must include dynamic target branch');
    assert.strictEqual(comment.includes('3 files changed'), true, 'Must include dynamic diff stats');
    assert.strictEqual(comment.includes('source=self_reported'), true, 'Must publish reviewer declaration source token');
    assert.strictEqual(comment.includes('dynamic review verified by mock agent'), true, 'Must carry agent finding');
    // 严禁自造 Block 版式
    assert.doesNotMatch(comment, /5-Block|Block\s*[1-5]\b|fiveBlock/i);
  } finally {
    cleanupMock();
  }
});

test('2. Merge Readiness Fail-Closed: loopx-flow merge must fail when check-merge-readiness fails', () => {
  cleanupMock();
  setupMockGh({ reviewDecision: 'APPROVED' });

  // In this test, we verify that bin/loopx-flow source code does not contain '2>/dev/null || true' on check-merge-readiness
  const flowCode = fs.readFileSync(path.join(path.dirname(LOOPX_FLOW), '../lib/workflows/merge.js'), 'utf8');
  assert.doesNotMatch(flowCode, /check-merge-readiness[^\n]*2>\/dev\/null\s*\|\| true/, 'merge must not ignore readiness failures');
  assert.match(flowCode, /LoopX 合入就绪度核验失败/, 'merge must include explicit fail-closed message on readiness failure');
});
