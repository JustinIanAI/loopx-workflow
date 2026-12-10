#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

cmd_status_next() {
    local feature="" format="text"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --format) format="${2:-text}"; shift 2 ;;
            --format=*) format="${1#--format=}"; shift ;;
            -*) shift ;;
            *) [[ -z "$feature" ]] && feature="$1"; shift ;;
        esac
    done
    case "$format" in text|json) ;; *) echo "[-] 错误: --format 只支持 text 或 json" >&2; exit 2 ;; esac
    if [[ -z "$feature" ]]; then
        local branch
        branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
        feature="$(wf_feature_from_branch "$branch" || true)"
    fi
    [[ -n "$feature" ]] || { echo "[-] 无法解析 feature；请指定 status --next <feature>" >&2; exit 1; }

    local active_dir="$PROJECT_ROOT/specs/features/$feature"
    local archive_dir="$PROJECT_ROOT/specs/archive/$feature"
    local terminal="active" capsule_path="" archive_path=""
    if [[ ! -d "$active_dir" ]]; then
        if [[ -d "$archive_dir" ]]; then terminal="archived"; archive_path="$archive_dir"; else terminal="unknown"; fi
    else
        capsule_path="$active_dir"
    fi

    local goal_id="${feature}-goal"
    local contract_file="$active_dir/04-contract.md"
    local contract_present="false" contract_frozen="false" contract_sha=""
    if [[ -f "$contract_file" ]]; then
        contract_present="true"
        # 展示用哈希统一走既有 contract_sha_for（不在本函数内重算 SHA256）。
        contract_sha="$(contract_sha_for "$feature" 2>/dev/null || true)"
        grep -q -E 'Contract-Status.*FROZEN & APPROVED' "$contract_file" 2>/dev/null && contract_frozen="true"
    fi

    local mode="" accepted_by=""
    if [[ -f "$(auth_config_path)" ]]; then mode="$(auth_mode)"; accepted_by="$(auth_accepted_by)"; fi

    local has_decisions="false" has_prd="false" has_stories="false"
    [[ -f "$active_dir/01-decisions.md" ]] && has_decisions="true"
    [[ -f "$active_dir/02-prd.md" ]] && has_prd="true"
    [[ -f "$active_dir/03-stories.md" ]] && has_stories="true"

    # ---- 只读采集：五权威源 ----
    # 净零写入：本次投影独占一个私有沙箱目录，所有子进程（gate/loopx/gh）的临时产物都落在其中，
    # 结束后只删除该目录。禁止用「前后快照差集 + rm -rf」清扫 .loopx/tmp —— 差集窗口内其他 Agent
    # 或另一次 loopx-flow 新建的沙箱会被误判为本次产物并删除（并行多 Agent 场景下的静默破坏）。
    mkdir -p "$LOOPX_TMP_DIR" 2>/dev/null || true
    local caller_tmp="$LOOPX_TMP_DIR"
    if ! wf_run_dir status-next; then
        echo "[-] 无法创建 status --next 私有临时目录: $caller_tmp" >&2
        exit 1
    fi
    local status_next_tmp="$WF_RUN_DIR"
    export LOOPX_TMP_DIR="$status_next_tmp"
    local gate_rc=0 gate_out=""
    if [[ "$contract_present" == "true" ]]; then
        gate_out="$("$WORKFLOW_ROOT/bin/loopx-flow" ${REGISTRY_ARGS[@]+"${REGISTRY_ARGS[@]}"} gate verify contract "$feature" 2>&1)" || gate_rc=$?
    fi

    local loopx_rc=0 loopx_out="" cq_rc=0 cq_out="" gh_rc=0 gh_out="" pr_rc=0 pr_out=""
    local pr_number="" pr_head="" pr_sel=""
    local branch_name=""
    if [[ "$terminal" == "active" ]]; then
        loopx_out="$(read_loopx_json status --format json status --goal-id "$goal_id" --include-task-graph 2>/dev/null)" || loopx_rc=$?
        cq_out="$(read_loopx_json change-quality.verify change-quality verify --goal-id "$goal_id" --repo-path "$PROJECT_ROOT" --format json 2>/dev/null)" || cq_rc=$?
        # ADR-0030：切片分支为 feature/<name>/<slice>。当前分支能解析回本 feature 时以它为准，
        # 否则回退到主干命名 feature/<feature>（显式传入了非当前分支所属的 feature）。
        local cur_branch=""
        cur_branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
        if [[ -n "$cur_branch" && "$cur_branch" != "HEAD" ]]; then
            if [[ "$(wf_feature_from_branch "$cur_branch" || true)" == "$feature" ]]; then branch_name="$cur_branch"; fi
        fi
        [[ -n "$branch_name" ]] || branch_name="feature/$feature"
        # `gh` 首次 API 调用会写 XDG state 的 device-id；把该状态重定向到 .loopx/tmp 下的临时目录，
        # 避免只读投影污染调用者 HOME（零写入不变量），随后由 .loopx/tmp 净零清理删除。
        # 只重定向 XDG_STATE_HOME，不覆盖 GH_CONFIG_DIR，以免丢掉 gh 既有认证。
        local gh_state_dir="$status_next_tmp/gh-state"
        mkdir -p "$gh_state_dir" 2>/dev/null || true
        gh_out="$(XDG_STATE_HOME="$gh_state_dir" gh pr list --head "$branch_name" --state all --limit 30 --json number,state,isDraft,url,headRefOid,reviewDecision,mergeable 2>/dev/null)" || gh_rc=$?
        # Shell 侧与 Node 侧 github_pr 权威（下方 pr 对象）同规则：优先 OPEN，按 number DESC 取最大。
        # 单次计算同时产出 number 与 headRefOid，避免两次独立解析产生不一致的 pr-review 目标。
        status_next_select_pr() { printf '%s' "$1" | node "$WORKFLOW_ROOT/lib/cli.js" status-next-select-pr 2>/dev/null; }
        pr_sel="$(status_next_select_pr "$gh_out")"
        # ADR-0030：显式传入 feature 且当前 checkout 不在其分支上时，PR 可能挂在切片分支
        # feature/<feature>/<slice>。按 feature 前缀再检索一次，避免误报「无 PR」。
        if [[ -z "$pr_sel" && "$branch_name" == "feature/$feature" ]]; then
            local gh_wide gh_filtered
            gh_wide="$(XDG_STATE_HOME="$gh_state_dir" gh pr list --state all --limit 100 --json number,state,isDraft,url,headRefOid,reviewDecision,mergeable,headRefName 2>/dev/null)" || gh_wide=""
            gh_filtered="$(printf '%s' "$gh_wide" | node "$WORKFLOW_ROOT/lib/cli.js" status-next-filter-prs "$feature" 2>/dev/null)"
            if [[ -n "$gh_filtered" && "$gh_filtered" != "[]" ]]; then
                gh_out="$gh_filtered"
                pr_sel="$(status_next_select_pr "$gh_out")"
            fi
        fi
        pr_number="${pr_sel%% *}"
        pr_head="${pr_sel#* }"
        pr_head="${pr_head%% *}"
        local pr_branch="${pr_sel##* }"
        pr_branch="${pr_branch# }"
        [[ -z "$pr_sel" || "$pr_sel" == " "* ]] && { pr_number=""; pr_head=""; pr_branch=""; }
        [[ -n "$pr_branch" ]] && branch_name="$pr_branch"
        if [[ -n "$pr_number" && -n "$pr_head" ]]; then
            # pr-review 不在 schema_version 白名单（Inv-7）：由调用点判定 ok/ready/blocking_reasons，不经过 read_loopx_json。
            pr_out="$(run_loopx --format json pr-review --check-merge-readiness "$pr_number@$pr_head" --format json 2>/dev/null)" || pr_rc=$?
        fi
    fi

    local evidence_file="$active_dir/05-evidence.md" has_evidence="false"
    if [[ -f "$evidence_file" ]]; then
        if node "$WORKFLOW_ROOT/lib/cli.js" has-valid-evidence "$evidence_file" 2>/dev/null; then
            has_evidence="true"
        fi
    fi

    STATUS_NEXT_CONTEXT="$feature" STATUS_NEXT_GOAL="$goal_id" STATUS_NEXT_TERMINAL="$terminal" \
    STATUS_NEXT_CAPSULE="$capsule_path" STATUS_NEXT_ARCHIVE="$archive_path" \
    STATUS_NEXT_BRANCH="$branch_name" \
    STATUS_NEXT_HAS_DECISIONS="$has_decisions" STATUS_NEXT_HAS_PRD="$has_prd" STATUS_NEXT_HAS_STORIES="$has_stories" \
    STATUS_NEXT_MODE="$mode" STATUS_NEXT_PRINCIPAL="$accepted_by" \
    STATUS_NEXT_CONTRACT_PRESENT="$contract_present" STATUS_NEXT_CONTRACT_FROZEN="$contract_frozen" \
    STATUS_NEXT_CONTRACT_SHA="$contract_sha" \
    STATUS_NEXT_GATE_RC="$gate_rc" STATUS_NEXT_GATE_OUT="$gate_out" \
    STATUS_NEXT_HEAD="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || true)" \
    STATUS_NEXT_LOOPX_RC="$loopx_rc" STATUS_NEXT_LOOPX_OUT="$loopx_out" \
    STATUS_NEXT_CQ_RC="$cq_rc" STATUS_NEXT_CQ_OUT="$cq_out" \
    STATUS_NEXT_GH_RC="$gh_rc" STATUS_NEXT_GH_OUT="$gh_out" \
    STATUS_NEXT_PR_RC="$pr_rc" STATUS_NEXT_PR_OUT="$pr_out" \
    STATUS_NEXT_PR_NUMBER="$pr_number" STATUS_NEXT_PR_HEAD="$pr_head" \
    STATUS_NEXT_FORMAT="$format" STATUS_NEXT_HAS_EVIDENCE="$has_evidence" \
    STATUS_NEXT_WORKFLOW_ROOT="$WORKFLOW_ROOT" STATUS_NEXT_PROJECT_ROOT="$PROJECT_ROOT" \
    node "$WORKFLOW_ROOT/lib/workflows/status-next.js"
    local status_next_rc=$?
    LOOPX_TMP_DIR="$caller_tmp"
    rm -rf -- "$status_next_tmp" 2>/dev/null || true
    WF_RUN_DIR=""
    return "$status_next_rc"
}

