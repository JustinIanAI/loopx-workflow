'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { createFakeBin } = require('./helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
// P2 Round 3: `review` requires the local HEAD to equal the PR `headRefOid`,
// so this mock reports the real repo HEAD.
const PROJECT_HEAD = execFileSync('git', ['-C', PROJECT_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const SCRIPT = path.join(PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js');
const FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const {
  reviewAgentArgs, resolveReviewRuntimeSelection, declaredModelFamily,
  resolveReviewerDeclaration, isolatedGateEnv, finalizeReviewBody,
} = require(SCRIPT);

const runDir = { dir: '/sandbox/review-pr67' };
const out = '/sandbox/review-pr67/out.txt';
const codexBase = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-C', runDir.dir];
const claudeBase = ['-p', '--tools', 'Read', '--permission-mode', 'dontAsk', '--add-dir', runDir.dir];

test('default-off keeps the historical codex and claude argv', () => {
  const off = { env: {} };
  assert.deepStrictEqual(reviewAgentArgs('codex', runDir, out, off), [...codexBase, '-o', out, '-']);
  assert.deepStrictEqual(reviewAgentArgs('claude', runDir, null, off), claudeBase);
});

test('codex and claude map model and reasoning effort, CLI outranks env', () => {
  assert.deepStrictEqual(reviewAgentArgs('codex', runDir, out, {
    model: 'agy-cli/gemini-3.8-flash', reasoningEffort: 'high',
    env: { REVIEW_MODEL: 'from-env', REVIEW_REASONING_EFFORT: 'low' },
  }), [...codexBase, '-m', 'agy-cli/gemini-3.8-flash', '-c', 'model_reasoning_effort=high', '-o', out, '-']);
  assert.deepStrictEqual(reviewAgentArgs('claude', runDir, null, {
    env: { REVIEW_MODEL: 'provider:openai/gpt-4o', REVIEW_REASONING_EFFORT: 'max' },
  }), [...claudeBase, '--model', 'provider:openai/gpt-4o', '--effort', 'max']);
  assert.deepStrictEqual(resolveReviewRuntimeSelection({
    model: 'from-cli', env: { REVIEW_MODEL: 'from-env', REVIEW_REASONING_EFFORT: 'low' },
  }), { model: 'from-cli', reasoningEffort: 'low' });
});

test('empty, control-character, and illegal effort values fail closed', () => {
  for (const selection of [
    { model: '', env: {} },
    { model: 'bad\nid', env: {} },
    { model: 'has space', env: {} },
    { reasoningEffort: 'turbo', env: {} },
  ]) {
    assert.throws(() => reviewAgentArgs('codex', runDir, null, selection), /FAIL-CLOSED/);
  }
  assert.throws(() => resolveReviewRuntimeSelection({ env: { REVIEW_REASONING_EFFORT: '' } }), /FAIL-CLOSED/);
  assert.throws(() => resolveReviewRuntimeSelection({ env: { REVIEW_MODEL: 'ok\r' } }), /FAIL-CLOSED/);
});

test('declared_model strips router, gateway, and endpoint prefixes and stays self_reported', () => {
  const samples = {
    'agy-cli/gemini-3.8-flash': 'gemini-3.8-flash',
    'auto/gpt-5.4': 'gpt-5.4',
    'magpie/claude-sonnet': 'claude-sonnet',
    'provider:openai/gpt-4o': 'gpt-4o',
    'https://gateway.example/v1/models/gemini-2.5-pro': 'gemini-2.5-pro',
    'gpt-5.4@2026-01-01': 'gpt-5.4',
    'gemini-3.8-flash-high': 'gemini-3.8-flash-high',
  };
  for (const [raw, family] of Object.entries(samples)) {
    assert.strictEqual(declaredModelFamily(raw), family);
  }
  const selfReported = resolveReviewerDeclaration(
    { reviewer_execution: { status: 'unavailable' } },
    { reviewer: { declared_model: 'agy-cli/gemini-3.8-flash', declared_provider: 'google', declaration_source: 'runtime_reported' } },
    'codex', null, 'agy-cli/gemini-3.8-flash',
  );
  assert.strictEqual(selfReported.declaration_source, 'self_reported');
  assert.strictEqual(selfReported.declared_model, 'gemini-3.8-flash');
  assert.doesNotMatch(selfReported.declared_model, /[\/:@]/);
  const runtime = resolveReviewerDeclaration(
    { reviewer_execution: { status: 'runtime_reported', model: 'magpie/gpt-5', provider: 'openai', reasoning_effort: 'high', observation_id: 'obs-1' } },
    null, 'codex', null, null,
  );
  assert.strictEqual(runtime.declaration_source, 'runtime_reported');
  assert.strictEqual(runtime.declared_model, 'gpt-5');
  assert.strictEqual(runtime.declared_reasoning_effort, 'high');
});

function hostLoopxPython() {
  const bin = process.env.LOOPX_BIN || 'loopx';
  const ver = spawnSync(bin, ['--version'], { encoding: 'utf8', env: { ...process.env, LOOPX_USAGE_PING: '0' } });
  if (ver.status !== 0 || !/^loopx\s+2\.[34]\.\d+/.test(`${ver.stdout}${ver.stderr}`)) return '';
  const script = (bin.includes('/') ? [bin] : (process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, bin))).find(file => {
    try { return fs.statSync(file).isFile(); } catch (_) { return false; }
  });
  if (!script) return '';
  let py = '';
  try {
    const parts = fs.readFileSync(script, 'utf8').split('\n', 1)[0].replace(/^#!/, '').trim().split(/\s+/);
    py = path.basename(parts[0] || '') === 'env' ? parts.find((arg, i) => i > 0 && !arg.startsWith('-')) : parts[0];
    if (py && !path.isAbsolute(py)) py = path.join(path.dirname(script), py);
  } catch (_) { return ''; }
  return py && spawnSync(py, ['-c', 'from loopx.capabilities.pr_review_queue.result_check import _reviewer_errors'], { encoding: 'utf8' }).status === 0 ? py : '';
}

// CI-runnable pin of the 2.4 Reviewer line contract: this must not depend on a
// host loopx install (the loopx-dependent test below skips on minimal CI, which
// is why the legacy-key regression could have shipped unexercised — review P2).
test('Reviewer line carries only model/provider/source/reasoning_effort and keeps head out of it', () => {
  const head = 'b'.repeat(40);
  const body = finalizeReviewBody([
    '## 动机', 'x', '## 改动思路', 'x', '## 具体改动', 'x', '## 对主干的风险', 'x', '## 我的整体评价', 'x',
    'Reviewer: model_agent · model=legacy · declaration=self_reported · head=deadbeef',
  ].join('\n'), {
    headOid: head,
    verdict: 'REQUEST_CHANGES',
    reviewer: { declared_model: 'gpt-5.4-codex', declared_provider: 'openai', declaration_source: 'runtime_reported', declared_reasoning_effort: 'high' },
    motivation: '',
    authorOwned: false,
    problemContext: null,
  });
  const reviewerLines = body.split('\n').filter((line) => /^Reviewer\s*:/i.test(line.trim()));
  assert.strictEqual(reviewerLines.length, 1, 'exactly one Reviewer line must be published');
  const keys = [...reviewerLines[0].matchAll(/([A-Za-z_]+)=/g)].map((m) => m[1]);
  assert.deepStrictEqual(keys.sort(), ['model', 'provider', 'reasoning_effort', 'source']);
  assert.doesNotMatch(reviewerLines[0], /(?:^|\s)(?:declaration|head|effort)=/);
  assert.match(body, new RegExp(`^Reviewed head: ${head}$`, 'm'));

  // A body that already mentions the oid inline still gets the labeled line (review P3).
  const inline = finalizeReviewBody(`## 动机\n审查 ${head}\n## 改动思路\nx\n## 具体改动\nx\n## 对主干的风险\nx\n## 我的整体评价\nx`, {
    headOid: head,
    verdict: 'APPROVE',
    reviewer: { declared_model: 'codex', declared_provider: 'openai', declaration_source: 'self_reported' },
    motivation: '',
    authorOwned: false,
    problemContext: null,
  });
  assert.match(inline, new RegExp(`^Reviewed head: ${head}$`, 'm'), 'the labeled line must exist even when the oid appears inline');
});

test('sanitized family and finalizeReviewBody pass loopx 2.3/2.4 reviewer declaration; raw router id and legacy keys do not', (t) => {
  const py = hostLoopxPython();
  if (!py) return t.skip('host loopx 2.3/2.4 Python interpreter not available (set LOOPX_BIN or PATH)');
  const family = declaredModelFamily('agy-cli/gemini-3.8-flash');
  const probe = spawnSync(py, ['-c', `
import inspect
from loopx.capabilities.pr_review_queue.result_check import _reviewer_errors
family, raw = ${JSON.stringify(family)}, "agy-cli/gemini-3.8-flash"
def packet(model, source="self_reported", effort=None):
    d = {"actor_kind":"model_agent","declaration_source":source,"declared_model":model,"declared_provider":"google"}
    if effort:
        d["declared_reasoning_effort"] = effort
    return d
ok_self = _reviewer_errors(packet(family), f"Reviewer: model_agent · model={family} · provider=google · source=self_reported\\nReviewed head: abc\\n")
rt_kwargs = {"execution_present": True, "runtime_reported": True} if "runtime_reported" in inspect.signature(_reviewer_errors).parameters else {}
ok_rt = _reviewer_errors(packet(family, "runtime_reported", "high"), f"Reviewer: model_agent · model={family} · provider=google · source=runtime_reported · reasoning_effort=high\\nReviewed head: abc\\n", **rt_kwargs)
bad_raw = _reviewer_errors(packet(raw), "Reviewer: model_agent · model=agy-cli/gemini-3.8-flash · provider=google · source=self_reported\\n")
bad_legacy = _reviewer_errors(packet(family), f"Reviewer: model_agent · model={family} · provider=google · declaration=self_reported · head=abc\\n")
print("OK_SELF" if ok_self == [] else "UNEXPECTED_SELF " + ",".join(ok_self))
print("OK_RT" if ok_rt == [] else "UNEXPECTED_RT " + ",".join(ok_rt))
print("BAD_RAW" if any("not_a_product_family_name" in item or "body_line" in item for item in bad_raw) else "MISSING_RAW " + ",".join(bad_raw))
# In LoopX 2.4+, legacy declaration=/head= keys must be rejected by parse_model_reviewer_line
if "runtime_reported" in inspect.signature(_reviewer_errors).parameters:
    print("BAD_LEGACY" if any("body_line_disagrees_with_declaration" in item for item in bad_legacy) else "MISSING_LEGACY " + ",".join(bad_legacy))
else:
    print("BAD_LEGACY_NA_23")
`], { encoding: 'utf8' });
  assert.strictEqual(probe.status, 0, probe.stderr || probe.stdout);
  assert.match(probe.stdout, /^OK_SELF\nOK_RT\nBAD_RAW\n(BAD_LEGACY|BAD_LEGACY_NA_23)\n/);
});

test('isolatedGateEnv removes REVIEW_MODEL and REVIEW_REASONING_EFFORT', () => {
  const clean = isolatedGateEnv({
    PATH: '/usr/bin', REVIEW_MODEL: 'agy-cli/gemini-3.8-flash',
    REVIEW_REASONING_EFFORT: 'high', REVIEW_SHORTCIRCUIT: '1', KEEP: 'yes',
  });
  assert.strictEqual(clean.REVIEW_MODEL, undefined);
  assert.strictEqual(clean.REVIEW_REASONING_EFFORT, undefined);
  assert.strictEqual(clean.REVIEW_SHORTCIRCUIT, undefined);
  assert.strictEqual(clean.PATH, '/usr/bin');
  assert.strictEqual(clean.KEEP, 'yes');
});

test('authentic-review --help and illegal CLI values fail closed before any review', () => {
  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.strictEqual(help.status, 0, help.stderr);
  for (const needle of ['--model', '--reasoning-effort', 'REVIEW_MODEL']) assert.match(help.stdout, new RegExp(needle));
  const bad = spawnSync(process.execPath, [SCRIPT, '--pr', '1', '--repo', 'o/r', '--reasoning-effort', 'turbo'], { encoding: 'utf8' });
  const empty = spawnSync(process.execPath, [SCRIPT, '--model'], { encoding: 'utf8' });
  const eqBad = ['--reasoning-effort=turbo', '--model=', '--agent-bin='].map((flag) => spawnSync(process.execPath, [SCRIPT, flag], { encoding: 'utf8' }));
  const cliBeatsEnv = spawnSync(process.execPath, [SCRIPT, '--reasoning-effort', 'nope'], {
    encoding: 'utf8', env: { ...process.env, REVIEW_REASONING_EFFORT: 'low' },
  });
  for (const result of [bad, empty, ...eqBad]) {
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, /FAIL-CLOSED/);
  }
  assert.notStrictEqual(cliBeatsEnv.status, 0);
  assert.match(cliBeatsEnv.stderr, /非法值/);
});

test('loopx-flow review help, fail-closed, and flag forwarding', async () => {
  const help = spawnSync(process.execPath, [FLOW, 'review', '--help'], { encoding: 'utf8' });
  assert.strictEqual(help.status, 0, help.stderr);
  for (const needle of ['--model <id>', '--reasoning-effort <level>', 'model_reasoning_effort', 'default-off']) {
    assert.match(help.stdout, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  const cases = [
    [['review', '12', '--reasoning-effort', 'turbo'], /FAIL-CLOSED/],
    [['review', '12', '--model', ''], /FAIL-CLOSED/],
    [['review', '12', '--model', 'bad\nid'], /控制字符/],
    [['review', '12', '--reasoning-effort=turbo'], /FAIL-CLOSED/],
    [['review', '12', '--model='], /FAIL-CLOSED/],
    [['review', '12', '--agent-bin='], /FAIL-CLOSED/],
  ];
  for (const [argv, pattern] of cases) {
    const result = spawnSync(process.execPath, [FLOW, ...argv], { encoding: 'utf8' });
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-flow-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['-C', repoDir, 'init', '-b', 'feature/x'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'commit', '--allow-empty', '-m', 'init'], { stdio: 'ignore' });
  const repoHead = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  createFakeBin(binDir, 'gh', `case "$*" in
  *"repo view"*) echo "owner/repo" ;;
  *"pr view"*)
    if [[ "$*" == *"state,mergedAt"* ]]; then echo "OPEN%%%${repoHead}%feature/x%main" ;
    elif [[ "$*" == *"reviews,author"* ]]; then echo '["author","","false",[]]' ;
    elif [[ "$*" == *"headRefOid"* ]]; then echo "${repoHead}" ;
    elif [[ "$*" == *"headRefName"* ]]; then echo "feature/x" ;
    elif [[ "$*" == *"isDraft"* ]]; then echo "false" ;
    else echo "" ;
    fi ;;
  *) echo "" ;;
esac
exit 0`);
  const { HELP_PRELUDE } = require('./helpers/capability-stub');
  createFakeBin(binDir, 'loopx', `${HELP_PRELUDE}\nexit 0`);
  const { FlowContext } = require('../../lib/workflows/runtime');
  const { cmdReview } = require('../../lib/workflows/review');
  const registryPath = path.join(dir, 'registry.json');
  fs.writeFileSync(registryPath, JSON.stringify({
    schema_version: '0.1',
    goals: [{ id: 'x-goal', display_name: 'Review Model Goal', status: 'active', repo: repoDir }],
  }));
  let capturedArgs = null;
  const ctx = new FlowContext({
    cwd: repoDir,
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, LOOPX_TMP_DIR: dir, LOOPX_REGISTRY: registryPath, REVIEW_MODEL: 'env-model' },
    stdout: () => {},
    stderr: () => {},
  });
  ctx.runAuthenticReview = (args) => {
    capturedArgs = args;
    return 0;
  };
  try {
    const rc = await cmdReview(ctx, [
      '12', '--goal-id', 'x-goal', '--model=agy-cli/gemini-3.8-flash', '--reasoning-effort=high', '--agent-bin=claude',
      // L1 admission is fail-closed now; this test only exercises flag forwarding.
      '--allow-unverified-gates',
    ]);
    assert.strictEqual(rc, 0);
    assert.ok(Array.isArray(capturedArgs), 'expected runAuthenticReview to be called');
    const args = capturedArgs.join(' ');
    assert.match(args, /--model agy-cli\/gemini-3\.8-flash/);
    assert.match(args, /--reasoning-effort high/);
    assert.match(args, /--agent-bin claude/);
    assert.doesNotMatch(args, /env-model/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('本地参数非法必须先于能力探针失败（CI 无 loopx 也返回参数诊断）', () => {
  // 复现默认 CI 环境：PATH 里没有 loopx。若 dispatch 能力门抢在参数校验之前，
  // `--model` 的控制字符诊断会被能力探针的 UNKNOWN 诊断卡掩盖（review #73 P0）。
  const noLoopxPath = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter);
  const cases = [
    [['review', '12', '--model', 'bad\nid'], /控制字符/],
    [['review', '12', '--reasoning-effort', 'turbo'], /非法值/],
    [['review', '12', '--agent-bin='], /FAIL-CLOSED/],
    // 末位缺值：必须给出「为空」诊断，而不是被 set -e 的 `shift 2` 静默吃掉。
    [['review', '12', '--model'], /--model 为空/],
    [['review', '12', '--reasoning-effort'], /--reasoning-effort 为空/],
    [['review', '12', '--agent-bin'], /--agent-bin 需要 codex 或 claude/],
    // flag 前置不得被当成 PR 编号。
    [['review', '--model', 'gpt'], /请指定 PR 编号/],
    // --agent-bin 与 --model 同口径拒绝控制字符。
    [['review', '12', '--agent-bin', 'codex\n--yolo'], /--agent-bin 含换行/],
  ];
  for (const [argv, pattern] of cases) {
    const result = spawnSync(process.execPath, [FLOW, ...argv], {
      encoding: 'utf8',
      env: { ...process.env, PATH: noLoopxPath },
    });
    assert.notStrictEqual(result.status, 0, `${argv.join(' ')} 必须非 0`);
    assert.match(result.stderr, pattern, `${argv.join(' ')} 应先给出本地参数诊断`);
    assert.doesNotMatch(result.stderr, /升级契约差异诊断卡/, `${argv.join(' ')} 不得被能力探针抢先阻断`);
  }
});

test('#70 isolatedGateEnv normalizes C.UTF-8 locale on darwin only', () => {
  const base = { LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8', LC_CTYPE: 'C.UTF-8', KEEP: 'x' };
  const mac = isolatedGateEnv(base, { platform: 'darwin' });
  assert.strictEqual(mac.LC_ALL, 'en_US.UTF-8');
  assert.strictEqual(mac.LANG, 'en_US.UTF-8');
  assert.strictEqual(mac.LC_CTYPE, 'en_US.UTF-8');
  assert.strictEqual(mac.KEEP, 'x');
  assert.strictEqual(base.LC_ALL, 'C.UTF-8');
  const linux = isolatedGateEnv(base, { platform: 'linux' });
  assert.strictEqual(linux.LC_ALL, 'C.UTF-8');
  const other = isolatedGateEnv({ LC_ALL: 'zh_CN.UTF-8' }, { platform: 'darwin' });
  assert.strictEqual(other.LC_ALL, 'zh_CN.UTF-8');
});
