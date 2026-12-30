// @ts-check
'use strict';

/**
 * Deterministic `<=80KB` diff sharder with lossless ordered continuation shards
 * and fail-closed `oversized_unit` policy (ADR-0034 Goal 5 Option B / REQ-REVIEW-9).
 *
 * Pure zero-I/O module: depends only on `node:crypto` so it can be split into
 * an independent external repository without modification.
 */

const crypto = require('node:crypto');

const DEFAULT_MAX_SHARD_BYTES = 80 * 1024;

/** @param {string} s */
function sha256(s) {
  return crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
}

/**
 * Split a unified git diff into file-level units, further splitting oversized
 * multi-hunk files at `@@` hunk boundaries before falling back to ordered
 * continuation shards for indivisible oversized hunks (e.g. a 100KB literal).
 * @param {string} diff
 * @returns {Array<{ unit_id: string, file: string, content: string, bytes: number }>}
 */
function parseDiffUnits(diff) {
  const raw = String(diff || '');
  if (!raw.trim()) return [];
  const fileBlocks = raw.split(/(?=^diff --git )/m).filter((c) => c.startsWith('diff --git '));
  /** @type {Array<{ unit_id: string, file: string, content: string, bytes: number }>} */
  const units = [];
  for (const block of fileBlocks) {
    const firstLine = block.split('\n', 1)[0];
    const m = /^diff --git a\/(.+?) b\/(.+?)$/.exec(firstLine);
    const file = m ? m[2].trim() : 'unknown';
    const hunkParts = block.split(/(?=^@@ )/m);
    if (hunkParts.length <= 2) {
      units.push({ unit_id: file, file, content: block, bytes: Buffer.byteLength(block, 'utf8') });
      continue;
    }
    const header = hunkParts[0];
    const hunks = hunkParts.slice(1);
    for (let i = 0; i < hunks.length; i += 1) {
      const text = i === 0 ? `${header}${hunks[i]}` : `${header}${hunks[i]}`;
      units.push({
        unit_id: `${file}#hunk-${i + 1}`,
        file,
        content: text,
        bytes: Buffer.byteLength(text, 'utf8'),
      });
    }
  }
  return units;
}

/**
 * Split a single UTF-8 string into lossless byte-bounded slices strictly `<= maxBytes`,
 * never splitting in the middle of a multi-byte UTF-8 character.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {Array<{ slice: string, byte_range: [number, number], bytes: number }>}
 */
function sliceUtf8ByBytes(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  const out = [];
  let offset = 0;
  while (offset < buf.length) {
    let end = Math.min(offset + maxBytes, buf.length);
    // Avoid splitting inside a multi-byte UTF-8 continuation byte (10xxxxxx).
    while (end > offset && end < buf.length && (buf[end] & 0xc0) === 0x80) {
      end -= 1;
    }
    if (end === offset) end = Math.min(offset + maxBytes, buf.length);
    const slice = buf.subarray(offset, end).toString('utf8');
    out.push({ slice, byte_range: /** @type {[number, number]} */ ([offset, end]), bytes: end - offset });
    offset = end;
  }
  return out;
}

/**
 * Shard a unified git diff into bounded `<= maxShardBytes` shards.
 *
 * For indivisible units larger than `maxShardBytes`:
 * - When `allowContinuation !== false` (default): emits ordered continuation
 *   shards strictly `<= maxShardBytes` carrying `unit_id`, `part_index`,
 *   `part_total`, `byte_range`, and `sha256` of the full unit for lossless reassembly.
 * - When `allowContinuation === false`: fails closed with `status: 'oversized_unit'`.
 *
 * @param {string} diff
 * @param {{ maxShardBytes?: number, allowContinuation?: boolean }} [opts]
 */
