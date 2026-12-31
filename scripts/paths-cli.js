#!/usr/bin/env node
// @ts-check
'use strict';

/**
 * Thin CLI entry point for shell callers (`lib/paths.sh`, `scripts/workflow-init.sh`)
 * that need path/registry/gitignore helpers from `lib/paths.js`.
 */
const path = require('node:path');
const paths = require('../lib/paths');

/** @param {string[]} args */
function main(args = process.argv.slice(2)) {
  const flag = args[0] || '';
  if (flag === '--resolve-registry-state') {
    const projectRoot = args[1] || process.cwd();
    const getFlag = (/** @type {string} */ name) => {
      const idx = args.indexOf(name);
      return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : '';
    };
    const isGitRepo = getFlag('--is-git') === '1';
    const canonicalProjectRoot = getFlag('--canonical');
    const explicitRegistry = getFlag('--explicit');
    const st = paths.resolveRegistryState({ projectRoot, canonicalProjectRoot, isGitRepo, explicitRegistry });
    const lines = [
      `PATH=${st.registryPath}`,
      `EXPLICIT=${st.registryExplicit ? '1' : '0'}`,
      `SOURCE=${st.registrySource}`,
      `HAS_REG_ARG=${st.registryArgs.length === 2 ? '1' : '0'}`,
      `HAS_BOOT_ARG=${st.bootstrapArgs.length === 2 ? '1' : '0'}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }
  if (flag === '--resolve-loopx') {
    const asJson = args.includes('--json');
    const explicitIdx = args.indexOf('--explicit');
    const explicitBin = explicitIdx !== -1 && args[explicitIdx + 1] ? args[explicitIdx + 1] : '';
    const avail = paths.resolveLoopxAvailability(process.env, explicitBin);
    if (asJson) {
      process.stdout.write(`${JSON.stringify(avail)}\n`);
      return avail.available ? 0 : 1;
    }
    if (avail.available) {
      process.stdout.write(avail.bin);
      return 0;
    }
    process.stderr.write(`${avail.error || 'No executable loopx found (fail-closed).'}\n`);
    return 1;
  }
  if (flag === '--is-linked-worktree') return paths.isLinkedWorktree(args[1] || process.cwd()) ? 0 : 1;
  if (flag === '--main-checkout-root') {
    const out = paths.mainCheckoutRoot(args[1] || process.cwd());
    if (!out) return 1;
    process.stdout.write(out);
    return 0;
  }
  if (flag === '--canonical-project-root') {
    const out = paths.resolveCanonicalProjectRoot(args[1] || process.cwd());
    if (!out) return 1;
    process.stdout.write(out);
    return 0;
  }
  if (flag === '--loopx-default-registry') {
    const res = paths.resolveLoopxDefaultRegistry({ env: process.env, cwd: args[1] || process.cwd() });
    if (res.ok && res.path) { process.stdout.write(res.path); return 0; }
    if (res.diagnostic) process.stderr.write(`${res.diagnostic}\n`);
    return 1;
  }
  if (flag === '--discover-base-ref') {
    try { process.stdout.write(paths.discoverBaseRef(args[1] || process.cwd())); return 0; }
    catch (err) { process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`); return 1; }
  }
  if (flag === '--init-gitignore' && args[1]) {
    try {
      const res = paths.applyGitignoreBlock(path.resolve(args[1]), paths.readGitignoreTemplate());
      process.stdout.write(`${res.status}\n`);
      return 0;
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  process.stderr.write(`unknown flag: ${flag || '(empty)'}\n`);
  return 2;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main };
