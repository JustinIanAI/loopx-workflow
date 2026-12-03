#!/usr/bin/env node
'use strict';

/**
 * lib/todo-sync.js — ADR-0016 执行表解析与注入计划（W10 / REQ-TODO-SYNC-1）
 *
 * 纯函数 + 薄 CLI：bash 侧只负责能力门、Gate1 校验与 loopx 调用；本模块负责
 *  - 解析 04-contract.md 的固定四列 Story 执行表
 *  - 校验 Story 与 03-stories.md / AC 矩阵对齐、scope 非空、依赖可解析且无环
 *  - 生成拓扑序、operation_id 与确定性 todo_id
 *
 * 子命令：
 *   plan   --feature <f> --contract <04-contract.md> --stories <03-stories.md>
 *   render --feature <f> --contract <...> --stories <...>   # TSV，供 bash 逐行注入
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const COLUMNS = ['Story ID', 'Required Write Scope', 'Depends On', 'Validation Command'];
const STORY_RE = /^Story-[A-Za-z0-9_-]+$/;
const PREFIX_ESCAPE = /[.*+?^${}()|[\]\\]/g;

function emitAndExit(payload, code) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(code);
}

function fail(code, message, details) {
  emitAndExit({ ok: false, code, message, details: details || [] }, 3);
}

function parseArgs(argv) {
  const opts = { feature: null, contract: null, stories: null, plan: null, list: null, supersede: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const take = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) fail('USAGE', `${arg} 需要取值`);
      i += 1;
      return value;
    };
    if (arg === '--feature') opts.feature = take();
    else if (arg === '--contract') opts.contract = take();
    else if (arg === '--stories') opts.stories = take();
    else if (arg === '--plan') opts.plan = take();
    else if (arg === '--list') opts.list = take();
    else if (arg === '--supersede') opts.supersede = take();
    else if (arg === '--scopes') opts.scopes = take();
    else if (arg === '--repo') opts.repo = take();
    else fail('USAGE', `未知参数 ${arg}`);
  }
  return opts;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function stripCell(raw) {
  return String(raw).trim().replace(/^`+|`+$/g, '').trim();
}

function splitCells(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) body = body.slice(0, -1);
  return body.split('|').map((cell) => cell.trim());
}

function parseStoryTable(contractText, options = {}) {
  const reject = options.soft === true
    ? (code, message, details) => { throw Object.assign(new Error(message), { code, details }); }
    : fail;
  const lines = String(contractText).split(/\r?\n/);
  let headerAt = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*\|/.test(lines[i])) continue;
    const cells = splitCells(lines[i]).map(stripCell);
    if (cells.length === COLUMNS.length && cells.every((cell, idx) => cell === COLUMNS[idx])) {
      headerAt = i;
      break;
    }
  }
  if (headerAt < 0) {
    if (options.allowMissing === true) return [];
    reject('MISSING_STORY_TABLE', `未找到 Story 执行表（固定四列：${COLUMNS.join(' / ')}）`, [
      '请按 ADR-0016 决策 3 在 04-contract.md 中补齐执行表'
    ]);
  }

  const rows = [];
  const seen = new Set();
  for (let i = headerAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) break;
    const cells = splitCells(line);
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, '')))) continue;
    if (cells.length !== COLUMNS.length) {
      reject('INVALID_ROW', `Story 执行表第 ${i + 1} 行列数不是 ${COLUMNS.length}`, [line.trim()]);
    }
    const storyId = stripCell(cells[0]);
    if (!STORY_RE.test(storyId)) {
      reject('INVALID_STORY_ID', `非法 Story ID "${storyId}"`, ['Story ID 必须匹配 Story-<id>']);
    }
    if (seen.has(storyId)) reject('DUPLICATE_STORY', `Story ${storyId} 在执行表中重复出现`);
    seen.add(storyId);

    const writeScopes = stripCell(cells[1])
      .split(',')
      .map(stripCell)
      .filter(Boolean);
    if (!writeScopes.length) {
      reject('EMPTY_WRITE_SCOPE', `Story ${storyId} 的 Required Write Scope 为空`, ['空 scope 必须 fail-closed（ADR-0016 决策 3）']);
    }

    const depRaw = stripCell(cells[2]);
    const dependsOn = /^(—|-|–)?$/.test(depRaw)
      ? []
      : depRaw.split(',').map(stripCell).filter(Boolean);

    const validationRaw = stripCell(cells[3]);
    rows.push({
      story_id: storyId,
      write_scopes: writeScopes,
      depends_on: dependsOn,
      validation_command: validationRaw ? validationRaw : null
    });
  }

  if (!rows.length) reject('EMPTY_STORY_TABLE', 'Story 执行表没有任何数据行');
  return rows;
}

function assertStoriesAligned(rows, storiesText, contractText) {
  const details = [];
  const storyIds = [...new Set([...String(storiesText).matchAll(/\bStory-[A-Za-z0-9_-]+\b/g)].map((m) => m[0]))];
  for (const row of rows) {
    if (!storyIds.includes(row.story_id)) details.push(`Story ${row.story_id} 不在 03-stories.md`);
  }

  let matrix = '';
  const heading = contractText.search(/^#{1,6}[^\n]*(?:AC\s*矩阵|Acceptance Criteria)/im);
  if (heading >= 0) {
    const rest = contractText.slice(heading);
    const next = rest.slice(1).search(/\n#{1,6} /);
    matrix = next >= 0 ? rest.slice(0, next + 1) : rest;
  }
  for (const row of rows) {
    if (!matrix || !new RegExp(`\\b${row.story_id}\\b`).test(matrix)) {
      details.push(`Story ${row.story_id} 不在契约 AC 矩阵`);
    }
  }
  if (details.length) fail('STORY_ALIGNMENT', 'Story 执行表与 03-stories / AC 矩阵不一致', details);
}

function topoSort(rows) {
  const byId = new Map(rows.map((row) => [row.story_id, row]));
  const missing = [];
  for (const row of rows) {
    for (const dep of row.depends_on) {
      if (!byId.has(dep)) missing.push(`${row.story_id} -> ${dep}`);
      if (dep === row.story_id) missing.push(`${row.story_id} -> ${dep}（自依赖）`);
    }
  }
  if (missing.length) fail('UNKNOWN_DEPENDENCY', 'Depends On 指向不存在的 Story 或自依赖', missing);

  const remaining = new Map(rows.map((row) => [row.story_id, new Set(row.depends_on)]));
  const order = [];
  let progressed = true;
  while (remaining.size && progressed) {
    progressed = false;
    for (const row of rows) {
      if (!remaining.has(row.story_id)) continue;
      if (remaining.get(row.story_id).size === 0) {
        order.push(row.story_id);
        remaining.delete(row.story_id);
        progressed = true;
        for (const other of remaining.values()) other.delete(row.story_id);
      }
    }
  }
  if (remaining.size) {
    fail('DEPENDENCY_CYCLE', 'Depends On 存在环依赖', [...remaining.keys()]);
  }
  return order;
}

function operationId(feature, sha12, storyId) {
  return `wf-sync:${feature}:${sha12}:${storyId}`;
}

function todoIdFor(opId) {
  return 'todo_' + crypto.createHash('sha256').update(opId, 'utf8').digest('hex').slice(0, 24);
}

function scopeToRegExp(scope) {
  const raw = String(scope || '').trim().replace(/^\.\//, '');
  if (!raw) return null;
  let re = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  re = re.replace(/\*\*/g, '\u0000GLOBSTAR\u0000').replace(/\*/g, '[^/]*').replace(/\u0000GLOBSTAR\u0000/g, '.*');
  try {
    return new RegExp('^' + re + '$');
  } catch (_) {
    return null;
  }
}

