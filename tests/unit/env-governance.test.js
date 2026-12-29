'use strict';
/**
 * Feature: env-governance — 环境治理回归测试
 *
 * 覆盖 ADR-0007 / REQ-ENV-1..3：
 *   - isRuntimeArtifact()：运行时工件判定（锁文件 / .codex / .loopx / node_modules）
 *   - committedScopeFiles()：收据证据只取已提交 exact scope（不包含工作区改动）
 *   - .gitignore 覆盖运行时工件；git ls-files 中无运行时工件被跟踪
 *   - bin/loopx-flow doctor 的控制面检查与 50% API 预算基线文案
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const INGEST = path.join(PROJECT_ROOT, 'skills/code-review/scripts/ingest-to-loopx-quality.js');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');
const { isRuntimeArtifact, committedScopeFiles } = require(INGEST);
const { goalsMissingStateFile } = require('./helpers/registry-audit');
const h = require('./helpers/m0-sandbox');

function git(args) {
  return execFileSync('git', args, { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();
}

describe('isRuntimeArtifact：运行时工件判定', () => {
  test('锁文件、.codex、.loopx、node_modules、.DS_Store 判为运行时工件', () => {
    for (const p of [
      '.loopx/registry.json.lock',
      '.loopx/goals/loopx-workflow-oss/ACTIVE_GOAL_STATE.md.lock',
      '.codex/goals/hard-guard-feature/ACTIVE_GOAL_STATE.md',
      'node_modules/typescript/index.js',
      'docs/.DS_Store',
      'some/dir/file.lock',
    ]) {
      assert.strictEqual(isRuntimeArtifact(p), true, `${p} 应判为运行时工件`);
    }
  });

  test('普通源码/文档/配置路径判为非运行时工件', () => {
    for (const p of [
      'bin/loopx-flow',
      'skills/code-review/scripts/ingest-to-loopx-quality.js',
      'tests/unit/env-governance.test.js',
      'specs/features/env-governance/05-evidence.md',
      'docs/adr/0007-environment-governance.md',
      'package.json',
    ]) {
      assert.strictEqual(isRuntimeArtifact(p), false, `${p} 不应判为运行时工件`);
    }
  });

  test('空路径与反斜杠路径按运行时工件处理/归一化', () => {
    assert.strictEqual(isRuntimeArtifact(''), true);
    assert.strictEqual(isRuntimeArtifact('.codex\\goals\\x.md'), true);
    assert.strictEqual(isRuntimeArtifact('src\\app.js'), false);
  });
});

describe('committedScopeFiles：证据 refs 只取已提交 exact scope', () => {
  test('返回的文件全部来自已提交 diff，且不含运行时工件', () => {
    const base = git(['rev-parse', 'origin/main']).trim();
    const files = committedScopeFiles(base);
    assert.ok(Array.isArray(files), '应返回数组');
    for (const f of files) {
      assert.strictEqual(isRuntimeArtifact(f), false, `已提交 scope 中不应含运行时工件: ${f}`);
    }
    const committed = git(['diff', '--name-only', `${base}...HEAD`]).split('\n').filter(Boolean);
    for (const f of files) {
      assert.ok(committed.includes(f), `${f} 必须来自 ...HEAD 已提交范围`);
    }
  });

  test('不包含工作区未提交改动（INV-ENV-2）', () => {
    const base = git(['rev-parse', 'origin/main']).trim();
    const dirty = git(['diff', '--name-only', base]).split('\n').filter(Boolean);
    const committed = new Set(git(['diff', '--name-only', `${base}...HEAD`]).split('\n').filter(Boolean));
    const workingTreeOnly = dirty.filter((f) => !committed.has(f));
    const files = committedScopeFiles(base);
    for (const f of workingTreeOnly) {
      assert.ok(!files.includes(f), `工作区专属文件不得进入证据 refs: ${f}`);
    }
  });

  test('无 baseCommit 或非法 baseCommit 时安全返回空数组，不抛异常', () => {
    assert.deepStrictEqual(committedScopeFiles(''), []);
    assert.deepStrictEqual(committedScopeFiles('0000000000000000000000000000000000000000'), []);
  });
});

describe('运行时工件隔离（INV-ENV-3）', () => {
  test('.gitignore 覆盖 .loopx/**/*.lock 与 .loopx/goals/', () => {
    const ignore = fs.readFileSync(path.join(PROJECT_ROOT, '.gitignore'), 'utf8');
    assert.ok(
      /^\/?\.loopx\/\*?$/m.test(ignore) || (/^\.loopx\/\*\*\/\*\.lock$/m.test(ignore) && /^\.loopx\/goals\/$/m.test(ignore)),
      '应忽略整个 .loopx/ 目录（含 /.loopx/* 受限白名单）或覆盖 .loopx/**/*.lock 与 .loopx/goals/',
    );
    assert.match(ignore, /^\.codex\/$/m, '应忽略 .codex 私有状态');
    for (const probe of ['.loopx/goals/g1/state.md', '.loopx/tmp/a.lock', '.loopx/cache/reviews/1@abc.json']) {
      const res = spawnSync('git', ['check-ignore', '-q', probe], { cwd: PROJECT_ROOT });
      assert.strictEqual(res.status, 0, `git check-ignore 必须命中 ${probe}`);
    }
  });

  test('git ls-files 中不含 .codex/ 或 .loopx 锁文件', () => {
    const tracked = git(['ls-files']).split('\n').filter(Boolean);
    const leaked = tracked.filter(
      (f) => f.startsWith('.codex/') || /^\.loopx\/.*\.lock$/.test(f) || /^\.loopx\/goals\//.test(f),
    );
    assert.deepStrictEqual(leaked, [], `运行时工件不得被跟踪: ${leaked.join(', ')}`);
  });
});

