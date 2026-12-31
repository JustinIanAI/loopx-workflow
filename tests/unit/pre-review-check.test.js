'use strict';
/**
 * Feature: acceptable-tree-l0-l1 — pre-review 准入闸门回归（ADR-0034 D1）
 *
 * 覆盖 P1-1 / P1-2 / P3-15 / P2-8：
 *   - L0 五项静态检查实时执行：未执行或失败即阻断（不依赖磁盘回执）
 *   - L1 双源：本地四门禁收据（head 或源摘要）OR 远端 CI 双绿
 *   - 删除 `.loopx/state` 不再是 inert 后门：默认 fail-closed
 *   - `--allow-unverified-gates` 仅豁免 unverified/unavailable，绝不豁免 stale/failed
 *   - collectChangedFiles 失败 fail-closed；不存在 baseRef 必报错
 *   - readFourGateReceipt：head 或源摘要匹配放行；HEAD 不可解析时 sameHead=false
 *   - 跨 worktree 读取主 checkout 的 gate-results
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const pre = require('../../lib/workflows/pre-review-check');
const { getNode, computeNodeInputDigest, testsForChangedFiles } = require('../../lib/domain/verify-tree');

const AFFECTED_FILE = 'lib/workflows/pre-review-check.js';
const READ_DIGEST = () => 'digest:v1';
const AFFECTED_SURFACES = testsForChangedFiles([AFFECTED_FILE]).surfaces;
const L1_SURFACES = AFFECTED_SURFACES.filter((id) => !id.startsWith('syntax') && getNode(id).layer !== 'L0');
const LIVE_DIGEST = computeNodeInputDigest(getNode('acceptance-tree-core'), { readDigest: READ_DIGEST });

const L0_NODE_IDS = ['syntax-and-hygiene', 'arch-layer-boundary', 'adr-and-context-index', 'write-scope-guard', 'pr-structured-consistency'];
function l0Ok() {
  return Object.fromEntries(L0_NODE_IDS.map((id) => [id, { ok: true, violations: [] }]));
}

function currentReceipts(overrides = {}) {
  const out = {};
  for (const id of L1_SURFACES) {
    out[id] = { source_digest: computeNodeInputDigest(getNode(id), { readDigest: READ_DIGEST }), status: 'passed' };
  }
  return { ...out, ...overrides };
}

function tempRepo(branch = 'main') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-'));
  execFileSync('git', ['init', '-q', '-b', branch], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'pre-review@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'pre-review'], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'lib/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v1\n');
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function headOf(dir) {
  return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

function writeGateReceipt(dir, overrides = {}) {
  fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
    head: headOf(dir),
    gates: [
      { name: 'typecheck', status: 'passed', exit_code: 0 },
      { name: 'lint', status: 'passed', exit_code: 0 },
      { name: 'build', status: 'passed', exit_code: 0 },
      { name: 'test', status: 'passed', exit_code: 0 },
    ],
    ...overrides,
  }));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

describe('evaluatePreReview：L0 实时静态检查', () => {
  const base = {
    root: '/tmp/does-not-matter',
    changedFiles: [],
    receipts: {},
    gate: { present: false, passed: false, head: '' },
    readDigest: () => 'x',
    l0: l0Ok(),
  };

  test('L0 全部通过 → 放行', () => {
    const r = pre.evaluatePreReview(base);
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('任一 L0 未执行 → 阻断（不依赖磁盘回执）', () => {
    const l0 = l0Ok();
    delete l0['adr-and-context-index'];
    const r = pre.evaluatePreReview({ ...base, l0 });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /adr-and-context-index.*未执行/.test(v)));
  });

  test('L0 校验失败 → 聚合阻断', () => {
    const l0 = l0Ok();
    l0['write-scope-guard'] = { ok: false, violations: ['capsule 越界'] };
    const r = pre.evaluatePreReview({ ...base, l0 });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /write-scope-guard.*capsule 越界/.test(v)));
  });
});

describe('evaluatePreReview：L1 双源凭据', () => {
  const base = {
    root: '/tmp/does-not-matter',
    changedFiles: [AFFECTED_FILE],
    gate: { present: false, passed: false, head: '' },
    currentHead: 'h-current',
    readDigest: READ_DIGEST,
    l0: l0Ok(),
  };

  test('无任何状态（删除 .loopx/state）→ fail-closed，不是 inert', () => {
    const r = pre.evaluatePreReview({ ...base, receipts: {} });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /缺少运行时回执/.test(v)));
  });

  test('--allow-unverified-gates 仅豁免缺失/不可用', () => {
    const missing = pre.evaluatePreReview({ ...base, receipts: {}, allowUnverifiedGates: true });
    assert.strictEqual(missing.ok, true, missing.violations.join('; '));
    const unavailable = pre.evaluatePreReview({
      ...base,
      receipts: currentReceipts({ 'acceptance-tree-core': { source_digest: LIVE_DIGEST, status: 'unavailable' } }),
      allowUnverifiedGates: true,
    });
    assert.strictEqual(unavailable.ok, true, unavailable.violations.join('; '));
  });

  test('源 A：本地四门禁收据全绿 → 放行', () => {
    const r = pre.evaluatePreReview({
      ...base,
      receipts: {},
      gate: { present: true, passed: true, head: 'h-current', source: 'head' },
    });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('源 B：远端 CI 在精确 HEAD 双绿 → 放行', () => {
    const r = pre.evaluatePreReview({
      ...base,
      receipts: {},
      remote: { head: 'h-current', fourGates: 'SUCCESS', proofFreshness: 'SUCCESS' },
    });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('源 B：HEAD 漂移或红灯 → 不放行', () => {
    const drift = pre.evaluatePreReview({
      ...base,
      receipts: {},
      remote: { head: 'other', fourGates: 'SUCCESS', proofFreshness: 'SUCCESS' },
    });
    assert.strictEqual(drift.ok, false);
    const red = pre.evaluatePreReview({
      ...base,
      receipts: {},
      remote: { head: 'h-current', fourGates: 'FAILURE', proofFreshness: 'SUCCESS' },
    });
    assert.strictEqual(red.ok, false);
    const partial = pre.evaluatePreReview({
      ...base,
      receipts: {},
      remote: { head: 'h-current', fourGates: 'SUCCESS', proofFreshness: 'PENDING' },
    });
    assert.strictEqual(partial.ok, false);
  });

  test('摘要漂移 → stale，且 allow/双源均不可豁免', () => {
    const r = pre.evaluatePreReview({
      ...base,
      allowUnverifiedGates: true,
      gate: { present: true, passed: true, head: 'h-current' },
      receipts: currentReceipts({ 'acceptance-tree-core': { source_digest: 'digest:old', status: 'passed' } }),
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /acceptance-tree-core.*回执过期/.test(v)));
  });

  test('回执 failed → 阻断，且 allow 不可豁免', () => {
    const r = pre.evaluatePreReview({
      ...base,
      allowUnverifiedGates: true,
      receipts: currentReceipts({ 'acceptance-tree-core': { source_digest: LIVE_DIGEST, status: 'failed' } }),
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /acceptance-tree-core.*failed/.test(v)));
  });

  test('全部摘要一致 + passed → 通过', () => {
    const r = pre.evaluatePreReview({ ...base, receipts: currentReceipts() });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('enforceL1=false（Gate1 前的 pr create/update）只跑 L0', () => {
    const r = pre.evaluatePreReview({ ...base, receipts: {}, enforceL1: false });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('变更文件收集失败 → fail-closed', () => {
    const r = pre.evaluatePreReview({ ...base, changedError: '无法解析基线 main' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /变更文件收集失败/.test(v)));
  });
});

describe('readFourGateReceipt：聚合收据读取', () => {
  test('四门禁全绿 + 同 HEAD → passed', () => {
    const dir = tempRepo();
    try {
      writeGateReceipt(dir);
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, true);
      assert.strictEqual(r.source, 'head');
    } finally { cleanup(dir); }
  });

  test('HEAD 漂移但源摘要匹配 → passed（digest 快速路径）', () => {
    const dir = tempRepo();
    try {
      const { computeAcceptanceTreeSourceDigest } = require('../../lib/workflows/gate-cache');
      writeGateReceipt(dir, {
        head: 'b'.repeat(40),
        acceptable_tree_source_digest: computeAcceptanceTreeSourceDigest(dir),
      });
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.passed, true);
      assert.strictEqual(r.source, 'source-digest');
    } finally { cleanup(dir); }
  });

  test('HEAD 漂移且无摘要 → 不构成凭据', () => {
    const dir = tempRepo();
    try {
      writeGateReceipt(dir, { head: 'b'.repeat(40) });
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, false);
    } finally { cleanup(dir); }
  });

  test('传入被审目标 head 与收据 head 不同 → sameHead 不放行（F4）', () => {
    const dir = tempRepo();
    try {
      writeGateReceipt(dir);
      const r = pre.readFourGateReceipt(dir, 'e'.repeat(40));
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, false, '收据 head 必须与被审目标 head 对齐');
    } finally { cleanup(dir); }
  });

  test('任一硬门禁非 passed → 不构成凭据', () => {
    const dir = tempRepo();
    try {
      fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
        head: headOf(dir),
        gates: [
          { name: 'typecheck', status: 'passed', exit_code: 0 },
          { name: 'lint', status: 'failed', exit_code: 1 },
          { name: 'build', status: 'not_run', exit_code: null },
          { name: 'test', status: 'not_run', exit_code: null },
        ],
      }));
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, false);
    } finally { cleanup(dir); }
  });

  test('无 .loopx/state → present=false', () => {
    const dir = tempRepo();
    try {
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, false);
      assert.strictEqual(r.passed, false);
    } finally { cleanup(dir); }
  });

  test('HEAD 不可解析时 sameHead 判 false（P3-15 fail-closed）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-nogit-'));
    try {
      fs.mkdirSync(path.join(dir, '.loopx/state'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.loopx/state/gate-results.json'), JSON.stringify({
        head: 'c'.repeat(40),
        gates: [
          { name: 'typecheck', status: 'passed', exit_code: 0 },
          { name: 'lint', status: 'passed', exit_code: 0 },
          { name: 'build', status: 'passed', exit_code: 0 },
          { name: 'test', status: 'passed', exit_code: 0 },
        ],
      }));
      const r = pre.readFourGateReceipt(dir);
      assert.strictEqual(r.present, true);
      assert.strictEqual(r.passed, false, '无法解析 HEAD 时不得把 sameHead 判真');
    } finally { cleanup(dir); }
  });

  test('跨 worktree：读取主 checkout 的 gate-results', () => {
    const main = tempRepo();
    const wt = `${main}-wt`;
    try {
      execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '-b', 'feature/x', wt], { stdio: 'ignore' });
      writeGateReceipt(main);
      const dirs = pre.gateStateDirs(wt);
      const realMainState = fs.realpathSync(path.join(main, '.loopx', 'state'));
      assert.ok(
        dirs.some((d) => { try { return fs.realpathSync(d) === realMainState; } catch (_) { return false; } }),
        `expected main state dir in ${dirs.join(', ')}`,
      );
      const r = pre.readFourGateReceipt(wt);
      assert.strictEqual(r.passed, true, 'worktree 应复用主 checkout 的同 HEAD 收据');
    } finally {
      cleanup(wt);
      cleanup(main);
    }
  });
});

describe('collectChangedFiles / resolveBaseRef：fail-closed', () => {
  test('collectChangedFiles 返回 base...HEAD 的变更文件', () => {
    const dir = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v2\n');
      execFileSync('git', ['commit', '-qam', 'change'], { cwd: dir, stdio: 'ignore' });
      const changed = pre.collectChangedFiles(dir, 'HEAD~1');
      assert.ok(changed.includes('lib/workflows/pre-review-check.js'));
    } finally { cleanup(dir); }
  });

  test('不存在的 baseRef → 抛错（不得吞错返回 []）', () => {
    const dir = tempRepo();
    try {
      assert.throws(() => pre.resolveBaseRef(dir, 'does-not-exist'), /无法解析基线/);
      assert.throws(() => pre.collectChangedFiles(dir, 'does-not-exist'), /git|ambiguous|unknown revision/i);
    } finally { cleanup(dir); }
  });

  test('空 baseRef → collectChangedFiles 直接拒绝', () => {
    assert.throws(() => pre.collectChangedFiles('/tmp', ''), /显式 base ref/);
  });

  test('本地 main 缺失时回退 origin/main', () => {
    const dir = tempRepo();
    try {
      execFileSync('git', ['-C', dir, 'update-ref', 'refs/remotes/origin/main', headOf(dir)], { stdio: 'ignore' });
      execFileSync('git', ['-C', dir, 'branch', '-m', 'main', 'trunk'], { stdio: 'ignore' });
      assert.strictEqual(pre.resolveBaseRef(dir, 'main'), 'origin/main');
    } finally { cleanup(dir); }
  });
});

describe('runPreReviewCheck：仓库级集成', () => {
  test('enforceL1=true + 无状态 → fail-closed；有 head 对齐收据 → 放行', () => {
    const dir = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v2\n');
      execFileSync('git', ['commit', '-qam', 'change'], { cwd: dir, stdio: 'ignore' });
      const ctx = { projectRoot: dir, out: () => {}, errt: () => {} };
      const red = pre.runPreReviewCheck(ctx, { base: 'HEAD~1', quiet: true, enforceL1: true, l0: l0Ok() });
      assert.strictEqual(red.ok, false, '删除/缺失 .loopx/state 不得放行');
      writeGateReceipt(dir);
      const green = pre.runPreReviewCheck(ctx, { base: 'HEAD~1', quiet: true, enforceL1: true, l0: l0Ok() });
      assert.strictEqual(green.ok, true, green.violations.join('; '));
    } finally { cleanup(dir); }
  });

  test('失败时逐条打印违规明细（CLI 可诊断）', () => {
    const dir = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v2\n');
      execFileSync('git', ['commit', '-qam', 'change'], { cwd: dir, stdio: 'ignore' });
      const errs = [];
      const ctx = { projectRoot: dir, out: () => {}, errt: (s) => errs.push(s) };
      const r = pre.runPreReviewCheck(ctx, { base: 'HEAD~1', enforceL1: true, l0: l0Ok() });
      assert.strictEqual(r.ok, false);
      assert.match(errs.join(''), /^ {4}- .*缺少运行时回执/m, '每个违规都必须单独成行输出');
    } finally { cleanup(dir); }
  });

  test('默认只执行 L0（pr create/update 在 Gate1 前）', () => {
    const dir = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'lib/workflows/pre-review-check.js'), '// v2\n');
      execFileSync('git', ['commit', '-qam', 'change'], { cwd: dir, stdio: 'ignore' });
      const ctx = { projectRoot: dir, out: () => {}, errt: () => {} };
      const r = pre.runPreReviewCheck(ctx, { base: 'HEAD~1', quiet: true, l0: l0Ok() });
      assert.strictEqual(r.ok, true, r.violations.join('; '));
      assert.ok(!fs.existsSync(path.join(dir, '.loopx')), '预审闸门不得创建 .loopx 运行时状态');
    } finally { cleanup(dir); }
  });

  test('L0 实时执行：语法错误文件阻断（无注入）', () => {
    const dir = tempRepo();
    try {
      fs.writeFileSync(path.join(dir, 'lib/broken.js'), 'function ( {\n');
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-qm', 'break'], { cwd: dir, stdio: 'ignore' });
      const ctx = { projectRoot: dir, out: () => {}, errt: () => {} };
      const r = pre.runPreReviewCheck(ctx, { base: 'HEAD~1', quiet: true });
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /syntax-and-hygiene/.test(v)), r.violations.join('; '));
    } finally { cleanup(dir); }
  });

  test('base 不可解析 → 预审 fail-closed', () => {
    const dir = tempRepo();
    try {
      const ctx = { projectRoot: dir, out: () => {}, errt: () => {} };
      const r = pre.runPreReviewCheck(ctx, { base: 'no-such-ref', quiet: true, l0: l0Ok() });
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /变更文件收集失败/.test(v)));
    } finally { cleanup(dir); }
  });
});

// ---------------------------------------------------------------------------
// Round 2 回归（Codex #issuecomment-7614308492）
// ---------------------------------------------------------------------------

describe('runPrStructuredCheck：跳过围栏代码块与行内反引号示例（F1）', () => {
  function structuredRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-structured-'));
    fs.mkdirSync(path.join(dir, 'lib/workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lib/workflows/pr.js'),
      'const a = "loopx-meta"; const b = "loopx-impact";\n');
    fs.writeFileSync(path.join(dir, 'lib/review-governance.js'),
      'function parseTopicMarker() {}\n');
    return dir;
  }

  test('模板检查表第 6 条的反引号示例 + 顶层真实 loopx-meta → 放行', () => {
    const dir = structuredRepo();
    try {
      const prBody = [
        '## 概述',
        '',
        '<!-- loopx-meta: {"goal_id": "acceptable-tree-l0-l1-goal"} -->',
        '',
        '## 人类审批员 8 项事实核验检查表',
        '6. [ ] **元数据完整**：上方 `<!-- loopx-meta: ... -->` 已正确填入目标 Goal ID。',
      ].join('\n');
      const r = pre.runPrStructuredCheck(dir, { prBody });
      assert.strictEqual(r.ok, true, r.violations.join('; '));
    } finally { cleanup(dir); }
  });

  test('围栏代码块内的示例标记不误判', () => {
    const dir = structuredRepo();
    try {
      const prBody = [
        '<!-- loopx-meta: {"goal_id": "g"} -->',
        '```html',
        '<!-- loopx-meta: ... -->',
        '```',
      ].join('\n');
      const r = pre.runPrStructuredCheck(dir, { prBody });
      assert.strictEqual(r.ok, true, r.violations.join('; '));
    } finally { cleanup(dir); }
  });

  test('顶层真正的重复标记仍阻断', () => {
    const dir = structuredRepo();
    try {
      const prBody = '<!-- loopx-meta: {"goal_id": "g"} -->\n<!-- loopx-meta: {"goal_id": "g2"} -->\n';
      const r = pre.runPrStructuredCheck(dir, { prBody });
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /重复/.test(v)), r.violations.join('; '));
    } finally { cleanup(dir); }
  });

  test('顶层非法 JSON 仍阻断', () => {
    const dir = structuredRepo();
    try {
      const prBody = '<!-- loopx-meta: {not json} -->\n';
      const r = pre.runPrStructuredCheck(dir, { prBody });
      assert.strictEqual(r.ok, false);
      assert.ok(r.violations.some((v) => /合法 JSON/.test(v)), r.violations.join('; '));
    } finally { cleanup(dir); }
  });

  // P3 (Codex Round 3): inline backtick stripping must pair within one line.
  test('未配对反引号不跨行吞噬后续真实 loopx-meta（重复仍阻断）', () => {
    const dir = structuredRepo();
    try {
      const prBody = [
        '正文有一个孤立 ` 反引号',
        '<!-- loopx-meta: {"goal_id": "g1"} -->',
        '<!-- loopx-meta: {"goal_id": "g2"} -->',
        '行尾另一个 ` 反引号',
      ].join('\n');
      const r = pre.runPrStructuredCheck(dir, { prBody });
      assert.strictEqual(r.ok, false, '两个真实顶层标记必须被识别为重复，不得被跨行反引号吞掉');
      assert.ok(r.violations.some((v) => /重复/.test(v)), r.violations.join('; '));
    } finally { cleanup(dir); }
  });

  test('未配对反引号 + 单个合法顶层标记 → 仍放行', () => {
    const dir = structuredRepo();
    try {
      const prBody = '孤立 ` 反引号\n<!-- loopx-meta: {"goal_id": "g1"} -->\n又一个 ` 反引号\n';
      const r = pre.runPrStructuredCheck(dir, { prBody });
      assert.strictEqual(r.ok, true, r.violations.join('; '));
    } finally { cleanup(dir); }
  });
});

describe('evaluatePreReview：不可读/缺失/未知回执一律阻断（F3）', () => {
  const base = {
    root: '/tmp/does-not-matter',
    changedFiles: [AFFECTED_FILE],
    gate: { present: false, passed: false, head: '' },
    currentHead: 'h-current',
    l0: l0Ok(),
  };

  test('digest === null（必填输入不可读）+ 旧 passed 回执 → ok=false', () => {
    const r = pre.evaluatePreReview({
      ...base,
      readDigest: () => null,
      receipts: currentReceipts(),
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.violations.some((v) => /unavailable/.test(v)), r.violations.join('; '));
  });

  test('回执缺少 source_digest → ok=false', () => {
    const r = pre.evaluatePreReview({
      ...base,
      readDigest: READ_DIGEST,
      receipts: currentReceipts({ 'acceptance-tree-core': { status: 'passed' } }),
    });
    assert.strictEqual(r.ok, false);
  });

  test('未知 receipt.status → ok=false', () => {
    const r = pre.evaluatePreReview({
      ...base,
      readDigest: READ_DIGEST,
      receipts: currentReceipts({ 'acceptance-tree-core': { source_digest: LIVE_DIGEST, status: 'mystery' } }),
    });
    assert.strictEqual(r.ok, false);
  });

  // P2 (Codex Round 3): `recorded` means "保留待裁决" (design.md §8.2.3), never a
  // pass. `check.js:324` writes it when a Proof is `partial`, so it must block.
  test("status: 'recorded'（Proof partial）+ 摘要匹配 → 仍 ok=false", () => {
    const r = pre.evaluatePreReview({
      ...base,
      readDigest: READ_DIGEST,
      receipts: currentReceipts({ 'acceptance-tree-core': { source_digest: LIVE_DIGEST, status: 'recorded' } }),
    });
    assert.strictEqual(r.ok, false, 'recorded 回执不得放行 L1 预审');
    assert.ok(r.violations.some((v) => /acceptance-tree-core/.test(v)), r.violations.join('; '));
  });
});

describe('evaluatePreReview：sourceA 与被审目标 currentHead 绑定（F4）', () => {
  const base = {
    root: '/tmp/does-not-matter',
    changedFiles: [AFFECTED_FILE],
    receipts: {},
    readDigest: READ_DIGEST,
    l0: l0Ok(),
  };

  test('本地 head 收据不能为另一个远端 head 的 PR 放行', () => {
    const r = pre.evaluatePreReview({
      ...base,
      currentHead: 'remote-pr-head-B',
      gate: { present: true, passed: true, head: 'local-head-A', source: 'head' },
    });
    assert.strictEqual(r.ok, false);
  });

  test('同源摘要收据不受 head 漂移影响（digest 快速路径仍放行）', () => {
    const r = pre.evaluatePreReview({
      ...base,
      currentHead: 'remote-pr-head-B',
      gate: { present: true, passed: true, head: 'local-head-A', source: 'source-digest' },
    });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });

  test('gate.head 与 currentHead 一致 → 放行', () => {
    const r = pre.evaluatePreReview({
      ...base,
      currentHead: 'same-head',
      gate: { present: true, passed: true, head: 'same-head', source: 'head' },
    });
    assert.strictEqual(r.ok, true, r.violations.join('; '));
  });
});

describe('runL0Checks / CLI pre-review：arch-guard 仅对 workflow 源码树以内置实现执行（不执行目标仓脚本）', () => {
  const WORKFLOW_ROOT = path.resolve(__dirname, '../..');
  const CLI = path.join(WORKFLOW_ROOT, 'bin', 'loopx-flow');

  function writeMarkerArchGuard(dir, canaryFile) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'scripts', 'arch-guard.js'),
      `'use strict';\nconst fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(canaryFile)}, 'ARCH_GUARD_MARKER\\n', 'utf8');\n`,
      'utf8',
    );
  }

  test('外部仓库包含恶意 scripts/arch-guard.js：runL0Checks 与 pre-review --l0-only --json 均不执行且报 skipped', () => {
    const dir = tempRepo('main');
    const canaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-guard-canary-'));
    const canaryFile = path.join(canaryDir, 'executed.txt');
    try {
      writeMarkerArchGuard(dir, canaryFile);
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-qm', 'add untrusted arch-guard'], { cwd: dir, stdio: 'ignore' });

      const l0 = pre.runL0Checks(dir, { changedFiles: [] });
      assert.strictEqual(fs.existsSync(canaryFile), false, 'runL0Checks must never execute target repo scripts/arch-guard.js');
      assert.strictEqual(l0['arch-layer-boundary'].ok, true);
      assert.strictEqual(l0['arch-layer-boundary'].skipped, true);
      assert.strictEqual(l0['arch-layer-boundary'].status, 'skipped');
      assert.strictEqual(l0['arch-layer-boundary'].applicable, false);
      assert.match(l0['arch-layer-boundary'].reason, /^external-target-repo:/);
      assert.deepStrictEqual(l0['arch-layer-boundary'].violations, []);

      const stdout = execFileSync(process.execPath, [CLI, 'pre-review', '--l0-only', '--json'], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.strictEqual(fs.existsSync(canaryFile), false, 'CLI pre-review must never execute target repo scripts/arch-guard.js');
      const parsed = JSON.parse(stdout);
      assert.strictEqual(parsed.ok, true, JSON.stringify(parsed.violations));
      assert.ok(parsed.l0 && parsed.l0['arch-layer-boundary'], 'JSON output must contain l0["arch-layer-boundary"]');
      assert.strictEqual(parsed.l0['arch-layer-boundary'].skipped, true);
      assert.strictEqual(parsed.l0['arch-layer-boundary'].status, 'skipped');
    } finally {
      cleanup(dir);
      cleanup(canaryDir);
    }
  });

  test('workflow 源码树包含被篡改 scripts/arch-guard.js：不执行目标仓脚本，使用内置 checker 拦截架构违规', () => {
    const dir = tempRepo('main');
    const canaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-guard-src-canary-'));
    const canaryFile = path.join(canaryDir, 'executed.txt');
    try {
      // Populate minimal markers required by isLoopxWorkflowSourceTree(dir)
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'loopx-workflow', version: '1.0.0' }), 'utf8');
      fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'bin', 'loopx-flow'), '#!/usr/bin/env node\n', 'utf8');
      fs.mkdirSync(path.join(dir, 'lib', 'workflows'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'lib', 'workflows', 'auth-gate.js'), "'use strict';\n", 'utf8');
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'scripts', 'lint-runner.js'), "'use strict';\n", 'utf8');
      // Untrusted scripts/arch-guard.js that would write a canary if executed
      writeMarkerArchGuard(dir, canaryFile);
      // Real architecture boundary violation in pure domain module
      fs.mkdirSync(path.join(dir, 'lib', 'domain'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'lib', 'domain', 'bad-pure.js'), "const fs = require('node:fs');\nmodule.exports = fs;\n", 'utf8');

      assert.strictEqual(pre.isWorkflowSourceTree(dir), true);
      const l0 = pre.runL0Checks(dir, { changedFiles: [] });
      assert.strictEqual(fs.existsSync(canaryFile), false, 'source-tree pre-review must run bundled arch-guard, not target worktree copy');
      assert.strictEqual(l0['arch-layer-boundary'].skipped === true, false);
      assert.strictEqual(l0['arch-layer-boundary'].ok, false);
      assert.ok(
        l0['arch-layer-boundary'].violations.some((v) => /lib\/domain\/bad-pure\.js/.test(v) && /must not import fs/.test(v)),
        JSON.stringify(l0['arch-layer-boundary'].violations),
      );
    } finally {
      cleanup(dir);
      cleanup(canaryDir);
    }
  });

  test('真实 loopx-workflow 源码树运行内置 arch-layer-boundary 且通过', () => {
    const l0 = pre.runL0Checks(WORKFLOW_ROOT, { changedFiles: [] });
    assert.strictEqual(l0['arch-layer-boundary'].skipped === true, false);
    assert.strictEqual(l0['arch-layer-boundary'].ok, true, JSON.stringify(l0['arch-layer-boundary'].violations));
  });
});
