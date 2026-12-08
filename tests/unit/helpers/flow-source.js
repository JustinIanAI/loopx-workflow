'use strict';
/**
 * Reads the complete modular loopx-flow shell source (`bin/loopx-flow` +
 * `lib/workflows/shell/*.sh`) for structural/static unit test assertions.
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * @param {string} [flowOrRoot] Path to either `bin/loopx-flow` or project root.
 * @returns {string}
 */
function readFlowSource(flowOrRoot) {
  const input = flowOrRoot || path.resolve(__dirname, '../../..');
  const root = path.basename(input) === 'loopx-flow' ? path.resolve(path.dirname(input), '..') : path.resolve(input);
  const parts = [];
  const mainBin = path.join(root, 'bin/loopx-flow');
  if (fs.existsSync(mainBin)) parts.push(fs.readFileSync(mainBin, 'utf8'));
  const shellDir = path.join(root, 'lib/workflows/shell');
  if (fs.existsSync(shellDir)) {
    for (const name of fs.readdirSync(shellDir).filter((f) => f.endsWith('.sh')).sort()) {
      parts.push(fs.readFileSync(path.join(shellDir, name), 'utf8'));
    }
  }
  return parts.join('\n');
}

module.exports = { readFlowSource };
