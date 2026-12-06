#!/usr/bin/env bash
# ==============================================================================
# setup-branch-protection.sh: Gate2 分支保护检查与收敛 (REQ-CI-PROTECTION-1)
#
# 用法:
#   setup-branch-protection.sh [--mode independent|single_owner] [--branch main] [--check|--apply]
#
#   --check   只读: 读取当前分支保护并输出一行 JSON 结论; ok=true 才 exit 0 (默认动作)
#   --apply   幂等收敛分支保护 (PUT; single_owner 额外 DELETE required_pull_request_reviews),
#             然后内部执行 --check 并按其结果退出
#   --mode    显式指定模式; 缺省时读取仓库根 loopx-workflow.config.json 的 authorization_mode
#   --branch  目标分支, 默认 main (允许字母/数字/. _ -, 不含 /)
#
# 退出码:
#   0  --check: ok=true; --apply: 收敛后 --check ok=true
#   1  --check: ok=false (stdout 仍输出 JSON 结论); --apply: 任一步失败
#   2  用法错误 / 配置缺失或非法 / 模式非法 / 分支名非法 (fail closed, 不输出 JSON)
#
# 模式规则 (ADR-0012 决策 1/5/7):
#   independent : PR review (required_approving_review_count >= 1 + dismiss_stale_reviews
#                 + require_last_push_approval) + status check (context = "Four Gates" +
#                 "Proof Freshness", strict)
#   single_owner: 必须走 PR (required_approving_review_count = 0) + status check (context =
#                 "Four Gates" + "Proof Freshness", strict); 不得要求 >=1 approving review
#   两者共同: enforce_admins=true, allow_force_pushes=false, allow_deletions=false
#
# required status checks 分工 (PR #147 前序门禁加固 D5, drift detection per PR #147 复审 P3-0):
#   - "Four Gates"    : 必需检查, --check 强制判定 (语义零改动), --apply 始终写入。
#   - "Proof Freshness": --apply 始终连同 "Four Gates" 写入。它是否**应当**为 required
#                        取决于仓库是否已引入产出该 check run 的 workflow:
#                        `.github/workflows/proof-freshness.yml` 存在 (即当前检出的树,
#                        通常为 default 分支) → --check 要求该 context, 被摘掉即
#                        `status_check_proof_freshness_missing`; 文件不存在 (合入前的
#                        main 形态) → 不要求, 避免对尚未产出 check run 的仓库误报。
#                        新增 workflow 需要改仓但改不到 GitHub 设置; 本脚本只负责在
#                        workflow 存在后让漂移可被机器发现。
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONFIG_PATH="${PROJECT_ROOT}/loopx-workflow.config.json"

SCHEMA_VERSION="branch_protection_check_v0"
# --apply 写入 main 的 required status checks（顺序稳定）：
#   "Four Gates"      —— --check 的强制判定基线（语义未改动）
#   "Proof Freshness" —— 交付期新鲜度门禁（required 生效属仓库设置，交 Owner）
REQUIRED_STATUS_CONTEXTS=("Four Gates" "Proof Freshness")
# --check 只在仓库已引入产出该 check run 的 workflow 时要求 "Proof Freshness"。
# 合入前的 main 没有这个文件，先要求它会让所有 PR 永久 pending，故按存在性收敛。
PROOF_FRESHNESS_WORKFLOW_REL=".github/workflows/proof-freshness.yml"
REQUIRE_PROOF_FRESHNESS="false"

MODE=""
BRANCH="main"
ACTION="check"
REPO=""

