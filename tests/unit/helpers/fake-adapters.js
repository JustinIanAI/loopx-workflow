'use strict';
/**
 * Schema-validated fake adapters for unit tests (`tests/unit/helpers/fake-adapters.js`).
 *
 * Replaces ad-hoc inline bash `gh` / `loopx` mocks with a single reusable helper
 * whose LoopX JSON responses are validated at construction time against
 * `lib/capability-probe.js#SCHEMA_WHITELIST` / `PAYLOAD_CONTRACTS` so fake
 * payloads can never silently drift from real upstream contracts.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { assertSchemaVersion, SCHEMA_WHITELIST, PAYLOAD_CONTRACTS } = require('../../../lib/capability-probe');
const { HELP_PRELUDE } = require('./capability-stub');
const { runL0Pipeline } = require('../../../lib/workflows/pipeline');

const BIN_DISPATCHER = path.join(__dirname, 'fake-bin-dispatch.sh');
const NODE_DISPATCHER = path.join(__dirname, 'fake-node-dispatch.sh');

/**
 * Fast directory copy: uses APFS copy-on-write (`cp -cR`) on macOS and
 * `cp -a --reflink=auto` on Linux, falling back to `fs.cpSync` with a filter
 * callback (avoiding Node 22's racy C++ `cpSyncCopyDir` fast path on `.git/objects`).
 *
 * @param {string} src
 * @param {string} dst
 */
function fastCopyDir(src, dst) {
  if (process.platform === 'darwin') {
    fs.rmSync(dst, { recursive: true, force: true });
    const r = spawnSync('cp', ['-cR', src, dst], { stdio: 'ignore' });
    if (r.status === 0) return;
  } else if (process.platform === 'linux') {
    fs.rmSync(dst, { recursive: true, force: true });
    const r = spawnSync('cp', ['-a', '--reflink=auto', src, dst], { stdio: 'ignore' });
    if (r.status === 0) return;
  }
  fs.cpSync(src, dst, { recursive: true, filter: () => true });
}

/**
 * Create a fake executable in `binDir/name` backed by a symlink to the static
 * warm dispatcher (`fake-bin-dispatch.sh`) + a non-executable sidecar
 * `.${name}.body.sh`. Reusing a single warm executable inode eliminates the
 * ~800ms macOS Endpoint-Security first-exec scan stall per stub.
 *
 * @param {string} binDir
 * @param {string} name
 * @param {string} bashBody
 * @returns {string} Path to the generated executable symlink
 */
