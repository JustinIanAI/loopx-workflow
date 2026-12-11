'use strict';
/**
 * Issue #163：release-approve --prepare 对纯文档 ADR PR 缺失 adr-accepted 模板行。
 *
 * 口径必须与 scripts/docs-static-check.js 一致：只看 PR diff 中的 docs/adr/*.md，
 * 且该 ADR 在 PR head 上的状态为 Accepted 时才要求 Owner 授权行；
 * 不再强依赖 Feature/Issue PR 才有的 loopx-impact 标记。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/m0-sandbox');

const HEAD = 'c'.repeat(40);
const PR = 7;

const ACCEPTED_ADR = '# ADR-0023: 示例\n\n- **状态**：Accepted\n- **日期**：2026-12-01\n';
const PROPOSED_ADR = '# ADR-0024: 示例\n\n- **状态**：Proposed（讨论中）\n- **日期**：2026-12-01\n';

/**
 * @param {string} dir
 * @param {{ body?: string, files?: string[], adrContents?: Record<string, string> }} opts
 */
function setup(dir, opts = {}) {
  h.writeCapsule(dir, 'gate2');
  h.writeConfig(dir, 'independent');
  const body = opts.body === undefined ? 'no marker' : opts.body;
  const files = opts.files || [];
  h.write(dir, 'pr-body.txt', body);
  h.write(dir, 'pr-files.txt', files.join('\n') + (files.length ? '\n' : ''));
  h.write(dir, 'reviews.json', JSON.stringify(['pr-author', 'COMMENT', 'false', [
    { author: { login: 'reviewer' }, commit: { oid: HEAD }, state: 'APPROVED' },
  ]]));
  const adrContents = opts.adrContents || {};
  for (const [name, content] of Object.entries(adrContents)) h.write(dir, `adr/${name}`, content);

  h.mockGh(dir, `if [[ "$1" == "api" && "$2" == "user" ]]; then echo "owner"; exit 0; fi
if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  args="$*"
  if [[ "$args" == *"--json body"* ]]; then cat "$PWD/pr-body.txt"; exit 0; fi
  if [[ "$args" == *"--json files"* ]]; then cat "$PWD/pr-files.txt"; exit 0; fi
  if [[ "$args" == *"reviews,author,reviewDecision,isDraft"* ]]; then cat "$PWD/reviews.json"; exit 0; fi
  if [[ "$args" == *"state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName"* ]]; then echo "OPEN%%%${HEAD}%feature/gate2%main"; exit 0; fi
  if [[ "$args" == *"isDraft"* ]]; then echo "false"; exit 0; fi
  if [[ "$args" == *"headRefOid"* ]]; then echo "${HEAD}"; exit 0; fi
  if [[ "$args" == *"headRefName"* ]]; then echo "feature/gate2"; exit 0; fi
  exit 0
fi
if [[ "$1" == "api" && "$2" == *"/contents/"* ]]; then
  p="$2"
  case "$p" in
    *0023-x.md*) cat "$PWD/adr/0023-x.md"; exit 0;;
    *0024-y.md*) cat "$PWD/adr/0024-y.md"; exit 0;;
  esac
  exit 1
fi
exit 0
`);
}

function runPrepare(dir) {
  return h.run(dir, ['release-approve', String(PR), '--prepare']);
}

test('无 loopx-impact 标记：diff 中 Accepted ADR 仍生成 adr-accepted 模板行并绑定 head', () => {
  const dir = h.makeSandbox('issue163-accepted-');
  try {
    setup(dir, {
      body: 'no marker',
      files: ['docs/adr/0023-x.md', 'docs/adr/0024-y.md', 'lib/foo.js'],
      adrContents: { '0023-x.md': ACCEPTED_ADR, '0024-y.md': PROPOSED_ADR },
    });
    const r = runPrepare(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /adr-accepted: docs\/adr\/0023-x\.md/);
    assert.doesNotMatch(r.stdout, /adr-accepted: docs\/adr\/0024-y\.md/, 'Proposed ADR 不应要求授权');
    assert.doesNotMatch(r.stdout, /adr-accepted: lib\/foo\.js/, '非 ADR 改动不应生成接受行');
    assert.match(r.stdout, new RegExp('head=' + HEAD));
    assert.doesNotMatch(r.stdout, /gate=2;/, 'independent 模式不得产出 gate=2 评论');
  } finally { h.cleanup(dir); }
});

test('loopx-impact 存在但 contract_impact=none：仍按 diff + head 状态推断 ADR 接受行', () => {
  const dir = h.makeSandbox('issue163-markernone-');
  try {
    setup(dir, {
      body: '<!-- loopx-impact: {"level":"R1","issue":163,"contract_impact":"none","adrs":[],"regression":[],"rollback":"revert"} -->',
      files: ['docs/adr/0023-x.md'],
      adrContents: { '0023-x.md': ACCEPTED_ADR },
    });
    const r = runPrepare(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /adr-accepted: docs\/adr\/0023-x\.md/);
  } finally { h.cleanup(dir); }
});

test('仅有 Proposed ADR / 非 ADR 改动：不产出 adr-accepted 行且命令成功', () => {
  const dir = h.makeSandbox('issue163-skip-');
  try {
    setup(dir, {
      body: 'no marker',
      files: ['docs/adr/0024-y.md', 'lib/foo.js', 'docs/adr/README.md'],
      adrContents: { '0024-y.md': PROPOSED_ADR },
    });
    const r = runPrepare(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /adr-accepted:/);
    assert.match(r.stdout, /未新增\/修改需要 Owner 接受的 ADR/);
  } finally { h.cleanup(dir); }
});

test('保留原有标记路径：contract_impact=changed 的 adrs[] 仍生成接受行', () => {
  const dir = h.makeSandbox('issue163-markerchanged-');
  try {
    setup(dir, {
      body: '<!-- loopx-impact: {"level":"R2","issue":163,"contract_impact":"changed","adrs":["docs/adr/0023-x.md"],"regression":[],"rollback":"revert"} -->',
      files: ['docs/adr/0023-x.md'],
      adrContents: { '0023-x.md': ACCEPTED_ADR },
    });
    const r = runPrepare(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /adr-accepted: docs\/adr\/0023-x\.md/);
  } finally { h.cleanup(dir); }
});

test('head 上无法读取 ADR 内容：跳过而非凭空生成接受行', () => {
  const dir = h.makeSandbox('issue163-unreadable-');
  try {
    setup(dir, {
      body: 'no marker',
      files: ['docs/adr/0023-x.md'],
      adrContents: {}, // gh api contents 对未知路径返回非 0
    });
    const r = runPrepare(dir);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /adr-accepted:/);
  } finally { h.cleanup(dir); }
});
