// @ts-check
'use strict';

/**
 * L3 periodic `/no-prose` double-blind ablation quantitative pruner
 * (ADR-0013 Goal 4 S2 / REQ-REVIEW-8).
 *
 * Consumes blinded A/B/C condition scores from `scripts/agent-context-eval.mjs`
 * and decides quantitatively whether a prompt/prose reduction is `prune_safe`,
 * `keep_required`, or `insufficient_evidence` (fail-closed on regressions or
 * insufficient repetitions).
 */

const ABLATION_PRUNING_SCHEMA = 'loopx_ablation_pruning_v0';
const DEFAULT_MIN_REPS = 2;
const DEFAULT_MAX_SCORE_DROP = 1.0;

/** @param {number[]} nums */
function mean(nums) {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/**
 * Evaluate blinded ablation runs between `baselineCondition` (e.g. 'A') and
 * `candidateCondition` (e.g. 'C' or 'B').
 *
 * @param {{
 *   runs: Array<{ condition: string, score: number, agents_bytes?: number, regressions?: number }>,
 *   baselineCondition?: string,
 *   candidateCondition?: string,
 *   minReps?: number,
 *   maxScoreDrop?: number,
 * }} input
 */
function evaluateAblationReport(input) {
  const runs = Array.isArray(input && input.runs) ? input.runs : [];
  const baselineCond = String((input && input.baselineCondition) || 'A');
  const candidateCond = String((input && input.candidateCondition) || 'C');
  const minReps = Number.isFinite(input && input.minReps) ? Number(input.minReps) : DEFAULT_MIN_REPS;
  const maxDrop = Number.isFinite(input && input.maxScoreDrop) ? Number(input.maxScoreDrop) : DEFAULT_MAX_SCORE_DROP;

  const baseRuns = runs.filter((r) => r && r.condition === baselineCond && Number.isFinite(r.score));
  const candRuns = runs.filter((r) => r && r.condition === candidateCond && Number.isFinite(r.score));
  const reps = Math.min(baseRuns.length, candRuns.length);

  const baseMean = mean(baseRuns.map((r) => Number(r.score)));
  const candMean = mean(candRuns.map((r) => Number(r.score)));
  const deltaScore = Number((candMean - baseMean).toFixed(2));
  const regressions = candRuns.reduce((acc, r) => acc + (Number(r.regressions) > 0 ? Number(r.regressions) : 0), 0);

  const baseBytes = mean(baseRuns.map((r) => Number(r.agents_bytes || 0)).filter((n) => n > 0));
  const candBytes = mean(candRuns.map((r) => Number(r.agents_bytes || 0)).filter((n) => n > 0));
  const byteReductionPct = baseBytes > 0
    ? Number((((baseBytes - candBytes) / baseBytes) * 100).toFixed(2))
    : 0;

  /** @type {'prune_safe'|'keep_required'|'insufficient_evidence'} */
  let verdict = 'keep_required';
  let reason = '';

  if (reps < minReps) {
    verdict = 'insufficient_evidence';
    reason = `重复样本不足（reps=${reps} < 最小要求 ${minReps}），拒绝裁剪提示词`;
  } else if (regressions > 0) {
    verdict = 'keep_required';
    reason = `候选条件 ${candidateCond} 出现 ${regressions} 项回归，必须保留原提示词`;
  } else if (deltaScore < -maxDrop) {
    verdict = 'keep_required';
    reason = `候选条件 ${candidateCond} 相对 ${baselineCond} 掉分 ${deltaScore}（超过容忍阈值 -${maxDrop}），保留原提示词`;
  } else {
    verdict = 'prune_safe';
    reason = `候选条件 ${candidateCond} 相对 ${baselineCond} 零回归且分数差 ${deltaScore >= 0 ? `+${deltaScore}` : deltaScore} >= -${maxDrop}，可定量清洗冗余提示词（体积缩减 ${byteReductionPct}%）`;
  }

  return {
    schema_version: ABLATION_PRUNING_SCHEMA,
    baseline_condition: baselineCond,
    candidate_condition: candidateCond,
    reps,
    baseline_mean_score: Number(baseMean.toFixed(2)),
    candidate_mean_score: Number(candMean.toFixed(2)),
    delta_score: deltaScore,
    byte_reduction_pct: byteReductionPct,
    regressions,
    verdict,
    reason,
  };
}

/** @param {ReturnType<typeof evaluateAblationReport>} report */
function formatAblationPruningPlan(report) {
  return [
    '# L3 `/no-prose` Double-Blind Ablation Pruning Report',
    '',
    `- **Schema**: \`${report.schema_version}\``,
    `- **Comparison**: \`${report.baseline_condition}\` vs \`${report.candidate_condition}\` (reps=${report.reps})`,
    `- **Mean Score**: baseline=${report.baseline_mean_score}, candidate=${report.candidate_mean_score}, delta=${report.delta_score}`,
    `- **Byte Reduction**: ${report.byte_reduction_pct}%`,
    `- **Regressions**: ${report.regressions}`,
    `- **Verdict**: \`${report.verdict}\``,
    `- **Reason**: ${report.reason}`,
  ].join('\n');
}

module.exports = {
  ABLATION_PRUNING_SCHEMA,
  DEFAULT_MIN_REPS,
  DEFAULT_MAX_SCORE_DROP,
  evaluateAblationReport,
  formatAblationPruningPlan,
};
