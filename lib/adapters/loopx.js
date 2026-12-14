// @ts-check
'use strict';

/**
 * LoopX CLI adapter (`lib/adapters/loopx.js`).
 * The only module in `lib/workflows/**` allowed to execute the native `loopx` binary.
 */
const { spawnSync } = require('node:child_process');
const { resolveLoopxExecutable, findOnPath } = require('../paths');
const { assertSchemaVersion, schemaDiagnosticCard, probeCapabilitiesAsync, formatBlockedCards } = require('../capability-probe');

/**
 * @typedef {{ status: number|null, stdout: string, stderr: string, error?: Error }} ExecResult
 */

class LoopxAdapter {
  /**
   * @param {{ cwd: string, env?: NodeJS.ProcessEnv, registryPath?: string, registryArgs?: string[], bootstrapArgs?: string[], bin?: string }} opts
   */
  constructor(opts) {
    this.cwd = opts.cwd;
    this.env = opts.env || process.env;
    this.registryPath = opts.registryPath || '';
    this.registryArgs = Array.isArray(opts.registryArgs) ? opts.registryArgs.slice() : [];
    this.bootstrapArgs = Array.isArray(opts.bootstrapArgs) ? opts.bootstrapArgs.slice() : [];
    const resolved = opts.bin || '';
    if (resolved) {
      this.bin = resolved;
      this.available = true;
    } else {
      const found = resolveLoopxExecutable(this.env);
      this.bin = found.ok ? found.bin : 'loopx';
      this.available = Boolean(found.ok) || Boolean(findOnPath('loopx', this.env.PATH));
    }
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] @returns {ExecResult} */
  run(args, opts = {}) {
    const finalArgs = [...this.registryArgs, ...args];
    const res = spawnSync(this.bin, finalArgs, {
      cwd: opts.cwd || this.cwd,
      env: opts.env || this.env,
      input: opts.input,
      encoding: 'utf8',
      timeout: opts.timeout || 180000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      status: res.status,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      error: res.error || undefined,
    };
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] */
  runBootstrap(args, opts = {}) {
    if (this.registryArgs.length > 0) return this.run(args, opts);
    if (this.bootstrapArgs.length > 0) {
      const res = spawnSync(this.bin, [...this.bootstrapArgs, ...args], {
        cwd: opts.cwd || this.cwd,
        env: opts.env || this.env,
        input: opts.input,
        encoding: 'utf8',
        timeout: opts.timeout || 180000,
        maxBuffer: 64 * 1024 * 1024,
      });
      return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error || undefined };
    }
    return this.run(args, opts);
  }

  /**
   * The single sanctioned LoopX JSON read path: schema/field contract validated in-process.
   * @param {string} consumer
   * @param {string[]} args
   * @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, tolerateFailure?: boolean }} [opts]
   * @returns {{ status: number, payload: any, raw: string, stderr: string, diagnostic?: string }}
   */
  readJson(consumer, args, opts = {}) {
    const res = this.run(args, opts);
    if (res.status !== 0) {
      return { status: res.status ?? 1, payload: null, raw: res.stdout, stderr: res.stderr };
    }
    let payload = null;
    try {
      payload = JSON.parse(res.stdout);
    } catch (_) {
      payload = null;
    }
    const verdict = assertSchemaVersion(consumer, payload);
    if (!verdict.ok) {
      return {
        status: 1,
        payload: null,
        raw: res.stdout,
        stderr: res.stderr,
        diagnostic: schemaDiagnosticCard(consumer, verdict, res.stdout),
      };
    }
    return { status: 0, payload, raw: res.stdout, stderr: res.stderr };
  }

  /** @param {string} scope */
  async requireCapabilities(scope) {
    const result = await probeCapabilitiesAsync({ loopxBin: this.bin, scope });
    if (Array.isArray(result.blocked) && result.blocked.length > 0) {
      return { ok: false, diagnostic: formatBlockedCards(result, `loopx-flow ${scope}（能力前置探针）`) };
    }
    return { ok: true, diagnostic: '' };
  }
}

/**
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv, registryPath?: string, registryArgs?: string[], bootstrapArgs?: string[], bin?: string }} opts
 */
function createLoopxAdapter(opts) {
  return new LoopxAdapter(opts);
}

module.exports = { createLoopxAdapter, LoopxAdapter };
