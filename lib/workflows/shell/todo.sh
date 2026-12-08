#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

resolve_claim_owner() {
    local goal_id="$1"
    local page_dir cursor="" page_index=0 meta next_cursor
    wf_run_dir todo-claim
    page_dir="$WF_RUN_DIR/agents"
    mkdir -p "$page_dir"

    while true; do
        page_index=$((page_index + 1))
        if (( page_index > 128 )); then
            echo -e "${RED}[-] [FAIL-CLOSED] Goal ${goal_id} 的 agent-directory 分页超过 128 页，已阻断租约申领。${NC}" >&2
            rm -rf "$page_dir"
            return 1
        fi
        local page_file="$page_dir/$(printf 'page-%03d.json' "$page_index")"
        local page_err="$page_dir/$(printf 'page-%03d.err' "$page_index")"
        if [[ -z "$cursor" ]]; then
            read_loopx_json agent-directory --format json agent-directory --goal-id "$goal_id" >"$page_file" 2>"$page_err" || true
        else
            read_loopx_json agent-directory --format json agent-directory --goal-id "$goal_id" --cursor "$cursor" >"$page_file" 2>"$page_err" || true
        fi
        meta="$(node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" agent-dir-page-meta "$page_file")"
        case "$meta" in
            END|GOAL_MISSING)
                break
                ;;
            BAD|"")
                echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Goal ${goal_id} 的已注册 Agent 身份，已阻断租约申领。${NC}" >&2
                # schema_version 漂移时 read_loopx_json 的升级诊断卡落在 page_err：原样透出，
                # 否则操作者无法区分「Goal 未注册」与「LoopX 契约漂移」。
                if [[ -s "$page_err" ]]; then
                    sed $'s/\033\\[[0-9;]*m//g' "$page_err" >&2 || true
                fi
                local goal_q
                printf -v goal_q '%q' "$goal_id"
                echo -e "${YELLOW}    修复: loopx ${REGISTRY_FLAG} --format json agent-directory --goal-id ${goal_q}${NC}" >&2
                rm -rf "$page_dir"
                return 1
                ;;
            NEXT\ *)
                next_cursor="${meta#NEXT }"
                if [[ -n "$next_cursor" && -f "$page_dir/seen" ]] && grep -Fxq -e "$next_cursor" "$page_dir/seen"; then
                    echo -e "${RED}[-] [FAIL-CLOSED] Goal ${goal_id} 的 agent-directory 游标重复，已停止翻页并阻断租约申领。${NC}" >&2
                    rm -rf "$page_dir"
                    return 1
                fi
                if [[ -z "$next_cursor" || "$next_cursor" == "$cursor" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] Goal ${goal_id} 的 agent-directory 游标没有前进，已阻断租约申领。${NC}" >&2
                    rm -rf "$page_dir"
                    return 1
                fi
                printf '%s\n' "$next_cursor" >> "$page_dir/seen"
                cursor="$next_cursor"
                ;;
            *)
                echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Goal ${goal_id} 的已注册 Agent 身份，已阻断租约申领。${NC}" >&2
                rm -rf "$page_dir"
                return 1
                ;;
        esac
    done

    node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" agent-dir-resolve "$page_dir"

    local verdict="" owner_id="" env_id="" known=""
    verdict="$(cat "$page_dir/verdict" 2>/dev/null || true)"
    owner_id="$(cat "$page_dir/owner" 2>/dev/null || true)"
    env_id="$(cat "$page_dir/env_id" 2>/dev/null || true)"
    if [[ -s "$page_dir/registered" ]]; then
        known="$(tr '\n' ' ' < "$page_dir/registered" | sed 's/[[:space:]]*$//')"
    fi
    rm -rf "$page_dir"

    case "$verdict" in
        OK)
            if [[ -z "$owner_id" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 无法解析 Goal ${goal_id} 的 Agent 身份，已阻断租约申领。${NC}" >&2
                return 1
            fi
            printf '%s\n' "$owner_id"
            return 0
            ;;
        MISSING)
            echo -e "${RED}[-] [FAIL-CLOSED] Goal ${goal_id} 尚未注册 Agent 身份，已阻断租约申领。${NC}" >&2
            print_register_agent_repair "$goal_id" "<registered-agent-id>"
            return 1
            ;;
        GOAL_MISSING)
            echo -e "${RED}[-] [FAIL-CLOSED] Goal ${goal_id} 不在 LoopX registry 中，无法解析已注册 Agent，已阻断租约申领。${NC}" >&2
            print_register_agent_repair "$goal_id" "<registered-agent-id>"
            return 1
            ;;
        AMBIGUOUS)
            echo -e "${RED}[-] [FAIL-CLOSED] Goal ${goal_id} 有多个已注册 Agent，未设置唯一的 LOOPX_AGENT_ID，已阻断租约申领。${NC}" >&2
            if [[ -n "$known" ]]; then
                echo -e "${YELLOW}    已注册: ${known}${NC}" >&2
            fi
            echo -e "${YELLOW}    修复: LOOPX_AGENT_ID=<registered-agent-id> loopx-flow todo claim <todo_id> --goal-id ${goal_id}${NC}" >&2
            return 1
            ;;
        UNREGISTERED)
            echo -e "${RED}[-] [FAIL-CLOSED] 当前 Agent 身份 ${env_id} 尚未在 Goal ${goal_id} 注册，已阻断租约申领。${NC}" >&2
            if [[ -n "$known" ]]; then
                echo -e "${YELLOW}    该 Goal 已注册: ${known}${NC}" >&2
                echo -e "${YELLOW}    若应使用已有身份: LOOPX_AGENT_ID=<registered-agent-id> loopx-flow todo claim <todo_id> --goal-id ${goal_id}${NC}" >&2
            fi
            print_register_agent_repair "$goal_id" "$env_id"
            return 1
            ;;
        *)
            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Goal ${goal_id} 的已注册 Agent 身份，已阻断租约申领。${NC}" >&2
            if [[ "$verdict" == "LOOKUP_FAILED" ]]; then
                echo -e "${YELLOW}    agent-directory 在翻页结束后仍少于 registered_agent_count，编排器不会把残页判成缺失或歧义。${NC}" >&2
            fi
            local goal_q
            printf -v goal_q '%q' "$goal_id"
            echo -e "${YELLOW}    修复: loopx ${REGISTRY_FLAG} --format json agent-directory --goal-id ${goal_q}${NC}" >&2
            return 1
            ;;
    esac
}

