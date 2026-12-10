'use strict';
/**
 * S4 (AC-S4-1..4): buildBody 六问来自真实数据源，验证矩阵 Real-vs-Mock 三态投影；
 * PR 模板退役 8 项手填表；QUICKSTART 改走 loopx-flow pr create。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const AUTH = path.join(PROJECT_ROOT, 'skills/code-review/scripts/authentic-review.js');

function makeCapsule(withEvidenceMatrix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixq-'));
  const feature = 'sixq-fix';
  const capsule = path.join(dir, 'specs/features', feature);
  fs.mkdirSync(capsule, { recursive: true });
  fs.writeFileSync(path.join(capsule, '00-INDEX.md'), '# idx\n- **LoopX Goal**: `sixq-goal`\n');
  fs.writeFileSync(path.join(capsule, '02-prd.md'), '# PRD\n## 1. 切片\nREQ-TRACE-3 切片验收：before -> after\n## 2. 风险\n无风险\n');
  fs.writeFileSync(path.join(capsule, '01-decisions.md'), '# Decisions\nADR-0011 决策摘要\n');
  fs.writeFileSync(path.join(capsule, '04-contract.md'), '# Contract\n| Story-S1 | AC-S1-1 | x | REQ-TRACE-3 |\n');
  if (withEvidenceMatrix) {
    fs.writeFileSync(path.join(capsule, '05-evidence.md'), [
      '# Evidence', '### 验证矩阵',
      '| Check | Result | Details | Real-vs-Mock |',
      '|---|---|---|---|',
      '| `npm run test` | PASSED | exit 0 | mock |', '',
    ].join('\n'));
  }
  return { dir, feature, capsule };
}

function genBody(dir, feature) {
  const diffFile = path.join(dir, 'd.patch');
  fs.writeFileSync(diffFile, 'diff --git a/src/x.js b/src/x.js\n--- a/src/x.js\n+++ b/src/x.js\n@@ -1 +1 @@\n-a\n+b\n');
  const res = spawnSync(process.execPath, [AUTH, '--generate-pr-body', '--feature', feature, '--diff-file', diffFile],
    { cwd: dir, encoding: 'utf8', timeout: 60000 });
  return res;
}

test('AC-S4-1: 胶囊齐全时六问含 Goal/REQ/ADR/AC，Q5 等于当前 HEAD', () => {
  const { dir, feature } = makeCapsule(true);
  // generate-pr-body 以 cwd 的 repoRoot 解析胶囊；先在临时目录初始化 git 并提交胶囊
  const { execFileSync } = require('node:child_process');
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const res = genBody(dir, feature);
    assert.strictEqual(res.status, 0, res.stderr);
    for (const token of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6']) assert.ok(res.stdout.includes(token), 'must include ' + token);
    assert.ok(res.stdout.includes('sixq-goal'), 'Q1 must carry Goal');
    assert.ok(res.stdout.includes('REQ-TRACE-3'), 'Q1/Q3 must carry REQ');
    assert.ok(res.stdout.includes('ADR-0011'), 'Q1 must carry ADR');
    assert.ok(res.stdout.includes('AC-S1-1'), 'Q3 must carry AC');
    assert.ok(res.stdout.includes(head), 'Q5 must equal git HEAD ' + head);
    assert.match(res.stdout, /结果锚定/);
    assert.match(res.stdout, /before -> after/);
    assert.match(res.stdout, /边界声明/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AC-S4-2: 无胶囊时胶囊相关段 NOT_PROVIDED 且退出 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixq-none-'));
  try {
    const { execFileSync } = require('node:child_process');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'd.patch'), 'diff --git a/src/x.js b/src/x.js\n--- a/src/x.js\n+++ b/src/x.js\n@@ -1 +1 @@\n-a\n+b\n');
    const res = spawnSync(process.execPath, [AUTH, '--generate-pr-body', '--feature', 'no-such-feature', '--diff-file', path.join(dir, 'd.patch')],
      { cwd: dir, encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes('NOT_PROVIDED'), 'missing capsule segments must be NOT_PROVIDED');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AC-S4-4: PR 模板已退役 8 项表/Fixes 手填；QUICKSTART 走 loopx-flow pr create', () => {
  const tpl = fs.readFileSync(path.join(PROJECT_ROOT, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8');
  assert.doesNotMatch(tpl, /8 项事实核验|8-Point Inspection/);
  assert.doesNotMatch(tpl, /Fixes #/);
  assert.doesNotMatch(tpl, /- \[ \] `npm run/);
  const qs = fs.readFileSync(path.join(PROJECT_ROOT, 'docs/QUICKSTART.md'), 'utf8');
  assert.ok(qs.includes('loopx-flow pr create'), 'QUICKSTART must use loopx-flow pr create');
  assert.doesNotMatch(qs, /gh pr create --fill/);
});
