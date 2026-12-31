'use strict';
/**
 * W1（TRE-87 / #39）基线止血回归：
 *   - scripts/gate-lint.sh 在 git ls-files 失败时 Fail-Closed（不再静默 exit 0）；
 *   - LINT-01..05 五类门禁的负向突变必红；
 *   - bin/loopx-flow readiness_json_field 容忍非 JSON 前置噪声；
 *   - cmd_pr create 透传 --base 与 passthru 参数；
 *   - register-agent 不再无条件吞错（仅容忍幂等冲突）。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const GATE_LINT = path.join(PROJECT_ROOT, 'scripts/gate-lint.sh');
const LOOPX_FLOW = path.join(PROJECT_ROOT, 'bin/loopx-flow');

function makeSandbox({ git = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-lint-sbx-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  const gate = path.join(root, 'scripts/gate-lint.sh');
  fs.copyFileSync(GATE_LINT, gate);
  fs.chmodSync(gate, 0o755);
  for (const helper of ['lint-runner.js', 'arch-guard.js', 'arch-guard-allowlist.json']) {
    const src = path.join(PROJECT_ROOT, 'scripts', helper);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, 'scripts', helper));
  }
  // Canonical lint-runner implementation lives in lib/packs/loopx-workflow/tools/ (Story-S3 AC-S3-4).
  const packToolsSrc = path.join(PROJECT_ROOT, 'lib/packs/loopx-workflow/tools');
  const packToolsDst = path.join(root, 'lib/packs/loopx-workflow/tools');
  fs.mkdirSync(packToolsDst, { recursive: true });
  for (const tool of ['lint-runner.js', 'l0-ratchet.js']) {
    const src = path.join(packToolsSrc, tool);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(packToolsDst, tool));
  }
  // lint-runner delegates the L0 acceptance rules to lib/infra (ADR-0034 D1).
  fs.mkdirSync(path.join(root, 'lib/infra'), { recursive: true });
  for (const mod of ['acceptance-rules.js', 'syntax-check.js']) {
    const src = path.join(PROJECT_ROOT, 'lib/infra', mod);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, 'lib/infra', mod));
  }
  if (git) execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}

function runGate(root) {
  const env = { ...process.env };
  delete env.GITHUB_BASE_REF;
  delete env.GITHUB_EVENT_NAME;
  delete env.LOOPX_RATCHET_BASE_REF;
  return spawnSync(path.join(root, 'scripts/gate-lint.sh'), [], { cwd: root, encoding: 'utf8', env });
}

function withSandbox(opts, fn) {
  const root = makeSandbox(opts);
  try {
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function writeProbe(root, rel, body, mode = 0o644) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, { mode });
}

describe('gate-lint Fail-Closed 与负向突变守卫', { concurrency: true }, () => {
  test('门禁自身在 bash 3.2 下语法合法（heredoc 内不得含裸反引号）', () => {
    const res = spawnSync('bash', ['-n', GATE_LINT], { encoding: 'utf8' });
    assert.strictEqual(res.status, 0, res.stderr);
  });

  test('干净 Git 沙箱为正向控制：门禁通过', () => {
    withSandbox({}, (root) => {
      const res = runGate(root);
      assert.strictEqual(res.status, 0, `干净沙箱应通过:\n${res.stdout}\n${res.stderr}`);
    });
  });

  test('LINT-05 Fail-Closed：git ls-files 失败时门禁必须非 0（回归 fail-open）', () => {
    withSandbox({ git: false }, (root) => {
      const res = runGate(root);
      assert.strictEqual(res.status, 1, `非 Git 目录必须阻断:\n${res.stdout}\n${res.stderr}`);
      assert.match(res.stdout + res.stderr, /git ls-files 失败/);
    });
  });

  test('LINT-01：Shell 语法错误必红', () => {
    withSandbox({}, (root) => {
      writeProbe(root, 'lib/broken.sh', '#!/bin/bash\nif [ a == b then\n');
      const res = runGate(root);
      assert.strictEqual(res.status, 1);
      assert.match(res.stdout, /语法错误在/);
    });
  });

  test('LINT-02：JavaScript AST 语法错误必红', () => {
    withSandbox({}, (root) => {
      writeProbe(root, 'scripts/broken.js', 'const = ;\n');
      const res = runGate(root);
      assert.strictEqual(res.status, 1);
      assert.match(res.stdout, /JS 语法错误在/);
    });
  });

  test('LINT-03：入口脚本缺失执行位必红', () => {
    withSandbox({}, (root) => {
      writeProbe(root, 'bin/loopx-flow', '#!/bin/bash\nexit 0\n', 0o644);
      const res = runGate(root);
      assert.strictEqual(res.status, 1);
      assert.match(res.stdout, /缺失可执行权限/);
    });
  });

  for (const [label, rel, body, expected] of [
    ['os.tmpdir()', 'lib/probe.js', 'const p = os.tmpdir();\n', '禁止直接调用 os.tmpdir'],
    ['裸 mktemp', 'lib/probe.sh', '#!/bin/bash\nmktemp\n', '禁止裸 mktemp'],
    ['外部 which', 'lib/probe.sh', '#!/bin/bash\nwhich git\n', '禁止外部 which'],
    ['隐式 python3', 'lib/probe.sh', '#!/bin/bash\npython3 x.py\n', '禁止隐式 python3'],
    ['宿主机绝对路径', 'lib/probe.js', 'const p = "/Users/someone/file";\n', '禁止宿主机绝对路径字面量'],
  ]) {
    test(`LINT-04 静态守卫：${label} 必红`, () => {
      withSandbox({}, (root) => {
        writeProbe(root, rel, body);
        const res = runGate(root);
        assert.strictEqual(res.status, 1, `${label} 应被拦截:\n${res.stdout}\n${res.stderr}`);
        assert.match(res.stdout, new RegExp(expected));
      });
    });
  }

  test('LINT-05：受跟踪运行态目录文件必红', () => {
    withSandbox({}, (root) => {
      writeProbe(root, '.loopx/leak.json', '{}\n');
      execFileSync('git', ['add', '-f', '.loopx/leak.json'], { cwd: root });
      const res = runGate(root);
      assert.strictEqual(res.status, 1);
      assert.match(res.stdout, /禁止跟踪运行时\/私有目录文件/);
    });
  });
});

describe('loopx-flow 现码止血', { concurrency: true }, () => {
  test('readiness 非 JSON 前置噪声（含伪大括号）由薄适配层容错提取', () => {
    const { extractFirstJsonObject } = require('../../lib/infra/json');
    const noisy = '[WARN] 前置 {not-json} 噪声 {"ready":true,"blocking_reasons":[]}';
    const ok = extractFirstJsonObject(noisy);
    assert.ok(ok, '必须能提取 JSON');
    assert.strictEqual(ok.ready, true);
    assert.strictEqual(extractFirstJsonObject('no json at all'), null, '无 JSON 时必须解析失败');
  });

  test('Mode A/B readiness 统一经薄适配层 readLoopxJson 解析，核心层不再裸解析', () => {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/workflows/auth-gate.js'), 'utf8');
    const hits = src.match(/readLoopxJson\('pr-review\.merge-readiness'/g) || [];
    assert.strictEqual(hits.length, 2, 'Mode A/B 两处 readiness 必须经适配层协商契约读取');
    assert.doesNotMatch(src, /function readinessJson\(/, '核心层不得保留第二套裸 JSON 解析');
    const adapterSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'lib/adapters/loopx.js'), 'utf8');
    assert.match(adapterSrc, /extractFirstJsonObject/, '噪音前缀容错必须收口在薄适配层');
  });

  test('cmdPr create 透传 --base 与 passthru 参数', () => {
    const { createGhClient } = require('../../lib/adapters/gh');
    const calls = [];
    const gh = createGhClient({ cwd: PROJECT_ROOT, repo: 'o/r', execGh: (args) => { calls.push(args); return { status: 0, stdout: 'url' }; } });
    gh.createPr({ title: 'feat(x): y', base: 'main', body: 'BODY', draft: true, extra: ['--label', 'keep'] });
    assert.deepStrictEqual(calls[0], ['pr', 'create', '--title', 'feat(x): y', '--base', 'main', '--body-file', '-', '--draft', '--label', 'keep']);
  });

  test('register-agent 非幂等失败告警、幂等冲突静默（可执行实测）', () => {
    const { registerAgent } = require('../../lib/workflows/approve');
    let stderr = '';
    const makeCtx = (status, output) => ({ errt: (s) => { stderr += s; }, loopxRun: () => ({ status, stdout: output, stderr: '' }) });
    stderr = '';
    const nonIdem = registerAgent(makeCtx(1, 'network timeout'), 'g', 'a');
    assert.strictEqual(nonIdem.ok, false);
    assert.match(stderr, /register-agent 失败（非幂等冲突/);
    stderr = '';
    const idem = registerAgent(makeCtx(1, 'agent already registered'), 'g', 'a');
    assert.strictEqual(idem.idempotent, true);
    assert.strictEqual(stderr, '');
  });
});