# 从显式参数或当前 feature 分支推导 LoopX Goal ID

cmd_todo() {
    local subaction="${1:-list}"
    shift || true

    if ! command -v loopx >/dev/null 2>&1; then
        echo -e "${RED}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法调度 LoopX 原生控制面命令。${NC}" >&2
        exit 1
    fi

    case "$subaction" in
        list)
            run_loopx todo list "$@"
            ;;
        claim|done)
            cmd_todo_lease "$subaction" "$@"
            ;;
        plan)
            cmd_todo_plan "$@"
            ;;
        sync)
            echo -e "${RED}[-] [FAIL-CLOSED] todo sync 已按 ADR-0030 决策 5 退役（delete-first）。${NC}" >&2
            echo -e "💡 为什么阻断？Story 机械注入已废除；Todo 必须在 Goal 上下文中动态规划并经原生 CLI 产生。${NC}" >&2
            echo -e "🛠️ 替代路径: 先执行 loopx-flow todo plan <feature> 获取规划检查点，再使用原生 loopx todo add --goal-id <gid> --role agent --task-domain code --task-repository <repo> --required-write-scope <glob> 创建受管 Todo。${NC}" >&2
            exit 2
            ;;
        *)
            run_loopx todo "$subaction" "$@"
            ;;
    esac
}

# ==============================================================================
# ADR-0030 / REQ-GOAL-PLANNING-1：只读规划检查点 `todo plan` 与双层写范围守卫
# 写范围校验在 lib/write-scope-guard.js；本段只做能力门、Gate1 校验与原生调用。
# ==============================================================================
todo_task_repository() {
    local url
    url="$(git -C "$PROJECT_ROOT" remote get-url origin 2>/dev/null || true)"
    [[ -n "$url" ]] || return 1
    node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" repo-from-remote "$url" 2>/dev/null
}

