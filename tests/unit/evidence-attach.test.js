'use strict';
/* ADR-0036 Slice 3 TR-6 / AC-8 / AC-9: evidence attach unit matrix (fake native CLI). */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers/m0-sandbox');

const STUB = path.join(__dirname, 'helpers', 'authority-stub.js');
const FEATURE = 'demo-evidence';
const GOAL = `${FEATURE}-goal`;

function setup(opts = {}) {
  const dir = h.makeSandbox('m3-evidence-');
  const head = h.headSha(dir).toLowerCase();
  const contract = [
    `# Contract: ${FEATURE}`, '',
    '- **Contract-Status**: FROZEN & APPROVED',
    `- **LoopX Goal**: \`${GOAL}\``,
    '- **AC**: AC-1', `- **Scope**: ${FEATURE}`,
    '- **Verification Plan**: npm test', '- **引用**: REQ-EVIDENCE-1', '',
  ].join('\n');
  const contractPath = h.write(dir, `specs/features/${FEATURE}/04-contract.md`, contract);
  const contractSha = h.sha256(fs.readFileSync(contractPath, 'utf8'));
  h.write(dir, `specs/features/${FEATURE}/00-prd.md`, '# PRD\n\n- REQ-EVIDENCE-1\n');
  h.write(dir, `specs/features/${FEATURE}/02-design.md`, '# Design\n\nNative projection.\n');
  const evidencePath = h.write(dir, `specs/features/${FEATURE}/05-evidence.md`, `# Evidence\n\n- **Head**: ${head}\n`);
  const evidenceSha = h.sha256(fs.readFileSync(evidencePath, 'utf8'));
  h.registryWithGoal(dir, GOAL, contractSha);

  const receiptFile = path.join(dir, '.loopx/state/gate-results.json');
  const writeReceipt = (receiptHead, gateStatus = 'passed') => {
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    fs.writeFileSync(receiptFile, JSON.stringify({
      schema_version: 'loopx_flow_gate_results_v0',
      head: receiptHead,
      tree_oid: '0'.repeat(40),
      gates: ['typecheck', 'lint', 'build', 'test'].map((name) => ({
        name, status: gateStatus, exit_code: gateStatus === 'passed' ? 0 : 1,
      })),
    }, null, 2));
  };
  writeReceipt(head);

  const prFile = path.join(dir, 'pr-snapshot.json');
  const writePr = ({ number = 101, state = 'OPEN', head: prHead = head } = {}) => {
    fs.writeFileSync(prFile, JSON.stringify({
      number, state, isDraft: false,
      url: `https://example.test/acme/${FEATURE}/pull/${number}`,
      headRefOid: prHead, headRefName: h.currentBranch(dir), baseRefName: 'main',
    }));
  };
  writePr({});
  h.mockGh(dir, `if [[ "$1" == "pr" && "$2" == "list" ]]; then echo "101"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then cat ${JSON.stringify(prFile)}; exit 0; fi
exit 0`);

  const reviewDir = path.join(dir, '.loopx/cache/reviews');
  const writeReview = (prNo, reviewHead, verdict = 'APPROVE') => {
    fs.mkdirSync(reviewDir, { recursive: true });
    fs.writeFileSync(path.join(reviewDir, `${prNo}@${String(reviewHead).toLowerCase()}.json`), JSON.stringify({
      schema_version: 'loopx_flow_review_cache_v1',
      pr: Number(prNo), head_oid: String(reviewHead).toLowerCase(),
      reviewed_at: '2026-01-01T00:00:00Z', verdict,
      native_check: { ok: true },
      result_payload: { verdict },
    }, null, 2));
  };
  if (opts.includeReview !== false) writeReview(101, head, 'APPROVE');

  const statePath = path.join(dir, 'auth-state.json');
  fs.writeFileSync(statePath, JSON.stringify({ sources: [], writes: [], calls: [] }, null, 2));
  h.mockLoopx(dir, `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(STUB)} "$@"`);
  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const runAttach = (extra = [], envExtra = {}) => h.run(
    dir, ['evidence', 'attach', FEATURE, ...extra], { FAKE_AUTH_STATE: statePath, ...envExtra },
  );
  return {
    dir, head, contractPath, contractSha, evidencePath, evidenceSha, statePath, prFile,
    writeReceipt, writePr, writeReview, readState, runAttach,
  };
}

