// @ts-check
'use strict';

/**
 * Host-side `slow_lane` concurrent Map-Reduce review template (ADR-0013 Goal 4 S2 / REQ-REVIEW-8).
 *
 * Partitions large/high-risk diffs into deterministic bounded shards (`<=80KB`)
 * plus a cross-slice integration shard and an independent read-only `adversary`
 * shard, runs shard mappers with bounded concurrency, and deterministically
 * reduces/deduplicates findings and coverage (fail-closed on any shard error
 * or `approval_gap > 0`).
 */

const SLOW_LANE_PLAN_SCHEMA = 'loopx_slow_lane_plan_v1';
const DEFAULT_MAX_SHARD_BYTES = 80 * 1024;
const DEFAULT_CONCURRENCY = 3;

/**
 * Split a unified git diff into per-file sections with byte sizes.
 * @param {string} diff
 * @returns {Array<{ file: string, chunk: string, bytes: number }>}
 */
function splitFileChunks(diff) {
  const raw = String(diff || '');
  if (!raw.trim()) return [];
  const chunks = raw.split(/(?=^diff --git )/m).filter((c) => c.startsWith('diff --git '));
  return chunks.map((chunk) => {
    const header = chunk.split('\n', 1)[0];
    const m = /^diff --git a\/(.+?) b\/(.+?)$/.exec(header);
    const file = m ? m[2].trim() : 'unknown';
    return { file, chunk, bytes: Buffer.byteLength(chunk, 'utf8') };
  });
}

/**
 * Build deterministic `slow_lane` Map-Reduce shard plan.
 * @param {{
 *   pr?: number | string,
 *   headOid?: string,
 *   diff?: string,
 *   files?: string[],
 *   maxShardBytes?: number,
 * }} opts
 */
function planSlowLaneShards(opts = {}) {
  const maxBytes = Number.isFinite(opts.maxShardBytes) && Number(opts.maxShardBytes) > 0
    ? Number(opts.maxShardBytes)
    : DEFAULT_MAX_SHARD_BYTES;
  const fileChunks = splitFileChunks(opts.diff || '');
  const fallbackFiles = Array.isArray(opts.files) ? opts.files.filter(Boolean) : [];
  const items = fileChunks.length
    ? fileChunks
    : fallbackFiles.map((file) => ({ file, chunk: '', bytes: 0 }));

  /** @type {Array<{ shard_id: string, kind: 'diff_slice'|'cross_slice'|'adversary', files: string[], bytes: number }>} */
  const shards = [];
  let curFiles = [];
  let curBytes = 0;

  const flush = () => {
    if (!curFiles.length) return;
    shards.push({
      shard_id: `slice-${shards.length + 1}`,
      kind: 'diff_slice',
      files: curFiles,
      bytes: curBytes,
    });
    curFiles = [];
    curBytes = 0;
  };

  for (const item of items) {
    if (curFiles.length > 0 && curBytes + item.bytes > maxBytes) flush();
    curFiles.push(item.file);
    curBytes += item.bytes;
    if (curBytes >= maxBytes) flush();
  }
  flush();

  const allFiles = items.map((x) => x.file);
  shards.push({
    shard_id: 'cross-slice-check',
    kind: 'cross_slice',
    files: allFiles,
    bytes: 0,
  });
  shards.push({
    shard_id: 'adversary-counterexample',
    kind: 'adversary',
    files: allFiles,
    bytes: 0,
  });

  return {
    schema_version: SLOW_LANE_PLAN_SCHEMA,
    pr: opts.pr != null ? Number(opts.pr) : null,
    head_oid: String(opts.headOid || '').toLowerCase(),
    max_shard_bytes: maxBytes,
    total_files: allFiles.length,
    shards,
  };
}

/**
 * Execute `slow_lane` shards with bounded concurrency and fail-closed reduce.
 * @param {{
 *   shards: Array<{ shard_id: string, kind: string, files: string[], bytes: number }>,
 *   universeFiles?: string[],
 *   concurrency?: number,
 *   mapFn: (shard: { shard_id: string, kind: string, files: string[], bytes: number }) => Promise<{ findings?: any[], covered_units?: string[] }>,
 * }} opts
 */
async function runSlowLaneMapReduce(opts) {
  const shards = Array.isArray(opts && opts.shards) ? opts.shards : [];
  if (!shards.length) {
    return {
      ok: false,
      errors: ['SLOW_LANE_EMPTY_SHARDS: 缺少可执行的 slow_lane 分片'],
      findings: [],
      covered_units: [],
      uncovered_units: [],
      approval_gap: 0,
      shard_results: [],
    };
  }
  const concurrency = Math.max(1, Math.min(8, Number(opts.concurrency) || DEFAULT_CONCURRENCY));
  /** @type {Array<{ shard_id: string, ok: boolean, error?: string, findings: any[], covered_units: string[] }>} */
  const results = new Array(shards.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < shards.length) {
      const idx = cursor;
      cursor += 1;
      const shard = shards[idx];
      try {
        const res = await opts.mapFn(shard);
        results[idx] = {
          shard_id: shard.shard_id,
          ok: true,
          findings: Array.isArray(res && res.findings) ? res.findings : [],
          covered_units: Array.isArray(res && res.covered_units) ? res.covered_units : [],
        };
      } catch (err) {
        results[idx] = {
          shard_id: shard.shard_id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          findings: [],
          covered_units: [],
        };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, shards.length) }, () => worker()));

  /** @type {string[]} */
  const errors = [];
  const seenFindings = new Set();
  const findings = [];
  const coveredSet = new Set();

  for (const r of results) {
    if (!r || !r.ok) {
      errors.push(`SLOW_LANE_SHARD_FAILED(${r ? r.shard_id : 'unknown'}): ${(r && r.error) || 'unknown error'}`);
      continue;
    }
    for (const u of r.covered_units) coveredSet.add(String(u));
    for (const f of r.findings) {
      if (!f || typeof f !== 'object') continue;
      const key = `${String(f.file || '')}|${f.line == null ? '-' : f.line}|${String(f.summary || '')}`;
      if (seenFindings.has(key)) continue;
      seenFindings.add(key);
      findings.push(f);
    }
  }

  const universe = Array.isArray(opts.universeFiles) && opts.universeFiles.length
    ? [...new Set(opts.universeFiles.map(String))]
    : [...new Set(shards.filter((s) => s.kind === 'diff_slice').flatMap((s) => s.files))];
  const uncovered = universe.filter((u) => !coveredSet.has(u));
  if (uncovered.length > 0) {
    errors.push(`SLOW_LANE_APPROVAL_GAP: 存在 ${uncovered.length} 个未覆盖单元 (${uncovered.join(', ')})`);
  }

  return {
    ok: errors.length === 0,
    errors,
    findings,
    covered_units: [...coveredSet].sort(),
    uncovered_units: uncovered.sort(),
    approval_gap: uncovered.length,
    shard_results: results,
  };
}

module.exports = {
  SLOW_LANE_PLAN_SCHEMA,
  DEFAULT_MAX_SHARD_BYTES,
  DEFAULT_CONCURRENCY,
  planSlowLaneShards,
  runSlowLaneMapReduce,
};