usage() {
    cat >&2 <<'EOF'
用法: setup-branch-protection.sh [--mode independent|single_owner] [--branch main] [--check|--apply]

  --check   只读检查 (默认); 输出一行 JSON, ok=true 时 exit 0
  --apply   幂等收敛分支保护, 然后内部 --check 并按其结果退出
  --mode    显式模式; 缺省读取 loopx-workflow.config.json 的 authorization_mode
  --branch  目标分支, 默认 main

分支保护规则按 authorization_mode 区分 (见 ADR-0012):
  independent  : PR + >=1 approving review + status check "Four Gates" + "Proof Freshness" (strict)
  single_owner : PR + status check "Four Gates" + "Proof Freshness" (strict), 不要求 approving review
共同: enforce_admins=true, allow_force_pushes=false, allow_deletions=false

"Proof Freshness" 由 --apply 一并写入 required contexts；其真正生效属 GitHub 仓库设置，
需 Owner 执行（先由 PR head 产出同名 check run，再设为 required）。--check 在检出树已
包含 .github/workflows/proof-freshness.yml 时强制要求该 context（摘掉即
status_check_proof_freshness_missing），文件不存在时仍以 "Four Gates" 为基线。
EOF
}

fail() {
    echo "[-] [setup-branch-protection] $*" >&2
    exit 2
}

log() {
    echo "[setup-branch-protection] $*" >&2
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            [[ $# -ge 2 ]] || fail "缺少 --mode 参数值"
            MODE="$2"
            shift 2
            ;;
        --branch)
            [[ $# -ge 2 ]] || fail "缺少 --branch 参数值"
            BRANCH="$2"
            shift 2
            ;;
        --check|--apply)
            ACTION="${1#--}"
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            fail "未知参数: $1"
            ;;
    esac
done

if [[ ! "$BRANCH" =~ ^[A-Za-z0-9._-]+$ ]]; then
    fail "branch 非法 (仅支持不含 / 的分支名): $BRANCH"
fi

# ---------------------------------------------------------------------------
# 模式解析: 显式 --mode 胜出; 否则读配置; 缺失/非法 → fail closed (exit 2)
# ---------------------------------------------------------------------------
if [[ -n "$MODE" ]]; then
    case "$MODE" in
        independent|single_owner) ;;
        *) fail "非法 --mode: $MODE (可选 independent|single_owner)" ;;
    esac
else
    [[ -f "$CONFIG_PATH" ]] || fail "缺少授权配置: $CONFIG_PATH (fail closed; 先执行 loopx-flow init)"
    if PARSED_MODE="$(node -e '
const fs = require("fs");
let config;
try { config = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
catch (_) { process.exit(2); }
if (!config || typeof config !== "object" || Array.isArray(config)) process.exit(2);
if (typeof config.schema_version !== "undefined" && config.schema_version !== "loopx_workflow_config_v0") process.exit(3);
const mode = config.authorization_mode;
if (mode !== "independent" && mode !== "single_owner") process.exit(4);
process.stdout.write(mode);
' "$CONFIG_PATH" 2>/dev/null)"; then
        MODE="$PARSED_MODE"
    else
        RC=$?
        case "$RC" in
            2) fail "配置不是合法 JSON 对象: $CONFIG_PATH [config_invalid]" ;;
            3) fail "配置 schema_version 非法: $CONFIG_PATH [config_invalid]" ;;
            4) fail "authorization_mode 缺失或非法: $CONFIG_PATH [mode_invalid]" ;;
            *) fail "无法解析授权配置: $CONFIG_PATH [config_invalid]" ;;
        esac
    fi
fi

case "$MODE" in
    independent|single_owner) ;;
    *) fail "模式非法: $MODE [mode_invalid]" ;;
esac

# ---------------------------------------------------------------------------
# "Proof Freshness" required 状态的收敛检测 (PR #147 复审 P3-0)
# 只有当检出的树已携带产出该 check run 的 workflow 文件时才要求它:
#   - 合入前 (文件不存在): 不要求, 避免对永不产出 check run 的仓库误报;
#   - 合入后 (文件存在):   要求, 任何人把 context 摘掉都会被 --check 检出。
# 不改变 "Four Gates" 基线语义与 strict 判定。
# ---------------------------------------------------------------------------
if [[ -f "${PROJECT_ROOT}/${PROOF_FRESHNESS_WORKFLOW_REL}" ]]; then
    REQUIRE_PROOF_FRESHNESS="true"
fi

