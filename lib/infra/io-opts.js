// @ts-check
'use strict';

/**
 * Shared in-process I/O option normalizer for workflow and review modules.
 */

/**
 * Normalize injected stdout/stderr/cwd/env options without mutating globals.
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, stdout?: (s: string) => void, stderr?: (s: string) => void }} [opts]
 */
function resolveIo(opts = {}) {
  const out = typeof opts.stdout === 'function' ? opts.stdout : (s) => process.stdout.write(s);
  const err = typeof opts.stderr === 'function' ? opts.stderr : (s) => process.stderr.write(s);
  return {
    cwd: opts.cwd || process.cwd(),
    env: opts.env || process.env,
    out,
    err,
    outLine: (s) => out(`${s}\n`),
    errLine: (s) => err(`${s}\n`),
  };
}

/**
 * Build in-process I/O options from a FlowContext instance.
 * @param {any} ctx
 * @param {Record<string, any>} [extra]
 */
function ctxIo(ctx, extra = {}) {
  return {
    cwd: ctx.projectRoot,
    env: ctx.env,
    stdout: (s) => ctx.out(s),
    stderr: (s) => ctx.errt(s),
    ...extra,
  };
}

function captureIo(extra = {}) {
  const buf = { stdout: '', stderr: '' };
  return {
    buf,
    io: {
      ...extra,
      stdout: (s) => { buf.stdout += s; },
      stderr: (s) => { buf.stderr += s; },
    },
  };
}

function bindEnvExec(execFn, env) {
  return (args, opts = {}) => execFn(args, { ...opts, env: opts.env || env });
}

module.exports = { resolveIo, ctxIo, captureIo, bindEnvExec };
