'use strict';
/* Minimal stateful LoopX authority-source CLI stub for unit tests. Never stores raw source_ref. */
const fs = require('node:fs');
const crypto = require('node:crypto');

const argv = process.argv.slice(2);
const globalWithValue = new Set(['--registry', '--runtime-root', '--format', '--cli-bin']);
let cmd = '';
let cmdIndex = -1;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (globalWithValue.has(a)) { i += 1; continue; }
  if (!a.startsWith('-')) { cmd = a; cmdIndex = i; break; }
}
const rest = cmdIndex >= 0 ? argv.slice(cmdIndex + 1) : [];
/** @type {Record<string, any>} */
const flags = {};
for (let i = 0; i < rest.length; i += 1) {
  const a = rest[i];
  if (!a.startsWith('--')) continue;
  if (a === '--dry-run' || a === '--no-global-sync') { flags[a] = true; continue; }
  flags[a] = rest[++i] || '';
}
const statePath = process.env.FAKE_AUTH_STATE || '';
if (!statePath) { process.stderr.write('FAKE_AUTH_STATE missing\n'); process.exit(1); }
let state = { sources: [], writes: [], calls: [] };
try { if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (_) {}
if (!Array.isArray(state.sources)) state.sources = [];
if (!Array.isArray(state.writes)) state.writes = [];
if (!Array.isArray(state.calls)) state.calls = [];
const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
const out = (obj) => { process.stdout.write(JSON.stringify(obj) + '\n'); };
const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

if (process.env.FAKE_AUTH_UNSUPPORTED === '1') {
  if (cmd === 'authority-sources') { out({ ok: true }); process.exit(0); }
}
state.calls.push({ cmd, source_id: flags['--source-id'] || '', dry_run: Boolean(flags['--dry-run']) });
if (state.calls.length > 500) state.calls = state.calls.slice(-500);

if (process.env.FAKE_AUTH_FAIL === cmd) {
  save();
  fail(`simulated ${cmd} failure`);
}

if (cmd === 'authority-sources') {
  const goalId = String(flags['--goal-id'] || '');
  const offset = Number(flags['--offset'] || 0);
  const limit = Math.min(100, Math.max(1, Number(flags['--limit'] || 100)));
  const all = state.sources.filter((s) => !goalId || !s.goal_id || s.goal_id === goalId).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const page = all.slice(offset, offset + limit);
  const next = offset + page.length < all.length ? offset + page.length : null;
  save();
  out({
    ok: true, goal_id: goalId, read_only: true, source_count: all.length, matched_count: all.length,
    returned_count: page.length, offset, limit, next_offset: next, sources: page,
  });
  process.exit(0);
}

if (cmd === 'register-authority-source') {
  const goalId = String(flags['--goal-id'] || '');
  const id = String(flags['--source-id'] || '');
  if (!SOURCE_ID.test(id)) fail(`source_id must start with an alphanumeric character and contain only letters, numbers, '.', '_' or '-'`);
  const fake = process.env.FAKE_AUTH_LEAK_RAW === '1';
  const entry = {
    goal_id: goalId, id,
    source_kind: flags['--source-kind'] || '',
    role: flags['--role'] || '',
    freshness: flags['--freshness'] || '',
    owner_status: flags['--owner-status'] || '',
    gate_status: flags['--gate-status'] || '',
    boundary: flags['--boundary'] || 'private_redacted',
    revision: flags['--revision'] || '',
    registered_at: '2026-01-01T00:00:00Z',
    source_ref_kind: 'opaque_ref',
    source_ref_sha256: sha256(flags['--source-ref'] || ''),
    source_ref_redacted: true,
    ...(fake ? { source_ref: flags['--source-ref'] || '' } : {}),
  };
  if (flags['--dry-run']) { save(); out({ ok: true, written: false, dry_run: true, source_id: id }); process.exit(0); }
  state.sources = state.sources.filter((s) => s.id !== id);
  state.sources.push(entry);
  state.sources.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  state.writes.push({ action: 'register', source_id: id });
  save();
  out({ ok: true, written: true, source_id: id });
  process.exit(0);
}

if (cmd === 'update-authority-source') {
  const id = String(flags['--source-id'] || '');
  const existing = state.sources.find((s) => s.id === id);
  if (!existing) fail(`source_id is not registered: ${id}`);
  if (flags['--dry-run']) { save(); out({ ok: true, written: false, dry_run: true, source_id: id }); process.exit(0); }
  for (const key of ['freshness', 'owner_status', 'gate_status', 'revision']) {
    const flag = `--${key.replace('_', '-')}`;
    if (flags[flag] !== undefined) existing[key] = flags[flag];
  }
  state.writes.push({ action: 'update', source_id: id });
  save();
  out({ ok: true, written: true, source_id: id });
  process.exit(0);
}

fail(`unsupported stub command: ${cmd || '(none)'}`);
