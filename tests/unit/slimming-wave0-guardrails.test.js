'use strict';
// Feature: slimming-hardening Wave 0（ADR-0035 D1/D2）先红后绿回归。
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const ratchet = require('../../scripts/l0-ratchet');
const { checkAdrIndex, checkAdrReferenceIntegrity } = require('../../lib/infra/acceptance-rules');
const { parseAdrStatus, scanAdrStatusDrift } = require('../../lib/workflows/doctor');
const helper = require('./helpers/verification-harness-helper');
const DOCS_STATIC = path.join(PROJECT_ROOT, 'scripts/docs-static-check.js');
const ADR_NAME = /^\d{4}-[a-z0-9-]+\.md$/;
const tmpDirs = [];

function tmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
after(() => tmpDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function write(root, rel, body) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}
function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function repo(files) {
  const root = tmp('lx-wave0-');
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'wave0@example.com']);
  git(root, ['config', 'user.name', 'wave0']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  for (const [rel, body] of Object.entries(files)) write(root, rel, body);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  return root;
}

describe('AC-1 逐模块单调递减棘轮', () => {
  test('行数/函数上升与新增模块拦截，下降后 --update 写回更低基线', () => {
    const root = repo({ 'scripts/a.js': 'const a = 1;\n' });
    assert.strictEqual(ratchet.runRatchet(root, { update: true }).ok, true);
    const baseFile = path.join(root, 'slimming-baseline.json');
    write(root, 'scripts/a.js', 'const a = 1;\nconst b = 2;\n');
    const grown = ratchet.runRatchet(root, {});
    assert.strictEqual(grown.ok, false);
    assert.ok(grown.violations.some((v) => v.includes('scripts/a.js') && v.includes('代码行')));
    write(root, 'scripts/a.js', 'const a = 1;\nfunction f() {}\n');
    assert.ok(ratchet.runRatchet(root, {}).violations.some((v) => v.includes('函数节点')));
    write(root, 'lib/b.js', 'module.exports = 2;\n');
    assert.ok(ratchet.runRatchet(root, {}).violations.some((v) => v.includes('lib/b.js')));
    fs.rmSync(path.join(root, 'lib/b.js'));
    write(root, 'scripts/a.js', 'const a = 1;\n');
    assert.strictEqual(ratchet.runRatchet(root, { update: true }).ok, true);
    assert.strictEqual(JSON.parse(fs.readFileSync(baseFile, 'utf8')).modules['scripts/a.js'].functions, 0);
  });
});


test('基线上调只能落在本分支相对 origin/main 实际改动的生产模块（Issue 修复亦须有界）', () => {
  const base = spawnSync('git', ['-C', PROJECT_ROOT, 'rev-parse', '--verify', '--quiet', 'origin/main'], { encoding: 'utf8' });
  if (base.status !== 0) return;
  const mergeBase = spawnSync('git', ['-C', PROJECT_ROOT, 'merge-base', 'origin/main', 'HEAD'], { encoding: 'utf8' });
  assert.strictEqual(mergeBase.status, 0, mergeBase.stderr);
  const baseCommit = String(mergeBase.stdout || '').trim();
  assert.ok(/^[0-9a-f]{40}$/.test(baseCommit), 'merge-base 必须解析为完整提交');
  const oldRaw = spawnSync('git', ['-C', PROJECT_ROOT, 'show', `${baseCommit}:slimming-baseline.json`], { encoding: 'utf8' });
  assert.strictEqual(oldRaw.status, 0, oldRaw.stderr);
  const oldBase = JSON.parse(oldRaw.stdout);
  const curBase = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'slimming-baseline.json'), 'utf8'));
  const changedRaw = spawnSync('git', ['-C', PROJECT_ROOT, 'diff', '--name-only', baseCommit, 'HEAD'], { encoding: 'utf8' });
  assert.strictEqual(changedRaw.status, 0, changedRaw.stderr);
  const changed = new Set(changedRaw.stdout.split('\n').map((x) => x.trim()).filter(Boolean));
  for (const [mod, cur] of Object.entries(curBase.modules || {})) {
    const old = (oldBase.modules || {})[mod] || {};
    for (const k of ['lines', 'top_level', 'functions']) {
      const oldValue = Number(old[k]) || 0;
      const curValue = Number(cur && cur[k]) || 0;
      if (curValue > oldValue) {
        assert.ok(changed.has(mod), `未在本 PR 改动的模块 ${mod} 不允许上调基线 ${k}: ${oldValue} -> ${curValue}`);
      }
    }
  }
});

