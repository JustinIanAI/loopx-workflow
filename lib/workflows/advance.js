// @ts-check
'use strict';

/**
 * Single-process `workflow-conductor` batch driver (`lib/workflows/advance.js`).
 * Continuously executes non-gate `status --next --json` recommendations and stops
 * strictly at human Gate1/Gate2, terminal states, or any non-SUCCESS exit.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ALLOWED_AUTO_PREFIXES = [
  'loopx-flow check',
  'loopx-flow pr ',
  'loopx-flow integrate',
  'loopx-flow review ',
];

/**
 * @param {string} workflowRoot
 * @param {{ feature?: string, maxSteps?: number, dryRun?: boolean }} [opts]
 * @returns {{ stopped_at: string, steps: Array<{ command: string, exit_code: number }>, exit_code: number }}
 */
function runAdvance(workflowRoot, opts = {}) {
  const bin = path.join(workflowRoot, 'bin/loopx-flow');
  const maxSteps = Math.max(1, Math.min(10, Number(opts.maxSteps || 5)));
  /** @type {Array<{ command: string, exit_code: number }>} */
  const steps = [];
  for (let i = 0; i < maxSteps; i += 1) {
    const args = ['status', '--next'];
    if (opts.feature) args.push(opts.feature);
    args.push('--format', 'json');
    const st = spawnSync(bin, args, { encoding: 'utf8' });
    let proj = null;
    try { proj = JSON.parse(st.stdout || ''); } catch (_) {}
    if (!proj || !proj.segments || !proj.segments.recommendation) {
      return { stopped_at: 'status_next_unavailable', steps, exit_code: st.status || 1 };
    }
    const rec = proj.segments.recommendation;
    if (rec.human_gate) {
      return { stopped_at: `human_gate:${rec.human_gate}`, steps, exit_code: 0 };
    }
    if (proj.result !== 'SUCCESS' || !rec.command) {
      return { stopped_at: `${proj.result || 'stop'}:${rec.command || 'none'}`, steps, exit_code: proj.exit_code || 0 };
    }
    if (!ALLOWED_AUTO_PREFIXES.some((p) => rec.command.startsWith(p))) {
      return { stopped_at: `manual_command:${rec.command}`, steps, exit_code: 0 };
    }
    if (opts.dryRun) {
      steps.push({ command: rec.command, exit_code: 0 });
      return { stopped_at: 'dry_run', steps, exit_code: 0 };
    }
    const cmdParts = rec.command.replace(/^loopx-flow\s+/, '').split(/\s+/).filter(Boolean);
    const run = spawnSync(bin, cmdParts, { stdio: 'inherit' });
    steps.push({ command: rec.command, exit_code: run.status ?? 1 });
    if ((run.status ?? 1) !== 0) {
      return { stopped_at: `failed:${rec.command}`, steps, exit_code: run.status ?? 1 };
    }
  }
  return { stopped_at: 'max_steps', steps, exit_code: 0 };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const feature = args.find((a) => !a.startsWith('-')) || '';
  const root = path.resolve(__dirname, '../..');
  const res = runAdvance(root, { feature, dryRun });
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  process.exit(res.exit_code);
}

module.exports = { runAdvance, ALLOWED_AUTO_PREFIXES };
