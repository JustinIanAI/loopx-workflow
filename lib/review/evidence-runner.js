// @ts-check
'use strict';
/**
 * evidence-runner — Fail-closed allowlisted argv runner for PR review
 * `evidence_commands`. Never invokes bash/sh or `shell: true`.
 */
const { spawnSync } = require('node:child_process');

const CONTROL_CHAR_RE = /[\x00-\x08\x0a-\x1f\x7f]/;
const SHELL_META_RE = /[;&|\x60$<>()]/;

const ALLOWED_GIT_SUBCOMMANDS = new Set([
  'diff',
  'show',
  'log',
  'status',
  'rev-parse',
  'merge-base',
  'ls-files',
  'ls-tree',
]);

const BLOCKED_GIT_FLAGS = [
  '--config-env',
  '--upload-pack',
  '--receive-pack',
  '--exec',
  '--exec-path',
  '--ext-diff',
  '--textconv',
  '--output',
  '--no-index',
  '--git-dir',
  '--work-tree',
];

/** @type {Record<string, Set<string>>} */
const ALLOWED_GH_SUBCOMMANDS = {
  pr: new Set(['view', 'diff', 'checks', 'list', 'status']),
  issue: new Set(['view', 'list']),
  run: new Set(['view', 'list']),
  repo: new Set(['view']),
};

const BLOCKED_GH_FLAGS = ['--web', '-w', '--editor', '--clobber'];
const BLOCKED_GH_API_WRITE_FLAGS = ['--field', '--raw-field', '--input'];

/**
 * Shell-free tokenizer supporting single and double quoted arguments.
 * @param {string} raw
 * @returns {{ ok: boolean, tokens?: string[], reason?: string }}
 */
function tokenizeEvidenceCommand(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, reason: 'empty command' };
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, reason: 'contains newline or control characters' };
  }
  if (SHELL_META_RE.test(raw)) {
    return { ok: false, reason: 'contains disallowed shell metacharacters' };
  }
  /** @type {string[]} */
  const tokens = [];
  let cur = '';
  let hasToken = false;
  let quote = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = '';
      } else if (ch === '\\') {
        const next = raw[i + 1];
        if (next === '"' || next === '\\') {
          cur += next;
          i += 1;
        } else {
          return { ok: false, reason: 'disallowed escape sequence in double quotes' };
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (hasToken) {
        tokens.push(cur);
        cur = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\') {
      return { ok: false, reason: 'disallowed unquoted backslash' };
    }
    cur += ch;
    hasToken = true;
  }
  if (quote) {
    return { ok: false, reason: `unterminated ${quote === "'" ? 'single' : 'double'} quote` };
  }
  if (hasToken) tokens.push(cur);
  if (!tokens.length) return { ok: false, reason: 'empty command' };
  return { ok: true, tokens };
}

/** @param {string} arg @param {string[]} blocked */
function matchesFlagList(arg, blocked) {
  for (const flag of blocked) {
    if (arg === flag || arg.startsWith(`${flag}=`)) return flag;
  }
  return '';
}

/**
 * @param {string[]} args
 * @returns {{ ok: boolean, bin?: string, args?: string[], reason?: string }}
 */
function validateGitArgs(args) {
  let idx = 0;
  if (args[0] === '--no-pager') idx = 1;
  const subcmd = args[idx];
  if (!subcmd) return { ok: false, reason: 'missing git subcommand' };
  if (subcmd.startsWith('-')) {
    return { ok: false, reason: `disallowed git global flag: ${subcmd}` };
  }
  if (!ALLOWED_GIT_SUBCOMMANDS.has(subcmd)) {
    return { ok: false, reason: `disallowed git subcommand: ${subcmd}` };
  }
  for (let i = idx + 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    const hit = matchesFlagList(arg, BLOCKED_GIT_FLAGS);
    if (hit) return { ok: false, reason: `disallowed git flag: ${hit}` };
    if (arg === '-C' || arg.startsWith('-C')) {
      return { ok: false, reason: 'disallowed git flag: -C' };
    }
  }
  return { ok: true, bin: 'git', args };
}

/**
 * @param {string[]} args
 * @returns {{ ok: boolean, bin?: string, args?: string[], reason?: string }}
 */
