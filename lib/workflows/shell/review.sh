#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

review_parse_local_args() {
    REVIEW_PASS_ARGS=()
    local pr_id="${1:-}"
    [[ "$pr_id" == "--help" || "$pr_id" == "-h" ]] && return 0
    # 位置参数必须是 PR 编号；flag 前置（如 `review --model gpt`）不得被当成 PR 号，
    # 否则参数诊断会被后续 gh/能力探针掩盖（review #73 P0 复审 finding）。
    if [[ -z "$pr_id" || "$pr_id" == -* ]]; then
        echo -e "${RED}[-] 错误: 请指定 PR 编号，例如: loopx-flow review 12${NC}" >&2
        return 1
    fi
    shift || true
    local flag token cleaned
    while [[ $# -gt 0 ]]; do
        flag="$1"
        case "$flag" in
            --cross-validate|--rebuild-body|--force-recheck) REVIEW_PASS_ARGS+=("$flag"); shift ;;
            --agent-bin|--agent-bin=*|--model|--model=*|--reasoning-effort|--reasoning-effort=*)
                if [[ "$flag" == *=* ]]; then
                    token="${flag#*=}"; flag="${flag%%=*}"; shift
                else
                    # 末位缺值时必须显式报「为空」，不能 `shift 2` 让 set -e 静默退出。
                    token="${2:-}"
                    if [[ $# -ge 2 ]]; then shift 2; else shift; fi
                fi
                if [[ "$flag" == "--agent-bin" ]]; then
                    if [[ -z "$token" || "$token" == --* ]]; then echo -e "${RED}[-] [FAIL-CLOSED] --agent-bin 需要 codex 或 claude${NC}" >&2; return 1; fi
                    cleaned="$(printf '%s' "$token" | tr -d '[:cntrl:][:space:]')"
                    if [[ "$cleaned" != "$token" ]]; then echo -e "${RED}[-] [FAIL-CLOSED] --agent-bin 含换行、空白或控制字符，拒绝执行${NC}" >&2; return 1; fi
                    REVIEW_PASS_ARGS+=("--agent-bin" "$token")
                    continue
                fi
                if [[ -z "$token" || "$token" == --* ]]; then echo -e "${RED}[-] [FAIL-CLOSED] $flag 为空，拒绝执行${NC}" >&2; return 1; fi
                cleaned="$(printf '%s' "$token" | tr -d '[:cntrl:][:space:]')"
                if [[ "$cleaned" != "$token" ]]; then echo -e "${RED}[-] [FAIL-CLOSED] $flag 含换行、空白或控制字符，拒绝执行${NC}" >&2; return 1; fi
                if [[ "$flag" == "--reasoning-effort" ]]; then
                    case "$token" in
                        none|minimal|low|medium|high|xhigh|max|ultra) ;;
                        *) echo -e "${RED}[-] [FAIL-CLOSED] --reasoning-effort 非法值 \"${token}\"，允许: none|minimal|low|medium|high|xhigh|max|ultra${NC}" >&2; return 1 ;;
                    esac
                fi
                REVIEW_PASS_ARGS+=("$flag" "$token") ;;
            *) shift ;;
        esac
    done
}

