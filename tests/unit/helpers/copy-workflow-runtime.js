'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function listLibFilesViaGit(projectRoot) {
  try {
    const out = execFileSync('git', ['-C', projectRoot, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'lib/'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const rels = out.split('\0').filter((rel) => rel && fs.existsSync(path.join(projectRoot, rel)));
    return rels.length > 0 ? rels : null;
  } catch {
    return null;
  }
}

function listLibFilesViaWalk(projectRoot) {
  const libRoot = path.join(projectRoot, 'lib');
  if (!fs.existsSync(libRoot)) return [];
  const rels = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.loopx') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        rels.push(path.relative(projectRoot, full).split(path.sep).join('/'));
      }
    }
  }
  walk(libRoot);
  return rels.sort();
}

/**
 * Copy bin/loopx-flow and all runtime files under lib/ (preserving subdirs)
 * into a sandbox checkout so tests never drift behind lib/ refactors.
 */
function copyWorkflowRuntime(projectRoot, targetRoot, opts = {}) {
  const srcRoot = path.resolve(projectRoot);
  const dstRoot = path.resolve(targetRoot);
  const copied = [];

  const flowSrc = path.join(srcRoot, 'bin/loopx-flow');
  const flowDst = path.join(dstRoot, 'bin/loopx-flow');
  fs.mkdirSync(path.dirname(flowDst), { recursive: true });
  fs.copyFileSync(flowSrc, flowDst);
  fs.chmodSync(flowDst, 0o755);
  copied.push('bin/loopx-flow');

  const libRels = listLibFilesViaGit(srcRoot) || listLibFilesViaWalk(srcRoot);
  for (const rel of libRels) {
    const src = path.join(srcRoot, rel);
    const dst = path.join(dstRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    if (rel.endsWith('.sh')) fs.chmodSync(dst, 0o755);
    copied.push(rel);
  }

  // The CLI reads its version from the package manifest; keep it with the
  // copied runtime so sandboxes match the real package behavior.
  const packageSrc = path.join(srcRoot, 'package.json');
  if (fs.existsSync(packageSrc)) {
    const packageDst = path.join(dstRoot, 'package.json');
    fs.copyFileSync(packageSrc, packageDst);
    copied.push('package.json');
  }

  for (const extra of opts.extraFiles || []) {
    const rel = String(extra).replace(/^\//, '');
    const src = path.join(srcRoot, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dstRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copied.push(rel);
  }

  return copied;
}

module.exports = {
  copyWorkflowRuntime,
  listLibFilesViaGit,
  listLibFilesViaWalk,
};