describe('doctor 控制面与 API 预算检查契约（REQ-ENV-1/2）', () => {
  const script = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/core.js'), 'utf8');
  const doctorSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/doctor.js'), 'utf8');

  test('doctor 调用 cmdDoctor 且包含四类控制面检查', () => {
    assert.match(script, /async function cmdDoctor/, '应定义 cmdDoctor');
    assert.match(script, /require\(['"]\.\/doctor['"]\)/, 'doctor 主流程应委托给 lib/workflows/doctor.js');
    assert.match(doctorSrc, /runtime root 不一致/, '应检查 route 一致性');
    assert.match(doctorSrc, /半迁移残留/, '应检查 ~/.loopx 半迁移残留');
    assert.match(doctorSrc, /缺 state_file/, '应检查 registry goal 完整性');
    assert.match(doctorSrc, /运行时工件仍被 Git 跟踪/, '应检查运行时工件跟踪面');
  });

  test('API 预算检查以官方上限 50% 为基线（INV-ENV-5）', () => {
    assert.match(doctorSrc, /core_limit \/ 2|baseline=\$\(\( core_limit \/ 2 \)\)/, 'core 基线应为 limit/2');
    assert.match(doctorSrc, /50% 安全基线/, '应打印 50% 基线');
    assert.match(doctorSrc, /900 points\/min|80 content\/min|500 content\/h/, '应说明 secondary/content 官方上限');
    assert.match(doctorSrc, /40 content\/min|250 content\/h/, '应说明 50% content 基线');
  });

  test('缺失 gh / loopx 时降级为 WARN 而非崩溃（INV-ENV-4）', () => {
    assert.match(doctorSrc, /未检测到 gh CLI，跳过 API 预算检查/);
    assert.match(doctorSrc, /无法评估 API 预算/);
  });

  test('doctor 恢复 preflight / change-quality / 分支保护诊断（REQ-ENV-1/2）', () => {
    assert.match(doctorSrc, /preflight-check\.sh/, 'doctor 必须执行 preflight 哨兵');
    assert.match(doctorSrc, /Preflight 前置体检失败/, 'preflight 失败必须 fail-closed');
    assert.match(doctorSrc, /change-quality 资格/, '必须诊断 change-quality 资格');
    assert.match(doctorSrc, /setup-branch-protection\.sh/, '必须检查分支保护');
    assert.match(doctorSrc, /validateAuthConfig/, '授权配置必须校验后才宣称合法');
  });

  test('doctor 在 preflight 失败时 fail-closed（非 0 + 诊断）', async () => {
    const dir = h.makeSandbox('doctor-preflight-');
    try {
      fs.writeFileSync(
        path.join(dir, 'scripts/preflight-check.sh'),
        '#!/usr/bin/env bash\necho PREFLIGHT_BROKEN >&2\nexit 3\n',
        { mode: 0o755 },
      );
      const { runDoctor } = require('../../lib/workflows/doctor');
      let out = '';
      let err = '';
      const status = await runDoctor({
        projectRoot: dir,
        workflowRoot: dir,
        env: { ...process.env, HOME: dir, LOOPX_REGISTRY: '' },
        stdout: (s) => { out += s; },
        stderr: (s) => { err += s; },
      });
      assert.notStrictEqual(status, 0, 'preflight 失败时 doctor 必须非 0');
      assert.match(out + err, /Preflight 前置体检失败/);
    } finally {
      h.cleanup(dir);
    }
  });
});

describe('registry goal 完整性规则（sandbox fixture）', () => {
  test('带 state_file 的 goal 视为完整', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-governance-registry-'));
    const registryFile = path.join(dir, 'registry.json');
    try {
      fs.writeFileSync(registryFile, JSON.stringify({
        schema_version: '0.1',
        goals: [{
          id: 'valid-goal',
          state_file: '.loopx/goals/valid-goal/ACTIVE_GOAL_STATE.md'
        }]
      }, null, 2));
      const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
      assert.deepStrictEqual(goalsMissingStateFile(registry), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('缺 state_file 的 orphan goal 会被规则识别', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-governance-registry-'));
    const registryFile = path.join(dir, 'registry.json');
    try {
      fs.writeFileSync(registryFile, JSON.stringify({
        schema_version: '0.1',
        goals: [{ id: 'orphan-goal' }]
      }, null, 2));
      const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
      assert.deepStrictEqual(goalsMissingStateFile(registry), ['orphan-goal']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('.gitignore 凭据 / AI 工具目录 / 测试产出收口（Issue #21）', () => {
  const ignore = fs.readFileSync(path.join(PROJECT_ROOT, '.gitignore'), 'utf8');

  test('凭据忽略规则完整，且示例模板保留白名单', () => {
    assert.match(ignore, /^\.env$/m, '必须忽略 .env');
    assert.match(ignore, /^\.env\.\*$/m, '必须忽略 .env.*');
    assert.match(ignore, /^!\.env\.example$/m, '必须白名单 .env.example');
    assert.match(ignore, /^!\.env\.template$/m, '必须白名单 .env.template');
    for (const probe of ['.env', '.env.local', '.env.production']) {
      assert.strictEqual(spawnSync('git', ['check-ignore', '-q', probe], { cwd: PROJECT_ROOT }).status, 0, `${probe} 应被忽略`);
    }
    for (const probe of ['.env.example', '.env.template']) {
      assert.notStrictEqual(spawnSync('git', ['check-ignore', '-q', probe], { cwd: PROJECT_ROOT }).status, 0, `${probe} 必须可入库`);
    }
  });

  test('AI 工具目录与测试产出目录全部忽略', () => {
    for (const [rule, probe] of [
      ['.claude/', '.claude/settings.json'],
      ['.cursor/', '.cursor/rules.md'],
      ['orbital/', 'orbital/skills/x.md'],
      ['test-results/', 'test-results/result.xml'],
      ['playwright-report/', 'playwright-report/index.html'],
    ]) {
      assert.ok(ignore.split('\n').includes(rule), `缺少忽略规则 ${rule}`);
      assert.strictEqual(spawnSync('git', ['check-ignore', '-q', probe], { cwd: PROJECT_ROOT }).status, 0, `${probe} 应被忽略`);
    }
  });

  test('根目录审计临时工件不新增忽略项（ADR-0014 统一收敛于 .loopx/tmp）', () => {
    for (const probe of ['l1-review-evidence.md', 'ocr-audit-report.json']) {
      assert.notStrictEqual(spawnSync('git', ['check-ignore', '-q', probe], { cwd: PROJECT_ROOT }).status, 0, `${probe} 不应被根目录规则忽略`);
    }
  });

  test('动态实验：新增敏感/工具/测试产物后 git status 无未跟踪泄漏（隔离沙箱）', () => {
    // 严禁在 PROJECT_ROOT 增删文件：开发者/Agent 本地可能存在真实 .claude/、.cursor/
    // 与凭据，清理时递归删除会直接销毁宿主配置。改为隔离临时 Git 仓库复刻规则。
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'env-governance-test-'));
    const run = (args) => spawnSync('git', args, { cwd: sandbox, encoding: 'utf8' });
    try {
      fs.copyFileSync(path.join(PROJECT_ROOT, '.gitignore'), path.join(sandbox, '.gitignore'));
      assert.strictEqual(run(['init', '-q']).status, 0, '沙箱 git init 失败');
      assert.strictEqual(run(['add', '.gitignore']).status, 0, '沙箱内 .gitignore 应可暂存');

      for (const [rel, body] of [
        ['.env', 'TOKEN=redacted\n'],
        ['.env.local', 'TOKEN=redacted\n'],
        ['.claude/settings.json', '{}\n'],
        ['.cursor/rules.md', '# rules\n'],
        ['test-results/probe.xml', '<testsuite/>\n'],
        ['playwright-report/index.html', '<html></html>\n'],
      ]) {
        const abs = path.join(sandbox, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, body);
      }

      const res = run(['status', '--porcelain', '--untracked-files=all']);
      assert.strictEqual(res.status, 0, res.stderr);
      const leaked = res.stdout.split('\n').filter((line) => line.startsWith('??'));
      assert.deepStrictEqual(leaked, [], `忽略规则泄漏未跟踪文件:\n${leaked.join('\n')}`);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test('存量 ACTIVE_STATE.md 已移出 Git 跟踪面（ADR-0008 项 1）', () => {
    const tracked = git(['ls-files']).split('\n').filter((f) => /(^|\/)ACTIVE_STATE\.md$/.test(f));
    assert.deepStrictEqual(tracked, [], `运行态 ACTIVE_STATE.md 不得被跟踪: ${tracked.join(', ')}`);
  });
});
