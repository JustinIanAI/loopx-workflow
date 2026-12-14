'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FlowContext } = require('../../lib/workflows/runtime');
const { runOcrStep } = require('../../lib/workflows/check');

test('runOcrStep invokes the OC review shell script through runShellModule', () => {
  let captured = null;
  const ctx = {
    runShellModule: (rel, args) => { captured = { rel, args }; return { status: 0, stdout: 'ok', stderr: '' }; },
    out: () => {}, errt: () => {},
  };
  assert.strictEqual(runOcrStep(ctx, 'origin/main', 'feat', '/tmp/gates.json'), 0);
  assert.deepStrictEqual(captured, { rel: 'skills/open-code-review/tools/run-ocr.sh', args: ['origin/main', 'feat', '/tmp/gates.json'] });
});

test('runShellModule executes an arbitrary shell script with bash, not node', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-module-'));
  try {
    const script = path.join(dir, 'probe.sh');
    fs.writeFileSync(script, '#!/usr/bin/env bash\necho OCR_VIA_BASH\n');
    const ctx = new FlowContext({ cwd: dir, env: { ...process.env, LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp') } });
    const r = ctx.runShellModule(script);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /OCR_VIA_BASH/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