function matchScopes(paths, scopes) {
  const patterns = scopes.map(scopeToRegExp).filter(Boolean);
  const violations = [];
  for (const raw of paths) {
    const file = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!file) continue;
    if (!patterns.some((re) => re.test(file))) violations.push(file);
  }
  return { ok: violations.length === 0, violations };
}

function checkDrift(plan, listJson, supersedeIds) {
  const prefix = new RegExp(`\\[wf-sync:${String(plan.feature).replace(PREFIX_ESCAPE, '\\$&')}\\]\\s+(Story-[A-Za-z0-9_-]+)`);
  const currentIds = new Set(plan.rows.map((row) => row.todo_id));
  const items = Array.isArray(listJson && listJson.todos) ? listJson.todos : [];
  const drift = [];
  for (const item of items) {
    const match = prefix.exec(String(item.text || ''));
    if (!match) continue;
    if (item.done === true || item.status === 'done') continue;
    if (currentIds.has(item.todo_id)) continue;
    drift.push({ todo_id: item.todo_id, story_id: match[1] });
  }

  const driftIds = new Set(drift.map((row) => row.todo_id));
  const requested = [...new Set(supersedeIds || [])];
  const invalid = requested.filter((id) => !driftIds.has(id));
  const unrequested = drift.filter((row) => !requested.includes(row.todo_id)).map((row) => row.todo_id);
  const byStory = new Map(plan.rows.map((row) => [row.story_id, row.todo_id]));
  const supersede = drift
    .filter((row) => requested.includes(row.todo_id))
    .map((row) => ({ todo_id: row.todo_id, successor_todo_id: byStory.get(row.story_id) || null }));

  return {
    ok: invalid.length === 0 && unrequested.length === 0,
    drift,
    unrequested,
    invalid,
    supersede
  };
}

