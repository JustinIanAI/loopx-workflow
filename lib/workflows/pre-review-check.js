// @ts-check
'use strict';

/**
 * Pre-review admission gate (ADR-0034 D1).
 *
 * Runs the deterministic, network-free slice of the AcceptableTree *before* a PR
 * is opened or a review is dispatched, so a broken L0/L1 leaf fails in <2s
 * instead of after a full review round trip. There is deliberately no model
 * call, no `gh` call and no `npm run test` here: this is the cheap aggregate.
 *
 * Layered contract:
 *   - L0 (always): tree protocol integrity, ADR index bidirectionality,
 *     tests/** cwd hygiene. These are structural truths, independent of state.
 *   - L1 (opt-in): once a run has produced `.loopx/state/acceptable-tree/`
 *     receipts or a four-gate receipt, every *changed* node must be `current`.
 *     Absence of any state keeps the gate inert so bare sandboxes and fresh
 *     checkouts are not blocked; `--allow-unverified-gates` downgrades missing
 *     receipts to a warning, but never waives `stale`/`failed`.
 *
 * Dual-source credentials: a node counts as verified when either the aggregate
 * four-gate receipt is green on this HEAD, or its own runtime node receipt is
 * current. `failed` and `stale` are always blocking.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  TREE,
  LAYERS,
  testsForChangedFiles,
  getNode,
  computeNodeInputDigest,
  validateNode,
  AcceptableTreeProtocolError,
} = require('../domain/acceptable-tree');
const {
  readAcceptableTreeReceipts,
  acceptableTreeReceiptDir,
  gateReceiptPath,
  readRefDigest,
} = require('./gate-cache');
const { discoverBaseRef } = require('../paths');
const { checkAdrIndex, checkTestsCwdHygiene } = require('../infra/acceptance-rules');

const GATE_NAMES = ['typecheck', 'lint', 'build', 'test'];

/**
 * @param {string} root
 * @param {string} [base]
 * @returns {string[]}
 */
