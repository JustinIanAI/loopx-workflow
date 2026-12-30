// @ts-check
'use strict';

/**
 * Repo-neutral `/no-prose` L0 context audit engine (ADR-0034 Goal 3 S3 / REQ-EVIDENCE-2).
 *
 * Abstracted from `scripts/agent-context-audit.mjs` so both the generic pack
 * (`lib/packs/generic/index.js`) and the loopx-workflow source pack can enforce
 * `/no-prose` at L0. Every violation MUST include an actionable alternative
 * (`suggestion` + `替代写法: ...`).
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_AGENTS_MAX_BYTES = 2400;
const DEFAULT_SKILL_DESC_MAX_CHARS = 320;

// Prose patterns that restate mechanical formatter/linter rules instead of delegating to a tool.
const MECHANICAL_FORMAT_PROSE_RE = /(?:use\s+\d+\s+spaces?\s+for\s+indent|always\s+use\s+(?:single|double)\s+quotes|never\s+use\s+semicolons|max(?:imum)?\s+line\s+length\s+\d+|必须使用\s*\d+\s*个空格缩进|行尾必须(?:加|省略)分号|统一使用(?:单|双)引号)/i;

/** @param {string} text */
function stripFences(text) {
  return String(text || '').replace(/```[\s\S]*?```/g, '');
}

/** @param {string} text @returns {Array<{ target: string, line: number }>} */
function extractRelativeLinks(text) {
  const out = [];
  const lines = stripFences(text).split('\n');
  const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (let i = 0; i < lines.length; i += 1) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(lines[i])) !== null) {
      const target = m[1].split('#')[0];
      if (!target || /^(?:https?:|mailto:|#)/i.test(target)) continue;
      if (/[*<>{}]/.test(target)) continue;
      out.push({ target, line: i + 1 });
    }
  }
  return out;
}

/** @param {string} text */
function parseSkillDescription(text) {
  const m = String(text || '').match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const desc = m[1].match(/^description:\s*(.+)$/m);
  return desc ? desc[1].trim().replace(/^["']|["']$/g, '') : null;
}

/** @param {string} root @returns {string[]} */
function discoverAgentDocs(root) {
  /** @type {string[]} */
  const docs = [];
  if (fs.existsSync(path.join(root, 'AGENTS.md'))) docs.push('AGENTS.md');
  const skillsDir = path.join(root, 'skills');
  if (fs.existsSync(skillsDir)) {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        const rel = path.relative(root, full).replace(/\\/g, '/');
        if (rel.includes('/upstream/')) continue;
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && ent.name === 'SKILL.md') docs.push(rel);
      }
    };
    walk(skillsDir);
  }
  return docs.sort();
}

/**
 * Run repo-neutral `/no-prose` L0 audit.
 * Every violation is guaranteed to carry a non-empty `suggestion` and a
 * formatted message containing `替代写法:`.
 *
 * @param {string} repoRoot
 * @param {{ agentsMaxBytes?: number, skillDescMaxChars?: number }} [opts]
 * @returns {{
 *   ok: boolean,
 *   checked_files: string[],
 *   violations: Array<{ rule_id: string, file: string, line: number | null, message: string, suggestion: string }>,
 *   formatted_violations: string[],
 * }}
 */
function runNoProseAudit(repoRoot, opts = {}) {
  const agentsMaxBytes = Number.isFinite(opts.agentsMaxBytes) ? Number(opts.agentsMaxBytes) : DEFAULT_AGENTS_MAX_BYTES;
  const skillDescMaxChars = Number.isFinite(opts.skillDescMaxChars) ? Number(opts.skillDescMaxChars) : DEFAULT_SKILL_DESC_MAX_CHARS;
  const checked = discoverAgentDocs(repoRoot);
  /** @type {Array<{ rule_id: string, file: string, line: number | null, message: string, suggestion: string }>} */
  const violations = [];

  for (const rel of checked) {
    const abs = path.join(repoRoot, rel);
    let text = '';
    try { text = fs.readFileSync(abs, 'utf8'); } catch (_) { continue; }

    // 1. Dead relative links
    for (const link of extractRelativeLinks(text)) {
      const resolved = path.resolve(path.dirname(abs), link.target);
      if (!fs.existsSync(resolved)) {
        violations.push({
          rule_id: 'no-prose-dead-link',
          file: rel,
          line: link.line,
          message: `存在死链 "${link.target}"（目标文件不存在）`,
          suggestion: '修正为仓库内真实存在的相对路径，或删除已退役文档的过时引用。',
        });
      }
    }

    // 2. Budget & mechanical-duplication rules for AGENTS.md
    if (rel === 'AGENTS.md') {
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > agentsMaxBytes) {
        violations.push({
          rule_id: 'no-prose-budget',
          file: rel,
          line: 1,
          message: `AGENTS.md 体积 ${bytes} 字节超过冷启动预算 ${agentsMaxBytes} 字节`,
          suggestion: '将长篇规则下沉到 L0 机械守卫或按需加载的 skills/<name>/SKILL.md，AGENTS.md 只保留最小路由与硬不变量。',
        });
      }
      const lines = stripFences(text).split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (MECHANICAL_FORMAT_PROSE_RE.test(lines[i])) {
          violations.push({
            rule_id: 'no-prose-mechanical-duplication',
            file: rel,
            line: i + 1,
            message: '检测到用散文重复描述格式/缩进等机械可检规则',
            suggestion: '删除散文格式规范，改为在 linter/tsconfig/formatter 配置中机械强制，并在 AGENTS.md 仅保留一条执行命令（如 npm run lint）。',
          });
        }
      }
    }

    // 3. Skill description budget
    if (rel.endsWith('/SKILL.md')) {
      const desc = parseSkillDescription(text);
      if (desc && desc.length > skillDescMaxChars) {
        violations.push({
          rule_id: 'no-prose-skill-description-budget',
          file: rel,
          line: 1,
          message: `SKILL.md description 长度 ${desc.length} 超过预算 ${skillDescMaxChars} 字符`,
          suggestion: '精简 frontmatter description 至 320 字符以内，仅保留触发条件与核心动作，细节正文写入 SKILL.md 主体。',
        });
      }
    }
  }

  const formatted = violations.map((v) => {
    const loc = v.line ? `${v.file}:${v.line}` : v.file;
    return `[${v.rule_id}] ${loc} ${v.message} | 替代写法: ${v.suggestion}`;
  });

  return {
    ok: violations.length === 0,
    checked_files: checked,
    violations,
    formatted_violations: formatted,
  };
}

module.exports = {
  DEFAULT_AGENTS_MAX_BYTES,
  DEFAULT_SKILL_DESC_MAX_CHARS,
  runNoProseAudit,
};
