#!/usr/bin/env node
// @ts-check
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { extractFirstJsonObject, jsonPathGet } = require('./infra/json');
const {
  normalizeLogin,
  matchGateCommentAuthor,
  isModeAReviewOk,
  findModeAApproverLogin,
} = require('./domain/decisions');

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'json-get') {
    const dotted = rest[0] || '';
    const file = rest[1] || '';
    const raw = file && file !== '-' ? fs.readFileSync(file, 'utf8') : readStdin();
    try {
      const data = JSON.parse(raw);
      const val = jsonPathGet(data, dotted);
      if (val !== undefined && val !== null) {
        process.stdout.write(typeof val === 'object' ? JSON.stringify(val) : String(val));
      }
      return 0;
    } catch {
      return 1;
    }
  }

  if (cmd === 'sha256-file') {
    const file = rest[0];
    if (!file || !fs.existsSync(file)) return 1;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    process.stdout.write(hash + '\n');
    return 0;
  }

  if (cmd === 'readiness-json') {
    const raw = rest[0] !== undefined ? rest[0] : readStdin();
    const obj = extractFirstJsonObject(raw);
    if (!obj) {
      process.stderr.write('readiness JSON 解析失败\n');
      return 1;
    }
    process.stdout.write(JSON.stringify(obj));
    return 0;
  }

  if (cmd === 'gate-comment-author') {
    const [marker, idMode, idLogin, selfKey, ...pairs] = rest;
    const raw = readStdin().trim();
    /** @type {Array<any>} */
    const rows = [];
    try {
      let i = 0;
      while (i < raw.length) {
        while (i < raw.length && /\s/.test(raw[i])) i += 1;
        if (i >= raw.length) break;
        if (raw[i] !== '[') return 2;
        let depth = 0;
        let inStr = false;
        let esc = false;
        const start = i;
        for (; i < raw.length; i += 1) {
          const c = raw[i];
          if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
            continue;
          }
          if (c === '"') {
            inStr = true;
            continue;
          }
          if (c === '[') depth += 1;
          else if (c === ']') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
        }
        if (depth !== 0) return 2;
        rows.push(...JSON.parse(raw.slice(start, i)));
      }
    } catch {
      return 2;
    }
    /** @type {Record<string, string>} */
    const need = {};
    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx > 0) need[pair.slice(0, idx)] = pair.slice(idx + 1);
    }
    const login = matchGateCommentAuthor(rows, { marker, idMode, idLogin, selfKey, need });
    if (!login) return 1;
    process.stdout.write(login);
    return 0;
  }

  if (cmd === 'mode-a-review-ok') {
    const head = rest[0] || '';
    try {
      const data = JSON.parse(readStdin());
      const ok = isModeAReviewOk(data[0], data[1], data[2], data[3], head);
      return ok ? 0 : 1;
    } catch {
      return 1;
    }
  }

  if (cmd === 'mode-a-approver') {
    const head = rest[0] || '';
    try {
      const data = JSON.parse(readStdin());
      process.stdout.write(findModeAApproverLogin(data[0], data[3], head));
      return 0;
    } catch {
      return 1;
    }
  }

  if (cmd === 'pr-marker-author-ok') {
    const [marker, allowedCsv] = rest;
    try {
      const d = JSON.parse(readStdin());
      const allowed = new Set(String(allowedCsv || '').split(',').map(normalizeLogin).filter(Boolean));
      if (d.author && d.author.login) allowed.add(normalizeLogin(d.author.login));
      const hit = (Array.isArray(d.comments) ? d.comments : []).some(/** @param {any} c */ (c) => (
        String((c && c.body) || '').includes(marker)
        && allowed.has(normalizeLogin(c && c.author && c.author.login))
      ));
      return hit ? 0 : 1;
    } catch {
      return 1;
    }
  }

  process.stderr.write(`lib/cli.js: unknown command: ${cmd || ''}\n`);
  return 2;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main };
