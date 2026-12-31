// @ts-check
'use strict';

/**
 * Shared path containment and safe snapshot/restore primitives.
 * Ensures `.gitignore` symlink resolution and init rollback never escape the
 * canonical repository root (including prefix-collision sibling paths).
 */
const fs = require('node:fs');
const path = require('node:path');

/** @param {string} p */
function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(p);
  }
}

/**
 * Check whether `candidatePath` resolves inside `rootPath` (or equals it),
 * requiring a trailing path separator so sibling prefix collisions like
 * `/tmp/repo-evil/file` do not match `/tmp/repo`.
 * @param {string} candidatePath
 * @param {string} rootPath
 * @returns {boolean}
 */
function isPathWithinRoot(candidatePath, rootPath) {
  if (!candidatePath || !rootPath) return false;
  const realRoot = safeRealpath(rootPath);
  const realCandidate = safeRealpath(candidatePath);
  const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  return realCandidate === realRoot || realCandidate.startsWith(prefix);
}

/**
 * Resolve `.gitignore` target path while enforcing symlink containment inside
 * `opts.projectRoot` (defaulting to `path.dirname(targetPath)`).
 * @param {string} targetPath
 * @param {{ projectRoot?: string }} [opts]
 * @returns {{ writePath: string, isSymlink: boolean, exists: boolean }}
 */
function resolveContainedGitignorePath(targetPath, opts = {}) {
  let writePath = targetPath;
  let isSymlink = false;
  let exists = false;
  try {
    const lst = fs.lstatSync(targetPath);
    isSymlink = lst.isSymbolicLink();
    exists = true;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (isSymlink) {
    try {
      writePath = fs.realpathSync(targetPath);
    } catch (_) {
      throw new Error(`[FAIL-CLOSED] .gitignore is a dangling or unresolvable symlink: ${targetPath}`);
    }
    let realRoot;
    try {
      realRoot = fs.realpathSync(opts && opts.projectRoot ? opts.projectRoot : path.dirname(targetPath));
    } catch (_) {
      throw new Error(`[FAIL-CLOSED] .gitignore containment root could not be resolved: ${targetPath}`);
    }
    if (!isPathWithinRoot(writePath, realRoot)) {
      throw new Error(`[FAIL-CLOSED] .gitignore symlink resolves outside repository root (${realRoot}): ${targetPath} -> ${writePath}`);
    }
    const st = fs.statSync(writePath);
    if (!st.isFile()) throw new Error(`[FAIL-CLOSED] .gitignore symlink does not point to a regular file: ${targetPath}`);
  }
  return { writePath, isSymlink, exists };
}

/**
 * @typedef {{
 *   kind: 'absent' | 'file' | 'dir' | 'symlink' | 'other',
 *   path: string,
 *   allowedRoot?: string,
 *   content?: Buffer,
 *   mode?: number,
 *   link?: string,
 *   escaped?: boolean,
 *   realTarget?: string,
 *   realState?: PathStateSnapshot,
 * }} PathStateSnapshot
 */

/**
 * Snapshot a filesystem entry before init writes so a later failure can
 * restore the exact pre-init state without reading or writing targets outside
 * `opts.allowedRoot`.
 * @param {string} targetPath
 * @param {{ allowedRoot?: string }} [opts]
 * @returns {PathStateSnapshot}
 */
function snapshotPathState(targetPath, opts = {}) {
  const allowedRoot = opts && opts.allowedRoot ? safeRealpath(opts.allowedRoot) : '';
  let lst = null;
  try { lst = fs.lstatSync(targetPath); } catch (_) {}
  if (!lst) return { kind: 'absent', path: targetPath, allowedRoot };
  if (lst.isSymbolicLink()) {
    const link = fs.readlinkSync(targetPath);
    /** @type {PathStateSnapshot} */
    let realState = { kind: 'absent', path: '' };
    let escaped = false;
    let realTarget = '';
    try {
      const real = fs.realpathSync(targetPath);
      realTarget = real;
      if (!allowedRoot || isPathWithinRoot(real, allowedRoot)) {
        const st = fs.statSync(real);
        if (st.isFile()) realState = { kind: 'file', path: real, content: fs.readFileSync(real), mode: st.mode, allowedRoot };
        else if (st.isDirectory()) realState = { kind: 'dir', path: real, allowedRoot };
      } else {
        escaped = true;
      }
    } catch (_) {}
    return { kind: 'symlink', path: targetPath, link, escaped, realTarget, realState, allowedRoot };
  }
  if (lst.isFile()) return { kind: 'file', path: targetPath, content: fs.readFileSync(targetPath), mode: lst.mode, allowedRoot };
  if (lst.isDirectory()) return { kind: 'dir', path: targetPath, allowedRoot };
  return { kind: 'other', path: targetPath, allowedRoot };
}

/**
 * @param {PathStateSnapshot | null | undefined} snap
 * @param {{ allowedRoot?: string }} [opts]
 */
function restorePathState(snap, opts = {}) {
  if (!snap || !snap.path) return;
  const allowedRoot = (opts && opts.allowedRoot ? safeRealpath(opts.allowedRoot) : '') || snap.allowedRoot || '';
  if (snap.kind === 'absent') {
    if (allowedRoot) {
      const candidate = fs.existsSync(snap.path)
        ? safeRealpath(snap.path)
        : path.join(safeRealpath(path.dirname(snap.path)), path.basename(snap.path));
      if (!isPathWithinRoot(candidate, allowedRoot)) return;
    }
    try { fs.rmSync(snap.path, { force: true }); } catch (_) {}
    return;
  }
  if (snap.kind === 'file') {
    if (allowedRoot && !isPathWithinRoot(snap.path, allowedRoot)) return;
    try {
      if (fs.existsSync(snap.path) && fs.readFileSync(snap.path).equals(snap.content)) return;
      fs.rmSync(snap.path, { force: true });
      fs.writeFileSync(snap.path, snap.content, { mode: snap.mode });
      fs.chmodSync(snap.path, snap.mode);
    } catch (_) {}
    return;
  }
  if (snap.kind === 'symlink') {
    if (allowedRoot && !isPathWithinRoot(path.dirname(snap.path), allowedRoot)) return;
    try {
      let currentLink = '';
      try { currentLink = fs.readlinkSync(snap.path); } catch (_) {}
      if (currentLink !== snap.link) {
        fs.rmSync(snap.path, { force: true });
        fs.symlinkSync(snap.link, snap.path);
      }
      if (snap.realState && snap.realState.path) restorePathState(snap.realState, { allowedRoot });
    } catch (_) {}
  }
}

module.exports = {
  safeRealpath,
  isPathWithinRoot,
  resolveContainedGitignorePath,
  snapshotPathState,
  restorePathState,
};
