const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { copyWorkflowRuntime } = require('./helpers/copy-workflow-runtime');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

test('copyWorkflowRuntime: A1-A5 syncs bin/loopx-flow, nested lib/**, non-git fallback, excludes temp artifacts, and is idempotent', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-wf-runtime-'));
  try {
    // A1/A5: Real git checkout copy + idempotent overwrite
    const dst1 = path.join(tmp, 'dst1');
    const first = copyWorkflowRuntime(PROJECT_ROOT, dst1);
    assert.ok(first.includes('bin/loopx-flow'));
    assert.ok(first.includes('lib/paths.js'));
    assert.ok(first.includes('lib/capability-probe.js'));
    assert.strictEqual(fs.statSync(path.join(dst1, 'bin/loopx-flow')).mode & 0o111 ? true : false, true);

    const second = copyWorkflowRuntime(PROJECT_ROOT, dst1);
    assert.deepStrictEqual(second, first);

    // A2/A3/A4: Non-git source with nested lib/domain/, temp .loopx/, and extraFiles
    const fakeSrc = path.join(tmp, 'fake-src');
    const dst2 = path.join(tmp, 'dst2');
    fs.mkdirSync(path.join(fakeSrc, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(fakeSrc, 'lib/domain'), { recursive: true });
    fs.mkdirSync(path.join(fakeSrc, 'lib/.loopx'), { recursive: true });
    fs.mkdirSync(path.join(fakeSrc, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fakeSrc, 'bin/loopx-flow'), '#!/usr/bin/env bash\necho ok\n');
    fs.writeFileSync(path.join(fakeSrc, 'lib/domain/sample.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(fakeSrc, 'lib/.loopx/ignored.json'), '{}');
    fs.writeFileSync(path.join(fakeSrc, 'scripts/extra.js'), 'module.exports = 2;\n');

    const copied2 = copyWorkflowRuntime(fakeSrc, dst2, { extraFiles: ['scripts/extra.js'] });
    assert.ok(copied2.includes('lib/domain/sample.js'));
    assert.ok(copied2.includes('scripts/extra.js'));
    assert.strictEqual(fs.existsSync(path.join(dst2, 'lib/.loopx/ignored.json')), false);
    assert.strictEqual(fs.readFileSync(path.join(dst2, 'lib/domain/sample.js'), 'utf8'), 'module.exports = 1;\n');

    // Verify git ls-files branch also tracks nested files when committed
    execFileSync('git', ['init', '-q'], { cwd: fakeSrc });
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: fakeSrc });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: fakeSrc });
    execFileSync('git', ['add', 'bin/loopx-flow', 'lib/domain/sample.js'], { cwd: fakeSrc });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: fakeSrc });
    fs.writeFileSync(path.join(fakeSrc, 'lib/.gitignore'), 'ignored-temp.js\n');
    fs.writeFileSync(path.join(fakeSrc, 'lib/ignored-temp.js'), '// ignored');
    const dst3 = path.join(tmp, 'dst3');
    const copied3 = copyWorkflowRuntime(fakeSrc, dst3);
    assert.ok(copied3.includes('lib/domain/sample.js'));
    assert.strictEqual(copied3.includes('lib/ignored-temp.js'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