review_run_docs_static() {
    local pr="$1" head="$2" base_ref merge_base accepted out rc marker body
    base_ref="$(gh pr view "$pr" --json baseRefName --jq .baseRefName 2>/dev/null || echo main)"
    git fetch -q origin "$base_ref" >/dev/null 2>&1 || true
    git fetch -q origin "pull/$pr/head" >/dev/null 2>&1 || true
    merge_base="$(git merge-base "origin/$base_ref" "$head" 2>/dev/null || git merge-base "$base_ref" "$head" 2>/dev/null || true)"
    if [[ -z "$merge_base" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法计算 $base_ref 与 $head 的 merge-base${NC}" >&2
        return 1
    fi
    accepted="$(pr_adr_accepted_paths "$pr" "$head")"
    local -a extra=()
    [[ -n "$accepted" ]] && extra=(--adr-accepted "$accepted")
    set +e
    out="$(node "$WORKFLOW_ROOT/scripts/docs-static-check.js" --repo "$PROJECT_ROOT" --base "$merge_base" --head "$head" ${extra[@]+"${extra[@]}"} 2>&1)"
    rc=$?
    set -e
    if (( rc == 3 )); then
        echo -e "${YELLOW}[i] 文件集已不是纯文档，改走完整审查。${NC}" >&2
        return 3
    fi
    marker="<!-- loopx-flow:docs-static:${pr}@$(printf '%s' "$head" | tr 'A-Z' 'a-z') -->"
    if (( rc == 0 )); then
        body="$(printf '%s\n\n%s\n' "$out" "$marker")"
        printf '%s' "$body" | gh pr comment "$pr" --body-file - >/dev/null || return 1
        echo -e "${GREEN}[✓] 文档静态三项通过，已发布 docs-static 报告。${NC}"
    else
        printf '%s\n' "$out" >&2
        echo -e "${RED}[-] 文档静态三项失败，未发布可放行标记。${NC}" >&2
    fi
    return "$rc"
}

review_emit_summary() {
    local pr="$1" head="$2" docs_only="$3" evidence_file="$4" reports_file="$5" goal_id="$6" use_ledger="${7:-false}"
    local reports_json tmp_reports tmp_evidence out rc result ok body count feature=""
    feature="$(wf_feature_from_branch "$(git branch --show-current 2>/dev/null || true)" || true)"
    if [[ -n "$reports_file" ]]; then
        [[ -f "$reports_file" ]] || { echo -e "${RED}[-] --reports-file 不存在: $reports_file${NC}" >&2; return 1; }
        reports_json="$(cat "$reports_file")"
    else
        reports_json="$(pr_comments_bodies_json "$pr" | review_governance_lib reports --comments - --pr "$pr")"
    fi
    count="$(printf '%s' "$reports_json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).reports.length' 2>/dev/null || echo 0)"
    if [[ "$count" == "0" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 没有可汇总的结构化 findings（报告可能早于 ADR-0026）。请用 --reports-file 提供账本。${NC}" >&2
        return 1
    fi
    # 人工账本必须覆盖 GitHub 上全部 review head，不能只挑对自己有利的轮次。
    if [[ -n "$reports_file" ]]; then
        local marker_heads report_heads missing_heads
        marker_heads="$(pr_comments_bodies_json "$pr" | review_governance_lib heads --comments - --pr "$pr" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).heads.join("\n")' 2>/dev/null || true)"
        report_heads="$(printf '%s' "$reports_json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).reports.map(r=>String(r.head||"").toLowerCase()).join("\n")' 2>/dev/null || true)"
        missing_heads="$(comm -23 <(printf '%s\n' "$marker_heads" | sed '/^$/d' | sort -u) <(printf '%s\n' "$report_heads" | sed '/^$/d' | sort -u) || true)"
        if [[ -n "$missing_heads" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 账本未覆盖全部 review head，缺少: $(printf '%s' "$missing_heads" | tr '\n' ' ')${NC}" >&2
            return 1
        fi
    fi
    mkdir -p "$LOOPX_TMP_DIR"
    tmp_reports="$LOOPX_TMP_DIR/review-summary-reports-$$-$(date +%s).json"
    tmp_evidence="$LOOPX_TMP_DIR/review-summary-evidence-$$-$(date +%s).txt"
    printf '%s' "$reports_json" > "$tmp_reports"
    if [[ "$docs_only" != "true" ]]; then
        # 代码 PR 的 summary 信任根是 LoopX 严格收据，不是任意本地 evidence 文件。
        local gid="${goal_id}"
        [[ -n "$gid" ]] || gid="${feature}-goal"
        if [[ -z "$feature" && -z "$goal_id" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 无法解析 feature/Goal；请显式传 --goal-id。${NC}" >&2
            return 1
        fi
        command -v loopx >/dev/null 2>&1 || { echo -e "${RED}[-] [FAIL-CLOSED] summary 需要 loopx 核验严格收据。${NC}" >&2; return 1; }
        local verify_out verify_ok
        if ! verify_out="$(run_loopx change-quality verify --goal-id "$gid" --format json 2>&1)"; then
            echo -e "${RED}[-] [FAIL-CLOSED] change-quality verify 失败（goal=${gid}）：${verify_out}${NC}" >&2
            return 1
        fi
        verify_ok="$(printf '%s' "$verify_out" | node "$WORKFLOW_ROOT/lib/cli.js" json-ok 2>/dev/null || echo false)"
        [[ "$verify_ok" == "true" ]] || { echo -e "${RED}[-] [FAIL-CLOSED] 严格收据未通过（ok=${verify_ok:-false}, goal=${gid}）。${NC}" >&2; return 1; }
        printf 'head=%s\nchange-quality verify ok=true (goal=%s)\n' "$head" "$gid" > "$tmp_evidence"
    fi
    if [[ -n "$evidence_file" ]]; then
        [[ -f "$evidence_file" ]] || { echo -e "${RED}[-] --evidence 不存在: $evidence_file${NC}" >&2; return 1; }
        if ! grep -qi -- "$head" "$evidence_file"; then
            echo -e "${RED}[-] [FAIL-CLOSED] --evidence 未包含当前 head ${head}；拒绝用陈旧/无锚证据生成 summary。${NC}" >&2
            return 1
        fi
        if [[ "$docs_only" == "true" ]]; then
            cat "$evidence_file" > "$tmp_evidence"
        else
            cat "$evidence_file" >> "$tmp_evidence"
        fi
    elif [[ "$docs_only" == "true" ]]; then
        local base_ref merge_base accepted
        base_ref="$(gh pr view "$pr" --json baseRefName --jq .baseRefName 2>/dev/null || echo main)"
        git fetch -q origin "pull/$pr/head" >/dev/null 2>&1 || true
        merge_base="$(git merge-base "origin/$base_ref" "$head" 2>/dev/null || git merge-base "$base_ref" "$head" 2>/dev/null || true)"
        accepted="$(pr_adr_accepted_paths "$pr" "$head")"
        local -a extra=()
        [[ -n "$accepted" ]] && extra=(--adr-accepted "$accepted")
        set +e
        out="$(node "$WORKFLOW_ROOT/scripts/docs-static-check.js" --repo "$PROJECT_ROOT" --base "$merge_base" --head "$head" ${extra[@]+"${extra[@]}"} 2>&1)"
        rc=$?
        set -e
        (( rc == 0 )) || { printf '%s\n' "$out" >&2; echo -e "${RED}[-] 文档静态检查未通过，拒绝生成 summary${NC}" >&2; return 1; }
        printf 'head=%s\n%s\n' "$head" "$out" > "$tmp_evidence"
    fi
    set +e
    local -a ledger_arg=()
    [[ "$use_ledger" == "true" ]] && ledger_arg=(--ledger)
    result="$(review_governance_lib summary --reports "$tmp_reports" --pr "$pr" --head "$head" --evidence "$tmp_evidence" ${ledger_arg[@]+"${ledger_arg[@]}"})"
    rc=$?
    set -e
    ok="$(printf '%s' "$result" | node "$WORKFLOW_ROOT/lib/cli.js" json-ok 2>/dev/null || echo false)"
    body="$(printf '%s' "$result" | node "$WORKFLOW_ROOT/lib/cli.js" json-get body 2>/dev/null || true)"
    if [[ "$ok" != "true" ]]; then
        printf '%s\n' "$body" >&2
        echo -e "${RED}[-] [FAIL-CLOSED] 仍有未闭环 P0–P2，拒绝发布终局汇总。${NC}" >&2
        return 1
    fi
    printf '%s' "$body" | gh pr comment "$pr" --body-file - >/dev/null || return 1
    echo -e "${GREEN}[✓] 终局汇总已发布（review-summary）。${NC}"
    return 0
}

# ---------------------------------------------------------------------------
# ADR-0028 异步审查作业：句柄 .loopx/jobs/review-<pr>@<head10>.json
# 句柄只聚合既有 stage state；stalled 由读取方派生；完成判据唯一认缓存 marker。
# ---------------------------------------------------------------------------
review_jobs_dir() { printf '%s/.loopx/jobs' "$PROJECT_ROOT"; }

review_job_path_for() {
    local pr="$1" head="$2" h10
    h10="${head:0:10}"
    h10="${h10,,}"
    printf '%s/review-%s@%s.json' "$(review_jobs_dir)" "$pr" "$h10"
}

review_job_write() {
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" write "$1" "$2" "$3" "$4" "$5" "$6" "${7:-}"
}

review_job_set_pid() {
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" set-pid "$1" "$2"
}

review_job_claim() {
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" claim "$1" "$$"
}

review_job_release_claim() {
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" release-claim "$1" 2>/dev/null || true
}

review_job_alive_pid() {
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" alive-pid "$1"
}

review_job_find() {
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" find "$(review_jobs_dir)" "$1"
}

review_job_status() {
    local pr="$1" job
    job="$(review_job_find "$pr")"
    node "$WORKFLOW_ROOT/lib/workflows/review-job.js" status "$PROJECT_ROOT" "$pr" "$job"
}

review_async_spawn() {
    local job="$1"; shift
    local logf="${job%.json}.log" pid
    pid="$(node "$WORKFLOW_ROOT/lib/workflows/review-job.js" spawn "$logf" "$PROJECT_ROOT" node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" "$@")" || return 1
    [[ "$pid" =~ ^[0-9]+$ && "$pid" -gt 0 ]] || return 1
    printf '%s' "$pid"
}

cmd_review() {
    local pr_id="${1:-}"
    if [[ "$pr_id" == "--help" || "$pr_id" == "-h" ]]; then
        cat << 'HELPTXT'
用法: loopx-flow review <pr_id> [options]

执行模式（互斥，默认同步；ADR-0028）:
  --async                        异步：同步完成便宜前置校验（gh 可用、owner/repo 可解析、PR 合法）后，
                                 落 queued 句柄 .loopx/jobs/review-<pr>@<head10>.json，fork detached worker
                                 并立即退出 0；前置校验失败不落句柄且非 0
  --status                       纯读：聚合句柄 + <stage>.state.json + pipeline.log 尾部 + 完成 marker，
                                 stalled 由 running && now-updated_at>REVIEW_JOB_STALL_SECONDS(900) 派生；
                                 句柄缺失或 state=failed 时非 0；不触发模型
  --resume                       续跑：仅当句柄 resumable===true、阶段 1 产物已落盘且远端 head 与
                                 head_oid 大小写不敏感相等时 re-fork；否则 fail-closed（含 HEAD DRIFT）

可选参数（default-off：未传且未设置对应环境变量时，不向 codex/claude 附加模型参数）:
  --agent-bin <codex|claude>     审查执行器，默认 codex（或 REVIEW_AGENT_BIN）
  --model <id>                   透传模型。优先级: 该参数 > REVIEW_MODEL > runtime 默认
                                 codex: -m <id>；claude: --model <id>
  --reasoning-effort <level>     透传推理强度。优先级: 该参数 > REVIEW_REASONING_EFFORT > runtime 默认
                                 允许: none|minimal|low|medium|high|xhigh|max|ultra
                                 codex: -c model_reasoning_effort=<level>；claude: --effort <level>
  --cross-validate               用另一 runtime 交叉核验
  --rebuild-body                 用胶囊重建 PR body
  --force-recheck                跳过同 head 短路
  --docs                         强制文档静态路径（仅 docs/** 或 specs/** 纯 Markdown）
  --full-review                  纯文档 PR 也强制完整模型审查
  --summary                      生成终局账本（ADR-0026 三轮上限后的唯一出口）
  --evidence <file>              summary 的修复核验证据（代码 PR 未提供时需已有 check 收据）
  --reports-file <json>          summary 使用人工整理的 reports 账本（须带 --ledger 或 --legacy）
  --ledger                      结构化 PR 的人工账本（须与 --reports-file 一起使用；必须覆盖全部
                                review head，fixed 必须带 evidence，declined 必须带理由）。第 3 轮
                                复审后的修复裁决通道就是它。
  --legacy                       只与 --reports-file 一起用于 ADR-0026 之前的历史 PR
  --goal-id <gid>                summary 核验严格收据的 Goal（缺省 <feature>-goal）

空值、换行/空白/控制字符、非法 reasoning-effort 一律 Fail-Closed，不静默忽略。
传给 CLI 的是原始模型 ID；declared_model 只发布产品家族名，不携带 router/gateway/endpoint。
文档静态路径、carryover、3 轮上限与 summary 见 ADR-0026。

异步作业环境边界（ADR-0028 决策 4）:
  detached+unref 仅在 POSIX 本机可靠（spawn({detached:true, stdio:["ignore",logFd,logFd]}) + unref，
  父进程立即退出，worker stdout/stderr 全量落 log_file，禁止 pipe）。容器/沙箱可能回收进程组，
  这些环境应把审查本身当作 CI job，不得依赖仓库内 detached 后台存活。
HELPTXT
        exit 0
    fi
    shift || true
    local summary_mode="false" docs_mode="auto" evidence_file="" reports_file="" legacy="false"
    local summary_goal="" ledger="false"
    local async_mode="false" status_mode="false" resume_mode="false"
    local -a remaining=()
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --summary) summary_mode="true"; shift ;;
            --async) async_mode="true"; shift ;;
            --status) status_mode="true"; shift ;;
            --resume) resume_mode="true"; shift ;;
            --docs) docs_mode="force"; shift ;;
            --full-review) docs_mode="full"; shift ;;
            --evidence) evidence_file="${2:-}"; shift 2 ;;
            --reports-file) reports_file="${2:-}"; shift 2 ;;
            --legacy) legacy="true"; shift ;;
            --ledger) ledger="true"; shift ;;
            --goal-id) summary_goal="${2:-}"; shift 2 ;;
            *) remaining+=("$1"); shift ;;
        esac
    done
    # 与 dispatch 前的本地校验复用同一实现（review #73 P0），此处只负责填充透传参数；
    # 判定失败时以同一诊断信息退出。
    review_parse_local_args "$pr_id" ${remaining[@]+"${remaining[@]}"} || exit 1
    local -a pass=()
    [[ ${#REVIEW_PASS_ARGS[@]} -gt 0 ]] && pass=("${REVIEW_PASS_ARGS[@]}")

    # 编排器场景显式开启降载三件套（head-oid 幂等短路 + 节流 + comment upsert），
    # 避免同一 head 在 CI/自动化会话中反复打爆 GitHub 限流阈值。
    # 必须在作业分支之前导出：detached worker 继承父进程 env，否则异步路径会丢掉
    # upsert/短路，同 head 重跑会重复消耗 23 分钟并重复发评论（复审 #2/#3 P2）。
    export REVIEW_SHORTCIRCUIT="${REVIEW_SHORTCIRCUIT:-1}"
    export REVIEW_DEBOUNCE_SECONDS="${REVIEW_DEBOUNCE_SECONDS:-60}"
    export REVIEW_UPSERT_PUBLISH="${REVIEW_UPSERT_PUBLISH:-1}"

    local job_modes=0
    [[ "$async_mode" == "true" ]] && job_modes=$((job_modes + 1))
    [[ "$status_mode" == "true" ]] && job_modes=$((job_modes + 1))
    [[ "$resume_mode" == "true" ]] && job_modes=$((job_modes + 1))
    if (( job_modes > 1 )); then
        echo -e "${RED}[-] [FAIL-CLOSED] --async/--status/--resume 互斥，只能选一个${NC}" >&2
        exit 1
    fi
    if (( job_modes > 0 )) && [[ "$summary_mode" == "true" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] --summary 与 --async/--status/--resume 互斥（复审 #3 风险项）${NC}" >&2
        exit 1
    fi
    if [[ "$status_mode" == "true" ]]; then
        # 纯读：不触发模型，也不需要 gh（句柄自带 head；完成 marker 只读本地缓存）
        review_job_status "$pr_id"
        exit $?
    fi

    if ! command -v gh >/dev/null 2>&1; then
        echo -e "${RED}[-] 错误: 未安装 gh CLI，无法执行交付审查。${NC}" >&2
        exit 1
    fi

    echo -e "${BLUE}==> [交付审查 L2] 正在执行真实模型审查管线 (LoopX check-result 核验)...${NC}"
    local repo
    repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || echo '')"
    if [[ -z "$repo" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法解析 owner/repo，拒绝执行无锚定审查。${NC}" >&2
        exit 1
    fi

    local review_draft
    review_draft="$(gh pr view "$pr_id" --json isDraft --jq '.isDraft' 2>/dev/null || true)"
    if [[ "$review_draft" == "true" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 仍是 Draft：先 loopx-flow pr ready，再发布 formal review。${NC}" >&2
        exit 1
    fi

    local head_oid docs_only="false" rounds max_rounds static_rc
    head_oid="$(gh pr view "$pr_id" --json headRefOid --jq .headRefOid 2>/dev/null || true)"
    if [[ -z "$head_oid" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的精确 head${NC}" >&2
        exit 1
    fi
    pr_is_docs_only "$pr_id" && docs_only="true" || true

    if [[ "$summary_mode" == "true" ]]; then
        if [[ -n "$reports_file" && "$legacy" != "true" && "$ledger" != "true" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] --reports-file 只允许与 --ledger（结构化 PR 账本）或 --legacy（历史 PR）一起使用。${NC}" >&2
            exit 1
        fi
        if [[ "$ledger" == "true" && -z "$reports_file" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] --ledger 需要 --reports-file <json> 提供人工账本，且必须覆盖全部 review head、fixed 必须带 evidence。${NC}" >&2
            exit 1
        fi
        if [[ -n "$reports_file" && "$legacy" == "true" ]]; then
            local existing_count
            existing_count="$(pr_comments_bodies_json "$pr_id" | review_governance_lib reports --comments - --pr "$pr_id" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).reports.length' 2>/dev/null || echo ERR)"
            if [[ "$existing_count" != "0" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 该 PR 已有结构化 findings 报告，--legacy/--reports-file 不再适用；请直接运行 --summary。${NC}" >&2
                exit 1
            fi
        fi
        review_emit_summary "$pr_id" "$head_oid" "$docs_only" "$evidence_file" "$reports_file" "$summary_goal" "$ledger"
        exit $?
    fi

    if [[ "$docs_mode" == "force" && "$docs_only" != "true" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] --docs 只适用于 docs/** 或 specs/** 的纯 Markdown PR；当前文件集含代码/指令面。${NC}" >&2
        exit 1
    fi
    if [[ "$docs_only" == "true" && "$docs_mode" != "full" ]]; then
        set +e
        review_run_docs_static "$pr_id" "$head_oid"
        static_rc=$?
        set -e
        if (( static_rc != 3 )); then
            exit "$static_rc"
        fi
    fi

    rounds="$(pr_review_rounds "$pr_id")"
    if [[ ! "$rounds" =~ ^[0-9]+$ ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的复审轮次（gh 或 review-governance.js 失败）。${NC}" >&2
        exit 1
    fi
    max_rounds="$(review_max_rounds)"
    if (( rounds >= max_rounds )); then
        echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 已达到 ${max_rounds} 轮复审上限（当前 ${rounds} 轮）。${NC}" >&2
        echo -e "    🛠️ 修复后运行: loopx-flow review $pr_id --summary" >&2
        exit 2
    fi

    # Infer target feature from current branch (feature/<name>) for capsule evidence
    local feature=""
    local cur_branch
    cur_branch="$(git branch --show-current 2>/dev/null || echo "")"
    feature="$(wf_feature_from_branch "$cur_branch" || true)"

    local args=(--pr "$pr_id" --repo "$repo")
    [[ -n "$feature" ]] && args+=(--feature "$feature")
    local review_goal
    review_goal="$(resolve_pr_goal_id "$pr_id" 2>/dev/null || true)"
    [[ -n "$review_goal" ]] && args+=(--goal-id "$review_goal")
    if [[ ${#pass[@]} -gt 0 ]]; then
        args+=("${pass[@]}")
    fi

    if [[ "$async_mode" == "true" || "$resume_mode" == "true" ]]; then
        local job_path logf job_pid
        if [[ "$async_mode" == "true" ]]; then
            job_path="$(review_job_path_for "$pr_id" "$head_oid")"
            logf="${job_path%.json}.log"
            if ! claim_owner="$(review_job_claim "$job_path")"; then
                echo -e "${YELLOW}[i] 同 head 已有作业正在启动 (pid=${claim_owner:-?})，复用现有句柄${NC}"
                echo "    $job_path"
                exit 0
            fi
            # 同 head 去重：已存在 queued/running 且 pid 存活的作业时复用句柄，
            # 不重复 fork（并发重入会让两个 worker 抢同一条管线）。
            if [[ -f "$job_path" ]]; then
                local existing_pid
                existing_pid="$(review_job_alive_pid "$job_path")"
                if [[ -n "$existing_pid" ]]; then
                    review_job_release_claim "$job_path"
                    echo -e "${YELLOW}[i] 同 head 已有活跃作业 (pid=$existing_pid)，复用现有句柄${NC}"
                    echo "    $job_path"
                    exit 0
                fi
            fi
            # 显式新起作业：允许把上一次的终态（published/failed）重置为 queued
            REVIEW_JOB_FORCE=1 review_job_write "$job_path" queued evidence "$pr_id" "$head_oid" "$logf" \
                '{"artifact":null,"last_error":null,"resumable":false,"resume_from":null}' || exit 1
            if ! job_pid="$(review_async_spawn "$job_path" "${args[@]}" --job "$job_path")"; then
                review_job_release_claim "$job_path"
                review_job_write "$job_path" failed evidence "$pr_id" "$head_oid" "$logf" \
                    '{"last_error":"spawn detached worker failed"}' || true
                exit 1
            fi
            review_job_set_pid "$job_path" "${job_pid:-0}" || exit 1
            review_job_release_claim "$job_path"
            echo -e "${GREEN}[✓] 异步审查已排队: $job_path (pid=${job_pid:-?})${NC}"
            echo "    log: $logf"
            echo "    查询: loopx-flow review $pr_id --status"
            exit 0
        fi

        job_path="$(review_job_find "$pr_id")"
        if [[ -z "$job_path" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 未找到 PR #$pr_id 的作业句柄，无法续跑${NC}" >&2
            exit 1
        fi
        logf="${job_path%.json}.log"
        local active_pid
        active_pid="$(review_job_alive_pid "$job_path")"
        if [[ -n "$active_pid" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 该作业已有活跃 worker (pid=$active_pid)，禁止重复 fork 写同一阶段目录（ADR-0028 决策 6）${NC}" >&2
            exit 1
        fi
        if ! claim_owner="$(review_job_claim "$job_path")"; then
            echo -e "${RED}[-] [FAIL-CLOSED] 另一进程正在启动该作业 (pid=${claim_owner:-?})，拒绝重复 fork${NC}" >&2
            exit 1
        fi
        local job_check
        if ! job_check="$(node "$WORKFLOW_ROOT/lib/cli.js" review-job-resume-check "$job_path" "$head_oid")"; then
            review_job_release_claim "$job_path"
            echo -e "${RED}[-] [FAIL-CLOSED] 续跑前置未满足（HEAD DRIFT / 不可续跑 / 阶段1产物缺失）${NC}" >&2
            exit 1
        fi
        REVIEW_JOB_FORCE=1 review_job_write "$job_path" queued "$job_check" "$pr_id" "$head_oid" "$logf" \
            '{"artifact":null,"last_error":null}' || exit 1
        if ! job_pid="$(review_async_spawn "$job_path" "${args[@]}" --job "$job_path")"; then
            review_job_release_claim "$job_path"
            review_job_write "$job_path" failed "$job_check" "$pr_id" "$head_oid" "$logf" \
                '{"last_error":"spawn resume worker failed"}' || true
            exit 1
        fi
        review_job_set_pid "$job_path" "${job_pid:-0}" || exit 1
        review_job_release_claim "$job_path"
        echo -e "${GREEN}[✓] 续跑已排队: $job_path (from=${job_check}, pid=${job_pid:-?})${NC}"
        exit 0
    fi

    if ! node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" "${args[@]}"; then
        echo -e "${RED}[-] [FAIL-CLOSED] 真实审查管线未通过 (NOT_VERIFIED / HEAD 漂移 / 门禁失败 / check-result 拒绝)。${NC}" >&2
        exit 1
    fi
    echo -e "${GREEN}[✓] Authentic 审查管线完成：真实 findings 已核验并发布至 PR ${pr_id}。${NC}"
}


cmd_respond() {
    local pr_id="${1:-}"
    shift || true
    local result_file=""
    local resolutions_file=""
    local dry_run="false"

    if [[ "$pr_id" == "--help" || "$pr_id" == "-h" || -z "$pr_id" ]]; then
        cat << 'HELPTXT'
用法: loopx-flow respond <pr_id> [--result-file <path>] [--resolutions-file <path>] [--dry-run]
说明: 复用 LoopX `pr-review` 的 `review_template` 五段式格式（动机/改动思路/具体改动/对主干的风险/我的整体评价），
      基于原生评审缓存 (.loopx/cache/reviews/<pr>@<head>.json) 逐项闭环 Review findings，并附带实测验证矩阵。
      失败一票熔断：找不到原生评审产物或门禁不通过时拒绝发布。
HELPTXT
        exit 0
    fi

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --result-file) result_file="${2:-}"; shift 2 ;;
            --resolutions-file) resolutions_file="${2:-}"; shift 2 ;;
            --dry-run) dry_run="true"; shift ;;
            *) shift ;;
        esac
    done

    local repo
    repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || echo "")"
    if [[ -z "$repo" ]]; then
        echo -e "${RED}[-] 错误: 无法获取 GitHub repo 标识。${NC}" >&2
        exit 1
    fi

    local head_oid
    head_oid="$(gh pr view "$pr_id" --json headRefOid --jq .headRefOid 2>/dev/null || echo "")"
    if [[ -z "$head_oid" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法获取 PR #$pr_id 的 HEAD commit，PR 不存在或无访问权限！${NC}" >&2
        exit 1
    fi
    local short_sha="${head_oid:0:9}"

    echo -e "${BLUE}==> [Review 回复] 复用 LoopX 原生五段式格式，执行门禁实测并生成逐项闭环汇报 (Commit $short_sha)...${NC}"

    if node "$WORKFLOW_ROOT/lib/workflows/gate-cache.js" check-hit "$PROJECT_ROOT" >/dev/null 2>&1; then
        echo -e "    ${GREEN}[✓] 命中同 HEAD + tree_oid 干净树门禁收据，跳过重复四门禁。${NC}"
    else
        echo -e "    [1/5] 执行 Typecheck..."
        if ! gate_child_env npm run typecheck >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] Typecheck 失败，阻断回复发布！${NC}" >&2
            exit 1
        fi
        echo -e "    [2/5] 执行 Lint..."
        if ! gate_child_env npm run lint >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] Lint 失败，阻断回复发布！${NC}" >&2
            exit 1
        fi
        echo -e "    [3/5] 执行 Build..."
        if ! gate_child_env npm run build >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] Build 失败，阻断回复发布！${NC}" >&2
            exit 1
        fi
        echo -e "    [4/5] 执行 Test..."
        if ! gate_child_env npm test >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] Test 失败，阻断回复发布！${NC}" >&2
            exit 1
        fi
    fi

    echo -e "    [5/5] 执行 LoopX Status..."
    local loopx_status="PASSED"
    if command -v loopx >/dev/null 2>&1; then
        # 只核验本次交付的 Goal：全局 status 会因其它项目的 stale goal 非 0，
        # 那与本次回复无关，不应阻断（也不能因此跳过核验）。
        local respond_goal="" respond_branch
        respond_branch="$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
        if [[ "$respond_branch" =~ ^fix/issue-([0-9]+) ]]; then
            respond_goal="issue-${BASH_REMATCH[1]}-goal"
        fi
        local -a respond_status_args=(status)
        if [[ -n "$respond_goal" ]]; then
            respond_status_args+=(--goal-id "$respond_goal")
        fi
        if ! run_loopx "${respond_status_args[@]}" >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX status 检查失败，阻断回复发布！${NC}" >&2
            exit 1
        fi
    else
        loopx_status="SKIPPED"
    fi

    local gates_json
    gates_json="$(printf '{"typecheck":"PASSED","lint":"PASSED","build":"PASSED","test":"PASSED","loopx_status":"%s"}' "$loopx_status")"

    local helper_args=(--pr "$pr_id" --head "$head_oid" --review-dir "$LOOPX_REVIEW_CACHE_DIR" --gates-json "$gates_json")
    [[ -n "$result_file" ]] && helper_args+=(--result-file "$result_file")
    [[ -n "$resolutions_file" ]] && helper_args+=(--resolutions-file "$resolutions_file")

    if [[ "$dry_run" == "true" ]]; then
        if ! node "$WORKFLOW_ROOT/lib/workflows/respond.js" "${helper_args[@]}" --print; then
            echo -e "${RED}[-] [FAIL-CLOSED] 原生格式回复生成失败（dry-run），未发布。${NC}" >&2
            exit 1
        fi
        echo -e "${GREEN}[✓] dry-run 完成：未向 PR 发布评论。${NC}"
        exit 0
    fi

    # 流优先（ADR-0013 / §2.1）：正文通过 stdout 捕获并由 stdin 管道直传 gh，零临时文件。
    local report_body
    if ! report_body="$(node "$WORKFLOW_ROOT/lib/workflows/respond.js" "${helper_args[@]}" --print)"; then
        echo -e "${RED}[-] [FAIL-CLOSED] 原生格式回复生成失败（缺少评审产物或格式不符），未发布。${NC}" >&2
        exit 1
    fi

    if [[ -z "$report_body" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 回复报告正文为空，拒绝发布。${NC}" >&2
        exit 1
    fi

    # T2 comment upsert: 编排器场景检索既有 respond 标记 comment；命中 → PATCH，未命中 → POST
    # 标记行置于正文尾部（HTML 注释，页面不可见），与 review 侧 upsert 保持一致，不破坏首行结构
    local marker="<!-- loopx-flow:respond:${pr_id}@${short_sha} -->"
    local posted_body
    posted_body="${report_body}

${marker}"
    local existing_comment_id=""
    if [[ "${REVIEW_UPSERT_PUBLISH:-1}" == "1" ]]; then
        if existing_comment_id="$(gh api "repos/${repo}/issues/${pr_id}/comments?per_page=100" 2>/dev/null \
            | node "$WORKFLOW_ROOT/lib/cli.js" respond-find-comment "$marker" 2>/dev/null || true)"; then
            if [[ -n "$existing_comment_id" ]]; then
                echo -e "${YELLOW}[THROTTLE-UPSERT] 复用既有 respond comment id=${existing_comment_id}（PATCH 更新，不再新增）${NC}"
                if printf '%s' "$posted_body" | gh api -X PATCH "repos/${repo}/issues/comments/${existing_comment_id}" -F body=@- >/dev/null 2>&1; then
                    echo -e "${GREEN}[✓] 已更新既有 respond 汇报（comment ${existing_comment_id}，head ${short_sha}）！${NC}"
                    exit 0
                fi
                echo -e "${YELLOW}[i] PATCH 失败，回退 POST 新建${NC}"
            fi
        fi
    fi
    if ! printf '%s' "$posted_body" | gh pr comment "$pr_id" --repo "$repo" --body-file -; then
        echo -e "${RED}[-] [FAIL-CLOSED] gh pr comment 失败，回复未发布。${NC}" >&2
        exit 1
    fi
    echo -e "${GREEN}[✓] 已发布 LoopX 原生五段式更新汇报至 PR #${pr_id}（head ${short_sha}）！${NC}"
}

