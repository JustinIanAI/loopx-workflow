'use strict';
/**
 * budget — 审查阶段时间/尝试预算（ADR-0017 / ADR-0033）。
 *
 * 环境变量非法值一律 Fail-Closed（进程退出码 1），绝不静默放大预算。
 * 单阶段预算、重试总预算、跨进程总尝试与总时间上限集中在此，供
 * state-kernel（执行）与 model-runner（单次子进程）共享。
 */
const TIMEOUT_MS = 600000;
const MAX_TIMEOUT_MS = Number(process.env.REVIEW_TIMEOUT_MS_MAX || 7200000);
const BUDGET_MS = Number(process.env.REVIEW_TIMEOUT_MS || TIMEOUT_MS);
const _budgetValid = Number.isFinite(BUDGET_MS) && BUDGET_MS > 0 && BUDGET_MS <= MAX_TIMEOUT_MS;
if (!_budgetValid) {
  console.error(`[-] [FAIL-CLOSED] REVIEW_TIMEOUT_MS 必须是 >0 且 <= ${MAX_TIMEOUT_MS} 毫秒的有限整数（当前值: ${process.env.REVIEW_TIMEOUT_MS}）。`);
  process.exit(1);
}

// ADR-0017：阶段重试总预算上限。单次预算 × 最大重试次数会让最长等待放大到 3×（默认 30 分钟）。
// 默认只允许「首轮 + 至多一轮完整重试」；仍可通过 REVIEW_RETRY_BUDGET_MS 显式放宽，非法值 Fail-Closed。
const _retryBudgetRaw = process.env.REVIEW_RETRY_BUDGET_MS;
if (_retryBudgetRaw !== undefined && _retryBudgetRaw !== '') {
  const parsed = Number(_retryBudgetRaw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[-] [FAIL-CLOSED] REVIEW_RETRY_BUDGET_MS 必须是正有限毫秒数（当前值: ${_retryBudgetRaw}）。`);
    process.exit(1);
  }
}
function resolveRetryBudgetMs(budgetMs) {
  const override = Number(process.env.REVIEW_RETRY_BUDGET_MS);
  if (Number.isFinite(override) && override > 0) return override;
  return budgetMs * 2;
}

// ADR-0033 D3 / ADR-0017 D2：单 head 跨进程总尝试与总时间上限。
// 仅限制「单次进程内重试」会让每次新进程重新获得 3 次预算（3×N 放大）；
// 这里把 carriedAttempts 与跨进程累计耗时计入同一上限，触顶即 fail-closed。
const MAX_TOTAL_ATTEMPTS_HARD_CAP = 6;
function resolveMaxTotalAttempts() {
  const raw = process.env.REVIEW_MAX_TOTAL_ATTEMPTS;
  if (raw === undefined || raw === '') return 3;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > MAX_TOTAL_ATTEMPTS_HARD_CAP) {
    console.error(`[-] [FAIL-CLOSED] REVIEW_MAX_TOTAL_ATTEMPTS 必须是 1..${MAX_TOTAL_ATTEMPTS_HARD_CAP} 的整数（当前值: ${raw}）。`);
    process.exit(1);
  }
  return parsed;
}
const MAX_TOTAL_ATTEMPTS = resolveMaxTotalAttempts();
const MAX_TOTAL_MS_OVERRIDE = (() => {
  const raw = process.env.REVIEW_MAX_TOTAL_MS;
  if (raw === undefined || raw === '') return null;
  const parsed = Number(raw);
  const hardCap = MAX_TIMEOUT_MS * MAX_TOTAL_ATTEMPTS;
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > hardCap) {
    console.error(`[-] [FAIL-CLOSED] REVIEW_MAX_TOTAL_MS 必须是 (0, ${hardCap}] 内的有限毫秒数（当前值: ${raw}）。`);
    process.exit(1);
  }
  return parsed;
})();
function resolveMaxTotalMs(budgetMs) {
  return MAX_TOTAL_MS_OVERRIDE != null ? MAX_TOTAL_MS_OVERRIDE : budgetMs * MAX_TOTAL_ATTEMPTS;
}

module.exports = {
  TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  BUDGET_MS,
  resolveRetryBudgetMs,
  MAX_TOTAL_ATTEMPTS_HARD_CAP,
  MAX_TOTAL_ATTEMPTS,
  resolveMaxTotalMs,
};