function createFakeBin(binDir, name, bashBody) {
  fs.mkdirSync(binDir, { recursive: true });
  const cleanBody = String(bashBody || '').replace(/^#![^\n]*\n/, '');
  const sidecar = path.join(binDir, `.${name}.body.sh`);
  fs.writeFileSync(sidecar, cleanBody.endsWith('\n') ? cleanBody : cleanBody + '\n');
  const binPath = path.join(binDir, name);
  try {
    if (fs.lstatSync(binPath).isSymbolicLink() && fs.readlinkSync(binPath) === BIN_DISPATCHER) {
      return binPath;
    }
    fs.rmSync(binPath, { force: true });
  } catch (_) {}
  fs.symlinkSync(BIN_DISPATCHER, binPath);
  return binPath;
}

/**
 * Create a fake Node.js executable in `binDir/name` backed by a symlink to
 * `fake-node-dispatch.sh` + a non-executable sidecar `.${name}.body.js`.
 *
 * @param {string} binDir
 * @param {string} name
 * @param {string} jsBody
 * @returns {string} Path to the generated executable symlink
 */
function createFakeNodeBin(binDir, name, jsBody) {
  fs.mkdirSync(binDir, { recursive: true });
  const cleanBody = String(jsBody || '').replace(/^#![^\n]*\n/, '');
  const sidecar = path.join(binDir, `.${name}.body.js`);
  fs.writeFileSync(sidecar, cleanBody.endsWith('\n') ? cleanBody : cleanBody + '\n');
  const binPath = path.join(binDir, name);
  try {
    if (fs.lstatSync(binPath).isSymbolicLink() && fs.readlinkSync(binPath) === NODE_DISPATCHER) {
      return binPath;
    }
    fs.rmSync(binPath, { force: true });
  } catch (_) {}
  fs.symlinkSync(NODE_DISPATCHER, binPath);
  return binPath;
}

/**
 * Run an executable script (e.g. the pure-Node `bin/loopx-flow` L0 entry point
 * or a copied `scripts/gate-lint.sh`) through an already-warm interpreter instead
 * of executing the script inode directly, so macOS never incurs an
 * Endpoint-Security first-exec scan on a newly created/copied file.
 *
 * Node scripts (`#!/usr/bin/env node`) run via the current Node binary; anything
 * else runs via `bash`.
 *
 * @param {string} scriptPath
 * @param {string[]} [args]
 * @param {import('node:child_process').SpawnSyncOptions} [opts]
 */
function runFlow(scriptPath, args = [], opts = {}) {
  let isNode = false;
  try {
    const head = fs.readFileSync(scriptPath, 'utf8').slice(0, 128);
    isNode = /^#!.*\bnode\b/.test(head);
  } catch (_) {}
  const [bin, binArgs] = isNode
    ? [process.execPath, [scriptPath, ...args]]
    : ['bash', [scriptPath, ...args]];
  return spawnSync(bin, binArgs, {
    encoding: 'utf8',
    ...opts,
  });
}

/**
 * Validate a fake LoopX JSON payload against SCHEMA_WHITELIST / PAYLOAD_CONTRACTS.
 * Throws immediately if the consumer is registered and the payload fails validation.
 *
 * @param {string} consumer
 * @param {unknown} payload
 */
function assertValidFakePayload(consumer, payload) {
  if (!SCHEMA_WHITELIST[consumer] && !PAYLOAD_CONTRACTS[consumer]) {
    throw new Error(`fake-adapters: unknown LoopX schema consumer "${consumer}"`);
  }
  const verdict = assertSchemaVersion(consumer, payload);
  if (!verdict.ok) {
    throw new Error(`fake-adapters: payload for "${consumer}" failed schema contract: ${verdict.reason || verdict.actual}`);
  }
  return payload;
}

/**
 * Build a schema-valid fake `loopx` CLI executable in `binDir`.
 *
 * @param {string} binDir
 * @param {{
 *   version?: string,
 *   logFile?: string,
 *   responses?: Record<string, unknown>,
 *   extraBash?: string,
 * }} [opts]
 * @returns {string} Path to the generated fake `loopx` executable
 */
function createFakeLoopxBin(binDir, opts = {}) {
  const version = opts.version || '2.3.0';
  const responses = opts.responses || {};
  const validated = {};

  for (const [consumer, payload] of Object.entries(responses)) {
    validated[consumer] = assertValidFakePayload(consumer, payload);
  }

  fs.mkdirSync(binDir, { recursive: true });
  const dataFile = path.join(binDir, '.fake-loopx-responses.json');
  fs.writeFileSync(dataFile, JSON.stringify(validated, null, 2));
  if (opts.logFile) {
    fs.writeFileSync(path.join(binDir, '.fake-loopx-log-path'), opts.logFile);
  }

  const logSnippet = `if [[ -f "$_d/.fake-loopx-log-path" ]]; then printf '%s\\n' "$*" >> "$(cat "$_d/.fake-loopx-log-path")"; fi\n`;
  const dataExpr = `"$_d/.fake-loopx-responses.json"`;

  const body = `${logSnippet}
if [[ "\${1:-}" == "--version" ]]; then
  printf 'loopx %s\\n' ${JSON.stringify(version)}
  exit 0
fi
${HELP_PRELUDE}
${opts.extraBash || ''}
if [[ "$*" == *"status"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d.status){process.stdout.write(JSON.stringify(d.status));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"list"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.list"]){process.stdout.write(JSON.stringify(d["todo.list"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"add"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.add"]){process.stdout.write(JSON.stringify(d["todo.add"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"plan"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.plan"]){process.stdout.write(JSON.stringify(d["todo.plan"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"claim"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.claim"]){process.stdout.write(JSON.stringify(d["todo.claim"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"complete"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.complete"]){process.stdout.write(JSON.stringify(d["todo.complete"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"change-quality"* && "$*" == *"prepare"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["change-quality.prepare"]){process.stdout.write(JSON.stringify(d["change-quality.prepare"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"change-quality"* && "$*" == *"verify"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["change-quality.verify"]){process.stdout.write(JSON.stringify(d["change-quality.verify"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
if [[ "$*" == *"goal-acceptance"* && "$*" == *"verify"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["goal-acceptance.verify"]){process.stdout.write(JSON.stringify(d["goal-acceptance.verify"]));process.exit(0);} process.exit(1);' ${dataExpr}; then exit 0; fi
fi
printf '{"ok":true}\\n'
exit 0
`;
  return createFakeBin(binDir, 'loopx', body);
}

/**
 * Build a fake `gh` CLI executable in `binDir`.
 *
 * @param {string} binDir
 * @param {{
 *   repo?: string,
 *   user?: string,
 *   logFile?: string,
 *   prViewStdout?: string,
 *   prListStdout?: string,
 *   extraBash?: string,
 * }} [opts]
 * @returns {string} Path to the generated fake `gh` executable
 */
function createFakeGhBin(binDir, opts = {}) {
  fs.mkdirSync(binDir, { recursive: true });
  const repo = opts.repo || 'acme/demo';
  const user = opts.user || 'tester';
  if (opts.logFile) {
    fs.writeFileSync(path.join(binDir, '.fake-gh-log-path'), opts.logFile);
  }
  const logSnippet = `if [[ -f "$_d/.fake-gh-log-path" ]]; then printf '%s\\n' "$*" >> "$(cat "$_d/.fake-gh-log-path")"; fi\n`;
  const body = `${logSnippet}
if [[ "\${1:-}" == "--version" ]]; then
  printf 'gh version 2.60.0\\n'
  exit 0
fi
if [[ "\${1:-}" == "auth" && "\${2:-}" == "status" ]]; then
  printf 'Logged in to github.com as %s\\n' ${JSON.stringify(user)}
  exit 0
fi
if [[ "\${1:-}" == "repo" && "\${2:-}" == "view" ]]; then
  printf '%s\\n' ${JSON.stringify(repo)}
  exit 0
fi
if [[ "\${1:-}" == "api" && "\${2:-}" == "user" ]]; then
  printf '%s\\n' ${JSON.stringify(user)}
  exit 0
fi
${opts.extraBash || ''}
if [[ "\${1:-}" == "pr" && "\${2:-}" == "view" && -n ${JSON.stringify(opts.prViewStdout || '')} ]]; then
  printf '%s\\n' ${JSON.stringify(opts.prViewStdout || '')}
  exit 0
fi
if [[ "\${1:-}" == "pr" && "\${2:-}" == "list" && -n ${JSON.stringify(opts.prListStdout || '')} ]]; then
  printf '%s\\n' ${JSON.stringify(opts.prListStdout || '')}
  exit 0
fi
printf '[]\\n'
exit 0
`;
  return createFakeBin(binDir, 'gh', body);
}

/**
 * Run the real L0 pipeline in-process while capturing stdout/stderr.
 * @param {string[]} argv
 * @param {Record<string, any>} [deps]
 */
async function runFlowInProcess(argv, deps = {}) {
  let stdout = '';
  let stderr = '';
  const code = await runL0Pipeline(argv, {
    ...deps,
    stdout: (s) => { stdout += String(s); },
    stderr: (s) => { stderr += String(s); },
  });
  return { status: code, stdout, stderr };
}

module.exports = {
  assertValidFakePayload,
  fastCopyDir,
  createFakeBin,
  createFakeNodeBin,
  runFlow,
  createFakeLoopxBin,
  createFakeGhBin,
  runFlowInProcess,
};
