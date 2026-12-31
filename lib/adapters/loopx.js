// @ts-check
'use strict';

/**
 * LoopX CLI adapter (`lib/adapters/loopx.js`).
 * The only module in `lib/workflows/**` allowed to execute the native `loopx` binary.
 */
const { spawnSync, execFile } = require('node:child_process'), { promisify } = require('node:util'), execFileAsync = promisify(execFile);
const { resolveLoopxAvailability } = require('../paths'), { extractFirstJsonObject } = require('../infra/json'), { assertSchemaVersion, schemaDiagnosticCard, probeCapabilitiesAsync, formatBlockedCards } = require('../capability-probe');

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
    this.availability = resolveLoopxAvailability(this.env, opts.bin || '');
    this.bin = this.availability.available ? this.availability.bin : 'loopx';
    this.available = this.availability.available;
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] @returns {ExecResult} */
  run(args, opts = {}) {
    const res = spawnSync(this.bin, [...this.registryArgs, ...args], { cwd: opts.cwd || this.cwd, env: opts.env || this.env, input: opts.input, encoding: 'utf8', timeout: opts.timeout || 180000, maxBuffer: 64 * 1024 * 1024 });
    return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error || undefined };
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] @returns {Promise<ExecResult>} */
  async runAsync(args, opts = {}) {
    try {
      const p = execFileAsync(this.bin, [...this.registryArgs, ...args], { cwd: opts.cwd || this.cwd, env: opts.env || this.env, encoding: 'utf8', timeout: opts.timeout || 180000, maxBuffer: 64 * 1024 * 1024 });
      if (opts.input !== undefined && p.child && p.child.stdin) p.child.stdin.end(opts.input);
      const { stdout, stderr } = await p;
      return { status: 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: undefined };
    } catch (err) {
      return { status: typeof err.code === 'number' ? err.code : null, stdout: String(err.stdout || ''), stderr: String(err.stderr || ''), error: err };
    }
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] */
  runBootstrap(args, opts = {}) {
    if (this.registryArgs.length > 0 || this.bootstrapArgs.length === 0) return this.run(args, opts);
    const res = spawnSync(this.bin, [...this.bootstrapArgs, ...args], { cwd: opts.cwd || this.cwd, env: opts.env || this.env, input: opts.input, encoding: 'utf8', timeout: opts.timeout || 180000, maxBuffer: 64 * 1024 * 1024 });
    return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error || undefined };
  }

  /** @param {string} consumer @param {ExecResult} res @param {{ parseFailure?: boolean }} opts */
  _parseJson(consumer, res, opts) {
    if (res.status !== 0 && !opts.parseFailure) return { status: res.status ?? 1, payload: null, raw: res.stdout, stderr: res.stderr };
    let payload = null;
    try { payload = JSON.parse(res.stdout); } catch (_) { payload = null; }
    if (payload === null) payload = extractFirstJsonObject(`${res.stdout}${res.stderr}`);
    const verdict = assertSchemaVersion(consumer, payload);
    if (!verdict.ok) {
      if (payload === null && res.status !== 0) return { status: res.status ?? 1, payload: null, raw: res.stdout, stderr: res.stderr };
      return {
        status: res.status && res.status !== 0 ? res.status : 1, payload: null, raw: res.stdout, stderr: res.stderr,
        diagnostic: schemaDiagnosticCard(consumer, verdict, res.stdout),
        schema: { code: verdict.code || 'schema_drift', reason: verdict.reason || verdict.actual },
      };
    }
    return { status: res.status ?? 1, payload, raw: res.stdout, stderr: res.stderr, advisory: verdict.advisory || '' };
  }

  /**
   * The single sanctioned LoopX JSON read path: schema/field contract validated in-process.
   * @param {string} consumer
   * @param {string[]} args
   * @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, tolerateFailure?: boolean, parseFailure?: boolean }} [opts]
   */
  readJson(consumer, args, opts = {}) { return this._parseJson(consumer, this.run(args, opts), opts); }

  /**
   * @param {string} consumer @param {string[]} args
   * @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, tolerateFailure?: boolean, parseFailure?: boolean }} [opts]
   */
  async readJsonAsync(consumer, args, opts = {}) { return this._parseJson(consumer, await this.runAsync(args, opts), opts); }

  /** @param {{ env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  listCapabilities(opts = {}) {
    if (!this.available) return { available: false, payload: null, reason: 'loopx_unavailable', diagnostic: '' };
    const r = this.readJson('capability.list', ['capability', 'list', '--format', 'json'], opts);
    if (!r.payload || !Array.isArray(r.payload.capabilities)) return { available: false, payload: null, reason: r.schema ? 'schema_invalid' : 'catalog_unavailable', diagnostic: r.diagnostic || r.stderr || '' };
    return { available: true, payload: r.payload, reason: 'ok', diagnostic: '' };
  }

  /** @param {string} id @param {{ env?: NodeJS.ProcessEnv, timeout?: number }} [opts] */
  showCapability(id, opts = {}) {
    if (!this.available || !id) return { available: false, payload: null, reason: 'loopx_unavailable', diagnostic: '' };
    const r = this.readJson('capability.show', ['capability', 'show', id, '--format', 'json'], opts);
    if (!r.payload || !r.payload.capability) return { available: false, payload: null, reason: r.schema ? 'schema_invalid' : 'detail_unavailable', diagnostic: r.diagnostic || r.stderr || '' };
    return { available: true, payload: r.payload, reason: 'ok', diagnostic: '' };
  }

  /** @param {string} scope */
  async requireCapabilities(scope) {
    const result = await probeCapabilitiesAsync({
      loopxBin: this.available ? this.bin : '',
      loopxAvailable: this.available,
      scope,
    });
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