function shardDiff(diff, opts = {}) {
  const maxBytes = Number.isFinite(opts.maxShardBytes) && Number(opts.maxShardBytes) > 0
    ? Math.floor(Number(opts.maxShardBytes))
    : DEFAULT_MAX_SHARD_BYTES;
  const allowContinuation = opts.allowContinuation !== false;
  const units = parseDiffUnits(diff);
  /** @type {any[]} */
  const shards = [];
  /** @type {string[]} */
  const continuationUnits = [];

  let curFiles = [];
  let curUnits = [];
  let curContent = '';
  let curBytes = 0;

  const flushStandard = () => {
    if (!curUnits.length) return;
    shards.push({
      shard_id: `shard-${shards.length + 1}`,
      kind: 'standard',
      files: [...new Set(curFiles)],
      unit_ids: curUnits,
      bytes: curBytes,
      sha256: sha256(curContent),
      content: curContent,
    });
    curFiles = [];
    curUnits = [];
    curContent = '';
    curBytes = 0;
  };

  for (const unit of units) {
    if (unit.bytes > maxBytes) {
      flushStandard();
      if (!allowContinuation) {
        return {
          ok: false,
          status: /** @type {'oversized_unit'} */ ('oversized_unit'),
          error: `OVERSIZED_UNIT: ${unit.unit_id} (${unit.bytes} bytes > limit ${maxBytes}) 且策略禁止有序续片`,
          oversized_unit: { unit_id: unit.unit_id, file: unit.file, bytes: unit.bytes, limit: maxBytes },
          shards: [],
          continuation_units: [],
        };
      }
      const parts = sliceUtf8ByBytes(unit.content, maxBytes);
      const fullSha = sha256(unit.content);
      continuationUnits.push(unit.unit_id);
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        shards.push({
          shard_id: `shard-${shards.length + 1}`,
          kind: 'continuation',
          unit_id: unit.unit_id,
          file: unit.file,
          part_index: i + 1,
          part_total: parts.length,
          byte_range: part.byte_range,
          bytes: part.bytes,
          sha256: fullSha,
          content: part.slice,
        });
      }
      continue;
    }

    if (curUnits.length > 0 && curBytes + unit.bytes > maxBytes) {
      flushStandard();
    }
    curFiles.push(unit.file);
    curUnits.push(unit.unit_id);
    curContent += unit.content;
    curBytes += unit.bytes;
  }
  flushStandard();

  return {
    ok: true,
    status: /** @type {'ok'} */ ('ok'),
    shards,
    continuation_units: continuationUnits,
  };
}

/**
 * Losslessly reassemble ordered continuation shards for a given `unit_id` and
 * verify part continuity + full-unit SHA-256 integrity (fail-closed).
 * @param {any[]} shards
 * @param {string} unitId
 * @returns {{ ok: boolean, error?: string, content: string, sha256: string, bytes: number }}
 */
function reassembleContinuationShards(shards, unitId) {
  const parts = (Array.isArray(shards) ? shards : [])
    .filter((s) => s && s.kind === 'continuation' && s.unit_id === unitId)
    .sort((a, b) => Number(a.part_index) - Number(b.part_index));
  if (!parts.length) {
    return { ok: false, error: `CONTINUATION_MISSING: 未找到 ${unitId} 的续片`, content: '', sha256: '', bytes: 0 };
  }
  const expectedTotal = Number(parts[0].part_total);
  if (!Number.isInteger(expectedTotal) || parts.length !== expectedTotal) {
    return { ok: false, error: `CONTINUATION_INCOMPLETE: 期望 ${expectedTotal} 片，实际 ${parts.length} 片`, content: '', sha256: '', bytes: 0 };
  }
  let expectedOffset = 0;
  let content = '';
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (Number(p.part_index) !== i + 1) {
      return { ok: false, error: `CONTINUATION_ORDER_ERROR: 缺少 part_index=${i + 1}`, content: '', sha256: '', bytes: 0 };
    }
    if (!Array.isArray(p.byte_range) || Number(p.byte_range[0]) !== expectedOffset) {
      return { ok: false, error: `CONTINUATION_RANGE_GAP: part ${i + 1} byte_range 起点不连续`, content: '', sha256: '', bytes: 0 };
    }
    expectedOffset = Number(p.byte_range[1]);
    content += String(p.content || '');
  }
  const actualSha = sha256(content);
  if (parts[0].sha256 && actualSha !== parts[0].sha256) {
    return { ok: false, error: `CONTINUATION_SHA_MISMATCH: 重组摘要不匹配`, content: '', sha256: actualSha, bytes: 0 };
  }
  return { ok: true, content, sha256: actualSha, bytes: Buffer.byteLength(content, 'utf8') };
}

module.exports = {
  DEFAULT_MAX_SHARD_BYTES,
  parseDiffUnits,
  shardDiff,
  reassembleContinuationShards,
};
