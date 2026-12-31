'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FlowContext } = require('../../lib/workflows/runtime');
const { runOcrStep } = require('../../lib/workflows/check');

test('runOcrStep invokes direct Node OCR workflow and quality-ingest without run-ocr.sh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-step-'));
  try {
    const fakeBin = path.join(dir, 'bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    const ocrBin = path.join(fakeBin, 'ocr');
    fs.writeFileSync(ocrBin, '#!/usr/bin/env bash\nwhile [[ $# -gt 0 ]]; do\n  if [[ "$1" == "--output" ]]; then printf \'{"comments":[]}\\n\' > "$2"; shift 2; continue; fi\n  shift\ndone\nexit 0\n', { mode: 0o755 });
    let capturedIngest = null;
    const ctx = {
      projectRoot: dir,
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH || ''}`, LOOPX_TMP_DIR: path.join(dir, '.loopx/tmp') },
      runDir: () => path.join(dir, 'run-ocr'),
      runNodeModule: (rel, args) => { capturedIngest = { rel, args }; return { status: 0, stdout: 'ingested', stderr: '' }; },
      out: () => {}, errt: () => {},
    };
    fs.mkdirSync(path.join(dir, 'run-ocr'), { recursive: true });
    assert.strictEqual(runOcrStep(ctx, 'origin/main', 'feat', '/tmp/gates.json'), 0);
    assert.strictEqual(capturedIngest.rel, 'lib/workflows/quality-ingest.js');
    assert.ok(capturedIngest.args.includes('--base-ref'));
    assert.ok(capturedIngest.args.includes('origin/main'));
    assert.ok(capturedIngest.args.includes('--feature'));
    assert.ok(capturedIngest.args.includes('feat'));
    assert.ok(capturedIngest.args.includes('--gate-results'));
    assert.ok(capturedIngest.args.includes('/tmp/gates.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
