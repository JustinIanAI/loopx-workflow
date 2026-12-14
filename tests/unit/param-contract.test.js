'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { buildChangeQualityVerifyArgs } = require('../../lib/workflows/merge');
const { parseFlags } = require('../../lib/workflows/pr');

test('change-quality verify argv keeps --goal-id and --base-ref values paired', () => {
  assert.deepStrictEqual(
    buildChangeQualityVerifyArgs('g', '/repo', 'origin/main'),
    ['change-quality', 'verify', '--goal-id', 'g', '--repo-path', '/repo', '--base-ref', 'origin/main', '--format', 'json'],
  );
  assert.deepStrictEqual(
    buildChangeQualityVerifyArgs('g', '/repo'),
    ['change-quality', 'verify', '--goal-id', 'g', '--repo-path', '/repo', '--format', 'json'],
  );
});

test('pr parseFlags forwards unknown option values without stealing positionals', () => {
  const parsed = parseFlags(['feat', '--label', 'keep', '--assignee=me', '--draft'], {
    passthrough: [], '--draft': false,
  });
  assert.deepStrictEqual(parsed.positional, ['feat']);
  assert.deepStrictEqual(parsed.passthrough, ['--label', 'keep', '--assignee=me']);
  assert.strictEqual(parsed['--draft'], true);
});

test('unknown boolean gh flags do not swallow following positionals', () => {
  const parsed = parseFlags(['feat', '--web'], { passthrough: [] });
  assert.deepStrictEqual(parsed.positional, ['feat']);
  assert.deepStrictEqual(parsed.passthrough, ['--web']);
});