describe('AC-2 shortcut 触发器', () => {
  test('缺 target/remove-by 与超期均拦截', () => {
    const root = tmp('lx-shortcut-');
    write(root, 'lib/legacy.js', '// shortcut: dual track; target=ADR-0035\n');
    assert.ok(ratchet.checkShortcuts(root, 0).some((v) => v.includes('remove-by')));
    write(root, 'lib/legacy.js', '// shortcut: dual track; remove-by=Wave-1\n');
    assert.ok(ratchet.checkShortcuts(root, 0).some((v) => v.includes('target=')));
    write(root, 'lib/legacy.js', '// shortcut: dual track; target=ADR-0035; remove-by=Wave-1\n');
    assert.deepStrictEqual(ratchet.checkShortcuts(root, 1), []);
    assert.ok(ratchet.checkShortcuts(root, 2).some((v) => v.includes('已超过 remove-by')));
  });
});


describe('AC-3 worktree/分支泄漏守卫', () => {
  test('默认告警不阻断，严格模式阻断已合入分支与失效 worktree', () => {
    const root = repo({ 'a.txt': 'a\n' });
    git(root, ['branch', 'merged']);
    const linked = path.join(root, '..', `${path.basename(root)}-linked`);
    git(root, ['worktree', 'add', '-q', linked, 'merged']);
    fs.rmSync(linked, { recursive: true, force: true });
    const warn = ratchet.checkWorktreeLeaks(root, { strict: false });
    assert.strictEqual(warn.ok, true);
    assert.ok(warn.warnings.some((w) => w.includes('worktree')));
    assert.ok(warn.warnings.some((w) => w.includes('merged')));
    assert.strictEqual(ratchet.checkWorktreeLeaks(root, { strict: true }).ok, false);
  });
});


