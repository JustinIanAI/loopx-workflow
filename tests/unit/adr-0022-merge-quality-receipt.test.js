'use strict';
/**
 * ADR-0022 验收：`merge_require_quality_receipt` 开关（默认关闭）。
 *
 * 背景：`loopx-flow check` 会生成并核验 change-quality 严格收据，但 `cmd_merge`
 * 一次 `change-quality verify` 都没有——跳过 check 的 PR 可以带着无收据/过期收据
 * 直接合入主干，而 ADR-0011 决策 8 要求「收据缺失/失效/未验证 → 非 0 且不得推进」。
 *
 * 本组用例只锁两件事：
 *   A. 开关缺失或非布尔 true 时，行为与今天逐字节一致（不新增任何 loopx 调用）；
 *   B. 开关为 true 时，verify 的 ok!=true 必须在 `gh pr merge` 之前 fail-closed。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');

const FEATURE = 'gate2';
// PR head 必须等于沙箱真实 HEAD：收据门禁会断言「本地检出 HEAD == PR head」（#113 F1）。
let HEAD = '';
const RISK = { accepted_by: 'owner', accepted_at: '2026-11-12T00:00:00Z' };

function setup(opts = {}) {
  const dir = h.makeSandbox('adr22-');
  const capsule = h.writeCapsule(dir, FEATURE);
  h.writeConfig(dir, 'single_owner', RISK);
  if (opts.flag !== undefined) {
    const p = path.join(dir, 'loopx-workflow.config.json');
    const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
    cfg.merge_require_quality_receipt = opts.flag;
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
  }
  fs.writeFileSync(path.join(dir, 'scripts/setup-branch-protection.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  HEAD = opts.prHead || h.headSha(dir);
  const headRef = opts.headRef || ('feature/' + FEATURE);
  // 远程基线解析是核验的前置（与 check 同口径）：默认沙箱补一个 origin/main，
  // 只有显式 noRemote 的用例才走「解析不出 → fail-closed」路径。
  if (!opts.noRemote) {
    h.addRemote(dir);
    require('node:child_process').execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: dir, stdio: 'ignore' });
  }

  const files = {
    comments: path.join(dir, 'comments.json'),
    readiness: path.join(dir, 'readiness.json'),
    pullReviews: path.join(dir, 'pull-reviews.json'),
    mergeLog: path.join(dir, 'gh-merge.log'),
  };
  fs.writeFileSync(files.comments, releaseComment(opts.commentContractSha || capsule.contractSha));
  fs.writeFileSync(files.readiness, JSON.stringify({ ready: true, blocking_reasons: [] }));
  fs.writeFileSync(files.pullReviews, JSON.stringify([{ state: 'COMMENT', commit_id: HEAD }]));
  fs.writeFileSync(files.mergeLog, '');

  h.mockGh(dir, [
    'if [[ "$1" == "--version" ]]; then echo "gh version 2.62.0 (mock)"; exit 0; fi',
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
    '  args="$*"',
    '  if [[ "$args" == *"reviews,author,reviewDecision,isDraft"* ]]; then echo \'["pr-author","APPROVED","false",[]]\'; exit 0; fi',
    '  if [[ "$args" == *"state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName"* ]]; then echo "OPEN%%APPROVED%' + HEAD + '%' + headRef + '%main"; exit 0; fi',
    '  if [[ "$args" == *"headRefOid,headRefName,isDraft"* ]]; then echo "' + HEAD + '%' + headRef + '%false"; exit 0; fi',
    '  if [[ "$args" == *"isDraft"* ]]; then echo "false"; exit 0; fi',
    '  if [[ "$args" == *"headRefOid"* ]]; then echo "' + HEAD + '"; exit 0; fi',
    '  exit 0',
    'fi',
    'if [[ "$1" == "pr" && "$2" == "merge" ]]; then echo "merged $*" >> "' + files.mergeLog + '"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/issues/"* && "$2" == *"/comments"* ]]; then cat "' + files.comments + '"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/pulls/"* && "$2" == *"/reviews"* ]]; then cat "' + files.pullReviews + '"; exit 0; fi',
    'exit 0',
  ].join('\n'));

  const verifyOk = opts.verifyOk === true;
  h.mockLoopx(dir, [
    'if [[ "$*" == *"check-merge-readiness"* ]]; then cat "' + files.readiness + '"; exit 0; fi',
    'if [[ "$*" == *"change-quality verify"* ]]; then',
    verifyOk ? '  echo \'{"schema_version":"change_quality_receipt_verification_v2","ok":true,"receipt":{"id":"cq_1"}}\'; exit 0;' : '  echo \'{"schema_version":"change_quality_receipt_verification_v2","ok":false,"errors":["receipt_missing"]}\'; exit 1;',
    'fi',
    'exit 0',
  ].join('\n'));

  return { dir, files, contractSha: capsule.contractSha };
}

function releaseComment(contractSha) {
  const body = '<!-- loopx-flow:release-authorization:1@' + HEAD + ' -->\n' +
    'gate=2;mode=single_owner;head=' + HEAD + ';contract_sha=' + contractSha + ';principal=owner;approved_at=2026-11-12T00:00:00Z;risk_acceptance=owner@2026-11-12T00:00:00Z';
  return JSON.stringify([{ body, user: { login: 'owner' } }]);
}

function loopxCalls(dir) {
  const p = path.join(dir, 'loopx-calls.log');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

function merge(dir) {
  return h.run(dir, ['merge', '1', FEATURE], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
}

test('开关缺失（默认关闭）→ 不调用 change-quality verify，merge 照常通过', () => {
  const { dir, files } = setup();
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(files.mergeLog, 'utf8'), /merged/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/);
  } finally { h.cleanup(dir); }
});

test('开关为字符串 "true" → 视为关闭（配置歧义不得点亮交付门禁），且必须告警类型不符', () => {
  const { dir, files } = setup({ flag: 'true' });
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(files.mergeLog, 'utf8'), /merged/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/);
    // 静默忽略会让写错类型的配置看起来已启用：必须显式提示仍按关闭处理。
    assert.match(r.stderr, /merge_require_quality_receipt.*不是布尔值.*按关闭处理/);
  } finally { h.cleanup(dir); }
});

test('开关开启 + verify ok=false → 在 gh pr merge 之前 fail-closed', () => {
  const { dir, files } = setup({ flag: true, verifyOk: false });
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /ADR-0022/);
    assert.match(r.stderr + r.stdout, /change-quality 严格收据核验未通过/);
    assert.match(loopxCalls(dir), /change-quality verify/);
    assert.strictEqual(fs.readFileSync(files.mergeLog, 'utf8'), '', '不得调用 gh pr merge');
  } finally { h.cleanup(dir); }
});

test('开关开启 + verify ok=true → 通过闸门并继续合入', () => {
  const { dir, files } = setup({ flag: true, verifyOk: true });
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /change-quality 严格收据核验通过/);
    assert.match(fs.readFileSync(files.mergeLog, 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

// #113 复审 F1：收据必须绑定被合入的 head——本地检出漂移时不得假装核验了 PR head。
test('开关开启 + 本地检出 HEAD 与 PR head 不一致 → fail-closed，不调用 verify', () => {
  const { dir, files } = setup({ flag: true, verifyOk: true, prHead: 'd'.repeat(40) });
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /本地检出 HEAD .* 与 PR head .* 不一致/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/, '头部漂移时不得拿本机收据冒充该 head 的收据');
    assert.strictEqual(fs.readFileSync(files.mergeLog, 'utf8'), '', '不得调用 gh pr merge');
  } finally { h.cleanup(dir); }
});

// #113 复审 F2：无 feature 胶囊的 PR 按 ADR-0022 D3 跳过，并打印可审计说明（不阻断 issue 车道）。
test('开关开启 + 无 feature（issue/文档车道）→ 跳过核验并打印审计说明，合入继续', () => {
  // 无 capsule 时 feature 推导为「空」：head 不是 feature/*，PR body 也没有 goal_id。
  const { dir, files } = setup({ flag: true, verifyOk: false, headRef: 'fix/issue-1', commentContractSha: 'none' });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /未识别 feature 身份.*按 ADR-0022 D3 不适用，跳过收据核验/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/, '跳过时不得调用 verify');
    assert.match(fs.readFileSync(files.mergeLog, 'utf8'), /merged/);
    // #113 复审 P3：跳过必须落可追溯审计记录，而不只是终端提示。
    const audit = fs.readFileSync(path.join(dir, '.loopx/audit/merge-quality-receipt.log'), 'utf8');
    assert.match(audit, /event=skip reason=no_feature_identity/, audit);
    assert.match(audit, new RegExp('pr=1 head=' + HEAD), audit);
  } finally { h.cleanup(dir); }
});

// #113 复审 F3：merge 与 check 必须用同一个 base ref 口径（origin/* 而非 gh 的短名 main）。
test('开关开启 + 存在远程基线 → verify 的 --base-ref 使用与 check 同源的 origin/* ', () => {
  const { dir } = setup({ flag: true, verifyOk: true });
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const calls = loopxCalls(dir);
    assert.match(calls, /change-quality verify[^\n]*--base-ref origin\/main/, '必须复用 resolve_change_quality_base_ref');
    assert.doesNotMatch(calls, /change-quality verify[^\n]*--base-ref main\b/, '不得使用 gh 的短名 main');
  } finally { h.cleanup(dir); }
});

// #113 复审 F3 补充：解析不出远程基线时必须 fail-closed，不得回退 gh 的短名 main。
test('开关开启 + 无远程基线 → fail-closed，不回退 base-ref main', () => {
  const { dir, files } = setup({ flag: true, verifyOk: true, noRemote: true });
  try {
    const r = merge(dir);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /无法解析远程默认基线/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/, '基线解析失败时不得拿短名 main 去核验');
    assert.strictEqual(fs.readFileSync(files.mergeLog, 'utf8'), '', '不得调用 gh pr merge');
  } finally { h.cleanup(dir); }
});

// #113 复审 P1：适用性不得由分支名前缀的解析结果决定——本仓库同时使用 feat/*；
// feat/<胶囊> 分支必须真正核验，而不是静默跳过。
test('开关开启 + feat/<胶囊> 分支（无 goal_id）→ 仍必须核验收据并 fail-closed', () => {
  // 无胶囊车道：Gate2 评论按 contract_sha=none 绑定，收据门禁才有机会按 feat/ 身份判定。
  const { dir, files } = setup({ flag: true, verifyOk: false, headRef: 'feat/' + FEATURE, commentContractSha: 'none' });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(loopxCalls(dir), /change-quality verify/, 'feat/<胶囊> 不得被当成无胶囊车道');
    assert.strictEqual(fs.readFileSync(files.mergeLog, 'utf8'), '', '核验未通过不得合入');
    // 分支名派生的 goal 是命名猜测：失败诊断必须说明来源并给出显式指定路径，
    // 不能只让操作者为可能不存在的 Goal 开资格（#113 复审 P3）。
    assert.match(r.stderr, /由 feat\/<name> 分支名派生/);
    assert.match(r.stderr, /merge <pr> <feature>.*显式指定/);
  } finally { h.cleanup(dir); }
});

// #113 复审 P2：跳过判定必须先于基线解析，否则无 origin 的克隆里 issue 车道被非 0 阻断。
test('开关开启 + 无 feature + 无远程基线 → 跳过而不是 fail-closed', () => {
  const { dir, files } = setup({ flag: true, verifyOk: false, headRef: 'fix/issue-1', commentContractSha: 'none', noRemote: true });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr + r.stdout, /无法解析远程默认基线/, '跳过路径不得解析/阻断基线');
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/);
    assert.match(fs.readFileSync(files.mergeLog, 'utf8'), /merged/);
  } finally { h.cleanup(dir); }
});

// #113 复审 P1：开关默认关闭时，feat/<slug>（无胶囊）必须与今日完全一致——
// feat/* 只作为收据门禁内部的 identity 来源，不得改变 Gate2 契约绑定路径。
test('开关关闭 + feat/<无胶囊> → 行为与今日一致，照常合入', () => {
  const { dir, files } = setup({ headRef: 'feat/no-such-capsule', commentContractSha: 'none' });
  try {
    const r = h.run(dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(fs.readFileSync(files.mergeLog, 'utf8'), /merged/);
    assert.doesNotMatch(loopxCalls(dir), /change-quality verify/);
  } finally { h.cleanup(dir); }
});
