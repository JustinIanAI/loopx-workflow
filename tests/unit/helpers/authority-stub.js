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
const lockPath = `${statePath}.lock`;
const sleepSync = (ms) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
function withStateLock(fn) {
  let fd = -1;
  const deadline = Date.now() + 10000;
  while (fd < 0) {
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      if (Date.now() > deadline) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        throw new Error(`authority-stub lock timeout: ${lockPath}`);
      }
      sleepSync(5);
    }
  }
  try {
    let state = { sources: [], writes: [], calls: [] };
    try { if (fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (_) {}
    if (!Array.isArray(state.sources)) state.sources = [];
    if (!Array.isArray(state.writes)) state.writes = [];
    if (!Array.isArray(state.calls)) state.calls = [];
    const res = fn(state);
    const tmp = `${statePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, statePath);
    return res;
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}
const out = (obj) => { process.stdout.write(JSON.stringify(obj) + '\n'); };
const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

if (process.env.FAKE_AUTH_UNSUPPORTED === '1') {
  if (cmd === 'authority-sources') { out({ ok: true }); process.exit(0); }
}

const sourceId = String(flags['--source-id'] || '');
const isDryRun = Boolean(flags['--dry-run']);
const isMutation = cmd === 'register-authority-source' || cmd === 'update-authority-source';
let delayMs = Number(process.env.FAKE_AUTH_DELAY_MS || 0) || 0;
if (process.env.FAKE_AUTH_DELAY_MAP) {
  try {
    const map = JSON.parse(process.env.FAKE_AUTH_DELAY_MAP);
    if (map && typeof map[sourceId] === 'number') delayMs = map[sourceId];
  } catch (_) {}
}
if (isMutation && delayMs > 0) {
  withStateLock((state) => {
    const key = isDryRun ? 'active_dry_run' : 'active_writes';
    const maxKey = isDryRun ? 'max_concurrent_dry_run' : 'max_concurrent_writes';
    state[key] = (Number(state[key]) || 0) + 1;
    state[maxKey] = Math.max(Number(state[maxKey]) || 0, state[key]);
  });
  sleepSync(delayMs);
} else if (delayMs > 0) {
  sleepSync(delayMs);
}

const failSources = new Set(String(process.env.FAKE_AUTH_FAIL_SOURCE || '').split(',').map((s) => s.trim()).filter(Boolean));
const outcome = withStateLock((state) => {
  if (isMutation && delayMs > 0) {
    const key = isDryRun ? 'active_dry_run' : 'active_writes';
    state[key] = Math.max(0, (Number(state[key]) || 1) - 1);
  }
  state.calls.push({ cmd, source_id: sourceId, dry_run: isDryRun });
  if (state.calls.length > 500) state.calls = state.calls.slice(-500);

  if (process.env.FAKE_AUTH_FAIL === cmd || (sourceId && failSources.has(sourceId))) {
    return { err: `simulated ${cmd} failure (${sourceId || 'all'})` };
  }

  if (cmd === 'authority-sources') {
    const goalId = String(flags['--goal-id'] || '');
    const offset = Number(flags['--offset'] || 0);
    const limit = Math.min(100, Math.max(1, Number(flags['--limit'] || 100)));
    const all = state.sources.filter((s) => !goalId || !s.goal_id || s.goal_id === goalId).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const page = all.slice(offset, offset + limit);
    const next = offset + page.length < all.length ? offset + page.length : null;
    return {
      ok: {
        ok: true, goal_id: goalId, read_only: true, source_count: all.length, matched_count: all.length,
        returned_count: page.length, offset, limit, next_offset: next, sources: page,
      },
    };
  }

  if (cmd === 'register-authority-source') {
    const goalId = String(flags['--goal-id'] || '');
    if (!SOURCE_ID.test(sourceId)) return { err: `source_id must start with an alphanumeric character and contain only letters, numbers, '.', '_' or '-'` };
    const fake = process.env.FAKE_AUTH_LEAK_RAW === '1';
    const entry = {
      goal_id: goalId, id: sourceId,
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
    if (isDryRun) return { ok: { ok: true, written: false, dry_run: true, source_id: sourceId } };
    state.sources = state.sources.filter((s) => s.id !== sourceId);
    state.sources.push(entry);
    state.sources.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    state.writes.push({ action: 'register', source_id: sourceId });
    return { ok: { ok: true, written: true, source_id: sourceId } };
  }

  if (cmd === 'update-authority-source') {
    const existing = state.sources.find((s) => s.id === sourceId);
    if (!existing) return { err: `source_id is not registered: ${sourceId}` };
    if (isDryRun) return { ok: { ok: true, written: false, dry_run: true, source_id: sourceId } };
    for (const key of ['freshness', 'owner_status', 'gate_status', 'revision']) {
      const flag = `--${key.replace('_', '-')}`;
      if (flags[flag] !== undefined) existing[key] = flags[flag];
    }
    state.writes.push({ action: 'update', source_id: sourceId });
    return { ok: { ok: true, written: true, source_id: sourceId } };
  }

  return { err: `unsupported stub command: ${cmd || '(none)'}` };
});

if (outcome.err) fail(outcome.err);
out(outcome.ok);
process.exit(0);
