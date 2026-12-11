// @ts-check
'use strict';

/**
 * Same-HEAD + tree_oid clean-tree gate-results receipt short-circuit (ADR-0031).
 * Receipts are only written by a real gate execution (`gate-results-finalize`);
 * there is deliberately no standalone "write passed" entry point.
 */
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ACCEPTABLE_TREE_NODES, LAYERS, refsOfRole } = require('../domain/acceptable-tree');

/** @param {Buffer|string} data */
function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * ADR-0034 D1: content digest of a single ref (file or tracked directory).
 * Uses working-tree bytes; gate receipts are only honoured on a clean tree, so
 * this is deterministic for the delivered commit.
 * @param {string} root
 * @param {string} ref
 * @returns {string | null}
 */
function readRefDigest(root, ref) {
  const abs = path.join(root, ref);
  let entries = [];
  try {
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      return `file:${sha256(fs.readFileSync(abs))}`;
    }
  } catch (_) {
    // not a plain file; fall through to tracked-directory handling
  }
  let listed;
  try {
    listed = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', ref], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (_) {
    return null;
  }
  const files = listed.split('\0').map((s) => s.trim()).filter(Boolean).sort();
  if (files.length === 0) return null;
  entries = files.map((file) => {
    try {
      return [file, sha256(fs.readFileSync(path.join(root, file)))];
    } catch (_) {
      return [file, 'missing'];
    }
  });
  return `dir:${sha256(JSON.stringify(entries))}`;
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
 * @returns {string}
 */
function computeAcceptableTreeSourceDigest(root, nodes = ACCEPTABLE_TREE_NODES) {
  const parts = [];
  for (const node of nodes) {
    if (node.layer !== LAYERS.L1_QUICK && node.layer !== LAYERS.L1_PREMERGE) continue;
    const refs = [...refsOfRole(node.checker), ...refsOfRole(node.input_refs)];
    for (const ref of refs) {
      if (isDocOnlyRef(ref)) continue;
      const digest = readRefDigest(root, ref);
      if (digest == null) continue;
      parts.push([node.id, ref, digest]);
    }
  }
  for (const ref of EXTRA_SOURCE_REFS) {
    if (isDocOnlyRef(ref)) continue;
    const digest = readRefDigest(root, ref);
    if (digest == null) continue;
    parts.push(['<source>', ref, digest]);
  }
  parts.sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : a[0] + a[1] > b[0] + b[1] ? 1 : 0));
  return sha256(JSON.stringify(parts));
}

/** @param {string} root */
function acceptableTreeReceiptDir(root) {
  return path.join(root, '.loopx', 'state', 'acceptable-tree');
}

/**
 * Read every runtime node receipt under `.loopx/state/acceptable-tree/`.
 * @param {string} root
 * @returns {Record<string, any>}
 */
function readAcceptableTreeReceipts(root) {
  const dir = acceptableTreeReceiptDir(root);
  const out = {};
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return out; }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (data && data.node_id) out[data.node_id] = data;
    } catch (_) {}
  }
  return out;
}

/**
 * @param {string} projectRoot
 * @returns {{ clean: boolean, head: string, tree: string }}
 */
function repoTreeFingerprint(projectRoot) {
  try {
    const status = execFileSync('git', ['-C', projectRoot, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
    const head = execFileSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const tree = execFileSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
    return { clean: status === '', head, tree };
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
 * @returns {{ hit: boolean, head?: string, gates?: Array<any>, source?: string }}
 */
function readValidGateReceipt(projectRoot, scope) {
  if (process.env.LOOPX_GATE_CACHE === 'off') return { hit: false };
  const fp = repoTreeFingerprint(projectRoot);
  if (!fp.clean || !fp.head || !fp.tree) return { hit: false };
  const activeDigest = computeAcceptableTreeSourceDigest(projectRoot);
  const candidates = scope ? [gateReceiptPath(projectRoot, scope), gateReceiptPath(projectRoot)] : [gateReceiptPath(projectRoot)];
  for (const file of candidates) {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!d || d.schema_version !== 'loopx_flow_gate_results_v0') continue;
      const gates = Array.isArray(d.gates) ? d.gates : [];
      const required = ['typecheck', 'lint', 'build', 'test'];
      const allPassed = required.every((name) => gates.some((/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0));
      if (!allPassed) continue;
      // ADR-0034 D1: same source digest is sufficient even when HEAD/tree moved
      // (e.g. a pure docs commit), because the code/config/contract bytes are
      // byte-identical and the recorded gates still describe them.
      if (d.acceptable_tree_source_digest && activeDigest && String(d.acceptable_tree_source_digest) === activeDigest) {
        return { hit: true, head: fp.head, gates, source: 'acceptable-tree-digest' };
      }
      if (String(d.head || '').toLowerCase() !== fp.head.toLowerCase()) continue;
      if (String(d.tree_oid || '').toLowerCase() !== fp.tree.toLowerCase()) continue;
      return { hit: true, head: fp.head, gates, source: 'head-tree' };
    } catch (_) {}
  }
  return { hit: false };
}

if (require.main === module) {
  const [cmd, rootArg, scopeArg] = process.argv.slice(2);
  const root = path.resolve(rootArg || process.cwd());
  if (cmd === 'check-hit') {
    const res = readValidGateReceipt(root, scopeArg || '');
    if (res.hit) {
      process.stdout.write(JSON.stringify(res) + '\n');
      process.exit(0);
    }
    process.exit(1);
  }
  process.exit(2);
}

module.exports = {
  repoTreeFingerprint,
  gateReceiptPath,
  readValidGateReceipt,
  computeAcceptableTreeSourceDigest,
  isDocOnlyRef,
  EXTRA_SOURCE_REFS,
  acceptableTreeReceiptDir,
  readAcceptableTreeReceipts,
  readRefDigest,
};
