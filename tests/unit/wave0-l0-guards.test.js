'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runRatchet, measureTree } = require('../../scripts/l0-ratchet');

const ROOT = path.resolve(__dirname, '../..');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-l0-guards-'));
  execFileSync('git', ['-C', dir, 'init', '-b', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'a.js'), 'function alpha() { return 1; }\nmodule.exports = { alpha };\n');
  const m = measureTree(dir);
  fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
    schema_version: 1,
    current_wave: 0,
    scope: ['lib/**'],
    modules: m,
  }, null, 2) + '\n');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'base'], { stdio: 'ignore' });
  return dir;
}

test('l0-ratchet --base-ref rejects silently raising an existing module baseline', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, 'lib', 'a.js'), 'function alpha() { return 1; }\nfunction beta() { return 2; }\nmodule.exports = { alpha, beta };\n');
    const m = measureTree(dir);
    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1,
      current_wave: 0,
      scope: ['lib/**'],
      modules: m,
    }, null, 2) + '\n');
    const res = runRatchet(dir, { baseRef: 'main' });
    assert.equal(res.ok, false);
    assert.match(res.violations.join('\n'), /禁止无依据抬高阈值/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('l0-ratchet --base-ref allows new module with zero slack and rejects padded slack', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, 'lib', 'new-mod.js'), 'function fresh() { return 42; }\nmodule.exports = { fresh };\n');
    const exact = measureTree(dir);
    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1,
      current_wave: 0,
      scope: ['lib/**'],
      modules: exact,
    }, null, 2) + '\n');
    const okRes = runRatchet(dir, { baseRef: 'main' });
    assert.equal(okRes.ok, true, okRes.violations.join('\n'));

    const padded = structuredClone(exact);
    padded['lib/new-mod.js'].lines += 5;
    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({
      schema_version: 1,
      current_wave: 0,
      scope: ['lib/**'],
      modules: padded,
    }, null, 2) + '\n');
    const badRes = runRatchet(dir, { baseRef: 'main' });
    assert.equal(badRes.ok, false);
    assert.match(badRes.violations.join('\n'), /必须零余量精确登记/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('arch-guard passes dynamically across all lib/workflows and lib/review modules', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'arch-guard.js')], { encoding: 'utf8' });
  assert.match(out, /0 boundary violations/);
});

test('l0-ratchet --base-ref fails closed when baseRef is missing or candidate baseline is deleted', () => {
  const dir = makeTempRepo();
  try {
    const missingRef = runRatchet(dir, { baseRef: 'nonexistent-ref' });
    assert.equal(missingRef.ok, false);
    assert.match(missingRef.violations.join('\n'), /不可用、解析失败或缺少有效 modules 映射/);

    fs.unlinkSync(path.join(dir, 'slimming-baseline.json'));
    execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'commit', '-m', 'delete baseline'], { stdio: 'ignore' });
    const deletedRes = runRatchet(dir, { baseRef: 'HEAD~1' });
    assert.equal(deletedRes.ok, false);
    assert.match(deletedRes.violations.join('\n'), /缺失（基线文件已被删除）/);

    fs.writeFileSync(path.join(dir, 'slimming-baseline.json'), JSON.stringify({ schema_version: 1 }, null, 2) + '\n');
    execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'commit', '-m', 'baseline without modules'], { stdio: 'ignore' });
    const noModsRes = runRatchet(dir, { baseRef: 'HEAD' });
    assert.equal(noModsRes.ok, false);
    assert.match(noModsRes.violations.join('\n'), /缺少有效 modules 映射/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