test('AC-8: 参数校验 fail-closed 退出 2 且零写入', () => {
  const fx = setup();
  try {
    for (const args of [['--execute', '--dry-run'], ['--pr', 'abc'], ['--bogus']]) {
      const r = fx.runAttach(args);
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.equal(fx.readState().sources.length, 0);
    }
    const unknownSub = h.run(fx.dir, ['evidence', 'unknown'], { FAKE_AUTH_STATE: fx.statePath });
    assert.notEqual(unknownSub.status, 0);
  } finally { h.cleanup(fx.dir); }
});

test('AC-8: 默认 dry-run 零写入，六类 artifact 映射与脱敏输出', () => {
  const fx = setup();
  try {
    const regPath = path.join(fx.dir, '.loopx/registry.json');
    const regBefore = h.sha256(fs.readFileSync(regPath));
    const r = fx.runAttach([]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.schema_version, 'loopx_flow_evidence_attach_v1');
    assert.equal(out.dry_run, true);
    assert.equal(out.executed, false);
    assert.equal(out.planned_changes, 6);
    assert.equal(out.artifacts.length, 6);
    const state = fx.readState();
    assert.equal(state.sources.length, 0, 'dry-run 不得写 source');
    assert.equal(state.writes.length, 0, 'dry-run 不得发生真实写调用');
    assert.equal(h.sha256(fs.readFileSync(regPath)), regBefore, 'dry-run registry 字节不变');
    const ids = out.artifacts.map((a) => a.source_id).sort();
    const head12 = fx.head.slice(0, 12);
    assert.deepEqual(ids, [
      `wf.${FEATURE}.contract`, `wf.${FEATURE}.design`,
      `wf.${FEATURE}.evidence.full`, `wf.${FEATURE}.pr.101`,
      `wf.${FEATURE}.prd`, `wf.${FEATURE}.review.101.${head12}`,
    ].sort());
    const byId = Object.fromEntries(out.artifacts.map((a) => [a.source_id, a]));
    for (const a of out.artifacts) {
      assert.match(a.source_id, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/, '原生 source-id 必须满足 LoopX 2.4.4 字符集正则');
    }
    assert.deepEqual(
      out.artifacts.map((a) => [a.source_id, a.logical_source_id]).sort(),
      [
        [`wf.${FEATURE}.contract`, `wf:${FEATURE}:contract`],
        [`wf.${FEATURE}.design`, `wf:${FEATURE}:design`],
        [`wf.${FEATURE}.evidence.full`, `wf:${FEATURE}:evidence:full`],
        [`wf.${FEATURE}.pr.101`, `wf:${FEATURE}:pr:101`],
        [`wf.${FEATURE}.prd`, `wf:${FEATURE}:prd`],
        [`wf.${FEATURE}.review.101.${head12}`, `wf:${FEATURE}:review:101:${head12}`],
      ].sort(),
      '命令 JSON 的 logical_source_id 必须与点号原生 ID 单向确定性对应',
    );
    assert.equal(byId[`wf.${FEATURE}.prd`].logical_source_id, `wf:${FEATURE}:prd`);
    assert.equal(byId[`wf.${FEATURE}.prd`].role, 'workflow_prd');
    assert.equal(byId[`wf.${FEATURE}.design`].role, 'workflow_design');
    assert.equal(byId[`wf.${FEATURE}.contract`].role, 'workflow_contract');
    assert.equal(byId[`wf.${FEATURE}.contract`].revision, fx.contractSha);
    assert.equal(byId[`wf.${FEATURE}.evidence.full`].role, 'workflow_evidence');
    assert.equal(byId[`wf.${FEATURE}.evidence.full`].revision, `${fx.head}:${fx.evidenceSha}`);
    assert.equal(byId[`wf.${FEATURE}.evidence.full`].gate_status, 'gates_passed');
    assert.equal(byId[`wf.${FEATURE}.pr.101`].source_kind, 'github_pr');
    assert.equal(byId[`wf.${FEATURE}.pr.101`].role, 'change_request');
    assert.equal(byId[`wf.${FEATURE}.pr.101`].revision, fx.head);
    assert.equal(byId[`wf.${FEATURE}.review.101.${head12}`].source_kind, 'review');
    assert.equal(byId[`wf.${FEATURE}.review.101.${head12}`].role, 'review_verdict');
    assert.equal(byId[`wf.${FEATURE}.review.101.${head12}`].revision, `${head12}:APPROVE`);
    for (const a of out.artifacts) {
      assert.equal(a.freshness, 'current', a.source_id);
      assert.equal(Object.prototype.hasOwnProperty.call(a, 'source_ref'), false);
    }
    assert.doesNotMatch(r.stdout, /specs\/features\//);
    assert.doesNotMatch(r.stdout, /https:\/\/example\.test/);
    assert.doesNotMatch(r.stdout, /\.loopx\/cache\/reviews/);
  } finally { h.cleanup(fx.dir); }
});

test('AC-8: --execute 原生 register + 读回校验，二次执行幂等零写入', () => {
  const fx = setup();
  try {
    const r1 = fx.runAttach(['--execute']);
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    const out1 = JSON.parse(r1.stdout);
    assert.equal(out1.executed, true);
    assert.equal(out1.dry_run, false);
    assert.equal(out1.changed, true);
    assert.equal(out1.planned_changes, 6);
    assert.ok(out1.operations.every((op) => op.action === 'register'));
    const state1 = fx.readState();
    assert.equal(state1.sources.length, 6);
    assert.equal(state1.writes.length, 6);
    for (const s of state1.sources) {
      assert.equal(s.source_ref_kind, 'opaque_ref');
      assert.equal(s.source_ref_redacted, true);
      assert.match(s.source_ref_sha256, /^[0-9a-f]{64}$/);
      assert.equal(Object.prototype.hasOwnProperty.call(s, 'source_ref'), false);
    }
    const raw = JSON.stringify(state1);
    assert.doesNotMatch(raw, /specs\/features\/demo-evidence/);
    assert.doesNotMatch(raw, /https:\/\/example\.test/);
    const callLog = fs.readFileSync(path.join(fx.dir, 'loopx-calls.log'), 'utf8');
    const writeLines = callLog.split('\n').filter((l) => /(register|update)-authority-source/.test(l));
    assert.ok(writeLines.length >= 12, '预检 + 实写调用均应记录');
    for (const line of writeLines) {
      assert.match(line, /--no-global-sync/, line);
    }
    assert.doesNotMatch(callLog, /\bsync-global\b/);
    const regPath = path.join(fx.dir, '.loopx/registry.json');
    const regAfter1 = h.sha256(fs.readFileSync(regPath));

    const callsBefore = state1.calls.length;
    const r2 = fx.runAttach(['--execute']);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.executed, true);
    assert.equal(out2.changed, false);
    assert.equal(out2.planned_changes, 0);
    const state2 = fx.readState();
    assert.equal(state2.writes.length, state1.writes.length, '幂等重放不得再发写调用');
    assert.equal(state2.calls.length - callsBefore >= 1, true);
    assert.equal(h.sha256(fs.readFileSync(regPath)), regAfter1, '幂等重放 registry 字节不变');
  } finally { h.cleanup(fx.dir); }
});