# ---------------------------------------------------------------------------
# 公共辅助
# ---------------------------------------------------------------------------
resolve_repo() {
    local repo
    if repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)"; then
        repo="$(printf '%s' "$repo" | tr -d '[:space:]')"
        if [[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
            REPO="$repo"
            return 0
        fi
    fi
    return 1
}

emit_check_json() {
    local ok="$1"
    shift
    node -e '
const result = {
  schema_version: process.argv[2],
  ok: process.argv[1] === "true",
  mode: process.argv[3],
  branch: process.argv[4],
  reasons: process.argv.slice(5)
};
process.stdout.write(JSON.stringify(result) + "\n");
' "$ok" "$SCHEMA_VERSION" "$MODE" "$BRANCH" "$@"
}

classify_api_failure() {
    local text="${1:-}"
    case "$text" in
        *"HTTP 404"*|*"Not Found"*|*"Branch not protected"*)
            printf 'protection_missing' ;;
        *)
            printf 'gh_api_failed' ;;
    esac
}

# 用 node 解析保护 JSON 并按模式比较; 输出唯一一行 JSON; exit 0/1 表达 ok
NODE_COMPARE='
const fs = require("fs");
const mode = process.argv[1];
const branch = process.argv[2];
const rulesRaw = process.argv[3] || "[]";
const requireProofFreshness = process.argv[4] === "true";
const reasons = [];
let protection = null;
let parseFailed = false;
try { protection = JSON.parse(fs.readFileSync(0, "utf8")); }
catch (_) { parseFailed = true; }

let rules = [];
try {
  const parsedRules = JSON.parse(rulesRaw);
  if (Array.isArray(parsedRules)) rules = parsedRules;
} catch (_) {
  rules = [];
}

const enabled = (value) => {
  if (typeof value === "boolean") return value;
  if (value && typeof value === "object" && typeof value.enabled === "boolean") return value.enabled;
  return null;
};

