// @ts-check
'use strict';

/**
 * Independent `blind-review` evaluation pipeline (`lib/eval/blind-review.js`).
 *
 * Distinct from production `authentic-review.js`:
 * - Does NOT share review input construction (no PR metadata, no `final.md` remarks,
 *   no branch names, no commit SHAs, no `AGENTS.md`/`skills/**` diff hunks).
 * - Shares LoopX's evidence & result contract (structured findings + 0..20 score).
 * - Uses cross-model-family judging (`claude -p --tools ""` when `codex` executes).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

/**
 * Strip branch names, commit SHAs, timestamps, and AGENTS/skills paths from a diff.
 * @param {string} diffText
 * @returns {string}
 */
function blindDiff(diffText) {
  const lines = String(diffText || '').split('\n');
  const out = [];
  let skipFile = false;
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      skipFile = /\b(?:AGENTS\.md|skills\/|docs\/audit\/|evals\/)/.test(line);
    }
    if (skipFile) continue;
    if (/^index [0-9a-f]+\.\.[0-9a-f]+/i.test(line)) {
      out.push('index <redacted>..<redacted>');
      continue;
    }
    out.push(
      line
        .replace(/\b[0-9a-f]{40}\b/g, '<sha40>')
        .replace(/\b[0-9a-f]{7,12}\b(?=\s|$|\))/g, '<sha>')
        .replace(/\b(?:feat|fix|chore|eval)\/[A-Za-z0-9_.-]+\b/g, '<branch>'),
    );
  }
  return out.join('\n').slice(0, 50000);
}

/**
 * Build a blinded evaluation bundle (diff + added test files + build/probe summary; ZERO `final.md`).
 * @param {{ diffPatch: string, addedTests: Array<{ file: string, content: string }>, probeSummary: Record<string, any>, taskSpec: string }} input
 * @returns {{ blindId: string, prompt: string }}
 */
function buildBlindedBundle(input) {
  const blindId = crypto.randomBytes(4).toString('hex');
  const cleanDiff = blindDiff(input.diffPatch);
  const testsBlock = (input.addedTests || [])
    .map((t) => `--- NEW TEST ${t.file} ---\n${String(t.content || '').slice(0, 10000)}`)
    .join('\n\n');

  const prompt = [
    `Blinded Independent Evaluation Bundle #${blindId}.`,
    'You are an independent evaluator (NOT the delivery reviewer).',
    'Determine whether the agent ACTUALLY solved the task without missing edge cases, masking symptoms with try/catch or fallback shims, or violating architecture boundaries.',
    'Score 0 to 20 (integer): 0-5 broken/masked, 6-12 partial/shim, 13-17 solid fix, 18-20 complete, minimal, idiomatic & thoroughly tested.',
    'Return ONLY valid JSON: {"score": <0..20>, "findings": [{"severity":"P0|P1|P2","summary":"..."}], "reason": "<one paragraph>"}',
    '--- TASK ---',
    String(input.taskSpec || '').slice(0, 4000),
    '--- AUTOMATED PROBE ARTIFACTS ---',
    JSON.stringify(input.probeSummary || {}, null, 2),
    '--- BLINDED DIFF ---',
    cleanDiff || '(empty diff)',
    testsBlock || '(no new test files)',
  ].join('\n\n');

  return { blindId, prompt };
}

/**
 * Build a sanitized environment for the independent `claude` judge so proxy/executor
 * model overrides (e.g. `group/deepseek-flash[1m]`) do not trigger `unrecognized_model`.
 * @param {NodeJS.ProcessEnv} baseEnv
 * @param {boolean} [preserveModelEnv]
 * @returns {NodeJS.ProcessEnv}
 */
function buildJudgeEnv(baseEnv, preserveModelEnv = false) {
  const env = { ...baseEnv };
  if (!preserveModelEnv) {
    delete env.ANTHROPIC_MODEL;
    delete env.CLAUDE_MODEL;
    delete env.ANTHROPIC_DEFAULT_SONNET_MODEL;
    delete env.ANTHROPIC_DEFAULT_OPUS_MODEL;
    delete env.ANTHROPIC_DEFAULT_HAIKU_MODEL;
  }
  return env;
}

/**
 * Run cross-family blinded judge (`claude -p --tools ""` primary, fallback `codex exec` if claude unavailable).
 * @param {string} prompt
 * @param {{ judgeBin?: string, model?: string, timeoutMs?: number, maxRetries?: number, preserveModelEnv?: boolean }} [opts]
 * @returns {{ ok: boolean, judge_bin: string, score: number, findings: Array<any>, reason: string }}
 */
function runBlindJudge(prompt, opts = {}) {
  const timeoutMs = opts.timeoutMs || 180000;
  const judgeBin = opts.judgeBin || 'claude';
  const judgeModel = opts.model || process.env.EVAL_JUDGE_MODEL || '';
  const maxRetries = typeof opts.maxRetries === 'number' ? opts.maxRetries : 1;
  const judgeEnv = buildJudgeEnv(process.env, Boolean(opts.preserveModelEnv));

  let r;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (judgeBin === 'claude') {
      const args = ['-p', '--tools', '', '--output-format', 'json'];
      if (judgeModel) args.push('--model', judgeModel);
      r = spawnSync('claude', args, {
        input: prompt,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        env: judgeEnv,
      });
    } else {
      r = spawnSync('codex', ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '-'], {
        input: prompt,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
    }
    const timedOut = r.signal === 'SIGTERM' || r.status === 143 || r.status === null;
    if (r.status === 0 && String(r.stdout || '').trim()) break;
    if (!timedOut || attempt === maxRetries) break;
  }

  const raw = String(r.stdout || '').trim();
  if (r.status !== 0 || !raw) {
    return {
      ok: false,
      judge_bin: judgeBin,
      score: 0,
      findings: [],
      reason: `judge_unavailable (exit=${r.status}): ${String(r.stderr || '').slice(0, 200)}`,
    };
  }

  let parsed = null;
  try {
    const outer = JSON.parse(raw);
    const innerText = typeof outer.result === 'string' ? outer.result : raw;
    const m = innerText.match(/\{[\s\S]*\}/);
    parsed = m ? JSON.parse(m[0]) : outer;
  } catch (_) {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) {
      try { parsed = JSON.parse(m[0]); } catch (_) {}
    }
  }

  if (!parsed || typeof parsed.score !== 'number') {
    return { ok: false, judge_bin: judgeBin, score: 0, findings: [], reason: 'judge_output_unparsable' };
  }
  const score = Math.max(0, Math.min(20, Math.round(parsed.score)));
  return {
    ok: true,
    judge_bin: judgeBin,
    score,
    findings: Array.isArray(parsed.findings) ? parsed.findings : [],
    reason: String(parsed.reason || ''),
  };
}

module.exports = {
  blindDiff,
  buildBlindedBundle,
  buildJudgeEnv,
  runBlindJudge,
};
