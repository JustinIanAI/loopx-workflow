// @ts-check
'use strict';

/**
 * Pure JSON entrypoint for the built-in zero-dependency Layer 1 review
 * prefilter tool layer (ADR-0034 Goal 5 Option B / REQ-REVIEW-9).
 *
 * Strictly read-only on `repoRoot`, zero coupling to `lib/workflows/**`,
 * and trivially extractable to a standalone `loopx extension` repository.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_MAX_SHARD_BYTES, shardDiff, reassembleContinuationShards } = require('./sharder');
const {
  PREFILTER_SEVERITIES,
  expandOneHopDependencies,
  buildReuseCandidates,
  classifyPrefilterSignals,
} = require('./context-expander');

const LOCAL_PREFILTER_SCHEMA = 'loopx_review_prefilter_v1';

/**
 * Run deterministic `<10s` read-only Layer 1 review prefilter.
 * @param {{
 *   repoRoot?: string,
 *   diff?: string,
 *   changedFiles?: string[],
 *   maxShardBytes?: number,
 *   allowContinuation?: boolean,
 *   workDir?: string,
 * }} opts
 */
function runLocalPrefilter(opts = {}) {
  const t0 = Date.now();
  const repoRoot = String(opts.repoRoot || '').trim();
  const diff = String(opts.diff || '');
  const changedFiles = Array.isArray(opts.changedFiles) ? opts.changedFiles.filter(Boolean) : [];

  const sharded = shardDiff(diff, {
    maxShardBytes: opts.maxShardBytes,
    allowContinuation: opts.allowContinuation,
  });
  if (!sharded.ok) {
    return {
      schema_version: LOCAL_PREFILTER_SCHEMA,
      mode: 'local_tool_layer',
      read_only: true,
      ok: false,
      status: sharded.status,
      error: sharded.error,
      oversized_unit: sharded.oversized_unit,
      shards: [],
      continuation_units: [],
      one_hop_neighbors: [],
      reuse_candidates: [],
      reuse_candidates_md: '',
      signals: [],
      elapsed_ms: Date.now() - t0,
    };
  }

  const expanded = expandOneHopDependencies({ repoRoot, changedFiles });
  const reuse = buildReuseCandidates({ repoRoot, diff, changedFiles });
  const signals = classifyPrefilterSignals(diff);

  const result = {
    schema_version: LOCAL_PREFILTER_SCHEMA,
    mode: 'local_tool_layer',
    read_only: true,
    ok: true,
    status: 'ok',
    shards: sharded.shards.map(({ content: _omit, ...meta }) => meta),
    shard_count: sharded.shards.length,
    continuation_units: sharded.continuation_units,
    one_hop_neighbors: expanded.neighbors,
    one_hop_fallback: expanded.fallback,
    reuse_candidates: reuse.candidates,
    reuse_candidates_md: reuse.markdown,
    signals,
    elapsed_ms: Date.now() - t0,
  };

  if (opts.workDir && fs.existsSync(opts.workDir)) {
    try {
      fs.writeFileSync(path.join(opts.workDir, 'prefilter-manifest.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      fs.writeFileSync(path.join(opts.workDir, 'reuse-candidates.md'), reuse.markdown, 'utf8');
    } catch (_) {}
  }

  return result;
}

module.exports = {
  LOCAL_PREFILTER_SCHEMA,
  DEFAULT_MAX_SHARD_BYTES,
  PREFILTER_SEVERITIES,
  runLocalPrefilter,
  shardDiff,
  reassembleContinuationShards,
  expandOneHopDependencies,
  buildReuseCandidates,
  classifyPrefilterSignals,
};