const hasRuleset = rules.length > 0;
if ((parseFailed || !protection || typeof protection !== "object" || Array.isArray(protection)) && !hasRuleset) {
  reasons.push("malformed_protection_json");
} else {
  const p = (protection && typeof protection === "object" && !Array.isArray(protection)) ? protection : {};
  const requiredStatusChecks = p.required_status_checks;
  const rulesetChecksRule = rules.find((r) => r && r.type === "required_status_checks");
  const rulesetChecks = rulesetChecksRule && rulesetChecksRule.parameters && Array.isArray(rulesetChecksRule.parameters.required_status_checks)
    ? rulesetChecksRule.parameters.required_status_checks.map((item) => (item && item.context) || "")
    : [];
  const rulesetStrict = Boolean(rulesetChecksRule && rulesetChecksRule.parameters && rulesetChecksRule.parameters.strict_required_status_checks_policy === true);

  let statusOk = false;
  if (rulesetChecks.includes("Four Gates") && rulesetStrict) {
    statusOk = true;
  }
  let contexts = [];
  let checks = [];
  if (!requiredStatusChecks || typeof requiredStatusChecks !== "object") {
    if (!statusOk) reasons.push("required_status_checks_missing");
  } else {
    contexts = Array.isArray(requiredStatusChecks.contexts) ? requiredStatusChecks.contexts : [];
    checks = Array.isArray(requiredStatusChecks.checks)
      ? requiredStatusChecks.checks.map((item) => (item && item.context) || "")
      : [];
    if (!contexts.includes("Four Gates") && !checks.includes("Four Gates") && !rulesetChecks.includes("Four Gates")) {
      reasons.push("status_check_four_gates_missing");
    }
    if (requiredStatusChecks.strict !== true && !rulesetStrict) reasons.push("status_check_not_strict");
  }

  // Drift detection (PR #147 复审 P3-0): once the repository carries the workflow that
  // produces the "Proof Freshness" check run, dropping that context from the
  // required set is a real regression. Before the workflow exists it is not
  // required, so a pre-merge main never reports a false failure.
  if (requireProofFreshness) {
    const proofFreshnessPresent = contexts.includes("Proof Freshness")
      || checks.includes("Proof Freshness")
      || rulesetChecks.includes("Proof Freshness");
    if (!proofFreshnessPresent) reasons.push("status_check_proof_freshness_missing");
  }

  const requiredReviews = p.required_pull_request_reviews;
  const rulesetPrRule = rules.find((r) => r && r.type === "pull_request");
  const rulesetPrParams = (rulesetPrRule && rulesetPrRule.parameters && typeof rulesetPrRule.parameters === "object")
    ? rulesetPrRule.parameters
    : null;

  if (mode === "independent") {
    const rulesetIndependentOk = Boolean(
      rulesetPrParams
      && typeof rulesetPrParams.required_approving_review_count === "number"
      && rulesetPrParams.required_approving_review_count >= 1
      && rulesetPrParams.dismiss_stale_reviews_on_push === true
      && rulesetPrParams.require_last_push_approval === true
    );
    if (rulesetIndependentOk) {
      // satisfied via GitHub Ruleset
    } else if (!requiredReviews || typeof requiredReviews !== "object") {
      reasons.push("required_pull_request_reviews_missing");
    } else {
      const count = requiredReviews.required_approving_review_count;
      if (!(typeof count === "number" && count >= 1)) reasons.push("required_approving_review_count_below_1");
      if (requiredReviews.dismiss_stale_reviews !== true) reasons.push("dismiss_stale_reviews_disabled");
      if (requiredReviews.require_last_push_approval !== true) reasons.push("require_last_push_approval_disabled");
    }
  } else if (mode === "single_owner") {
    const classicCount = (requiredReviews && typeof requiredReviews === "object")
      ? requiredReviews.required_approving_review_count
      : null;
    const classicCodeOwner = Boolean(requiredReviews && requiredReviews.require_code_owner_reviews === true);
    const classicZeroPr = Boolean(requiredReviews && typeof requiredReviews === "object" && classicCount === 0 && !classicCodeOwner);
    const classicDisallowed = Boolean(
      requiredReviews && typeof requiredReviews === "object"
      && (typeof classicCount !== "number" || classicCount >= 1 || classicCodeOwner)
    );
    const rulesetPrCount = rulesetPrParams ? rulesetPrParams.required_approving_review_count : null;
    const rulesetZeroPr = Boolean(
      rulesetPrParams
      && typeof rulesetPrCount === "number"
      && rulesetPrCount === 0
      && rulesetPrParams.require_code_owner_review !== true
    );
    const rulesetDisallowed = Boolean(
      rulesetPrParams
      && (typeof rulesetPrCount !== "number" || rulesetPrCount >= 1 || rulesetPrParams.require_code_owner_review === true)
    );
    if (classicDisallowed || rulesetDisallowed) {
      reasons.push("unexpected_required_pull_request_reviews");
    } else if (!classicZeroPr && !rulesetZeroPr) {
      reasons.push("pull_request_not_required");
    }
  }

  const rulesetNoForcePush = rules.some((r) => r && r.type === "non_fast_forward");
  const rulesetNoDeletion = rules.some((r) => r && r.type === "deletion");
  if (enabled(p.enforce_admins) !== true && !(hasRuleset && !protection)) reasons.push("enforce_admins_disabled");
  if (enabled(p.allow_force_pushes) !== false && !rulesetNoForcePush) reasons.push("force_pushes_allowed");
  if (enabled(p.allow_deletions) !== false && !rulesetNoDeletion) reasons.push("deletions_allowed");
}

const result = {
  schema_version: "branch_protection_check_v0",
  ok: reasons.length === 0,
  mode: mode,
  branch: branch,
  reasons: reasons
};
process.stdout.write(JSON.stringify(result) + "\n");
process.exit(reasons.length === 0 ? 0 : 1);
'

run_compare() {
    local raw="$1" rules_raw="${2:-[]}" out status
    if out="$(printf '%s' "$raw" | node -e "$NODE_COMPARE" "$MODE" "$BRANCH" "$rules_raw" "$REQUIRE_PROOF_FRESHNESS")"; then
        printf '%s\n' "$out"
        return 0
    else
        status=$?
        printf '%s\n' "$out"
        return "$status"
    fi
}

