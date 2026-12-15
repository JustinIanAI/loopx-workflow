'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { COMMANDS, USAGE, runL0Pipeline } = require('../../lib/workflows/pipeline');

function capture() { let stdout = ''; let stderr = ''; return { stdout: () => stdout, stderr: () => stderr, out: (s) => { stdout += s; }, err: (s) => { stderr += s; } }; }

test('COMMANDS is the single authority for usage and dispatch', () => {
  for (const name of ['feature', 'approve', 'check', 'pr', 'review', 'respond', 'merge', 'close', 'release-approve', 'gate', 'issue', 'integrate', 'doctor', 'status', 'todo', 'help']) {
    assert.ok(COMMANDS[name], `missing command ${name}`);
    assert.ok(USAGE.includes(name), `usage missing ${name}`);
  }
});

test('help and local validation precede capability probes', async () => {
  const c = capture();
  const help = await runL0Pipeline(['--help'], { stdout: c.out, stderr: c.err, env: { ...process.env, PATH: '/usr/bin:/bin' } });
  assert.strictEqual(help, 0);
  assert.match(c.stdout(), /LoopX AI-Native Flow Orchestrator/);
  assert.doesNotMatch(c.stderr(), /能力探针/);

  const c2 = capture();
  const bad = await runL0Pipeline(['review', '12', '--model', 'bad\nid'], { stdout: c2.out, stderr: c2.err, env: { ...process.env, PATH: '/usr/bin:/bin' } });
  assert.strictEqual(bad, 1);
  assert.match(c2.stderr(), /控制字符/);
  assert.doesNotMatch(c2.stderr(), /能力探针|升级契约差异诊断卡/);
});

test('trailing --help never runs a real command or skips gates silently', async () => {
  const c = capture();
  const code = await runL0Pipeline(['review', '189', '--help'], { stdout: c.out, stderr: c.err, env: { ...process.env, PATH: '/usr/bin:/bin' } });
  assert.strictEqual(code, 0);
  assert.match(c.stdout(), /LoopX AI-Native Flow Orchestrator/);
  assert.doesNotMatch(c.stderr(), /能力探针|真实审查/);
});

test('review retired async flags fail closed with exit 2 before capability probe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l0-status-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    for (const flag of ['--async', '--status', '--resume']) {
      const r = spawnSync(process.execPath, [path.join(__dirname, '../../bin/loopx-flow'), 'review', '1', flag], {
        cwd: dir, encoding: 'utf8',
        env: { ...process.env, PATH: '/usr/bin:/bin', LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp') },
      });
      assert.strictEqual(r.status, 2, `${flag}: ${r.stderr}`);
      assert.match(r.stderr, /已退役/);
      assert.match(r.stderr, /--prepare/);
      assert.match(r.stderr, /--submit/);
      assert.doesNotMatch(r.stderr, /能力探针/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
