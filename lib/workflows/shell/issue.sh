#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

cmd_issue() {
    local issue_id="${1:-}"
    shift || true

    if [[ "$issue_id" == "-h" || "$issue_id" == "--help" ]]; then
        usage
        exit 0
    fi
    if [[ -z "$issue_id" ]]; then
        echo -e "${RED}[-] 错误: 请指定 Issue 编号，例如: loopx-flow issue 123${NC}" >&2
        exit 1
    fi

    if ! command -v loopx >/dev/null 2>&1; then
        echo -e "${RED}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 LoopX 原生缺陷可行性裁决。${NC}" >&2
        exit 1
    fi
    if ! command -v gh >/dev/null 2>&1; then
        echo -e "${RED}[-] 错误: 未安装 gh CLI，无法提取 Issue 真实元数据。${NC}" >&2
        exit 1
    fi

    # 能力前置门：issue-fix.feasibility（BLOCK）缺失或探测 UNKNOWN → 直接非 0，不降级为静默成功。
    require_loopx_capabilities issue || {
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX 能力探针未通过（issue-fix.feasibility），issue 命令已阻断。${NC}" >&2
        exit 1
    }

    # 解析 Agent 观察量与 Issue 修复管线参数
    local repro="missing" scope="uncertain" goal_id="" project_root="$PROJECT_ROOT"
    local goal_project_root="$GOAL_PROJECT_ROOT"
    local impact="" base_branch="main" issue_branch="" execute="false" init_goal="false"
    local repro_label="" validation_label="" comment_value="none" context_json=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --reproduction)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --reproduction 需要取值${NC}" >&2; exit 1; }
                repro="$2"; shift 2 ;;
            --reproduction-label)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --reproduction-label 需要取值${NC}" >&2; exit 1; }
                repro_label="$2"; shift 2 ;;
            --validation-label)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --validation-label 需要取值${NC}" >&2; exit 1; }
                validation_label="$2"; shift 2 ;;
            --comment-value)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --comment-value 需要取值${NC}" >&2; exit 1; }
                comment_value="$2"; shift 2 ;;
            --repository-context-json)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --repository-context-json 需要文件路径或 '-'${NC}" >&2; exit 1; }
                context_json="$2"; shift 2 ;;
            --scope)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --scope 需要取值${NC}" >&2; exit 1; }
                scope="$2"; shift 2 ;;
            --goal-id)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --goal-id 需要取值${NC}" >&2; exit 1; }
                goal_id="$2"; shift 2 ;;
            --project)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --project 需要取值${NC}" >&2; exit 1; }
                project_root="$2"; goal_project_root="$2"; shift 2 ;;
            --impact)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --impact 需要取值 R0|R1|R2${NC}" >&2; exit 1; }
                impact="$2"; shift 2 ;;
            --base-branch)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --base-branch 需要取值${NC}" >&2; exit 1; }
                base_branch="$2"; shift 2 ;;
            --issue-branch)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --issue-branch 需要取值${NC}" >&2; exit 1; }
                issue_branch="$2"; shift 2 ;;
            --execute)
                execute="true"; shift ;;
            --init-goal)
                init_goal="true"; shift ;;
            -h|--help)
                usage; exit 0 ;;
            *)
                echo -e "${RED}[-] 错误: 未知参数 $1${NC}" >&2
                exit 1 ;;
        esac
    done

    if [[ -z "$issue_branch" ]]; then
        issue_branch="fix/issue-$issue_id"
    fi
    if [[ -n "$impact" && ! "$impact" =~ ^R[012]$ ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 非法影响分级 --impact ${impact}（只接受 R0|R1|R2）${NC}" >&2
        exit 1
    fi

    echo -e "${BLUE}==> 正在提取 GitHub Issue #$issue_id 真实元数据...${NC}"
    local issue_json repo_label
    issue_json="$(gh issue view "$issue_id" --json number,title,state,body,labels 2>/dev/null || echo '{}')"
    repo_label="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || echo '')"

    if [[ -z "$issue_json" || "$issue_json" == "{}" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Issue #$issue_id 元数据（gh issue view 失败）。${NC}" >&2
        exit 1
    fi

    local issue_title issue_impact_raw
    issue_title="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get title <<< "$issue_json")"
    # 影响分级：优先读机器标记 loopx-impact，其次读正文的 Impact: 行；缺省 R1，非法值非 0。
    issue_impact_raw="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get body <<< "$issue_json" | issue_impact_from_body)"

    if [[ "$issue_impact_raw" == INVALID:* ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] Issue #$issue_id 的影响分级非法: ${issue_impact_raw#INVALID:}（只接受 R0|R1|R2）。${NC}" >&2
        exit 1
    fi
    if [[ -n "$impact" && -n "$issue_impact_raw" && "$impact" != "$issue_impact_raw" ]]; then
        # 与 pr create --issue 对齐：上调可以，下调会让 R2 的 rollback/ADR 义务消失。
        local issue_declared_rank="" cli_impact_rank=""
        case "$issue_impact_raw" in R0) issue_declared_rank=0 ;; R1) issue_declared_rank=1 ;; R2) issue_declared_rank=2 ;; esac
        case "$impact" in R0) cli_impact_rank=0 ;; R1) cli_impact_rank=1 ;; R2) cli_impact_rank=2 ;; esac
        if [[ -n "$issue_declared_rank" && -n "$cli_impact_rank" && "$cli_impact_rank" -lt "$issue_declared_rank" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] --impact $impact 低于 Issue #$issue_id 声明的 ${issue_impact_raw}：不能降级。${NC}" >&2
            echo -e "    💡 若确实需要下调，先修正 Issue 正文的分级（ADR-0023：Issue 是分级的事实来源）。${NC}" >&2
            exit 1
        fi
        echo -e "    ${YELLOW}[WARN] CLI --impact $impact 上调覆盖 Issue body 的 $issue_impact_raw${NC}"
    fi
    if [[ -z "$impact" ]]; then
        impact="${issue_impact_raw:-R1}"
    fi
    # ADR-0023：R0 是纯文档/隔离配置，0 Goal、不建分支；impact 在这里是约束而非建议。
    if [[ "$impact" == "R0" && ( "$init_goal" == "true" || "$execute" == "true" ) ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] impact:R0 不建 Goal、不跑 check（ADR-0023）；但仍需在 fix/issue-${issue_id} 分支上开 PR 并标记 loopx-impact 走 Gate2（禁止直推 main），因此不接受 --init-goal/--execute。${NC}" >&2
        exit 1
    fi

    echo -e "    Issue 标题: ${BOLD}${issue_title:-<unknown>}${NC} | Repo: ${BOLD}${repo_label:-unknown}${NC}"
    # feasibility 的枚举与互斥约束来自 LoopX 2.3.0 --help：越界值在本地先 fail-closed，
    # 且 confirmed/planned 必须带 compact public-safe 的 reproduction-label。
    if [[ ! "$repro" =~ ^(confirmed|planned|missing|blocked)$ ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 非法 --reproduction ${repro}（只接受 confirmed|planned|missing|blocked）${NC}" >&2
        exit 1
    fi
    if [[ ! "$scope" =~ ^(bounded|uncertain|oversized)$ ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 非法 --scope ${scope}（只接受 bounded|uncertain|oversized）${NC}" >&2
        exit 1
    fi
    if [[ ! "$comment_value" =~ ^(none|clarification|diagnosis)$ ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 非法 --comment-value ${comment_value}（只接受 none|clarification|diagnosis）${NC}" >&2
        exit 1
    fi
    if [[ -n "$context_json" && "$context_json" != "-" && ! -f "$context_json" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] --repository-context-json 指向的文件不存在: ${context_json}${NC}" >&2
        exit 1
    fi
    if [[ -z "$repro_label" && ( "$repro" == "confirmed" || "$repro" == "planned" ) ]]; then
        repro_label="issue-${issue_id}-repro"
        echo -e "    ${YELLOW}[i] 未提供 --reproduction-label，使用公开安全的默认标签: ${repro_label}${NC}"
    fi
    # fix_pr 的第二个必要条件：LoopX 要求具名验证面（validation_label）。
    if [[ -z "$validation_label" ]]; then
        validation_label="npm-run-test"
        echo -e "    ${YELLOW}[i] 未提供 --validation-label，使用默认验证面标签: ${validation_label}${NC}"
    fi

    echo -e "    影响分级: ${BOLD}impact:$impact${NC} | 观察量: reproduction=$repro | scope=$scope"
    echo -e "${BLUE}==> 调用 LoopX issue-fix feasibility 执行因果路由裁决...${NC}"

    local -a feasibility_args=(issue-fix feasibility \
        --repo "$repo_label" \
        --issue-ref "$issue_id" \
        --reproduction-status "$repro" \
        --scope-class "$scope" \
        --format json)
    if [[ -n "$repro_label" ]]; then feasibility_args+=(--reproduction-label "$repro_label"); fi
    if [[ -n "$validation_label" ]]; then feasibility_args+=(--validation-label "$validation_label"); fi
    if [[ "$comment_value" != "none" ]]; then feasibility_args+=(--comment-value "$comment_value"); fi
    if [[ -n "$context_json" ]]; then feasibility_args+=(--repository-context-json "$context_json"); fi

    local feasibility_json
    if ! feasibility_json="$(run_loopx "${feasibility_args[@]}")"; then
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX 缺陷可行性裁决失败: Issue #$issue_id 无法获取因果路由，操作已阻断。${NC}" >&2
        exit 1
    fi

    local route reason_codes
    # 路由事实在 decision.route（LoopX issue-fix schema），不在顶层 route（ADR-0012 决策 7）
    route="$(node "$WORKFLOW_ROOT/lib/cli.js" issue-feasibility-info route <<< "$feasibility_json")"
    # LoopX 2.3.0 feasibility schema 只提供 decision.reason_codes[]（没有 rationale）。
    reason_codes="$(node "$WORKFLOW_ROOT/lib/cli.js" issue-feasibility-info codes <<< "$feasibility_json")"

    if [[ -z "$route" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX issue-fix feasibility 未输出 decision.route (fix_pr|comment_only|triage_only)，操作已阻断。${NC}" >&2
        exit 1
    fi

    echo -e "    ${GREEN}[✓] LoopX 因果路由裁决: ${BOLD}$route${NC}${GREEN}${reason_codes:+ ($reason_codes)}${NC}"
    case "$route" in
        fix_pr)
            # 工作区守卫必须覆盖所有写路径，并排在首次写入之前：--init-goal 会 bootstrap +
            # configure-goal 写 Goal 状态，--execute 还会建分支并写 domain state。任何写入之前
            # 先证明工作区干净（Review 23：此前 --init-goal 先写、脏树守卫后跑）。
            if [[ "$execute" == "true" || "$init_goal" == "true" ]]; then
                local dirty
                if ! dirty="$(git -C "$project_root" status --porcelain -- . ':(exclude).loopx' 2>/dev/null)"; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 无法读取工作区状态（git status 失败），不能证明工作区干净，任何 LoopX 写入已阻断。${NC}" >&2
                    exit 1
                fi
                if [[ -n "$dirty" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --init-goal/--execute 要求工作区干净：请先提交或暂存改动。${NC}" >&2
                    printf '%s\n' "$dirty" >&2
                    exit 1
                fi
            fi
            if [[ "$init_goal" == "true" ]]; then
                [[ -n "$goal_id" ]] || goal_id="issue-$issue_id-goal"
                issue_ensure_goal "$goal_id" "$issue_title" "$goal_project_root" || exit 1
            fi
            if [[ "$execute" == "true" && -z "$goal_id" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] --execute 需要 --goal-id <gid> 或 --init-goal：Issue 修复必须绑定每 Issue Goal。${NC}" >&2
                echo -e "    💡 修复: loopx-flow issue $issue_id --init-goal  或  loopx-flow issue $issue_id --goal-id issue-$issue_id-goal --execute" >&2
                exit 1
            fi
            # 显式 --goal-id 也必须已登记且启用 change-quality：否则问题要推迟到 check 才暴露，
            # 而 --execute 已经建了分支、写了 domain state（Review 21）。
            if [[ "$execute" == "true" && "$init_goal" != "true" ]]; then
                if ! issue_goal_registered "$goal_id" "$goal_project_root"; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --execute 绑定的 Goal '$goal_id' 尚未登记。${NC}" >&2
                    echo -e "    💡 修复: loopx-flow issue $issue_id --init-goal（bootstrap + configure-goal），或先 loopx bootstrap --project \"$goal_project_root\" --goal-id $goal_id${NC}" >&2
                    exit 1
                fi
                if ! preflight_change_quality_qualification "$goal_id" issue; then
                    exit 1
                fi
            fi

            local matrix_json wp_status crb_status
            matrix_json="$(probe_loopx_capabilities --scope issue --format json 2>/dev/null || true)"
            wp_status="$(capability_status_of issue-fix.workflow-plan "$matrix_json")"
            crb_status="$(capability_status_of issue-fix.caller-repo-branch "$matrix_json")"

            if [[ "$execute" == "true" && "$crb_status" != "PASS" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] --execute 需要 LoopX issue-fix caller-repo-branch 能力（当前: ${crb_status:-UNKNOWN}）。${NC}" >&2
                exit 1
            fi

            if [[ "$wp_status" == "PASS" || "$execute" == "true" ]]; then
                local -a plan_args=(issue-fix workflow-plan \
                    --repo "$repo_label" \
                    --issue-ref "$issue_id" \
                    --repo-path "$project_root" \
                    --base-branch "$base_branch" \
                    --issue-branch "$issue_branch" \
                    --format json)
                if [[ -n "$goal_id" ]]; then
                    plan_args+=(--goal-id "$goal_id" --project "$project_root")
                fi
                if [[ -n "$validation_label" ]]; then
                    plan_args+=(--validation-label "$validation_label")
                fi
                if [[ -n "$context_json" ]]; then
                    plan_args+=(--repository-context-json "$context_json")
                fi
                if [[ "$execute" != "true" ]]; then
                    plan_args+=(--no-write-domain-state)
                fi
                local plan_json
                if ! plan_json="$(run_loopx "${plan_args[@]}")"; then
                    echo -e "${RED}[-] [FAIL-CLOSED] LoopX issue-fix workflow-plan 失败，操作已阻断。${NC}" >&2
                    exit 1
                fi
                echo -e "    ${GREEN}[✓] workflow-plan 已生成（todo_writeback_preview 仅为规划建议，不等于已写入 Todo）${NC}"
                node "$WORKFLOW_ROOT/lib/cli.js" issue-workflow-plan-print <<< "$plan_json"
            else
                echo -e "    ${YELLOW}[WARN] 当前 loopx 缺少 issue-fix workflow-plan（${wp_status:-UNKNOWN}）；dry-run 跳过计划生成。${NC}"
            fi

            if [[ "$execute" == "true" ]]; then
                if [[ -z "$repo_label" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --execute 需要可解析的 GitHub 仓库标识（gh repo view 失败）。${NC}" >&2
                    exit 1
                fi
                local branch_json
                if ! branch_json="$(run_loopx issue-fix caller-repo-branch \
                    --repo-path "$project_root" \
                    --repo "$repo_label" \
                    --issue-ref "$issue_id" \
                    --base-branch "$base_branch" \
                    --issue-branch "$issue_branch" \
                    --validation-command "npm run test" \
                    --execute \
                    --format json)"; then
                    echo -e "${RED}[-] [FAIL-CLOSED] LoopX issue-fix caller-repo-branch 失败，未创建修复分支。${NC}" >&2
                    exit 1
                fi
                node "$WORKFLOW_ROOT/lib/cli.js" issue-branch-print <<< "$branch_json"
                echo -e "    ${GREEN}[✓] 修复分支已就绪: ${BOLD}$issue_branch${NC}"
            fi

            echo -e "  - 裁决为 ${BOLD}Issue 修复管线${NC}: 复现测试先 FAIL (tests/unit/issues/issue-$issue_id.test.js) → 修复 → 四门禁 → check → PR → Gate2。Impact=${BOLD}$impact${NC}"
            if [[ "$impact" == "R0" ]]; then
                # R0 不建 Goal/分支/Receipt，提示必须与前面的 fail-closed 约束一致；
                # 即使操作者显式传了 --goal-id，也不能给出 R1/R2 的 check 步骤。
                [[ -z "$goal_id" ]] || echo -e "    ${YELLOW}[WARN] impact:R0 不使用 Goal ${goal_id}（ADR-0023）。${NC}"
                echo -e "  - impact:R0（纯文档/隔离配置）按 ADR-0023 不建 Goal、不跑 check；但仍在 fix/issue-$issue_id 分支上开 PR，禁止直推 main，Gate2 仍是必需项："
                echo -e "  1. git checkout -b fix/issue-$issue_id 并完成文档改动"
                echo -e "  2. loopx-flow pr create --issue $issue_id --impact R0"
                echo -e "  3. loopx-flow review <pr_id>"
                echo -e "  4. loopx-flow release-approve <pr_id> --prepare（Owner 发布 gate=2 评论后 merge）"
            elif [[ -n "$goal_id" ]]; then
                echo -e "${BLUE}下一步:${NC}"
                echo -e "  1. loopx-flow check --goal-id $goal_id"
                echo -e "  2. loopx-flow pr create --issue $issue_id --goal-id $goal_id --impact $impact"
                echo -e "  3. loopx-flow review <pr_id>"
                echo -e "  4. loopx-flow release-approve <pr_id> --prepare"
                echo -e "  5. loopx-flow merge <pr_id> --goal-id $goal_id"
            else
                echo -e "  首次接入: loopx-flow issue $issue_id --init-goal（创建 issue-$issue_id-goal）"
                echo -e "  或指定既有 Goal: loopx-flow issue $issue_id --goal-id <gid>"
            fi
            ;;
        comment_only)
            echo -e "  - 裁决为 ${BOLD}仅评论响应${NC}: 在 GitHub Issue #$issue_id 补充澄清/诊断评论，不启动代码修复。"
            ;;
        triage_only)
            echo -e "  - 裁决为 ${BOLD}仅分诊处理${NC}: 记录分诊结论并更新 Issue 标签，等待更多信息后再评估。"
            ;;
        *)
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 输出未知路由: ${route}，请人工核查。${NC}" >&2
            exit 1
            ;;
    esac
}

