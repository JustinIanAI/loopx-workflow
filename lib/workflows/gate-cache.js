// @ts-check
'use strict';

/**
 * Same-HEAD + tree_oid clean-tree gate-results receipt short-circuit (ADR-0031).
 * When `npm run verify` passes on a clean tree at (head, tree_oid), `check` and `respond`
 * can reuse the verified receipt without re-running the 4-gate suite unless `--no-cache` is set.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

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
 * @param {Array<{ name: string, command: string, exit_code: number, status: string }>} gates
 * @param {string} [scope]
 */
function writeGateReceipt(projectRoot, gates, scope) {
  const fp = repoTreeFingerprint(projectRoot);
  if (!fp.clean || !fp.head) return;
  const payload = {
    schema_version: 'loopx_flow_gate_results_v0',
    head: fp.head,
    tree_oid: fp.tree,
    recorded_at: new Date().toISOString(),
    gates,
  };
  const stateDir = path.join(projectRoot, '.loopx', 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const targets = [gateReceiptPath(projectRoot)];
  if (scope) targets.push(gateReceiptPath(projectRoot, scope));
  for (const t of targets) {
    fs.writeFileSync(t, JSON.stringify(payload, null, 2) + '\n');
  }
}

/**
 * @param {string} projectRoot
 * @param {string} [scope]
 * @returns {{ hit: boolean, head?: string, gates?: Array<any> }}
 */
function readValidGateReceipt(projectRoot, scope) {
  if (process.env.LOOPX_GATE_CACHE === 'off') return { hit: false };
  const fp = repoTreeFingerprint(projectRoot);
  if (!fp.clean || !fp.head || !fp.tree) return { hit: false };
  const candidates = scope ? [gateReceiptPath(projectRoot, scope), gateReceiptPath(projectRoot)] : [gateReceiptPath(projectRoot)];
  for (const file of candidates) {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!d || d.schema_version !== 'loopx_flow_gate_results_v0') continue;
      if (String(d.head || '').toLowerCase() !== fp.head.toLowerCase()) continue;
      if (String(d.tree_oid || '').toLowerCase() !== fp.tree.toLowerCase()) continue;
      const gates = Array.isArray(d.gates) ? d.gates : [];
      const required = ['typecheck', 'lint', 'build', 'test'];
      const allPassed = required.every((name) => gates.some((/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0));
      if (allPassed) return { hit: true, head: fp.head, gates };
    } catch (_) {}
  }
  return { hit: false };
}

if (require.main === module) {
  const [cmd, rootArg, scopeArg] = process.argv.slice(2);
  const root = path.resolve(rootArg || process.cwd());
  if (cmd === 'write-passed') {
    const gates = ['typecheck', 'lint', 'build', 'test'].map((name) => ({
      name,
      command: `npm run ${name}`,
      exit_code: 0,
      status: 'passed',
    }));
    writeGateReceipt(root, gates, scopeArg || '');
    process.exit(0);
  }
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
  writeGateReceipt,
  readValidGateReceipt,
};