test('AC-9: 文件 SHA / 契约锁定 / 旧 head 漂移更新 freshness 与 stale', () => {
  const fx = setup();
  try {
    assert.equal(fx.runAttach(['--execute']).status, 0);
    // 1) PRD 内容漂移 -> update revision；契约篡改 -> stale。
    fs.writeFileSync(path.join(fx.dir, `specs/features/${FEATURE}/00-prd.md`), '# PRD v2\n');
    fs.appendFileSync(fx.contractPath, '\n- tampered\n');
    // 2) 新 head + 新 PR + 新 review：旧 PR/review 必须 stale。
    h.write(fx.dir, `specs/features/${FEATURE}/02-design.md`, '# Design v2\n');
    spawnSync('git', ['add', 'specs'], { cwd: fx.dir });
    spawnSync('git', ['commit', '-qm', 'advance slice 3 fixture'], { cwd: fx.dir });
    const newHead = h.headSha(fx.dir).toLowerCase();
    assert.notEqual(newHead, fx.head);
    fx.writePr({ number: 102, head: newHead });
    fx.writeReview(102, newHead, 'REQUEST_CHANGES');

    const r = fx.runAttach(['--execute', '--pr', '102']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.changed, true);
    assert.ok(out.stale_sources.length >= 2, JSON.stringify(out.stale_sources));
    const byId = Object.fromEntries(out.artifacts.map((a) => [a.source_id, a]));
    assert.equal(byId[`wf.${FEATURE}.prd`].action, 'update');
    assert.equal(byId[`wf.${FEATURE}.prd`].revision, h.sha256(fs.readFileSync(path.join(fx.dir, `specs/features/${FEATURE}/00-prd.md`))));
    assert.equal(byId[`wf.${FEATURE}.design`].action, 'update');
    assert.equal(byId[`wf.${FEATURE}.contract`].freshness, 'stale');
    assert.equal(byId[`wf.${FEATURE}.contract`].gate_status, 'gate1_stale');
    assert.equal(byId[`wf.${FEATURE}.contract`].action, 'update');
    assert.equal(byId[`wf.${FEATURE}.pr.102`].freshness, 'current');
    assert.equal(byId[`wf.${FEATURE}.pr.102`].revision, newHead);
    const reviewId = `wf.${FEATURE}.review.102.${newHead.slice(0, 12)}`;
    assert.equal(byId[reviewId].freshness, 'current');
    assert.equal(byId[reviewId].revision, `${newHead.slice(0, 12)}:REQUEST_CHANGES`);
    assert.equal(byId[reviewId].owner_status, 'REQUEST_CHANGES');

    const state = fx.readState();
    const sources = Object.fromEntries(state.sources.map((s) => [s.id, s]));
    assert.equal(sources[`wf.${FEATURE}.pr.101`].freshness, 'stale');
    const oldReviewId = `wf.${FEATURE}.review.101.${fx.head.slice(0, 12)}`;
    assert.equal(sources[oldReviewId].freshness, 'stale');
    assert.equal(sources[`wf.${FEATURE}.contract`].freshness, 'stale');
    assert.equal(sources[`wf.${FEATURE}.pr.102`].freshness, 'current');
    assert.equal(sources[reviewId].freshness, 'current');
  } finally { h.cleanup(fx.dir); }
});

