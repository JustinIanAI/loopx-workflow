// @ts-check
'use strict';

/**
 * Same-HEAD + tree_oid clean-tree gate-results receipt short-circuit (ADR-0031).
 * Receipts are only written by a real gate execution (`gate-results-finalize`);
 * there is deliberately no standalone "write passed" entry point.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { VERIFY_TREE_NODES, LAYERS, refsOfRole } = require('../domain/verify-tree');
const { sha256, readHeadAndTree, createIndexDigestReader } = require('../infra/git-index-digest');

/** @typedef {import('../infra/git-index-digest').IndexDigestReader} IndexDigestReader */

/**
 * ADR-0034 D1: content digest of a single ref (file or tracked directory).
 * Uses Git index blob OIDs on clean tracked paths and falls back to working-tree
 * SHA-256 hashing for dirty, untracked, or non-standard entries.
 * @param {string} root
 * @param {string} ref
 * @param {IndexDigestReader} [reader]
 * @returns {string | null}
 */
function readRefDigest(root, ref, reader) {
  return (reader || createIndexDigestReader(root)).readRefDigest(ref);
}

/**
 * Pure documentation refs never affect the four gates. `skills/**` is the
 * exception: ADR-0026 makes skill Markdown an executable contract surface, so a
 * `skills\/**\/*.md` edit must invalidate the gate cache even though it ends in
 * `.md`.
 * @param {string} ref
 */
function isDocOnlyRef(ref) {
  const rel = String(ref || '').replace(/\\/g, '/');
  if (/^\.loopx\//.test(rel)) return true;
  if (/^skills\//.test(rel)) return false;
  if (/^docs\//.test(rel)) return true;
  if (/^specs\/archive\//.test(rel)) return true;
  if (/\.md$/i.test(rel) && !/04-contract\.md$/i.test(rel)) return true;
  return false;
}

// Inputs that the four gates depend on but that no L1 node declares as an
// `input_refs` entry. They are folded into the source digest explicitly:
//   - `package-lock.json` changes the resolved toolchain for every gate;
//   - `.github/**` is the CI definition that actually enforces the gates;
//   - `skills/**` is the ADR-0026 executable contract surface (incl. `*.md`).
const EXTRA_SOURCE_REFS = Object.freeze(['package-lock.json', '.github', 'skills']);

/**
 * Source-scope digest for the gate cache (ADR-0034 D1): covers code/config/contract
 * `checker + input_refs` only, excluding pure docs and runtime/archive paths. A pure
 * `docs/**` change therefore keeps the digest stable and hits the cache at 0ms.
 * `package-lock.json`, `.github/**` and `skills/**` are always folded in (P2-5).
 * @param {string} root
 * @param {any[]} [nodes]
 * @param {{ reader?: IndexDigestReader }} [opts]
 * @returns {string}
 */
function computeVerifyTreeSourceDigest(root, nodes = VERIFY_TREE_NODES, opts = {}) {
  const reader = (opts && opts.reader) || createIndexDigestReader(root);
  const parts = [];
  for (const node of nodes) {
    if (node.layer !== LAYERS.L1_QUICK && node.layer !== LAYERS.L1_PREMERGE) continue;
    const refs = [...refsOfRole(node.checker), ...refsOfRole(node.input_refs)];
    for (const ref of refs) {
      if (isDocOnlyRef(ref)) continue;
      const digest = reader.readRefDigest(ref);
      if (digest == null) continue;
      parts.push([node.id, ref, digest]);
    }
  }
  for (const ref of EXTRA_SOURCE_REFS) {
    if (isDocOnlyRef(ref)) continue;
    const digest = reader.readRefDigest(ref);
    if (digest == null) continue;
    parts.push(['<source>', ref, digest]);
  }
  parts.sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : a[0] + a[1] > b[0] + b[1] ? 1 : 0));
  return sha256(JSON.stringify(parts));
}

/**
 * V1.2.1 KR1: new runtime node receipts live under `.loopx/state/verify-tree/`.
 * `LEGACY_VERIFY_TREE_RECEIPT_DIR` is read-only compatibility for receipts
 * written before the rename; nothing writes there any more.
 * @param {string} root
 */
function verifyTreeReceiptDir(root) {
  return path.join(root, '.loopx', 'state', 'verify-tree');
}

/** @param {string} root */
function legacyVerifyTreeReceiptDir(root) {
  return path.join(root, '.loopx', 'state', 'acceptable-tree');
}

/** @param {string} dir @param {Record<string, any>} out */
function readReceiptsFromDir(dir, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (data && data.node_id) out[data.node_id] = data;
    } catch (_) {}
  }
}

/**
 * Read every runtime node receipt with directory-level authority.
 *
 * Once `.loopx/state/verify-tree/` exists on disk, the worktree has moved to the
 * V1.2.1 layout: ONLY that directory is read. A missing, failed or corrupt node
 * in the new directory never falls back to a stale legacy receipt, so a legacy
 * `passed` file can never produce a split-brain false hit.
 *
 * Only when the new directory does not exist at all (an unmigrated v1.2.0
 * worktree) is the legacy `.loopx/state/acceptable-tree/` directory read; those
 * receipts remain strictly digest-checked by `observeVerifyTree`, so a stale
 * digest projects `stale` rather than a hit.
 * @param {string} root
 * @returns {Record<string, any>}
 */
