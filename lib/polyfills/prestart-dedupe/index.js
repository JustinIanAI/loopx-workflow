'use strict';
/**
 * Read-only, non-blocking prestart semantic dedupe advisory (P4 / AC-S4-3).
 * Never writes repository state and never blocks startup.
 */
const manifest = require('./manifest');
const { resolveCapability, evaluateRetireWhen } = require('../../negotiation');

/**
 * Compute read-only duplicate token overlap advisory between a proposed topic and existing items.
 * @param {string} proposed
 * @param {string[]} [existing]
 * @returns {{ advisory: true, blocking: false, writes_performed: false, matches: Array<{ item: string, overlap: number }> }}
 */
function suggestDuplicates(proposed, existing = []) {
  const tokenize = (s) => {
    const raw = String(s || '').toLowerCase();
    const tokens = new Set(raw.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2));
    // Add CJK character bigrams so pure Chinese titles without spaces match accurately
    const cjk = raw.match(/[\p{Script=Han}]{2,}/gu) || [];
    for (const seg of cjk) {
      for (let i = 0; i < seg.length - 1; i += 1) tokens.add(seg.slice(i, i + 2));
    }
    return tokens;
  };
  const target = tokenize(proposed);
  const matches = [];
  if (target.size > 0) {
    for (const item of existing) {
      const other = tokenize(item);
      if (other.size === 0) continue;
      let shared = 0;
      for (const tok of target) if (other.has(tok)) shared += 1;
      const overlap = shared / Math.max(target.size, other.size);
      if (overlap >= 0.4) matches.push({ item, overlap: Number(overlap.toFixed(3)) });
    }
  }
  matches.sort((a, b) => b.overlap - a.overlap);
  return { advisory: true, blocking: false, writes_performed: false, matches };
}

function resolveWithEnv(facts = {}) {
  const env = facts.env || process.env;
  const swName = manifest.switch.name;
  const switchOverrides = Object.assign({}, facts.switchOverrides || {});
  if (Object.prototype.hasOwnProperty.call(env, swName) && !Object.prototype.hasOwnProperty.call(switchOverrides, swName)) {
    switchOverrides[swName] = env[swName];
  }
  return resolveCapability(manifest, { ...facts, required: false, switchOverrides });
}

module.exports = {
  manifest,
  impl: { suggestDuplicates },
  resolve: resolveWithEnv,
  evaluateRetireWhen: (ctx = {}) => evaluateRetireWhen(manifest, ctx),
};
