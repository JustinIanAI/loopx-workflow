const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '../../scripts/docs-static-check.js');

function sh(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-docs-static-'));
  sh(dir, ['init', '-q']);
  sh(dir, ['config', 'user.email', 'test@example.com']);
  sh(dir, ['config', 'user.name', 'test']);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'base']);
  const base = sh(dir, ['rev-parse', 'HEAD']);
  return { dir, base };
}

function run(dir, base, head, extra = []) {
  const r = spawnSync(process.execPath, [SCRIPT, '--repo', dir, '--base', base, '--head', head, '--json', ...extra], {
    encoding: 'utf8',
  });
  return { code: r.status, json: JSON.parse(r.stdout.trim() || '{}'), stderr: r.stderr };
}

test('passes a clean docs-only change', () => {
  const { dir, base } = makeRepo({ 'docs/a.md': '# A\n\n[ok](b.md)\n', 'docs/b.md': '# B\n' });
  fs.appendFileSync(path.join(dir, 'docs/a.md'), '\nmore\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'docs']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 0, JSON.stringify(r.json));
  assert.strictEqual(r.json.ok, true);
  assert.strictEqual(r.json.docs_only, true);
  assert.strictEqual(r.json.checks.length, 3);
});

test('fails a dead relative link', () => {
  const { dir, base } = makeRepo({ 'docs/a.md': '# A\n' });
  fs.appendFileSync(path.join(dir, 'docs/a.md'), '\n[bad](missing.md)\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'docs']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 1);
  assert.match(r.json.errors.join(';'), /死链/);
});

test('fails undefined ADR/REQ references', () => {
  const { dir, base } = makeRepo({ 'docs/prd/loopx-workflow.md': '- **REQ-KNOWN-1**\n', 'docs/a.md': '# A\n' });
  fs.appendFileSync(path.join(dir, 'docs/a.md'), '\nADR-9999 and REQ-NOT-EXIST-9\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'docs']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 1);
  assert.match(r.json.errors.join(';'), /ADR-9999/);
  assert.match(r.json.errors.join(';'), /REQ-NOT-EXIST-9/);
});

test('Accepted ADR requires an adr-accepted entry for this head', () => {
  const { dir, base } = makeRepo({ 'docs/adr/0099-test.md': '- **状态**：Proposed\n- **日期**：2026-11-29\n' });
  fs.writeFileSync(path.join(dir, 'docs/adr/0099-test.md'), '- **状态**：Accepted\n- **日期**：2026-11-29\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'accept']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const denied = run(dir, base, head);
  assert.strictEqual(denied.code, 1);
  assert.match(denied.json.errors.join(';'), /adr-accepted/);
  const allowed = run(dir, base, head, ['--adr-accepted', 'docs/adr/0099-test.md']);
  assert.strictEqual(allowed.code, 0, JSON.stringify(allowed.json));
});

test('fails malformed table and unclosed fence', () => {
  const { dir, base } = makeRepo({ 'docs/a.md': '# A\n' });
  fs.appendFileSync(path.join(dir, 'docs/a.md'), '\n| a | b |\n|---|---|\n| 1 |\n\n```\nunclosed\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'bad']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 1);
  assert.match(r.json.errors.join(';'), /表格列数/);
  assert.match(r.json.errors.join(';'), /围栏未闭合/);
});

test('reads the reviewed head tree, not the current working tree', () => {
  const { dir, base } = makeRepo({ 'docs/a.md': '# A\n' });
  fs.writeFileSync(path.join(dir, 'docs/a.md'), '# A\n\n[bad](missing.md)\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'bad head']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  // 评审者在工作树里“修好”该文件，但被审 head 仍然有死链：必须失败。
  fs.writeFileSync(path.join(dir, 'docs/a.md'), '# A\n\n[ok](a.md)\n');
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 1);
  assert.match(r.json.errors.join(';'), /死链/);
});

test('accepts ADR status followed by a parenthetical note', () => {
  const { dir, base } = makeRepo({ 'docs/adr/0098-x.md': '- **状态**：Proposed（待 Gate2）\n- **日期**：2026-11-29\n' });
  fs.appendFileSync(path.join(dir, 'docs/adr/0098-x.md'), '\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'adr']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 0, JSON.stringify(r.json));
});

test('returns 3 when the diff contains code', () => {
  const { dir, base } = makeRepo({ 'docs/a.md': '# A\n' });
  fs.writeFileSync(path.join(dir, 'bin.js'), 'console.log(1)\n');
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-qm', 'code']);
  const head = sh(dir, ['rev-parse', 'HEAD']);
  const r = run(dir, base, head);
  assert.strictEqual(r.code, 3);
  assert.strictEqual(r.json.docs_only, false);
});