# ---------------------------------------------------------------------------
# --check: 只读; 无论 gh 缺失/未认证/404/JSON 非法都输出 ok=false + reason
# ---------------------------------------------------------------------------
run_check() {
    if ! command -v gh >/dev/null 2>&1; then
        emit_check_json false gh_missing
        return 1
    fi
    if ! gh auth status >/dev/null 2>&1; then
        emit_check_json false gh_unauthenticated
        return 1
    fi
    if ! resolve_repo; then
        emit_check_json false repo_identity_unresolved
        return 1
    fi

    local out="" rules_out="[]" rules_ok=0 prot_ok=0
    local prot_err_kind=""
    if out="$(gh api "repos/${REPO}/branches/${BRANCH}/protection" 2>&1)"; then
        prot_ok=1
    else
        prot_err_kind="$(classify_api_failure "$out")"
        if [[ "$prot_err_kind" != "protection_missing" ]]; then
            emit_check_json false "$prot_err_kind"
            return 1
        fi
    fi
    if rules_out="$(gh api "repos/${REPO}/rules/branches/${BRANCH}" 2>/dev/null)"; then
        if node -e 'const d = JSON.parse(process.argv[1]); process.exit(Array.isArray(d) && d.length > 0 ? 0 : 1);' "$rules_out" 2>/dev/null; then
            rules_ok=1
        fi
    else
        rules_out="[]"
    fi

    if [[ "$prot_ok" -eq 1 ]]; then
        run_compare "$out" "$rules_out"
        return $?
    elif [[ "$rules_ok" -eq 1 ]]; then
        run_compare "null" "$rules_out"
        return $?
    else
        emit_check_json false "${prot_err_kind:-protection_missing}"
        return 1
    fi
}

# ---------------------------------------------------------------------------
# --apply: 幂等收敛后再跑 --check
# ---------------------------------------------------------------------------
run_apply() {
    if ! command -v gh >/dev/null 2>&1; then
        echo "[-] [setup-branch-protection] 缺少 gh" >&2
        return 1
    fi
    if ! gh auth status >/dev/null 2>&1; then
        echo "[-] [setup-branch-protection] gh 未认证" >&2
        return 1
    fi
    if ! resolve_repo; then
        echo "[-] [setup-branch-protection] 无法解析 owner/repo" >&2
        return 1
    fi

    log "apply mode=${MODE} branch=${BRANCH} repo=${REPO}"

    local payload contexts_json
    # required status checks 由常量数组生成，避免 "Proof Freshness" 被静默漏写。
    contexts_json="$(printf '"%s",' "${REQUIRED_STATUS_CONTEXTS[@]}")"
    contexts_json="[${contexts_json%,}]"
    if ! payload="$(node -e '
const mode = process.argv[1];
const contexts = JSON.parse(process.argv[2]);
const payload = {
  required_status_checks: { strict: true, contexts },
  enforce_admins: true,
  allow_force_pushes: false,
  allow_deletions: false,
  required_pull_request_reviews: {
    dismiss_stale_reviews: false,
    require_code_owner_reviews: false,
    required_approving_review_count: 0,
    require_last_push_approval: false
  },
  restrictions: null
};
if (mode === "independent") {
  payload.required_pull_request_reviews = {
    dismiss_stale_reviews: true,
    require_code_owner_reviews: false,
    required_approving_review_count: 1,
    require_last_push_approval: true
  };
}
process.stdout.write(JSON.stringify(payload));
' "$MODE" "$contexts_json")"; then
        echo "[-] [setup-branch-protection] 生成分支保护载荷失败" >&2
        return 1
    fi

    log "PUT 分支保护..."
    local put_out
    if ! put_out="$(printf '%s' "$payload" | gh api --method PUT "repos/${REPO}/branches/${BRANCH}/protection" --input - 2>&1)"; then
        echo "[-] [setup-branch-protection] 收敛分支保护失败 (PUT): ${put_out}" >&2
        return 1
    fi

    log "收敛完成，执行 --check 验证..."
    if run_check; then
        log "分支保护已收敛并通过校验"
        return 0
    fi
    return 1
}

case "$ACTION" in
    check)
        if run_check; then exit 0; else exit 1; fi
        ;;
    apply)
        if run_apply; then exit 0; else exit 1; fi
        ;;
    *)
        fail "未知动作: $ACTION"
        ;;
esac
