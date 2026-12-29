#!/usr/bin/env node
'use strict';

/**
 * docs-static-check.js — 纯文档 PR 的静态三项核验（ADR-0006 / REQ-DOCS-DELIVERY-1）
 *
 * 只检查本次 diff 内的 docs/** 与 specs/** Markdown：
 *   1. ADR 元数据（状态、日期、Accepted 授权评论）
 *   2. 交叉引用（相对链接、ADR-NNNN、REQ-*）
 *   3. Markdown 语法（围栏、HTML 注释、表格列数）
 *
 * 退出码：0 通过；1 失败；3 不是纯文档 diff（调用方应走完整审查）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ADR_STATUS = new Set(['Proposed', 'Accepted', 'Absorbed', 'Superseded', 'Rejected', 'Deprecated']);
const VALID_REQ = /^REQ-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

function argFrom(argv, name, def = '') {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
}

function normalize(p) {
  return String(p || '').trim().replace(/^\.\//, '').replace(/\\/g, '/');
}

function isDocs(p) {
  return /^(docs|specs)\/.+\.md$/.test(p);
}

function read(repo, head, rel) {
  // 必须读被审 head 的内容，不能读当前工作树：评审者可能在 main 检出上审他人 PR。
  return execFileSync('git', ['-C', repo, 'show', `${head}:${rel}`], { encoding: 'utf8' });
}

function existsAt(repo, head, rel) {
  try {
    execFileSync('git', ['-C', repo, 'cat-file', '-e', `${head}:${rel}`], { stdio: 'ignore' });
    return true;
  } catch (_) { return false; }
}

function listAt(repo, head, dir) {
  try {
    return execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', `${head}:${dir}`], { encoding: 'utf8' })
      .split(/\r?\n/).filter(Boolean);
  } catch (_) { return []; }
}

function relTargets(text) {
  const out = [];
  const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push(m[1]);
  return out;
}

function splitLink(target) {
  const hash = target.indexOf('#');
  return hash >= 0 ? target.slice(0, hash) : target;
}

function checkAdr(repo, head, files, accepted) {
  const errors = [];
  for (const f of files.filter((p) => p.startsWith('docs/adr/') && p.endsWith('.md'))) {
    const text = read(repo, head, f);
    const statusM = text.match(/^\s*-\s*\*\*状态\*\*\s*[:：]\s*([^\s（(，,]+)/m);
    if (!statusM) {
      errors.push(`${f}: 缺少 "- **状态**：" 行`);
      continue;
    }
    const status = statusM[1].replace(/[，,。].*$/, '').trim();
    if (!ADR_STATUS.has(status)) {
      errors.push(`${f}: 非法 ADR 状态 "${status}"（允许 ${[...ADR_STATUS].join('/')}）`);
    }
    const dateM = text.match(/^\s*-\s*\*\*日期\*\*\s*[:：]\s*(\d{4}-\d{2}-\d{2})\s*$/m);
    if (!dateM) errors.push(`${f}: 缺少合法的 "- **日期**：YYYY-MM-DD" 行`);
    if (f.startsWith('docs/adr/archive/')) {
      if (status !== 'Absorbed' && status !== 'Superseded') {
        errors.push(`${f}: 归档 ADR 状态必须为 Absorbed/Superseded（当前 "${status}"）`);
      }
    } else if (status === 'Accepted' && !accepted.has(f)) {
      errors.push(`${f}: 状态为 Accepted，但当前 head 上没有 adr-accepted: ${f} 授权评论`);
    }
  }
  return errors;
}

function checkRefs(repo, head, files) {
  const errors = [];
  const prd = existsAt(repo, head, 'docs/prd/loopx-workflow.md') ? read(repo, head, 'docs/prd/loopx-workflow.md') : '';
  const adrFiles = [...listAt(repo, head, 'docs/adr'), ...listAt(repo, head, 'docs/adr/archive')];
  for (const f of files) {
    const text = read(repo, head, f);
    for (const raw of relTargets(text)) {
      const target = splitLink(raw);
      if (!target || /^(https?:|mailto:|#)/i.test(target)) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(f), target));
      if (resolved.startsWith('..')) {
        errors.push(`${f}: 链接越出仓库 "${raw}"`);
        continue;
      }
      if (!existsAt(repo, head, resolved)) errors.push(`${f}: 死链 "${raw}"`);
    }
    for (const m of text.matchAll(/\bADR-(\d{4})\b/g)) {
      if (!adrFiles.some((name) => name.startsWith(`${m[1]}-`))) {
        errors.push(`${f}: 引用了不存在的 ADR-${m[1]}`);
      }
    }
    for (const m of text.matchAll(/\b(REQ-[A-Z0-9]+(?:-[A-Z0-9]+)+)\b/g)) {
      if (!VALID_REQ.test(m[1])) continue;
      if (!prd.includes(m[1])) errors.push(`${f}: 引用了 PRD 中不存在的 ${m[1]}`);
    }
  }
  return errors;
}

function checkMarkdown(repo, head, files) {
  const errors = [];
  for (const f of files) {
    const text = read(repo, head, f);
    const lines = text.split(/\r?\n/);
    const fences = lines.filter((l) => /^\s*(```|~~~)/.test(l));
    if (fences.length % 2 !== 0) errors.push(`${f}: 代码围栏未闭合（${fences.length} 个）`);
    const openComments = (text.match(/<!--/g) || []).length;
    const closeComments = (text.match(/-->/g) || []).length;
    if (openComments !== closeComments) {
      errors.push(`${f}: HTML 注释不成对（<!-- ${openComments} / --> ${closeComments}）`);
    }
    let block = [];
    const flush = () => {
      if (block.length >= 2) {
        const cols = block[0].text.split('|').length;
        const bad = block.find((l) => l.text.split('|').length !== cols);
        if (bad) errors.push(`${f}:${bad.lineNo}: 表格列数与表头不一致`);
      }
      block = [];
    };
    lines.forEach((line, idx) => {
      if (/^\s*\|.*\|\s*$/.test(line)) block.push({ text: line, lineNo: idx + 1 });
      else flush();
    });
    flush();
  }
  return errors;
}

function runDocsStaticCheck(argv = process.argv.slice(2), io = {}) {
  const out = typeof io.stdout === 'function' ? io.stdout : (s) => process.stdout.write(s);
  const err = typeof io.stderr === 'function' ? io.stderr : (s) => process.stderr.write(s);
  const repo = path.resolve(argFrom(argv, '--repo', process.cwd()));
  const base = argFrom(argv, '--base');
  const head = argFrom(argv, '--head', 'HEAD');
  const accepted = new Set(
    argFrom(argv, '--adr-accepted', '').split(',').map((s) => normalize(s)).filter(Boolean),
  );
  if (!base) {
    err('缺少 --base <ref>\n');
    return 2;
  }
  let changed = [];
  try {
    changed = git(repo, ['diff', '--name-only', `${base}...${head}`]).split(/\r?\n/).map(normalize).filter(Boolean);
  } catch (e) {
    err(`无法计算 diff: ${e.message}\n`);
    return 1;
  }
  const docsOnly = changed.length > 0 && changed.every(isDocs);
  if (!docsOnly) {
    const msg = `不是纯文档 diff（${changed.length} 个文件，含非 docs/specs Markdown）`;
    if (argv.includes('--json')) {
      out(`${JSON.stringify({ ok: false, docs_only: false, scope: changed, checks: [], errors: [msg] })}\n`);
    } else {
      out(`${msg}\n`);
    }
    return 3;
  }

  const adrErrors = checkAdr(repo, head, changed, accepted);
  const refErrors = checkRefs(repo, head, changed);
  const mdErrors = checkMarkdown(repo, head, changed);
  const checks = [
    { id: 'adr_metadata', status: adrErrors.length ? 'fail' : 'pass', detail: adrErrors.join('; ') || `${changed.filter((p) => p.startsWith('docs/adr/')).length} 个 ADR` },
    { id: 'cross_refs', status: refErrors.length ? 'fail' : 'pass', detail: refErrors.join('; ') || '所有相对链接与编号引用可解析' },
    { id: 'markdown', status: mdErrors.length ? 'fail' : 'pass', detail: mdErrors.join('; ') || '围栏/注释/表格合规' },
  ];
  const errors = [...adrErrors, ...refErrors, ...mdErrors];
  const result = { ok: errors.length === 0, docs_only: true, scope: changed, checks, errors };
  if (argv.includes('--json')) {
    out(`${JSON.stringify(result)}\n`);
  } else {
    out('Docs-only static verification (ADR-0006 / REQ-DOCS-DELIVERY-1)\n');
    out(`Scope: ${base}...${head} (${changed.length} files, all docs/specs)\n`);
    for (const [i, c] of checks.entries()) {
      out(`[${i + 1}/3] ${c.id.padEnd(16)} ${c.status.toUpperCase()}  ${c.detail}\n`);
    }
    out('Not covered: semantic claims ("已实现"), runtime behavior (file set has none)\n');
  }
  return errors.length ? 1 : 0;
}

if (require.main === module) {
  process.exit(runDocsStaticCheck(process.argv.slice(2)));
}

module.exports = { runDocsStaticCheck };