test('R1-F1: 无 PR 上下文钩子保留既有 current PR/review，不误降 stale', async () => {
  const fx = setup();
  try {
    assert.equal(fx.runAttach(['--pr', '101', '--execute']).status, 0);
    const stateBefore = fx.readState();
    assert.equal(stateBefore.sources.length, 6);
    const writesBefore = stateBefore.writes.length;
    const reviewId = `wf.${FEATURE}.review.101.${fx.head.slice(0, 12)}`;
    for (const id of [`wf.${FEATURE}.pr.101`, reviewId]) {
      assert.equal(stateBefore.sources.find((s) => s.id === id).freshness, 'current', id);
    }
    const { FlowContext } = require('../../lib/workflows/runtime');
    const { safeProjectEvidence } = require('../../lib/workflows/evidence-builder');
    const ctx = new FlowContext({
      cwd: fx.dir,
      env: {
        ...process.env,
        LOOPX_REGISTRY: path.join(fx.dir, '.loopx/registry.json'),
        FAKE_AUTH_STATE: fx.statePath,
      },
      loopxBin: path.join(fx.dir, '.mockbin/loopx'),
      stdout: () => {},
      stderr: () => {},
    });
    const res = await safeProjectEvidence(ctx, { feature: FEATURE, autoPr: false });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.changed, false, '无 PR 上下文且无文档变化时不得产生 stale 写动作');
    const stateAfter = fx.readState();
    assert.equal(stateAfter.writes.length, writesBefore, '不得对既有 PR/review 发 update 写调用');
    for (const id of [`wf.${FEATURE}.pr.101`, reviewId]) {
      assert.equal(stateAfter.sources.find((s) => s.id === id).freshness, 'current', id);
    }
  } finally { h.cleanup(fx.dir); }
});

