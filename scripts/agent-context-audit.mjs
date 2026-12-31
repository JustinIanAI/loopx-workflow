#!/usr/bin/env node
// Inventory and mechanically verify agent-facing text.
//
// `node scripts/agent-context-audit.mjs` prints a Markdown inventory.
// `--json` prints the same data as JSON.
// `--check` fails closed on dead references, stale inventories and budget
// overruns. It is wired into `npm run lint` so prose cannot silently drift
// away from code, commands and files.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url),
  { stripFencedCodeBlocks } = require('../lib/domain/markers');
const AGENTS_BUDGET = 600;
const COLD_START_BUDGET = 2500;
const SKILL_DESCRIPTION_BUDGET = 320;

function git(args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
}

function tracked() {
  return git(['ls-files']).split('\n').filter((rel) => rel && exists(rel));
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function category(rel) {
  if (rel === 'AGENTS.md') return 'root-instruction';
  if (rel === 'README.md' || rel === 'docs/QUICKSTART.md') return 'entry-guide';
  if (rel.startsWith('skills/')) {
    if (/\/SKILL\.md$/.test(rel)) return 'skill-entry';
    if (rel.includes('/upstream/')) return 'skill-upstream';
    return 'skill-reference';
  }
  if (rel.startsWith('docs/prd/')) return 'product-requirement';
  if (rel.startsWith('docs/design/')) return 'design-spec';
  if (rel.startsWith('docs/adr/')) return 'decision-record';
  if (rel.startsWith('docs/agents/')) return 'agent-rule';
  if (rel.startsWith('docs/guides/')) return 'guide';
  if (rel.startsWith('docs/plans/')) return 'historical-plan';
  if (rel.startsWith('docs/research/')) return 'research';
  if (rel.startsWith('specs/features/')) return 'delivery-asset';
  if (rel.startsWith('specs/archive/')) return 'archived-asset';
  if (rel.startsWith('.github/')) return 'host-template';
  if (rel.startsWith('docs/')) return 'other-doc';
  return 'other';
}

function loadMode(rel) {
  if (rel === 'AGENTS.md') return 'auto';
  if (rel.startsWith('specs/archive/') || rel.startsWith('docs/plans/') || rel.startsWith('docs/research/')) return 'never';
  return 'on-demand';
}

const NORMATIVE = /\b(?:MUST|must|never|always|required|禁止|不得|必须|须|严禁)\b/u;

function stats(rel) {
  const text = read(rel);
  const lines = text.split('\n');
  return {
    path: rel,
    category: category(rel),
    load_mode: loadMode(rel),
    bytes: Buffer.byteLength(text, 'utf8'),
    lines: lines.length,
    headings: lines.filter((l) => /^#{1,6}\s/.test(l)).length,
    code_fences: (text.match(/^\s*(?:```|~~~)/gm) || []).length,
    normative_lines: lines.filter((l) => NORMATIVE.test(l)).length,
    links: (text.match(/\]\([^)\s]+\)/g) || []).length,
  };
}

function activeDocs(files) {
  return files.filter((rel) => rel.endsWith('.md') && (
    rel === 'AGENTS.md'
    || rel === 'README.md'
    || rel === 'docs/QUICKSTART.md'
    || (rel.startsWith('skills/') && !rel.includes('/upstream/'))
    || rel.startsWith('evals/agent-context/agents/')
    || rel.startsWith('.github/')
  ));
}

// Condition A/B snapshots under evals/agent-context/agents/ are frozen inputs of
// the recorded v3 ablation. They intentionally keep the paths that existed when
// the runs were captured (docs/agents/**, scripts/fast-fix-push.sh), which later
// waves retired. Listing them here keeps the dead-link scan on for every other
// eval path and every active document.
const HISTORICAL_SNAPSHOT_PATHS = new Set([
  'docs/agents/temp-artifacts.md', 'scripts/fast-fix-push.sh',
  'docs/agents/issue-tracker.md',
  'docs/agents/triage-labels.md',
  'docs/agents/domain.md',
]);

function classifyStatement(rel, line) {
  const s = line.trim();
  if (/mattpocock|wayfinder|\/triage|run-ocr-audit\.sh/i.test(s)) return 'Bucket 1 (Duplicate/External)';
  if (/\b(?:gate-lint|arch-guard|agent-context-audit|tsconfig|npm run|prove:freshness|createHermeticRepo|LOOPX_TMP_DIR|os\.tmpdir|check-result|change-quality|todo claim|todo plan|approve contract|status --next)\b/.test(s)) {
    return 'Bucket 2 (Mechanically Enforceable)';
  }
  if (/^(?:[0-9]+\.|[-*])\s+/.test(s) && NORMATIVE.test(s)) {
    return rel.startsWith('docs/prd/') || rel.startsWith('docs/design/')
      ? 'Bucket 2 (Mechanically Enforceable)'
      : 'Bucket 3 (Irreducible Judgment)';
  }
  return 'Bucket 3 (Irreducible Judgment)';
}

function statementAudit(files) {
  const target = files.filter((rel) => rel.endsWith('.md') && (
    rel === 'AGENTS.md'
    || /^skills\/[^/]+\/SKILL\.md$/.test(rel)
    || rel === 'skills/README.md'
    || rel.startsWith('.github/')
    || rel.startsWith('docs/prd/')
    || rel.startsWith('docs/design/')
  ));
  const items = [];
  for (const rel of target) {
    const body = stripFencedCodeBlocks(read(rel).replace(/^---\n[\s\S]*?\n---\n?/, ''));
    const lines = body.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line || /^#+\s/.test(line) || /^\|[-\s|:]+\|$/.test(line) || /^<!--/.test(line)) continue;
      if (!/^(?:[0-9]+\.|[-*])\s+/.test(line) && !NORMATIVE.test(line)) continue;
      items.push({
        file: rel,
        line: i + 1,
        bucket: classifyStatement(rel, line),
        text: line.slice(0, 140),
      });
    }
  }
  return items;
}

function relativeLinks(text) {
  const out = [];
  const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const target = m[1].split('#')[0];
    if (!target || /^(?:https?:|mailto:|#)/i.test(target)) continue;
    out.push(target);
  }
  return out;
}

function backtickedPaths(text) {
  const out = [];
  const repoPrefix = /^(?:docs|skills|scripts|tests|specs|bin|lib|types|\.github|\.loopx)\//;
  for (const line of stripFencedCodeBlocks(text).split('\n')) {
    if (/(?:未落地|未生效|规划中|planned)/u.test(line)) continue;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      const raw = m[1].trim();
      if (!raw.includes('/')) continue;
      if (/[*<>{} $\u2026]|NNNN/.test(raw)) continue;
      if (/^(?:npm|node|git|gh|loopx|http)/.test(raw)) continue;
      const clean = raw.replace(/[.,;:]+$/, '');
      if (!repoPrefix.test(clean)) continue;
      if (/[#|→]/.test(clean)) continue;
      if (/^specs\/(?:features|archive)\//.test(clean)) continue;
      if (!/\.(?:md|js|mjs|cjs|sh|json|ya?ml|html|ts|txt)$/.test(clean) && !exists(clean)) continue;
      out.push(clean);
    }
  }
  return out;
}

function designSections() {
  const text = read('docs/design/loopx-workflow-design.md');
  return new Set(Array.from(text.matchAll(/^##\s+(\d+)\./gm), (m) => m[1]));
}

function reqIds() {
  return new Set(Array.from(
    read('docs/prd/loopx-workflow.md').matchAll(/\bREQ-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g),
    (m) => m[0],
  ));
}

function adrIds(files) {
  return new Set(files
    .filter((f) => /^docs\/adr\/(?:archive\/)?(\d{4})-.+\.md$/.test(f))
    .map((f) => f.match(/^docs\/adr\/(?:archive\/)?(\d{4})-/)[1]));
}

function cliCommands() {
  const pipeline = require(path.join(ROOT, 'lib/workflows/pipeline.js'));
  const out = new Set();
  for (const [name, spec] of Object.entries(pipeline.COMMANDS)) {
    out.add(name);
    for (const alias of spec.aliases || []) out.add(alias);
  }
  out.add('status');
  return out;
}

function npmScripts() {
  const pkg = JSON.parse(read('package.json'));
  return new Set(Object.keys(pkg.scripts || {}));
}

function skillDirs() {
  return fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const name = m[1].match(/^name:\s*(.+)$/m);
  const description = m[1].match(/^description:\s*(.+)$/m);
  return {
    name: name ? name[1].trim().replace(/^["']|["']$/g, '') : null,
    description: description ? description[1].trim().replace(/^["']|["']$/g, '') : null,
  };
}

function check(files) {
  const errors = [];
  const docs = activeDocs(files);
  const sections = designSections();
  const reqs = reqIds();
  const adrs = adrIds(files);
  const commands = cliCommands();
  const scripts = npmScripts();

  for (const rel of docs) {
    const text = read(rel);
    for (const target of relativeLinks(text)) {
      if (/[*<>{}]/.test(target)) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), target));
      if (resolved.startsWith('..')) {
        errors.push(`${rel}: link escapes repo: ${target}`);
      } else if (!exists(resolved)) {
        errors.push(`${rel}: dead relative link: ${target}`);
      }
    }
    for (const target of backtickedPaths(text)) {
      if (/^[a-z]+:\/\//i.test(target)) continue;
      const clean = target.replace(/\/$/, '');
      // Runtime state under .loopx is gitignored and absent from a clean CI
      // checkout; docs may still name it as a path operators will see locally.
      const loopxRoot = '.loopx';
      if (clean === loopxRoot || clean.startsWith(`${loopxRoot}/`)) continue;
      if (rel.startsWith('evals/agent-context/agents/') && HISTORICAL_SNAPSHOT_PATHS.has(clean)) continue;
      if (!clean || clean === '.' || exists(clean)) continue;
      errors.push(`${rel}: dead backticked path: ${target}`);
    }
    for (const m of text.matchAll(/(?:Design|设计)\s*(?:§|第)\s*(\d+)/g)) {
      if (!sections.has(m[1])) errors.push(`${rel}: design section §${m[1]} does not exist`);
    }
    for (const m of text.matchAll(/\bREQ-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g)) {
      if (!reqs.has(m[0])) errors.push(`${rel}: unknown requirement ${m[0]}`);
    }
    for (const m of text.matchAll(/\bADR-(\d{4})\b/g)) {
      if (!adrs.has(m[1])) errors.push(`${rel}: unknown decision ADR-${m[1]}`);
    }
    for (const m of text.matchAll(/loopx-flow\s+(?:--registry\s+\S+\s+)?([a-z][a-z-]*)/g)) {
      if (!commands.has(m[1])) errors.push(`${rel}: unknown CLI subcommand loopx-flow ${m[1]}`);
    }
    for (const m of text.matchAll(/npm run ([a-z:][a-z0-9:-]*)/g)) {
      if (!scripts.has(m[1])) errors.push(`${rel}: unknown npm script "${m[1]}"`);
    }
  }

  const agentsBytes = Buffer.byteLength(read('AGENTS.md'), 'utf8');
  if (agentsBytes > AGENTS_BUDGET) {
    errors.push(`AGENTS.md is ${agentsBytes} bytes (budget ${AGENTS_BUDGET}); move detail to docs/ or code`);
  }

  let maxSkillBytes = 0;
  const dirs = skillDirs();
  const readme = read('skills/README.md');
  for (const dir of dirs) {
    const rel = `skills/${dir}/SKILL.md`;
    if (!exists(rel)) {
      errors.push(`skills/${dir}: missing SKILL.md`);
      continue;
    }
    const skillText = read(rel);
    maxSkillBytes = Math.max(maxSkillBytes, Buffer.byteLength(skillText, 'utf8'));
    const fm = frontmatter(skillText);
    if (!fm || !fm.name || !fm.description) {
      errors.push(`${rel}: missing name/description frontmatter`);
      continue;
    }
    if (fm.name !== dir) errors.push(`${rel}: frontmatter name "${fm.name}" != directory "${dir}"`);
    if (Buffer.byteLength(fm.description, 'utf8') > SKILL_DESCRIPTION_BUDGET) {
      errors.push(`${rel}: description is ${Buffer.byteLength(fm.description, 'utf8')} bytes (budget ${SKILL_DESCRIPTION_BUDGET})`);
    }
    if (!readme.includes(`\`${dir}\``) && !readme.includes(`\`\`${dir}\`\``) && !readme.includes(`**\`${dir}\`**`)) {
      errors.push(`skills/README.md: does not list ${dir}`);
    }
    const body = read(rel);
    if (/\$(?:ARGUMENTS|PRODUCT|FEATURE)\b/.test(body)) {
      errors.push(`${rel}: unreplaced host placeholder ($ARGUMENTS/$PRODUCT/$FEATURE)`);
    }
  }
  if (agentsBytes + maxSkillBytes > COLD_START_BUDGET) {
    errors.push(`cold-start budget exceeded: AGENTS.md (${agentsBytes}) + max SKILL.md (${maxSkillBytes}) > ${COLD_START_BUDGET}`);
  }
  for (const m of readme.matchAll(/^\|\s*\*{0,2}`([a-z][a-z-]+)`\*{0,2}\s*\|/gm)) {
    if (!dirs.includes(m[1])) errors.push(`skills/README.md: lists missing skill ${m[1]}`);
  }

  const preflight = read('lib/workflows/preflight.js');
  const coreBlock = preflight.match(/CORE_SKILLS\s*=\s*\[([\s\S]*?)\]/);
  if (!coreBlock) {
    errors.push('lib/workflows/preflight.js: CORE_SKILLS block missing');
  } else {
    const core = Array.from(coreBlock[1].matchAll(/['"]([^'"]+)['"]/g), (m) => m[1]).sort();
    if (core.join(',') !== dirs.join(',')) {
      errors.push(`preflight CORE_SKILLS [${core.join(', ')}] != skills/ [${dirs.join(', ')}]`);
    }
  }

  const ci = read('.github/workflows/ci.yml');
  for (const gate of ['typecheck', 'lint', 'build', 'test']) {
    if (!ci.includes(`npm run ${gate}`)) errors.push(`.github/workflows/ci.yml: missing npm run ${gate}`);
    if (!scripts.has(gate)) errors.push(`package.json: missing script ${gate}`);
  }

  return errors;
}

function inventory(files) {
  return files.filter((f) => f.endsWith('.md')).map(stats).sort((a, b) => b.bytes - a.bytes);
}

function renderMarkdown(rows, statements) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.category)) groups.set(row.category, []);
    groups.get(row.category).push(row);
  }
  const bucketCounts = new Map();
  for (const st of statements) {
    bucketCounts.set(st.bucket, (bucketCounts.get(st.bucket) || 0) + 1);
  }
  const out = ['# Agent-facing text inventory', '',
    `Total: ${rows.length} tracked Markdown files, ${rows.reduce((n, r) => n + r.bytes, 0)} bytes.`, '',
    '| category | files | bytes | auto-loaded |', '|---|---:|---:|---|'];
  for (const [group, items] of [...groups.entries()].sort()) {
    out.push(`| ${group} | ${items.length} | ${items.reduce((n, r) => n + r.bytes, 0)} | ${items.filter((r) => r.load_mode === 'auto').length} |`);
  }
  out.push('', '## Statement-Level 3-Bucket Summary (Layer 1 & Layer 2)', '',
    '| Bucket | Statements |', '|---|---:|');
  for (const [b, c] of [...bucketCounts.entries()].sort()) {
    out.push(`| ${b} | ${c} |`);
  }
  out.push('', '| file | bytes | lines | normative lines | load mode |', '|---|---:|---:|---:|---|');
  for (const row of rows) {
    out.push(`| \`${row.path}\` | ${row.bytes} | ${row.lines} | ${row.normative_lines} | ${row.load_mode} |`);
  }
  return out.join('\n');
}

const files = tracked();
const rows = inventory(files);
const statements = statementAudit(files);
const errors = check(files);

if (process.argv.includes('--check')) {
  if (errors.length) {
    process.stderr.write(errors.map((e) => `[agent-context] ${e}`).join('\n') + '\n');
    process.exit(1);
  }
  process.stdout.write(`agent-context: ${rows.length} Markdown files, ${rows.reduce((n, r) => n + r.bytes, 0)} bytes, ${statements.length} audited statements, no drift\n`);
} else if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify({ errors, files: rows, statements }, null, 2) + '\n');
} else {
  process.stdout.write(renderMarkdown(rows, statements) + '\n');
}