function readVerifyTreeReceipts(root) {
  const out = {};
  const newDir = verifyTreeReceiptDir(root);
  if (fs.existsSync(newDir)) {
    readReceiptsFromDir(newDir, out);
    return out;
  }
  readReceiptsFromDir(legacyVerifyTreeReceiptDir(root), out);
  return out;
}

/**
 * @param {string} projectRoot
 * @returns {{ clean: boolean, head: string, tree: string }}
 */
function repoTreeFingerprint(projectRoot) {
  try {
    const status = execFileSync('git', ['-C', projectRoot, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return { clean: status === '', ...readHeadAndTree(projectRoot) };
  } catch (_) {
    return { clean: false, head: '', tree: '' };
  }
}

/**
 * @param {string} projectRoot
 * @param {string} [scope]
 * @returns {string}
 */
function gateReceiptPath(projectRoot, scope) {
  const stateDir = path.join(projectRoot, '.loopx', 'state');
  if (!scope) return path.join(stateDir, 'gate-results.json');
  const safe = String(scope).replace(/[^A-Za-z0-9._-]/g, '_');
  return path.join(stateDir, `gate-results-${safe}.json`);
}

/**
 * @param {string} projectRoot
 * @param {string} [scope]
 * @param {{ expectedBridgeKey?: string, reader?: IndexDigestReader }} [opts]
 * @returns {{ hit: boolean, head?: string, tree_oid?: string, gates?: Array<any>, source?: string, source_digest?: string }}
 */
function readValidGateReceipt(projectRoot, scope, opts = {}) {
  if (process.env.LOOPX_GATE_CACHE === 'off') return { hit: false };
  const reader = (opts && opts.reader) || createIndexDigestReader(projectRoot);
  if (!reader.indexAvailable || !reader.isClean) return { hit: false };
  const { head, tree } = readHeadAndTree(projectRoot);
  if (!head || !tree) return { hit: false };
  const activeDigest = computeVerifyTreeSourceDigest(projectRoot, VERIFY_TREE_NODES, { reader });
  const expectedBridgeKey = opts && typeof opts.expectedBridgeKey === 'string' ? opts.expectedBridgeKey : '';
  const candidates = scope ? [gateReceiptPath(projectRoot, scope), gateReceiptPath(projectRoot)] : [gateReceiptPath(projectRoot)];
  for (const file of candidates) {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!d || d.schema_version !== 'loopx_flow_gate_results_v0') continue;
      if (expectedBridgeKey && String(d.bridge_cache_key || '') !== expectedBridgeKey) continue;
      const gates = Array.isArray(d.gates) ? d.gates : [];
      const required = ['typecheck', 'lint', 'build', 'test'];
      const allPassed = required.every((name) => gates.some((/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0));
      if (!allPassed) continue;
      // ADR-0034 D1: same source digest is sufficient even when HEAD/tree moved
      // (e.g. a pure docs commit), because the code/config/contract bytes are
      // byte-identical and the recorded gates still describe them.
      // V1.2.1 KR1 field-level precedence: when the `verify_tree_source_digest`
      // key is present it is the only digest considered — even when empty or
      // mismatched. Only a receipt written before the rename (key absent) may
      // fall back to the legacy `acceptable_tree_source_digest`.
      const hasVerifyDigest = Object.prototype.hasOwnProperty.call(d, 'verify_tree_source_digest');
      const sourceDigest = hasVerifyDigest ? d.verify_tree_source_digest : d.acceptable_tree_source_digest;
      if (sourceDigest && activeDigest && String(sourceDigest) === activeDigest) {
        return {
          hit: true,
          head,
          tree_oid: tree,
          gates,
          source: hasVerifyDigest ? 'verify-tree-digest' : 'acceptable-tree-digest',
          source_digest: activeDigest,
        };
      }
      if (String(d.head || '').toLowerCase() !== head.toLowerCase()) continue;
      if (String(d.tree_oid || '').toLowerCase() !== tree.toLowerCase()) continue;
      return { hit: true, head, tree_oid: tree, gates, source: 'head-tree', source_digest: activeDigest };
    } catch (_) {}
  }
  return { hit: false };
}

module.exports = {
  createIndexDigestReader,
  repoTreeFingerprint,
  gateReceiptPath,
  readValidGateReceipt,
  computeVerifyTreeSourceDigest,
  isDocOnlyRef,
  EXTRA_SOURCE_REFS,
  verifyTreeReceiptDir,
  legacyVerifyTreeReceiptDir,
  readVerifyTreeReceipts,
  readRefDigest,

  // Backward-compatible aliases (pre-v1.2.1 names). New code should use the
  // `verify*` names above.
  computeAcceptanceTreeSourceDigest: computeVerifyTreeSourceDigest,
  acceptanceTreeReceiptDir: verifyTreeReceiptDir,
  readAcceptanceTreeReceipts: readVerifyTreeReceipts,
};