test('R1-F2: 零操作 --execute 发现既有未脱敏 source 必须 fail-closed 且不打印成功结果', () => {
  for (const mutation of ['raw_ref', 'redacted_false']) {
    const fx = setup();
    try {
      const first = fx.runAttach(['--pr', '101', '--execute']);
      assert.equal(first.status, 0, first.stdout + first.stderr);
      const stateBefore = fx.readState();
      const writesBefore = stateBefore.writes.length;
      const targetId = `wf.${FEATURE}.prd`;
      const target = stateBefore.sources.find((s) => s.id === targetId);
      assert.ok(target, `缺少 ${targetId}`);
      if (mutation === 'raw_ref') target.source_ref = `specs/features/${FEATURE}/00-prd.md`;
      else target.source_ref_redacted = false;
      fs.writeFileSync(fx.statePath, JSON.stringify(stateBefore, null, 2));

      const rerun = fx.runAttach(['--pr', '101', '--execute']);
      assert.notEqual(rerun.status, 0, `${mutation}: 既有未脱敏 source 必须 fail-closed`);
      assert.equal(rerun.stdout.includes('"executed": true'), false, `${mutation}: 不得打印成功结果`);
      assert.match(rerun.stderr + rerun.stdout, /未脱敏|cleaning|清理|迁移|FAIL-CLOSED/, mutation);
      const stateAfter = fx.readState();
      assert.equal(stateAfter.writes.length, writesBefore, `${mutation}: 不得发生任何写调用`);
    } finally { h.cleanup(fx.dir); }
  }
});

test('R1-F4: 同 HEAD 下 05-evidence 内容变更经 update 刷新 evidence revision', () => {
  const fx = setup();
  try {
    const first = fx.runAttach(['--execute']);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const out1 = JSON.parse(first.stdout);
    const evidenceId = `wf.${FEATURE}.evidence.full`;
    const ev1 = out1.artifacts.find((a) => a.source_id === evidenceId);
    assert.equal(ev1.revision, `${fx.head}:${fx.evidenceSha}`);
    assert.equal(ev1.freshness, 'current');
    const writesBefore = fx.readState().writes.length;

    fs.appendFileSync(fx.evidencePath, '\n- additional same-head evidence line\n');
    const newSha = h.sha256(fs.readFileSync(fx.evidencePath, 'utf8'));
    assert.notEqual(newSha, fx.evidenceSha);
    const second = fx.runAttach(['--execute']);
    assert.equal(second.status, 0, second.stdout + second.stderr);
    const out2 = JSON.parse(second.stdout);
    assert.equal(out2.changed, true);
    assert.equal(out2.planned_changes, 1);
    const ev2 = out2.artifacts.find((a) => a.source_id === evidenceId);
    assert.equal(ev2.action, 'update');
    assert.equal(ev2.revision, `${fx.head}:${newSha}`);
    assert.equal(ev2.freshness, 'current');
    const state = fx.readState();
    assert.equal(state.sources.find((s) => s.id === evidenceId).revision, `${fx.head}:${newSha}`);
    assert.equal(state.sources.find((s) => s.id === evidenceId).freshness, 'current');
    assert.equal(state.writes.length, writesBefore + 1);
    assert.deepEqual(state.writes[state.writes.length - 1], { action: 'update', source_id: evidenceId });
  } finally { h.cleanup(fx.dir); }
});

test('AC-9: 原生写失败 fail-closed；非阻断钩子仅 WARN 且不改退出语义', async () => {
  const fx = setup();
  try {
    const bad = fx.runAttach(['--execute'], { FAKE_AUTH_FAIL: 'register-authority-source' });
    assert.notEqual(bad.status, 0, '原生失败必须非 0');
    assert.equal(fx.readState().sources.length, 0, '预检失败/原生失败零写入');
  } finally { h.cleanup(fx.dir); }

  const fx2 = setup();
  try {
    const { FlowContext } = require('../../lib/workflows/runtime');
    const { safeProjectEvidence } = require('../../lib/workflows/evidence-builder');
    let errText = '';
    const ctx = new FlowContext({
      cwd: fx2.dir,
      env: {
        ...process.env,
        LOOPX_REGISTRY: path.join(fx2.dir, '.loopx/registry.json'),
        FAKE_AUTH_STATE: fx2.statePath,
        FAKE_AUTH_FAIL: 'register-authority-source',
      },
      loopxBin: path.join(fx2.dir, '.mockbin/loopx'),
      stderr: (s) => { errText += s; },
      stdout: () => {},
    });
    const res = await safeProjectEvidence(ctx, { feature: FEATURE, pr: '101', autoPr: false });
    assert.equal(res.ok, false);
    assert.match(res.warning || '', /FAIL-CLOSED/);
    assert.match(errText, /\[WARN\].*不阻断/);
  } finally { h.cleanup(fx2.dir); }

  const fx3 = setup();
  try {
    const { FlowContext } = require('../../lib/workflows/runtime');
    const { safeProjectEvidence, collectArtifactAlerts } = require('../../lib/workflows/evidence-builder');
    let errText = '';
    const ctx = new FlowContext({
      cwd: fx3.dir,
      env: {
        ...process.env,
        LOOPX_REGISTRY: path.join(fx3.dir, '.loopx/registry.json'),
        FAKE_AUTH_STATE: fx3.statePath,
        FAKE_AUTH_UNSUPPORTED: '1',
      },
      loopxBin: path.join(fx3.dir, '.mockbin/loopx'),
      stderr: (s) => { errText += s; },
      stdout: () => {},
    });
    const res = await safeProjectEvidence(ctx, { feature: FEATURE, autoPr: false });
    assert.deepEqual(res, { ok: false, skipped: true, reason: 'unsupported' });
    assert.equal(errText, '', '旧形状不支持时钩子静默跳过，不污染既有输出');
    assert.deepEqual(collectArtifactAlerts(ctx, { feature: FEATURE, goalId: GOAL, terminal: 'active' }), []);
  } finally { h.cleanup(fx3.dir); }
});