function buildPlan(opts) {
  if (!fs.existsSync(opts.contract)) fail('MISSING_CONTRACT', `未找到契约文件: ${opts.contract}`);
  if (!opts.stories || !fs.existsSync(opts.stories)) {
    fail('MISSING_STORIES', `未找到 03-stories.md: ${opts.stories || '(未提供)'}`);
  }
  const contractText = fs.readFileSync(opts.contract, 'utf8');
  const storiesText = fs.readFileSync(opts.stories, 'utf8');
  const rows = parseStoryTable(contractText);
  assertStoriesAligned(rows, storiesText, contractText);
  const order = topoSort(rows);
  const sha12 = sha256File(opts.contract).slice(0, 12);

  const byId = new Map(rows.map((row) => [row.story_id, row]));
  const unblocks = {};
  for (const row of rows) {
    for (const dep of row.depends_on) {
      (unblocks[dep] = unblocks[dep] || []).push(row.story_id);
    }
  }

  return {
    ok: true,
    feature: opts.feature,
    contract_sha12: sha12,
    order,
    rows: order.map((id) => {
      const row = byId.get(id);
      const opId = operationId(opts.feature, sha12, id);
      return {
        ...row,
        operation_id: opId,
        todo_id: todoIdFor(opId),
        unblocks: (unblocks[id] || []).map((story) => todoIdFor(operationId(opts.feature, sha12, story))),
        unblocks_stories: unblocks[id] || []
      };
    })
  };
}

function main() {
  const [sub, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest);
  if (sub === 'check-drift') return mainCheckDrift(opts);
  if (sub === 'match-scopes') return mainMatchScopes(opts);
  if (sub === 'allowlist') return mainAllowlist(opts);
  if (sub !== 'plan' && sub !== 'render') fail('USAGE', `未知子命令 ${sub || '(空)'}`);
  if (!opts.feature) fail('USAGE', '缺少 --feature');
  if (!opts.contract) fail('USAGE', '缺少 --contract');

  const plan = buildPlan(opts);
  if (sub === 'plan') {
    process.stdout.write(JSON.stringify(plan) + '\n');
    return;
  }
  for (const row of plan.rows) {
    const fields = [
      row.story_id,
      row.todo_id,
      row.operation_id,
      row.write_scopes.join(','),
      row.validation_command || '',
      row.unblocks.join(',')
    ];
    process.stdout.write(fields.join('\t') + '\n');
  }
}

function mainMatchScopes(opts) {
  if (!opts.scopes) fail('USAGE', 'match-scopes 需要 --scopes');
  let raw = '';
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    const paths = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    process.stdout.write(JSON.stringify(matchScopes(paths, opts.scopes.split(','))) + '\n');
  });
}

function mainAllowlist(opts) {
  if (!opts.feature) fail('USAGE', 'allowlist 需要 --feature');
  if (!opts.contract) fail('USAGE', 'allowlist 需要 --contract');
  if (!fs.existsSync(opts.contract)) fail('MISSING_CONTRACT', `未找到契约文件: ${opts.contract}`);
  const contractText = fs.readFileSync(opts.contract, 'utf8');
  let rows = [];
  try {
    rows = parseStoryTable(contractText, { allowMissing: true, soft: true });
  } catch (_) {
    rows = [];
  }
  const repo = opts.repo || process.cwd();
  const scopes = new Set();
  for (const row of rows) for (const scope of row.write_scopes) scopes.add(scope);
  scopes.add(`specs/features/${opts.feature}/**`);
  scopes.add('specs/archive/verification-harness/proofs/**');
  for (const rel of ['docs/prd/loopx-workflow.md', 'docs/design/loopx-workflow-design.md']) {
    if (fs.existsSync(path.join(repo, rel))) scopes.add(rel);
  }
  const adrIds = [...new Set([...contractText.matchAll(/\bADR-(\d{4})\b/g)].map((m) => m[1]))];
  for (const id of adrIds) {
    let names = [];
    try { names = fs.readdirSync(path.join(repo, 'docs/adr')); } catch (_) { names = []; }
    for (const name of names) if (name.startsWith(`${id}-`)) scopes.add(`docs/adr/${name}`);
  }
  process.stdout.write([...scopes].join(',') + '\n');
}

function mainCheckDrift(opts) {
  if (!opts.plan || !opts.list) fail('USAGE', 'check-drift 需要 --plan 与 --list');
  let plan;
  let list;
  try {
    plan = JSON.parse(fs.readFileSync(opts.plan, 'utf8'));
    list = JSON.parse(fs.readFileSync(opts.list, 'utf8'));
  } catch (err) {
    fail('INVALID_JSON', `无法解析计划或 Todo 列表 JSON: ${err.message}`);
  }
  const supersede = String(opts.supersede || '').split(',').map((s) => s.trim()).filter(Boolean);
  process.stdout.write(JSON.stringify(checkDrift(plan, list, supersede)) + '\n');
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    fail('INTERNAL', err && err.message ? err.message : String(err));
  }
}

module.exports = {
  COLUMNS,
  parseStoryTable,
  topoSort,
  buildPlan,
  checkDrift,
  matchScopes,
  operationId,
  todoIdFor
};
