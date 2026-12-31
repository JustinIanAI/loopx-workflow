'use strict';

// Coverage for shared immutable test templates in tests/unit/helpers/m0-sandbox.js
// and tests/unit/helpers/hermetic-repo.js, including fallback when env vars are unset.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const m0 = require('./helpers/m0-sandbox');
const hermetic = require('./helpers/hermetic-repo');

test('makeSandbox reuses LOOPX_TEST_SANDBOX_TEMPLATE with a valid baseline commit and keeps template immutable', () => {
  const previous = process.env.LOOPX_TEST_SANDBOX_TEMPLATE;
  const tpl = m0.buildTemplateSandbox();
  let dir = null;

  try {
    const templateHead = execFileSync('git', ['-C', tpl, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const templateMarker = path.join(tpl, 'TEMPLATE_SENTINEL.txt');
    fs.writeFileSync(templateMarker, 'shared-template-marker\n');
    execFileSync('git', ['-C', tpl, 'add', 'TEMPLATE_SENTINEL.txt'], { stdio: 'ignore' });
    execFileSync('git', ['-C', tpl, 'commit', '-qm', 'template-sentinel'], { stdio: 'ignore' });
    const sentinelHead = execFileSync('git', ['-C', tpl, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.notStrictEqual(sentinelHead, templateHead);

    process.env.LOOPX_TEST_SANDBOX_TEMPLATE = tpl;
    assert.strictEqual(m0.getTemplateSandbox(), tpl);

    dir = m0.makeSandbox('m0-shared-tpl-test-');
    assert.notStrictEqual(dir, tpl);
    assert.ok(fs.existsSync(path.join(dir, 'TEMPLATE_SENTINEL.txt')), 'sandbox must be copied from shared template');

    // On Linux and macOS alike, copying the immutable .git preserves the baseline commit
    // without running git init / git commit.
    const copiedHead = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.strictEqual(copiedHead, sentinelHead, 'sandbox HEAD must match shared template baseline commit');
    const status = execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
    assert.strictEqual(status, '', 'fresh sandbox copy must have a clean git working tree');

    // Mutating the sandbox copy must not mutate the shared template.
    fs.writeFileSync(path.join(dir, 'MUTATION.txt'), 'copy-only\n');
    assert.strictEqual(fs.existsSync(path.join(tpl, 'MUTATION.txt')), false);
  } finally {
    if (dir) m0.cleanup(dir);
    if (previous === undefined) delete process.env.LOOPX_TEST_SANDBOX_TEMPLATE;
    else process.env.LOOPX_TEST_SANDBOX_TEMPLATE = previous;
    fs.rmSync(tpl, { recursive: true, force: true });
  }
});

test('makeSandbox falls back to process-local template when LOOPX_TEST_SANDBOX_TEMPLATE is unset', () => {
  const previous = process.env.LOOPX_TEST_SANDBOX_TEMPLATE;
  let dir = null;

  try {
    delete process.env.LOOPX_TEST_SANDBOX_TEMPLATE;
    const localTpl = m0.getTemplateSandbox();
    assert.ok(localTpl && fs.existsSync(localTpl), 'process-local template must be created');

    dir = m0.makeSandbox('m0-fallback-tpl-test-');
    const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.match(head, /^[0-9a-f]{40}$/, 'fallback sandbox must have a valid baseline commit');
    const status = execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
    assert.strictEqual(status, '', 'fallback sandbox must have a clean working tree');
  } finally {
    if (dir) m0.cleanup(dir);
    if (previous === undefined) delete process.env.LOOPX_TEST_SANDBOX_TEMPLATE;
    else process.env.LOOPX_TEST_SANDBOX_TEMPLATE = previous;
  }
});

test('createHermeticRepo reuses LOOPX_TEST_HERMETIC_TEMPLATE, rewrites origin URL, and keeps template untouched', () => {
  const previous = process.env.LOOPX_TEST_HERMETIC_TEMPLATE;
  const tpl = hermetic.buildHermeticTemplate();
  let repo = null;

  try {
    const tplConfigPath = path.join(tpl.root, '.git', 'config');
    const tplConfigBefore = fs.readFileSync(tplConfigPath, 'utf8');
    const tplSentinel = path.join(tpl.root, '.hermetic-shared-sentinel');
    fs.writeFileSync(tplSentinel, 'shared\n');

    process.env.LOOPX_TEST_HERMETIC_TEMPLATE = tpl.root;
    const resolved = hermetic.getHermeticTemplate();
    assert.strictEqual(resolved.root, tpl.root);
    assert.strictEqual(resolved.head, tpl.head);
    assert.strictEqual(resolved.bareOrigin, tpl.bareOrigin);

    repo = hermetic.createHermeticRepo({ prefix: 'hermetic-shared-test-' });
    assert.ok(fs.existsSync(path.join(repo.root, '.hermetic-shared-sentinel')), 'copy must come from shared template');

    const expectedOrigin = path.join(repo.root, '.git', 'hermetic-origin.git');
    const actualOrigin = execFileSync('git', ['-C', repo.root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    assert.strictEqual(actualOrigin, expectedOrigin, 'copied repo origin URL must point to copy bare origin');

    const copyConfig = fs.readFileSync(path.join(repo.root, '.git', 'config'), 'utf8');
    assert.strictEqual(
      copyConfig.includes(tpl.bareOrigin),
      false,
      'copied .git/config must not still reference the shared template bare origin',
    );

    // Mutate the copy and verify the shared template remains untouched.
    fs.writeFileSync(path.join(repo.root, 'COPY_ONLY.txt'), 'mutated\n');
    assert.strictEqual(fs.existsSync(path.join(tpl.root, 'COPY_ONLY.txt')), false);
    assert.strictEqual(fs.readFileSync(tplConfigPath, 'utf8'), tplConfigBefore);
  } finally {
    if (repo) repo.cleanup();
    if (previous === undefined) delete process.env.LOOPX_TEST_HERMETIC_TEMPLATE;
    else process.env.LOOPX_TEST_HERMETIC_TEMPLATE = previous;
    fs.rmSync(tpl.root, { recursive: true, force: true });
  }
});

test('createHermeticRepo falls back to process-local template when LOOPX_TEST_HERMETIC_TEMPLATE is unset', () => {
  const previous = process.env.LOOPX_TEST_HERMETIC_TEMPLATE;
  let repo = null;

  try {
    delete process.env.LOOPX_TEST_HERMETIC_TEMPLATE;
    repo = hermetic.createHermeticRepo({ prefix: 'hermetic-fallback-test-' });
    const expectedOrigin = path.join(repo.root, '.git', 'hermetic-origin.git');
    const actualOrigin = execFileSync('git', ['-C', repo.root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    assert.strictEqual(actualOrigin, expectedOrigin);
  } finally {
    if (repo) repo.cleanup();
    if (previous === undefined) delete process.env.LOOPX_TEST_HERMETIC_TEMPLATE;
    else process.env.LOOPX_TEST_HERMETIC_TEMPLATE = previous;
  }
});