test('AC-9: status --next 只读告警收集读取 authority-sources 并投影 drift_alarms', () => {
  const fx = setup();
  try {
    const { FlowContext } = require('../../lib/workflows/runtime');
    const { collectArtifactAlerts } = require('../../lib/workflows/evidence-builder');
    const ctx = new FlowContext({
      cwd: fx.dir,
      env: {
        ...process.env,
        LOOPX_REGISTRY: path.join(fx.dir, '.loopx/registry.json'),
        FAKE_AUTH_STATE: fx.statePath,
      },
      loopxBin: path.join(fx.dir, '.mockbin/loopx'),
      stdout: () => {},
      stderr: () => {},
    });
    // 未回挂：六类缺失告警
    const missing = collectArtifactAlerts(ctx, { feature: FEATURE, goalId: GOAL, terminal: 'active', prNumber: '101' });
    assert.ok(missing.length >= 6, JSON.stringify(missing));
    assert.ok(missing.every((a) => a.severity === 'WARN' && a.kind === 'authority_source_missing'));
    assert.ok(missing.some((a) => a.detail.includes(`wf:${FEATURE}:prd`)));
    assert.ok(missing.every((a) => a.recovery_command === `loopx-flow evidence attach ${FEATURE} --execute`));
    // 原生命令只读：sources 仍为空
    assert.equal(fx.readState().sources.length, 0);
    // 回挂后无缺失/过时告警
    assert.equal(fx.runAttach(['--execute']).status, 0);
    const after = collectArtifactAlerts(ctx, { feature: FEATURE, goalId: GOAL, terminal: 'active', prNumber: '101' });
    assert.deepEqual(after, []);

    const { buildStatusNextProjection } = require('../../lib/workflows/status-next');
    const env = {
      PATH: process.env.PATH,
      STATUS_NEXT_CONTEXT: FEATURE,
      STATUS_NEXT_TERMINAL: 'archived',
      STATUS_NEXT_FORMAT: 'json',
      STATUS_NEXT_ARTIFACT_ALERTS: JSON.stringify(missing.slice(0, 2)),
    };
    let stdout = '';
    const status = buildStatusNextProjection(env, { stdout: (s) => { stdout += s; } });
    assert.equal(status, 0);
    const projection = JSON.parse(stdout);
    assert.equal(projection.read_only, true);
    assert.ok(Array.isArray(projection.drift_alarms));
    assert.ok(projection.drift_alarms.some((a) => a.kind === 'authority_source_missing' && a.severity === 'WARN'));
    assert.deepEqual(Object.keys(projection.segments).sort(), [
      'authorities', 'blocked', 'completed', 'identity', 'pending', 'recommendation', 'stage',
    ]);
  } finally { h.cleanup(fx.dir); }
});

test('AC-9: 原生读回暴露未脱敏 source_ref 时 fail-closed', () => {
  const fx = setup();
  try {
    const r = fx.runAttach(['--execute'], { FAKE_AUTH_LEAK_RAW: '1' });
    assert.notEqual(r.status, 0, '读回出现 raw source_ref 必须 fail-closed');
    assert.match(r.stderr + r.stdout, /未脱敏 source_ref|FAIL-CLOSED/);
    assert.equal(r.stdout.includes('"executed": true'), false, '不得打印成功结果');
  } finally { h.cleanup(fx.dir); }
});

