'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const auth = require('../../../lib/workflows/auth-gate');

const HEAD = '0efab693c9206fbfa2452d045c459167f845d1dd';
const OTHER_HEAD = '3fe87d9f584134fa9fd0a637627a5601593332bc';

function makeCtx(comments, { mode = 'single_owner', acceptedBy = 'JustinIanAI', epoch = '', reviews = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-264-'));
  const cfg = {
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: mode,
    single_owner_risk_acceptance: { accepted_by: acceptedBy, accepted_at: '2026-11-12T09:43:44Z' },
  };
  if (epoch) cfg.authorization_mode_epoch = epoch;
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify(cfg));
  return {
    projectRoot: dir,
    gh: {
      getPrSnapshot: () => ({
        ok: true,
        pr: {
          number: 262,
          headRefOid: HEAD,
          author: { login: acceptedBy },
          comments,
          reviews,
        },
      }),
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('Issue #264: matches release-approve Gate2 comment where head= precedes multiple adr-accepted lines', () => {
  const ctx = makeCtx([
    {
      author: { login: 'JustinIanAI' },
      body: [
        `<!-- loopx-flow:release-authorization:262@${HEAD} -->`,
        `gate=2;mode=single_owner;head=${HEAD};contract_sha=3da2bbeb;principal=JustinIanAI`,
        'adr-accepted: docs/adr/0026-review-governance.md',
        'adr-accepted: docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
      ].join('\r\n'),
    },
  ]);
  try {
    assert.deepEqual(auth.prAdrAcceptedPaths(ctx, 262, HEAD), [
      'docs/adr/0026-review-governance.md',
      'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
    ]);
  } finally { ctx.cleanup(); }
});

test('Issue #264: matches multiple adr-accepted lines sharing one trailing head= (Mode A template)', () => {
  const ctx = makeCtx([
    {
      author: { login: 'JustinIanAI' },
      body: [
        'adr-accepted: docs/adr/0026-review-governance.md',
        'adr-accepted: docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
        `head=${HEAD}`,
      ].join('\n'),
    },
  ]);
  try {
    assert.deepEqual(auth.prAdrAcceptedPaths(ctx, 262, HEAD), [
      'docs/adr/0026-review-governance.md',
      'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
    ]);
  } finally { ctx.cleanup(); }
});

test('Issue #264: matches inline adr-accepted: <path> head=<oid> format', () => {
  const ctx = makeCtx([
    {
      author: { login: 'JustinIanAI' },
      body: [
        `adr-accepted: docs/adr/0026-review-governance.md head=${HEAD}`,
        `adr-accepted: docs/adr/0034-acceptable-tree-and-thin-review-adapter.md head=${HEAD}`,
      ].join('\n'),
    },
  ]);
  try {
    assert.deepEqual(auth.prAdrAcceptedPaths(ctx, 262, HEAD), [
      'docs/adr/0026-review-governance.md',
      'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
    ]);
  } finally { ctx.cleanup(); }
});

test('Issue #264: rejects unauthorized commenter, wrong head, missing epoch, and fenced code blocks', () => {
  const ctx = makeCtx([
    // Unauthorized author
    { author: { login: 'attacker' }, body: `head=${HEAD}\nauthorization_mode_epoch=ep1\nadr-accepted: docs/adr/0026-review-governance.md` },
    // Wrong head
    { author: { login: 'JustinIanAI' }, body: `head=${OTHER_HEAD}\nauthorization_mode_epoch=ep1\nadr-accepted: docs/adr/0026-review-governance.md` },
    // Missing epoch or prefix-colliding epoch (ep10 != ep1) when epoch is configured
    { author: { login: 'JustinIanAI' }, body: `head=${HEAD}\nadr-accepted: docs/adr/0026-review-governance.md` },
    { author: { login: 'JustinIanAI' }, body: `gate=2;head=${HEAD};authorization_mode_epoch=ep10\nadr-accepted: docs/adr/0026-review-governance.md` },
    // Inside fenced code block
    { author: { login: 'JustinIanAI' }, body: '```text\n' + `head=${HEAD}\nauthorization_mode_epoch=ep1\nadr-accepted: docs/adr/0026-review-governance.md\n` + '```' },
  ], { epoch: 'ep1' });
  try {
    assert.deepEqual(auth.prAdrAcceptedPaths(ctx, 262, HEAD), []);
  } finally { ctx.cleanup(); }
});

test('Issue #264: mixed heads in one comment only accepts ADR lines explicitly bound to target head', () => {
  const ctx = makeCtx([
    {
      author: { login: 'JustinIanAI' },
      body: [
        `adr-accepted: docs/adr/0026-review-governance.md head=${OTHER_HEAD}`,
        `adr-accepted: docs/adr/0034-acceptable-tree-and-thin-review-adapter.md head=${HEAD}`,
        'adr-accepted: docs/adr/0035-slimming-guardrails-and-retirement.md',
      ].join('\n'),
    },
  ]);
  try {
    assert.deepEqual(auth.prAdrAcceptedPaths(ctx, 262, HEAD), [
      'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
    ]);
  } finally { ctx.cleanup(); }
});

test('Issue #264: independent mode trusts only Mode A approver and supports trailing head=', () => {
  const ctx = makeCtx([
    { author: { login: 'pr-author' }, body: `adr-accepted: docs/adr/0035-slimming-guardrails-and-retirement.md\nhead=${HEAD}` },
    { author: { login: 'reviewer-b' }, body: `adr-accepted: docs/adr/0026-review-governance.md\nadr-accepted: docs/adr/0034-acceptable-tree-and-thin-review-adapter.md\nhead=${HEAD}` },
  ], {
    mode: 'independent',
    acceptedBy: 'pr-author',
    reviews: [{ author: { login: 'reviewer-b' }, state: 'APPROVED', commit: { oid: HEAD } }],
  });
  try {
    assert.deepEqual(auth.prAdrAcceptedPaths(ctx, 262, HEAD), [
      'docs/adr/0026-review-governance.md',
      'docs/adr/0034-acceptable-tree-and-thin-review-adapter.md',
    ]);
  } finally { ctx.cleanup(); }
});
