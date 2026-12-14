// @ts-check
'use strict';

const fs = require('node:fs');

/**
 * Safely parse a JSON string, returning fallback on failure.
 * @param {string} raw
 * @param {unknown} [fallback=null]
 * @returns {any}
 */
function safeParseJson(raw, fallback = null) {
  try {
    return JSON.parse(String(raw || ''));
  } catch {
    return fallback;
  }
}

/**
 * Extract the first balanced JSON object from a noisy stdout string.
 * @param {string} raw
 * @returns {any}
 */
function extractFirstJsonObject(raw) {
  const s = String(raw || '');
  for (let start = s.indexOf('{'); start !== -1; start = s.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = start; i < s.length; i += 1) {
      const c = s[i];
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
      if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end === -1) break;
    try {
      return JSON.parse(s.slice(start, end));
    } catch {
      // keep probing after noisy prefix
    }
  }
  return null;
}

/**
 * Read and parse a JSON file, returning fallback if missing or invalid.
 * @param {string} filePath
 * @param {unknown} [fallback=null]
 * @returns {any}
 */
function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Read a dotted path from an object.
 * @param {any} obj
 * @param {string} dottedPath
 * @returns {unknown}
 */
function jsonPathGet(obj, dottedPath) {
  if (!obj || typeof obj !== 'object') return undefined;
  let cur = obj;
  for (const part of String(dottedPath || '').split('.').filter(Boolean)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

module.exports = {
  safeParseJson,
  extractFirstJsonObject,
  readJsonFile,
  jsonPathGet,
};
