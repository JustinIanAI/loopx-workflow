// @ts-check
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/**
 * @typedef {{
 *   readRefDigest: (ref: string) => string | null,
 *   readDigest: (ref: string) => string | null,
 *   isClean: boolean,
 *   indexAvailable: boolean,
 * }} IndexDigestReader
 */

/** @param {Buffer|string} data */
function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** @param {string} ref */
function normalizeDigestRef(ref) {
  const norm = String(ref || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return norm === '.' ? '' : norm;
}

/**
 * Parse `git status --porcelain -z` output into the set of dirty/untracked/deleted paths.
 * Handles rename/copy pairs (`XY NEW\0OLD\0`) so both paths fall back to working-tree reads.
 * @param {string} statusOut
 * @returns {Set<string>}
 */
function parsePorcelainStatusZ(statusOut) {
  /** @type {Set<string>} */
  const dirty = new Set();
  if (!statusOut) return dirty;
  const tokens = statusOut.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = normalizeDigestRef(entry.slice(3));
    if (filePath) dirty.add(filePath);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const origPath = normalizeDigestRef(tokens[i + 1] || '');
      if (origPath) dirty.add(origPath);
      i += 1;
    }
  }
  return dirty;
}

/**
 * Read HEAD commit and tree OIDs in a single `git rev-parse` invocation.
 * @param {string} projectRoot
 * @returns {{ head: string, tree: string }}
 */
function readHeadAndTree(projectRoot) {
  try {
    const out = execFileSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD', 'HEAD^{tree}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split(/\r?\n/);
    return { head: (out[0] || '').trim(), tree: (out[1] || '').trim() };
  } catch (_) {
    return { head: '', tree: '' };
  }
}

/**
 * Create a scoped Git index blob OID digest reader for a single command invocation.
 *
 * Runs `git ls-files -s -z` once to capture tracked path modes and blob OIDs, and
 * `git status --porcelain -z` once to detect dirty, staged, deleted, or untracked
 * paths. Clean standard tracked files (`100644` / `100755`, stage `0`) resolve
 * directly from their cached blob OID with zero working-tree disk I/O. Dirty,
 * deleted, untracked, symlink (`120000`), submodule (`160000`), or unmerged paths
 * fail closed by falling back to working-tree SHA-256 reads (or `'missing'` when
 * a tracked file is absent from disk).
 *
 * @param {string} root
 * @returns {IndexDigestReader}
 */
function createIndexDigestReader(root) {
  /** @type {Map<string, { mode: string, oid: string, stage: string }>} */
  const indexMap = new Map();
  /** @type {Map<string, string[]>} */
  const dirMap = new Map();
  /** @type {Set<string>} */
  let dirtyPaths = new Set();
  let isClean = false;
  let indexAvailable = false;

  try {
    const listed = execFileSync('git', ['-C', root, 'ls-files', '-s', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    const statusOut = execFileSync('git', ['-C', root, 'status', '--porcelain', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    dirtyPaths = parsePorcelainStatusZ(statusOut);
    isClean = statusOut === '';
    indexAvailable = true;

    /** @type {string[]} */
    const trackedPaths = [];
    for (const record of listed.split('\0')) {
      if (!record) continue;
      const tab = record.indexOf('\t');
      if (tab === -1) continue;
      const header = record.slice(0, tab).split(' ');
      if (header.length < 3) continue;
      const [mode, oid, stage] = header;
      const filePath = normalizeDigestRef(record.slice(tab + 1));
      if (!filePath) continue;
      if (!indexMap.has(filePath)) {
        trackedPaths.push(filePath);
        indexMap.set(filePath, { mode, oid, stage });
      } else {
        dirtyPaths.add(filePath);
      }
    }

    trackedPaths.sort();
    for (const filePath of trackedPaths) {
      const rootList = dirMap.get('');
      if (rootList) rootList.push(filePath);
      else dirMap.set('', [filePath]);

      let slash = filePath.indexOf('/');
      while (slash !== -1) {
        const prefix = filePath.slice(0, slash);
        const list = dirMap.get(prefix);
        if (list) list.push(filePath);
        else dirMap.set(prefix, [filePath]);
        slash = filePath.indexOf('/', slash + 1);
      }
    }
  } catch (_) {
    indexAvailable = false;
    isClean = false;
  }

  /** @param {string} filePath */
  function readWorkingTreeFile(filePath) {
    try {
      const abs = path.join(root, filePath);
      if (fs.statSync(abs).isFile()) return `wt:${sha256(fs.readFileSync(abs))}`;
    } catch (_) {}
    return null;
  }

  /** @param {string} filePath @param {{ mode: string, oid: string, stage: string }} entry */
  function resolveTrackedEntry(filePath, entry) {
    const isStandardMode = entry.mode === '100644' || entry.mode === '100755';
    if (isStandardMode && entry.stage === '0' && !dirtyPaths.has(filePath)) {
      return `blob:${entry.oid}`;
    }
    return readWorkingTreeFile(filePath) || 'missing';
  }

  /** @type {Map<string, string | null>} */
  const refCache = new Map();

  /**
   * @param {string} ref
   * @returns {string | null}
   */
  function readRefDigestScoped(ref) {
    const normRef = normalizeDigestRef(ref);
    if (refCache.has(normRef)) return refCache.get(normRef) ?? null;

    /** @type {string | null} */
    let result = null;
    if (indexAvailable) {
      const exact = indexMap.get(normRef);
      if (exact) {
        result = `file:${resolveTrackedEntry(normRef, exact)}`;
      } else {
        const dirFiles = dirMap.get(normRef);
        if (dirFiles && dirFiles.length > 0) {
          const entries = dirFiles.map((file) => {
            const entry = indexMap.get(file);
            return [file, entry ? resolveTrackedEntry(file, entry) : 'missing'];
          });
          result = `dir:${sha256(JSON.stringify(entries))}`;
        } else if (normRef) {
          const wt = readWorkingTreeFile(normRef);
          if (wt) result = `file:${wt}`;
        }
      }
    } else if (normRef) {
      const wt = readWorkingTreeFile(normRef);
      if (wt) result = `file:${wt}`;
    }

    refCache.set(normRef, result);
    return result;
  }

  return {
    readRefDigest: readRefDigestScoped,
    readDigest: readRefDigestScoped,
    isClean,
    indexAvailable,
  };
}

module.exports = {
  sha256,
  normalizeDigestRef,
  parsePorcelainStatusZ,
  readHeadAndTree,
  createIndexDigestReader,
};
