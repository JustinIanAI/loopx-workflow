'use strict';
/**
 * Feature 5: authentic-review-pipeline — TDD acceptance tests
 *
 * 验证第三方评审报告严格由 LoopX 原生 `pr-review` 能力驱动（复用 review_template 五段式，不手写 Block 模板）：
 *   - S1 codex 调用（默认模型，无 -m/--model）
 *   - S2 fail-closed：原生 review_template 不可用 -> NOT_VERIFIED，不发布
 *   - S2b 原生 review_template 驱动提示词：agent_instruction / output_hint 透传
 *   - S2c Reviewer 行发布 declaration=self_reported，并落盘原生评审产物
 *   - S3 PR body 组装器（--rebuild-body）
 *   - INV1 fail-closed：未核验/缺声明 -> 拒绝发布
 *   - INV2 head 漂移：模型自报 head 与当前 PR head 不一致 -> 拒绝发布
 *   - S4 carryover 裁决封顶
 *   - INV3 原生 check-result 硬门禁（ok=true 才允许发布）与协议对齐
 *   - S5 交叉核验
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const { createHermeticRepo } = require('./helpers/hermetic-repo');
const { createFakeBin } = require('./helpers/fake-adapters');

const sandbox = createHermeticRepo({ prefix: 'auth-review-project-' });
const PROJECT_ROOT = sandbox.root;
const SCRIPT = path.join(PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js');
const IMPL_SCRIPT = path.join(PROJECT_ROOT, 'lib/workflows/authentic-review.js');

const HEAD = '1111111111111111111111111111111111111111';

function nativeReviewBody(verdict, extra = '') {
  return [
    'Reviewer: model_agent',
    '## 动机',
    `native motivation content ${extra}`,
    '## 改动思路',
    'native approach',
    '## 具体改动',
    '### 关键代码讲解',
    '- `src/app.js` — hardcoded credential pattern at exact head',
    '## 对主干的风险',
    'native risks',
    '## 我的整体评价',
    'native verdict',
    `English verdict: ${verdict}`,
  ].join('\n');
}

function nativeModelOut({ verdict = 'request_changes', headOid = HEAD, findings = [{ file: 'src/app.js', line: 1, severity: 'blocker', summary: 'hardcoded credential pattern', repro: 'grep token src/app.js' }], extra = '', carryover } = {}) {
  const payload = {
    review_body: nativeReviewBody(verdict, extra),
    verdict,
    findings,
    reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' },
    headOid,
  };
  if (carryover) payload.carryover = carryover;
  return '```json\n' + JSON.stringify(payload) + '\n```';
}

function makeSandbox(opts = {}) {
  // tmpParent 让用例可以把沙箱建在指定前缀下（例如路径里含 "claude" 的目录），
  // 用来证明断言不依赖 os.tmpdir() 的路径内容。
  const dir = fs.mkdtempSync(path.join(opts.tmpParent || os.tmpdir(), 'auth-review-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, { recursive: true });

  const diffFile = path.join(dir, 'fixture.diff');
  fs.writeFileSync(diffFile, opts.diffText || 'diff --git a/src/app.js b/src/app.js\n--- a/src/app.js\n+++ b/src/app.js\n+const token = "placeholder";\n');
  const legits = { gh: 1, codex: 1, loopx: 1, npm: 1, claude: 1 };
  if (opts.omitCodex) delete legits.codex;
  let {
    mockHeadOid = HEAD,
    codexExit = 0, codexStdoutFile = '', verdict = 'request_changes',
    reviewHeadOid = HEAD,
    claudeStdoutFile = '', loopxCheckResult = 'ok', gatesExit = 0,
    reviewTemplate = 1, codexMode = 'native',
    policyMode = 'contract', policyRevision = 26,
  } = opts;
  const contractFragment = policyMode === 'contract'
    ? `,"agent_response_contract":{"review_execution_contract":{"policy_revision":${policyRevision}}}`
    : '';
  const templateFragment = policyMode === 'result_template'
    ? `,"result_template":{"review_policy_revision":${policyRevision}}`
    : '';
  const probeValue = policyMode === 'probe' ? String(policyRevision) : '';

  // 默认模型输出：原生 schema（review_body + verdict + findings + reviewer）
  if (!codexStdoutFile) {
    codexStdoutFile = path.join(dir, 'codex-default.json');
    fs.writeFileSync(codexStdoutFile, nativeModelOut({ verdict, headOid: reviewHeadOid }));
  }

  for (const name of Object.keys(legits)) {
    createFakeBin(bin, name, `echo "$0 $*" >> ${JSON.stringify(logs)}/calls.log
args="$*"
case "$0" in
  *gh)
    if [[ "$args" == *"view"* ]]; then
      echo '{"headRefOid": "${mockHeadOid}", "headRefName": "feature/x", "changedFiles": 2}'
      exit 0
    fi
    if [[ "$args" == *"diff"* ]]; then
      cat ${JSON.stringify(diffFile)}
      exit 0
    fi
    if [[ "$args" == *"comment"* ]]; then exit 0; fi
    if [[ "$args" == *"edit"* ]]; then exit 0; fi
    exit 0 ;;
  *codex)
    if [[ ! -t 0 ]]; then
      cat >> ${JSON.stringify(logs)}/calls.log
      printf '\n' >> ${JSON.stringify(logs)}/calls.log
    fi
    if [[ "${codexExit}" != "0" ]]; then exit ${codexExit}; fi
    cat "${codexStdoutFile}"
    exit 0 ;;
  *claude)
    if [[ ! -t 0 ]]; then
      cat >> ${JSON.stringify(logs)}/calls.log
      printf '\n' >> ${JSON.stringify(logs)}/calls.log
    fi
    if [[ -n "${claudeStdoutFile}" ]]; then cat "${claudeStdoutFile}"; else
      echo '{"schemaVersion":"authentic_review_result_v1","verdict":"approve","findings":[],"declaration":{"reviewer":"claude","model":"claude-default","declaration":"self_reported"}}'
    fi
    exit 0 ;;
  *loopx)
    if [[ "$args" == *"--print-policy-revision"* ]]; then
      if [[ -n "${probeValue}" ]]; then
        echo "${probeValue}"
        exit 0
      fi
      echo "policy_revision unavailable" >&2
      exit 1
    fi
    if [[ "$args" == *"pr-review"* && "$args" == *"--format json"* ]]; then
      if [[ "${reviewTemplate}" == "1" ]]; then
        cat <<JSON
{"schema_version":"pull_request_review_packet_v0","repository":"o/r","request":{"source":"github_cli"},"reviewer_execution":{"status":"unavailable","reason":"session_not_bound"}${contractFragment},"pull_requests":[{"number":7,"head_oid":"${mockHeadOid}","headRefOid":"${mockHeadOid}","headRefName":"feature/x","title":"t","review_action_kind":"review","review_template":{"schema":"pr_review_five_block_template_v0","sections":[{"label":"动机","minimum_prose_characters":40,"agent_instruction":"NATIVE_AGENT_INSTRUCTION_XYZ 动机约束"},{"label":"改动思路","minimum_prose_characters":80,"agent_instruction":"改动思路约束"},{"label":"具体改动","minimum_prose_characters":180,"agent_instruction":"具体改动约束；代码类变更必须包含 ### 关键代码讲解"},{"label":"对主干的风险","minimum_prose_characters":120,"agent_instruction":"风险约束"},{"label":"我的整体评价","minimum_prose_characters":60,"agent_instruction":"评价约束"}],"output_hint":"NATIVE_OUTPUT_HINT_XYZ"},"review_plan":{"required_evidence_ids":["e1"],"applicability":{"behavior_bearing_change":true}},"evidence_commands":["echo evidence-ok"],"motivation":"LoopX extracted motivation text."${templateFragment}}]}
JSON
      else
        cat <<JSON
{"schema_version":"pull_request_review_packet_v0","repository":"o/r","request":{"source":"github_cli"},"reviewer_execution":{"status":"unavailable","reason":"session_not_bound"}${contractFragment},"pull_requests":[{"number":7,"head_oid":"${mockHeadOid}","headRefOid":"${mockHeadOid}","headRefName":"feature/x","title":"t","review_action_kind":"review"${templateFragment}}]}
JSON
      fi
      exit 0
    fi
    if [[ "$args" == *"--check-result"* ]]; then
      result_file=""; packet_file=""; prev=""
      for a in $args; do
        if [[ "$prev" == "--check-result" ]]; then result_file="$a"; fi
        if [[ "$prev" == "--packet" ]]; then packet_file="$a"; fi
        prev="$a"
      done
      if [[ -n "$result_file" && ! -f "$result_file" ]]; then
        echo "RESULT_FILE_MISSING_AT_CALL_TIME $result_file" >> ${JSON.stringify(logs)}/calls.log
      else
        echo "RESULT_FILE_PRESENT_AT_CALL_TIME" >> ${JSON.stringify(logs)}/calls.log
      fi
      if [[ -n "$packet_file" && -f "$packet_file" ]] && grep -q '"pull_requests"' "$packet_file"; then
        echo "PACKET_HAS_PULL_REQUESTS" >> ${JSON.stringify(logs)}/calls.log
      fi
      if [[ -n "$result_file" && -f "$result_file" ]] && grep -q '"pull_request_review_result_v1"' "$result_file"; then
        echo "RESULT_SCHEMA_V1" >> ${JSON.stringify(logs)}/calls.log
      fi
      if [[ -n "$result_file" && -f "$result_file" ]] && grep -q "7@${mockHeadOid}" "$result_file"; then
        echo "TARGET_EXACT_HEAD_MATCHES" >> ${JSON.stringify(logs)}/calls.log
      fi
      if [[ -n "$result_file" && -f "$result_file" ]] && grep -Eq '"review_policy_revision": *${policyRevision}(,|})' "$result_file"; then
        echo "RESULT_POLICY_REVISION_${policyRevision}" >> ${JSON.stringify(logs)}/calls.log
      fi
      if [[ -n "$result_file" && -f "$result_file" ]] && grep -q '"declaration_source": *"self_reported"' "$result_file"; then
        echo "RESULT_DECLARATION_SELF_REPORTED" >> ${JSON.stringify(logs)}/calls.log
      fi
      if [[ "${loopxCheckResult}" == "fail" ]]; then
        echo '{"ok":false,"review_body_check":{"valid":false,"invalid_reasons":["五段式版式未通过"]},"errors":["review_body:missing_section"]}'
        exit 1
      fi
      if [[ "${loopxCheckResult}" == "approval_gap" ]]; then
        if grep -q '"verdict": *"APPROVE"' "$result_file"; then
          echo '{"ok":false,"errors":["approval_contradicts_evidence"],"approval_blockers":["walkthroughs:missing"],"review_body_check":{"valid":true}}'
          exit 1
        fi
        echo '{"ok":true,"review_body_check":{"valid":true},"errors":[],"approval_consistent":false,"approval_blockers":["walkthroughs:missing"]}'
        exit 0
      fi
      echo '{"ok":true,"review_body_check":{"valid":true},"errors":[],"approval_consistent":true}'
      exit 0
    fi
    echo "[mock loopx] $args"; exit 0 ;;
  *npm)
    echo "stub gate OK"; exit ${gatesExit} ;;
esac
exit 0
`);
  }
  const tmpDir = path.join(dir, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return { dir, bin, logs: path.join(logs, 'calls.log'), tmpDir };
}

// calls.log records `$0 $*` for every mock invoked, and prompts piped into a
// mock are appended as raw body text. Match the invoked executable's basename
// under the sandbox bin/ instead of the raw log, so a TMPDIR containing the
// substring "claude" (e.g. ".../multica-claude-warm-.../tmp") cannot fake an
// invocation that never happened.
function invokedBinaries(sbx) {
  const prefix = sbx.bin + path.sep;
  const names = new Set();
  if (!fs.existsSync(sbx.logs)) return names;
  for (const line of fs.readFileSync(sbx.logs, 'utf8').split('\n')) {
    if (!line.startsWith(prefix)) continue;
    const [name] = line.slice(prefix.length).split(/\s+/, 1);
    if (name) names.add(name);
  }
  return names;
}

function run(sbx, args, envExtra) {
  const env = {
    ...process.env,
    PATH: `${sbx.bin}:${process.env.PATH}`,
    AUTHENTIC_REVIEW_HEAD_OID: HEAD,
    LOOPX_TMP_DIR: sbx.tmpDir,
  };
  delete env.REVIEW_SHORTCIRCUIT;
  delete env.REVIEW_DEBOUNCE_SECONDS;
  delete env.REVIEW_UPSERT_PUBLISH;
  delete env.REVIEW_KEEP_PROMPT;
  delete env.REVIEW_TWO_STAGE_ALIGNMENT;
  delete env.REVIEW_STDIN_BYTE_LIMIT;
  delete env.REVIEW_MODEL;
  delete env.REVIEW_REASONING_EFFORT;
  if (envExtra) Object.assign(env, envExtra);
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8', cwd: PROJECT_ROOT, timeout: 120000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) resolve({ code: 0, out: String(stdout || '') });
      else resolve({ code: typeof err.code === 'number' ? err.code : 1, out: `${stdout || ''}${stderr || ''}` });
    });
  });
}

const FEATURE = 'native-dispatch-deep-integration';

describe('S1 invocation: codex exec with default model', { concurrency: 6 }, () => {
  test('prompt carries head oid, remote diff and JSON protocol; no model flag', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /codex exec --sandbox read-only/);
    assert.match(calls, /-C \S+/);
    assert.match(calls, /-o \S+ -$/m);
    assert.doesNotMatch(calls, /--add-dir/);
    assert.doesNotMatch(calls, /codex exec .*-m |codex exec .*--model /);
    // 仓库级 review.profile 在 CLI/env 未显式覆盖时提供 Stage 1 推理档；
    // 未配置 profile 时保持历史行为（不附加 effort 参数）。
    const cfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'loopx-workflow.config.json'), 'utf8'));
    const profileEffort = cfg && cfg.review && cfg.review.profile && cfg.review.profile.stage1_reasoning_effort;
    if (profileEffort) {
      assert.match(calls, new RegExp(`-c model_reasoning_effort=${profileEffort}`));
    } else {
      assert.doesNotMatch(calls, /model_reasoning_effort=/);
    }
  });

  test('REVIEW_MODEL and REVIEW_REASONING_EFFORT are forwarded, declared_model is the product family', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], {
      REVIEW_MODEL: 'agy-cli/gemini-3.8-flash',
      REVIEW_REASONING_EFFORT: 'low',
    });
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /-m agy-cli\/gemini-3\.8-flash/);
    assert.match(calls, /-c model_reasoning_effort=low/);
    assert.match(r.out, /self_reported/);
    assert.match(r.out, /model=gemini-3\.8-flash/);
    assert.doesNotMatch(r.out, /model=agy-cli\//);
  });

  test('explicit CLI model and effort outrank env and map onto claude flags', async () => {
    const f = path.join(os.tmpdir(), 'claude-model-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'request_changes', findings: [] }));
    const sbx = makeSandbox({ omitCodex: true, claudeStdoutFile: f, verdict: 'request_changes' });
    const r = await run(sbx, [
      '--pr', '7', '--repo', 'o/r', '--feature', FEATURE,
      '--agent-bin=claude', '--model=magpie/claude-sonnet', '--reasoning-effort=high',
    ], { REVIEW_MODEL: 'env-model', REVIEW_REASONING_EFFORT: 'low' });
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /claude -p --tools Read --permission-mode dontAsk --add-dir \S+ --model magpie\/claude-sonnet --effort high/);
    assert.doesNotMatch(calls, /--model env-model/);
    assert.doesNotMatch(calls, /--effort low/);
    assert.match(r.out, /model=claude-sonnet/);
    assert.doesNotMatch(r.out, /model=magpie\//);
  });
});

describe('仓库级 review.profile（Stage 1/2 职责轻量化）', () => {
  test('CLI/env 显式 effort 优先；缺省时按 stage 读取 profile；非法值被忽略', () => {
    const ar = require(IMPL_SCRIPT);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-profile-'));
    try {
      fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
        review: {
          profile: {
            stage1_reasoning_effort: 'medium',
            stage2_reasoning_effort: 'low',
            stage1_bogus: 'turbo',
          },
        },
      }), 'utf8');
      const profile = ar.loadReviewProfile(dir);
      assert.deepStrictEqual(profile, { stage1_reasoning_effort: 'medium', stage2_reasoning_effort: 'low' });
      assert.deepStrictEqual(
        ar.applyStageReviewProfile({ model: null, reasoningEffort: null }, profile, 'stage1'),
        { model: null, reasoningEffort: 'medium' },
      );
      assert.deepStrictEqual(
        ar.applyStageReviewProfile({ model: null, reasoningEffort: 'high' }, profile, 'stage1'),
        { model: null, reasoningEffort: 'high' },
        'CLI/env 显式值不得被 profile 覆盖',
      );
      const args = ar.reviewAgentArgs('codex', { dir: '/sandbox/review-pr1' }, null, {
        model: null, reasoningEffort: null, profile, stage: 'stage2',
      });
      assert.ok(args.includes('model_reasoning_effort=low'), String(args));
      const off = ar.reviewAgentArgs('codex', { dir: '/sandbox/review-pr1' }, null, { env: {} });
      assert.strictEqual(off.includes('model_reasoning_effort=medium'), false, '未提供 profile 时保持 default-off');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('非法 profile 值与缺失配置都退化为历史行为（不附加 effort）', () => {
    const ar = require(IMPL_SCRIPT);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-profile-bad-'));
    try {
      fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
        review: { profile: { stage1_reasoning_effort: 'ultra-fast', stage2_reasoning_effort: '' } },
      }), 'utf8');
      assert.deepStrictEqual(ar.loadReviewProfile(dir), {});
      assert.deepStrictEqual(ar.applyStageReviewProfile({ reasoningEffort: null }, {}, 'stage1'), { reasoningEffort: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('S2 fail-closed: native review_template unavailable', { concurrency: 6 }, () => {
  test('no review_template -> NOT_VERIFIED, exit nonzero, no publish (禁止自造降级报告)', async () => {
    const sbx = makeSandbox({ reviewTemplate: 0 });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /NOT_VERIFIED|review_template/i);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.doesNotMatch(calls, /\/gh pr comment/);
  });

  test('legacy model schema without review_body -> NOT_VERIFIED (不再降级渲染)', async () => {
    const legacy = path.join(os.tmpdir(), `codex-legacy-${Date.now()}.json`);
    fs.writeFileSync(legacy, '```json\n{"schemaVersion":"authentic_review_result_v1","verdict":"approve","findings":[],"declaration":{"reviewer":"codex","model":"codex-default","declaration":"self_reported"},"headOid":"' + HEAD + '"}\n```');
    const sbx = makeSandbox({ codexStdoutFile: legacy });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /review_body|NOT_VERIFIED/i);
  });
});

describe('S2b native review_template drives the prompt (LoopX packet)', () => {
  test('native agent_instruction / output_hint are passed through into the prompt', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /NATIVE_AGENT_INSTRUCTION_XYZ/);
    assert.match(calls, /NATIVE_OUTPUT_HINT_XYZ/);
    assert.match(r.out, /## 动机/);
    assert.match(r.out, /## 我的整体评价/);
    assert.match(r.out, /English verdict/i);
  });

  test('native mode + model native schema -> exactly one Reviewer line and one English verdict line', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const reviewerLines = (r.out.match(/^Reviewer:/gm) || []).length;
    assert.strictEqual(reviewerLines, 1, `expected exactly 1 Reviewer line, got ${reviewerLines}`);
    const verdictLines = (r.out.match(/^English verdict:/gm) || []).length;
    assert.strictEqual(verdictLines, 1, `expected exactly 1 English verdict line, got ${verdictLines}`);
    // 真实评审包 reviewer_execution=unavailable -> 必须如实声明 self_reported，并严格符合 LoopX 2.3/2.4 键值契约
    assert.match(r.out, /Reviewer: model_agent · model=[^\n·]+ · provider=[^\n·]+ · source=self_reported$/m);
    assert.doesNotMatch(r.out, /^Reviewer:.*\b(declaration|head|effort)=/m);
    assert.match(r.out, new RegExp(HEAD));
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /RESULT_DECLARATION_SELF_REPORTED/);
  });

  test('review artifact is persisted for loopx-flow respond reuse', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const artifact = path.join(PROJECT_ROOT, '.loopx', 'cache', 'reviews', `7@${HEAD}.json`);
    assert.strictEqual(fs.existsSync(artifact), true, 'review artifact must be persisted under .loopx/cache/reviews');
    const data = JSON.parse(fs.readFileSync(artifact, 'utf8'));
    assert.strictEqual(data.schema_version, 'loopx_flow_review_cache_v1');
    assert.strictEqual(data.result_payload.schema_version, 'pull_request_review_result_v1');
    assert.strictEqual(data.reviewer.declaration_source, 'self_reported');
    assert.strictEqual(Array.isArray(data.findings), true);
    fs.rmSync(artifact, { force: true });
  });
});

describe('S3 PR body assembler', { concurrency: 6 }, () => {
  test('five sections present; missing capsule asset marked NOT_PROVIDED', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', '__nonexistent_capsule__', '--rebuild-body']);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /## 动机|## Motivation/i);
    assert.match(r.out, /NOT_PROVIDED/);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /gh .*edit/);
  });
});

describe('INV1 fail-closed', { concurrency: 6 }, () => {
  test('unparseable codex output -> exit 1, NOT_VERIFIED, no comment', async () => {
    const f = path.join(os.tmpdir(), `codex-garbage-${Date.now()}.txt`);
    fs.writeFileSync(f, 'I could not review this PR, sorry.');
    const sbx = makeSandbox({ codexStdoutFile: f });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /NOT_VERIFIED/);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.doesNotMatch(calls, /\/gh pr comment/);
  });

  test('missing model declaration -> rejected', async () => {
    const f = path.join(os.tmpdir(), `codex-nodecl-${Date.now()}.json`);
    fs.writeFileSync(f, '```json\n{"schemaVersion":"authentic_review_result_v1","verdict":"approve","findings":[],"headOid":"' + HEAD + '"}\n```');
    const sbx = makeSandbox({ codexStdoutFile: f });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /declaration|DECLARATION/i);
  });
});

describe('INV2 head drift', { concurrency: 6 }, () => {
  test('model-reported head differs from current PR head -> exit 1', async () => {
    const f = path.join(os.tmpdir(), `codex-drift-${Date.now()}.json`);
    fs.writeFileSync(f, '```json\n{"schemaVersion":"authentic_review_result_v1","verdict":"approve","findings":[],"declaration":{"reviewer":"codex","model":"codex-default","declaration":"self_reported"},"headOid":"' + HEAD + '"}\n```');
    const sbx = makeSandbox({
      codexStdoutFile: f,
      mockHeadOid: '2222222222222222222222222222222222222222',
    });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /drift|DRIFT|head/i);
  });
});

describe('S4 carryover verdict capping', { concurrency: 6 }, () => {
  test('unresolved reproducible finding caps verdict at request_changes', async () => {
    const f = path.join(os.tmpdir(), `codex-ok-${Date.now()}.json`);
    fs.writeFileSync(f, nativeModelOut({ verdict: 'approve', headOid: HEAD, findings: [], carryover: [{ finding_index: 1, status: 'reproducible', evidence: 'still present in diff' }] }));
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'approve' });
    const carry = path.join(sbx.dir, 'carryover.json');
    fs.writeFileSync(carry, JSON.stringify({ findings: [{ file: 'src/app.js', line: 9, severity: 'blocker', summary: 'injected injection' }] }));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--carryover-file', carry]);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /request_changes/i);
    assert.match(r.out, /injected injection/);
    assert.match(r.out, /Carryover|待闭环/i);
  });
});

describe('INV3 native check-result gate', { concurrency: 6 }, () => {
  test('native mode: check-result returns ok=false -> NOT_VERIFIED, no publish', async () => {
    const sbx = makeSandbox({ loopxCheckResult: 'fail' });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /NOT_VERIFIED|check-result/i);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.doesNotMatch(calls, /\/gh pr comment/);
    assert.match(calls, /RESULT_FILE_PRESENT_AT_CALL_TIME/);
  });
});

describe('INV3 verdict policy: contradictory APPROVE is capped, not published as approval', { concurrency: 6 }, () => {
  test('native approval_contradicts_evidence -> verdict capped to REQUEST_CHANGES and re-checked', async () => {
    const sbx = makeSandbox({ loopxCheckResult: 'approval_gap', verdict: 'APPROVE' });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /VERDICT CAPPED|approval_contradicts_evidence/);
    assert.match(r.out, /English verdict: REQUEST_CHANGES/);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /gh .*comment/);
  });
});

describe('INV3 native check-result protocol alignment', { concurrency: 6 }, () => {
  test('result file written BEFORE --check-result call (no timing inversion)', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /RESULT_FILE_PRESENT_AT_CALL_TIME/);
    assert.doesNotMatch(calls, /RESULT_FILE_MISSING_AT_CALL_TIME/);
  });
  test('packet is pull_request_review_packet_v0 with pull_requests; result binds pr@head', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /PACKET_HAS_PULL_REQUESTS/);
    assert.match(calls, /RESULT_SCHEMA_V1/);
    assert.match(calls, /TARGET_EXACT_HEAD_MATCHES/);
    assert.match(calls, /RESULT_POLICY_REVISION_26/);
    assert.match(r.out, /review_policy_revision: 26/);
    assert.match(r.out, /loopx executable:/);
  });
});

describe('issue #19 dynamic loopx and policy_revision', { concurrency: 6 }, () => {
  test('a non-default packet revision is written through, not a hardcoded constant', async () => {
    const sbx = makeSandbox({ policyRevision: 31 });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /RESULT_POLICY_REVISION_31/);
    assert.doesNotMatch(calls, /RESULT_POLICY_REVISION_22/);
  });

  test('result_template.review_policy_revision is accepted when the execution contract omits it', async () => {
    const sbx = makeSandbox({ policyMode: 'result_template', policyRevision: 26 });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /RESULT_POLICY_REVISION_26/);
    assert.match(r.out, /result_template\.review_policy_revision/);
  });

  test('runtime probe supplies policy_revision when the packet does not', async () => {
    const sbx = makeSandbox({ policyMode: 'probe', policyRevision: 26 });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /RESULT_POLICY_REVISION_26/);
    assert.match(r.out, /print-policy-revision|REVIEW_POLICY_REVISION/);
  });

  test('missing policy_revision fails closed and does not publish', async () => {
    const sbx = makeSandbox({ policyMode: 'none' });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /policy_revision/);
    assert.match(r.out, /fail-closed/);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.doesNotMatch(calls, /\/gh pr comment/);
  });

  test('LOOPX_BIN pointing at a missing file fails closed before pr-review', async () => {
    const sbx = makeSandbox();
    const missing = path.join(sbx.dir, 'missing-loopx');
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], { LOOPX_BIN: missing });
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /LOOPX_BIN/);
    assert.match(r.out, /fail-closed/);
    const calls = fs.existsSync(sbx.logs) ? fs.readFileSync(sbx.logs, 'utf8') : '';
    assert.doesNotMatch(calls, /pr-review/);
  });

  test('an active CONDA_PREFIX is used when PATH and LOOPX_BIN do not provide loopx', async () => {
    const sbx = makeSandbox();
    const pathDir = path.join(sbx.dir, 'pathbin');
    fs.mkdirSync(pathDir);
    for (const name of ['gh', 'codex', 'claude', 'npm']) {
      fs.symlinkSync(path.join(sbx.bin, name), path.join(pathDir, name));
      fs.symlinkSync(path.join(sbx.bin, `.${name}.body.sh`), path.join(pathDir, `.${name}.body.sh`));
    }
    fs.symlinkSync(process.execPath, path.join(pathDir, 'node'));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], {
      LOOPX_BIN: '',
      PATH: `${pathDir}:/usr/bin:/bin`,
      CONDA_PREFIX: sbx.dir,
      CONDA_EXE: '',
      VIRTUAL_ENV: '',
      MAMBA_ROOT_PREFIX: '',
    });
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /loopx executable:.*\(CONDA_PREFIX\)/);
  });
});

describe('S5 cross validation', { concurrency: 6 }, () => {
  test('disputed findings annotated when claude disagrees', async () => {
    const cf = path.join(os.tmpdir(), `claude-disagree-${Date.now()}.json`);
    fs.writeFileSync(cf, '```json\n{"schemaVersion":"authentic_review_result_v1","verdict":"approve","findings":[],"declaration":{"reviewer":"claude","model":"claude-default","declaration":"self_reported"}}\n```');
    const sbx = makeSandbox({ claudeStdoutFile: cf });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--cross-validate']);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /DISPUTED|cross|CROSS/i);
  });

  test('--cross-validate secondary agent does not inherit --model or --reasoning-effort', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--cross-validate', '--model', 'magpie/only-primary', '--reasoning-effort', 'high']);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.match(calls, /\/codex .*-m magpie\/only-primary .*model_reasoning_effort=high/);
    const secondary = calls.split('\n').find((line) => line.includes('/claude ') && line.includes('--add-dir'));
    assert.ok(secondary && !/--model|--effort|only-primary/.test(secondary), secondary);
  });
});
describe('R3 carryover adjudication', () => {
  test('fixed/obsolete carryover allows APPROVE and publishes per-item status', async () => {
    const f = path.join(os.tmpdir(), 'codex-carry-ok-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'approve', findings: [], carryover: [
      { finding_index: 1, status: 'fixed', evidence: 'grep no longer matches' },
      { finding_index: 2, status: 'obsolete', evidence: 'code path removed' },
    ] }));
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'approve' });
    const carry = path.join(sbx.dir, 'carryover.json');
    fs.writeFileSync(carry, JSON.stringify({ findings: [
      { file: 'src/a.js', severity: 'P1', summary: 'first' },
      { file: 'src/b.js', severity: 'P2', summary: 'second' },
    ] }));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--carryover-file', carry]);
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(r.out.includes('上轮 findings 裁决'));
    assert.ok(r.out.includes('fixed'));
    assert.ok(r.out.includes('obsolete'));
  });

  test('missing carryover status with prior findings -> NOT_VERIFIED', async () => {
    const f = path.join(os.tmpdir(), 'codex-carry-missing-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'approve', findings: [] }));
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'approve' });
    const carry = path.join(sbx.dir, 'carryover.json');
    fs.writeFileSync(carry, JSON.stringify({ findings: [{ file: 'src/a.js', severity: 'P1', summary: 'still here' }] }));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--carryover-file', carry]);
    assert.notStrictEqual(r.code, 0);
    assert.ok(r.out.includes('NOT_VERIFIED') || r.out.includes('carryover status'));
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.ok(!calls.includes('gh pr comment'));
  });

  test('invalid carryover status -> NOT_VERIFIED', async () => {
    const f = path.join(os.tmpdir(), 'codex-carry-invalid-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'request_changes', findings: [], carryover: [
      { finding_index: 1, status: 'wontfix', evidence: 'bad status' },
    ] }));
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'request_changes' });
    const carry = path.join(sbx.dir, 'carryover.json');
    fs.writeFileSync(carry, JSON.stringify({ findings: [{ file: 'src/a.js', severity: 'P1', summary: 'still here' }] }));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--carryover-file', carry]);
    assert.notStrictEqual(r.code, 0);
    assert.ok(r.out.includes('NOT_VERIFIED') || r.out.includes('carryover status'));
  });

  test('carryover section is present in the checked result body before English verdict', async () => {
    const f = path.join(os.tmpdir(), 'codex-carry-result-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'request_changes', findings: [], carryover: [
      { finding_index: 1, status: 'reproducible', evidence: 'still present' },
    ] }));
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'request_changes' });
    const carry = path.join(sbx.dir, 'carryover.json');
    fs.writeFileSync(carry, JSON.stringify({ findings: [{ file: 'src/a.js', severity: 'P1', summary: 'still here' }] }));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--carryover-file', carry]);
    assert.strictEqual(r.code, 0, r.out);
    const cacheFile = path.join(PROJECT_ROOT, '.loopx', 'cache', 'reviews', `7@${HEAD}.json`);
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const result = cache.result_payload;
    assert.ok(result.review_body.includes('上轮 findings 裁决'));
    assert.ok(result.review_body.indexOf('上轮 findings 裁决') < result.review_body.indexOf('English verdict'));
    assert.deepStrictEqual(fs.readdirSync(sbx.tmpDir), [], '成功路径必须清理本次运行临时目录');
    fs.rmSync(cacheFile, { force: true });
  });

  test('no prior findings does not require carryover adjudication', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(!r.out.includes('上轮 findings 裁决'));
  });
});

describe('R3 agent policy and model declaration', { concurrency: 6 }, () => {
  test('codex unavailable does not fall back to claude', async () => {
    const f = path.join(os.tmpdir(), 'codex-unused-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'approve', findings: [] }));
    const sbx = makeSandbox({ omitCodex: true, codexStdoutFile: f, verdict: 'approve' });
    // 不能把 dirname(process.execPath) 直接放进 PATH：node 的同目录可能同时装着
    // 真实 codex/claude（例如 /usr/local/bin），用例就会从「codex 不可用」变成
    // 「调用真实 codex 直到超时」。只暴露一个 node shim，保持环境无关。
    const nodeShim = path.join(sbx.dir, 'nodeshim');
    fs.mkdirSync(nodeShim);
    fs.symlinkSync(process.execPath, path.join(nodeShim, 'node'));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], { PATH: `${sbx.bin}:${nodeShim}:/usr/bin:/bin` });
    assert.notStrictEqual(r.code, 0);
    assert.ok(r.out.includes('NOT_VERIFIED') || r.out.includes('codex CLI unavailable'));
    const invoked = invokedBinaries(sbx);
    assert.ok(!invoked.has('claude'), `codex 不可用时不得回退到 claude，实际调用：${[...invoked].join(', ') || '(none)'}`);
  });

  test('sandbox path containing "claude" does not fake a claude invocation', async () => {
    // 回归：TMPDIR 形如 .../multica-claude-warm-.../tmp 时，calls.log 里的
    // 绝对路径会包含 "claude"，裸子串断言必然假红。
    const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-warm-'));
    try {
      const f = path.join(tmpParent, 'codex-unused.json');
      fs.writeFileSync(f, nativeModelOut({ verdict: 'approve', findings: [] }));
      const sbx = makeSandbox({ tmpParent, omitCodex: true, codexStdoutFile: f, verdict: 'approve' });
      const nodeShim = path.join(sbx.dir, 'nodeshim');
      fs.mkdirSync(nodeShim);
      fs.symlinkSync(process.execPath, path.join(nodeShim, 'node'));
      const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], { PATH: `${sbx.bin}:${nodeShim}:/usr/bin:/bin` });
      assert.notStrictEqual(r.code, 0);
      assert.ok(sbx.dir.includes('claude'), '前置条件：沙箱路径必须包含 "claude"');
      const invoked = invokedBinaries(sbx);
      assert.ok(!invoked.has('claude'), `沙箱路径含 claude 时也不得误判为调用 claude，实际调用：${[...invoked].join(', ') || '(none)'}`);
      fs.rmSync(sbx.dir, { recursive: true, force: true });
    } finally {
      fs.rmSync(tmpParent, { recursive: true, force: true });
    }
  });

  test('explicit --agent-bin claude is allowed', async () => {
    const f = path.join(os.tmpdir(), 'claude-explicit-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'request_changes', findings: [] }));
    const sbx = makeSandbox({ omitCodex: true, claudeStdoutFile: f, verdict: 'request_changes' });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--agent-bin', 'claude']);
    assert.strictEqual(r.code, 0, r.out);
    const invoked = invokedBinaries(sbx);
    assert.ok(invoked.has('claude'), `显式 --agent-bin claude 必须实际调用 claude，实际调用：${[...invoked].join(', ') || '(none)'}`);
  });

  test('Reviewer line records configured default model instead of codex', async () => {
    const f = path.join(os.tmpdir(), 'model-decl-' + Date.now() + '.json');
    const payload = {
      review_body: nativeReviewBody('request_changes'),
      verdict: 'request_changes',
      findings: [],
      reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_provider: 'openai' },
      headOid: HEAD,
    };
    fs.writeFileSync(f, '```json' + JSON.stringify(payload) + '```');
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'request_changes' });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], { REVIEW_MODEL: 'gemini-3.8-flash-high' });
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(r.out.includes('model=gemini-3.8-flash-high'));
  });

  test('3D evaluation is injected into the native prompt', async () => {
    const sbx = makeSandbox();
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.ok(calls.includes('delivery / long_horizon / user_experience'));
  });
});

describe('R3 carryover integrity', { concurrency: 6 }, () => {
  test('fixed/obsolete without evidence -> NOT_VERIFIED', async () => {
    const f = path.join(os.tmpdir(), 'codex-carry-noev-' + Date.now() + '.json');
    fs.writeFileSync(f, nativeModelOut({ verdict: 'approve', findings: [], carryover: [
      { finding_index: 1, status: 'fixed', evidence: '' },
    ] }));
    const sbx = makeSandbox({ codexStdoutFile: f, verdict: 'approve' });
    const carry = path.join(sbx.dir, 'carryover.json');
    fs.writeFileSync(carry, JSON.stringify({ findings: [{ file: 'src/a.js', severity: 'P1', summary: 'still here' }] }));
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--carryover-file', carry]);
    assert.notStrictEqual(r.code, 0);
    assert.ok(r.out.includes('NOT_VERIFIED') || r.out.includes('carryover status'));
  });
});

describe('P0-A1 gates env isolation', () => {
  test('gates() strips cmd_review REVIEW_* throttle vars before spawning npm', async () => {
    const { isolatedGateEnv, gates } = require(SCRIPT);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-gates-env-'));
    const dumpFile = path.join(dir, 'env.log');
    const mockNpm = createFakeBin(dir, 'npm', [
      'printf "%s:%s:%s:%s\\n" "${REVIEW_SHORTCIRCUIT:-UNSET}" "${REVIEW_DEBOUNCE_SECONDS:-UNSET}" "${REVIEW_UPSERT_PUBLISH:-UNSET}" "$*" >> ' + JSON.stringify(dumpFile),
      'exit 0',
    ].join('\n'));

    const prevBin = process.env.AUTHENTIC_REVIEW_GATES_BIN;
    process.env.AUTHENTIC_REVIEW_GATES_BIN = mockNpm;
    try {
      const clean = isolatedGateEnv({
        PATH: process.env.PATH,
        REVIEW_SHORTCIRCUIT: '1',
        REVIEW_DEBOUNCE_SECONDS: '60',
        REVIEW_UPSERT_PUBLISH: '1',
        REVIEW_BACKOFF_BASE_MS: '1000',
        REVIEW_MAX_RETRIES: '3',
      });
      assert.strictEqual(clean.REVIEW_SHORTCIRCUIT, undefined);
      assert.strictEqual(clean.REVIEW_DEBOUNCE_SECONDS, undefined);
      assert.strictEqual(clean.REVIEW_UPSERT_PUBLISH, undefined);
      const res = gates({
        noCache: true,
        env: {
          ...process.env,
          REVIEW_SHORTCIRCUIT: '1',
          REVIEW_DEBOUNCE_SECONDS: '60',
          REVIEW_UPSERT_PUBLISH: '1',
        },
      });
      assert.strictEqual(res.test, 'PASSED');
      const lines = fs.readFileSync(dumpFile, 'utf8').trim().split('\n');
      assert.strictEqual(lines.length, 4);
      for (const line of lines) {
        assert.match(line, /^UNSET:UNSET:UNSET:run (typecheck|lint|build|test)$/);
      }
    } finally {
      if (prevBin === undefined) delete process.env.AUTHENTIC_REVIEW_GATES_BIN;
      else process.env.AUTHENTIC_REVIEW_GATES_BIN = prevBin;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('isolatedGateEnv strips LOOPX_TMP_DIR and LOOPX_KEEP_TMP before issue-8 runs', async () => {
    const { isolatedGateEnv } = require(SCRIPT);
    const clean = isolatedGateEnv({
      LOOPX_TMP_DIR: '/tmp/leak',
      LOOPX_KEEP_TMP: '1',
      REVIEW_SHORTCIRCUIT: '1',
      KEEP_ME: 'ok',
    });
    assert.strictEqual(clean.LOOPX_TMP_DIR, undefined);
    assert.strictEqual(clean.LOOPX_KEEP_TMP, undefined);
    assert.strictEqual(clean.REVIEW_SHORTCIRCUIT, undefined);
    assert.strictEqual(clean.KEEP_ME, 'ok');

    const leaked = path.join(os.tmpdir(), 'loopx-gate-env-leak');
    const env = isolatedGateEnv({
      ...process.env,
      LOOPX_TMP_DIR: leaked,
      LOOPX_KEEP_TMP: '1',
      REVIEW_SHORTCIRCUIT: '1',
    });
    delete env.NODE_TEST_CONTEXT;
    assert.strictEqual(env.LOOPX_TMP_DIR, undefined);
    assert.strictEqual(env.LOOPX_KEEP_TMP, undefined);
    assert.strictEqual(env.REVIEW_SHORTCIRCUIT, undefined);
    const res = spawnSync(process.execPath, [
      '--test',
      '--test-concurrency=1',
      // 固定 reporter：默认 reporter 的汇总行随 Node 主版本漂移（Node 22 TAP `# fail 0`，
      // Node 25 spec `ℹ fail 0`），断言必须依赖显式契约。
      '--test-reporter=tap',
      'tests/unit/issues/issue-8.test.js',
    ], {
      cwd: PROJECT_ROOT,
      env,
      encoding: 'utf8',
    });
    assert.strictEqual(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /D2 gc/);
    assert.match(res.stdout, /^# fail 0$/m);
  });

  test('stage2 manifest includes priorEntries with the sandbox and stage2 files', async () => {
    const src = fs.readFileSync(IMPL_SCRIPT, 'utf8');
    assert.match(
      src,
      /const stage2Manifest = formatArtifactManifest\(\[\.\.\.sandboxEntries, \.\.\.priorEntries, \.\.\.stage2Entries\]\);/,
    );
  });
});

describe('ADR-0013 stdin streaming, sandbox prompt artifact, two-stage alignment & PATCH arg fix', () => {
  test('two-stage alignment resolves missing evidence on APPROVE and stores prompt in LOOPX_TMP_DIR', async () => {
    const sbx = makeSandbox({ verdict: 'approve' });
    const stage1File = path.join(sbx.dir, 'stage1.json');
    const stage2File = path.join(sbx.dir, 'stage2.json');
    fs.writeFileSync(stage1File, nativeModelOut({ verdict: 'approve', findings: [] }));
    fs.writeFileSync(stage2File, '```json\n{"evidence":{"e1":{"status":"verified","summary":"aligned in stage 2"}}}\n```');
    // Override mock codex to emit stage1 on first call and stage2 on second call
    const counterFile = path.join(sbx.dir, 'codex-count');
    createFakeBin(sbx.bin, 'codex', `echo "$0 $*" >> ${JSON.stringify(sbx.logs)}
if [[ ! -t 0 ]]; then cat >> ${JSON.stringify(sbx.logs)}; printf '\\n' >> ${JSON.stringify(sbx.logs)}; fi
n=0
if [[ -f ${JSON.stringify(counterFile)} ]]; then n=$(cat ${JSON.stringify(counterFile)}); fi
n=$((n+1))
echo "$n" > ${JSON.stringify(counterFile)}
if [[ "$n" == "1" ]]; then cat ${JSON.stringify(stage1File)}; else cat ${JSON.stringify(stage2File)}; fi
exit 0
`);
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE], { REVIEW_KEEP_PROMPT: '1' });
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /阶段 2 证据对齐/);
    const runDirs = fs.readdirSync(sbx.tmpDir).filter((d) => d.startsWith('review-pr7-'));
    assert.strictEqual(runDirs.length, 1, 'REVIEW_KEEP_PROMPT=1 应保留本次唯一运行目录');
    const runPath = path.join(sbx.tmpDir, runDirs[0]);
    assert.strictEqual(fs.existsSync(path.join(runPath, `review-prompt-7-${HEAD.slice(0, 10)}.md`)), true);
    assert.strictEqual(fs.existsSync(path.join(runPath, `review-prompt-7-${HEAD.slice(0, 10)}-stage2.md`)), true);
    assert.match(fs.readFileSync(path.join(runPath, 'pr.diff'), 'utf8'), /const token = "placeholder"/);
    assert.match(fs.readFileSync(path.join(runPath, 'evidence-output.md'), 'utf8'), /evidence-ok/);
    assert.ok(fs.existsSync(path.join(runPath, 'packet.json')));
    assert.ok(fs.existsSync(path.join(runPath, 'remote-checks.txt')));
    assert.ok(fs.existsSync(path.join(runPath, 'stage1-review.md')));
    const stage1Prompt = fs.readFileSync(path.join(runPath, `review-prompt-7-${HEAD.slice(0, 10)}.md`), 'utf8');
    assert.doesNotMatch(stage1Prompt, /const token = "placeholder"/);
    const resultJson = JSON.parse(fs.readFileSync(path.join(runPath, 'result.json'), 'utf8'));
    assert.strictEqual(resultJson.evidence.e1.status, 'verified');
    fs.rmSync(path.join(PROJECT_ROOT, '.loopx', 'cache', 'reviews', `7@${HEAD}.json`), { force: true });
  });

  // ADR-0013 增补决策 2：阶段 2 的任何失败都必须 fail-closed。
  // 修复前这里只有 truncated/stdinRejected 会退出；非 0 与不可解析会被静默忽略，
  // 证据保持 unverified，随后仍以「封顶」正文发布——正是 ADR 禁止的「带空白证据误发」。
  function stage1ThenStage2Fails(sbx, stage2Script) {
    const stage1File = path.join(sbx.dir, 'stage1.json');
    fs.writeFileSync(stage1File, nativeModelOut({ verdict: 'approve', findings: [] }));
    const counterFile = path.join(sbx.dir, 'codex-count');
    createFakeBin(sbx.bin, 'codex', `echo "$0 $*" >> ${JSON.stringify(sbx.logs)}
if [[ ! -t 0 ]]; then cat >> ${JSON.stringify(sbx.logs)}; printf '\\n' >> ${JSON.stringify(sbx.logs)}; fi
n=0
if [[ -f ${JSON.stringify(counterFile)} ]]; then n=$(cat ${JSON.stringify(counterFile)}); fi
n=$((n+1))
echo "$n" > ${JSON.stringify(counterFile)}
if [[ "$n" == "1" ]]; then cat ${JSON.stringify(stage1File)}; exit 0; fi
${stage2Script}
`);
  }

  test('stage2 非 0 退出 → [NOT_VERIFIED] + 退出码 1，且不发布', async () => {
    const sbx = makeSandbox({ verdict: 'approve' });
    stage1ThenStage2Fails(sbx, 'echo "stage2 boom" >&2\nexit 3');
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /\[NOT_VERIFIED\] 阶段 2 拒绝发布/);
    assert.doesNotMatch(fs.readFileSync(sbx.logs, 'utf8'), /pr comment/);
  });

  test('stage2 输出不可解析 → 以 OUTPUT_UNPARSABLE 拒绝发布，不再降级为封顶正文', async () => {
    const sbx = makeSandbox({ verdict: 'approve' });
    stage1ThenStage2Fails(sbx, 'echo "阶段 2 没有 JSON，只有散文"');
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /\[NOT_VERIFIED\] 阶段 2 拒绝发布（OUTPUT_UNPARSABLE）/);
    assert.doesNotMatch(fs.readFileSync(sbx.logs, 'utf8'), /pr comment/);
  });

  test('ghApiWithBackoff PATCH passes separate -X and PATCH tokens (no leading space method)', async () => {
    const src = fs.readFileSync(IMPL_SCRIPT, 'utf8');
    assert.strictEqual(src.includes("'-X', 'PATCH'"), true, 'must pass -X and PATCH as separate args');
    assert.strictEqual(src.includes('`-X PATCH`'), false, 'must not embed space in -X PATCH single arg');
  });

  test('architecture_assessment boundary note is inserted before English verdict line', async () => {
    const sbx = makeSandbox({ verdict: 'approve' });
    const packetFile = path.join(sbx.dir, 'packet.json');
    fs.writeFileSync(packetFile, JSON.stringify({
      schema_version: 'pull_request_review_packet_v0',
      repository: 'o/r',
      reviewer_execution: { status: 'unavailable', reason: 'session_not_bound' },
      agent_response_contract: {
        review_execution_contract: {
          policy_revision: 26,
          evidence_requirements: [
            {
              evidence_id: 'change_proportionality',
              fields: ['architecture_assessment', 'verdict'],
              verdict_values: ['proportionate'],
            },
          ],
        },
      },
      pull_requests: [{
        number: 7,
        head_oid: HEAD,
        headRefOid: HEAD,
        headRefName: 'feature/x',
        title: 't',
        review_action_kind: 'review',
        review_template: {
          schema: 'pr_review_five_block_template_v0',
          sections: [
            { label: '动机', minimum_prose_characters: 5, agent_instruction: 'm' },
            { label: '改动思路', minimum_prose_characters: 5, agent_instruction: 'a' },
            { label: '具体改动', minimum_prose_characters: 5, agent_instruction: 'c' },
            { label: '对主干的风险', minimum_prose_characters: 5, agent_instruction: 'r' },
            { label: '我的整体评价', minimum_prose_characters: 5, agent_instruction: 'v' },
          ],
          output_hint: 'ok',
        },
        review_plan: { required_evidence_ids: ['change_proportionality'], applicability: { behavior_bearing_change: true } },
        evidence_commands: [],
        motivation: '',
      }],
    }));
    const stage1File = path.join(sbx.dir, 'stage1-arch.json');
    const stage2File = path.join(sbx.dir, 'stage2-arch.json');
    fs.writeFileSync(stage1File, nativeModelOut({ verdict: 'approve', findings: [] }));
    fs.writeFileSync(stage2File, '```json\n' + JSON.stringify({
      evidence: {
        change_proportionality: {
          status: 'verified',
          verdict: 'proportionate',
          architecture_assessment: {
            decision: 'retain',
            reason: 'arch boundary reason xyz',
            current_pr_boundary: 'skills/code-review/ only',
            validation_evidence: ['tests/unit/a.test.js', 'tests/unit/b.test.js'],
            mechanisms: [{
              mechanism: 'stdin',
              responsibility: 'provider_io',
              owning_boundary: 'authentic-review.js',
              activation_and_default: 'always',
              failure_and_recovery: 'exit 1',
              placement_basis: 'ADR-0013',
            }],
          },
        },
      },
    }) + '\n```');
    const counterFile = path.join(sbx.dir, 'codex-count-arch');
    createFakeBin(sbx.bin, 'codex', `if [[ ! -t 0 ]]; then cat >/dev/null; fi
n=0
if [[ -f ${JSON.stringify(counterFile)} ]]; then n=$(cat ${JSON.stringify(counterFile)}); fi
n=$((n+1))
echo "$n" > ${JSON.stringify(counterFile)}
if [[ "$n" == "1" ]]; then cat ${JSON.stringify(stage1File)}; else cat ${JSON.stringify(stage2File)}; fi
exit 0
`);
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--packet-file', packetFile]);
    assert.strictEqual(r.code, 0, r.out);
    const cacheFile = path.join(PROJECT_ROOT, '.loopx', 'cache', 'reviews', `7@${HEAD}.json`);
    const resultJson = JSON.parse(fs.readFileSync(cacheFile, 'utf8')).result_payload;
    assert.strictEqual(resultJson.evidence.change_proportionality.status, 'verified');
    assert.strictEqual(
      resultJson.evidence.change_proportionality.architecture_assessment.validation_evidence,
      'tests/unit/a.test.js；tests/unit/b.test.js',
    );
    const boundaryIdx = resultJson.review_body.indexOf('> 当前 PR 边界：skills/code-review/ only');
    const verdictIdx = resultJson.review_body.indexOf('English verdict:');
    assert.ok(boundaryIdx > 0 && verdictIdx > boundaryIdx, 'boundary note must appear before English verdict');
    assert.deepStrictEqual(fs.readdirSync(sbx.tmpDir), [], '成功路径必须清理本次运行临时目录');
    fs.rmSync(cacheFile, { force: true });
  });
});

describe('host truncation fail-closed guard', { concurrency: 6 }, () => {
  test('bracketed bytes-omitted marker exits nonzero, prints NOT_VERIFIED, and does not publish', async () => {
    const pre = fs.mkdtempSync(path.join(os.tmpdir(), 'trunc-marker-'));
    const file = path.join(pre, 'out.json');
    fs.writeFileSync(file, nativeModelOut({ extra: '[... 44229 bytes omitted ...]' }));
    const sbx = makeSandbox({ codexStdoutFile: file });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.out, /\[NOT_VERIFIED\]/);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.doesNotMatch(calls, /pr comment/);
    const runDirs = fs.readdirSync(sbx.tmpDir).filter((d) => d.startsWith('review-pr7-'));
    assert.strictEqual(runDirs.length, 1, 'failed run must keep the sandbox');
    fs.rmSync(pre, { recursive: true, force: true });
  });

  test('quoting a pr.diff truncation literal is not a host truncation', async () => {
    const marker = '[... 44229 bytes omitted ...]';
    const pre = fs.mkdtempSync(path.join(os.tmpdir(), 'trunc-literal-'));
    const file = path.join(pre, 'out.json');
    fs.writeFileSync(file, nativeModelOut({ extra: `fixture quotes ${marker}` }));
    const sbx = makeSandbox({ codexStdoutFile: file, diffText: `+const fixture = "${marker}";\n` });
    createFakeBin(sbx.bin, 'codex', `out=""; p=""\nfor a in "$@"; do [ "\$p" = "-o" ] && out="\$a"; p="\$a"; done\ncat >/dev/null\ncat ${JSON.stringify(file)} > "\$out"\necho ${JSON.stringify(marker)} >&2\nexit 0\n`);
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(fs.readFileSync(sbx.logs, 'utf8'), /pr comment/);
    fs.rmSync(pre, { recursive: true, force: true });
  });

  test('prose that discusses bytes omitted does not trip the guard', async () => {
    const pre = fs.mkdtempSync(path.join(os.tmpdir(), 'trunc-prose-'));
    const file = path.join(pre, 'out.json');
    fs.writeFileSync(file, nativeModelOut({ extra: 'This review discusses the bytes omitted mechanism without a host marker.' }));
    const sbx = makeSandbox({ codexStdoutFile: file });
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE]);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(fs.readFileSync(sbx.logs, 'utf8'), /pr comment/);
    fs.rmSync(pre, { recursive: true, force: true });
  });
});

describe('阶段 2 证据对齐沿用同一 head 锚定（#109 复审 P1 回归）', () => {
  const CASE_ID = 'changed_invariant_positive';
  // 指向本仓一个真实存在且通过的单测：若阶段 2 重建时丢了 headAnchored，
  // 宿主会在 PROJECT_ROOT 上真的跑它并判 passed（即在他版代码上取证）。
  const TEST_PATH = 'tests/unit/review-anchor-head.test.js';

  function scriptedCodex(sbx, files) {
    const counter = path.join(sbx.dir, 'codex-seq');
    createFakeBin(sbx.bin, 'codex', `echo "$0 $*" >> ${JSON.stringify(sbx.logs)}/calls.log
n=0
[[ -f ${JSON.stringify(counter)} ]] && n=$(cat ${JSON.stringify(counter)})
n=$((n+1)); echo "$n" > ${JSON.stringify(counter)}
case "$n" in
  1) cat ${JSON.stringify(files[0])} ;;
  *) cat ${JSON.stringify(files[1] || files[0])} ;;
esac
exit 0
`);
  }

  test('本地不在被审 head + 阶段 2 给出 test_path → 该行仍为 unverified，不在本地实测', async () => {
    const sbx = makeSandbox();
    // 沙箱不是 git 仓库 → localGateAnchor 判 match=false（本地不在被审 head）。

    // 自定义 packet：review_plan 要求 validation_matrix，契约给出该证据的字段表；
    // 默认 sandbox packet 只要求 e1，无法覆盖「阶段 2 重建证据图」这条路径。
    const packetFile = path.join(sbx.dir, 'packet.json');
    fs.writeFileSync(packetFile, JSON.stringify({
      schema_version: 'pull_request_review_packet_v0',
      repository: 'o/r',
      request: { source: 'github_cli' },
      reviewer_execution: { status: 'unavailable', reason: 'session_not_bound' },
      agent_response_contract: {
        review_execution_contract: {
          policy_revision: 26,
          evidence_requirements: [{
            evidence_id: 'validation_matrix',
            items_field: 'items',
            item_fields: ['case_id', 'invariant_or_case', 'command_or_check', 'status', 'result', 'required', 'skip_or_failure_reason'],
          }],
        },
      },
      pull_requests: [{
        number: 771,
        head_oid: HEAD,
        headRefOid: HEAD,
        headRefName: 'feature/x',
        title: 't',
        review_action_kind: 'review',
        review_template: {
          schema: 'pr_review_five_block_template_v0',
          sections: ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价']
            .map((label) => ({ label, minimum_prose_characters: 10, agent_instruction: `${label}约束` })),
          output_hint: 'NATIVE_OUTPUT_HINT_XYZ',
        },
        review_plan: { required_evidence_ids: ['validation_matrix'], applicability: { behavior_bearing_change: true } },
        evidence_commands: ['echo evidence-ok'],
        motivation: 'LoopX extracted motivation text.',
      }],
    }, null, 2));

    const stage1 = path.join(sbx.dir, 'stage1.json');
    const stage2 = path.join(sbx.dir, 'stage2.json');
    fs.writeFileSync(stage1, '```json\n' + JSON.stringify({
      review_body: nativeReviewBody('APPROVE'),
      verdict: 'APPROVE',
      findings: [],
      reviewer: { actor_kind: 'model_agent', declaration_source: 'self_reported', declared_model: 'codex', declared_provider: 'openai' },
      headOid: HEAD,
      evidence: {
        validation_matrix: {
          items: [{ case_id: CASE_ID, invariant_or_case: 'anchor invariant', test_path: [TEST_PATH] }],
        },
      },
    }) + '\n```');
    fs.writeFileSync(stage2, '```json\n' + JSON.stringify({
      evidence: { validation_matrix: { items: [{ case_id: CASE_ID, test_path: [TEST_PATH] }] } },
    }) + '\n```');
    scriptedCodex(sbx, [stage1, stage2]);

    // 成功路径会清理运行临时目录，评审产物（含 result_payload）落在仓库缓存里；
    // 用独立 PR 号避免与其它用例的 pr@head 产物互相覆盖。
    const artifactPath = path.join(PROJECT_ROOT, '.loopx', 'cache', 'reviews', `771@${HEAD.toLowerCase()}.json`);
    try {
      const r = await run(sbx, ['--pr', '771', '--repo', 'o/r', '--feature', FEATURE, '--packet-file', packetFile], { REVIEW_TWO_STAGE_ALIGNMENT: '1' });
      assert.strictEqual(r.code, 0, r.out);

      const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
      const items = artifact.result_payload.evidence.validation_matrix.items;
      const row = items.find((it) => it && it.case_id === CASE_ID);
      assert.ok(row, `应保留 ${CASE_ID} 行: ${JSON.stringify(items)}`);
      assert.strictEqual(row.status, 'unverified', `阶段 2 不得在他版代码上取证: ${JSON.stringify(row)}`);
      assert.strictEqual(row.command_or_check, 'NOT_RUN');
    } finally {
      fs.rmSync(artifactPath, { force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// ADR-0028 决策 1/2/3：worker --job 模式跑完整管线
// 复审 #3 承诺：fake codex 跑到 published；模型阶段崩溃不发布评论。
// ---------------------------------------------------------------------------
describe('ADR-0028 worker --job', () => {
  const jobFile = (sbx) => path.join(sbx.dir, 'review-7@job-handle.json');

  test('完整管线：句柄 published + artifact 指向完成标记 + 唯一一次发布', async () => {
    const sbx = makeSandbox({ verdict: 'request_changes' });
    const handle = jobFile(sbx);
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--job', handle]);
    assert.strictEqual(r.code, 0, r.out);
    const h = JSON.parse(fs.readFileSync(handle, 'utf8'));
    assert.strictEqual(h.schema_version, 'loopx_flow_review_job_v1');
    assert.strictEqual(h.state, 'published');
    assert.strictEqual(h.resumable, false);
    assert.match(h.artifact, /\.loopx\/cache\/reviews\/7@[0-9a-f]+\.json$/);
    assert.strictEqual(fs.existsSync(h.artifact), true, 'artifact 必须指向真实完成标记');
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.strictEqual((calls.match(/\/gh pr comment/g) || []).length, 1, '成功路径只能发布一次');
  });

  test('模型阶段崩溃：句柄 failed + last_error，不发布评论', async () => {
    const sbx = makeSandbox({ codexExit: 2 });
    const handle = jobFile(sbx);
    const r = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--job', handle]);
    assert.notStrictEqual(r.code, 0);
    const h = JSON.parse(fs.readFileSync(handle, 'utf8'));
    assert.strictEqual(h.state, 'failed');
    assert.match(String(h.last_error), /code 1|exit/i);
    const calls = fs.readFileSync(sbx.logs, 'utf8');
    assert.doesNotMatch(calls, /\/gh pr comment/, '崩溃路径不得发布评论');
  });

  test('退避/短路：同 head 已有 v1 缓存时短路也写 published（不被 exit 兜底误判 failed）', async () => {
    const sbx = makeSandbox({ verdict: 'request_changes' });
    const handle = jobFile(sbx);
    const artifact = path.join(PROJECT_ROOT, '.loopx', 'cache', 'reviews', `7@${HEAD}.json`);
    try {
      const first = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--job', handle]);
      assert.strictEqual(first.code, 0, first.out);
      const second = await run(sbx, ['--pr', '7', '--repo', 'o/r', '--feature', FEATURE, '--job', handle], { REVIEW_SHORTCIRCUIT: '1' });
      assert.strictEqual(second.code, 0, second.out);
      assert.match(second.out, /幂等短路|THROTTLE/);
      const h = JSON.parse(fs.readFileSync(handle, 'utf8'));
      assert.strictEqual(h.state, 'published', '短路是成功路径，句柄必须是 published');
    } finally {
      fs.rmSync(artifact, { force: true });
    }
  });
});