# Issue 正文的 impact 分级（唯一实现）：优先 loopx-impact 机器标记，其次 `Impact:` 行。
# 空输出 = 未声明；INVALID:<值> = 声明了非法值。cmd_issue 与 pr create --issue 共用。

cmd_integrate_configure() {
    local seen="|" option value execute=false
    local -a configure_args=()
    while [[ $# -gt 0 ]]; do
        option="$1"
        case "$option" in
            --base-ref|--integration-branch|--source-branch|--plan-file|--replace|--execute) ;;
            *)
                printf '[-] [FAIL-CLOSED] integrate configure 未知参数: %s\n' "$option" >&2
                return 2
                ;;
        esac
        if [[ "$seen" == *"|$option|"* ]]; then
            printf '[-] [FAIL-CLOSED] integrate configure 参数重复: %s\n' "$option" >&2
            return 2
        fi
        seen+="$option|"
        case "$option" in
            --replace|--execute)
                configure_args+=("$option")
                [[ "$option" != "--execute" ]] || execute=true
                shift
                ;;
            *)
                value="${2:-}"
                if [[ $# -lt 2 || ! "$value" =~ [^[:space:]] || "$value" == --* ]]; then
                    printf '[-] [FAIL-CLOSED] integrate configure %s 需要非空白值\n' "$option" >&2
                    return 2
                fi
                configure_args+=("$option" "$value")
                shift 2
                ;;
        esac
    done
    for option in --base-ref --integration-branch --source-branch; do
        if [[ "$seen" != *"|$option|"* ]]; then
            printf '[-] [FAIL-CLOSED] integrate configure 缺少必填参数: %s\n' "$option" >&2
            return 2
        fi
    done
    if ! command -v loopx >/dev/null 2>&1; then
        echo "[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法配置集成分支。" >&2
        return 1
    fi
    # 与 integrate sync/status 共用同一能力门：configure 同样依赖 integration-branch。
    require_loopx_capabilities integrate || {
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX 能力探针未通过（integration-branch），integrate configure 已阻断。${NC}" >&2
        return 1
    }
    if ! run_loopx integration-branch configure --repo-path "$PROJECT_ROOT" "${configure_args[@]}"; then
        echo "[-] [FAIL-CLOSED] LoopX 集成分支配置失败，操作已阻断。" >&2
        return 1
    fi
    if [[ "$execute" == true ]]; then
        echo "[✓] 集成分支配置已落盘。"
    else
        echo "[✓] 集成分支配置预演完成；显式传入 --execute 才会落盘。"
    fi
}

cmd_integrate() {
    if [[ "${1:-}" == "configure" ]]; then
        shift
        cmd_integrate_configure "$@"
        return $?
    fi
    local mode="sync"
    local execute=false
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --execute)
                execute=true; shift ;;
            --status)
                mode="status"; shift ;;
            *)
                shift ;;
        esac
    done

    if ! command -v loopx >/dev/null 2>&1; then
        echo -e "${RED}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 LoopX 原生集成分支预演。${NC}" >&2
        exit 1
    fi

    # 能力前置门：integration-branch（BLOCK）缺失或探测 UNKNOWN → 直接非 0。
    require_loopx_capabilities integrate || {
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX 能力探针未通过（integration-branch），integrate 命令已阻断。${NC}" >&2
        exit 1
    }

    if [[ "$mode" == "status" ]]; then
        echo -e "${BLUE}==> 正在查询 LoopX 集成分支状态 (base/source/integration heads)...${NC}"
        if ! run_loopx integration-branch status --repo-path "$PROJECT_ROOT"; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 集成分支状态查询失败，请核查 integration-branch configure。${NC}" >&2
            exit 1
        fi
        return 0
    fi

    if [[ "$execute" == "true" ]]; then
        echo -e "${BLUE}==> 正在执行 LoopX 本地集成合入 (temporary worktree, --execute)...${NC}"
        if ! run_loopx integration-branch sync --repo-path "$PROJECT_ROOT" --execute; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 本地集成合入失败: 源头未按序合入，操作已阻断。${NC}" >&2
            exit 1
        fi
        echo -e "${GREEN}[✓] 本地预集成已落盘完成。${NC}"
    else
        echo -e "${BLUE}==> 正在预演 LoopX 本地集成 (preview, 不落盘)...${NC}"
        if ! run_loopx integration-branch sync --repo-path "$PROJECT_ROOT"; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 本地集成预演失败，操作已阻断。${NC}" >&2
            exit 1
        fi
        echo -e "${YELLOW}[i] 预演模式未落盘；确认无误后执行: loopx-flow integrate --execute${NC}"
    fi
}

cmd_status() {
    if command -v loopx >/dev/null 2>&1; then
        run_loopx status || true
    else
        echo -e "${YELLOW}[!] 未安装 loopx CLI。正在显示本地 specs/features/ 状态:${NC}"
        ls -la "$PROJECT_ROOT/specs/features" || true
    fi
}

# 打印可直接执行的 register-agent 修复命令。预览不够，必须带 --execute。
# 占位符 <registered-agent-id> 必须原样出现；%q 会把它写成 \<registered-agent-id\>。