describe('AC-4 harness 快照与子进程退出码', () => {
  test('buildSourceTemplate 只含 HEAD，不含脏工作树改动与未跟踪文件', () => {
    const root = repo({ 'lib/a.js': 'module.exports = 1;\n', 'package.json': '{"name":"fixture"}\n', '.gitignore': 'node_modules\n' });
    write(root, 'lib/a.js', 'module.exports = 2;\n');
    write(root, 'lib/untracked.js', 'module.exports = 3;\n');
    const tpl = helper.buildSourceTemplate(root);
    tmpDirs.push(tpl);
    assert.strictEqual(fs.readFileSync(path.join(tpl, 'lib/a.js'), 'utf8'), 'module.exports = 1;\n');
    assert.strictEqual(fs.existsSync(path.join(tpl, 'lib/untracked.js')), false);
    assert.strictEqual(git(tpl, ['status', '--porcelain']), '');
  });

  test('shell 门禁声明 pipefail，计时脚本显式传播子进程非 0', () => {
    for (const rel of ['scripts/gate-lint.sh', 'scripts/verify.sh']) {
      assert.match(fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8'), /set -euo pipefail/);
    }
    const bench = fs.readFileSync(path.join(PROJECT_ROOT, 'scripts/bench-baseline.mjs'), 'utf8');
    assert.match(bench, /unit_test_exit !== 0/);
    assert.match(bench, /process\.exit\(1\)/);
  });
});


describe('AC-5/AC-6 ADR 生命周期收敛', () => {
  // Wave 0.4 收敛：归档 ADR-0021（Absorbed by ADR-0020）与 ADR-0022（Absorbed by ADR-0030），Active 降至 10 份腾出 0037/0038 名额。
  test('真实仓库 Active=10、Archive=25，0021/0022/0028 归档状态与索引/引用一致', () => {
    const adrDir = path.join(PROJECT_ROOT, 'docs/adr');
    const active = fs.readdirSync(adrDir).filter((n) => ADR_NAME.test(n));
    const archived = fs.readdirSync(path.join(adrDir, 'archive')).filter((n) => ADR_NAME.test(n));
    assert.strictEqual(active.length, 10);
    assert.strictEqual(archived.length, 25);
    assert.ok(!active.includes('0021-gate2-rebind-patch-id.md'));
    assert.ok(!active.includes('0022-merge-verify-change-quality-receipt.md'));
    assert.ok(archived.includes('0021-gate2-rebind-patch-id.md'));
    assert.ok(archived.includes('0022-merge-verify-change-quality-receipt.md'));
    assert.ok(!active.includes('0028-async-review-execution.md'));
    assert.ok(archived.includes('0028-async-review-execution.md'));
    const adr0028 = fs.readFileSync(path.join(adrDir, 'archive', '0028-async-review-execution.md'), 'utf8');
    assert.strictEqual(parseAdrStatus(adr0028), 'Superseded');
    assert.match(adr0028, /Superseded by ADR-0035/);
    for (const name of archived) {
      const status = parseAdrStatus(fs.readFileSync(path.join(adrDir, 'archive', name), 'utf8'));
      assert.ok(status === 'Absorbed' || status === 'Superseded', `${name}: ${status}`);
    }
    assert.deepStrictEqual(checkAdrIndex(PROJECT_ROOT).violations, []);
    assert.deepStrictEqual(checkAdrReferenceIntegrity(PROJECT_ROOT).violations, []);
  });

  test('Active 超过 12 份与 archive 未登记均报违规', () => {
    const root = tmp('lx-adr-index-');
    for (let i = 1; i <= 13; i += 1) write(root, `docs/adr/00${10 + i}-x.md`, '- **状态**：Accepted\n');
    write(root, 'docs/adr/archive/0002-y.md', '- **状态**：Absorbed by ADR-0001\n');
    write(root, 'docs/adr/README.md', '# ADR\n');
    const r = checkAdrIndex(root);
    assert.ok(r.violations.some((v) => v.includes('超过上限 12')));
    assert.ok(r.violations.some((v) => v.includes('archive/0002-y.md')));
  });

  test('doctor 将 Absorbed 视为 settled', () => {
    const dir = tmp('lx-adr-doctor-');
    fs.writeFileSync(path.join(dir, '0001-x.md'), '- **状态**：Absorbed by ADR-0002\n');
    assert.deepStrictEqual(scanAdrStatusDrift(dir), []);
  });

  test('docs-static-check 接受归档 Absorbed 并同时扫描 archive 引用', () => {
    const root = repo({ 'docs/a.md': '# A\n' });
    write(root, 'docs/a.md', '# A\n\n[ADR-0002](adr/archive/0002-x.md)\n');
    write(root, 'docs/adr/archive/0002-x.md', '# ADR-0002\n\n- **状态**：Absorbed by ADR-0020\n- **日期**：2026-12-01\n');
    write(root, 'docs/adr/0020-z.md', '# ADR-0020\n\n- **状态**：Proposed\n- **日期**：2026-12-01\n');
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'head']);
    const base = git(root, ['rev-parse', 'HEAD~1']);
    const head = git(root, ['rev-parse', 'HEAD']);
    const r = spawnSync(process.execPath, [DOCS_STATIC, '--repo', root, '--base', base, '--head', head, '--json'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout);
    assert.strictEqual(JSON.parse(r.stdout.trim()).ok, true);
  });
});
