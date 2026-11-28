'use strict';
/**
 * ADR-0024 验收：本地 `.loopx/registry.json` 缺失时，编排器改用 LoopX 自报的运行时 registry。
 *
 * 背景：D1 迁移后权威 registry 在 runtime_root（本机为 `~/.loopx/registry.global.json`），
 * 而 `lib/paths.sh` 的默认值仍是 `<repo>/.loopx/registry.json`。该文件不存在会让
 * `approve|check|merge|issue|integrate|todo` 在入口 fail-closed——人就算在 GitHub 留了
 * `gate=1`/`gate=2` 评论，编排器也跑不起来。
 *
 * 本组用例锁四件事：
 *   A. 本地 registry 存在 → 行为不变，且不额外调用 `loopx --format json status`；
 *   B. 本地缺失 + LoopX 能自报 → 放行，并把自报路径作为 `--registry` 传给后续调用；
 *   C. 本地缺失 + LoopX 报不出 → 仍 fail-closed（不放宽）；
 *   D. 显式 `--registry`/`LOOPX_REGISTRY` 指向不存在的文件 → 仍 fail-closed，且不浪费一次探询。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');

function sandbox() {
  const dir = h.makeSandbox('adr24-');
  const files = {
    calls: path.join(dir, 'loopx-calls.log'),
    status: path.join(dir, 'status.json'),
    statusExit1: path.join(dir, 'status-exit-1'),
    globalRegistry: path.join(dir, 'runtime-root', 'registry.global.json'),
  };
  fs.mkdirSync(path.dirname(files.globalRegistry), { recursive: true });
  fs.writeFileSync(files.globalRegistry, JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
  fs.writeFileSync(files.calls, '');
  h.mockLoopx(dir, [
    'if [[ "$*" == *"--format json status"* ]]; then',
    '  cat "' + files.status + '"',
    '  [[ -f "' + files.statusExit1 + '" ]] && exit 1',
    '  exit 0',
    'fi',
    'if [[ "$1" == "todo" && "$2" == "list" ]]; then echo \'{"goals":[]}\'; exit 0; fi',
    'exit 0',
  ].join('\n'));
  return { dir, files };
}

function setStatus(files, registryPath, schemaVersion = 'loopx_projection_envelope_v0') {
  const envelope = { projection_envelope: { schema_version: schemaVersion } };
  const body = registryPath
    ? { ...envelope, registry: registryPath }
    : { ...envelope, ok: false, goal_count: 0 };
  fs.writeFileSync(files.status, JSON.stringify(body));
}

function calls(files) {
  return fs.readFileSync(files.calls, 'utf8');
}

function dropLocalRegistry(dir) {
  fs.rmSync(path.join(dir, '.loopx/registry.json'), { force: true });
}

test('A. 本地 registry 存在 → 不探询 LoopX，行为与今日一致', () => {
  const { dir, files } = sandbox();
  try {
    setStatus(files, files.globalRegistry);
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const log = calls(files);
    assert.doesNotMatch(log, /--format json status/, '本地 registry 可用时不得多跑一次 status');
    // 编排器内部用 `pwd -P` 规范化路径，macOS 上 /var 会变成 /private/var
    assert.match(log, new RegExp('--registry ' + fs.realpathSync(dir) + '/\\.loopx/registry\\.json'));
  } finally { h.cleanup(dir); }
});

test('B. 本地缺失 + LoopX 自报 → 放行并把自报路径传给后续调用', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    setStatus(files, files.globalRegistry);
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /改用 LoopX 运行时 registry/);
    const log = calls(files);
    assert.match(log, /--format json status/, '必须先向 LoopX 探询默认 registry');
    assert.match(log, new RegExp('--registry ' + files.globalRegistry), '自报路径必须成为后续调用的 --registry');
  } finally { h.cleanup(dir); }
});

test('C. 本地缺失 + LoopX 报不出 registry → 仍 fail-closed', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    setStatus(files, null);
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.notStrictEqual(r.status, 0, '解析不出时必须保持阻断');
    assert.match(r.stderr, /本地 LoopX registry 缺失/);
    assert.doesNotMatch(calls(files), /todo list/, 'fail-closed 时不得执行真实 todo 调用');
  } finally { h.cleanup(dir); }
});

test('E. `loopx status` 报 ok:false 且退出码非 0，但输出了 registry → 仍按输出解析', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    setStatus(files, files.globalRegistry);
    fs.writeFileSync(files.statusExit1, '');
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.strictEqual(r.status, 0, '退出码不是判据，可解析的输出才是：' + r.stdout + r.stderr);
    assert.match(r.stderr, /改用 LoopX 运行时 registry/);
  } finally { h.cleanup(dir); }
});

// H/I 是 #111 复审反对意见的回归锁：评审担心「真实 ok:false 载荷没有 projection_envelope，
// 于是本 PR 声称修的场景仍然 fail-closed」。实测 loopx 2.3.0 的两种 ok:false（registry 内
// 既有契约错误 / registry 文件缺失）都带 projection_envelope.schema_version 与 registry 字段，
// 因此按输出解析成立；真正会被拒的是缺 envelope 的非本机契约载荷。
test('H. 真实 loopx 2.3.0 `ok:false` 载荷（含 projection_envelope + registry）→ 按输出解析放行', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    // 2026-11-29 在 loopx 2.3.0 上实测 `loopx --format json status`（registry 内含既有契约错误，
    // ok:false 且退出码 1）后裁剪到本消费方关心的字段；未改动用例依赖的任何值。
    fs.writeFileSync(files.status, JSON.stringify({
      ok: false,
      registry: files.globalRegistry,
      runtime_root: path.join(dir, '.loopx-runtime'),
      goal_count: 0,
      run_count: 0,
      contract_summary: { errors: 1, warnings: 1, checks: 3 },
      contract_errors: ['registry file does not exist'],
      contract_errors_total_count: 1,
      projection_envelope: {
        schema_version: 'loopx_projection_envelope_v0',
        projection: 'status',
        complete: true,
        alert: false,
      },
    }));
    fs.writeFileSync(files.statusExit1, '');
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.strictEqual(r.status, 0, '真实 ok:false 载荷仍带 envelope，必须按输出解析：' + r.stdout + r.stderr);
    assert.match(r.stderr, /改用 LoopX 运行时 registry/);
    assert.match(calls(files), new RegExp('--registry ' + files.globalRegistry));
  } finally { h.cleanup(dir); }
});

test('I. 载荷缺 projection_envelope（非本机契约）→ fail-closed，禁止只凭 registry 字段放行', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    fs.writeFileSync(files.status, JSON.stringify({ ok: false, registry: files.globalRegistry }));
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.notStrictEqual(r.status, 0, '缺 envelope 的载荷不得被当成功解析');
    assert.match(r.stderr, /schema_version 不在白名单/, '必须给出 schema 诊断');
    assert.doesNotMatch(calls(files), /todo list/, 'fail-closed 时不得执行真实 todo 调用');
  } finally { h.cleanup(dir); }
});

test('D. 显式指定且路径不存在 → fail-closed，且不探询', () => {
  const { dir, files } = sandbox();
  try {
    setStatus(files, files.globalRegistry);
    const missing = path.join(dir, 'nowhere', 'registry.json');
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: missing });
    assert.notStrictEqual(r.status, 0, '显式路径不存在必须阻断');
    assert.match(r.stderr, /显式指定的 LoopX registry 不存在/);
    assert.doesNotMatch(calls(files), /--format json status/, '显式路径错误不应浪费一次探询');
  } finally { h.cleanup(dir); }
});

test('F. `loopx status` 载荷 schema_version 不在白名单 → fail-closed，禁止按旧契约使用 registry', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    // 载荷里确实带 registry，但 envelope 是白名单外的旧契约——不得据此放行（REQ-CAPABILITY-1②）。
    setStatus(files, files.globalRegistry, 'legacy_status_v0');
    const r = h.run(dir, ['todo', 'list'], { LOOPX_REGISTRY: '' });
    assert.notStrictEqual(r.status, 0, '白名单外 schema 必须阻断');
    assert.match(r.stderr, /schema_version 不在白名单/, '必须给出 schema 诊断');
    assert.match(r.stderr, /本地 LoopX registry 缺失/, '随后仍按本地缺失 fail-closed');
    const log = calls(files);
    assert.doesNotMatch(log, new RegExp(files.globalRegistry), '白名单外的 registry 不得被传给后续调用');
    assert.doesNotMatch(log, /todo list/, 'fail-closed 时不得执行真实 todo 调用');
  } finally { h.cleanup(dir); }
});

test('G. doctor：本地缺失但 LoopX 自报可核验 → 显示生效 registry，不再劝人 bootstrap', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    setStatus(files, files.globalRegistry);
    // doctor 的 [1/3] 是前置哨兵脚本；沙箱只放一个通过桩，聚焦控制面一致性这一段。
    fs.writeFileSync(path.join(dir, 'scripts/preflight-check.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    const r = h.run(dir, ['doctor'], { LOOPX_REGISTRY: '' });
    assert.match(r.stdout + r.stderr, /生效 registry = LoopX 自报/, 'doctor 必须复用同一解析口径');
    assert.doesNotMatch(r.stdout + r.stderr, /本地 LoopX registry 缺失/, '能解析出 registry 时不得再报缺失');
  } finally { h.cleanup(dir); }
});

// 显式 --registry 指错时，doctor 必须与 approve/check 同口径 fail-closed——
// 不能凭 LoopX 自报打印绿色「生效 registry」而后续命令全部阻断（#111 复审 minor）。
test('J. doctor：显式 registry 不存在 → 告警「显式指定」且不探询自报', () => {
  const { dir, files } = sandbox();
  try {
    setStatus(files, files.globalRegistry);
    fs.writeFileSync(path.join(dir, 'scripts/preflight-check.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    const missing = path.join(dir, 'nowhere', 'registry.json');
    const r = h.run(dir, ['doctor'], { LOOPX_REGISTRY: missing });
    assert.match(r.stdout + r.stderr, /显式指定的 LoopX registry 不存在/);
    assert.doesNotMatch(r.stdout + r.stderr, /生效 registry = LoopX 自报/, '显式路径错误时不得宣称自报生效');
    // doctor 自身还会运行一次 status 取 runtime_root 做诊断，因此只断言「不据自报宣称生效」，
    // 不断言零探询。
  } finally { h.cleanup(dir); }
});

// #111 复审：doctor 的 registry goal 扫描必须复用「生效 registry」口径。
// 旧实现扫不存在的本地路径 + 硬编码 ~/.loopx，自定义 runtime 下会宣布 A 却扫描 B。
test('K. doctor：registry goal 扫描使用 LoopX 自报的生效文件，而不是不存在的本地路径', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    setStatus(files, files.globalRegistry);
    // 自报 registry 里放一条缺 state_file 的畸形 goal：只有扫描到它才会 WARN。
    fs.writeFileSync(files.globalRegistry, JSON.stringify({
      schema_version: '0.1',
      goals: [{ id: 'broken-goal', display_name: 'broken' }],
    }, null, 2));
    fs.writeFileSync(path.join(dir, 'scripts/preflight-check.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    const r = h.run(dir, ['doctor'], { LOOPX_REGISTRY: '', HOME: dir });
    assert.match(r.stdout + r.stderr, /registry 存在缺 state_file 的 goal/);
    assert.match(r.stdout + r.stderr, new RegExp(files.globalRegistry + '#broken-goal'));
    assert.doesNotMatch(r.stdout + r.stderr, /registry goal 记录完整/);
  } finally { h.cleanup(dir); }
});

// #111 复审 P3：runtime root 比对必须读「生效 registry」的 common_runtime_root，
// 而不是读取可能不存在的本地文件后打印空转绿灯。
test('L. doctor：runtime root 与生效 registry 声明不一致 → WARN；无可比声明值 → 不宣称一致', () => {
  const { dir, files } = sandbox();
  try {
    dropLocalRegistry(dir);
    const declaredRoot = path.join(dir, 'declared-runtime');
    const actualRoot = path.join(dir, 'actual-runtime');
    fs.writeFileSync(files.globalRegistry, JSON.stringify({
      schema_version: '0.1',
      common_runtime_root: declaredRoot,
      goals: [],
    }, null, 2));
    // 自报 registry 存在、但 runtime_root 与它声明的 common_runtime_root 不同：
    // 旧实现 declared_root 恒为空（读不存在的本地文件），会误报「路由一致」。
    fs.writeFileSync(files.status, JSON.stringify({
      projection_envelope: { schema_version: 'loopx_projection_envelope_v0' },
      registry: files.globalRegistry,
      runtime_root: actualRoot,
    }));
    fs.writeFileSync(path.join(dir, 'scripts/preflight-check.sh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    const r = h.run(dir, ['doctor'], { LOOPX_REGISTRY: '', HOME: dir });
    assert.match(r.stdout + r.stderr, /runtime root 不一致/);
    assert.match(r.stdout + r.stderr, new RegExp('生效=.*' + actualRoot));
    assert.match(r.stdout + r.stderr, new RegExp('项目声明=.*' + declaredRoot));
    assert.doesNotMatch(r.stdout + r.stderr, /runtime root 路由一致/);

    // 生效 registry 未声明 common_runtime_root 时没有可比值：只能说明「无法比对」。
    fs.writeFileSync(files.globalRegistry, JSON.stringify({ schema_version: '0.1', goals: [] }, null, 2));
    const r2 = h.run(dir, ['doctor'], { LOOPX_REGISTRY: '', HOME: dir });
    assert.doesNotMatch(r2.stdout + r2.stderr, /runtime root 路由一致/);
    assert.match(r2.stdout + r2.stderr, /无法比对/);
  } finally { h.cleanup(dir); }
});
