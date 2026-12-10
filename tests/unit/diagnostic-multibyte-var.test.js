const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');

test('Issue #160: remaining shell scripts have no unbraced $var followed by non-ASCII chars and bash -uc prints diagnostic', () => {
  const bad = [];
  const shells = ['lib/paths.sh', ...fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => f.endsWith('.sh')).map((f) => `scripts/${f}`)];
  for (const rel of shells) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    src.split('\n').forEach((line, idx) => {
      const m = line.match(/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/g);
      if (m) bad.push(`${rel}:L${idx + 1}: ${m.join(', ')}`);
    });
  }
  assert.deepStrictEqual(bad, [], `Found unbraced $var before non-ASCII char: ${bad.join('; ')}`);

  // Behavioral bash -uc check matching the exact failing diagnostic pattern
  const r = spawnSync('bash', ['-uc', 'gid="g-1"; verify_ok="false"; echo "严格收据未通过（ok=${verify_ok:-false}, goal=${gid}）。"'], {
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /goal=g-1）。/);
  assert.doesNotMatch(r.stderr, /unbound variable/);
});