function collectChangedFiles(root, base) {
  const ref = base || 'HEAD~1';
  try {
    const out = execFileSync('git', ['-C', root, 'diff', '--name-only', `${ref}...HEAD`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return out.split('\n').map((s) => s.trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
}

/**
 * @param {string} root
 * @returns {{ present: boolean, passed: boolean, head: string }}
 */
function readFourGateReceipt(root) {
  const stateDir = path.join(root, '.loopx', 'state');
  let entries = [];
  try { entries = fs.readdirSync(stateDir); } catch (_) { return { present: false, passed: false, head: '' }; }
  const candidates = entries
    .filter((name) => /^gate-results.*\.json$/.test(name))
    .map((name) => path.join(stateDir, name));
  let head = '';
  try {
    head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) {}
  let present = false;
  for (const file of candidates) {
    present = true;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const gates = Array.isArray(data.gates) ? data.gates : [];
      const allPassed = GATE_NAMES.every((name) => gates.some(
        (/** @type {any} */ g) => g && g.name === name && g.status === 'passed' && g.exit_code === 0,
      ));
      const sameHead = !data.head || !head || String(data.head).toLowerCase() === head.toLowerCase();
      if (allPassed && sameHead) return { present: true, passed: true, head: String(data.head || head) };
    } catch (_) {}
  }
  return { present, passed: false, head };
}

/**
 * Pure evaluation over an already-collected state snapshot.
 *
 * @param {{
 *   root: string,
 *   changedFiles: string[],
 *   receipts: Record<string, any>,
 *   gate: { present: boolean, passed: boolean, head: string },
 *   allowUnverifiedGates?: boolean,
 *   active: boolean,
 *   readDigest?: (ref: string) => string | null,
 *   structural?: { adr: { ok: boolean, violations: string[] }, hygiene: { ok: boolean, violations: string[] } },
 * }} input
 * @returns {{ ok: boolean, status: 'passed'|'failed'|'skipped', lines: string[], affected: string[], violations: string[] }}
 */
function evaluatePreReview(input) {
  const lines = [];
  const violations = [];
  const readDigest = input.readDigest || ((ref) => readRefDigest(input.root, ref));

  // --- L0: protocol integrity ------------------------------------------------
  try {
    for (const node of TREE) validateNode(node);
    lines.push(`[✓] AcceptableTree 协议完整（${TREE.length} 节点，checker/input_refs/output_refs 两两不相交）`);
  } catch (err) {
    const msg = err instanceof AcceptableTreeProtocolError ? err.message : String(err && err.message ? err.message : err);
    violations.push(`AcceptableTree 协议错误: ${msg}`);
  }

  // --- L0: structural rules --------------------------------------------------
  const structural = input.structural;
  if (structural) {
    if (!structural.adr.ok) violations.push(...structural.adr.violations.map((v) => `ADR 索引: ${v}`));
    else lines.push('[✓] ADR 索引双向一致');
    if (!structural.hygiene.ok) violations.push(...structural.hygiene.violations.map((v) => `tests 隔离: ${v}`));
    else lines.push('[✓] tests cwd 隔离卫生');
  }

  // --- L1: changed-node freshness -------------------------------------------
  const affected = testsForChangedFiles(input.changedFiles || [], TREE).surfaces;
  const nodeIssues = [];
  for (const id of affected) {
    const node = getNode(id);
    if (!node) continue;
    const receipt = input.receipts[id];
    if (receipt && receipt.status === 'failed') {
      nodeIssues.push({ id, state: 'failed', detail: '运行时回执为 failed' });
      continue;
    }
    if (receipt && receipt.status === 'unavailable') {
      // The environment could not certify this leaf. A green aggregate four-gate
      // receipt on this HEAD still vouches; otherwise the caller must opt in.
      if (input.gate.passed) continue;
      nodeIssues.push({ id, state: 'unverified', detail: '运行时回执为 unavailable' });
      continue;
    }
    if (!receipt) {
      // An aggregate four-gate receipt on this HEAD vouches for every L1 leaf.
      if (input.gate.passed) continue;
      nodeIssues.push({ id, state: 'unverified', detail: '缺少运行时回执' });
      continue;
    }
    let digest = null;
    try { digest = computeNodeInputDigest(node, { readDigest }); } catch (_) {}
    if (digest && receipt.source_digest && String(receipt.source_digest) !== digest) {
      nodeIssues.push({ id, state: 'stale', detail: '输入内容已漂移，回执过期' });
    }
  }

  if (input.active) {
    for (const issue of nodeIssues) {
      if (issue.state === 'unverified' && input.allowUnverifiedGates) {
        lines.push(`[WARN] ${issue.id}: ${issue.detail}（--allow-unverified-gates 放行）`);
        continue;
      }
      violations.push(`${issue.id}: ${issue.detail}`);
    }
    if (nodeIssues.length === 0 && affected.length) {
      lines.push(`[✓] 受影响节点凭据齐全: ${affected.join(', ')}`);
    }
  } else if (nodeIssues.length) {
    lines.push(`[i] 尚无 L1 运行时回执，按未启用状态跳过凭据校验（${nodeIssues.length} 个受影响节点）`);
  }

  if (!violations.length) lines.unshift(`[✓] 预审准入通过（受影响节点 ${affected.length} 个）`);
  else lines.unshift(`[-] [FAIL-CLOSED] 预审准入失败（${violations.length} 项）`);

  return {
    ok: violations.length === 0,
    status: violations.length === 0 ? 'passed' : 'failed',
    lines,
    affected,
    violations,
  };
}

/**
 * @param {{ projectRoot: string, out?: (s: string) => void, errt?: (s: string) => void }} ctx
 * @param {{ allowUnverifiedGates?: boolean, base?: string, quiet?: boolean }} [opts]
 */
function runPreReviewCheck(ctx, opts = {}) {
  const root = ctx.projectRoot;
  const out = ctx.out ? ctx.out.bind(ctx) : (s) => process.stdout.write(s);
  const errt = ctx.errt ? ctx.errt.bind(ctx) : (s) => process.stderr.write(s);

  let base = opts.base || '';
  if (!base) {
    try { base = discoverBaseRef(root); } catch (_) { base = ''; }
  }
  const changedFiles = collectChangedFiles(root, base || undefined);
  const receipts = readAcceptableTreeReceipts(root);
  const gate = readFourGateReceipt(root);
  const statePresent = fs.existsSync(acceptableTreeReceiptDir(root)) || gate.present;

  const result = evaluatePreReview({
    root,
    changedFiles,
    receipts,
    gate,
    allowUnverifiedGates: Boolean(opts.allowUnverifiedGates),
    active: statePresent,
    structural: {
      // Only enforce bidirectionality when the repository actually keeps an ADR
      // index. `npm run lint` still fails closed on a missing README; the
      // pre-review gate stays inert for partial fixtures without one.
      adr: fs.existsSync(path.join(root, 'docs', 'adr', 'README.md'))
        ? checkAdrIndex(root)
        : { ok: true, violations: [] },
      hygiene: checkTestsCwdHygiene(root),
    },
  });

  if (!opts.quiet) {
    for (const line of result.lines) {
      if (line.startsWith('[-]') || line.startsWith('[WARN]')) errt(`${line}\n`);
      else out(`${line}\n`);
    }
  }
  return result;
}

/**
 * CLI entry: `loopx-flow pre-review [--allow-unverified-gates] [--base <ref>] [--json]`
 * @param {any} ctx
 * @param {string[]} argv
 */
function cmdPreReviewCheck(ctx, argv) {
  let allowUnverifiedGates = process.env.LOOPX_ALLOW_UNVERIFIED_GATES === '1';
  let base = '';
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--allow-unverified-gates') allowUnverifiedGates = true;
    else if (a === '--base') base = argv[++i] || '';
    else if (a === '--json') json = true;
  }
  const result = runPreReviewCheck(ctx, { allowUnverifiedGates, base, quiet: json });
  if (json) ctx.out(JSON.stringify(result, null, 2) + '\n');
  return result.ok ? 0 : 1;
}

module.exports = {
  collectChangedFiles,
  readFourGateReceipt,
  evaluatePreReview,
  runPreReviewCheck,
  cmdPreReviewCheck,
  GATE_NAMES,
  LAYERS,
  gateReceiptPath,
};
