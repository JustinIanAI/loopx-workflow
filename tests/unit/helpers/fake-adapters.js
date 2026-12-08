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
const { assertSchemaVersion, SCHEMA_WHITELIST, PAYLOAD_CONTRACTS } = require('../../../lib/capability-probe');
const { HELP_PRELUDE } = require('./capability-stub');
const { main: cliMain } = require('../../../lib/cli');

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

  const logSnippet = opts.logFile
    ? `printf '%s\\n' "$*" >> ${JSON.stringify(opts.logFile)}\n`
    : '';

  const script = `#!/usr/bin/env bash
set -u
${logSnippet}
if [[ "\${1:-}" == "--version" ]]; then
  printf 'loopx %s\\n' ${JSON.stringify(version)}
  exit 0
fi
${HELP_PRELUDE}
${opts.extraBash || ''}
if [[ "$*" == *"status"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d.status){process.stdout.write(JSON.stringify(d.status));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"list"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.list"]){process.stdout.write(JSON.stringify(d["todo.list"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"add"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.add"]){process.stdout.write(JSON.stringify(d["todo.add"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"plan"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.plan"]){process.stdout.write(JSON.stringify(d["todo.plan"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"claim"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.claim"]){process.stdout.write(JSON.stringify(d["todo.claim"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"todo"* && "$*" == *"complete"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["todo.complete"]){process.stdout.write(JSON.stringify(d["todo.complete"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"change-quality"* && "$*" == *"prepare"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["change-quality.prepare"]){process.stdout.write(JSON.stringify(d["change-quality.prepare"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"change-quality"* && "$*" == *"verify"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["change-quality.verify"]){process.stdout.write(JSON.stringify(d["change-quality.verify"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
if [[ "$*" == *"goal-acceptance"* && "$*" == *"verify"* ]]; then
  if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(d["goal-acceptance.verify"]){process.stdout.write(JSON.stringify(d["goal-acceptance.verify"]));process.exit(0);} process.exit(1);' ${JSON.stringify(dataFile)}; then exit 0; fi
fi
printf '{"ok":true}\\n'
exit 0
`;
  const binPath = path.join(binDir, 'loopx');
  fs.writeFileSync(binPath, script, { mode: 0o755 });
  return binPath;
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
  const logSnippet = opts.logFile
    ? `printf '%s\\n' "$*" >> ${JSON.stringify(opts.logFile)}\n`
    : '';
  const script = `#!/usr/bin/env bash
set -u
${logSnippet}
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
  const binPath = path.join(binDir, 'gh');
  fs.writeFileSync(binPath, script, { mode: 0o755 });
  return binPath;
}

/**
 * Run `lib/cli.js` in-process without spawning a child Node process.
 * Captures stdout/stderr and returns `{ status, stdout, stderr }`.
 *
 * @param {string[]} argv
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runCliInProcess(argv) {
  let stdout = '';
  let stderr = '';
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  // @ts-ignore - capturing writes in-process for test harness
  process.stdout.write = (chunk) => { stdout += String(chunk); return true; };
  // @ts-ignore
  process.stderr.write = (chunk) => { stderr += String(chunk); return true; };
  try {
    const status = cliMain(argv);
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

module.exports = {
  assertValidFakePayload,
  createFakeLoopxBin,
  createFakeGhBin,
  runCliInProcess,
};