cmd_todo_plan() {
    local feature="" goal_id="" agent_id="" plan_text="" format_json="false"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --feature)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --feature 需要取值${NC}" >&2; exit 2; }
                feature="$2"; shift 2 ;;
            --goal-id)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --goal-id 需要取值${NC}" >&2; exit 2; }
                goal_id="$2"; shift 2 ;;
            --agent-id)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --agent-id 需要取值${NC}" >&2; exit 2; }
                agent_id="$2"; shift 2 ;;
            --text)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --text 需要取值${NC}" >&2; exit 2; }
                plan_text="$2"; shift 2 ;;
            --json)
                format_json="true"; shift ;;
            --*)
                echo -e "${RED}[-] [FAIL-CLOSED] todo plan 未知参数: $1${NC}" >&2; exit 2 ;;
            *)
                if [[ -z "$feature" ]]; then feature="$1"; shift
                else echo -e "${RED}[-] [FAIL-CLOSED] todo plan 只接受一个 <feature>，多余参数: $1${NC}" >&2; exit 2; fi ;;
        esac
    done

    local branch
    branch="$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
    if [[ -z "$feature" ]]; then
        feature="$(wf_feature_from_branch "$branch" || true)"
    fi
    if [[ -z "$feature" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] todo plan 无法解析 Feature 身份：请指定 <feature> 或检出 feature/<name>[/<slice>] 分支。${NC}" >&2
        exit 2
    fi

    local contract="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
    local stories="$PROJECT_ROOT/specs/features/$feature/03-stories.md"
    if [[ ! -f "$contract" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 未找到契约文件: $contract${NC}" >&2
        exit 1
    fi

    local spec_json="" spec_rc=0
    spec_json="$(node "$WORKFLOW_ROOT/lib/contract-spec.js" verify --contract "$contract" --stories "$stories" --json 2>/dev/null)" || spec_rc=$?
    local contract_goal_id=""
    contract_goal_id="$(printf '%s' "$spec_json" | node "$WORKFLOW_ROOT/lib/cli.js" json-get goal_id)"
    goal_id="${goal_id:-${contract_goal_id:-${feature}-goal}}"

    if ! require_loopx_capabilities todo; then
        echo -e "${RED}[-] [FAIL-CLOSED] todo plan 需要 todo.plan / todo.lease / todo.user_gate 能力；当前 LoopX CLI 不满足。${NC}" >&2
        exit 1
    fi

    # ADR-0030 决策 5：仅允许在 Gate1 已冻结且契约未篡改的前提下进入 Goal Planning 检查点。
    if ! "$WORKFLOW_ROOT/bin/loopx-flow" ${REGISTRY_ARGS[@]+"${REGISTRY_ARGS[@]}"} gate verify contract "$feature" >/dev/null; then
        echo -e "${RED}[-] [FAIL-CLOSED] todo plan 需要 Gate1 已冻结且指纹一致的契约；先执行: loopx-flow approve contract $feature${NC}" >&2
        exit 1
    fi

    if [[ -n "$agent_id" ]]; then
        agent_id="$(LOOPX_AGENT_ID="$agent_id" resolve_claim_owner "$goal_id")" || exit 1
    else
        agent_id="$(resolve_claim_owner "$goal_id")" || exit 1
    fi

    if [[ -z "$plan_text" ]]; then
        plan_text="Plan execution todos for feature ${feature} under frozen contract"
    fi

    local plan_out="" plan_rc=0
    plan_out="$(read_loopx_json todo.plan --format json todo plan --goal-id "$goal_id" --agent-id "$agent_id" --text "$plan_text")" || plan_rc=$?
    if [[ "$plan_rc" -ne 0 ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 原生 loopx todo plan 调用失败或返回契约不匹配（期望 schema_version=loopx_task_planning_v0）。${NC}" >&2
        printf '%s\n' "$plan_out" >&2
        exit 1
    fi

    local contract_sha="" repo_id=""
    contract_sha="$(shasum -a 256 "$contract" | awk '{print $1}')"
    repo_id="$(todo_task_repository || true)"

    PLAN_RAW="$plan_out" SPEC_RAW="$spec_json" FEATURE="$feature" GOAL_ID="$goal_id" AGENT_ID="$agent_id" \
        CONTRACT_SHA="$contract_sha" TASK_REPO="$repo_id" FORMAT_JSON="$format_json" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" todo-plan-render
}

todo_scope_info() {
    local goal_id="$1" todo_id="$2" list
    list="$(read_loopx_json todo.list --format json todo list --goal-id "$goal_id" --todo-id "$todo_id")" || return 1
    printf '%s' "$list" | node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" todo-scope-info "$todo_id"
}

todo_paths_since() {
    local from="$1" to="${2:-}"
    if [[ -n "$to" ]]; then
        git -C "$PROJECT_ROOT" diff --name-only "$from" "$to" -- 2>/dev/null || true
    else
        git -C "$PROJECT_ROOT" diff --name-only "$from" -- 2>/dev/null || true
        git -C "$PROJECT_ROOT" ls-files --others --exclude-standard 2>/dev/null || true
    fi
}

# 用法: write_scope_match_guard <scopes-csv> <paths-newline>
write_scope_match_guard() {
    local scopes="$1" paths="$2" out ok rc=0
    if [[ -z "$scopes" ]]; then
        echo -e "${YELLOW}[!] WARN Todo 未声明 required_write_scopes，无法核验写范围（已披露跳过）。${NC}" >&2
        return 0
    fi
    out="$(printf '%s\n' "$paths" | node "$WORKFLOW_ROOT/lib/write-scope-guard.js" match-scopes --scopes "$scopes")" || rc=$?
    ok="$(printf '%s' "$out" | node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" write-scope-verdict)"
    if [[ "$rc" -ne 0 || "$ok" != "true" ]]; then
        return 1
    fi
    return 0
}

todo_done_scope_guard() {
    local goal_id="$1" todo_id="$2" cache_path baseline scopes paths
    cache_path="$(todo_claim_cache_path "$goal_id" "$todo_id")" || return 0
    if [[ ! -f "$cache_path" ]]; then
        local missing_role
        missing_role="$(todo_scope_info "$goal_id" "$todo_id" 2>/dev/null | cut -d'|' -f1 || true)"
        if [[ "$missing_role" == "agent" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] agent Todo $todo_id 缺少 claim 凭证（无 baseline_head），无法核验单任务增量。${NC}" >&2
            echo -e "🛠️ 修复指令: 先 loopx-flow todo claim $todo_id --goal-id ${goal_id}（幂等）记录基线，再 done。${NC}" >&2
            return 1
        fi
        return 0
    fi
    baseline="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get baseline_head "$cache_path" 2>/dev/null || true)"
    if [[ -z "$baseline" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] claim 凭证缺少 baseline_head，无法核验单任务增量。${NC}" >&2
        echo -e "🛠️ 修复指令: 重跑 loopx-flow todo claim $todo_id --goal-id ${goal_id}（幂等）记录基线后再 done。${NC}" >&2
        return 1
    fi
    local scope_info role
    scope_info="$(todo_scope_info "$goal_id" "$todo_id")" || {
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Todo $todo_id 的投影（role/required_write_scopes）。${NC}" >&2
        return 1
    }
    role="${scope_info%%|*}"
    scopes="${scope_info#*|}"
    if [[ "$role" != "agent" ]]; then
        echo -e "${BLUE}[i] Todo $todo_id 为 $role 角色（无写范围语义），跳过单任务写范围守卫。${NC}" >&2
        return 0
    fi
    if [[ -z "$scopes" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] agent Todo $todo_id 未声明 required_write_scopes，无法核验单任务增量（不得 fail-open）。${NC}" >&2
        echo -e "🛠️ 修复指令: 先执行 loopx-flow todo plan <feature> 规划，再用原生 loopx todo add --required-write-scope <glob> 创建带写范围的 Todo（或补齐写范围后重试）。${NC}" >&2
        return 1
    fi
    paths="$(todo_paths_since "$baseline")"
    write_scope_match_guard "$scopes" "$paths"
}

todo_check_scope_guard() {
    local feature="$1" base_ref="$2" slice_scopes="${3:-}" contract merge_base paths verdict rc=0
    contract="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
    [[ -f "$contract" ]] || return 0
    merge_base="$(git -C "$PROJECT_ROOT" merge-base "$base_ref" HEAD 2>/dev/null || true)"
    if [[ -z "$merge_base" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法计算 $base_ref 与 HEAD 的 merge-base。${NC}" >&2
        return 1
    fi
    paths="$(git -C "$PROJECT_ROOT" diff --name-only "$merge_base" HEAD -- 2>/dev/null || true)"
    local -a guard_args=(check-branch --feature "$feature" --contract "$contract" --repo "$PROJECT_ROOT")
    [[ -n "$slice_scopes" ]] && guard_args+=(--slice-scopes "$slice_scopes")
    verdict="$(printf '%s\n' "$paths" | node "$WORKFLOW_ROOT/lib/write-scope-guard.js" "${guard_args[@]}")" || rc=$?
    local status_line
    status_line="$(printf '%s' "$verdict" | node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" check-scope-verdict)"
    if [[ "$rc" -ne 0 || "$status_line" == "FAIL" ]]; then
        return 1
    fi
    if [[ "$status_line" == PASS\|* ]]; then
        local src="${status_line#PASS|}"
        if [[ "$src" == "contract_allowed_write_scope" ]]; then
            echo -e "${GREEN}[✓] 写范围核验通过（Slice Scope ⊆ Contract Allowed Write Scope ∪ 胶囊/Proof/ADR 白名单）${NC}"
        else
            echo -e "${GREEN}[✓] 写范围核验通过（历史 Story 执行表兼容 ∪ 胶囊/Proof/ADR 白名单）${NC}"
        fi
    fi
    return 0
}

# 受管 Todo 认领/完成：只调用 LoopX 高层 `todo claim` / `todo complete`，
# 底层 task-lease acquire/release/renew 一律不碰（ADR-0015 delete-first）。
todo_claim_cache_path() {
    local goal_id="$1" todo_id="$2"
    if [[ -z "$goal_id" || -z "$todo_id" ]]; then
        return 1
    fi
    case "$goal_id" in
        .|..|*/*|*$'\n'*|*$'\r'*) return 1 ;;
    esac
    case "$todo_id" in
        .|..|*/*|*$'\n'*|*$'\r'*) return 1 ;;
    esac
    printf '%s/claims/%s--%s.json' "$LOOPX_TMP_DIR" "$goal_id" "$todo_id"
}

canonical_registry_path() {
    node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" canonical-path "$LOOPX_REGISTRY_PATH"
}

write_todo_claim_cache() {
    local cache_path="$1" op="$2" goal_id="$3" todo_id="$4" owner="$5" registry_path="$6" mode="$7"
    local baseline_head
    baseline_head="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get baseline_head "$cache_path" 2>/dev/null || true)"
    [[ -n "$baseline_head" ]] || baseline_head="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || true)"
    mkdir -p "$(dirname "$cache_path")"
    CLAIM_CACHE_PATH="$cache_path" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" claim-cache-write "$op" "$goal_id" "$todo_id" "$owner" "$registry_path" "$mode" "$baseline_head"
}

read_todo_claim_cache() {
    local cache_path="$1" goal_id="$2" todo_id="$3" owner="$4" registry_path="$5" expected_mode="$6"
    CLAIM_CACHE_PATH="$cache_path" CACHE_GOAL_ID="$goal_id" CACHE_TODO_ID="$todo_id" \
        CACHE_AGENT_ID="$owner" CACHE_REGISTRY_PATH="$registry_path" CACHE_HANDOFF_MODE="$expected_mode" \
        node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" claim-cache-read
}

parse_todo_claim_result() {
    CLAIM_RAW="$1" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" parse-claim
}

parse_todo_complete_result() {
    COMPLETE_RAW="$1" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" parse-complete
}

parse_todo_observation() {
    INSPECT_RAW="$1" TODO_RAW="$2" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" parse-observation
}

emit_todo_q1_failure() {
    local code="$1" action="$2" reason="$3" next_step="$4" inspect_raw="$5" todo_raw="$6" goal_id="$7" todo_id="$8" owner="$9"
    Q1_CODE="$code" Q1_ACTION="$action" Q1_REASON="$reason" Q1_NEXT="$next_step" \
        Q1_GOAL_ID="$goal_id" Q1_TODO_ID="$todo_id" Q1_OWNER="$owner" \
        INSPECT_RAW="$inspect_raw" TODO_RAW="$todo_raw" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" emit-q1-failure
}

cmd_todo_lease() {
    local mode="$1"
    shift

    # 能力前置门：todo.lease / todo.user_gate（BLOCK）缺失或探测 UNKNOWN → 直接非 0。
    require_loopx_capabilities todo || {
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX 能力探针未通过（受管 todo 签名），todo $mode 已阻断。${NC}" >&2
        exit 1
    }

    local todo_id="" goal_id="" agent_id="" claim_operation_id="" evidence=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --goal-id)
                if [[ $# -lt 2 ]]; then
                    echo -e "${RED}[-] 错误: --goal-id 需要一个值。${NC}" >&2
                    exit 1
                fi
                goal_id="$2"; shift 2 ;;
            --owner|--agent-id)
                if [[ $# -lt 2 ]]; then
                    echo -e "${RED}[-] 错误: $1 需要一个值。${NC}" >&2
                    exit 1
                fi
                agent_id="$2"; shift 2 ;;
            --claim-operation-id)
                if [[ $# -lt 2 || -z "${2:-}" ]]; then
                    echo -e "${RED}[-] 错误: --claim-operation-id 需要一个非空值。${NC}" >&2
                    exit 1
                fi
                claim_operation_id="$2"; shift 2 ;;
            --evidence)
                if [[ $# -lt 2 ]]; then
                    echo -e "${RED}[-] 错误: --evidence 需要一个值。${NC}" >&2
                    exit 1
                fi
                evidence="$2"; shift 2 ;;
            --idempotency-key|--idempotency-key=*)
                echo -e "${RED}[-] [FAIL-CLOSED] --idempotency-key 已随 ADR-0015 退役；请使用受管 todo claim/complete。${NC}" >&2
                exit 1 ;;
            *)
                if [[ -z "$todo_id" ]]; then todo_id="$1"; fi; shift ;;
        esac
    done

    if [[ -z "$todo_id" ]]; then
        echo -e "${RED}[-] 错误: 请指定 Todo ID，例如: loopx-flow todo claim todo_ab12cd34ef56${NC}" >&2
        exit 1
    fi

    if [[ -z "$goal_id" ]]; then
        goal_id="$(resolve_goal_id)" || {
            echo -e "${RED}[-] [FAIL-CLOSED] 无法推导 Goal ID: 当前分支非 feature/* 且未显式传入 --goal-id。${NC}" >&2
            exit 1
        }
    fi

    if [[ "$mode" == "claim" ]]; then
        echo -e "${BLUE}==> [受管 Todo] 正在认领: $todo_id @ $goal_id ...${NC}"
        local owner="" claim_out="" claim_rc=0 claim_meta
        if [[ -n "$agent_id" ]]; then
            owner="$(LOOPX_AGENT_ID="$agent_id" resolve_claim_owner "$goal_id")" || exit 1
        else
            owner="$(resolve_claim_owner "$goal_id")" || exit 1
        fi
        # 统一 JSON wrapper：第 2 层 schema_version 白名单在这里唯一执行（未知版本输出升级差异诊断卡）。
        claim_out="$(read_loopx_json todo.claim --format json todo claim --goal-id "$goal_id" --todo-id "$todo_id" --agent-id "$owner" --claimed-by "$owner")" || claim_rc=$?
        if [[ "$claim_rc" -ne 0 ]]; then
            printf '%s\n' "$claim_out" >&2
            echo -e "${RED}[-] [FAIL-CLOSED] 受管 Todo 认领失败: LoopX 拒绝了 todo claim（或载荷 schema_version 不在白名单），操作已阻断。${NC}" >&2
            exit 1
        fi
        claim_meta="$(parse_todo_claim_result "$claim_out")"
        if [[ "$claim_meta" != ok$'\t'* ]]; then
            printf '%s\n' "$claim_out" >&2
            echo -e "${RED}[-] [FAIL-CLOSED] ${claim_meta#bad$'\t'}${NC}" >&2
            exit 1
        fi
        local claim_op claim_mode cache_path registry_path
        IFS=$'\t' read -r _ claim_op claim_mode <<< "$claim_meta"
        if ! cache_path="$(todo_claim_cache_path "$goal_id" "$todo_id")"; then
            echo -e "${RED}[-] [FAIL-CLOSED] Goal/Todo ID 含路径分隔符，拒绝写入 claim 凭证缓存。${NC}" >&2
            exit 1
        fi
        registry_path="$(canonical_registry_path)"
        if ! write_todo_claim_cache "$cache_path" "$claim_op" "$goal_id" "$todo_id" "$owner" "$registry_path" "$claim_mode"; then
            echo -e "${RED}[-] [FAIL-CLOSED] claim_operation_id 凭证缓存写入失败，拒绝放行。${NC}" >&2
            exit 1
        fi
        printf '%s\n' "$claim_out"
        echo -e "${GREEN}[✓] 受管 Todo 已认领 (CLAIMED): $todo_id (handoff_mode=$claim_mode)${NC}"
        return 0
    fi

    # mode == done
    if [[ -z "$agent_id" ]]; then
        agent_id="$(resolve_claim_owner "$goal_id")" || exit 1
    fi

    local registry_path="" cache_path="" cache_meta="" cache_status="" cache_op="" cache_reason=""
    registry_path="$(canonical_registry_path)"
    if ! cache_path="$(todo_claim_cache_path "$goal_id" "$todo_id")"; then
        echo -e "${RED}[-] [FAIL-CLOSED] Goal/Todo ID 含路径分隔符，无法定位 claim 凭证缓存。${NC}" >&2
        exit 1
    fi

    local inspect_out="" inspect_rc=0 todo_out="" todo_rc=0 observation=""
    inspect_out="$(read_loopx_json task-lease.inspect --format json task-lease inspect --goal-id "$goal_id" --todo-id "$todo_id" 2>&1)" || inspect_rc=$?
    if [[ "$inspect_rc" -ne 0 ]]; then
        printf '%s\n' "$inspect_out" >&2
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Todo ${todo_id} 的租约状态，拒绝变更 Todo 状态。${NC}" >&2
        exit 1
    fi
    todo_out="$(read_loopx_json todo.list --format json todo list --goal-id "$goal_id" --todo-id "$todo_id" 2>&1)" || todo_rc=$?
    if [[ "$todo_rc" -ne 0 ]]; then
        printf '%s\n' "$todo_out" >&2
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Todo ${todo_id} 的当前状态，拒绝变更。${NC}" >&2
        exit 1
    fi
    observation="$(parse_todo_observation "$inspect_out" "$todo_out")"
    if [[ "$observation" != "ok|"* ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] ${observation#bad$'\t'}${NC}" >&2
        exit 1
    fi
    local current_mode inspect_active lease_status lease_owner lease_expires todo_status todo_claimed todo_done
    IFS="|" read -r _ current_mode inspect_active lease_status lease_owner lease_expires todo_status todo_claimed todo_done <<< "$observation"

    local claim_op="" claim_source=""
    if [[ -n "$claim_operation_id" ]]; then
        claim_op="$claim_operation_id"
        claim_source="explicit"
    else
        cache_meta="$(read_todo_claim_cache "$cache_path" "$goal_id" "$todo_id" "$agent_id" "$registry_path" "$current_mode")"
        cache_status="${cache_meta%%$'\t'*}"
        if [[ "$cache_status" == "ok" ]]; then
            claim_op="${cache_meta#ok$'\t'}"
            claim_source="cache"
        else
            cache_reason="${cache_meta#*$'\t'}"
        fi
    fi

    if [[ -z "$claim_op" ]]; then
        local same_owner="false" q1_code="claim_receipt_unavailable" q1_action="claim_task"
        local q1_reason="无法确认有效且同 Owner 的 claim receipt；不得静默重新 claim。" q1_next=""
        local expired="0"
        if [[ -n "$lease_expires" ]]; then
            expired="$(EXPIRES_AT="$lease_expires" node "$WORKFLOW_ROOT/lib/workflows/todo-helpers.js" is-expired)"
        fi
        if [[ "$current_mode" == "soft_claim" ]]; then
            if [[ "$todo_status" == "deferred" ]]; then
                q1_code="todo_not_open"
                q1_action="reopen_todo"
                q1_reason="Todo 处于 deferred 挂起态；LoopX 拒绝直接认领或完成。"
                q1_next="先由 Owner 执行: loopx todo update --status open --clear-resume-when --goal-id ${goal_id} --todo-id ${todo_id}，再显式重跑: loopx-flow todo claim ${todo_id} --goal-id ${goal_id}"
            elif [[ "$todo_status" == "open" && "$todo_claimed" == "$agent_id" ]]; then
                same_owner="true"
            elif [[ -n "$todo_claimed" && "$todo_claimed" != "$agent_id" ]]; then
                q1_code="owner_conflicts_with_claim"
                q1_action="reconcile_lease_owner"
                q1_reason="Todo 当前由 ${todo_claimed} 持有，与本次操作身份 ${agent_id} 不一致。"
                q1_next="核对所有权后显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
            else
                q1_reason="Todo 当前未处于 ${agent_id} 的活跃认领态 (status=${todo_status:-unknown}, claimed_by=${todo_claimed:-none})。"
                q1_next="核对现状后显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
            fi
        elif [[ "$current_mode" == "hard_lease" ]]; then
            if [[ "$lease_status" == "released" ]]; then
                q1_code="lease_released"
                q1_reason="Todo 租约已释放 (released)；不得静默重新 claim。"
                q1_next="核对现状后显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
            elif [[ "$expired" == "1" ]]; then
                q1_code="lease_expired"
                q1_reason="Todo 租约已过期 (lease_state=expired)；不得静默重新 claim。"
                q1_next="核对现状后显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
            elif [[ -n "$lease_owner" && "$lease_owner" != "$agent_id" ]]; then
                q1_code="owner_conflicts_with_claim"
                q1_action="reconcile_lease_owner"
                q1_reason="Todo 租约由 ${lease_owner} 持有，与本次操作身份 ${agent_id} 不一致。"
                q1_next="先核对并 reconcile 所有权，再显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
            elif [[ "$inspect_active" == "true" && "$lease_status" == "active" && "$lease_owner" == "$agent_id" ]]; then
                same_owner="true"
            elif [[ "$todo_status" == "deferred" ]]; then
                q1_code="todo_not_open"
                q1_action="reopen_todo"
                q1_reason="Todo 处于 deferred 挂起态；LoopX 拒绝直接认领或完成。"
                q1_next="先由 Owner 执行: loopx todo update --status open --clear-resume-when --goal-id ${goal_id} --todo-id ${todo_id}，再显式重跑: loopx-flow todo claim ${todo_id} --goal-id ${goal_id}"
            else
                q1_reason="无法确认有效且同 Owner 的活动租约 (active=${inspect_active}, lease_status=${lease_status:-none}, owner=${lease_owner:-none})。"
                q1_next="核对现状后显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
            fi
        else
            q1_reason="当前 handoff_mode 不是 hard_lease/soft_claim (${current_mode:-unknown})，无法复用 claim receipt。"
            q1_next="核对 Goal handoff_mode 后显式重跑: loopx-flow todo claim $todo_id --goal-id $goal_id"
        fi

        if [[ "$same_owner" != "true" ]]; then
            echo -e "${YELLOW}[i] ${cache_reason:-凭证缓存不可用}；已按 Q1 分流 B 停机，不静默重新 claim。${NC}" >&2
            emit_todo_q1_failure "$q1_code" "$q1_action" "$q1_reason" "$q1_next" "$inspect_out" "$todo_out" "$goal_id" "$todo_id" "$agent_id"
            echo -e "${RED}[-] [FAIL-CLOSED] ${q1_reason}${NC}" >&2
            echo -e "${YELLOW}    LoopX recovery: action=${q1_action}${NC}" >&2
            echo -e "${YELLOW}    恢复指引: ${q1_next}${NC}" >&2
            exit 1
        fi

        echo -e "${YELLOW}[i] ${cache_reason:-凭证缓存不可用}；租约有效且同 Owner，按 Q1 分流 A 自动补领 receipt。${NC}" >&2
        local reclaim_out="" reclaim_rc=0 reclaim_meta reclaim_op reclaim_mode
        reclaim_out="$(read_loopx_json todo.claim --format json todo claim --goal-id "$goal_id" --todo-id "$todo_id" --agent-id "$agent_id" --claimed-by "$agent_id")" || reclaim_rc=$?
        if [[ "$reclaim_rc" -ne 0 ]]; then
            printf '%s\n' "$reclaim_out" >&2
            echo -e "${RED}[-] [FAIL-CLOSED] Q1 分流 A 自动补领失败: LoopX 拒绝了 todo claim（或载荷 schema_version 不在白名单）。${NC}" >&2
            exit 1
        fi
        reclaim_meta="$(parse_todo_claim_result "$reclaim_out")"
        if [[ "$reclaim_meta" != ok$'\t'* ]]; then
            printf '%s\n' "$reclaim_out" >&2
            echo -e "${RED}[-] [FAIL-CLOSED] ${reclaim_meta#bad$'\t'}${NC}" >&2
            exit 1
        fi
        IFS=$'\t' read -r _ reclaim_op reclaim_mode <<< "$reclaim_meta"
        if ! write_todo_claim_cache "$cache_path" "$reclaim_op" "$goal_id" "$todo_id" "$agent_id" "$registry_path" "$reclaim_mode"; then
            echo -e "${RED}[-] [FAIL-CLOSED] 自动补领后的凭证缓存写入失败，拒绝放行。${NC}" >&2
            exit 1
        fi
        claim_op="$reclaim_op"
        claim_source="reclaimed"
    fi

    if ! todo_done_scope_guard "$goal_id" "$todo_id"; then
        echo -e "${RED}[-] [FAIL-CLOSED] 单任务增量越出 required_write_scopes；Todo 保持未完成（ADR-0016 决策 9）。${NC}" >&2
        exit 1
    fi

    echo -e "${BLUE}==> [受管 Todo] 正在完成: $todo_id @ $goal_id (owner=$agent_id, claim=$claim_source)...${NC}"
    local complete_out="" complete_rc=0 complete_meta
    local -a complete_args=(--format json todo complete --goal-id "$goal_id" --todo-id "$todo_id" --agent-id "$agent_id" --claim-operation-id "$claim_op")
    [[ -n "$evidence" ]] && complete_args+=(--evidence "$evidence")
    complete_out="$(read_loopx_json todo.complete "${complete_args[@]}")" || complete_rc=$?
    if [[ "$complete_rc" -ne 0 ]]; then
        printf '%s\n' "$complete_out" >&2
        echo -e "${RED}[-] [FAIL-CLOSED] Todo 完成回写失败: ${todo_id}；LoopX 拒绝语义为唯一权威，未自动重新 claim。${NC}" >&2
        exit 1
    fi
    complete_meta="$(parse_todo_complete_result "$complete_out")"
    if [[ "$complete_meta" != "ok" ]]; then
        printf '%s\n' "$complete_out" >&2
        echo -e "${RED}[-] [FAIL-CLOSED] ${complete_meta#bad$'\t'}${NC}" >&2
        exit 1
    fi
    rm -f -- "$cache_path" 2>/dev/null || true
    printf '%s\n' "$complete_out"
    echo -e "${GREEN}[✓] Todo 已完成且受管租约已原子释放 (DONE): $todo_id${NC}"
}

# 命令路由