test('PERF-1: 零操作 --execute 仅调用 1 次 authority-sources（跳过尾部冗余读回）', () => {
  const fx = setup();
  try {
    assert.equal(fx.runAttach(['--execute']).status, 0);
    const beforeCalls = fx.readState().calls.length;
    const r2 = fx.runAttach(['--execute']);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.executed, true);
    assert.equal(out2.changed, false);
    assert.equal(out2.planned_changes, 0);
    const delta = fx.readState().calls.slice(beforeCalls);
    assert.equal(delta.length, 1, `零操作仅应有 1 次 loopx 调用，实际 ${delta.length}: ${JSON.stringify(delta)}`);
    assert.equal(delta[0].cmd, 'authority-sources');
  } finally { h.cleanup(fx.dir); }
});

test('PERF-2: --dry-run 预检有界并发 (<=4) 且实写严格串行保序', () => {
  const fx = setup();
  try {
    const r = fx.runAttach(['--execute'], { FAKE_AUTH_DELAY_MS: '60' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.planned_changes, 6);
    const state = fx.readState();
    assert.ok(state.max_concurrent_dry_run >= 2, `预检应并发执行，实际最大并发=${state.max_concurrent_dry_run}`);
    assert.ok(state.max_concurrent_dry_run <= 4, `预检并发不得超过默认上限 4，实际=${state.max_concurrent_dry_run}`);
    assert.equal(state.max_concurrent_writes, 1, `实写必须严格串行，实际最大并发=${state.max_concurrent_writes}`);
    assert.deepEqual(
      state.writes.map((w) => w.source_id),
      out.operations.map((op) => op.source_id),
      '实写顺序必须与 ops 顺序完全一致',
    );
  } finally { h.cleanup(fx.dir); }
});

test('PERF-3: 并发预检多处失败时确定性报告最小索引失败项且零实写', () => {
  const fx = setup();
  try {
    const prdId = `wf.${FEATURE}.prd`;
    const designId = `wf.${FEATURE}.design`;
    // Make index 1 (design) fail much faster than index 0 (prd); must still report index 0 (prd).
    const r = fx.runAttach(['--execute'], {
      FAKE_AUTH_FAIL_SOURCE: `${prdId},${designId}`,
      FAKE_AUTH_DELAY_MAP: JSON.stringify({ [prdId]: 120, [designId]: 10 }),
    });
    assert.notEqual(r.status, 0, '预检失败必须非 0');
    assert.match(r.stderr + r.stdout, new RegExp(`原生 register 预检失败 \\(${prdId.replace(/\./g, '\\.')}, exit 1\\)`));
    assert.equal(fx.readState().writes.length, 0, '任何预检失败都不得触发实写');
    assert.equal(fx.readState().sources.length, 0);
  } finally { h.cleanup(fx.dir); }
});

test('PERF-4: LoopxAdapter.runAsync 与 FlowContext.loopxRunAsync 保持与同步 run 一致返回形状', async () => {
  const fx = setup();
  try {
    const { FlowContext } = require('../../lib/workflows/runtime');
    const ctx = new FlowContext({
      cwd: fx.dir,
      env: { ...process.env, LOOPX_REGISTRY: path.join(fx.dir, '.loopx/registry.json'), FAKE_AUTH_STATE: fx.statePath },
      loopxBin: path.join(fx.dir, '.mockbin/loopx'),
      stdout: () => {},
      stderr: () => {},
    });
    const okRes = await ctx.loopxRunAsync(['--format', 'json', 'authority-sources', '--goal-id', GOAL]);
    assert.equal(okRes.status, 0);
    assert.equal(okRes.error, undefined);
    assert.equal(JSON.parse(okRes.stdout).ok, true);

    const failRes = await ctx.loopxRunAsync(
      ['register-authority-source', '--goal-id', GOAL, '--source-id', 'invalid:id'],
    );
    assert.equal(failRes.status, 1);
    assert.equal(failRes.error, undefined);
    assert.match(failRes.stderr, /source_id/);

    const badCtx = new FlowContext({
      cwd: fx.dir,
      env: process.env,
      loopxBin: '/nonexistent/loopx-binary-does-not-exist',
      stdout: () => {},
      stderr: () => {},
    });
    const errRes = await badCtx.loopxRunAsync(['--version']);
    assert.equal(errRes.status, null);
    assert.ok(errRes.error instanceof Error);
  } finally { h.cleanup(fx.dir); }
});