function validateGhArgs(args) {
  const group = args[0];
  if (!group) return { ok: false, reason: 'missing gh subcommand' };
  if (group === 'api') {
    for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      const commonHit = matchesFlagList(arg, BLOCKED_GH_FLAGS);
      if (commonHit) return { ok: false, reason: `disallowed gh flag: ${commonHit}` };
      const writeHit = matchesFlagList(arg, BLOCKED_GH_API_WRITE_FLAGS);
      if (writeHit) return { ok: false, reason: `disallowed gh api write flag: ${writeHit}` };
      if (arg === '-f' || arg.startsWith('-f') || arg === '-F' || arg.startsWith('-F')) {
        return { ok: false, reason: `disallowed gh api write flag: ${arg.slice(0, 2)}` };
      }
      if (arg === '-X' || arg === '--method') {
        const val = String(args[i + 1] || '').toUpperCase();
        if (val !== 'GET') {
          return { ok: false, reason: `disallowed gh api method: ${val || '(missing)'}` };
        }
        i += 1;
        continue;
      }
      if (arg.startsWith('--method=')) {
        const val = arg.slice('--method='.length).toUpperCase();
        if (val !== 'GET') return { ok: false, reason: `disallowed gh api method: ${val || '(empty)'}` };
        continue;
      }
      if (arg.startsWith('-X') && arg.length > 2) {
        const val = arg.slice(2).toUpperCase();
        if (val !== 'GET') return { ok: false, reason: `disallowed gh api method: ${val}` };
      }
    }
    return { ok: true, bin: 'gh', args };
  }
  const allowedActions = ALLOWED_GH_SUBCOMMANDS[group];
  if (!allowedActions) {
    return { ok: false, reason: `disallowed gh subcommand: ${group}` };
  }
  const action = args[1];
  if (!action || !allowedActions.has(action)) {
    return { ok: false, reason: `disallowed gh subcommand: ${group} ${action || ''}`.trim() };
  }
  for (let i = 2; i < args.length; i += 1) {
    const hit = matchesFlagList(args[i], BLOCKED_GH_FLAGS);
    if (hit) return { ok: false, reason: `disallowed gh flag: ${hit}` };
  }
  return { ok: true, bin: 'gh', args };
}

/**
 * Parse and validate an evidence command string against the read-only allowlist.
 * @param {string} cmd
 * @returns {{ ok: boolean, bin?: string, args?: string[], reason?: string }}
 */
function validateEvidenceCommand(cmd) {
  const parsed = tokenizeEvidenceCommand(cmd);
  if (!parsed.ok || !parsed.tokens) return { ok: false, reason: parsed.reason || 'invalid command' };
  const [bin, ...args] = parsed.tokens;
  if (bin === 'git') return validateGitArgs(args);
  if (bin === 'gh') return validateGhArgs(args);
  return { ok: false, reason: `disallowed executable: ${bin}` };
}

/**
 * Execute allowlisted read-only evidence commands without shell interpretation.
 * Rejected commands are never executed and record a `[BLOCKED]` diagnostic note.
 * @param {any[]} evidenceCommands
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} [opts]
 * @returns {string}
 */
function runEvidenceCommands(evidenceCommands, opts = {}) {
  /** @type {string[]} */
  const parts = [];
  const timeout = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 120000;
  for (const cmd of Array.isArray(evidenceCommands) ? evidenceCommands : []) {
    if (typeof cmd !== 'string' || !cmd.trim()) continue;
    const label = cmd.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim();
    const check = validateEvidenceCommand(cmd);
    if (!check.ok) {
      parts.push(`### \`${label}\`\n\n\`\`\`\n[BLOCKED] disallowed evidence command: ${check.reason}\n\`\`\``);
      continue;
    }
    const r = spawnSync(check.bin, check.args, {
      shell: false,
      encoding: 'utf8',
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.env ? { env: opts.env } : {}),
    });
    const out = String((r && r.stdout) || '').trim();
    parts.push(`### \`${label}\`\n\n\`\`\`\n${out.slice(0, 6000) || '(no output)'}\n\`\`\``);
  }
  return parts.join('\n\n');
}

module.exports = {
  tokenizeEvidenceCommand,
  validateEvidenceCommand,
  runEvidenceCommands,
};
