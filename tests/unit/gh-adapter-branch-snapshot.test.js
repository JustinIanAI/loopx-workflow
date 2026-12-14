'use strict';
/**
 * Regression: `getPrSnapshot(<branchName>)` must return a usable `number`/`url`.
 *
 * The GraphQL primary path keys on a numeric PR number; branch-name callers
 * (Gate1 publication preflight) fall back to `fallbackPrView`. That fallback
 * used to request only `state,mergedAt,reviewDecision,headRefOid,headRefName,
 * baseRefName`, so a real `gh` honoured the compound `--jq` and produced a
 * snapshot with `pr.number === 0` and `pr.url === ''`, making every Gate1
 * preflight report "没有可读的 PR".
 *
 * The stub below emulates the real CLI: it selects the requested `--json`
 * fields and honours the `--jq` expression, unlike older test doubles that
 * ignore both and echo a fixed blob.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGhClient } = require('../../lib/adapters/gh');
const { gate1PublicationPreflight } = require('../../lib/workflows/auth-gate');

const SHA = 'b'.repeat(40);
const PR_URL = 'https://github.com/owner/repo/pull/7';

function ghViewStub(fixture = {}) {
  const values = {
    number: String(fixture.number === undefined ? 7 : fixture.number),
    url: fixture.url === undefined ? PR_URL : fixture.url,
    state: fixture.state === undefined ? 'OPEN' : fixture.state,
    mergedAt: fixture.mergedAt === undefined ? '' : fixture.mergedAt,
    reviewDecision: fixture.reviewDecision === undefined ? 'APPROVED' : fixture.reviewDecision,
    headRefOid: fixture.headRefOid === undefined ? SHA : fixture.headRefOid,
    headRefName: fixture.headRefName === undefined ? 'feature/example' : fixture.headRefName,
    baseRefName: fixture.baseRefName === undefined ? 'main' : fixture.baseRefName,
    isDraft: String(fixture.isDraft === undefined ? true : fixture.isDraft),
    body: fixture.body === undefined ? 'body' : fixture.body,
    reviews: [],
    comments: [],
    files: [],
    author: { login: 'author' },
  };
  return (args) => {
    if (!(args[0] === 'pr' && args[1] === 'view')) return { status: 0, stdout: '' };
    const jsonIdx = args.indexOf('--json');
    const fields = jsonIdx >= 0 ? String(args[jsonIdx + 1] || '').split(',').filter(Boolean) : [];
    const jq = args.includes('--jq') ? String(args[args.indexOf('--jq') + 1] || '') : '';
    // The reviews probe asks for a positional array via `| @json`.
    if (jq.includes('@json')) {
      return { status: 0, stdout: JSON.stringify([values.author.login, values.reviewDecision, values.isDraft, values.reviews]) };
    }
    if (jq.includes('join(')) {
      // Real `gh` returns one value per requested field, joined by the delimiter.
      return { status: 0, stdout: fields.map((f) => String(values[f] === undefined ? '' : values[f])).join('%') };
    }
    if (fields.length === 1) {
      const v = values[fields[0]];
      return { status: 0, stdout: v === undefined || v === null ? '' : String(v) };
    }
    const obj = {};
    for (const f of fields) if (values[f] !== undefined) obj[f] = values[f];
    return { status: 0, stdout: JSON.stringify(obj) };
  };
}

test('getPrSnapshot(branchName) fallback returns pr.number and pr.url', () => {
  const gh = createGhClient({ cwd: process.cwd(), repo: 'owner/repo', execGh: ghViewStub() });
  const snap = gh.getPrSnapshot('feature/example');
  assert.strictEqual(snap.ok, true);
  assert.strictEqual(snap.source, 'rest-fallback');
  assert.strictEqual(snap.pr.number, 7);
  assert.strictEqual(snap.pr.url, PR_URL);
  assert.strictEqual(snap.pr.state, 'OPEN');
  assert.strictEqual(snap.pr.reviewDecision, 'APPROVED');
  assert.strictEqual(snap.pr.headRefOid, SHA);
  assert.strictEqual(snap.pr.headRefName, 'feature/example');
  assert.strictEqual(snap.pr.baseRefName, 'main');
});

test('getPrSnapshot(branchName) keeps legacy percent-joined doubles working', () => {
  // Older test doubles ignore --json/--jq and echo the legacy 6-field layout;
  // the new fields must not corrupt the existing positional mapping.
  const gh = createGhClient({ cwd: process.cwd(), repo: 'owner/repo', execGh: (args) => {
    if (args[0] === 'pr' && args[1] === 'view' && String(args.join(' ')).includes('state,mergedAt')) {
      return { status: 0, stdout: `OPEN%%APPROVED%${SHA}%feature/legacy%main` };
    }
    return { status: 0, stdout: '' };
  } });
  const snap = gh.getPrSnapshot('feature/legacy');
  assert.strictEqual(snap.ok, true);
  assert.strictEqual(snap.pr.state, 'OPEN');
  assert.strictEqual(snap.pr.reviewDecision, 'APPROVED');
  assert.strictEqual(snap.pr.headRefOid, SHA);
  assert.strictEqual(snap.pr.headRefName, 'feature/legacy');
  assert.strictEqual(snap.pr.baseRefName, 'main');
});

test('gate1PublicationPreflight accepts a branch-name snapshot with number/url', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-adapter-branch-snapshot-'));
  try {
    const specDir = path.join(dir, 'specs/features/example');
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(path.join(specDir, '01-decisions.md'), '# decisions\n');
    fs.writeFileSync(path.join(specDir, '04-contract.md'), '# contract\n');
    const messages = [];
    const ctx = {
      projectRoot: dir,
      env: { ...process.env, PATH: process.env.PATH || '' },
      git: (args) => {
        if (args[0] === 'rev-parse') return { status: 0, stdout: SHA };
        if (args[0] === 'ls-remote') return { status: 0, stdout: `${SHA}\trefs/heads/feature/example` };
        return { status: 0, stdout: '' };
      },
      branch: () => 'feature/example',
      gh: createGhClient({ cwd: dir, repo: 'owner/repo', execGh: ghViewStub() }),
      errt: (msg) => messages.push(msg),
    };
    assert.doesNotThrow(() => gate1PublicationPreflight(ctx, 'example'));
    assert.match(messages.join('\n'), /Gate1 发布前置通过: PR #7/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
